#!/usr/bin/env python3
"""CI-safe harness for unit-testing ``worker.py::_resolve_model`` in isolation.

``worker.py`` cannot be imported wholesale (module-level signal handlers, a 3s
sleep and a blocking stdin JSON-RPC loop). Instead we extract the
``_resolve_model`` function from the real source with the ``ast`` module and
execute it in a fresh namespace, so the test exercises the exact source text
and cannot drift from the real implementation.

Environment knobs (read by the harness, not by worker.py):
  DIZY_TEST_EXPLICIT    — the ``requested`` argument passed to ``_resolve_model``
  DIZY_TEST_HERMES_MODEL — if set, stub ``hermes_cli.config.load_config`` to
                           return ``{"model": {"default": <value>}}``; if unset,
                           no ``hermes_cli.config`` stub is installed (worker.py
                           no longer consults config — D8.9.8).
  DIZY_VOICE_MODEL      — the voice worker's own env override under test (read
                           by worker.py).
  HERMES_INFERENCE_MODEL — parent-Hermes-session env; must be IGNORED by
                           worker.py (D8.9.8 env-isolation regression).

Usage: python3 resolve_model_harness.py <path/to/worker.py>
Prints the resolved model name on stdout.
"""
import ast
import os
import sys
import types


def main() -> int:
    worker_path = sys.argv[1]
    with open(worker_path, encoding="utf-8") as fh:
        source = fh.read()

    tree = ast.parse(source, filename=worker_path)
    target = None
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == "_resolve_model":
            target = node
            break
    if target is None:
        sys.stderr.write("_resolve_model not found in %s\n" % worker_path)
        return 2

    module = ast.Module(
        body=[
            ast.ImportFrom(
                module="__future__",
                names=[ast.alias(name="annotations")],
                level=0,
            ),
            target,
        ],
        type_ignores=[],
    )
    ast.fix_missing_locations(module)
    code = compile(module, "<worker._resolve_model>", "exec")

    stubbed = os.environ.get("DIZY_TEST_HERMES_MODEL")
    if stubbed is not None:
        config_mod = types.ModuleType("hermes_cli.config")

        class _Config:
            def get(self, _key, _default=None):
                return {"default": stubbed}

        config_mod.load_config = lambda: _Config()
        hermes_cli = types.ModuleType("hermes_cli")
        hermes_cli.config = config_mod
        sys.modules["hermes_cli"] = hermes_cli
        sys.modules["hermes_cli.config"] = config_mod

    namespace = {"os": os, "__name__": "worker._resolve_model"}
    exec(code, namespace)

    requested = os.environ.get("DIZY_TEST_EXPLICIT") or None
    print(namespace["_resolve_model"](requested))
    return 0


if __name__ == "__main__":
    sys.exit(main())
