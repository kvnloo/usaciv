import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  START, END, GRID_COST, GRID_MW, prepareCampaign, newCampaign, endTurn, forecast,
  dispatchGrid, migrate, encodeSave, decodeSave,
} from "../web/js/game/rules.js";

const data = JSON.parse(readFileSync(new URL("../web/data/campaign.json", import.meta.url)));
const model = prepareCampaign(data);
const policy = { tax: 16, prepare: false, grid: "" };
const seed = 44021;

test("turn structure and periodic ticks: one year per resolve and terminal 2050 guard", () => {
  let state = newCampaign(model, seed);
  assert.equal(state.year, START);
  assert.equal(state.last, null);
  const seen = new Set();
  for (let year = START; year < END; year++) {
    seen.add(forecast(model, state).historicalYear);
    const prev = state;
    state = endTurn(model, state);
    assert.equal(prev.year, year, "resolution does not mutate prior state");
    assert.equal(state.last.year, year);
    assert.equal(state.year, year + 1);
    assert.equal(state.turns.length, year + 1 - START);
  }
  assert.equal(seen.size, END - START);
  assert.equal(forecast(model, state), null);
  assert.equal(endTurn(model, state), state);
});

test("BEA GDP taxes: more revenue now, less growth next year; treasury reconciles", () => {
  const state = newCampaign(model, seed);
  const low = endTurn(model, state, { ...policy, tax: 9 });
  const high = endTurn(model, state, { ...policy, tax: 25 });
  assert.equal(model.baseGDP, state.economy.reduce((a, b) => a + b));
  assert.equal(high.last.output, low.last.output);
  assert.equal(high.last.revenue, high.last.output * .25);
  assert.ok(high.last.revenue > low.last.revenue);
  assert.ok(high.economy[0] < low.economy[0]);
  const { revenue, services, relief, investment } = high.last;
  assert.equal(high.treasury, state.treasury + revenue - services - investment - relief);
  assert.throws(() => endTurn(model, { ...state, treasury: 0 }, { ...policy, grid: "CA" }), /not enough/i);
  assert.doesNotThrow(() => endTurn(model, { ...state, treasury: -1 }, policy));
});

test("power grid: only adjacent surplus is dispatched, and orders relieve brownouts and increase output", () => {
  const synthetic = {
    regions: {
      AA: { indexes: [0], supply: 0, neighbors: ["BB"] },
      BB: { indexes: [1], supply: 100, neighbors: ["AA"] },
      CC: { indexes: [2], supply: 0, neighbors: [] },
    },
  };
  const flow = dispatchGrid(synthetic, [10000, 10000, 10000], [1, 1, 1], {});
  assert.equal(flow.AA.demand, 27);
  assert.equal(flow.AA.imports, 27);
  assert.equal(flow.AA.served, 1);
  assert.equal(flow.CC.served, 0);
  const state = newCampaign(model, seed);
  const base = endTurn(model, state, policy);
  const expanded = endTurn(model, state, { ...policy, grid: "CA" });
  assert.ok(expanded.last.grid.CA.served > base.last.grid.CA.served);
  assert.ok(expanded.last.output > base.last.output);
  assert.equal(expanded.last.investment, GRID_COST);
  assert.equal(expanded.grid.CA, GRID_MW);
  assert.equal(expanded.policy.grid, "");
  assert.equal(endTurn(model, expanded).grid.CA, GRID_MW);
});

test("crisis countdown: forecast matches exact historical counts, named areas and costs; readiness mitigates", () => {
  const state = newCampaign(model, seed);
  const next = forecast(model, state);
  assert.equal(next.turnsUntil, 1);
  assert.deepEqual(next.fema, data.history[next.historicalYear].fema);
  assert.deepEqual(next.noaa, data.history[next.historicalYear].noaa);
  const base = endTurn(model, state, policy);
  const ready = endTurn(model, state, { ...policy, prepare: true });
  const count = new Map();
  for (const e of next.fema) {
    for (const id of e.statewide ? model.regions[e.state].indexes.map(i => model.counties[i].id) : e.counties) {
      count.set(id, (count.get(id) ?? 0) + 1);
    }
  }
  assert.ok(count.size > 0);
  assert.equal(base.last.noaa, next.noaa.length);
  assert.equal(base.last.fema, next.fema.length);
  model.counties.forEach((c, i) => assert.equal(base.last.exposures[i], count.get(c.id) ?? 0));
  assert.equal(base.last.relief, next.noaa.reduce((a, e) => a + e.cost_usd, 0) / 1e9 * .20);
  assert.equal(ready.last.relief, base.last.relief / 2);
  assert.ok(ready.last.output > base.last.output);
  assert.equal(ready.policy.prepare, false);
});

test("PEP migration: internal movers conserve population and richer job markets win arrivals", () => {
  const inputs = {
    counties: [{ jobs: .3, income: 50000 }, { jobs: .6, income: 100000 }],
    regions: {
      A: { indexes: [0], domestic: -10, international: 5 },
      B: { indexes: [1], domestic: 0, international: 15 },
    },
  };
  const result = migrate(inputs, [1000, 1000], { A: { served: 1 }, B: { served: 1 } }, [0, 0]);
  assert.equal(result.domestic, 10);
  assert.equal(result.newcomers, 20);
  assert.ok(result.pop[0] < 1000);
  assert.ok(result.pop[1] > 1020);
  assert.ok(Math.abs(result.pop[0] + result.pop[1] - 2020) < 1e-8);
});

test("versioned save replays deterministically including draft; invalid inputs are rejected", () => {
  let state = endTurn(model, newCampaign(model, seed), { ...policy, grid: "CA" });
  state = { ...state, policy: { tax: 13, grid: "", prepare: true } };
  const encoded = encodeSave(model, state);
  assert.deepEqual(decodeSave(model, encoded), state);
  const plain = JSON.parse(encoded);
  for (const mutation of [
    { version: 2 }, { dataset: "different-world" }, { seed: -1 }, { orders: [null] },
    { draft: { ...policy, grid: "__proto__" } }, { draft: { ...policy, tax: 100 } },
    { orders: Array(25).fill(policy) },
  ]) assert.throws(() => decodeSave(model, JSON.stringify({ ...plain, ...mutation })));
});
