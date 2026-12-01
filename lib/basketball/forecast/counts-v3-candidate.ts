import type { RateHistoryGame } from "../rate-history";
import type { BasketballForecastV2, CountDistribution } from "./contracts";

export interface CountsV3Parameters {
  currentCountWindow: 5 | 10 | 20;
  v2RateWeight: 0 | 0.25 | 0.5 | 0.75 | 1;
  v2ExcessVarianceScale: 0 | 0.5 | 1;
}
export type CountsV3Stat = "REB" | "3PM";
export const COUNTS_V3_PARAMETER_GRID: readonly CountsV3Parameters[] = ([5, 10, 20] as const).flatMap((currentCountWindow) =>
  ([0, 0.25, 0.5, 0.75, 1] as const).flatMap((v2RateWeight) => ([0, 0.5, 1] as const).map((v2ExcessVarianceScale) => ({
    currentCountWindow, v2RateWeight, v2ExcessVarianceScale,
  }))));

/** Numerical candidate only: selection never receives the target count or any future row. */
export function countsV3Moments(stat: CountsV3Stat, original: BasketballForecastV2["stats"]["REB"], current: readonly RateHistoryGame[], parameters: CountsV3Parameters): {
  point: number; distribution: CountDistribution | null; recentCountMean: number | null;
} {
  const key = stat === "REB" ? "reb" : "threes";
  const games = [...current].sort((left, right) => Date.parse(right.startsAt) - Date.parse(left.startsAt)).slice(0, parameters.currentCountWindow);
  if (!games.length || !original.distribution) return { point: original.point, distribution: original.distribution, recentCountMean: null };
  const recentCountMean = games.reduce((total, game) => total + game.stats[key], 0) / games.length;
  const point = parameters.v2RateWeight * original.point + (1 - parameters.v2RateWeight) * recentCountMean;
  // A zero observed count history remains descriptive rather than certain future zero production.
  if (point === 0) return { point, distribution: null, recentCountMean };
  const old = original.distribution;
  const excess = parameters.v2ExcessVarianceScale * (old.variance - old.mean) * (point / old.mean) ** 2;
  const shape = Math.max(0.05, Math.min(1_000_000, point ** 2 / Math.max(point / 1_000_000, excess)));
  return { point, recentCountMean, distribution: { family: "negative-binomial", mean: point, shape, variance: point + point ** 2 / shape } };
}
