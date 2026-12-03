// Mystery State (web/js/games/mystery/sim/mystery.js), the Worker's /api/mystery/daily and its race scorer. node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import * as M from "../../web/js/games/mystery/sim/mystery.js";
import { makeHexMap } from "../../web/js/games/shared/hexmap.js";
import { makeD1 } from "./d1shim.mjs";
import { utcToday } from "../../worker/rules.js";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "cloudflare:workers") return { url: "data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}", shortCircuit: true };
    return next(spec, ctx);
  },
});
const worker = (await import("../../worker/index.js")).default;
const { RACE_GAMES, raceProgress } = await import("../../worker/racegames.js");
const dataUrl = (n) => new URL(`../../web/data/${n}.json`, import.meta.url);
const J = (n) => JSON.parse(readFileSync(dataUrl(n)));
const world = J("world");
const pool = M.mysteryPool(J("states"), world, makeHexMap(world));
const assets = { fetch: async (req) => new Response(readFileSync(dataUrl(new URL(req.url).pathname.match(/\/data\/(\w+)\.json/)[1]))) };
const S = (a) => pool.find((s) => s.abbr === a);

test("pool: the 48 contiguous states with their numbers, centres and neighbours", () => {
  assert.equal(pool.length, 48);
  assert.ok(!S("DC"));
  assert.ok(S("CA").pop > 3.5e7 && S("CA").income > 8e4);
  assert.ok(S("NV").nb.has("CA") && S("CA").nb.has("OR") && !S("CA").nb.has("TX"));
  assert.ok(S("ME").nb.size === 1 && S("ME").nb.has("NH"));
  assert.ok(Math.abs(M.kmBetween(S("CA"), S("NY")) - 3500) < 700, `${M.kmBetween(S("CA"), S("NY"))} km`);
});

test("clues: direction, distance, border, higher/lower/same", () => {
  const c = M.clueFor(pool, "CA", "NY");
  assert.equal(c.correct, false);
  assert.equal(c.dir, "E");
  assert.equal(c.neighbour, false);
  assert.equal(c.attrs.find((a) => a.id === "pop").cmp, "down", "New York has fewer people than California");
  assert.equal(M.clueFor(pool, "NY", "CA").dir, "W");
  assert.equal(M.clueFor(pool, "MN", "TX").dir, "S");
  assert.equal(M.clueFor(pool, "OR", "CA").neighbour, true);
  const hit = M.clueFor(pool, "OH", "OH");
  assert.ok(hit.correct && hit.km === 0 && hit.attrs.every((a) => a.cmp === "ok"));
  assert.equal(M.arrowOf("NE"), "↗");
});

test("scoring: found on guess n scores 7 − n; six misses 0; malformed games refused", () => {
  const ans = M.mysteryAnswer(pool, M.dailySeed("2026-11-29"));
  assert.equal(ans, M.mysteryAnswer(pool, M.dailySeed("2026-11-29")));
  const others = pool.map((s) => s.abbr).filter((a) => a !== ans);
  assert.deepEqual(M.scoreMystery(pool, ans, [ans]), { score: 6, solved: true, used: 1 });
  assert.deepEqual(M.scoreMystery(pool, ans, [...others.slice(0, 2), ans]), { score: 4, solved: true, used: 3 });
  assert.deepEqual(M.scoreMystery(pool, ans, others.slice(0, 6)), { score: 0, solved: false, used: 6 });
  assert.match(M.scoreMystery(pool, ans, others.slice(0, 3)).error, /ends/);
  assert.match(M.scoreMystery(pool, ans, [ans, others[0]]).error, /after the answer/);
  assert.match(M.scoreMystery(pool, ans, [others[0], others[0], ans]).error, /twice/);
  assert.match(M.scoreMystery(pool, ans, ["DC"]).error, /not a state/);
  assert.match(M.scoreMystery(pool, ans, [...others.slice(0, 6), ans]).error, /1–6/);
  assert.deepEqual(M.scoreMystery(pool, ans, others.slice(0, 2), { partial: true }), { score: 0, solved: false, used: 2 });
  // answers spread over many states
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(M.mysteryAnswer(pool, M.practiceSeed(`s${i}`)));
  assert.ok(seen.size > 35, `${seen.size} different states`);
});

test("Worker: daily endpoint, board, today, stats; race scorer", async () => {
  const wenv = { DB: makeD1(), ASSETS: assets, IP_SALT: "t" };
  const call = async (method, path, body, token) => {
    const res = await worker.fetch(new Request(`https://usaciv.test${path}`, {
      method, headers: { "Content-Type": "application/json", Origin: "https://usaciv.test", "CF-Connecting-IP": "1.2.3.4", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), wenv);
    return { status: res.status, data: await res.json() };
  };
  const key = utcToday();
  const ans = M.mysteryAnswer(pool, M.dailySeed(key));
  const miss = pool.map((s) => s.abbr).filter((a) => a !== ans);
  const ann = (await call("POST", "/api/player", { name: "Ann" })).data;
  assert.equal((await call("POST", "/api/mystery/daily", { key, guesses: miss.slice(0, 2) }, ann.token)).status, 400);
  assert.deepEqual((await call("POST", "/api/mystery/daily", { key, guesses: [miss[0], ans] }, ann.token)).data, { score: 5, rank: 1, total: 1 });
  assert.equal((await call("GET", `/api/mystery/daily/${key}`)).data.top[0].score, 5);
  assert.deepEqual((await call("GET", "/api/today", undefined, ann.token)).data.games.mystery.you, { value: 5, rank: 1 });
  assert.equal((await call("GET", "/api/account/stats", undefined, ann.token)).data.ms.best, 5);
  assert.equal((await call("DELETE", "/api/account", { confirm: "Ann" }, ann.token)).status, 200);
  const env = { ASSETS: assets };
  const pa = M.mysteryAnswer(pool, M.practiceSeed("abc123"));
  const pm = pool.map((s) => s.abbr).filter((a) => a !== pa);
  assert.deepEqual(await RACE_GAMES.mystery.score(env, "abc123", { guesses: [pm[0], pm[1], pa] }), { score: 4, round: 3 });
  assert.deepEqual(await raceProgress(env, "mystery", "abc123", { round: 2, score: 6, guesses: pm.slice(0, 2) }), { round: 2, clues: 0, score: 0 }, "a claimed score is ignored");
});
