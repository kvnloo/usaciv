-- Anonymous play counts (docs/MULTIPLAYER.md "Play counts"): how many times each game was started, and each daily
-- finished, per UTC day. No player, device or IP is stored; each browser counts itself at most once per game, event
-- and day.
CREATE TABLE plays (
  day   TEXT NOT NULL,                  -- YYYY-MM-DD (UTC)
  game  TEXT NOT NULL,                  -- a game id from web/js/games/catalog.js
  event TEXT NOT NULL,                  -- "start" | "finish"
  n     INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, game, event)
);
