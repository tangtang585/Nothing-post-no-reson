# Global Shared Linux Terminal

A public, real-time shared Alpine Linux terminal interface. All visitors see one shared screen and command history.

## Safety design
This is a restricted public command console, not an unrestricted shell. It intentionally supports only help, clear, pwd, whoami, id, uname, hostname, date, ls, cat, and echo. Shell operators, scripts, network tools, arbitrary command execution, and file modification are disabled. File reads are confined to /workspace.

## Deploy
Requires a persistent Docker web service with WebSocket support. Do not deploy as a static site or serverless function. Keep the container non-root, isolated, and without host mounts or secrets. Use a resource-limited container and do not expose private files.