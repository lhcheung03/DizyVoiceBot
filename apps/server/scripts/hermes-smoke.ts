/**
 * Hermes worker smoke test.
 *
 * Spawns the persistent Python worker, waits for ready, sends `say 'pong'` via
 * JSON-RPC, and asserts the round-trip is under 2s. Verifies the worker stays
 * alive afterwards (no crash on first request).
 *
 * Run: npm run smoke:hermes
 */
import { HermesManager } from "../src/hermes/manager.js";

const WORKER_ROUND_TRIP_LIMIT_MS = 2_000;
const READY_LIMIT_MS = 5_000;

function formatMs(ms: number): string {
  return `${ms.toFixed(0)}ms`;
}

function fail(message: string): never {
  console.error(`SMOKE FAIL: ${message}`);
  process.exit(1);
}

const manager = new HermesManager();

async function main(): Promise<void> {
  console.log("[smoke] python:", manager.pythonPath);
  console.log("[smoke] worker:", manager.workerPath);

  const spawnedAt = Date.now();
  manager.spawn();

  await manager.waitForReady(READY_LIMIT_MS);
  const readyMs = Date.now() - spawnedAt;
  console.log(`[smoke] worker ready in ${formatMs(readyMs)}`);
  if (readyMs > READY_LIMIT_MS) {
    fail(`worker took ${formatMs(readyMs)} to become ready (limit ${READY_LIMIT_MS})`);
  }
  if (!manager.isReady()) fail("worker never became ready");

  // Sanity check on the JSON-RPC transport itself (no LLM call).
  const pingSentAt = Date.now();
  const pong = await manager.ping();
  const pingMs = Date.now() - pingSentAt;
  console.log(`[smoke] ping round-trip ${formatMs(pingMs)}`);
  if (pong !== "pong") fail(`ping returned ${JSON.stringify(pong)}`);

  const chatSentAt = Date.now();
  const response = await manager.chat("say 'pong'");
  const roundTripMs = Date.now() - chatSentAt;
  console.log(`[smoke] chat round-trip ${formatMs(roundTripMs)}`);
  console.log(`[smoke] response: ${JSON.stringify(response)}`);
  if (!response.toLowerCase().includes("pong")) {
    fail(`response does not contain 'pong': ${JSON.stringify(response)}`);
  }
  if (roundTripMs >= WORKER_ROUND_TRIP_LIMIT_MS) {
    fail(
      `chat round-trip ${formatMs(roundTripMs)} exceeded ${formatMs(WORKER_ROUND_TRIP_LIMIT_MS)}`,
    );
  }

  // Worker must still be alive after the first request.
  const stillAlive = manager.isAlive();
  console.log(`[smoke] worker alive after request: ${stillAlive}`);
  if (!stillAlive) fail("worker died after the first chat request");

  console.log(
    `[smoke] PASS — ready ${formatMs(readyMs)}, chat round-trip ${formatMs(roundTripMs)}`,
  );
}

main()
  .catch((error) => {
    console.error("[smoke] unexpected failure:", error);
    process.exit(1);
  })
  .finally(() => {
    manager.stop();
  });
