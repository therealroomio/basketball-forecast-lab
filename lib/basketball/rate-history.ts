import { z } from "zod";

export const RATE_HISTORY_VERSION = "nba-rate-history-v1";
export const MAX_RATE_HISTORY_GAMES = 20;
const Clock = z.string().datetime({ offset: true });
const Id = z.string().regex(/^[1-9]\d{0,19}$/);
const Count = z.number().int().min(0).max(300);
const NBA_TEAMS = new Set(["ATL", "BOS", "BKN", "BRK", "CHA", "CHI", "CLE", "DAL", "DEN", "DET", "GSW", "GS", "HOU", "IND", "LAC", "LAL", "MEM", "MIA", "MIL", "MIN", "NOP", "NO", "NYK", "NY", "OKC", "ORL", "PHI", "PHX", "PHO", "POR", "SAS", "SA", "SAC", "TOR", "UTA", "UTAH", "WAS", "WSH"]);
export const RateHistoryNbaTeamSchema = z.string().refine((team) => NBA_TEAMS.has(team), "Rate history requires a recognized NBA team or supported source alias.");
const ExclusionReason = z.enum(["explicit-all-star-exhibition", "explicit-nba-cup-championship"]);
const ExclusionGroup = z.object({ reason: ExclusionReason, count: z.number().int().min(0).max(90), eventIds: z.array(Id).max(90) }).strict();
const ExcludedOutOfScopeSchema = z.object({ reason: z.enum(["explicit-all-star-exhibition", "explicit-nba-cup-championship", "mixed-explicit-non-regular-season-events"]), count: z.number().int().min(0).max(90), eventIds: z.array(Id).max(90),
  byReason: z.array(ExclusionGroup).min(1).max(2).optional() }).strict().superRefine((value, context) => {
  const grouped = value.byReason?.flatMap((group) => group.eventIds);
  if (value.count !== value.eventIds.length || new Set(value.eventIds).size !== value.count
    || value.reason === "mixed-explicit-non-regular-season-events" && value.byReason?.length !== 2
    || value.byReason && (new Set(value.byReason.map((group) => group.reason)).size !== value.byReason.length
      || value.byReason.some((group) => group.count !== group.eventIds.length || value.reason !== "mixed-explicit-non-regular-season-events" && group.reason !== value.reason)
      || grouped?.length !== value.count || new Set(grouped).size !== value.count || grouped?.some((id) => !value.eventIds.includes(id))))
    context.addIssue({ code: "custom", message: "Excluded source identities and per-reason counts must agree." });
});
export const RateHistoryGameSchema = z.object({
  eventId: Id, playerId: Id, teamId: Id, opponentId: Id,
  team: RateHistoryNbaTeamSchema, opponent: RateHistoryNbaTeamSchema,
  startsAt: Clock, observedAt: Clock, minutes: z.number().finite().positive().max(90),
  stats: z.object({ pts: Count, reb: Count, ast: Count, threes: z.number().int().min(0).max(100) }).strict(),
  season: z.string().regex(/^\d{4}-\d{2}$/), seasonType: z.literal(2), source: z.literal("season game log"), status: z.literal("final"),
}).strict().superRefine((game, context) => {
  if (game.teamId === game.opponentId || game.team === game.opponent || Date.parse(game.observedAt) <= Date.parse(game.startsAt) || game.stats.threes * 3 > game.stats.pts)
    context.addIssue({ code: "custom", message: "Invalid final rate sample identity, clock or count." });
});
export const RateHistorySnapshotSchema = z.object({
  kind: z.literal(RATE_HISTORY_VERSION), playerId: Id,
  season: z.object({ year: z.number().int().min(2000).max(2200), label: z.string().regex(/^\d{4}-\d{2}$/), type: z.literal(2) }).strict(),
  observedAt: Clock, expiresAt: Clock, sourceUrl: z.string().url(),
  coverage: z.enum(["complete", "partial", "unavailable"]),
  window: z.literal("latest-20-regular-season-appearances"), totalGames: z.number().int().min(0).max(90),
  excludedOutOfScope: ExcludedOutOfScopeSchema.optional(),
  games: z.array(RateHistoryGameSchema).max(MAX_RATE_HISTORY_GAMES),
}).strict().superRefine((snapshot, context) => {
  const first = snapshot.season.year - 1;
  if (snapshot.season.label !== `${first}-${String(snapshot.season.year).slice(-2)}` || Date.parse(snapshot.expiresAt) <= Date.parse(snapshot.observedAt)
    || Date.parse(snapshot.expiresAt) - Date.parse(snapshot.observedAt) > 7 * 86_400_000
    || snapshot.totalGames < snapshot.games.length || new Set(snapshot.games.map((game) => game.eventId)).size !== snapshot.games.length
    || snapshot.totalGames + (snapshot.excludedOutOfScope?.count ?? 0) > 90
    || snapshot.excludedOutOfScope?.eventIds.some((eventId) => snapshot.games.some((game) => game.eventId === eventId))
    || snapshot.coverage === "unavailable" && snapshot.games.length > 0
    || snapshot.coverage === "complete" && snapshot.games.length !== Math.min(MAX_RATE_HISTORY_GAMES, snapshot.totalGames)
    || snapshot.games.some((game, index) => index > 0 && Date.parse(game.startsAt) >= Date.parse(snapshot.games[index - 1].startsAt))
    || snapshot.games.some((game) => game.playerId !== snapshot.playerId || game.season !== snapshot.season.label
      || Date.parse(game.observedAt) > Date.parse(snapshot.observedAt) || Date.parse(game.startsAt) < Date.UTC(first, 8, 1)
      || Date.parse(game.startsAt) >= Date.UTC(snapshot.season.year, 8, 1)))
    context.addIssue({ code: "custom", message: "Inconsistent explicit season rate evidence." });
});
export type RateHistoryGame = z.infer<typeof RateHistoryGameSchema>;
export type RateHistorySnapshot = z.infer<typeof RateHistorySnapshotSchema>;
export interface RateHistoryEvidence { current: RateHistorySnapshot | null; prior: RateHistorySnapshot | null }

/** Retrospectively fetched source rows for offline chronological evaluation.
 * observedAt is the genuine fetch clock, not historical pregame availability.
 * Complete means every returned regular-season row validated; absent unreported
 * appearances cannot be established without an independent season GP check.
 */
export interface RateHistoryReplaySource {
  kind: "nba-rate-replay-source-v1";
  sourceUrl: string; playerId: string; season: RateHistorySnapshot["season"]; observedAt: string;
  games: RateHistoryGame[]; totalGames: number; coverage: "complete" | "partial";
  excludedOutOfScope?: z.infer<typeof ExcludedOutOfScopeSchema>;
}
