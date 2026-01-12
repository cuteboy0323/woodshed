import React, { useState, useEffect } from "react";
import { render, Box, Text, useStdout } from "ink";
import {
  sampleStd,
  mean,
  computeProbabilityBest,
  runsToTargetProbability,
  comparisonConfidence,
  bucketRunEstimate,
  probabilityUncertainty,
  leaderEffectSize,
  type GroupStats,
  type ConfidenceLevel,
} from "./stats.js";

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

type RunOutcome = number | "fail";

interface ActiveLog {
  comboIndex: number;
  comboName: string;
  runNumber: number;
  target: number;
  lines: string[];
  complete: boolean;
  startTime: number;
}

export interface PanelState {
  combos: { name: string; outcomes: RunOutcome[]; target: number }[];
  activeLogs: Map<string, ActiveLog>; // key: "comboIndex-runNumber"
}

interface ComboStats {
  index: number;
  scores: number[];
  mean: number;
  std: number;
}

function computeComboStats(combos: PanelState["combos"]): ComboStats[] {
  return combos.map((combo, i) => {
    const scores = combo.outcomes.filter(
      (o): o is number => typeof o === "number",
    );
    if (scores.length === 0) return { index: i, scores: [], mean: 0, std: 0 };
    return { index: i, scores, mean: mean(scores), std: sampleStd(scores) };
  });
}

interface ComboRowProps {
  combo: PanelState["combos"][0];
  stats: ComboStats;
  probability: number; // Probability this combo is best
  confidence: ConfidenceLevel; // Sample size confidence
  minN: number; // Minimum sample size across groups (for uncertainty)
  isLeader: boolean;
  isActive: boolean;
  nameWidth: number;
  windowStart: number;
  windowEnd: number;
  spinnerFrame: number;
}

function ComboRow({
  combo,
  stats,
  probability,
  confidence,
  minN,
  isLeader,
  isActive,
  nameWidth,
  windowStart,
  windowEnd,
  spinnerFrame,
}: ComboRowProps) {
  const done = combo.outcomes.length;
  const total = combo.target;

  // Progress bar
  const barWidth = 10;
  const filled = Math.min(barWidth, Math.round((done / total) * barWidth));
  const bar = "█".repeat(filled) + "░".repeat(barWidth - filled);

  // Score window - fixed width per slot
  const slotWidth = 2;
  const numSlots = windowEnd - windowStart + 1;
  const scoresWidth = numSlots * slotWidth;

  let scoresStr = "";
  const failPositions: number[] = [];

  for (let pos = windowStart; pos <= windowEnd; pos++) {
    if (pos < done) {
      const o = combo.outcomes[pos];
      if (o === "fail") {
        failPositions.push(scoresStr.length);
        scoresStr += "✗ ";
      } else {
        scoresStr += String(o) + " ";
      }
    } else if (pos === done && isActive && done < total) {
      scoresStr += SPINNER[spinnerFrame % SPINNER.length] + " ";
    } else {
      scoresStr += "  ";
    }
  }
  scoresStr = scoresStr.padEnd(scoresWidth);

  // Count - fixed width
  const countStr = `${String(done).padStart(2)} of ${total}`;

  // Mean - fixed width
  const meanStr =
    stats.scores.length > 0 ? stats.mean.toFixed(1).padStart(4) : "   -";

  // Build scores with colored fail markers
  const scoresParts: React.ReactNode[] = [];
  let lastIdx = 0;
  for (const failIdx of failPositions) {
    if (failIdx > lastIdx) {
      scoresParts.push(
        <Text key={`t${lastIdx}`}>{scoresStr.slice(lastIdx, failIdx)}</Text>,
      );
    }
    scoresParts.push(
      <Text key={`f${failIdx}`} color="red">
        {scoresStr.slice(failIdx, failIdx + 2)}
      </Text>,
    );
    lastIdx = failIdx + 2;
  }
  if (lastIdx < scoresStr.length) {
    scoresParts.push(
      <Text key={`t${lastIdx}`}>{scoresStr.slice(lastIdx)}</Text>,
    );
  }

  // Probability display with uncertainty
  let probNode: React.ReactNode = null;
  if (confidence !== "low" && stats.scores.length >= 2) {
    const probPct = Math.round(probability * 100);
    const uncertainty = Math.round(
      probabilityUncertainty(probability, minN) * 100,
    );

    // Color based on probability (90% = marginally significant, 95% = significant)
    let color: "green" | "yellow" | undefined;
    if (probPct >= 95) color = "green";
    else if (probPct >= 90) color = "yellow";

    // Label for leader
    const label =
      isLeader && probPct >= 90
        ? probPct >= 95
          ? " best"
          : " likely best"
        : "";

    // Show ± only if uncertainty is meaningful (≥5%)
    const uncertStr = uncertainty >= 5 ? `±${uncertainty}` : "";

    probNode = (
      <Text color={color} dimColor={!color}>
        {" "}
        {probPct}
        {uncertStr}%{label}
      </Text>
    );
  }

  return (
    <Text>
      {"  "}
      {combo.name.padEnd(nameWidth)} [{bar}] {scoresParts}{" "}
      <Text dimColor>{countStr}</Text> {meanStr}
      {probNode}
    </Text>
  );
}

interface LogPanelProps {
  log: ActiveLog;
  spinnerFrame: number;
  maxLines: number;
}

function truncateLine(line: string, width: number): string {
  if (line.length <= width) return line;
  return line.slice(0, width - 1) + "…";
}

// Render line with paths/hashes extra dim, rest normal dim
function renderLogLine(line: string, contentWidth: number): React.ReactNode {
  const truncated = truncateLine(line, contentWidth);

  // Pattern for paths (starts with / or contains /something) and UUIDs/hashes
  const pathPattern =
    /(?:\/[\w\-.\/]+|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|[a-f0-9]{32,})/gi;

  const parts: React.ReactNode[] = [];
  let lastIndex = 0;
  let match;
  let key = 0;

  while ((match = pathPattern.exec(truncated)) !== null) {
    // Add text before the match (normal dim)
    if (match.index > lastIndex) {
      parts.push(
        <Text key={key++} dimColor>
          {truncated.slice(lastIndex, match.index)}
        </Text>,
      );
    }
    // Add the path/hash (extra dim - using gray)
    parts.push(
      <Text key={key++} color="gray">
        {match[0]}
      </Text>,
    );
    lastIndex = match.index + match[0].length;
  }

  // Add remaining text
  if (lastIndex < truncated.length) {
    parts.push(
      <Text key={key++} dimColor>
        {truncated.slice(lastIndex)}
      </Text>,
    );
  }

  return parts.length > 0 ? parts : <Text dimColor>{truncated}</Text>;
}

function LogPanel({ log, spinnerFrame, maxLines }: LogPanelProps) {
  const { stdout } = useStdout();
  const termWidth = stdout?.columns || 80;
  const contentWidth = termWidth - 4; // Account for "│ " prefix and margin

  const visibleLines = log.lines.slice(-maxLines);

  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>
        ┌ {log.comboName} · run {log.runNumber} of {log.target}
      </Text>
      {visibleLines.map((line, i) => (
        <Text key={i}>│ {renderLogLine(line, contentWidth)}</Text>
      ))}
      <Text>
        └
        {log.complete ? (
          ""
        ) : (
          <Text dimColor> {SPINNER[spinnerFrame % SPINNER.length]}</Text>
        )}
      </Text>
    </Box>
  );
}

interface BenchPanelProps {
  state: PanelState;
  fixture: string;
}

function BenchPanel({ state, fixture }: BenchPanelProps) {
  const [spinnerFrame, setSpinnerFrame] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setSpinnerFrame((f) => f + 1);
    }, 100);
    return () => clearInterval(interval);
  }, []);

  const allStats = computeComboStats(state.combos);
  const nameWidth = Math.max(...state.combos.map((c) => c.name.length), 1);

  // Convert to GroupStats for probability calculations
  const groupStats: GroupStats[] = allStats.map((s) => ({
    n: s.scores.length,
    mean: s.mean,
    std: s.std,
    scores: s.scores,
  }));

  // Compute probability each combo is best
  const probabilities = computeProbabilityBest(groupStats);

  // Sort by probability (descending)
  const sortedIndices = probabilities
    .map((p, i) => ({ index: i, prob: p }))
    .sort((a, b) => b.prob - a.prob)
    .map((s) => s.index);

  // Find leader index (highest probability)
  const leaderIndex = sortedIndices[0];
  const leaderStats =
    leaderIndex !== undefined ? groupStats[leaderIndex] : null;
  const otherStats = leaderStats
    ? groupStats.filter((_, i) => i !== leaderIndex)
    : [];

  // Compute runs to 95% confidence for leader
  const leaderRunsToConfidence = leaderStats
    ? runsToTargetProbability(leaderStats, otherStats, 0.95)
    : 0;

  // Compute overall confidence level based on minimum sample size
  const confidence = comparisonConfidence(groupStats);

  // Score window bounds
  const counts = state.combos.map((c) => c.outcomes.length);
  const minCount = Math.min(...counts);
  const maxCount = Math.max(...counts);
  const windowStart = Math.max(0, minCount - 3);
  const windowEnd = maxCount;

  // Sample size for footer
  const minN = Math.min(...groupStats.map((g) => g.n));
  const leaderProb =
    leaderIndex !== undefined ? probabilities[leaderIndex] || 0 : 0;

  // Compute effect size for footer context
  const effect = leaderStats ? leaderEffectSize(leaderStats, otherStats) : null;

  // Footer text
  let footerText = "";
  if (minN < 5) {
    // No footer until we have enough data
  } else if (leaderProb >= 0.95) {
    const effectNote =
      effect?.magnitude === "large"
        ? "large effect"
        : effect?.magnitude === "medium"
          ? "medium effect"
          : "";
    footerText = effectNote
      ? `n=${minN} each • likely winner • ${effectNote}`
      : `n=${minN} each • likely winner`;
  } else {
    const bucketed = bucketRunEstimate(leaderRunsToConfidence);
    if (bucketed > 0 && isFinite(bucketed)) {
      footerText = `n=${minN} each • ~${bucketed} more runs to reach 95%`;
    } else if (!isFinite(bucketed) || bucketed === 0) {
      // Explain why it's too close
      if (effect?.magnitude === "negligible") {
        footerText = `n=${minN} each • difference too small to matter`;
      } else if (effect?.magnitude === "small") {
        footerText = `n=${minN} each • small effect • may need 100+ runs`;
      } else {
        footerText = `n=${minN} each • too close to call`;
      }
    }
  }

  // Calculate max lines per log panel
  const termRows = process.stdout.rows || 40;
  const activeLogs = Array.from(state.activeLogs.values());
  // Reserve space for: stats panel + header + footer + margins between panels
  const reservedLines = state.combos.length + 8 + activeLogs.length * 4;
  const availableForContent = termRows - reservedLines;
  const maxLinesPerPanel = Math.max(
    4,
    Math.floor(availableForContent / Math.max(1, activeLogs.length)),
  );

  return (
    <Box flexDirection="column">
      <Text> </Text>
      {sortedIndices.map((i) => {
        const combo = state.combos[i]!;
        const stats = allStats[i]!;
        const probability = probabilities[i] || 0;
        return (
          <ComboRow
            key={combo.name}
            combo={combo}
            stats={stats}
            probability={probability}
            confidence={confidence}
            minN={minN}
            isLeader={i === leaderIndex}
            isActive={Array.from(state.activeLogs.values()).some(
              (l) => l.comboIndex === i,
            )}
            nameWidth={nameWidth}
            windowStart={windowStart}
            windowEnd={windowEnd}
            spinnerFrame={spinnerFrame}
          />
        );
      })}
      {footerText && <Text> </Text>}
      {footerText && <Text dimColor> {footerText}</Text>}
      {activeLogs.map((log) => (
        <LogPanel
          key={`${log.comboIndex}-${log.runNumber}`}
          log={log}
          spinnerFrame={spinnerFrame}
          maxLines={maxLinesPerPanel}
        />
      ))}
    </Box>
  );
}

export interface PanelController {
  update: (state: PanelState) => void;
  unmount: () => void;
}

export function renderPanel(
  fixture: string,
  initialState: PanelState,
): PanelController {
  let currentState = {
    ...initialState,
    activeLogs: new Map(initialState.activeLogs),
  };

  const instance = render(
    <BenchPanel state={currentState} fixture={fixture} />,
  );

  return {
    update: (state: PanelState) => {
      currentState = {
        ...state,
        activeLogs: new Map(state.activeLogs),
      };
      instance.rerender(<BenchPanel state={currentState} fixture={fixture} />);
    },
    unmount: () => {
      instance.unmount();
    },
  };
}
