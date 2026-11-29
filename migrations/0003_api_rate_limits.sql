-- Database-backed fixed-window rate limits for production API protection.
CREATE TABLE IF NOT EXISTS api_rate_limits (
  subject_key TEXT NOT NULL,
  action_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL DEFAULT 0 CHECK(request_count >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (subject_key, action_key, window_start)
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_window_start
  ON api_rate_limits(window_start);
