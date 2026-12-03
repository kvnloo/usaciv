// Districts (sim/districts.js): split a real state into 3–5 districts of equal population. The map starts in stripes
// of equal size, so the city districts are far too big; drag from a district into its neighbour's hexes to move the
// border. Every move keeps each district in one piece.
//   #play=districts            today's state (resumes after a reload)
//   #play=districts~p-<seed>   practice
// Saves: "d:<key>" = {plan, done}, "stats" = {played, best, last}. Online: the day's board (/api/districts/daily).
import { loadCss } from "../shared/css.js";
import { fitVisible } from "../shared/frame.js";
import { makeRace } from "../shared/race.js";
import { net } from "../shared/net.js";
import { nextDailyHtml } from "../shared/nextdaily.js";
import { mapImage, downloadBlob } from "../shared/shareimg.js";
import { esc } from "../../format.js";
import * as D from "./sim/districts.js";
import { playLink } from "../shared/links.js";

const utcKey = () => new Date().toISOString().slice(0, 10);
const COLORS = ["#ffb347", "#6ec6ff", "#b388ff", "#7be495", "#ff7b9c"];
const NAMES = ["A", "B", "C", "D", "E"];
const people = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : `${Math.round(n / 1000)}k`);
const signed = (r) => (Math.abs(r) < 0.0005 ? "±0%" : `${r >= 0 ? "+" : "−"}${Math.abs(r * 100).toFixed(Math.abs(r) < 0.1 ? 1 : 0)}%`);

export async function start(ctx) {
  const { app } = ctx;
  loadCss(ctx, "css/games/districts.css");
  const body = ctx.dock("left", { width: 330, title: "Districts" });
  body.classList.add("ds");
  body.innerHTML = `<p class="g-note">Counting people…</p>`;
  const counties = await ctx.loadData("counties");
  const hexmap = ctx.hexmap, grid = hexmap.grid;
  const E = D.districtsEnv({ world: ctx.data.world, counties }, hexmap);

  let g = null; // {mode, key, seed, P, plan: Int8Array, undo: [[i, from]], done, result, brush, showPar}
  let hover = null;
  let painting = false;
  const online = { avail: false, status: "idle", res: null, board: null, err: null };
  const race = makeRace({ ctx, game: "districts", onLive: (seed) => newGame("race", seed), onChange: () => refresh(), label: (p) => (p.done ? `${p.score}` : "drawing…") });

  function newGame(mode, seedOrKey) {
    const P = D.districtsPuzzle(E, mode === "daily" ? D.dailySeed(seedOrKey) : D.practiceSeed(seedOrKey));
    g = { mode, key: mode === "daily" ? seedOrKey : null, seed: mode === "daily" ? null : seedOrKey, P, plan: Int8Array.from(P.start), undo: [], done: false, result: null, brush: null, showPar: false };
    if (mode === "daily") {
      const saved = ctx.storage.get(`d:${seedOrKey}`, null);
      if (saved && Array.isArray(saved.plan) && !D.planProblem(P, saved.plan)) {
        g.plan = Int8Array.from(saved.plan);
        if (saved.done) { g.done = true; g.result = D.scorePlan(P, saved.plan); }
      }
    }
    online.status = "idle"; online.res = null; online.board = null; online.err = null;
    ctx.setParam(mode === "daily" ? null : mode === "race" ? `race-${race.code}` : `p-${seedOrKey}`);
    frame();
    refresh();
    if (g.done && mode === "daily") postDaily();
  }
  function frame() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of g.P.cells) { const x = grid.cx(c), y = grid.cy(c); if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    fitVisible(app, body, x0 - 70, y0 - 90, x1 + 70, y1 + 70, { maxScale: 2, padBottom: 64 }); // clear of the top bar and the bottom toolbar
  }
  const save = () => { if (g.mode === "daily") ctx.storage.set(`d:${g.key}`, { plan: Array.from(g.plan), done: g.done }); };
  const locked = () => !g || g.done || (race.active && g.mode !== "race");
  const localOf = (cell) => (cell == null || cell < 0 ? -1 : g.P.local.get(cell) ?? -1);

  /** Move hex i into district d if the rules allow; true when it moved. */
  function move(i, d, { quiet = false } = {}) {
    const why = D.moveProblem(g.P, g.plan, i, d);
    if (why) { if (!quiet) ctx.toast(why[0].toUpperCase() + why.slice(1)); return false; }
    g.undo.push([i, g.plan[i]]);
    g.plan[i] = d;
    return true;
  }
  function changed() { save(); refresh(); }

  // --- input: drag from a district to grow it; or tap a district (brush) and then tap hexes next to it -----------
  ctx.on("paintstart", ({ cell }) => {
    const i = localOf(cell);
    if (locked() || i < 0) return false;
    g.brush = g.plan[i];
    painting = true;
    refresh();
    return true;
  });
  ctx.on("paintmove", ({ cell }) => {
    if (!painting || locked()) return;
    const i = localOf(cell);
    if (i < 0 || g.plan[i] === g.brush) return;
    if (move(i, g.brush, { quiet: true })) { app.requestDraw?.(); refreshSoon(); }
  });
  ctx.on("paintend", () => { if (painting) { painting = false; changed(); } });
  ctx.on("mapclick", (ev) => {
    if (!g || locked()) return !!g && !g.done;
    const i = localOf(ev.cell);
    if (i < 0) return false;
    if (g.brush == null || g.plan[i] === g.brush) { g.brush = g.plan[i]; refresh(); return true; }
    if (move(i, g.brush)) changed();
    return true;
  });
  let soon = 0;
  const refreshSoon = () => { if (!soon) soon = requestAnimationFrame(() => { soon = 0; refresh(); }); };
  ctx.onCleanup(() => cancelAnimationFrame(soon));

  function finish() {
    if (locked()) return;
    const r = D.scorePlan(g.P, Array.from(g.plan));
    if (r.error) { ctx.toast(r.error); return; }
    g.done = true; g.result = r; g.brush = null;
    save();
    if (g.mode === "daily") {
      const st = ctx.storage.get("stats", { played: 0, best: 0, last: null });
      if (st.last !== g.key) { st.played++; st.last = g.key; st.best = Math.max(st.best, r.score); ctx.storage.set("stats", st); }
      postDaily();
    }
    if (g.mode === "race") race.finish({ plan: Array.from(g.plan) });
    refresh();
  }

  // --- map ---------------------------------------------------------------------------------------------------------
  const hexPath = (c, cell) => {
    const x = grid.cx(cell), y = grid.cy(cell);
    c.moveTo(x + grid.corners[0][0], y + grid.corners[0][1]);
    for (let i = 1; i < 6; i++) c.lineTo(x + grid.corners[i][0], y + grid.corners[i][1]);
    c.closePath();
  };
  // the edge between neighbouring cells a and b: the two corners they share
  const sharedEdge = (a, b) => {
    const ax = grid.cx(a), ay = grid.cy(a), bx = grid.cx(b), by = grid.cy(b);
    const pts = grid.corners.map(([cx, cy]) => [ax + cx, ay + cy]).filter(([x, y]) => Math.hypot(x - bx, y - by) < grid.R * 1.05);
    return pts.length === 2 ? pts : null;
  };
  const myOverlays = []; // also drawn into the share image
  const addOv = (o) => { myOverlays.push(o); ctx.addOverlay(o); };
  addOv({
    id: "ds-outside", z: 90, space: "world", snapshot: false,
    draw(c) {
      if (!g) return;
      const pad = 1e5;
      c.beginPath();
      c.rect(-pad, -pad, pad * 3, pad * 3);
      for (const k of g.P.cells) hexPath(c, k);
      c.fillStyle = "rgba(6,10,16,.55)";
      c.fill("evenodd");
    },
  });
  addOv({
    id: "ds-plan", z: 95, space: "world", snapshot: false,
    draw(c, cam) {
      if (!g) return;
      const P = g.P, plan = g.showPar ? P.par.plan : g.plan;
      let top = 1;
      for (const p of P.pop) if (p > top) top = p;
      // fills: the district's colour, stronger where more people live
      for (let i = 0; i < P.cells.length; i++) {
        c.beginPath(); hexPath(c, P.cells[i]);
        c.globalAlpha = 0.3 + 0.5 * Math.sqrt(P.pop[i] / top);
        c.fillStyle = COLORS[plan[i]];
        c.fill();
      }
      c.globalAlpha = 1;
      // borders between districts
      c.beginPath();
      for (let i = 0; i < P.cells.length; i++) for (const j of P.nb[i]) {
        if (j < i || plan[j] === plan[i]) continue;
        const e = sharedEdge(P.cells[i], P.cells[j]);
        if (e) { c.moveTo(e[0][0], e[0][1]); c.lineTo(e[1][0], e[1][1]); }
      }
      c.strokeStyle = "rgba(10,12,18,.95)"; c.lineWidth = 3.5 / cam.scale; c.lineCap = "round"; c.stroke();
      c.strokeStyle = "rgba(255,255,255,.85)"; c.lineWidth = 1.4 / cam.scale; c.stroke();
      if (hover != null && !locked() && g.brush != null) {
        const i = localOf(hover);
        if (i >= 0 && g.plan[i] !== g.brush) {
          const ok = !D.moveProblem(P, g.plan, i, g.brush);
          c.beginPath(); hexPath(c, hover);
          c.strokeStyle = ok ? COLORS[g.brush] : "rgba(255,110,90,.9)"; c.lineWidth = 3 / cam.scale; c.stroke();
        }
      }
    },
  });
  addOv({
    id: "ds-labels", z: 101, space: "screen", snapshot: false,
    draw(c, cam) {
      if (!g) return;
      const P = g.P, plan = g.showPar ? P.par.plan : g.plan;
      const m = D.measure(P, plan);
      c.font = "600 12px system-ui, sans-serif";
      c.textAlign = "left"; c.textBaseline = "alphabetic"; // the share-image renderer may leave these set
      for (let d = 0; d < P.k; d++) {
        // the district's hex nearest its population-weighted centre
        let sx = 0, sy = 0, w = 0;
        for (let i = 0; i < P.cells.length; i++) if (plan[i] === d) { const p = P.pop[i] + 1; sx += grid.cx(P.cells[i]) * p; sy += grid.cy(P.cells[i]) * p; w += p; }
        if (!w) continue;
        sx /= w; sy /= w;
        let best = -1, bd = Infinity;
        for (let i = 0; i < P.cells.length; i++) if (plan[i] === d) { const dd = Math.hypot(grid.cx(P.cells[i]) - sx, grid.cy(P.cells[i]) - sy); if (dd < bd) { bd = dd; best = i; } }
        const [x, y] = cam.toScreen(grid.cx(P.cells[best]), grid.cy(P.cells[best]));
        const r = (m.pops[d] - P.target) / P.target;
        const text = `${NAMES[d]} ${signed(r)}`;
        const tw = c.measureText(text).width + 12;
        c.fillStyle = "rgba(14,18,24,.88)"; c.beginPath(); c.roundRect ? c.roundRect(x - tw / 2, y - 10, tw, 20, 5) : c.rect(x - tw / 2, y - 10, tw, 20); c.fill();
        c.strokeStyle = COLORS[d]; c.lineWidth = 1.5; c.stroke();
        c.fillStyle = Math.abs(r) <= 0.02 ? "#9ff0a8" : Math.abs(r) <= 0.1 ? "#ffe08a" : "#ffb0a0";
        c.fillText(text, x - tw / 2 + 6, y + 4.5);
      }
    },
  });
  ctx.on("hover", (h) => {
    const cell = h?.cell ?? -1;
    const nh = cell >= 0 ? cell : null;
    if (nh !== hover) { hover = nh; app.requestDraw?.(); if (g && !painting) refreshHover(); }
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
    const r = await net.post("/api/districts/daily", { key: g.key, plan: Array.from(g.plan) });
    if (g !== mine) return;
    if (r.ok) { online.res = r.data; online.status = "done"; } else { online.status = "error"; online.err = r.error; }
    await loadBoard();
  }
  async function loadBoard() {
    const mine = g;
    const r = await net.get(`/api/districts/daily/${g.key}?limit=10`);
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
      : `<div class="g-row"><label class="ds-nick">Nickname <input data-field="nick" maxlength="20" autocomplete="nickname" placeholder="2–20 letters"></label><button class="g-btn primary" data-act="post">Post score</button></div>
         <p class="g-note"><button type="button" class="linkish-open" data-open-account>Have a player? Sign in</button></p>`) : "";
    const rows = b?.top?.length ? `<ol class="ds-top">${b.top.map((r) => `<li><span class="rk">${r.rank}</span><span class="nm">${esc(r.name)}</span><span class="sc">${r.score}</span></li>`).join("")}</ol><p class="g-note">${b.total} player${b.total === 1 ? "" : "s"} today.</p>` : b ? `<p class="g-note">Nobody has posted today yet.</p>` : "";
    return `<div class="g-section">Today's board</div>${res}${online.err ? `<p class="ds-err" role="alert">${esc(online.err)}</p>` : ""}${post}${rows}`;
  }

  // --- panel ---------------------------------------------------------------------------------------------------------
  function districtRows(plan) {
    const P = g.P, m = D.measure(P, plan);
    return `<ul class="ds-list">${m.pops.map((p, d) => {
      const r = (p - P.target) / P.target;
      const cls = Math.abs(r) <= 0.02 ? "ok" : Math.abs(r) <= 0.1 ? "near" : "far";
      return `<li class="${g.brush === d && !g.done ? "on" : ""}" data-act="brush" data-d="${d}"><span class="sw" style="background:${COLORS[d]}"></span><b>${NAMES[d]}</b><span class="pp">${people(p)}</span><span class="gap ${cls}">${signed(r)}</span></li>`;
    }).join("")}</ul>`;
  }
  function refreshHover() {
    const el = body.querySelector(".ds-hover");
    if (!el) return;
    const i = localOf(hover);
    el.textContent = i >= 0 ? `This hex: ${g.P.pop[i].toLocaleString("en-US")} people (district ${NAMES[g.plan[i]]})` : " ";
  }
  function refresh() {
    if (race.active && g?.mode !== "race") { body.innerHTML = race.html() + how(); return; } // the lobby
    if (!g) return;
    app.requestDraw?.();
    const P = g.P;
    const head = `<div class="ds-head"><span class="g-note">${g.mode === "daily" ? `Daily ${esc(g.key)}` : g.mode === "race" ? "Race" : "Practice"}</span></div>${race.active ? race.html() : ""}`;
    if (g.done) {
      const r = g.result, st = ctx.storage.get("stats", null);
      body.innerHTML = `${head}<h3 class="ds-final">${r.score} <small>points · par ${r.par}</small></h3>
        <p>${esc(P.name)} in ${P.k} districts: the largest gap from ${people(P.target)} is <b>${D.gapText(r.gap)}</b> (${r.balance} of ${D.BALANCE_PTS} for balance), and ${r.cut} neighbouring hex pairs are split (par ${P.par.cut}: ${r.shape} for shape).</p>
        ${districtRows(g.showPar ? P.par.plan : g.plan)}
        <div class="g-row"><button class="g-btn" data-act="par">${g.showPar ? "Show my map" : "Show par's map"}</button></div>
        <div class="g-row"><button class="g-btn primary" data-act="share">Copy result</button><button class="g-btn" data-act="practice">Practice state</button><button class="g-btn" data-act="race-create" title="Race friends on the same state">Race friends</button><button class="g-btn" data-act="image" title="A PNG of your districts">Download image</button>${g.mode !== "daily" ? `<button class="g-btn" data-act="daily">Today's state</button>` : ""}</div>
        ${g.mode === "daily" ? nextDailyHtml("districts") : ""}${boardHtml()}${st && g.mode === "daily" ? `<p class="g-note">Days played ${st.played} · best ${st.best}</p>` : ""}${how()}`;
      return;
    }
    const live = D.scorePlan(P, Array.from(g.plan));
    body.innerHTML = `${head}<p class="ds-q">Split <b>${esc(P.name)}</b> into <b>${P.k}</b> districts of <b>${people(P.target)}</b> people each.</p>
      <p class="g-note">Drag from a district into its neighbour's hexes to move the border (or tap a district, then tap hexes next to it). Brighter hexes hold more people. Each district must stay in one piece.</p>
      ${districtRows(g.plan)}
      <p class="ds-live">Now <b>${live.score ?? "–"}</b> <span class="g-note">· gap ${live.gap != null ? D.gapText(live.gap) : "–"} · ${live.cut ?? "–"} split pairs · par ${P.par.score}</span></p>
      ${live.gap != null ? `<div class="ds-meter" title="Largest gap from ${people(P.target)}"><i style="width:${Math.max(2, Math.round(100 * (1 - Math.min(1, live.gap / 1.5))))}%"></i><span>${live.gap > D.GAP_ZERO ? `Balance points start when every district is within ${Math.round(D.GAP_ZERO * 100)}%` : `${live.balance} of ${D.BALANCE_PTS} balance points`}</span></div>` : ""}
      <p class="g-note ds-hover"> </p>
      <div class="g-row"><button class="g-btn primary" data-act="finish">Done <kbd>⏎</kbd></button><button class="g-btn" data-act="undo" ${g.undo.length ? "" : "disabled"}>Undo <kbd>⌫</kbd></button><button class="g-btn" data-act="reset" ${g.undo.length ? "" : "disabled"}>Start over</button></div>${how()}`;
    refreshHover();
  }
  const how = () => `<details class="ds-how"><summary>How it works</summary><p>People per hex: each county's 2024 Census
    population, shared among its hexes by developed land (NLCD). Score: up to ${D.BALANCE_PTS} for balance (a 1% gap
    scores 654, 30% scores 0) plus ${D.SHAPE_PTS} × par's split pairs ÷ yours for shape (up to ${Math.round(D.SHAPE_PTS * D.SHAPE_CAP)}). Par is
    the game's own map: it moves the border hex that helps most until nothing does. One state a day, the same for everyone.</p></details>`;
  const share = () => `Districts ${g.mode === "daily" ? g.key : "practice"} · ${g.P.name} (${g.P.k})\n${g.result.score} pts · gap ${D.gapText(g.result.gap)} · par ${g.result.par} ${g.result.score >= g.result.par ? "🟩" : g.result.score >= g.result.par - 100 ? "🟨" : g.result.score >= 500 ? "🟧" : "🟥"}`;

  function undo() {
    if (locked() || !g.undo.length) return;
    const [i, from] = g.undo.pop();
    g.plan[i] = from;
    changed();
  }
  body.addEventListener("click", (e) => {
    const t = e.target.closest("[data-act]");
    if (!t) return;
    const act = t.dataset.act;
    if (act === "race-create") { race.create(); return; }
    if (act === "race-leave") { race.click(act, t); newGame("daily", utcKey()); return; }
    if (act.startsWith("race-")) { race.click(act, t); return; }
    switch (act) {
      case "brush": if (!locked()) { g.brush = Number(t.dataset.d); refresh(); } break;
      case "finish": finish(); break;
      case "undo": undo(); break;
      case "reset": if (!locked()) { g.plan = Int8Array.from(g.P.start); g.undo = []; changed(); } break;
      case "par": g.showPar = !g.showPar; refresh(); break;
      case "image": {
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const c of g.P.cells) { x0 = Math.min(x0, grid.cx(c)); x1 = Math.max(x1, grid.cx(c)); y0 = Math.min(y0, grid.cy(c)); y1 = Math.max(y1, grid.cy(c)); }
        mapImage(app, { box: { x0: x0 - 60, y0: y0 - 60, x1: x1 + 60, y1: y1 + 60 }, overlays: myOverlays,
          kicker: `Districts · ${g.mode === "daily" ? g.key : g.mode}`, title: `${g.P.name}: ${g.result.score} pts`,
          sub: `${g.P.k} districts · largest gap ${D.gapText(g.result.gap)} · par ${g.result.par}` })
          .then((b) => downloadBlob(b, `districts-${g.key || g.seed}.png`) || ctx.toast("Could not draw the image"));
        break;
      }
      case "share": navigator.clipboard?.writeText(`${share()}\n${playLink(`districts`)}`).then(() => ctx.toast("Result copied"), () => ctx.toast("Could not copy")); break;
      case "practice": newGame("practice", Math.random().toString(36).slice(2, 8)); break;
      case "daily": newGame("daily", utcKey()); break;
      case "post": postDaily({ nick: body.querySelector('[data-field="nick"]')?.value?.trim() || null }); break;
    }
  });
  ctx.onKey((e, k) => {
    if (!g || locked()) return false;
    if (k === "Backspace") { undo(); return true; }
    if (k === "Enter" && e.target?.tagName !== "BUTTON") { finish(); return true; }
    if (/^[1-5]$/.test(k) && Number(k) <= g.P.k) { g.brush = Number(k) - 1; refresh(); return true; }
    return false;
  });

  app.districts = { get g() { return g; }, move: (i, d) => { const ok = move(i, d); if (ok) changed(); return ok; }, finish: () => finish(), E, D }; // debugging handle
  ctx.onCleanup(() => { delete app.districts; });
  const pm = /^p-([a-z0-9]{1,12})$/.exec(ctx.param || "");
  const rc = /^race-([A-Za-z0-9]{6})$/.exec(ctx.param || "");
  if (rc) race.join(rc[1].toUpperCase());
  else newGame(pm ? "practice" : "daily", pm ? pm[1] : utcKey());
  { const t = setTimeout(() => { if (g) frame(); }, 900); ctx.onCleanup(() => clearTimeout(t)); }
  const offPlayer = net.onPlayer?.(() => { if (g?.done) refresh(); });
  ctx.onCleanup(() => offPlayer?.());
  net.available().then((ok) => { online.avail = !!ok; if (ok && g?.done && g.mode === "daily") postDaily(); else refresh(); });
  return { stop() {}, onEscape: () => true, param: () => (race.active ? `race-${race.code}` : g?.mode === "practice" ? `p-${g.seed}` : null) };
}
