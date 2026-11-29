import test from "node:test";
import assert from "node:assert/strict";
import { handle } from "../src/index.mjs";

function rateLimitDb() {
  return {
    prepare() {
      return {
        bind() {
          return {
            async run() {
              return { meta: { changes: 1 } };
            }
          };
        }
      };
    }
  };
}

async function postAuth(env, initData = "bad-init-data") {
  return handle(new Request("https://farm.example/api/auth/telegram", {
    method: "POST",
    headers: { "content-type": "application/json", "CF-Connecting-IP": "192.0.2.10" },
    body: JSON.stringify({ initData })
  }), { DB: rateLimitDb(), ...env }, {});
}

test("Worker liveness endpoint reports the deployed V2.1.19 application version", async () => {
  const response = await handle(
    new Request("https://farm.example/api/health"),
    { APP_ORIGIN: "https://farm.example" },
    {}
  );
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.version, "2.1.19");
});

test("Telegram login reports missing bot token as service unavailable", async () => {
  const response = await postAuth({ SESSION_SECRET: "a-valid-session-secret-with-more-than-32-characters" });
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.match(body.error, /belum dikonfigurasi/);
});

test("Telegram login reports an invalid initData payload as unauthorized", async () => {
  const response = await postAuth({
    TELEGRAM_BOT_TOKEN: "123456:unit-test-token-not-production",
    SESSION_SECRET: "a-valid-session-secret-with-more-than-32-characters"
  });
  const body = await response.json();

  assert.equal(response.status, 401);
  assert.match(body.error, /tidak valid atau sudah kedaluwarsa/);
});

test("Telegram login reports a weak session secret as service unavailable", async () => {
  const response = await postAuth({
    TELEGRAM_BOT_TOKEN: "123456:unit-test-token-not-production",
    SESSION_SECRET: "short"
  });
  const body = await response.json();

  assert.equal(response.status, 503);
  assert.match(body.error, /belum dikonfigurasi dengan aman/);
});
