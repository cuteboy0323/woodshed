#!/usr/bin/env node

import { readdir, mkdir, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { confirm, checkbox, input } from "@inquirer/prompts";
import { initProject } from "./init.js";
import { runBench, discoverCombos, type BenchResult } from "./index.js";
import {
  computeProbabilityBest,
  runsToTargetProbability,
  verdictFromProbability,
  comparisonConfidence,
  bucketRunEstimate,
  probabilityUncertainty,
  leaderEffectSize,
  type GroupStats,
  type VerdictLevel,
  type ConfidenceLevel,
  type EffectMagnitude,
} from "./stats.js";
import { renderPanel, type PanelState } from "./panel.js";
import {
  NAME_PATTERN,
  SKILL_BASELINE,
  SKILL_EXPERIMENT,
  FIXTURE_PROMPT,
  FIXTURE_EVAL,
} from "./example.js";

const DIM = "\x1B[2m";
const RESET = "\x1B[0m";
const CYAN = "\x1B[36m";
const GREEN = "\x1B[32m";
const YELLOW = "\x1B[33m";
const RED = "\x1B[31m";

interface CliArgs {
  fixtures: string[];
  runs: number;
  cacheOnly: boolean;
  reset: boolean;
  reeval: boolean;
}

type RunOutcome = number | "fail";

interface RunOption {
  runs: number;
  label: string;
}

interface VerdictResult {
  hasWinner: boolean;
  leaderName: string;
  options: RunOption[];
}

async function parseArgs(args: string[]): Promise<CliArgs> {
  let runs = 10;
  let cacheOnly = false;
  let reset = false;
  let reeval = false;
  const fixtures: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--runs" && args[i + 1]) {
      runs = parseInt(args[i + 1]!, 10);
      i++;
    } else if (arg === "--cache-only") {
      cacheOnly = true;
    } else if (arg === "--reset") {
      reset = true;
    } else if (arg === "--reeval") {
      reeval = true;
    } else if (!arg?.startsWith("-")) {
      fixtures.push(arg!);
    }
  }

  if (fixtures.length === 0) {
    let entries;
    try {
      entries = await readdir("./fixtures", { withFileTypes: true });
    } catch {
      console.error(`${DIM}No fixtures/ folder found.${RESET}`);
      console.error("");
      console.error(`${DIM}To create a new workspace:${RESET}`);
      console.error(`  ${CYAN}npx woodshed create${RESET} my-idea`);
      console.error(`  ${CYAN}cd${RESET} my-idea`);
      console.error(`  ${CYAN}npx woodshed${RESET}`);
      console.error("");
      process.exit(1);
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith("_")) {
        fixtures.push(entry.name);
      }
    }
  }

  if (fixtures.length === 0) {
    console.error("No fixtures found in ./fixtures");
    process.exit(1);
  }

  return { fixtures, runs, cacheOnly, reset, reeval };
}

async function dirExists(path: string): Promise<boolean> {
  try {
    const s = await stat(path);
    return s.isDirectory();
  } catch {
    return false;
  }
}

async function getSubdirs(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory() && !e.name.startsWith("_"))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

async function getFiles(path: string): Promise<string[]> {
  try {
    const entries = await readdir(path, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && !e.name.startsWith("."))
      .map((e) => e.name);
  } catch {
    return [];
  }
}

async function createSkill(skillName: string): Promise<void> {
  await mkdir(join("./skills", skillName, "baseline"), { recursive: true });
  await mkdir(join("./skills", skillName, "experiment"), { recursive: true });
  await writeFile(
    join("./skills", skillName, "baseline", "SKILL.md"),
    SKILL_BASELINE(skillName),
  );
  await writeFile(
    join("./skills", skillName, "experiment", "SKILL.md"),
    SKILL_EXPERIMENT(skillName),
  );
}

async function createFixture(name: string): Promise<boolean> {
  const skills = await getSubdirs("./skills");
  const assets = await getFiles("./assets");

  let selectedSkills: string[] = [];
  let selectedAssets: string[] = [];

  const ADD_NEW = "__add_new__";
  const skillChoices = [
    ...skills.map((s) => ({ name: s, value: s })),
    { name: `${DIM}Add new Skill...${RESET}`, value: ADD_NEW },
  ];

  const skillSelection = await checkbox({
    message: "Include Skills:",
    choices: skillChoices,
    validate: (items) => items.length > 0 || "Choose at least one Skill",
  });

  if (skillSelection.includes(ADD_NEW)) {
    const newSkillName = await input({
      message: "New Skill name:",
      validate: (v) => {
        if (!v) return "Name is required";
        if (!NAME_PATTERN.test(v)) {
          return "Only lowercase letters, numbers, and hyphens (max 64 chars)";
        }
        if (skills.includes(v)) return "Skill already exists";
        return true;
      },
    });
    await createSkill(newSkillName);
    console.log(`  ${DIM}Created skills/${newSkillName}/${RESET}`);
    selectedSkills = [
      ...skillSelection.filter((s) => s !== ADD_NEW),
      newSkillName,
    ];
  } else {
    selectedSkills = skillSelection;
  }

  // Ensure at least one actual skill (not just "Add new")
  if (selectedSkills.length === 0) {
    console.log(`${RED}At least one Skill is required.${RESET}`);
    return false;
  }

  if (assets.length > 0) {
    selectedAssets = await checkbox({
      message: "Include assets:",
      choices: assets.map((a) => ({ name: a, value: a })),
    });
  }

  // Create fixture directory
  const fixtureDir = join("./fixtures", name);
  await mkdir(fixtureDir, { recursive: true });

  await writeFile(
    join(fixtureDir, "prompt.md"),
    FIXTURE_PROMPT(selectedSkills, selectedAssets),
  );
  await writeFile(join(fixtureDir, "eval.md"), FIXTURE_EVAL);

  console.log("");
  console.log(`Created ${CYAN}fixtures/${name}/${RESET}`);
  console.log(`  ${DIM}prompt.md${RESET} - edit this to define the task`);
  console.log(`  ${DIM}eval.md${RESET} - edit this to define scoring`);
  console.log("");

  return true;
}

async function validateFixtures(fixtures: string[]): Promise<string[]> {
  const hasFixturesDir = await dirExists("./fixtures");

  if (!hasFixturesDir) {
    // No fixtures/ at all - suggest create command
    const name = fixtures[0] || "my-idea";
    console.error(`${DIM}No fixtures/ folder found.${RESET}`);
    console.error("");
    console.error(`${DIM}Did you mean to create a new project?${RESET}`);
    console.error(`  ${CYAN}npx woodshed create ${name}${RESET}`);
    console.error("");
    process.exit(1);
  }

  const validFixtures: string[] = [];

  for (const fixture of fixtures) {
    const fixtureDir = join("./fixtures", fixture);
    const exists = await dirExists(fixtureDir);

    if (!exists) {
      if (!NAME_PATTERN.test(fixture)) {
        console.error(
          `${RED}Invalid fixture name '${fixture}'. Use only lowercase letters, numbers, and hyphens (max 64 chars).${RESET}`,
        );
        continue;
      }

      console.log(`${DIM}Fixture '${fixture}' doesn't exist.${RESET}`);
      const shouldCreate = await confirm({
        message: `Create fixture '${fixture}'?`,
        default: true,
      });

      if (shouldCreate) {
        await createFixture(fixture);
        // Don't add to validFixtures - user needs to edit prompt.md first
        console.log(
          `${DIM}Edit the prompt.md and eval.md files, then run again.${RESET}`,
        );
      }
    } else {
      validFixtures.push(fixture);
    }
  }

  return validFixtures;
}

// Shared computation for both live panel and final verdict
interface ComboRow {
  name: string;
  scores: number[];
  mean: number;
  std: number;
  probability: number; // Probability this combo is best
  verdict: VerdictLevel;
  runsToConfidence: number; // Runs needed for 95% confidence
}

interface ComputedStats {
  rows: ComboRow[];
  leader: ComboRow | null;
  verdict: VerdictLevel;
  runOptions: RunOption[];
  confidence: ConfidenceLevel;
}

function computeStats(
  combos: { name: string; scores: number[]; mean: number; std: number }[],
): ComputedStats {
  if (combos.length === 0) {
    return {
      rows: [],
      leader: null,
      verdict: "insufficient",
      runOptions: [],
      confidence: "low",
    };
  }

  // Convert to GroupStats
  const groupStats: GroupStats[] = combos.map((c) => ({
    n: c.scores.length,
    mean: c.mean,
    std: c.std,
    scores: c.scores,
  }));

  // Compute probability each combo is best
  const probabilities = computeProbabilityBest(groupStats);

  // Sort by probability (descending)
  const indexed = combos.map((c, i) => ({
    combo: c,
    prob: probabilities[i]!,
    index: i,
  }));
  indexed.sort((a, b) => b.prob - a.prob);

  const leaderIndex = indexed[0]?.index ?? 0;
  const leaderStats = groupStats[leaderIndex]!;
  const otherStats = groupStats.filter((_, i) => i !== leaderIndex);
  const leaderRunsToConfidence = runsToTargetProbability(
    leaderStats,
    otherStats,
    0.95,
  );

  const rows: ComboRow[] = indexed.map(({ combo, prob, index }) => {
    const n = combo.scores.length;
    const verdict = verdictFromProbability(prob, n);

    // Only show runs-to-confidence for the leader
    const runsToConf = index === leaderIndex ? leaderRunsToConfidence : 0;

    return {
      ...combo,
      probability: prob,
      verdict,
      runsToConfidence: runsToConf,
    };
  });

  // Determine overall verdict from leader
  const leaderProb = probabilities[leaderIndex]!;
  const minN = Math.min(...combos.map((c) => c.scores.length));
  const overallVerdict = verdictFromProbability(leaderProb, minN);

  // Build run options from runs-to-confidence (bucketed to avoid false precision)
  const runOptions: RunOption[] = [];
  const bucketed = bucketRunEstimate(leaderRunsToConfidence);
  if (bucketed > 0 && isFinite(bucketed)) {
    runOptions.push({ runs: bucketed, label: "" });
  }

  // Compute confidence level
  const confidence = comparisonConfidence(groupStats);

  return {
    rows,
    leader: rows[0] || null,
    verdict: overallVerdict,
    runOptions,
    confidence,
  };
}

/** Compute verdict without printing (live panel already shows results) */
function computeVerdict(result: BenchResult): VerdictResult {
  const combos = Object.entries(result.combos).map(([name, r]) => ({
    name,
    scores: r.scores,
    mean: r.mean,
    std: r.std,
  }));

  if (combos.length === 0) {
    return { hasWinner: true, leaderName: "", options: [] };
  }

  const stats = computeStats(combos);
  return {
    hasWinner: stats.verdict === "winner",
    leaderName: stats.leader?.name || "",
    options: stats.runOptions,
  };
}

async function prompt(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase());
    });
  });
}

async function selectMenu(
  options: { label: string; value: number | null }[],
): Promise<number | null> {
  // Fallback for non-TTY (piped input)
  if (!process.stdin.isTTY) {
    for (let i = 0; i < options.length; i++) {
      console.log(`  [${i + 1}] ${options[i]!.label}`);
    }
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    const answer = await new Promise<string>((resolve) => {
      rl.question("> ", (a) => {
        rl.close();
        resolve(a.trim());
      });
    });
    if (answer === "n" || answer === "") return null;
    const idx = parseInt(answer, 10) - 1;
    return idx >= 0 && idx < options.length ? options[idx]!.value : null;
  }

  let selected = 0;

  const render = () => {
    process.stdout.write(`\x1B[${options.length}A`);
    for (let i = 0; i < options.length; i++) {
      const prefix = i === selected ? `${CYAN}▸${RESET}` : " ";
      const label =
        i === selected
          ? `${CYAN}${options[i]!.label}${RESET}`
          : options[i]!.label;
      process.stdout.write(`\x1B[2K${prefix} ${label}\n`);
    }
  };

  // Initial render
  for (let i = 0; i < options.length; i++) {
    const prefix = i === 0 ? `${CYAN}▸${RESET}` : " ";
    const label =
      i === 0 ? `${CYAN}${options[i]!.label}${RESET}` : options[i]!.label;
    console.log(`${prefix} ${label}`);
  }

  return new Promise((resolve) => {
    process.stdin.setRawMode(true);
    process.stdin.resume();

    const onKey = (key: Buffer) => {
      const str = key.toString();

      if (str === "\x1B[A") {
        // Up arrow
        selected = (selected - 1 + options.length) % options.length;
        render();
      } else if (str === "\x1B[B") {
        // Down arrow
        selected = (selected + 1) % options.length;
        render();
      } else if (str === "\r" || str === "\n") {
        // Enter
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.removeListener("data", onKey);
        resolve(options[selected]!.value);
      } else if (str === "\x03") {
        // Ctrl+C
        process.stdin.setRawMode(false);
        process.exit(0);
      } else if (str === "q" || str === "n") {
        // q or n to quit
        process.stdin.setRawMode(false);
        process.stdin.pause();
        process.stdin.removeListener("data", onKey);
        resolve(null);
      }
    };

    process.stdin.on("data", onKey);
  });
}

async function runFixture(
  fixture: string,
  runs: number,
  cacheOnly: boolean,
  reset: boolean = false,
  reeval: boolean = false,
): Promise<BenchResult> {
  const discovery = await discoverCombos(fixture, "./fixtures", "./skills");

  if (cacheOnly) {
    return await runBench(fixture, {
      fixturesDir: "./fixtures",
      skillsDir: "./skills",
      assetsDir: "./assets",
      resultsDir: "./results",
      runs,
      cacheOnly: true,
      reset,
      reeval,
      discovery,
    });
  }

  const panelState: PanelState = {
    combos: discovery.combos.map((c) => ({
      name: c.name,
      outcomes: [],
      target: runs,
    })),
    activeLogs: new Map(),
  };

  const panelController = renderPanel(fixture, panelState);

  try {
    const result = await runBench(fixture, {
      fixturesDir: "./fixtures",
      skillsDir: "./skills",
      assetsDir: "./assets",
      resultsDir: "./results",
      runs,
      reset,
      reeval,
      discovery,
      onRunStart: (comboIndex, runNumber) => {
        const combo = discovery.combos[comboIndex]!;
        const key = `${comboIndex}-${runNumber}`;
        panelState.activeLogs.set(key, {
          comboIndex,
          comboName: combo.name,
          runNumber,
          target: runs,
          lines: [],
          complete: false,
          startTime: Date.now(),
        });
        panelController.update({
          ...panelState,
          activeLogs: new Map(panelState.activeLogs),
        });
      },
      onStreamLine: (comboIndex, line) => {
        const outputLines = extractVerboseOutput(line);
        // Find active log for this combo
        const log = Array.from(panelState.activeLogs.values()).find(
          (l) => l.comboIndex === comboIndex,
        );
        if (log && outputLines.length > 0) {
          for (const text of outputLines) {
            log.lines.push(text);
          }
          // Keep last N lines per panel
          const maxLines =
            Math.floor(
              (process.stdout.rows || 40) /
                Math.max(1, panelState.activeLogs.size),
            ) - 6;
          if (log.lines.length > Math.max(5, maxLines)) {
            log.lines = log.lines.slice(-Math.max(5, maxLines));
          }
          panelController.update({
            ...panelState,
            activeLogs: new Map(panelState.activeLogs),
          });
        }
      },
      onRunComplete: (comboIndex, runNumber) => {
        const key = `${comboIndex}-${runNumber}`;
        const log = panelState.activeLogs.get(key);
        const elapsed = log ? Date.now() - log.startTime : 0;
        const linger = elapsed > 1000 ? Math.min(elapsed * 0.25, 2500) : 0;
        setTimeout(() => {
          panelState.activeLogs.delete(key);
          panelController.update({
            ...panelState,
            activeLogs: new Map(panelState.activeLogs),
          });
        }, linger);
      },
      onProgress: (_fixture, combos) => {
        for (let i = 0; i < discovery.combos.length; i++) {
          const combo = discovery.combos[i]!;
          const data = combos[combo.name];
          if (data) {
            const outcomes: (number | "fail")[] = data.results.map((r) =>
              r.status === "ok" && r.score !== undefined ? r.score : "fail",
            );
            panelState.combos[i]!.outcomes = outcomes;

            // Add score to log panel
            const log = Array.from(panelState.activeLogs.values()).find(
              (l) => l.comboIndex === i && l.runNumber === data.results.length,
            );
            const lastResult = data.results[data.results.length - 1];
            if (log && lastResult) {
              const scoreText =
                lastResult.status === "ok" && lastResult.score !== undefined
                  ? `Score: ${lastResult.score}`
                  : "Failed";
              const reasonText =
                lastResult.status === "ok" && lastResult.reason
                  ? lastResult.reason
                  : lastResult.status === "fail" && lastResult.error
                    ? lastResult.error
                    : "";
              log.lines.push("");
              log.lines.push(`\x1B[36m${scoreText}\x1B[0m`);
              if (reasonText) {
                log.lines.push(reasonText);
              }
              log.complete = true;
            }
          }
        }
        panelController.update({
          ...panelState,
          activeLogs: new Map(panelState.activeLogs),
        });
      },
    });

    panelState.activeLogs.clear();
    panelController.update({
      ...panelState,
      activeLogs: new Map(panelState.activeLogs),
    });

    return result;
  } finally {
    // Linger for a moment so user can see final scores
    await new Promise((resolve) => setTimeout(resolve, 2000));
    panelController.unmount();
  }
}

// Extract verbose output from a stream JSON line
export function extractVerboseOutput(jsonLine: string): string[] {
  const lines: string[] = [];
  try {
    const event = JSON.parse(jsonLine);

    // Assistant message with content
    if (event.type === "assistant" && event.message?.content) {
      for (const content of event.message.content) {
        if (content.type === "text" && content.text) {
          // Include all text lines
          const textLines = content.text.trim().split("\n");
          for (const line of textLines) {
            if (line.trim()) {
              lines.push(line);
            }
          }
        } else if (content.type === "tool_use") {
          // Show tool being called - clean format
          const toolName = content.name || "unknown";
          let detail = "";
          if (content.input) {
            if (toolName === "Bash" && content.input.command) {
              detail = content.input.command;
            } else if (toolName === "Read" && content.input.file_path) {
              detail = content.input.file_path;
            } else if (toolName === "Write" && content.input.file_path) {
              detail = content.input.file_path;
            } else if (toolName === "Edit" && content.input.file_path) {
              detail = content.input.file_path;
            } else if (toolName === "Glob" && content.input.pattern) {
              detail = content.input.pattern;
            } else if (toolName === "Grep" && content.input.pattern) {
              detail = content.input.pattern;
            } else if (toolName === "Task" && content.input.description) {
              detail = content.input.description;
            } else if (toolName === "Skill" && content.input.skill) {
              detail = content.input.skill;
            }
          }
          lines.push(detail ? `${toolName}: ${detail}` : toolName);
        }
      }
    }

    // Tool results
    if (event.type === "user" && event.message?.content) {
      for (const content of event.message.content) {
        if (content.type === "tool_result") {
          const resultText =
            typeof content.content === "string"
              ? content.content
              : Array.isArray(content.content)
                ? content.content
                    .map((c: { text?: string }) => c.text || "")
                    .join("")
                : "";

          if (resultText) {
            // Show each line of the result
            const resultLines = resultText.trim().split("\n");
            for (const line of resultLines) {
              if (line.trim()) {
                lines.push(`  ${line}`);
              }
            }
          }
        }
      }
    }
  } catch {
    // Not valid JSON, ignore
  }
  return lines;
}

function printHelp(): void {
  console.log(`
shed - Minimal runner and eval framework for Claude Skills.

Usage:
  shed [options] [fixture...]     Run benchmarks
  shed create <folder>            Create a new project
  shed help                       Show this help

Options:
  --runs <n>        Number of runs per combo (default: 10)
  --cache-only      Only show cached results, don't run new tests
  --reset           Archive existing results and start fresh
  --reeval          Re-evaluate existing workspaces with current eval.md

Examples:
  shed                            Run all fixtures
  shed my-fixture                 Run specific fixture
  shed --runs 20 my-fixture       Run with 20 iterations
  shed create my-project          Create new project folder
`);
}

async function main() {
  const rawArgs = process.argv.slice(2);

  // Handle commands
  if (rawArgs[0] === "help" || rawArgs[0] === "--help" || rawArgs[0] === "-h") {
    printHelp();
    return;
  }

  if (rawArgs[0] === "create") {
    const targetDir = rawArgs[1];
    if (!targetDir) {
      console.error("Usage: shed create <folder>");
      process.exit(1);
    }
    await initProject(targetDir);
    return;
  }

  const args = await parseArgs(rawArgs);

  // Check if user specified explicit fixtures (vs auto-discovery)
  const runsIndex = rawArgs.indexOf("--runs");
  const explicitFixtures = rawArgs.filter(
    (a) =>
      !a.startsWith("-") && (runsIndex === -1 || a !== rawArgs[runsIndex + 1]),
  );
  if (explicitFixtures.length > 0) {
    const validFixtures = await validateFixtures(args.fixtures);
    if (validFixtures.length === 0) {
      return; // User created fixtures but needs to edit them
    }
    args.fixtures = validFixtures;
  }

  for (let i = 0; i < args.fixtures.length; i++) {
    const fixture = args.fixtures[i]!;
    let runs = args.runs;
    let reset = args.reset;

    if (args.fixtures.length > 1) {
      console.log("");
      console.log(`${DIM}#${RESET} ${fixture}`);
    }

    while (true) {
      const result = await runFixture(
        fixture,
        runs,
        args.cacheOnly,
        reset,
        args.reeval,
      );
      reset = false; // Only reset on first iteration
      const verdict = computeVerdict(result);

      if (verdict.hasWinner) {
        console.log("");
        break;
      }

      if (verdict.options.length === 0) {
        console.log(
          `${DIM}  Pick any — differences are negligible or would need impractical sample sizes.${RESET}`,
        );
        console.log("");
        break;
      }

      // Build menu options
      console.log("");
      const menuOptions: { label: string; value: number | null }[] =
        verdict.options.map((opt) => ({
          label: `+${opt.runs} runs`,
          value: opt.runs,
        }));
      menuOptions.push({ label: `${DIM}stop${RESET}`, value: null });

      const choice = await selectMenu(menuOptions);

      if (choice === null) {
        console.log("");
        break;
      }

      runs += choice;
      args.cacheOnly = false;
    }
  }
}

main().catch((err) => {
  if (err?.name === "ExitPromptError") {
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});
