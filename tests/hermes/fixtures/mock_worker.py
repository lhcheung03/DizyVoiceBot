#!/usr/bin/env python3
"""Deterministic fake Hermes worker for integration tests.

Mirrors the protocol contract of ``apps/server/src/hermes/worker.py``
(JSON-RPC 2.0 over stdin/stdout, READY on stderr) without importing the real
AIAgent, so CI does not need the Hermes Python venv.

Environment knobs (read once at startup):
  MOCK_READY_DELAY_MS  — ms to sleep before printing READY (default 0)
  MOCK_CHAT_DELAY_MS   — ms to sleep before answering a chat (default 0)
  MOCK_PING_DELAY_MS   — ms to sleep before answering a ping (default 0)
"""
import json
import os
import sys
import time


def log(message):
    sys.stderr.write("[mock-worker] %s\n" % message)
    sys.stderr.flush()


def respond(request_id, result=None, error=None):
    payload = {"jsonrpc": "2.0", "id": request_id}
    if error is not None:
        payload["error"] = error
    else:
        payload["result"] = result
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def _ms(name):
    return float(os.environ.get(name, "0")) / 1000.0


def main():
    time.sleep(_ms("MOCK_READY_DELAY_MS"))
    log("READY")

    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            respond(None, error={"code": -32700, "message": "parse error"})
            continue

        request_id = req.get("id")
        method = req.get("method")
        params = req.get("params") or {}

        if method == "ping":
            time.sleep(_ms("MOCK_PING_DELAY_MS"))
            respond(request_id, result="pong")
        elif method == "chat":
            time.sleep(_ms("MOCK_CHAT_DELAY_MS"))
            message = params.get("message", "")
            respond(request_id, result="mock echo: %s" % message)
        elif method == "health":
            respond(request_id, result={"status": "ready"})
        else:
            respond(request_id, error={"code": -32601, "message": "method not found: %s" % method})

    log("stdin closed")


if __name__ == "__main__":
    main()
