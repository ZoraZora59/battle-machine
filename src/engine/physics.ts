import {
  PVE_RULES,
  PVP_RULES,
  getChassisById,
  getHullById,
  getPilotOverdrive,
  getPlatformSlopeAngle,
  getPlatformSurfaceY,
  hasPartMilestone,
  type InputState,
  type JumpPadDef,
  type PlatformDef,
} from '@shared/index';
import {
  GRAVITY,
  MAX_FALL_SPEED,
  clamp,
  getCenteredRect,
  getTopLeftRect,
  isHostileTeam,
  lerp,
  rectsOverlap,
  type EventQueue,
  type RuntimeBoss,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeJumpPad,
  type RuntimeProp,
  type WorldBounds,
} from './runtime';

export const DEFAULT_JUMP_PAD_COOLDOWN_MS = 650;
export const DASH_DURATION_MS = 220;
export const DASH_INVULN_MS = 150;
export const DASH_COOLDOWN_MS = 1800;

function countChipStacks(ent: RuntimeEntity, chipId: string): number {
  let n = 0;
  for (const id of ent.chipIds) {
    if (id === chipId) n += 1;
  }
  return n;
}

function getSynergyTier(ent: RuntimeEntity, id: string): 0 | 1 | 2 {
  for (const syn of ent.activeSynergies) {
    if (syn.id === id) return syn.tier;
  }
  return 0;
}

function isMagIceImmune(ent: RuntimeEntity): boolean {
  return (
    ent.blueprint.chassisId === 'chassis_mag_track' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1)
  );
}

function isMagConveyorImmune(ent: RuntimeEntity): boolean {
  return (
    ent.blueprint.chassisId === 'chassis_mag_track' &&
    hasPartMilestone(ent.blueprint, 'chassis', 2)
  );
}

export const PLATFORM_DROP_MS = 230;
export const FLIP_DURATION_MS = 680;
export const FLIP_MAX_DURATION_MS = 1350;
export const COYOTE_TIME_MS = 110;
export const JUMP_BUFFER_MS = 120;
export const VARIABLE_JUMP_CUT = 0.56;
export const GROUND_ACCEL = 2200;
export const AIR_ACCEL = 1150;
export const GROUND_FRICTION = 1900;
export const AIR_DRAG = 320;
export const MIN_RAM_SPEED = 185;
export const CONTACT_SAW_INTERVAL_MS = 140;

function clampEntityX(ent: RuntimeEntity, bounds: WorldBounds): void {
  const halfW = (ent.width * ent.sizeScale) / 2;
  const minX = bounds.wallInset + halfW;
  const maxX = bounds.unlockRightWall
    ? bounds.worldWidth - halfW * 0.25
    : bounds.worldWidth - bounds.wallInset - halfW;
  if (ent.x < minX) {
    ent.x = minX;
    if (ent.vx < 0) ent.vx = ent.flags.flipped ? -ent.vx * 0.35 : 0;
  } else if (ent.x > maxX) {
    ent.x = maxX;
    if (ent.vx > 0) ent.vx = ent.flags.flipped ? -ent.vx * 0.35 : 0;
  }
}

export function applyHorizontalMovement(
  ent: RuntimeEntity,
  moveDir: number,
  dtSec: number,
  canControl: boolean,
  platforms: readonly PlatformDef[] = [],
  partySpeedBonus = 1,
): void {
  const chassis = getChassisById(ent.blueprint.chassisId);
  const effectiveDir = canControl ? clamp(moveDir, -1, 1) : 0;

  if (ent.flags.dashing || ent.dashTimerMs > 0) {
    // Drill / thruster dash manages its own momentum with minimal drag.
    ent.vx *= Math.pow(0.88, dtSec * 60);
    return;
  }

  if (ent.flags.hooked) {
    return;
  }

  const stoodPlat =
    ent.flags.grounded && ent.standingPlatformIdx >= 0 ? platforms[ent.standingPlatformIdx] : undefined;
  const rawFriction =
    stoodPlat && !stoodPlat.broken && stoodPlat.friction !== undefined ? stoodPlat.friction : 1;
  const surfaceFriction = rawFriction < 1 && isMagIceImmune(ent) ? 1 : clamp(rawFriction, 0.08, 1.5);
  const grip = chassis.profile.grip * surfaceFriction;

  const frenzyMult =
    ent.blueprint.hullId === 'hull_spike' &&
    hasPartMilestone(ent.blueprint, 'hull', 2) &&
    ent.postMeleeBuffTimerMs > 0
      ? 1.22
      : 1;
  const viperPostDashMult =
    ent.blueprint.hullId === 'hull_viper' &&
    hasPartMilestone(ent.blueprint, 'hull', 2) &&
    ent.postMeleeBuffTimerMs > 0
      ? 1.15
      : 1;
  const aerialMult = getSynergyTier(ent, 'aerial') >= 1 ? 1.1 : 1;
  const shredSpeedMult =
    getSynergyTier(ent, 'shred') >= 2 && ent.comboCount >= 6 ? 1.12 : 1;
  const servoMult = 1 + countChipStacks(ent, 'chip_servo_boost') * 0.14;
  const cryoMult = ent.cryoSlowTimerMs > 0 && !isMagIceImmune(ent) ? 0.7 : 1;
  const berserkMult = ent.eliteKind === 'berserk' ? 1.28 : 1;
  const overdriveSpeedMult =
    ent.overdriveActiveMs > 0 && getPilotOverdrive(ent.blueprint.pilotId).effectKey === 'phantom_blade'
      ? 1.45
      : 1;
  const springBootsMult = ent.springBootsTimerMs > 0 ? 1.25 : 1;
  const jackpotSpeedMult = ent.jackpotTimerMs > 0 ? 1.28 : 1;
  const shrunkSpeedMult = ent.shrunkTimerMs > 0 ? 1.18 : 1;

  const maxSpeed =
    ent.stats.moveSpeed *
    frenzyMult *
    viperPostDashMult *
    aerialMult *
    shredSpeedMult *
    servoMult *
    cryoMult *
    berserkMult *
    overdriveSpeedMult *
    springBootsMult *
    jackpotSpeedMult *
    shrunkSpeedMult *
    partySpeedBonus;
  const targetVx = effectiveDir * maxSpeed;

  const omniDrift =
    ent.blueprint.chassisId === 'chassis_omni_wheel' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1) &&
    effectiveDir !== 0 &&
    ent.vx * effectiveDir < 0;

  if (omniDrift && ent.omniDriftCooldownMs <= 0) {
    ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 140);
    ent.omniDriftCooldownMs = 1800;
  }

  // Viper Lv.6 PVP compatibility (no Dash): mid-air direction reversal loads first-strike execute.
  if (
    !ent.flags.grounded &&
    ent.maxShieldCharges > 0 &&
    ent.blueprint.hullId === 'hull_viper' &&
    hasPartMilestone(ent.blueprint, 'hull', 2) &&
    effectiveDir !== 0 &&
    ent.vx * effectiveDir < -20 &&
    ent.viperStrikeCooldownMs <= 0
  ) {
    ent.viperFirstStrikeReady = true;
    ent.viperStrikeCooldownMs = 5500;
    ent.postMeleeBuffTimerMs = Math.max(ent.postMeleeBuffTimerMs, 2000);
  }

  if (effectiveDir !== 0 && !ent.flags.flipped && ent.flags.stunnedTimerMs <= 0) {
    const accel = (ent.flags.grounded ? GROUND_ACCEL : AIR_ACCEL) * grip * (omniDrift ? 2.4 : 1);
    if (ent.vx < targetVx) {
      ent.vx = Math.min(targetVx, ent.vx + accel * dtSec);
    } else if (ent.vx > targetVx) {
      ent.vx = Math.max(targetVx, ent.vx - accel * dtSec);
    }
    ent.facing = effectiveDir > 0 ? 1 : -1;
  } else {
    const decel = (ent.flags.grounded ? GROUND_FRICTION : AIR_DRAG) * grip;
    if (Math.abs(ent.vx) <= decel * dtSec) {
      ent.vx = 0;
    } else {
      ent.vx -= Math.sign(ent.vx) * decel * dtSec;
    }
  }
}

export function tryDash(
  ent: RuntimeEntity,
  moveDir: number,
  input: InputState,
  events: EventQueue,
  onDashStart?: (ent: RuntimeEntity) => void,
): boolean {
  const dashHeld = Boolean(input.dash);
  const pressed = dashHeld && !ent.dashPrevInput;
  ent.dashPrevInput = dashHeld;

  if (!pressed || !ent.alive) return false;
  if (ent.flags.stunnedTimerMs > 0 || ent.flags.flipped || ent.flags.shielding) return false;
  if (ent.dashCooldownMs > 0 || ent.dashTimerMs > 0) return false;

  const dir: 1 | -1 = moveDir > 0.1 ? 1 : moveDir < -0.1 ? -1 : ent.facing;
  const viperM1 = ent.blueprint.hullId === 'hull_viper' && hasPartMilestone(ent.blueprint, 'hull', 1);
  const viperM2 = ent.blueprint.hullId === 'hull_viper' && hasPartMilestone(ent.blueprint, 'hull', 2);
  const magM1 = ent.blueprint.chassisId === 'chassis_mag_track' && hasPartMilestone(ent.blueprint, 'chassis', 1);
  const omniM2 = ent.blueprint.chassisId === 'chassis_omni_wheel' && hasPartMilestone(ent.blueprint, 'chassis', 2);
  const aerialTier2 = getSynergyTier(ent, 'aerial') >= 2;
  const servoStacks = countChipStacks(ent, 'chip_servo_boost');

  const cooldownScale =
    (viperM1 ? 0.75 : 1) *
    (aerialTier2 ? 0.7 : 1) *
    Math.max(0.45, 1 - servoStacks * 0.2);
  const maxCd = Math.round(DASH_COOLDOWN_MS * cooldownScale);
  const durationMs = magM1 || omniM2 ? 280 : DASH_DURATION_MS;
  const invulnMs = viperM1 ? 220 : DASH_INVULN_MS;
  const speed = Math.max(540, ent.stats.moveSpeed * (omniM2 ? 2.28 : magM1 ? 2.18 : 2.0));

  ent.dashDir = dir;
  ent.facing = dir;
  ent.dashTimerMs = durationMs;
  ent.dashCooldownMs = maxCd;
  ent.dashMaxCooldownMs = maxCd;
  ent.dashArcTimerMs = magM1 ? 10 : 0;
  ent.flags.dashing = true;
  ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, invulnMs);
  ent.vx = dir * speed;
  ent.vy = Math.min(ent.vy, 0);

  if (viperM2) {
    ent.viperFirstStrikeReady = true;
    ent.postMeleeBuffTimerMs = Math.max(ent.postMeleeBuffTimerMs, 2000);
  }

  events.emitAudio('dash_boost', { volume: 0.65, pitch: viperM1 ? 1.18 : 1 });
  events.emitVfx('afterimage', ent.x, ent.y + ent.height * 0.5, {
    dx: -dir * 38,
    radius: Math.max(ent.width, ent.height) * 0.6,
    color: magM1 ? '#66f0ff' : viperM1 ? '#c57aff' : '#5ee3ff',
    intensity: 1,
    durationMs: 260,
  });
  events.emitVfx('boost', ent.x - dir * (ent.width * 0.45), ent.y + ent.height * 0.58, {
    angle: dir === 1 ? Math.PI : 0,
    radius: 36,
    color: magM1 ? '#66f0ff' : '#ffd452',
    secondaryColor: '#ffffff',
    intensity: 1,
    durationMs: 220,
  });

  onDashStart?.(ent);
  return true;
}

export function stepDash(
  ent: RuntimeEntity,
  dtMs: number,
  events: EventQueue,
): void {
  if (ent.dashCooldownMs > 0) {
    ent.dashCooldownMs = Math.max(0, ent.dashCooldownMs - dtMs);
  }

  if (ent.dashTimerMs <= 0) return;

  const prevMs = ent.dashTimerMs;
  ent.dashTimerMs = Math.max(0, ent.dashTimerMs - dtMs);

  // Stop active dash cleanly if stunned/flipped.
  if (ent.flags.stunnedTimerMs > 0 || ent.flags.flipped || !ent.alive) {
    ent.dashTimerMs = 0;
    if (!ent.flags.meleeActive) ent.flags.dashing = false;
    return;
  }

  const targetSpeed = Math.max(460, ent.stats.moveSpeed * 1.85);
  ent.vx = ent.dashDir * Math.max(Math.abs(ent.vx), targetSpeed);
  ent.flags.dashing = true;

  if (Math.floor(prevMs / 55) !== Math.floor(ent.dashTimerMs / 55)) {
    events.emitVfx('afterimage', ent.x, ent.y + ent.height * 0.5, {
      dx: -ent.dashDir * 28,
      radius: Math.max(ent.width, ent.height) * 0.55,
      color: '#5ee3ff',
      intensity: 0.72,
      durationMs: 210,
    });
  }

  if (
    ent.blueprint.chassisId === 'chassis_mag_track' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1)
  ) {
    ent.dashArcTimerMs -= dtMs;
    if (ent.dashArcTimerMs <= 0) {
      ent.dashArcTimerMs = 55;
      events.emitVfx('lightning', ent.x - ent.dashDir * 16, ent.y + ent.height * 0.75, {
        dx: -ent.dashDir * 44,
        dy: -12 + (Math.sin(ent.dashTimerMs * 0.2) * 14),
        color: '#66f0ff',
        intensity: 0.95,
        durationMs: 170,
      });
    }
  }

  if (ent.dashTimerMs <= 0) {
    if (!ent.flags.meleeActive) {
      ent.flags.dashing = false;
    }
    ent.vx *= 0.62;
  }
}

export function stepUpdraftVents(
  hazards: readonly RuntimeHazard[],
  entities: RuntimeEntity[],
  dtSec: number,
  events: EventQueue,
): void {
  if (hazards.length === 0) return;
  for (const h of hazards) {
    if (h.kind !== 'updraft_vent' || !h.active) continue;
    for (const ent of entities) {
      if (!ent.alive) continue;
      const inX = ent.x + ent.width * 0.4 > h.x && ent.x - ent.width * 0.4 < h.x + h.width;
      const inY = ent.y + ent.height >= h.y && ent.y <= h.y + h.height;
      if (!inX || !inY) continue;
      const wasGrounded = ent.flags.grounded;
      ent.vy = Math.max(-520, ent.vy - (GRAVITY + 820) * dtSec);
      ent.flags.grounded = false;
      ent.standingPlatformIdx = -1;
      ent.airJumpsLeft = ent.stats.airJumps + (ent.springBootsTimerMs > 0 ? 1 : 0);
      if (wasGrounded) {
        events.emitVfx('boost', ent.x, ent.y + ent.height, {
          radius: 32,
          color: '#b7f3ff',
          intensity: 0.7,
          durationMs: 200,
        });
      }
    }
  }
}

export function tryJump(
  ent: RuntimeEntity,
  jumpPressed: boolean,
  downHeld: boolean,
  jumpHeld: boolean,
  platforms: readonly PlatformDef[],
  events: EventQueue,
  dtSec = 1 / 60,
): boolean {
  const jumpReleased = !jumpHeld && ent.jumpInputPrev;
  ent.jumpInputPrev = jumpHeld;

  if (ent.flags.stunnedTimerMs > 0 || ent.flags.flipped) {
    ent.jumpBufferTimerMs = 0;
    return false;
  }

  const chassis = getChassisById(ent.blueprint.chassisId);

  // Subtle hover lift while holding jump or descending with hover jet chassis (enhanced at Lv.3).
  if (chassis.profile.hoverLift > 0 && !ent.flags.grounded && ent.vy > -60 && jumpHeld) {
    const hoverMult =
      ent.blueprint.chassisId === 'chassis_hover_jet' && hasPartMilestone(ent.blueprint, 'chassis', 1)
        ? 1.35
        : 1;
    ent.vy -= GRAVITY * chassis.profile.hoverLift * hoverMult * dtSec * 2.1;
  }

  const feetY = ent.y + ent.height;
  const standingOnOneWay =
    ent.flags.grounded &&
    platforms.some(
      (p) =>
        !p.broken &&
        p.oneWay !== false &&
        ent.x + ent.width * 0.42 > p.x &&
        ent.x - ent.width * 0.42 < p.x + p.width &&
        Math.abs(feetY - getPlatformSurfaceY(p, ent.x)) <= 12,
    );

  // Drop through one-way platform (including slopes and moving elevators) immediately on down + jump press.
  if (jumpPressed && downHeld && standingOnOneWay) {
    ent.dropThroughTimerMs = PLATFORM_DROP_MS;
    ent.flags.grounded = false;
    ent.standingPlatformIdx = -1;
    ent.coyoteTimerMs = 0;
    ent.jumpBufferTimerMs = 0;
    ent.vy = 115;
    ent.y += 4;
    return true;
  }

  // Record jump buffer on rising edge so presses up to 120ms before landing fire on touchdown.
  if (jumpPressed) {
    ent.jumpBufferTimerMs = JUMP_BUFFER_MS;
  }

  let jumped = false;

  // Ground jump or coyote-time jump (110ms window after walking off a ledge).
  if (ent.jumpBufferTimerMs > 0 && (ent.flags.grounded || ent.coyoteTimerMs > 0)) {
    let slopeBoost = 0;
    if (ent.flags.grounded && ent.standingPlatformIdx >= 0) {
      const stood = platforms[ent.standingPlatformIdx];
      if (stood && !stood.broken) {
        const slopeAngle = getPlatformSlopeAngle(stood);
        const uphillSpeed = Math.max(0, -ent.vx * Math.sin(slopeAngle));
        slopeBoost = Math.min(115, uphillSpeed * 0.65);
      }
    }
    const springJumpMult = ent.springBootsTimerMs > 0 ? 1.32 : 1;
    ent.vy = -(ent.stats.jumpPower + slopeBoost) * springJumpMult;
    ent.flags.grounded = false;
    ent.standingPlatformIdx = -1;
    ent.coyoteTimerMs = 0;
    ent.jumpBufferTimerMs = 0;
    ent.airJumpsLeft = ent.stats.airJumps + (ent.springBootsTimerMs > 0 ? 1 : 0);
    events.emitAudio(ent.springBootsTimerMs > 0 ? 'party_boing' : 'jump', {
      volume: ent.springBootsTimerMs > 0 ? 0.56 : 0.42,
      pitch: 0.96 + Math.min(0.2, ent.stats.airJumps * 0.1),
    });
    events.emitVfx('smoke', ent.x, ent.y + ent.height, { radius: 16, intensity: 0.5 });
    // Scout Lv.3: brief evasion invulnerability, +1 mag ammo & counter damage buff on jump takeoff.
    if (
      ent.blueprint.hullId === 'hull_scout' &&
      hasPartMilestone(ent.blueprint, 'hull', 1) &&
      ent.dodgeCooldownMs <= 0
    ) {
      ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 190);
      ent.dodgeCooldownMs = 2100;
      ent.ammo = Math.min(ent.maxAmmo, ent.ammo + 1);
      ent.dodgeCounterTimerMs = 1400;
      events.emitVfx('boost', ent.x, ent.y + ent.height * 0.6, {
        radius: 34,
        color: '#ffe066',
        secondaryColor: '#5ee3ff',
        intensity: 0.85,
        durationMs: 220,
      });
    }
    // Viper PVP compatibility (no Dash): jump triggers phase afterimage (Lv.3) & loads execute (Lv.6).
    if (ent.maxShieldCharges > 0 && ent.blueprint.hullId === 'hull_viper') {
      if (hasPartMilestone(ent.blueprint, 'hull', 1) && ent.dodgeCooldownMs <= 0) {
        ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 160);
        ent.dodgeCooldownMs = 2200;
        events.emitVfx('afterimage', ent.x, ent.y + ent.height * 0.5, {
          dx: -ent.facing * 32,
          radius: Math.max(ent.width, ent.height) * 0.58,
          color: '#c57aff',
          intensity: 0.95,
          durationMs: 240,
        });
      }
      if (hasPartMilestone(ent.blueprint, 'hull', 2) && ent.viperStrikeCooldownMs <= 0) {
        ent.viperFirstStrikeReady = true;
        ent.viperStrikeCooldownMs = 5500;
        ent.postMeleeBuffTimerMs = Math.max(ent.postMeleeBuffTimerMs, 2000);
      }
    }
    jumped = true;
  } else if (jumpPressed && ent.airJumpsLeft > 0) {
    // Mid-air double/triple jump consumes a fresh press.
    ent.airJumpsLeft -= 1;
    ent.jumpBufferTimerMs = 0;
    const springJumpMult = ent.springBootsTimerMs > 0 ? 1.32 : 1;
    ent.vy = -ent.stats.jumpPower * 0.92 * springJumpMult;
    events.emitAudio(ent.springBootsTimerMs > 0 ? 'party_boing' : 'jump', {
      volume: ent.springBootsTimerMs > 0 ? 0.52 : 0.38,
      pitch: 1.18,
    });
    events.emitVfx('shockwave', ent.x, ent.y + ent.height, {
      radius: 26,
      color: chassis.profile.hoverLift > 0 ? '#6be7ff' : '#ffd452',
      intensity: 0.45,
      durationMs: 220,
    });
    // Hover Jet Lv.6: air jump grants a horizontal thruster burst, brief evade & +12% reload progress!
    if (
      ent.blueprint.chassisId === 'chassis_hover_jet' &&
      hasPartMilestone(ent.blueprint, 'chassis', 2)
    ) {
      const dashDir = Math.abs(ent.vx) > 20 ? Math.sign(ent.vx) : ent.facing;
      ent.vx = dashDir * Math.max(Math.abs(ent.vx) + 140, ent.stats.moveSpeed * 1.32);
      ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 90);
      if (ent.ammo < ent.maxAmmo) {
        const regenMult =
          ent.maxShieldCharges > 0
            ? PVP_RULES.ammoRegenMultiplier
            : PVE_RULES.ammoRegenMultiplier;
        ent.ammoRegenTimerMs +=
          Math.max(120, Math.round(ent.stats.ammoRegenMs * regenMult)) * 0.12;
      }
      events.emitVfx('boost', ent.x, ent.y + ent.height * 0.65, {
        radius: 40,
        color: '#5ee3ff',
        secondaryColor: '#ffffff',
        intensity: 1,
        durationMs: 240,
      });
    }
    // Scout Lv.3 evasion also triggers on air jump if off cooldown.
    if (
      ent.blueprint.hullId === 'hull_scout' &&
      hasPartMilestone(ent.blueprint, 'hull', 1) &&
      ent.dodgeCooldownMs <= 0
    ) {
      ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 190);
      ent.dodgeCooldownMs = 2100;
      ent.ammo = Math.min(ent.maxAmmo, ent.ammo + 1);
      ent.dodgeCounterTimerMs = 1400;
      events.emitVfx('boost', ent.x, ent.y + ent.height * 0.6, {
        radius: 34,
        color: '#ffe066',
        secondaryColor: '#5ee3ff',
        intensity: 0.85,
        durationMs: 220,
      });
    }
    // Viper PVP compatibility on air jump.
    if (ent.maxShieldCharges > 0 && ent.blueprint.hullId === 'hull_viper') {
      if (hasPartMilestone(ent.blueprint, 'hull', 1) && ent.dodgeCooldownMs <= 0) {
        ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 160);
        ent.dodgeCooldownMs = 2200;
        events.emitVfx('afterimage', ent.x, ent.y + ent.height * 0.5, {
          dx: -ent.facing * 32,
          radius: Math.max(ent.width, ent.height) * 0.58,
          color: '#c57aff',
          intensity: 0.95,
          durationMs: 240,
        });
      }
      if (hasPartMilestone(ent.blueprint, 'hull', 2) && ent.viperStrikeCooldownMs <= 0) {
        ent.viperFirstStrikeReady = true;
        ent.viperStrikeCooldownMs = 5500;
        ent.postMeleeBuffTimerMs = Math.max(ent.postMeleeBuffTimerMs, 2000);
      }
    }
    jumped = true;
  }

  // Variable jump height: releasing jump while ascending cuts vertical velocity cleanly.
  if (!jumped && jumpReleased && ent.vy < -120 && !ent.flags.hooked) {
    ent.vy *= VARIABLE_JUMP_CUT;
  }

  return jumped;
}

export function applyRecoil(ent: RuntimeEntity, aimAngle: number, recoilAmount: number): void {
  const chassis = getChassisById(ent.blueprint.chassisId);
  const siegeSteady =
    ent.blueprint.chassisId === 'chassis_twin_tread' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1) &&
    ent.flags.grounded &&
    Math.abs(ent.vx) < 25;
  const resistFactor =
    (1 - clamp(chassis.profile.recoilResist * 0.45, 0, 0.55)) * (siegeSteady ? 0.5 : 1);
  const impulse = recoilAmount * 3.8 * resistFactor;
  ent.vx -= Math.cos(aimAngle) * impulse;
  if (!ent.flags.grounded && Math.sin(aimAngle) > 0.25) {
    ent.vy -= Math.sin(aimAngle) * impulse * 0.55;
  }
  ent.recoilOffset = Math.min(18, Math.max(ent.recoilOffset, recoilAmount * 0.45));
}

export function applyKnockback(
  target: RuntimeEntity,
  kx: number,
  ky: number,
  stunMs: number,
  flip = false,
): void {
  const drillSuperArmor =
    target.flags.dashing &&
    target.blueprint.secondaryId === 'secondary_drill' &&
    hasPartMilestone(target.blueprint, 'secondary', 1);
  const treadAnchor =
    target.flags.grounded &&
    target.blueprint.chassisId === 'chassis_twin_tread' &&
    hasPartMilestone(target.blueprint, 'chassis', 2);
  const titanFortress =
    target.blueprint.hullId === 'hull_titan' &&
    hasPartMilestone(target.blueprint, 'hull', 2);
  const ironAegisActive =
    target.overdriveActiveMs > 0 &&
    getPilotOverdrive(target.blueprint.pilotId).effectKey === 'iron_aegis';
  const heavyTier2 = getSynergyTier(target, 'heavy') >= 2;
  const dashSuperArmor = target.dashTimerMs > 0;
  const sawPushArmor =
    target.flags.meleeActive &&
    target.blueprint.secondaryId === 'secondary_chainsaw';

  let resist = 1;
  if (drillSuperArmor || ironAegisActive) resist *= 0.22;
  else if (titanFortress) resist *= 0.65;
  else if (treadAnchor) resist *= 0.55;
  if (sawPushArmor) resist *= 0.55;
  if (heavyTier2) resist *= 0.6;

  const antiFlip =
    drillSuperArmor || ironAegisActive || titanFortress || dashSuperArmor;

  const massScale = clamp(70 / Math.max(35, target.stats.weight), 0.58, 1.38) * resist;
  target.vx += kx * massScale;
  if (ky !== 0) {
    target.vy = Math.min(target.vy, ky * massScale);
    if (ky * resist < -60) {
      target.flags.grounded = false;
    }
  }
  if (!drillSuperArmor && !ironAegisActive && stunMs > 0) {
    let stunScale = 1;
    if (titanFortress) stunScale *= 0.8;
    else if (treadAnchor) stunScale *= 0.6;
    if (sawPushArmor) stunScale *= 0.55;
    target.flags.stunnedTimerMs = Math.max(
      target.flags.stunnedTimerMs,
      Math.round(stunMs * stunScale),
    );
  }
  if (!antiFlip && flip) {
    target.flags.flipped = true;
    const dur = treadAnchor ? Math.round(FLIP_DURATION_MS * 0.5) : FLIP_DURATION_MS;
    target.flipDurationMs = Math.max(target.flipDurationMs, dur);
    target.flipElapsedMs = 0;
    target.flags.flipProgress = 0;
  }
}

export function stepEntityPhysics(
  ent: RuntimeEntity,
  dtSec: number,
  bounds: WorldBounds,
  platforms: readonly PlatformDef[],
  events: EventQueue,
  props: readonly RuntimeProp[] = [],
  onHardLanding?: (ent: RuntimeEntity, impactVy: number) => void,
  gravityScale = 1,
): void {
  const dtMs = dtSec * 1000;
  const chassis = getChassisById(ent.blueprint.chassisId);

  if (ent.dropThroughTimerMs > 0) {
    ent.dropThroughTimerMs = Math.max(0, ent.dropThroughTimerMs - dtMs);
  }
  if (ent.jumpBufferTimerMs > 0) {
    ent.jumpBufferTimerMs = Math.max(0, ent.jumpBufferTimerMs - dtMs);
  }

  const prevStandingIdx = ent.standingPlatformIdx;
  const wasGrounded = ent.flags.grounded;
  const prevVy = ent.vy;

  // Hovering plasma drones cruise smoothly in mid-air unless stunned or flipped.
  const isActiveDrone =
    ent.archetype === 'plasma_drone' &&
    ent.alive &&
    !ent.flags.flipped &&
    ent.flags.stunnedTimerMs <= 0;

  // Carry entity with moving elevator / horizontal bridge and conveyor belt beneath its feet.
  let carryX = 0;
  let carryY = 0;
  if (wasGrounded && prevStandingIdx >= 0 && ent.dropThroughTimerMs <= 0 && ent.vy >= 0 && !isActiveDrone) {
    const carrier = platforms[prevStandingIdx];
    if (carrier && !carrier.broken) {
      const beltSpeed = isMagConveyorImmune(ent) ? 0 : (carrier.conveyorSpeed ?? 0);
      carryX = ((carrier.vx ?? 0) + beltSpeed) * dtSec;
      carryY = (carrier.vy ?? 0) * dtSec;
    }
  }

  const prevBottom = ent.y + ent.height + carryY;
  const prevTop = ent.y + carryY;

  if (isActiveDrone) {
    const hoverTargetY = clamp(
      bounds.groundY - 210 + Math.sin(ent.legPhase * 0.65 + ent.x * 0.012) * 30,
      140,
      bounds.groundY - 140,
    );
    const springAccel = clamp((hoverTargetY - ent.y) * 5.8 - ent.vy * 4.5, -1400, 1400);
    ent.vy = clamp(ent.vy + springAccel * dtSec, -360, 360);
    ent.legPhase += dtSec * 3.8;
  } else {
    // Apply gravity (softened slightly on hover jet chassis when descending; respects low-gravity mutator).
    const gravityFactor =
      (chassis.profile.hoverLift > 0 && ent.vy > 0 && !ent.flags.flipped
        ? 1 - chassis.profile.hoverLift * 0.72
        : 1) * gravityScale;
    ent.vy = Math.min(MAX_FALL_SPEED, ent.vy + GRAVITY * gravityFactor * dtSec);
  }

  ent.x += ent.vx * dtSec + carryX;
  ent.y += ent.vy * dtSec + carryY;

  // Ceiling clamp.
  if (ent.y < 24) {
    ent.y = 24;
    if (ent.vy < 0) ent.vy = 0;
  }

  // Horizontal world bounds clamp.
  const halfW = ent.width / 2;
  clampEntityX(ent, bounds);

  // Platform & ground landing resolution (supports ramps, moving platforms, and broken scaffolds).
  ent.flags.grounded = false;
  ent.standingPlatformIdx = -1;
  const newBottom = ent.y + ent.height;

  let bestOneWayIdx = -1;
  let bestOneWaySurfY = Infinity;

  for (let idx = 0; idx < platforms.length; idx++) {
    const plat = platforms[idx]!;
    if (plat.broken) continue;
    if (isActiveDrone && plat.oneWay !== false) continue;

    const footLeft = ent.x - halfW * 0.84;
    const footRight = ent.x + halfW * 0.84;
    const horizOverlap = footRight > plat.x && footLeft < plat.x + plat.width;
    if (!horizOverlap && plat.oneWay !== false) continue;

    const surfY = getPlatformSurfaceY(plat, ent.x);

    if (plat.oneWay !== false) {
      if (ent.dropThroughTimerMs > 0 || ent.vy < 0) continue;
      const stickingToSame = wasGrounded && prevStandingIdx === idx;
      const climbingRamp =
        wasGrounded &&
        plat.yEnd !== undefined &&
        plat.yEnd !== plat.y &&
        Math.abs(prevBottom - surfY) <= 18;
      const canSnap = stickingToSame
        ? Math.abs(newBottom - surfY) <= 18
        : climbingRamp
          ? prevBottom <= surfY + 18 && newBottom >= surfY - 18
          : prevBottom <= surfY + 12 && newBottom >= surfY;
      if (canSnap && surfY < bestOneWaySurfY) {
        bestOneWaySurfY = surfY;
        bestOneWayIdx = idx;
      }
    } else {
      const entityRect = getCenteredRect(ent.x, ent.y, ent.width, ent.height);
      const platTop = Math.min(plat.y, plat.yEnd ?? plat.y);
      const platBottom = Math.max(plat.y, plat.yEnd ?? plat.y) + plat.height;
      const platRect = {
        left: plat.x,
        right: plat.x + plat.width,
        top: platTop,
        bottom: platBottom,
        cx: plat.x + plat.width / 2,
        cy: (platTop + platBottom) / 2,
      };
      if (!rectsOverlap(entityRect, platRect)) continue;

      const ovX = Math.min(entityRect.right, platRect.right) - Math.max(entityRect.left, platRect.left);
      const ovY = Math.min(entityRect.bottom, platRect.bottom) - Math.max(entityRect.top, platRect.top);

      if (ent.vy >= 0 && prevBottom <= surfY + 14) {
        ent.y = surfY - ent.height;
        ent.vy = 0;
        ent.flags.grounded = true;
        ent.standingPlatformIdx = idx;
      } else if (ent.vy < 0 && prevTop >= platRect.bottom - 12) {
        ent.y = platRect.bottom;
        ent.vy = 0;
      } else if (ovX <= ovY) {
        if (ent.x < platRect.cx) {
          ent.x = platRect.left - halfW;
          ent.vx = Math.min(0, ent.vx);
        } else {
          ent.x = platRect.right + halfW;
          ent.vx = Math.max(0, ent.vx);
        }
        clampEntityX(ent, bounds);
      } else if (entityRect.cy < platRect.cy) {
        ent.y = surfY - ent.height;
        ent.vy = Math.min(0, ent.vy);
        ent.flags.grounded = true;
        ent.standingPlatformIdx = idx;
      } else {
        ent.y = platRect.bottom;
        ent.vy = Math.max(0, ent.vy);
      }
    }
  }

  if (bestOneWayIdx >= 0 && !ent.flags.grounded) {
    ent.y = bestOneWaySurfY - ent.height;
    ent.vy = 0;
    ent.flags.grounded = true;
    ent.standingPlatformIdx = bestOneWayIdx;
  }

  // Solid barricades (and armored bunkers) block horizontal ground passage; tops remain standable.
  if (props.length > 0 && !isActiveDrone) {
    for (const prop of props) {
      if (!prop.alive) continue;
      if (prop.kind !== 'barricade' && prop.kind !== 'bunker_mg' && prop.kind !== 'bunker_mortar') {
        continue;
      }
      const entityRect = getCenteredRect(ent.x, ent.y, ent.width, ent.height);
      const pRect = getTopLeftRect(prop.x, prop.y, prop.width, prop.height);
      if (!rectsOverlap(entityRect, pRect)) continue;

      const ovX = Math.min(entityRect.right, pRect.right) - Math.max(entityRect.left, pRect.left);
      const ovY = Math.min(entityRect.bottom, pRect.bottom) - Math.max(entityRect.top, pRect.top);

      if (ent.vy >= 0 && prevBottom <= pRect.top + 14) {
        ent.y = pRect.top - ent.height;
        ent.vy = 0;
        ent.flags.grounded = true;
        ent.standingPlatformIdx = -1;
      } else if (ovX <= ovY + 4) {
        if (ent.x < pRect.cx) {
          ent.x = pRect.left - halfW;
          ent.vx = Math.min(0, ent.vx);
        } else {
          ent.x = pRect.right + halfW;
          ent.vx = Math.max(0, ent.vx);
        }
        clampEntityX(ent, bounds);
      } else if (entityRect.cy < pRect.cy) {
        ent.y = pRect.top - ent.height;
        ent.vy = Math.min(0, ent.vy);
        ent.flags.grounded = true;
        ent.standingPlatformIdx = -1;
      }
    }
  }

  if (ent.y + ent.height >= bounds.groundY) {
    ent.y = bounds.groundY - ent.height;
    ent.vy = 0;
    ent.flags.grounded = true;
    ent.standingPlatformIdx = -1;
  }

  if (ent.flags.grounded) {
    ent.airJumpsLeft = ent.stats.airJumps + (ent.springBootsTimerMs > 0 ? 1 : 0);
    ent.coyoteTimerMs = COYOTE_TIME_MS;
    if (!wasGrounded && prevVy > 160) {
      ent.lastAirborneVy = prevVy;
      ent.landingSquash = Math.max(ent.landingSquash, clamp(prevVy / 720, 0.25, 1));
      if (prevVy > 220) {
        events.emitAudio('land', { volume: clamp(prevVy / 900, 0.2, 0.6) });
        events.emitVfx('smoke', ent.x, ent.y + ent.height, { radius: 18, intensity: 0.45 });
      }
      if (prevVy >= 300 && onHardLanding) {
        onHardLanding(ent, prevVy);
      }
    }
  } else if (ent.coyoteTimerMs > 0) {
    ent.coyoteTimerMs = Math.max(0, ent.coyoteTimerMs - dtMs);
  }

  // Visual kinematics: wheel spin, walker stride, tilt / flip tumble.
  const wheelRadius = Math.max(10, chassis.profile.wheelRadius);
  ent.wheelAngle += (ent.vx * dtSec) / wheelRadius;
  if (Math.abs(ent.vx) > 8 && ent.flags.grounded) {
    ent.legPhase += Math.abs(ent.vx) * dtSec * 0.055;
  }

  // Keep entity flipped in mid-air until landing (or safety timeout at 1350ms).
  if (ent.flags.flipped) {
    ent.flipElapsedMs += dtMs;
    ent.flipDurationMs = Math.max(0, FLIP_DURATION_MS - ent.flipElapsedMs);
    ent.flags.flipProgress = clamp(ent.flipElapsedMs / FLIP_DURATION_MS, 0, 1);
    ent.tiltAngle = ent.flags.flipProgress * Math.PI * 2 * (ent.facing === 1 ? -1 : 1);
    if (
      (ent.flipElapsedMs >= FLIP_DURATION_MS && ent.flags.grounded) ||
      ent.flipElapsedMs >= FLIP_MAX_DURATION_MS
    ) {
      ent.flags.flipped = false;
      ent.flipDurationMs = 0;
      ent.flipElapsedMs = 0;
      ent.flags.flipProgress = 0;
      ent.tiltAngle = 0;
    }
  } else {
    const stoodPlat =
      ent.flags.grounded && ent.standingPlatformIdx >= 0 ? platforms[ent.standingPlatformIdx] : undefined;
    const slopeAngle = stoodPlat && !stoodPlat.broken ? getPlatformSlopeAngle(stoodPlat) : 0;
    const targetTilt =
      Math.abs(slopeAngle) > 0.005
        ? slopeAngle
        : clamp(ent.vx / Math.max(180, ent.stats.moveSpeed), -1, 1) * 0.085;
    ent.tiltAngle = lerp(ent.tiltAngle, targetTilt, clamp(dtSec * 14, 0, 1));
  }

  // Decay visual timers.
  ent.recoilOffset = Math.max(0, ent.recoilOffset - dtSec * 42);
  ent.muzzleFlash = Math.max(0, ent.muzzleFlash - dtSec * 9.5);
  ent.hitFlash = Math.max(0, ent.hitFlash - dtSec * 6.5);
  ent.landingSquash = Math.max(0, ent.landingSquash - dtSec * 4.4);
  ent.shieldParryFlash = Math.max(0, ent.shieldParryFlash - dtSec * 3.8);
}

export interface ContactCollisionCallbacks {
  onContactDamage: (
    attacker: RuntimeEntity,
    defender: RuntimeEntity,
    rawDamage: number,
    knockX: number,
    knockY: number,
    reason: 'saw' | 'ram',
    flip?: boolean,
  ) => void;
  onBossContact?: (boss: RuntimeBoss, victim: RuntimeEntity, rawDamage: number, knockX: number) => void;
  onBossHitByEntity?: (
    attacker: RuntimeEntity,
    boss: RuntimeBoss,
    rawDamage: number,
    hitX: number,
    hitY: number,
    reason: 'saw' | 'ram',
  ) => void;
}

export function resolveEntityCollisions(
  entities: RuntimeEntity[],
  boss: RuntimeBoss | null,
  dtSec: number,
  bounds: WorldBounds,
  callbacks: ContactCollisionCallbacks,
): void {
  const dtMs = dtSec * 1000;

  for (const ent of entities) {
    if (ent.contactSawTickMs > 0) ent.contactSawTickMs = Math.max(0, ent.contactSawTickMs - dtMs);
    if (ent.ramCooldownMs > 0) ent.ramCooldownMs = Math.max(0, ent.ramCooldownMs - dtMs);
  }

  for (let i = 0; i < entities.length; i++) {
    const a = entities[i]!;
    if (!a.alive) continue;

    for (let j = i + 1; j < entities.length; j++) {
      const b = entities[j]!;
      if (!b.alive) continue;

      const wA = a.width * a.sizeScale;
      const hA = a.height * a.sizeScale;
      const wB = b.width * b.sizeScale;
      const hB = b.height * b.sizeScale;
      const rectA = getCenteredRect(a.x, a.y + a.height - hA, wA, hA);
      const rectB = getCenteredRect(b.x, b.y + b.height - hB, wB, hB);
      if (!rectsOverlap(rectA, rectB)) continue;

      const overlapX = Math.min(rectA.right, rectB.right) - Math.max(rectA.left, rectB.left);
      const overlapY = Math.min(rectA.bottom, rectB.bottom) - Math.max(rectA.top, rectB.top);

      if (overlapX > 0 && overlapY > 0) {
        const dir = a.x === b.x ? (i % 2 === 0 ? -1 : 1) : a.x < b.x ? -1 : 1;
        const pushFactor = isHostileTeam(a.team, b.team) ? 0.52 : 0.35;
        if (overlapX < overlapY * 1.45) {
          const totalMass = a.stats.weight + b.stats.weight;
          const aShare = b.stats.weight / totalMass;
          const bShare = a.stats.weight / totalMass;
          a.x += dir * overlapX * aShare * pushFactor * 2;
          b.x -= dir * overlapX * bShare * pushFactor * 2;
        } else {
          // Stacked entities: slide apart horizontally and give upper vehicle a slight hop so they never lock.
          const upper = rectA.cy <= rectB.cy ? a : b;
          const lower = upper === a ? b : a;
          const upperDir = upper.x === lower.x ? (i % 2 === 0 ? 1 : -1) : upper.x >= lower.x ? 1 : -1;
          const horizNudge = Math.max(6, Math.min(overlapX * 0.35, 22));
          upper.x += upperDir * horizNudge;
          lower.x -= upperDir * (horizNudge * 0.45);
          upper.y -= Math.min(overlapY * 0.5, 10);
          upper.vy = Math.min(upper.vy, -135);
          upper.vx += upperDir * 80;
          lower.vx -= upperDir * 35;
          upper.flags.grounded = false;
        }
        clampEntityX(a, bounds);
        clampEntityX(b, bounds);
      }

      if (!isHostileTeam(a.team, b.team)) continue;

      const hullA = getHullById(a.blueprint.hullId);
      const hullB = getHullById(b.blueprint.hullId);

      // Saw-wheel contact grinding damage (reads upgraded stats.contactSawDps).
      if (
        a.stats.contactSawDps > 0 &&
        a.contactSawTickMs <= 0 &&
        !a.flags.flipped &&
        a.flags.stunnedTimerMs <= 0
      ) {
        const tickDmg = a.stats.contactSawDps * (CONTACT_SAW_INTERVAL_MS / 1000);
        const dir = b.x >= a.x ? 1 : -1;
        const shred = a.blueprint.chassisId === 'chassis_saw_wheel' && hasPartMilestone(a.blueprint, 'chassis', 1);
        callbacks.onContactDamage(a, b, tickDmg, dir * (shred ? 105 : 65), -35, 'saw');
        a.contactSawTickMs = CONTACT_SAW_INTERVAL_MS;
      }
      if (
        b.stats.contactSawDps > 0 &&
        b.contactSawTickMs <= 0 &&
        !b.flags.flipped &&
        b.flags.stunnedTimerMs <= 0
      ) {
        const tickDmg = b.stats.contactSawDps * (CONTACT_SAW_INTERVAL_MS / 1000);
        const dir = a.x >= b.x ? 1 : -1;
        const shred = b.blueprint.chassisId === 'chassis_saw_wheel' && hasPartMilestone(b.blueprint, 'chassis', 1);
        callbacks.onContactDamage(b, a, tickDmg, dir * (shred ? 105 : 65), -35, 'saw');
        b.contactSawTickMs = CONTACT_SAW_INTERVAL_MS;
      }

      // Directional closing-speed ramming damage (prevents fleeing/knocked-back targets from hurting attackers).
      const dirAB = b.x === a.x ? a.facing : Math.sign(b.x - a.x);
      const closingSpeed = (a.vx - b.vx) * dirAB;
      const aToward = a.vx * dirAB;
      const bToward = -b.vx * dirAB;
      const aCanRam = !a.flags.flipped && a.flags.stunnedTimerMs <= 0;
      const bCanRam = !b.flags.flipped && b.flags.stunnedTimerMs <= 0;
      const aSpikeM1 = a.blueprint.hullId === 'hull_spike' && hasPartMilestone(a.blueprint, 'hull', 1) ? 12 : 0;
      const bSpikeM1 = b.blueprint.hullId === 'hull_spike' && hasPartMilestone(b.blueprint, 'hull', 1) ? 12 : 0;
      const aOmniM2 = a.blueprint.chassisId === 'chassis_omni_wheel' && hasPartMilestone(a.blueprint, 'chassis', 2);
      const bOmniM2 = b.blueprint.chassisId === 'chassis_omni_wheel' && hasPartMilestone(b.blueprint, 'chassis', 2);

      const aGiantOrJackpot = a.giantTimerMs > 0 || a.jackpotTimerMs > 0;
      const bGiantOrJackpot = b.giantTimerMs > 0 || b.jackpotTimerMs > 0;
      if (aGiantOrJackpot !== bGiantOrJackpot && Math.abs(a.vx - b.vx) >= 90) {
        const big = aGiantOrJackpot ? a : b;
        const small = aGiantOrJackpot ? b : a;
        if (!big.flags.flipped && big.flags.stunnedTimerMs <= 0 && big.ramCooldownMs <= 0) {
          const knockDir = small.x >= big.x ? 1 : -1;
          callbacks.onContactDamage(big, small, 18, knockDir * 320, -240, 'ram', true);
          big.ramCooldownMs = 460;
        }
      }

      if (closingSpeed > MIN_RAM_SPEED || a.flags.dashing || b.flags.dashing) {
        const aDashingToward = a.flags.dashing && aCanRam && aToward >= 0;
        const bDashingToward = b.flags.dashing && bCanRam && bToward >= 0;
        const equalHeadOn =
          aCanRam &&
          bCanRam &&
          ((aToward > MIN_RAM_SPEED * 0.45 &&
            bToward > MIN_RAM_SPEED * 0.45 &&
            Math.abs(aToward - bToward) <= 60) ||
            (aDashingToward && bDashingToward));

        if (equalHeadOn) {
          // Equal head-on clash: split damage in half for both vehicles.
          if (a.ramCooldownMs <= 0) {
            const ramDmg =
              (8 + hullA.profile.ramDamageBonus + aSpikeM1 + (a.flags.dashing ? 12 : 0)) *
              (aOmniM2 ? 2 : 1) *
              0.5;
            callbacks.onContactDamage(a, b, ramDmg, dirAB * 165, -125, 'ram');
            if (aOmniM2 && a.overdriveChargeLockMs <= 0 && a.overdriveActiveMs <= 0) {
              a.overdriveGauge = Math.min(100, a.overdriveGauge + 12);
            }
            a.ramCooldownMs = 380;
          }
          if (b.ramCooldownMs <= 0) {
            const ramDmg =
              (8 + hullB.profile.ramDamageBonus + bSpikeM1 + (b.flags.dashing ? 12 : 0)) *
              (bOmniM2 ? 2 : 1) *
              0.5;
            callbacks.onContactDamage(b, a, ramDmg, -dirAB * 165, -125, 'ram');
            if (bOmniM2 && b.overdriveChargeLockMs <= 0 && b.overdriveActiveMs <= 0) {
              b.overdriveGauge = Math.min(100, b.overdriveGauge + 12);
            }
            b.ramCooldownMs = 380;
          }
        } else if (
          aCanRam &&
          (aDashingToward || (closingSpeed > MIN_RAM_SPEED && aToward > bToward && aToward > MIN_RAM_SPEED * 0.35))
        ) {
          if (a.ramCooldownMs <= 0) {
            const ramDmg =
              (8 + hullA.profile.ramDamageBonus + aSpikeM1 + (a.flags.dashing ? 12 : 0)) *
              (aOmniM2 ? 2 : 1);
            callbacks.onContactDamage(a, b, ramDmg, dirAB * 180, -140, 'ram');
            if (aOmniM2 && a.overdriveChargeLockMs <= 0 && a.overdriveActiveMs <= 0) {
              a.overdriveGauge = Math.min(100, a.overdriveGauge + 12);
            }
            a.ramCooldownMs = 380;
          }
        } else if (
          bCanRam &&
          (bDashingToward || (closingSpeed > MIN_RAM_SPEED && bToward > aToward && bToward > MIN_RAM_SPEED * 0.35))
        ) {
          if (b.ramCooldownMs <= 0) {
            const ramDmg =
              (8 + hullB.profile.ramDamageBonus + bSpikeM1 + (b.flags.dashing ? 12 : 0)) *
              (bOmniM2 ? 2 : 1);
            callbacks.onContactDamage(b, a, ramDmg, -dirAB * 180, -140, 'ram');
            if (bOmniM2 && b.overdriveChargeLockMs <= 0 && b.overdriveActiveMs <= 0) {
              b.overdriveGauge = Math.min(100, b.overdriveGauge + 12);
            }
            b.ramCooldownMs = 380;
          }
        }
      }
    }
  }

  // Entity vs Boss separation, wall-pin protection, and mutual ram/saw-wheel contact.
  if (boss && boss.alive) {
    if (boss.contactDamageCooldownMs > 0) {
      boss.contactDamageCooldownMs = Math.max(0, boss.contactDamageCooldownMs - dtMs);
    }
    const bossMinX = bounds.wallInset + boss.width * 0.5;
    const bossMaxX = bounds.worldWidth - bounds.wallInset - boss.width * 0.5;
    const bossRect = getCenteredRect(boss.x, boss.y, boss.width, boss.height);
    for (const ent of entities) {
      if (!ent.alive || !isHostileTeam('boss', ent.team)) continue;
      const entRect = getCenteredRect(ent.x, ent.y, ent.width, ent.height);
      if (!rectsOverlap(entRect, bossRect)) continue;

      const pushDir = ent.x < boss.x ? -1 : 1;
      const overlapX = Math.min(entRect.right, bossRect.right) - Math.max(entRect.left, bossRect.left);
      if (overlapX > 0) {
        ent.x += pushDir * (overlapX + 2);
        const halfW = ent.width / 2;
        const minX = bounds.wallInset + halfW;
        const maxX = bounds.worldWidth - bounds.wallInset - halfW;
        if (ent.x < minX) {
          const deficit = minX - ent.x;
          ent.x = minX;
          ent.vx = Math.max(0, ent.vx);
          boss.x = clamp(boss.x + deficit, bossMinX, bossMaxX);
        } else if (ent.x > maxX) {
          const deficit = ent.x - maxX;
          ent.x = maxX;
          ent.vx = Math.min(0, ent.vx);
          boss.x = clamp(boss.x - deficit, bossMinX, bossMaxX);
        }
      }

      const hitX = clamp((ent.x + boss.x) * 0.5, bossRect.left, bossRect.right);
      const hitY = clamp(ent.y + ent.height * 0.45, bossRect.top, bossRect.bottom);
      const hull = getHullById(ent.blueprint.hullId);
      const dirToBoss = boss.x === ent.x ? ent.facing : Math.sign(boss.x - ent.x);
      const closingToBoss = (ent.vx - boss.vx) * dirToBoss;
      const spikeM1 = ent.blueprint.hullId === 'hull_spike' && hasPartMilestone(ent.blueprint, 'hull', 1) ? 12 : 0;

      // Player saw-wheel contact damage against Boss (uses upgraded stats.contactSawDps).
      if (
        callbacks.onBossHitByEntity &&
        ent.stats.contactSawDps > 0 &&
        ent.contactSawTickMs <= 0 &&
        !ent.flags.flipped &&
        ent.flags.stunnedTimerMs <= 0
      ) {
        const tickDmg = ent.stats.contactSawDps * (CONTACT_SAW_INTERVAL_MS / 1000);
        callbacks.onBossHitByEntity(ent, boss, tickDmg, hitX, hitY, 'saw');
        ent.contactSawTickMs = CONTACT_SAW_INTERVAL_MS;
      }

      // Player spike hull ram / dash impact against Boss.
      const entOmniM2 =
        ent.blueprint.chassisId === 'chassis_omni_wheel' &&
        hasPartMilestone(ent.blueprint, 'chassis', 2);
      if (
        callbacks.onBossHitByEntity &&
        ent.ramCooldownMs <= 0 &&
        !ent.flags.flipped &&
        ent.flags.stunnedTimerMs <= 0 &&
        ((closingToBoss > MIN_RAM_SPEED && (hull.profile.ramDamageBonus > 0 || entOmniM2)) || ent.flags.dashing)
      ) {
        const ramDmg =
          (8 + hull.profile.ramDamageBonus + spikeM1 + (ent.flags.dashing ? 12 : 0)) *
          (entOmniM2 ? 2 : 1);
        callbacks.onBossHitByEntity(ent, boss, ramDmg, hitX, hitY, 'ram');
        if (entOmniM2 && ent.overdriveChargeLockMs <= 0 && ent.overdriveActiveMs <= 0) {
          ent.overdriveGauge = Math.min(100, ent.overdriveGauge + 12);
        }
        ent.ramCooldownMs = 380;
      }

      if (boss.contactDamageCooldownMs <= 0 && callbacks.onBossContact) {
        const dmg = boss.attackState === 'charge' ? 28 : 14;
        const knock = boss.attackState === 'charge' ? 320 : 170;
        callbacks.onBossContact(boss, ent, dmg, pushDir * knock);
        boss.contactDamageCooldownMs = boss.attackState === 'charge' ? 420 : 620;
      }
    }
  }
}

export function createRuntimeJumpPads(defs?: readonly JumpPadDef[]): RuntimeJumpPad[] {
  if (!defs || defs.length === 0) return [];
  return defs.map((d) => ({
    ...d,
    compression: 0,
    cooldownRatio: 0,
    cooldownTimerMs: 0,
  }));
}

export function stepJumpPads(
  pads: RuntimeJumpPad[],
  entities: RuntimeEntity[],
  dtMs: number,
  events: EventQueue,
): void {
  const dtSec = dtMs / 1000;
  for (const pad of pads) {
    const maxCd = Math.max(1, pad.cooldownMs ?? DEFAULT_JUMP_PAD_COOLDOWN_MS);
    if (pad.cooldownTimerMs > 0) {
      pad.cooldownTimerMs = Math.max(0, pad.cooldownTimerMs - dtMs);
    }
    pad.cooldownRatio = clamp(pad.cooldownTimerMs / maxCd, 0, 1);
    pad.compression = Math.max(0, pad.compression - dtSec * 4.5);

    if (pad.cooldownTimerMs > 0) continue;

    for (const ent of entities) {
      if (!ent.alive) continue;
      if (ent.vy < -140) continue;
      const feetY = ent.y + ent.height;
      const horizOverlap =
        ent.x + ent.width * 0.4 > pad.x && ent.x - ent.width * 0.4 < pad.x + pad.width;
      if (!horizOverlap || feetY < pad.y - 20 || feetY > pad.y + 8) continue;

      ent.vy = Math.min(ent.vy, pad.launchVy);
      if (pad.launchVx) {
        ent.vx += pad.launchVx;
      }
      ent.flags.grounded = false;
      ent.standingPlatformIdx = -1;
      ent.airJumpsLeft = ent.stats.airJumps + (ent.springBootsTimerMs > 0 ? 1 : 0);

      pad.compression = 1;
      pad.cooldownTimerMs = pad.cooldownMs ?? DEFAULT_JUMP_PAD_COOLDOWN_MS;
      pad.cooldownRatio = 1;

      events.emitVfx('boost', pad.x + pad.width * 0.5, pad.y - 8, {
        radius: Math.max(42, pad.width * 0.9),
        color: '#5ee3ff',
        secondaryColor: '#ffe066',
        intensity: 1.15,
        durationMs: 300,
      });
      events.emitVfx('hit_text', ent.x, ent.y - 18, {
        text: 'BOOST!',
        color: '#5ee3ff',
        intensity: 1.15,
      });
      events.emitAudio('jump', { volume: 0.72, pitch: 1.35 });
      break;
    }
  }
}
