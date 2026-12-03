// Anonymous play counts: POST /api/plays {game, event} adds one to today's (UTC) count for that game and event;
// GET /api/plays?days=14 reads them back. Nothing about the player is stored. The browser sends each game/event once
// a day at most (web/js/games/shared/plays.js); a per-IP limit (by salted hash, not stored with the counts) keeps a
// script from inflating them.
import { json, readJson, ipHash, rateLimit, HttpError } from "./http.js";
import { utcToday } from "./rules.js";
import { CATALOG } from "../web/js/games/catalog.js";

const GAME_IDS = new Set(CATALOG.map((g) => g.id));
const EVENTS = new Set(["start", "finish"]);
export const PLAYS_LIMIT = [120, 3600_000]; // per IP per hour

/** POST /api/plays {game, event: "start"|"finish"} → {ok: true} */
export async function addPlay(request, env) {
  const body = await readJson(request, 1024);
  if (!GAME_IDS.has(body?.game) || !EVENTS.has(body?.event)) throw new HttpError(400, "Unknown game or event");
  await rateLimit(env, `e:${await ipHash(env, request)}`, ...PLAYS_LIMIT);
  await env.DB.prepare("INSERT INTO plays (day, game, event, n) VALUES (?, ?, ?, 1) ON CONFLICT(day, game, event) DO UPDATE SET n = n + 1")
    .bind(utcToday(), body.game, body.event).run();
  return json({ ok: true });
}

/** GET /api/plays?days=14 → {days: [{day, games: {id: {start, finish}}}]} newest first, days with any plays only. */
export async function listPlays(request, env) {
  const days = Math.max(1, Math.min(90, Number.parseInt(new URL(request.url).searchParams.get("days") || "14", 10) || 14));
  const from = new Date(`${utcToday()}T00:00:00Z`);
  from.setUTCDate(from.getUTCDate() - (days - 1));
  const rows = (await env.DB.prepare("SELECT day, game, event, n FROM plays WHERE day >= ? ORDER BY day DESC, game")
    .bind(from.toISOString().slice(0, 10)).all()).results || [];
  const out = new Map();
  for (const r of rows) {
    const d = out.get(r.day) || out.set(r.day, {}).get(r.day);
    (d[r.game] ||= { start: 0, finish: 0 })[r.event] = r.n;
  }
  return json({ days: [...out].map(([day, games]) => ({ day, games })) });
}
