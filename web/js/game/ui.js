import {
  START, END, GRID_COST, GRID_MW, PREP_COST, prepareCampaign, newCampaign, endTurn, forecast,
  dispatchGrid, policyCost, growthRate, encodeSave, decodeSave,
} from "./rules.js";

const KEY = "usaciv.campaign.v1";
const MODE = "campaign";
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const gold = value => Math.abs(value) >= 1000 ? `${number.format(value / 1000)}T` : `${number.format(value)}B`;
const people = value => `${number.format(value / 1e6)}M`;
const percent = value => `${number.format(value * 100)}%`;
const seed = () => crypto.getRandomValues(new Uint32Array(1))[0];

export function installCampaign(app) {
  let model, state, root, grid, crisisCells = [];
  let readError = "", saved = null;
  try { saved = localStorage.getItem(KEY); } catch { readError = "Autosave is unavailable in this browser."; }
  const button = app.ui.addTopButton({
    id: "btn-campaign", label: "Campaign",
    onClick: () => app.setMode(app.mode === MODE ? null : MODE),
  });
  button.setAttribute("aria-pressed", "false");

  function status(text) {
    if (root) root.querySelector("[data-status]").textContent = text;
  }

  function store() {
    try {
      localStorage.setItem(KEY, encodeSave(model, state));
      status("Autosaved on this device.");
    } catch { status("Autosave unavailable. Export a save to keep your progress."); }
  }

  app.registerOverlay({
    id: MODE, z: 90, space: "world",
    draw(ctx, cam, { w }) {
      if (app.mode !== MODE || !grid || !root) return;
      const display = root.querySelector("[data-overlay]").value;
      if (display === "off") return;
      if (display === "grid") {
        const { raw } = w;
        for (let i = 0; i < raw.owner.length; i++) {
          const s = raw.states[raw.owner[i]]?.abbr;
          if (!s || w.water[i] || !grid[s] || grid[s].served >= .999) continue;
          ctx.fillStyle = `rgba(232,106,65,${.16 + (1 - grid[s].served) * .55})`;
          const x = w.grid.cx(i), y = w.grid.cy(i);
          ctx.beginPath();
          w.grid.corners.forEach(([a, b], k) => k ? ctx.lineTo(x + a, y + b) : ctx.moveTo(x + a, y + b));
          ctx.fill();
        }
      }
      ctx.fillStyle = "#ffda88";
      ctx.strokeStyle = "#402515";
      ctx.lineWidth = 1 / cam.scale;
      if (display === "disasters") for (const cell of crisisCells) {
        ctx.beginPath();
        ctx.arc(w.grid.cx(cell), w.grid.cy(cell), 2.8 / cam.scale, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    },
  });

  function show() {
    const get = name => root.querySelector(`[data-${name}]`);
    const value = (name, text) => { get(name).textContent = text; };
    const done = state.year === END;
    const warning = forecast(model, state);
    const last = state.last;
    grid = last?.grid ?? dispatchGrid(model, state.pop, state.economy, state.grid);
    crisisCells = last ? [...new Set(model.counties.filter((_, i) => last.exposures[i]).map(c => c.cell))] : [];
    value("year", state.year);
    value("progress", `${state.turns.length} / ${END - START} YEARS PLAYED`);
    get("bar").value = state.turns.length;
    value("phase", done ? "Final report" : "Plan");
    value("treasury", gold(state.treasury));
    value("output", gold(last?.output ?? model.baseGDP));
    value("population", people(state.pop.reduce((a, b) => a + b, 0)));
    value("output-label", last ? "Realized GDP" : "Starting GDP");
    value("grid-label", last ? `Brownouts · ${last.year}` : "Brownouts · baseline");
    const gp = Object.values(grid);
    const shortage = last?.unserved ?? 1 - gp.reduce((a, r) => a + r.served * r.demand, 0) /
      gp.reduce((a, r) => a + r.demand, 0);
    value("shortage", percent(shortage));
    value("warning", done ? "Campaign complete" : `Crisis countdown · ${warning.turnsUntil} turn`);
    value("forecast", done
      ? `${last.output >= model.baseGDP * 1.25 && state.treasury >= 0 ? "Mandate met" : "Mandate missed"}: target +25% realized GDP and a solvent treasury. Final output change: ${percent(last.output / model.baseGDP - 1)}.`
      : `${warning.historicalYear} replay · ${warning.noaa.length} NOAA events · ${warning.fema.length} FEMA declarations`);
    const tape = get("tape");
    tape.hidden = done;
    const events = get("events");
    events.replaceChildren();
    if (warning) {
      for (const line of [
        ...warning.noaa.map(e => `NOAA · ${e.begin} · ${e.name} · $${gold(e.cost_usd / 1e9)}`),
        ...warning.fema.map(e => `FEMA · ${e.date} · ${e.state} · ${e.title} · ${e.statewide ? "statewide" : e.counties.length + " mapped counties"}`),
      ]) {
        const li = document.createElement("li");
        li.textContent = line;
        events.append(li);
      }
    }
    get("report").hidden = !last;
    if (last) {
      value("report-year", `${last.year} resolution`);
      value("finance", `+${gold(last.revenue)} tax · −${gold(last.services)} services · −${gold(last.relief)} relief · −${gold(last.investment)} orders`);
      value("moves", `${people(last.domestic)} domestic movers · +${people(last.newcomers)} arrivals`);
      value("damage", `${last.fema} FEMA declarations · ${last.exposures.filter(Boolean).length.toLocaleString("en-US")} counties affected`);
    }
    get("policy").disabled = done;
    get("tax").value = state.policy.tax;
    get("prepare").checked = state.policy.prepare;
    const previous = state.policy.grid;
    const options = Object.keys(model.regions).sort((a, b) =>
      (grid[b].demand - grid[b].supply - grid[b].imports) - (grid[a].demand - grid[a].supply - grid[a].imports));
    get("grid").replaceChildren(new Option("No grid project", ""), ...options.map(st =>
      new Option(`${model.regions[st].name} · ${percent(grid[st].served)} served`, st)));
    get("grid").value = previous;
    get("overlay").options[2].disabled = !last;
    updatePolicy();
    app.requestDraw();
  }

  function updatePolicy() {
    const { tax } = state.policy;
    root.querySelector("[data-tax-value]").textContent = `${tax}%`;
    root.querySelector("[data-growth]").textContent = `${percent(growthRate(tax))} base growth before migration`;
    const cost = policyCost(state.policy);
    const unaffordable = cost > 0 && cost > state.treasury;
    root.querySelector("[data-end]").disabled = state.year === END || unaffordable;
    root.querySelector("[data-end]").textContent = state.year === END ? "Campaign complete" : `End turn · ${state.year}`;
    root.querySelector("[data-cost]").textContent = unaffordable ? "Not enough Gold for these orders" :
      cost ? `Orders: ${gold(cost)} Gold` : "No optional spending";
  }

  function bind() {
    const get = name => root.querySelector(`[data-${name}]`);
    const draft = () => {
      state.policy = { tax: Number(get("tax").value), prepare: get("prepare").checked, grid: get("grid").value };
      updatePolicy();
      store();
    };
    get("tax").addEventListener("input", draft);
    get("prepare").addEventListener("change", draft);
    get("grid").addEventListener("change", draft);
    get("overlay").addEventListener("change", app.requestDraw);
    get("fit").onclick = () => {
      const { grid, raw } = app.w;
      const cells = raw.owner.flatMap((owner, i) => owner >= 0 ? [i] : []);
      const xs = cells.map(i => grid.cx(i));
      const ys = cells.map(i => grid.cy(i));
      app.fitBounds(Math.min(...xs) - grid.R, Math.min(...ys) - grid.R,
        Math.max(...xs) + grid.R, Math.max(...ys) + grid.R, { ms: 350 });
    };
    get("close").onclick = () => { app.setMode(null); button.focus(); };
    get("end").onclick = () => {
      try {
        state = endTurn(model, state);
        show();
        store();
      } catch (error) { status(error.message); }
    };
    get("save").onclick = () => {
      const url = URL.createObjectURL(new Blob([encodeSave(model, state)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `usaciv-${state.year}.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    get("load").onclick = () => get("file").click();
    get("file").onchange = async ({ target }) => {
      const file = target.files[0];
      target.value = "";
      if (!file) return;
      const previous = state;
      try {
        if (file.size > 16384) throw new Error("Save file is too large.");
        const next = decodeSave(model, await file.text());
        if (!root || state !== previous) return;
        state = next;
        show();
        store();
      } catch (error) { status(`Load failed: ${error.message}`); }
    };
    get("new").onclick = () => {
      if (state.turns.length && !confirm("Start a new campaign and replace this autosave?")) return;
      state = newCampaign(model, seed());
      get("overlay").value = "grid";
      show();
      store();
    };
  }

  app.registerMode(MODE, {
    enter() {
      button.setAttribute("aria-pressed", "true");
      // The Advisors dock tears itself down in a microtask when switching modes.
      queueMicrotask(async () => {
        if (app.mode !== MODE) return;
        const dock = app.ui.dock("left", { width: 410, label: "Campaign" });
        root = document.createElement("div");
        root.className = "campaign";
        const current = root;
        dock.replaceChildren(root);
        root.textContent = "Loading campaign…";
        try {
          if (!model) {
            const data = await app.loadData("campaign");
            if (root !== current) return;
            if (!data) throw new Error("Campaign data is missing. Build campaign.json to play.");
            model = prepareCampaign(data);
            if (saved) {
              try { state = decodeSave(model, saved); }
              catch { readError = "Autosave could not be restored. A fresh campaign is ready."; }
              saved = null;
            }
            state ??= newCampaign(model, seed());
          }
          root.innerHTML = template;
          bind();
          show();
          if (readError) { status(readError); readError = ""; }
          else if (state.turns.length) status("Campaign restored.");
        } catch (err) {
          if (root === current) root.textContent = err.message;
        }
      });
    },
    exit() {
      button.setAttribute("aria-pressed", "false");
      root = null;
      app.ui.undock("left");
      app.requestDraw();
    },
  });
  if (saved && !app.mode) app.setMode(MODE);
}

const template = `
  <header class="cg-head">
    <div><p class="cg-kicker">USA CIV / NATIONAL CAMPAIGN</p><h1><span data-year></span> <small>→ ${END}</small></h1></div>
    <button class="icon-btn" type="button" data-close aria-label="Close campaign">×</button>
  </header>
  <div class="cg-progress"><span data-progress></span><progress data-bar max="${END - START}" aria-label="Campaign progress"></progress></div>
  <div class="cg-stats">
    <div><span>Treasury · Gold</span><strong data-treasury></strong></div>
    <div><span data-output-label></span><strong data-output></strong></div>
    <div><span>Residents</span><strong data-population></strong></div>
    <div><span data-grid-label></span><strong data-shortage></strong></div>
  </div>
  <section class="cg-warning">
    <h2 data-warning></h2><p data-forecast></p>
    <details data-tape><summary>Inspect historical events</summary><ul data-events></ul></details>
  </section>
  <fieldset data-policy class="cg-policy">
    <legend><span data-phase></span> <small>→ Resolve → Report</small></legend>
    <label class="cg-tax">National tax rate <strong data-tax-value></strong><input data-tax type="range" min="5" max="30" step="1"></label>
    <p class="cg-muted" data-growth></p>
    <label class="cg-check"><input type="checkbox" data-prepare> Fund crisis readiness · ${PREP_COST}B</label>
    <label class="cg-project">Grid expansion · +${GRID_MW / 1000} GW for ${GRID_COST}B <select data-grid></select></label>
  </fieldset>
  <div class="cg-action"><button type="button" data-end></button><span data-cost></span></div>
  <section class="cg-report" data-report hidden>
    <h2 data-report-year></h2><p data-finance></p><p data-moves></p><p data-damage></p>
  </section>
  <div class="cg-footer">
    <div class="cg-map"><label>Map overlay <select data-overlay><option value="off">None</option><option value="grid" selected>Brownouts</option><option value="disasters">Last FEMA impacts</option></select></label>
    <button class="btn" type="button" data-fit>Fit map</button></div>
    <div class="cg-save"><button class="btn" type="button" data-save>Save file</button><button class="btn" type="button" data-load>Load file</button><button class="btn" type="button" data-new>New game</button></div>
    <input type="file" data-file accept=".json,application/json" hidden>
    <p class="cg-muted" data-status role="status"></p>
    <details><summary>Mandate &amp; model</summary><p>Reach 2050 with a solvent treasury and 25% more realized GDP than the starting economy. Tax raises Gold now at the cost of growth. One Gold equals $1B; baseline map yields remain historical.</p>
    <p>County demand uses population and GDP. Amber shading marks power shortfalls. NOAA national costs drive relief; OpenFEMA county and statewide declarations drive local yield loss. Readiness halves both effects.</p></details>
  </div>`;
