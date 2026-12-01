import { FORECAST_STATS } from "../forecast/contracts";
import {
  ForecastEvaluationOptionsSchema, ForecastObservationSchema,
  type BaselineComparison, type ErrorMetrics, type EvaluationCohort, type EvaluationExclusion,
  type EvaluationPartition, type ForecastEvaluationOptions, type ForecastEvaluationReport, type ForecastObservation,
} from "./contracts";

const time = Date.parse;
type Candidate = { row: ForecastObservation; index: number; partition: EvaluationPartition };

function rejection(row: ForecastObservation, options: ForecastEvaluationOptions): EvaluationExclusion | null {
  const target = row.forecast.target;
  const predicted = time(row.forecast.asOf);
  const tip = time(target.startsAt);
  const captured = time(row.capturedAt);
  const outcome = row.outcome;
  for (const evidence of [row.postedQuote, outcome]) {
    if (evidence.eventId !== target.eventId || evidence.playerId !== target.playerId
      || time(evidence.startsAt) !== tip || evidence.stat !== row.stat) return "identity_mismatch";
  }
  if (predicted >= tip || captured < predicted || captured >= tip) return "forecast_not_pregame";
  const evidenceTimes = [row.forecast.coverage.observedAt, row.forecast.evidence.baselineObservedAt,
    row.forecast.evidence.latestEvidenceAt, ...row.sourceEvidence.map((source) => source.observedAt)];
  if (evidenceTimes.some((stamp) => stamp === null || time(stamp) > predicted)) return "future_evidence";
  const quote = row.postedQuote;
  if (time(quote.observedAt) > predicted || time(quote.expiresAt) <= predicted
    || time(quote.expiresAt) <= time(quote.observedAt)) return "quote_unavailable_at_prediction";
  for (const baseline of Object.values(row.baselines)) {
    if (time(baseline.observedAt) > predicted || time(baseline.latestGameAt) >= predicted
      || time(baseline.firstGameAt) > time(baseline.latestGameAt)
      || time(baseline.latestGameAt) >= time(baseline.observedAt)) return "baseline_unavailable_at_prediction";
  }
  if (outcome.status !== "final") return "outcome_not_final";
  if (time(outcome.finalizedAt) <= tip || time(outcome.observedAt) < time(outcome.finalizedAt)
    || time(outcome.observedAt) > time(options.asOf) || captured > time(options.asOf)) return "outcome_unavailable";
  const split = time(options.holdoutStartsAt);
  // Never use a target whose evidence straddles the fixed split as training data.
  if (predicted < split && (captured >= split || tip >= split || time(outcome.observedAt) >= split)) return "crosses_split_boundary";
  return null;
}

function metrics(errors: number[]): ErrorMetrics {
  if (!errors.length) return { n: 0, mae: null, rmse: null, signedError: null };
  return {
    n: errors.length,
    mae: errors.reduce((sum, error) => sum + Math.abs(error) / errors.length, 0),
    // Scaling avoids overflow when a structurally valid finite forecast is very large.
    rmse: scaledRmse(errors),
    signedError: errors.reduce((sum, error) => sum + error / errors.length, 0),
  };
}

function scaledRmse(errors: number[]): number {
  const scale = errors.reduce((maximum, error) => Math.max(maximum, Math.abs(error)), 0);
  if (scale === 0) return 0;
  return scale * Math.sqrt(errors.reduce((sum, error) => sum + (error / scale) ** 2 / errors.length, 0));
}

function comparison(forecast: ErrorMetrics, baseline: ErrorMetrics): BaselineComparison {
  return { forecast, baseline,
    maeImprovement: forecast.mae === null || baseline.mae === null ? null : baseline.mae - forecast.mae,
    rmseImprovement: forecast.rmse === null || baseline.rmse === null ? null : baseline.rmse - forecast.rmse };
}

function revision(row: ForecastObservation): string[] {
  return [row.environment, row.season, row.modelVersion, row.featureVersion, row.forecast.modelVersion, row.forecast.basis];
}

/** Descriptive errors for supplied genuine pregame archives; never reconstructs historical forecasts. */
export function evaluateForecastObservations(input: readonly unknown[], suppliedOptions: ForecastEvaluationOptions): ForecastEvaluationReport {
  const options = ForecastEvaluationOptionsSchema.parse(suppliedOptions);
  const exclusions: ForecastEvaluationReport["exclusions"] = [];
  const candidates: Candidate[] = [];
  const exclude = (candidate: Candidate, reason: EvaluationExclusion) => exclusions.push({ index: candidate.index, id: candidate.row.id, reason });
  input.forEach((value, index) => {
    const parsed = ForecastObservationSchema.safeParse(value);
    if (!parsed.success) { exclusions.push({ index, id: null, reason: "invalid_observation" }); return; }
    const row = parsed.data;
    const reason = rejection(row, options);
    if (reason) { exclusions.push({ index, id: row.id, reason }); return; }
    candidates.push({ row, index, partition: time(row.forecast.asOf) < time(options.holdoutStartsAt) ? "development" : "holdout" });
  });

  // Reject reused archive IDs, conflicting results, and targets assigned to both partitions.
  // These checks precede selecting an earliest snapshot so later evidence cannot pick a winner.
  const ids = new Map<string, Candidate[]>();
  const targets = new Map<string, Candidate[]>();
  for (const item of candidates) {
    const identity = JSON.stringify([item.row.environment, item.row.forecast.target.eventId, item.row.forecast.target.playerId, item.row.stat]);
    targets.set(identity, [...(targets.get(identity) ?? []), item]);
    ids.set(item.row.id, [...(ids.get(item.row.id) ?? []), item]);
  }
  const conflicts = new Set<Candidate>();
  for (const group of ids.values()) {
    if (new Set(group.map(({ row }) => JSON.stringify(row))).size > 1) for (const item of group) conflicts.add(item);
  }
  for (const group of targets.values()) {
    if (new Set(group.map(({ row }) => JSON.stringify([row.outcome.value, time(row.outcome.startsAt)]))).size > 1
      || new Set(group.map(({ partition }) => partition)).size > 1) for (const item of group) conflicts.add(item);
  }

  const eligible = candidates.filter((item) => {
    if (!conflicts.has(item)) return true;
    exclude(item, "conflicting_observation"); return false;
  }).sort((a, b) => time(a.row.forecast.asOf) - time(b.row.forecast.asOf) || time(a.row.capturedAt) - time(b.row.capturedAt) || a.row.id.localeCompare(b.row.id));
  const accepted: Candidate[] = [];
  const seenIds = new Set<string>();
  const groups = new Map<string, Candidate[]>();
  for (const item of eligible) {
    if (seenIds.has(item.row.id)) { exclude(item, "duplicate_observation"); continue; }
    seenIds.add(item.row.id);
    const key = JSON.stringify([...revision(item.row), item.row.forecast.target.eventId, item.row.forecast.target.playerId, item.row.stat]);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  for (const group of groups.values()) {
    const first = group[0];
    const tied = group.filter(({ row }) => time(row.forecast.asOf) === time(first.row.forecast.asOf));
    if (new Set(tied.map(({ row }) => JSON.stringify([row.forecast.stats[row.stat].point, row.baselines]))).size > 1) {
      for (const item of group) exclude(item, "conflicting_observation");
      continue;
    }
    accepted.push(first);
    for (const item of group.slice(1)) exclude(item, "later_forecast");
  }
  accepted.sort((a, b) => time(a.row.forecast.asOf) - time(b.row.forecast.asOf) || a.row.id.localeCompare(b.row.id));

  const cohortGroups = new Map<string, Candidate[]>();
  for (const item of accepted) {
    const key = JSON.stringify([...revision(item.row), item.partition]);
    cohortGroups.set(key, [...(cohortGroups.get(key) ?? []), item]);
  }
  const cohorts: EvaluationCohort[] = [...cohortGroups.values()].map((rows) => {
    const { row, partition } = rows[0];
    const statMetrics = (stat: typeof FORECAST_STATS[number]) => {
      const subset = rows.filter((item) => item.row.stat === stat).map((item) => item.row);
      const forecast = metrics(subset.map((item) => item.forecast.stats[stat].point - item.outcome.value));
      return { forecast,
        seasonBaseline: comparison(forecast, metrics(subset.map((item) => item.baselines.season.value - item.outcome.value))),
        recentBaseline: comparison(forecast, metrics(subset.map((item) => item.baselines.recent.value - item.outcome.value))) };
    };
    return { environment: row.environment, season: row.season, modelVersion: row.modelVersion, featureVersion: row.featureVersion,
      forecastVersion: row.forecast.modelVersion, basis: row.forecast.basis, partition,
      stats: { PTS: statMetrics("PTS"), REB: statMetrics("REB"), AST: statMetrics("AST"), "3PM": statMetrics("3PM") },
      observationIds: rows.map((item) => item.row.id) };
  });
  return { status: accepted.length ? "ready" : "unavailable", options, inputCount: input.length, acceptedCount: accepted.length,
    exclusions: exclusions.sort((a, b) => a.index - b.index), cohorts,
    limitations: ["Caller-supplied source/capture timestamps require an independently trusted immutable archive; schema validation does not prove provenance.",
      "Descriptive point-error comparison only; no calibrated probability, expected value, profitability or model-tuning approval.",
      "Earliest eligible pregame forecast per event/player/stat/revision is counted; revisions, environments, seasons and history/baseline bases remain separate.",
      ...(accepted.length ? [] : ["No eligible timestamped forecast/posted-price/final-outcome dataset was supplied; historical performance is unavailable."])] };
}
