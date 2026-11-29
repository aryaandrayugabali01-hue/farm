-- Telegram Farm Simulator V2.1 application D1 schema snapshot.
-- Exported from active Cloudflare D1 production on 2026-11-29.
-- Cloudflare internal tables and production player records are intentionally excluded.

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  telegram_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','SUSPENDED','BANNED'))
);
CREATE TABLE user_profiles (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  username TEXT,
  avatar_url TEXT,
  locale TEXT NOT NULL DEFAULT 'id',
  timezone TEXT NOT NULL DEFAULT 'Asia/Jakarta',
  preferences_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);
CREATE TABLE wallets (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  coins INTEGER NOT NULL DEFAULT 0 CHECK(coins >= 0),
  reserved_coins INTEGER NOT NULL DEFAULT 0 CHECK(reserved_coins >= 0),
  updated_at INTEGER NOT NULL,
  CHECK(reserved_coins <= coins)
);
CREATE TABLE coin_ledger (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  delta INTEGER NOT NULL CHECK(delta <> 0),
  balance_after INTEGER NOT NULL CHECK(balance_after >= 0),
  category TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE crop_catalog (
  crop_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'CROP',
  rarity TEXT NOT NULL DEFAULT 'NORMAL',
  seed_cost INTEGER NOT NULL CHECK(seed_cost >= 0),
  npc_sell_price INTEGER NOT NULL CHECK(npc_sell_price >= 0),
  min_yield INTEGER NOT NULL DEFAULT 1 CHECK(min_yield >= 1),
  max_yield INTEGER NOT NULL DEFAULT 1 CHECK(max_yield >= min_yield),
  grow_duration_seconds INTEGER NOT NULL CHECK(grow_duration_seconds > 0),
  water_requirement INTEGER NOT NULL DEFAULT 50 CHECK(water_requirement BETWEEN 0 AND 100),
  moisture_decay_rate REAL NOT NULL DEFAULT 0.1 CHECK(moisture_decay_rate >= 0),
  harvest_window_seconds INTEGER NOT NULL DEFAULT 86400,
  wither_after_seconds INTEGER NOT NULL DEFAULT 259200,
  experience_reward INTEGER NOT NULL CHECK(experience_reward >= 0),
  seed_item_id TEXT NOT NULL,
  harvest_item_id TEXT NOT NULL,
  tradable INTEGER NOT NULL DEFAULT 1 CHECK(tradable IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  balance_version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE plots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  slot_no INTEGER NOT NULL,
  crop_id TEXT REFERENCES crop_catalog(crop_id),
  planted_at INTEGER,
  last_watered_at INTEGER,
  harvested_at INTEGER,
  condition TEXT NOT NULL DEFAULT 'EMPTY' CHECK(condition IN ('EMPTY','HEALTHY','DRY','OVERDUE','WITHERED')),
  quality_bonus INTEGER NOT NULL DEFAULT 0 CHECK(quality_bonus BETWEEN 0 AND 100),
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, slot_no),
  CHECK((crop_id IS NULL AND planted_at IS NULL) OR (crop_id IS NOT NULL AND planted_at IS NOT NULL))
);
CREATE TABLE plot_conditions (
  plot_id TEXT PRIMARY KEY REFERENCES plots(id) ON DELETE CASCADE,
  moisture INTEGER NOT NULL DEFAULT 50 CHECK(moisture BETWEEN 0 AND 100),
  soil_quality INTEGER NOT NULL DEFAULT 50 CHECK(soil_quality BETWEEN 0 AND 100),
  pest_level INTEGER NOT NULL DEFAULT 0 CHECK(pest_level BETWEEN 0 AND 100),
  last_condition_check_at INTEGER NOT NULL
, growth_seconds REAL NOT NULL DEFAULT 0, ready_at INTEGER);
CREATE TABLE harvest_lots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  crop_id TEXT NOT NULL REFERENCES crop_catalog(crop_id),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  quality TEXT NOT NULL CHECK(quality IN ('NORMAL','PREMIUM','RARE','EXOTIC','ANCESTRAL')),
  source_plot_id TEXT REFERENCES plots(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE TABLE item_catalog (
  item_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  tradable INTEGER NOT NULL DEFAULT 0 CHECK(tradable IN (0,1)),
  premium INTEGER NOT NULL DEFAULT 0 CHECK(premium IN (0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  metadata_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE inventory (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  quantity INTEGER NOT NULL DEFAULT 0 CHECK(quantity >= 0),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, item_id)
);
CREATE TABLE inventory_ledger (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  delta INTEGER NOT NULL CHECK(delta <> 0),
  quantity_after INTEGER NOT NULL CHECK(quantity_after >= 0),
  reason TEXT NOT NULL,
  source_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE TABLE player_progress (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  xp INTEGER NOT NULL DEFAULT 0 CHECK(xp >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK(level >= 1),
  reputation INTEGER NOT NULL DEFAULT 0,
  prestige INTEGER NOT NULL DEFAULT 0 CHECK(prestige >= 0),
  title TEXT NOT NULL DEFAULT 'Menantu Terbuang',
  updated_at INTEGER NOT NULL
, legacy_points INTEGER NOT NULL DEFAULT 0 CHECK(legacy_points >= 0));
CREATE TABLE buildings (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  building_type TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1 CHECK(level >= 1),
  state_json TEXT NOT NULL DEFAULT '{}',
  production_started_at INTEGER,
  updated_at INTEGER NOT NULL,
  UNIQUE(user_id, building_type)
);
CREATE TABLE animal_assets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  animal_type TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  health INTEGER NOT NULL DEFAULT 100 CHECK(health BETWEEN 0 AND 100),
  last_fed_at INTEGER,
  state_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE TABLE building_catalog (
  building_type TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  base_cost INTEGER NOT NULL CHECK(base_cost >= 0),
  max_level INTEGER NOT NULL DEFAULT 3 CHECK(max_level >= 1),
  unlock_level INTEGER NOT NULL DEFAULT 1 CHECK(unlock_level >= 1),
  capacity_per_level INTEGER NOT NULL DEFAULT 0 CHECK(capacity_per_level >= 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE animal_catalog (
  animal_type TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  coin_cost INTEGER NOT NULL CHECK(coin_cost >= 0),
  required_building TEXT NOT NULL REFERENCES building_catalog(building_type),
  product_item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  production_seconds INTEGER NOT NULL CHECK(production_seconds > 0),
  feed_item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE quests (
  quest_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  quest_type TEXT NOT NULL,
  requirements_json TEXT NOT NULL,
  reward_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE player_quests (
  user_id TEXT NOT NULL REFERENCES users(id),
  quest_id TEXT NOT NULL REFERENCES quests(quest_id),
  progress_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','COMPLETED','CLAIMED','EXPIRED')),
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  claimed_at INTEGER,
  PRIMARY KEY(user_id, quest_id)
);
CREATE TABLE story_arcs (
  arc_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  sequence_no INTEGER NOT NULL,
  content_version INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE story_events (
  event_id TEXT PRIMARY KEY,
  arc_id TEXT NOT NULL REFERENCES story_arcs(arc_id),
  sequence_no INTEGER NOT NULL,
  npc_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  trigger_json TEXT NOT NULL DEFAULT '{}',
  choices_json TEXT NOT NULL DEFAULT '[]',
  cooldown_seconds INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE(arc_id, sequence_no)
);
CREATE TABLE player_story_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  story_seed TEXT NOT NULL,
  current_arc_id TEXT REFERENCES story_arcs(arc_id),
  current_event_id TEXT REFERENCES story_events(event_id),
  state_json TEXT NOT NULL DEFAULT '{}',
  updated_at INTEGER NOT NULL
);
CREATE TABLE player_story_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  event_id TEXT NOT NULL REFERENCES story_events(event_id),
  choice_id TEXT,
  outcome_json TEXT NOT NULL DEFAULT '{}',
  triggered_at INTEGER NOT NULL
);
CREATE TABLE npc_catalog (
  npc_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  personality_json TEXT NOT NULL DEFAULT '{}',
  schedule_json TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE npc_relationships (
  user_id TEXT NOT NULL REFERENCES users(id),
  npc_id TEXT NOT NULL REFERENCES npc_catalog(npc_id),
  affinity INTEGER NOT NULL DEFAULT 0,
  trust INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'NEUTRAL',
  memory_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, npc_id)
);
CREATE TABLE world_events (
  event_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  event_type TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL,
  config_json TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE official_market_catalog (
  item_id TEXT PRIMARY KEY REFERENCES item_catalog(item_id),
  display_name TEXT NOT NULL,
  sell_price INTEGER NOT NULL DEFAULT 0 CHECK(sell_price >= 0),
  buyback_price INTEGER NOT NULL DEFAULT 0 CHECK(buyback_price >= 0),
  status TEXT NOT NULL DEFAULT 'AVAILABLE' CHECK(status IN ('AVAILABLE','LIMITED','OUT_OF_STOCK','UNAVAILABLE','EVENT_ONLY')),
  per_player_limit INTEGER NOT NULL DEFAULT 100,
  period_seconds INTEGER NOT NULL DEFAULT 86400,
  active_from INTEGER,
  active_until INTEGER,
  config_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
CREATE TABLE official_market_stock (
  item_id TEXT PRIMARY KEY REFERENCES official_market_catalog(item_id),
  stock_qty INTEGER NOT NULL DEFAULT 0 CHECK(stock_qty >= 0),
  buyback_budget INTEGER NOT NULL DEFAULT 0 CHECK(buyback_budget >= 0),
  daily_buyback_budget INTEGER NOT NULL DEFAULT 0 CHECK(daily_buyback_budget >= 0),
  updated_at INTEGER NOT NULL
);
CREATE TABLE official_market_buyback_rules (
  item_id TEXT PRIMARY KEY REFERENCES official_market_catalog(item_id),
  price_per_unit INTEGER NOT NULL CHECK(price_per_unit >= 0),
  remaining_budget INTEGER NOT NULL CHECK(remaining_budget >= 0),
  daily_budget INTEGER NOT NULL DEFAULT 0 CHECK(daily_budget >= 0),
  daily_quota INTEGER NOT NULL CHECK(daily_quota >= 0),
  remaining_quota INTEGER NOT NULL CHECK(remaining_quota >= 0),
  quality_rules_json TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  resets_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE official_market_player_limits (
  user_id TEXT NOT NULL REFERENCES users(id),
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  period_start INTEGER NOT NULL,
  quantity INTEGER NOT NULL CHECK(quantity >= 0),
  PRIMARY KEY(user_id,item_id,period_start)
);
CREATE TABLE official_market_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  side TEXT NOT NULL CHECK(side IN ('BUY','SELL')),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  unit_price INTEGER NOT NULL CHECK(unit_price >= 0),
  status TEXT NOT NULL CHECK(status IN ('PENDING','SETTLED','CANCELLED','FAILED')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE TABLE official_market_transactions (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES official_market_orders(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  side TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  unit_price INTEGER NOT NULL,
  total_coins INTEGER NOT NULL,
  market_config_version INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE market_economy_config (
  config_key TEXT NOT NULL,
  version INTEGER NOT NULL,
  config_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor_user_id TEXT,
  effective_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(config_key, version)
);
CREATE TABLE market_price_history (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  market_type TEXT NOT NULL CHECK(market_type IN ('OFFICIAL','P2P')),
  unit_price INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  transaction_id TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE p2p_listings (
  id TEXT PRIMARY KEY,
  seller_user_id TEXT NOT NULL REFERENCES users(id),
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  remaining_quantity INTEGER NOT NULL CHECK(remaining_quantity >= 0),
  unit_price INTEGER NOT NULL CHECK(unit_price > 0),
  status TEXT NOT NULL CHECK(status IN ('ACTIVE','RESERVED','SOLD','CANCELLED','EXPIRED','DISPUTED','FAILED')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE p2p_orders (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES p2p_listings(id),
  buyer_user_id TEXT NOT NULL REFERENCES users(id),
  seller_user_id TEXT NOT NULL REFERENCES users(id),
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  quantity INTEGER NOT NULL CHECK(quantity > 0),
  gross_coins INTEGER NOT NULL CHECK(gross_coins > 0),
  tax_coins INTEGER NOT NULL CHECK(tax_coins >= 0),
  net_coins INTEGER NOT NULL CHECK(net_coins >= 0),
  status TEXT NOT NULL CHECK(status IN ('PENDING','SETTLED','CANCELLED','DISPUTED','FAILED')),
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  settled_at INTEGER
);
CREATE TABLE p2p_escrows (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES p2p_listings(id),
  order_id TEXT REFERENCES p2p_orders(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  asset_type TEXT NOT NULL CHECK(asset_type IN ('ITEM','COIN')),
  item_id TEXT REFERENCES item_catalog(item_id),
  quantity INTEGER NOT NULL CHECK(quantity >= 0),
  coin_amount INTEGER NOT NULL CHECK(coin_amount >= 0),
  status TEXT NOT NULL CHECK(status IN ('LOCKED','SETTLED','RELEASED','FROZEN')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE p2p_transactions (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL UNIQUE REFERENCES p2p_orders(id),
  listing_id TEXT NOT NULL REFERENCES p2p_listings(id),
  buyer_user_id TEXT NOT NULL REFERENCES users(id),
  seller_user_id TEXT NOT NULL REFERENCES users(id),
  item_id TEXT NOT NULL REFERENCES item_catalog(item_id),
  quantity INTEGER NOT NULL,
  gross_coins INTEGER NOT NULL,
  tax_coins INTEGER NOT NULL,
  net_coins INTEGER NOT NULL,
  tax_bps INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE p2p_disputes (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES p2p_orders(id),
  opened_by TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL CHECK(status IN ('OPEN','UNDER_REVIEW','RESOLVED_BUYER','RESOLVED_SELLER','REJECTED')),
  decision TEXT,
  reviewed_by TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE TABLE premium_catalog (
  sku TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  stars_price INTEGER NOT NULL CHECK(stars_price > 0),
  entitlement_type TEXT NOT NULL,
  entitlement_payload TEXT NOT NULL DEFAULT '{}',
  active INTEGER NOT NULL DEFAULT 1,
  tradable INTEGER NOT NULL DEFAULT 0 CHECK(tradable = 0)
);
CREATE TABLE stars_purchase_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  sku TEXT NOT NULL REFERENCES premium_catalog(sku),
  invoice_payload TEXT NOT NULL UNIQUE,
  stars_amount INTEGER NOT NULL CHECK(stars_amount > 0),
  currency TEXT NOT NULL DEFAULT 'XTR' CHECK(currency = 'XTR'),
  status TEXT NOT NULL CHECK(status IN ('CREATED','PENDING','PAID','REFUNDED','FAILED','EXPIRED')),
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE TABLE stars_transactions (
  id TEXT PRIMARY KEY,
  purchase_order_id TEXT NOT NULL UNIQUE REFERENCES stars_purchase_orders(id),
  telegram_payment_charge_id TEXT NOT NULL UNIQUE,
  provider_payment_charge_id TEXT,
  currency TEXT NOT NULL CHECK(currency = 'XTR'),
  total_amount INTEGER NOT NULL CHECK(total_amount > 0),
  telegram_user_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE premium_entitlements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  sku TEXT NOT NULL REFERENCES premium_catalog(sku),
  source_order_id TEXT NOT NULL UNIQUE REFERENCES stars_purchase_orders(id),
  entitlement_json TEXT NOT NULL,
  granted_at INTEGER NOT NULL,
  expires_at INTEGER,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK(status IN ('ACTIVE','REVOKED'))
);
CREATE TABLE admin_users (
  telegram_user_id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK(role IN ('OWNER','ECONOMY_ADMIN','MODERATOR','SUPPORT','CONTENT_EDITOR')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE admin_audit_logs (
  id TEXT PRIMARY KEY,
  actor_telegram_id TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT,
  old_value_json TEXT,
  new_value_json TEXT,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE fraud_signals (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  signal_type TEXT NOT NULL,
  severity TEXT NOT NULL CHECK(severity IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','REVIEWING','DISMISSED','ACTIONED')),
  reviewed_by TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
CREATE TABLE analytics_events (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id),
  event_name TEXT NOT NULL,
  event_properties_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE TABLE player_safety_controls (
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  target_user_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK(action IN ('MUTE','BLOCK','REPORT')),
  reason TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(owner_user_id, target_user_id, action)
);
CREATE TABLE idempotency_records (
  idempotency_key TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  action_type TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE operating_expenses (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  category TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  currency TEXT NOT NULL CHECK(currency IN ('IDR','USD')),
  period_key TEXT NOT NULL,
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE tx_assertions (
  id TEXT PRIMARY KEY,
  ok INTEGER NOT NULL CHECK(ok = 1)
);
CREATE TABLE world_regions (
  region_id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
  unlock_level INTEGER NOT NULL DEFAULT 1 CHECK(unlock_level >= 1),
  unlock_reputation INTEGER NOT NULL DEFAULT 0, sequence_no INTEGER NOT NULL UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1))
);
CREATE TABLE player_regions (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  region_id TEXT NOT NULL REFERENCES world_regions(region_id),
  is_current INTEGER NOT NULL DEFAULT 0 CHECK(is_current IN (0,1)),
  unlocked_at INTEGER NOT NULL, PRIMARY KEY(user_id,region_id)
);
CREATE TABLE player_world_event_progress (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id TEXT NOT NULL REFERENCES world_events(event_id),
  contribution_count INTEGER NOT NULL DEFAULT 0 CHECK(contribution_count >= 0),
  claimed_at INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY(user_id,event_id)
);
CREATE TABLE player_legacy_records (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  prestige_level INTEGER NOT NULL CHECK(prestige_level >= 1), title TEXT NOT NULL,
  retained_state_json TEXT NOT NULL, created_at INTEGER NOT NULL,
  UNIQUE(user_id,prestige_level)
);
CREATE TABLE player_social_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  allow_visits INTEGER NOT NULL DEFAULT 1 CHECK(allow_visits IN (0,1)),
  leaderboard_opt_in INTEGER NOT NULL DEFAULT 1 CHECK(leaderboard_opt_in IN (0,1)),
  updated_at INTEGER NOT NULL
);
CREATE TABLE player_social_visits (
  id TEXT PRIMARY KEY,
  visitor_user_id TEXT NOT NULL REFERENCES users(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  visit_day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK(visitor_user_id<>owner_user_id),
  UNIQUE(visitor_user_id,owner_user_id,visit_day)
);
CREATE TABLE player_social_praises (
  id TEXT PRIMARY KEY,
  visitor_user_id TEXT NOT NULL REFERENCES users(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  praise_day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK(visitor_user_id<>owner_user_id),
  UNIQUE(visitor_user_id,owner_user_id,praise_day)
);
CREATE TABLE player_social_help (
  id TEXT PRIMARY KEY,
  helper_user_id TEXT NOT NULL REFERENCES users(id),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  help_kind TEXT NOT NULL CHECK(help_kind IN ('WATER','PEST')),
  help_day TEXT NOT NULL,
  target_plot_id TEXT NOT NULL REFERENCES plots(id),
  created_at INTEGER NOT NULL,
  CHECK(helper_user_id<>owner_user_id),
  UNIQUE(helper_user_id,owner_user_id,help_kind,help_day)
);
CREATE TABLE stars_payout_reports (
  id TEXT PRIMARY KEY,
  period_key TEXT NOT NULL,
  gross_stars INTEGER NOT NULL CHECK(gross_stars >= 0),
  net_amount_minor INTEGER NOT NULL CHECK(net_amount_minor > 0),
  currency TEXT NOT NULL CHECK(currency IN ('IDR','USD')),
  statement_reference TEXT NOT NULL UNIQUE,
  source_note TEXT NOT NULL DEFAULT '',
  recorded_by TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE telegram_initdata_replays (fingerprint TEXT PRIMARY KEY, telegram_id TEXT NOT NULL, created_at INTEGER NOT NULL);

CREATE INDEX idx_coin_ledger_user_time ON coin_ledger(user_id, created_at DESC);
CREATE INDEX idx_coin_ledger_category ON coin_ledger(category, created_at DESC);
CREATE INDEX idx_plots_user ON plots(user_id, slot_no);
CREATE INDEX idx_inventory_item ON inventory(item_id, quantity DESC);
CREATE INDEX idx_inventory_ledger_user_time ON inventory_ledger(user_id, created_at DESC);
CREATE INDEX idx_player_story_history ON player_story_events(user_id, event_id, triggered_at DESC);
CREATE INDEX idx_official_market_user_limit ON official_market_player_limits(user_id,period_start);
CREATE INDEX idx_market_price_history_item_time ON market_price_history(item_id, created_at DESC);
CREATE INDEX idx_p2p_active_listings ON p2p_listings(status, item_id, unit_price, created_at);
CREATE INDEX idx_operating_expenses_period ON operating_expenses(period_key, currency);
CREATE UNIQUE INDEX idx_player_regions_current ON player_regions(user_id) WHERE is_current=1;
CREATE INDEX idx_social_visits_owner_day ON player_social_visits(owner_user_id,visit_day);
CREATE INDEX idx_social_help_owner_day ON player_social_help(owner_user_id,help_day);
CREATE INDEX idx_stars_payout_reports_period ON stars_payout_reports(period_key, currency);
CREATE INDEX idx_telegram_initdata_replays_created_at ON telegram_initdata_replays(created_at);

CREATE TRIGGER prevent_coin_ledger_update BEFORE UPDATE ON coin_ledger BEGIN SELECT RAISE(ABORT, 'coin_ledger is append-only'); END;
CREATE TRIGGER prevent_coin_ledger_delete BEFORE DELETE ON coin_ledger BEGIN SELECT RAISE(ABORT, 'coin_ledger is append-only'); END;
CREATE TRIGGER prevent_inventory_ledger_update BEFORE UPDATE ON inventory_ledger BEGIN SELECT RAISE(ABORT, 'inventory_ledger is append-only'); END;
CREATE TRIGGER prevent_inventory_ledger_delete BEFORE DELETE ON inventory_ledger BEGIN SELECT RAISE(ABORT, 'inventory_ledger is append-only'); END;
