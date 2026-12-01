import {
  BASKETBALL_FORECAST_V1_VERSION, BasketballForecastInputSchema, BasketballForecastV1Schema, BasketballHistorySampleSchema,
  FORECAST_STATS, MAX_HISTORY_SAMPLES, MIN_HISTORY_SAMPLES,
  type BasketballForecastV1, type BasketballForecastInput, type BasketballHistorySample, type BasketballStatForecast,
  type ForecastExclusionReason,
} from "./contracts";

const DAY = 86_400_000;
// Explicit heuristic choices, not learned coefficients or evidence of improved accuracy.
const RECENCY_HALF_LIFE_DAYS = 30;
const PRIOR_GAME_STRENGTH = 8;
const MIN_EFFECTIVE_SAMPLES = 5;
const MIN_USEFUL_MINUTES = 5;
const MAX_HISTORY_AGE_DAYS = 365;
const MAX_COVERAGE_AGE_MS = DAY;
const STAT_KEYS = { PTS: "pts", REB: "reb", AST: "ast", "3PM": "threes" } as const;

/** Experimental pregame model from observed boxscores, with no provider/runtime side effects. */
export function forecastBasketballHistory(raw: BasketballForecastInput): BasketballForecastV1 {
  const input = BasketballForecastInputSchema.parse(raw);
  const asOf = Date.parse(input.asOf);
  const startsAt = Date.parse(input.target.startsAt);
  const exclusions: Record<ForecastExclusionReason, number> = { invalid_sample: 0, target_event: 0, wrong_player: 0, wrong_team: 0, not_final: 0, future_event: 0, future_observation: 0, invalid_observation_time: 0, insufficient_minutes: 0, conflicting_sample: 0, duplicate_sample: 0, outside_window: 0 };
  const scoped: BasketballHistorySample[] = [];
  for (const candidate of input.samples) {
    const parsed = BasketballHistorySampleSchema.safeParse(candidate);
    if (!parsed.success) { exclusions.invalid_sample += 1; continue; }
    const sample = parsed.data;
    const reason = excludeSample(sample, input, asOf, startsAt);
    if (reason) exclusions[reason] += 1;
    else scoped.push(sample);
  }

  const byEvent = new Map<string, BasketballHistorySample[]>();
  for (const sample of scoped) byEvent.set(sample.eventId, [...(byEvent.get(sample.eventId) ?? []), sample]);
  const unique: BasketballHistorySample[] = [];
  for (const samples of byEvent.values()) {
    const content = new Set(samples.map(sampleContent));
    if (content.size !== 1) { exclusions.conflicting_sample += samples.length; continue; }
    exclusions.duplicate_sample += samples.length - 1;
    unique.push([...samples].sort((a, b) => Date.parse(b.observedAt) - Date.parse(a.observedAt))[0]);
  }
  unique.sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt) || a.eventId.localeCompare(b.eventId));
  exclusions.outside_window += Math.max(0, unique.length - MAX_HISTORY_SAMPLES);
  const samples = unique.slice(0, MAX_HISTORY_SAMPLES);
  // Short played appearances still describe role. Only rate fitting excludes tiny exposures.
  const rateSamples = samples.filter((sample) => sample.minutes >= MIN_USEFUL_MINUTES);
  exclusions.insufficient_minutes += samples.length - rateSamples.length;
  // Relative-to-latest ages avoid underflow while preserving target-time exponential ratios.
  const latestGame = samples[0] ? Date.parse(samples[0].startsAt) : asOf;
  const weights = samples.map((sample) => 2 ** (-(latestGame - Date.parse(sample.startsAt)) / DAY / RECENCY_HALF_LIFE_DAYS));
  const rateWeights = rateSamples.map((sample) => 2 ** (-(latestGame - Date.parse(sample.startsAt)) / DAY / RECENCY_HALF_LIFE_DAYS));
  const sumWeights = sum(rateWeights);
  const effectiveN = sumWeights > 0 ? sumWeights ** 2 / sum(rateWeights.map((weight) => weight ** 2)) : 0;
  // Recent observed role drives minutes; the full window restrains a short-lived role spike.
  const projectedMinutes = samples.length ? weightedMean(samples.slice(0, 3).map((sample) => sample.minutes), weights.slice(0, 3)) * 0.65 + weightedMean(samples.map((sample) => sample.minutes), weights) * 0.35 : null;
  const minutesVariance = projectedMinutes === null ? null : weightedVariance(samples.map((sample) => sample.minutes), weights);
  const baselineObservedAt = input.baselineObservedAt ?? null;
  const coverageAt = input.coverage.observedAt === null ? null : Date.parse(input.coverage.observedAt);
  const latestObservation = samples.length ? Math.max(...samples.map((sample) => Date.parse(sample.observedAt))) : null;
  const risks: string[] = [];
  if (asOf >= startsAt) risks.push("target_already_started");
  if (rateSamples.length < MIN_HISTORY_SAMPLES) risks.push(rateSamples.length ? "thin_history" : "missing_history");
  if (effectiveN < MIN_EFFECTIVE_SAMPLES && rateSamples.length >= MIN_HISTORY_SAMPLES) risks.push("recency_concentrated_history");
  if (input.coverage.status !== "complete") risks.push("incomplete_history_coverage");
  if (coverageAt === null || coverageAt > asOf || asOf - coverageAt > MAX_COVERAGE_AGE_MS) risks.push("coverage_observation_stale_or_missing");
  if (input.coverage.receivedGames < unique.length || (latestObservation !== null && (coverageAt === null || coverageAt < latestObservation))) risks.push("coverage_inconsistent");
  for (const [field, risk] of [[input.coverage.latestDnpAt, "recent_dnp"], [input.coverage.latestMissingAt, "recent_participation_missing"]] as const) {
    if (!field) continue;
    const gameAt = Date.parse(field);
    if (gameAt > asOf || gameAt >= startsAt || coverageAt === null || gameAt > coverageAt) risks.push("participation_marker_invalid");
    else if (samples.length === 0 || gameAt > latestGame) risks.push(risk);
  }
  if (!baselineObservedAt || Date.parse(baselineObservedAt) > asOf || Date.parse(baselineObservedAt) >= startsAt) risks.push("baseline_observation_unverified");
  if (samples.length && asOf - latestGame > 45 * DAY) risks.push("history_from_prior_role_or_season");
  const minutesStdDev = minutesVariance === null ? null : Math.sqrt(minutesVariance);
  if (projectedMinutes !== null && minutesStdDev !== null && minutesStdDev / projectedMinutes > 0.3) risks.push("minutes_role_volatile");
  if (samples.length >= MIN_HISTORY_SAMPLES) {
    const recentMinutes = weightedMean(samples.slice(0, 3).map((sample) => sample.minutes), weights.slice(0, 3));
    const earlierMinutes = weightedMean(samples.slice(3).map((sample) => sample.minutes), weights.slice(3));
    if (Math.abs(recentMinutes - earlierMinutes) / earlierMinutes > 0.25) risks.push("recent_role_change");
  }
  if (exclusions.conflicting_sample > 0) risks.push("conflicting_boxscores_excluded");
  const blocking = ["target_already_started", "thin_history", "missing_history", "recency_concentrated_history", "incomplete_history_coverage", "coverage_observation_stale_or_missing", "coverage_inconsistent", "baseline_observation_unverified", "recent_dnp", "recent_participation_missing", "participation_marker_invalid"];
  const canModel = !risks.some((risk) => blocking.includes(risk));
  const historyWeight = canModel ? effectiveN / (effectiveN + PRIOR_GAME_STRENGTH) : 0;
  const forStat = (stat: typeof FORECAST_STATS[number]): BasketballStatForecast => {
    const key = STAT_KEYS[stat];
    const baseline = input.baseline[key];
    if (!canModel || projectedMinutes === null || minutesVariance === null) return { baseline, point: baseline, historyPoint: null, perMinuteRate: null, dispersion: null, interval: null };
    const weightedExposure = sum(rateSamples.map((sample, index) => sample.minutes * rateWeights[index]));
    const rate = sum(rateSamples.map((sample, index) => sample.stats[key] * rateWeights[index])) / weightedExposure;
    const historyPoint = rate * projectedMinutes;
    const point = historyWeight * historyPoint + (1 - historyWeight) * baseline;
    const normalizedProduction = rateSamples.map((sample) => sample.stats[key] / sample.minutes * projectedMinutes);
    const productionVariance = weightedVariance(normalizedProduction, rateWeights);
    const roleVariance = rate ** 2 * minutesVariance;
    const priorDisagreement = Math.abs(historyPoint - baseline) * (1 - historyWeight);
    const dispersion = Math.sqrt(productionVariance + roleVariance);
    const residuals = normalizedProduction.map((value) => value - historyPoint);
    const lower = Math.max(0, point + weightedQuantile(residuals, rateWeights, 0.1) - Math.sqrt(roleVariance) - priorDisagreement);
    const upper = Math.max(point, point + weightedQuantile(residuals, rateWeights, 0.9) + Math.sqrt(roleVariance) + priorDisagreement);
    // Quantiles plus role/prior pads are an experimental envelope, not an 80% prediction interval.
    // Constant histories do not establish certainty: no zero-width future interval is emitted.
    const roundedLower = round(Math.min(lower, point));
    const roundedUpper = round(upper);
    const interval = roundedUpper > roundedLower ? { lower: roundedLower, upper: roundedUpper, method: "experimental-empirical-envelope" as const } : null;
    return { baseline, point: round(point), historyPoint: round(historyPoint), perMinuteRate: round(rate, 4), dispersion: round(dispersion), interval };
  };
  const stats = { PTS: forStat("PTS"), REB: forStat("REB"), AST: forStat("AST"), "3PM": forStat("3PM") };
  if (canModel && Object.values(stats).some((stat) => stat.interval === null)) risks.push("constant_stat_history_interval_unavailable");
  risks.push("experimental_uncalibrated_forecast");
  const evidenceTimes = [latestObservation, coverageAt, baselineObservedAt ? Date.parse(baselineObservedAt) : null].filter((time): time is number => time !== null && time <= asOf);
  const participationUncertain = risks.some((risk) => ["recent_dnp", "recent_participation_missing", "participation_marker_invalid"].includes(risk));
  return BasketballForecastV1Schema.parse({
    modelVersion: BASKETBALL_FORECAST_V1_VERSION, target: input.target, asOf: input.asOf,
    basis: canModel ? "history" : "baseline", status: canModel && !risks.includes("minutes_role_volatile") && !risks.includes("recent_role_change") && !risks.includes("history_from_prior_role_or_season") ? "research" : "watch",
    projectedMinutes: projectedMinutes === null || participationUncertain ? null : round(projectedMinutes), minutesDispersion: minutesStdDev === null ? null : round(minutesStdDev),
    sampleCount: rateSamples.length, roleSampleCount: samples.length, roleOnlySampleCount: samples.length - rateSamples.length,
    effectiveSampleSize: round(Math.min(effectiveN, rateSamples.length), 4), historyWeight: round(historyWeight, 4), stats,
    coverage: input.coverage, exclusions, risks,
    evidence: { firstGameAt: samples.at(-1)?.startsAt ?? null, latestGameAt: samples[0]?.startsAt ?? null, latestEvidenceAt: evidenceTimes.length ? new Date(Math.max(...evidenceTimes)).toISOString() : null, baselineObservedAt, gameIds: samples.map((sample) => sample.eventId) },
  });
}

function excludeSample(sample: BasketballHistorySample, input: BasketballForecastInput, asOf: number, startsAt: number): ForecastExclusionReason | null {
  if (sample.eventId === input.target.eventId) return "target_event";
  if (sample.playerId !== input.target.playerId) return "wrong_player";
  if (sample.team !== input.target.team) return "wrong_team";
  if (sample.status !== "final") return "not_final";
  if (Date.parse(sample.startsAt) >= startsAt || Date.parse(sample.startsAt) >= asOf) return "future_event";
  if (Date.parse(sample.observedAt) > asOf) return "future_observation";
  if (Date.parse(sample.observedAt) <= Date.parse(sample.startsAt) || sample.team === sample.opponent) return "invalid_observation_time";
  if (sample.minutes <= 0) return "insufficient_minutes";
  if (asOf - Date.parse(sample.startsAt) > MAX_HISTORY_AGE_DAYS * DAY) return "outside_window";
  return null;
}

function sampleContent(sample: BasketballHistorySample): string { return JSON.stringify([sample.playerId, sample.team, sample.opponent, Date.parse(sample.startsAt), sample.minutes, sample.stats]); }
function sum(values: number[]): number { return values.reduce((total, value) => total + value, 0); }
function weightedMean(values: number[], weights: number[]): number { return sum(values.map((value, index) => value * weights[index])) / sum(weights); }
function weightedVariance(values: number[], weights: number[]): number { const mean = weightedMean(values, weights); return weightedMean(values.map((value) => (value - mean) ** 2), weights); }
function weightedQuantile(values: number[], weights: number[], quantile: number): number {
  const ordered = values.map((value, index) => ({ value, weight: weights[index] })).sort((a, b) => a.value - b.value);
  const threshold = sum(weights) * quantile;
  let cumulative = 0;
  for (const item of ordered) { cumulative += item.weight; if (cumulative >= threshold) return item.value; }
  return ordered.at(-1)?.value ?? 0;
}
function round(value: number, places = 2): number { const factor = 10 ** places; return Math.round(value * factor) / factor; }
