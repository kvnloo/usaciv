// Pure annual simulation. All money is in Gold ($1B of modeled economic activity).
export const START = 2026;
export const END = 2050;
export const SAVE_VERSION = 1;
export const GRID_COST = 25;
export const GRID_MW = 10000;
export const PREP_COST = 12;
const billion = 1e9;
const sum = (items) => items.reduce((a, b) => a + b, 0);
const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const firm = {
  nuclear: .90, coal: .80, gas: .78, oil: .65, hydro: .55, wind: .22, solar: .24,
  geothermal: .88, bio: .70, other: .60, battery: 0, pumped_storage: 0,
};

export function prepareCampaign(doc) {
  if (doc.version !== 1 || Object.keys(doc.history).length < END - START) {
    throw new Error("Campaign data is incompatible.");
  }
  const counties = doc.counties.map(([id, state, cell, pop, gdp, income, jobs]) =>
    ({ id, state, cell, pop, gdp: gdp / billion, income, jobs }));
  const regions = Object.fromEntries(Object.entries(doc.states).map(([st, s]) => [st, {
    ...s,
    supply: sum(Object.entries(s.mw).map(([fuel, mw]) => mw * (firm[fuel] ?? firm.other))),
    indexes: [],
  }]));
  const index = new Map();
  counties.forEach((c, i) => { index.set(c.id, i); regions[c.state].indexes.push(i); });
  return { id: doc.id, counties, regions, index, history: doc.history, baseGDP: sum(counties.map(c => c.gdp)) };
}

// simgrammar: turn-structure, periodic-ticks. At 2026 Plan no turns have elapsed.
// The 24th resolution closes 2049 and opens the 2050 final report.
export const defaultPolicy = () => ({ tax: 16, prepare: false, grid: "" });
export function newCampaign(model, seed) {
  return {
    year: START, seed: seed >>> 0, policy: defaultPolicy(), turns: [], treasury: 1000,
    pop: model.counties.map(c => c.pop), economy: model.counties.map(c => c.gdp),
    grid: {}, last: null,
  };
}

// simgrammar: random-disasters, crisis-countdown. Shuffle whole historical years without replacement.
// Both tapes use the same year, preserving counts and FEMA geography rather than inventing locations.
function historicalYears(model, seed) {
  const keys = Object.keys(model.history).sort();
  let n = seed >>> 0;
  for (let i = keys.length - 1; i > 0; i--) {
    n = (Math.imul(n, 1664525) + 1013904223) >>> 0;
    const j = Math.floor(n / 2 ** 32 * (i + 1));
    [keys[i], keys[j]] = [keys[j], keys[i]];
  }
  return keys;
}
export function forecast(model, state) {
  if (state.year === END) return null;
  const historicalYear = historicalYears(model, state.seed)[state.year - START];
  return { historicalYear, turnsUntil: 1, ...model.history[historicalYear] };
}

function checkPolicy(model, policy) {
  if (!policy || !Number.isInteger(policy.tax) || policy.tax < 5 || policy.tax > 30 ||
      typeof policy.prepare !== "boolean" || typeof policy.grid !== "string" ||
      (policy.grid !== "" && !Object.hasOwn(model.regions, policy.grid))) {
    throw new Error("Invalid campaign policy.");
  }
  return { tax: policy.tax, prepare: policy.prepare, grid: policy.grid };
}

export const policyCost = (policy) => (policy.grid ? GRID_COST : 0) + (policy.prepare ? PREP_COST : 0);

// simgrammar: power-grid. Plants feed state pools, with one hop of modeled imports
// along shared land borders. Counties in a pool split supply in proportion to demand.
export function dispatchGrid(model, pop, economy, upgrades) {
  const regions = {};
  for (const [st, r] of Object.entries(model.regions)) {
    const demand = sum(r.indexes.map(i => pop[i] * .0014 + economy[i] * 13));
    const supply = r.supply + (upgrades[st] || 0);
    regions[st] = { demand, supply, imports: 0 };
  }
  for (const [st, r] of Object.entries(model.regions)) {
    const spare = Math.max(0, regions[st].supply - regions[st].demand) * .65;
    if (!spare) continue;
    const needs = (r.neighbors ?? []).map(n => [regions[n], Math.max(0, regions[n].demand - regions[n].supply)]);
    const total = sum(needs.map(([, gap]) => gap));
    if (total) for (const [other, gap] of needs) other.imports += Math.min(spare / total, 1) * gap;
  }
  for (const r of Object.values(regions)) {
    r.imports = Math.min(r.imports, Math.max(0, r.demand - r.supply));
    r.served = r.demand ? Math.min(1, (r.supply + r.imports) / r.demand) : 1;
  }
  return regions;
}

function resolveCrisis(model, warning, prepared) {
  const exposures = model.counties.map(() => 0);
  for (const e of warning.fema) {
    const affected = e.statewide ? model.regions[e.state].indexes : e.counties.map(id => model.index.get(id));
    for (const i of affected) exposures[i]++;
  }
  return {
    exposures,
    yieldLoss: exposures.map(n => Math.min(.25, n * .035) * (prepared ? .50 : 1)),
    relief: sum(warning.noaa.map(e => e.cost_usd)) / billion * (prepared ? .10 : .20),
  };
}

// simgrammar: immigration-attractiveness. PEP domestic outflows create a pool of movers;
// recorded international arrivals add new residents. Jobs and income, grid reliability,
// disaster disruptions and historical inflows determine where those movers settle.
export function migrate(model, pop, grid, losses) {
  const departures = pop.map(() => 0);
  const weights = pop.map(() => 0);
  let newcomers = 0;
  for (const [st, r] of Object.entries(model.regions)) {
    const total = sum(r.indexes.map(i => pop[i]));
    if (!total) continue;
    const leaving = Math.min(total * .03, Math.max(0, -r.domestic));
    newcomers += Math.max(0, r.international);
    const pull = 1 + clamp(r.domestic / total * 50, -.5, .5);
    for (const i of r.indexes) {
      const c = model.counties[i];
      departures[i] = leaving * pop[i] / total;
      weights[i] = pop[i] * (c.jobs / .48) ** 2 * (c.income / 75000) ** 1.5 *
        pull * (.5 + .5 * grid[st].served) * (1 - losses[i]);
    }
  }
  const domestic = sum(departures);
  const weight = sum(weights);
  const next = weight ? pop.map((p, i) => p - departures[i] + (domestic + newcomers) * weights[i] / weight) : pop.slice();
  return { pop: next, domestic: weight ? domestic : 0, newcomers: weight ? newcomers : 0 };
}

// simgrammar: budget-treasury, taxation. Higher taxes raise this year's revenue but
// slow next year's potential output. Brownouts and disaster losses reduce realized GDP.
export const growthRate = (tax) => .045 - tax / 100 * .15;
export function endTurn(model, state, choice = state.policy) {
  if (state.year >= END) return state;
  const policy = checkPolicy(model, choice);
  const investment = policyCost(policy);
  if (investment && investment > state.treasury) throw new Error("Not enough Gold for these orders.");
  const upgrades = { ...state.grid };
  if (policy.grid) upgrades[policy.grid] = (upgrades[policy.grid] || 0) + GRID_MW;

  // Resolve phases in order: grid dispatch and crisis, budget, migration and growth.
  const grid = dispatchGrid(model, state.pop, state.economy, upgrades);
  const warning = forecast(model, state);
  const crisis = resolveCrisis(model, warning, policy.prepare);
  const output = sum(model.counties.map((c, i) =>
    state.economy[i] * (1 - (1 - grid[c.state].served) * .55) * (1 - crisis.yieldLoss[i])));
  const potential = sum(state.economy);
  const revenue = output * policy.tax / 100;
  const services = potential * .125;
  const migration = migrate(model, state.pop, grid, crisis.yieldLoss);
  const economy = state.economy.map((gdp, i) => gdp * (1 + growthRate(policy.tax)) *
    (state.pop[i] ? (migration.pop[i] / state.pop[i]) ** .65 : 1));
  return {
    year: state.year + 1, seed: state.seed, policy: { ...policy, prepare: false, grid: "" },
    turns: [...state.turns, policy],
    treasury: state.treasury + revenue - services - investment - crisis.relief,
    pop: migration.pop, economy, grid: upgrades,
    last: {
      year: state.year, historicalYear: warning.historicalYear, revenue, services, relief: crisis.relief,
      output, potential, investment, grid, noaa: warning.noaa.length, fema: warning.fema.length,
      exposures: crisis.exposures, domestic: migration.domestic, newcomers: migration.newcomers,
      unserved: 1 - sum(Object.values(grid).map(r => r.demand * r.served)) /
        (sum(Object.values(grid).map(r => r.demand)) || 1),
    },
  };
}

// Saves are compact replay logs. Derived numbers are rebuilt, never trusted from an imported file.
export function encodeSave(model, state) {
  return JSON.stringify({
    version: SAVE_VERSION, dataset: model.id, seed: state.seed, orders: state.turns, draft: state.policy,
  });
}
export function decodeSave(model, text) {
  if (typeof text !== "string" || text.length > 16384) throw new Error("Save file is too large.");
  const save = JSON.parse(text);
  if (save?.version !== SAVE_VERSION || save.dataset !== model.id) {
    throw new Error("Save version or campaign dataset does not match.");
  }
  if (!Number.isInteger(save.seed) || save.seed < 0 || save.seed >= 2 ** 32 ||
      !Array.isArray(save.orders) || save.orders.length > END - START) throw new Error("Invalid campaign save.");
  let state = newCampaign(model, save.seed);
  for (const order of save.orders) state = endTurn(model, state, order);
  return { ...state, policy: checkPolicy(model, save.draft) };
}
