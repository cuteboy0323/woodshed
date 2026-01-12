import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliPath = join(__dirname, "..", "dist", "cli.js");
const rootDir = join(__dirname, "root");

function stripAnsi(str: string): string {
  return str.replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "");
}

function runCli(fixture: string, runs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      "node",
      [cliPath, fixture, "--runs", String(runs), "--no-pause", "--cache-only"],
      {
        cwd: rootDir,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";

    proc.stdout.on("data", (data) => {
      stdout += data.toString();
    });
    proc.stderr.on("data", (data) => {
      stderr += data.toString();
    });

    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`CLI exited with code ${code}: ${stderr}`));
      } else {
        resolve(stripAnsi(stdout));
      }
    });

    proc.on("error", reject);
  });
}

describe("bench cli", () => {
  it("simple-check", async () => {
    const output = await runCli("simple-check", 1);
    expect(output).toMatchInlineSnapshot(`
      "
      "
    `);
  });

  it("multi-skill-check", async () => {
    const output = await runCli("multi-skill-check", 1);
    expect(output).toMatchInlineSnapshot(`
      "
      "
    `);
  });
});
