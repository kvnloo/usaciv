// Districts: split one real state into 3–5 districts of equal population. Pure (no DOM): the browser and the Worker
// build the same puzzle, the same starting map and par, and score the same plan.
//
// People per hex are Settle's (each county's Census population shared among its hexes by developed land), rounded to
// whole people. The puzzle is a state's largest connected group of hexes (islands are left out). The map starts split
// into K stripes of equal hex count, so the districts with the cities hold far too many people; you move hexes across
// the borders until every district holds about the same number. A move is always legal or refused: a hex joins a
// district it touches, and the district it leaves must stay in one piece, so every plan is K connected districts.
//
// Score = balance (0–700) + shape (0–375):
//   balance = 700 × b × b, b = 1 − (largest gap from the target ÷ target) ÷ 0.3 (at least 0); a 1% gap scores 654
//   shape   = 300 × par's border ÷ your border (capped at 1.25×), where border = neighbouring hex pairs split between
//             two districts; fewer split pairs means rounder districts.
// Par is the game's own plan: from the starting map and seven other stripe maps, keep moving the border hex that helps most
// until nothing helps (first for balance, then for shape), and keep the best of eight.
import { makeRng } from "../../shared/rng.js";
import { peoplePerHex } from "../../settle/sim/settle.js";

export const KS = [5, 4, 3];
export const MIN_HEXES = 38;
export const MAX_HEXES = 200;
export const SHARE_LIMIT = 0.85; // a state qualifies for K districts when its most-peopled hex holds ≤ 0.85 / K of it
export const GAP_ZERO = 0.3; // a 30% gap scores no balance points
export const BALANCE_PTS = 700, SHAPE_PTS = 300, SHAPE_CAP = 1.25;
export const MAX_SCORE = 1100; // a bound for race progress

export const dailySeed = (key) => `districts:${key}`;
export const practiceSeed = (seed) => `districts-practice:${seed}`;

/** {hexmap, cellPop (Int32Array), states: [{abbr, name, cells: Int32Array (sorted), k}]} from world.json + counties. */
export function districtsEnv({ world, counties }, hexmap) {
  const raw = peoplePerHex(world, counties);
  const cellPop = new Int32Array(raw.length);
  for (let i = 0; i < raw.length; i++) cellPop[i] = Math.round(raw[i]);
  const byState = new Map();
  for (let i = 0; i < world.owner.length; i++) {
    const o = world.owner[i];
    if (o >= 0) (byState.get(o) || byState.set(o, []).get(o)).push(i);
  }
  const states = [];
  for (const [o, all] of [...byState.entries()].sort((a, b) => a[0] - b[0])) {
    const inS = new Set(all);
    // the largest connected group
    const seen = new Set();
    let best = [];
    for (const c of all) {
      if (seen.has(c)) continue;
      const comp = [...hexmap.component(c, (n) => inS.has(n))];
      for (const x of comp) seen.add(x);
      if (comp.length > best.length) best = comp;
    }
    if (best.length < MIN_HEXES || best.length > MAX_HEXES) continue;
    let tot = 0, top = 0;
    for (const c of best) { tot += cellPop[c]; if (cellPop[c] > top) top = cellPop[c]; }
    const k = KS.find((kk) => top <= (SHARE_LIMIT / kk) * tot);
    if (!k) continue;
    const st = world.states[o];
    states.push({ abbr: st.abbr, name: st.name, cells: Int32Array.from(best.sort((a, b) => a - b)), k });
  }
  return { hexmap, cellPop, states };
}

export const PAR_GAP_MAX = 0.05; // a state whose par can't get within 5% (hexes too lumpy to balance) is passed over

/**
 * The puzzle for a seed: {abbr, name, k, cells, local, pop, nb: [[local index]], total, target, angles, start, par}.
 * Plans are lists of district numbers (0..K−1), one per hex in `cells` order.
 */
export function districtsPuzzle(E, seed) {
  const rng = makeRng(seed);
  let P = null;
  for (let tries = 0; tries < 12; tries++) {
    const st = E.states[Math.floor(rng.next() * E.states.length)];
    const angles = [rng.next() * Math.PI];
    for (let j = 1; j < 8; j++) angles.push(angles[0] + (j * Math.PI) / 8);
    P = buildPuzzle(E, st, angles);
    P.par = parPlan(E, P);
    if (P.par.gap <= PAR_GAP_MAX) break;
  }
  return P;
}

export function buildPuzzle(E, st, angles) {
  const cells = st.cells, n = cells.length;
  const local = new Map();
  cells.forEach((c, i) => local.set(c, i));
  const nb = [];
  for (let i = 0; i < n; i++) nb.push(E.hexmap.neighbours(cells[i]).map((c) => local.get(c)).filter((j) => j !== undefined));
  const pop = new Int32Array(n);
  let total = 0;
  for (let i = 0; i < n; i++) { pop[i] = E.cellPop[cells[i]]; total += pop[i]; }
  const P = { abbr: st.abbr, name: st.name, k: st.k, cells, local, pop, nb, total, target: total / st.k, angles };
  P.start = stripes(E, P, angles[0]);
  return P;
}

/** K stripes of equal hex count across the state at `angle`, each repaired to one piece. → Int8Array plan */
export function stripes(E, P, angle) {
  const n = P.cells.length, g = E.hexmap.grid;
  const ca = Math.cos(angle), sa = Math.sin(angle);
  const order = [...Array(n).keys()].map((i) => [g.cx(P.cells[i]) * ca + g.cy(P.cells[i]) * sa, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const plan = new Int8Array(n);
  order.forEach(([, i], r) => { plan[i] = Math.min(P.k - 1, Math.floor((r * P.k) / n)); });
  repair(P, plan);
  return plan;
}

/** Make every district one piece: hexes cut off from their district's largest piece join a neighbouring district. */
function repair(P, plan) {
  const n = P.cells.length;
  for (let pass = 0; pass < 50; pass++) {
    let changed = false;
    for (let d = 0; d < P.k; d++) {
      const comps = pieces(P, plan, d);
      if (comps.length <= 1) continue;
      comps.sort((a, b) => b.length - a.length || a[0] - b[0]);
      for (const comp of comps.slice(1)) for (const i of comp) {
        const to = P.nb[i].map((j) => plan[j]).filter((x) => x !== d).sort((a, b) => a - b)[0];
        if (to !== undefined) { plan[i] = to; changed = true; }
      }
    }
    // an empty district takes a hex from the largest
    for (let d = 0; d < P.k; d++) if (!plan.includes(d)) {
      for (let i = 0; i < n; i++) if (P.nb[i].some((j) => plan[j] !== plan[i]) && canLeave(P, plan, i)) { plan[i] = d; changed = true; break; }
    }
    if (!changed) return;
  }
}

/** The connected pieces of district d (lists of local indices). */
function pieces(P, plan, d) {
  const seen = new Uint8Array(P.cells.length), out = [];
  for (let i = 0; i < P.cells.length; i++) {
    if (plan[i] !== d || seen[i]) continue;
    const comp = [i], stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const c = stack.pop();
      for (const j of P.nb[c]) if (plan[j] === d && !seen[j]) { seen[j] = 1; comp.push(j); stack.push(j); }
    }
    out.push(comp);
  }
  return out;
}

/** Can hex i leave its district without splitting it (and without emptying it)? */
export function canLeave(P, plan, i) {
  const d = plan[i];
  const same = P.nb[i].filter((j) => plan[j] === d);
  if (!same.length) return false; // the district's last hex
  if (same.length === 1) return true;
  // flood from one same-district neighbour, never through i; all the others must be reached
  const seen = new Uint8Array(P.cells.length);
  seen[i] = 1; seen[same[0]] = 1;
  const stack = [same[0]];
  let left = same.length - 1;
  const want = new Set(same.slice(1));
  while (stack.length && left) {
    const c = stack.pop();
    for (const j of P.nb[c]) if (plan[j] === d && !seen[j]) { seen[j] = 1; if (want.has(j)) left--; stack.push(j); }
  }
  return left === 0;
}

/** Why hex i can't join district d, or null. */
export function moveProblem(P, plan, i, d) {
  if (!Number.isInteger(i) || i < 0 || i >= P.cells.length || !Number.isInteger(d) || d < 0 || d >= P.k) return "not a hex of this state";
  if (plan[i] === d) return "already in that district";
  if (!P.nb[i].some((j) => plan[j] === d)) return "a hex can only join a district it touches";
  if (!canLeave(P, plan, i)) return "that would split its district in two";
  return null;
}

/** {pops, gap (largest |pop − target| ÷ target), cut (split neighbour pairs)} */
export function measure(P, plan) {
  const pops = new Array(P.k).fill(0);
  let cut = 0;
  for (let i = 0; i < P.cells.length; i++) {
    pops[plan[i]] += P.pop[i];
    for (const j of P.nb[i]) if (j > i && plan[j] !== plan[i]) cut++;
  }
  let worst = 0;
  for (const p of pops) worst = Math.max(worst, Math.abs(p - P.target));
  return { pops, gap: worst / P.target, cut };
}

export const balancePoints = (gap) => { const b = Math.max(0, 1 - gap / GAP_ZERO); return BALANCE_PTS * b * b; };
export const shapePoints = (cut, parCut) => SHAPE_PTS * Math.min(SHAPE_CAP, parCut / Math.max(1, cut));

/** Every hex in a district 0..K−1, each district one non-empty piece? → error text or null */
export function planProblem(P, plan) {
  if (!Array.isArray(plan) && !(plan instanceof Int8Array)) return "plan must be a list of districts";
  if (plan.length !== P.cells.length) return `plan must give a district for each of the ${P.cells.length} hexes`;
  for (const d of plan) if (!Number.isInteger(d) || d < 0 || d >= P.k) return `districts are numbered 0–${P.k - 1}`;
  const p = Int8Array.from(plan);
  for (let d = 0; d < P.k; d++) {
    const n = pieces(P, p, d).length;
    if (n === 0) return `district ${d + 1} is empty`;
    if (n > 1) return `district ${d + 1} is in ${n} pieces`;
  }
  return null;
}

/** Hill-climb a plan: keep making the best single-hex move until none helps. Objective: balance and shape. */
function climb(P, plan, cut0, maxMoves = 4000) { // cut0 = 0: balance only
  const k = P.k, T = P.target, n = P.cells.length;
  const m = measure(P, plan);
  const pops = m.pops;
  let cut = m.cut;
  // a smooth stand-in for the score while searching: squared gaps (so every district counts, not only the worst)
  const fit = (ps, c) => {
    let sq = 0, worst = 0;
    for (const p of ps) { const r = (p - T) / T; sq += r * r; worst = Math.max(worst, Math.abs(r)); }
    return balancePoints(worst) - 2000 * sq + (cut0 ? (SHAPE_PTS * cut0) / Math.max(1, c) : 0);
  };
  let cur = fit(pops, cut);
  for (let moves = 0; moves < maxMoves; moves++) {
    let best = null, bestF = cur + 1e-9;
    for (let i = 0; i < n; i++) {
      const a = plan[i];
      let tried = 0;
      for (const j of P.nb[i]) {
        const b = plan[j];
        if (b === a || (tried & (1 << b))) continue;
        tried |= 1 << b;
        let inA = 0, inB = 0;
        for (const q of P.nb[i]) { if (plan[q] === a) inA++; else if (plan[q] === b) inB++; }
        pops[a] -= P.pop[i]; pops[b] += P.pop[i];
        const f = fit(pops, cut + inA - inB);
        pops[a] += P.pop[i]; pops[b] -= P.pop[i];
        if (f > bestF && canLeave(P, plan, i)) { bestF = f; best = [i, b, inA - inB]; }
      }
    }
    if (!best) break;
    const [i, b, dc] = best;
    pops[plan[i]] -= P.pop[i]; pops[b] += P.pop[i];
    plan[i] = b; cut += dc; cur = bestF;
  }
  return plan;
}

/** Par: {plan: Int8Array, gap, cut, pops, score} */
export function parPlan(E, P) {
  let best = null;
  for (const a of P.angles) {
    // balance first, then trade a little balance for rounder districts
    const plan = climb(P, a === P.angles[0] ? Int8Array.from(P.start) : stripes(E, P, a), 0);
    climb(P, plan, measure(P, plan).cut);
    const m = measure(P, plan);
    const s = balancePoints(m.gap) - m.cut; // compare candidates: balance first, fewer splits as tie-break
    if (!best || s > best.s) best = { plan, ...m, s };
  }
  delete best.s;
  best.score = Math.round(balancePoints(best.gap) + SHAPE_PTS);
  return best;
}

/** Score a plan: {score, balance, shape, gap, cut, pops, par} or {error}. */
export function scorePlan(P, plan, par = P.par) {
  const why = planProblem(P, plan);
  if (why) return { error: why };
  const m = measure(P, Int8Array.from(plan));
  const balance = Math.round(balancePoints(m.gap)), shape = Math.round(shapePoints(m.cut, par.cut));
  return { score: balance + shape, balance, shape, gap: m.gap, cut: m.cut, pops: m.pops, par: par.score };
}

/** "3.4%" */
export const gapText = (g) => `${(g * 100).toFixed(g < 0.1 ? 1 : 0)}%`;
