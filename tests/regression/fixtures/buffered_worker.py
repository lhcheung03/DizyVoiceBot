#!/usr/bin/env python3
"""Minimal JSON-RPC worker for the "Python stdout buffering" regression test.

Reproduces the EXACT hermes-hud hang scenario: stdout is a pipe, and this
worker NEVER calls sys.stdout.flush() (or print(..., flush=True)). Under the
default Python buffering policy a pipe is block-buffered, so small responses
sit in the 4-8KB userland buffer and never reach the Node parent — the
parent's request would hang forever.

The DizyVoiceBot fix is in the parent: HermesManager spawns with
`PYTHONUNBUFFERED: "1"`, which forces every sys.stdout.write() straight
through. If that env var were ever stripped, `ping()` would time out and this
test would FAIL with a clear signal.

Protocol mirrors apps/server/src/hermes/worker.py: one JSON-RPC object per
line on stdout, diagnostics on stderr. Pure stdlib — safe on system python3.
"""
import json
import sys

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    try:
        req = json.loads(line)
    except json.JSONDecodeError:
        sys.stderr.write("[buffered-worker] parse error\n")
        continue

    rid = req.get("id")
    method = req.get("method")
    if method == "ping":
        # NOTE: no flush() anywhere in this file — delivery depends entirely
        # on the parent's PYTHONUNBUFFERED=1.
        sys.stdout.write(json.dumps({"jsonrpc": "2.0", "id": rid, "result": "pong"}) + "\n")
    elif method == "chat":
        params = req.get("params") or {}
        msg = params.get("message", "")
        sys.stdout.write(
            json.dumps({"jsonrpc": "2.0", "id": rid, "result": "echo: %s" % msg}) + "\n"
        )
    else:
        sys.stdout.write(
            json.dumps(
                {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "method not found"}}
            )
            + "\n"
        )
