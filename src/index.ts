import {
  mkdir,
  readFile,
  readdir,
  cp,
  writeFile,
  symlink,
  realpath,
  rm,
  unlink,
  lstat,
} from "node:fs/promises";
import { runClaude } from "./claude.js";
import { join, resolve } from "node:path";
import { computeComboHash, computeFixtureHash } from "./hash.js";
import { welchTTest, sampleStd, mean as computeMean } from "./stats.js";
import {
  getResultsDir,
  loadExistingResults,
  saveRunResult,
  type RunResult,
} from "./results.js";
import { judgeResult } from "./judge.js";
import { parseStreamEvents, type StreamEvent } from "./stream.js";

export interface ComboData {
  results: RunResult[];
  hash: string;
}

export interface BenchOptions {
  fixturesDir: string;
  skillsDir: string;
  assetsDir: string;
  resultsDir: string;
  runs: number;
  claudePath?: string;
  cacheOnly?: boolean;
  reset?: boolean;
  reeval?: boolean;
  discovery?: DiscoverResult;
  onProgress?: (fixture: string, combos: Record<string, ComboData>) => void;
  onStreamLine?: (comboIndex: number, line: string) => void;
  onRunStart?: (comboIndex: number, runNumber: number) => void;
  onRunComplete?: (comboIndex: number, runNumber: number) => void;
}

export interface SkillVariant {
  name: string;
  variant: string;
}

export interface ComboInfo {
  name: string;
  skills: SkillVariant[];
}

export interface DiscoverResult {
  skills: string[];
  combos: ComboInfo[];
  prompt: string;
}

export interface ComboResult {
  runs: number;
  ok: number;
  fail: number;
  mean: number;
  std: number;
  scores: number[];
  hash: string;
}

export interface BenchResult {
  fixture: string;
  combos: Record<string, ComboResult>;
}

interface FixtureConfig {
  skills: string[];
  assets: string[];
  prompt: string;
}

interface RunOutcome {
  status: "ok" | "fail";
  score?: number;
  reason?: string;
  error?: string;
  durationMs: number;
}

function parseYamlFrontmatter(content: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const match = content.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) {
    return { frontmatter: {}, body: content };
  }

  const [, yamlStr, body] = match;
  const frontmatter: Record<string, unknown> = {};

  // Simple YAML parsing (handles basic cases)
  const lines = yamlStr.split("\n");
  let currentKey = "";
  let inArray = false;
  let arrayItems: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith("- ")) {
      if (inArray) {
        arrayItems.push(trimmed.slice(2).trim());
      }
    } else if (trimmed.includes(":")) {
      if (inArray && currentKey) {
        frontmatter[currentKey] = arrayItems;
        arrayItems = [];
        inArray = false;
      }

      const colonIndex = trimmed.indexOf(":");
      const key = trimmed.slice(0, colonIndex).trim();
      const value = trimmed.slice(colonIndex + 1).trim();

      if (value === "") {
        // Could be object or array
        currentKey = key;
        inArray = true;
        arrayItems = [];
      } else {
        frontmatter[key] = isNaN(Number(value)) ? value : Number(value);
      }
    }
  }

  if (inArray && currentKey) {
    frontmatter[currentKey] = arrayItems;
  }

  return { frontmatter, body };
}

async function parseFixture(fixtureDir: string): Promise<FixtureConfig> {
  const promptPath = join(fixtureDir, "prompt.md");
  const content = await readFile(promptPath, "utf-8");
  const { frontmatter, body } = parseYamlFrontmatter(content);

  return {
    skills: (frontmatter.skills as string[]) || [],
    assets: (frontmatter.assets as string[]) || [],
    prompt: body.trim(),
  };
}

async function findSkillVariants(
  skillsDir: string,
  skillName: string,
): Promise<string[]> {
  const skillDir = join(skillsDir, skillName);
  const entries = await readdir(skillDir, { withFileTypes: true });

  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith("_"))
    .map((e) => e.name);
}

function checkSkillInvoked(
  events: StreamEvent[],
  expectedSkill: string,
): boolean {
  for (const event of events) {
    // Check for Skill tool_use
    if (event.type === "assistant" && event.message?.content) {
      for (const content of event.message.content) {
        if (content.type === "tool_use" && content.name === "Skill") {
          if (content.input?.skill === expectedSkill) {
            // Now check if it succeeded
            const toolUseId = (content as unknown as { id?: string }).id;
            // Look for successful tool result
            for (const resultEvent of events) {
              if (
                resultEvent.tool_use_result?.success &&
                resultEvent.tool_use_result?.commandName === expectedSkill
              ) {
                return true;
              }
            }
          }
        }
      }
    }
  }
  return false;
}

export async function discoverCombos(
  fixture: string,
  fixturesDir: string,
  skillsDir: string,
): Promise<DiscoverResult> {
  const fixtureDir = join(fixturesDir, fixture);
  const config = await parseFixture(fixtureDir);

  const variantEntries = await Promise.all(
    config.skills.map(
      async (skillName) =>
        [skillName, await findSkillVariants(skillsDir, skillName)] as const,
    ),
  );
  const variantsBySkill: Record<string, string[]> =
    Object.fromEntries(variantEntries);

  const combos: ComboInfo[] = [];

  function cartesian(skillIndex: number, current: SkillVariant[]): void {
    if (skillIndex >= config.skills.length) {
      const name = current.map((s) => `${s.name}@${s.variant}`).join(" + ");
      combos.push({ name, skills: [...current] });
      return;
    }
    const skillName = config.skills[skillIndex]!;
    const variants = variantsBySkill[skillName] || [];
    for (const variant of variants) {
      current.push({ name: skillName, variant });
      cartesian(skillIndex + 1, current);
      current.pop();
    }
  }

  cartesian(0, []);

  return { skills: config.skills, combos, prompt: config.prompt };
}

// Shared helper: run judge on a workspace and return result
async function judgeWorkspace(
  workspaceDir: string,
  resultsDir: string,
  runNumber: number,
  evalContent: string,
  claudePath: string,
  baseResult: Partial<RunResult> = {},
): Promise<RunResult> {
  const runPadded = String(runNumber).padStart(3, "0");
  const evalLogFile = join(resultsDir, `run-${runPadded}.eval.log`);
  const absoluteWorkspaceDir = resolve(workspaceDir); // Ensure absolute path

  const judgment = await judgeResult(
    evalContent,
    claudePath,
    absoluteWorkspaceDir,
    evalLogFile,
  );

  return {
    status: "ok",
    score: judgment.score,
    reason: judgment.reason,
    durationMs: baseResult.durationMs ?? 0,
    costUsd: baseResult.costUsd,
  };
}

// Reeval mode: scan existing result directories and re-judge workspaces
async function runReeval(
  fixture: string,
  options: BenchOptions,
  evalContent: string,
  claudePath: string,
): Promise<BenchResult> {
  const fixtureResultsDir = resolve(options.resultsDir, fixture);
  const results: Record<string, ComboResult> = {};

  // Scan for existing combo directories
  let comboDirs: string[];
  try {
    comboDirs = await readdir(fixtureResultsDir);
  } catch {
    return { fixture, combos: {} };
  }

  // Build combo info: {comboName, hashDir, hashPath, runDirs}
  type ComboInfo = {
    comboName: string;
    hashDir: string;
    hashPath: string;
    runDirs: string[];
  };
  const combos: ComboInfo[] = [];

  for (const comboName of comboDirs) {
    const comboPath = join(fixtureResultsDir, comboName);

    // Skip files, only process directories
    const comboStat = await readdir(comboPath).catch(() => null);
    if (!comboStat) continue;

    // Find hash directories (skip backups like hash.timestamp)
    const hashDirs = comboStat.filter((h) => !h.includes("."));

    // Use the first (or only) hash directory
    const hashDir = hashDirs[0];
    if (!hashDir) continue;

    const hashPath = join(comboPath, hashDir);
    const entries = await readdir(hashPath).catch(() => []);

    // Find run-XXX directories (exclude files like run-001.eval.json, run-001.run.log)
    const runDirs = entries
      .filter((e) => e.startsWith("run-") && !e.includes("."))
      .sort();

    if (runDirs.length > 0) {
      combos.push({ comboName, hashDir, hashPath, runDirs });
    }
  }

  // Delete existing eval files (.eval.json and .eval.log), keep .run.log
  for (const combo of combos) {
    const entries = await readdir(combo.hashPath).catch(() => []);
    for (const entry of entries) {
      if (entry.includes(".eval.")) {
        await unlink(join(combo.hashPath, entry)).catch(() => {});
      }
    }
  }

  // Process each combo's runs sequentially, but combos in parallel
  const comboResults = await Promise.all(
    combos.map(async (combo, comboIndex) => {
      const { comboName, hashDir, hashPath, runDirs } = combo;
      const runResults: RunResult[] = [];

      // Sequential within combo
      for (const runDir of runDirs) {
        const runNumber = parseInt(runDir.replace("run-", ""), 10);
        const workspaceDir = resolve(hashPath, runDir);

        if (options.onRunStart) {
          options.onRunStart(comboIndex, runNumber);
        }

        try {
          const result = await judgeWorkspace(
            workspaceDir,
            hashPath,
            runNumber,
            evalContent,
            claudePath,
          );

          runResults.push(result);

          if (options.onProgress) {
            options.onProgress(fixture, {
              [comboName]: { results: runResults, hash: hashDir },
            });
          }

          await saveRunResult(hashPath, runNumber, result);
        } catch (err) {
          const failResult: RunResult = {
            status: "fail",
            error: err instanceof Error ? err.message : String(err),
            durationMs: 0,
          };
          await saveRunResult(hashPath, runNumber, failResult);
          runResults.push(failResult);
        }

        if (options.onRunComplete) {
          options.onRunComplete(comboIndex, runNumber);
        }
      }

      // Calculate stats for this combo
      const okResults = runResults.filter((r) => r.status === "ok");
      const scores = okResults
        .map((r) => r.score!)
        .filter((s) => s !== undefined);

      return {
        comboName,
        result: {
          runs: runResults.length,
          ok: okResults.length,
          fail: runResults.length - okResults.length,
          mean:
            scores.length > 0
              ? scores.reduce((a, b) => a + b, 0) / scores.length
              : 0,
          std: sampleStd(scores),
          scores,
          hash: hashDir,
        } as ComboResult,
      };
    }),
  );

  // Collect results
  for (const { comboName, result } of comboResults) {
    results[comboName] = result;
  }

  return { fixture, combos: results };
}

export async function runBench(
  fixture: string,
  options: BenchOptions,
): Promise<BenchResult> {
  const fixtureDir = join(options.fixturesDir, fixture);
  const config = await parseFixture(fixtureDir);
  const claudePath = options.claudePath || "claude";
  const evalContent = await readFile(join(fixtureDir, "eval.md"), "utf-8");

  // Reeval mode: scan existing directories and re-judge, skip all preparation
  if (options.reeval) {
    return await runReeval(fixture, options, evalContent, claudePath);
  }

  const discovery =
    options.discovery ??
    (await discoverCombos(fixture, options.fixturesDir, options.skillsDir));
  const combos = discovery.combos;

  const comboData: Record<string, ComboData> = {};
  const comboMeta: Record<string, { hash: string; resultsDir: string }> = {};
  const results: Record<string, ComboResult> = {};
  const fixtureHash = await computeFixtureHash(fixtureDir);

  const comboInitResults = await Promise.all(
    combos.map(async (combo) => {
      const skillDirs = combo.skills.map((s) =>
        join(options.skillsDir, s.name, s.variant),
      );
      const assetDirs = config.assets.map((a) => join(options.assetsDir, a));
      const hash = await computeComboHash(
        fixtureDir,
        skillDirs,
        assetDirs,
        fixtureHash,
      );

      // Reset: delete results for this combo's current hash
      if (options.reset) {
        const hashDir = join(options.resultsDir, fixture, combo.name, hash);
        await rm(hashDir, { recursive: true, force: true }).catch(() => {});
      }

      const resultsDir = await getResultsDir(
        options.resultsDir,
        fixture,
        combo.name,
        hash,
      );
      const existingResults = await loadExistingResults(resultsDir);

      const runsNeeded = Math.max(0, options.runs - existingResults.length);
      if (runsNeeded > 0 && options.cacheOnly) {
        throw new Error(
          `Cache miss: ${combo.name} has ${existingResults.length} runs, need ${options.runs}\n\nRe-run \`npx woodshed\` in that workspace to regenerate results.`,
        );
      }

      return { combo, hash, resultsDir, existingResults, runsNeeded };
    }),
  );

  const runsNeededPerCombo: number[] = [];
  for (const {
    combo,
    hash,
    resultsDir,
    existingResults,
    runsNeeded,
  } of comboInitResults) {
    comboData[combo.name] = { results: existingResults, hash };
    comboMeta[combo.name] = { hash, resultsDir };
    runsNeededPerCombo.push(runsNeeded);
  }

  // Notify initial progress with cached results
  if (options.onProgress) {
    options.onProgress(fixture, comboData);
  }

  // Compute current stats for a combo
  function getComboStats(comboIndex: number): {
    scores: number[];
    mean: number;
  } {
    const results = comboData[combos[comboIndex]!.name]!.results;
    const scores = results
      .filter((r) => r.status === "ok" && r.score !== undefined)
      .map((r) => r.score!);
    const mean =
      scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
    return { scores, mean };
  }

  // Find current leader
  function findLeader(): {
    index: number;
    scores: number[];
    mean: number;
  } | null {
    const stats = combos.map((_, i) => ({ index: i, ...getComboStats(i) }));
    const withScores = stats.filter((s) => s.scores.length > 0);
    if (withScores.length === 0) return null;
    return withScores.reduce((best, s) => (s.mean > best.mean ? s : best));
  }

  // Check if combo is eliminated (p < 0.02 against leader)
  function isEliminated(comboIndex: number): boolean {
    const leader = findLeader();
    if (!leader || comboIndex === leader.index) return false;

    const stats = getComboStats(comboIndex);
    if (stats.scores.length < 2 || leader.scores.length < 2) return false;

    const p = welchTTest(leader.scores, stats.scores);
    return p < 0.02;
  }

  // Check if we have a decisive winner (all non-leaders p < 0.05)
  function hasDecisiveWinner(): boolean {
    if (combos.length <= 1) return false;

    const leader = findLeader();
    if (!leader) return false;

    // Check if all non-leaders have p < 0.05
    for (let i = 0; i < combos.length; i++) {
      if (i === leader.index) continue;
      const stats = getComboStats(i);
      if (stats.scores.length < 2 || leader.scores.length < 2) return false;
      const p = welchTTest(leader.scores, stats.scores);
      if (p >= 0.05) return false;
    }
    return true;
  }

  // Track active processes for cancellation
  const activeProcesses = new Map<number, { kill: () => void }>();
  let cancelled = false;

  function cancelAllRuns() {
    cancelled = true;
    for (const proc of activeProcesses.values()) {
      proc.kill();
    }
    activeProcesses.clear();
  }

  // Execute a single run for a combo
  async function executeRun(comboIndex: number): Promise<void> {
    if (cancelled) return;

    const combo = combos[comboIndex]!;
    const { resultsDir } = comboMeta[combo.name]!;
    const runNumber = comboData[combo.name]!.results.length + 1;

    if (options.onRunStart) {
      options.onRunStart(comboIndex, runNumber);
    }

    const runPadded = String(runNumber).padStart(3, "0");
    const workspaceDir = join(resultsDir, `run-${runPadded}`);
    await mkdir(workspaceDir, { recursive: true });

    // Create log file path for streaming output
    const logFile = join(resultsDir, `run-${runPadded}.run.log`);
    await writeFile(logFile, "");

    let runResult: RunResult;
    let durationMs = 0;

    try {
      // Symlink assets (force overwrite)
      for (const asset of config.assets) {
        const assetPath = join(options.assetsDir, asset);
        const targetPath = await realpath(assetPath);
        const linkPath = join(workspaceDir, asset);
        await unlink(linkPath).catch(() => {});
        await symlink(targetPath, linkPath);
      }

      // Copy skills (force overwrite)
      for (const skill of combo.skills) {
        const skillParentDir = join(options.skillsDir, skill.name);
        const skillSrcDir = join(skillParentDir, skill.variant);
        const skillDestDir = join(
          workspaceDir,
          ".claude",
          "skills",
          skill.name,
        );
        await rm(skillDestDir, { recursive: true, force: true });
        await mkdir(skillDestDir, { recursive: true });

        // First copy files (not dirs) from parent skill folder
        const parentEntries = await readdir(skillParentDir, {
          withFileTypes: true,
        });
        for (const entry of parentEntries) {
          if (entry.isFile()) {
            await cp(
              join(skillParentDir, entry.name),
              join(skillDestDir, entry.name),
            );
          }
        }

        // Then copy variant contents (may override parent files)
        await cp(skillSrcDir, skillDestDir, { recursive: true });
      }

      const claudeRun = await runClaude({
        claudePath,
        prompt: config.prompt,
        cwd: workspaceDir,
        onData: (line) => options.onStreamLine?.(comboIndex, line),
        onProcess: (proc) => activeProcesses.set(comboIndex, proc),
        logFile,
      });

      activeProcesses.delete(comboIndex);

      if (cancelled) return;

      durationMs = claudeRun.durationMs;

      const events = parseStreamEvents(claudeRun.output);

      const missingSkills = combo.skills
        .filter((s) => !checkSkillInvoked(events, s.name))
        .map((s) => s.name);

      if (missingSkills.length > 0) {
        runResult = {
          status: "fail",
          error: `Skills not invoked: ${missingSkills.join(", ")}`,
          durationMs,
        };
      } else {
        const resultEvent = events.find((e) => e.type === "result");
        const costUsd = resultEvent?.total_cost_usd;

        runResult = await judgeWorkspace(
          workspaceDir,
          resultsDir,
          runNumber,
          evalContent,
          claudePath,
          { durationMs, costUsd },
        );
      }
    } catch (err) {
      if (cancelled) return;
      runResult = {
        status: "fail",
        error: err instanceof Error ? err.message : String(err),
        durationMs,
      };
    }

    if (cancelled) return;

    comboData[combo.name]!.results.push(runResult);

    if (options.onProgress) {
      options.onProgress(fixture, comboData);
    }

    await saveRunResult(resultsDir, runNumber, runResult);

    if (options.onRunComplete) {
      options.onRunComplete(comboIndex, runNumber);
    }
  }

  // Parallel execution: run each combo to completion (no early stopping)
  async function runComboLoop(comboIndex: number): Promise<void> {
    while (!cancelled) {
      const currentRuns = comboData[combos[comboIndex]!.name]!.results.length;

      // Stop only when we've reached target runs
      if (currentRuns >= options.runs) break;

      await executeRun(comboIndex);
    }
  }

  // Start all combos in parallel
  const comboPromises = combos.map((_, i) => runComboLoop(i));
  await Promise.all(comboPromises);

  // Calculate final stats for all combos
  for (let comboIndex = 0; comboIndex < combos.length; comboIndex++) {
    const combo = combos[comboIndex]!;
    const { hash } = comboMeta[combo.name]!;
    const allResults = comboData[combo.name]!.results;
    const okResults = allResults.filter((r) => r.status === "ok");
    const scores = okResults
      .map((r) => r.score!)
      .filter((s) => s !== undefined);

    results[combo.name] = {
      runs: allResults.length,
      ok: okResults.length,
      fail: allResults.length - okResults.length,
      mean: computeMean(scores),
      std: sampleStd(scores),
      scores,
      hash,
    };
  }

  return {
    fixture,
    combos: results,
  };
}
