const express = require("express");
const http = require("http");
const path = require("path");
const fs = require("fs/promises");
const os = require("os");
const crypto = require("crypto");
const session = require("express-session");
const passport = require("passport");
const GoogleStrategy = require("passport-google-oauth20").Strategy;
const { WebSocketServer, WebSocket } = require("ws");

const PORT = Number(process.env.PORT || 3000);
const MAX_CLIENTS = 25;
const MAX_ROOM_CLIENTS = 10;
const WORKSPACE_ROOT = path.resolve("/workspace");
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);

const sessionMiddleware = session({
  name: "global_terminal_session",
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, secure: "auto", sameSite: "lax", maxAge: 7 * 24 * 60 * 60 * 1000 }
});
app.use(sessionMiddleware);
app.use(passport.initialize());
app.use(passport.session());

// BrowserPod requires cross-origin isolation for shared WebAssembly memory.
app.use((_req, res, next) => {
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  next();
});
passport.serializeUser((user, done) => done(null, user));
passport.deserializeUser((user, done) => done(null, user));

if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
  passport.use(new GoogleStrategy({
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: process.env.GOOGLE_CALLBACK_URL || "https://global-shared-linux-terminal.onrender.com/auth/google/callback",
    state: true
  }, (_accessToken, _refreshToken, profile, done) => {
    const email = (profile.emails || []).find(item => item.verified !== false)?.value || null;
    done(null, { id: profile.id, displayName: profile.displayName || "Google user", email });
  }));
}

app.use(express.static(path.join(__dirname, "public")));
app.get("/auth/google", (req, res, next) => {
  if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) return res.status(503).send("Google sign-in is not configured yet.");
  passport.authenticate("google", { scope: ["profile", "email"] })(req, res, next);
});
app.get("/auth/google/callback",
  passport.authenticate("google", { failureRedirect: "/?login=failed" }),
  (_req, res) => res.redirect("/")
);
app.get("/api/pod-identity", (req, res) => {
  const authenticated = !!(req.isAuthenticated && req.isAuthenticated());
  let identity;
  if (authenticated) {
    identity = "google:" + String(req.user.id);
  } else {
    const cookieName = "global_terminal_guest";
    const cookieHeader = req.headers.cookie || "";
    const match = cookieHeader.match(new RegExp("(?:^|;\\s*)" + cookieName + "=([^;]+)"));
    let token = match ? decodeURIComponent(match[1]) : "";
    if (!/^[a-f0-9]{64}$/.test(token)) {
      token = crypto.randomBytes(32).toString("hex");
      res.append("Set-Cookie", cookieName + "=" + token + "; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Lax");
    }
    identity = "guest:" + token;
  }
  const secret = process.env.SESSION_SECRET || "temporary-browserpod-key";
  const storageKey = "global-terminal-" + crypto.createHmac("sha256", secret).update(identity).digest("hex");
  res.set("Cache-Control", "no-store");
  res.json({ storageKey, accountType: authenticated ? "google" : "guest" });
});
app.get("/api/me", (req, res) => {
  if (req.isAuthenticated && req.isAuthenticated()) return res.json({ authenticated: true, user: req.user });
  res.json({ authenticated: false, user: null });
});

// A short-lived, one-use ticket lets the WebSocket identify the signed-in user
// without trusting a user ID supplied by browser JavaScript.
const wsTickets = new Map();
app.get("/api/ws-ticket", (req, res) => {
  const ticket = crypto.randomBytes(24).toString("hex");
  const user = req.isAuthenticated && req.isAuthenticated() ? req.user : null;
  const roomId = user ? "user-" + crypto.createHash("sha256").update(String(user.id)).digest("hex").slice(0, 32) : "guest";
  wsTickets.set(ticket, { roomId, expires: Date.now() + 30_000 });
  res.set("Cache-Control", "no-store");
  res.json({ ticket });
});
app.post("/auth/logout", (req, res, next) => {
  req.logout(err => {
    if (err) return next(err);
    req.session.destroy(() => res.clearCookie("global_terminal_session", { httpOnly: true, secure: "auto", sameSite: "lax" }).json({ ok: true }));
  });
});
app.get("/health", (_req, res) => res.json({ ok: true, os: "Alpine Linux" }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, maxPayload: 2048 });
const rooms = new Map();
const allClients = new Set();

function getRoom(roomId) {
  if (!rooms.has(roomId)) {
    const isGuest = roomId === "guest";
    const dirName = isGuest ? "guest" : roomId;
    rooms.set(roomId, {
      id: roomId,
      workspace: path.join(WORKSPACE_ROOT, dirName),
      prompt: isGuest ? "guest@alpine" : "user@alpine",
      history: "",
      lineBuffer: "",
      lastWasCR: false,
      clients: new Set(),
      queue: Promise.resolve()
    });
  }
  return rooms.get(roomId);
}
function broadcast(room, data) {
  room.history = (room.history + data).slice(-64000);
  const msg = JSON.stringify({ type: "output", data });
  for (const c of room.clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
}
function prompt(room) {
  return room.prompt + ":/workspace$ ";
}
function broadcastUsers(room) {
  const msg = JSON.stringify({ type: "users", users: room.clients.size });
  for (const c of room.clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
}
function safeWorkspacePath(room, input) {
  const target = path.resolve(room.workspace, input || ".");
  if (target !== room.workspace && !target.startsWith(room.workspace + path.sep)) return null;
  return target;
}
function parseArgs(text) {
  if (/[;&|<>\\`$]/.test(text)) return null;
  const matches = text.match(/"[^"]*"|'[^']*'|[^\s]+/g) || [];
  return matches.map(x => x.startsWith('"') || x.startsWith("'") ? x.slice(1, -1) : x);
}
async function runCommand(room, raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const parts = parseArgs(trimmed);
  if (!parts || !parts.length) return "Unsupported characters. Shell operators and scripting are disabled.";
  const [cmd, ...args] = parts;
  const baseHelp = [
    "Available safe workspace commands:",
    "  help                 show this help",
    "  clear                clear this room's terminal",
    "  pwd                  show your workspace directory",
    "  whoami               show guest or signed-in user",
    "  id                   show sandbox identity",
    "  uname [-a]            show Linux system information",
    "  hostname              show container hostname",
    "  date                  show current date and time",
    "  ls [path]             list workspace files",
    "  mkdir NAME            create a directory",
    "  touch FILE            create an empty file",
    "  write FILE TEXT       create/replace a text file",
    "  cat FILE              read a text file",
    "  echo TEXT             print text",
    "",
    "Each Google account has a private temporary workspace.",
    "All guests share one separate temporary workspace.",
    "This is a restricted command console, not an unrestricted shell."
  ];
  if (cmd === "help") return baseHelp.join("\r\n");
  if (cmd === "clear") { room.history = ""; broadcast(room, "\x1b[2J\x1b[H"); return ""; }
  if (cmd === "pwd") return "/workspace";
  if (cmd === "whoami") return room.id === "guest" ? "guest" : "google-user";
  if (cmd === "id") return "uid=1000(terminal) gid=1000(terminal) groups=1000(terminal)";
  if (cmd === "hostname") return os.hostname();
  if (cmd === "date") return new Date().toString();
  if (cmd === "uname") return args.includes("-a") ? "Linux " + os.hostname() + " " + os.release() + " " + os.arch() + " Alpine Linux" : "Linux";
  if (cmd === "echo") return args.join(" ");
  if (cmd === "ls") {
    const target = safeWorkspacePath(room, args[0] || ".");
    if (!target) return "ls: path is outside your workspace";
    try { return (await fs.readdir(target, { withFileTypes: true })).map(e => e.name + (e.isDirectory() ? "/" : "")).join("  ") || "(empty)"; }
    catch { return "ls: cannot access path"; }
  }
  if (cmd === "mkdir") {
    if (args.length !== 1) return "usage: mkdir NAME";
    const target = safeWorkspacePath(room, args[0]);
    if (!target) return "mkdir: path is outside your workspace";
    try { await fs.mkdir(target); return ""; } catch { return "mkdir: could not create directory"; }
  }
  if (cmd === "touch") {
    if (args.length !== 1) return "usage: touch FILE";
    const target = safeWorkspacePath(room, args[0]);
    if (!target) return "touch: path is outside your workspace";
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      const handle = await fs.open(target, "a");
      await handle.close();
      return "";
    } catch { return "touch: could not create file"; }
  }
  if (cmd === "write") {
    if (args.length < 2) return "usage: write FILE TEXT";
    const target = safeWorkspacePath(room, args[0]);
    const content = args.slice(1).join(" ");
    if (!target) return "write: path is outside your workspace";
    if (content.length > 16000) return "write: text is limited to 16 KB";
    try {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, { encoding: "utf8", flag: "w" });
      return "";
    } catch { return "write: could not save file"; }
  }
  if (cmd === "cat") {
    if (args.length !== 1) return "usage: cat FILE";
    const target = safeWorkspacePath(room, args[0]);
    if (!target) return "cat: path is outside your workspace";
    try {
      const stat = await fs.stat(target);
      if (!stat.isFile() || stat.size > 16000) return "cat: only text files up to 16 KB are allowed";
      return await fs.readFile(target, "utf8");
    } catch { return "cat: cannot read file"; }
  }
  return "Command not available in this restricted terminal. Type help.";
}
function submitLine(room) {
  const command = room.lineBuffer;
  room.lineBuffer = "";
  broadcast(room, "\r\n");
  room.queue = room.queue.then(async () => {
    const result = await runCommand(room, command);
    if (result) broadcast(room, result + "\r\n");
    broadcast(room, prompt(room));
  }).catch(() => broadcast(room, "Command failed.\r\n" + prompt(room)));
}
function handleInput(room, data) {
  for (const ch of data) {
    if (ch === "\n" && room.lastWasCR) { room.lastWasCR = false; continue; }
    if (ch === "\r" || ch === "\n") { room.lastWasCR = ch === "\r"; submitLine(room); continue; }
    room.lastWasCR = false;
    if (ch === "\u0003") { room.lineBuffer = ""; broadcast(room, "^C\r\n" + prompt(room)); continue; }
    if (ch === "\u007f" || ch === "\b") {
      if (room.lineBuffer.length) { room.lineBuffer = room.lineBuffer.slice(0, -1); broadcast(room, "\b \b"); }
      continue;
    }
    if (ch >= " " && ch !== "\u007f" && room.lineBuffer.length < 240) {
      room.lineBuffer += ch;
      broadcast(room, ch);
    }
  }
}
wss.on("connection", (ws, req) => {
  const url = new URL(req.url, "http://localhost");
  const ticket = url.searchParams.get("ticket");
  const record = ticket && wsTickets.get(ticket);
  if (!record || record.expires < Date.now()) {
    if (ticket) wsTickets.delete(ticket);
    return ws.close(1008, "Please reconnect");
  }
  wsTickets.delete(ticket);
  if (allClients.size >= MAX_CLIENTS) return ws.close(1013, "Server is full");
  const room = getRoom(record.roomId);
  if (room.clients.size >= MAX_ROOM_CLIENTS) return ws.close(1013, "Workspace is full");
  allClients.add(ws);
  room.clients.add(ws);
  fs.mkdir(room.workspace, { recursive: true }).catch(() => {});
  ws.send(JSON.stringify({ type: "status", users: room.clients.size }));
  ws.send(JSON.stringify({ type: "output", data: room.history || "\x1b[32mTemporary Alpine workspace ready. Type help.\x1b[0m\r\n" + prompt(room) }));
  broadcastUsers(room);
  let recent = [];
  ws.on("message", raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type !== "input" || typeof msg.data !== "string" || msg.data.length > 256) return;
    const now = Date.now();
    recent = recent.filter(t => now - t < 1000);
    if (recent.length >= 80) return;
    recent.push(now);
    handleInput(room, msg.data);
  });
  ws.on("close", () => {
    allClients.delete(ws);
    room.clients.delete(ws);
    broadcastUsers(room);
  });
});
server.listen(PORT, "0.0.0.0", () => console.log("Private/guest temporary workspaces listening on " + PORT));
