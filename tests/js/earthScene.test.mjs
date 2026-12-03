// Tests for the scene an edition's page draws around its own map (web/js/earth/scene.js): the charts and editions as
// the page uses them, which hexes are the page's own, what is at a point, and where a point is on another edition's
// own map. First on a scene of a few hexes, then on the files in web/data/earth/ themselves.
//
// tests/test_earth.py runs this file as part of the usual test command. To run it alone:
//   node --test tests/js/earthScene.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { adoptEarthLink } from "../../web/js/app/urlstate.js";
import { buildScene, landAt, ownHexes, ownPlace, pickAt, rounded } from "../../web/js/earth/scene.js";
import { makeGrid } from "../../web/js/hex.js";

const R = 25;
const W = Math.sqrt(3) * R, H = 1.5 * R;

function world(cols, rows, ownerOf, states) {
  const n = cols * rows;
  const owner = Array.from({ length: n }, (_, i) => ownerOf(i % cols, Math.floor(i / cols)));
  return {
    version: 2, grid: { radius: R, cols, rows }, width: (cols - 1) * W, height: (rows - 1) * H, margin: 0,
    owner, elev: owner.map((o) => (o === -1 ? -50 : 100)), water: owner.map((o) => (o === -1 ? 1 : 0)),
    relief: new Array(n).fill(0), cover: new Array(n).fill(0), states, rivers: [],
  };
}

// "aa"'s chart: its own map (6 × 6 hexes: two regions, sea along the top, a neighbour's land along the bottom) two
// columns and two rows into a lattice of 10 × 8, with "bb" (one region) joined to it on the east. The chart has
// aa's column 5 from bb's map: land across the border that bb owns. A far hex of a country without an edition, and
// an outline of another near the chart.
const AA = { cols: 6, rows: 6 };
const inAa = (c, r) => c >= 2 && c < 8 && r >= 2 && r < 8;
function tinyScene(editionId = "aa") {
  const chartWorld = world(10, 8, (c, r) => (r <= 2 ? -1 : r === 7 ? -2 : c < 4 ? 0 : c < 7 ? 1 : 2), [
    { abbr: "W1", name: "West One" }, { abbr: "W2", name: "West Two" }, { abbr: "E1", name: "East One" },
  ]);
  const n = chartWorld.owner.length;
  const src = { editions: ["aa", "bb"], edition: new Array(n).fill(-1), cell: new Array(n).fill(-1) };
  for (let i = 0; i < n; i++) {
    const c = i % 10, r = Math.floor(i / 10);
    if (inAa(c, r) && c < 7) {
      src.edition[i] = 0;
      src.cell[i] = (r - 2) * AA.cols + (c - 2);
    } else if (c >= 7) {
      src.edition[i] = 1;
      src.cell[i] = r * 5 + (c - 7);
    }
  }
  const cities = [
    { id: "big", ed: "bb", name: "Big", full: "Big City", states: ["E1"], metro: true, capital: true, x: 8 * W, y: 4 * H, cell: 4 * 10 + 8, population: 900000 },
    { id: "mid", ed: "aa", name: "Mid", full: "Mid Town", states: ["W1"], metro: true, capital: true, x: 3 * W, y: 4 * H, cell: 4 * 10 + 3, population: 500000 },
    { id: "low", ed: "aa", name: "Low", full: "Low Town", states: ["W2"], metro: false, capital: false, x: 5 * W, y: 5 * H, cell: 5 * 10 + 5, population: 90000 },
  ];
  // bb's own map, as the chart's `to` grid gives it: 500 km east and 200 km south of the chart's corner, at 0.8 of
  // the chart's scale (a plain shift and scale: reading between the nodes is then exact).
  const to = { step: 200, cols: 4, rows: 3, pts: [] };
  for (let r = 0; r < to.rows; r++) for (let c = 0; c < to.cols; c++) to.pts.push((c * 200 - 500) * 0.8, (r * 200 - 200) * 0.8);
  const earth = {
    version: 2, plane: { width: 9000, height: 5000, lat_ts: 38, x0: -4500, y0: -2500 },
    editions: [
      { id: "aa", name: "Aaland", emblem: "🅰️", grid: { radius: R, ...AA }, width: 5 * W, height: 5 * H, year: 2025, terms: {} },
      { id: "bb", name: "Beeland", emblem: "🅱️", grid: { radius: R, cols: 5, rows: 8 }, width: 4 * W, height: 7 * H, year: 2024, terms: {} },
    ],
    charts: [{
      id: "aa", name: "Test", group: "t", file: "aa.json", x: 1000, y: 2000, width: chartWorld.width, height: chartWorld.height,
      grid: chartWorld.grid, offset: [2 * W, 2 * H],
      editions: [
        { id: "aa", regions: [0, 2], hexes: 20, box: [1000, 2000, 1300, 2300], centre: [1150, 2150] },
        { id: "bb", regions: [2, 1], hexes: 12, box: [1300, 2000, 1400, 2300], centre: [1350, 2150] },
      ],
    }],
    scenes: { aa: ["aa"] },
    countries: { MX: "Mexico", CD: "Dem. Rep. Congo" },
    far: { grid: { radius: 75, cols: 80, rows: 50 }, countries: ["CD"], cells: [30 * 80 + 60], strength: [9], country: [0] },
  };
  const near = [{ id: "MX", pts: [1000, 2230, 1500, 2230, 1500, 2700, 1000, 2700] }]; // under the chart's bottom row too
  return buildScene(earth, [{ entry: earth.charts[0], body: { cities, near, src, to: { bb: to } }, world: chartWorld }], editionId);
}

test("each region says whose it is, and the line between two editions is a national border", () => {
  const scene = tinyScene();
  const chart = scene.charts[0];
  assert.deepEqual(chart.w.raw.states.map((s) => s.nation), ["aa", "aa", "bb"]);
  assert.deepEqual(chart.stateEdition.map((e) => e.id), ["aa", "aa", "bb"]);
  // Four rows of land (3 to 6). The edges between columns c - 1 and c, among them: the same zigzag for the border
  // between aa's two regions (columns 3 | 4) and for the one between aa and bb (columns 6 | 7).
  const between = (lines, c) => {
    let n = 0;
    for (let k = 0; k < lines.length; k += 4) {
      const x = (lines[k] + lines[k + 2]) / 2, y = (lines[k + 1] + lines[k + 3]) / 2;
      if (x > (c - 0.75) * W && x < (c + 0.25) * W && y > 2.5 * H && y < 6.4 * H) n++;
    }
    return n;
  };
  assert.ok(between(chart.w.stateLines, 4) >= 7, "W1 | W2 is a region border");
  assert.equal(between(chart.w.nationLines, 4), 0);
  assert.equal(between(chart.w.nationLines, 7), between(chart.w.stateLines, 4), "aa | bb is a national border");
  assert.equal(between(chart.w.stateLines, 7), 0);
});

test("the page's own edition is left to the page: its chart carries the others' cities and names only", () => {
  const scene = tinyScene();
  const chart = scene.home;
  assert.equal(scene.current.id, "aa");
  assert.equal(chart, scene.charts[0]);
  assert.deepEqual(scene.origin, [1000 + 2 * W, 2000 + 2 * H], "where aa's own map begins on the plane");
  assert.deepEqual(scene.editions.map((e) => e.id), ["aa", "bb"]);
  // aa's cities are on aa's own page; bb's are the chart's, and bb's capital is always named.
  assert.deepEqual(chart.cities.map((c) => c.id), ["big"]);
  assert.deepEqual(scene.editionById.get("aa").cities, []);
  assert.deepEqual(scene.editionById.get("bb").cities.map((c) => c.id), ["big"]);
  assert.deepEqual(chart.capitals.map((c) => c.id), ["big"]);
  assert.equal(chart.w.cityByCell.get(4 * 10 + 3), undefined, "no tile for a city the page draws itself");
  // Region names: bb's only.
  assert.deepEqual([...new Set(chart.w.stateLabels.map((l) => chart.stateEdition[l.state].id))], ["bb"]);
  // An edition is where its chart says, with what earth.json says of it everywhere.
  const bb = scene.editionById.get("bb");
  assert.deepEqual([bb.name, bb.regions, bb.year, bb.chart], ["Beeland", [2, 1], 2024, chart]);
});

test("the hexes of its chart that are the page's own, and the ones it leaves to another edition", () => {
  const scene = tinyScene();
  const g = makeGrid({ radius: R, ...AA });
  const { given, any, chartCell } = ownHexes(scene.home, g);
  assert.equal(chartCell(0), 2 * 10 + 2, "the page's first hex is two columns and two rows into the chart");
  assert.equal(chartCell(AA.cols + 1), 3 * 10 + 3);
  // The same place: a hex of the page's lattice and its hex on the chart.
  for (const j of [0, 7, 20, 35]) {
    assert.ok(Math.abs(scene.home.w.grid.cx(chartCell(j)) - (g.cx(j) + scene.home.offset[0])) < 1e-9);
    assert.ok(Math.abs(scene.home.w.grid.cy(chartCell(j)) - (g.cy(j) + scene.home.offset[1])) < 1e-9);
  }
  // Its last column is bb's on the chart: left to the chart, in every row. Nothing else is.
  assert.ok(any);
  for (let j = 0; j < g.size; j++) assert.equal(given[j], j % AA.cols === 5 ? 1 : 0, `hex ${j}`);
  assert.ok(scene.home.own(chartCell(0)) && !scene.home.own(chartCell(5)) && !scene.home.own(0));
});

test("what is at a point of the map", () => {
  const scene = tinyScene();
  const chart = scene.charts[0];
  // A hex of bb's land, with its city.
  let hit = pickAt(scene, 1000 + 8 * W, 2000 + 4 * H);
  assert.equal(hit.chart, chart);
  assert.equal(hit.edition.id, "bb");
  assert.equal(hit.city.id, "big");
  // A hex of the page's own land: its edition is the page's, and the chart knows no city there.
  hit = pickAt(scene, 1000 + 3 * W, 2000 + 4 * H);
  assert.equal(hit.edition, scene.current);
  assert.equal(hit.city, null);
  // The sea along the top of the chart.
  hit = pickAt(scene, 1000 + 5 * W, 2000);
  assert.equal(hit.owner, -1);
  assert.equal(hit.land, null);
  // The neighbour's land along the bottom is a hex without an owner; the outline under it names the country.
  hit = pickAt(scene, 1000 + 3 * W, 2000 + 7 * H - 5);
  assert.equal(hit.owner, -2);
  assert.equal(hit.land.id, "MX");
  // Off the chart: the outline near it, then a far hex, whose country has its full name, then open sea.
  assert.equal(pickAt(scene, 1250, 2650).land.name, "Mexico");
  const far = scene.far.grid;
  hit = pickAt(scene, far.cx(30 * 80 + 60), far.cy(30 * 80 + 60));
  assert.deepEqual([hit.land.id, hit.land.name, hit.land.near], ["CD", "Democratic Republic of the Congo", null]);
  assert.equal(pickAt(scene, 8000, 300), null);
  // Where the fog hides a chart's hexes, the land beneath shows instead.
  const hidden = (c, x, y, layer) => (layer === "hex" ? 0 : 1);
  assert.equal(pickAt(scene, 1000 + 3 * W, 2000 + 7 * H - 5, hidden).chart, null);
  assert.equal(landAt(scene, 1250, 2650, () => 0), null, "an outline the fog has taken is not there to click");
});

test("a point of a chart on each of its editions' own maps", () => {
  const scene = tinyScene();
  const chart = scene.home;
  // The chart's own edition: its map is the chart, less where it begins.
  let p = ownPlace(chart, "aa", 2 * W + 30, 2 * H + 40);
  assert.ok(Math.abs(p.x - 30) < 1e-9 && Math.abs(p.y - 40) < 1e-9 && p.k === 1, JSON.stringify(p));
  // A joined edition: read between the nodes of the chart's grid, on and off them.
  p = ownPlace(chart, "bb", 200, 200);
  assert.ok(Math.abs(p.x - -240) < 1e-9 && Math.abs(p.y - 0) < 1e-9 && Math.abs(p.k - 0.8) < 1e-9, JSON.stringify(p));
  p = ownPlace(chart, "bb", 330, 95);
  assert.ok(Math.abs(p.x - (330 - 500) * 0.8) < 1e-9 && Math.abs(p.y - (95 - 200) * 0.8) < 1e-9, JSON.stringify(p));
  // An edition the chart does not hold.
  assert.equal(ownPlace(chart, "zz", 100, 100), null);
});

test("a link to the earlier Earth page opens the edition it names", () => {
  const known = ["us", "ca", "my"];
  assert.deepEqual(adoptEarthLink("#city=ca.ca-535&at=9000,5000,3", known), { id: "ca", hash: "#city=ca-535" });
  assert.deepEqual(adoptEarthLink("#state=us.TX", known), { id: "us", hash: "#state=TX" });
  assert.deepEqual(adoptEarthLink("#nation=my", known), { id: "my", hash: "" });
  assert.deepEqual(adoptEarthLink("#nation=ca&ports=all", known), { id: "ca", hash: "#ports=all" }, "other keys are kept");
  // An edition's own link, a country without an edition, an edition unknown here: nothing to adopt.
  assert.equal(adoptEarthLink("#city=35620&lens=income", known), null);
  assert.equal(adoptEarthLink("#land=FR", known), null);
  assert.equal(adoptEarthLink("#state=zz.QQ", known), null);
  assert.equal(adoptEarthLink("", known), null);
  // A city id with a dot of its own keeps what follows its edition.
  assert.deepEqual(adoptEarthLink("#city=ca.a.b", known), { id: "ca", hash: "#city=a.b" });
});

test("an outline's corners are cut round", () => {
  const square = [0, 0, 100, 0, 100, 100, 0, 100];
  const once = rounded(square, 1);
  assert.equal(once.length, 16);
  assert.deepEqual(once.slice(0, 4), [25, 0, 75, 0]);
  const twice = rounded(square);
  assert.equal(twice.length, 32);
  for (let i = 0; i < twice.length; i += 2) {
    assert.ok(twice[i] >= 0 && twice[i] <= 100 && twice[i + 1] >= 0 && twice[i + 1] <= 100);
    assert.ok(!((twice[i] === 0 || twice[i] === 100) && (twice[i + 1] === 0 || twice[i + 1] === 100)), "no corner is left");
  }
  assert.deepEqual(rounded([0, 0, 10, 0]), [0, 0, 10, 0], "too short to be a ring: left alone");
});

// --- the files in web/data/earth/ -----------------------------------------------------------------------------------

const DATA = new URL("../../web/data/", import.meta.url);
const read = (name) => JSON.parse(readFileSync(new URL(name, DATA), "utf8"));
const EARTH = read("earth/earth.json");
/** The scene of an edition's page, as scene.js loadScene() builds it. */
function sceneOf(editionId) {
  const parts = EARTH.scenes[editionId].map((id) => {
    const entry = EARTH.charts.find((c) => c.id === id);
    const body = read(`earth/${entry.file}`);
    return { entry, body, world: body.world || read(entry.world) };
  });
  return buildScene(EARTH, parts, editionId);
}

test("every edition's page has every edition around it", () => {
  const index = read("editions.json").editions;
  for (const { id } of index) {
    const scene = sceneOf(id);
    assert.equal(scene.current.id, id);
    assert.equal(scene.home.id, id, "its own chart");
    assert.deepEqual(scene.editions.map((e) => e.id), index.map((e) => e.id), `${id}: every edition, in the menu's order`);
    for (const ed of scene.editions) {
      assert.ok(ed.chart, `${id}: ${ed.id} has a chart`);
      if (ed === scene.current) continue; // the page has its own cities
      assert.ok(ed.capital, `${id}: ${ed.id} has a capital`);
      assert.equal(ed.cities.length, read(`${ed.id}/cities.json`).filter((c) => c.cell != null).length, `${id}: ${ed.id}'s cities`);
    }
    // The page's own lattice lies on its chart: every hex of its land is its own on the chart, with the same owner.
    const own = read(`${id}/world.json`);
    const g = makeGrid(own.grid);
    const { given, chartCell } = ownHexes(scene.home, g);
    const [lo] = scene.current.regions;
    assert.equal(lo, 0, "the page's regions come first on its chart, as on its own map");
    let land = 0;
    for (let j = 0; j < g.size; j++) {
      if (own.owner[j] < 0) continue;
      land++;
      if (given[j] || scene.home.w.raw.owner[chartCell(j)] !== own.owner[j]) assert.fail(`${id}: hex ${j} of its land is not its own on its chart`);
    }
    assert.equal(land, scene.current.hexes);
  }
});

test("the United States page: Canada across the border, Malaysia far off", () => {
  const scene = sceneOf("us");
  const chart = scene.home;
  const ca = scene.editionById.get("ca"), my = scene.editionById.get("my");
  assert.equal(ca.chart, chart, "Canada is joined to the page's own chart");
  assert.notEqual(my.chart, chart);
  assert.ok(my.chart.x > chart.x + chart.width + 5000, "Malaysia is a chart of its own, far to the east on the plane");
  assert.equal(my.capital.name, "Kuala Lumpur");
  // Toronto is in Ontario, Canada: the hex under it says so, and is not the page's.
  const toronto = ca.cities.find((c) => c.name === "Toronto");
  const g = chart.w.grid;
  const hit = pickAt(scene, chart.x + g.cx(toronto.cell), chart.y + g.cy(toronto.cell));
  assert.equal(hit.edition, ca);
  assert.equal(chart.w.raw.states[hit.owner].name, "Ontario");
  assert.equal(hit.city, toronto);
  assert.ok(!chart.own(toronto.cell));
  // ...and it is where Canada's own map has Toronto, to within the hex it is drawn on.
  const own = read("ca/cities.json").find((c) => c.id === toronto.id);
  const place = ownPlace(chart, "ca", g.cx(toronto.cell), g.cy(toronto.cell));
  assert.ok(Math.hypot(place.x - own.x, place.y - own.y) < 2 * g.R, `Toronto: ${place.x}, ${place.y} against ${own.x}, ${own.y}`);
  assert.ok(place.k > 0.95 && place.k < 1.05, "near the border the two maps have about the same scale");
  // The page leaves some of its own hexes to Canada's map: the land north of the border inside its own rectangle.
  const { given, any } = ownHexes(chart, makeGrid(read("us/world.json").grid));
  assert.ok(any && given.reduce((n, v) => n + v, 0) > 500);
  // The border is drawn as a national border, and Canada has its provinces' borders inside.
  assert.ok(chart.w.nationLines.length > 4 * 300);
  assert.ok(chart.w.stateLines.length > 4 * 1000);
  // A country without an edition: Mexico near the chart, France among the far hexes.
  assert.ok(chart.near.some((p) => p.id === "MX"));
  assert.ok(scene.far.country.includes("FR"));
});

test("an edition joined to no other is all its own chart", () => {
  const scene = sceneOf("my");
  const own = read("my/world.json");
  const { given, any, chartCell } = ownHexes(scene.home, makeGrid(own.grid));
  assert.equal(any, false);
  assert.equal(given.length, own.owner.length);
  assert.equal(chartCell(1234), 1234);
  assert.deepEqual(scene.origin, [scene.home.x, scene.home.y]);
  assert.deepEqual(scene.home.cities, [], "its cities are the page's");
  assert.deepEqual(ownPlace(scene.home, "my", 100, 50), { x: 100, y: 50, k: 1 });
  // North America is on the page too, from the United States' chart, with both its editions' cities.
  const na = scene.editionById.get("us").chart;
  assert.equal(na, scene.editionById.get("ca").chart);
  assert.ok(na.cities.some((c) => c.ed === "us") && na.cities.some((c) => c.ed === "ca"));
});
