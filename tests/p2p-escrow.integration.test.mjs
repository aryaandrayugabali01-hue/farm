import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { settleP2POrder, refundDisputedP2POrder, HttpError } from "../src/index.mjs";

class TestStatement {
  constructor(owner, sql) { this.owner = owner; this.sql = sql; this.args = []; }
  bind(...args) { this.args = args; return this; }
  async first() { return this.owner.sqlite.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: this.owner.sqlite.prepare(this.sql).all(...this.args) }; }
  async run() {
    const result = this.owner.sqlite.prepare(this.sql).run(...this.args);
    return { meta: { changes: Number(result.changes) } };
  }
}
class TestD1 {
  constructor(sqlite) { this.sqlite = sqlite; }
  prepare(sql) { return new TestStatement(this, sql); }
  async batch(statements) {
    this.sqlite.exec("BEGIN");
    try {
      for (const statement of statements) await statement.run();
      this.sqlite.exec("COMMIT");
      return [];
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}
function fixture({status="PENDING", escrowStatus="LOCKED", reserved=100}={}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE wallets(user_id TEXT PRIMARY KEY,coins INTEGER NOT NULL,reserved_coins INTEGER NOT NULL,updated_at INTEGER NOT NULL,CHECK(coins>=0),CHECK(reserved_coins>=0),CHECK(reserved_coins<=coins));
    CREATE TABLE p2p_orders(id TEXT PRIMARY KEY,listing_id TEXT,buyer_user_id TEXT,seller_user_id TEXT,item_id TEXT,quantity INTEGER,gross_coins INTEGER,tax_coins INTEGER,net_coins INTEGER,tax_bps INTEGER,settles_at INTEGER,status TEXT,idempotency_key TEXT,created_at INTEGER,settled_at INTEGER);
    CREATE TABLE p2p_escrows(id TEXT PRIMARY KEY,listing_id TEXT,order_id TEXT,owner_user_id TEXT,asset_type TEXT,item_id TEXT,quantity INTEGER,coin_amount INTEGER,status TEXT,created_at INTEGER,updated_at INTEGER);
    CREATE TABLE inventory(user_id TEXT,item_id TEXT,quantity INTEGER NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(user_id,item_id),CHECK(quantity>=0));
    CREATE TABLE p2p_transactions(id TEXT PRIMARY KEY,order_id TEXT UNIQUE,listing_id TEXT,buyer_user_id TEXT,seller_user_id TEXT,item_id TEXT,quantity INTEGER,gross_coins INTEGER,tax_coins INTEGER,net_coins INTEGER,tax_bps INTEGER,created_at INTEGER);
    CREATE TABLE market_price_history(id TEXT PRIMARY KEY,item_id TEXT,market_type TEXT,unit_price INTEGER,quantity INTEGER,transaction_id TEXT,created_at INTEGER);
    CREATE TABLE inventory_ledger(id TEXT PRIMARY KEY,transaction_id TEXT,user_id TEXT,item_id TEXT,delta INTEGER,quantity_after INTEGER,reason TEXT,source_id TEXT,idempotency_key TEXT UNIQUE,created_at INTEGER);
    CREATE TABLE coin_ledger(id TEXT PRIMARY KEY,transaction_id TEXT,user_id TEXT,delta INTEGER,balance_after INTEGER,category TEXT,source_type TEXT,source_id TEXT,idempotency_key TEXT UNIQUE,created_at INTEGER);
    CREATE TABLE tx_assertions(id TEXT PRIMARY KEY,ok INTEGER NOT NULL CHECK(ok=1));
  `);
  const db = new TestD1(sqlite);
  sqlite.prepare("INSERT INTO wallets VALUES ('buyer',500,?,1)").run(reserved);
  sqlite.prepare("INSERT INTO wallets VALUES ('seller',100,0,1)").run();
  sqlite.prepare("INSERT INTO p2p_orders(id,listing_id,buyer_user_id,seller_user_id,item_id,quantity,gross_coins,tax_coins,net_coins,tax_bps,settles_at,status,idempotency_key,created_at) VALUES ('order-1','listing-1','buyer','seller','carrot',2,100,5,95,500,2000,?,'buy-key',1000)").run(status);
  sqlite.prepare("INSERT INTO p2p_escrows VALUES ('item-escrow','listing-1','order-1','seller','ITEM','carrot',2,0,?,1,1)").run(escrowStatus);
  sqlite.prepare("INSERT INTO p2p_escrows VALUES ('coin-escrow','listing-1','order-1','buyer','COIN',NULL,0,100,?,1,1)").run(escrowStatus);
  return { db, sqlite };
}

test("P2P settlement delivers items, pays seller net, and sinks tax atomically", async () => {
  const { db, sqlite } = fixture();
  const result = await settleP2POrder(db, "order-1", 3000, "PENDING");
  assert.equal(result.status, "SETTLED");
  const buyer = sqlite.prepare("SELECT coins,reserved_coins FROM wallets WHERE user_id='buyer'").get();
  assert.equal(buyer.coins, 400);
  assert.equal(buyer.reserved_coins, 0);
  assert.equal(sqlite.prepare("SELECT coins FROM wallets WHERE user_id='seller'").get().coins, 195);
  assert.equal(sqlite.prepare("SELECT quantity FROM inventory WHERE user_id='buyer' AND item_id='carrot'").get().quantity, 2);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM p2p_transactions").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM coin_ledger").get().n, 3);
  assert.equal(sqlite.prepare("SELECT balance_after FROM coin_ledger WHERE category='P2P_SALE_GROSS'").get().balance_after, 200);
  assert.equal(sqlite.prepare("SELECT balance_after FROM coin_ledger WHERE category='P2P_TAX_SINK'").get().balance_after, 195);
  assert.equal(sqlite.prepare("SELECT status FROM p2p_escrows WHERE id='item-escrow'").get().status, "SETTLED");
  assert.equal(sqlite.prepare("SELECT status FROM p2p_escrows WHERE id='coin-escrow'").get().status, "SETTLED");
  assert.equal(sqlite.prepare("SELECT status FROM p2p_orders WHERE id='order-1'").get().status, "SETTLED");
});

test("P2P settlement cannot execute the same order twice", async () => {
  const { db, sqlite } = fixture();
  await settleP2POrder(db, "order-1", 3000, "PENDING");
  await assert.rejects(settleP2POrder(db, "order-1", 4000, "PENDING"), (error) => error instanceof HttpError && error.status === 409);
  assert.equal(sqlite.prepare("SELECT coins FROM wallets WHERE user_id='seller'").get().coins, 195);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM p2p_transactions").get().n, 1);
});

test("buyer-winning dispute refunds reserved coins and returns item to seller atomically", async () => {
  const { db, sqlite } = fixture({status:"DISPUTED",escrowStatus:"FROZEN"});
  const result = await refundDisputedP2POrder(db, "order-1", 3000);
  assert.equal(result.status, "CANCELLED");
  const buyer = sqlite.prepare("SELECT coins,reserved_coins FROM wallets WHERE user_id='buyer'").get();
  assert.equal(buyer.coins, 500);
  assert.equal(buyer.reserved_coins, 0);
  assert.equal(sqlite.prepare("SELECT quantity FROM inventory WHERE user_id='seller' AND item_id='carrot'").get().quantity, 2);
  assert.equal(sqlite.prepare("SELECT status FROM p2p_orders WHERE id='order-1'").get().status, "CANCELLED");
  assert.equal(sqlite.prepare("SELECT status FROM p2p_escrows WHERE id='item-escrow'").get().status, "RELEASED");
  assert.equal(sqlite.prepare("SELECT status FROM p2p_escrows WHERE id='coin-escrow'").get().status, "RELEASED");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM p2p_transactions").get().n, 0);
});

test("failed settlement rolls back every balance and escrow change", async () => {
  const { db, sqlite } = fixture({reserved:50});
  await assert.rejects(settleP2POrder(db, "order-1", 3000, "PENDING"));
  const buyer = sqlite.prepare("SELECT coins,reserved_coins FROM wallets WHERE user_id='buyer'").get();
  assert.equal(buyer.coins, 500);
  assert.equal(buyer.reserved_coins, 50);
  assert.equal(sqlite.prepare("SELECT coins FROM wallets WHERE user_id='seller'").get().coins, 100);
  assert.equal(sqlite.prepare("SELECT status FROM p2p_orders WHERE id='order-1'").get().status, "PENDING");
  assert.equal(sqlite.prepare("SELECT status FROM p2p_escrows WHERE id='item-escrow'").get().status, "LOCKED");
});
