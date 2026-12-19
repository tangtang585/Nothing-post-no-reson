import { BrowserPod } from "@leaningtech/browserpod";
import "@xterm/xterm/css/xterm.css";

const status = document.getElementById("connection");
const users = document.getElementById("users");
const terminalHost = document.getElementById("terminal");
let terminal = null;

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
  users.textContent = "LOCAL";
  try {
    const identityResponse = await fetch("/api/pod-identity", {
      credentials: "same-origin",
      cache: "no-store"
    });
    if (!identityResponse.ok) throw new Error("Could not prepare your saved workspace");
    const identity = await identityResponse.json();
    const pod = await BrowserPod.boot({ storageKey: identity.storageKey });
    terminal = await pod.createDefaultTerminal(terminalHost);
    status.textContent = "LIVE";
    status.style.color = "#54e3a0";
    document.getElementById("clear").onclick = () => terminal.clear();
    await pod.run("bash", [], { terminal, cwd: "/home/user" });
    status.textContent = "SHELL STOPPED";
    status.style.color = "#e5bd61";
  } catch (error) {
    status.textContent = "START FAILED";
    status.style.color = "#e66d68";
    const message = document.createElement("p");
    message.style.color = "#ff8b85";
    message.textContent = "Linux could not start: " + String(error?.message || error);
    terminalHost.appendChild(message);
  }
}

loadAccount();
bootLinux();
