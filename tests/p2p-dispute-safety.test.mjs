import test from "node:test";
import assert from "node:assert/strict";
import { adminControlUpdate, HttpError } from "../src/index.mjs";

function request(body) {
  return new Request("https://farm.example/api/admin/economy/config", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

function createConfigDb(initial = {}) {
  const configs = new Map(Object.entries({
    p2p_public_enabled: false,
    p2p_policy_approved: false,
    p2p_moderation_ready: false,
    p2p_dispute_resolution_ready: false,
    p2p_emergency_paused: false,
    ...initial
  }));
  const writes = [];
  const db = {
    prepare(sql) {
      const statement = {
        args: [],
        bind(...args) { this.args = args; return this; },
        async first() {
          if (sql.startsWith("SELECT config_json FROM market_economy_config")) {
            const value = configs.get(this.args[0]);
            return value === undefined ? null : { config_json: JSON.stringify(value) };
          }
          if (sql.startsWith("SELECT COALESCE(MAX(version),0)")) return { version: 0 };
          throw new Error("Unexpected query: " + sql);
        },
        async run() {
          writes.push({ sql, args: this.args });
          if (sql.startsWith("INSERT INTO market_economy_config")) {
            configs.set(this.args[0], JSON.parse(this.args[2]));
          }
          return { meta: { changes: 1 } };
        }
      };
      return statement;
    },
    async batch(statements) {
      for (const statement of statements) await statement.run();
    }
  };
  return { db, configs, writes };
}

test("OWNER can record dispute readiness after escrow reversal is implemented", async () => {
  const { db, configs, writes } = createConfigDb();
  const actor = { id: "owner-1", telegram_id: "100001", role: "OWNER" };
  const response = await adminControlUpdate(request({
    key: "p2p_dispute_resolution_ready",
    value: true,
    reason: "Escrow reversal and integration tests completed"
  }), { DB: db }, actor);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.value, true);
  assert.equal(body.p2pPublicEnabled, false);
  assert.equal(configs.get("p2p_dispute_resolution_ready"), true);
  assert.equal(writes.length, 2);
  assert.match(writes[0].sql, /INSERT INTO market_economy_config/);
  assert.match(writes[1].sql, /INSERT INTO admin_audit_logs/);
});

test("P2P public remains closed unless policy, moderation, and dispute readiness are all true", async () => {
  const { db, writes } = createConfigDb({ p2p_dispute_resolution_ready: true });
  const actor = { id: "owner-1", telegram_id: "100001", role: "OWNER" };
  await assert.rejects(
    adminControlUpdate(request({
      key: "p2p_public_enabled",
      value: true,
      reason: "Release attempt without policy approval"
    }), { DB: db }, actor),
    (error) => error instanceof HttpError && error.status === 409
  );
  assert.equal(writes.length, 0);
});

test("Only OWNER can change dispute readiness", async () => {
  const { db, writes } = createConfigDb();
  const actor = { id: "economy-admin-1", telegram_id: "100002", role: "ECONOMY_ADMIN" };
  await assert.rejects(
    adminControlUpdate(request({
      key: "p2p_dispute_resolution_ready",
      value: true,
      reason: "Unauthorized readiness update"
    }), { DB: db }, actor),
    (error) => error instanceof HttpError && error.status === 403
  );
  assert.equal(writes.length, 0);
});
