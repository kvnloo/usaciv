// Districts (web/js/games/districts/sim/districts.js), the Worker's /api/districts/daily and its race scorer. node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import * as D from "../../web/js/games/districts/sim/districts.js";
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
const E = D.districtsEnv({ world, counties: J("counties") }, makeHexMap(world));
const assets = { fetch: async (req) => new Response(readFileSync(dataUrl(new URL(req.url).pathname.match(/\/data\/(\w+)\.json/)[1]))) };

test("states: mid-sized, connected, K chosen so no hex outweighs a district", () => {
  assert.ok(E.states.length >= 25, `${E.states.length} states`);
  for (const st of E.states) {
    assert.ok(st.cells.length >= D.MIN_HEXES && st.cells.length <= D.MAX_HEXES);
    assert.ok(D.KS.includes(st.k));
    const inS = new Set(st.cells);
    assert.equal(E.hexmap.component(st.cells[0], (c) => inS.has(c)).size, st.cells.length, `${st.abbr} is one piece`);
  }
  assert.ok(!E.states.some((s) => s.abbr === "TX" || s.abbr === "RI"), "too big and too small states are out");
});

test("puzzles: deterministic; start map valid and badly balanced; par valid, balanced and scored", () => {
  const a = D.districtsPuzzle(E, D.dailySeed("2026-11-28")), b = D.districtsPuzzle(E, D.dailySeed("2026-11-28"));
  assert.equal(a.abbr, b.abbr);
  assert.deepEqual(Array.from(a.start), Array.from(b.start));
  assert.deepEqual(Array.from(a.par.plan), Array.from(b.par.plan));
  for (let s = 0; s < 40; s++) {
    const P = D.districtsPuzzle(E, D.practiceSeed(`t${s}`));
    assert.equal(D.planProblem(P, Array.from(P.start)), null, `${P.abbr} start`);
    assert.equal(D.planProblem(P, Array.from(P.par.plan)), null, `${P.abbr} par`);
    assert.ok(P.par.gap <= D.PAR_GAP_MAX, `${P.abbr} par gap ${P.par.gap}`);
    const r = D.scorePlan(P, Array.from(P.par.plan));
    assert.equal(r.score, P.par.score);
    assert.ok(D.scorePlan(P, Array.from(P.start)).score < r.score - 150, `${P.abbr}: the start is far from par`);
  }
});

test("moves keep districts in one piece; plans must be whole, numbered and connected", () => {
  const P = D.districtsPuzzle(E, D.practiceSeed("moves"));
  const plan = Int8Array.from(P.start);
  // a hex can only join a district it touches
  const far = [...plan.keys()].find((i) => !P.nb[i].some((j) => plan[j] !== plan[i]));
  assert.match(D.moveProblem(P, plan, far, (plan[far] + 1) % P.k), /touches/);
  // every legal move keeps the plan valid
  let moved = 0;
  for (let i = 0; i < P.cells.length && moved < 30; i++) for (const j of P.nb[i]) {
    if (plan[j] === plan[i] || D.moveProblem(P, plan, i, plan[j])) continue;
    plan[i] = plan[j]; moved++;
    assert.equal(D.planProblem(P, Array.from(plan)), null);
    break;
  }
  assert.ok(moved > 10);
  assert.match(D.scorePlan(P, Array.from(plan).slice(1)).error, /each of/);
  assert.match(D.scorePlan(P, Array.from(plan).map(() => 0)).error, /empty/);
  assert.match(D.scorePlan(P, Array.from(plan).map((d, i) => (i === 0 ? P.k : d))).error, /numbered/);
  assert.match(D.scorePlan(P, Array.from(plan).map((d, i) => (i === 0 ? 0.5 : d))).error, /numbered/);
  // two separate pieces of one district
  const split = Array.from(P.par.plan);
  const lone = [...split.keys()].find((i) => P.nb[i].every((j) => split[j] === split[i]) && split[i] !== split[0]);
  if (lone !== undefined) { split[lone] = split[0]; if (!P.nb[lone].some((j) => split[j] === split[0])) assert.match(D.scorePlan(P, split).error, /pieces/); }
  assert.ok(D.balancePoints(0) === 700 && D.balancePoints(0.3) === 0 && Math.round(D.balancePoints(0.01)) === 654);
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
  const P = D.districtsPuzzle(E, D.dailySeed(key));
  const ann = (await call("POST", "/api/player", { name: "Ann" })).data;
  assert.equal((await call("POST", "/api/districts/daily", { key, plan: [0, 1] }, ann.token)).status, 400);
  const plan = Array.from(P.par.plan);
  assert.deepEqual((await call("POST", "/api/districts/daily", { key, plan }, ann.token)).data, { score: P.par.score, rank: 1, total: 1 });
  assert.equal((await call("POST", "/api/districts/daily", { key, plan: Array.from(P.start) }, ann.token)).data.stored, true);
  assert.equal((await call("GET", `/api/districts/daily/${key}`)).data.top[0].score, P.par.score);
  assert.deepEqual((await call("GET", "/api/today", undefined, ann.token)).data.games.districts.you, { value: P.par.score, rank: 1 });
  assert.equal((await call("GET", "/api/account/stats", undefined, ann.token)).data.ds.best, P.par.score);
  assert.equal((await call("DELETE", "/api/account", { confirm: "Ann" }, ann.token)).status, 200);
  const env = { ASSETS: assets };
  const pp = D.districtsPuzzle(E, D.practiceSeed("abc123"));
  assert.deepEqual(await RACE_GAMES.districts.score(env, "abc123", { plan: Array.from(pp.par.plan) }), { score: pp.par.score, round: 1 });
  assert.ok((await RACE_GAMES.districts.score(env, "abc123", { plan: [] })).error);
  assert.equal(await raceProgress(env, "districts", "abc123", { round: 0, score: 900 }), null, "a claimed live score is refused");
  assert.deepEqual(await raceProgress(env, "districts", "abc123", { round: 0, score: 0 }), { round: 0, clues: 0, score: 0 });
});

test("any-daily streaks: current and longest over date keys from every game", async () => {
  const { streak, longestStreak } = await import("../../worker/stats.js");
  const keys = ["2026-11-20", "2026-11-21", "2026-11-21", "2026-11-22", "2026-11-25", "2026-11-26"];
  assert.equal(longestStreak(keys), 3);
  assert.equal(streak(keys, "2026-11-27"), 2);
  assert.equal(streak(keys, "2026-11-28"), 0);
  assert.equal(longestStreak([]), 0);
});
