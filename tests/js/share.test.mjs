// /play/<game> link previews (worker/share.js) and the game catalog shared with the Worker. node --test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "cloudflare:workers") return { url: "data:text/javascript,export class DurableObject{constructor(ctx,env){this.ctx=ctx;this.env=env}}", shortCircuit: true };
    return next(spec, ctx);
  },
});
const worker = (await import("../../worker/index.js")).default;
const { CATALOG, TODAYS_FIVE } = await import("../../web/js/games/catalog.js");
const index = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
const env = { ASSETS: { fetch: async (req) => (new URL(req.url).pathname === "/" ? new Response(index, { headers: { "Content-Type": "text/html" } }) : new Response("nope", { status: 404 })) } };
const get = (path) => worker.fetch(new Request(`https://usaciv.test${path}`), env);

test("catalog: every game has a title, blurb and icon; today's five are dailies", () => {
  assert.equal(CATALOG.length, 14);
  for (const g of CATALOG) assert.ok(g.id && g.title && g.tagline && g.icon, g.id);
  for (const id of TODAYS_FIVE) assert.equal(CATALOG.find((g) => g.id === id)?.group, "daily", id);
});

test("/play/<game>: the page with that game's preview, switching itself to #play=", async () => {
  const res = await get("/play/mystery");
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<meta property="og:title" content="🕵️ Mystery State: today&#39;s puzzle · usaciv"|<meta property="og:title" content="🕵️ Mystery State: today's puzzle · usaciv"/);
  assert.match(html, /<meta property="og:url" content="https:\/\/usaciv\.test\/play\/mystery"/);
  assert.match(html, /<base href="\/">/);
  assert.match(html, /history\.replaceState\(null, "", "\/" \+ \(location\.hash \|\| "#play=mystery"\)\)/);
  assert.match(html, /<meta property="og:description" content="Find the hidden state/);
  // a race link keeps its parameter
  assert.match(await (await get("/play/rank~race-ABC234")).text(), /"#play=rank~race-ABC234"/);
  // unknown games and odd parameters go home
  assert.equal((await get("/play/nope")).status, 302);
  assert.equal((await get(`/play/rank~${"x".repeat(90)}`)).status, 302);
  assert.doesNotMatch(await (await get("/play/rank~<script>")).text(), /<script>"/, "the URL encodes angle brackets; they stay inert");
});

test("play counts: anonymous start/finish tallies per day; unknown games refused; read back by day", async () => {
  const { makeD1 } = await import("./d1shim.mjs");
  const DB = makeD1();
  const wenv = { ...env, DB, IP_SALT: "t" };
  const post = (body) => worker.fetch(new Request("https://usaciv.test/api/plays", { method: "POST", headers: { "Content-Type": "application/json", Origin: "https://usaciv.test", "CF-Connecting-IP": "1.2.3.4" }, body: JSON.stringify(body) }), wenv);
  assert.equal((await post({ game: "mystery", event: "start" })).status, 200);
  await post({ game: "mystery", event: "start" });
  await post({ game: "mystery", event: "finish" });
  await post({ game: "rank", event: "start" });
  assert.equal((await post({ game: "nope", event: "start" })).status, 400);
  assert.equal((await post({ game: "rank", event: "win" })).status, 400);
  const r = await (await worker.fetch(new Request("https://usaciv.test/api/plays?days=3"), wenv)).json();
  assert.equal(r.days.length, 1);
  assert.deepEqual(r.days[0].games, { mystery: { start: 2, finish: 1 }, rank: { start: 1, finish: 0 } });
});
