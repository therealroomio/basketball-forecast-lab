import assert from "node:assert/strict";
import test from "node:test";
import { BasketballForecastSchema, BasketballHistorySampleSchema, MAX_HISTORY_SAMPLES, MIN_HISTORY_SAMPLES, forecastBasketballHistory, type BasketballForecastInput, type BasketballHistorySample } from "../lib/basketball/forecast";

const DAY = 86_400_000;
const asOf = "2026-10-20T20:00:00.000Z";
const startsAt = "2026-10-20T23:00:00.000Z";

function sample(index: number, overrides: Partial<BasketballHistorySample> = {}): BasketballHistorySample {
  const gameAt = Date.parse(asOf) - (index + 1) * 2 * DAY;
  return { playerId: "player-one", eventId: `previous-${index}`, team: "TOR", opponent: "BOS", startsAt: new Date(gameAt).toISOString(), observedAt: new Date(gameAt + 4 * 60 * 60_000).toISOString(), status: "final", minutes: 30, stats: { pts: 20 + index % 3, reb: 5 + index % 2, ast: 4 + index % 3, threes: 2 + index % 2 }, source: "boxscore", ...overrides };
}

function input(samples: unknown[] = Array.from({ length: 10 }, (_, index) => sample(index))): BasketballForecastInput {
  return { target: { playerId: "player-one", eventId: "target-event", team: "TOR", startsAt }, asOf, baseline: { pts: 15, reb: 4, ast: 3, threes: 1 }, baselineObservedAt: asOf, samples, coverage: { status: "complete", observedAt: asOf, requestedGames: samples.length, receivedGames: samples.length } };
}

test("history forecasts retain the prior separately and shrink observed per-minute production toward it", () => {
  const result = forecastBasketballHistory(input());
  assert.equal(BasketballForecastSchema.safeParse(result).success, true);
  assert.equal(result.basis, "history");
  assert.equal(result.status, "research");
  assert.equal(result.sampleCount, 10);
  assert.ok(result.effectiveSampleSize >= 5);
  assert.equal(result.projectedMinutes, 30);
  assert.equal(result.stats.PTS.baseline, 15);
  assert.ok(result.stats.PTS.point > 15);
  assert.ok(result.stats.PTS.point < result.stats.PTS.historyPoint!);
  assert.ok(result.historyWeight > 0 && result.historyWeight < 1);
  assert.ok(result.stats.PTS.perMinuteRate! > 0);
  assert.ok(result.stats.PTS.interval!.lower <= result.stats.PTS.point);
  assert.ok(result.stats.PTS.interval!.upper >= result.stats.PTS.point);
  assert.equal(result.stats.PTS.interval!.method, "experimental-empirical-envelope");
  assert.ok(result.risks.includes("experimental_uncalibrated_forecast"));
  assert.equal("winProbability" in result.stats.PTS, false);
  assert.equal("confidencePct" in result, false);
});

test("missing and thin histories retain baseline/watch with unavailable uncertainty metrics", () => {
  for (const count of [0, 5, MIN_HISTORY_SAMPLES - 1]) {
    const result = forecastBasketballHistory(input(Array.from({ length: count }, (_, index) => sample(index))));
    assert.equal(result.basis, "baseline");
    assert.equal(result.status, "watch");
    assert.equal(result.sampleCount, count);
    assert.equal(result.stats.PTS.point, 15);
    assert.equal(result.stats.PTS.historyPoint, null);
    assert.equal(result.stats.PTS.interval, null);
    assert.equal(result.stats.PTS.dispersion, null);
    assert.equal(result.historyWeight, 0);
  }
  assert.equal(forecastBasketballHistory(input([])).projectedMinutes, null);
});

test("exact player/team, final status, target-event and temporal gates reject contaminating evidence", () => {
  const cases: Array<[string, Partial<BasketballHistorySample>]> = [
    ["target_event", { eventId: "target-event" }],
    ["wrong_player", { playerId: "someone-else" }],
    ["wrong_team", { team: "NYK" }],
    ["not_final", { status: "in-progress" }],
    ["future_event", { startsAt }],
    ["future_observation", { observedAt: "2026-10-20T20:00:00.001Z" }],
    ["invalid_observation_time", { observedAt: sample(0).startsAt }],
    ["insufficient_minutes", { minutes: 0, stats: { pts: 0, reb: 0, ast: 0, threes: 0 } }],
  ];
  for (const [reason, overrides] of cases) {
    const result = forecastBasketballHistory(input([sample(0, overrides)]));
    assert.equal(result.sampleCount, 0, reason);
    assert.equal(result.exclusions[reason as keyof typeof result.exclusions], 1, reason);
    assert.equal(result.basis, "baseline", reason);
  }
  const atCutoff = forecastBasketballHistory(input([sample(0, { observedAt: asOf })]));
  assert.equal(atCutoff.sampleCount, 1);
});

test("invalid counts/minutes/source and inconsistent made threes cannot poison other samples", () => {
  const bad = [
    { ...sample(20), minutes: Number.NaN },
    { ...sample(21), minutes: -1 },
    { ...sample(22), stats: { pts: Number.POSITIVE_INFINITY, reb: 0, ast: 0, threes: 0 } },
    { ...sample(23), stats: { pts: 20, reb: 0.5, ast: 0, threes: 0 } },
    { ...sample(24), stats: { pts: 1, reb: 0, ast: 0, threes: 2 } },
    { ...sample(25), source: "synthetic" },
  ];
  const result = forecastBasketballHistory(input([...Array.from({ length: 8 }, (_, index) => sample(index)), ...bad]));
  assert.equal(result.sampleCount, 8);
  assert.equal(result.exclusions.invalid_sample, bad.length);
  assert.equal(result.basis, "history");
  assert.equal(BasketballHistorySampleSchema.safeParse(bad[0]).success, false);
});

test("duplicate games never increase sample strength and conflicts reject all versions of that game's boxscore", () => {
  const records = Array.from({ length: 8 }, (_, index) => sample(index));
  const once = forecastBasketballHistory(input(records));
  const repeated = forecastBasketballHistory(input([...records, ...Array.from({ length: 30 }, () => sample(0))]));
  assert.equal(repeated.sampleCount, 8);
  assert.equal(repeated.exclusions.duplicate_sample, 30);
  assert.equal(repeated.effectiveSampleSize, once.effectiveSampleSize);
  assert.deepEqual(repeated.stats, once.stats);
  const conflicting = forecastBasketballHistory(input([...records, sample(0, { stats: { pts: 30, reb: 5, ast: 4, threes: 2 } })]));
  assert.equal(conflicting.exclusions.conflicting_sample, 2);
  assert.equal(conflicting.sampleCount, 7);
  assert.equal(conflicting.basis, "baseline");
  assert.ok(conflicting.risks.includes("conflicting_boxscores_excluded"));
});

test("recency and a recent observed minutes change affect the forecast without a hand-authored opponent boost", () => {
  const stable = Array.from({ length: 10 }, (_, index) => sample(index, { minutes: 20, stats: { pts: 10, reb: 4, ast: 2, threes: 1 } }));
  const changed = stable.map((item, index) => index < 3 ? { ...item, minutes: 35, stats: { pts: 18, reb: 7, ast: 4, threes: 2 } } : item);
  const before = forecastBasketballHistory(input(stable));
  const after = forecastBasketballHistory(input(changed));
  assert.ok(after.projectedMinutes! > before.projectedMinutes!);
  assert.ok(after.stats.PTS.point > before.stats.PTS.point);
  assert.ok(after.minutesDispersion! > before.minutesDispersion!);
  assert.ok(after.risks.includes("recent_role_change"));
  assert.equal(after.status, "watch");
  assert.deepEqual(forecastBasketballHistory(input([...changed].reverse())).stats, after.stats);
});

test("partial, stale and inconsistent coverage plus undated baseline disable history-based projections", () => {
  for (const modify of [
    (data: BasketballForecastInput) => { data.coverage.status = "partial"; },
    (data: BasketballForecastInput) => { data.coverage.observedAt = null; },
    (data: BasketballForecastInput) => { data.coverage.observedAt = "2026-10-18T20:00:00.000Z"; },
    (data: BasketballForecastInput) => { data.baselineObservedAt = undefined; },
  ]) {
    const data = input(); modify(data);
    const result = forecastBasketballHistory(data);
    assert.equal(result.basis, "baseline");
    assert.equal(result.status, "watch");
    assert.equal(result.stats.PTS.interval, null);
  }
  assert.throws(() => forecastBasketballHistory({ ...input(), baselineObservedAt: startsAt }), /baseline observation/);
  const incomplete = input(Array.from({ length: 8 }, (_, index) => sample(index)));
  incomplete.coverage.requestedGames = 12;
  assert.throws(() => forecastBasketballHistory(incomplete), /Complete coverage/);
  const started = forecastBasketballHistory({ ...input(), asOf: startsAt });
  assert.equal(started.status, "watch");
  assert.equal(started.basis, "baseline");
});

test("window bounds and evidence provenance use only eligible observed games", () => {
  const records = Array.from({ length: 30 }, (_, index) => sample(index));
  const result = forecastBasketballHistory(input(records));
  assert.equal(result.sampleCount, MAX_HISTORY_SAMPLES);
  assert.equal(result.exclusions.outside_window, 10);
  assert.equal(result.evidence.gameIds[0], "previous-0");
  assert.equal(result.evidence.gameIds.at(-1), "previous-19");
  assert.equal(result.evidence.latestEvidenceAt, asOf);
  assert.equal(result.evidence.latestGameAt, sample(0).startsAt);
  assert.equal(result.evidence.firstGameAt, sample(19).startsAt);
  assert.equal(result.evidence.baselineObservedAt, asOf);
});

test("constant observations do not produce a false zero-width certainty interval", () => {
  const records = Array.from({ length: 8 }, (_, index) => sample(index, { stats: { pts: 15, reb: 4, ast: 3, threes: 1 } }));
  const result = forecastBasketballHistory(input(records));
  assert.equal(result.basis, "history");
  assert.equal(result.stats.PTS.point, 15);
  assert.equal(result.stats.PTS.dispersion, 0);
  assert.equal(result.stats.PTS.interval, null);
  assert.ok(result.risks.includes("constant_stat_history_interval_unavailable"));
});

test("recency changes the estimate while eight highly concentrated observations remain insufficient", () => {
  const records = Array.from({ length: 8 }, (_, index) => sample(index, { stats: { pts: 10, reb: 4, ast: 3, threes: 1 } }));
  const recentHigh = records.map((item, index) => index === 0 ? { ...item, stats: { ...item.stats, pts: 30 } } : item);
  const olderHigh = records.map((item, index) => index === 7 ? { ...item, stats: { ...item.stats, pts: 30 } } : item);
  assert.ok(forecastBasketballHistory(input(recentHigh)).stats.PTS.point > forecastBasketballHistory(input(olderHigh)).stats.PTS.point);
  const concentrated = records.map((item, index) => index === 0 ? item : {
    ...item,
    startsAt: new Date(Date.parse(asOf) - (300 + index) * DAY).toISOString(),
    observedAt: new Date(Date.parse(asOf) - (299 + index) * DAY).toISOString(),
  });
  const result = forecastBasketballHistory(input(concentrated));
  assert.equal(result.sampleCount, 8);
  assert.ok(result.effectiveSampleSize < 5);
  assert.equal(result.basis, "baseline");
  assert.ok(result.risks.includes("recency_concentrated_history"));
});

test("prior-season observations retain an explicit role warning and never become a current certainty claim", () => {
  const records = Array.from({ length: 8 }, (_, index) => sample(index, {
    startsAt: new Date(Date.parse(asOf) - (60 + index * 2) * DAY).toISOString(),
    observedAt: new Date(Date.parse(asOf) - (59 + index * 2) * DAY).toISOString(),
  }));
  const result = forecastBasketballHistory(input(records));
  assert.equal(result.basis, "history");
  assert.equal(result.status, "watch");
  assert.ok(result.risks.includes("history_from_prior_role_or_season"));
});

test("recent short played appearances reduce projected role instead of disappearing from history", () => {
  const older = Array.from({ length: 8 }, (_, index) => sample(index + 3));
  const short = Array.from({ length: 3 }, (_, index) => sample(index, { minutes: 4, stats: { pts: 2, reb: 0, ast: 0, threes: 0 } }));
  const result = forecastBasketballHistory(input([...older, ...short]));
  assert.equal(result.sampleCount, 8, "only stable exposures fit production rates");
  assert.equal(result.roleSampleCount, 11);
  assert.equal(result.roleOnlySampleCount, 3);
  assert.equal(result.exclusions.insufficient_minutes, 3);
  assert.ok(result.projectedMinutes! < 15, "recent four-minute games must dominate the observed role estimate");
  assert.equal(result.status, "watch");
  assert.ok(result.risks.includes("recent_role_change"));
  assert.ok(result.evidence.gameIds.includes("previous-0"));
  const tiny = short.map((item) => ({ ...item, minutes: 1 / 60, stats: { pts: 1, reb: 0, ast: 0, threes: 0 } }));
  const tinyResult = forecastBasketballHistory(input([...older, ...tiny]));
  assert.equal(tinyResult.sampleCount, 8);
  assert.ok(tinyResult.stats.PTS.perMinuteRate! < 1, "one-second exposure cannot inflate the fitted scoring rate");
  assert.equal(tinyResult.status, "watch");
});

test("explicit DNP and missing participation markers never fabricate zero outcomes or hide a recent absence", () => {
  const records = Array.from({ length: 8 }, (_, index) => sample(index));
  for (const key of ["latestDnpAt", "latestMissingAt"] as const) {
    const data = input(records);
    const marker = new Date(Date.parse(asOf) - DAY).toISOString();
    data.coverage[key] = marker;
    data.coverage.requestedGames = 9;
    data.coverage.receivedGames = 9;
    const result = forecastBasketballHistory(data);
    assert.equal(result.basis, "baseline", key);
    assert.equal(result.status, "watch", key);
    assert.equal(result.projectedMinutes, null, key);
    assert.equal(result.sampleCount, 8, key);
    assert.equal(result.stats.PTS.point, 15, key);
    assert.equal(result.stats.PTS.historyPoint, null, key);
    assert.equal(result.coverage[key], marker, key);
  }
  const recovered = input(records);
  recovered.coverage.latestDnpAt = new Date(Date.parse(asOf) - 20 * DAY).toISOString();
  recovered.coverage.requestedGames = 9;
  recovered.coverage.receivedGames = 9;
  const result = forecastBasketballHistory(recovered);
  assert.equal(result.sampleCount, 8);
  assert.equal(result.roleSampleCount, 8);
  assert.equal(result.basis, "history");
  assert.equal(result.status, "research");
  assert.equal(result.projectedMinutes, 30);
  assert.equal(result.evidence.gameIds.length, 8, "DNP is not a synthetic played game");
});

test("future participation markers fail closed without becoming current evidence", () => {
  for (const key of ["latestDnpAt", "latestMissingAt"] as const) {
    const data = input();
    data.coverage[key] = "2026-10-20T20:00:00.001Z";
    assert.throws(() => forecastBasketballHistory(data), /Participation markers/);
  }
});

test("saved forecast validation rejects target/duplicate game IDs and impossible sample relationships", () => {
  const valid = forecastBasketballHistory(input());
  const cases: Array<(value: typeof valid) => void> = [
    (value) => { value.evidence.gameIds[0] = value.target.eventId; },
    (value) => { value.evidence.gameIds[1] = value.evidence.gameIds[0]; },
    (value) => { value.roleSampleCount -= 1; },
    (value) => { value.roleOnlySampleCount += 1; },
    (value) => { value.effectiveSampleSize = value.sampleCount + 0.01; },
    (value) => { value.coverage.receivedGames = value.sampleCount - 1; value.coverage.requestedGames = value.coverage.receivedGames; },
  ];
  for (const change of cases) {
    const corrupt = structuredClone(valid); change(corrupt);
    assert.equal(BasketballForecastSchema.safeParse(corrupt).success, false);
  }
});

test("saved forecast validation rejects future history, coverage, baseline and source observations", () => {
  const valid = forecastBasketballHistory(input());
  const future = "2026-10-20T20:00:00.001Z";
  const cases: Array<(value: typeof valid) => void> = [
    (value) => { value.evidence.latestGameAt = value.target.startsAt; },
    (value) => { value.evidence.firstGameAt = value.evidence.latestGameAt; value.evidence.latestGameAt = value.evidence.firstGameAt ? new Date(Date.parse(value.evidence.firstGameAt) - DAY).toISOString() : null; },
    (value) => { value.coverage.observedAt = future; },
    (value) => { value.evidence.latestEvidenceAt = future; },
    (value) => { value.evidence.baselineObservedAt = future; },
    (value) => { value.evidence.latestEvidenceAt = value.evidence.latestGameAt; },
    (value) => { value.coverage.latestDnpAt = future; value.status = "watch"; },
    (value) => { value.coverage.latestMissingAt = future; value.status = "watch"; },
  ];
  for (const change of cases) {
    const corrupt = structuredClone(valid); change(corrupt);
    assert.equal(BasketballForecastSchema.safeParse(corrupt).success, false);
  }
});

test("saved forecast intervals must contain the point; research cannot conceal missing estimates or watch conditions", () => {
  const valid = forecastBasketballHistory(input());
  const cases: Array<(value: typeof valid) => void> = [
    (value) => { value.stats.PTS.interval = { lower: 100, upper: 0, method: "experimental-empirical-envelope" }; },
    (value) => { value.stats.PTS.interval = { lower: value.stats.PTS.point + 1, upper: value.stats.PTS.point + 2, method: "experimental-empirical-envelope" }; },
    (value) => { value.risks.push("recent_role_change"); },
    (value) => { value.risks.push("minutes_role_volatile"); },
    (value) => { value.evidence.baselineObservedAt = null; },
    (value) => { value.projectedMinutes = null; },
    (value) => { value.stats.PTS.dispersion = null; },
    (value) => { value.coverage.latestDnpAt = new Date(Date.parse(asOf) - DAY).toISOString(); },
    (value) => { value.coverage.latestMissingAt = new Date(Date.parse(asOf) - DAY).toISOString(); },
  ];
  for (const change of cases) {
    const corrupt = structuredClone(valid); change(corrupt);
    assert.equal(BasketballForecastSchema.safeParse(corrupt).success, false);
  }
  const collapsed = forecastBasketballHistory(input([
    ...Array.from({ length: 8 }, (_, index) => sample(index + 3)),
    ...Array.from({ length: 3 }, (_, index) => sample(index, { minutes: 4, stats: { pts: 1, reb: 0, ast: 0, threes: 0 } })),
  ]));
  assert.equal(BasketballForecastSchema.safeParse(collapsed).success, true);
  assert.equal(BasketballForecastSchema.safeParse({ ...collapsed, status: "research" }).success, false);
});
