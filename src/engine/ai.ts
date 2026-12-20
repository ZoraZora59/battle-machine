import {
  createNeutralInput,
  getPlatformSurfaceY,
  getPrimaryById,
  getSecondaryById,
  type AiDifficulty,
  type InputState,
  type PlatformDef,
} from '@shared/index';
import {
  GRAVITY,
  clamp,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeJumpPad,
  type RuntimeProjectile,
  type RuntimeProp,
} from './runtime';

interface DifficultyProfile {
  reactionIntervalMs: number;
  shieldChance: number;
  shieldLookaheadSec: number;
  aimErrorRad: number;
  leadFactor: number;
  fireAggression: number;
  meleeReactionPx: number;
  jumpChance: number;
  burstHoldMs: [number, number];
  burstRestMs: [number, number];
  shootShieldMistake: number;
}

const DIFFICULTY_PROFILES: Readonly<Record<AiDifficulty, DifficultyProfile>> = {
  easy: {
    reactionIntervalMs: 380,
    shieldChance: 0.25,
    shieldLookaheadSec: 0.18,
    aimErrorRad: 0.18,
    leadFactor: 0,
    fireAggression: 0.48,
    meleeReactionPx: 105,
    jumpChance: 0.012,
    burstHoldMs: [180, 300],
    burstRestMs: [560, 880],
    shootShieldMistake: 0.25,
  },
  normal: {
    reactionIntervalMs: 185,
    shieldChance: 0.65,
    shieldLookaheadSec: 0.28,
    aimErrorRad: 0.08,
    leadFactor: 0.5,
    fireAggression: 0.76,
    meleeReactionPx: 130,
    jumpChance: 0.026,
    burstHoldMs: [240, 420],
    burstRestMs: [300, 520],
    shootShieldMistake: 0.08,
  },
  hard: {
    reactionIntervalMs: 85,
    shieldChance: 0.9,
    shieldLookaheadSec: 0.36,
    aimErrorRad: 0.025,
    leadFactor: 0.85,
    fireAggression: 0.94,
    meleeReactionPx: 155,
    jumpChance: 0.042,
    burstHoldMs: [280, 520],
    burstRestMs: [140, 260],
    shootShieldMistake: 0,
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

function detectHazardAhead(
  self: RuntimeEntity,
  moveDir: number,
  hazards: readonly RuntimeHazard[],
): boolean {
  if (hazards.length === 0) return false;
  const feetY = self.y + self.height;
  const probeX = self.x + moveDir * 105;
  for (const h of hazards) {
    if (!h.active && !h.warning) continue;
    if (feetY < h.y - 24) continue;
    const standingIn = self.x >= h.x - 16 && self.x <= h.x + h.width + 16;
    const movingInto = moveDir !== 0 && probeX >= h.x - 16 && probeX <= h.x + h.width + 16;
    if (standingIn || movingInto) {
      return true;
    }
  }
  return false;
}

export function computeAiInput(
  self: RuntimeEntity,
  opponent: RuntimeEntity,
  projectiles: readonly RuntimeProjectile[],
  platforms: readonly PlatformDef[],
  difficulty: AiDifficulty,
  dtMs: number,
  rng: () => number,
  hazards: readonly RuntimeHazard[] = [],
  jumpPads: readonly RuntimeJumpPad[] = [],
  props: readonly RuntimeProp[] = [],
): InputState {
  const input = createNeutralInput();
  if (!self.alive || !opponent.alive) return input;

  const profile = DIFFICULTY_PROFILES[difficulty];
  if (!self.aiMemory) {
    // Initialize reactionTimerMs > 0 so Easy AI never pops a 0ms frame-1 perfect shield!
    self.aiMemory = {
      reactionTimerMs: profile.reactionIntervalMs,
      decisionTimerMs: 0,
      strafeDir: self.x > opponent.x ? -1 : 1,
      burstHoldMs: 0,
      burstRestMs: 0,
      wantJump: false,
      jumpHoldMs: 0,
    };
  }

  const mem = self.aiMemory;
  const primary = getPrimaryById(self.blueprint.primaryId);
  const secondary = getSecondaryById(self.blueprint.secondaryId);

  mem.reactionTimerMs = Math.max(0, mem.reactionTimerMs - dtMs);
  mem.decisionTimerMs -= dtMs;
  if (mem.burstHoldMs > 0) mem.burstHoldMs = Math.max(0, mem.burstHoldMs - dtMs);
  if (mem.burstRestMs > 0) mem.burstRestMs = Math.max(0, mem.burstRestMs - dtMs);
  if (mem.jumpHoldMs > 0) mem.jumpHoldMs = Math.max(0, mem.jumpHoldMs - dtMs);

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
  let moveDir: -1 | 0 | 1 = 0;
  if (absDx > idealMax) {
    moveDir = dirToOpp;
  } else if (absDx < idealMin) {
    // Avoid backing into arena corners indefinitely; hop over cornering enemy instead.
    if (self.x < 120 || self.x > 1160) {
      moveDir = dirToOpp;
      mem.wantJump = true;
    } else {
      moveDir = (dirToOpp * -1) as 1 | -1;
    }
  } else {
    if (mem.decisionTimerMs <= 0) {
      mem.strafeDir = rng() < 0.5 ? 1 : -1;
      mem.decisionTimerMs = 450 + rng() * 650;
    }
    moveDir = mem.strafeDir;
  }
  // Avoid low-HP / detonating barrels and optionally route toward ready jump pads when opponent is elevated.
  const selfCy = self.y + self.height * 0.5;
  const criticalBarrel = props.find((prop) => {
    if (!prop.alive || prop.kind !== 'barrel') return false;
    if (prop.hp > prop.maxHp * 0.5 && prop.chainDetonateTimerMs === null) return false;
    return Math.hypot(prop.x + prop.width * 0.5 - self.x, prop.y + prop.height * 0.5 - selfCy) <= 145;
  });
  if (criticalBarrel) {
    const barrelCx = criticalBarrel.x + criticalBarrel.width * 0.5;
    moveDir = self.x >= barrelCx ? (self.x > 1160 ? -1 : 1) : self.x < 120 ? 1 : -1;
  } else if (dy < -95 && self.flags.grounded && jumpPads.length > 0) {
    const feetY = self.y + self.height;
    let bestPad: RuntimeJumpPad | null = null;
    let bestDist = 160;
    for (const pad of jumpPads) {
      if (pad.cooldownTimerMs > 0 || Math.abs(feetY - pad.y) > 40) continue;
      const dist = Math.abs(pad.x + pad.width * 0.5 - self.x);
      if (dist < bestDist) {
        bestDist = dist;
        bestPad = pad;
      }
    }
    if (bestPad) {
      const padCx = bestPad.x + bestPad.width * 0.5;
      if (Math.abs(padCx - self.x) > 10) {
        moveDir = padCx > self.x ? 1 : -1;
      }
    }
  }

  input.right = moveDir === 1;
  input.left = moveDir === -1;

  // Barricade ahead: jump over or blast through cover.
  const blockingBarricade = props.find((prop) => {
    if (!prop.alive || prop.kind !== 'barricade') return false;
    if (self.y + self.height <= prop.y + 8 || self.y >= prop.y + prop.height - 6) return false;
    const dist =
      moveDir === 1
        ? prop.x - (self.x + self.width * 0.5)
        : self.x - self.width * 0.5 - (prop.x + prop.width);
    return dist >= -12 && dist <= 110;
  });
  if (blockingBarricade && self.flags.grounded) {
    mem.jumpHoldMs = 240;
  }

  // Predictive aiming (with mortar ballistic lead & gravity compensation).
  const originY = self.y + self.height * 0.42;
  const speed = Math.max(300, primary.profile.projectileSpeed);
  const travelTime = clamp(absDx / speed, 0.08, 1.35);
  const leadX = opponent.x + opponent.vx * travelTime * profile.leadFactor;
  const leadY = opponent.y + opponent.height * 0.45 + opponent.vy * travelTime * profile.leadFactor * 0.4;
  const aimError = (rng() - 0.5) * 2 * profile.aimErrorRad;

  let aimAngle: number;
  if (primary.id === 'primary_mortar') {
    const g = GRAVITY * primary.profile.gravityScale;
    const dxLead = leadX - self.x;
    const dyBallistic = leadY - originY - 0.5 * g * travelTime * travelTime;
    const rawMortar = Math.atan2(dyBallistic, Math.abs(dxLead) < 10 ? dirToOpp * 10 : dxLead);
    // Keep angle in reasonable lob range.
    const elev = clamp(
      Math.atan2(Math.sin(rawMortar), Math.abs(Math.cos(rawMortar))),
      -0.95,
      -0.08,
    );
    aimAngle = (dirToOpp === 1 ? elev : Math.PI - elev) + aimError * 0.75;
  } else {
    aimAngle = Math.atan2(leadY - originY, leadX - self.x) + aimError;
  }
  input.aimAngle = Number.isFinite(aimAngle) ? aimAngle : dirToOpp === 1 ? 0 : Math.PI;

  // Platform navigation: drop through one-way platforms (including slopes/elevators) to ambush enemies below.
  const feetY = self.y + self.height;
  const onOneWay =
    self.flags.grounded &&
    platforms.some(
      (p) =>
        !p.broken &&
        p.oneWay !== false &&
        self.x + self.width * 0.4 > p.x &&
        self.x - self.width * 0.4 < p.x + p.width &&
        Math.abs(feetY - getPlatformSurfaceY(p, self.x)) <= 12,
    );
  const hazardAhead = detectHazardAhead(self, moveDir, hazards);

  if (onOneWay && dy > 85 && absDx < 240 && !hazardAhead && rng() < 0.08) {
    input.down = true;
    input.jump = true;
    mem.jumpHoldMs = 0;
  } else if (
    mem.wantJump ||
    hazardAhead ||
    (dy < -85 && self.flags.grounded) ||
    (rng() < profile.jumpChance && self.flags.grounded)
  ) {
    mem.jumpHoldMs = 240;
    mem.wantJump = false;
  }
  if (!input.down && mem.jumpHoldMs > 0) {
    input.jump = true;
  }

  // Secondary / melee decision (respect aim direction so AI never whiffs behind itself).
  const secondaryRange = secondary.profile.range;
  if (secondary.id === 'secondary_hook') {
    if (absDx >= 150 && absDx <= secondaryRange && self.meleeCooldownMs <= 0) {
      input.fireSecondary = rng() < profile.fireAggression;
    }
  } else if (absDx <= Math.max(profile.meleeReactionPx, secondaryRange + 12) && Math.abs(dy) < 92) {
    input.fireSecondary = rng() < Math.min(1, profile.fireAggression + 0.15);
  }

  // Real burst cadence (burstHoldMs / burstRestMs) + stop wasting primary ammo into active shields!
  const targetShielded = opponent.flags.shielding;
  const holdForShield =
    targetShielded &&
    secondary.id !== 'secondary_drill' &&
    rng() >= profile.shootShieldMistake;

  if (self.ammo > 0 && !holdForShield) {
    if (mem.burstHoldMs > 0) {
      input.firePrimary = true;
      if (mem.burstHoldMs <= dtMs) {
        const [rMin, rMax] = profile.burstRestMs;
        mem.burstRestMs = rMin + rng() * (rMax - rMin);
      }
    } else if (mem.burstRestMs <= 0 && self.fireCooldownMs <= 0) {
      const ammoRatio = self.ammo / Math.max(1, self.maxAmmo);
      const wantsFire =
        difficulty === 'hard'
          ? absDx < 760
          : ammoRatio > 0.18 || rng() < profile.fireAggression;
      if (wantsFire && rng() < profile.fireAggression) {
        const [hMin, hMax] = profile.burstHoldMs;
        const holdScale = primary.id === 'primary_twin_mg' ? 1.35 : 0.85;
        mem.burstHoldMs = (hMin + rng() * (hMax - hMin)) * holdScale;
        input.firePrimary = true;
      }
    }
  } else if (holdForShield) {
    mem.burstHoldMs = 0;
  }

  // Smart shield timing: delayed by reactionTimerMs so Easy AI doesn't frame-1 perfect block.
  if (
    self.shieldCharges > 0 &&
    !self.flags.shielding &&
    !self.flags.flipped &&
    self.shieldCooldownMs <= 0 &&
    mem.reactionTimerMs <= 0 &&
    detectIncomingThreat(self, opponent, projectiles, profile.shieldLookaheadSec)
  ) {
    mem.reactionTimerMs = profile.reactionIntervalMs;
    if (rng() < profile.shieldChance) {
      input.shield = true;
    }
  }

  return input;
}
