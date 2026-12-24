import {
  createNeutralInput,
  getPlatformSurfaceY,
  getPrimaryById,
  getSecondaryById,
  hasPartMilestone,
  type AiDifficulty,
  type InputState,
  type PlatformDef,
} from '@shared/index';
import {
  clamp,
  type RuntimeCrate,
  type RuntimeDeployable,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeJumpPad,
  type RuntimePickup,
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
  rookie: {
    reactionIntervalMs: 620,
    shieldChance: 0.08,
    shieldLookaheadSec: 0.14,
    aimErrorRad: 0.28,
    leadFactor: 0,
    fireAggression: 0.28,
    meleeReactionPx: 88,
    jumpChance: 0.005,
    burstHoldMs: [140, 220],
    burstRestMs: [900, 1350],
    shootShieldMistake: 0.45,
  },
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
  nightmare: {
    reactionIntervalMs: 32,
    shieldChance: 0.96,
    shieldLookaheadSec: 0.145,
    aimErrorRad: 0.008,
    leadFactor: 0.98,
    fireAggression: 0.98,
    meleeReactionPx: 168,
    jumpChance: 0.05,
    burstHoldMs: [320, 560],
    burstRestMs: [65, 135],
    shootShieldMistake: 0,
  },
};

function isMeleePreferred(ent: RuntimeEntity): boolean {
  const sec = ent.blueprint.secondaryId;
  const ch = ent.blueprint.chassisId;
  const pri = ent.blueprint.primaryId;
  return (
    sec === 'secondary_chainsaw' ||
    sec === 'secondary_drill' ||
    sec === 'secondary_flipper' ||
    sec === 'secondary_flamer' ||
    ch === 'chassis_saw_wheel' ||
    pri === 'primary_shotgun'
  );
}

interface IncomingProjectileThreat {
  proj: RuntimeProjectile;
  dist: number;
  timeToHit: number;
  predictedY: number;
}

function analyzeIncomingProjectile(
  self: RuntimeEntity,
  projectiles: readonly RuntimeProjectile[],
): IncomingProjectileThreat | null {
  const selfCy = self.y + self.height * 0.5;
  let best: IncomingProjectileThreat | null = null;
  for (const proj of projectiles) {
    if (proj.team === self.team) continue;
    if (proj.kind === 'flame') continue;
    const dx = self.x - proj.x;
    const dy = selfCy - proj.y;
    const dist = Math.hypot(dx, dy);
    if (dist > 420) continue;
    // Projectile must be moving toward AI.
    if (dx * proj.vx + dy * proj.vy <= 0) continue;
    const speed = Math.hypot(proj.vx, proj.vy);
    const timeToHit = dist / Math.max(120, speed);
    const predictedY = proj.y + proj.vy * timeToHit;
    if (Math.abs(predictedY - selfCy) > self.height * 0.85 && proj.blastRadius < 40) continue;
    if (!best || timeToHit < best.timeToHit) {
      best = { proj, dist, timeToHit, predictedY };
    }
  }
  return best;
}

function detectIncomingThreat(
  self: RuntimeEntity,
  opponent: RuntimeEntity,
  projectiles: readonly RuntimeProjectile[],
  lookaheadSec: number,
): boolean {
  const incoming = analyzeIncomingProjectile(self, projectiles);
  if (incoming && incoming.timeToHit <= lookaheadSec) {
    return true;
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
    // Updraft vents are beneficial vertical mobility columns, never threats to avoid!
    if (h.kind === 'updraft_vent') continue;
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
  crates: readonly RuntimeCrate[] = [],
  pickups: readonly RuntimePickup[] = [],
  deployables: readonly RuntimeDeployable[] = [],
  partyMode = false,
): InputState {
  const input = createNeutralInput();
  if (!self.alive || !opponent.alive) return input;

  const profile = DIFFICULTY_PROFILES[difficulty];
  const softenParty =
    partyMode && (difficulty === 'rookie' || difficulty === 'easy' || difficulty === 'normal');
  const effectiveAimError = softenParty ? profile.aimErrorRad + 0.05 : profile.aimErrorRad;
  const effectiveFireAggression = softenParty
    ? profile.fireAggression * 0.74
    : profile.fireAggression;
  const burstRestScale = softenParty ? 1.45 : 1;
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
  const isNightmare = difficulty === 'nightmare';
  const oppVulnerable =
    opponent.flags.flipped || opponent.flags.stunnedTimerMs > 0 || opponent.flags.hooked;
  const hasShieldBreakPrimary =
    primary.id === 'primary_railgun' ||
    primary.id === 'primary_plasma' ||
    (primary.id === 'primary_shotgun' && hasPartMilestone(self.blueprint, 'primary', 2)) ||
    (primary.id === 'primary_missile' && hasPartMilestone(self.blueprint, 'primary', 2));
  const hasShieldBreakSecondary =
    secondary.id === 'secondary_drill' ||
    secondary.id === 'secondary_flamer' ||
    secondary.id === 'secondary_emp' ||
    (secondary.id === 'secondary_hook' && hasPartMilestone(self.blueprint, 'secondary', 1));
  const incomingThreat = analyzeIncomingProjectile(self, projectiles);

  // Determine ideal combat range based on own & opponent loadouts.
  const selfIsMelee = isMeleePreferred(self);
  const oppIsMelee = isMeleePreferred(opponent);
  let idealMin = 190;
  let idealMax = 380;

  if (isNightmare && (oppVulnerable || (opponent.flags.shielding && hasShieldBreakSecondary && self.meleeCooldownMs <= 0))) {
    // Press the advantage for stun/flip punish or shield-crack rush.
    idealMin = 0;
    idealMax = secondary.id === 'secondary_hook' ? Math.min(260, secondary.profile.range - 12) : 112;
  } else if (selfIsMelee && self.ammo <= 1) {
    idealMin = 0;
    idealMax = 88;
  } else if (primary.id === 'primary_shotgun') {
    idealMin = 55;
    idealMax = 185;
  } else if (primary.id === 'primary_missile') {
    idealMin = oppIsMelee ? 260 : 210;
    idealMax = 470;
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

  // Actively tighten range to land close-quarters secondaries when ready.
  const isCloseSecondary =
    secondary.id === 'secondary_chainsaw' ||
    secondary.id === 'secondary_flipper' ||
    secondary.id === 'secondary_drill' ||
    secondary.id === 'secondary_flamer';
  const isRangedPrimary =
    primary.id === 'primary_mortar' ||
    primary.id === 'primary_railgun' ||
    primary.id === 'primary_missile' ||
    primary.id === 'primary_howitzer' ||
    primary.id === 'primary_plasma';
  if (
    isCloseSecondary &&
    self.meleeCooldownMs <= 0 &&
    !(secondary.id === 'secondary_chainsaw' && isRangedPrimary
      ? absDx > 175 && self.ammo > 1
      : primary.id === 'primary_mortar' || primary.id === 'primary_railgun'
        ? self.ammo > 1 && absDx > 230
        : false)
  ) {
    idealMin = 0;
    idealMax = Math.max(52, Math.round(self.stats.meleeRange * 0.85));
  }

  // Conserve distance if totally out of ammo and not strictly a melee brawler.
  if (self.ammo === 0 && !selfIsMelee) {
    idealMin = 290;
    idealMax = 480;
  }

  // On slippery ice decks (frost_rig), start decelerating earlier near walls.
  const stoodPlat = platforms.find(
    (p) =>
      !p.broken &&
      p.friction !== undefined &&
      p.friction < 1 &&
      self.x >= p.x &&
      self.x <= p.x + p.width &&
      Math.abs(self.y + self.height - getPlatformSurfaceY(p, self.x)) <= 12,
  );
  const iceMargin = stoodPlat ? 75 : 0;

  // Movement strategy.
  let moveDir: -1 | 0 | 1 = 0;
  if (absDx > idealMax) {
    moveDir = dirToOpp;
  } else if (absDx < idealMin) {
    // Avoid backing into arena corners indefinitely; hop over cornering enemy instead.
    if (self.x < 120 + iceMargin || self.x > 1160 - iceMargin) {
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
  // Steer toward an updraft vent column when opponent is high above on sky_deck.
  if (dy < -95 && hazards.length > 0 && absDx > 90) {
    const updraft = hazards.find(
      (h) => h.kind === 'updraft_vent' && h.active && Math.abs(h.x + h.width * 0.5 - self.x) < 190,
    );
    if (updraft) {
      const ucx = updraft.x + updraft.width * 0.5;
      if (Math.abs(ucx - self.x) > 16) {
        moveDir = ucx > self.x ? 1 : -1;
      }
    }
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
  } else {
    // Party mode: sidestep directly beneath an incoming hostile party_anvil.
    const anvilThreat = projectiles.find(
      (proj) =>
        proj.kind === 'party_anvil' &&
        proj.team !== self.team &&
        Math.abs(proj.x - self.x) < 95 &&
        proj.y < self.y + self.height,
    );
    if (anvilThreat) {
      if (self.x < 150) moveDir = 1;
      else if (self.x > 1130) moveDir = -1;
      else moveDir = self.x >= anvilThreat.x ? 1 : -1;
    } else if (difficulty !== 'rookie' && difficulty !== 'easy' && (pickups.length > 0 || crates.length > 0)) {
      // Party mode: normal+ AI opportunistically seeks valuable pickups or nearby crates.
      const selfHpRatio = self.hp / Math.max(1, self.maxHp);
      let bestTargetX: number | null = null;
      let bestTargetY = selfCy;
      let bestScore = 0;

      for (const p of pickups) {
        const dist = Math.hypot(p.x - self.x, p.y - selfCy);
        if (dist > 460) continue;
        let value = 120;
        if (p.kind === 'jackpot_star') value = 360;
        else if (p.kind === 'giant_mech') value = 310;
        else if (p.kind === 'shield_charge') value = 270;
        else if (p.kind === 'repair') value = selfHpRatio < 0.75 ? 300 : 70;
        else if (p.kind === 'homing_flock' || p.kind === 'party_drone') value = 230;
        else if (p.kind === 'anvil_rain' || p.kind === 'disco_balls') value = 200;
        const score = value - dist * 0.45;
        if (score > bestScore) {
          bestScore = score;
          bestTargetX = p.x;
          bestTargetY = p.y;
        }
      }

      if (bestTargetX === null) {
        for (const c of crates) {
          if (c.y < 140) continue;
          const dist = Math.hypot(c.x - self.x, c.y + c.height * 0.5 - selfCy);
          if (dist > 310) continue;
          const value = c.tier === 'golden' ? 280 : c.tier === 'mystery' ? 190 : 140;
          const score = value - dist * 0.55;
          if (score > bestScore) {
            bestScore = score;
            bestTargetX = c.x;
            bestTargetY = c.y + c.height * 0.5;
          }
        }
      }

      if (bestTargetX !== null && Math.abs(bestTargetX - self.x) > 14) {
        moveDir = bestTargetX > self.x ? 1 : -1;
        if (bestTargetY < self.y - 55 && self.flags.grounded) {
          mem.wantJump = true;
        }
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

  // Party mode: jump over grounded hostile banana_trap ahead.
  if (self.flags.grounded && deployables.length > 0) {
    const feetY = self.y + self.height;
    const trapAhead = deployables.find((dep) => {
      if (!dep.alive || dep.kind !== 'banana_trap' || dep.team === self.team) return false;
      if (Math.abs(dep.y + dep.height - feetY) > 36) return false;
      const dist = (dep.x - self.x) * moveDir;
      return dist >= 10 && dist <= 115;
    });
    if (trapAhead) {
      mem.jumpHoldMs = 240;
    }
  }

  // Predictive aiming (with mortar ballistic lead & gravity compensation).
  const originY = self.y + self.height * 0.42;
  const speed = Math.max(300, primary.profile.projectileSpeed);
  const travelTime =
    primary.id === 'primary_mortar'
      ? clamp(0.38 + absDx / 1750, 0.42, 0.78)
      : clamp(absDx / speed, 0.08, 1.35);
  const leadX = opponent.x + opponent.vx * travelTime * profile.leadFactor;
  const leadY = opponent.y + opponent.height * 0.45 + opponent.vy * travelTime * profile.leadFactor * 0.4;
  const aimError = (rng() - 0.5) * 2 * effectiveAimError;

  let aimAngle: number;
  if (primary.id === 'primary_mortar') {
    input.aimX = leadX + (rng() - 0.5) * 2 * effectiveAimError * 260;
    input.aimY = leadY;
    const elev = -clamp(0.72 + absDx / 1600, 0.72, 1.12);
    aimAngle = (dirToOpp === 1 ? elev : Math.PI - elev) + aimError * 0.4;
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
  const canShieldNow =
    self.shieldCharges > 0 && !self.flags.shielding && self.shieldCooldownMs <= 0;
  const dodgeJumpThreat =
    isNightmare &&
    incomingThreat !== null &&
    incomingThreat.timeToHit >= 0.12 &&
    incomingThreat.timeToHit <= 0.34 &&
    Math.abs(incomingThreat.predictedY - selfCy) <= self.height * 0.65 &&
    (!canShieldNow || incomingThreat.timeToHit > profile.shieldLookaheadSec);

  const hasAirChassisMilestone =
    (self.blueprint.chassisId === 'chassis_hover_jet' ||
      self.blueprint.chassisId === 'chassis_quad_leg' ||
      self.blueprint.chassisId === 'chassis_omni_wheel') &&
    hasPartMilestone(self.blueprint, 'chassis', 1);
  const effectiveJumpChance = hasAirChassisMilestone
    ? Math.max(profile.jumpChance * 2.2, 0.085)
    : profile.jumpChance;

  if (onOneWay && dy > 85 && absDx < 240 && !hazardAhead && !dodgeJumpThreat && rng() < 0.08) {
    input.down = true;
    input.jump = true;
    mem.jumpHoldMs = 0;
  } else if (
    mem.wantJump ||
    hazardAhead ||
    dodgeJumpThreat ||
    (dy < -85 && self.flags.grounded) ||
    (rng() < effectiveJumpChance && self.flags.grounded)
  ) {
    if (dodgeJumpThreat && !self.flags.grounded && self.airJumpsLeft > 0 && self.vy > -40) {
      // Edge-triggered mid-air dodge jump pulse.
      input.jump = !self.jumpInputPrev;
      mem.jumpHoldMs = input.jump ? 120 : 0;
    } else {
      mem.jumpHoldMs = 240;
    }
    mem.wantJump = false;
  } else if (
    hasAirChassisMilestone &&
    !self.flags.grounded &&
    self.airJumpsLeft > 0 &&
    self.vy > 40 &&
    !hazardAhead &&
    rng() < 0.055
  ) {
    input.jump = !self.jumpInputPrev;
    mem.jumpHoldMs = input.jump ? 110 : 0;
  }
  if (!input.down && mem.jumpHoldMs > 0) {
    input.jump = true;
  }

  // Secondary / melee decision (respect aim direction so AI never whiffs behind itself).
  const secondaryRange = self.stats.meleeRange;
  const chainsawWaveReady =
    secondary.id === 'secondary_chainsaw' &&
    hasPartMilestone(self.blueprint, 'secondary', 2) &&
    self.meleeCooldownMs <= 0 &&
    absDx <= 320 &&
    Math.abs(dy) < 95;
  const nightmareFlipperDeflect =
    isNightmare &&
    secondary.id === 'secondary_flipper' &&
    hasPartMilestone(self.blueprint, 'secondary', 2) &&
    self.meleeCooldownMs <= 0 &&
    incomingThreat !== null &&
    incomingThreat.dist <= 125 &&
    Math.abs(incomingThreat.predictedY - selfCy) <= self.height * 0.72 &&
    Math.sign(incomingThreat.proj.x - self.x) === Math.sign(dx || self.facing);

  if (nightmareFlipperDeflect || chainsawWaveReady) {
    input.fireSecondary = true;
  } else if (
    secondary.id === 'secondary_emp' &&
    self.meleeCooldownMs <= 0 &&
    ((hasPartMilestone(self.blueprint, 'secondary', 1) && incomingThreat !== null && incomingThreat.dist <= secondaryRange * 0.9) ||
      (absDx <= secondaryRange * 0.9 && (opponent.flags.shielding || Math.abs(dy) < 95)))
  ) {
    // Smart EMP pulse: erases incoming projectiles at Lv.3+ or cracks nearby shields/enemies.
    input.fireSecondary = rng() < Math.min(1, effectiveFireAggression + 0.2);
  } else if (
    secondary.id === 'secondary_turret' &&
    self.meleeCooldownMs <= 0 &&
    absDx <= 540 &&
    absDx >= 80
  ) {
    // Deploy pocket turret proactively when mid-range.
    input.fireSecondary = rng() < effectiveFireAggression * 0.75;
  } else if (isNightmare && oppVulnerable && absDx <= Math.max(profile.meleeReactionPx, secondaryRange + 16) && Math.abs(dy) < 100 && self.meleeCooldownMs <= 0) {
    input.fireSecondary = true;
  } else if (
    isNightmare &&
    opponent.flags.shielding &&
    hasShieldBreakSecondary &&
    absDx <= (secondary.id === 'secondary_hook' ? secondaryRange : Math.max(profile.meleeReactionPx, secondaryRange + 16)) &&
    Math.abs(dy) < 92 &&
    self.meleeCooldownMs <= 0
  ) {
    input.fireSecondary = true;
  } else if (secondary.id === 'secondary_hook') {
    if (absDx >= 150 && absDx <= secondaryRange && self.meleeCooldownMs <= 0) {
      input.fireSecondary = rng() < effectiveFireAggression;
    }
  } else if (absDx <= Math.max(profile.meleeReactionPx, secondaryRange + 12) && Math.abs(dy) < 92) {
    input.fireSecondary = rng() < Math.min(1, effectiveFireAggression + 0.15);
  }

  // Real burst cadence (burstHoldMs / burstRestMs) + stop wasting primary ammo into active shields!
  const targetShielded = opponent.flags.shielding;
  const nightmareBreakShieldShot =
    isNightmare &&
    targetShielded &&
    (opponent.flags.shieldTimerMs <= 260 ||
      (hasShieldBreakPrimary && opponent.shieldElapsedMs >= 200));
  const holdForShield =
    targetShielded &&
    !nightmareBreakShieldShot &&
    secondary.id !== 'secondary_drill' &&
    rng() >= profile.shootShieldMistake;

  if (isNightmare && oppVulnerable) {
    mem.burstRestMs = 0;
  }

  if (self.ammo > 0 && !holdForShield) {
    if (mem.burstHoldMs > 0) {
      input.firePrimary = true;
      if (mem.burstHoldMs <= dtMs) {
        const [rMin, rMax] = profile.burstRestMs;
        mem.burstRestMs = (rMin + rng() * (rMax - rMin)) * burstRestScale;
      }
    } else if (mem.burstRestMs <= 0 && self.fireCooldownMs <= 0) {
      const ammoRatio = self.ammo / Math.max(1, self.maxAmmo);
      const wantsFire =
        difficulty === 'hard' || isNightmare
          ? absDx < 760
          : ammoRatio > 0.18 || rng() < effectiveFireAggression;
      if ((wantsFire && rng() < effectiveFireAggression) || (isNightmare && (oppVulnerable || nightmareBreakShieldShot))) {
        const [hMin, hMax] = profile.burstHoldMs;
        const holdScale = primary.id === 'primary_twin_mg' ? 1.35 : 0.85;
        mem.burstHoldMs = (hMin + rng() * (hMax - hMin)) * holdScale;
        input.firePrimary = true;
      }
    }
  } else if (holdForShield) {
    mem.burstHoldMs = 0;
  }

  // Smart shield timing: delayed by reactionTimerMs so Easy/Rookie AI doesn't frame-1 perfect block;
  // Nightmare waits for the 145ms window so shields land inside the 180ms Perfect Parry frame.
  if (
    self.shieldCharges > 0 &&
    !self.flags.shielding &&
    !self.flags.flipped &&
    self.shieldCooldownMs <= 0 &&
    mem.reactionTimerMs <= 0 &&
    !nightmareFlipperDeflect &&
    detectIncomingThreat(self, opponent, projectiles, profile.shieldLookaheadSec)
  ) {
    mem.reactionTimerMs = profile.reactionIntervalMs;
    if (rng() < profile.shieldChance) {
      input.shield = true;
    }
  }

  return input;
}
