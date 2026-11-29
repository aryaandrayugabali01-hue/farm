import test from "node:test";
import assert from "node:assert/strict";
import { consumeRateLimit, rateLimitWindowStart } from "../src/rate-limit.mjs";

function mockDb(changes) {
  const calls = [];
  const db = {
    prepare(sql) {
      calls.push({ sql });
      return {
        bind(...args) {
          calls[calls.length - 1].args = args;
          return {
            async run() {
              return { meta: { changes } };
            }
          };
        }
      };
    }
  };
  return { db, calls };
}

test("fixed windows align to the start of each UTC time bucket", () => {
  assert.equal(rateLimitWindowStart(120, 60), 120);
  assert.equal(rateLimitWindowStart(179, 60), 120);
  assert.equal(rateLimitWindowStart(180, 60), 180);
});

test("rate limit counter allows an atomic insert or increment", async () => {
  const { db, calls } = mockDb(1);
  const allowed = await consumeRateLimit(db, {
    subjectKey: "user:abc",
    actionKey: "P2P_WRITE",
    limit: 10,
    windowSeconds: 60,
    timestampSeconds: 179
  });

  assert.equal(allowed, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /ON CONFLICT/);
  assert.match(calls[0].sql, /request_count < \?/);
  assert.deepEqual(calls[0].args, ["user:abc", "P2P_WRITE", 120, 179, 10]);
});

test("rate limit counter denies requests once the configured threshold is reached", async () => {
  const { db } = mockDb(0);
  const allowed = await consumeRateLimit(db, {
    subjectKey: "ip:192.0.2.1",
    actionKey: "TELEGRAM_AUTH",
    limit: 12,
    timestampSeconds: 179
  });

  assert.equal(allowed, false);
});

test("rate limit helper rejects invalid identities and thresholds", async () => {
  const { db } = mockDb(1);
  await assert.rejects(
    consumeRateLimit(db, { subjectKey: "", actionKey: "LOGIN", limit: 12 }),
    /subjectKey/
  );
  await assert.rejects(
    consumeRateLimit(db, { subjectKey: "user:1", actionKey: "LOGIN", limit: 0 }),
    /limit/
  );
  assert.throws(() => rateLimitWindowStart(-1, 60), /timestampSeconds/);
  assert.throws(() => rateLimitWindowStart(1, 0), /windowSeconds/);
});
