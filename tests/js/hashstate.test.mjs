// The URL hash router (web/js/app/api.js createHashState): a #play= link survives a hash write that happens before
// the games host registers its key. node --test.
import { test } from "node:test";
import assert from "node:assert/strict";

const loc = { hash: "", pathname: "/", search: "" };
const setUrl = (url) => { loc.hash = url.includes("#") ? url.slice(url.indexOf("#")) : ""; };
globalThis.location = loc;
globalThis.history = { pushState: (s, t, url) => setUrl(url), replaceState: (s, t, url) => setUrl(url) };
globalThis.window = { addEventListener() {} };
const { createHashState } = await import("../../web/js/app/api.js");

test("a key from the link is kept until its owner registers, then the owner reads it", async () => {
  loc.hash = "#play=settle";
  const core = { lens: null, city: null, state: null, at: null };
  const hs = createHashState({ read: () => core, apply() {} });
  core.at = [100, 200, 1];
  hs.flush(); // the first camera fit writes the hash before the games host exists
  assert.match(loc.hash, /play=settle/);
  let got = null, mode = null;
  hs.register("play", { get: () => mode, set: (v) => { got = v; mode = v; } });
  await new Promise((r) => queueMicrotask(r));
  assert.equal(got, "settle");
  mode = null; // the player leaves the game: the key goes
  hs.flush();
  assert.doesNotMatch(loc.hash, /play=/);
});
