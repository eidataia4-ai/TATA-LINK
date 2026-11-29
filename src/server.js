const express = require("express");
const helmet = require("helmet");
const crypto = require("crypto");
const http = require("http");
const path = require("path");
const { WebSocketServer, WebSocket } = require("ws");

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });
const PORT = Number(process.env.PORT || 3000);
const PAIR_CODE = process.env.PAIR_CODE || "";
const TOKEN_SECRET = process.env.TOKEN_SECRET || "";

if (PAIR_CODE.length < 16 || TOKEN_SECRET.length < 32) {
  console.error("Set PAIR_CODE (16+ chars) and TOKEN_SECRET (32+ chars) environment variables.");
  process.exit(1);
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

const devices = new Map();

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const mac = crypto.createHmac("sha256", TOKEN_SECRET).update(body).digest("base64url");
  return `${body}.${mac}`;
}
function verify(token) {
  if (typeof token !== "string") return null;
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = crypto.createHmac("sha256", TOKEN_SECRET).update(body).digest();
  let supplied;
  try { supplied = Buffer.from(mac, "base64url"); } catch { return null; }
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString());
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}
function auth(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const data = verify(token);
  if (!data) return res.status(401).json({ error: "Unauthorized" });
  req.deviceId = data.deviceId;
  next();
}

app.get("/health", (_req, res) => res.json({ ok: true, service: "TATA LINK", connectedDevices: devices.size }));
app.post("/api/pair", (req, res) => {
  const { pairCode, deviceName } = req.body || {};
  if (typeof pairCode !== "string" || !crypto.timingSafeEqual(
    Buffer.from(crypto.createHash("sha256").update(pairCode).digest()),
    Buffer.from(crypto.createHash("sha256").update(PAIR_CODE).digest())
  )) return res.status(403).json({ error: "Invalid pairing code" });

  const deviceId = crypto.randomUUID();
  const name = String(deviceName || "Device").slice(0, 48);
  const token = sign({ deviceId, exp: Date.now() + 30 * 24 * 60 * 60 * 1000 });
  devices.set(deviceId, { name, connected: false, pairedAt: new Date().toISOString(), socket: null });
  res.json({ deviceId, token, expiresInDays: 30 });
});
app.get("/api/devices", auth, (req, res) => {
  res.json([...devices.entries()].map(([id, d]) => ({
    id, name: d.name, connected: d.connected, pairedAt: d.pairedAt
  })));
});
app.post("/api/unpair", auth, (req, res) => {
  const target = String((req.body || {}).deviceId || req.deviceId);
  const item = devices.get(target);
  if (item?.socket) item.socket.close(4001, "Unpaired");
  devices.delete(target);
  res.json({ ok: true });
});

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url, "http://localhost");
  if (url.pathname !== "/ws") return socket.destroy();
  const data = verify(url.searchParams.get("token"));
  if (!data || !devices.has(data.deviceId)) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    ws.deviceId = data.deviceId;
    wss.emit("connection", ws);
  });
});

wss.on("connection", ws => {
  const device = devices.get(ws.deviceId);
  if (!device) return ws.close(4001, "Unknown device");
  if (device.socket && device.socket.readyState === WebSocket.OPEN) device.socket.close(4002, "Reconnected elsewhere");
  device.socket = ws;
  device.connected = true;

  ws.on("message", raw => {
    if (raw.length > 1024 * 1024) return ws.close(1009, "Message too large");
    let message;
    try { message = JSON.parse(raw.toString()); } catch { return; }
    // Relay only bounded, typed coordination messages. No hidden capture or control.
    const allowed = new Set(["offer", "answer", "ice-candidate", "clipboard", "file-offer", "ping"]);
    if (!message || !allowed.has(message.type)) return;
    const target = devices.get(String(message.to || ""));
    if (!target?.socket || target.socket.readyState !== WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "delivery-error", reason: "Peer offline" }));
      return;
    }
    target.socket.send(JSON.stringify({
      type: message.type,
      from: ws.deviceId,
      payload: message.payload ?? null
    }));
  });
  ws.on("close", () => {
    if (device.socket === ws) {
      device.socket = null;
      device.connected = false;
    }
  });
});

server.listen(PORT, "0.0.0.0", () => console.log(`TATA LINK listening on ${PORT}`));
