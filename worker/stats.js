// GET /api/account/stats: the signed-in player's record across the games (docs/MULTIPLAYER.md "Login").
import { json, requirePlayer } from "./http.js";
import { utcToday } from "./rules.js";


/** The longest run of consecutive days among date keys. */
export function longestStreak(keys) {
  const days = [...new Set(keys)].map((k) => Date.parse(`${k}T00:00:00Z`) / 86400000).filter(Number.isFinite).sort((a, b) => a - b);
  let best = 0, run = 0;
  days.forEach((d, i) => { run = i && d === days[i - 1] + 1 ? run + 1 : 1; if (run > best) best = run; });
  return best;
}

/** Days in a row, ending today or yesterday (UTC), among date keys. */
export function streak(keys, today) {
  const set = new Set(keys);
  let d = set.has(today) ? today : null;
  if (!d) {
    const y = new Date(`${today}T00:00:00Z`);
    y.setUTCDate(y.getUTCDate() - 1);
    d = y.toISOString().slice(0, 10);
    if (!set.has(d)) return 0;
  }
  let n = 0;
  const cur = new Date(`${d}T00:00:00Z`);
  while (set.has(cur.toISOString().slice(0, 10))) { n++; cur.setUTCDate(cur.getUTCDate() - 1); }
  return n;
}

/**
 * The daily games in the account record: [stats code, table, score expression, extra column or null]. The merge in
 * worker/auth.js copies an anonymous player's old results into merged_daily with the same codes and expressions.
 */
export const DAILY_HISTORY = [
  ["wm", "wm_daily", "score", null],
  ["fd", "fd_daily", "score", "towns"],
  ["md", "ml_daily", "ROUND(uplift * 10000)", "scenario"],
  ["pp", "pp_daily", "score", null],
  ["dl", "duel_daily", "streak", null],
  ["tr", "trip_daily", "score", null],
  ["ld", "lens_daily", "score", null],
  ["rk", "rank_daily", "score", null],
  ["sh", "shapes_daily", "score", null],
  ["lk", "link_daily", "score", null],
  ["bp", "guess_daily", "score", null],
  ["st", "settle_daily", "score", null],
  ["ds", "districts_daily", "score", null],
  ["ms", "mystery_daily", "score", null],
];

/** A player's results in one game, newest first: their own boards' rows plus merged ones for days they lack. */
const historyQuery = (env, id, [code, table, expr, extra]) => env.DB.prepare(
  `SELECT key, ${expr} AS score${extra ? `, ${extra}` : ""} FROM ${table} WHERE player = ?1
   UNION ALL
   SELECT key, score${extra ? `, extra AS ${extra}` : ""} FROM merged_daily
     WHERE player = ?1 AND game = ?2 AND key NOT IN (SELECT key FROM ${table} WHERE player = ?1)
   ORDER BY key DESC LIMIT 400`,
).bind(id, code).all();

export async function accountStats(request, env) {
  const me = await requirePlayer(env, request);
  const [hist, ml] = await Promise.all([
    Promise.all(DAILY_HISTORY.map((g) => historyQuery(env, me.id, g))),
    env.DB.prepare(
      `SELECT r.scenario, r.uplift, r.year, r.seed,
         (SELECT COUNT(*) FROM ml_runs x WHERE x.scenario = r.scenario AND x.uplift > r.uplift) + 1 AS rank,
         (SELECT COUNT(*) FROM ml_runs x WHERE x.scenario = r.scenario) AS total
       FROM ml_runs r WHERE r.player = ? ORDER BY r.scenario`,
    ).bind(me.id).all(),
  ]);
  const today = utcToday();
  const sum = (rows) => {
    const scores = rows.map((r) => r.score);
    return {
      played: rows.length,
      best: scores.length ? Math.max(...scores) : null,
      avg: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null,
      streak: streak(rows.map((r) => r.key), today),
      recent: rows.slice(0, 7),
    };
  };

  const out = Object.fromEntries(DAILY_HISTORY.map(([code], i) => [code, sum(hist[i].results || [])]));
  // any daily at all: the days with at least one finished daily (Which Metro? counts by the player's local date)
  const anyKeys = hist.flatMap((h) => (h.results || []).map((r) => r.key));
  const any = { days: new Set(anyKeys).size, streak: streak(anyKeys, today), longest: longestStreak(anyKeys) };
  return json({ ...out, any, ml: ml.results || [] });
}
