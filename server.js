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
const WORKSPACE = path.resolve("/workspace");
const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use(session({
  name: "global_terminal_session",
  secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"),
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, secure: "auto", sameSite: "lax", maxAge: 7 * 24 * 60 * 60 * 1000 }
}));
app.use(passport.initialize());
app.use(passport.session());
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
app.get("/api/me", (req, res) => {
  if (req.isAuthenticated && req.isAuthenticated()) return res.json({ authenticated: true, user: req.user });
  res.json({ authenticated: false, user: null });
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
const clients = new Set();
let history = "\x1b[32mShared Alpine Linux terminal ready. Type help for allowed commands.\x1b[0m\r\neveryone@alpine:/workspace$ ";
let lineBuffer = "";
let lastWasCR = false;
let lastActivity = Date.now();

function broadcastOutput(data) {
  history = (history + data).slice(-64000);
  const msg = JSON.stringify({ type: "output", data });
  for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
}
function broadcastUsers() {
  const msg = JSON.stringify({ type: "users", users: clients.size });
  for (const c of clients) if (c.readyState === WebSocket.OPEN) c.send(msg);
}
function safeWorkspacePath(input) {
  const target = path.resolve(WORKSPACE, input || ".");
  if (target !== WORKSPACE && !target.startsWith(WORKSPACE + path.sep)) return null;
  return target;
}
function parseArgs(text) {
  if (/[;&|<>\\`$]/.test(text)) return null;
  const matches = text.match(/"[^"]*"|'[^']*'|[^\s]+/g) || [];
  return matches.map(x => x.startsWith('"') || x.startsWith("'") ? x.slice(1, -1) : x);
}
async function runCommand(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const parts = parseArgs(trimmed);
  if (!parts || !parts.length) return "Unsupported characters. Shell operators and scripting are disabled.";
  const [cmd, ...args] = parts;
  if (cmd === "help") return [
    "Available commands:",
    "  help       show this help",
    "  clear      clear everyone's terminal view",
    "  pwd        show shared working directory",
    "  whoami     show shared user",
    "  id         show user identity",
    "  uname      show Linux system information",
    "  hostname   show container hostname",
    "  date       show current date and time",
    "  ls [path]  list files in /workspace",
    "  cat FILE   read a text file in /workspace",
    "  echo TEXT  print text",
    "",
    "This public terminal intentionally disables arbitrary shell commands, scripts,",
    "network access commands, and file modification. All visitors share one view."
  ].join("\r\n");
  if (cmd === "clear") { history = ""; broadcastOutput("\x1b[2J\x1b[H"); return ""; }
  if (cmd === "pwd") return "/workspace";
  if (cmd === "whoami") return "everyone";
  if (cmd === "id") return "uid=1000(everyone) gid=1000(everyone) groups=1000(everyone)";
  if (cmd === "hostname") return os.hostname();
  if (cmd === "date") return new Date().toString();
  if (cmd === "uname") return args.includes("-a") ? "Linux " + os.hostname() + " " + os.release() + " " + os.arch() + " Alpine Linux" : "Linux";
  if (cmd === "echo") return args.join(" ");
  if (cmd === "ls") {
    const target = safeWorkspacePath(args[0] || ".");
    if (!target) return "ls: path is outside /workspace";
    try { return (await fs.readdir(target, { withFileTypes: true })).map(e => e.name + (e.isDirectory() ? "/" : "")).join("  ") || "(empty)"; }
    catch { return "ls: cannot access path"; }
  }
  if (cmd === "cat") {
    if (args.length !== 1) return "usage: cat FILE";
    const target = safeWorkspacePath(args[0]);
    if (!target) return "cat: path is outside /workspace";
    try {
      const stat = await fs.stat(target);
      if (!stat.isFile() || stat.size > 16000) return "cat: only text files up to 16 KB are allowed";
      return await fs.readFile(target, "utf8");
    } catch { return "cat: cannot read file"; }
  }
  return "Command not available in this public safe terminal. Type help.";
}
let commandQueue = Promise.resolve();
async function submitLine() {
  const command = lineBuffer;
  lineBuffer = "";
  broadcastOutput("\r\n");
  commandQueue = commandQueue.then(async () => {
    const result = await runCommand(command);
    if (result) broadcastOutput(result + "\r\n");
    broadcastOutput("everyone@alpine:/workspace$ ");
    lastActivity = Date.now();
  }).catch(() => broadcastOutput("Command failed.\r\neveryone@alpine:/workspace$ "));
}
function handleInput(data) {
  for (const ch of data) {
    if (ch === "\n" && lastWasCR) { lastWasCR = false; continue; }
    if (ch === "\r" || ch === "\n") { lastWasCR = ch === "\r"; submitLine(); continue; }
    lastWasCR = false;
    if (ch === "\u0003") { lineBuffer = ""; broadcastOutput("^C\r\neveryone@alpine:/workspace$ "); continue; }
    if (ch === "\u007f" || ch === "\b") {
      if (lineBuffer.length) { lineBuffer = lineBuffer.slice(0, -1); broadcastOutput("\b \b"); }
      continue;
    }
    if (ch >= " " && ch !== "\u007f" && lineBuffer.length < 240) {
      lineBuffer += ch;
      broadcastOutput(ch);
    }
  }
  lastActivity = Date.now();
}
wss.on("connection", ws => {
  if (clients.size >= MAX_CLIENTS) return ws.close(1013, "Room is full");
  clients.add(ws);
  ws.send(JSON.stringify({ type: "status", users: clients.size }));
  ws.send(JSON.stringify({ type: "output", data: history }));
  broadcastUsers();
  let recent = [];
  ws.on("message", raw => {
    let msg; try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (msg.type !== "input" || typeof msg.data !== "string" || msg.data.length > 256) return;
    const now = Date.now();
    recent = recent.filter(t => now - t < 1000);
    if (recent.length >= 80) return;
    recent.push(now);
    handleInput(msg.data);
  });
  ws.on("close", () => { clients.delete(ws); broadcastUsers(); });
});
server.listen(PORT, "0.0.0.0", () => console.log("Shared Alpine terminal listening on " + PORT));
