export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function calcLevel(totalXp) {
  const xp = Math.max(0, Math.floor(Number(totalXp) || 0));
  let level = 1;
  let remaining = xp;
  let next = 100;
  while (remaining >= next && level < 1_000_000) {
    remaining -= next;
    level += 1;
    next = 100 + 25 * (level - 1) ** 2;
  }
  return { level, currentLevelXp: remaining, nextLevelXp: next, totalXp: xp };
}

export function getCropState(plot,crop,nowSeconds=Math.floor(Date.now()/1000)){
 if(!plot?.crop_id||!plot?.planted_at||!crop)return {stage:'EMPTY',progress:0,moisture:0,condition:'EMPTY',canHarvest:false,growthSeconds:0,readyAt:null};
 const duration=Math.max(1,Number(crop.grow_duration_seconds)||1),requirement=clamp(Number(crop.water_requirement||0),0,100),decay=Math.max(0,Number(crop.moisture_decay_rate||0));
 const lastCheckAt=Number(plot.last_condition_check_at??plot.planted_at),elapsed=Math.max(0,nowSeconds-lastCheckAt),startingMoisture=clamp(Number(plot.moisture??70),0,100),storedGrowth=Math.max(0,Number(plot.growth_seconds||0));
 let fullSeconds=0,mediumSeconds=0,lowSeconds=0;
 if(decay<=0){const factor=startingMoisture>=requirement?1:startingMoisture>=10?.8:.55;fullSeconds=elapsed*factor;}
 else{fullSeconds=startingMoisture>=requirement?Math.min(elapsed,Math.max(0,(startingMoisture-requirement)/decay)):0;const afterFull=Math.max(0,startingMoisture-fullSeconds*decay),remaining=Math.max(0,elapsed-fullSeconds);mediumSeconds=afterFull>=10?Math.min(remaining,Math.max(0,(afterFull-10)/decay)):0;lowSeconds=Math.max(0,remaining-mediumSeconds);}
 const growthDelta=decay<=0?fullSeconds:fullSeconds+mediumSeconds*.8+lowSeconds*.55,growthSeconds=storedGrowth+growthDelta,moisture=decay<=0?startingMoisture:clamp(startingMoisture-elapsed*decay,0,100);
 const oldReadyAt=Number(plot.ready_at||0);let readyAt=oldReadyAt>0?oldReadyAt:null;
 if(!readyAt&&growthSeconds>=duration){const needed=Math.max(0,duration-storedGrowth);let seconds;if(decay<=0){const factor=startingMoisture>=requirement?1:startingMoisture>=10?.8:.55;seconds=needed/factor;}else{const fullDuration=startingMoisture>=requirement?Math.max(0,(startingMoisture-requirement)/decay):0;if(needed<=fullDuration)seconds=needed;else{const afterFull=Math.max(0,startingMoisture-fullDuration*decay),mediumDuration=afterFull>=10?Math.max(0,(afterFull-10)/decay):0;if(needed<=fullDuration+mediumDuration*.8)seconds=fullDuration+(needed-fullDuration)/.8;else seconds=fullDuration+mediumDuration+(needed-fullDuration-mediumDuration*.8)/.55;}}readyAt=lastCheckAt+Math.ceil(seconds);}
 const afterReady=readyAt?Math.max(0,nowSeconds-readyAt):0;let condition=moisture<requirement?'DRY':'HEALTHY';
 if(readyAt&&afterReady>Number(crop.wither_after_seconds||259200))condition='WITHERED';else if(readyAt&&afterReady>Number(crop.harvest_window_seconds||86400))condition='OVERDUE';
 const progress=clamp(growthSeconds/duration,0,1),stage=condition==='WITHERED'?'WITHERED':progress>=1?'READY':progress>=.55?'GROWING':progress>=.18?'SPROUT':'SEED',factor=moisture>=requirement?1:moisture>=10?.8:.55;
 const remainingGrowth=Math.max(0,duration-growthSeconds);let etaSeconds=0;
 if(remainingGrowth>0){if(decay<=0)etaSeconds=remainingGrowth/factor;else{const fullDuration=moisture>=requirement?Math.max(0,(moisture-requirement)/decay):0,afterFull=Math.max(0,moisture-fullDuration*decay),mediumDuration=afterFull>=10?Math.max(0,(afterFull-10)/decay):0;if(remainingGrowth<=fullDuration)etaSeconds=remainingGrowth;else if(remainingGrowth<=fullDuration+mediumDuration*.8)etaSeconds=fullDuration+(remainingGrowth-fullDuration)/.8;else etaSeconds=fullDuration+mediumDuration+(remainingGrowth-fullDuration-mediumDuration*.8)/.55;}}
 return {stage,progress:progress>=1?100:Math.min(99,Math.floor(progress*100)),moisture,condition,canHarvest:progress>=1&&condition!=='WITHERED',secondsToReady:Math.max(0,Math.ceil(etaSeconds)),growthSeconds,readyAt};
}

export function isP2PPublicReady({
  requested = false,
  policyApproved = false,
  moderationReady = false,
  disputeResolutionReady = false,
  emergencyPaused = false,
} = {}) {
  return requested === true
    && policyApproved === true
    && moderationReady === true
    && disputeResolutionReady === true
    && emergencyPaused !== true;
}

export function calculateP2PTax(grossCoins, taxBps = 500) {
  const gross = Math.max(0, Math.floor(Number(grossCoins) || 0));
  const bps = clamp(Math.floor(Number(taxBps) || 0), 0, 10_000);
  const tax = Math.floor((gross * bps) / 10_000);
  return { gross, tax, net: gross - tax, taxBps: bps };
}

export function chooseHarvestQuality({ moisture, cropRequirement, watered, soilQuality = 50 }) {
  const care = clamp((Number(moisture || 0) - Number(cropRequirement || 0)) / 2 + (watered ? 10 : 0) + (Number(soilQuality) - 50) / 4, 0, 40);
  if (care >= 30) return 'PREMIUM';
  if (care >= 18) return 'RARE';
  return 'NORMAL';
}

export function deterministicStoryChoice(seed, eventId, behavior = {}) {
  const source = `${seed}|${eventId}|${JSON.stringify(behavior)}`;
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function isValidIdempotencyKey(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 128 && /^[a-zA-Z0-9._:-]+$/.test(value);
}

export function randomInt(min, max, cryptoApi = globalThis.crypto) {
  const lo = Math.ceil(min);
  const hi = Math.floor(max);
  if (hi <= lo) return lo;
  const range = hi - lo + 1;
  const values = new Uint32Array(1);
  cryptoApi.getRandomValues(values);
  return lo + (values[0] % range);
}