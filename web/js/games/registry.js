// Game modes. Each entry is a folder under web/js/games/<id>/ whose index.js exports
//   start(ctx) → session | Promise<session>      session = { stop?(), onEscape?() → true to stay, param?() → string }
// `ctx` is built by games/host.js (see the comment there for the full surface). Names, blurbs and menu order live in
// catalog.js (data only, shared with the Worker); this adds how to load each one.
import { CATALOG, TODAYS_FIVE } from "./catalog.js";

const LOADERS = {
  whichMetro: () => import("./whichMetro/index.js"),
  pinpoint: () => import("./pinpoint/index.js"),
  duel: () => import("./duel/index.js"),
  trip: () => import("./trip/index.js"),
  lens: () => import("./lens/index.js"),
  rank: () => import("./rank/index.js"),
  shapes: () => import("./shapes/index.js"),
  guess: () => import("./guess/index.js"),
  link: () => import("./link/index.js"),
  settle: () => import("./settle/index.js"),
  districts: () => import("./districts/index.js"),
  mystery: () => import("./mystery/index.js"),
  mainline: () => import("./mainline/index.js"),
  founders: () => import("./founders/index.js"),
};

export const GAMES = CATALOG.map((g) => ({ ...g, load: LOADERS[g.id] }));
export { TODAYS_FIVE };

export const gameById = (id) => GAMES.find((g) => g.id === id) || null;
