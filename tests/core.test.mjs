import test from "node:test";
import assert from "node:assert/strict";
import {
  calcLevel,
  getCropState,
  calculateP2PTax,
  chooseHarvestQuality,
  deterministicStoryChoice,
  isValidIdempotencyKey,
  isP2PPublicReady
} from "../src/core.mjs";

test("level progression advances at cumulative XP thresholds", () => {
  assert.deepEqual(calcLevel(0), {
    level: 1,
    currentLevelXp: 0,
    nextLevelXp: 100,
    totalXp: 0
  });
  assert.deepEqual(calcLevel(100), {
    level: 2,
    currentLevelXp: 0,
    nextLevelXp: 125,
    totalXp: 100
  });
  assert.equal(calcLevel(225).level, 3);
});

test("crop growth and ready time use server timestamps and moisture decay", () => {
  const result = getCropState(
    {
      crop_id: "wheat",
      planted_at: 100,
      last_condition_check_at: 100,
      moisture: 80,
      growth_seconds: 0
    },
    {
      grow_duration_seconds: 30,
      water_requirement: 35,
      moisture_decay_rate: 0.035,
      harvest_window_seconds: 3600,
      wither_after_seconds: 86400
    },
    130
  );
  assert.equal(result.stage, "READY");
  assert.equal(result.canHarvest, true);
  assert.equal(result.progress, 100);
  assert.equal(result.readyAt, 130);
});

test("P2P default tax is 5 percent", () => {
  assert.deepEqual(calculateP2PTax(1000), {
    gross: 1000,
    tax: 50,
    net: 950,
    taxBps: 500
  });
});

test("harvest quality reflects moisture, watering, and soil quality", () => {
  assert.equal(
    chooseHarvestQuality({ moisture: 90, cropRequirement: 50, watered: true, soilQuality: 80 }),
    "PREMIUM"
  );
  assert.equal(
    chooseHarvestQuality({ moisture: 40, cropRequirement: 50, watered: false, soilQuality: 50 }),
    "NORMAL"
  );
});

test("story choice hash is deterministic", () => {
  const first = deterministicStoryChoice("seed-1", "opening-hu", { path: "heir" });
  const second = deterministicStoryChoice("seed-1", "opening-hu", { path: "heir" });
  assert.equal(first, second);
  assert.match(first, /^[a-f0-9]{8}$/);
});

test("idempotency keys accept bounded safe identifiers only", () => {
  assert.equal(isValidIdempotencyKey("plant:plot-001"), true);
  assert.equal(isValidIdempotencyKey("short"), false);
  assert.equal(isValidIdempotencyKey("bad key with spaces"), false);
});

test("P2P public access requires policy, moderation, and dispute readiness", () => {
  const complete = {
    requested: true,
    policyApproved: true,
    moderationReady: true,
    disputeResolutionReady: true,
    emergencyPaused: false
  };
  assert.equal(isP2PPublicReady(complete), true);
  for (const key of ["requested", "policyApproved", "moderationReady", "disputeResolutionReady"]) {
    assert.equal(isP2PPublicReady({ ...complete, [key]: false }), false, key);
  }
  assert.equal(isP2PPublicReady({ ...complete, emergencyPaused: true }), false);
  assert.equal(isP2PPublicReady({ ...complete, disputeResolutionReady: 1 }), false);
});
