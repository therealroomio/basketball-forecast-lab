import { forecastBasketballHistory } from "../lib/basketball/forecast";

export const statLabels = { PTS: "Points", REB: "Rebounds", AST: "Assists", "3PM": "Threes" } as const;
export type Stat = keyof typeof statLabels;
const statKeys = { PTS: "pts", REB: "reb", AST: "ast", "3PM": "threes" } as const;
const cutoff = "2026-12-01T17:00:00.000Z";
const start = "2026-12-02T00:30:00.000Z";

const baselines = [
  { id: "marin", name: "Kai Marin", team: "Harbor Comets", code: "HBR", pts: 22, reb: 6, ast: 7, threes: 3 },
  { id: "vale", name: "Soren Vale", team: "Mesa Owls", code: "MSA", pts: 19, reb: 9, ast: 3, threes: 1 },
  { id: "bell", name: "Tari Bell", team: "Harbor Comets", code: "HBR", pts: 16, reb: 4, ast: 4, threes: 2 },
  { id: "okoro", name: "Jules Okoro", team: "Mesa Owls", code: "MSA", pts: 14, reb: 7, ast: 5, threes: 2 },
  { id: "quinn", name: "Noel Quinn", team: "Mesa Owls", code: "MSA", pts: 12, reb: 4, ast: 6, threes: 3 },
  { id: "ray", name: "Drew Ray", team: "Harbor Comets", code: "HBR", pts: 10, reb: 8, ast: 2, threes: 0 },
];

const toIso = (time: number) => new Date(time).toISOString();

export const players = baselines.map(({ id, name, team, code, ...baseline }, playerIndex) => {
  const samples = Array.from({ length: 9 }, (_, game) => {
    const startsAt = Date.parse(cutoff) - (game * 2 + 1) * 86_400_000;
    return {
      eventId: `fixture-${game}`,
      playerId: id,
      team: code,
      opponent: code === "HBR" ? "MSA" : "HBR",
      status: "final",
      startsAt: toIso(startsAt),
      observedAt: toIso(startsAt + 14_400_000),
      minutes: 30 + ((game + playerIndex) % 7),
      stats: { pts: baseline.pts + ((game * 2 + playerIndex) % 9) - 4, reb: baseline.reb + (game % 5) - 2, ast: baseline.ast + (game % 3) - 1, threes: Math.max(0, baseline.threes + (game % 3) - 1) },
      source: "boxscore",
    };
  });
  return {
    id, name, team, code, samples,
    forecast: forecastBasketballHistory({
      target: { eventId: "demo-slate", playerId: id, team: code, startsAt: start },
      asOf: cutoff,
      baseline,
      baselineObservedAt: cutoff,
      samples,
      coverage: { status: "complete", observedAt: cutoff, requestedGames: samples.length, receivedGames: samples.length },
    }),
    actual: { PTS: baseline.pts + (playerIndex % 2 === 0 ? 4 : -2), REB: baseline.reb + (playerIndex % 3) - 1, AST: baseline.ast + 1, "3PM": baseline.threes },
  };
});

export type Player = typeof players[number];
export const sampleValue = (sample: Player["samples"][number], stat: Stat) => sample.stats[statKeys[stat]];
