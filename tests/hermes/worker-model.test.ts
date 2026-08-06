// tests/hermes/worker-model.test.ts
//
// Unit tests for apps/server/src/hermes/worker.py::_resolve_model() — the
// voice worker's model-resolution chain (explicit -> env -> config default ->
// hardcoded default).
//
// worker.py cannot be imported by vitest (module-level signal handlers, a 3s
// sleep and a blocking stdin JSON-RPC loop), so each case runs the function in
// a fresh Python subprocess via resolve_model_harness.py, which extracts
// `_resolve_model` with the `ast` module — exercising the exact source text.
//
// Scope: worker.py only (voice worker). Model pin: mimo-v2.5-pro (D8.9.7).

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const HARNESS = path.join(here, 'fixtures', 'resolve_model_harness.py');
const WORKER = path.join(here, '..', '..', 'apps', 'server', 'src', 'hermes', 'worker.py');

const PYTHON = process.env.HERMES_TEST_PYTHON ?? 'python3';

interface ResolveCase {
  explicit?: string;
  envModel?: string;
  configDefault?: string;
}

function resolveModel(c: ResolveCase = {}): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (c.envModel === undefined) delete env.HERMES_INFERENCE_MODEL;
  else env.HERMES_INFERENCE_MODEL = c.envModel;
  if (c.configDefault === undefined) delete env.DIZY_TEST_HERMES_MODEL;
  else env.DIZY_TEST_HERMES_MODEL = c.configDefault;
  if (c.explicit === undefined) delete env.DIZY_TEST_EXPLICIT;
  else env.DIZY_TEST_EXPLICIT = c.explicit;
  const out = execFileSync(PYTHON, [HARNESS, WORKER], { env, encoding: 'utf8' });
  return out.trim();
}

describe('worker.py _resolve_model() (voice worker model pin)', () => {
  it('defaults to mimo-v2.5-pro when no explicit/env/config default is set', () => {
    expect(resolveModel()).toBe('mimo-v2.5-pro');
  });

  it('explicit model param overrides the default', () => {
    expect(resolveModel({ explicit: 'deepseek-v4-flash' })).toBe('deepseek-v4-flash');
  });

  it('HERMES_INFERENCE_MODEL env var overrides the default', () => {
    expect(resolveModel({ envModel: 'hermes-fast-model' })).toBe('hermes-fast-model');
  });

  it('non-minimax config default still wins over the hardcoded default', () => {
    expect(resolveModel({ configDefault: 'config-fast-model' })).toBe('config-fast-model');
  });

  it('minimax config default falls through to mimo-v2.5-pro (429-prone avoided)', () => {
    expect(resolveModel({ configDefault: 'minimax-m3' })).toBe('mimo-v2.5-pro');
  });
});
