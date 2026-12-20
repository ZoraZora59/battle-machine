import {
  createNeutralInput,
  getPrimaryById,
  getSecondaryById,
  type AiDifficulty,
  type InputState,
  type PlatformDef,
} from '@shared/index';
import type { RuntimeEntity, RuntimeProjectile } from './runtime';

interface DifficultyProfile {
  reactionIntervalMs: number;
  shieldChance: number;
  shieldLookaheadSec: number;
  aimErrorRad: number;
  leadFactor: number;
  fireAggression: number;
  meleeReactionPx: number;
  jumpChance: number;
}

const DIFFICULTY_PROFILES: Readonly<Record<AiDifficulty, DifficultyProfile>> = {
  easy: {
    reactionIntervalMs: 360,
    shieldChance: 0.22,
    shieldLookaheadSec: 0.16,
    aimErrorRad: 0.18,
    leadFactor: 0,
    fireAggression: 0.42,
    meleeReactionPx: 105,
    jumpChance: 0.012,
  },
  normal: {
    reactionIntervalMs: 180,
    shieldChance: 0.62,
    shieldLookaheadSec: 0.28,
    aimErrorRad: 0.08,
    leadFactor: 0.48,
    fireAggression: 0.72,
    meleeReactionPx: 130,
    jumpChance: 0.028,
  },
  hard: {
    reactionIntervalMs: 75,
    shieldChance: 0.9,
    shieldLookaheadSec: 0.36,
    aimErrorRad: 0.025,
    leadFactor: 0.85,
    fireAggression: 0.92,
    meleeReactionPx: 155,
    jumpChance: 0.045,
  },
};

function isMeleePreferred(ent: RuntimeEntity): boolean {
  const sec = ent.blueprint.secondaryId;
  const ch = ent.blueprint.chassisId;
  return (
    sec === 'secondary_chainsaw' ||
    sec === 'secondary_drill' ||
    sec === 'secondary_flipper' ||
    ch === 'chassis_saw_wheel'
  );
}

function detectIncomingThreat(
  self: RuntimeEntity,
  opponent: RuntimeEntity,
  projectiles: readonly RuntimeProjectile[],
  lookaheadSec: number,
): boolean {
  const selfCy = self.y + self.height * 0.5;
  for (const proj of projectiles) {
    if (proj.team === self.team) continue;
    if (proj.kind === 'flame') continue;
    const dx = self.x - proj.x;
    const dy = selfCy - proj.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 340) continue;
    // Projectile must be moving toward AI.
    if (dx * proj.vx + dy * proj.vy <= 0) continue;
    const speed = Math.hypot(proj.vx, proj.vy);
    const timeToHit = dist / Math.max(120, speed);
    if (timeToHit <= lookaheadSec) {
      const predictedY = proj.y + proj.vy * timeToHit;
      if (Math.abs(predictedY - selfCy) <= self.height * 0.85 || proj.blastRadius >= 40) {
        return true;
      }
    }
  }

  // Threat of imminent melee rush (especially flipper/drill/chainsaw).
  const oppDist = Math.abs(opponent.x - self.x);
  if (
    oppDist <= 115 &&
    (opponent.flags.meleeActive || opponent.flags.dashing) &&
    Math.abs(opponent.y - self.y) <= 75
  ) {
    return true;
  }

  return false;
}

export function computeAiInput(
  self: RuntimeEntity,
  opponent: RuntimeEntity,
  projectiles: readonly RuntimeProjectile[],
  _platforms: readonly PlatformDef[],
  difficulty: AiDifficulty,
  dtMs: number,
  rng: () => number,
): InputState {
  const input = createNeutralInput();
  if (!self.alive || !opponent.alive) return input;

  if (!self.aiMemory) {
    self.aiMemory = {
      reactionTimerMs: 0,
      decisionTimerMs: 0,
      strafeDir: self.x > opponent.x ? -1 : 1,
      burstHoldMs: 0,
      burstRestMs: 0,
      wantJump: false,
    };
  }

  const mem = self.aiMemory;
  const profile = DIFFICULTY_PROFILES[difficulty];
  const primary = getPrimaryById(self.blueprint.primaryId);
  const secondary = getSecondaryById(self.blueprint.secondaryId);

  mem.reactionTimerMs -= dtMs;
  mem.decisionTimerMs -= dtMs;

  const dx = opponent.x - self.x;
  const dy = opponent.y + opponent.height * 0.5 - (self.y + self.height * 0.5);
  const absDx = Math.abs(dx);
  const dirToOpp: 1 | -1 = dx >= 0 ? 1 : -1;

  // Determine ideal combat range based on own & opponent loadouts.
  const selfIsMelee = isMeleePreferred(self);
  const oppIsMelee = isMeleePreferred(opponent);
  let idealMin = 190;
  let idealMax = 380;

  if (selfIsMelee && self.ammo <= 1) {
    idealMin = 0;
    idealMax = 88;
  } else if (self.blueprint.secondaryId === 'secondary_hook') {
    idealMin = 170;
    idealMax = 285;
  } else if (primary.id === 'primary_mortar' || primary.id === 'primary_railgun') {
    idealMin = oppIsMelee ? 300 : 240;
    idealMax = 520;
  } else if (selfIsMelee && self.blueprint.primaryId === 'primary_twin_mg') {
    idealMin = 60;
    idealMax = 210;
  }

  // Conserve distance if totally out of ammo and not strictly a melee brawler.
  if (self.ammo === 0 && !selfIsMelee) {
    idealMin = 290;
    idealMax = 480;
  }

  // Movement strategy.
  if (absDx > idealMax) {
    if (dirToOpp === 1) input.right = true;
    else input.left = true;
  } else if (absDx < idealMin) {
    // Avoid backing into arena corners indefinitely; hop over cornering enemy instead.
    if (self.x < 120 || self.x > 1160) {
      if (dirToOpp === 1) input.right = true;
      else input.left = true;
      mem.wantJump = true;
    } else if (dirToOpp === 1) {
      input.left = true;
    } else {
      input.right = true;
    }
  } else {
    if (mem.decisionTimerMs <= 0) {
      mem.strafeDir = rng() < 0.5 ? 1 : -1;
      mem.decisionTimerMs = 450 + rng() * 650;
    }
    if (mem.strafeDir === 1) input.right = true;
    else input.left = true;
  }

  // Predictive aiming.
  const travelTime = absDx / Math.max(300, primary.profile.projectileSpeed);
  const leadX = opponent.x + opponent.vx * travelTime * profile.leadFactor;
  const leadY = opponent.y + opponent.height * 0.45 + opponent.vy * travelTime * profile.leadFactor * 0.4;
  const aimError = (rng() - 0.5) * 2 * profile.aimErrorRad;
  let aimAngle = Math.atan2(leadY - (self.y + self.height * 0.42), leadX - self.x) + aimError;
  if (primary.id === 'primary_mortar') {
    const upBias = Math.min(0.65, 0.25 + absDx / 900);
    aimAngle = dirToOpp === 1 ? -upBias : Math.PI + upBias;
  }
  input.aimAngle = Number.isFinite(aimAngle) ? aimAngle : dirToOpp === 1 ? 0 : Math.PI;

  // Platform pursuit / evasion jumps.
  if (mem.wantJump || (dy < -95 && self.flags.grounded) || rng() < profile.jumpChance) {
    input.jump = true;
    mem.wantJump = false;
  }

  // Secondary / melee decision.
  const secondaryRange = secondary.profile.range;
  if (secondary.id === 'secondary_hook') {
    if (absDx >= 150 && absDx <= secondaryRange && self.meleeCooldownMs <= 0) {
      input.fireSecondary = rng() < profile.fireAggression;
    }
  } else if (absDx <= Math.max(profile.meleeReactionPx, secondaryRange + 12) && Math.abs(dy) < 92) {
    input.fireSecondary = rng() < Math.min(1, profile.fireAggression + 0.15);
  }

  // Primary firing cadence (burst management so AI respects slow PVP ammo regen).
  if (self.ammo > 0 && self.fireCooldownMs <= 0) {
    const ammoRatio = self.ammo / Math.max(1, self.maxAmmo);
    const shouldHoldFire =
      difficulty === 'hard'
        ? absDx < 760 && (!opponent.flags.shielding || secondary.id === 'secondary_drill')
        : ammoRatio > 0.18 || rng() < profile.fireAggression;
    if (shouldHoldFire && rng() < profile.fireAggression) {
      input.firePrimary = true;
    }
  }

  // Smart shield timing: ONLY when AI has remaining charges and is off cooldown.
  if (
    self.shieldCharges > 0 &&
    !self.flags.shielding &&
    self.shieldCooldownMs <= 0 &&
    detectIncomingThreat(self, opponent, projectiles, profile.shieldLookaheadSec)
  ) {
    if (mem.reactionTimerMs <= 0) {
      mem.reactionTimerMs = profile.reactionIntervalMs;
      if (rng() < profile.shieldChance) {
        input.shield = true;
      }
    }
  }

  return input;
}
