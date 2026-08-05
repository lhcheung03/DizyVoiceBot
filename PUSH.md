# PUSH.md — how to ship & restart DizyVoiceBot (M1 runbook)

> Restart sequences + deploy runbook. This file exists so the hermes-hud
> operational failure modes (AGENTS.md § Pitfalls) never recur in
> DizyVoiceBot. Tests in `tests/regression/hermes-hud-failures.test.ts` assert
> against the anchors below — keep them intact when editing.

## Ports & process map

- **Port 3000** — frontend (Next.js dev server / `npm run dev`)
- **Port 3001** — backend (Express voice API + persistent Hermes worker)
- Tunnel: Cloudflare `cloudflared` forwards into **port 3000** only.

## Restart order — frontend (3000) FIRST, then backend (3001)

**Symptom:** the site returns 502 or requests time out.

**Root cause:** the frontend on port 3000 died while the backend (3001) and
the tunnel are still running. The tunnel connects to port 3000 — if port 3000
is down the tunnel returns 502 even though the tunnel process is healthy. The
backend on port 3001 is independent and should only be restarted if `/health`
on 3001 is down.

**Restart the frontend FIRST, then the backend — never the reverse:**

1. **Frontend (port 3000):**
   ```bash
   kill $(lsof -ti:3000) 2>/dev/null; sleep 1
   cd <frontend repo> && npm run dev &
   sleep 8 && lsof -i :3000 | grep LISTEN   # verify it is listening
   ```
2. **Backend (port 3001) — only if `/health` on 3001 is down:**
   ```bash
   kill $(lsof -ti:3001) 2>/dev/null; sleep 1
   cd apps/server && <start backend> &
   sleep 5 && lsof -i :3001 | grep LISTEN   # verify it is listening
   ```
   The Hermes worker auto-spawns when the backend starts; restarting the
   backend also restarts the worker.

## Next.js dev-server hang (high CPU) — documented restart sequence

**Symptom:** the Next.js dev server hangs at high CPU (e.g. 105%) with no
requests completing — hot-reload can trigger this. Browser requests time out.

**Recovery:** kill and restart the dev server on port 3000. The backend stays
on 3001 and does not need a restart.

```bash
kill $(lsof -ti:3000) 2>/dev/null; sleep 1
npm run dev &
sleep 8 && lsof -i :3000 | grep LISTEN
```

Always build **before** a production `npm start` after code changes
(`npm run build` then `npm start`), or the server fails with "Could not find a
production build in the '.next' directory".

## Port EADDRINUSE — always kill explicitly, or sleep 1 after kill

Old server processes don't always release their port on exit. Symptom:
`Error: listen EADDRINUSE: address already in use :3000` (or `:3001`).

- Always kill the port explicitly before restarting: `kill $(lsof -ti:<port>)`
  or `pkill -f "next start"`.
- After killing, `sleep 1` before starting again — the port needs a moment to
  be released by the OS.
- Never blindly run `npm start` / `npm run dev` over a stale listener.
- Exit code 137 means the process was SIGKILLed, not that it crashed — check
  whether another process grabbed the port.

## HTTPS required for browser mic (getUserMedia)

The browser's `getUserMedia` mic API **requires HTTPS, or `http://localhost`**.
On a plain-HTTP non-localhost origin `navigator.mediaDevices` is `undefined`
and the mic silently fails.

- **Plain HTTP for mic APIs is NOT supported.**
- Remote access MUST go through **HTTPS** — the Cloudflare tunnel
  (`cloudflared`) terminates TLS at the edge before forwarding to port 3000.
- When the frontend is deployed, always serve it behind TLS. Never serve the
  mic flow over plain HTTP for non-localhost origins. If the app is later
  self-hosted, terminate TLS at the reverse proxy and keep the browser-facing
  URL `https://…`.

## Diagnostic sequence (in order)

```bash
curl -s --max-time 5 -I https://<tunnel-host>/      # tunnel check
ps aux | grep cloudflared | grep -v grep            # tunnel process alive?
lsof -i :3000 | grep LISTEN                         # frontend listening?
ps aux | grep "next" | grep -v grep                 # Next.js process alive?
curl -s --max-time 5 http://127.0.0.1:3001/health   # backend health
```

## Deploy runbook

> TBD — filled in at M4 (auto-deploy on merge). For now: manual merges only,
> frontend on 3000 behind the tunnel, backend on 3001, restart per the order
> above.
