const express = require("express");
const helmet = require("helmet");
const crypto = require("crypto");
const http = require("http");
const path = require("path");
const { WebSocketServer, WebSocket } = require("ws");

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
const PORT = Number(process.env.PORT || 3000);
const PAIR_CODE = process.env.PAIR_CODE || "";
const TOKEN_SECRET = process.env.TOKEN_SECRET || "";

if (PAIR_CODE.length < 16 || TOKEN_SECRET.length < 32) {
  console.error("Set PAIR_CODE (16+ chars) and TOKEN_SECRET (32+ chars) environment variables.");
  process.exit(1);
}

app.disable("x-powered-by");
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "16kb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

const devices = new Map();
const pairAttempts = new Map();
const PAIR_WINDOW_MS = 10 * 60 * 1000;
const PAIR_MAX_ATTEMPTS = 8;
const groupId = crypto.createHash("sha256").update(PAIR_CODE).digest("hex");

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = crypto.createHmac("sha256", TOKEN_SECRET).update(body).digest("base64url");
  return `${body}.${mac}`;
}
function verify(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, mac] = parts;
  if (!body || !mac) return null;
  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(body).digest();
  let supplied;
  try { supplied = Buffer.from(mac, "base64url"); } catch { return null; }
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!data.exp || data.exp < Date.now() || typeof data.deviceId !== "string") return null;
    return data;
  } catch { return null; }
}
function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const match = /^Bearer ([A-Za-z0-9._-]+)$/i.exec(header);
  const data = match ? verify(match[1]) : null;
  const device = data ? devices.get(data.deviceId) : null;
  if (!device || device.groupId !== groupId) return res.status(401).json({ error: "Unauthorized" });
  req.deviceId = data.deviceId;
  req.device = device;
  next();
}
function pairRateLimit(req, res, next) {
  const now = Date.now();
  const key = req.ip || req.socket.remoteAddress || "unknown";
  let entry = pairAttempts.get(key);
  if (!entry || now - entry.startedAt > PAIR_WINDOW_MS) {
    entry = { startedAt: now, count: 0 };
    pairAttempts.set(key, entry);
  }
  entry.count += 1;
  if (entry.count > PAIR_MAX_ATTEMPTS) {
    res.set("Retry-After", String(Math.ceil((PAIR_WINDOW_MS - (now - entry.startedAt)) / 1000)));
    return res.status(429).json({ error: "Too many pairing attempts. Try again later." });
  }
  next();
}

app.get("/health", (_req, res) => res.json({
  ok: true, service: "TATA LINK", connectedDevices: [...devices.values()].filter(d => d.connected).length
}));

app.post("/api/pair", pairRateLimit, (req, res) => {
  const { pairCode, deviceName } = req.body || {};
  if (typeof pairCode !== "string" || pairCode.length > 256) {
    return res.status(403).json({ error: "Invalid pairing code" });
  }
  const supplied = crypto.createHash("sha256").update(pairCode).digest();
  const expected = crypto.createHash("sha256").update(PAIR_CODE).digest();
  if (!crypto.timingSafeEqual(supplied, expected)) return res.status(403).json({ error: "Invalid pairing code" });

  const deviceId = crypto.randomUUID();
  const name = typeof deviceName === "string" ? deviceName.trim().slice(0, 48) || "Device" : "Device";
  const token = sign({ deviceId, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 });
  devices.set(deviceId, { name, groupId, connected: false, pairedAt: new Date().toISOString(), socket: null });
  res.status(201).json({ deviceId, token, expiresInDays: 30 });
});

app.get("/api/devices", auth, (req, res) => {
  const list = [...devices.entries()]
    .filter(([, d]) => d.groupId === req.device.groupId)
    .map(([id, d]) => ({ id, name: d.name, connected: d.connected, pairedAt: d.pairedAt }));
  res.json(list);
});

app.post("/api/unpair", auth, (req, res) => {
  // A device can revoke only its own token/device registration.
  const item = devices.get(req.deviceId);
  if (item?.socket) item.socket.close(4001, "Unpaired");
  devices.delete(req.deviceId);
  res.json({ ok: true });
});


const sessions = new Map();
const fileTransfers = new Map();
const MAX_FILE_BYTES = 10 * 1024 * 1024;
function cleanExpired() {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.expiresAt < now || s.status === "ended") sessions.delete(id);
  for (const [id, f] of fileTransfers) if (f.expiresAt < now || f.status === "downloaded") fileTransfers.delete(id);
}
function peerInGroup(id, group) {
  const peer = devices.get(id);
  return peer && peer.groupId === group ? peer : null;
}
app.post("/api/session/request", auth, (req, res) => {
  cleanExpired();
  const targetId = req.body?.targetDeviceId;
  const target = typeof targetId === "string" ? peerInGroup(targetId, req.device.groupId) : null;
  if (!target || targetId === req.deviceId) return res.status(400).json({ error: "Invalid target device" });
  const active = [...sessions.values()].some(s => s.status === "active" && (s.from === req.deviceId || s.to === req.deviceId || s.from === targetId || s.to === targetId));
  if (active) return res.status(409).json({ error: "One of the devices is already in a session" });
  const pending = [...sessions.values()].some(s => s.status === "pending" && s.to === targetId && s.expiresAt > Date.now());
  if (pending) return res.status(409).json({ error: "Target already has a pending request" });
  const id = crypto.randomUUID();
  const session = { id, from: req.deviceId, to: targetId, status: "pending", createdAt: new Date().toISOString(), expiresAt: Date.now() + 2 * 60 * 1000 };
  sessions.set(id, session);
  res.status(201).json({ requestId: id, status: "pending", expiresInSeconds: 120 });
});
app.get("/api/session/inbox", auth, (_req, res) => {
  cleanExpired();
  const items = [...sessions.values()].filter(s => s.to === _req.deviceId && s.status === "pending")
    .map(s => ({ requestId: s.id, fromDeviceId: s.from, fromDeviceName: devices.get(s.from)?.name || "جهاز", createdAt: s.createdAt }));
  res.json({ requests: items });
});
app.post("/api/session/respond", auth, (req, res) => {
  cleanExpired();
  const { requestId, accept } = req.body || {};
  const s = sessions.get(requestId);
  if (!s || s.to !== req.deviceId || s.status !== "pending") return res.status(404).json({ error: "Request not found or expired" });
  if (typeof accept !== "boolean") return res.status(400).json({ error: "accept must be boolean" });
  if (accept) {
    const conflict = [...sessions.values()].some(x => x.id !== s.id && x.status === "active" && [x.from, x.to].some(id => id === s.from || id === s.to));
    if (conflict) return res.status(409).json({ error: "A device is already in another session" });
    s.status = "active";
    s.acceptedAt = new Date().toISOString();
    s.expiresAt = Date.now() + 30 * 60 * 1000;
  } else {
    s.status = "rejected";
    s.expiresAt = Date.now() + 60 * 1000;
  }
  res.json({ ok: true, status: s.status });
});
app.get("/api/session/status", auth, (_req, res) => {
  cleanExpired();
  const s = [...sessions.values()].find(x => (x.from === _req.deviceId || x.to === _req.deviceId) && ["pending", "active"].includes(x.status));
  if (!s) return res.json({ status: "none" });
  res.json({ requestId: s.id, status: s.status, peerDeviceId: s.from === _req.deviceId ? s.to : s.from,
    peerDeviceName: devices.get(s.from === _req.deviceId ? s.to : s.from)?.name || "جهاز",
    expiresAt: s.expiresAt });
});
app.post("/api/session/end", auth, (req, res) => {
  const s = sessions.get(req.body?.requestId);
  if (!s || (s.from !== req.deviceId && s.to !== req.deviceId)) return res.status(404).json({ error: "Session not found" });
  s.status = "ended";
  s.expiresAt = Date.now() + 60 * 1000;
  res.json({ ok: true });
});
app.post("/api/files/request", auth, (req, res) => {
  cleanExpired();
  const { targetDeviceId, name, size, mimeType } = req.body || {};
  const session = [...sessions.values()].find(s => s.status === "active" && [s.from, s.to].includes(req.deviceId) && [s.from, s.to].includes(targetDeviceId));
  if (!session || targetDeviceId === req.deviceId) return res.status(403).json({ error: "An approved active session is required" });
  if (typeof name !== "string" || !name.trim() || name.length > 120 || !Number.isInteger(size) || size < 1 || size > MAX_FILE_BYTES)
    return res.status(400).json({ error: "File must be between 1 byte and 10 MB" });
  const id = crypto.randomUUID();
  fileTransfers.set(id, { id, sessionId: session.id, from: req.deviceId, to: targetDeviceId, name: name.replace(/[\\/\\\\]/g, "_"), size, mimeType: typeof mimeType === "string" ? mimeType.slice(0, 100) : "application/octet-stream", status: "pending", data: null, expiresAt: Date.now() + 10 * 60 * 1000 });
  res.status(201).json({ transferId: id, status: "pending" });
});
app.get("/api/files/status/:id", auth, (req, res) => {
  const f = fileTransfers.get(req.params.id);
  if (!f || f.from !== req.deviceId) return res.status(404).json({ error: "Transfer not found" });
  res.json({ status: f.status, name: f.name, size: f.size });
});
app.get("/api/files/inbox", auth, (_req, res) => {
  cleanExpired();
  const items = [...fileTransfers.values()].filter(f => f.to === _req.deviceId && f.status === "pending")
    .map(f => ({ transferId: f.id, fromDeviceName: devices.get(f.from)?.name || "جهاز", name: f.name, size: f.size, mimeType: f.mimeType }));
  res.json({ files: items });
});
app.post("/api/files/respond", auth, (req, res) => {
  const f = fileTransfers.get(req.body?.transferId);
  if (!f || f.to !== req.deviceId || f.status !== "pending") return res.status(404).json({ error: "File request not found" });
  if (typeof req.body?.accept !== "boolean") return res.status(400).json({ error: "accept must be boolean" });
  f.status = req.body.accept ? "accepted" : "rejected";
  if (!req.body.accept) f.expiresAt = Date.now() + 60 * 1000;
  res.json({ ok: true, status: f.status });
});
app.put("/api/files/:id", auth, express.raw({ type: "application/octet-stream", limit: "10mb" }), (req, res) => {
  const f = fileTransfers.get(req.params.id);
  if (!f || f.from !== req.deviceId || f.status !== "accepted") return res.status(403).json({ error: "Transfer not approved" });
  if (!Buffer.isBuffer(req.body) || req.body.length !== f.size || req.body.length > MAX_FILE_BYTES)
    return res.status(400).json({ error: "File size mismatch or limit exceeded" });
  f.data = req.body;
  f.status = "ready";
  res.json({ ok: true, status: "ready" });
});
app.get("/api/files/:id", auth, (req, res) => {
  const f = fileTransfers.get(req.params.id);
  if (!f || f.to !== req.deviceId || f.status !== "ready" || !f.data) return res.status(404).json({ error: "File not ready or not addressed to this device" });
  f.status = "downloaded";
  res.setHeader("Content-Type", "application/octet-stream");
  res.setHeader("Content-Length", String(f.data.length));
  res.setHeader("Content-Disposition", "attachment; filename*=UTF-8''" + encodeURIComponent(f.name));
  res.send(f.data);
});

server.on("upgrade", (req, socket, head) => {
  let url;
  try { url = new URL(req.url, "http://localhost"); } catch { return socket.destroy(); }
  if (url.pathname !== "/ws") return socket.destroy();
  const data = verify(url.searchParams.get("token"));
  const device = data ? devices.get(data.deviceId) : null;
  if (!device || device.groupId !== groupId) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    ws.deviceId = data.deviceId;
    wss.emit("connection", ws);
  });
});

wss.on("connection", ws => {
  const device = devices.get(ws.deviceId);
  if (!device) return ws.close(4001, "Unknown device");
  if (device.socket && device.socket.readyState === WebSocket.OPEN) {
    device.socket.close(4002, "Reconnected elsewhere");
  }
  device.socket = ws;
  device.connected = true;
  let windowStartedAt = Date.now();
  let messageCount = 0;

  ws.on("message", raw => {
    const now = Date.now();
    if (now - windowStartedAt >= 60_000) { windowStartedAt = now; messageCount = 0; }
    messageCount += 1;
    if (messageCount > 120) return ws.close(4008, "Rate limit exceeded");
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    const allowed = new Set(["offer", "answer", "ice-candidate", "ping"]);
    if (!message || typeof message !== "object" || !allowed.has(message.type)) return;
    if (typeof message.to !== "string" || message.to.length > 64) return;
    const target = devices.get(message.to);
    if (!target || target.groupId !== device.groupId || !target.socket || target.socket.readyState !== WebSocket.OPEN) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "delivery-error", reason: "Peer offline or not paired" }));
      return;
    }
    target.socket.send(JSON.stringify({ type: message.type, from: ws.deviceId, payload: message.payload ?? null }));
  });
  ws.on("close", () => {
    if (device.socket === ws) {
      device.socket = null;
      device.connected = false;
    }
  });
});

server.listen(PORT, "0.0.0.0", () => console.log(`TATA LINK listening on ${PORT}`));
