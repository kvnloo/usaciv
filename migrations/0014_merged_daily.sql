-- Daily results carried over when an anonymous player signs into an existing account (worker/auth.js mergeInto).
-- They count for the account's own record (stats, streaks) but never enter a board: otherwise someone could play a
-- day on several throwaway players and sign the best one into their account once the day closed.
CREATE TABLE merged_daily (
  player  TEXT NOT NULL REFERENCES players(id),
  game    TEXT NOT NULL,             -- the stats code: wm, fd, md, pp, dl, tr, ld, rk, sh, lk, bp, st
  key     TEXT NOT NULL,             -- YYYY-MM-DD
  score   REAL NOT NULL,             -- as /api/account/stats reports it
  extra   TEXT,                      -- Founders: towns; Mainline: scenario
  created INTEGER NOT NULL,
  UNIQUE (player, game, key)
);
