import test from "node:test";
import assert from "node:assert/strict";
import { adminControlUpdate, adminResolveDispute, HttpError } from "../src/index.mjs";

function request(body) {
  return new Request("https://farm.example/api/admin/economy/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function noDatabaseExpected() {
  return {
    prepare() {
      throw new Error("Database must not be accessed for a blocked release decision");
    },
    batch() {
      throw new Error("Database must not be accessed for a blocked release decision");
    }
  };
}

test("OWNER cannot mark P2P dispute resolution ready without settlement reversal", async () => {
  const env = { DB: noDatabaseExpected() };
  const actor = { id: "owner-1", telegram_id: "100001", role: "OWNER" };
  await assert.rejects(
    adminControlUpdate(request({
      key: "p2p_dispute_resolution_ready",
      value: true,
      reason: "Attempt to open P2P dispute gate"
    }), env, actor),
    (error) => error instanceof HttpError && error.status === 409 && /settlement reversal/i.test(error.message)
  );
});

test("Admin dispute resolution cannot claim buyer or seller victory without a reversal", async () => {
  const env = { DB: noDatabaseExpected() };
  const actor = { id: "moderator-1", telegram_id: "100002", role: "MODERATOR" };
  for (const decision of ["RESOLVED_BUYER", "RESOLVED_SELLER"]) {
    await assert.rejects(
      adminResolveDispute(new Request("https://farm.example/api/admin/p2p/disputes/dispute-1/resolve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ decision, reason: "Audit test" })
      }), env, actor, "dispute-1"),
      (error) => error instanceof HttpError && error.status === 409 && /reversal/i.test(error.message)
    );
  }
});

test("Admin can still record a dispute as rejected without altering settlement", async () => {
  const env = { DB: noDatabaseExpected() };
  const actor = { id: "moderator-1", telegram_id: "100002", role: "MODERATOR" };
  await assert.rejects(
    adminResolveDispute(new Request("https://farm.example/api/admin/p2p/disputes/dispute-1/resolve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ decision: "REJECTED", reason: "Audit test" })
    }), env, actor, "dispute-1"),
    /Database must not be accessed/
  );
});
