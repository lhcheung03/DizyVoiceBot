import { spawn } from "node:child_process";

export type FallbackRunner = (message: string) => Promise<string>;

export interface HermesFallbackOptions {
  command?: string;
  timeoutMs?: number;
  logger?: Pick<Console, "error">;
}

/** Slow reliability path used while the persistent worker is unavailable. */
export function createHermesFallback(
  options: HermesFallbackOptions = {},
): FallbackRunner {
  const command = options.command ?? "hermes";
  const timeoutMs = options.timeoutMs ?? 30_000;
  const logger = options.logger ?? console;

  return (message: string) =>
    new Promise<string>((resolve, reject) => {
      const child = spawn(command, ["chat", "-q", message, "-Q"], {
        stdio: ["ignore", "pipe", "pipe"],
        // hermes chat is a Python CLI; with a pipe stdout it block-buffers its
        // reply and it never reaches us (30s timeout, empty response). Force
        // line-buffering so the reply is delivered as soon as it is written.
        env: { ...process.env, PYTHONUNBUFFERED: "1" },
      });
      let stdout = "";
      let stderr = "";
      let settled = false;

      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(stdout.trim());
      };

      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish(new Error(`Hermes fallback timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref();

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
        logger.error(`[hermes fallback] ${chunk.trimEnd()}`);
      });
      child.once("error", (error) => finish(error));
      child.once("close", (code, signal) => {
        if (code === 0 && stdout.trim()) finish();
        else {
          finish(
            new Error(
              `Hermes fallback exited ${signal ?? code}: ${stderr.trim() || "no response"}`,
            ),
          );
        }
      });
    });
}
