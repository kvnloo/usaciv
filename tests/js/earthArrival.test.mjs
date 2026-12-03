// Tests for crossing from one edition's page to another's on Earth (docs/EARTH.md, "The pointer"): the page that
// opens reads the view it was handed (`px`) once and drops it from its address in the same history entry, so one Back
// returns to the page the click came from; and the editions' names, the marks to find a country by far out, stay
// readable however small the country is on screen.
//
// tests/test_earth.py runs this file as part of the usual test command. To run it alone:
//   node --test tests/js/earthArrival.test.mjs
import test from "node:test";
import assert from "node:assert/strict";

import { createHashState } from "../../web/js/app/api.js";
import { NAME_UNTIL_PX, nameStyle } from "../../web/js/earth/render.js";

// A browser tab's address and history, as much of them as createHashState() uses.
function fakeTab(href) {
  const entries = [href];
  let at = 0;
  globalThis.location = {
    get href() { return entries[at]; },
    get pathname() { return new URL(entries[at]).pathname; },
    get search() { return new URL(entries[at]).search; },
    get hash() { return new URL(entries[at]).hash; },
  };
  globalThis.history = {
    pushState(_state, _title, url) {
      entries.splice(at + 1, Infinity, new URL(url, entries[at]).href);
      at++;
    },
    replaceState(_state, _title, url) { entries[at] = new URL(url, entries[at]).href; },
  };
  globalThis.window = { addEventListener() {} };
  return entries;
}

// What a page arrived on from another edition's page sees: Ontario selected, the view handed over, `px` its zoom.
const ARRIVAL = "https://earthciv.test/?country=ca#state=ON&at=3954,4690,0&px=0.36176";

async function arrive(pxHandler) {
  const entries = fakeTab(ARRIVAL);
  const view = { lens: null, city: null, state: "ON", at: [3954, 4690, 1.37] };
  const hash = createHashState({ read: () => view, apply() {} });
  hash.register("px", pxHandler);
  await new Promise((done) => setTimeout(done, 0)); // the key's set() runs in a microtask
  hash.applyCurrent(true);
  hash.flush(); // the page writes its own address: the same selection, the view in its own zoom, no px
  return { entries, view, hash };
}

test("a view handed over is dropped from the address in the same history entry", async () => {
  const { entries, view, hash } = await arrive({ get: () => null, set() {}, transient: true });
  assert.equal(entries.length, 1, "no entry of its own for the address the page arrived on");
  assert.equal(new URL(entries[0]).hash, "#state=ON&at=3954,4690,1.37");
  // What the visitor does next is still an entry Back can undo.
  view.state = "QC";
  hash.flush();
  assert.equal(entries.length, 2);
  assert.equal(new URL(entries[1]).hash, "#state=QC&at=3954,4690,1.37");
});

test("a key that is not transient still counts: dropping it is a step of its own", async () => {
  // Why px is registered as transient: as an ordinary key, the page's first write took a Back of its own to undo.
  const { entries } = await arrive({ get: () => null, set() {} });
  assert.equal(entries.length, 2);
});

test("an edition's name stays readable however small the country is on screen", () => {
  const malaysia = { name: "Malaysia", box: [0, 0, 1700, 1300] };
  for (const s of [0.002, 0.016, 0.05]) {
    const { text, px, alpha } = nameStyle(malaysia, s); // 3 px, 27 px and 85 px wide
    assert.equal(text, "MALAYSIA");
    assert.ok(px >= 10, `${px} px at ${s} px/km`);
    assert.equal(alpha, 1);
  }
  // Once the country is wide on screen its name has faded out: its regions' names are readable by then.
  assert.equal(nameStyle(malaysia, (NAME_UNTIL_PX + 170) / 1700).alpha, 0);
  assert.ok(nameStyle(malaysia, 0.3).px <= 30);
});
