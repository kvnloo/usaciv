// Mystery State (sim/mystery.js): find the day's hidden state in six guesses. Each guess (typed, or a click on the
// map) tells you how far away the mystery state is and in which direction, whether it borders your guess, and whether
// its population, income, home value, joblessness and growth are higher or lower than your guess's.
//   #play=mystery            today's state (resumes after a reload)
//   #play=mystery~p-<seed>   practice
// Saves: "d:<key>" = {guesses}, "stats" = {played, best, last}. Online: the day's board (/api/mystery/daily).
import { loadCss } from "../shared/css.js";
import { fitVisible } from "../shared/frame.js";
import { makeRace } from "../shared/race.js";
import { net } from "../shared/net.js";
import { nextDailyHtml } from "../shared/nextdaily.js";
import { mapImage, downloadBlob } from "../shared/shareimg.js";
import { esc } from "../../format.js";
import * as M from "./sim/mystery.js";
import { playLink } from "../shared/links.js";

const utcKey = () => new Date().toISOString().slice(0, 10);
const NEAR = [[250, "#ff6b4a", "🟥"], [600, "#ffa84a", "🟧"], [1200, "#ffd75e", "🟨"], [Infinity, "#7aa7d6", "🟦"]];
const heat = (km) => NEAR.find(([d]) => km <= d);

export async function start(ctx) {
  const { app } = ctx;
  loadCss(ctx, "css/games/mystery.css");
  const body = ctx.dock("left", { width: 380, title: "Mystery State" });
  body.classList.add("my");
  const world = ctx.data.world;
  const states = ctx.data.states || (await ctx.loadData("states"));
  const hexmap = ctx.hexmap, grid = hexmap.grid;
  const pool = M.mysteryPool(states, world, hexmap);
  const byAbbr = new Map(pool.map((s) => [s.abbr, s]));
  const byIdx = new Map(pool.map((s) => [s.idx, s]));
  const byName = new Map(pool.map((s) => [s.name.toLowerCase(), s]));
  const cellsOf = new Map(pool.map((s) => [s.abbr, []]));
  const us = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let i = 0; i < world.owner.length; i++) {
    const s = byIdx.get(world.owner[i]);
    if (!s) continue;
    cellsOf.get(s.abbr).push(i);
    const x = grid.cx(i), y = grid.cy(i);
    if (x < us.x0) us.x0 = x; if (x > us.x1) us.x1 = x; if (y < us.y0) us.y0 = y; if (y > us.y1) us.y1 = y;
  }

  let g = null; // {mode, key, seed, answer, guesses: [abbr], clues, done, result}
  const online = { avail: false, status: "idle", res: null, board: null, err: null };
  const race = makeRace({ ctx, game: "mystery", onLive: (seed) => newGame("race", seed), onChange: () => refresh(), label: (p) => (p.done ? `${p.score}/6` : `${p.round}/6 guesses`) });

  function newGame(mode, seedOrKey) {
    const answer = M.mysteryAnswer(pool, mode === "daily" ? M.dailySeed(seedOrKey) : M.practiceSeed(seedOrKey));
    g = { mode, key: mode === "daily" ? seedOrKey : null, seed: mode === "daily" ? null : seedOrKey, answer, guesses: [], clues: [], done: false, result: null };
    if (mode === "daily") {
      const saved = ctx.storage.get(`d:${seedOrKey}`, null);
      for (const a of saved?.guesses || []) if (!g.done && byAbbr.has(a) && !g.guesses.includes(a)) addGuess(a, { quiet: true });
    }
    online.status = "idle"; online.res = null; online.board = null; online.err = null;
    ctx.setParam(mode === "daily" ? null : mode === "race" ? `race-${race.code}` : `p-${seedOrKey}`);
    frameAll();
    refresh();
    if (g.done && mode === "daily") postDaily();
  }
  function frameAll() { fitVisible(app, body, us.x0 - 40, us.y0 - 40, us.x1 + 40, us.y1 + 40, { maxScale: 1 }); }
  const save = () => { if (g.mode === "daily") ctx.storage.set(`d:${g.key}`, { guesses: g.guesses }); };
  const locked = () => !g || g.done || (race.active && g.mode !== "race");

  function addGuess(abbr, { quiet = false } = {}) {
    if (!byAbbr.has(abbr)) return;
    if (g.guesses.includes(abbr)) { if (!quiet) ctx.toast(`${byAbbr.get(abbr).name} is already guessed`); return; }
    g.guesses.push(abbr);
    g.clues.push(M.clueFor(pool, abbr, g.answer));
    if (abbr === g.answer || g.guesses.length >= M.MAX_GUESSES) {
      g.done = true;
      g.result = M.scoreMystery(pool, g.answer, g.guesses);
    }
    if (quiet) return;
    save();
    if (g.mode === "race") {
      if (g.done) race.finish({ guesses: g.guesses });
      else race.progress({ round: g.guesses.length, score: 0, guesses: g.guesses });
    }
    if (g.done) {
      if (g.mode === "daily") {
        const st = ctx.storage.get("stats", { played: 0, best: 0, last: null });
        if (st.last !== g.key) { st.played++; st.last = g.key; st.best = Math.max(st.best, g.result.score); ctx.storage.set("stats", st); }
        postDaily();
      }
      const cs = cellsOf.get(g.answer);
      const xs = cs.map((c) => grid.cx(c)), ys = cs.map((c) => grid.cy(c));
      fitVisible(app, body, Math.min(...xs) - 250, Math.min(...ys) - 250, Math.max(...xs) + 250, Math.max(...ys) + 250, { maxScale: 1.2 });
    }
    refresh();
  }
  function guessText(text) {
    const q = String(text || "").trim().toLowerCase();
    if (!q) return;
    const s = byName.get(q) || byAbbr.get(q.toUpperCase()) || pool.find((p) => p.name.toLowerCase().startsWith(q));
    if (!s) { ctx.toast("Not a state in play (the 48 contiguous states)"); return; }
    addGuess(s.abbr);
  }

  // --- map: guessed states by how close they are; the answer in gold at the end ----------------------------------
  const hexPath = (c, cell) => {
    const x = grid.cx(cell), y = grid.cy(cell);
    c.moveTo(x + grid.corners[0][0], y + grid.corners[0][1]);
    for (let i = 1; i < 6; i++) c.lineTo(x + grid.corners[i][0], y + grid.corners[i][1]);
    c.closePath();
  };
  const myOverlays = []; // also drawn into the share image
  const addOv = (o) => { myOverlays.push(o); ctx.addOverlay(o); };
  addOv({
    id: "my-states", z: 92, space: "world", snapshot: false,
    draw(c, cam) {
      if (!g) return;
      const paint = (abbr, col, alpha, stroke) => {
        c.beginPath();
        for (const cell of cellsOf.get(abbr)) hexPath(c, cell);
        c.globalAlpha = alpha; c.fillStyle = col; c.fill(); c.globalAlpha = 1;
        if (stroke) { c.strokeStyle = col; c.lineWidth = 2 / cam.scale; c.stroke(); }
      };
      g.clues.forEach((cl) => { if (!cl.correct) paint(cl.abbr, heat(cl.km)[1], 0.42, false); });
      if (g.done) paint(g.answer, "#ffd75e", 0.6, true);
    },
  });
  addOv({
    id: "my-labels", z: 101, space: "screen", snapshot: false,
    draw(c, cam) {
      if (!g) return;
      c.font = "600 12px system-ui, sans-serif";
      c.textAlign = "left"; c.textBaseline = "alphabetic"; // the share-image renderer may leave these set
      for (const cl of g.clues) {
        const s = byAbbr.get(cl.abbr);
        const [x, y] = cam.toScreen(s.x, s.y);
        const text = cl.correct ? `✓ ${s.name}` : `${cl.abbr} ${M.arrowOf(cl.dir)} ${cl.km.toLocaleString("en-US")} km`;
        const w = c.measureText(text).width + 12;
        c.fillStyle = "rgba(14,18,24,.88)"; c.beginPath(); c.roundRect ? c.roundRect(x - w / 2, y - 10, w, 20, 5) : c.rect(x - w / 2, y - 10, w, 20); c.fill();
        c.fillStyle = cl.correct ? "#ffd75e" : "#f3ead6"; c.fillText(text, x - w / 2 + 6, y + 4.5);
      }
      if (g.done && !g.result.solved) {
        const s = byAbbr.get(g.answer);
        const [x, y] = cam.toScreen(s.x, s.y);
        const text = `It was ${s.name}`, w = c.measureText(text).width + 12;
        c.fillStyle = "rgba(14,18,24,.92)"; c.beginPath(); c.roundRect ? c.roundRect(x - w / 2, y - 10, w, 20, 5) : c.rect(x - w / 2, y - 10, w, 20); c.fill();
        c.fillStyle = "#ffd75e"; c.fillText(text, x - w / 2 + 6, y + 4.5);
      }
    },
  });
  ctx.on("mapclick", (ev) => {
    if (!g || locked()) return !!g && !g.done;
    const s = ev.state != null ? byIdx.get(ev.state) : null;
    if (s) addGuess(s.abbr);
    return true;
  });

  // --- online board -------------------------------------------------------------------------------------------------
  async function postDaily({ nick = null } = {}) {
    if (!online.avail || g.mode !== "daily" || !g.done || online.status === "sending") return;
    if (!net.player()) {
      if (!nick) { await loadBoard(); return; }
      try { await net.ensurePlayer(nick); } catch (err) { online.err = err.message; refresh(); return; }
    }
    const mine = g;
    online.status = "sending"; online.err = null; refresh();
    const r = await net.post("/api/mystery/daily", { key: g.key, guesses: g.guesses });
    if (g !== mine) return;
    if (r.ok) { online.res = r.data; online.status = "done"; } else { online.status = "error"; online.err = r.error; }
    await loadBoard();
  }
  async function loadBoard() {
    const mine = g;
    const r = await net.get(`/api/mystery/daily/${g.key}?limit=10`);
    if (g !== mine) return;
    online.board = r.ok ? r.data : null;
    refresh();
  }
  function boardHtml() {
    if (g.mode !== "daily") return "";
    if (!online.avail) return `<p class="g-note">The same state for everyone today.</p>`;
    const b = online.board, me = net.player();
    const res = online.res ? `<p>On today's board: <b>#${online.res.rank}</b> of ${online.res.total}${online.res.stored ? ` <span class="g-note">(your first game today counts)</span>` : ""}.</p>` : "";
    const post = !online.res && online.status !== "sending" ? (me ? `<button class="g-btn primary" data-act="post">Post as ${esc(me.name)}</button>`
      : `<div class="g-row"><label class="my-nick">Nickname <input data-field="nick" maxlength="20" autocomplete="nickname" placeholder="2–20 letters"></label><button class="g-btn primary" data-act="post">Post score</button></div>
         <p class="g-note"><button type="button" class="linkish-open" data-open-account>Have a player? Sign in</button></p>`) : "";
    const rows = b?.top?.length ? `<ol class="my-top">${b.top.map((r) => `<li><span class="rk">${r.rank}</span><span class="nm">${esc(r.name)}</span><span class="sc">${r.score}/6</span></li>`).join("")}</ol><p class="g-note">${b.total} player${b.total === 1 ? "" : "s"} today.</p>` : b ? `<p class="g-note">Nobody has posted today yet.</p>` : "";
    return `<div class="g-section">Today's board</div>${res}${online.err ? `<p class="my-err" role="alert">${esc(online.err)}</p>` : ""}${post}${rows}`;
  }

  // --- panel ---------------------------------------------------------------------------------------------------------
  const ARROW = { up: "▲", down: "▼", ok: "✓" };
  function clueRows() {
    if (!g.clues.length) return "";
    return `<table class="my-clues"><thead><tr><th>Guess</th><th>Where</th>${M.ATTRS.map((a) => `<th>${a.label}</th>`).join("")}</tr></thead><tbody>${g.clues.map((cl) => {
      const where = cl.correct ? `<td class="hit">✓</td>` : `<td style="color:${heat(cl.km)[1]}">${M.arrowOf(cl.dir)} ${cl.km.toLocaleString("en-US")}<small> km</small>${cl.neighbour ? ` <span title="borders the mystery state">🤝</span>` : ""}</td>`;
      return `<tr class="${cl.correct ? "win" : ""}"><th>${esc(cl.abbr)}</th>${where}${cl.attrs.map((a, k) => `<td class="${a.cmp}">${esc(M.ATTRS[k].fmt(a.value))}<b>${ARROW[a.cmp]}</b></td>`).join("")}</tr>`;
    }).join("")}</tbody></table>`;
  }
  function refresh() {
    if (race.active && g?.mode !== "race") { body.innerHTML = race.html() + how(); return; }
    if (!g) return;
    app.requestDraw?.();
    const head = `<div class="my-head"><span class="g-note">${g.mode === "daily" ? `Daily ${esc(g.key)}` : g.mode === "race" ? "Race" : "Practice"}</span><span class="g-note">${g.guesses.length}/${M.MAX_GUESSES} guesses</span></div>${race.active ? race.html() : ""}`;
    if (g.done) {
      const r = g.result, st = ctx.storage.get("stats", null), t = byAbbr.get(g.answer);
      body.innerHTML = `${head}<h3 class="my-final">${r.solved ? `${t.name} in ${r.used}` : `It was ${esc(t.name)}`} <small>${r.score}/6</small></h3>
        ${clueRows()}
        <div class="g-row"><button class="g-btn primary" data-act="share">Copy result</button><button class="g-btn" data-act="practice">Practice</button><button class="g-btn" data-act="race-create" title="Race friends to the same state">Race friends</button><button class="g-btn" data-act="image" title="A PNG of your guesses on the map">Download image</button>${g.mode !== "daily" ? `<button class="g-btn" data-act="daily">Today's state</button>` : ""}</div>
        ${g.mode === "daily" ? nextDailyHtml("mystery") : ""}${boardHtml()}${st && g.mode === "daily" ? `<p class="g-note">Days played ${st.played} · best ${st.best}/6</p>` : ""}${how()}`;
      return;
    }
    body.innerHTML = `${head}<p class="my-q">Which state is it? Guess any of the 48; each guess tells you where the mystery state lies from it and how its numbers compare.</p>
      <form class="my-form" autocomplete="off"><input class="my-input" list="my-names" placeholder="Type a state, or click one on the map" aria-label="Your guess"><button class="g-btn primary" type="submit">Guess</button></form>
      <datalist id="my-names">${pool.filter((s) => !g.guesses.includes(s.abbr)).map((s) => `<option value="${esc(s.name)}">`).join("")}</datalist>
      ${clueRows()}
      <p class="g-note">▲ the mystery state's number is higher than your guess's, ▼ lower, ✓ about the same. 🤝 = shares a border.</p>${how()}`;
    const input = body.querySelector(".my-input");
    if (input && !matchMedia("(pointer: coarse)").matches) input.focus({ preventScroll: true });
  }
  const how = () => `<details class="my-how"><summary>How it works</summary><p>Distance is between the two states'
    centres; the arrow points from your guess towards the mystery state. "About the same": people within 10%, income
    within 4%, home value within 6%, joblessness within 0.25 points, growth (2021–2025) within 0.4 points. Census ACS
    and population estimates. Score: 6 for a first-guess find down to 1 for the sixth. One state a day, the same for
    everyone.</p></details>`;
  const share = () => {
    const rows = g.clues.map((cl) => `${cl.correct ? "🟩" : heat(cl.km)[2]}${cl.attrs.map((a) => (a.cmp === "ok" ? "✅" : a.cmp === "up" ? "⬆️" : "⬇️")).join("")}${cl.correct ? "" : ` ${M.arrowOf(cl.dir)}`}`);
    return `Mystery State ${g.mode === "daily" ? g.key : "practice"} · ${g.result.solved ? `${g.result.used}/6` : "X/6"}\n${rows.join("\n")}`;
  };

  body.addEventListener("submit", (e) => {
    e.preventDefault();
    if (locked()) return;
    guessText(body.querySelector(".my-input")?.value);
  });
  body.addEventListener("click", (e) => {
    const t = e.target.closest("[data-act]");
    if (!t) return;
    const act = t.dataset.act;
    if (act === "race-create") { race.create(); return; }
    if (act === "race-leave") { race.click(act, t); newGame("daily", utcKey()); return; }
    if (act.startsWith("race-")) { race.click(act, t); return; }
    switch (act) {
      case "share": navigator.clipboard?.writeText(`${share()}\n${playLink(`mystery`)}`).then(() => ctx.toast("Result copied"), () => ctx.toast("Could not copy")); break;
      case "image": mapImage(app, { box: { x0: us.x0 - 60, y0: us.y0 - 60, x1: us.x1 + 60, y1: us.y1 + 60 }, overlays: myOverlays,
        kicker: `Mystery State · ${g.mode === "daily" ? g.key : g.mode}`, title: g.result.solved ? `Found in ${g.result.used}` : "Not found",
        sub: g.clues.map((cl) => (cl.correct ? "🟩" : heat(cl.km)[2])).join("") })
        .then((b) => downloadBlob(b, `mystery-${g.key || g.seed}.png`) || ctx.toast("Could not draw the image")); break;
      case "practice": newGame("practice", Math.random().toString(36).slice(2, 8)); break;
      case "daily": newGame("daily", utcKey()); break;
      case "post": postDaily({ nick: body.querySelector('[data-field="nick"]')?.value?.trim() || null }); break;
    }
  });

  app.mystery = { get g() { return g; }, guess: (a) => addGuess(a), M, pool }; // debugging handle
  ctx.onCleanup(() => { delete app.mystery; });
  const pm = /^p-([a-z0-9]{1,12})$/.exec(ctx.param || "");
  const rc = /^race-([A-Za-z0-9]{6})$/.exec(ctx.param || "");
  if (rc) race.join(rc[1].toUpperCase());
  else newGame(pm ? "practice" : "daily", pm ? pm[1] : utcKey());
  { const t = setTimeout(() => { if (g && !g.done) frameAll(); }, 900); ctx.onCleanup(() => clearTimeout(t)); } // after the panel lays out (a phone's bottom sheet)
  const offPlayer = net.onPlayer?.(() => { if (g?.done) refresh(); });
  ctx.onCleanup(() => offPlayer?.());
  net.available().then((ok) => { online.avail = !!ok; if (ok && g?.done && g.mode === "daily") postDaily(); else refresh(); });
  return { stop() {}, onEscape: () => true, param: () => (race.active ? `race-${race.code}` : g?.mode === "practice" ? `p-${g.seed}` : null) };
}
