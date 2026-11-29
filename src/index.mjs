import { calcLevel, getCropState, calculateP2PTax, chooseHarvestQuality, randomInt, isValidIdempotencyKey, deterministicStoryChoice, isP2PPublicReady } from './core.mjs';
import { validateTelegramInitData, createSession, verifySession, telegramBotCall, verifyWebhookSecret } from './telegram.mjs';
import { selectDramaEvent } from './drama.mjs';
import { webFiles } from './web.mjs';
import { consumeRateLimit } from './rate-limit.mjs';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const now = () => Math.floor(Date.now() / 1000);
const uid = () => crypto.randomUUID();
const toRows = (result) => result?.results ?? [];
const one = (db, sql, ...params) => db.prepare(sql).bind(...params).first();
const all = async (db, sql, ...params) => toRows(await db.prepare(sql).bind(...params).all());
const stmt = (db, sql, ...params) => db.prepare(sql).bind(...params);
const assertion = (db, id) => stmt(db, 'INSERT INTO tx_assertions(id, ok) VALUES (?, CASE WHEN changes() = 1 THEN 1 ELSE 0 END)', `${id}:assert`);

class HttpError extends Error {
  constructor(status, message, details = undefined) { super(message); this.status = status; this.details = details; }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = env.APP_ORIGIN || origin || '*';
  return {
    'access-control-allow-origin': allowed,
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'Authorization,Content-Type,Idempotency-Key,X-Telegram-Bot-Api-Secret-Token',
    'access-control-max-age': '86400',
    'vary': 'Origin',
  };
}

async function bodyJSON(request) {
  const length = Number(request.headers.get('Content-Length') || 0);
  if (length > 65_536) throw new HttpError(413, 'Request body is too large.');
  try { return await request.json(); } catch { throw new HttpError(400, 'Invalid JSON body.'); }
}

function requireText(value, field, max = 160) {
  if (typeof value !== 'string' || value.trim().length < 1 || value.length > max) throw new HttpError(400, `${field} is invalid.`);
  return value.trim();
}

function requireInt(value, field, min = 1, max = 1_000_000) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < min || number > max) throw new HttpError(400, `${field} is invalid.`);
  return number;
}

function requireReason(value) { return requireText(value, 'reason', 500); }

async function requireIdempotency(db, userId, request, actionType) {
  const key = request.headers.get('Idempotency-Key');
  if (!isValidIdempotencyKey(key)) throw new HttpError(400, 'A valid Idempotency-Key header is required.');
  const existing = await one(db, 'SELECT user_id, action_type, response_json FROM idempotency_records WHERE idempotency_key = ?', key);
  if (existing) {
    if (existing.user_id !== userId || existing.action_type !== actionType) throw new HttpError(409, 'Idempotency key has already been used for another action.');
    return { key, cached: JSON.parse(existing.response_json) };
  }
  return { key, cached: null };
}

async function finishIdempotent(db, key, userId, actionType, response) {
  await db.prepare('INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)')
    .bind(key, userId, actionType, JSON.stringify(response), now()).run();
}

async function ensurePlayer(db, telegramUser, env = {}) {
  const timestamp = now();
  let user = await one(db, 'SELECT id, telegram_id FROM users WHERE telegram_id = ?', String(telegramUser.id));
  if (!user) {
    const userId = uid();
    const displayName = [telegramUser.first_name, telegramUser.last_name].filter(Boolean).join(' ').slice(0, 128) || 'Petani Baru';
    const storySeed = uid().replace(/-/g, '');
    const statements = [
      stmt(db, 'INSERT INTO users(id,telegram_id,created_at,last_seen_at,status) VALUES (?,?,?,?,\'ACTIVE\')', userId, String(telegramUser.id), timestamp, timestamp),
      stmt(db, 'INSERT INTO user_profiles(user_id,display_name,username,avatar_url,locale,timezone,updated_at) VALUES (?,?,?,?,?,?,?)', userId, displayName, telegramUser.username || null, telegramUser.photo_url || null, telegramUser.language_code || 'id', 'Asia/Jakarta', timestamp),
      stmt(db, 'INSERT INTO wallets(user_id,coins,reserved_coins,updated_at) VALUES (?,100,0,?)', userId, timestamp),
      stmt(db, 'INSERT INTO player_progress(user_id,xp,level,reputation,updated_at) VALUES (?,0,1,0,?)', userId, timestamp),
      stmt(db, 'INSERT INTO player_story_state(user_id,story_seed,current_arc_id,current_event_id,state_json,updated_at) VALUES (?,?,?,?,?,?)', userId, storySeed, 'banished-heir', 'opening-hu', JSON.stringify({ path: null, choices: [], cliffhanger: null }), timestamp),
      stmt(db, "INSERT INTO inventory(user_id,item_id,quantity,updated_at) VALUES (?, 'seed:wheat', 5, ?), (?, 'tool:watering-can', 1, ?)", userId, timestamp, userId, timestamp),
      stmt(db, "INSERT INTO npc_relationships(user_id,npc_id,affinity,trust,status,memory_json,updated_at) VALUES (?, 'hu', 5, 10, 'NEUTRAL', '[]', ?), (?, 'zhao', -5, 0, 'RIVAL', '[]', ?), (?, 'lin', 0, 0, 'NEUTRAL', '[]', ?), (?, 'wei', 0, 0, 'NEUTRAL', '[]', ?)", userId, timestamp, userId, timestamp, userId, timestamp, userId, timestamp),
      stmt(db, "INSERT INTO plots(id,user_id,slot_no,condition,updated_at) VALUES (?, ?, 0, 'EMPTY', ?), (?, ?, 1, 'EMPTY', ?), (?, ?, 2, 'EMPTY', ?), (?, ?, 3, 'EMPTY', ?), (?, ?, 4, 'EMPTY', ?), (?, ?, 5, 'EMPTY', ?)", uid(), userId, timestamp, uid(), userId, timestamp, uid(), userId, timestamp, uid(), userId, timestamp, uid(), userId, timestamp, uid(), userId, timestamp),
      stmt(db, 'INSERT OR IGNORE INTO player_quests(user_id,quest_id,progress_json,status,started_at) SELECT ?, quest_id, \'{}\', \'ACTIVE\', ? FROM quests WHERE quest_id IN (\'first-plant\',\'first-harvest\',\'market-seller\')', userId, timestamp),
    ];
    const welcomeTransactionId = 'welcome:' + userId;
    statements.push(
      stmt(db, "INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) VALUES (?,?,?,100,100,'WELCOME_GRANT','SYSTEM',NULL,?,?)", uid(), welcomeTransactionId, userId, welcomeTransactionId + ':coins', timestamp),
      stmt(db, "INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) VALUES (?,?,?,?,?,?,'WELCOME_GRANT',NULL,?,?)", uid(), welcomeTransactionId, userId, 'seed:wheat', 5, 5, welcomeTransactionId + ':seed-wheat', timestamp),
      stmt(db, "INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) VALUES (?,?,?,?,?,?,'WELCOME_GRANT',NULL,?,?)", uid(), welcomeTransactionId, userId, 'tool:watering-can', 1, 1, welcomeTransactionId + ':watering-can', timestamp),
    );
    await db.batch(statements);
    user = { id: userId, telegram_id: String(telegramUser.id) };
  } else {
    await db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(timestamp, user.id).run();
    await db.prepare('UPDATE user_profiles SET display_name = ?, username = ?, avatar_url = ?, updated_at = ? WHERE user_id = ?')
      .bind([telegramUser.first_name, telegramUser.last_name].filter(Boolean).join(' ').slice(0, 128) || 'Petani', telegramUser.username || null, telegramUser.photo_url || null, timestamp, user.id).run();
  }

  await db.prepare("INSERT OR IGNORE INTO player_regions(user_id,region_id,is_current,unlocked_at) SELECT ?,'golden-valley',1,? WHERE EXISTS (SELECT 1 FROM world_regions WHERE region_id='golden-valley')").bind(user.id, timestamp).run();
  await db.prepare('INSERT OR IGNORE INTO player_social_settings(user_id,allow_visits,leaderboard_opt_in,updated_at) VALUES (?,1,1,?)').bind(user.id, timestamp).run();

  const ownerIds = String(env.OWNER_TELEGRAM_IDS || '').split(',').map((v) => v.trim()).filter(Boolean);
  if (ownerIds.includes(String(telegramUser.id))) {
    await db.prepare("INSERT OR IGNORE INTO admin_users(telegram_user_id,role,active,created_at) VALUES (?,'OWNER',1,?)").bind(String(telegramUser.id), timestamp).run();
  }
  const admin = await one(db, 'SELECT role FROM admin_users WHERE telegram_user_id = ? AND active = 1', String(telegramUser.id));
  return { internalId: user.id, telegramId: String(telegramUser.id), role: admin?.role || 'PLAYER' };
}

async function enforceRateLimit(db, subjectKey, actionKey, limit, windowSeconds = 60) {
  const timestamp = now();
  const allowed = await consumeRateLimit(db, {
    subjectKey,
    actionKey,
    limit,
    windowSeconds,
    timestampSeconds: timestamp,
  });
  if (!allowed) {
    const retryAfterSeconds = windowSeconds - (timestamp % windowSeconds);
    throw new HttpError(429, 'Terlalu banyak permintaan. Coba kembali setelah jeda singkat.', { retryAfterSeconds });
  }
}

async function authTelegram(request, env) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new HttpError(503, 'Login Telegram belum dikonfigurasi di server.');
  if (typeof env.SESSION_SECRET !== 'string' || env.SESSION_SECRET.length < 32) {
    throw new HttpError(503, 'Sesi login belum dikonfigurasi dengan aman di server.');
  }
  const body = await bodyJSON(request);
  const initData = String(body.initData || '');
  let telegramUser;
  try {
    telegramUser = await validateTelegramInitData(initData, env.TELEGRAM_BOT_TOKEN);
  } catch {
    throw new HttpError(401, 'Data login Telegram tidak valid atau sudah kedaluwarsa. Buka ulang Mini App dari bot.');
  }
  const fingerprintBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(initData)));
  const fingerprint = Array.from(fingerprintBytes, (value) => value.toString(16).padStart(2, '0')).join('');
  const replayInsert = await env.DB.prepare('INSERT OR IGNORE INTO telegram_initdata_replays(fingerprint,telegram_id,created_at) VALUES (?,?,?)')
    .bind(fingerprint, telegramUser.id, now()).run();
  if (Number(replayInsert.meta?.changes || 0) !== 1) {
    throw new HttpError(409, 'Data login Telegram sudah digunakan. Buka ulang Mini App dari bot.');
  }
  const actor = await ensurePlayer(env.DB, telegramUser, env);
  const token = await createSession(actor, env.SESSION_SECRET);
  return json({ token, expiresIn: 43_200, actor: { id: actor.internalId, role: actor.role } });
}

async function authDev(request, env) {
  if (env.DEV_MODE !== true && env.DEV_MODE !== 'true') throw new HttpError(404, 'Not found.');
  const body = await bodyJSON(request);
  const requestedId = body.telegramId === undefined ? String(env.DEMO_TELEGRAM_ID || '1000001') : String(body.telegramId);
  if (!/^\d{1,20}$/.test(requestedId) || BigInt(requestedId) <= 0n) throw new HttpError(400, 'Demo Telegram ID is invalid.');
  const telegramUser = { id: requestedId, first_name: String(body.firstName || (requestedId === String(env.DEMO_TELEGRAM_ID || '1000001') ? 'Pemain Demo' : 'Pemain Uji')).slice(0,64), last_name: 'Farm', username: requestedId === String(env.DEMO_TELEGRAM_ID || '1000001') ? 'farm_demo' : null, language_code: 'id' };
  const actor = await ensurePlayer(env.DB, telegramUser, env);
  const token = await createSession(actor, env.SESSION_SECRET);
  return json({ token, expiresIn: 43_200, actor: { id: actor.internalId, role: actor.role } });
}

async function authenticate(request, env) {
  const header = request.headers.get('Authorization') || '';
  if (!header.startsWith('Bearer ')) throw new HttpError(401, 'Authentication required.');
  let claims;
  try { claims = await verifySession(header.slice(7), env.SESSION_SECRET); }
  catch (error) { throw new HttpError(401, error.message); }
  const user = await one(env.DB, 'SELECT u.id,u.telegram_id,u.status,p.display_name,p.username,p.avatar_url FROM users u JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?', claims.sub);
  if (!user || user.telegram_id !== String(claims.tid)) throw new HttpError(401, 'Session user not found.');
  if (user.status !== 'ACTIVE') throw new HttpError(403, 'Account is not active.');
  const admin = await one(env.DB, 'SELECT role FROM admin_users WHERE telegram_user_id=? AND active=1', user.telegram_id);
  return { ...user, telegram_id: String(user.telegram_id), role: admin?.role || 'PLAYER' };
}

function requireRole(actor, roles) {
  if (!roles.includes(actor.role)) throw new HttpError(403, 'Insufficient permission.');
}

async function logEvent(db, actorId, eventName, payload = {}) {
  await db.prepare('INSERT INTO analytics_events(id,user_id,event_name,event_properties_json,created_at) VALUES (?,?,?,?,?)')
    .bind(uid(), actorId || null, eventName, JSON.stringify(payload), now()).run();
}

async function getConfig(db, key, fallback) {
  const row = await one(db, 'SELECT config_json FROM market_economy_config WHERE config_key=? ORDER BY version DESC LIMIT 1', key);
  if (!row) return fallback;
  try { return JSON.parse(row.config_json); } catch { return fallback; }
}

async function idempotentResult(db, action) {
  if (action.cached) return json(action.cached);
  return null;
}

async function bootstrap(db, actor, env = {}) {
  const timestamp = now();
  const [profile, wallet, progress, rawPlots, inventoryRows, storyState, relationships, quests] = await Promise.all([
    one(db, 'SELECT display_name,username,avatar_url,locale,timezone,preferences_json FROM user_profiles WHERE user_id=?', actor.id),
    one(db, 'SELECT coins,reserved_coins FROM wallets WHERE user_id=?', actor.id),
    one(db, 'SELECT xp,level,reputation,prestige,legacy_points,title FROM player_progress WHERE user_id=?', actor.id),
    all(db, 'SELECT p.*,c.name AS crop_name,c.grow_duration_seconds,c.water_requirement,c.moisture_decay_rate,c.harvest_window_seconds,c.wither_after_seconds,pc.moisture,pc.soil_quality,pc.growth_seconds,pc.last_condition_check_at,pc.ready_at FROM plots p LEFT JOIN crop_catalog c ON c.crop_id=p.crop_id LEFT JOIN plot_conditions pc ON pc.plot_id=p.id WHERE p.user_id=? ORDER BY p.slot_no', actor.id),
    all(db, 'SELECT i.item_id,i.quantity,c.name,c.kind,c.tradable,c.premium FROM inventory i JOIN item_catalog c ON c.item_id=i.item_id WHERE i.user_id=? AND i.quantity>0 ORDER BY c.kind,c.name', actor.id),
    one(db, 'SELECT s.story_seed,s.current_arc_id,s.current_event_id,s.state_json,e.title,e.body,e.choices_json,n.name AS npc_name,n.npc_id FROM player_story_state s LEFT JOIN story_events e ON e.event_id=s.current_event_id LEFT JOIN npc_catalog n ON n.npc_id=e.npc_id WHERE s.user_id=?', actor.id),
    all(db, 'SELECT r.npc_id,n.name,n.role,r.affinity,r.trust,r.status,r.memory_json FROM npc_relationships r JOIN npc_catalog n ON n.npc_id=r.npc_id WHERE r.user_id=?', actor.id),
    all(db, 'SELECT q.quest_id,q.title,q.description,q.requirements_json,q.reward_json,pq.status,pq.progress_json FROM player_quests pq JOIN quests q ON q.quest_id=pq.quest_id WHERE pq.user_id=?', actor.id),
  ]);
  await db.prepare("INSERT OR IGNORE INTO player_regions(user_id,region_id,is_current,unlocked_at) SELECT ?,'golden-valley',1,? WHERE EXISTS (SELECT 1 FROM world_regions WHERE region_id='golden-valley')").bind(actor.id, timestamp).run();
  const world = await getWorldProgression(db, actor.id);
  const [buildings, animals, buildingCatalog, animalCatalog] = await Promise.all([
    all(db, 'SELECT b.id,b.building_type,b.level,b.state_json,b.updated_at,c.name,c.description,c.base_cost,c.max_level,c.unlock_level,c.capacity_per_level FROM buildings b JOIN building_catalog c ON c.building_type=b.building_type WHERE b.user_id=? ORDER BY c.base_cost', actor.id),
    all(db, 'SELECT a.id,a.animal_type,a.level,a.health,a.last_fed_at,a.state_json,a.created_at,c.name,c.description,c.coin_cost,c.required_building,c.product_item_id,c.production_seconds,c.feed_item_id,p.name AS product_name,f.name AS feed_name FROM animal_assets a JOIN animal_catalog c ON c.animal_type=a.animal_type JOIN item_catalog p ON p.item_id=c.product_item_id JOIN item_catalog f ON f.item_id=c.feed_item_id WHERE a.user_id=? ORDER BY a.created_at', actor.id),
    all(db, 'SELECT * FROM building_catalog WHERE active=1 ORDER BY base_cost'),
    all(db, 'SELECT c.*,b.capacity_per_level,b.name AS building_name FROM animal_catalog c JOIN building_catalog b ON b.building_type=c.required_building WHERE c.active=1 ORDER BY c.coin_cost'),
  ]);
  const plots = rawPlots.map((plot) => {
    const crop = plot.crop_id ? {
      crop_id: plot.crop_id, grow_duration_seconds: plot.grow_duration_seconds,
      water_requirement: plot.water_requirement, moisture_decay_rate: plot.moisture_decay_rate,
      harvest_window_seconds: plot.harvest_window_seconds, wither_after_seconds: plot.wither_after_seconds,
    } : null;
    const state = crop ? getCropState(plot, crop, timestamp) : getCropState(null, null, timestamp);
    return {
      id: plot.id, slot_no: plot.slot_no, crop_id: plot.crop_id, crop_name: plot.crop_name,
      planted_at: plot.planted_at, last_watered_at: plot.last_watered_at,
      moisture: state.moisture || 0, stage: state.stage, progress: state.progress,
      condition: state.condition, can_harvest: state.canHarvest, seconds_to_ready: state.secondsToReady || 0,
    };
  });
  let story = null;
  if (storyState) {
    let choices = [];
    try { choices = JSON.parse(storyState.choices_json || '[]'); } catch { choices = []; }
    let state = {};
    try { state = JSON.parse(storyState.state_json || '{}'); } catch { state = {}; }
    story = { arc_id: storyState.current_arc_id, event_id: storyState.current_event_id, title: storyState.title, body: storyState.body, npc: storyState.npc_name, npc_id: storyState.npc_id, choices, state, signature: deterministicStoryChoice(storyState.story_seed, storyState.current_event_id || 'none', state) };
  }
  const catalog = await all(db, "SELECT c.item_id,c.display_name,c.sell_price,c.buyback_price,c.status,c.per_player_limit,c.period_seconds,s.stock_qty,s.daily_buyback_budget,b.price_per_unit,b.remaining_budget,b.remaining_quota FROM official_market_catalog c LEFT JOIN official_market_stock s ON s.item_id=c.item_id LEFT JOIN official_market_buyback_rules b ON b.item_id=c.item_id WHERE c.status<>'UNAVAILABLE' ORDER BY c.display_name");
  const [p2pListings,p2pOrders] = await Promise.all([
    all(db, "SELECT l.id,l.seller_user_id,l.item_id,i.name AS item_name,l.quantity,l.remaining_quantity,l.unit_price,l.expires_at,u.display_name AS seller_name FROM p2p_listings l JOIN item_catalog i ON i.item_id=l.item_id JOIN user_profiles u ON u.user_id=l.seller_user_id WHERE l.status='ACTIVE' AND l.expires_at>? AND NOT EXISTS (SELECT 1 FROM player_safety_controls ps WHERE ps.owner_user_id=? AND ps.target_user_id=l.seller_user_id AND ps.action='BLOCK') ORDER BY l.created_at DESC LIMIT 20", timestamp, actor.id),
    all(db, "SELECT o.id,o.listing_id,o.buyer_user_id,o.seller_user_id,o.item_id,i.name AS item_name,o.quantity,o.gross_coins,o.tax_coins,o.net_coins,o.status,o.created_at,o.settles_at,o.settled_at,d.status AS dispute_status FROM p2p_orders o JOIN item_catalog i ON i.item_id=o.item_id LEFT JOIN p2p_disputes d ON d.order_id=o.id WHERE o.buyer_user_id=? OR o.seller_user_id=? ORDER BY o.created_at DESC LIMIT 20", actor.id, actor.id),
  ]);
  const p2pEnabled = await isP2PPublicEnabled(db);
  const adminRole = actor.role;
  const level = calcLevel(progress?.xp || 0);
  return {
    profile, wallet, progress: { ...progress, ...level }, plots, inventory: inventoryRows,
    village: {
      buildings,
      animals: animals.map((animal) => { let state = {}; try { state = JSON.parse(animal.state_json || '{}'); } catch { state = {}; } return { ...animal, next_product_at: Number(state.next_product_at || 0), can_collect: Number(state.next_product_at || 0) > 0 && Number(state.next_product_at || 0) <= timestamp }; }),
      buildingCatalog,
      animalCatalog,
    },
    story, relationships, quests, world, officialMarket: catalog,
    p2p: { listings: p2pListings, orders: p2pOrders, publicEnabled: p2pEnabled, stagingEnabled: env.P2P_STAGING_ENABLED === true || env.P2P_STAGING_ENABLED === 'true', stagingNotice: !p2pEnabled },
    serverTime: timestamp, admin: { role: adminRole, allowed: adminRole !== 'PLAYER' },
    settings: { quality: 'BALANCED', reduceMotion: false, disableParallax: false, silent: false },
  };
}

async function isP2PPublicEnabled(db) {
  // Public P2P is gated on verified policy, moderation AND reversible dispute settlement.
  const [requested, policy, moderation, disputeResolution, paused] = await Promise.all([
    getConfig(db, 'p2p_public_enabled', false),
    getConfig(db, 'p2p_policy_approved', false),
    getConfig(db, 'p2p_moderation_ready', false),
    getConfig(db, 'p2p_dispute_resolution_ready', false),
    getConfig(db, 'p2p_emergency_paused', false),
  ]);
  return isP2PPublicReady({
    requested,
    policyApproved: policy,
    moderationReady: moderation,
    disputeResolutionReady: disputeResolution,
    emergencyPaused: paused,
  });
}

async function requireP2PAccess(db, env) {
  const publicOn = await isP2PPublicEnabled(db);
  const stagingOn = env.P2P_STAGING_ENABLED === true || env.P2P_STAGING_ENABLED === 'true';
  if (!publicOn && !stagingOn) throw new HttpError(403, 'P2P is disabled pending policy review and moderation readiness.');
  return { publicOn, stagingOn };
}

async function updateQuestProgress(db, actor, questId, amount = 1) {
  const row = await one(db, 'SELECT progress_json,status FROM player_quests WHERE user_id=? AND quest_id=?', actor.id, questId);
  if (!row || row.status !== 'ACTIVE') return;
  let progress = {};
  try { progress = JSON.parse(row.progress_json); } catch { progress = {}; }
  progress.count = Number(progress.count || 0) + amount;
  const definition = await one(db, 'SELECT requirements_json FROM quests WHERE quest_id=?', questId);
  const requirements = definition ? JSON.parse(definition.requirements_json) : {};
  const complete = progress.count >= Number(requirements.count || 1);
  await db.prepare('UPDATE player_quests SET progress_json=?,status=?,completed_at=? WHERE user_id=? AND quest_id=?')
    .bind(JSON.stringify(progress), complete ? 'COMPLETED' : 'ACTIVE', complete ? now() : null, actor.id, questId).run();
}

async function plantCrop(request, env, actor, plotId) {
  const body = await bodyJSON(request);
  const cropId = requireText(body.cropId, 'cropId', 50);
  const action = await requireIdempotency(env.DB, actor.id, request, 'PLANT');
  if (action.cached) return json(action.cached);
  const crop = await one(env.DB, 'SELECT * FROM crop_catalog WHERE crop_id=? AND active=1', cropId);
  if (!crop) throw new HttpError(404, 'Benih tidak ditemukan.');
  const plot = await one(env.DB, 'SELECT id,crop_id FROM plots WHERE id=? AND user_id=?', plotId, actor.id);
  if (!plot) throw new HttpError(404, 'Petak kebun tidak ditemukan.');
  if (plot.crop_id) throw new HttpError(409, 'Petak ini masih ditempati tanaman.');
  const timestamp = now();
  const result = { ok: true, plotId, cropId, cropName: crop.name, plantedAt: timestamp };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE inventory SET quantity=quantity-1,updated_at=? WHERE user_id=? AND item_id=? AND quantity>=1', timestamp, actor.id, crop.seed_item_id),
    assertion(env.DB, `${action.key}:seed`),
    stmt(env.DB, "UPDATE plots SET crop_id=?,planted_at=?,last_watered_at=NULL,harvested_at=NULL,condition='HEALTHY',quality_bonus=0,updated_at=? WHERE id=? AND user_id=? AND crop_id IS NULL", cropId, timestamp, timestamp, plotId, actor.id),
    assertion(env.DB, `${action.key}:plot`),
    stmt(env.DB, 'INSERT INTO plot_conditions(plot_id,moisture,soil_quality,pest_level,last_condition_check_at,growth_seconds,ready_at) VALUES (?,70,50,0,?,0,NULL) ON CONFLICT(plot_id) DO UPDATE SET moisture=70,last_condition_check_at=excluded.last_condition_check_at,growth_seconds=0,ready_at=NULL', plotId, timestamp),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'PLANT_SEED\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), action.key, actor.id, crop.seed_item_id, -1, plotId, `${action.key}:inv`, timestamp, actor.id, crop.seed_item_id),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'PLANT', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await updateQuestProgress(env.DB, actor, 'first-plant', 1);
  await logEvent(env.DB, actor.id, 'crop_planted', { cropId });
  return json(result);
}

async function waterPlot(request,env,actor,plotId){
 const action=await requireIdempotency(env.DB,actor.id,request,'WATER');if(action.cached)return json(action.cached);
 const timestamp=now();
 const plot=await one(env.DB,'SELECT p.*,pc.moisture,pc.soil_quality,pc.growth_seconds,pc.last_condition_check_at,pc.ready_at,c.name,c.grow_duration_seconds,c.water_requirement,c.moisture_decay_rate,c.harvest_window_seconds,c.wither_after_seconds FROM plots p JOIN crop_catalog c ON c.crop_id=p.crop_id LEFT JOIN plot_conditions pc ON pc.plot_id=p.id WHERE p.id=? AND p.user_id=? AND p.crop_id IS NOT NULL',plotId,actor.id);
 if(!plot)throw new HttpError(404,'Tidak ada tanaman yang perlu disiram di petak ini.');
 const current=getCropState(plot,plot,timestamp);if(current.condition==='WITHERED')throw new HttpError(409,'Tanaman sudah layu dan perlu dipulihkan melalui item atau NPC.');
 const afterWater=getCropState({...plot,moisture:100,last_condition_check_at:timestamp,growth_seconds:current.growthSeconds,ready_at:current.readyAt},plot,timestamp);
 const result={ok:true,plotId,wateredAt:timestamp,moisture:100,progress:current.progress,secondsToReady:afterWater.secondsToReady};
 await env.DB.batch([
  stmt(env.DB,"UPDATE plots SET last_watered_at=?,condition='HEALTHY',quality_bonus=MIN(100,quality_bonus+5),updated_at=? WHERE id=? AND user_id=? AND crop_id IS NOT NULL",timestamp,timestamp,plotId,actor.id),
  assertion(env.DB,action.key+':water'),
  stmt(env.DB,'INSERT INTO plot_conditions(plot_id,moisture,soil_quality,pest_level,last_condition_check_at,growth_seconds,ready_at) VALUES (?,100,50,0,?,?,?) ON CONFLICT(plot_id) DO UPDATE SET moisture=100,last_condition_check_at=excluded.last_condition_check_at,growth_seconds=excluded.growth_seconds,ready_at=excluded.ready_at',plotId,timestamp,current.growthSeconds,current.readyAt),
  stmt(env.DB,'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)',action.key,actor.id,'WATER',JSON.stringify(result),timestamp),
  stmt(env.DB,'DELETE FROM tx_assertions WHERE id LIKE ?',action.key+'%')
 ]);
 await logEvent(env.DB,actor.id,'crop_watered',{plotId});return json(result);
}
async function harvestPlot(request, env, actor, plotId) {
  const action = await requireIdempotency(env.DB, actor.id, request, 'HARVEST');
  if (action.cached) return json(action.cached);
  const plot = await one(env.DB, 'SELECT p.*,pc.moisture,pc.soil_quality,pc.growth_seconds,pc.last_condition_check_at,pc.ready_at,c.* FROM plots p JOIN crop_catalog c ON c.crop_id=p.crop_id LEFT JOIN plot_conditions pc ON pc.plot_id=p.id WHERE p.id=? AND p.user_id=?', plotId, actor.id);
  if (!plot) throw new HttpError(404, 'Tanaman tidak ditemukan.');
  const state = getCropState(plot, plot, now());
  if (!state.canHarvest) throw new HttpError(409, state.condition === 'WITHERED' ? 'Tanaman sudah layu dan tidak dapat dipanen.' : 'Tanaman belum siap dipanen.', { stage: state.stage, progress: state.progress, secondsToReady: state.secondsToReady });
  const quantity = randomInt(plot.min_yield, plot.max_yield);
  const quality = chooseHarvestQuality({ moisture: state.moisture, cropRequirement: plot.water_requirement, watered: Number(plot.last_watered_at || 0) > Number(plot.planted_at || 0), soilQuality: plot.soil_quality || 50 });
  const xp = Number(plot.experience_reward || 0);
  const timestamp = now();
  const progress = await one(env.DB, 'SELECT xp FROM player_progress WHERE user_id=?', actor.id);
  const nextXp = Number(progress?.xp || 0) + xp;
  const nextLevel = calcLevel(nextXp);
  const result = { ok: true, plotId, cropId: plot.crop_id, cropName: plot.name, itemId: plot.harvest_item_id, quantity, quality, xp, level: nextLevel.level, harvestedAt: timestamp };
  await env.DB.batch([
    stmt(env.DB, "UPDATE plots SET crop_id=NULL,planted_at=NULL,last_watered_at=NULL,harvested_at=?,condition='EMPTY',quality_bonus=0,updated_at=? WHERE id=? AND user_id=? AND crop_id=? AND planted_at=? AND condition<>'WITHERED'", timestamp, timestamp, plotId, actor.id, plot.crop_id, plot.planted_at),
    assertion(env.DB, `${action.key}:plot`),
    stmt(env.DB, 'INSERT INTO inventory(user_id,item_id,quantity,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=inventory.quantity+excluded.quantity,updated_at=excluded.updated_at', actor.id, plot.harvest_item_id, quantity, timestamp),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'HARVEST\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), action.key, actor.id, plot.harvest_item_id, quantity, plotId, `${action.key}:inventory`, timestamp, actor.id, plot.harvest_item_id),
    stmt(env.DB, 'INSERT INTO harvest_lots(id,user_id,crop_id,quantity,quality,source_plot_id,created_at) VALUES (?,?,?,?,?,?,?)', uid(), actor.id, plot.crop_id, quantity, quality, plotId, timestamp),
    stmt(env.DB, 'UPDATE player_progress SET xp=?,level=?,updated_at=? WHERE user_id=?', nextXp, nextLevel.level, timestamp, actor.id),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'HARVEST', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await updateQuestProgress(env.DB, actor, 'first-harvest', 1);
  await logEvent(env.DB, actor.id, 'crop_harvested', { cropId: plot.crop_id, quantity, quality });
  return json(result);
}

async function officialMarketBuy(request, env, actor) {
  const body = await bodyJSON(request);
  const itemId = requireText(body.itemId, 'itemId', 80);
  const quantity = requireInt(body.quantity ?? 1, 'quantity', 1, 100);
  const action = await requireIdempotency(env.DB, actor.id, request, 'OFFICIAL_BUY');
  if (action.cached) return json(action.cached);
  const [item, market, paused] = await Promise.all([
    one(env.DB, 'SELECT * FROM item_catalog WHERE item_id=? AND active=1 AND premium=0', itemId),
    one(env.DB, 'SELECT c.*,s.stock_qty,s.item_id AS stock_item_id FROM official_market_catalog c JOIN official_market_stock s ON s.item_id=c.item_id WHERE c.item_id=?', itemId),
    getConfig(env.DB, 'official_market_paused', false),
  ]);
  if (paused === true) throw new HttpError(503, 'Pasar Resmi sedang dijeda oleh pengelola.');
  if (!item || !market || !['AVAILABLE','LIMITED'].includes(market.status)) throw new HttpError(404, 'Barang sedang tidak tersedia.');
  if (Number(market.sell_price) < 1) throw new HttpError(409, 'Barang ini tidak dijual di Pasar Resmi.');
  if (Number(market.stock_qty) < quantity) throw new HttpError(409, 'Stok Pasar Resmi tidak mencukupi.');
  const total = Number(market.sell_price) * quantity;
  if (!Number.isSafeInteger(total) || total < 1) throw new HttpError(400, 'Total harga tidak valid.');
  const timestamp = now();
  if (market.active_from && timestamp < Number(market.active_from)) throw new HttpError(409, 'Periode penjualan belum dimulai.');
  if (market.active_until && timestamp >= Number(market.active_until)) throw new HttpError(409, 'Periode penjualan telah berakhir.');
  const periodSeconds = Math.max(60, Number(market.period_seconds) || 86400);
  const periodStart = Math.floor(timestamp / periodSeconds) * periodSeconds;
  const orderId = uid();
  const result = { ok: true, orderId, itemId, itemName: market.display_name, quantity, unitPrice: market.sell_price, totalCoins: total };
  const transactionId = uid();
  await env.DB.batch([
    stmt(env.DB, 'INSERT INTO official_market_player_limits(user_id,item_id,period_start,quantity) VALUES (?,?,?,?) ON CONFLICT(user_id,item_id,period_start) DO UPDATE SET quantity=official_market_player_limits.quantity+excluded.quantity WHERE official_market_player_limits.quantity+excluded.quantity<=?', actor.id, itemId, periodStart, quantity, Number(market.per_player_limit || 100)),
    assertion(env.DB, `${action.key}:player-limit`),
    stmt(env.DB, 'UPDATE wallets SET coins=coins-?,updated_at=? WHERE user_id=? AND coins-reserved_coins>=?', total, timestamp, actor.id, total),
    assertion(env.DB, `${action.key}:wallet`),
    stmt(env.DB, 'UPDATE official_market_stock SET stock_qty=stock_qty-?,updated_at=? WHERE item_id=? AND stock_qty>=?', quantity, timestamp, itemId, quantity),
    assertion(env.DB, `${action.key}:stock`),
    stmt(env.DB, 'INSERT INTO inventory(user_id,item_id,quantity,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=inventory.quantity+excluded.quantity,updated_at=excluded.updated_at', actor.id, itemId, quantity, timestamp),
    stmt(env.DB, 'INSERT INTO official_market_orders(id,user_id,item_id,side,quantity,unit_price,status,idempotency_key,created_at,settled_at) VALUES (?,?,?,\'BUY\',?, ?,\'SETTLED\',?,?,?)', orderId, actor.id, itemId, quantity, market.sell_price, action.key, timestamp, timestamp),
    stmt(env.DB, 'INSERT INTO official_market_transactions(id,order_id,user_id,item_id,side,quantity,unit_price,total_coins,market_config_version,created_at) VALUES (?,?,?, ?,\'BUY\',?,?,?,?,?)', transactionId, orderId, actor.id, itemId, quantity, market.sell_price, total, market.config_version, timestamp),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'OFFICIAL_BUY\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), transactionId, actor.id, itemId, quantity, orderId, `${action.key}:inv`, timestamp, actor.id, itemId),
    stmt(env.DB, 'INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) SELECT ?,?,?,?,coins,\'OFFICIAL_MARKET_SINK\',\'OFFICIAL_MARKET\',?,?,? FROM wallets WHERE user_id=?', uid(), transactionId, actor.id, -total, orderId, `${action.key}:coin`, timestamp, actor.id),
    stmt(env.DB, 'INSERT INTO market_price_history(id,item_id,market_type,unit_price,quantity,transaction_id,created_at) VALUES (?,?,\'OFFICIAL\',?,?,?,?)', uid(), itemId, market.sell_price, quantity, transactionId, timestamp),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'OFFICIAL_BUY', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await logEvent(env.DB, actor.id, 'official_market_buy', { itemId, quantity, total });
  return json(result);
}

async function officialMarketSell(request, env, actor) {
  const body = await bodyJSON(request);
  const itemId = requireText(body.itemId, 'itemId', 80);
  const quantity = requireInt(body.quantity, 'quantity', 1, 10_000);
  const action = await requireIdempotency(env.DB, actor.id, request, 'OFFICIAL_SELL');
  if (action.cached) return json(action.cached);
  const [initialMarket, item, paused] = await Promise.all([
    one(env.DB, 'SELECT c.*,b.price_per_unit,b.remaining_budget,b.daily_budget,b.remaining_quota,b.resets_at,s.buyback_budget,s.daily_buyback_budget FROM official_market_catalog c JOIN official_market_buyback_rules b ON b.item_id=c.item_id JOIN official_market_stock s ON s.item_id=c.item_id WHERE c.item_id=? AND b.active=1', itemId),
    one(env.DB, 'SELECT name,kind,tradable,premium FROM item_catalog WHERE item_id=? AND active=1', itemId),
    getConfig(env.DB, 'official_market_paused', false),
  ]);
  if (paused === true) throw new HttpError(503, 'Pasar Resmi sedang dijeda oleh pengelola.');
  if (!initialMarket || !item || Number(item.premium) === 1 || Number(item.tradable) !== 1) throw new HttpError(404, 'Barang ini tidak sedang dibeli oleh Pasar Resmi.');
  const timestamp = now();
  if (Number(initialMarket.resets_at) <= timestamp) {
    await env.DB.batch([
      stmt(env.DB, 'UPDATE official_market_buyback_rules SET remaining_quota=daily_quota,resets_at=?,updated_at=? WHERE item_id=? AND active=1 AND resets_at<=?', timestamp + 86400, timestamp, itemId, timestamp),
      stmt(env.DB, 'UPDATE official_market_stock SET daily_buyback_budget=(SELECT daily_budget FROM official_market_buyback_rules WHERE item_id=?),updated_at=? WHERE item_id=? AND EXISTS (SELECT 1 FROM official_market_buyback_rules WHERE item_id=? AND resets_at=?)', itemId, timestamp, itemId, itemId, timestamp + 86400),
    ]);
  }
  const market = await one(env.DB, 'SELECT c.*,b.price_per_unit,b.remaining_budget,b.daily_budget,b.remaining_quota,b.resets_at,s.buyback_budget,s.daily_buyback_budget FROM official_market_catalog c JOIN official_market_buyback_rules b ON b.item_id=c.item_id JOIN official_market_stock s ON s.item_id=c.item_id WHERE c.item_id=? AND b.active=1', itemId);
  const price = Number(market.price_per_unit);
  const total = price * quantity;
  if (price < 1 || !Number.isSafeInteger(total)) throw new HttpError(409, 'Harga buyback belum tersedia.');
  if (Number(market.remaining_budget) < total || Number(market.buyback_budget) < total || Number(market.daily_buyback_budget) < total || Number(market.remaining_quota) < quantity) throw new HttpError(409, 'Kuota atau anggaran buyback hari ini telah habis.');
  const orderId = uid();
  const transactionId = uid();
  const result = { ok: true, orderId, itemId, itemName: item.name, quantity, unitPrice: price, totalCoins: total };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE inventory SET quantity=quantity-?,updated_at=? WHERE user_id=? AND item_id=? AND quantity>=?', quantity, timestamp, actor.id, itemId, quantity),
    assertion(env.DB, `${action.key}:inventory`),
    stmt(env.DB, 'UPDATE official_market_buyback_rules SET remaining_budget=remaining_budget-?,remaining_quota=remaining_quota-?,updated_at=? WHERE item_id=? AND active=1 AND remaining_budget>=? AND remaining_quota>=?', total, quantity, timestamp, itemId, total, quantity),
    assertion(env.DB, `${action.key}:budget`),
    stmt(env.DB, 'UPDATE official_market_stock SET buyback_budget=buyback_budget-?,daily_buyback_budget=daily_buyback_budget-?,stock_qty=stock_qty+?,updated_at=? WHERE item_id=? AND buyback_budget>=? AND daily_buyback_budget>=?', total, total, quantity, timestamp, itemId, total, total),
    assertion(env.DB, `${action.key}:daily-budget`),
    stmt(env.DB, 'UPDATE wallets SET coins=coins+?,updated_at=? WHERE user_id=?', total, timestamp, actor.id),
    assertion(env.DB, `${action.key}:wallet`),
    stmt(env.DB, 'INSERT INTO official_market_orders(id,user_id,item_id,side,quantity,unit_price,status,idempotency_key,created_at,settled_at) VALUES (?,?,?,\'SELL\',?, ?,\'SETTLED\',?,?,?)', orderId, actor.id, itemId, quantity, price, action.key, timestamp, timestamp),
    stmt(env.DB, 'INSERT INTO official_market_transactions(id,order_id,user_id,item_id,side,quantity,unit_price,total_coins,market_config_version,created_at) VALUES (?,?,?, ?,\'SELL\',?,?,?,?,?)', transactionId, orderId, actor.id, itemId, quantity, price, total, market.config_version, timestamp),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'OFFICIAL_SELL\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), transactionId, actor.id, itemId, -quantity, orderId, `${action.key}:inv`, timestamp, actor.id, itemId),
    stmt(env.DB, 'INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) SELECT ?,?,?,?,coins,\'OFFICIAL_MARKET_BUYBACK\',\'OFFICIAL_MARKET\',?,?,? FROM wallets WHERE user_id=?', uid(), transactionId, actor.id, total, orderId, `${action.key}:coin`, timestamp, actor.id),
    stmt(env.DB, 'INSERT INTO market_price_history(id,item_id,market_type,unit_price,quantity,transaction_id,created_at) VALUES (?,?,\'OFFICIAL\',?,?,?,?)', uid(), itemId, price, quantity, transactionId, timestamp),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'OFFICIAL_SELL', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await updateQuestProgress(env.DB, actor, 'market-seller', 1);
  await logEvent(env.DB, actor.id, 'official_market_sell', { itemId, quantity, total });
  return json(result);
}

async function createP2PListing(request, env, actor) {
  await requireP2PAccess(env.DB, env);
  const body = await bodyJSON(request);
  const itemId = requireText(body.itemId, 'itemId', 80);
  const quantity = requireInt(body.quantity, 'quantity', 1, 10_000);
  const price = requireInt(body.unitPrice, 'unitPrice', 1, 1_000_000_000);
  const durationHours = requireInt(body.durationHours ?? 24, 'durationHours', 1, 168);
  const action = await requireIdempotency(env.DB, actor.id, request, 'P2P_LIST');
  if (action.cached) return json(action.cached);
  const item = await one(env.DB, 'SELECT name,kind,tradable,premium FROM item_catalog WHERE item_id=? AND active=1', itemId);
  if (!item || Number(item.tradable) !== 1 || Number(item.premium) === 1) throw new HttpError(400, 'Item ini tidak dapat diperdagangkan di P2P.');
  const timestamp = now();
  const listingId = uid();
  const result = { ok: true, listingId, itemId, itemName: item.name, quantity, unitPrice: price, expiresAt: timestamp + durationHours * 3600 };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE inventory SET quantity=quantity-?,updated_at=? WHERE user_id=? AND item_id=? AND quantity>=?', quantity, timestamp, actor.id, itemId, quantity),
    assertion(env.DB, `${action.key}:inventory`),
    stmt(env.DB, "INSERT INTO p2p_listings(id,seller_user_id,item_id,quantity,remaining_quantity,unit_price,status,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?,'ACTIVE',?,?,?)", listingId, actor.id, itemId, quantity, quantity, price, result.expiresAt, timestamp, timestamp),
    stmt(env.DB, "INSERT INTO p2p_escrows(id,listing_id,owner_user_id,asset_type,item_id,quantity,coin_amount,status,created_at,updated_at) VALUES (?,?,?,'ITEM',?,?,0,'LOCKED',?,?)", uid(), listingId, actor.id, itemId, quantity, timestamp, timestamp),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'P2P_ESCROW_LOCK\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), action.key, actor.id, itemId, -quantity, listingId, `${action.key}:inv`, timestamp, actor.id, itemId),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'P2P_LIST', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await logEvent(env.DB, actor.id, 'p2p_listing_created', { itemId, quantity, price });
  return json(result);
}

const P2P_DEFAULT_SETTLEMENT_HOLD_SECONDS = 86_400;

async function getP2PSettlementHoldSeconds(db) {
  const configured = Number(await getConfig(db, 'p2p_settlement_hold_seconds', P2P_DEFAULT_SETTLEMENT_HOLD_SECONDS));
  if (!Number.isSafeInteger(configured) || configured < 3_600 || configured > 604_800) return P2P_DEFAULT_SETTLEMENT_HOLD_SECONDS;
  return configured;
}

async function settleP2POrder(db, orderId, timestamp = now(), expectedStatus = 'PENDING', extraStatements = []) {
  if (!['PENDING','DISPUTED'].includes(expectedStatus)) throw new TypeError('Unsupported P2P order status for settlement.');
  const order = await one(db, 'SELECT * FROM p2p_orders WHERE id=? AND status=?', orderId, expectedStatus);
  if (!order) throw new HttpError(409, 'Order tidak lagi menunggu settlement.');
  if (order.buyer_user_id === order.seller_user_id) throw new HttpError(409, 'Order P2P tidak boleh memperdagangkan akun yang sama.');

  const escrowStatus = expectedStatus === 'DISPUTED' ? 'FROZEN' : 'LOCKED';
  const [itemEscrow, coinEscrow] = await Promise.all([
    one(db, "SELECT * FROM p2p_escrows WHERE order_id=? AND asset_type='ITEM' AND status=?", orderId, escrowStatus),
    one(db, "SELECT * FROM p2p_escrows WHERE order_id=? AND asset_type='COIN' AND status=?", orderId, escrowStatus),
  ]);
  if (!itemEscrow || !coinEscrow
      || itemEscrow.owner_user_id !== order.seller_user_id
      || itemEscrow.item_id !== order.item_id
      || Number(itemEscrow.quantity) !== Number(order.quantity)
      || coinEscrow.owner_user_id !== order.buyer_user_id
      || Number(coinEscrow.coin_amount) !== Number(order.gross_coins)) {
    throw new HttpError(409, 'Data escrow order tidak lengkap atau tidak cocok. Settlement ditahan untuk pemeriksaan admin.');
  }

  const split = calculateP2PTax(order.gross_coins, order.tax_bps);
  if (split.tax !== Number(order.tax_coins) || split.net !== Number(order.net_coins)) {
    throw new HttpError(409, 'Nilai pajak atau settlement order tidak cocok dengan catatan awal.');
  }

  const gross = Number(order.gross_coins);
  const tax = Number(order.tax_coins);
  const net = Number(order.net_coins);
  const quantity = Number(order.quantity);
  const transactionId = uid();
  const operationKey = `p2p-settle:${orderId}`;
  const statements = [
    stmt(db, 'UPDATE wallets SET coins=coins-?,reserved_coins=reserved_coins-?,updated_at=? WHERE user_id=? AND coins>=? AND reserved_coins>=?', gross, gross, timestamp, order.buyer_user_id, gross, gross),
    assertion(db, `${operationKey}:buyer-wallet`),
    stmt(db, 'UPDATE wallets SET coins=coins+?,updated_at=? WHERE user_id=?', gross, timestamp, order.seller_user_id),
    assertion(db, `${operationKey}:seller-gross`),
  ];
  if (tax > 0) {
    statements.push(
      stmt(db, 'UPDATE wallets SET coins=coins-?,updated_at=? WHERE user_id=? AND coins>=?', tax, timestamp, order.seller_user_id, tax),
      assertion(db, `${operationKey}:tax-sink`),
    );
  }
  statements.push(
    stmt(db, "UPDATE p2p_orders SET status='SETTLED',settled_at=? WHERE id=? AND status=?", timestamp, orderId, expectedStatus),
    assertion(db, `${operationKey}:order`),
    stmt(db, "UPDATE p2p_escrows SET status='SETTLED',updated_at=? WHERE id=? AND order_id=? AND asset_type='ITEM' AND status=? AND quantity=?", timestamp, itemEscrow.id, orderId, escrowStatus, quantity),
    assertion(db, `${operationKey}:item-escrow`),
    stmt(db, "UPDATE p2p_escrows SET status='SETTLED',updated_at=? WHERE id=? AND order_id=? AND asset_type='COIN' AND status=? AND coin_amount=?", timestamp, coinEscrow.id, orderId, escrowStatus, gross),
    assertion(db, `${operationKey}:coin-escrow`),
    stmt(db, 'INSERT INTO inventory(user_id,item_id,quantity,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=inventory.quantity+excluded.quantity,updated_at=excluded.updated_at', order.buyer_user_id, order.item_id, quantity, timestamp),
    stmt(db, "INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,'P2P_PURCHASE',?,?,? FROM inventory WHERE user_id=? AND item_id=?", uid(), transactionId, order.buyer_user_id, order.item_id, quantity, orderId, `${operationKey}:inventory`, timestamp, order.buyer_user_id, order.item_id),
    stmt(db, "INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) SELECT ?,?,?,?,coins,'P2P_PURCHASE','P2P',?,?,? FROM wallets WHERE user_id=?", uid(), transactionId, order.buyer_user_id, -gross, orderId, `${operationKey}:buyer-coins`, timestamp, order.buyer_user_id),
    stmt(db, "INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) SELECT ?,?,?,?,coins+?,'P2P_SALE_GROSS','P2P',?,?,? FROM wallets WHERE user_id=?", uid(), transactionId, order.seller_user_id, gross, tax, orderId, `${operationKey}:seller-gross-ledger`, timestamp, order.seller_user_id),
  );
  if (tax > 0) {
    statements.push(
      stmt(db, "INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) SELECT ?,?,?,?,coins,'P2P_TAX_SINK','P2P',?,?,? FROM wallets WHERE user_id=?", uid(), transactionId, order.seller_user_id, -tax, orderId, `${operationKey}:seller-tax-ledger`, timestamp, order.seller_user_id),
    );
  }
  statements.push(
    stmt(db, 'INSERT INTO p2p_transactions(id,order_id,listing_id,buyer_user_id,seller_user_id,item_id,quantity,gross_coins,tax_coins,net_coins,tax_bps,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', uid(), orderId, order.listing_id, order.buyer_user_id, order.seller_user_id, order.item_id, quantity, gross, tax, net, Number(order.tax_bps), timestamp),
    stmt(db, "INSERT INTO market_price_history(id,item_id,market_type,unit_price,quantity,transaction_id,created_at) VALUES (?,?,'P2P',?,?,?,?)", uid(), order.item_id, gross / quantity, quantity, transactionId, timestamp),
    ...extraStatements,
    stmt(db, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${operationKey}%`),
  );
  await db.batch(statements);
  return { ok: true, orderId, status: 'SETTLED', grossCoins: gross, taxCoins: tax, netCoins: net, itemId: order.item_id, quantity, transactionId, settledAt: timestamp };
}

async function refundDisputedP2POrder(db, orderId, timestamp, extraStatements = []) {
  const order = await one(db, "SELECT * FROM p2p_orders WHERE id=? AND status='DISPUTED'", orderId);
  if (!order) throw new HttpError(409, 'Order sengketa tidak lagi aktif.');
  const [itemEscrow, coinEscrow] = await Promise.all([
    one(db, "SELECT * FROM p2p_escrows WHERE order_id=? AND asset_type='ITEM' AND status='FROZEN'", orderId),
    one(db, "SELECT * FROM p2p_escrows WHERE order_id=? AND asset_type='COIN' AND status='FROZEN'", orderId),
  ]);
  const quantity = Number(order.quantity);
  const gross = Number(order.gross_coins);
  if (!itemEscrow || !coinEscrow
      || itemEscrow.owner_user_id !== order.seller_user_id
      || itemEscrow.item_id !== order.item_id
      || Number(itemEscrow.quantity) !== quantity
      || coinEscrow.owner_user_id !== order.buyer_user_id
      || Number(coinEscrow.coin_amount) !== gross) {
    throw new HttpError(409, 'Escrow sengketa tidak cocok. Refund ditahan untuk pemeriksaan admin.');
  }
  const operationKey = `p2p-refund:${orderId}`;
  await db.batch([
    stmt(db, 'UPDATE wallets SET reserved_coins=reserved_coins-?,updated_at=? WHERE user_id=? AND reserved_coins>=?', gross, timestamp, order.buyer_user_id, gross),
    assertion(db, `${operationKey}:buyer-reserved`),
    stmt(db, 'INSERT INTO inventory(user_id,item_id,quantity,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=inventory.quantity+excluded.quantity,updated_at=excluded.updated_at', order.seller_user_id, order.item_id, quantity, timestamp),
    stmt(db, "UPDATE p2p_orders SET status='CANCELLED',settled_at=? WHERE id=? AND status='DISPUTED'", timestamp, orderId),
    assertion(db, `${operationKey}:order`),
    stmt(db, "UPDATE p2p_escrows SET status='RELEASED',updated_at=? WHERE id=? AND order_id=? AND asset_type='ITEM' AND status='FROZEN' AND quantity=?", timestamp, itemEscrow.id, orderId, quantity),
    assertion(db, `${operationKey}:item-escrow`),
    stmt(db, "UPDATE p2p_escrows SET status='RELEASED',updated_at=? WHERE id=? AND order_id=? AND asset_type='COIN' AND status='FROZEN' AND coin_amount=?", timestamp, coinEscrow.id, orderId, gross),
    assertion(db, `${operationKey}:coin-escrow`),
    stmt(db, "INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,'P2P_DISPUTE_REFUND',?,?,? FROM inventory WHERE user_id=? AND item_id=?", uid(), operationKey, order.seller_user_id, order.item_id, quantity, orderId, `${operationKey}:inventory`, timestamp, order.seller_user_id, order.item_id),
    ...extraStatements,
    stmt(db, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${operationKey}%`),
  ]);
  return { ok: true, orderId, status: 'CANCELLED', refundedCoins: gross, returnedItemId: order.item_id, returnedQuantity: quantity };
}

async function settlePendingP2POrders(db, timestamp) {
  const due = await all(db, "SELECT id FROM p2p_orders WHERE status='PENDING' AND settles_at<=? ORDER BY settles_at ASC LIMIT 100", timestamp);
  let settled = 0;
  let failed = 0;
  for (const order of due) {
    try {
      await settleP2POrder(db, order.id, timestamp, 'PENDING');
      settled += 1;
    } catch (error) {
      failed += 1;
      console.error(JSON.stringify({ event: 'p2p_auto_settlement_failed', orderId: order.id, message: error?.message || 'unknown' }));
    }
  }
  return { settled, failed };
}

async function buyP2PListing(request, env, actor, listingId) {
  await requireP2PAccess(env.DB, env);
  const body = await bodyJSON(request);
  const quantity = requireInt(body.quantity ?? 1, 'quantity', 1, 10_000);
  const action = await requireIdempotency(env.DB, actor.id, request, 'P2P_BUY');
  if (action.cached) return json(action.cached);
  const listing = await one(env.DB, "SELECT l.*,i.name AS item_name,i.tradable,i.premium FROM p2p_listings l JOIN item_catalog i ON i.item_id=l.item_id WHERE l.id=?", listingId);
  if (!listing) throw new HttpError(404, 'Listing tidak ditemukan.');
  const timestamp = now();
  if (listing.status !== 'ACTIVE' || Number(listing.expires_at) <= timestamp) throw new HttpError(409, 'Listing sudah tidak tersedia.');
  if (listing.seller_user_id === actor.id) throw new HttpError(400, 'Kamu tidak dapat membeli listing milik sendiri.');
  if (Number(listing.tradable) !== 1 || Number(listing.premium) === 1) throw new HttpError(400, 'Item tidak memenuhi aturan perdagangan P2P.');
  if (Number(listing.remaining_quantity) < quantity) throw new HttpError(409, 'Jumlah item tersisa tidak mencukupi.');
  const gross = Number(listing.unit_price) * quantity;
  if (!Number.isSafeInteger(gross) || gross < 1) throw new HttpError(400, 'Nilai order tidak valid.');
  const taxBps = Number(await getConfig(env.DB, 'p2p_tax_bps', 500));
  const { tax, net } = calculateP2PTax(gross, taxBps);
  const holdSeconds = await getP2PSettlementHoldSeconds(env.DB);
  const orderId = uid();
  const settlesAt = timestamp + holdSeconds;
  const result = {
    ok: true, orderId, listingId, itemId: listing.item_id, itemName: listing.item_name,
    quantity, grossCoins: gross, taxCoins: tax, netCoins: net, taxBps,
    status: 'PENDING', settlesAt,
  };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE wallets SET reserved_coins=reserved_coins+?,updated_at=? WHERE user_id=? AND coins-reserved_coins>=?', gross, timestamp, actor.id, gross),
    assertion(env.DB, `${action.key}:buyer-reserve`),
    stmt(env.DB, "UPDATE p2p_listings SET remaining_quantity=remaining_quantity-?,status=CASE WHEN remaining_quantity-?=0 THEN 'SOLD' ELSE 'ACTIVE' END,updated_at=? WHERE id=? AND status='ACTIVE' AND expires_at>? AND remaining_quantity>=?", quantity, quantity, timestamp, listingId, timestamp, quantity),
    assertion(env.DB, `${action.key}:listing`),
    stmt(env.DB, "UPDATE p2p_escrows SET quantity=quantity-?,status=CASE WHEN quantity-?=0 THEN 'SETTLED' ELSE 'LOCKED' END,updated_at=? WHERE listing_id=? AND order_id IS NULL AND asset_type='ITEM' AND item_id=? AND status='LOCKED' AND quantity>=?", quantity, quantity, timestamp, listingId, listing.item_id, quantity),
    assertion(env.DB, `${action.key}:listing-escrow`),
    stmt(env.DB, "INSERT INTO p2p_orders(id,listing_id,buyer_user_id,seller_user_id,item_id,quantity,gross_coins,tax_coins,net_coins,tax_bps,settles_at,status,idempotency_key,created_at,settled_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'PENDING',?,?,NULL)", orderId, listingId, actor.id, listing.seller_user_id, listing.item_id, quantity, gross, tax, net, taxBps, settlesAt, action.key, timestamp),
    stmt(env.DB, "INSERT INTO p2p_escrows(id,listing_id,order_id,owner_user_id,asset_type,item_id,quantity,coin_amount,status,created_at,updated_at) VALUES (?,?,?,?,'ITEM',?,?,0,'LOCKED',?,?)", uid(), listingId, orderId, listing.seller_user_id, listing.item_id, quantity, timestamp, timestamp),
    stmt(env.DB, "INSERT INTO p2p_escrows(id,listing_id,order_id,owner_user_id,asset_type,item_id,quantity,coin_amount,status,created_at,updated_at) VALUES (?,?,?,?,'COIN',NULL,0,?,'LOCKED',?,?)", uid(), listingId, orderId, actor.id, gross, timestamp, timestamp),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'P2P_BUY', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await logEvent(env.DB, actor.id, 'p2p_purchase_reserved', { listingId, orderId, quantity, gross, tax, settlesAt });
  return json(result);
}

async function cancelP2PListing(request, env, actor, listingId) {
  await requireP2PAccess(env.DB, env);
  const action = await requireIdempotency(env.DB, actor.id, request, 'P2P_CANCEL');
  if (action.cached) return json(action.cached);
  const listing = await one(env.DB, "SELECT * FROM p2p_listings WHERE id=? AND seller_user_id=? AND status='ACTIVE'", listingId, actor.id);
  if (!listing) throw new HttpError(404, 'Listing aktif milikmu tidak ditemukan.');
  const timestamp = now();
  const qty = Number(listing.remaining_quantity);
  const result = { ok: true, listingId, returnedQuantity: qty, itemId: listing.item_id };
  await env.DB.batch([
    stmt(env.DB, "UPDATE p2p_listings SET status='CANCELLED',remaining_quantity=0,updated_at=? WHERE id=? AND seller_user_id=? AND status='ACTIVE'", timestamp, listingId, actor.id),
    assertion(env.DB, `${action.key}:listing`),
    stmt(env.DB, 'INSERT INTO inventory(user_id,item_id,quantity,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=inventory.quantity+excluded.quantity,updated_at=excluded.updated_at', actor.id, listing.item_id, qty, timestamp),
    stmt(env.DB, "UPDATE p2p_escrows SET status='RELEASED',quantity=0,updated_at=? WHERE listing_id=? AND order_id IS NULL AND asset_type='ITEM' AND status='LOCKED'", timestamp, listingId),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'P2P_ESCROW_RELEASE\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), action.key, actor.id, listing.item_id, qty, listingId, `${action.key}:inv`, timestamp, actor.id, listing.item_id),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'P2P_CANCEL', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  return json(result);
}

async function setPlayerSafety(request, env, actor) {
  const body = await bodyJSON(request);
  const targetUserId = requireText(body.targetUserId, 'targetUserId', 80);
  const action = String(body.action || '').toUpperCase();
  if (!['MUTE','BLOCK'].includes(action)) throw new HttpError(400, 'Action harus MUTE atau BLOCK.');
  if (targetUserId === actor.id) throw new HttpError(400, 'Kamu tidak dapat memblokir atau membisukan diri sendiri.');
  const target = await one(env.DB, "SELECT id FROM users WHERE id=? AND status='ACTIVE'", targetUserId);
  if (!target) throw new HttpError(404, 'Pemain tidak ditemukan.');
  const enabled = body.enabled !== false;
  const reason = body.reason === undefined ? null : String(body.reason).slice(0,200);
  if (enabled) {
    await env.DB.prepare('INSERT INTO player_safety_controls(owner_user_id,target_user_id,action,reason,created_at) VALUES (?,?,?,?,?) ON CONFLICT(owner_user_id,target_user_id,action) DO UPDATE SET reason=excluded.reason,created_at=excluded.created_at')
      .bind(actor.id,targetUserId,action,reason,now()).run();
  } else {
    await env.DB.prepare('DELETE FROM player_safety_controls WHERE owner_user_id=? AND target_user_id=? AND action=?')
      .bind(actor.id,targetUserId,action).run();
  }
  return json({ ok:true,targetUserId,action,enabled });
}

async function reportPlayer(request, env, actor) {
  const body = await bodyJSON(request);
  const targetUserId = requireText(body.targetUserId, 'targetUserId', 80);
  const reason = requireReason(body.reason);
  if (targetUserId === actor.id) throw new HttpError(400, 'Kamu tidak dapat melaporkan diri sendiri.');
  const target = await one(env.DB, "SELECT id FROM users WHERE id=? AND status='ACTIVE'", targetUserId);
  if (!target) throw new HttpError(404, 'Pemain tidak ditemukan.');
  const timestamp = now();
  await env.DB.batch([
    stmt(env.DB, "INSERT INTO player_safety_controls(owner_user_id,target_user_id,action,reason,created_at) VALUES (?,?,'REPORT',?,?) ON CONFLICT(owner_user_id,target_user_id,action) DO UPDATE SET reason=excluded.reason,created_at=excluded.created_at", actor.id,targetUserId,reason,timestamp),
    stmt(env.DB, 'INSERT INTO fraud_signals(id,user_id,signal_type,severity,payload_json,created_at) VALUES (?,?,?,?,?,?)', uid(), actor.id, 'PLAYER_REPORT', 'MEDIUM', JSON.stringify({ targetUserId, reason: reason.slice(0,200) }), timestamp),
  ]);
  return json({ ok:true,reported:true });
}

async function socialTarget(db, actor, targetUserId) {
  if (targetUserId === actor.id) throw new HttpError(400, 'Aksi sosial hanya berlaku untuk kebun pemain lain.');
  const target = await one(db, "SELECT u.id,p.display_name,sp.allow_visits,sp.leaderboard_opt_in,pr.level,pr.reputation,pr.prestige,pr.title FROM users u JOIN user_profiles p ON p.user_id=u.id JOIN player_progress pr ON pr.user_id=u.id LEFT JOIN player_social_settings sp ON sp.user_id=u.id WHERE u.id=? AND u.status='ACTIVE'", targetUserId);
  if (!target) throw new HttpError(404, 'Pemain tidak ditemukan.');
  const blocked = await one(db, "SELECT 1 AS blocked FROM player_safety_controls WHERE action='BLOCK' AND ((owner_user_id=? AND target_user_id=?) OR (owner_user_id=? AND target_user_id=?)) LIMIT 1", actor.id, targetUserId, targetUserId, actor.id);
  if (blocked) throw new HttpError(404, 'Kebun tidak tersedia.');
  if (Number(target.allow_visits ?? 1) !== 1) throw new HttpError(403, 'Pemain ini menutup kunjungan kebunnya.');
  return target;
}

async function socialOverview(db, actor) {
  const settings = await one(db, 'SELECT allow_visits,leaderboard_opt_in FROM player_social_settings WHERE user_id=?', actor.id) || { allow_visits: 1, leaderboard_opt_in: 1 };
  const today = new Date(now() * 1000).toISOString().slice(0,10);
  const blockedFilter = "AND NOT EXISTS (SELECT 1 FROM player_safety_controls ps WHERE ps.action='BLOCK' AND ((ps.owner_user_id=? AND ps.target_user_id=u.id) OR (ps.owner_user_id=u.id AND ps.target_user_id=?)))";
  const leaderboard = await all(db, `SELECT u.id,p.display_name,pr.level,pr.reputation,pr.prestige,pr.title,
      (SELECT COUNT(*) FROM player_social_praises pp WHERE pp.owner_user_id=u.id) AS praises,
      (SELECT COUNT(*) FROM player_social_visits pv WHERE pv.owner_user_id=u.id) AS visits
    FROM users u JOIN user_profiles p ON p.user_id=u.id JOIN player_progress pr ON pr.user_id=u.id
    LEFT JOIN player_social_settings sp ON sp.user_id=u.id
    WHERE u.status='ACTIVE' AND COALESCE(sp.leaderboard_opt_in,1)=1 ${blockedFilter}
    ORDER BY pr.prestige DESC,pr.level DESC,pr.reputation DESC,pr.xp DESC LIMIT 20`, actor.id, actor.id);
  const [todayVisits, todayPraises, todayHelp] = await Promise.all([
    one(db,'SELECT COUNT(*) AS count FROM player_social_visits WHERE visitor_user_id=? AND visit_day=?',actor.id,today),
    one(db,'SELECT COUNT(*) AS count FROM player_social_praises WHERE visitor_user_id=? AND praise_day=?',actor.id,today),
    one(db,'SELECT COUNT(*) AS count FROM player_social_help WHERE helper_user_id=? AND help_day=?',actor.id,today),
  ]);
  return { settings, leaderboard, daily:{ visits:Number(todayVisits?.count||0),praises:Number(todayPraises?.count||0),help:Number(todayHelp?.count||0),day:today } };
}

async function updateSocialSettings(request, env, actor) {
  const body = await bodyJSON(request);
  if (typeof body.allowVisits !== 'boolean' || typeof body.leaderboardOptIn !== 'boolean') throw new HttpError(400, 'Pengaturan sosial harus berupa boolean.');
  const timestamp = now();
  await env.DB.prepare('INSERT INTO player_social_settings(user_id,allow_visits,leaderboard_opt_in,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET allow_visits=excluded.allow_visits,leaderboard_opt_in=excluded.leaderboard_opt_in,updated_at=excluded.updated_at')
    .bind(actor.id, body.allowVisits ? 1 : 0, body.leaderboardOptIn ? 1 : 0, timestamp).run();
  return json({ok:true,settings:{allowVisits:body.allowVisits,leaderboardOptIn:body.leaderboardOptIn}});
}

async function getPublicGarden(db, actor, targetUserId) {
  const target = await socialTarget(db, actor, targetUserId);
  const [plots, buildings, counts] = await Promise.all([
    all(db, 'SELECT p.slot_no,p.crop_id,c.name AS crop_name,p.condition,COALESCE(pc.moisture,0) AS moisture FROM plots p LEFT JOIN crop_catalog c ON c.crop_id=p.crop_id LEFT JOIN plot_conditions pc ON pc.plot_id=p.id WHERE p.user_id=? ORDER BY p.slot_no', targetUserId),
    all(db, 'SELECT c.name,b.level FROM buildings b JOIN building_catalog c ON c.building_type=b.building_type WHERE b.user_id=? ORDER BY c.base_cost LIMIT 6', targetUserId),
    Promise.all([
      one(db,'SELECT COUNT(*) AS visits FROM player_social_visits WHERE owner_user_id=?',targetUserId),
      one(db,'SELECT COUNT(*) AS praises FROM player_social_praises WHERE owner_user_id=?',targetUserId),
    ]),
  ]);
  return {player:{id:target.id,displayName:target.display_name,level:Number(target.level),reputation:Number(target.reputation),prestige:Number(target.prestige),title:target.title},plots,buildings,community:{visits:Number(counts[0]?.visits||0),praises:Number(counts[1]?.praises||0)}};
}

async function recordSocialVisit(request, env, actor, targetUserId) {
  const target = await socialTarget(env.DB, actor, targetUserId);
  const action = await requireIdempotency(env.DB, actor.id, request, 'SOCIAL_VISIT');
  if (action.cached) return json(action.cached);
  const timestamp = now(); const day = new Date(timestamp*1000).toISOString().slice(0,10);
  const existing = await one(env.DB,'SELECT id FROM player_social_visits WHERE visitor_user_id=? AND owner_user_id=? AND visit_day=?',actor.id,targetUserId,day);
  const result = {ok:true,visited:true,alreadyVisited:Boolean(existing),target:{id:target.id,displayName:target.display_name}};
  if (!existing) await env.DB.batch([
    stmt(env.DB,'INSERT INTO player_social_visits(id,visitor_user_id,owner_user_id,visit_day,created_at) VALUES (?,?,?,?,?)',uid(),actor.id,targetUserId,day,timestamp),
    stmt(env.DB,'INSERT INTO analytics_events(id,user_id,event_name,event_properties_json,created_at) VALUES (?,?,\'social_garden_visit\',?,?)',uid(),actor.id,JSON.stringify({targetUserId}),timestamp),
    stmt(env.DB,'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)',action.key,actor.id,'SOCIAL_VISIT',JSON.stringify(result),timestamp),
  ]);
  else await finishIdempotent(env.DB,action.key,actor.id,'SOCIAL_VISIT',result);
  return json(result);
}

async function praisePlayer(request, env, actor, targetUserId) {
  const target = await socialTarget(env.DB, actor, targetUserId);
  const action = await requireIdempotency(env.DB, actor.id, request, 'SOCIAL_PRAISE');
  if (action.cached) return json(action.cached);
  const timestamp = now(); const day = new Date(timestamp*1000).toISOString().slice(0,10);
  const existing = await one(env.DB,'SELECT id FROM player_social_praises WHERE visitor_user_id=? AND owner_user_id=? AND praise_day=?',actor.id,targetUserId,day);
  const result = {ok:true,praised:!existing,alreadyPraised:Boolean(existing),displayName:target.display_name};
  if (!existing) await env.DB.batch([
    stmt(env.DB,'INSERT INTO player_social_praises(id,visitor_user_id,owner_user_id,praise_day,created_at) VALUES (?,?,?,?,?)',uid(),actor.id,targetUserId,day,timestamp),
    stmt(env.DB,'INSERT INTO analytics_events(id,user_id,event_name,event_properties_json,created_at) VALUES (?,?,\'social_player_praised\',?,?)',uid(),actor.id,JSON.stringify({targetUserId}),timestamp),
    stmt(env.DB,'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)',action.key,actor.id,'SOCIAL_PRAISE',JSON.stringify(result),timestamp),
  ]);
  else await finishIdempotent(env.DB,action.key,actor.id,'SOCIAL_PRAISE',result);
  return json(result);
}

async function helpPlayer(request, env, actor, targetUserId) {
  const target = await socialTarget(env.DB, actor, targetUserId);
  const body = await bodyJSON(request);
  const kind = String(body.kind || '').toUpperCase();
  if (!['WATER','PEST'].includes(kind)) throw new HttpError(400, 'Jenis bantuan tidak valid.');
  const action = await requireIdempotency(env.DB, actor.id, request, 'SOCIAL_HELP');
  if (action.cached) return json(action.cached);
  const timestamp = now(); const day = new Date(timestamp*1000).toISOString().slice(0,10);
  const existing = await one(env.DB,'SELECT id FROM player_social_help WHERE helper_user_id=? AND owner_user_id=? AND help_kind=? AND help_day=?',actor.id,targetUserId,kind,day);
  if (existing) {
    const result={ok:true,helped:false,alreadyHelped:true,kind,target:target.display_name};
    await finishIdempotent(env.DB,action.key,actor.id,'SOCIAL_HELP',result);
    return json(result);
  }
  const plot = kind==='WATER'
    ? await one(env.DB,"SELECT p.id FROM plots p JOIN plot_conditions pc ON pc.plot_id=p.id WHERE p.user_id=? AND p.crop_id IS NOT NULL ORDER BY pc.moisture ASC,p.slot_no ASC LIMIT 1",targetUserId)
    : await one(env.DB,"SELECT p.id FROM plots p JOIN plot_conditions pc ON pc.plot_id=p.id WHERE p.user_id=? AND p.crop_id IS NOT NULL AND pc.pest_level>0 ORDER BY pc.pest_level DESC,p.slot_no ASC LIMIT 1",targetUserId);
  if (!plot) throw new HttpError(409, kind==='WATER' ? 'Tidak ada tanaman yang membutuhkan air.' : 'Kebun ini tidak memiliki hama aktif.');
  const result={ok:true,helped:true,kind,target:target.display_name,plotId:plot.id,benefit:kind==='WATER'?'+15 kelembapan':'−1 tingkat hama'};
  await env.DB.batch([
    stmt(env.DB,'INSERT INTO player_social_help(id,helper_user_id,owner_user_id,help_kind,help_day,target_plot_id,created_at) VALUES (?,?,?,?,?,?,?)',uid(),actor.id,targetUserId,kind,day,plot.id,timestamp),
    assertion(env.DB,`${action.key}:daily-limit`),
    kind==='WATER'
      ? stmt(env.DB,'UPDATE plot_conditions SET moisture=MIN(100,moisture+15),last_condition_check_at=? WHERE plot_id=?',timestamp,plot.id)
      : stmt(env.DB,'UPDATE plot_conditions SET pest_level=MAX(0,pest_level-1),last_condition_check_at=? WHERE plot_id=? AND pest_level>0',timestamp,plot.id),
    assertion(env.DB,`${action.key}:plot`),
    stmt(env.DB,'INSERT INTO analytics_events(id,user_id,event_name,event_properties_json,created_at) VALUES (?,?,\'social_help_sent\',?,?)',uid(),actor.id,JSON.stringify({targetUserId,kind}),timestamp),
    stmt(env.DB,'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)',action.key,actor.id,'SOCIAL_HELP',JSON.stringify(result),timestamp),
    stmt(env.DB,'DELETE FROM tx_assertions WHERE id LIKE ?',`${action.key}%`),
  ]);
  return json(result);
}

async function chooseStory(request, env, actor) {
  const body = await bodyJSON(request);
  const eventId = requireText(body.eventId, 'eventId', 80);
  const choiceId = requireText(body.choiceId, 'choiceId', 80);
  const action = await requireIdempotency(env.DB, actor.id, request, 'STORY_CHOICE');
  if (action.cached) return json(action.cached);
  const story = await one(env.DB, 'SELECT s.story_seed,s.current_arc_id,s.current_event_id,s.state_json,e.choices_json FROM player_story_state s JOIN story_events e ON e.event_id=s.current_event_id WHERE s.user_id=?', actor.id);
  if (!story || story.current_event_id !== eventId) throw new HttpError(409, 'Pilihan cerita ini sudah tidak aktif.');
  const choices = JSON.parse(story.choices_json || '[]');
  const choice = choices.find((candidate) => candidate.id === choiceId);
  if (!choice) throw new HttpError(400, 'Pilihan cerita tidak valid.');
  const state = JSON.parse(story.state_json || '{}');
  const effect = choice.effect || {};
  const timestamp = now();
  const nextState = {
    ...state,
    path: effect.path || state.path,
    choices: [...(state.choices || []), { eventId, choiceId, at: timestamp }].slice(-40),
    lastStorySeed: deterministicStoryChoice(story.story_seed, eventId, { choiceId, path: effect.path }),
    lastChoice: { eventId, choiceId, at: timestamp },
  };
  const [progress, wallet, harvests, relationships, events, history, worldEvents] = await Promise.all([
    one(env.DB, 'SELECT xp,level,reputation FROM player_progress WHERE user_id=?', actor.id),
    one(env.DB, 'SELECT coins FROM wallets WHERE user_id=?', actor.id),
    one(env.DB, 'SELECT COUNT(*) AS count FROM harvest_lots WHERE user_id=?', actor.id),
    all(env.DB, 'SELECT npc_id,affinity,memory_json FROM npc_relationships WHERE user_id=?', actor.id),
    all(env.DB, 'SELECT * FROM story_events WHERE active=1'),
    all(env.DB, 'SELECT event_id,COUNT(*) AS count,MAX(triggered_at) AS last_at FROM player_story_events WHERE user_id=? GROUP BY event_id', actor.id),
    all(env.DB, 'SELECT event_type FROM world_events WHERE active=1 AND starts_at<=? AND ends_at>? ', timestamp, timestamp),
  ]);
  const relationMap = Object.fromEntries(relationships.map((row) => [row.npc_id, Number(row.affinity)]));
  const context = {
    level: calcLevel(progress?.xp || 0).level,
    reputation: Number(progress?.reputation || 0),
    coins: Number(wallet?.coins || 0),
    harvests: Number(harvests?.count || 0),
    path: nextState.path || null,
    relationships: relationMap,
    worldEvents: worldEvents.map((row) => row.event_type),
  };
  const nextEvent = selectDramaEvent({ events, context, history, currentEventId: eventId, storySeed: story.story_seed, state: nextState, now: timestamp });
  const nextEventId = nextEvent?.event_id || null;
  const result = { ok: true, eventId, choiceId, path: nextState.path, nextEventId, nextEventTitle: nextEvent?.title || null, effect };
  const statements = [
    stmt(env.DB, 'INSERT INTO player_story_events(id,user_id,event_id,choice_id,outcome_json,triggered_at) VALUES (?,?,?,?,?,?)', uid(), actor.id, eventId, choiceId, JSON.stringify(effect), timestamp),
    stmt(env.DB, 'UPDATE player_story_state SET current_arc_id=?,current_event_id=?,state_json=?,updated_at=? WHERE user_id=? AND current_event_id=?', nextEvent?.arc_id || story.current_arc_id, nextEventId, JSON.stringify(nextState), timestamp, actor.id, eventId),
    assertion(env.DB, `${action.key}:story`),
  ];
  for (const relation of relationships) {
    const npcId = relation.npc_id;
    const delta = Number(effect[`${npcId}_affinity`] || 0);
    let memory = [];
    try { memory = JSON.parse(relation.memory_json || '[]'); } catch { memory = []; }
    memory.push({ eventId, choiceId, at: timestamp, affinityDelta: delta, path: nextState.path || null });
    statements.push(stmt(env.DB, 'UPDATE npc_relationships SET affinity=MAX(-100,MIN(100,affinity+?)),memory_json=?,updated_at=? WHERE user_id=? AND npc_id=?', delta, JSON.stringify(memory.slice(-20)), timestamp, actor.id, npcId));
  }
  if (Number(effect.reputation || 0) !== 0) statements.push(stmt(env.DB, 'UPDATE player_progress SET reputation=reputation+?,updated_at=? WHERE user_id=?', Number(effect.reputation), timestamp, actor.id));
  statements.push(
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'STORY_CHOICE', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  );
  await env.DB.batch(statements);
  await logEvent(env.DB, actor.id, 'story_choice', { eventId, choiceId, path: nextState.path, nextEventId });
  return json(result);
}

async function getWorldProgression(db, userId) {
  const timestamp = now();
  const [progress, regions, events, legacyRecords] = await Promise.all([
    one(db, 'SELECT xp,level,reputation,prestige,legacy_points,title FROM player_progress WHERE user_id=?', userId),
    all(db, 'SELECT r.region_id,r.name,r.description,r.unlock_level,r.unlock_reputation,r.sequence_no,pr.is_current,pr.unlocked_at FROM world_regions r LEFT JOIN player_regions pr ON pr.region_id=r.region_id AND pr.user_id=? WHERE r.active=1 ORDER BY r.sequence_no', userId),
    all(db, 'SELECT e.event_id,e.title,e.event_type,e.starts_at,e.ends_at,e.config_json,p.contribution_count,p.claimed_at FROM world_events e LEFT JOIN player_world_event_progress p ON p.event_id=e.event_id AND p.user_id=? WHERE e.active=1 AND e.starts_at<=? AND e.ends_at>? ORDER BY e.starts_at', userId, timestamp, timestamp),
    all(db, 'SELECT prestige_level,title,created_at FROM player_legacy_records WHERE user_id=? ORDER BY prestige_level DESC LIMIT 10', userId),
  ]);
  const level = calcLevel(progress?.xp || 0).level;
  const reputation = Number(progress?.reputation || 0);
  const activeEvents = events.map((event) => {
    let config = {};
    try { config = JSON.parse(event.config_json || '{}'); } catch { config = {}; }
    const required = Math.max(1, Number(config.contribution_target || 1));
    const contributed = Number(event.contribution_count || 0);
    return {
      event_id: event.event_id,
      title: event.title,
      event_type: event.event_type,
      starts_at: event.starts_at,
      ends_at: event.ends_at,
      description: String(config.description || ''),
      contribution_item_id: config.contribution_item_id || null,
      contribution_item_name: config.contribution_item_name || null,
      contribution_target: required,
      contribution_count: contributed,
      reward_xp: Number(config.reward_xp || 0),
      reward_reputation: Number(config.reward_reputation || 0),
      claimed: Boolean(event.claimed_at),
      can_claim: contributed >= required && !event.claimed_at,
      seconds_remaining: Math.max(0, Number(event.ends_at) - timestamp),
    };
  });
  return {
    currentRegion: regions.find((region) => Number(region.is_current) === 1)?.region_id || 'golden-valley',
    regions: regions.map((region) => {
      const unlocked = region.unlocked_at !== null && region.unlocked_at !== undefined;
      return {
        ...region,
        unlocked,
        can_unlock: !unlocked && level >= Number(region.unlock_level) && reputation >= Number(region.unlock_reputation),
      };
    }),
    events: activeEvents,
    prestige: {
      level: Number(progress?.prestige || 0),
      legacyPoints: Number(progress?.legacy_points || 0),
      title: progress?.title || 'Menantu Terbuang',
      requiredLevel: 20,
      requiredReputation: 100,
      available: level >= 20 && reputation >= 100,
      preservesProgress: true,
    },
    legacyRecords,
  };
}

async function unlockWorldRegion(request, env, actor, regionId) {
  const action = await requireIdempotency(env.DB, actor.id, request, 'WORLD_REGION_UNLOCK');
  if (action.cached) return json(action.cached);
  const region = await one(env.DB, 'SELECT * FROM world_regions WHERE region_id=? AND active=1', regionId);
  if (!region) throw new HttpError(404, 'Wilayah tidak ditemukan.');
  const [existing, progress] = await Promise.all([
    one(env.DB, 'SELECT is_current FROM player_regions WHERE user_id=? AND region_id=?', actor.id, regionId),
    one(env.DB, 'SELECT xp,reputation FROM player_progress WHERE user_id=?', actor.id),
  ]);
  if (existing) throw new HttpError(409, 'Wilayah ini sudah terbuka.');
  const level = calcLevel(progress?.xp || 0).level;
  const reputation = Number(progress?.reputation || 0);
  if (level < Number(region.unlock_level) || reputation < Number(region.unlock_reputation)) {
    throw new HttpError(403, 'Syarat wilayah belum terpenuhi.', { requiredLevel: Number(region.unlock_level), requiredReputation: Number(region.unlock_reputation), level, reputation });
  }
  const timestamp = now();
  const result = { ok: true, regionId, regionName: region.name, selected: true };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE player_regions SET is_current=0 WHERE user_id=? AND is_current=1', actor.id),
    stmt(env.DB, 'INSERT INTO player_regions(user_id,region_id,is_current,unlocked_at) VALUES (?,?,1,?)', actor.id, regionId, timestamp),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'WORLD_REGION_UNLOCK', JSON.stringify(result), timestamp),
  ]);
  await logEvent(env.DB, actor.id, 'world_region_unlocked', { regionId, level, reputation });
  return json(result);
}

async function selectWorldRegion(request, env, actor, regionId) {
  const action = await requireIdempotency(env.DB, actor.id, request, 'WORLD_REGION_SELECT');
  if (action.cached) return json(action.cached);
  const region = await one(env.DB, 'SELECT r.name FROM world_regions r JOIN player_regions p ON p.region_id=r.region_id WHERE r.region_id=? AND p.user_id=? AND r.active=1', regionId, actor.id);
  if (!region) throw new HttpError(403, 'Wilayah belum terbuka.');
  const timestamp = now();
  const result = { ok: true, regionId, regionName: region.name };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE player_regions SET is_current=0 WHERE user_id=?', actor.id),
    stmt(env.DB, 'UPDATE player_regions SET is_current=1 WHERE user_id=? AND region_id=?', actor.id, regionId),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'WORLD_REGION_SELECT', JSON.stringify(result), timestamp),
  ]);
  return json(result);
}

async function contributeWorldEvent(request, env, actor, eventId) {
  const body = await bodyJSON(request);
  const quantity = requireInt(body.quantity ?? 1, 'quantity', 1, 20);
  const action = await requireIdempotency(env.DB, actor.id, request, 'WORLD_EVENT_CONTRIBUTE');
  if (action.cached) return json(action.cached);
  const timestamp = now();
  const event = await one(env.DB, 'SELECT * FROM world_events WHERE event_id=? AND active=1 AND starts_at<=? AND ends_at>? ', eventId, timestamp, timestamp);
  if (!event) throw new HttpError(404, 'Event tidak aktif atau sudah berakhir.');
  let config = {};
  try { config = JSON.parse(event.config_json || '{}'); } catch { config = {}; }
  const itemId = String(config.contribution_item_id || '');
  const target = Math.max(1, Number(config.contribution_target || 1));
  if (!itemId) throw new HttpError(409, 'Event ini belum memiliki kontribusi item.');
  const previous = await one(env.DB, 'SELECT contribution_count,claimed_at FROM player_world_event_progress WHERE user_id=? AND event_id=?', actor.id, eventId);
  if (previous?.claimed_at) throw new HttpError(409, 'Hadiah event ini sudah diambil.');
  const current = Number(previous?.contribution_count || 0);
  if (current + quantity > target) throw new HttpError(400, 'Kontribusi melebihi target pribadi event.', { remaining: Math.max(0, target - current) });
  const inventory = await one(env.DB, 'SELECT quantity FROM inventory WHERE user_id=? AND item_id=?', actor.id, itemId);
  if (Number(inventory?.quantity || 0) < quantity) throw new HttpError(409, 'Persediaan barang kontribusi tidak mencukupi.');
  const result = { ok: true, eventId, itemId, quantity, contributionCount: current + quantity, target, canClaim: current + quantity >= target };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE inventory SET quantity=quantity-?,updated_at=? WHERE user_id=? AND item_id=? AND quantity>=?', quantity, timestamp, actor.id, itemId, quantity),
    assertion(env.DB, `${action.key}:inventory`),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'WORLD_EVENT_CONTRIBUTION\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), action.key, actor.id, itemId, -quantity, eventId, `${action.key}:inventory`, timestamp, actor.id, itemId),
    stmt(env.DB, 'INSERT INTO player_world_event_progress(user_id,event_id,contribution_count,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,event_id) DO UPDATE SET contribution_count=player_world_event_progress.contribution_count+excluded.contribution_count,updated_at=excluded.updated_at', actor.id, eventId, quantity, timestamp),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'WORLD_EVENT_CONTRIBUTE', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await logEvent(env.DB, actor.id, 'world_event_contribution', { eventId, itemId, quantity, contributionCount: result.contributionCount });
  return json(result);
}

async function claimWorldEventReward(request, env, actor, eventId) {
  const action = await requireIdempotency(env.DB, actor.id, request, 'WORLD_EVENT_CLAIM');
  if (action.cached) return json(action.cached);
  const event = await one(env.DB, 'SELECT event_id,config_json FROM world_events WHERE event_id=?', eventId);
  if (!event) throw new HttpError(404, 'Event tidak ditemukan.');
  const progress = await one(env.DB, 'SELECT contribution_count,claimed_at FROM player_world_event_progress WHERE user_id=? AND event_id=?', actor.id, eventId);
  let config = {};
  try { config = JSON.parse(event.config_json || '{}'); } catch { config = {}; }
  const target = Math.max(1, Number(config.contribution_target || 1));
  if (!progress || Number(progress.contribution_count) < target) throw new HttpError(409, 'Target kontribusi belum tercapai.');
  if (progress.claimed_at) throw new HttpError(409, 'Hadiah event sudah pernah diambil.');
  const rewardXp = Math.max(0, Math.floor(Number(config.reward_xp || 0)));
  const rewardReputation = Math.floor(Number(config.reward_reputation || 0));
  const timestamp = now();
  const [player, wallet, inventory] = await Promise.all([
    one(env.DB, 'SELECT xp,level,reputation,prestige,title FROM player_progress WHERE user_id=?', actor.id),
    one(env.DB, 'SELECT coins,reserved_coins FROM wallets WHERE user_id=?', actor.id),
    one(env.DB, 'SELECT COUNT(*) AS stacks,COALESCE(SUM(quantity),0) AS items FROM inventory WHERE user_id=? AND quantity>0', actor.id),
  ]);
  const result = { ok: true, eventId, rewardXp, rewardReputation, claimed: true };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE player_world_event_progress SET claimed_at=?,updated_at=? WHERE user_id=? AND event_id=? AND claimed_at IS NULL AND contribution_count>=?', timestamp, timestamp, actor.id, eventId, target),
    assertion(env.DB, `${action.key}:claim`),
    stmt(env.DB, 'UPDATE player_progress SET xp=xp+?,reputation=reputation+?,updated_at=? WHERE user_id=?', rewardXp, rewardReputation, timestamp, actor.id),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'WORLD_EVENT_CLAIM', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  const updatedXp = Number(player?.xp || 0) + rewardXp;
  await env.DB.prepare('UPDATE player_progress SET level=? WHERE user_id=?').bind(calcLevel(updatedXp).level, actor.id).run();
  await logEvent(env.DB, actor.id, 'world_event_reward_claimed', { eventId, rewardXp, rewardReputation });
  return json(result);
}

async function performPrestige(request, env, actor) {
  const body = await bodyJSON(request);
  if (body.confirm !== true) throw new HttpError(400, 'Prestige memerlukan konfirmasi eksplisit.');
  const action = await requireIdempotency(env.DB, actor.id, request, 'WORLD_PRESTIGE');
  if (action.cached) return json(action.cached);
  const [progress, wallet, inventory, plots, relationships, story] = await Promise.all([
    one(env.DB, 'SELECT xp,level,reputation,prestige,legacy_points,title FROM player_progress WHERE user_id=?', actor.id),
    one(env.DB, 'SELECT coins,reserved_coins FROM wallets WHERE user_id=?', actor.id),
    one(env.DB, 'SELECT COUNT(*) AS stacks,COALESCE(SUM(quantity),0) AS items FROM inventory WHERE user_id=? AND quantity>0', actor.id),
    one(env.DB, 'SELECT COUNT(*) AS plots,COUNT(crop_id) AS planted FROM plots WHERE user_id=?', actor.id),
    one(env.DB, 'SELECT COUNT(*) AS npcs FROM npc_relationships WHERE user_id=?', actor.id),
    one(env.DB, 'SELECT state_json FROM player_story_state WHERE user_id=?', actor.id),
  ]);
  const level = calcLevel(progress?.xp || 0).level;
  const reputation = Number(progress?.reputation || 0);
  if (level < 20 || reputation < 100) throw new HttpError(403, 'Warisan dinasti belum terbuka.', { requiredLevel: 20, requiredReputation: 100, level, reputation });
  const nextPrestige = Number(progress?.prestige || 0) + 1;
  const title = `Pendiri Dinasti ${nextPrestige}`;
  const retained = {
    level, xp: Number(progress?.xp || 0), reputation,
    coins: Number(wallet?.coins || 0), reservedCoins: Number(wallet?.reserved_coins || 0),
    inventoryStacks: Number(inventory?.stacks || 0), inventoryItems: Number(inventory?.items || 0),
    plots: Number(plots?.plots || 0), plantedPlots: Number(plots?.planted || 0),
    npcRelationships: Number(relationships?.npcs || 0),
    storyState: (() => { try { return JSON.parse(story?.state_json || '{}'); } catch { return {}; } })(),
  };
  const timestamp = now();
  const result = { ok: true, prestige: nextPrestige, legacyPoints: Number(progress?.legacy_points || 0) + 1, title, retainedProgress: true };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE player_progress SET prestige=?,legacy_points=legacy_points+1,title=?,updated_at=? WHERE user_id=?', nextPrestige, title, timestamp, actor.id),
    stmt(env.DB, 'INSERT INTO player_legacy_records(id,user_id,prestige_level,title,retained_state_json,created_at) VALUES (?,?,?,?,?,?)', uid(), actor.id, nextPrestige, title, JSON.stringify(retained), timestamp),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'WORLD_PRESTIGE', JSON.stringify(result), timestamp),
  ]);
  await logEvent(env.DB, actor.id, 'world_prestige', { prestige: nextPrestige, title, level, reputation });
  return json(result);
}

async function getP2PListings(db, filter = {}) {
  const query = "SELECT l.id,l.seller_user_id,l.item_id,i.name AS item_name,l.remaining_quantity,l.unit_price,l.expires_at,u.display_name AS seller_name FROM p2p_listings l JOIN item_catalog i ON i.item_id=l.item_id JOIN user_profiles u ON u.user_id=l.seller_user_id WHERE l.status='ACTIVE' AND l.expires_at>? AND i.tradable=1 AND i.premium=0";
  const safety = filter.userId ? " AND NOT EXISTS (SELECT 1 FROM player_safety_controls ps WHERE ps.owner_user_id=? AND ps.target_user_id=l.seller_user_id AND ps.action='BLOCK')" : '';
  const params = filter.userId ? [now(), filter.userId] : [now()];
  if (filter.itemId) return all(db, `${query}${safety} AND l.item_id=? ORDER BY l.unit_price ASC LIMIT 100`, ...params, filter.itemId);
  return all(db, `${query}${safety} ORDER BY l.created_at DESC LIMIT 100`, ...params);
}

async function adminSummary(db) {
  const [users, activeToday, coins, faucet, sink, officialSales, p2pVolume, stars, refunds, disputes, listings, fraud, flags, expenses, payoutReports] = await Promise.all([
    one(db, 'SELECT COUNT(*) AS count FROM users'),
    one(db, 'SELECT COUNT(*) AS count FROM users WHERE last_seen_at>=?', now() - 86400),
    one(db, 'SELECT COALESCE(SUM(coins),0) AS total,COALESCE(SUM(reserved_coins),0) AS reserved FROM wallets'),
    one(db, "SELECT COALESCE(SUM(delta),0) AS total FROM coin_ledger WHERE delta>0 AND category NOT LIKE '%SINK%'"),
    one(db, "SELECT COALESCE(SUM(-delta),0) AS total FROM coin_ledger WHERE category LIKE '%SINK%' AND delta<0"),
    one(db, "SELECT COUNT(*) AS count,COALESCE(SUM(total_coins),0) AS volume FROM official_market_transactions"),
    one(db, 'SELECT COUNT(*) AS count,COALESCE(SUM(gross_coins),0) AS volume,COALESCE(SUM(tax_coins),0) AS tax FROM p2p_transactions'),
    one(db, "SELECT COUNT(*) AS count,COALESCE(SUM(total_amount),0) AS gross_stars FROM stars_transactions WHERE currency='XTR'"),
    one(db, "SELECT COUNT(*) AS count FROM stars_purchase_orders WHERE status='REFUNDED'"),
    one(db, "SELECT COUNT(*) AS count FROM p2p_disputes WHERE status IN ('OPEN','UNDER_REVIEW')"),
    one(db, "SELECT COUNT(*) AS count FROM p2p_listings WHERE status='ACTIVE'"),
    one(db, "SELECT COUNT(*) AS count FROM fraud_signals WHERE status='OPEN'"),
    Promise.all([['official_market_paused',false],['p2p_public_enabled',false],['p2p_policy_approved',false],['p2p_moderation_ready',false],['p2p_dispute_resolution_ready',false],['p2p_emergency_paused',false],['p2p_tax_bps',500],['p2p_settlement_hold_seconds',P2P_DEFAULT_SETTLEMENT_HOLD_SECONDS]].map(async ([key,fallback]) => [key, await getConfig(db, key, fallback)])),
    all(db, 'SELECT COALESCE(SUM(amount_minor),0) AS amount_minor, currency FROM operating_expenses GROUP BY currency'),
    all(db, 'SELECT currency,COALESCE(SUM(net_amount_minor),0) AS net_proceeds_minor,COALESCE(SUM(gross_stars),0) AS reported_gross_stars,COUNT(*) AS reports FROM stars_payout_reports GROUP BY currency'),
  ]);
  const currencies = new Set([...(expenses || []).map((row) => row.currency), ...(payoutReports || []).map((row) => row.currency)]);
  const expenseByCurrency = new Map((expenses || []).map((row) => [row.currency, Number(row.amount_minor)]));
  const proceedsByCurrency = new Map((payoutReports || []).map((row) => [row.currency, Number(row.net_proceeds_minor)]));
  const netOperatingResult = [...currencies].sort().map((currency) => ({ currency, net_proceeds_minor: proceedsByCurrency.get(currency) || 0, expenses_minor: expenseByCurrency.get(currency) || 0, result_minor: (proceedsByCurrency.get(currency) || 0) - (expenseByCurrency.get(currency) || 0) }));
  return {
    users: users.count, activeToday: activeToday.count,
    economy: { coinsInCirculation: coins.total, reservedCoins: coins.reserved, faucets: faucet.total, sinks: sink.total },
    officialMarket: officialSales, p2p: { ...p2pVolume, activeListings: listings.count, openDisputes: disputes.count },
    stars: { ...stars, refundedOrders: refunds.count }, fraudOpen: fraud.count,
    flags: Object.fromEntries(flags), expenses: expenses || [],
    business: { payoutReports: payoutReports || [], netOperatingResult },
  };
}

async function adminMarketUpdate(request, env, actor) {
  requireRole(actor, ['OWNER','ECONOMY_ADMIN']);
  const body = await bodyJSON(request);
  const itemId = requireText(body.itemId, 'itemId', 80);
  const reason = requireReason(body.reason);
  const current = await one(env.DB, 'SELECT c.*,s.stock_qty,s.buyback_budget,s.daily_buyback_budget,b.remaining_budget,b.daily_budget,b.remaining_quota FROM official_market_catalog c LEFT JOIN official_market_stock s ON s.item_id=c.item_id LEFT JOIN official_market_buyback_rules b ON b.item_id=c.item_id WHERE c.item_id=?', itemId);
  if (!current) throw new HttpError(404, 'Item pasar tidak ditemukan.');
  const sellPrice = body.sellPrice === undefined ? current.sell_price : requireInt(body.sellPrice, 'sellPrice', 0, 1_000_000_000);
  const buybackPrice = body.buybackPrice === undefined ? current.buyback_price : requireInt(body.buybackPrice, 'buybackPrice', 0, 1_000_000_000);
  const status = body.status === undefined ? current.status : requireText(body.status, 'status', 30);
  if (!['AVAILABLE','LIMITED','OUT_OF_STOCK','UNAVAILABLE','EVENT_ONLY'].includes(status)) throw new HttpError(400, 'Status pasar tidak valid.');
  const stockQty = body.stockQty === undefined ? Number(current.stock_qty || 0) : requireInt(body.stockQty, 'stockQty', 0, 1_000_000_000);
  const budget = body.buybackBudget === undefined ? Number(current.remaining_budget || 0) : requireInt(body.buybackBudget, 'buybackBudget', 0, 1_000_000_000_000);
  const dailyBudget = body.dailyBuybackBudget === undefined ? Number(current.daily_budget || 0) : requireInt(body.dailyBuybackBudget, 'dailyBuybackBudget', 0, 1_000_000_000_000);
  const quota = body.dailyQuota === undefined ? Number(current.remaining_quota || 0) : requireInt(body.dailyQuota, 'dailyQuota', 0, 1_000_000_000);
  const perPlayerLimit = body.perPlayerLimit === undefined ? Number(current.per_player_limit || 100) : requireInt(body.perPlayerLimit, 'perPlayerLimit', 1, 100_000);
  const periodSeconds = body.periodSeconds === undefined ? Number(current.period_seconds || 86400) : requireInt(body.periodSeconds, 'periodSeconds', 60, 2_592_000);
  const timestamp = now();
  const configVersion = Number(current.config_version) + 1;
  const next = { sell_price: sellPrice, buyback_price: buybackPrice, status, stock_qty: stockQty, remaining_budget: budget, daily_budget: dailyBudget, remaining_quota: quota, per_player_limit: perPlayerLimit, period_seconds: periodSeconds, config_version: configVersion };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE official_market_catalog SET sell_price=?,buyback_price=?,status=?,per_player_limit=?,period_seconds=?,config_version=?,updated_at=? WHERE item_id=?', sellPrice, buybackPrice, status, perPlayerLimit, periodSeconds, configVersion, timestamp, itemId),
    stmt(env.DB, 'UPDATE official_market_stock SET stock_qty=?,buyback_budget=?,daily_buyback_budget=?,updated_at=? WHERE item_id=?', stockQty, budget, dailyBudget, timestamp, itemId),
    stmt(env.DB, 'UPDATE official_market_buyback_rules SET price_per_unit=?,remaining_budget=?,daily_budget=?,daily_quota=?,remaining_quota=?,resets_at=?,updated_at=? WHERE item_id=?', buybackPrice, budget, dailyBudget, quota, quota, timestamp + 86400, timestamp, itemId),
    stmt(env.DB, 'INSERT INTO admin_audit_logs(id,actor_telegram_id,actor_role,action,target_type,target_id,old_value_json,new_value_json,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', uid(), actor.telegram_id, actor.role, 'OFFICIAL_MARKET_UPDATE', 'ITEM', itemId, JSON.stringify(current), JSON.stringify(next), reason, timestamp),
  ]);
  return json({ ok: true, itemId, version: configVersion, current: next });}

async function adminControlUpdate(request, env, actor) {
  requireRole(actor, ['OWNER','ECONOMY_ADMIN']);
  const body = await bodyJSON(request);
  const key = requireText(body.key, 'key', 80);
  const reason = requireReason(body.reason);
  const permitted = new Set(['official_market_paused','p2p_public_enabled','p2p_policy_approved','p2p_moderation_ready','p2p_dispute_resolution_ready','p2p_emergency_paused','p2p_tax_bps','p2p_settlement_hold_seconds']);
  if (!permitted.has(key)) throw new HttpError(400, 'Konfigurasi ini tidak dapat diubah melalui endpoint ini.');
  if (key === 'p2p_policy_approved' || key === 'p2p_moderation_ready' || key === 'p2p_dispute_resolution_ready') requireRole(actor, ['OWNER']);
  let value = body.value;
  if (key === 'p2p_tax_bps') value = requireInt(value, 'value', 0, 1000);
  else if (key === 'p2p_settlement_hold_seconds') value = requireInt(value, 'value', 3600, 604800);
  else if (typeof value !== 'boolean') throw new HttpError(400, 'value harus berupa boolean.');
  const requested = key === 'p2p_public_enabled' ? value : await getConfig(env.DB, 'p2p_public_enabled', false);
  const policy = key === 'p2p_policy_approved' ? value : await getConfig(env.DB, 'p2p_policy_approved', false);
  const moderation = key === 'p2p_moderation_ready' ? value : await getConfig(env.DB, 'p2p_moderation_ready', false);
  const disputeResolution = key === 'p2p_dispute_resolution_ready' ? value : await getConfig(env.DB, 'p2p_dispute_resolution_ready', false);
  if (requested === true && (policy !== true || moderation !== true || disputeResolution !== true)) throw new HttpError(409, 'P2P publik belum dapat diaktifkan: persetujuan kebijakan, kesiapan moderasi, dan kesiapan penyelesaian sengketa harus tercatat terlebih dahulu.');
  const oldValue = await getConfig(env.DB, key, null);
  const latest = await one(env.DB, 'SELECT COALESCE(MAX(version),0) AS version FROM market_economy_config WHERE config_key=?', key);
  const version = Number(latest.version) + 1;
  const timestamp = now();
  await env.DB.batch([
    stmt(env.DB, 'INSERT INTO market_economy_config(config_key,version,config_json,reason,actor_user_id,effective_at,created_at) VALUES (?,?,?,?,?,?,?)', key, version, JSON.stringify(value), reason, actor.id, timestamp, timestamp),
    stmt(env.DB, 'INSERT INTO admin_audit_logs(id,actor_telegram_id,actor_role,action,target_type,target_id,old_value_json,new_value_json,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', uid(), actor.telegram_id, actor.role, 'ECONOMY_CONFIG_UPDATE', 'CONFIG', key, JSON.stringify(oldValue), JSON.stringify(value), reason, timestamp),
  ]);
  return json({ ok: true, key, value, version, p2pPublicEnabled: await isP2PPublicEnabled(env.DB) });
}

async function adminAddExpense(request, env, actor) {
  requireRole(actor, ['OWNER']);
  const body = await bodyJSON(request);
  const label = requireText(body.label, 'label', 160);
  const category = requireText(body.category, 'category', 60);
  const amountMinor = requireInt(body.amountMinor, 'amountMinor', 1, 1_000_000_000_000);
  const currency = String(body.currency || 'IDR').toUpperCase();
  if (!['IDR','USD'].includes(currency)) throw new HttpError(400, 'Currency not supported.');
  const expenseId = uid();
  await env.DB.prepare('INSERT INTO operating_expenses(id,label,category,amount_minor,currency,period_key,recorded_by,created_at) VALUES (?,?,?,?,?,?,?,?)')
    .bind(expenseId, label, category, amountMinor, currency, String(body.periodKey || new Date().toISOString().slice(0,7)), actor.telegram_id, now()).run();
  return json({ ok: true, expenseId });
}

async function adminRecordStarsPayout(request, env, actor) {
  requireRole(actor, ['OWNER']);
  const body = await bodyJSON(request);
  const periodKey = requireText(body.periodKey, 'periodKey', 20);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(periodKey)) throw new HttpError(400, 'periodKey harus berformat YYYY-MM.');
  const grossStars = requireInt(body.grossStars, 'grossStars', 0, 1_000_000_000);
  const netAmountMinor = requireInt(body.netAmountMinor, 'netAmountMinor', 1, 1_000_000_000_000);
  const currency = String(body.currency || 'USD').toUpperCase();
  if (!['IDR','USD'].includes(currency)) throw new HttpError(400, 'Currency not supported.');
  const statementReference = requireText(body.statementReference, 'statementReference', 120);
  const sourceNote = String(body.sourceNote || '').trim().slice(0, 500);
  const reportId = uid();
  try {
    await env.DB.prepare('INSERT INTO stars_payout_reports(id,period_key,gross_stars,net_amount_minor,currency,statement_reference,source_note,recorded_by,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(reportId, periodKey, grossStars, netAmountMinor, currency, statementReference, sourceNote, actor.telegram_id, now()).run();
  } catch (error) {
    if (String(error?.message || '').includes('UNIQUE constraint failed: stars_payout_reports.statement_reference')) throw new HttpError(409, 'Referensi laporan payout sudah pernah dicatat.');
    throw error;
  }
  await env.DB.prepare('INSERT INTO admin_audit_logs(id,actor_telegram_id,actor_role,action,target_type,target_id,old_value_json,new_value_json,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .bind(uid(), actor.telegram_id, actor.role, 'STARS_PAYOUT_RECONCILIATION', 'STARS_PAYOUT_REPORT', reportId, JSON.stringify({}), JSON.stringify({ periodKey, grossStars, netAmountMinor, currency, statementReference }), sourceNote || 'Rekonsiliasi dari laporan payout Telegram.', now()).run();
  return json({ ok: true, reportId, periodKey, grossStars, netAmountMinor, currency, statementReference });
}

async function claimQuestReward(request, env, actor, questId) {
  const action = await requireIdempotency(env.DB, actor.id, request, 'QUEST_CLAIM');
  if (action.cached) return json(action.cached);
  const quest = await one(env.DB, 'SELECT q.reward_json,p.status FROM quests q JOIN player_quests p ON p.quest_id=q.quest_id WHERE q.quest_id=? AND p.user_id=?', questId, actor.id);
  if (!quest) throw new HttpError(404, 'Misi tidak ditemukan.');
  if (quest.status !== 'COMPLETED') throw new HttpError(409, 'Misi belum selesai atau hadiahnya sudah diklaim.');
  const reward = JSON.parse(quest.reward_json || '{}');
  const coins = requireInt(reward.coins || 0, 'reward.coins', 0, 1_000_000_000);
  const xp = requireInt(reward.xp || 0, 'reward.xp', 0, 1_000_000_000);
  const timestamp = now();
  const orderId = uid();
  const wallet = await one(env.DB, 'SELECT coins FROM wallets WHERE user_id=?', actor.id);
  const result = { ok: true, questId, coins, xp, balance: Number(wallet.coins) + coins };
  await env.DB.batch([
    stmt(env.DB, "UPDATE player_quests SET status='CLAIMED',claimed_at=? WHERE user_id=? AND quest_id=? AND status='COMPLETED'", timestamp, actor.id, questId),
    assertion(env.DB, `${action.key}:quest`),
    stmt(env.DB, 'UPDATE wallets SET coins=coins+?,updated_at=? WHERE user_id=?', coins, timestamp, actor.id),
    stmt(env.DB, 'UPDATE player_progress SET xp=xp+?,level=?,updated_at=? WHERE user_id=?', xp, calcLevel(Number((await one(env.DB, 'SELECT xp FROM player_progress WHERE user_id=?', actor.id))?.xp || 0) + xp).level, timestamp, actor.id),
    stmt(env.DB, 'INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) SELECT ?,?,?,?,coins,\'QUEST_REWARD\',\'QUEST\',?,?,? FROM wallets WHERE user_id=? AND ? > 0', uid(), orderId, actor.id, coins, questId, `${action.key}:coin`, timestamp, actor.id, coins),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'QUEST_CLAIM', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await logEvent(env.DB, actor.id, 'quest_reward_claimed', { questId, coins, xp });
  return json(result);
}

async function createStarsInvoice(request, env, actor) {
  if (!(env.STARS_SALES_ENABLED === true || env.STARS_SALES_ENABLED === 'true')) throw new HttpError(503, 'Penjualan Stars belum dibuka. Harga dan konfigurasi komersial masih menunggu persetujuan.');
  const body = await bodyJSON(request);
  const sku = requireText(body.sku, 'sku', 80);
  const product = await one(env.DB, 'SELECT * FROM premium_catalog WHERE sku=? AND active=1', sku);
  if (!product) throw new HttpError(404, 'Produk premium tidak ditemukan.');
  const orderId = uid();
  const payload = `tfs:${orderId}:${crypto.randomUUID()}`;
  const timestamp = now();
  await env.DB.prepare("INSERT INTO stars_purchase_orders(id,user_id,sku,invoice_payload,stars_amount,currency,status,created_at) VALUES (?,?,?,?,?,'XTR','PENDING',?)")
    .bind(orderId, actor.id, sku, payload, product.stars_price, timestamp).run();
  try {
    const url = await telegramBotCall(env.TELEGRAM_BOT_TOKEN, 'createInvoiceLink', {
      title: String(product.title).slice(0, 32), description: String(product.description).slice(0, 255),
      payload, provider_token: '', currency: 'XTR', prices: [{ label: String(product.title).slice(0, 32), amount: Number(product.stars_price) }],
    });
    return json({ ok: true, orderId, invoiceUrl: url, currency: 'XTR', amount: product.stars_price });
  } catch (error) {
    await env.DB.prepare("UPDATE stars_purchase_orders SET status='FAILED' WHERE id=? AND status='PENDING'").bind(orderId).run();
    throw new HttpError(502, error.message);
  }
}

async function sendTelegramMessage(env, chatId, text, replyMarkup = undefined) {
  const payload = { chat_id: chatId, text, parse_mode: 'HTML', ...(replyMarkup ? { reply_markup: replyMarkup } : {}) };
  return telegramBotCall(env.TELEGRAM_BOT_TOKEN, 'sendMessage', payload);
}

async function processStarsRefund(env, { invoicePayload, chargeId, actorTelegramId = null, reason = 'Telegram refund' }) {
  const order = await one(env.DB, 'SELECT o.*,u.telegram_id FROM stars_purchase_orders o JOIN users u ON u.id=o.user_id WHERE o.invoice_payload=?', String(invoicePayload));
  if (!order) throw new HttpError(404, 'Pesanan Stars tidak ditemukan.');
  const transaction = await one(env.DB, 'SELECT * FROM stars_transactions WHERE purchase_order_id=?', order.id);
  if (!transaction || transaction.telegram_payment_charge_id !== String(chargeId)) throw new HttpError(409, 'ID transaksi refund tidak cocok dengan pembayaran yang tercatat.');
  if (order.status === 'REFUNDED') return { ok: true, orderId: order.id, status: 'REFUNDED', alreadyRefunded: true };
  if (order.status !== 'PAID') throw new HttpError(409, 'Hanya pesanan PAID yang dapat di-refund.');
  const timestamp = now();
  await env.DB.batch([
    stmt(env.DB, "UPDATE stars_purchase_orders SET status='REFUNDED' WHERE id=? AND status='PAID'", order.id),
    assertion(env.DB, `stars-refund:${order.id}:order`),
    stmt(env.DB, "UPDATE premium_entitlements SET status='REVOKED' WHERE source_order_id=? AND status='ACTIVE'", order.id),
    stmt(env.DB, 'INSERT INTO admin_audit_logs(id,actor_telegram_id,actor_role,action,target_type,target_id,old_value_json,new_value_json,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', uid(), String(actorTelegramId || 'TELEGRAM'), actorTelegramId ? 'SUPPORT' : 'SYSTEM', 'STARS_REFUND', 'STARS_ORDER', order.id, JSON.stringify({ status: 'PAID', entitlement: 'ACTIVE' }), JSON.stringify({ status: 'REFUNDED', entitlement: 'REVOKED' }), String(reason).slice(0,500), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id=?', `stars-refund:${order.id}:order:assert`),
  ]);
  await logEvent(env.DB, order.user_id, 'stars_refund', { orderId: order.id });
  return { ok: true, orderId: order.id, status: 'REFUNDED', alreadyRefunded: false };
}

async function adminRefundStars(request, env, actor) {
  requireRole(actor, ['OWNER','SUPPORT']);
  const body = await bodyJSON(request);
  const orderId = requireText(body.orderId, 'orderId', 80);
  const reason = requireReason(body.reason);
  const order = await one(env.DB, 'SELECT o.*,u.telegram_id,t.telegram_payment_charge_id FROM stars_purchase_orders o JOIN users u ON u.id=o.user_id JOIN stars_transactions t ON t.purchase_order_id=o.id WHERE o.id=?', orderId);
  if (!order) throw new HttpError(404, 'Pesanan atau transaksi Stars tidak ditemukan.');
  if (order.status === 'REFUNDED') return json({ ok: true, orderId, status: 'REFUNDED', alreadyRefunded: true });
  if (order.status !== 'PAID') throw new HttpError(409, 'Pesanan belum PAID.');
  await telegramBotCall(env.TELEGRAM_BOT_TOKEN, 'refundStarPayment', { user_id: Number(order.telegram_id), telegram_payment_charge_id: order.telegram_payment_charge_id });
  return json(await processStarsRefund(env, { invoicePayload: order.invoice_payload, chargeId: order.telegram_payment_charge_id, actorTelegramId: actor.telegram_id, reason }));
}

async function handleTelegramWebhook(request, env) {
  const received = request.headers.get('X-Telegram-Bot-Api-Secret-Token');
  if (!verifyWebhookSecret(received, env.TELEGRAM_WEBHOOK_SECRET)) throw new HttpError(401, 'Invalid Telegram webhook secret.');
  await enforceRateLimit(env.DB, 'telegram-webhook', 'TELEGRAM_WEBHOOK', 120, 60);
  const update = await bodyJSON(request);
  if (update.pre_checkout_query) {
    const query = update.pre_checkout_query;
    const order = await one(env.DB, 'SELECT o.*,u.telegram_id FROM stars_purchase_orders o JOIN users u ON u.id=o.user_id WHERE o.invoice_payload=?', String(query.invoice_payload));
    const valid = order && order.status === 'PENDING' && Number(order.stars_amount) === Number(query.total_amount) && query.currency === 'XTR' && String(order.telegram_id) === String(query.from.id);
    await telegramBotCall(env.TELEGRAM_BOT_TOKEN, 'answerPreCheckoutQuery', {
      pre_checkout_query_id: query.id, ok: Boolean(valid), ...(valid ? {} : { error_message: 'Pesanan tidak valid atau sudah kedaluwarsa. Silakan buat invoice baru.' }),
    });
    return json({ ok: true, checkout: Boolean(valid) });
  }
  const message = update.message;
  if (message?.successful_payment) {
    const payment = message.successful_payment;
    const order = await one(env.DB, 'SELECT o.*,u.telegram_id,p.entitlement_type,p.entitlement_payload FROM stars_purchase_orders o JOIN users u ON u.id=o.user_id JOIN premium_catalog p ON p.sku=o.sku WHERE o.invoice_payload=?', String(payment.invoice_payload));
    if (!order || String(order.telegram_id) !== String(message.from.id) || payment.currency !== 'XTR' || Number(payment.total_amount) !== Number(order.stars_amount)) {
      throw new HttpError(400, 'Successful payment does not match an order.');
    }
    const existing = await one(env.DB, 'SELECT id,telegram_payment_charge_id FROM stars_transactions WHERE telegram_payment_charge_id=? OR purchase_order_id=?', String(payment.telegram_payment_charge_id), order.id);
    if (existing && existing.telegram_payment_charge_id !== String(payment.telegram_payment_charge_id)) throw new HttpError(409, 'Pesanan sudah tercatat dengan ID pembayaran lain.');
    if (!existing) {
      const timestamp = now();
      const transactionId = uid();
      await env.DB.batch([
        stmt(env.DB, "UPDATE stars_purchase_orders SET status='PAID',paid_at=? WHERE id=? AND status='PENDING'", timestamp, order.id),
        assertion(env.DB, `stars:${order.id}:order`),
        stmt(env.DB, 'INSERT INTO stars_transactions(id,purchase_order_id,telegram_payment_charge_id,provider_payment_charge_id,currency,total_amount,telegram_user_id,payload,created_at) VALUES (?,?,?,?,\'XTR\',?,?,?,?)', transactionId, order.id, String(payment.telegram_payment_charge_id), payment.provider_payment_charge_id || null, Number(payment.total_amount), String(message.from.id), String(payment.invoice_payload), timestamp),
        stmt(env.DB, 'INSERT INTO premium_entitlements(id,user_id,sku,source_order_id,entitlement_json,granted_at) VALUES (?,?,?,?,?,?)', uid(), order.user_id, order.sku, order.id, order.entitlement_payload, timestamp),
        stmt(env.DB, 'DELETE FROM tx_assertions WHERE id=?', `stars:${order.id}:order:assert`),
      ]);
      await logEvent(env.DB, order.user_id, 'stars_purchase_success', { sku: order.sku, stars: order.stars_amount });
    }
    await sendTelegramMessage(env, message.chat.id, 'Pembayaran Stars berhasil. Produk premium sudah terhubung ke akunmu.');
    return json({ ok: true, payment: 'recorded' });
  }
  if (message?.refunded_payment) {
    const refund = message.refunded_payment;
    if (refund.currency !== 'XTR') throw new HttpError(400, 'Refund currency must be XTR.');
    const order = await one(env.DB, 'SELECT o.stars_amount,u.telegram_id FROM stars_purchase_orders o JOIN users u ON u.id=o.user_id WHERE o.invoice_payload=?', String(refund.invoice_payload));
    if (!order || String(order.telegram_id) !== String(message.from.id) || Number(order.stars_amount) !== Number(refund.total_amount)) throw new HttpError(400, 'Refund tidak cocok dengan pemilik atau nilai pesanan.');
    const result = await processStarsRefund(env, { invoicePayload: refund.invoice_payload, chargeId: refund.telegram_payment_charge_id, reason: 'Telegram refunded_payment update' });
    return json({ ok: true, refund: result.status });
  }
  if (message?.text) {
    const command = String(message.text).trim().split(/\s+/)[0].split('@')[0].toLowerCase();
    if (command === '/start') {
      const url = env.APP_URL || env.APP_ORIGIN;
      const keyboard = url ? { inline_keyboard: [[{ text: 'Buka Lembah Emas', web_app: { url } }]] } : undefined;
      await sendTelegramMessage(env, message.chat.id, 'Selamat datang di <b>Telegram Farm Simulator</b>. Bangun kebunmu, temukan rahasia Benih Leluhur, dan hadapi intrik Desa Lembah Emas.', keyboard);
    } else if (command === '/paysupport') {
      const contact = env.SUPPORT_CONTACT || 'silakan kirim detail pesanan melalui chat ini';
      await sendTelegramMessage(env, message.chat.id, `Bantuan pembayaran: ${contact}. Sertakan tanggal dan ID pesanan, jangan kirim kode rahasia atau data kartu.`);
    } else {
      await sendTelegramMessage(env, message.chat.id, 'Gunakan tombol Buka Lembah Emas untuk memainkan game.');
    }
  }
  return json({ ok: true });
}

async function adminDashboard(env, actor) {
  requireRole(actor, ['OWNER','ECONOMY_ADMIN','MODERATOR','SUPPORT','CONTENT_EDITOR']);
  const summary = await adminSummary(env.DB);
  const market = await all(env.DB, 'SELECT c.*,s.stock_qty,s.buyback_budget,s.daily_buyback_budget,b.remaining_budget,b.daily_budget,b.remaining_quota,b.price_per_unit FROM official_market_catalog c LEFT JOIN official_market_stock s ON s.item_id=c.item_id LEFT JOIN official_market_buyback_rules b ON b.item_id=c.item_id ORDER BY c.display_name');
  const disputes = await all(env.DB, "SELECT d.*,o.item_id,o.gross_coins,o.buyer_user_id,o.seller_user_id FROM p2p_disputes d JOIN p2p_orders o ON o.id=d.order_id WHERE d.status IN ('OPEN','UNDER_REVIEW') ORDER BY d.created_at ASC LIMIT 100");
  const fraud = await all(env.DB, "SELECT * FROM fraud_signals WHERE status='OPEN' ORDER BY created_at DESC LIMIT 100");
  const premiums = await all(env.DB, 'SELECT sku,title,description,stars_price,active FROM premium_catalog ORDER BY title');
  const starsOrders = await all(env.DB, 'SELECT o.id,o.sku,o.stars_amount,o.currency,o.status,o.created_at,o.paid_at,u.telegram_id,p.display_name,t.telegram_payment_charge_id FROM stars_purchase_orders o JOIN users u ON u.id=o.user_id JOIN user_profiles p ON p.user_id=u.id LEFT JOIN stars_transactions t ON t.purchase_order_id=o.id ORDER BY o.created_at DESC LIMIT 100');
  const expenses = await all(env.DB, 'SELECT id,label,category,amount_minor,currency,period_key,created_at FROM operating_expenses ORDER BY created_at DESC LIMIT 100');
  return json({ summary, market, disputes, fraud, premiums, starsOrders, expenses });
}

async function openDispute(request, env, actor, orderId) {
  const body = await bodyJSON(request);
  const reason = requireReason(body.reason);
  const order = await one(env.DB, 'SELECT * FROM p2p_orders WHERE id=? AND (buyer_user_id=? OR seller_user_id=?)', orderId, actor.id, actor.id);
  if (!order) throw new HttpError(404, 'Order tidak ditemukan.');
  if (order.status !== 'PENDING') throw new HttpError(409, 'Sengketa hanya dapat dibuka selama koin dan barang masih tertahan di escrow.');
  const existing = await one(env.DB, "SELECT id FROM p2p_disputes WHERE order_id=? AND status IN ('OPEN','UNDER_REVIEW')", orderId);
  if (existing) throw new HttpError(409, 'Sengketa untuk order ini sudah dibuka.');
  const disputeId = uid();
  const timestamp = now();
  const operationKey = `p2p-dispute:${orderId}`;
  await env.DB.batch([
    stmt(env.DB, "UPDATE p2p_orders SET status='DISPUTED' WHERE id=? AND status='PENDING'", orderId),
    assertion(env.DB, `${operationKey}:order`),
    stmt(env.DB, "UPDATE p2p_escrows SET status='FROZEN',updated_at=? WHERE order_id=? AND asset_type='ITEM' AND status='LOCKED' AND quantity=?", timestamp, orderId, Number(order.quantity)),
    assertion(env.DB, `${operationKey}:item-escrow`),
    stmt(env.DB, "UPDATE p2p_escrows SET status='FROZEN',updated_at=? WHERE order_id=? AND asset_type='COIN' AND status='LOCKED' AND coin_amount=?", timestamp, orderId, Number(order.gross_coins)),
    assertion(env.DB, `${operationKey}:coin-escrow`),
    stmt(env.DB, "INSERT INTO p2p_disputes(id,order_id,opened_by,reason,evidence_json,status,created_at) VALUES (?,?,?,?,?,'OPEN',?)", disputeId, orderId, actor.id, reason, JSON.stringify(Array.isArray(body.evidence) ? body.evidence.slice(0,5) : []), timestamp),
    stmt(env.DB, 'INSERT INTO fraud_signals(id,user_id,signal_type,severity,payload_json,created_at) VALUES (?,?,?,?,?,?)', uid(), actor.id, 'P2P_DISPUTE', 'LOW', JSON.stringify({ disputeId, orderId }), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${operationKey}%`),
  ]);
  return json({ ok: true, disputeId, orderId, status: 'DISPUTED' });
}

async function adminResolveDispute(request, env, actor, disputeId) {
  requireRole(actor, ['OWNER','ECONOMY_ADMIN','MODERATOR']);
  const body = await bodyJSON(request);
  const decision = requireText(body.decision, 'decision', 30);
  const reason = requireReason(body.reason);
  if (!['RESOLVED_BUYER','RESOLVED_SELLER','REJECTED'].includes(decision)) throw new HttpError(400, 'Keputusan tidak valid.');
  const dispute = await one(env.DB, "SELECT * FROM p2p_disputes WHERE id=? AND status IN ('OPEN','UNDER_REVIEW')", disputeId);
  if (!dispute) throw new HttpError(404, 'Sengketa aktif tidak ditemukan.');
  const order = await one(env.DB, "SELECT * FROM p2p_orders WHERE id=? AND status='DISPUTED'", dispute.order_id);
  if (!order) throw new HttpError(409, 'Order tidak lagi menunggu keputusan sengketa.');
  const timestamp = now();
  const audit = stmt(env.DB, 'INSERT INTO admin_audit_logs(id,actor_telegram_id,actor_role,action,target_type,target_id,old_value_json,new_value_json,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)', uid(), actor.telegram_id, actor.role, 'P2P_DISPUTE_RESOLVE', 'DISPUTE', disputeId, JSON.stringify({ status: dispute.status, orderStatus: order.status }), JSON.stringify({ status: decision, orderStatus: decision === 'RESOLVED_BUYER' ? 'CANCELLED' : 'SETTLED' }), reason, timestamp);
  const updateDispute = stmt(env.DB, 'UPDATE p2p_disputes SET status=?,decision=?,reviewed_by=?,resolved_at=? WHERE id=? AND status IN (\'OPEN\',\'UNDER_REVIEW\')', decision, reason, actor.telegram_id, timestamp, disputeId);
  const checkDispute = assertion(env.DB, `p2p-dispute-resolution:${disputeId}:dispute`);
  if (decision === 'RESOLVED_BUYER') {
    await refundDisputedP2POrder(env.DB, order.id, timestamp, [updateDispute, checkDispute, audit]);
    await logEvent(env.DB, actor.id, 'p2p_dispute_refunded_buyer', { disputeId, orderId: order.id });
    return json({ ok: true, disputeId, orderId: order.id, status: decision, orderStatus: 'CANCELLED' });
  }
  await settleP2POrder(env.DB, order.id, timestamp, 'DISPUTED', [updateDispute, checkDispute, audit]);
  await logEvent(env.DB, actor.id, 'p2p_dispute_released_seller', { disputeId, orderId: order.id, decision });
  return json({ ok: true, disputeId, orderId: order.id, status: decision, orderStatus: 'SETTLED' });
}


async function purchaseBuilding(request, env, actor) {
  const body = await bodyJSON(request);
  const buildingType = requireText(body.buildingType, 'buildingType', 40);
  const action = await requireIdempotency(env.DB, actor.id, request, 'BUILDING');
  if (action.cached) return json(action.cached);
  const catalog = await one(env.DB, 'SELECT * FROM building_catalog WHERE building_type=? AND active=1', buildingType);
  if (!catalog) throw new HttpError(404, 'Bangunan tidak ditemukan.');
  const progress = await one(env.DB, 'SELECT level FROM player_progress WHERE user_id=?', actor.id);
  if (Number(progress?.level || 1) < Number(catalog.unlock_level)) throw new HttpError(403, `Bangunan terbuka pada level ${catalog.unlock_level}.`);
  const existing = await one(env.DB, 'SELECT id,level FROM buildings WHERE user_id=? AND building_type=?', actor.id, buildingType);
  if (existing && Number(existing.level) >= Number(catalog.max_level)) throw new HttpError(409, 'Bangunan sudah mencapai level maksimum.');
  const nextLevel = existing ? Number(existing.level) + 1 : 1;
  const cost = Number(catalog.base_cost) * (existing ? Number(existing.level) : 1);
  const timestamp = now();
  const transactionId = uid();
  const buildingId = existing?.id || uid();
  const result = { ok: true, buildingId, buildingType, name: catalog.name, level: nextLevel, cost };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE wallets SET coins=coins-?,updated_at=? WHERE user_id=? AND coins-reserved_coins>=?', cost, timestamp, actor.id, cost),
    assertion(env.DB, `${action.key}:wallet`),
    stmt(env.DB, 'INSERT INTO buildings(id,user_id,building_type,level,state_json,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id,building_type) DO UPDATE SET level=excluded.level,updated_at=excluded.updated_at WHERE buildings.level=?', buildingId, actor.id, buildingType, nextLevel, '{}', timestamp, Number(existing?.level || 0)),
    assertion(env.DB, `${action.key}:building`),
    stmt(env.DB, 'INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) SELECT ?,?,?,?,coins,\'BUILDING_PURCHASE\',\'VILLAGE\',?,?,? FROM wallets WHERE user_id=?', uid(), transactionId, actor.id, -cost, buildingId, `${action.key}:coin`, timestamp, actor.id),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'BUILDING', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await logEvent(env.DB, actor.id, existing ? 'building_upgraded' : 'building_built', { buildingType, level: nextLevel, cost });
  return json(result);
}

async function purchaseAnimal(request, env, actor) {
  const body = await bodyJSON(request);
  const animalType = requireText(body.animalType, 'animalType', 40);
  const action = await requireIdempotency(env.DB, actor.id, request, 'ANIMAL');
  if (action.cached) return json(action.cached);
  const animal = await one(env.DB, 'SELECT a.*,b.capacity_per_level FROM animal_catalog a JOIN building_catalog b ON b.building_type=a.required_building WHERE a.animal_type=? AND a.active=1', animalType);
  if (!animal) throw new HttpError(404, 'Hewan tidak ditemukan.');
  const habitat = await one(env.DB, 'SELECT id,level FROM buildings WHERE user_id=? AND building_type=?', actor.id, animal.required_building);
  if (!habitat) throw new HttpError(409, `Bangun ${animal.required_building} terlebih dahulu.`);
  const count = await one(env.DB, 'SELECT COUNT(*) AS count FROM animal_assets a JOIN animal_catalog c ON c.animal_type=a.animal_type WHERE a.user_id=? AND c.required_building=?', actor.id, animal.required_building);
  const capacity = Number(habitat.level) * Number(animal.capacity_per_level);
  if (Number(count?.count || 0) >= capacity) throw new HttpError(409, 'Kapasitas kandang sudah penuh. Tingkatkan bangunan untuk menambah kapasitas.');
  const timestamp = now();
  const id = uid();
  const transactionId = uid();
  const cost = Number(animal.coin_cost);
  const result = { ok: true, animalId: id, animalType, name: animal.name, cost };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE wallets SET coins=coins-?,updated_at=? WHERE user_id=? AND coins-reserved_coins>=?', cost, timestamp, actor.id, cost),
    assertion(env.DB, `${action.key}:wallet`),
    stmt(env.DB, 'INSERT INTO animal_assets(id,user_id,animal_type,level,health,last_fed_at,state_json,created_at) SELECT ?,?,?,1,100,NULL,?,? WHERE EXISTS (SELECT 1 FROM buildings b WHERE b.user_id=? AND b.building_type=? AND (SELECT COUNT(*) FROM animal_assets aa JOIN animal_catalog ac ON ac.animal_type=aa.animal_type WHERE aa.user_id=? AND ac.required_building=?) < b.level * ?)', id, actor.id, animalType, JSON.stringify({ next_product_at: 0, last_collected_at: 0 }), timestamp, actor.id, animal.required_building, actor.id, animal.required_building, Number(animal.capacity_per_level)),
    assertion(env.DB, `${action.key}:capacity`),
    stmt(env.DB, 'INSERT INTO coin_ledger(id,transaction_id,user_id,delta,balance_after,category,source_type,source_id,idempotency_key,created_at) SELECT ?,?,?,?,coins,\'ANIMAL_PURCHASE\',\'VILLAGE\',?,?,? FROM wallets WHERE user_id=?', uid(), transactionId, actor.id, -cost, id, `${action.key}:coin`, timestamp, actor.id),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'ANIMAL', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await logEvent(env.DB, actor.id, 'animal_purchased', { animalType, cost });
  return json(result);
}

async function feedAnimal(request, env, actor, animalId) {
  const body = await bodyJSON(request);
  const action = await requireIdempotency(env.DB, actor.id, request, 'ANIMAL_FEED');
  if (action.cached) return json(action.cached);
  const animal = await one(env.DB, 'SELECT a.*,c.feed_item_id,c.production_seconds,c.name FROM animal_assets a JOIN animal_catalog c ON c.animal_type=a.animal_type WHERE a.id=? AND a.user_id=?', animalId, actor.id);
  if (!animal) throw new HttpError(404, 'Hewan tidak ditemukan.');
  let state = {}; try { state = JSON.parse(animal.state_json || '{}'); } catch { state = {}; }
  if (Number(state.next_product_at || 0) > now()) throw new HttpError(409, 'Hewan masih memproses hasil pakan sebelumnya.');
  const timestamp = now();
  const id = uid();
  const result = { ok: true, animalId, animalName: animal.name, productReadyAt: timestamp + Number(animal.production_seconds) };
  await env.DB.batch([
    stmt(env.DB, 'UPDATE inventory SET quantity=quantity-1,updated_at=? WHERE user_id=? AND item_id=? AND quantity>=1', timestamp, actor.id, animal.feed_item_id),
    assertion(env.DB, `${action.key}:feed`),
    stmt(env.DB, 'UPDATE animal_assets SET health=MIN(100,health+20),last_fed_at=?,state_json=?,level=level,created_at=created_at WHERE id=? AND user_id=? AND CAST(json_extract(state_json,\'$.next_product_at\') AS INTEGER)<=?', timestamp, JSON.stringify({ ...state, next_product_at: timestamp + Number(animal.production_seconds) }), animalId, actor.id, timestamp),
    assertion(env.DB, `${action.key}:animal`),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'ANIMAL_FEED\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), id, actor.id, animal.feed_item_id, -1, animalId, `${action.key}:inventory`, timestamp, actor.id, animal.feed_item_id),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'ANIMAL_FEED', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  return json(result);
}

async function collectAnimalProduct(request, env, actor, animalId) {
  const action = await requireIdempotency(env.DB, actor.id, request, 'ANIMAL_COLLECT');
  if (action.cached) return json(action.cached);
  const animal = await one(env.DB, 'SELECT a.*,c.product_item_id,c.name,i.name AS product_name FROM animal_assets a JOIN animal_catalog c ON c.animal_type=a.animal_type JOIN item_catalog i ON i.item_id=c.product_item_id WHERE a.id=? AND a.user_id=?', animalId, actor.id);
  if (!animal) throw new HttpError(404, 'Hewan tidak ditemukan.');
  let state = {}; try { state = JSON.parse(animal.state_json || '{}'); } catch { state = {}; }
  const readyAt = Number(state.next_product_at || 0);
  const timestamp = now();
  if (!readyAt || readyAt > timestamp) throw new HttpError(409, 'Hasil ternak belum siap dipanen.');
  const quantity = Math.max(1, Number(animal.level));
  const result = { ok: true, animalId, animalName: animal.name, productItemId: animal.product_item_id, productName: animal.product_name, quantity };
  const transactionId = uid();
  await env.DB.batch([
    stmt(env.DB, 'UPDATE animal_assets SET state_json=? WHERE id=? AND user_id=? AND CAST(json_extract(state_json,\'$.next_product_at\') AS INTEGER)=?', JSON.stringify({ ...state, next_product_at: 0, last_collected_at: timestamp }), animalId, actor.id, readyAt),
    assertion(env.DB, `${action.key}:animal`),
    stmt(env.DB, 'INSERT INTO inventory(user_id,item_id,quantity,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=inventory.quantity+excluded.quantity,updated_at=excluded.updated_at', actor.id, animal.product_item_id, quantity, timestamp),
    stmt(env.DB, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'ANIMAL_PRODUCT\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), transactionId, actor.id, animal.product_item_id, quantity, animalId, `${action.key}:inventory`, timestamp, actor.id, animal.product_item_id),
    stmt(env.DB, 'INSERT INTO idempotency_records(idempotency_key,user_id,action_type,response_json,created_at) VALUES (?,?,?,?,?)', action.key, actor.id, 'ANIMAL_COLLECT', JSON.stringify(result), timestamp),
    stmt(env.DB, 'DELETE FROM tx_assertions WHERE id LIKE ?', `${action.key}%`),
  ]);
  await logEvent(env.DB, actor.id, 'animal_product_collected', { animalType: animal.animal_type, quantity });
  return json(result);
}

async function routeAPI(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === '/api/health' && request.method === 'GET') return json({ ok: true, service: 'telegram-farm-simulator', version: '2.1.19', time: now() });
  if (path === '/api/auth/telegram' && request.method === 'POST') {
    const edgeIp = request.headers.get('CF-Connecting-IP') || 'unknown';
    await enforceRateLimit(env.DB, `ip:${edgeIp}`, 'TELEGRAM_AUTH', 12, 60);
    return authTelegram(request, env);
  }
  if (path === '/api/auth/dev' && request.method === 'POST') return authDev(request, env);
  if (path === '/telegram/webhook' && request.method === 'POST') return handleTelegramWebhook(request, env);
  if (request.method === 'GET' && webFiles[path]) {
    const type = path === '/app.js' ? 'text/javascript; charset=utf-8' : path === '/style.css' ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8';
    return new Response(webFiles[path], { headers: { 'content-type': type, 'cache-control': path === '/' ? 'no-store' : 'public, max-age=300' } });
  }
  if (!path.startsWith('/api/')) throw new HttpError(404, 'Not found.');
  const actor = await authenticate(request, env);
  if (request.method === 'POST') {
    let actionKey = 'GAMEPLAY_WRITE';
    let limit = 30;
    if (path.startsWith('/api/market/p2p/')) {
      actionKey = 'P2P_WRITE';
      limit = 10;
    } else if (path.startsWith('/api/market/official/')) {
      actionKey = 'OFFICIAL_MARKET_WRITE';
      limit = 20;
    } else if (path.startsWith('/api/social/')) {
      actionKey = 'SOCIAL_WRITE';
      limit = 20;
    } else if (path.startsWith('/api/admin/')) {
      actionKey = 'ADMIN_WRITE';
      limit = 20;
    }
    await enforceRateLimit(env.DB, `user:${actor.id}`, actionKey, limit, 60);
  }
  let match;
  if (path === '/api/bootstrap' && request.method === 'GET') return json(await bootstrap(env.DB, actor, env));
  if (path === '/api/me' && request.method === 'GET') return json({ id: actor.id, telegramId: actor.telegram_id, displayName: actor.display_name, role: actor.role });
  if (path === '/api/village/buildings' && request.method === 'POST') return purchaseBuilding(request, env, actor);
  if (path === '/api/village/animals' && request.method === 'POST') return purchaseAnimal(request, env, actor);
  match = path.match(/^\/api\/village\/animals\/([^/]+)\/(feed|collect)$/);
  if (match && request.method === 'POST') return match[2] === 'feed' ? feedAnimal(request, env, actor, decodeURIComponent(match[1])) : collectAnimalProduct(request, env, actor, decodeURIComponent(match[1]));

  match = path.match(/^\/api\/plots\/([^/]+)\/(plant|water|harvest)$/);
  if (match && request.method === 'POST') {
    const plotId = decodeURIComponent(match[1]);
    if (match[2] === 'plant') return plantCrop(request, env, actor, plotId);
    if (match[2] === 'water') return waterPlot(request, env, actor, plotId);
    return harvestPlot(request, env, actor, plotId);
  }
  if (path === '/api/market/official' && request.method === 'GET') {
    const data = await all(env.DB, 'SELECT c.item_id,c.display_name,c.sell_price,c.buyback_price,c.status,s.stock_qty,b.price_per_unit,b.remaining_budget,b.remaining_quota FROM official_market_catalog c LEFT JOIN official_market_stock s ON s.item_id=c.item_id LEFT JOIN official_market_buyback_rules b ON b.item_id=c.item_id WHERE c.status<>\'UNAVAILABLE\' ORDER BY c.display_name');
    return json({ items: data, paused: await getConfig(env.DB, 'official_market_paused', false) === true });
  }
  if (path === '/api/market/official/buy' && request.method === 'POST') return officialMarketBuy(request, env, actor);
  if (path === '/api/market/official/sell' && request.method === 'POST') return officialMarketSell(request, env, actor);
  if (path === '/api/market/p2p/listings' && request.method === 'GET') {
    const access = await requireP2PAccess(env.DB, env);
    return json({ listings: await getP2PListings(env.DB, { userId: actor.id, itemId: url.searchParams.get('itemId') || undefined }), ...access });
  }
  if (path === '/api/market/p2p/orders' && request.method === 'GET') {
    const access = await requireP2PAccess(env.DB, env);
    const orders = await all(env.DB, "SELECT o.id,o.listing_id,o.buyer_user_id,o.seller_user_id,o.item_id,i.name AS item_name,o.quantity,o.gross_coins,o.tax_coins,o.net_coins,o.status,o.created_at,o.settles_at,o.settled_at,d.status AS dispute_status FROM p2p_orders o JOIN item_catalog i ON i.item_id=o.item_id LEFT JOIN p2p_disputes d ON d.order_id=o.id WHERE o.buyer_user_id=? OR o.seller_user_id=? ORDER BY o.created_at DESC LIMIT 50", actor.id, actor.id);
    return json({ orders, ...access });
  }
  if (path === '/api/market/p2p/listings' && request.method === 'POST') return createP2PListing(request, env, actor);
  match = path.match(/^\/api\/market\/p2p\/listings\/([^/]+)\/(buy|cancel)$/);
  if (match && request.method === 'POST') return match[2] === 'buy' ? buyP2PListing(request, env, actor, decodeURIComponent(match[1])) : cancelP2PListing(request, env, actor, decodeURIComponent(match[1]));
  match = path.match(/^\/api\/market\/p2p\/orders\/([^/]+)\/dispute$/);
  if (match && request.method === 'POST') return openDispute(request, env, actor, decodeURIComponent(match[1]));
  if (path === '/api/story/choose' && request.method === 'POST') return chooseStory(request, env, actor);
  if (path === '/api/world/progression' && request.method === 'GET') return json(await getWorldProgression(env.DB, actor.id));
  match = path.match(/^\/api\/world\/regions\/([^/]+)\/(unlock|select)$/);
  if (match && request.method === 'POST') return match[2] === 'unlock' ? unlockWorldRegion(request, env, actor, decodeURIComponent(match[1])) : selectWorldRegion(request, env, actor, decodeURIComponent(match[1]));
  match = path.match(/^\/api\/world\/events\/([^/]+)\/(contribute|claim)$/);
  if (match && request.method === 'POST') return match[2] === 'contribute' ? contributeWorldEvent(request, env, actor, decodeURIComponent(match[1])) : claimWorldEventReward(request, env, actor, decodeURIComponent(match[1]));
  if (path === '/api/world/prestige' && request.method === 'POST') return performPrestige(request, env, actor);
  if (path === '/api/social/overview' && request.method === 'GET') return json(await socialOverview(env.DB, actor));
  if (path === '/api/social/settings' && request.method === 'POST') return updateSocialSettings(request, env, actor);
  match = path.match(/^\/api\/social\/players\/([^/]+)\/garden$/);
  if (match && request.method === 'GET') return json(await getPublicGarden(env.DB, actor, decodeURIComponent(match[1])));
  match = path.match(/^\/api\/social\/players\/([^/]+)\/(visit|praise|help)$/);
  if (match && request.method === 'POST') {
    const targetId=decodeURIComponent(match[1]);
    if(match[2]==='visit')return recordSocialVisit(request,env,actor,targetId);
    if(match[2]==='praise')return praisePlayer(request,env,actor,targetId);
    return helpPlayer(request,env,actor,targetId);
  }
  if (path === '/api/social/safety' && request.method === 'POST') return setPlayerSafety(request, env, actor);
  if (path === '/api/social/report' && request.method === 'POST') return reportPlayer(request, env, actor);
  if (path === '/api/quests' && request.method === 'GET') return json({ quests: await all(env.DB, 'SELECT q.*,pq.status,pq.progress_json FROM quests q LEFT JOIN player_quests pq ON pq.quest_id=q.quest_id AND pq.user_id=? WHERE q.active=1', actor.id) });
  match = path.match(/^\/api\/quests\/([^/]+)\/claim$/);
  if (match && request.method === 'POST') return claimQuestReward(request, env, actor, decodeURIComponent(match[1]));
  if (path === '/api/stars/catalog' && request.method === 'GET') return json({ enabled: env.STARS_SALES_ENABLED === true || env.STARS_SALES_ENABLED === 'true', products: await all(env.DB, 'SELECT sku,title,description,stars_price,entitlement_type FROM premium_catalog WHERE active=1 ORDER BY stars_price') });
  if (path === '/api/stars/invoice' && request.method === 'POST') return createStarsInvoice(request, env, actor);
  if (path === '/api/admin/dashboard' && request.method === 'GET') return adminDashboard(env, actor);
  if (path === '/api/admin/market/catalog' && request.method === 'POST') return adminMarketUpdate(request, env, actor);
  if (path === '/api/admin/economy/config' && request.method === 'POST') return adminControlUpdate(request, env, actor);
  if (path === '/api/admin/expenses' && request.method === 'POST') return adminAddExpense(request, env, actor);
  if (path === '/api/admin/stars/settlements' && request.method === 'POST') return adminRecordStarsPayout(request, env, actor);
  if (path === '/api/admin/stars/refund' && request.method === 'POST') return adminRefundStars(request, env, actor);
  match = path.match(/^\/api\/admin\/p2p\/disputes\/([^/]+)\/resolve$/);
  if (match && request.method === 'POST') return adminResolveDispute(request, env, actor, decodeURIComponent(match[1]));
  if (path === '/api/terms' && request.method === 'GET') return json({ text: 'Koin adalah mata uang virtual internal game. Koin tidak dapat ditukar, dicairkan, dijual, atau dikonversi menjadi Stars, uang fiat, maupun kripto. Item premium non-tradable. P2P publik tunduk pada policy review dan moderasi.' });
  throw new HttpError(404, 'API endpoint not found.');
}

async function handle(request, env, ctx) {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request, env) });
  try {
    const response = await routeAPI(request, env, ctx);
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(corsHeaders(request, env))) headers.set(key, value);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('referrer-policy', 'strict-origin-when-cross-origin');
    headers.set('x-frame-options', 'SAMEORIGIN');
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    const transactionConflict = String(error?.message || '').includes('CHECK constraint failed: ok = 1');
    const status = error instanceof HttpError ? error.status : transactionConflict ? 409 : 500;
    const message = error instanceof HttpError ? error.message : transactionConflict ? 'Transaksi dibatalkan karena saldo, stok, kuota, atau status berubah sebelum settlement.' : 'Internal server error.';
    if (!(error instanceof HttpError) && !transactionConflict) console.error(JSON.stringify({ event: 'request_error', message: error?.message, path: new URL(request.url).pathname }));
    const headers = corsHeaders(request, env);
    return json({ error: message, ...(error instanceof HttpError && error.details ? { details: error.details } : {}) }, status, headers);
  }
}

async function expireP2PListings(db, timestamp) {
  const expired = await all(db, "SELECT id,seller_user_id,item_id,remaining_quantity FROM p2p_listings WHERE status='ACTIVE' AND expires_at<=? AND remaining_quantity>0 ORDER BY expires_at ASC LIMIT 500", timestamp);
  let released = 0;
  for (const listing of expired) {
    const quantity = Number(listing.remaining_quantity);
    const key = `p2p-expire:${listing.id}`;
    await db.batch([
      stmt(db, 'INSERT INTO inventory(user_id,item_id,quantity,updated_at) VALUES (?,?,?,?) ON CONFLICT(user_id,item_id) DO UPDATE SET quantity=inventory.quantity+excluded.quantity,updated_at=excluded.updated_at', listing.seller_user_id, listing.item_id, quantity, timestamp),
      stmt(db, 'INSERT INTO inventory_ledger(id,transaction_id,user_id,item_id,delta,quantity_after,reason,source_id,idempotency_key,created_at) SELECT ?,?,?,?,?,quantity,\'P2P_ESCROW_EXPIRE_RELEASE\',?,?,? FROM inventory WHERE user_id=? AND item_id=?', uid(), key, listing.seller_user_id, listing.item_id, quantity, listing.id, `${key}:inventory`, timestamp, listing.seller_user_id, listing.item_id),
      stmt(db, "UPDATE p2p_listings SET status='EXPIRED',remaining_quantity=0,updated_at=? WHERE id=? AND status='ACTIVE' AND expires_at<=?", timestamp, listing.id, timestamp),
      assertion(db, `${key}:listing`),
      stmt(db, "UPDATE p2p_escrows SET status='RELEASED',quantity=0,updated_at=? WHERE listing_id=? AND order_id IS NULL AND asset_type='ITEM' AND status='LOCKED'", timestamp, listing.id),
    ]);
    released += quantity;
  }
  await db.batch([
    stmt(db, "UPDATE p2p_listings SET status='EXPIRED',updated_at=? WHERE status='ACTIVE' AND expires_at<=? AND remaining_quantity=0", timestamp, timestamp),
    stmt(db, "UPDATE p2p_escrows SET status='RELEASED',quantity=0,updated_at=? WHERE asset_type='ITEM' AND order_id IS NULL AND status='LOCKED' AND listing_id IN (SELECT id FROM p2p_listings WHERE status='EXPIRED')", timestamp),
  ]);
  return { listings: expired.length, released };
}

export default {
  fetch: handle,
  async scheduled(controller, env, ctx) {
    const timestamp = now();
    await env.DB.batch([
      stmt(env.DB, 'DELETE FROM telegram_initdata_replays WHERE created_at < ?', timestamp - 86_400),
      stmt(env.DB, 'DELETE FROM api_rate_limits WHERE window_start < ?', timestamp - 3_600),
    ]);
    const expiry = await expireP2PListings(env.DB, timestamp);
    const p2pSettlement = await settlePendingP2POrders(env.DB, timestamp);
    const dayStart = Math.floor(timestamp / 86_400) * 86_400;
    const existingSnapshot = await one(env.DB,
      "SELECT id FROM analytics_events WHERE event_name='system_daily_economy_snapshot' AND created_at>=? AND created_at<? LIMIT 1",
      dayStart, dayStart + 86_400);
    if (!existingSnapshot) {
      const [wallets, users, officialMarket, p2p] = await Promise.all([
        one(env.DB, 'SELECT COALESCE(SUM(coins),0) AS coins,COALESCE(SUM(reserved_coins),0) AS reserved FROM wallets'),
        one(env.DB, 'SELECT COUNT(*) AS count FROM users'),
        one(env.DB, 'SELECT COUNT(*) AS transactions,COALESCE(SUM(total_coins),0) AS volume FROM official_market_transactions'),
        one(env.DB, 'SELECT COUNT(*) AS transactions,COALESCE(SUM(gross_coins),0) AS volume,COALESCE(SUM(tax_coins),0) AS tax FROM p2p_transactions'),
      ]);
      await env.DB.prepare("INSERT INTO analytics_events(id,event_name,event_properties_json,created_at) VALUES (?,'system_daily_economy_snapshot',?,?)")
        .bind(uid(), JSON.stringify({ dayStart, timestamp, users: users.count, coinsInCirculation: wallets.coins, reservedCoins: wallets.reserved, officialMarket, p2p, expiredListings: expiry.listings, returnedItems: expiry.released, p2pAutoSettledOrders: p2pSettlement.settled }), timestamp).run();
    }
  },
};

export { handle, HttpError, bootstrap, ensurePlayer, adminSummary, adminControlUpdate, adminResolveDispute, settleP2POrder, refundDisputedP2POrder };
