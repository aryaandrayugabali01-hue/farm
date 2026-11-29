import { deterministicStoryChoice } from './core.mjs';

function parseJSON(value, fallback) {
  try { return JSON.parse(value || ''); } catch { return fallback; }
}

function scoreEvent(event, context, historyByEvent, timestamp) {
  const trigger = parseJSON(event.trigger_json, {});
  const history = historyByEvent.get(event.event_id) || { count: 0, lastAt: 0 };
  const minLevel = Number(trigger.min_level || 1);
  const minHarvests = Number(trigger.min_harvests || 0);
  const minCoins = Number(trigger.min_coins || 0);
  if (Number(context.level || 1) < minLevel) return null;
  if (Number(context.harvests || 0) < minHarvests) return null;
  if (Number(context.coins || 0) < minCoins) return null;
  if (trigger.path && context.path !== trigger.path) return null;
  if (trigger.once === true && history.count > 0) return null;
  if (history.lastAt && timestamp - history.lastAt < Number(event.cooldown_seconds || 0)) return null;
  if (trigger.affinity_npc && Number(context.relationships?.[trigger.affinity_npc] || 0) < Number(trigger.min_affinity || 0)) return null;
  if (trigger.rival_npc && Number(context.relationships?.[trigger.rival_npc] || 0) > Number(trigger.max_rivalry || 0)) return null;
  if (trigger.world_event && !context.worldEvents?.includes(trigger.world_event)) return null;

  let score = Number(trigger.base_weight || 10);
  if (trigger.affinity_npc) score += Math.max(-5, Math.min(10, Number(context.relationships?.[trigger.affinity_npc] || 0) / 10));
  if (trigger.rival_npc) score += Math.max(0, Math.min(8, Math.abs(Number(context.relationships?.[trigger.rival_npc] || 0)) / 12));
  if (context.path && trigger.path === context.path) score += 9;
  score += Math.min(8, Number(context.reputation || 0) / 10);
  return { event, score, history };
}

/**
 * Deterministic, player-aware story director. Content is authored in the database;
 * the director only selects eligible events and never generates unreviewed text.
 */
export function selectDramaEvent({ events, context, history = [], currentEventId = null, storySeed = '', state = {}, now = Math.floor(Date.now() / 1000) }) {
  const historyByEvent = new Map();
  for (const row of history) {
    const previous = historyByEvent.get(row.event_id) || { count: 0, lastAt: 0 };
    previous.count += Number(row.count || 1);
    previous.lastAt = Math.max(previous.lastAt, Number(row.last_at || row.triggered_at || 0));
    historyByEvent.set(row.event_id, previous);
  }
  const candidates = events
    .filter((event) => Number(event.active) === 1 && event.event_id !== currentEventId)
    .map((event) => scoreEvent(event, context, historyByEvent, now))
    .filter(Boolean)
    .sort((a,b) => b.score - a.score || a.event.event_id.localeCompare(b.event.event_id));
  if (!candidates.length) return null;
  const pathCandidates = context.path
    ? candidates.filter(({event}) => parseJSON(event.trigger_json, {}).path === context.path)
    : [];
  const eligible = pathCandidates.length ? pathCandidates : candidates;
  const signature = deterministicStoryChoice(storySeed, currentEventId || 'start', {
    path: context.path || null,
    choices: (state.choices || []).slice(-5),
    level: context.level,
    relationships: context.relationships,
    candidates: eligible.map(({event}) => event.event_id),
  });
  const pool = eligible.slice(0, Math.min(4, eligible.length));
  const index = Number.parseInt(signature.slice(0,8),16) % pool.length;
  return pool[index].event;
}