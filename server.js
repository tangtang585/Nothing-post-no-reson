const express = require("express");
const http = require("http");
const path = require("path");
const pty = require("node-pty");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number(process.env.PORT || 3000);
const MAX_CLIENTS = 25;
const app = express();
app.disable("x-powered-by");
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_req, res) => res.json({ ok: true, os: "Alpine Linux" }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 2048 });
const clients = new Set();
let shell = null;
let lastActivity = Date.now();

function broadcast(message) {
  const data = JSON.stringify(message);
  for (const client of clients) if (client.ws.readyState === WebSocket.OPEN) client.ws.send(data);
}
function startShell() {
  if (shell) return;
  shell = pty.spawn("/bin/ash", ["-l"], {
    name: "xterm-256color", cols: 100, rows: 28, cwd: "/workspace",
    env: { HOME: "/workspace", PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", TERM: "xterm-256color" }
  });
  shell.onData(data => { lastActivity = Date.now(); broadcast({ type: "output", data }); });
  shell.onExit(({ exitCode }) => { broadcast({ type: "notice", message: "The shared shell exited (" + exitCode + "). Reconnecting will start a new session." }); shell = null; });
}
startShell();

wss.on("connection", ws => {
  if (clients.size >= MAX_CLIENTS) return ws.close(1013, "Room is full");
  const client = { ws, cols: 100, rows: 28, recent: [] };
  clients.add(client);
  ws.send(JSON.stringify({ type: "status", users: clients.size }));
  broadcast({ type: "users", users: clients.size });
  ws.on("message", raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type === "resize") {
      client.cols = Math.max(40, Math.min(160, Number(msg.cols) || 100));
      client.rows = Math.max(10, Math.min(55, Number(msg.rows) || 28));
      if (shell) { try { shell.resize(client.cols, client.rows); } catch {} }
      return;
    }
    if (msg.type !== "input" || typeof msg.data !== "string" || msg.data.length > 1024) return;
    const now = Date.now();
    client.recent = client.recent.filter(t => now - t < 1000);
    if (client.recent.length >= 10) return;
    client.recent.push(now);
    if (!shell) startShell();
    if (shell) { lastActivity = now; shell.write(msg.data); }
  });
  ws.on("close", () => { clients.delete(client); broadcast({ type: "users", users: clients.size }); });
});
setInterval(() => {
  if (!clients.size && shell && Date.now() - lastActivity > 30 * 60 * 1000) {
    try { shell.kill(); } catch {} shell = null; lastActivity = Date.now();
  }
}, 60000).unref();

server.listen(PORT, "0.0.0.0", () => console.log("Shared Alpine terminal listening on " + PORT));