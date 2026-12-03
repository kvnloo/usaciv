// Districts daily: the server rebuilds the day's state, starting map and par (web/js/games/districts/sim/districts.js,
// over world.json and counties.json) and scores the submitted plan. First finished game per player per day
// (worker/daily.js).
import { makeDaily } from "./daily.js";
import { makeHexMap } from "../web/js/games/shared/hexmap.js";
import { districtsEnv, districtsPuzzle, scorePlan, dailySeed } from "../web/js/games/districts/sim/districts.js";

const cache = new Map(); // seed → puzzle (with its par), per isolate
/** The puzzle for a seed, cached (a par search takes a few milliseconds). */
export function districtsFor(E, seed) {
  let P = cache.get(seed);
  if (!P) {
    P = districtsPuzzle(E, seed);
    if (cache.size > 64) cache.delete(cache.keys().next().value);
    cache.set(seed, P);
  }
  return P;
}

const daily = makeDaily({
  table: "districts_daily", detail: "plan_json", data: ["world", "counties"],
  build: (d) => districtsEnv({ world: d.world, counties: d.counties }, makeHexMap(d.world)),
  puzzle: (E, key) => districtsFor(E, dailySeed(key)),
  score: (P, body) => scorePlan(P, body?.plan),
  detailOf: (body) => body.plan,
});

/** POST /api/districts/daily {key, plan: [district per hex]} → {score, rank, total} (stored: true on a resubmission). */
export const submitDistrictsDaily = daily.submit;
/** GET /api/districts/daily/:key?limit=20 → {key, total, top: [{rank, name, score}], you} */
export const districtsDailyBoard = daily.board;
export const districtsEnvFor = daily.pool;
