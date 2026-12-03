// Mystery State: find the day's hidden state in six guesses. Pure (no DOM): the browser and the Worker build the same
// pool, pick the same state and score the same guesses.
//
// Each guess is a state (the 48 contiguous ones; DC is not in play). The clue for a guess says how far away the
// mystery state is (km between the two states' hex centres) and in which direction, whether the two share a border,
// and for five Census numbers whether the mystery state's is higher, lower or about the same as the guess's:
// population, median household income, median home value, unemployment and population growth (2021–2025).
// Score = 7 − the guess that found it (6 for the first guess … 1 for the sixth), 0 if all six miss.
import { makeRng } from "../../shared/rng.js";

export const MAX_GUESSES = 6;
export const dailySeed = (key) => `mystery:${key}`;
export const practiceSeed = (seed) => `mystery-practice:${seed}`;

/** The Census numbers in a clue: {id, label, get(state), close(a, b) → about the same?, fmt(v)}. */
export const ATTRS = [
  { id: "pop", label: "People", close: (a, b) => Math.abs(a - b) <= 0.1 * b, fmt: (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${Math.round(v / 1000)}k`) },
  { id: "income", label: "Income", close: (a, b) => Math.abs(a - b) <= 0.04 * b, fmt: (v) => `$${Math.round(v / 1000)}k` },
  { id: "home", label: "Homes", close: (a, b) => Math.abs(a - b) <= 0.06 * b, fmt: (v) => `$${Math.round(v / 1000)}k` },
  { id: "unemp", label: "Jobless", close: (a, b) => Math.abs(a - b) <= 0.0025, fmt: (v) => `${(v * 100).toFixed(1)}%` },
  { id: "growth", label: "Growth", close: (a, b) => Math.abs(a - b) <= 0.004, fmt: (v) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(1)}%` },
];

/**
 * The states in play, sorted by abbreviation: [{abbr, name, idx (world.states index), pop, income, home, unemp,
 * growth, x, y (hex-centre mean), cells, nb: Set of neighbouring abbrs}].
 */
export function mysteryPool(states, world, hexmap) {
  const g = hexmap.grid;
  const byAbbr = new Map(states.map((s) => [s.abbr, s]));
  const acc = world.states.map(() => ({ x: 0, y: 0, n: 0, nb: new Set() }));
  for (let i = 0; i < world.owner.length; i++) {
    const o = world.owner[i];
    if (o < 0) continue;
    const a = acc[o];
    a.x += g.cx(i); a.y += g.cy(i); a.n++;
    for (const j of hexmap.neighbours(i)) { const p = world.owner[j]; if (p >= 0 && p !== o) a.nb.add(world.states[p].abbr); }
  }
  const out = [];
  world.states.forEach((ws, idx) => {
    const s = byAbbr.get(ws.abbr), a = acc[idx];
    if (!s || ws.abbr === "DC" || !a.n) return;
    out.push({
      abbr: ws.abbr, name: s.name, idx, pop: s.population, income: s.median_income, home: s.home_value, unemp: s.unemployment,
      growth: s.growth, x: a.x / a.n, y: a.y / a.n, cells: a.n, nb: new Set([...a.nb].filter((b) => b !== "DC")),
    });
  });
  return out.sort((p, q) => (p.abbr < q.abbr ? -1 : 1));
}

/** The mystery state's abbreviation for a seed. */
export function mysteryAnswer(pool, seed) {
  return pool[Math.floor(makeRng(seed).next() * pool.length)].abbr;
}

const DIRS = ["E", "NE", "N", "NW", "W", "SW", "S", "SE"];
const ARROWS = { E: "→", NE: "↗", N: "↑", NW: "↖", W: "←", SW: "↙", S: "↓", SE: "↘" };
export const arrowOf = (dir) => ARROWS[dir] || "✓";

/** Km between two pool states' centres (the hex map is about 43 km per step; its units are km). */
export const kmBetween = (a, b) => Math.round(Math.hypot(a.x - b.x, a.y - b.y));

/** The clue for one guess: {abbr, name, correct, km, dir ("" when correct), neighbour, attrs: [{id, value, cmp}]} */
export function clueFor(pool, guess, answer) {
  const g = pool.find((s) => s.abbr === guess), t = pool.find((s) => s.abbr === answer);
  if (!g || !t) return null;
  const correct = g === t;
  // compass direction from the guess to the mystery state (screen y grows southwards)
  const ang = Math.atan2(g.y - t.y, t.x - g.x);
  const dir = correct ? "" : DIRS[((Math.round(ang / (Math.PI / 4)) % 8) + 8) % 8];
  const attrs = ATTRS.map((at) => {
    const gv = g[at.id], tv = t[at.id];
    return { id: at.id, value: gv, cmp: at.close(gv, tv) ? "ok" : tv > gv ? "up" : "down" };
  });
  return { abbr: g.abbr, name: g.name, correct, km: correct ? 0 : kmBetween(g, t), dir, neighbour: g.nb.has(t.abbr), attrs };
}

/**
 * Score a game: guesses = [abbr…], distinct pool states, ending at the answer or after MAX_GUESSES misses. partial
 * (race progress) allows an unfinished list. → {score, solved, used} or {error}.
 */
export function scoreMystery(pool, answer, guesses, { partial = false } = {}) {
  if (!Array.isArray(guesses) || guesses.length < 1 || guesses.length > MAX_GUESSES) return { error: `guesses must be 1–${MAX_GUESSES} states` };
  const ids = new Set(pool.map((s) => s.abbr));
  const seen = new Set();
  for (let i = 0; i < guesses.length; i++) {
    const a = guesses[i];
    if (typeof a !== "string" || !ids.has(a)) return { error: `guess ${i + 1} is not a state in play` };
    if (seen.has(a)) return { error: `${a} is guessed twice` };
    seen.add(a);
    if (a === answer && i !== guesses.length - 1) return { error: "no guesses after the answer" };
  }
  const solved = guesses[guesses.length - 1] === answer;
  if (!solved && !partial && guesses.length < MAX_GUESSES) return { error: `a game ends at the answer or after ${MAX_GUESSES} guesses` };
  return { score: solved ? MAX_GUESSES + 1 - guesses.length : 0, solved, used: guesses.length };
}
