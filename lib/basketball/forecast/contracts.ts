import { z } from "zod";
import { RateHistorySnapshotSchema } from "../rate-history";

export const BASKETBALL_FORECAST_V1_VERSION = "nba-history-forecast-v1";
export const BASKETBALL_FORECAST_VERSION = "nba-history-forecast-v2";
export const BASKETBALL_FORECAST_V3_VERSION = "nba-history-forecast-v3";
export const CURRENT_BASKETBALL_FORECAST_VERSION = BASKETBALL_FORECAST_V3_VERSION;
export const MIN_HISTORY_SAMPLES = 8;
export const MAX_HISTORY_SAMPLES = 20;
export const MAX_HISTORY_INPUT_SAMPLES = 500;
export const FORECAST_STATS = ["PTS", "REB", "AST", "3PM"] as const;
const TimestampSchema = z.string().datetime({ offset: true });
const IdentitySchema = z.string().min(1).max(160);
const StatCountSchema = z.number().finite().int().min(0).max(300);
const StatValueSchema = z.number().finite().min(0).max(300);
const PredictedValueSchema = z.number().finite().nonnegative();

export const BasketballStatValuesSchema = z.object({ pts: StatValueSchema, reb: StatValueSchema, ast: StatValueSchema, threes: StatValueSchema }).strict();
export const BasketballHistorySampleSchema = z.object({
  playerId: IdentitySchema,
  eventId: IdentitySchema,
  team: IdentitySchema,
  opponent: IdentitySchema,
  startsAt: TimestampSchema,
  observedAt: TimestampSchema,
  status: z.enum(["final", "in-progress", "scheduled", "unknown"]),
  minutes: z.number().finite().min(0).max(80),
  stats: z.object({ pts: StatCountSchema, reb: StatCountSchema, ast: StatCountSchema, threes: StatCountSchema }).strict(),
  source: z.literal("boxscore"),
}).strict().refine((sample) => sample.stats.threes * 3 <= sample.stats.pts, "Made threes cannot exceed the recorded points.");

export const BasketballHistoryCoverageSchema = z.object({
  status: z.enum(["complete", "partial", "unavailable"]),
  observedAt: TimestampSchema.nullable(),
  requestedGames: z.number().int().min(0).max(MAX_HISTORY_INPUT_SAMPLES),
  /** Complete participation observations: valid played boxscore or an explicit validated DNP. */
  receivedGames: z.number().int().min(0).max(MAX_HISTORY_INPUT_SAMPLES),
  /** Game start times, never replacement numeric samples or source observation times. */
  latestDnpAt: TimestampSchema.nullable().optional(),
  latestMissingAt: TimestampSchema.nullable().optional(),
}).strict().superRefine((coverage, context) => {
  if (coverage.receivedGames > coverage.requestedGames) context.addIssue({ code: "custom", message: "Received games cannot exceed requested games." });
  if (coverage.status === "complete" && coverage.receivedGames !== coverage.requestedGames) context.addIssue({ code: "custom", message: "Complete coverage requires every requested participation observation." });
});

export const BasketballForecastTargetSchema = z.object({ eventId: IdentitySchema, playerId: IdentitySchema, team: IdentitySchema, startsAt: TimestampSchema }).strict();
export const BasketballForecastInputSchema = z.object({
  target: BasketballForecastTargetSchema,
  asOf: TimestampSchema,
  baseline: BasketballStatValuesSchema,
  baselineObservedAt: TimestampSchema.nullable().optional(),
  // Each untrusted sample is validated separately, so one bad boxscore cannot erase good evidence.
  samples: z.array(z.unknown()).max(MAX_HISTORY_INPUT_SAMPLES),
  coverage: BasketballHistoryCoverageSchema,
}).strict().superRefine((input, context) => {
  if (input.baselineObservedAt && (Date.parse(input.baselineObservedAt) > Date.parse(input.asOf) || Date.parse(input.baselineObservedAt) >= Date.parse(input.target.startsAt))) {
    context.addIssue({ code: "custom", path: ["baselineObservedAt"], message: "A supplied baseline observation must not follow the forecast cutoff or reach tipoff." });
  }
});

export const ForecastExclusionReasonSchema = z.enum(["invalid_sample", "target_event", "wrong_player", "wrong_team", "not_final", "future_event", "future_observation", "invalid_observation_time", "insufficient_minutes", "conflicting_sample", "duplicate_sample", "outside_window"]);
export const BasketballStatForecastSchema = z.object({
  baseline: StatValueSchema,
  point: PredictedValueSchema,
  historyPoint: PredictedValueSchema.nullable(),
  perMinuteRate: z.number().finite().nonnegative().nullable(),
  /** Observed production/role dispersion; not a calibrated forecast standard error. */
  dispersion: z.number().finite().nonnegative().nullable(),
  interval: z.object({ lower: z.number().finite().nonnegative(), upper: z.number().finite().nonnegative(), method: z.literal("experimental-empirical-envelope") }).strict().nullable(),
}).strict();

export const BasketballForecastV1Schema = z.object({
  modelVersion: z.literal(BASKETBALL_FORECAST_V1_VERSION),
  target: BasketballForecastTargetSchema,
  asOf: TimestampSchema,
  basis: z.enum(["history", "baseline"]),
  status: z.enum(["research", "watch"]),
  projectedMinutes: z.number().finite().min(0).max(80).nullable(),
  minutesDispersion: z.number().finite().nonnegative().nullable(),
  sampleCount: z.number().int().min(0).max(MAX_HISTORY_SAMPLES),
  /** Positive-minute games retained for role, including appearances too short for a stable rate fit. */
  roleSampleCount: z.number().int().min(0).max(MAX_HISTORY_SAMPLES),
  roleOnlySampleCount: z.number().int().min(0).max(MAX_HISTORY_SAMPLES),
  effectiveSampleSize: z.number().finite().min(0).max(MAX_HISTORY_SAMPLES),
  historyWeight: z.number().finite().min(0).max(1),
  stats: z.object({ PTS: BasketballStatForecastSchema, REB: BasketballStatForecastSchema, AST: BasketballStatForecastSchema, "3PM": BasketballStatForecastSchema }).strict(),
  coverage: BasketballHistoryCoverageSchema,
  exclusions: z.record(ForecastExclusionReasonSchema, z.number().int().nonnegative()),
  risks: z.array(z.string()).max(30),
  evidence: z.object({ firstGameAt: TimestampSchema.nullable(), latestGameAt: TimestampSchema.nullable(), latestEvidenceAt: TimestampSchema.nullable(), baselineObservedAt: TimestampSchema.nullable(), gameIds: z.array(IdentitySchema).max(MAX_HISTORY_SAMPLES) }).strict(),
}).strict().superRefine((forecast, context) => {
  const fail = (message: string) => context.addIssue({ code: "custom", message });
  const asOf = Date.parse(forecast.asOf);
  const tipoff = Date.parse(forecast.target.startsAt);
  const firstGame = forecast.evidence.firstGameAt === null ? null : Date.parse(forecast.evidence.firstGameAt);
  const latestGame = forecast.evidence.latestGameAt === null ? null : Date.parse(forecast.evidence.latestGameAt);
  const observed = forecast.coverage.observedAt === null ? null : Date.parse(forecast.coverage.observedAt);
  const baselineAt = forecast.evidence.baselineObservedAt === null ? null : Date.parse(forecast.evidence.baselineObservedAt);
  const evidenceAt = forecast.evidence.latestEvidenceAt === null ? null : Date.parse(forecast.evidence.latestEvidenceAt);
  const gameIds = forecast.evidence.gameIds;
  if (new Set(gameIds).size !== gameIds.length || gameIds.includes(forecast.target.eventId)) fail("Historical game identities must be unique and exclude the target event.");
  if (forecast.roleSampleCount !== gameIds.length || forecast.sampleCount + forecast.roleOnlySampleCount !== forecast.roleSampleCount
    || forecast.coverage.receivedGames < forecast.roleSampleCount || forecast.effectiveSampleSize > forecast.sampleCount + 0.000001) fail("Forecast sample counts and historical identities are inconsistent.");
  if (forecast.roleSampleCount > 0) {
    if (firstGame === null || latestGame === null || firstGame > latestGame || latestGame >= asOf || latestGame >= tipoff) fail("Historical game dates must precede the forecast cutoff and target tipoff.");
  } else if (firstGame !== null || latestGame !== null) fail("An empty history cannot carry historical game dates.");
  for (const time of [observed, baselineAt, evidenceAt]) {
    if (time !== null && (time > asOf || time >= tipoff)) fail("Forecast evidence observations must not follow the cutoff or reach tipoff.");
  }
  if ((forecast.roleSampleCount > 0 && (evidenceAt === null || latestGame === null || evidenceAt <= latestGame))
    || (evidenceAt !== null && [observed, baselineAt].some((time) => time !== null && time > evidenceAt))) fail("Latest evidence must cover the recorded history and source observations.");
  const participation = [forecast.coverage.latestDnpAt, forecast.coverage.latestMissingAt].filter((value): value is string => Boolean(value));
  for (const value of participation) {
    const time = Date.parse(value);
    if (time > asOf || time >= tipoff || observed === null || time > observed) fail("Participation markers require a valid observation and cannot refer to future games.");
  }
  for (const stat of Object.values(forecast.stats)) {
    if (stat.interval && (stat.interval.lower > stat.point + 0.000001 || stat.interval.upper + 0.000001 < stat.point)) fail("A forecast interval must contain its point estimate in lower-to-upper order.");
  }
  if (forecast.status === "research") {
    const watchRisks = new Set(["target_already_started", "thin_history", "missing_history", "recency_concentrated_history", "incomplete_history_coverage", "coverage_observation_stale_or_missing", "coverage_inconsistent", "baseline_observation_unverified", "minutes_role_volatile", "recent_role_change", "history_from_prior_role_or_season", "recent_dnp", "recent_participation_missing", "participation_marker_invalid"]);
    const recentAbsence = participation.some((value) => latestGame === null || Date.parse(value) > latestGame);
    if (forecast.basis !== "history" || forecast.sampleCount < MIN_HISTORY_SAMPLES || forecast.effectiveSampleSize < 5
      || forecast.coverage.status !== "complete" || baselineAt === null || evidenceAt === null || observed === null
      || forecast.projectedMinutes === null || forecast.projectedMinutes <= 0 || forecast.minutesDispersion === null || forecast.historyWeight <= 0
      || Object.values(forecast.stats).some((stat) => stat.historyPoint === null || stat.perMinuteRate === null || stat.dispersion === null)
      || asOf >= tipoff || asOf - observed > 86_400_000 || recentAbsence || forecast.risks.some((risk) => watchRisks.has(risk))) fail("Research status contradicts the forecast evidence or a known watch condition.");
  }
});

export type BasketballStatValues = z.infer<typeof BasketballStatValuesSchema>;
export type BasketballHistorySample = z.infer<typeof BasketballHistorySampleSchema>;
export type BasketballHistoryCoverage = z.infer<typeof BasketballHistoryCoverageSchema>;
export type BasketballForecastInput = z.infer<typeof BasketballForecastInputSchema>;
export const CountDistributionSchema = z.object({
  family: z.literal("negative-binomial"), mean: PredictedValueSchema,
  shape: z.number().finite().min(0.05).max(1_000_000), variance: PredictedValueSchema,
}).strict().refine((value) => value.variance >= value.mean && Math.abs(value.variance - value.mean - value.mean ** 2 / value.shape) < 0.00001 * Math.max(1, value.variance), "Count distribution moments must agree.");
const CountStatSchema = z.object({
  baseline: StatValueSchema.nullable(), point: PredictedValueSchema, historyPoint: PredictedValueSchema.nullable(),
  perMinuteRate: PredictedValueSchema.nullable(), dispersion: PredictedValueSchema.nullable(),
  interval: z.object({ lower: PredictedValueSchema, upper: PredictedValueSchema, method: z.literal("experimental-count-predictive") }).strict().nullable(),
  distribution: CountDistributionSchema.nullable(),
}).strict();
export const BasketballForecastV2Schema = z.object({
  modelVersion: z.literal(BASKETBALL_FORECAST_VERSION), target: BasketballForecastTargetSchema, asOf: TimestampSchema,
  basis: z.enum(["history", "baseline"]), status: z.enum(["research", "watch"]),
  projectedMinutes: z.number().finite().min(0).max(80).nullable(), minutesDispersion: PredictedValueSchema.nullable(),
  sampleCount: z.number().int().min(0).max(40), roleSampleCount: z.number().int().min(0).max(40), roleOnlySampleCount: z.number().int().min(0).max(40),
  effectiveSampleSize: z.number().finite().min(0).max(40), historyWeight: z.number().finite().min(0).max(1),
  stats: z.object({ PTS: CountStatSchema, REB: CountStatSchema, AST: CountStatSchema, "3PM": CountStatSchema }).strict(),
  coverage: BasketballHistoryCoverageSchema, exclusions: z.record(ForecastExclusionReasonSchema, z.number().int().nonnegative()), risks: z.array(z.string()).max(30),
  evidence: z.object({ firstGameAt: TimestampSchema.nullable(), latestGameAt: TimestampSchema.nullable(), latestEvidenceAt: TimestampSchema.nullable(), baselineObservedAt: TimestampSchema.nullable(), gameIds: z.array(IdentitySchema).max(40) }).strict(),
  sourceEvidence: z.object({ current: RateHistorySnapshotSchema.nullable(), prior: RateHistorySnapshotSchema.nullable() }).strict(),
  calibration: z.literal("experimental"),
}).strict().superRefine((forecast, context) => {
  const fail = (message: string) => context.addIssue({ code: "custom", message });
  const cutoff = Date.parse(forecast.asOf); const tip = Date.parse(forecast.target.startsAt);
  if (cutoff >= tip) fail("V2 forecasts require a pregame cutoff.");
  const games = [forecast.sourceEvidence.current, forecast.sourceEvidence.prior].flatMap((snapshot) => snapshot?.games ?? []);
  const ids = games.map((game) => game.eventId);
  const expectedYear = new Date(tip).getUTCFullYear() + (new Date(tip).getUTCMonth() >= 8 ? 1 : 0);
  for (const [kind, snapshot] of Object.entries(forecast.sourceEvidence)) {
    if (!snapshot) continue;
    if (snapshot.playerId !== forecast.target.playerId || snapshot.season.year !== expectedYear - (kind === "prior" ? 1 : 0)
      || Date.parse(snapshot.observedAt) > cutoff || snapshot.games.some((game) => game.eventId === forecast.target.eventId || Date.parse(game.startsAt) >= cutoff || Date.parse(game.observedAt) > cutoff)) fail("V2 source must match player, explicit season and original cutoff.");
  }
  if (new Set(ids).size !== ids.length || JSON.stringify([...ids].sort()) !== JSON.stringify([...forecast.evidence.gameIds].sort())
    || forecast.roleSampleCount !== games.length || forecast.sampleCount !== games.filter((game) => game.minutes >= 5).length || forecast.sampleCount + forecast.roleOnlySampleCount !== games.length || forecast.effectiveSampleSize > forecast.sampleCount) fail("V2 original rate evidence and counts must agree.");
  const first = games.length ? Math.min(...games.map((game) => Date.parse(game.startsAt))) : null;
  const latest = games.length ? Math.max(...games.map((game) => Date.parse(game.startsAt))) : null;
  if ((forecast.evidence.firstGameAt === null ? null : Date.parse(forecast.evidence.firstGameAt)) !== first
    || (forecast.evidence.latestGameAt === null ? null : Date.parse(forecast.evidence.latestGameAt)) !== latest) fail("V2 source game window must match retained rows.");
  for (const clock of [forecast.evidence.baselineObservedAt, forecast.evidence.latestEvidenceAt, forecast.coverage.observedAt]) if (clock && (Date.parse(clock) > cutoff || Date.parse(clock) >= tip)) fail("V2 observations must precede tip and cutoff.");
  for (const stat of Object.values(forecast.stats)) {
    if (stat.interval && stat.interval.lower > stat.interval.upper) fail("V2 count quantiles must be ordered.");
    if (stat.distribution && (Math.abs(stat.point - stat.distribution.mean) > 0.000001 || stat.historyPoint === null || stat.perMinuteRate === null)) fail("V2 count distribution must match its point and rate.");
  }
  if (forecast.basis === "history" && (!games.length || forecast.projectedMinutes === null || Object.values(forecast.stats).some((stat) => !stat.distribution && stat.point !== 0))) fail("V2 history requires retained source and distributions for positive estimates.");
  if (forecast.basis === "baseline" && Object.values(forecast.stats).some((stat) => stat.baseline === null || stat.point !== stat.baseline || stat.distribution !== null)) fail("V2 baseline fallback requires actual observed baseline values.");
  const current = forecast.sourceEvidence.current;
  const prior = forecast.sourceEvidence.prior;
  const observations = [current?.observedAt, prior?.observedAt, forecast.evidence.baselineObservedAt, forecast.coverage.observedAt].filter((clock): clock is string => Boolean(clock));
  const latestObserved = observations.length ? Math.max(...observations.map(Date.parse)) : null;
  if ((forecast.evidence.latestEvidenceAt === null ? null : Date.parse(forecast.evidence.latestEvidenceAt)) !== latestObserved) fail("V2 latest evidence must match original source observations.");
  const participation = [forecast.coverage.latestDnpAt, forecast.coverage.latestMissingAt].filter((clock): clock is string => Boolean(clock));
  for (const clock of participation) if (Date.parse(clock) >= cutoff || !forecast.coverage.observedAt || Date.parse(clock) > Date.parse(forecast.coverage.observedAt)) fail("V2 participation clocks must be known before cutoff.");
  const expectedRisk = forecast.risks.filter((risk) => risk !== "experimental_uncalibrated_forecast");
  if (forecast.status === "research" && (forecast.basis !== "history" || expectedRisk.length > 0 || !current || current.games.length < 3 || forecast.sampleCount < 8 || forecast.effectiveSampleSize < 5
    || [current, prior].some((snapshot) => snapshot && (snapshot.coverage !== "complete" || Date.parse(snapshot.expiresAt) <= cutoff))
    || Object.values(forecast.stats).every((stat) => !stat.distribution)
    || forecast.projectedMinutes === null || forecast.projectedMinutes <= 0 || forecast.minutesDispersion === null || forecast.minutesDispersion / forecast.projectedMinutes > 0.3
    || current.games.some((game) => game.team !== forecast.target.team)
    || prior && prior.games.length > 0 && prior.games[0].team !== forecast.target.team && current.games.length < 8
    || !current.games.length || cutoff - Date.parse(current.games[0].startsAt) > 21 * 86_400_000
    || forecast.coverage.status !== "complete" || !forecast.coverage.observedAt || cutoff - Date.parse(forecast.coverage.observedAt) > 86_400_000
    || participation.some((clock) => Date.parse(clock) > Date.parse(current.games[0].startsAt)))) fail("V2 research requires sufficient current role and clean source evidence.");
});
const CountsV3MethodSchema = z.enum(["recent-20-count-mean-poisson-limit", "v2-count-fallback", "observed-baseline"]);
export const BasketballForecastV3Schema = z.object({
  ...BasketballForecastV2Schema.shape,
  modelVersion: z.literal(BASKETBALL_FORECAST_V3_VERSION),
  statMethods: z.object({
    PTS: z.enum(["v2-rate-minutes", "observed-baseline"]),
    REB: CountsV3MethodSchema,
    AST: z.enum(["v2-rate-minutes", "observed-baseline"]),
    "3PM": CountsV3MethodSchema,
  }).strict(),
}).strict().superRefine((forecast, context) => {
  const { statMethods, ...common } = forecast;
  // Reuse all original evidence/chronology validation without changing the V2 archive schema.
  const original = BasketballForecastV2Schema.safeParse({ ...common, modelVersion: BASKETBALL_FORECAST_VERSION });
  if (!original.success) for (const issue of original.error.issues) context.addIssue({ code: "custom", path: issue.path, message: issue.message });
  const fail = (message: string) => context.addIssue({ code: "custom", message });
  if (forecast.basis === "baseline") {
    if (Object.values(statMethods).some((method) => method !== "observed-baseline")) fail("V3 baseline method must identify actual observed baseline values.");
    return;
  }
  if (statMethods.PTS !== "v2-rate-minutes" || statMethods.AST !== "v2-rate-minutes") fail("V3 points and assists retain V2 numerical methods.");
  const games = forecast.sourceEvidence.current?.games ?? [];
  for (const [stat, key] of [["REB", "reb"], ["3PM", "threes"]] as const) {
    const method = statMethods[stat];
    if (method === "observed-baseline") fail("A history forecast cannot claim a baseline-only method.");
    if (method === "recent-20-count-mean-poisson-limit") {
      const expected = games.reduce((total, game) => total + game.stats[key], 0) / games.length;
      if (games.length < 8 || Math.abs(forecast.stats[stat].point - expected) > 0.000001) fail("V3 recent-count method requires eight current appearances and must match its retained counts.");
      const distribution = forecast.stats[stat].distribution;
      if (expected === 0 ? distribution !== null : !distribution || distribution.shape !== 1_000_000) fail("V3 recent-count uncertainty must identify the declared Poisson-limit baseline.");
      if (expected === 0 && (forecast.stats[stat].interval !== null || forecast.stats[stat].dispersion !== null)) fail("V3 zero recent counts cannot imply certain future zero production.");
    } else if (games.length >= 8) fail("V3 count fallback requires fewer than eight current appearances.");
  }
});
/** Archive readers retain exact V1/V2 validation; upgrading live generation never rewrites them. */
export const BasketballForecastSchema = z.union([BasketballForecastV1Schema, BasketballForecastV2Schema, BasketballForecastV3Schema]);
export type BasketballForecastV1 = z.infer<typeof BasketballForecastV1Schema>;
export type BasketballForecastV2 = z.infer<typeof BasketballForecastV2Schema>;
export type BasketballForecastV3 = z.infer<typeof BasketballForecastV3Schema>;
export type CountDistribution = z.infer<typeof CountDistributionSchema>;
export type BasketballForecast = z.infer<typeof BasketballForecastSchema>;
export type BasketballStatForecast = z.infer<typeof BasketballStatForecastSchema>;
export type ForecastExclusionReason = z.infer<typeof ForecastExclusionReasonSchema>;
