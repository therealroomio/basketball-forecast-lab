import assert from "node:assert/strict";
import test from "node:test";
import { BasketballForecastSchema, BasketballForecastV2Schema, countCdf, countLineProbabilities, forecastBasketballCounts, forecastBasketballHistory, replayBasketballCounts, type BasketballCountsInput } from "../lib/basketball/forecast";
import { readRowForecast } from "../lib/basketball/forecast-selection";
import type { RateHistorySnapshot } from "../lib/basketball/rate-history";

const asOf = "2026-10-24T20:00:00.000Z";
const startsAt = "2026-10-24T23:00:00.000Z";
function snapshot(kind: "current" | "prior", count: number, points = 20): RateHistorySnapshot {
  const year = kind === "current" ? 2027 : 2026;
  const latest = Date.parse(kind === "current" ? "2026-10-22T23:00:00.000Z" : "2026-04-10T23:00:00.000Z");
  return { kind: "nba-rate-history-v1", playerId: "1", season: { year, label: `${year - 1}-${String(year).slice(-2)}`, type: 2 },
    observedAt: asOf, expiresAt: startsAt, sourceUrl: `https://example.invalid/fixtures/gamelog?season=${year}`, coverage: "complete",
    window: "latest-20-regular-season-appearances", totalGames: count,
    games: Array.from({ length: count }, (_, index) => ({ eventId: String((kind === "current" ? 1000 : 2000) + index), playerId: "1", teamId: "28", opponentId: "2", team: "TOR", opponent: "BOS",
      startsAt: new Date(latest - index * 2 * 86_400_000).toISOString(), observedAt: asOf, minutes: 30, stats: { pts: points, reb: 5, ast: 4, threes: 1 },
      season: `${year - 1}-${String(year).slice(-2)}`, seasonType: 2, source: "season game log", status: "final" })) };
}
function input(current = snapshot("current", 6), prior = snapshot("prior", 12)): BasketballCountsInput {
  return { target: { playerId: "1", eventId: "9999", team: "TOR", startsAt }, asOf, history: { current, prior },
    recentCoverage: { status: "complete", observedAt: asOf, requestedGames: current.games.length, receivedGames: current.games.length } };
}
test("V2 retains genuine prior rates without fabricating a season baseline or requiring core aggregates", () => {
  const forecast = forecastBasketballCounts(input());
  assert.ok(forecast); assert.equal(forecast.modelVersion, "nba-history-forecast-v2");
  assert.equal(forecast.status, "research"); assert.equal(forecast.stats.PTS.baseline, null);
  assert.ok(Math.abs(forecast.stats.PTS.point - 20) < 1e-9); assert.equal(forecast.calibration, "experimental");
  assert.equal(forecast.sourceEvidence.prior?.games.length, 12);
  assert.ok(forecast.stats.PTS.distribution); assert.equal(forecast.stats.PTS.interval?.method, "experimental-count-predictive");
  assert.equal(BasketballForecastSchema.safeParse(forecast).success, true);
  assert.equal(readRowForecast({ id: "1", eventId: "9999", team: "TOR", startsAt, stats: null, statsCoverage: "unavailable", forecast }, asOf)?.modelVersion, "nba-history-forecast-v2");
});
test("a single opening-game spike shrinks toward previous-season production and remains Watch", () => {
  const forecast = forecastBasketballCounts(input(snapshot("current", 1, 45), snapshot("prior", 12, 15)));
  assert.ok(forecast); assert.equal(forecast.status, "watch"); assert.ok(forecast.stats.PTS.point > 15 && forecast.stats.PTS.point < 45);
  assert.ok(forecast.risks.includes("current_role_thin"));
});
test("missing rate evidence never becomes zero or a made-up line-derived baseline", () => {
  const missing = { ...input(), history: { current: null, prior: null } };
  assert.equal(forecastBasketballCounts(missing), null);
  const forecast = forecastBasketballCounts({ ...missing, baseline: { values: { pts: 12, reb: 3, ast: 2, threes: 0 }, observedAt: asOf } });
  assert.ok(forecast); assert.equal(forecast.basis, "baseline"); assert.equal(forecast.status, "watch"); assert.equal(forecast.stats.PTS.point, 12); assert.equal(forecast.stats.PTS.distribution, null);
});
test("future/wrong-season source is excluded; stale, traded and recent DNP evidence cannot become Research", () => {
  const future = input(); future.history.current!.observedAt = "2026-10-24T21:00:00.000Z";
  const rejected = forecastBasketballCounts(future); assert.ok(rejected); assert.equal(rejected.sourceEvidence.current, null); assert.equal(rejected.status, "watch");
  const stale = input(); stale.history.prior!.observedAt = "2026-10-24T18:00:00.000Z"; stale.history.prior!.expiresAt = "2026-10-24T19:00:00.000Z";
  for (const game of stale.history.prior!.games) game.observedAt = stale.history.prior!.observedAt;
  const watched = forecastBasketballCounts(stale); assert.ok(watched); assert.equal(watched.status, "watch");
  assert.equal(BasketballForecastV2Schema.safeParse({ ...watched, status: "research", risks: ["experimental_uncalibrated_forecast"] }).success, false);
  const traded = input(); traded.history.prior!.games[0].team = "NYK";
  assert.ok(forecastBasketballCounts(traded)?.risks.includes("team_or_role_transition"));
  const dnp = input(); dnp.recentCoverage!.latestDnpAt = "2026-10-23T23:00:00.000Z";
  assert.ok(forecastBasketballCounts(dnp)?.risks.includes("recent_dnp"));
  const wrongSeason = input(); wrongSeason.history.current = snapshot("prior", 12);
  assert.equal(forecastBasketballCounts(wrongSeason)?.sourceEvidence.current, null);
});
test("discrete probability respects pushes and skew instead of choosing direction from the mean", () => {
  const distribution = { family: "negative-binomial" as const, mean: 2, shape: 2, variance: 4 };
  const integer = countLineProbabilities(distribution, 1);
  assert.ok(Math.abs(integer.under - 0.25) < 1e-9); assert.ok(Math.abs(integer.push - 0.25) < 1e-9); assert.ok(Math.abs(integer.over - 0.5) < 1e-9);
  const skew = countLineProbabilities({ family: "negative-binomial", mean: 2, shape: 0.3, variance: 2 + 4 / 0.3 }, 1.5);
  assert.equal(skew.push, 0); assert.ok(skew.under > skew.over); // mean 2 is above 1.5, yet Under is more probable.
  const zero = countLineProbabilities({ family: "negative-binomial", mean: 0, shape: 1, variance: 0 }, 0);
  assert.deepEqual(zero, { over: 0, under: 0, push: 1 });
  assert.ok(Number.isFinite(countCdf({ family: "negative-binomial", mean: 80, shape: 1_000_000, variance: 80.0064 }, 80)));
  assert.ok(countLineProbabilities({ family: "negative-binomial", mean: 80, shape: 1_000_000, variance: 80.0064 }, 300).over > 0);
});
test("the original V1 forecaster and archive schema remain available unchanged", () => {
  const old = forecastBasketballHistory({ target: { playerId: "1", eventId: "9999", team: "TOR", startsAt }, asOf,
    baseline: { pts: 10, reb: 2, ast: 3, threes: 1 }, baselineObservedAt: asOf, samples: [], coverage: { status: "unavailable", observedAt: null, requestedGames: 0, receivedGames: 0 } });
  assert.equal(old.modelVersion, "nba-history-forecast-v1"); assert.equal(BasketballForecastSchema.safeParse(old).success, true);
});

test("all-zero observed counts never establish a certain future count", () => {
  const evidence = input();
  for (const source of [evidence.history.current, evidence.history.prior]) for (const game of source?.games ?? []) game.stats = { pts: 0, reb: 0, ast: 0, threes: 0 };
  const forecast = forecastBasketballCounts(evidence); assert.ok(forecast); assert.equal(forecast.status, "watch");
  assert.equal(forecast.stats.PTS.point, 0); assert.equal(forecast.stats.PTS.distribution, null); assert.equal(forecast.stats.PTS.interval, null);
});

test("tagged replay preserves later source observation clocks and cannot parse as a genuine pregame forecast", () => {
  const original = input(); const observedToday = "2027-02-01T20:00:00.000Z";
  for (const source of [original.history.current, original.history.prior]) {
    if (!source) continue;
    source.observedAt = observedToday; source.expiresAt = "2027-02-01T21:00:00.000Z";
    for (const game of source.games) game.observedAt = observedToday;
  }
  assert.equal(forecastBasketballCounts(original), null);
  const before = JSON.stringify(original.history);
  const replay = replayBasketballCounts({ target: original.target, reconstructedAsOf: original.asOf, history: original.history });
  assert.ok(replay); assert.equal(replay.kind, "nba-retrospective-count-replay-v1");
  assert.equal(replay.sourceEvidence.current?.observedAt, observedToday);
  assert.ok(replay.rawSourceObservedAt.includes(observedToday)); assert.equal(JSON.stringify(original.history), before);
  assert.equal(BasketballForecastSchema.safeParse(replay).success, false);
  assert.equal("asOf" in replay, false); assert.equal(replay.pregameEvidence, false); assert.equal(replay.availabilityEvidence, null); assert.equal(replay.quoteEvidence, null);
  assert.ok(replay.risks.includes("source_observed_after_reconstructed_cutoff"));
});
test("replay and live share numerical math, and replay still excludes a target/future game", () => {
  const original = input(); const live = forecastBasketballCounts(original);
  const replay = replayBasketballCounts({ target: original.target, reconstructedAsOf: original.asOf, history: original.history, recentCoverage: original.recentCoverage });
  assert.ok(live); assert.ok(replay); assert.deepEqual(replay.stats, live.stats); assert.equal(replay.projectedMinutes, live.projectedMinutes);
  const contaminated = input(); contaminated.history.current!.games[0].eventId = contaminated.target.eventId;
  const excluded = replayBasketballCounts({ target: contaminated.target, reconstructedAsOf: contaminated.asOf, history: contaminated.history });
  assert.ok(excluded); assert.equal(excluded.sourceEvidence.current, null); assert.ok(excluded.risks.includes("current_history_invalid"));
  assert.equal(replayBasketballCounts({ target: original.target, reconstructedAsOf: original.asOf, history: { current: null, prior: null } }), null);
});
