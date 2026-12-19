import { BrowserPod } from "@leaningtech/browserpod";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";

const status = document.getElementById("connection");
const users = document.getElementById("users");
const terminalHost = document.getElementById("terminal");
const term = new Terminal({
  cursorBlink: true,
  convertEol: true,
  fontFamily: "ui-monospace, monospace",
  fontSize: 13,
  scrollback: 5000,
  theme: { background: "#080d12", foreground: "#dce7e3", cursor: "#54e3a0" }
});
const fit = new FitAddon();
term.loadAddon(fit);
term.open(terminalHost);
fit.fit();
users.textContent = "LOCAL";

async function loadAccount() {
  const link = document.getElementById("auth-link");
  const account = document.getElementById("account");
  try {
    const response = await fetch("/api/me", { credentials: "same-origin", cache: "no-store" });
    const data = await response.json();
    if (data.authenticated) {
      link.textContent = "SIGN OUT";
      link.href = "#";
      link.onclick = async event => {
        event.preventDefault();
        await fetch("/auth/logout", { method: "POST", credentials: "same-origin" });
        location.reload();
      };
      account.textContent = data.user.email || "Google account";
    } else {
      account.textContent = "Guest · saved in this browser";
    }
  } catch {
    account.textContent = "Account status unavailable";
  }
}

async function bootLinux() {
  status.textContent = "STARTING LINUX";
  status.style.color = "#e5bd61";
  term.writeln("\x1b[32mStarting your private browser Linux environment...\x1b[0m");
  try {
    const identityResponse = await fetch("/api/pod-identity", {
      credentials: "same-origin",
      cache: "no-store"
    });
    if (!identityResponse.ok) throw new Error("Could not prepare your saved workspace");
    const identity = await identityResponse.json();
    const pod = await BrowserPod.boot({ storageKey: identity.storageKey });
    term.clear();
    const terminal = await pod.createDefaultTerminal(terminalHost);
    status.textContent = "LIVE";
    status.style.color = "#54e3a0";
    document.getElementById("clear").onclick = () => terminal.clear();
    window.addEventListener("resize", () => {
      try { fit.fit(); } catch {}
    });
    await pod.run("bash", [], { terminal, cwd: "/home/user" });
    status.textContent = "SHELL STOPPED";
    status.style.color = "#e5bd61";
  } catch (error) {
    status.textContent = "START FAILED";
    status.style.color = "#e66d68";
    term.writeln("\r\n\x1b[31mLinux could not start: " + String(error?.message || error) + "\x1b[0m");
    term.writeln("Try refreshing the page. Your saved browser files are not deleted.");
  }
}

loadAccount();
bootLinux();
