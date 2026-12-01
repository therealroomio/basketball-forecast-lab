import { BasketballForecastSchema, MIN_HISTORY_SAMPLES, type BasketballForecast } from "./forecast";

interface ForecastRowIdentity {
  id?: string;
  eventId?: string | null;
  team?: string;
  startsAt?: string | null;
  forecast?: BasketballForecast;
  stats?: object | null;
  statsCoverage?: "complete" | "partial" | "unavailable";
}

/** Saved forecasts remain tied to the original player, team, game and pre-tip cutoff. */
export function readRowForecast(row: ForecastRowIdentity, nowIso?: string): BasketballForecast | null {
  const parsed = BasketballForecastSchema.safeParse(row.forecast);
  if (!parsed.success) return null;
  const forecast = parsed.data;
  if (forecast.modelVersion === "nba-history-forecast-v1" && (row.stats === null || row.statsCoverage && row.statsCoverage !== "complete")) return null;
  const now = nowIso === undefined ? null : Date.parse(nowIso);
  if (now !== null && (!Number.isFinite(now) || Date.parse(forecast.asOf) > now)) return null;
  if (row.id !== forecast.target.playerId || row.eventId !== forecast.target.eventId
    || row.team !== forecast.target.team || !row.startsAt
    || Date.parse(row.startsAt) !== Date.parse(forecast.target.startsAt)
    || Date.parse(forecast.asOf) >= Date.parse(forecast.target.startsAt)
    || (forecast.evidence.latestEvidenceAt !== null && Date.parse(forecast.evidence.latestEvidenceAt) > Date.parse(forecast.asOf))
    || (forecast.evidence.baselineObservedAt !== null && Date.parse(forecast.evidence.baselineObservedAt) > Date.parse(forecast.asOf))
    || (forecast.modelVersion === "nba-history-forecast-v1" && forecast.status === "research" && (forecast.basis !== "history" || forecast.sampleCount < MIN_HISTORY_SAMPLES || forecast.effectiveSampleSize < 5 || forecast.coverage.status !== "complete"))) return null;
  return forecast;
}
