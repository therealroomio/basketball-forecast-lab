import { BASKETBALL_FORECAST_V3_VERSION, BasketballForecastV3Schema, type BasketballForecastV2, type BasketballForecastV3 } from "./contracts";
import { countQuantile } from "./count-distribution";
import { forecastBasketballCounts, replayBasketballCounts, type BasketballCountsInput, type BasketballCountsReplay, type BasketballCountsReplayInput } from "./counts-model";
import type { CountsV3Stat } from "./counts-v3-candidate";

/** Frozen after the declared development grid; reference-slice failure selects an explicit recent-count fallback.
 * This deployment decision is reference-informed, not evidence of beating the recent-average baseline.
 * docs/counts-v3-protocol.json SHA-256: b4ad60a425079a3b6226dc49eaf53288d1baef8013bff32a32a64444e193d791
 * Structural early-season rule and Poisson-limit uncertainty are declared before release accounting in
 * docs/counts-v3-release-policy.json. They do not represent another coefficient search.
 */
export const COUNTS_V3_MIN_CURRENT_APPEARANCES = 8;
function recentCountStats(original: Pick<BasketballForecastV2, "stats" | "sourceEvidence" | "projectedMinutes" | "basis">): {
  stats: BasketballForecastV3["stats"]; statMethods: BasketballForecastV3["statMethods"];
} {
  if (original.basis === "baseline") return { stats: original.stats,
    statMethods: { PTS: "observed-baseline", REB: "observed-baseline", AST: "observed-baseline", "3PM": "observed-baseline" } };
  const games = original.sourceEvidence.current?.games ?? [];
  const forStat = (stat: CountsV3Stat) => {
    const prior = original.stats[stat];
    if (games.length < COUNTS_V3_MIN_CURRENT_APPEARANCES) return { value: prior, method: "v2-count-fallback" as const };
    const key = stat === "REB" ? "reb" : "threes";
    const point = games.reduce((total, game) => total + game.stats[key], 0) / games.length;
    const distribution = point === 0 ? null : { family: "negative-binomial" as const, mean: point,
      shape: 1_000_000, variance: point + point ** 2 / 1_000_000 };
    const lower = distribution ? countQuantile(distribution, 0.1) : null;
    const upper = distribution ? countQuantile(distribution, 0.9) : null;
    return { method: "recent-20-count-mean-poisson-limit" as const, value: { ...prior, point, historyPoint: point,
      perMinuteRate: original.projectedMinutes ? point / original.projectedMinutes : null,
      distribution, dispersion: distribution ? Math.sqrt(distribution.variance) : null,
      interval: lower === null || upper === null ? null : { lower, upper, method: "experimental-count-predictive" as const } } };
  };
  const rebounds = forStat("REB"); const threes = forStat("3PM");
  return { stats: { ...original.stats, REB: rebounds.value, "3PM": threes.value },
    statMethods: { PTS: "v2-rate-minutes", REB: rebounds.method, AST: "v2-rate-minutes", "3PM": threes.method } };
}

/** Genuine live entry point: V2 validates all original source clocks before V3 changes any estimates. */
export function forecastBasketballCountsV3(input: BasketballCountsInput): BasketballForecastV3 | null {
  const original = forecastBasketballCounts(input);
  if (!original) return null;
  const result = BasketballForecastV3Schema.safeParse({ ...original, ...recentCountStats(original), modelVersion: BASKETBALL_FORECAST_V3_VERSION });
  return result.success ? result.data : null;
}

export interface BasketballCountsReplayV3 extends Omit<BasketballCountsReplay, "kind" | "modelVersion"> {
  kind: "nba-retrospective-count-replay-v3";
  modelVersion: typeof BASKETBALL_FORECAST_V3_VERSION;
  statMethods: BasketballForecastV3["statMethods"];
}
/** Source-vintage replay remains incompatible with the genuine pregame contract and logger. */
export function replayBasketballCountsV3(input: BasketballCountsReplayInput): BasketballCountsReplayV3 | null {
  const original = replayBasketballCounts(input);
  if (!original) return null;
  return { ...original, ...recentCountStats({ ...original, basis: "history" }),
    kind: "nba-retrospective-count-replay-v3", modelVersion: BASKETBALL_FORECAST_V3_VERSION };
}
