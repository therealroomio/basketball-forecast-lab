import assert from "node:assert/strict";
import test from "node:test";
import { forecastBasketballHistory } from "../lib/basketball/forecast";
import { evaluateForecastObservations, type ForecastObservation } from "../lib/basketball/evaluation";

const options = { asOf: "2026-11-01T00:00:00Z", holdoutStartsAt: "2026-10-15T00:00:00Z" };
const DAY = 86_400_000;
const iso = (instant: number) => new Date(instant).toISOString();

// Synthetic fixtures exercise validation and arithmetic, never stand in for performance evidence.
function observation(id = "archive-1", day = 10): ForecastObservation {
  const predicted = Date.parse(`2026-10-${day}T18:00:00Z`);
  const startsAt = iso(predicted + 3 * 60 * 60_000);
  const samples = Array.from({ length: 10 }, (_, index) => ({ playerId: "player-1", eventId: `prior-${index}`, team: "TOR", opponent: "BOS",
    startsAt: iso(predicted - (index + 1) * 2 * DAY), observedAt: iso(predicted - (index + 1) * 2 * DAY + 4 * 60 * 60_000),
    status: "final" as const, minutes: 30, stats: { pts: 20, reb: 6, ast: 5, threes: 2 }, source: "boxscore" as const }));
  const forecast = forecastBasketballHistory({ target: { eventId: `game-${day}`, playerId: "player-1", team: "TOR", startsAt },
    asOf: iso(predicted), baseline: { pts: 20, reb: 6, ast: 5, threes: 2 }, baselineObservedAt: iso(predicted), samples,
    coverage: { status: "complete", observedAt: iso(predicted), requestedGames: 10, receivedGames: 10 } });
  const target = { eventId: forecast.target.eventId, playerId: "player-1", startsAt, stat: "PTS" as const };
  const baseline = { value: 18, source: "archived synthetic season statistics", observedAt: iso(predicted),
    firstGameAt: samples.at(-1)!.startsAt, latestGameAt: samples[0].startsAt, sampleCount: 10 };
  return { id, environment: "test-only", season: "2026-27", modelVersion: "analytics-v1", featureVersion: "features-v1",
    capturedAt: iso(predicted + 1), stat: "PTS", forecast, sourceEvidence: [{ source: "synthetic boxscores", observedAt: iso(predicted) }],
    postedQuote: { ...target, line: 19.5, side: "over", bookmaker: "test-book", source: "test-quote", sourceRecordId: "quote-1",
      americanPrice: -110, observedAt: iso(predicted - 60_000), expiresAt: startsAt },
    baselines: { season: baseline, recent: { ...baseline, value: 21, source: "archived recent-game mean", sampleCount: 5 } },
    outcome: { ...target, status: "final", value: 22, source: "boxscore", sourceRecordId: `boxscore-${day}`,
      finalizedAt: iso(Date.parse(startsAt) + 3 * 60 * 60_000), observedAt: iso(Date.parse(startsAt) + 4 * 60 * 60_000) } };
}

function reason(row: ForecastObservation) {
  return evaluateForecastObservations([row], options).exclusions[0]?.reason;
}

test("errors use exact matched observations and signed forecast-minus-actual arithmetic", () => {
  const first = observation();
  const second = observation("archive-2", 12);
  second.outcome.value = 16;
  const report = evaluateForecastObservations([second, first], options);
  assert.equal(report.status, "ready");
  assert.equal(report.acceptedCount, 2);
  assert.equal(report.cohorts.length, 1);
  const cohort = report.cohorts[0];
  assert.deepEqual(cohort.observationIds, [first.id, second.id]);
  assert.deepEqual(cohort.stats.PTS.forecast, { n: 2, mae: 3, rmse: Math.sqrt(10), signedError: 1 });
  assert.equal(cohort.stats.PTS.seasonBaseline.baseline.mae, 3);
  assert.equal(cohort.stats.PTS.recentBaseline.baseline.mae, 3);
  assert.equal(cohort.stats.PTS.seasonBaseline.maeImprovement, 0);
  assert.deepEqual(cohort.stats.REB.forecast, { n: 0, mae: null, rmse: null, signedError: null });
  assert.equal("probability" in cohort.stats.PTS, false);
});

test("forecast, capture, source, quote and baseline times cannot use postprediction knowledge", () => {
  const cases: Array<[string, (row: ForecastObservation) => void]> = [
    ["forecast_not_pregame", (row) => { row.capturedAt = row.forecast.target.startsAt; }],
    ["forecast_not_pregame", (row) => { row.capturedAt = "2026-10-10T17:59:59Z"; }],
    ["future_evidence", (row) => { row.sourceEvidence[0].observedAt = row.capturedAt; }],
    ["quote_unavailable_at_prediction", (row) => { row.postedQuote.observedAt = row.capturedAt; }],
    ["quote_unavailable_at_prediction", (row) => { row.postedQuote.expiresAt = row.forecast.asOf; }],
    ["baseline_unavailable_at_prediction", (row) => { row.baselines.recent.observedAt = row.capturedAt; }],
    ["baseline_unavailable_at_prediction", (row) => { row.baselines.season.latestGameAt = row.forecast.asOf; }],
  ];
  for (const [expected, mutate] of cases) {
    const row = observation(); mutate(row);
    assert.equal(reason(row), expected);
  }
  const forecastWithFutureSource = observation();
  forecastWithFutureSource.forecast.evidence.latestEvidenceAt = forecastWithFutureSource.capturedAt;
  assert.equal(reason(forecastWithFutureSource), "invalid_observation", "existing forecast schema also rejects future evidence");
});

test("wrong event, player, stat or tip never joins a forecast to price or outcome", () => {
  for (const target of ["postedQuote", "outcome"] as const) {
    for (const mutate of [
      (row: ForecastObservation) => { row[target].eventId = "other-event"; },
      (row: ForecastObservation) => { row[target].playerId = "other-player"; },
      (row: ForecastObservation) => { row[target].stat = "REB"; },
      (row: ForecastObservation) => { row[target].startsAt = "2026-10-10T21:00:01Z"; },
    ]) { const row = observation(); mutate(row); assert.equal(reason(row), "identity_mismatch"); }
  }
  for (const mutate of [
    (row: ForecastObservation) => { row.postedQuote.line = Number.NaN; },
    (row: ForecastObservation) => { row.postedQuote.americanPrice = -1; },
    (row: ForecastObservation) => { row.postedQuote.sourceRecordId = ""; },
  ]) { const row = observation(); mutate(row); assert.equal(reason(row), "invalid_observation"); }
});

test("only observed final outcomes after tipoff and before report cutoff are scored", () => {
  for (const status of ["in-progress", "void"] as const) {
    const row = observation(); row.outcome.status = status;
    assert.equal(reason(row), "outcome_not_final");
  }
  const early = observation(); early.outcome.finalizedAt = early.forecast.target.startsAt;
  assert.equal(reason(early), "outcome_unavailable");
  const reversed = observation(); reversed.outcome.observedAt = reversed.forecast.target.startsAt;
  assert.equal(reason(reversed), "outcome_unavailable");
  const future = observation(); future.outcome.observedAt = "2026-11-01T00:00:01Z";
  assert.equal(reason(future), "outcome_unavailable");
});

test("chronological holdout separates training availability and never shuffles rows", () => {
  const development = observation("development", 10);
  const holdout = observation("holdout", 20);
  const report = evaluateForecastObservations([holdout, development], options);
  assert.deepEqual(report.cohorts.map((cohort) => [cohort.partition, cohort.observationIds]), [
    ["development", [development.id]], ["holdout", [holdout.id]],
  ]);
  const straddles = observation("straddles", 14);
  straddles.outcome.observedAt = options.holdoutStartsAt;
  assert.equal(reason(straddles), "crosses_split_boundary");
  assert.throws(() => evaluateForecastObservations([], { ...options, holdoutStartsAt: options.asOf }), /Holdout/);
});

test("model, feature, environment, season and basis revisions are independent cohorts", () => {
  const base = observation();
  const model = observation("model"); model.modelVersion = "analytics-v2";
  const feature = observation("feature"); feature.featureVersion = "features-v2";
  const season = observation("season"); season.season = "2025-26";
  const environment = observation("environment"); environment.environment = "other-test-only";
  const report = evaluateForecastObservations([base, model, feature, season, environment], options);
  assert.equal(report.cohorts.length, 5);
  assert.ok(report.cohorts.every((cohort) => cohort.stats.PTS.forecast.n === 1));
});

test("duplicates and later revisions cannot inflate n or select the most accurate forecast", () => {
  const early = observation();
  const later = structuredClone(early); later.id = "later";
  later.forecast.asOf = "2026-10-10T19:00:00Z"; later.capturedAt = later.forecast.asOf;
  later.forecast.stats.PTS.point = 22;
  const report = evaluateForecastObservations([later, early, structuredClone(early)], options);
  assert.equal(report.acceptedCount, 1);
  assert.equal(report.cohorts[0].stats.PTS.forecast.mae, 2);
  assert.deepEqual(report.cohorts[0].observationIds, [early.id]);
  assert.deepEqual(report.exclusions.map((item) => item.reason).sort(), ["duplicate_observation", "later_forecast"]);
  const conflicting = structuredClone(early); conflicting.id = "conflicting"; conflicting.outcome.value = 23;
  const conflictReport = evaluateForecastObservations([early, conflicting], options);
  assert.equal(conflictReport.acceptedCount, 0);
  assert.ok(conflictReport.exclusions.every((item) => item.reason === "conflicting_observation"));
});

test("empty or unusable data reports unavailable with no invented zero-error history", () => {
  for (const rows of [[], [{ predictedValue: 20, outcome: 22 }]]) {
    const report = evaluateForecastObservations(rows, options);
    assert.equal(report.status, "unavailable");
    assert.equal(report.acceptedCount, 0);
    assert.deepEqual(report.cohorts, []);
    assert.ok(report.limitations.some((message) => message.includes("historical performance is unavailable")));
  }
});

test("simultaneous baseline conflicts and reused IDs cannot select a favorable comparison", () => {
  const first = observation();
  const baselineConflict = structuredClone(first); baselineConflict.id = "baseline-conflict";
  baselineConflict.baselines.season.value = first.outcome.value;
  const reusedId = structuredClone(first); reusedId.postedQuote.line = 20.5;
  for (const other of [baselineConflict, reusedId]) {
    const report = evaluateForecastObservations([first, other], options);
    assert.equal(report.acceptedCount, 0);
    assert.deepEqual(report.exclusions.map((item) => item.reason), ["conflicting_observation", "conflicting_observation"]);
  }
});

test("every supported count stat is evaluated on its own actual and captured baselines", () => {
  const rows = (["PTS", "REB", "AST", "3PM"] as const).map((stat) => {
    const row = observation(`stat-${stat}`); row.stat = stat; row.postedQuote.stat = stat; row.outcome.stat = stat;
    const predicted = row.forecast.stats[stat].point;
    row.outcome.value = predicted + 1;
    row.baselines.season.value = predicted - 1;
    row.baselines.recent.value = predicted + 2;
    return row;
  });
  const report = evaluateForecastObservations(rows, options);
  assert.equal(report.acceptedCount, 4);
  for (const stats of Object.values(report.cohorts[0].stats)) {
    assert.deepEqual(stats.forecast, { n: 1, mae: 1, rmse: 1, signedError: -1 });
    assert.equal(stats.seasonBaseline.maeImprovement, 1);
    assert.equal(stats.recentBaseline.maeImprovement, 0);
  }
});
