# Global Shared Linux Terminal

A public room where all visitors type into one persistent Alpine Linux shell.

## Deployment requirements
This app needs a persistent Docker host with WebSocket support. A static host or Vercel serverless function is not suitable for a persistent PTY process.

Build the included Dockerfile, then run with strict isolation:
- memory limit 512 MB, CPU limit 1, PID limit 128
- drop all Linux capabilities; no-new-privileges
- read-only root filesystem
- tmpfs only for /tmp and /workspace
- **network disabled** (no outbound access)
- no host mounts, Docker socket, secrets, or privileged mode

The shell is shared by every visitor. Anyone can type commands and see output. Do not enter passwords, tokens, private data, or personal files. Add moderation, stronger rate limiting, and monitoring before public launch.

The session is reset after 30 minutes with no connected visitors.