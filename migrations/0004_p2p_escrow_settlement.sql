-- Persist P2P tax basis points and a fixed settlement deadline on each order.
-- Existing settled orders remain unchanged; default terms only apply to existing historical rows.
ALTER TABLE p2p_orders
  ADD COLUMN tax_bps INTEGER NOT NULL DEFAULT 500 CHECK(tax_bps BETWEEN 0 AND 10000);

ALTER TABLE p2p_orders
  ADD COLUMN settles_at INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_p2p_orders_pending_settlement
  ON p2p_orders(status, settles_at);
