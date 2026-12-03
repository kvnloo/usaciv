// Road Trip: visit six real metros and come home by the shortest loop. Pure (no DOM): the browser and the Worker
// build the same trip from a seed and score an order the same way.
//
// A trip = a start metro and STOPS other metros from the largest POOL_SIZE, all within RADIUS_KM of the start (a
// regional loop, not a cross-country one) and at least MIN_APART_KM from each other. Distances are straight lines
// between metro centres in km (exact sqrt, so engines agree). The best loop is found by trying every order
// (6! = 720). Score = round(1000 × (best ÷ yours)⁴): 1000 is a perfect loop, 10% longer scores 683, 25% longer 410.
//
// Rules v2 (practice, races, and dailies from V2_FROM on; earlier days keep v1 so their boards stay fair): STOPS_V2
// stops, and a loop is measured in driving time on the real roads (infrastructure.json): Interstates at 105 km/h,
// other major highways at 80, anywhere else on US land at 30 (local roads), so the best loop follows the Interstates
// rather than the straight lines. Each leg is the fastest drive between the two metros' hexes (Dijkstra over hex
// links, sqrt distances, so engines agree). Score as v1, on minutes.
import { makeRng } from "../../shared/rng.js";
import { MinHeap } from "../../shared/hexmap.js";

export const STOPS = 6;
export const POOL_SIZE = 150;
export const RADIUS_KM = 900;
export const MIN_APART_KM = 90;
export const MAX_POINTS = 1000;
export const STOPS_V2 = 8;
export const MAX_STOPS = STOPS_V2;
export const V2_FROM = "2026-11-30";
export const SPEED_KMH = [105, 80]; // road class 0 (Interstate), 1 (major highway)
export const OFFROAD_KMH = 30;
/** The rules version for a seed: 1 for dailies before V2_FROM, else 2. */
export const versionOf = (seed) => { const m = /^trip:(\d{4}-\d{2}-\d{2})$/.exec(seed); return m && m[1] < V2_FROM ? 1 : 2; };

/** The driving network: {grid, adj: [[cell, hours]…] per cell}. Links: neighbouring US land hexes, and every road link. */
export function driveEnv({ world, infrastructure }, hexmap) {
  const g = hexmap.grid, n = g.size;
  const key = (a, b) => (a < b ? a * 65536 + b : b * 65536 + a);
  const road = new Map();
  for (const [a, b, cls] of infrastructure?.roads || []) {
    if (!(a >= 0 && b >= 0 && a < n && b < n) || a === b) continue;
    const k = key(a, b);
    if (!road.has(k) || cls < road.get(k)) road.set(k, cls);
  }
  const km = (a, b) => { const dx = g.cx(a) - g.cx(b), dy = g.cy(a) - g.cy(b); return Math.sqrt(dx * dx + dy * dy); };
  const adj = Array.from({ length: n }, () => []);
  const add = (a, b, cls) => { const h = km(a, b) / (cls === undefined ? OFFROAD_KMH : SPEED_KMH[cls] || OFFROAD_KMH); adj[a].push([b, h]); adj[b].push([a, h]); };
  const seen = new Set();
  for (let a = 0; a < n; a++) for (let d = 0; d < 6; d++) {
    const b = g.neighbour(a, d);
    if (b < 0 || b < a) continue;
    const k = key(a, b), cls = road.get(k);
    if (cls === undefined && !(world.owner[a] >= 0 && world.owner[b] >= 0)) continue;
    seen.add(k);
    add(a, b, cls);
  }
  for (const [k, cls] of road) if (!seen.has(k)) add(Math.floor(k / 65536), k % 65536, cls); // a road link between non-neighbours
  return { grid: g, adj };
}

/** Fastest drive (hours) from `src` to every cell: {dist: Float64Array, prev: Int32Array}. */
export function driveFrom(D, src) {
  const n = D.adj.length;
  const dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
  const heap = new MinHeap();
  dist[src] = 0; heap.push(src, 0);
  while (heap.size) {
    const c = heap.pop();
    for (const [j, h] of D.adj[c]) {
      const nd = dist[c] + h;
      if (nd < dist[j]) { dist[j] = nd; prev[j] = c; heap.push(j, nd); }
    }
  }
  return { dist, prev };
}

/** The metros a trip can use. Pass the driving network (driveEnv) for v2 trips; it rides along as pool.drive. */
export function tripPool(cities, drive = null) {
  const pool = tripPoolOf(cities);
  Object.defineProperty(pool, "drive", { value: drive, enumerable: false });
  return pool;
}
function tripPoolOf(cities) {
  return cities.filter((c) => c.metro && Number.isFinite(c.x) && Number.isFinite(c.y))
    .sort((a, b) => b.population - a.population || (a.id < b.id ? -1 : 1)).slice(0, POOL_SIZE)
    .map((c) => ({ id: c.id, name: c.name, states: c.states, x: c.x, y: c.y, cell: c.cell, footprint: c.footprint || [c.cell] }));
}

export const km = (a, b) => { const dx = a.x - b.x, dy = a.y - b.y; return Math.sqrt(dx * dx + dy * dy); };

/** The loop length of start → order… → start. */
export function loopKm(start, stops) {
  let s = 0, prev = start;
  for (const p of stops) { s += km(prev, p); prev = p; }
  return s + km(prev, start);
}

function permutations(arr) {
  if (arr.length <= 1) return [arr.slice()];
  const out = [];
  arr.forEach((x, i) => { for (const p of permutations([...arr.slice(0, i), ...arr.slice(i + 1)])) out.push([x, ...p]); });
  return out;
}

/** The shortest loop: {order: [stop ids], km}. Ties go to the lexically first order. */
export function bestLoop(start, stops) {
  let best = null;
  for (const p of permutations(stops)) {
    const d = loopKm(start, p);
    if (!best || d < best.km - 1e-9) best = { order: p.map((s) => s.id), km: d };
  }
  return best;
}

/**
 * A trip from a seed: {v, start, stops (in a shuffled display order), best: {order, km}}. In v2 `km` is minutes of
 * driving, and the trip carries `mins` (start + stops → minutes matrix, by id) and, hidden, the routes for drawing.
 */
export function tripFor(pool, seed) {
  const v = versionOf(seed);
  if (v === 2 && !pool.drive) throw new Error("tripFor: v2 trips need the driving network (tripPool(cities, driveEnv(…)))");
  const n = v === 2 ? STOPS_V2 : STOPS;
  const rng = makeRng(seed);
  for (let attempt = 0; attempt < 200; attempt++) {
    const start = pool[Math.floor(rng.next() * pool.length)];
    const near = pool.filter((c) => c.id !== start.id && km(c, start) <= RADIUS_KM && km(c, start) >= MIN_APART_KM);
    if (near.length < n + 2) continue;
    const stops = [];
    const cands = near.slice();
    while (stops.length < n && cands.length) {
      const c = cands.splice(Math.floor(rng.next() * cands.length), 1)[0];
      if (stops.every((s) => km(s, c) >= MIN_APART_KM)) stops.push(c);
    }
    if (stops.length < n) continue;
    if (v === 1) return { v, start, stops, best: bestLoop(start, stops) };
    const trip = { v, start, stops, mins: driveTimes(pool.drive, [start, ...stops]) };
    if (!trip.mins) continue; // a stop the roads can't reach
    Object.defineProperty(trip, "routes", { value: trip.mins.routes, enumerable: false });
    delete trip.mins.routes;
    trip.best = bestDrive(trip);
    return trip;
  }
  throw new Error("no trip found");
}

/** Minutes between every pair of places, by id: {[idA]: {[idB]: minutes}} plus routes (prev arrays by id), or null. */
function driveTimes(D, places) {
  const out = {}, routes = {};
  for (const a of places) {
    const { dist, prev } = driveFrom(D, a.cell);
    out[a.id] = {};
    routes[a.id] = prev;
    for (const b of places) {
      if (b === a) continue;
      if (!(dist[b.cell] < Infinity)) return null;
      out[a.id][b.id] = dist[b.cell] * 60;
    }
  }
  out.routes = routes;
  return out;
}

/** The hex cells of the fastest drive from place `fromId` to place `toId` of a v2 trip (for drawing). */
export function driveRoute(trip, fromId, toId) {
  const prev = trip.routes?.[fromId];
  const to = [trip.start, ...trip.stops].find((p) => p.id === toId);
  if (!prev || !to) return [];
  const out = [to.cell];
  for (let k = 0; k < 4000 && prev[out[out.length - 1]] >= 0; k++) out.push(prev[out[out.length - 1]]);
  return out.reverse();
}

/** A v2 loop's minutes: start → order… → start. */
export function loopMins(trip, order) {
  let s = 0, prev = trip.start.id;
  for (const id of order) { s += trip.mins[prev][id]; prev = id; }
  return s + trip.mins[prev][trip.start.id];
}

/** The loop measure for a trip (km in v1, minutes in v2) of start → ids… (→ start when `home`). */
export function legsOf(trip, ids, home = true) {
  if (trip.v !== 2) {
    const byId = new Map(trip.stops.map((p) => [p.id, p]));
    const ps = ids.map((id) => byId.get(id));
    return loopKm(trip.start, ps) - (home || !ps.length ? 0 : km(ps[ps.length - 1], trip.start));
  }
  let s = 0, prev = trip.start.id;
  for (const id of ids) { s += trip.mins[prev][id]; prev = id; }
  return s + (home && ids.length ? trip.mins[prev][trip.start.id] : 0);
}

/** The fastest v2 loop: {order, km (minutes)}. Every order of the stops; ties go to the lexically first. */
function bestDrive(trip) {
  let best = null;
  for (const p of permutations(trip.stops)) {
    const d = loopMins(trip, p.map((s) => s.id));
    if (!best || d < best.km - 1e-9) best = { order: p.map((s) => s.id), km: d };
  }
  return best;
}
export const dailySeed = (key) => `trip:${key}`;

/** Score an order (stop ids). → {km, best, points, unit} or {error}; in v2 km and best are minutes (unit "min"). */
export function scoreTrip(trip, order) {
  if (!Array.isArray(order) || order.length !== trip.stops.length) return { error: `visit all ${trip.stops.length} stops` };
  const byId = new Map(trip.stops.map((s) => [s.id, s]));
  if (new Set(order).size !== order.length || order.some((id) => !byId.has(id))) return { error: "each stop exactly once" };
  const d = trip.v === 2 ? loopMins(trip, order) : loopKm(trip.start, order.map((id) => byId.get(id)));
  const r = trip.best.km / d; // ≤ 1; its 4th power (plain multiplication: every engine agrees) spreads the scores
  return { km: Math.round(d), best: Math.round(trip.best.km), points: Math.min(MAX_POINTS, Math.round(MAX_POINTS * r * r * r * r)), unit: trip.v === 2 ? "min" : "km" };
}
