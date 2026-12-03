-- Mystery State daily (docs/MULTIPLAYER.md "Mystery State daily"): the first finished game per player per day.
CREATE TABLE mystery_daily (
  player       TEXT NOT NULL REFERENCES players(id),
  key          TEXT NOT NULL,             -- YYYY-MM-DD (UTC)
  score        INTEGER NOT NULL,          -- 7 − guesses used to find it (0 = not found), from the server
  guesses_json TEXT NOT NULL,
  created      INTEGER NOT NULL,
  UNIQUE (player, key)
);
CREATE INDEX mystery_daily_board ON mystery_daily (key, score DESC, created);
