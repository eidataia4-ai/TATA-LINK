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
