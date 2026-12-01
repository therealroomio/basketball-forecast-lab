import { z } from "zod";
import { BasketballForecastSchema, FORECAST_STATS } from "../forecast/contracts";

const Timestamp = z.string().datetime({ offset: true });
const Identity = z.string().trim().min(1).max(200);
const Value = z.number().finite().min(0).max(300);
const Target = z.object({ eventId: Identity, playerId: Identity, startsAt: Timestamp }).strict();
const Baseline = z.object({
  value: Value,
  source: Identity,
  observedAt: Timestamp,
  firstGameAt: Timestamp,
  latestGameAt: Timestamp,
  sampleCount: z.number().int().positive(),
}).strict();

/** An archive supplies real observations. This contract does not attest their provenance. */
export const ForecastObservationSchema = z.object({
  id: Identity,
  environment: Identity,
  season: Identity,
  modelVersion: Identity,
  featureVersion: Identity,
  capturedAt: Timestamp,
  stat: z.enum(FORECAST_STATS),
  forecast: BasketballForecastSchema,
  sourceEvidence: z.array(z.object({ source: Identity, observedAt: Timestamp }).strict()).min(1),
  postedQuote: Target.extend({
    stat: z.enum(FORECAST_STATS),
    line: Value,
    side: z.enum(["over", "under"]),
    bookmaker: Identity,
    source: Identity,
    sourceRecordId: Identity,
    americanPrice: z.number().finite().refine((price) => Math.abs(price) >= 100, "Invalid American price"),
    observedAt: Timestamp,
    expiresAt: Timestamp,
  }).strict(),
  baselines: z.object({ season: Baseline, recent: Baseline }).strict(),
  outcome: Target.extend({
    stat: z.enum(FORECAST_STATS),
    status: z.enum(["final", "in-progress", "void"]),
    value: z.number().finite().int().min(0).max(300),
    source: Identity,
    sourceRecordId: Identity,
    finalizedAt: Timestamp,
    observedAt: Timestamp,
  }).strict(),
}).strict();

export const ForecastEvaluationOptionsSchema = z.object({
  asOf: Timestamp,
  /** Fixed before inspection; development evidence must be available strictly before this instant. */
  holdoutStartsAt: Timestamp,
}).strict().refine((options) => Date.parse(options.holdoutStartsAt) < Date.parse(options.asOf), "Holdout must start before evaluation asOf");

export type ForecastObservation = z.infer<typeof ForecastObservationSchema>;
export type ForecastEvaluationOptions = z.infer<typeof ForecastEvaluationOptionsSchema>;
export type EvaluationStat = (typeof FORECAST_STATS)[number];
export type EvaluationPartition = "development" | "holdout";
export type EvaluationExclusion = "invalid_observation" | "identity_mismatch" | "forecast_not_pregame" | "future_evidence"
  | "quote_unavailable_at_prediction" | "baseline_unavailable_at_prediction" | "outcome_not_final" | "outcome_unavailable"
  | "crosses_split_boundary" | "duplicate_observation" | "conflicting_observation" | "later_forecast";

export interface ErrorMetrics { n: number; mae: number | null; rmse: number | null; signedError: number | null; }
export interface BaselineComparison {
  forecast: ErrorMetrics;
  baseline: ErrorMetrics;
  /** Positive means lower forecast error, on the identical observation set. */
  maeImprovement: number | null;
  rmseImprovement: number | null;
}
export interface EvaluationCohort {
  environment: string;
  season: string;
  modelVersion: string;
  featureVersion: string;
  forecastVersion: string;
  basis: "history" | "baseline";
  partition: EvaluationPartition;
  stats: Record<EvaluationStat, {
    forecast: ErrorMetrics;
    seasonBaseline: BaselineComparison;
    recentBaseline: BaselineComparison;
  }>;
  observationIds: string[];
}
export interface ForecastEvaluationReport {
  status: "ready" | "unavailable";
  options: ForecastEvaluationOptions;
  inputCount: number;
  acceptedCount: number;
  exclusions: Array<{ index: number; id: string | null; reason: EvaluationExclusion }>;
  cohorts: EvaluationCohort[];
  /** No tuning, probability, calibration or expected-value claim follows from these descriptive errors. */
  limitations: string[];
}
