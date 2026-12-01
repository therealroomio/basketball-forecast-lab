import { z } from "zod";
import { RateHistorySnapshotSchema, type RateHistoryEvidence, type RateHistoryGame, type RateHistorySnapshot } from "../rate-history";
import { BASKETBALL_FORECAST_VERSION, BasketballForecastTargetSchema, BasketballForecastV2Schema, BasketballHistoryCoverageSchema, BasketballStatValuesSchema,
  type BasketballForecastV2, type BasketballForecastInput, type BasketballHistoryCoverage, type CountDistribution, type ForecastExclusionReason } from "./contracts";
import { countQuantile } from "./count-distribution";

export interface BasketballCountsInput {
  target: BasketballForecastInput["target"];
  asOf: string;
  baseline?: { values: BasketballForecastInput["baseline"]; observedAt: string };
  history: RateHistoryEvidence;
  recentCoverage?: BasketballHistoryCoverage;
}
const DAY = 86_400_000;
const STAT_KEYS = { PTS: "pts", REB: "reb", AST: "ast", "3PM": "threes" } as const;
// Declared heuristics for the experimental candidate; no learned or validated coefficients.
const PRIOR_RATE_MINUTES = 240;
const PRIOR_MINUTES_GAMES = 2;
const weightsFor = (games: RateHistoryGame[]) => games.map((game) => 2 ** (-(Date.parse(games[0].startsAt) - Date.parse(game.startsAt)) / DAY / 30));
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const average = (values: number[], weights: number[]) => sum(values.map((value, index) => value * weights[index])) / sum(weights);
const variance = (values: number[], weights: number[]) => { const mean = average(values, weights); return average(values.map((value) => (value - mean) ** 2), weights); };
const effective = (weights: number[]) => weights.length ? sum(weights) ** 2 / sum(weights.map((weight) => weight ** 2)) : 0;
const latestClock = (clocks: string[]) => clocks.reduce<string | null>((latest, clock) => latest === null || Date.parse(clock) > Date.parse(latest) ? clock : latest, null);

export interface BasketballCountsReplayInput extends Omit<BasketballCountsInput, "asOf"> { reconstructedAsOf: string }
export interface BasketballCountsReplay {
  kind: "nba-retrospective-count-replay-v1";
  modelVersion: typeof BASKETBALL_FORECAST_VERSION;
  target: BasketballCountsInput["target"];
  reconstructedAsOf: string;
  /** Original observation times; never rewritten to manufacture pregame availability. */
  rawSourceObservedAt: string[];
  sourceEvidence: RateHistoryEvidence;
  stats: BasketballForecastV2["stats"];
  projectedMinutes: number | null;
  minutesDispersion: number | null;
  sampleCount: number;
  roleSampleCount: number;
  effectiveSampleSize: number;
  risks: string[];
  calibration: "experimental";
  pregameEvidence: false;
  availabilityEvidence: null;
  quoteEvidence: null;
}
/** The live entry point always enforces original source observations at/before its cutoff. */
export function forecastBasketballCounts(input: BasketballCountsInput): BasketballForecastV2 | null {
  const calculation = calculateCounts(input, "live");
  if (!calculation) return null;
  const parsed = BasketballForecastV2Schema.safeParse(calculation);
  return parsed.success ? parsed.data : null;
}
/** Tagged source-vintage replay only. This is not a BasketballForecast and cannot enter the live logger. */
export function replayBasketballCounts(input: BasketballCountsReplayInput): BasketballCountsReplay | null {
  if (!z.string().datetime({ offset: true }).safeParse(input.reconstructedAsOf).success) return null;
  const calculation = calculateCounts({ ...input, asOf: input.reconstructedAsOf }, "replay");
  if (!calculation || calculation.basis !== "history") return null;
  const sourceEvidence = calculation.sourceEvidence;
  const rawTimes = [sourceEvidence.current?.observedAt, sourceEvidence.prior?.observedAt,
    ...[sourceEvidence.current, sourceEvidence.prior].flatMap((source) => source?.games.map((game) => game.observedAt) ?? []),
    calculation.evidence.baselineObservedAt, calculation.coverage.observedAt].filter((clock): clock is string => Boolean(clock));
  return { kind: "nba-retrospective-count-replay-v1", modelVersion: BASKETBALL_FORECAST_VERSION,
    target: calculation.target, reconstructedAsOf: input.reconstructedAsOf,
    rawSourceObservedAt: [...new Set(rawTimes)].sort((left, right) => Date.parse(left) - Date.parse(right)), sourceEvidence,
    stats: calculation.stats, projectedMinutes: calculation.projectedMinutes, minutesDispersion: calculation.minutesDispersion,
    sampleCount: calculation.sampleCount, roleSampleCount: calculation.roleSampleCount, effectiveSampleSize: calculation.effectiveSampleSize,
    risks: [...new Set([...calculation.risks, "retrospective_source_vintage", "pregame_availability_and_quotes_not_established"])],
    calibration: "experimental", pregameEvidence: false, availabilityEvidence: null, quoteEvidence: null };
}
/** One private numerical implementation serves live validation and explicitly tagged replay. */
function calculateCounts(input: BasketballCountsInput, mode: "live" | "replay"): BasketballForecastV2 | null {
  const target = BasketballForecastTargetSchema.safeParse(input.target);
  const cutoff = Date.parse(input.asOf); const tip = Date.parse(input.target.startsAt);
  if (!target.success || !Number.isFinite(cutoff) || cutoff >= tip || !/^\d{4}-\d\d-\d\dT/.test(input.asOf)) return null;
  const seasonYear = new Date(tip).getUTCFullYear() + (new Date(tip).getUTCMonth() >= 8 ? 1 : 0);
  const risks: string[] = [];
  const accept = (raw: RateHistorySnapshot | null, kind: "current" | "prior") => {
    if (!raw) return null;
    const result = RateHistorySnapshotSchema.safeParse(raw);
    if (!result.success || result.data.playerId !== target.data.playerId || result.data.season.year !== seasonYear - (kind === "prior" ? 1 : 0)
      || mode === "live" && Date.parse(result.data.observedAt) > cutoff || result.data.games.some((game) => game.eventId === target.data.eventId || Date.parse(game.startsAt) >= cutoff || mode === "live" && Date.parse(game.observedAt) > cutoff)) {
      risks.push(`${kind}_history_invalid`); return null;
    }
    const value = result.data;
    if (mode === "replay" && Date.parse(value.observedAt) > cutoff) risks.push("source_observed_after_reconstructed_cutoff");
    if (value.coverage !== "complete") risks.push(`${kind}_history_incomplete`);
    if (Date.parse(value.expiresAt) <= cutoff) risks.push(`${kind}_history_stale`);
    return value;
  };
  const current = accept(input.history.current, "current"); const prior = accept(input.history.prior, "prior");
  const currentGames = [...(current?.games ?? [])].sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
  const priorGames = [...(prior?.games ?? [])].sort((a, b) => Date.parse(b.startsAt) - Date.parse(a.startsAt));
  const all = [...currentGames, ...priorGames];
  if (new Set(all.map((game) => game.eventId)).size !== all.length) return null;
  const baseline = input.baseline && BasketballStatValuesSchema.safeParse(input.baseline.values).success
    && Number.isFinite(Date.parse(input.baseline.observedAt)) && (mode === "replay" || Date.parse(input.baseline.observedAt) <= cutoff && Date.parse(input.baseline.observedAt) < tip) ? input.baseline : null;
  const currentRates = currentGames.filter((game) => game.minutes >= 5);
  const priorRates = priorGames.filter((game) => game.minutes >= 5);
  const rates = [...currentRates, ...priorRates];
  if (!rates.length && !baseline) return null;
  const cw = weightsFor(currentRates); const pw = weightsFor(priorRates);
  const currentExposure = sum(currentRates.map((game, index) => game.minutes * cw[index]));
  const priorExposure = sum(priorRates.map((game, index) => game.minutes * pw[index]));
  const priorScale = priorExposure ? Math.min(1, PRIOR_RATE_MINUTES / priorExposure) : 0;
  const rateWeights = [...cw, ...pw.map((weight) => weight * priorScale)];
  const exposure = currentExposure + priorExposure * priorScale;
  const currentRole = currentGames.slice(0, 5); const priorRole = priorGames.slice(0, 10);
  const currentRoleWeights = weightsFor(currentRole); const priorRoleWeights = weightsFor(priorRole);
  const priorRoleMean = priorRole.length ? average(priorRole.map((game) => game.minutes), priorRoleWeights) : null;
  const currentRoleMean = currentRole.length ? average(currentRole.map((game) => game.minutes), currentRoleWeights) : null;
  const currentRoleN = sum(currentRoleWeights);
  const priorMinutesStrength = PRIOR_MINUTES_GAMES / (1 + currentGames.length / 3);
  const minutes = currentRoleMean === null ? priorRoleMean : priorRoleMean === null ? currentRoleMean
    : (currentRoleMean * currentRoleN + priorRoleMean * priorMinutesStrength) / (currentRoleN + priorMinutesStrength);
  const projectedMinutes = minutes === null ? null : Math.min(48, minutes);
  const roleGames = currentRole.length ? currentRole : priorRole;
  const roleWeights = currentRole.length ? currentRoleWeights : priorRoleWeights;
  // Even identical observed minutes do not establish exact future playing time.
  const minutesVariance = projectedMinutes === null ? null : Math.max(9, variance(roleGames.map((game) => game.minutes), roleWeights)
    + (currentRoleMean !== null && priorRoleMean !== null ? (currentRoleMean - priorRoleMean) ** 2 * priorMinutesStrength / (currentRoleN + priorMinutesStrength) : 0));
  if (!currentGames.length) risks.push("current_role_missing");
  else if (currentGames.length < 3) risks.push("current_role_thin");
  if (currentGames.some((game) => game.team !== target.data.team) || priorGames.length > 0 && priorGames[0].team !== target.data.team && currentGames.length < 8) risks.push("team_or_role_transition");
  if (currentGames.length < 8 && currentRoleMean !== null && priorRoleMean !== null && Math.abs(currentRoleMean - priorRoleMean) / Math.max(1, priorRoleMean) > 0.25) risks.push("recent_role_change");
  if (currentGames.length >= 6) {
    const recentRole = currentGames.slice(0, 3); const earlierRole = currentGames.slice(3, 8);
    const recentMean = average(recentRole.map((game) => game.minutes), weightsFor(recentRole));
    const earlierMean = average(earlierRole.map((game) => game.minutes), weightsFor(earlierRole));
    if (Math.abs(recentMean - earlierMean) / Math.max(1, earlierMean) > 0.25) risks.push("recent_role_change");
  }
  if (currentGames.length && cutoff - Date.parse(currentGames[0].startsAt) > 21 * DAY) risks.push("current_role_stale");
  if (projectedMinutes && minutesVariance !== null && Math.sqrt(minutesVariance) / projectedMinutes > 0.3) risks.push("minutes_role_volatile");
  if (rates.length < 8 || effective(rateWeights) < 5) risks.push("thin_history");
  if (rates.length && rates.every((game) => Object.values(game.stats).every((count) => count === 0))) risks.push("zero_count_history");
  let coverage: BasketballHistoryCoverage = { status: all.length ? "complete" : "unavailable", observedAt: latestClock([current?.observedAt, prior?.observedAt].filter((value): value is string => Boolean(value))), requestedGames: all.length, receivedGames: all.length };
  if (input.recentCoverage) {
    const parsed = BasketballHistoryCoverageSchema.safeParse(input.recentCoverage);
    if (!parsed.success || mode === "live" && parsed.data.observedAt && Date.parse(parsed.data.observedAt) > cutoff) risks.push("participation_evidence_invalid");
    else {
      coverage = parsed.data;
      if (coverage.status !== "complete") risks.push("incomplete_history_coverage");
      if (!coverage.observedAt || cutoff - Date.parse(coverage.observedAt) > DAY) risks.push("coverage_observation_stale_or_missing");
      const latest = currentGames[0] ? Date.parse(currentGames[0].startsAt) : -Infinity;
      for (const [clock, risk] of [[coverage.latestDnpAt, "recent_dnp"], [coverage.latestMissingAt, "recent_participation_missing"]] as const) if (clock) {
        if (Date.parse(clock) >= cutoff || !coverage.observedAt || Date.parse(clock) > Date.parse(coverage.observedAt)) risks.push("participation_evidence_invalid");
        else if (Date.parse(clock) > latest) risks.push(risk);
      }
    }
  } else risks.push("participation_evidence_missing");
  const modeled = exposure > 0 && projectedMinutes !== null && minutesVariance !== null;
  const forStat = (stat: keyof typeof STAT_KEYS): BasketballForecastV2["stats"]["PTS"] => {
    const key = STAT_KEYS[stat]; const base = baseline?.values[key] ?? null;
    if (exposure <= 0 || projectedMinutes === null || minutesVariance === null) {
      if (base === null) throw new Error("Observed baseline is required without usable rate exposure.");
      return { baseline: base, point: base, historyPoint: null, perMinuteRate: null, dispersion: null, interval: null, distribution: null };
    }
    const counts = sum(rates.map((game, index) => game.stats[key] * rateWeights[index]));
    const rate = counts / exposure; const mean = rate * projectedMinutes;
    // No observed events supplies no positive-rate prior: a zero mean is descriptive, never a certain future count.
    if (mean === 0) return { baseline: base, point: 0, historyPoint: 0, perMinuteRate: 0, dispersion: null, interval: null, distribution: null };
    const values = rates.map((game) => game.stats[key] / game.minutes * projectedMinutes);
    const empiricalVariance = variance(values, rateWeights);
    const rawVariance = Math.max(mean * 1.1, empiricalVariance + rate ** 2 * minutesVariance + mean ** 2 / Math.max(1, effective(rateWeights)));
    const shape = mean === 0 ? 1 : Math.max(0.05, Math.min(1_000_000, mean ** 2 / Math.max(0.000001, rawVariance - mean)));
    const distribution: CountDistribution = { family: "negative-binomial", mean, shape, variance: mean + mean ** 2 / shape };
    const lower = countQuantile(distribution, 0.1); const upper = countQuantile(distribution, 0.9);
    return { baseline: base, point: mean, historyPoint: mean, perMinuteRate: rate, dispersion: Math.sqrt(distribution.variance), distribution,
      interval: lower === null || upper === null ? null : { lower, upper, method: "experimental-count-predictive" } };
  };
  const times = all.map((game) => Date.parse(game.startsAt));
  const observations = [current?.observedAt, prior?.observedAt, baseline?.observedAt, coverage.observedAt].filter((value): value is string => Boolean(value));
  const exclusions: Record<ForecastExclusionReason, number> = { invalid_sample: 0, target_event: 0, wrong_player: 0, wrong_team: 0, not_final: 0, future_event: 0, future_observation: 0, invalid_observation_time: 0, insufficient_minutes: all.length - rates.length, conflicting_sample: 0, duplicate_sample: 0, outside_window: 0 };
  const result: BasketballForecastV2 = { modelVersion: BASKETBALL_FORECAST_VERSION, target: target.data, asOf: input.asOf,
    basis: modeled ? "history" : "baseline", status: modeled && risks.length === 0 ? "research" : "watch", projectedMinutes,
    minutesDispersion: minutesVariance === null ? null : Math.sqrt(minutesVariance), sampleCount: rates.length, roleSampleCount: all.length, roleOnlySampleCount: all.length - rates.length,
    effectiveSampleSize: Math.min(rates.length, effective(rateWeights)), historyWeight: exposure ? currentExposure / exposure : 0,
    stats: { PTS: forStat("PTS"), REB: forStat("REB"), AST: forStat("AST"), "3PM": forStat("3PM") }, coverage, exclusions,
    risks: [...new Set([...risks, "experimental_uncalibrated_forecast"])], sourceEvidence: { current, prior }, calibration: "experimental",
    evidence: { firstGameAt: times.length ? new Date(Math.min(...times)).toISOString() : null, latestGameAt: times.length ? new Date(Math.max(...times)).toISOString() : null,
      latestEvidenceAt: latestClock(observations), baselineObservedAt: baseline?.observedAt ?? null, gameIds: all.map((game) => game.eventId) } };
  return result;
}
