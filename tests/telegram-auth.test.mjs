import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  validateTelegramInitData,
  createSession,
  verifySession
} from "../src/telegram.mjs";

const BOT_TOKEN = "123456:unit-test-token-not-for-production";
const SESSION_SECRET = "unit-test-session-secret-with-more-than-32-characters";
const NOW = 1_800_000_000;

function makeInitData({
  botToken = BOT_TOKEN,
  authDate = NOW,
  user = { id: 123456789, first_name: "Petani", last_name: "Uji", username: "petani_uji", language_code: "id" },
  queryId = "AAEAAAE"
} = {}) {
  const params = new URLSearchParams();
  params.set("auth_date", String(authDate));
  params.set("query_id", queryId);
  params.set("user", JSON.stringify(user));

  const dataCheck = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
  const secret = createHmac("sha256", "WebAppData").update(botToken).digest();
  const hash = createHmac("sha256", secret).update(dataCheck).digest("hex");
  params.set("hash", hash);
  return params.toString();
}

test("Telegram initData accepts a correctly signed and fresh launch payload", async () => {
  const initData = makeInitData();
  const user = await validateTelegramInitData(initData, BOT_TOKEN, NOW);

  assert.deepEqual(user, {
    id: "123456789",
    first_name: "Petani",
    last_name: "Uji",
    username: "petani_uji",
    photo_url: null,
    language_code: "id"
  });
});

test("Telegram initData rejects a modified user payload", async () => {
  const initData = makeInitData().replace("Petani", "Penyerang");

  await assert.rejects(
    validateTelegramInitData(initData, BOT_TOKEN, NOW),
    /signature is invalid/
  );
});

test("Telegram initData rejects payloads older than one hour", async () => {
  const initData = makeInitData({ authDate: NOW - 3601 });

  await assert.rejects(
    validateTelegramInitData(initData, BOT_TOKEN, NOW),
    /expired/
  );
});

test("Telegram initData rejects timestamps more than 60 seconds in the future", async () => {
  const initData = makeInitData({ authDate: NOW + 61 });

  await assert.rejects(
    validateTelegramInitData(initData, BOT_TOKEN, NOW),
    /expired/
  );
});

test("Telegram initData requires a configured bot token and a bounded payload", async () => {
  await assert.rejects(validateTelegramInitData("auth_date=1", "", NOW), /not configured/);
  await assert.rejects(validateTelegramInitData("x".repeat(16_385), BOT_TOKEN, NOW), /too large/);
});

test("session tokens round-trip with subject, Telegram ID, and role claims", async () => {
  const session = await createSession(
    { internalId: "user-001", telegramId: "123456789", role: "OWNER" },
    SESSION_SECRET,
    NOW
  );
  const claims = await verifySession(session, SESSION_SECRET, NOW + 1);

  assert.equal(claims.sub, "user-001");
  assert.equal(claims.tid, "123456789");
  assert.equal(claims.role, "OWNER");
  assert.equal(claims.exp, NOW + 43_200);
});

test("session tokens reject altered signatures and expired timestamps", async () => {
  const session = await createSession(
    { internalId: "user-001", telegramId: "123456789", role: "PLAYER" },
    SESSION_SECRET,
    NOW
  );
  const [header, payload, signature] = session.split(".");
  const replacement = signature.endsWith("A") ? "B" : "A";
  const tampered = `${header}.${payload}.${signature.slice(0, -1)}${replacement}`;

  await assert.rejects(verifySession(tampered, SESSION_SECRET, NOW + 1), /signature is invalid/);
  await assert.rejects(verifySession(session, SESSION_SECRET, NOW + 43_200), /expired/);
});

test("session creation rejects weak signing secrets", async () => {
  await assert.rejects(
    createSession({ internalId: "user-001", telegramId: "123456789" }, "too-short", NOW),
    /at least 32 characters/
  );
});
