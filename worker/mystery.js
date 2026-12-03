// Mystery State daily: the server rebuilds the day's state (web/js/games/mystery/sim/mystery.js, over states.json and
// world.json) and scores the guesses. First finished game per player per day (worker/daily.js).
import { makeDaily } from "./daily.js";
import { makeHexMap } from "../web/js/games/shared/hexmap.js";
import { mysteryPool, mysteryAnswer, scoreMystery, dailySeed } from "../web/js/games/mystery/sim/mystery.js";

const daily = makeDaily({
  table: "mystery_daily", detail: "guesses_json", data: ["states", "world"],
  build: (d) => mysteryPool(d.states, d.world, makeHexMap(d.world)),
  puzzle: (pool, key) => ({ pool, answer: mysteryAnswer(pool, dailySeed(key)) }),
  score: ({ pool, answer }, body) => scoreMystery(pool, answer, body?.guesses),
  detailOf: (body) => body.guesses,
});

/** POST /api/mystery/daily {key, guesses: [abbr…]} → {score, rank, total} (stored: true on a resubmission). */
export const submitMysteryDaily = daily.submit;
/** GET /api/mystery/daily/:key?limit=20 → {key, total, top: [{rank, name, score}], you} */
export const mysteryDailyBoard = daily.board;
export const mysteryPoolFor = daily.pool;
