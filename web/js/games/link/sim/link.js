// Rail Link: connect five real metros with the cheapest rail network you can find. Pure (no DOM): the browser and the
// Worker build the same puzzle and the same costs, and score the same network.
//
// Costs are Mainline's (mainline/sim/costs.js): each link between neighbouring hexes costs credits by relief, land
// cover and river crossings, and real rail (infrastructure.json) is an upgrade at about half price. A network is a set
// of links; it counts once each link however many routes share it, so junctions in the right places save money (a
// Steiner tree problem). Par is a good network found by the game itself: from each metro in turn, keep joining the
// nearest unjoined metro by its cheapest path to the network so far, and keep the cheapest result. Score =
// 1000 × (par ÷ your cost)³, so matching par scores 1000, 10% over par 751, and a better network more than 1000.
//
// Rules v2 (practice, races, and dailies from V2_FROM on; earlier days keep v1 so their boards stay fair): a budget
// and a choice. TERMINALS_V2 metros; the first is the hub (your railway's home). You have BUDGET_SHARE of what it
// would cost to join them all; join the metros worth the most people to the hub's network without going over. Score =
// 1000 × the people in the metros joined to the hub (the hub itself not counted) ÷ par's. Par v2 is the best of three
// greedy plans from the hub (most people per credit, cheapest next, biggest that still fits).
import { makeRng } from "../../shared/rng.js";
import { riverCrossings, realRail, costTable, USD_PER_CREDIT } from "../../mainline/sim/costs.js";

export const TERMINALS = 5;
export const MIN_POP = 250000;
export const NEAR_KM = [200, 700]; // the other metros' distance from the first one
export const MIN_APART_KM = 170; // between any two metros
export const MAX_EDGES = 3000;
export const MAX_SCORE = 2000; // a bound for race progress; real scores stay well under it
export const V2_FROM = "2026-11-30";
export const TERMINALS_V2 = 8;
export const NEAR_KM_V2 = [150, 750];
export const BUDGET_SHARE = 0.55;
/** The rules version for a seed: 1 for dailies before V2_FROM, else 2. */
export const versionOf = (seed) => { const m = /^link:(\d{4}-\d{2}-\d{2})$/.exec(seed); return m && m[1] < V2_FROM ? 1 : 2; };
export { USD_PER_CREDIT };

/** The cost model over the whole map: {hexmap, table (Float32Array, cell × 6 + direction → credits or Infinity)}. */
export function linkEnv({ world, infrastructure }, hexmap) {
  const env = { world, hexmap, rivers: riverCrossings(world, hexmap), rail: realRail(infrastructure, hexmap), inRegion: (i) => i >= 0 && i < hexmap.grid.size };
  return { hexmap, table: costTable(env) };
}

/** Metros a puzzle can use: at least MIN_POP people, on a land hex you can build from. Sorted by id. */
export function linkPool(cities, L) {
  const g = L.hexmap.grid;
  const buildable = (cell) => { for (let d = 0; d < 6; d++) if (L.table[cell * 6 + d] < Infinity) return true; return false; };
  return cities.filter((c) => c.metro && c.population >= MIN_POP && c.cell >= 0 && c.cell < g.size && buildable(c.cell))
    .map((c) => ({ id: c.id, name: c.name, cell: c.cell, pop: Math.round(c.population) }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * The puzzle for a seed: {v, ids: [cityId…], cells: [cell…]}; v2 adds pops: [people…] and budget (credits). The first
 * metro is the hub in v2.
 */
export function linkPuzzle(pool, L, seed) {
  const v = versionOf(seed);
  const n = v === 2 ? TERMINALS_V2 : TERMINALS, near0 = v === 2 ? NEAR_KM_V2 : NEAR_KM;
  const rng = makeRng(seed);
  const km = (a, b) => L.hexmap.km(a.cell, b.cell);
  for (let tries = 0; tries < 200; tries++) {
    const first = pool[Math.floor(rng.next() * pool.length)];
    const near = pool.filter((c) => c !== first && km(c, first) >= near0[0] && km(c, first) <= near0[1]);
    const chosen = [first];
    while (near.length && chosen.length < n) {
      const c = near.splice(Math.floor(rng.next() * near.length), 1)[0];
      if (chosen.every((o) => km(o, c) >= MIN_APART_KM)) chosen.push(c);
    }
    if (chosen.length < n) continue;
    // every metro must be reachable from the first (islands, peninsulas behind open water)
    const reach = dijkstra(L, [first.cell]);
    if (!chosen.every((c) => reach.dist[c.cell] < Infinity)) continue;
    const puzzle = { v, ids: chosen.map((c) => c.id), cells: chosen.map((c) => c.cell) };
    if (v === 2) {
      puzzle.pops = chosen.map((c) => c.pop || 0);
      puzzle.budget = round1(BUDGET_SHARE * greedyTree(L, puzzle.cells[0], puzzle.cells.slice(1), Infinity, () => 0).cost);
    }
    return puzzle;
  }
  throw new Error("linkPuzzle: no puzzle found");
}

/**
 * Grow a tree from `hub`, adding the target cells one by one by their cheapest path to the tree so far, choosing by
 * `rank(cell, pathCost)` (highest first; ties to the lower cell) among those that fit the budget left.
 * → {cost, edges, joined: [cells]}
 */
function greedyTree(L, hub, targets, budget, rank) {
  const tree = new Set([hub]), edges = [], joined = [];
  let cost = 0;
  const left = new Set(targets);
  while (left.size) {
    const { dist, prev } = dijkstra(L, [...tree]);
    let pick = -1, best = -Infinity;
    for (const c of [...left].sort((a, b) => a - b)) {
      if (!(dist[c] < Infinity) || cost + dist[c] > budget + 1e-9) continue;
      const r = rank(c, dist[c]);
      if (r > best) { best = r; pick = c; }
    }
    if (pick < 0) break;
    const p = pathTo(prev, pick);
    for (let i = 1; i < p.length; i++) { if (!tree.has(p[i]) || !tree.has(p[i - 1])) { edges.push([p[i - 1], p[i]]); cost += edgeCost(L, p[i - 1], p[i]); } tree.add(p[i]); }
    left.delete(pick);
    joined.push(pick);
  }
  return { cost: round1(cost), edges, joined };
}

/** The metros (cells) in the hub's piece of a network. */
export function joinedToHub(puzzle, edges) {
  const adj = new Map();
  for (const [a, b] of edges) { (adj.get(a) || adj.set(a, []).get(a)).push(b); (adj.get(b) || adj.set(b, []).get(b)).push(a); }
  const seen = new Set([puzzle.cells[0]]), stack = [puzzle.cells[0]];
  while (stack.length) { const c = stack.pop(); for (const n of adj.get(c) || []) if (!seen.has(n)) { seen.add(n); stack.push(n); } }
  return puzzle.cells.slice(1).filter((c) => seen.has(c));
}
const peopleOf = (puzzle, cells) => cells.reduce((s, c) => s + puzzle.pops[puzzle.cells.indexOf(c)], 0);

/** Par v2: {people, cost, edges, joined: [cells]} — the best of three greedy plans within the budget. */
export function parBudget(L, puzzle) {
  const hub = puzzle.cells[0], rest = puzzle.cells.slice(1);
  const pop = (c) => puzzle.pops[puzzle.cells.indexOf(c)];
  const plans = [
    greedyTree(L, hub, rest, puzzle.budget, (c, d) => pop(c) / Math.max(0.1, d)),
    greedyTree(L, hub, rest, puzzle.budget, (c, d) => -d),
    greedyTree(L, hub, rest, puzzle.budget, (c) => pop(c)),
  ];
  let best = null;
  for (const p of plans) {
    const people = peopleOf(puzzle, p.joined);
    if (!best || people > best.people || (people === best.people && p.cost < best.cost)) best = { ...p, people };
  }
  return best;
}
export const dailySeed = (key) => `link:${key}`;
export const practiceSeed = (seed) => `link-practice:${seed}`;

const edgeKey = (a, b) => (a < b ? a * 65536 + b : b * 65536 + a);
const round1 = (x) => Math.round(x * 10) / 10;

/** The cost of the link a–b (neighbours), or Infinity. */
export function edgeCost(L, a, b) {
  const g = L.hexmap.grid;
  for (let d = 0; d < 6; d++) if (g.neighbour(a, d) === b) return L.table[a * 6 + d];
  return Infinity;
}

/**
 * Cheapest paths from `sources` (cost 0 each). Links in `free` (a Set of edge keys) cost nothing. Stops early once
 * `target` is settled. → {dist: Float64Array, prev: Int32Array}
 */
export function dijkstra(L, sources, { free = null, target = -1 } = {}) {
  const g = L.hexmap.grid, n = g.size;
  const dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
  const heap = [];
  const push = (c, d) => {
    heap.push([d, c]);
    let i = heap.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
      }
    }
    return top;
  };
  for (const s of sources) { dist[s] = 0; push(s, 0); }
  while (heap.length) {
    const [d, c] = pop();
    if (d > dist[c]) continue;
    if (c === target) break;
    for (let k = 0; k < 6; k++) {
      const j = g.neighbour(c, k);
      if (j < 0) continue;
      const w = free?.has(edgeKey(c, j)) ? 0 : L.table[c * 6 + k];
      if (!(w < Infinity)) continue;
      const nd = d + w;
      if (nd < dist[j]) { dist[j] = nd; prev[j] = c; push(j, nd); }
    }
  }
  return { dist, prev };
}

/** The cell path ending at `to` (from its source), from dijkstra's prev array. */
export function pathTo(prev, to) {
  const out = [to];
  while (prev[out[out.length - 1]] >= 0) out.push(prev[out[out.length - 1]]);
  return out.reverse();
}

/** Par: {cost, edges: [[a, b]…]} (see the header). */
export function parNetwork(L, cells) {
  let best = null;
  for (const root of cells) {
    const tree = new Set([root]);
    const edges = [];
    let cost = 0;
    const left = new Set(cells.filter((c) => c !== root));
    while (left.size) {
      const { dist, prev } = dijkstra(L, [...tree]);
      let pick = -1;
      for (const c of left) if (pick < 0 || dist[c] < dist[pick] || (dist[c] === dist[pick] && c < pick)) pick = c;
      const p = pathTo(prev, pick);
      for (let i = 1; i < p.length; i++) { edges.push([p[i - 1], p[i]]); cost += edgeCost(L, p[i - 1], p[i]); tree.add(p[i]); }
      left.delete(pick);
    }
    cost = round1(cost);
    if (!best || cost < best.cost) best = { cost, edges };
  }
  return best;
}

/** Normalised, de-duplicated links → {edges: [[a, b]…], cost} or {error}. */
export function networkCost(L, edges) {
  if (!Array.isArray(edges) || edges.length > MAX_EDGES) return { error: `edges must be a list of at most ${MAX_EDGES} links` };
  const seen = new Set(), out = [];
  let cost = 0;
  for (const e of edges) {
    if (!Array.isArray(e) || e.length !== 2 || !Number.isInteger(e[0]) || !Number.isInteger(e[1])) return { error: "each link is [cell, cell]" };
    const k = edgeKey(e[0], e[1]);
    if (seen.has(k)) continue;
    const c = e[0] >= 0 && e[1] >= 0 && e[0] < L.hexmap.grid.size && e[1] < L.hexmap.grid.size ? edgeCost(L, e[0], e[1]) : Infinity;
    if (!(c < Infinity)) return { error: "a link joins cells that are not buildable neighbours" };
    seen.add(k);
    out.push(e[0] < e[1] ? [e[0], e[1]] : [e[1], e[0]]);
    cost += c;
  }
  return { edges: out, cost: round1(cost) };
}

/** How many of the puzzle's metros sit in the same network piece as the best-connected one (1–TERMINALS). */
export function connectedCount(cells, edges) {
  const parent = new Map();
  const find = (x) => { while (parent.has(x) && parent.get(x) !== x) x = parent.get(x); return x; };
  for (const [a, b] of edges) {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const groups = new Map();
  for (const c of cells) { const r = find(c); groups.set(r, (groups.get(r) || 0) + 1); }
  return Math.max(...groups.values());
}

/** 1000 × (par ÷ cost)³: plain multiplication, so every engine rounds it the same. */
export function scoreFor(par, cost) { const r = par / cost; return Math.round(1000 * r * r * r); }

/**
 * Score a finished network: {score, cost, par} or {error} (v1: it must join all the metros). v2: within the budget;
 * {score, cost, people, par (par's people), joined (metros joined to the hub)}.
 */
export function scoreNetwork(L, puzzle, edges, par = puzzle.v === 2 ? parBudget(L, puzzle) : parNetwork(L, puzzle.cells)) {
  const n = networkCost(L, edges);
  if (n.error) return n;
  if (puzzle.v === 2) {
    if (n.cost > puzzle.budget + 1e-9) return { error: `the network costs ${n.cost} cr, over the ${puzzle.budget} cr budget` };
    const joined = joinedToHub(puzzle, n.edges);
    if (!joined.length) return { error: "join at least one metro to the hub" };
    const people = peopleOf(puzzle, joined);
    return { score: Math.min(MAX_SCORE, Math.round((1000 * people) / par.people)), cost: n.cost, people, par: par.people, joined: joined.length };
  }
  if (connectedCount(puzzle.cells, n.edges) < puzzle.cells.length) return { error: "the network must join all five metros" };
  return { score: scoreFor(par.cost, n.cost), cost: n.cost, par: par.cost };
}

/** "$6.4B" for credits. */
export const dollars = (cr) => { const usd = cr * USD_PER_CREDIT; return usd >= 1e9 ? `$${(usd / 1e9).toFixed(1)}B` : `$${Math.round(usd / 1e6)}M`; };
