import { spawn } from "node:child_process";
import { appendFile, writeFile } from "node:fs/promises";
import { formatEventForLog, type StreamEvent } from "./stream.js";

// Default model - enforced everywhere
export const DEFAULT_MODEL = "opus";

export interface ClaudeRunOptions {
  claudePath?: string;
  prompt: string;
  cwd?: string;
  model?: string;
  jsonSchema?: string;
  logFile?: string;
  onData?: (line: string) => void;
  onProcess?: (handle: { kill: () => void }) => void;
}

export interface ClaudeRunResult {
  output: string;
  durationMs: number;
}

export async function runClaude(
  options: ClaudeRunOptions,
): Promise<ClaudeRunResult> {
  const {
    claudePath = "claude",
    prompt,
    cwd,
    model = DEFAULT_MODEL,
    jsonSchema,
    logFile,
    onData,
    onProcess,
  } = options;

  if (logFile) {
    await writeFile(logFile, "").catch(() => {});
  }

  return new Promise((resolve, reject) => {
    const startTime = Date.now();
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--verbose",
      "--model",
      model,
      "--dangerously-skip-permissions",
    ];

    if (jsonSchema) {
      args.push("--json-schema", jsonSchema);
    }

    args.push(prompt);

    const proc = spawn(claudePath, args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });

    if (onProcess) {
      onProcess({ kill: () => proc.kill() });
    }

    let output = "";
    let buffer = "";

    // Idle timeout - kill if no output for 5 min
    const idleMs = 300 * 1000;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        proc.kill();
        resolve({
          output:
            output +
            '\n{"type":"result","is_error":true,"result":"Idle timeout - no output for ' +
            idleMs / 1000 +
            's"}',
          durationMs: Date.now() - startTime,
        });
      }, idleMs);
    };

    resetIdleTimer();

    const processBuffer = () => {
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (line.trim()) {
          if (onData) {
            onData(line);
          }
          if (logFile) {
            try {
              const event = JSON.parse(line) as StreamEvent;
              const formatted = formatEventForLog(event);
              if (formatted) {
                appendFile(logFile, formatted).catch(() => {});
              }
            } catch {
              appendFile(logFile, line + "\n").catch(() => {});
            }
          }
        }
      }
    };

    proc.stdout.on("data", (data) => {
      resetIdleTimer();
      const str = data.toString();
      output += str;
      buffer += str;
      processBuffer();
    });

    proc.stderr.on("data", (data) => {
      resetIdleTimer();
      const str = data.toString();
      output += str;
      if (logFile) {
        appendFile(logFile, `[stderr] ${str}`).catch(() => {});
      }
    });

    proc.on("close", (code) => {
      if (idleTimer) clearTimeout(idleTimer);
      if (buffer.trim()) {
        if (onData) {
          onData(buffer);
        }
        if (logFile) {
          try {
            const event = JSON.parse(buffer) as StreamEvent;
            const formatted = formatEventForLog(event);
            if (formatted) {
              appendFile(logFile, formatted).catch(() => {});
            }
          } catch {
            appendFile(logFile, buffer + "\n").catch(() => {});
          }
        }
      }
      resolve({
        output,
        durationMs: Date.now() - startTime,
      });
    });

    proc.on("error", (err) => {
      if (idleTimer) clearTimeout(idleTimer);
      reject(err);
    });
  });
}
