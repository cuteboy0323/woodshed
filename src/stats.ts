/**
 * Statistical functions for benchmark analysis
 *
 * All functions use sample statistics (Bessel's correction: n-1 denominator)
 * for unbiased estimation, which is standard for inferential statistics.
 */

/**
 * Compute mean of an array
 */
export function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((sum, x) => sum + x, 0) / arr.length;
}

/**
 * Compute sample standard deviation (Bessel-corrected, n-1 denominator)
 * This is the unbiased estimator of population std.
 */
export function sampleStd(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  const variance =
    arr.reduce((sum, x) => sum + (x - m) ** 2, 0) / (arr.length - 1);
  return Math.sqrt(variance);
}

/**
 * Compute sample variance (Bessel-corrected)
 */
export function sampleVariance(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = mean(arr);
  return arr.reduce((sum, x) => sum + (x - m) ** 2, 0) / (arr.length - 1);
}

/**
 * Welch's t-test for two independent samples with unequal variances
 * Returns two-tailed p-value
 *
 * This is the proper implementation using:
 * - Sample variances (n-1 denominator)
 * - Welch-Satterthwaite degrees of freedom
 * - Student's t-distribution (not normal approximation)
 */
export function welchTTest(group1: number[], group2: number[]): number {
  if (group1.length < 2 || group2.length < 2) return 1;

  const n1 = group1.length;
  const n2 = group2.length;
  const mean1 = mean(group1);
  const mean2 = mean(group2);
  const var1 = sampleVariance(group1);
  const var2 = sampleVariance(group2);

  // Standard error of the difference
  const se1 = var1 / n1;
  const se2 = var2 / n2;
  const se = Math.sqrt(se1 + se2);

  if (se === 0) return mean1 === mean2 ? 1 : 0;

  // t-statistic
  const t = Math.abs(mean1 - mean2) / se;

  // Welch-Satterthwaite degrees of freedom
  const df = (se1 + se2) ** 2 / (se1 ** 2 / (n1 - 1) + se2 ** 2 / (n2 - 1));

  // Two-tailed p-value from t-distribution
  return tDistributionPValue(t, df);
}

/**
 * Two-tailed p-value from Student's t-distribution
 * Uses the regularized incomplete beta function
 */
function tDistributionPValue(t: number, df: number): number {
  // P(|T| > t) = I_{df/(df+t²)}(df/2, 1/2) for two-tailed test
  const x = df / (df + t * t);
  return regularizedIncompleteBeta(x, df / 2, 0.5);
}

/**
 * Regularized incomplete beta function I_x(a,b)
 * Used for computing t-distribution CDF
 */
function regularizedIncompleteBeta(x: number, a: number, b: number): number {
  if (x === 0) return 0;
  if (x === 1) return 1;

  // Use continued fraction representation
  const bt = Math.exp(
    logGamma(a + b) -
      logGamma(a) -
      logGamma(b) +
      a * Math.log(x) +
      b * Math.log(1 - x),
  );

  // Use symmetry for better convergence
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betaContinuedFraction(x, a, b)) / a;
  } else {
    return 1 - (bt * betaContinuedFraction(1 - x, b, a)) / b;
  }
}

/**
 * Log gamma function using Lanczos approximation
 * Accurate to ~15 decimal places
 */
function logGamma(x: number): number {
  const g = 7;
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];

  if (x < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
  }

  x -= 1;
  let sum = c[0]!;
  for (let i = 1; i < g + 2; i++) {
    sum += c[i]! / (x + i);
  }

  const t = x + g + 0.5;
  return (
    0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(sum)
  );
}

/**
 * Continued fraction expansion for incomplete beta function
 * Uses modified Lentz's algorithm for stability
 */
function betaContinuedFraction(x: number, a: number, b: number): number {
  const maxIter = 200;
  const eps = 1e-14;
  const tiny = 1e-30;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;

  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < tiny) d = tiny;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m;

    // Even step
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    h *= d * c;

    // Odd step
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < tiny) d = tiny;
    c = 1 + aa / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;

    if (Math.abs(del - 1) < eps) break;
  }

  return h;
}

/**
 * Summary statistics for a group
 */
export interface GroupStats {
  n: number;
  mean: number;
  std: number; // sample std (n-1 denominator)
  scores: number[];
}

/**
 * Compute "probability best" for each combo using Monte Carlo simulation
 * with empirical Bayes variance shrinkage.
 *
 * Each group's variance is shrunk toward the pooled variance across all groups.
 * This prevents overconfidence when a group shows zero or low variance due to
 * small sample size (e.g., all 4s doesn't mean the true population can't produce 5s).
 *
 * @param groups - Array of group statistics
 * @param iterations - Number of Monte Carlo iterations (default 2000)
 * @returns Array of probabilities in same order as input
 */
export function computeProbabilityBest(
  groups: GroupStats[],
  iterations = 2000,
): number[] {
  if (groups.length === 0) return [];
  if (groups.length === 1) return [1];

  // Need at least 2 samples per group for meaningful estimation
  const validGroups = groups.filter((g) => g.n >= 2);
  if (validGroups.length === 0) return groups.map(() => 1 / groups.length);

  // Compute pooled variance across all groups (empirical Bayes prior)
  const allScores = groups.flatMap((g) => g.scores);
  const pooledVar = allScores.length >= 2 ? sampleVariance(allScores) : 0;

  // If all scores are identical, we can't distinguish - return equal probabilities
  if (pooledVar === 0) {
    return groups.map(() => 1 / groups.length);
  }

  // Prior strength: how many "pseudo-samples" of pooled variance to blend in
  // 2 is conventional - enough to prevent zero-variance issues without
  // overwhelming the observed data as sample size grows
  const priorStrength = 2;

  // Compute standard error of mean for each group with shrinkage
  const standardErrors = groups.map((g) => {
    if (g.n < 2) return Math.sqrt(pooledVar); // fallback for tiny samples
    const groupVar = g.std * g.std;
    // Shrink group variance toward pooled: weighted average
    const effectiveVar =
      (g.n * groupVar + priorStrength * pooledVar) / (g.n + priorStrength);
    // Standard error of mean
    return Math.sqrt(effectiveVar / g.n);
  });

  // Seed RNG from scores for deterministic results (prevents flicker)
  const rng = createSeededRng(hashScores(groups));

  const wins = groups.map(() => 0);

  for (let iter = 0; iter < iterations; iter++) {
    // Sample plausible true means from each group's posterior
    const sampledMeans = groups.map(
      (g, i) => g.mean + gaussianRandom(rng) * standardErrors[i]!,
    );

    // Find winner (highest sampled mean)
    let maxMean = -Infinity;
    let winner = 0;
    for (let i = 0; i < sampledMeans.length; i++) {
      if (sampledMeans[i]! > maxMean) {
        maxMean = sampledMeans[i]!;
        winner = i;
      }
    }
    wins[winner]++;
  }

  return wins.map((w) => w / iterations);
}

/**
 * Seeded PRNG (mulberry32) for deterministic results
 * Same input data → same probabilities → no flicker
 */
function createSeededRng(seed: number): () => number {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Hash scores to create a deterministic seed
 */
function hashScores(groups: GroupStats[]): number {
  let hash = 0;
  for (const g of groups) {
    for (const s of g.scores) {
      hash = ((hash << 5) - hash + s * 1000) | 0;
    }
  }
  return hash;
}

/**
 * Box-Muller transform for generating standard normal random variates
 */
function gaussianRandom(rng: () => number): number {
  let u: number, v: number, s: number;
  do {
    u = rng() * 2 - 1;
    v = rng() * 2 - 1;
    s = u * u + v * v;
  } while (s >= 1 || s === 0);
  return u * Math.sqrt((-2 * Math.log(s)) / s);
}

/**
 * Confidence level based on sample size
 * low: n < 5, medium: 5-14, high: n ≥ 15
 */
export type ConfidenceLevel = "low" | "medium" | "high";

export function sampleSizeConfidence(n: number): ConfidenceLevel {
  if (n < 5) return "low";
  if (n < 15) return "medium";
  return "high";
}

/** Confidence level using minimum sample size across groups */
export function comparisonConfidence(groups: GroupStats[]): ConfidenceLevel {
  if (groups.length === 0) return "low";
  const minN = Math.min(...groups.map((g) => g.n));
  return sampleSizeConfidence(minN);
}

/**
 * Standard normal CDF (Φ function)
 * Uses Abramowitz & Stegun approximation (7.1.26), accurate to 1.5×10⁻⁷
 */
export function normalCDF(x: number): number {
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;

  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x) / Math.sqrt(2);

  const t = 1 / (1 + p * x);
  const y =
    1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-x * x);

  return 0.5 * (1 + sign * y);
}

/**
 * Probability that group A is better (higher mean) than group B
 * Uses Bayesian posterior with uninformative prior
 *
 * P(A > B) = Φ((μA - μB) / √(SE_A² + SE_B²))
 * where SE = σ/√n is the standard error of the mean
 *
 * Returns value in [0, 1]. Returns 0.5 if insufficient data.
 */
export function probabilityABetterThanB(a: GroupStats, b: GroupStats): number {
  // Need at least 2 samples each for variance estimate
  if (a.n < 2 || b.n < 2) return 0.5;

  const meanDiff = a.mean - b.mean;
  const seA = a.std / Math.sqrt(a.n);
  const seB = b.std / Math.sqrt(b.n);
  const seDiff = Math.sqrt(seA * seA + seB * seB);

  if (seDiff === 0) {
    // No variance - return based on mean comparison
    return meanDiff > 0 ? 1 : meanDiff < 0 ? 0 : 0.5;
  }

  return normalCDF(meanDiff / seDiff);
}

/**
 * Effect size interpretation thresholds (Cohen's conventions)
 */
export type EffectMagnitude = "negligible" | "small" | "medium" | "large";

export interface EffectSize {
  d: number;
  magnitude: EffectMagnitude;
}

/**
 * Cohen's d effect size: (μA - μB) / pooledStd
 *
 * Interpretation: |d| < 0.2 negligible, 0.2-0.5 small, 0.5-0.8 medium, ≥0.8 large
 */
export function cohensD(a: GroupStats, b: GroupStats): EffectSize {
  if (a.n < 2 || b.n < 2) return { d: 0, magnitude: "negligible" };

  // Weighted pooled standard deviation (proper formula)
  const var1 = a.std * a.std;
  const var2 = b.std * b.std;
  const pooledVar = ((a.n - 1) * var1 + (b.n - 1) * var2) / (a.n + b.n - 2);
  const pooledStd = Math.sqrt(pooledVar);

  if (pooledStd === 0) {
    return {
      d: a.mean === b.mean ? 0 : Infinity,
      magnitude: a.mean === b.mean ? "negligible" : "large",
    };
  }

  const d = (a.mean - b.mean) / pooledStd;
  const absD = Math.abs(d);

  let magnitude: EffectMagnitude;
  if (absD < 0.2) magnitude = "negligible";
  else if (absD < 0.5) magnitude = "small";
  else if (absD < 0.8) magnitude = "medium";
  else magnitude = "large";

  return { d, magnitude };
}

/**
 * Estimate runs needed for leader to reach target probability
 * Uses simulation of how standard error decreases with more samples
 *
 * Returns estimated additional runs needed, or Infinity if not achievable
 */
export function runsToTargetProbability(
  leader: GroupStats,
  others: GroupStats[],
  targetProb: number = 0.95,
): number {
  if (others.length === 0) return 0;

  // Current probability
  const currentProbs = computeProbabilityBest([leader, ...others]);
  const currentLeaderProb = currentProbs[0]!;

  if (currentLeaderProb >= targetProb) return 0;
  if (currentLeaderProb < 0.5) return Infinity; // Not currently winning

  // Find the closest competitor
  let minProbVsOther = 1;
  let closestOther: GroupStats | null = null;
  for (const other of others) {
    const prob = probabilityABetterThanB(leader, other);
    if (prob < minProbVsOther) {
      minProbVsOther = prob;
      closestOther = other;
    }
  }

  if (!closestOther || minProbVsOther >= targetProb) return 0;

  // Simulate adding samples and see when we'd hit target
  // SE decreases as 1/√n, so variance decreases as 1/n
  // We need to solve for n where P(leader > closest) = targetProb

  const meanDiff = leader.mean - closestOther.mean;
  if (meanDiff <= 0) return Infinity;

  const currentN = Math.min(leader.n, closestOther.n);
  const varLeader = leader.std * leader.std;
  const varOther = closestOther.std * closestOther.std;

  // Target z-score for desired probability
  // P(X > 0) = Φ(μ/σ) = targetProb => μ/σ = Φ⁻¹(targetProb)
  // For 0.95: z ≈ 1.645
  // For 0.99: z ≈ 2.326
  const targetZ = inverseCDF(targetProb);

  // We need: meanDiff / √(varLeader/n + varOther/n) = targetZ
  // Solving for n: n = (varLeader + varOther) * targetZ² / meanDiff²
  const requiredN = Math.ceil(
    ((varLeader + varOther) * targetZ * targetZ) / (meanDiff * meanDiff),
  );

  return Math.max(0, requiredN - currentN);
}

/**
 * Inverse standard normal CDF (quantile function)
 * Uses Acklam's approximation, accurate to ~1.15×10⁻⁹
 */
function inverseCDF(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p === 0.5) return 0;

  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416,
  ];

  const pLow = 0.02425;
  const pHigh = 1 - pLow;

  let q: number, r: number;

  if (p < pLow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q +
        c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
    );
  } else if (p <= pHigh) {
    q = p - 0.5;
    r = q * q;
    return (
      ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r +
        a[5]!) *
        q) /
      (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
    );
  } else {
    q = Math.sqrt(-2 * Math.log(1 - p));
    return (
      -(
        ((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q +
        c[5]!
      ) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
    );
  }
}

/** Round run estimates to avoid false precision: 5, 10, 25, 50, 100, or ∞ */
export function bucketRunEstimate(n: number): number {
  if (!isFinite(n) || n <= 0) return 0;
  if (n <= 7) return 5;
  if (n <= 17) return 10;
  if (n <= 35) return 25;
  if (n <= 75) return 50;
  if (n <= 150) return 100;
  return Infinity;
}

/**
 * Format a bucketed run estimate for display
 */
export function formatRunEstimate(n: number): string {
  const bucketed = bucketRunEstimate(n);
  if (bucketed === 0) return "";
  if (!isFinite(bucketed)) return "~100+";
  return `~${bucketed}`;
}

/**
 * Interpret probability for verdict
 */
export type VerdictLevel = "winner" | "likely" | "unclear" | "insufficient";

export function verdictFromProbability(prob: number, n: number): VerdictLevel {
  if (n < 5) return "insufficient";
  if (prob >= 0.95) return "winner";
  if (prob >= 0.8) return "likely";
  return "unclear";
}

/**
 * Uncertainty margin for a probability estimate based on sample size
 * Uses standard error of a proportion: sqrt(p*(1-p)/n)
 *
 * Returns a value representing the uncertainty (e.g., 0.05 means ±5%)
 */
export function probabilityUncertainty(probability: number, n: number): number {
  if (n < 2) return 0.5; // Maximum uncertainty with insufficient data
  // Standard error of a proportion
  return Math.sqrt((probability * (1 - probability)) / n);
}

/**
 * Effect size of leader vs closest competitor
 * Returns the Cohen's d effect size comparing leader to the closest other group
 * Returns null if there are no other groups to compare
 */
export function leaderEffectSize(
  leader: GroupStats,
  others: GroupStats[],
): EffectSize | null {
  if (others.length === 0) return null;

  // Find the closest competitor (highest mean among others)
  let closest: GroupStats | null = null;
  let highestMean = -Infinity;
  for (const other of others) {
    if (other.n >= 2 && other.mean > highestMean) {
      highestMean = other.mean;
      closest = other;
    }
  }

  if (!closest || leader.n < 2) return null;

  return cohensD(leader, closest);
}
