-- UTC daily reservations and settled spend. Player is a day-scoped hash, not a cookie.
CREATE TABLE IF NOT EXISTS sidekick_build_daily (
  day TEXT NOT NULL,
  player TEXT NOT NULL,
  jobs INTEGER NOT NULL,
  micros INTEGER NOT NULL,
  PRIMARY KEY (day, player)
);
