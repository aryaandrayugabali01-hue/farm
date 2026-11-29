const RATE_LIMIT_SQL = `
INSERT INTO api_rate_limits(subject_key, action_key, window_start, request_count, updated_at)
VALUES (?, ?, ?, 1, ?)
ON CONFLICT(subject_key, action_key, window_start)
DO UPDATE SET
  request_count = api_rate_limits.request_count + 1,
  updated_at = excluded.updated_at
WHERE api_rate_limits.request_count < ?
`;

export function rateLimitWindowStart(timestampSeconds, windowSeconds) {
  if (!Number.isSafeInteger(timestampSeconds) || timestampSeconds < 0) {
    throw new TypeError("timestampSeconds must be a non-negative safe integer");
  }
  if (!Number.isSafeInteger(windowSeconds) || windowSeconds < 1 || windowSeconds > 86_400) {
    throw new RangeError("windowSeconds must be between 1 and 86400");
  }
  return Math.floor(timestampSeconds / windowSeconds) * windowSeconds;
}

export async function consumeRateLimit(db, {
  subjectKey,
  actionKey,
  limit,
  windowSeconds = 60,
  timestampSeconds = Math.floor(Date.now() / 1000),
}) {
  if (typeof subjectKey !== "string" || subjectKey.length < 1 || subjectKey.length > 160) {
    throw new TypeError("subjectKey must be a non-empty string up to 160 characters");
  }
  if (typeof actionKey !== "string" || actionKey.length < 1 || actionKey.length > 64) {
    throw new TypeError("actionKey must be a non-empty string up to 64 characters");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100_000) {
    throw new RangeError("limit must be a positive safe integer");
  }

  const windowStart = rateLimitWindowStart(timestampSeconds, windowSeconds);
  const result = await db.prepare(RATE_LIMIT_SQL)
    .bind(subjectKey, actionKey, windowStart, timestampSeconds, limit)
    .run();

  return Number(result?.meta?.changes || 0) === 1;
}
