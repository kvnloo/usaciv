import test from "node:test";
import assert from "node:assert/strict";
import { GAMES, gameById } from "../../web/js/games/registry.js";
import { playLink, playSite } from "../../web/js/games/shared/links.js";

test("the Play catalog resolves all 14 mode entry points", async () => {
  const ids = "whichMetro pinpoint duel trip lens rank shapes guess link settle districts mystery mainline founders".split(" ");
  assert.deepEqual(GAMES.map((g) => g.id).sort(), ids.sort());
  for (const id of ids) {
    const mod = await gameById(id).load();
    assert.equal(typeof mod.start, "function", id);
  }
  assert.equal(gameById("explore"), null);
});

test("game links and image credits stay on the current static subpath", (t) => {
  const old = globalThis.location;
  t.after(() => old === undefined ? delete globalThis.location : globalThis.location = old);
  globalThis.location = new URL("https://example.test/america/usaciv/#play=founders");
  assert.equal(playLink("districts~p-42"), "https://example.test/america/usaciv/#play=districts~p-42");
  assert.equal(playSite(), "example.test/america/usaciv");
});
