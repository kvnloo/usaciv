// Tests for Earth's fog (web/js/earth/fog.js): how far a chart's hexes and the outlines of the lands around it show,
// from the distance of every point to the editions' own land.
//
// tests/test_earth.py runs this file as part of the usual test command. To run it alone:
//   node --test tests/js/earthFog.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

import { makeGrid } from "../../web/js/hex.js";
import {
  CLOSE_KM, EDGE_KM, NEAR_KM, SIGHT_MAX_KM, closing, distanceField, fogFields, hexStrength, nearStrength,
} from "../../web/js/earth/fog.js";

const R = 25;
const W = Math.sqrt(3) * R, H = 1.5 * R;

// A chart of cols × rows hexes whose owner is owned(x km, y km) ? 0 : -1.
function chart(cols, rows, owned) {
  const grid = makeGrid({ radius: R, cols, rows });
  const owner = new Array(grid.size);
  for (let i = 0; i < grid.size; i++) owner[i] = owned(grid.cx(i), grid.cy(i)) ? 0 : -1;
  return { grid, owner, width: (cols - 1) * W, height: (rows - 1) * H };
}
// The field's value at chart km (x, y).
const at = (field, x, y) => field.km[Math.floor((y - field.y0) / field.texel) * field.cols + Math.floor((x - field.x0) / field.texel)];
const texelOf = (field, x, y) => Math.floor((y - field.y0) / field.texel) * field.cols + Math.floor((x - field.x0) / field.texel);

test("the distance field measures km from the owned hexes, in every direction", () => {
  const c = chart(60, 60, (x, y) => Math.hypot(x - 1300, y - 1100) < 30);
  const f = distanceField(c.grid, (i) => c.owner[i] >= 0, c.width, c.height, 400);
  const land = c.owner.findIndex((o) => o >= 0);
  assert.equal(at(f, c.grid.cx(land), c.grid.cy(land)), 0, "0 on an owned hex");
  // A chamfer transform on 40 km texels: within a texel and a few per cent of the true distance.
  for (const [dx, dy] of [[500, 0], [-500, 0], [0, 500], [0, -500], [354, 354], [-354, -354], [200, 458]]) {
    const d = at(f, 1300 + dx, 1100 + dy);
    assert.ok(d > 420 && d < 580, `${dx}, ${dy}: ${d}`);
  }
  assert.ok(at(f, 1300, 1100 + 200) < at(f, 1300, 1100 + 600));
  // The raster reaches `pad` km beyond the chart.
  assert.equal(f.x0, -400);
  assert.ok(f.cols * f.texel >= c.width + 800);
});

test("closing counts a strait as land and leaves the open coast where it is", () => {
  // Two blocks of land with 300 km of water between them, and open sea to the south.
  const c = chart(70, 50, (x, y) => y < 900 && (x < 1000 || x > 1300));
  const land = distanceField(c.grid, (i) => c.owner[i] >= 0, c.width, c.height, 1200);
  assert.ok(at(land, 1150, 400) > 100, "the strait is water");
  const closed = closing(land, CLOSE_KM);
  assert.equal(at(closed, 1150, 400), 0, "a strait narrower than twice CLOSE_KM counts as inside the land");
  // The south coast has not moved: 250 km off it is still about 250 km off.
  const off = at(closed, 500, 900 + 250);
  assert.ok(off > 170 && off < 330, String(off));
  assert.ok(Math.abs(off - at(land, 500, 900 + 250)) < 1e-6);
});

test("closing leaves a sea too wide to be a strait open", () => {
  const c = chart(110, 40, (x) => x < 1000 || x > 1000 + 2 * CLOSE_KM + 600);
  const closed = closing(distanceField(c.grid, (i) => c.owner[i] >= 0, c.width, c.height, 800), CLOSE_KM);
  assert.ok(at(closed, 1000 + CLOSE_KM + 300, 700) > 200);
});

test("the sea between a country's two halves is inside it, though it opens on the ocean", () => {
  // Two blocks of land 700 km apart, the sea between them open to the north and the south (Malaysia's two halves).
  const c = chart(90, 60, (x, y) => y > 600 && y < 1500 && (x < 1200 || x > 1900));
  const land = distanceField(c.grid, (i) => c.owner[i] >= 0, c.width, c.height, 1200);
  assert.ok(at(land, 1550, 1000) > 250, "the middle of that sea is far from either shore");
  const closed = closing(land, CLOSE_KM);
  assert.equal(at(closed, 1550, 1000), 0, "between the two shores: inside");
  assert.equal(at(closed, 1550, 700), 0, "up to the line between the two northern capes");
  // North of both blocks there is no shore on the other side: open sea, as far from land as before.
  assert.ok(at(closed, 1550, 200) > 300, String(at(closed, 1550, 200)));
  assert.ok(Math.abs(at(closed, 600, 250) - at(land, 600, 250)) < 1e-6, "an open coast has not moved");
  // A lake: water with land all round is inside whatever its size, up to the span.
  const lake = chart(60, 60, (x, y) => Math.hypot(x - 1300, y - 1100) > 200);
  const field = distanceField(lake.grid, (i) => lake.owner[i] >= 0, lake.width, lake.height, 400);
  assert.ok(at(field, 1300, 1100) > 100);
  assert.equal(at(closing(field, CLOSE_KM), 1300, 1100), 0);
});

test("the hexes fade out before the edge of what the chart knows", () => {
  // Land in the middle with about 200 km of sea on every side, as around an edition's own map.
  const c = chart(40, 40, (x, y) => x > 200 && x < 39 * W - 200 && y > 200 && y < 39 * H - 200);
  const f = fogFields(c.grid, c.owner, c.width, c.height);
  // The range is set from that margin: wider than nothing, short of the edge, never more than SIGHT_MAX_KM.
  assert.ok(f.sight[1] > 80 && f.sight[1] <= 200 - EDGE_KM / 2 + 40, String(f.sight));
  assert.ok(f.sight[0] < f.sight[1] && f.sight[1] <= SIGHT_MAX_KM);
  const strength = (x, y) => hexStrength(f, texelOf(f.land, x, y));
  assert.equal(strength(c.width / 2, c.height / 2), 1, "on the land");
  assert.equal(strength(c.width / 2, c.height + 60), 0, "beyond the chart");
  assert.equal(strength(-60, c.height / 2), 0);
  assert.ok(strength(c.width / 2, c.height - 20) < 0.2, "at the chart's edge the hexes have faded out");
  // A chart with sea to spare around its land stops at SIGHT_MAX_KM all the same.
  const wide = chart(80, 80, (x, y) => Math.hypot(x - 1700, y - 1480) < 300);
  assert.equal(fogFields(wide.grid, wide.owner, wide.width, wide.height).sight[1], SIGHT_MAX_KM);
});

test("hexes a joined chart has from no edition do not show", () => {
  const c = chart(40, 40, (x, y) => x > 700 && y > 300 && y < 1100);
  const known = (i) => c.grid.cx(i) > 500; // the left of the chart is in no edition's map
  const f = fogFields(c.grid, c.owner, c.width, c.height, known);
  const strength = (x, y) => hexStrength(f, texelOf(f.land, x, y));
  assert.equal(strength(250, 700), 0, "where the chart knows nothing");
  assert.equal(strength(1200, 700), 1, "on the land");
  // The margin on that side is the 200 km between the land and the unknown part.
  assert.ok(f.sight[1] <= 200, String(f.sight));
});

test("the outlines of the lands around fade out further off than the hexes", () => {
  assert.equal(nearStrength(0), 1);
  assert.equal(nearStrength(NEAR_KM[0]), 1);
  assert.equal(nearStrength(NEAR_KM[1]), 0);
  assert.ok(nearStrength(1000) > nearStrength(1500));
  assert.ok(NEAR_KM[1] > SIGHT_MAX_KM);
});
