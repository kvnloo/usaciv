-- Districts daily (docs/MULTIPLAYER.md "Districts daily"): the first finished game per player per day.
CREATE TABLE districts_daily (
  player     TEXT NOT NULL REFERENCES players(id),
  key        TEXT NOT NULL,             -- YYYY-MM-DD (UTC)
  score      INTEGER NOT NULL,          -- balance + shape points, from the server
  plan_json  TEXT NOT NULL,
  created    INTEGER NOT NULL,
  UNIQUE (player, key)
);
CREATE INDEX districts_daily_board ON districts_daily (key, score DESC, created);
