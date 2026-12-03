// Earth as one edition's page draws it around its own map: the charts (hex worlds), the editions on them and the
// lands around them, read from web/data/earth/ (pipeline/earth.py; docs/EARTH.md says how they are made). Everything
// is in plane km, y down. No drawing here.
//
//   scene.charts[]    a hex world placed at (x, y) on the plane: one edition's own world.json, or an edition's lattice
//                     with its neighbours joined to it. `w` is the world as the engine draws it (world.js
//                     prepareWorld).
//   scene.home        the page's own edition's chart, and scene.current that edition. The page draws the edition's
//                     own map itself, over the chart's hexes that are that map's (`home.own`), so the chart carries
//                     none of the edition's cities or region names. scene.origin is where the edition's own map
//                     begins on the plane.
//   scene.editions[]  each edition: its chart, its regions' places in the chart's list, its land's box, its cities.
//   scene.far         the rest of the world as coarse hexes; a chart's `near` the outlines of the lands around it.
import { FULL_NAMES } from "../ext/ports/worldMap.js";
import { makeGrid } from "../hex.js";
import { applyLens, prepareWorld } from "../world.js";

async function getJson(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url.pathname}: HTTP ${r.status}`);
  return r.json();
}

/**
 * The scene of the edition `editionId`'s page. `ownWorld`: that edition's world.json when the caller has it already
 * (the page does), so a chart that is nothing but that file is not fetched twice.
 */
export async function loadScene(dataUrl, editionId, ownWorld = null) {
  const earth = await getJson(new URL("earth/earth.json", dataUrl));
  const ids = earth.scenes?.[editionId];
  if (!ids) throw new Error(`the edition "${editionId}" is not on Earth`);
  const parts = await Promise.all(ids.map(async (id) => {
    const entry = earth.charts.find((c) => c.id === id);
    const [body, own] = await Promise.all([
      getJson(new URL(`earth/${entry.file}`, dataUrl)),
      !entry.world ? null : id === editionId && ownWorld ? ownWorld : getJson(new URL(entry.world, dataUrl)),
    ]);
    return { entry, body, world: body.world || own };
  }));
  return buildScene(earth, parts, editionId);
}

/**
 * The scene from earth.json, each of its charts' {entry, body, world} (the page's own edition's first) and the
 * page's edition. Split from loadScene() so tests can build one.
 */
export function buildScene(earth, parts, editionId) {
  const infos = new Map(earth.editions.map((e) => [e.id, e]));
  const editions = [];
  const editionById = new Map();
  const charts = parts.map(({ entry, body, world }) => {
    const home = entry.id === editionId;
    // Its own copy: the page draws the edition's own world.json too, and a chart marks its regions.
    world = { ...world, states: world.states.slice() };
    const mine = entry.editions.map((place) => ({ ...infos.get(place.id), ...place, chart: null, cities: [], capital: null }));
    // Each region says whose it is: the border between two editions' regions is drawn as a national border.
    const stateEdition = new Array(world.states.length).fill(null);
    for (const ed of mine) {
      const [lo, count] = ed.regions;
      for (let k = lo; k < lo + count; k++) {
        stateEdition[k] = ed;
        world.states[k] = { ...world.states[k], nation: ed.id };
      }
    }
    // The page's own edition draws its own cities and region names (main.js): its chart carries the others' only.
    const cities = home ? body.cities.filter((c) => c.ed !== editionId) : body.cities;
    const w = prepareWorld(world, cities, {});
    if (home) w.stateLabels = w.stateLabels.filter((label) => stateEdition[label.state]?.id !== editionId);
    applyLens(w, null);
    const src = body.src || null;
    const chart = {
      id: entry.id, name: entry.name, x: entry.x, y: entry.y, width: entry.width, height: entry.height, w, cities,
      editions: mine, stateEdition, near: (body.near || []).map(landPiece), src, offset: entry.offset || [0, 0],
      to: body.to || null,
      // The hexes that are the page's own map, drawn by the page itself: every hex of a chart that is only that map,
      // and on a joined chart the ones that come from it (the first of `src.editions`).
      own: home ? (src ? (i) => src.edition[i] === 0 : () => true) : () => false,
    };
    for (const ed of mine) {
      ed.chart = chart;
      editions.push(ed);
      editionById.set(ed.id, ed);
    }
    for (const city of cities) {
      const ed = editionById.get(city.ed);
      city.edition = ed;
      city.chart = chart;
      ed.cities.push(city);
      if (city.capital && !ed.capital) ed.capital = city;
    }
    chart.capitals = mine.map((ed) => ed.capital).filter(Boolean);
    return chart;
  });
  // In the order of the menu, whichever chart each is on.
  const order = new Map(earth.editions.map((e, k) => [e.id, k]));
  editions.sort((a, b) => order.get(a.id) - order.get(b.id));
  const home = charts.find((c) => c.id === editionId) || null;
  const grid = makeGrid(earth.far.grid);
  const far = {
    grid, cells: earth.far.cells, strength: earth.far.strength,
    country: earth.far.country.map((k) => earth.far.countries[k]),
    at: new Map(earth.far.cells.map((cell, k) => [cell, k])),
  };
  return {
    plane: { ...earth.plane }, editions, editionById, charts, far,
    home, current: editionById.get(editionId) || null,
    origin: home ? [home.x + home.offset[0], home.y + home.offset[1]] : [0, 0],
    // The countries' names in full, as the world map's cards give them (the outlines abbreviate some).
    countries: Object.fromEntries(Object.entries(earth.countries).map(([id, name]) => [id, FULL_NAMES[id] || name])),
    version: earth.version,
  };
}

/**
 * A closed ring with its corners cut, twice (Chaikin): the world's outlines are drawn for a map of the whole world,
 * and next to hexes a few km across their straight runs and sharp corners look like a mistake. Rounded, they read as
 * what they are, land seen from far off.
 */
export function rounded(pts, times = 2) {
  let ring = pts;
  for (let t = 0; t < times && ring.length >= 6; t++) {
    const out = new Array(ring.length * 2);
    for (let i = 0, k = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length;
      const ax = ring[i], ay = ring[i + 1], bx = ring[j], by = ring[j + 1];
      out[k++] = ax * 0.75 + bx * 0.25;
      out[k++] = ay * 0.75 + by * 0.25;
      out[k++] = ax * 0.25 + bx * 0.75;
      out[k++] = ay * 0.25 + by * 0.75;
    }
    ring = out;
  }
  return ring;
}

function landPiece(p) {
  p = { id: p.id, pts: rounded(p.pts) };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < p.pts.length; i += 2) {
    const x = p.pts[i], y = p.pts[i + 1];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return { id: p.id, pts: p.pts, box: [x0, y0, x1, y1] };
}

function inRing(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 2; i < pts.length; j = i, i += 2) {
    const xi = pts[i], yi = pts[i + 1], xj = pts[j], yj = pts[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The country drawn at a plane point, outside the editions' own land: {id, name, near: chart | null}, or null over
 * the sea. `near` is the chart whose outlines show it; without one it is one of the far hexes.
 * visible(chart, x, y) → 0…1 says how strongly a chart's outlines show at a plane point (fog.js).
 */
export function landAt(scene, x, y, visible = null) {
  for (const chart of scene.charts) {
    if (visible && visible(chart, x, y, "near") < 0.12) continue;
    for (const p of chart.near) {
      const b = p.box;
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      if (inRing(x, y, p.pts)) return { id: p.id, name: scene.countries[p.id] || p.id, near: chart };
    }
  }
  const k = scene.far.at.get(scene.far.grid.cellAt(x, y));
  if (k == null) return null;
  const id = scene.far.country[k];
  return { id, name: scene.countries[id] || id, near: null };
}

/**
 * What is at a plane point: {chart, cell, owner, edition, city} on a chart's hexes (owner < 0: sea or a neighbour's
 * land, with `land` naming the neighbour), {land} on the lands around the charts, or null over open sea. On the land
 * of the page's own edition `edition` is scene.current: the page knows that hex better.
 * visible(chart, x, y, "hex" | "near") → 0…1, as in landAt().
 */
export function pickAt(scene, x, y, visible = null) {
  for (const chart of scene.charts) {
    const lx = x - chart.x, ly = y - chart.y;
    if (lx < 0 || ly < 0 || lx > chart.width || ly > chart.height) continue;
    const cell = chart.w.grid.cellAt(lx, ly);
    if (cell < 0 || (visible && visible(chart, x, y, "hex") < 0.3)) continue;
    const owner = chart.w.raw.owner[cell];
    const hit = {
      chart, cell, owner, edition: owner >= 0 ? chart.stateEdition[owner] : null,
      city: chart.w.cityByCell.get(cell) || null, land: null,
    };
    if (owner < 0 && !chart.w.water[cell]) hit.land = landAt(scene, x, y);
    return hit;
  }
  const land = landAt(scene, x, y, visible);
  return land ? { chart: null, cell: -1, owner: -1, edition: null, city: null, land } : null;
}

/**
 * Where a point of a chart (its km) is on an edition's own map: {x, y} in that edition's km and `k`, how many of its
 * km one km of the chart is there. The chart's own edition's map is the chart, less where it begins; a joined
 * edition's is read between the nodes of the chart's `to` grid (pipeline/earth.py links()). Null for an edition the
 * chart does not hold.
 */
export function ownPlace(chart, editionId, x, y) {
  if (chart.id === editionId) return { x: x - chart.offset[0], y: y - chart.offset[1], k: 1 };
  const t = chart.to?.[editionId];
  if (!t) return null;
  const fx = Math.min(t.cols - 1 - 1e-9, Math.max(0, x / t.step)), fy = Math.min(t.rows - 1 - 1e-9, Math.max(0, y / t.step));
  const c = Math.floor(fx), r = Math.floor(fy), u = fx - c, v = fy - r;
  const at = (cc, rr, d) => t.pts[2 * (rr * t.cols + cc) + d];
  const mix = (d) => (at(c, r, d) * (1 - u) + at(c + 1, r, d) * u) * (1 - v) + (at(c, r + 1, d) * (1 - u) + at(c + 1, r + 1, d) * u) * v;
  // Along the chart's x: how far the edition's own map goes in a step.
  const k = Math.hypot(at(c + 1, r, 0) - at(c, r, 0), at(c + 1, r, 1) - at(c, r, 1)) / t.step;
  return { x: mix(0), y: mix(1), k };
}

/**
 * The page's own lattice `g` (its world.json's, hex.js makeGrid) on its chart `home`: chartCell(j), the chart's hex
 * that is the page's hex j, and `given`, 1 for each of the page's hexes that the chart has from another edition's map
 * (land across the border that the other edition owns hex by hex), which the page leaves to the chart; `any` says
 * whether there is one.
 */
export function ownHexes(home, g) {
  const cols = home.w.grid.cols;
  const addCols = Math.round(home.offset[0] / g.W), addRows = Math.round(home.offset[1] / (1.5 * g.R));
  const chartCell = (j) => (Math.floor(j / g.cols) + addRows) * cols + (j % g.cols) + addCols;
  const given = new Uint8Array(g.size);
  let any = false;
  for (let j = 0; j < g.size; j++) {
    if (home.own(chartCell(j))) continue;
    given[j] = 1;
    any = true;
  }
  return { given, any, chartCell };
}
