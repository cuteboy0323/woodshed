import { runClaude } from "./claude.js";

export interface JudgeResult {
  score: number;
  reason: string;
}

const JUDGE_PROMPT = `Evaluate the files in this directory against these criteria:

{evalCriteria}`;

const JUDGE_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    score: { type: "integer" },
    reason: { type: "string" },
  },
  required: ["score", "reason"],
});

export async function judgeResult(
  evalCriteria: string,
  claudePath: string = "claude",
  workspaceDir?: string,
  logFile?: string,
): Promise<JudgeResult> {
  const prompt = JUDGE_PROMPT.replace("{evalCriteria}", evalCriteria);

  const result = await runClaude({
    claudePath,
    prompt,
    cwd: workspaceDir,
    jsonSchema: JUDGE_SCHEMA,
    logFile,
  });

  // Parse stream-json to find result event with structured_output
  const output = result.output;
  const lines = output.split("\n").filter((l) => l.trim());
  for (const line of lines) {
    try {
      const event = JSON.parse(line) as {
        type?: string;
        is_error?: boolean;
        structured_output?: { score: number; reason: string };
      };
      if (event.type === "result") {
        if (event.is_error || !event.structured_output) {
          throw new Error(`Judge error: ${line}`);
        }
        return {
          score: event.structured_output.score,
          reason: event.structured_output.reason,
        };
      }
    } catch {
      // Skip non-JSON lines
    }
  }
  throw new Error(`No result event found in judge output`);
}
