#!/usr/bin/env python3
"""Persistent Hermes JSON-RPC worker.

The parent must launch this file with ``~/.hermes/hermes-agent/venv/bin/python3``.
Only protocol JSON is written to stdout; every diagnostic is written to stderr.
"""
from __future__ import annotations

import contextlib
import json
import os
import signal
import sys
import threading
import time
from pathlib import Path
from typing import Any

HERMES_HOME = Path(os.environ.get("HERMES_HOME", str(Path.home() / ".hermes")))
AGENT_ROOT = HERMES_HOME / "hermes-agent"
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))


def log(message: str) -> None:
    sys.stderr.write(f"[hermes-worker] {message}\n")
    sys.stderr.flush()


# AIAgent and its imports can use stdout for terminal UI. Redirect that noise so
# stdout remains a strict one-JSON-object-per-line JSON-RPC transport.
try:
    with contextlib.redirect_stdout(sys.stderr):
        from dotenv import load_dotenv
        from hermes_cli.runtime_provider import resolve_runtime_provider
        from run_agent import AIAgent

    env_file = HERMES_HOME / ".env"
    if env_file.exists():
        load_dotenv(env_file, override=True)
except Exception as exc:
    log(f"AIAgent import failed: {exc}")
    raise

_runtimes: dict[tuple[str, str], Any] = {}
_runtime_lock = threading.Lock()
_write_lock = threading.Lock()


def _resolve_model(requested: str | None) -> str:
    """Resolve the effective model: explicit request -> env var -> config default.

    DizyVoiceBot is latency-critical (voice pipeline), so the voice worker
    defaults to mimo-v2.5-pro (fast, and routes through the credential pool
    without prefix/key bugs) rather than the global config's MiniMax-M3
    (orchestrator-only, 10-40x slower for voice chat turns). deepseek-v4-flash
    is NOT the fallback: the proxy rejects its prefixed form with 400, and the
    literal non-expanded ``$DEEPSEEK_API_KEY`` in ``~/.hermes/config.yaml``
    401s direct provider calls — so the voice worker is pinned to mimo-v2.5-pro
    (D8.9.7).
    """
    explicit = (requested or "").strip()
    if explicit:
        return explicit
    env_model = os.environ.get("HERMES_INFERENCE_MODEL", "").strip()
    if env_model:
        return env_model
    try:
        from hermes_cli.config import load_config

        model_cfg = load_config().get("model") or {}
        if isinstance(model_cfg, str):
            return model_cfg
        default = model_cfg.get("default") or model_cfg.get("model") or ""
        # Voice worker default: prefer fast model. Config default only if it's
        # already a fast/inference model (not the 429-prone MiniMax-M3).
        if default and "minimax" not in default.lower():
            return default
        return "mimo-v2.5-pro"
    except Exception:
        return "mimo-v2.5-pro"


def _get_agent(provider: str | None = None, model: str | None = None) -> Any:
    requested_provider = (provider or "").strip() or None
    requested_model = _resolve_model(model)
    runtime = resolve_runtime_provider(
        requested=requested_provider,
        target_model=requested_model or None,
    )
    effective_provider = str(runtime.get("provider") or requested_provider or "auto")
    effective_model = requested_model
    key = (effective_provider, effective_model)
    with _runtime_lock:
        if key not in _runtimes:
            log(
                f"creating AIAgent provider={effective_provider} "
                f"model={effective_model or 'default'}"
            )
            with contextlib.redirect_stdout(sys.stderr):
                _runtimes[key] = AIAgent(
                    api_key=runtime.get("api_key"),
                    base_url=runtime.get("base_url"),
                    provider=runtime.get("provider"),
                    api_mode=runtime.get("api_mode"),
                    model=effective_model,
                    quiet_mode=True,
                    platform="cli",
                    skip_context_files=True,
                    skip_memory=False,
                )
    return _runtimes[key]


def _response(request_id: Any, *, result: Any = None, error: dict[str, Any] | None = None) -> None:
    payload: dict[str, Any] = {"jsonrpc": "2.0", "id": request_id}
    if error is None:
        payload["result"] = result
    else:
        payload["error"] = error
    line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    with _write_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()


def _handle(raw: str) -> None:
    try:
        request = json.loads(raw)
    except json.JSONDecodeError as exc:
        _response(None, error={"code": -32700, "message": f"Parse error: {exc.msg}"})
        return
    if not isinstance(request, dict):
        _response(None, error={"code": -32600, "message": "Invalid Request"})
        return

    request_id = request.get("id")
    method = request.get("method")
    params = request.get("params") or {}
    if request.get("jsonrpc") != "2.0" or not isinstance(method, str):
        _response(request_id, error={"code": -32600, "message": "Invalid Request"})
        return

    if method == "ping":
        _response(request_id, result="pong")
        return
    if method == "health":
        _response(request_id, result={"status": "ready", "python": sys.version.split()[0]})
        return
    if method != "chat":
        _response(request_id, error={"code": -32601, "message": f"Method not found: {method}"})
        return
    if not isinstance(params, dict) or not isinstance(params.get("message"), str):
        _response(request_id, error={"code": -32602, "message": "chat requires params.message"})
        return

    try:
        agent = _get_agent(params.get("provider"), params.get("model"))
        with contextlib.redirect_stdout(sys.stderr):
            result = agent.chat(params["message"])
        _response(request_id, result=(result or "").strip())
    except Exception as exc:
        log(f"request {request_id} failed: {exc}")
        _response(request_id, error={"code": -32000, "message": str(exc)})


def _shutdown(signum: int, _frame: Any) -> None:
    log(f"received signal {signum}; shutting down")
    raise SystemExit(0)


signal.signal(signal.SIGTERM, _shutdown)
signal.signal(signal.SIGINT, _shutdown)
log(f"loaded AIAgent with Python {sys.version.split()[0]}")
# Deliberate grace period: this is the readiness contract consumed by manager.
time.sleep(3)
log("READY")

for line in sys.stdin:
    if line.strip():
        _handle(line)
log("stdin closed")
