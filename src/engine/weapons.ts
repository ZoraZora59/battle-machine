import {
  PVE_RULES,
  PVP_PARTY_RULES,
  PVP_RULES,
  getChipById,
  getComboRank,
  getDamageMitigationFactor,
  getHullById,
  getPilotOverdrive,
  getPlatformSurfaceY,
  getPrimaryById,
  getSecondaryById,
  hasPartMilestone,
  type AudioEventType,
  type ComboRank,
  type DailyMutatorId,
  type GameMode,
  type InputState,
  type PrimaryWeaponId,
  type TeamSide,
} from '@shared/index';
import { applyKnockback, applyRecoil } from './physics';
import {
  BOSS_DEATH_DURATION_MS,
  GRAVITY,
  circleIntersectsRect,
  clamp,
  getCenteredRect,
  getTopLeftRect,
  isHostileTeam,
  lerp,
  segmentIntersectsRect,
  type CombatContext,
  type RuntimeBoss,
  type RuntimeDeployable,
  type RuntimeEntity,
  type RuntimeProjectile,
  type RuntimeProp,
} from './runtime';

export const BARREL_CHAIN_DELAY_MS = 90;
export const BARREL_PLAYER_DAMAGE = 36;
export const DEFAULT_BARREL_RADIUS = 145;
export const DEFAULT_BARREL_DAMAGE = 95;

export const OVERCHARGE_MULT = 1.45;
export const RAPID_FIRE_MULT = 1.55;
export const MAYA_OVERDRIVE_RATE_MULT = 1.38;
export const WEAK_POINT_MULT = 1.35;
export const SHIELD_DURATION_MS = 1150;
export const PARRY_WINDOW_MS = 180;
export const SHIELD_SHOCKWAVE_RADIUS = 138;
export const HOOK_PROJECTILE_SPEED = 980;
export const BURN_TICK_MS = 300;
export const BURN_DURATION_MS = 2400;
export const FLAMER_HIT_COOLDOWN_MS = 105;
export const FLAMER_MAX_HITS_PER_CAST = 4;
export const AMMO_REGEN_DELAY_MS = 260;
export const SAW_TICK_MS = 80;
export const COMBO_WINDOW_MS = 5000;
export const MAX_OBLIQUE_AIM_RAD = (35 * Math.PI) / 180;
export const CRYO_SLOW_DURATION_MS = 2200;
export const TURRET_LIFE_PVE_MS = 10500;
export const TURRET_LIFE_PVP_MS = 8000;
export const TURRET_WIDTH = 34;
export const TURRET_HEIGHT = 44;

const COMBO_RANK_ORDER: readonly ComboRank[] = ['D', 'C', 'B', 'A', 'S', 'SS'];
let fallbackDeployableSeq = 1;
let nextVolleySeq = 1;

function countChipStacks(ent: RuntimeEntity | null | undefined, chipId: string): number {
  if (!ent || ent.chipIds.length === 0) return 0;
  let n = 0;
  for (const id of ent.chipIds) {
    if (id === chipId) n += 1;
  }
  return n;
}

function getSynergyTier(ent: RuntimeEntity | null | undefined, id: string): 0 | 1 | 2 {
  if (!ent || ent.activeSynergies.length === 0) return 0;
  for (const syn of ent.activeSynergies) {
    if (syn.id === id) return syn.tier;
  }
  return 0;
}

function hasMutator(ctx: CombatContext, id: DailyMutatorId): boolean {
  return Boolean(ctx.dailyMutators?.includes(id));
}

function isOverdriveAllowedMode(mode: GameMode): boolean {
  return mode !== 'pvp';
}

function isMagIceImmune(ent: RuntimeEntity): boolean {
  return (
    ent.blueprint.chassisId === 'chassis_mag_track' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1)
  );
}

export function addOverdriveGauge(
  ctx: CombatContext,
  ent: RuntimeEntity | null | undefined,
  rawAmount: number,
): void {
  if (!ent || !ent.alive || !isOverdriveAllowedMode(ctx.mode)) return;
  if (!ent.isPlayer && ctx.mode !== 'test_range') return;
  if (ent.overdriveActiveMs > 0 || ent.overdriveChargeLockMs > 0 || rawAmount <= 0) return;

  const voltBoost = getSynergyTier(ent, 'volt') >= 1 ? 1.25 : 1;
  const cellBoost = 1 + countChipStacks(ent, 'chip_overdrive_cell') * 0.45;
  const rankBoost =
    ent.comboRank === 'SS'
      ? 1.28
      : ent.comboRank === 'S'
        ? 1.18
        : ent.comboRank === 'A'
          ? 1.1
          : 1;
  ent.overdriveGauge = clamp(
    ent.overdriveGauge + rawAmount * voltBoost * cellBoost * rankBoost,
    0,
    100,
  );
}

/**
 * Smoothly diminishes stacked offensive multipliers past 1.85x so synergies stay
 * exciting without allowing one-frame boss melts.
 */
export function softCapOffenseMult(rawMult: number): number {
  if (rawMult <= 1.85) return rawMult;
  const excess = rawMult - 1.85;
  return 1.85 + excess / (1 + excess * 0.95);
}

function getPelletFalloff(proj: RuntimeProjectile, hitX: number, hitY: number): number {
  if (proj.kind !== 'pellet' || proj.originX === undefined || proj.originY === undefined) {
    return 1;
  }
  const dist = Math.hypot(hitX - proj.originX, hitY - proj.originY);
  if (dist <= 220) return 1;
  if (dist >= 480) return 0.55;
  return 1 - ((dist - 220) / (480 - 220)) * 0.45;
}

export function updateComboRank(ent: RuntimeEntity, events: CombatContext['events']): ComboRank {
  const next = getComboRank(ent.comboCount);
  const prevIdx = COMBO_RANK_ORDER.indexOf(ent.comboRank);
  const nextIdx = COMBO_RANK_ORDER.indexOf(next);
  if (nextIdx > prevIdx && nextIdx > 0) {
    events.emitAudio('combo_up', { volume: 0.52, pitch: 0.92 + nextIdx * 0.08 });
  }
  ent.comboRank = next;
  return next;
}

/**
 * Applies one-time stat/heal bonuses when picking a tactical chip during a draft.
 */
export function applyChipImmediateEffect(ent: RuntimeEntity, chipId: string): void {
  if (!ent.chipIds.includes(chipId) || getChipById(chipId)?.stackable) {
    ent.chipIds.push(chipId);
  }
  switch (chipId) {
    case 'chip_reactive_plate':
      ent.maxHp += 60;
      ent.hp = Math.min(ent.maxHp, ent.hp + 60);
      break;
    case 'chip_extended_mag': {
      const bonusMag = Math.max(1, Math.round(ent.maxAmmo * 0.3));
      ent.maxAmmo += bonusMag;
      ent.ammo = ent.maxAmmo;
      if (ent.reserveAmmo > 0) {
        ent.reserveAmmo += ent.maxAmmo * 2;
      }
      break;
    }
    case 'chip_field_repair':
      ent.hp = Math.min(ent.maxHp, ent.hp + Math.round(ent.maxHp * 0.45));
      ent.armor += 4;
      break;
    case 'chip_titan_second_wind':
      ent.reviveAvailable = true;
      break;
    default:
      break;
  }
}

export function spawnOrbitalStrike(
  ctx: CombatContext,
  owner: RuntimeEntity | null,
  ownerTeam: TeamSide,
  targetX: number,
  targetY: number,
  damage: number,
  radius = 92,
): void {
  ctx.events.emitVfx('orbital_strike', targetX, targetY, {
    radius,
    color: '#d56bff',
    secondaryColor: '#ffffff',
    intensity: 1.45,
    durationMs: 420,
  });
  ctx.events.emitVfx('explosion', targetX, targetY, {
    radius: radius * 0.9,
    color: '#b47bff',
    secondaryColor: '#ffffff',
    intensity: 1.35,
  });
  ctx.events.emitVfx('shockwave', targetX, targetY, {
    radius: radius * 1.2,
    color: '#d56bff',
    intensity: 1.2,
    durationMs: 320,
  });
  ctx.events.emitAudio('explosion_lg', { volume: 0.85, pitch: 1.1 });
  ctx.requestCameraShake(9);

  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(ownerTeam, target.team)) continue;
    const dx = Math.abs(target.x - targetX);
    if (dx <= radius * 0.78 + target.width * 0.35) {
      applyDamageToEntity(ctx, target, damage, owner, {
        armorBypass: 0.45,
        knockX: (target.x >= targetX ? 1 : -1) * 180,
        knockY: -220,
        stunMs: 260,
        crit: true,
        textLabel: `轨道 ${Math.round(damage)}`,
      });
    }
  }

  if (ctx.boss && ctx.boss.alive && isHostileTeam(ownerTeam, 'boss')) {
    const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
    if (targetX + radius * 0.75 >= bRect.left && targetX - radius * 0.75 <= bRect.right) {
      applyDamageToBoss(ctx, ctx.boss, damage, owner, targetX, Math.min(targetY, bRect.bottom - 30), 0.45);
    }
  }
}

export function triggerDashEffects(ctx: CombatContext, ent: RuntimeEntity): void {
  const dashShockStacks = countChipStacks(ent, 'chip_dash_shock');
  const magM1 =
    ent.blueprint.chassisId === 'chassis_mag_track' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1);

  if (dashShockStacks > 0) {
    const dmg = 35 * dashShockStacks;
    const radius = 128;
    ctx.events.emitVfx('emp_ring', ent.x, ent.y + ent.height * 0.5, {
      radius,
      color: '#63f7ff',
      intensity: 1.15,
      durationMs: 260,
    });
    for (const target of ctx.entities) {
      if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
      if (Math.hypot(target.x - ent.x, target.y - ent.y) <= radius) {
        applyDamageToEntity(ctx, target, dmg, ent, {
          armorBypass: 0.35,
          knockX: (target.x >= ent.x ? 1 : -1) * 200,
          knockY: -120,
          stunMs: 220,
        });
      }
    }
    if (ctx.boss && ctx.boss.alive && isHostileTeam(ent.team, 'boss')) {
      const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
      if (circleIntersectsRect(ent.x, ent.y + ent.height * 0.5, radius, bRect)) {
        applyDamageToBoss(ctx, ctx.boss, dmg, ent, ctx.boss.x, ctx.boss.y + ctx.boss.height * 0.5, 0.35);
      }
    }
  }

  if (magM1) {
    const arcRadius = 96;
    for (const target of ctx.entities) {
      if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
      if (Math.hypot(target.x - ent.x, target.y - ent.y) <= arcRadius) {
        if (target.flags.shielding) {
          drainShieldTimer(ctx, target, 240, 'ARC!');
        }
        applyDamageToEntity(ctx, target, 18, ent, { armorBypass: 0.35, textLabel: '磁弧 18' });
      }
    }
  }
}

export function tryActivateOverdrive(
  ctx: CombatContext,
  ent: RuntimeEntity,
  input: InputState,
): boolean {
  if (!isOverdriveAllowedMode(ctx.mode)) return false;
  if (!input.overdrive || !ent.alive) return false;
  if (ent.overdriveGauge < 100 || ent.overdriveActiveMs > 0) return false;

  const meta = getPilotOverdrive(ent.blueprint.pilotId);
  const cellStacks = countChipStacks(ent, 'chip_overdrive_cell');
  const durationMs = Math.round(meta.durationMs * (1 + cellStacks * 0.25));

  ent.overdriveGauge = 0;
  ent.overdriveActiveMs = durationMs;
  ent.overdriveChargeLockMs = durationMs + 600;
  ent.overdriveOrbitalTimerMs = 150;
  ent.ammo = ent.maxAmmo;
  ent.weaponHeat = 0;
  ent.flags.overdriving = true;
  ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 420);

  ctx.stats.overdrivesUsed = (ctx.stats.overdrivesUsed ?? 0) + 1;
  ctx.events.emitAudio('overdrive_activate', { volume: 0.9 });
  ctx.events.emitVfx('overdrive_burst', ent.x, ent.y + ent.height * 0.5, {
    radius: 190,
    color: meta.color,
    secondaryColor: '#ffffff',
    intensity: 1.5,
    durationMs: 420,
  });
  ctx.events.emitVfx('shockwave', ent.x, ent.y + ent.height * 0.5, {
    radius: 220,
    color: meta.color,
    intensity: 1.3,
    durationMs: 360,
  });
  ctx.events.emitVfx('hit_text', ent.x, ent.y - 32, {
    text: meta.name,
    color: meta.color,
    intensity: 1.45,
  });
  ctx.requestCameraShake(11);
  ctx.requestHitstop?.(50);

  // Knockback burst pushes surrounding foes back cleanly.
  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
    const dx = target.x - ent.x;
    const dy = target.y + target.height * 0.5 - (ent.y + ent.height * 0.5);
    const dist = Math.hypot(dx, dy);
    if (dist <= 220) {
      applyKnockback(target, (dx >= 0 ? 1 : -1) * 320, -180, 320, false);
    }
  }

  if (meta.effectKey === 'iron_aegis') {
    ent.hp = Math.min(ent.maxHp, ent.hp + Math.round(ent.maxHp * 0.18));
    ent.flags.flipped = false;
    ent.flags.stunnedTimerMs = 0;
    ent.knoxShockwaveTimerMs = 1200;
  } else if (meta.effectKey === 'cryo_nova') {
    const freezeRadius = 310;
    ent.hp = Math.min(ent.maxHp, ent.hp + Math.round(ent.maxHp * 0.18));
    ctx.events.emitVfx('cryo_burst', ent.x, ent.y + ent.height * 0.5, {
      radius: freezeRadius,
      color: '#6be7ff',
      secondaryColor: '#e8fbff',
      intensity: 1.4,
      durationMs: 420,
    });
    ctx.events.emitAudio('cryo_hit', { volume: 0.85, pitch: 0.9 });
    for (const target of ctx.entities) {
      if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
      if (Math.hypot(target.x - ent.x, target.y - ent.y) <= freezeRadius) {
        if (target.flags.shielding) {
          drainShieldTimer(ctx, target, 650, 'CRYO!');
        }
        target.cryoSlowTimerMs = Math.max(target.cryoSlowTimerMs, 4200);
        target.flags.chilled = true;
        applyDamageToEntity(ctx, target, 42, ent, { armorBypass: 0.35, stunMs: 480, textLabel: '冰封 42' });
      }
    }
    if (ctx.boss && ctx.boss.alive && isHostileTeam(ent.team, 'boss')) {
      if (Math.hypot(ctx.boss.x - ent.x, ctx.boss.y - ent.y) <= freezeRadius + 80) {
        ctx.boss.cryoSlowTimerMs = Math.max(ctx.boss.cryoSlowTimerMs ?? 0, 3600);
        applyDamageToBoss(ctx, ctx.boss, 65, ent, ctx.boss.x, ctx.boss.y + ctx.boss.height * 0.5, 0.35);
      }
    }
  } else if (meta.effectKey === 'phantom_blade') {
    ent.meleeCooldownMs = 0;
    ent.dashCooldownMs = 0;
  } else if (meta.effectKey === 'orbital_barrage' && ctx.mode !== 'pvp') {
    ent.hp = Math.min(ent.maxHp, ent.hp + Math.round(ent.maxHp * 0.1));
  }

  ctx.onOverdriveUsed?.(ent);
  return true;
}

export function stepCryoAndOverdrive(
  ctx: CombatContext,
  ent: RuntimeEntity,
  dtMs: number,
): void {
  if (ent.cryoSlowTimerMs > 0) {
    ent.cryoSlowTimerMs = isMagIceImmune(ent) ? 0 : Math.max(0, ent.cryoSlowTimerMs - dtMs);
  }
  ent.flags.chilled = ent.cryoSlowTimerMs > 0;

  if (ent.overdriveChargeLockMs > 0) {
    ent.overdriveChargeLockMs = Math.max(0, ent.overdriveChargeLockMs - dtMs);
  }
  if (ent.titanReactionCooldownMs > 0) {
    ent.titanReactionCooldownMs = Math.max(0, ent.titanReactionCooldownMs - dtMs);
  }
  if (ent.titanShieldMs > 0) {
    ent.titanShieldMs = Math.max(0, ent.titanShieldMs - dtMs);
  }
  if (ent.omniSlamCooldownMs > 0) {
    ent.omniSlamCooldownMs = Math.max(0, ent.omniSlamCooldownMs - dtMs);
  }

  // Chassis mag_track Lv.6: moving builds overdrive charge & zaps very close hostiles.
  if (
    ent.alive &&
    ent.blueprint.chassisId === 'chassis_mag_track' &&
    hasPartMilestone(ent.blueprint, 'chassis', 2) &&
    Math.abs(ent.vx) > 150
  ) {
    ent.magFluxAccumMs += dtMs;
    if (ent.magFluxAccumMs >= 650) {
      ent.magFluxAccumMs -= 650;
      addOverdriveGauge(ctx, ent, 3.2);
      for (const target of ctx.entities) {
        if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
        if (Math.hypot(target.x - ent.x, target.y - ent.y) <= ent.width * 0.95 + 24) {
          applyDamageToEntity(ctx, target, 7, ent, { armorBypass: 0.3, textLabel: '磁电 7' });
        }
      }
    }
  }

  if (ent.overdriveActiveMs > 0) {
    ent.overdriveActiveMs = Math.max(0, ent.overdriveActiveMs - dtMs);
    ent.flags.overdriving = ent.overdriveActiveMs > 0;
    const meta = getPilotOverdrive(ent.blueprint.pilotId);
    if (meta.effectKey === 'rapid_barrage') {
      ent.ammo = ent.maxAmmo;
      ent.weaponHeat = Math.min(ent.weaponHeat, 0.25);
    } else if (meta.effectKey === 'iron_aegis') {
      ent.overdriveOrbitalTimerMs -= dtMs;
      if (ent.overdriveOrbitalTimerMs <= 0 && ent.alive && ent.hp < ent.maxHp) {
        ent.overdriveOrbitalTimerMs = 500;
        const heal = Math.max(2, Math.round(ent.maxHp * 0.025));
        ent.hp = Math.min(ent.maxHp, ent.hp + heal);
        ctx.events.emitVfx('hit_text', ent.x, ent.y - 18, { text: `+${heal}`, color: '#6ef58f', intensity: 0.72 });
      }
      ent.knoxShockwaveTimerMs -= dtMs;
      if (ent.knoxShockwaveTimerMs <= 0 && ent.alive) {
        ent.knoxShockwaveTimerMs = 1200;
        const waveRadius = 155;
        const knoxWaveDmg = ctx.mode === 'pvp' ? 28 : 34;
        ctx.events.emitVfx('shockwave', ent.x, ent.y + ent.height * 0.5, {
          radius: waveRadius,
          color: '#ffb84d',
          intensity: 1.15,
          durationMs: 280,
        });
        ctx.events.emitAudio('explosion_sm', { volume: 0.58, pitch: 0.85 });
        for (const target of ctx.entities) {
          if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
          const dx = target.x - ent.x;
          const dy = target.y + target.height * 0.5 - (ent.y + ent.height * 0.5);
          if (Math.hypot(dx, dy) <= waveRadius + target.width * 0.35) {
            applyDamageToEntity(ctx, target, knoxWaveDmg, ent, {
              armorBypass: 0.25,
              knockX: (dx >= 0 ? 1 : -1) * 260,
              knockY: -150,
              stunMs: 180,
              textLabel: `震波 ${knoxWaveDmg}`,
            });
          }
        }
        if (ctx.boss && ctx.boss.alive && isHostileTeam(ent.team, 'boss')) {
          const bDist = Math.hypot(ctx.boss.x - ent.x, ctx.boss.y + ctx.boss.height * 0.5 - (ent.y + ent.height * 0.5));
          if (bDist <= waveRadius + ctx.boss.width * 0.45) {
            applyDamageToBoss(ctx, ctx.boss, 20, ent, ctx.boss.x, ctx.boss.y + ctx.boss.height * 0.5, 0.25);
          }
        }
      }
    } else if (meta.effectKey === 'orbital_barrage' && ent.alive) {
      ent.overdriveOrbitalTimerMs -= dtMs;
      if (ent.overdriveOrbitalTimerMs <= 0) {
        ent.overdriveOrbitalTimerMs = 960;
        const hostiles = ctx.entities.filter((e) => e.alive && isHostileTeam(ent.team, e.team));
        let tx = ent.x + ent.facing * 260;
        let ty = ctx.bounds.groundY;
        if (hostiles.length > 0) {
          const picked = hostiles[Math.floor(ctx.rng() * hostiles.length) % hostiles.length]!;
          tx = picked.x;
          ty = picked.y + picked.height;
        } else if (ctx.boss && ctx.boss.alive && isHostileTeam(ent.team, 'boss')) {
          tx = ctx.boss.x;
          ty = ctx.boss.y + ctx.boss.height;
        }
        spawnOrbitalStrike(ctx, ent, ent.team, tx, ty, 58, 92);
      }
    }
  } else {
    ent.flags.overdriving = false;
  }

  // Epic chip: Orbital support beacon every 6s.
  if (ent.alive && ent.isPlayer && countChipStacks(ent, 'chip_orbital_support') > 0) {
    ent.orbitalBeaconTimerMs -= dtMs;
    if (ent.orbitalBeaconTimerMs <= 0) {
      ent.orbitalBeaconTimerMs = 6000;
      let targetX: number | null = null;
      let targetY = ctx.bounds.groundY;
      let bestDist = Infinity;
      for (const foe of ctx.entities) {
        if (!foe.alive || !isHostileTeam(ent.team, foe.team)) continue;
        const d = Math.hypot(foe.x - ent.x, foe.y - ent.y);
        if (d < bestDist) {
          bestDist = d;
          targetX = foe.x;
          targetY = foe.y + foe.height;
        }
      }
      if (targetX === null && ctx.boss && ctx.boss.alive && isHostileTeam(ent.team, 'boss')) {
        targetX = ctx.boss.x;
        targetY = ctx.boss.y + ctx.boss.height;
      }
      if (targetX !== null) {
        spawnOrbitalStrike(ctx, ent, ent.team, targetX, targetY, 65, 86);
      }
    }
  }

  // Daily mutator: periodic cryo storm chill pulse (skip first second of match).
  if (
    hasMutator(ctx, 'cryo_storm') &&
    ctx.stats.durationSec >= 1 &&
    ent.alive &&
    ent.isPlayer &&
    !isMagIceImmune(ent)
  ) {
    // Light visual frost pulse every ~8 seconds based on world tick.
    const cycle = (ctx.stats.durationSec * 1000) % 8000;
    if (cycle < dtMs * 1.5 && ent.cryoSlowTimerMs <= 0) {
      ent.cryoSlowTimerMs = 1800;
      ent.flags.chilled = true;
      ctx.events.emitVfx('cryo_burst', ent.x, ent.y + ent.height * 0.4, {
        radius: 56,
        color: '#6be7ff',
        intensity: 0.7,
        durationMs: 260,
      });
    }
  }
}

export function stepDeployables(ctx: CombatContext, dtMs: number): void {
  const list = ctx.deployables;
  if (!list || list.length === 0) return;
  const dtSec = dtMs / 1000;

  for (let i = list.length - 1; i >= 0; i--) {
    const d = list[i]!;
    if (!d.alive) {
      list.splice(i, 1);
      continue;
    }

    d.ageMs += dtMs;
    d.lifeRatio = d.maxLifeMs > 0 ? clamp(1 - d.ageMs / d.maxLifeMs, 0, 1) : 0;
    d.muzzleFlash = Math.max(0, d.muzzleFlash - dtSec * 8);
    d.hitFlash = Math.max(0, d.hitFlash - dtSec * 6);

    // Party Drone: smoothly hovers near owner and fires colorful plasma shots.
    if (d.kind === 'party_drone') {
      const owner = ctx.entities.find((e) => e.id === d.ownerId && e.alive) ?? null;
      if (!owner || d.ageMs >= d.maxLifeMs || d.hp <= 0) {
        d.alive = false;
        list.splice(i, 1);
        continue;
      }
      const targetX = owner.x - owner.facing * 28;
      const targetY = owner.y - 38 + Math.sin(d.ageMs * 0.005) * 6;
      const smooth = clamp(dtSec * 8.5, 0, 1);
      d.x = lerp(d.x, targetX, smooth);
      d.y = lerp(d.y, targetY, smooth);
      d.fireCooldownMs = Math.max(0, d.fireCooldownMs - dtMs);

      let droneTarget: { x: number; y: number; dist: number } | null = null;
      for (const foe of ctx.entities) {
        if (!foe.alive || !isHostileTeam(d.team, foe.team)) continue;
        const tx = foe.x;
        const ty = foe.y + foe.height * 0.45;
        const dist = Math.hypot(tx - d.x, ty - (d.y + d.height * 0.5));
        if (dist <= d.range && (!droneTarget || dist < droneTarget.dist)) {
          droneTarget = { x: tx, y: ty, dist };
        }
      }
      if (droneTarget) {
        d.aimAngle = Math.atan2(droneTarget.y - (d.y + d.height * 0.5), droneTarget.x - d.x);
        if (d.fireCooldownMs <= 0) {
          d.fireCooldownMs = 620;
          d.muzzleFlash = 1;
          const colors = ['#58e0f7', '#ff4eb8', '#ffe066', '#9ef048'] as const;
          const shotColor = colors[Math.floor(d.ageMs / 620) % colors.length]!;
          const mx = d.x + Math.cos(d.aimAngle) * 16;
          const my = d.y + d.height * 0.5 + Math.sin(d.aimAngle) * 16;
          ctx.projectiles.push({
            id: ctx.nextProjectileId(),
            ownerId: d.ownerId,
            sourceRefId: d.id,
            team: d.team,
            ownerTeam: d.team,
            kind: 'plasma',
            x: mx,
            y: my,
            prevX: mx,
            prevY: my,
            vx: Math.cos(d.aimAngle) * 760,
            vy: Math.sin(d.aimAngle) * 760,
            radius: 5,
            angle: d.aimAngle,
            damage: d.damage,
            blastRadius: 0,
            color: shotColor,
            ageMs: 0,
            maxLifeMs: 1100,
            piercing: false,
            gravityScale: 0,
            trail: [{ x: mx, y: my }],
            hitIds: new Set<string>(),
            armorBypass: 0.15,
            knockback: 55,
            pullForce: 0,
          });
          ctx.events.emitAudio('fire_plasma', { volume: 0.28, pitch: 1.38 });
        }
      }
      continue;
    }

    // Carry grounded deployables (especially banana_trap) on moving platforms/conveyors.
    if (d.grounded && d.standingPlatformIdx !== undefined && d.standingPlatformIdx >= 0) {
      const plat = ctx.platforms[d.standingPlatformIdx];
      if (plat && !plat.broken) {
        const carryX = ((plat.vx ?? 0) + (plat.conveyorSpeed ?? 0)) * dtSec;
        d.x = clamp(
          d.x + carryX,
          ctx.bounds.wallInset + d.width * 0.5,
          ctx.bounds.worldWidth - ctx.bounds.wallInset - d.width * 0.5,
        );
        if (d.x >= plat.x && d.x <= plat.x + plat.width) {
          d.y = getPlatformSurfaceY(plat, d.x) - d.height;
          d.vy = 0;
        } else {
          d.grounded = false;
          d.standingPlatformIdx = -1;
        }
      } else {
        d.grounded = false;
        d.standingPlatformIdx = -1;
      }
    }

    // Simple vertical gravity settle onto platform or ground.
    if (!d.grounded) {
      const prevBottom = d.y + d.height;
      d.vy = Math.min(800, d.vy + GRAVITY * dtSec);
      d.y += d.vy * dtSec;
      const newBottom = d.y + d.height;
      for (let pi = 0; pi < ctx.platforms.length; pi++) {
        const plat = ctx.platforms[pi]!;
        if (plat.broken) continue;
        if (d.x < plat.x || d.x > plat.x + plat.width) continue;
        const surfY = getPlatformSurfaceY(plat, d.x);
        if (prevBottom <= surfY + 10 && newBottom >= surfY) {
          d.y = surfY - d.height;
          d.vy = 0;
          d.grounded = true;
          d.standingPlatformIdx = pi;
          break;
        }
      }
      if (!d.grounded && d.y + d.height >= ctx.bounds.groundY) {
        d.y = ctx.bounds.groundY - d.height;
        d.vy = 0;
        d.grounded = true;
        d.standingPlatformIdx = -1;
      }
    }

    // Expire or destroyed -> Lv.6 self-destruct blast!
    if (d.ageMs >= d.maxLifeMs || d.hp <= 0) {
      d.alive = false;
      if (d.kind === 'turret') {
        detonateDeployableIfTier2(ctx, d);
      } else {
        ctx.events.emitVfx('smoke', d.x, d.y + d.height * 0.5, { radius: 20, intensity: 0.6 });
      }
      list.splice(i, 1);
      continue;
    }

    // Banana Trap: trip grounded hostile vehicles.
    if (d.kind === 'banana_trap') {
      const trapRect = getCenteredRect(d.x, d.y, d.width + 6, d.height + 6);
      let triggered = false;
      for (const foe of ctx.entities) {
        if (!foe.alive || !isHostileTeam(d.team, foe.team)) continue;
        if (!foe.flags.grounded && foe.y + foe.height < d.y - 6) continue;
        const fw = foe.width * foe.sizeScale;
        const fh = foe.height * foe.sizeScale;
        const fRect = getCenteredRect(foe.x, foe.y + foe.height - fh, fw, fh);
        if (
          trapRect.left < fRect.right &&
          trapRect.right > fRect.left &&
          trapRect.top < fRect.bottom &&
          trapRect.bottom > fRect.top
        ) {
          const owner = ctx.entities.find((e) => e.id === d.ownerId) ?? null;
          const dir = foe.vx >= 0 ? 1 : -1;
          ctx.events.emitAudio('party_slip', { volume: 0.85 });
          ctx.events.emitVfx('hit_text', foe.x, foe.y - 24, {
            text: '香蕉打滑!',
            color: '#ffe066',
            intensity: 1.35,
          });
          ctx.events.emitVfx('smoke', d.x, d.y + d.height * 0.5, { radius: 24, color: '#ffe066', intensity: 0.8 });
          applyDamageToEntity(ctx, foe, d.damage, owner, {
            armorBypass: 0.2,
            knockX: dir * 240,
            knockY: -220,
            stunMs: 380,
            flip: true,
          });
          triggered = true;
          break;
        }
      }
      if (triggered) {
        d.alive = false;
        list.splice(i, 1);
      }
      continue;
    }

    // Find closest hostile entity or Boss within range.
    let bestTarget: { x: number; y: number; dist: number } | null = null;
    for (const foe of ctx.entities) {
      if (!foe.alive || !isHostileTeam(d.team, foe.team)) continue;
      const tx = foe.x;
      const ty = foe.y + foe.height * 0.45;
      const dist = Math.hypot(tx - d.x, ty - (d.y + 12));
      if (dist <= d.range && (!bestTarget || dist < bestTarget.dist)) {
        bestTarget = { x: tx, y: ty, dist };
      }
    }
    if (!bestTarget && ctx.boss && ctx.boss.alive && isHostileTeam(d.team, 'boss')) {
      const tx = ctx.boss.x;
      const ty = ctx.boss.y + ctx.boss.height * 0.45;
      const dist = Math.hypot(tx - d.x, ty - (d.y + 12));
      if (dist <= d.range + ctx.boss.width * 0.45) {
        bestTarget = { x: tx, y: ty, dist };
      }
    }

    d.fireCooldownMs = Math.max(0, d.fireCooldownMs - dtMs);
    d.missileCooldownMs = Math.max(0, d.missileCooldownMs - dtMs);

    if (bestTarget) {
      const originX = d.x;
      const originY = d.y + 12;
      d.aimAngle = Math.atan2(bestTarget.y - originY, bestTarget.x - originX);

      if (d.fireCooldownMs <= 0) {
        const isTwin = d.levelTier >= 1;
        d.fireCooldownMs = isTwin ? 480 : 560;
        d.muzzleFlash = 1;
        const shotCount = isTwin ? 2 : 1;
        for (let b = 0; b < shotCount; b++) {
          const offsetPerp = isTwin ? (b === 0 ? -4 : 4) : 0;
          const mx = originX + Math.cos(d.aimAngle) * 18 - Math.sin(d.aimAngle) * offsetPerp;
          const my = originY + Math.sin(d.aimAngle) * 18 + Math.cos(d.aimAngle) * offsetPerp;
          const speed = isTwin ? 920 : 800;
          ctx.projectiles.push({
            id: ctx.nextProjectileId(),
            ownerId: d.ownerId,
            sourceRefId: d.id,
            sourceTurretId: d.id,
            team: d.team,
            ownerTeam: d.team,
            kind: 'turret_bullet',
            x: mx,
            y: my,
            prevX: mx,
            prevY: my,
            vx: Math.cos(d.aimAngle) * speed,
            vy: Math.sin(d.aimAngle) * speed,
            radius: isTwin ? 4.5 : 4,
            angle: d.aimAngle,
            damage: d.damage * (isTwin ? 0.58 : 0.72),
            blastRadius: 0,
            color: isTwin ? '#7efaff' : '#ffe066',
            ageMs: 0,
            maxLifeMs: 950,
            piercing: isTwin,
            gravityScale: 0,
            trail: [{ x: mx, y: my }],
            hitIds: new Set<string>(),
            armorBypass: isTwin ? 0.18 : 0.08,
            knockback: 45,
            pullForce: 0,
          });
        }
        ctx.events.emitAudio('fire_mg', { volume: 0.25, pitch: 1.4 });
      }

      if (d.levelTier >= 2 && d.missileCooldownMs <= 0) {
        d.missileCooldownMs = 2900;
        const mx = originX;
        const my = originY - 6;
        const launchAngle = d.aimAngle - 0.35 * (bestTarget.x >= d.x ? 1 : -1);
        ctx.projectiles.push({
          id: ctx.nextProjectileId(),
          ownerId: d.ownerId,
          sourceRefId: d.id,
          sourceTurretId: d.id,
          team: d.team,
          ownerTeam: d.team,
          kind: 'missile',
          x: mx,
          y: my,
          prevX: mx,
          prevY: my,
          vx: Math.cos(launchAngle) * 520,
          vy: Math.sin(launchAngle) * 520,
          radius: 6,
          angle: launchAngle,
          damage: d.damage * 1.35,
          blastRadius: 56,
          color: '#ff9d2e',
          ageMs: 0,
          maxLifeMs: 2200,
          piercing: false,
          gravityScale: 0.04,
          homingStrength: 4.5,
          trail: [{ x: mx, y: my }],
          hitIds: new Set<string>(),
          armorBypass: 0.35,
          knockback: 120,
          pullForce: 0,
        });
        ctx.events.emitAudio('fire_missile', { volume: 0.42, pitch: 1.25 });
      }
    }
  }
}

function detonateDeployableIfTier2(ctx: CombatContext, d: RuntimeDeployable): void {
  if (d.detonated || d.levelTier < 2) return;
  d.detonated = true;
  const owner = ctx.entities.find((e) => e.id === d.ownerId) ?? null;
  const radius = 128;
  const dmg = 48;
  ctx.events.emitVfx('explosion', d.x, d.y + d.height * 0.5, {
    radius,
    color: '#66f0ff',
    secondaryColor: '#ffe066',
    intensity: 1.35,
  });
  ctx.events.emitVfx('emp_ring', d.x, d.y + d.height * 0.5, {
    radius,
    color: '#66f0ff',
    intensity: 1.15,
    durationMs: 280,
  });
  ctx.events.emitAudio('explosion_lg', { volume: 0.72, pitch: 1.15 });
  ctx.requestCameraShake(8);

  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(d.team, target.team)) continue;
    if (Math.hypot(target.x - d.x, target.y + target.height * 0.5 - (d.y + d.height * 0.5)) <= radius) {
      if (target.flags.shielding) {
        drainShieldTimer(ctx, target, 850, 'BOOM!');
      }
      applyDamageToEntity(ctx, target, dmg, owner, {
        armorBypass: 0.35,
        knockX: (target.x >= d.x ? 1 : -1) * 220,
        knockY: -180,
        stunMs: 280,
      });
    }
  }
  if (ctx.boss && ctx.boss.alive && isHostileTeam(d.team, 'boss')) {
    const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
    if (circleIntersectsRect(d.x, d.y + d.height * 0.5, radius, bRect)) {
      applyDamageToBoss(ctx, ctx.boss, dmg, owner, d.x, d.y + d.height * 0.5, 0.35);
    }
  }
}

export function getEffectiveAmmoRegenMs(
  ent: RuntimeEntity,
  mode: GameMode,
  partyMode = false,
): number {
  const mult =
    mode === 'pvp'
      ? partyMode
        ? PVP_PARTY_RULES.ammoRegenMultiplier
        : PVP_RULES.ammoRegenMultiplier
      : PVE_RULES.ammoRegenMultiplier;
  return Math.max(120, Math.round(ent.stats.ammoRegenMs * mult));
}

function getAmmoRefillStep(ent: RuntimeEntity): number {
  return ent.blueprint.primaryId === 'primary_twin_mg' ? 2 : 1;
}

function getWeaponHeatGain(id: PrimaryWeaponId): number {
  switch (id) {
    case 'primary_twin_mg':
      return 0.085;
    case 'primary_plasma':
      return 0.16;
    case 'primary_shotgun':
      return 0.22;
    case 'primary_howitzer':
      return 0.24;
    case 'primary_missile':
      return 0.25;
    case 'primary_mortar':
      return 0.28;
    case 'primary_railgun':
      return 0.42;
  }
}

function resolveSecondaryAimAngle(
  ent: RuntimeEntity,
  input: InputState,
  allowOblique: boolean,
): { angle: number; facing: 1 | -1 } {
  const raw = Number.isFinite(input.aimAngle) ? input.aimAngle : ent.facing === 1 ? 0 : Math.PI;
  const cos = Math.cos(raw);
  const sin = Math.sin(raw);
  const facing: 1 | -1 = Math.abs(cos) > 0.08 ? (cos >= 0 ? 1 : -1) : ent.facing;
  if (!allowOblique) {
    return { angle: facing === 1 ? 0 : Math.PI, facing };
  }
  const relElev = clamp(Math.atan2(sin, Math.abs(cos)), -MAX_OBLIQUE_AIM_RAD, MAX_OBLIQUE_AIM_RAD);
  const angle = facing === 1 ? relElev : Math.PI - relElev;
  return { angle, facing };
}

function drainShieldTimer(
  ctx: CombatContext,
  target: RuntimeEntity,
  drainMs: number,
  reasonLabel?: string,
): boolean {
  if (!target.flags.shielding || drainMs <= 0) return false;
  target.shieldActiveTimerMs -= drainMs;
  target.flags.shieldTimerMs = Math.max(0, target.shieldActiveTimerMs);
  if (target.shieldActiveTimerMs <= 0) {
    target.shieldActiveTimerMs = 0;
    target.flags.shieldTimerMs = 0;
    target.flags.shielding = false;
    target.shieldElapsedMs = 0;
    ctx.events.emitVfx('shield_break', target.x, target.y + target.height * 0.5, {
      radius: 68,
      color: '#6be7ff',
      intensity: 1.3,
    });
    ctx.events.emitVfx('shockwave', target.x, target.y + target.height * 0.5, {
      radius: 120,
      color: '#ffe066',
      intensity: 1.15,
      durationMs: 260,
    });
    ctx.events.emitVfx('hit_text', target.x, target.y - 20, {
      text: reasonLabel ?? 'BREAK!',
      color: '#ffe066',
      intensity: 1.35,
    });
    ctx.events.emitAudio('shield_break', { volume: 0.85, pitch: 0.92 });
    ctx.requestCameraShake(8);
    ctx.requestHitstop?.(55);
    return true;
  }
  return false;
}

function getPrimaryFireAudio(id: PrimaryWeaponId): AudioEventType {
  switch (id) {
    case 'primary_howitzer':
      return 'fire_shell';
    case 'primary_twin_mg':
      return 'fire_mg';
    case 'primary_railgun':
      return 'fire_rail';
    case 'primary_mortar':
      return 'fire_mortar';
    case 'primary_plasma':
      return 'fire_plasma';
    case 'primary_shotgun':
      return 'fire_shotgun';
    case 'primary_missile':
      return 'fire_missile';
  }
}

export interface DamageResult {
  dealt: number;
  blocked: boolean;
  killed: boolean;
}

export function applyDamageToEntity(
  ctx: CombatContext,
  target: RuntimeEntity,
  rawDamage: number,
  source: RuntimeEntity | null,
  options?: {
    armorBypass?: number;
    knockX?: number;
    knockY?: number;
    stunMs?: number;
    flip?: boolean;
    ignoreInvuln?: boolean;
    crit?: boolean;
    textLabel?: string;
    sourceTeam?: TeamSide;
    isBurn?: boolean;
    isThorns?: boolean;
    volleyId?: number;
    pelletScale?: number;
  },
): DamageResult {
  if (!target.alive) {
    return { dealt: 0, blocked: false, killed: false };
  }
  if (!options?.ignoreInvuln && target.flags.invulnTimerMs > 0) {
    return { dealt: 0, blocked: false, killed: false };
  }

  // Shield absorbs 100% of damage while active (unless explicitly bypassing, which we don't for burn).
  if (target.flags.shielding) {
    ctx.events.emitVfx('shield_hit', target.x, target.y + target.height * 0.45, {
      radius: 42,
      color: '#6be7ff',
      intensity: 0.8,
    });
    ctx.events.emitAudio('shield_hit', { volume: 0.65 });
    if (!options?.isBurn) {
      ctx.events.emitVfx('hit_text', target.x, target.y - 10, {
        text: 'BLOCK',
        color: '#7be3f6',
        intensity: 0.8,
      });
    }
    if (options?.knockX) {
      applyKnockback(target, options.knockX * 0.2, 0, 0, false);
    }
    return { dealt: 0, blocked: true, killed: false };
  }

  // Party bubble auto-shield absorbs 100% of one hit without consuming manual shieldCharges.
  if (target.partyBubbleTimerMs > 0 && !options?.isBurn) {
    target.partyBubbleTimerMs = 0;
    ctx.events.emitVfx('shield_break', target.x, target.y + target.height * 0.45, {
      radius: 96,
      color: '#7efaff',
      intensity: 1.35,
    });
    ctx.events.emitVfx('shockwave', target.x, target.y + target.height * 0.5, {
      radius: 145,
      color: '#7efaff',
      intensity: 1.1,
      durationMs: 280,
    });
    ctx.events.emitVfx('hit_text', target.x, target.y - 18, {
      text: '彩泡破!',
      color: '#7efaff',
      intensity: 1.25,
    });
    ctx.events.emitAudio('shield_break', { volume: 0.78, pitch: 1.25 });
    for (const near of ctx.entities) {
      if (!near.alive || !isHostileTeam(target.team, near.team)) continue;
      const dx = near.x - target.x;
      const dy = near.y + near.height * 0.5 - (target.y + target.height * 0.5);
      if (Math.hypot(dx, dy) <= 155) {
        applyKnockback(near, (dx >= 0 ? 1 : -1) * 320, -180, 180, false);
      }
    }
    return { dealt: 0, blocked: true, killed: false };
  }

  // Shield bruiser periodic frontal armor guard (flank or armor-bypass to crack).
  let guardFactor = 1;
  let guarded = false;
  if (
    !options?.isBurn &&
    target.archetype === 'shield_bruiser' &&
    target.enemyMeta &&
    target.enemyMeta.guardTimerMs > 0 &&
    !target.flags.flipped &&
    target.flags.stunnedTimerMs <= 0
  ) {
    const incomingFromFront = source
      ? Math.sign(source.x - target.x) === target.facing || source.x === target.x
      : options?.knockX
        ? Math.sign(options.knockX) === -target.facing
        : false;
    if (incomingFromFront) {
      const bypass = clamp(options?.armorBypass ?? 0, 0, 0.9);
      guardFactor = bypass >= 0.4 ? 0.6 : 0.25;
      guarded = true;
      ctx.events.emitVfx('shield_hit', target.x + target.facing * 28, target.y + target.height * 0.45, {
        radius: 28,
        color: '#95b2c2',
        intensity: 0.75,
      });
      ctx.events.emitAudio('shield_hit', { volume: 0.52, pitch: 0.85 });
    }
  }

  const heavyTier = getSynergyTier(target, 'heavy');
  const effectiveArmor =
    (target.armor + (heavyTier >= 1 ? 5 : 0) + (hasMutator(ctx, 'cryo_storm') ? 8 : 0)) *
    (1 - clamp(options?.armorBypass ?? 0, 0, 0.9));
  let damage = rawDamage * getDamageMitigationFactor(effectiveArmor) * guardFactor;
  if (heavyTier >= 2) damage *= 0.9;
  else if (heavyTier === 1) damage *= 0.94;

  // Drill Lv.3: damage reduction while dashing (PVE 60%, PVP 32%).
  if (
    target.flags.dashing &&
    target.blueprint.secondaryId === 'secondary_drill' &&
    hasPartMilestone(target.blueprint, 'secondary', 1)
  ) {
    damage *= ctx.mode === 'pvp' ? 0.68 : 0.4;
  }
  // Chainsaw active forward-push mitigation: 30% damage reduction while sawing.
  if (
    target.flags.meleeActive &&
    target.blueprint.secondaryId === 'secondary_chainsaw'
  ) {
    damage *= 0.7;
  }
  // Hover Jet Lv.3: 6% damage reduction while airborne.
  if (
    !target.flags.grounded &&
    target.blueprint.chassisId === 'chassis_hover_jet' &&
    hasPartMilestone(target.blueprint, 'chassis', 1)
  ) {
    damage *= 0.94;
  }
  // Saw Wheel Lv.3: 6% damage reduction while moving (>=100px/s).
  if (
    Math.abs(target.vx) >= 100 &&
    target.blueprint.chassisId === 'chassis_saw_wheel' &&
    hasPartMilestone(target.blueprint, 'chassis', 1)
  ) {
    damage *= 0.94;
  }
  // Titan Lv.3 reaction shield: 16% dmg reduction while active after heavy hit.
  if (
    target.titanShieldMs > 0 &&
    target.blueprint.hullId === 'hull_titan' &&
    hasPartMilestone(target.blueprint, 'hull', 1)
  ) {
    damage *= 0.84;
  }
  // Titan Lv.6 fortress core: 20% dmg reduction when low HP (<=45%).
  if (
    target.blueprint.hullId === 'hull_titan' &&
    hasPartMilestone(target.blueprint, 'hull', 2) &&
    target.hp <= target.maxHp * 0.45
  ) {
    damage *= 0.8;
  }
  // Pilot overdrive damage reductions (Knox 65%, Rin 34%, Vance 25%, Nova 20%).
  if (target.overdriveActiveMs > 0) {
    const odKey = getPilotOverdrive(target.blueprint.pilotId).effectKey;
    if (odKey === 'iron_aegis') {
      damage *= 0.35;
    } else if (odKey === 'phantom_blade') {
      damage *= 0.66;
    } else if (odKey === 'cryo_nova') {
      damage *= 0.75;
    } else if (odKey === 'orbital_barrage') {
      damage *= ctx.mode === 'pvp' ? 0.8 : 0.72;
    }
  }

  // Giant party buff: 28% damage reduction & stun/flip immunity.
  if (target.giantTimerMs > 0) {
    damage *= 0.72;
  }

  let offenseMult = 1;
  if (source && source.flags.overchargeTimerMs > 0) {
    offenseMult *= OVERCHARGE_MULT;
  }
  if (!options?.isBurn && !options?.isThorns && source && source.shrunkTimerMs > 0) {
    offenseMult *= 0.75;
  }
  // Knox overdrive Iron Aegis: +28% PVP / +32% PVE primary/melee damage while active.
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    source.overdriveActiveMs > 0 &&
    getPilotOverdrive(source.blueprint.pilotId).effectKey === 'iron_aegis'
  ) {
    offenseMult *= ctx.mode === 'pvp' ? 1.28 : 1.32;
  }
  // Scout Lv.3 dodge counter: +8% damage for 1.4s after jump evade.
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    source.dodgeCounterTimerMs > 0
  ) {
    offenseMult *= 1.08;
  }
  // Dome Lv.3: tactical fire control boosts combo damage by 16%.
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    source.blueprint.hullId === 'hull_dome' &&
    hasPartMilestone(source.blueprint, 'hull', 1) &&
    source.comboCount >= (ctx.mode === 'pvp' ? 2 : 4)
  ) {
    offenseMult *= 1.16;
  }
  // Dome Lv.6: permanent +12% primary weapon damage.
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    options?.volleyId !== undefined &&
    source &&
    source.blueprint.hullId === 'hull_dome' &&
    hasPartMilestone(source.blueprint, 'hull', 2)
  ) {
    offenseMult *= 1.12;
  }
  // Saw Wheel Lv.3: +5% primary/melee damage while moving (>=100px/s).
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    Math.abs(source.vx) >= 100 &&
    source.blueprint.chassisId === 'chassis_saw_wheel' &&
    hasPartMilestone(source.blueprint, 'chassis', 1)
  ) {
    offenseMult *= 1.05;
  }
  // Viper Lv.3: first-strike / backstab +25% crit damage.
  let bonusCrit = Boolean(options?.crit);
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    source.blueprint.hullId === 'hull_viper' &&
    hasPartMilestone(source.blueprint, 'hull', 1) &&
    source.facing === target.facing
  ) {
    offenseMult *= 1.25;
    bonusCrit = true;
  }
  // Viper Lv.6: post-dash / PVP jump-reversal first strike (+18% PVP, +40% PVE).
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    source.viperFirstStrikeReady &&
    source.blueprint.hullId === 'hull_viper' &&
    hasPartMilestone(source.blueprint, 'hull', 2)
  ) {
    source.viperFirstStrikeReady = false;
    offenseMult *= ctx.mode === 'pvp' ? 1.18 : 1.4;
    bonusCrit = true;
  }
  // Scout Lv.6: permanent 8% crit chance (1.35x).
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    source.blueprint.hullId === 'hull_scout' &&
    hasPartMilestone(source.blueprint, 'hull', 2) &&
    ctx.rng() < 0.08
  ) {
    offenseMult *= 1.35;
    bonusCrit = true;
  }
  // Quad Leg Lv.6: airborne attack +14% damage.
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    !source.flags.grounded &&
    source.blueprint.chassisId === 'chassis_quad_leg' &&
    hasPartMilestone(source.blueprint, 'chassis', 2)
  ) {
    offenseMult *= 1.14;
  }
  // Aerial synergy tier 1: airborne +15% damage.
  if (source && !source.flags.grounded && getSynergyTier(source, 'aerial') >= 1) {
    offenseMult *= 1.15;
  }
  // Cryo vulnerable (+35% when Vance overdrive is active, else +15% baseline).
  if (target.cryoSlowTimerMs > 0) {
    const vanceCryoBoost =
      source &&
      source.overdriveActiveMs > 0 &&
      getPilotOverdrive(source.blueprint.pilotId).effectKey === 'cryo_nova';
    offenseMult *= vanceCryoBoost ? 1.35 : 1.15;
  }
  // Chip: Executioner AI (crit chance +22% / +35% dmg vs target <40% HP).
  if (!options?.isBurn && !options?.isThorns && source && countChipStacks(source, 'chip_crit_executioner') > 0) {
    if (target.hp < target.maxHp * 0.4) {
      offenseMult *= 1.35;
      bonusCrit = true;
    } else if (ctx.rng() < 0.22) {
      offenseMult *= 1.5;
      bonusCrit = true;
    }
  }
  // Vance overdrive Absolute Zero: +40% crit chance.
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    source &&
    source.overdriveActiveMs > 0 &&
    getPilotOverdrive(source.blueprint.pilotId).effectKey === 'cryo_nova' &&
    ctx.rng() < 0.4
  ) {
    offenseMult *= 1.45;
    bonusCrit = true;
  }
  damage *= softCapOffenseMult(offenseMult);

  // Daily mutator: glass cannon (+60% dmg dealt, independent mode modifier).
  if (hasMutator(ctx, 'glass_cannon')) {
    damage *= 1.6;
  }
  if (ctx.mode === 'pvp' && ctx.partyMode && !ctx.suddenDeath) {
    damage *= 0.72;
  }
  if (ctx.mode === 'pvp' && ctx.suddenDeath) {
    damage *= (ctx.partyMode ? PVP_PARTY_RULES : PVP_RULES).suddenDeathDamageMult;
  }

  const finalDamage = Math.max(1, Math.round(damage));
  const prevHp = target.hp;
  target.hp = Math.max(0, prevHp - finalDamage);
  target.hitFlash = 1;
  // Reset Bastion out-of-combat self-repair timer on non-burn hits.
  if (!options?.isThorns) {
    target.outOfCombatTimerMs = 0;
  }

  // Titan Lv.3: trigger damage-reduction shield after heavy hit (>=22 raw).
  if (
    !options?.isBurn &&
    !options?.isThorns &&
    target.alive &&
    target.hp > 0 &&
    rawDamage >= 22 &&
    target.blueprint.hullId === 'hull_titan' &&
    hasPartMilestone(target.blueprint, 'hull', 1) &&
    target.titanReactionCooldownMs <= 0
  ) {
    target.titanShieldMs = 1150;
    target.titanReactionCooldownMs = 9000;
    ctx.events.emitVfx('shield_hit', target.x, target.y + target.height * 0.45, {
      radius: 48,
      color: '#ffe066',
      intensity: 1,
    });
  }

  // Bastion Lv.3 / Titan Lv.6: thorns reflection (guarded by isThorns to prevent recursion).
  const hasTitanThorns =
    target.blueprint.hullId === 'hull_titan' &&
    hasPartMilestone(target.blueprint, 'hull', 2);
  const hasBastionThorns =
    target.blueprint.hullId === 'hull_bastion' &&
    hasPartMilestone(target.blueprint, 'hull', 1);
  if (
    !options?.isThorns &&
    !options?.isBurn &&
    target.alive &&
    target.hp > 0 &&
    source &&
    source.alive &&
    source.id !== target.id &&
    (hasTitanThorns || hasBastionThorns) &&
    Math.hypot(source.x - target.x, source.y - target.y) <= (hasTitanThorns ? 145 : 155)
  ) {
    const reflectPct = hasTitanThorns ? 0.1 : 0.18;
    const thornsDmg = Math.max(2, Math.round(rawDamage * reflectPct));
    applyDamageToEntity(ctx, source, thornsDmg, target, {
      armorBypass: 0.25,
      ignoreInvuln: false,
      isThorns: true,
      textLabel: `反震 ${thornsDmg}`,
    });
  }

  if (options?.knockX || options?.knockY || options?.stunMs || options?.flip) {
    const wasFlipped = target.flags.flipped;
    const shrunkKnockMult = target.shrunkTimerMs > 0 ? 1.35 : 1;
    const isGiant = target.giantTimerMs > 0;
    applyKnockback(
      target,
      (options.knockX ?? 0) * (guarded ? 0.35 : 1) * shrunkKnockMult,
      (options.knockY ?? 0) * (guarded ? 0.5 : 1) * shrunkKnockMult,
      isGiant ? 0 : guarded ? Math.round((options.stunMs ?? 0) * 0.4) : (options.stunMs ?? 0),
      isGiant ? false : guarded ? false : (options.flip ?? false),
    );
    if (
      !wasFlipped &&
      target.flags.flipped &&
      source &&
      isHostileTeam(source.team, target.team)
    ) {
      if (source.isPlayer) {
        ctx.stats.flippedOpponents += 1;
      } else if (source.team === 'p2') {
        ctx.stats.p2FlippedOpponents = (ctx.stats.p2FlippedOpponents ?? 0) + 1;
      }
    }
  }

  // Stats & combo bookkeeping (supports burn attribution via source / sourceTeam).
  const creditedTeam = source?.team ?? options?.sourceTeam;
  if (source) {
    source.damageDealt += finalDamage;
    if (
      !options?.isThorns &&
      source.alive &&
      source.overdriveActiveMs > 0 &&
      getPilotOverdrive(source.blueprint.pilotId).effectKey === 'phantom_blade' &&
      finalDamage > 0 &&
      source.hp < source.maxHp
    ) {
      source.hp = Math.min(
        source.maxHp,
        source.hp + Math.max(1, Math.round(finalDamage * (ctx.mode === 'pvp' ? 0.14 : 0.18))),
      );
    }
    if (source.isPlayer) {
      ctx.stats.damageDealt += finalDamage;
      source.comboTimerMs = COMBO_WINDOW_MS;
      const isDuplicateVolley =
        options?.volleyId !== undefined && source.lastComboVolleyId === options.volleyId;
      if (ctx.mode === 'pvp') {
        if (!isDuplicateVolley && source.comboGainCooldownMs <= 0) {
          if (options?.volleyId !== undefined) {
            source.lastComboVolleyId = options.volleyId;
          }
          source.comboCount += 1;
          source.comboGainCooldownMs = 500;
          ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
          updateComboRank(source, ctx.events);
        } else if (!isDuplicateVolley && options?.volleyId !== undefined) {
          source.lastComboVolleyId = options.volleyId;
        }
      } else if (isDuplicateVolley) {
        // Extra pellets in the same volley never increment comboCount directly.
        source.comboDmgAccum = Math.min(240, source.comboDmgAccum + finalDamage);
      } else {
        if (options?.volleyId !== undefined) {
          source.lastComboVolleyId = options.volleyId;
        }
        if (source.comboCount === 0) {
          source.comboCount = 1;
          source.comboDmgAccum = 0;
          ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
          updateComboRank(source, ctx.events);
        } else {
          source.comboDmgAccum += finalDamage;
          const stepCost =
            source.comboCount >= 60 ? 150 : source.comboCount >= 35 ? 100 : 60;
          if (source.comboDmgAccum >= stepCost) {
            const steps = Math.min(5, Math.floor(source.comboDmgAccum / stepCost));
            source.comboCount += steps;
            source.comboDmgAccum -= steps * stepCost;
            ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
            updateComboRank(source, ctx.events);
          }
        }
      }
      addOverdriveGauge(ctx, source, clamp(finalDamage * 0.13, 0.25, 8));
    }
  }
  if (target.isPlayer && finalDamage > 0) {
    addOverdriveGauge(ctx, target, clamp(finalDamage * 0.1, 1, 6));
  }
  if (creditedTeam === 'p2') {
    ctx.stats.p2DamageDealt = (ctx.stats.p2DamageDealt ?? 0) + finalDamage;
  }
  if (target.isPlayer) {
    ctx.stats.damageTaken += finalDamage;
  }

  const isCrit = Boolean(!guarded && (bonusCrit || finalDamage >= 45));
  // Siphon Core chip heals slightly on crits (250ms ICD to normalize multi-pellet weapons).
  if (
    isCrit &&
    source &&
    source.alive &&
    countChipStacks(source, 'chip_vamp_core') > 0 &&
    source.hp < source.maxHp &&
    source.critHealCooldownMs <= 0
  ) {
    source.critHealCooldownMs = 250;
    source.hp = Math.min(source.maxHp, source.hp + 4);
  }
  ctx.events.emitVfx('hit_text', target.x + (ctx.rng() - 0.5) * 18, target.y - 6, {
    text: options?.textLabel ?? (guarded ? `GUARD ${finalDamage}` : `${finalDamage}`),
    color: isCrit ? '#ffe066' : guarded ? '#a7c6d8' : target.isPlayer ? '#ff6448' : options?.isBurn ? '#ff8a34' : '#ffffff',
    intensity: isCrit ? 1.2 : guarded ? 0.75 : 0.85,
  });
  ctx.events.emitVfx('spark', target.x, target.y + target.height * 0.45, {
    radius: isCrit ? 22 : 14,
    intensity: isCrit ? 1 : 0.65,
  });
  if (!options?.isBurn) {
    ctx.events.emitAudio(isCrit ? 'hit_crit' : 'hit_armor', { volume: isCrit ? 0.72 : 0.48 });
  }
  if (isCrit && finalDamage >= 50) {
    ctx.requestHitstop?.(32);
  }

  if (target.hp <= 0) {
    // Last-Stand anti-one-shot protection (non-PVP, once per zone/wave/boss, before Phoenix Core).
    if (
      target.isPlayer &&
      ctx.mode !== 'pvp' &&
      target.lastStandAvailable &&
      prevHp > target.maxHp * 0.22
    ) {
      target.lastStandAvailable = false;
      target.hp = Math.max(1, Math.round(target.maxHp * 0.08));
      target.alive = true;
      target.flags.invulnTimerMs = Math.max(target.flags.invulnTimerMs, 650);
      target.flags.flipped = false;
      target.flags.stunnedTimerMs = 0;
      ctx.events.emitVfx('shockwave', target.x, target.y + target.height * 0.5, {
        radius: 180,
        color: '#ffd952',
        intensity: 1.35,
        durationMs: 360,
      });
      ctx.events.emitVfx('hit_text', target.x, target.y - 30, {
        text: '绝境求生!',
        color: '#ffd952',
        intensity: 1.4,
      });
      ctx.events.emitAudio('shield_break', { volume: 0.88, pitch: 0.9 });
      ctx.requestCameraShake(10);
      ctx.requestHitstop?.(48);
      for (const foe of ctx.entities) {
        if (!foe.alive || !isHostileTeam(target.team, foe.team)) continue;
        const dx = foe.x - target.x;
        const dy = foe.y + foe.height * 0.5 - (target.y + target.height * 0.5);
        if (Math.hypot(dx, dy) <= 180) {
          applyKnockback(foe, (dx >= 0 ? 1 : -1) * 320, -180, 260, false);
        }
      }
      return { dealt: finalDamage, blocked: false, killed: false };
    }

    // Phoenix Core epic chip: revive once at 50% HP with radial clear blast!
    if (target.reviveAvailable && target.isPlayer) {
      target.reviveAvailable = false;
      target.hp = Math.max(1, Math.round(target.maxHp * 0.5));
      target.alive = true;
      target.flags.invulnTimerMs = Math.max(target.flags.invulnTimerMs, 1800);
      target.flags.flipped = false;
      target.flags.stunnedTimerMs = 0;
      ctx.events.emitVfx('overdrive_burst', target.x, target.y + target.height * 0.5, {
        radius: 260,
        color: '#ff944d',
        secondaryColor: '#ffffff',
        intensity: 1.5,
        durationMs: 480,
      });
      ctx.events.emitVfx('hit_text', target.x, target.y - 34, {
        text: '不屈复苏!',
        color: '#ffd952',
        intensity: 1.5,
      });
      ctx.events.emitAudio('overdrive_activate', { volume: 0.95, pitch: 1.1 });
      ctx.requestCameraShake(14);
      ctx.requestHitstop?.(70);
      for (const foe of ctx.entities) {
        if (!foe.alive || !isHostileTeam(target.team, foe.team)) continue;
        if (Math.hypot(foe.x - target.x, foe.y - target.y) <= 260) {
          applyDamageToEntity(ctx, foe, 80, target, {
            armorBypass: 0.45,
            knockX: (foe.x >= target.x ? 1 : -1) * 340,
            knockY: -220,
            stunMs: 520,
          });
        }
      }
      return { dealt: finalDamage, blocked: false, killed: false };
    }

    target.alive = false;
    ctx.events.emitVfx('explosion', target.x, target.y + target.height * 0.5, {
      radius: 78,
      intensity: 1.2,
    });
    ctx.events.emitVfx('debris', target.x, target.y + target.height * 0.4, {
      radius: 54,
      intensity: 1,
    });
    ctx.events.emitAudio('explosion_lg', { volume: 0.85 });
    ctx.requestCameraShake(11);
    ctx.requestHitstop?.(ctx.mode === 'pvp' ? 60 : 48);
    if (ctx.mode === 'pvp') {
      ctx.requestSlowMo?.(0.25, 420);
    }

    // Elite affix: volatile explodes on death!
    if (target.eliteKind === 'volatile') {
      const ex = target.x;
      const ey = target.y + target.height * 0.5;
      ctx.events.emitVfx('explosion', ex, ey, {
        radius: 132,
        color: '#ff6424',
        secondaryColor: '#ffe066',
        intensity: 1.4,
      });
      ctx.events.emitVfx('shockwave', ex, ey, { radius: 136, color: '#ff7b29', durationMs: 300 });
      for (const near of ctx.entities) {
        if (!near.alive || near.id === target.id) continue;
        if (Math.hypot(near.x - ex, near.y + near.height * 0.5 - ey) <= 132) {
          applyDamageToEntity(ctx, near, 34, null, {
            armorBypass: 0.2,
            knockX: (near.x >= ex ? 1 : -1) * 220,
            knockY: -160,
          });
        }
      }
    }

    // Pyro synergy tier 2: killing a burning enemy detonates a scorch blast!
    if (source && target.flags.burningTimerMs > 0 && getSynergyTier(source, 'pyro') >= 2) {
      const bx = target.x;
      const by = target.y + target.height * 0.5;
      ctx.events.emitVfx('explosion', bx, by, { radius: 85, color: '#ff5f24', secondaryColor: '#ffe066', intensity: 1.15 });
      for (const near of ctx.entities) {
        if (!near.alive || !isHostileTeam(source.team, near.team)) continue;
        if (Math.hypot(near.x - bx, near.y + near.height * 0.5 - by) <= 95) {
          applyDamageToEntity(ctx, near, 42, source, { armorBypass: 0.25, knockY: -120 });
        }
      }
    }

    if (source && source.alive) {
      // Kill healing: Siphon Core chip & Vampiric Armor mutator.
      const vampPct =
        countChipStacks(source, 'chip_vamp_core') * 0.1 +
        (source.isPlayer && hasMutator(ctx, 'vampiric_armor') ? 0.18 : 0);
      if (vampPct > 0 && source.hp < source.maxHp) {
        const heal = Math.max(2, Math.round(source.maxHp * vampPct));
        source.hp = Math.min(source.maxHp, source.hp + heal);
        ctx.events.emitVfx('hit_text', source.x, source.y - 20, { text: `+${heal}`, color: '#6ef58f', intensity: 0.85 });
      }
      // Viper Lv.6: kill resets 50% dash & secondary cooldowns + speed burst.
      if (source.blueprint.hullId === 'hull_viper' && hasPartMilestone(source.blueprint, 'hull', 2)) {
        source.dashCooldownMs = Math.round(source.dashCooldownMs * 0.5);
        source.meleeCooldownMs = Math.round(source.meleeCooldownMs * 0.5);
        source.postMeleeBuffTimerMs = Math.max(source.postMeleeBuffTimerMs, 2200);
        source.viperFirstStrikeReady = true;
      }
      addOverdriveGauge(ctx, source, target.eliteKind ? 18 : 10);
    }

    if (source) {
      source.kills += 1;
      if (source.isPlayer && target.team === 'enemy') {
        source.comboTimerMs = COMBO_WINDOW_MS;
      }
      const comboBonus = source.isPlayer ? Math.min(200, source.comboCount * 15) : 0;
      source.score += (target.team === 'enemy' ? (target.eliteKind ? 280 : 150) : 500) + comboBonus;
      if (source.isPlayer) {
        ctx.stats.score = Math.round(source.score);
      }
    }
    if (target.team === 'enemy') {
      ctx.stats.enemiesDestroyed += 1;
      if (target.eliteKind) {
        ctx.stats.elitesKilled = (ctx.stats.elitesKilled ?? 0) + 1;
        ctx.onEliteKilled?.(target, source?.id ?? null);
      }
    }
    ctx.onEntityKilled?.(target, source?.id ?? null);
    return { dealt: finalDamage, blocked: false, killed: true };
  }

  return { dealt: finalDamage, blocked: false, killed: false };
}

export function applyDamageToBoss(
  ctx: CombatContext,
  boss: RuntimeBoss,
  rawDamage: number,
  source: RuntimeEntity | null,
  hitX: number,
  hitY: number,
  armorBypass = 0,
  isBurn = false,
  volleyId?: number,
): DamageResult {
  if (!boss.alive || boss.invulnTimerMs > 0) {
    return { dealt: 0, blocked: false, killed: false };
  }

  const distToWeak = Math.hypot(hitX - boss.weakPointX, hitY - boss.weakPointY);
  const hitWeakPoint = !isBurn && boss.weakPointExposed && distToWeak <= 58;
  const effectiveArmor = boss.armor * (1 - clamp(armorBypass, 0, 0.9));
  let damage = rawDamage * getDamageMitigationFactor(effectiveArmor);
  let offenseMult = 1;
  if (source && source.flags.overchargeTimerMs > 0) offenseMult *= OVERCHARGE_MULT;
  if (
    !isBurn &&
    source &&
    source.overdriveActiveMs > 0 &&
    getPilotOverdrive(source.blueprint.pilotId).effectKey === 'iron_aegis'
  ) {
    offenseMult *= 1.08;
  }
  if (!isBurn && source && source.dodgeCounterTimerMs > 0) {
    offenseMult *= 1.08;
  }
  if (
    !isBurn &&
    source &&
    source.blueprint.hullId === 'hull_dome' &&
    hasPartMilestone(source.blueprint, 'hull', 1) &&
    source.comboCount >= 4
  ) {
    offenseMult *= 1.06;
  }
  if (
    !isBurn &&
    volleyId !== undefined &&
    source &&
    source.blueprint.hullId === 'hull_dome' &&
    hasPartMilestone(source.blueprint, 'hull', 2)
  ) {
    offenseMult *= 1.12;
  }
  if (
    !isBurn &&
    source &&
    Math.abs(source.vx) >= 100 &&
    source.blueprint.chassisId === 'chassis_saw_wheel' &&
    hasPartMilestone(source.blueprint, 'chassis', 1)
  ) {
    offenseMult *= 1.05;
  }
  if (
    !isBurn &&
    source &&
    source.blueprint.hullId === 'hull_scout' &&
    hasPartMilestone(source.blueprint, 'hull', 2) &&
    ctx.rng() < 0.08
  ) {
    offenseMult *= 1.35;
  }
  if (
    !isBurn &&
    source &&
    !source.flags.grounded &&
    source.blueprint.chassisId === 'chassis_quad_leg' &&
    hasPartMilestone(source.blueprint, 'chassis', 2)
  ) {
    offenseMult *= 1.14;
  }
  if (source && getSynergyTier(source, 'siege') >= 2) {
    offenseMult *= 1.18;
  }
  if (boss.cryoSlowTimerMs && boss.cryoSlowTimerMs > 0) {
    const vanceCryoBoost =
      source &&
      source.overdriveActiveMs > 0 &&
      getPilotOverdrive(source.blueprint.pilotId).effectKey === 'cryo_nova';
    offenseMult *= vanceCryoBoost ? 1.35 : 1.15;
  }
  if (!isBurn && source && countChipStacks(source, 'chip_crit_executioner') > 0 && boss.hp < boss.maxHp * 0.4) {
    offenseMult *= 1.35;
  }
  damage *= softCapOffenseMult(offenseMult);
  // Independent Boss weak point & mode multipliers.
  if (hitWeakPoint) damage *= WEAK_POINT_MULT;
  if (hasMutator(ctx, 'glass_cannon')) {
    damage *= 1.6;
  }

  const finalDamage = Math.max(1, Math.round(damage));
  const prevHp = boss.hp;
  let nextHp = Math.max(0, prevHp - finalDamage);
  // Phase-lock gate prevents bursting straight past a Boss phase transition threshold.
  if (boss.phaseThresholds.length > 0) {
    for (const threshold of boss.phaseThresholds) {
      if (prevHp > threshold && nextHp < threshold) {
        nextHp = threshold;
        break;
      }
    }
  }
  boss.hp = nextHp;
  const actualDealt = Math.max(0, prevHp - nextHp);
  boss.hitFlash = 1;

  if (source) {
    source.damageDealt += actualDealt;
    if (
      source.alive &&
      source.overdriveActiveMs > 0 &&
      getPilotOverdrive(source.blueprint.pilotId).effectKey === 'phantom_blade' &&
      actualDealt > 0 &&
      source.hp < source.maxHp
    ) {
      source.hp = Math.min(source.maxHp, source.hp + Math.max(1, Math.round(actualDealt * 0.18)));
    }
    if (source.isPlayer) {
      ctx.stats.damageDealt += actualDealt;
      source.comboTimerMs = COMBO_WINDOW_MS;
      const isDuplicateVolley =
        volleyId !== undefined && source.lastComboVolleyId === volleyId;
      if (ctx.mode === 'pvp') {
        if (!isDuplicateVolley && source.comboGainCooldownMs <= 0) {
          if (volleyId !== undefined) {
            source.lastComboVolleyId = volleyId;
          }
          source.comboCount += 1;
          source.comboGainCooldownMs = 500;
          ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
          updateComboRank(source, ctx.events);
        } else if (!isDuplicateVolley && volleyId !== undefined) {
          source.lastComboVolleyId = volleyId;
        }
      } else if (isDuplicateVolley) {
        source.comboDmgAccum = Math.min(240, source.comboDmgAccum + actualDealt);
      } else {
        if (volleyId !== undefined) {
          source.lastComboVolleyId = volleyId;
        }
        if (source.comboCount === 0) {
          source.comboCount = 1;
          source.comboDmgAccum = 0;
          ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
          updateComboRank(source, ctx.events);
        } else {
          source.comboDmgAccum += actualDealt;
          const stepCost =
            source.comboCount >= 60 ? 150 : source.comboCount >= 35 ? 100 : 60;
          if (source.comboDmgAccum >= stepCost) {
            const steps = Math.min(5, Math.floor(source.comboDmgAccum / stepCost));
            source.comboCount += steps;
            source.comboDmgAccum -= steps * stepCost;
            ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
            updateComboRank(source, ctx.events);
          }
        }
      }
      addOverdriveGauge(ctx, source, clamp(actualDealt * 0.095, 0.2, 5.5));
      source.score += Math.round(actualDealt * (hitWeakPoint ? 1.5 : 0.6));
      ctx.stats.score = Math.round(source.score);
    }
  }

  ctx.events.emitVfx('hit_text', hitX, hitY - 8, {
    text: hitWeakPoint ? `${actualDealt}!` : `${actualDealt}`,
    color: hitWeakPoint ? '#ffe066' : isBurn ? '#ff8a34' : '#ffab40',
    intensity: hitWeakPoint ? 1.3 : 0.85,
  });
  ctx.events.emitVfx('spark', hitX, hitY, { radius: 18, intensity: hitWeakPoint ? 1.1 : 0.7 });
  if (!isBurn) {
    ctx.events.emitAudio(hitWeakPoint ? 'hit_crit' : 'hit_armor', { volume: hitWeakPoint ? 0.72 : 0.45 });
  }
  ctx.onBossDamaged?.(boss, actualDealt);

  if (boss.hp <= 0) {
    boss.alive = false;
    boss.deathExplosionTimerMs = BOSS_DEATH_DURATION_MS;
    boss.deathProgress = 0;
    boss.laserLength = 0;
    boss.pendingAttack = null;
    boss.attackState = 'idle';
    boss.vx = 0;
    boss.vy = 0;
    boss.burnTimerMs = 0;
    boss.burnDpsActive = 0;

    // Clear all hostile projectiles & minions and protect the player against post-mortem hits.
    for (let i = ctx.projectiles.length - 1; i >= 0; i--) {
      const p = ctx.projectiles[i]!;
      if (p.team === 'boss' || p.team === 'enemy') {
        ctx.projectiles.splice(i, 1);
      }
    }
    for (const ent of ctx.entities) {
      if (ent.team === 'enemy' && ent.alive) {
        ent.alive = false;
        ctx.events.emitVfx('explosion', ent.x, ent.y + ent.height * 0.5, { radius: 58, intensity: 0.9 });
      } else if (ent.isPlayer && ent.alive) {
        ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 2200);
        ent.flags.burningTimerMs = 0;
        ent.burnDpsActive = 0;
      }
    }

    ctx.events.emitVfx('explosion', boss.x, boss.y + boss.height * 0.5, {
      radius: 130,
      intensity: 1.5,
    });
    ctx.events.emitVfx('debris', boss.x, boss.y + boss.height * 0.4, {
      radius: 90,
      intensity: 1.3,
    });
    ctx.events.emitAudio('explosion_lg', { volume: 1 });
    ctx.requestCameraShake(16);
    ctx.requestHitstop?.(65);
    ctx.requestSlowMo?.(0.25, 420);
    if (source) {
      source.kills += 1;
      source.score += 1000 + Math.min(400, source.comboCount * 20);
      if (source.isPlayer) {
        ctx.stats.score = Math.round(source.score);
      }
    }
    return { dealt: actualDealt, blocked: false, killed: true };
  }

  return { dealt: actualDealt, blocked: false, killed: false };
}

export function stepAmmoRegen(
  ent: RuntimeEntity,
  dtMs: number,
  mode: GameMode,
  partyMode = false,
  turboMayhem = false,
): void {
  if (ent.ammo >= ent.maxAmmo) {
    ent.ammoRegenTimerMs = 0;
    ent.ammoRegenDelayMs = 0;
    ent.emergencyRegenTimerMs = 0;
    ent.ammoRegenProgress = 0;
    return;
  }

  // Wait briefly after firing before regen starts ticking so reloads feel deliberate.
  if (ent.ammoRegenDelayMs > 0) {
    ent.ammoRegenDelayMs = Math.max(0, ent.ammoRegenDelayMs - dtMs);
    ent.ammoRegenProgress = 0;
    return;
  }

  const refillStep = getAmmoRefillStep(ent);
  const regenMs = getEffectiveAmmoRegenMs(ent, mode, partyMode);
  // Scout Lv.6: +35% faster ammo regeneration while moving (>=140px/s).
  const speedloadBoost =
    ent.blueprint.hullId === 'hull_scout' &&
    hasPartMilestone(ent.blueprint, 'hull', 2) &&
    Math.abs(ent.vx) >= 140
      ? 1.35
      : 1;
  const voltRegenBoost = getSynergyTier(ent, 'volt') >= 1 ? 1.18 : 1;
  const domeRegenBoost =
    ent.blueprint.hullId === 'hull_dome' && hasPartMilestone(ent.blueprint, 'hull', 2)
      ? 1.1
      : 1;
  const quickLoaderBoost = 1 + countChipStacks(ent, 'chip_quick_loader') * 0.22;
  const partyRegenBoost = ent.jackpotTimerMs > 0 || turboMayhem ? 3 : 1;
  const effDtMs =
    dtMs * speedloadBoost * voltRegenBoost * domeRegenBoost * quickLoaderBoost * partyRegenBoost;

  if (mode === 'pvp') {
    // PVP: strictly zero reserve ammo, slow natural recharge only.
    ent.reserveAmmo = 0;
    ent.ammoRegenTimerMs += effDtMs;
    ent.ammoRegenProgress = clamp(ent.ammoRegenTimerMs / regenMs, 0, 1);
    if (ent.ammoRegenTimerMs >= regenMs) {
      ent.ammoRegenTimerMs -= regenMs;
      ent.ammo = Math.min(ent.maxAmmo, ent.ammo + refillStep);
      if (ent.ammo >= ent.maxAmmo) {
        ent.ammoRegenTimerMs = 0;
        ent.ammoRegenProgress = 0;
      }
    }
    return;
  }

  // PVE: short regen draws from finite reserveAmmo; falls back to slow emergency regen if totally empty.
  if (ent.reserveAmmo > 0) {
    ent.emergencyRegenTimerMs = 0;
    ent.ammoRegenTimerMs += effDtMs;
    ent.ammoRegenProgress = clamp(ent.ammoRegenTimerMs / regenMs, 0, 1);
    if (ent.ammoRegenTimerMs >= regenMs) {
      ent.ammoRegenTimerMs -= regenMs;
      const needed = ent.maxAmmo - ent.ammo;
      const transfer = Math.min(needed, ent.reserveAmmo, refillStep);
      ent.ammo += transfer;
      ent.reserveAmmo -= transfer;
      if (ent.ammo >= ent.maxAmmo) {
        ent.ammoRegenTimerMs = 0;
        ent.ammoRegenProgress = 0;
      }
    }
  } else {
    ent.ammoRegenTimerMs = 0;
    // Slow fallback prevents softlock if a player burns all reserve ammo against a boss.
    const fallbackMs = Math.max(regenMs * 2.8, Math.round(ent.stats.ammoRegenMs * 2.5));
    ent.emergencyRegenTimerMs += effDtMs;
    ent.ammoRegenProgress = clamp(ent.emergencyRegenTimerMs / fallbackMs, 0, 1);
    if (ent.emergencyRegenTimerMs >= fallbackMs) {
      ent.emergencyRegenTimerMs -= fallbackMs;
      ent.ammo = Math.min(ent.maxAmmo, ent.ammo + 1);
    }
  }
}

export function tryFirePrimary(
  ctx: CombatContext,
  ent: RuntimeEntity,
  input: InputState,
): boolean {
  if (!ent.alive || !input.firePrimary) return false;
  if (ent.flags.stunnedTimerMs > 0 || ent.flags.flipped || ent.flags.shielding) return false;
  if (ent.fireCooldownMs > 0 || ent.ammo <= 0) return false;

  const hull = getHullById(ent.blueprint.hullId);
  const primary = getPrimaryById(ent.blueprint.primaryId);
  const profile = primary.profile;

  const siegeMode =
    ent.blueprint.chassisId === 'chassis_twin_tread' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1) &&
    ent.flags.grounded &&
    Math.abs(ent.vx) < 25;
  const hoverAirAim =
    ent.blueprint.chassisId === 'chassis_hover_jet' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1) &&
    !ent.flags.grounded;
  const spikeFrenzyShot =
    ent.postMeleeDamageReady &&
    ent.blueprint.hullId === 'hull_spike' &&
    hasPartMilestone(ent.blueprint, 'hull', 2);
  if (spikeFrenzyShot) {
    ent.postMeleeDamageReady = false;
  }

  const odEffectKey =
    ent.overdriveActiveMs > 0 ? getPilotOverdrive(ent.blueprint.pilotId).effectKey : null;
  const mayaOverdrive = odEffectKey === 'rapid_barrage';
  const rinOverdrive = odEffectKey === 'phantom_blade';
  const vanceOverdrive = odEffectKey === 'cryo_nova';
  const rapidFactor =
    ent.flags.rapidFireTimerMs > 0
      ? RAPID_FIRE_MULT
      : mayaOverdrive
        ? MAYA_OVERDRIVE_RATE_MULT
        : 1;
  const rateMult =
    rapidFactor *
    (rinOverdrive ? 1.18 : 1) *
    (vanceOverdrive ? 1.25 : 1) *
    (siegeMode ? 1.12 : 1) *
    (ent.eliteKind === 'berserk' ? 1.35 : 1) *
    (hasMutator(ctx, 'turbo_reload') ? 1.3 : 1);
  ent.fireCooldownMs = 1000 / Math.max(0.25, ent.stats.fireRate * rateMult);
  if (!mayaOverdrive) {
    ent.ammo -= 1;
  }
  ent.ammoRegenDelayMs = hasMutator(ctx, 'turbo_reload')
    ? Math.round(AMMO_REGEN_DELAY_MS * 0.5)
    : AMMO_REGEN_DELAY_MS;
  const prevHeat = ent.weaponHeat;
  ent.weaponHeat = clamp(ent.weaponHeat + getWeaponHeatGain(primary.id), 0, 1);

  const turretY = ent.y + ent.height * 0.5 + hull.profile.turretOffsetY * 0.65;

  // Determine firing angle & ballistic speed (Mortar solves high-arc loft; Howitzer shoots flat & fast).
  let angle = Number.isFinite(input.aimAngle) ? input.aimAngle : ent.facing === 1 ? 0 : Math.PI;
  let computedMortarSpeed: number | null = null;
  let muzzleX = ent.x + Math.cos(angle) * profile.muzzleLength;
  let muzzleY = turretY + Math.sin(angle) * profile.muzzleLength;

  if (primary.id === 'primary_mortar') {
    const g = GRAVITY * profile.gravityScale;
    const rawDir: 1 | -1 = Math.cos(angle) >= 0 ? 1 : -1;
    if (input.aimX !== undefined && Number.isFinite(input.aimX)) {
      const dir: 1 | -1 =
        Math.abs(input.aimX - ent.x) > 8 ? (input.aimX >= ent.x ? 1 : -1) : rawDir;
      const approxAngle = dir === 1 ? -0.95 : Math.PI + 0.95;
      muzzleX = ent.x + Math.cos(approxAngle) * profile.muzzleLength;
      muzzleY = turretY + Math.sin(approxAngle) * profile.muzzleLength;
      const dx = dir * clamp(Math.abs(input.aimX - ent.x), 95, 740);
      const targetY = clamp(input.aimY ?? ent.y + ent.height, 140, ctx.bounds.groundY);
      const flightTime = clamp(0.38 + Math.abs(dx) / 1750, 0.42, 0.78);
      const vx = dx / flightTime;
      const vy = clamp(
        (targetY - muzzleY - 0.5 * g * flightTime * flightTime) / flightTime,
        -1220,
        -455,
      );
      angle = Math.atan2(vy, vx);
      computedMortarSpeed = Math.hypot(vx, vy);
    } else if (Math.sin(angle) > -0.58) {
      // Pure keyboard flat aim auto-elevates to classic ~53° high-arc siege mortar loft.
      angle = rawDir === 1 ? -0.92 : Math.PI + 0.92;
      muzzleX = ent.x + Math.cos(angle) * profile.muzzleLength;
      muzzleY = turretY + Math.sin(angle) * profile.muzzleLength;
    }
  }

  ent.aimAngle = angle;
  if (Math.abs(Math.cos(angle)) > 0.15) {
    ent.facing = Math.cos(angle) >= 0 ? 1 : -1;
  }

  if (primary.id !== 'primary_mortar') {
    muzzleX = ent.x + Math.cos(angle) * profile.muzzleLength;
    muzzleY = turretY + Math.sin(angle) * profile.muzzleLength;
  }

  // Read upgraded burstCount & spreadDeg from stats (not static profile!).
  const bonusSalvo = countChipStacks(ent, 'chip_twin_salvo');
  const baseBurst = ent.stats.burstCount;
  const totalShots =
    bonusSalvo > 0
      ? baseBurst + Math.max(1, Math.round(baseBurst * 0.45)) * bonusSalvo
      : baseBurst;
  const salvoPerShotMult =
    bonusSalvo > 0
      ? baseBurst <= 1
        ? 0.78
        : baseBurst === 2
          ? 0.95
          : 1.0
      : 1.0;
  const spreadRad = ((ent.stats.spreadDeg * (siegeMode ? 0.5 : 1)) * Math.PI) / 180;
  const siegeTier = getSynergyTier(ent, 'siege');
  const siegeDmgMult = siegeTier >= 2 ? 1.22 : siegeTier === 1 ? 1.12 : 1;
  const apChipMult = 1 + countChipStacks(ent, 'chip_ap_rounds') * 0.14;
  const blastChipMult = 1 + countChipStacks(ent, 'chip_blast_charge') * 0.25;
  const pyroBlastMult = getSynergyTier(ent, 'pyro') >= 2 ? 1.2 : 1;
  const siegeBlastMult = siegeTier >= 1 ? 1.18 : 1;
  const dmgScale =
    (ent.enemyMeta?.damageScale ?? 1) *
    (hoverAirAim ? 1.13 : 1) *
    (spikeFrenzyShot ? 1.28 : 1) *
    siegeDmgMult *
    apChipMult *
    (1 + countChipStacks(ent, 'chip_blast_charge') * 0.12);

  const primaryM1 = hasPartMilestone(ent.blueprint, 'primary', 1);
  const primaryM2 = hasPartMilestone(ent.blueprint, 'primary', 2);
  const overheatedShot = primary.id === 'primary_twin_mg' && primaryM2 && prevHeat >= 0.25;
  const railSuperEmp = primary.id === 'primary_railgun' && primaryM2;
  const howitzerThermo = primary.id === 'primary_howitzer' && primaryM2;
  const mortarConcuss = primary.id === 'primary_mortar' && primaryM2;
  const plasmaBounce = primary.id === 'primary_plasma' && primaryM1;
  const plasmaSingularity = primary.id === 'primary_plasma' && primaryM2;
  const shotgunMagnum = primary.id === 'primary_shotgun' && primaryM1;
  const shotgunDragon = primary.id === 'primary_shotgun' && primaryM2;
  const missileSalvo = primary.id === 'primary_missile' && primaryM1;
  const missileThermo = primary.id === 'primary_missile' && primaryM2;
  const cryoStacks = countChipStacks(ent, 'chip_cryo_rounds');
  const napalmStacks = countChipStacks(ent, 'chip_pyro_napalm');
  const chainVoltStacks = countChipStacks(ent, 'chip_chain_volt');
  const pyroTier1 = getSynergyTier(ent, 'pyro') >= 1;
  const voltTier2 = getSynergyTier(ent, 'volt') >= 2;
  const voltShieldMult = voltTier2 ? 1.35 : 1;
  const blastRadiusScaled = ent.stats.blastRadius * blastChipMult * pyroBlastMult * siegeBlastMult;

  const isShotgun = primary.id === 'primary_shotgun';
  const isMissile = primary.id === 'primary_missile';
  const volleyId = nextVolleySeq++;
  const pelletScale = 1 / Math.max(1, totalShots);

  for (let i = 0; i < totalShots; i++) {
    const fanSpread = isShotgun
      ? ((i - (totalShots - 1) / 2) / Math.max(1, totalShots - 1)) * spreadRad * 1.85 +
        (ctx.rng() - 0.5) * spreadRad * 0.25
      : isMissile
        ? ((i - (totalShots - 1) / 2) * 0.19) + (ctx.rng() - 0.5) * 0.05
        : (ctx.rng() - 0.5) * 2 * spreadRad;
    const shotAngle = angle + fanSpread;
    const baseSpeed = computedMortarSpeed ?? ent.stats.projectileSpeed;
    const speed =
      baseSpeed * (totalShots > 1 ? 0.96 + ctx.rng() * 0.08 : 1);
    const offsetPerp = totalShots > 1 ? (i - (totalShots - 1) / 2) * (isShotgun ? 3.5 : 7) : 0;
    const px = muzzleX - Math.sin(angle) * offsetPerp;
    const py = muzzleY + Math.cos(angle) * offsetPerp;
    const burnFromMods =
      (napalmStacks * 14 + (pyroTier1 ? 10 : 0) + (shotgunDragon || missileThermo ? 16 : 0)) *
      (pyroTier1 ? 1.35 : 1);
    const railChainDmg =
      primary.id === 'primary_railgun' && primaryM1
        ? ent.stats.primaryDamage * dmgScale * salvoPerShotMult * 0.36
        : 0;
    const chipChainDmg =
      chainVoltStacks * Math.round(11 + ent.stats.primaryDamage * ent.stats.burstCount * 0.18) +
      (voltTier2 ? 16 : 0);

    const proj: RuntimeProjectile = {
      id: ctx.nextProjectileId(),
      ownerId: ent.id,
      sourceRefId: ent.id,
      team: ent.team,
      ownerTeam: ent.team,
      kind:
        ent.archetype === 'cryo_bomber'
          ? 'cryo_orb'
          : profile.projectileKind,
      x: px,
      y: py,
      prevX: px,
      prevY: py,
      ...(profile.projectileKind === 'pellet' && ent.archetype !== 'cryo_bomber'
        ? { originX: px, originY: py }
        : {}),
      volleyId,
      pelletScale,
      vx: Math.cos(shotAngle) * (ent.archetype === 'sniper_mech' ? Math.max(speed, 1480) : speed),
      vy: Math.sin(shotAngle) * (ent.archetype === 'sniper_mech' ? Math.max(speed, 1480) : speed),
      radius:
        ent.archetype === 'cryo_bomber'
          ? 9
          : profile.projectileRadius + (howitzerThermo || plasmaSingularity || missileThermo ? 1.5 : 0),
      angle: shotAngle,
      damage: ent.stats.primaryDamage * dmgScale * salvoPerShotMult * (overheatedShot ? 1.36 : 1),
      blastRadius:
        ent.archetype === 'cryo_bomber'
          ? 76
          : isShotgun
            ? (shotgunDragon ? 24 : 0)
            : blastRadiusScaled,
      color:
        ent.archetype === 'cryo_bomber'
          ? '#6be7ff'
          : ent.archetype === 'sniper_mech'
            ? '#ff4c5b'
            : shotgunDragon
              ? '#ff5f24'
              : overheatedShot
                ? '#ff5733'
                : howitzerThermo || missileThermo
                  ? '#ff6424'
                  : profile.projectileColor,
      ageMs: 0,
      maxLifeMs:
        profile.projectileKind === 'rail'
          ? 1400
          : profile.projectileKind === 'mortar' || ent.archetype === 'cryo_bomber'
            ? 4200
            : isMissile
              ? 2900
              : isShotgun
                ? 560
                : profile.projectileKind === 'shell'
                  ? 2400
                  : 1800,
      piercing: profile.piercing || ent.archetype === 'sniper_mech',
      gravityScale: ent.archetype === 'cryo_bomber' ? 0.72 : profile.gravityScale,
      trail: [{ x: px, y: py }],
      hitIds: new Set<string>(),
      armorBypass:
        ent.archetype === 'sniper_mech'
          ? 0.65
          : railSuperEmp
            ? 0.75
            : overheatedShot
              ? 0.46
              : missileThermo
                ? 0.25
                : profile.projectileKind === 'rail'
                  ? 0.55
                  : mortarConcuss
                    ? 0.4
                    : primary.id === 'primary_mortar'
                      ? 0.24
                      : primary.id === 'primary_twin_mg'
                      ? (primaryM2 ? 0.28 : 0.14)
                      : primary.id === 'primary_howitzer'
                        ? 0.12
                        : profile.projectileKind === 'plasma'
                          ? 0.2
                          : 0,
      knockback:
        isShotgun
          ? shotgunDragon ? 140 : shotgunMagnum ? 105 : 75
          : profile.projectileKind === 'shell' || isMissile
            ? 220
            : profile.projectileKind === 'mortar'
              ? 175
              : 85,
      pullForce: 0,
      empShieldDrainMs: Math.round(
        (railSuperEmp
          ? 720
          : missileThermo
            ? 260
            : plasmaSingularity
              ? 420
              : shotgunDragon
                ? 220
                : howitzerThermo
                  ? 260
                  : profile.projectileKind === 'rail'
                    ? 380
                    : profile.projectileKind === 'plasma'
                      ? 260
                      : primary.id === 'primary_twin_mg' && primaryM2
                        ? 90
                        : 0) * voltShieldMult,
      ),
      ...(overheatedShot || shotgunDragon || napalmStacks > 0 || pyroTier1
        ? { burnDps: Math.max(12, burnFromMods), igniteOnBlast: true, blastBurnDps: Math.max(12, burnFromMods) }
        : {}),
      ...(primary.id === 'primary_howitzer' && primaryM1 ? { splitKind: 'howitzer_frag' as const } : {}),
      ...(primary.id === 'primary_mortar' && primaryM1 ? { splitKind: 'mortar_cluster' as const } : {}),
      ...(howitzerThermo || missileThermo ? { igniteOnBlast: true, blastBurnDps: Math.max(18, burnFromMods) } : {}),
      ...(mortarConcuss ? { concussionStunMs: 420 } : railSuperEmp ? { concussionStunMs: 220 } : {}),
      ...(railChainDmg > 0 ? { chainLightningDamage: railChainDmg } : {}),
      ...(chipChainDmg > 0 ? { chipChainLightningDamage: chipChainDmg } : {}),
      ...(plasmaBounce ? { bouncesLeft: 1 } : {}),
      ...(plasmaSingularity ? { singularityRadius: 150 } : {}),
      ...(overheatedShot ? { overheatedShot: true } : {}),
      ...(isMissile ? { homingStrength: missileSalvo ? 3.8 : 2.8 } : {}),
      ...(shotgunDragon ? { isDragonBreath: true, empShieldBreak: true } : {}),
      ...(missileThermo ? { armorShred: true } : {}),
      ...(cryoStacks > 0 || ent.archetype === 'cryo_bomber' ? { cryoSlowMs: ent.archetype === 'cryo_bomber' ? 2200 : 1600 } : {}),
    };
    ctx.projectiles.push(proj);
  }

  if (ent.archetype === 'sniper_mech') {
    ctx.events.emitVfx('sniper_line', muzzleX, muzzleY, {
      dx: Math.cos(angle) * 760,
      dy: Math.sin(angle) * 760,
      color: '#ff4c5b',
      intensity: 1.3,
      durationMs: 180,
    });
  }

  if (isShotgun && shotgunDragon) {
    ctx.events.emitVfx('shockwave', muzzleX, muzzleY, {
      angle,
      radius: 72,
      color: '#ff9d2e',
      intensity: 1,
      durationMs: 200,
    });
  }

  applyRecoil(ent, angle, ent.stats.recoil);
  ent.muzzleFlash = 1;
  ctx.events.emitVfx('muzzle', muzzleX, muzzleY, {
    angle,
    radius: profile.projectileKind === 'rail' ? (railSuperEmp ? 36 : 28) : profile.projectileKind === 'bullet' ? 14 : 22,
    color: overheatedShot ? '#ff5733' : profile.projectileColor,
    intensity: spikeFrenzyShot || railSuperEmp ? 1.25 : 1,
  });
  if (profile.projectileKind === 'rail') {
    ctx.events.emitVfx('lightning', muzzleX, muzzleY, {
      dx: Math.cos(angle) * (railSuperEmp ? 340 : 260),
      dy: Math.sin(angle) * (railSuperEmp ? 340 : 260),
      color: railSuperEmp ? '#a8f8ff' : '#6be7ff',
      intensity: railSuperEmp ? 1.25 : 0.9,
      durationMs: railSuperEmp ? 180 : 140,
    });
    ctx.requestCameraShake(railSuperEmp ? 7 : 5);
  } else if (profile.projectileKind === 'mortar') {
    ctx.requestCameraShake(5.5);
  } else if (profile.projectileKind === 'shell') {
    ctx.requestCameraShake(4);
  }
  ctx.events.emitAudio(getPrimaryFireAudio(primary.id), { volume: 0.68 });
  return true;
}

export function tryTriggerSecondary(
  ctx: CombatContext,
  ent: RuntimeEntity,
  input: InputState,
): boolean {
  if (!ent.alive || !input.fireSecondary) return false;
  if (ent.flags.stunnedTimerMs > 0 || ent.flags.flipped || ent.flags.shielding) return false;
  if (ent.meleeCooldownMs > 0 || ent.flags.meleeActive) return false;

  const secondary = getSecondaryById(ent.blueprint.secondaryId);
  const profile = secondary.profile;
  const secRange = ent.stats.meleeRange;
  const secM1 = hasPartMilestone(ent.blueprint, 'secondary', 1);
  const secM2 = hasPartMilestone(ent.blueprint, 'secondary', 2);
  const allowOblique = profile.meleeKind === 'flamer' || profile.meleeKind === 'hook';
  const resolvedAim = resolveSecondaryAimAngle(ent, input, allowOblique);
  const rinOverdrive =
    ent.overdriveActiveMs > 0 &&
    getPilotOverdrive(ent.blueprint.pilotId).effectKey === 'phantom_blade';
  const shredTier = getSynergyTier(ent, 'shred');
  const serratedStacks = countChipStacks(ent, 'chip_serrated_edge');
  const meleeCdScale =
    (rinOverdrive ? 0.5 : 1) *
    (shredTier >= 1 ? 0.85 : 1) *
    (ent.blueprint.chassisId === 'chassis_omni_wheel' &&
    hasPartMilestone(ent.blueprint, 'chassis', 2)
      ? 0.88
      : 1) *
    Math.max(0.45, 1 - serratedStacks * 0.15);
  const meleeDmgScale =
    (ent.enemyMeta?.damageScale ?? 1) *
    (rinOverdrive ? 1.4 : 1) *
    (shredTier >= 1 ? 1.2 : 1) *
    (1 + serratedStacks * 0.24);
  const dmgScale = meleeDmgScale;

  ent.facing = resolvedAim.facing;
  ent.aimAngle = Number.isFinite(input.aimAngle) ? input.aimAngle : resolvedAim.angle;
  ent.meleeCooldownMs = Math.round(ent.stats.meleeCooldownMs * meleeCdScale);
  ent.meleeTimerMs = profile.durationMs;
  ent.flags.meleeActive = true;
  ent.meleeHitIds.clear();
  ent.flamerCastHits.clear();
  ent.sawVampHealedThisCast = 0;
  ent.meleeTickAccumMs = 0;
  ent.meleeAngle = resolvedAim.angle;

  // Spike Hull Lv.6: triggering melee grants speed frenzy + next primary shot +28%.
  if (ent.blueprint.hullId === 'hull_spike' && hasPartMilestone(ent.blueprint, 'hull', 2)) {
    ent.postMeleeBuffTimerMs = 2800;
    ent.postMeleeDamageReady = true;
    ctx.events.emitVfx('boost', ent.x, ent.y + ent.height * 0.5, {
      radius: 36,
      color: '#ff9d2e',
      secondaryColor: '#ffe066',
      intensity: 0.9,
      durationMs: 240,
    });
  }

  const originX = ent.x + ent.facing * (ent.width * 0.42);
  const originY = ent.y + ent.height * 0.46;

  switch (profile.meleeKind) {
    case 'saw':
      ctx.events.emitAudio('melee_saw', { volume: 0.65 });
      ctx.events.emitVfx('slash', originX + ent.facing * 26, originY, {
        angle: ent.meleeAngle,
        radius: secRange * 0.62,
        color: profile.effectColor,
        durationMs: profile.durationMs,
      });
      if (profile.lungeSpeed > 0) {
        ent.vx += ent.facing * profile.lungeSpeed * 0.5;
      }
      // Immediate first bite with slight stagger and shield pressure.
      executeSingleMeleeArc(ctx, ent, secRange, ent.stats.meleeDamage * 0.64 * dmgScale, {
        knockX: ent.facing * 45,
        knockY: -40,
        stunMs: ctx.mode === 'pvp' ? 180 : 280,
        flip: false,
        armorBypass: 0.3,
        shieldDrainMs: secM2 ? 320 : 180,
      });
      // Chainsaw Lv.6: launch a piercing ranged saw_wave crescent!
      if (secM2) {
        const waveSpeed = 760;
        const wx = originX;
        const wy = originY;
        const wAngle = ent.facing === 1 ? 0 : Math.PI;
        ctx.projectiles.push({
          id: ctx.nextProjectileId(),
          ownerId: ent.id,
          sourceRefId: ent.id,
          team: ent.team,
          ownerTeam: ent.team,
          kind: 'saw_wave',
          x: wx,
          y: wy,
          prevX: wx,
          prevY: wy,
          vx: ent.facing * waveSpeed,
          vy: 0,
          radius: 20,
          angle: wAngle,
          damage: ent.stats.meleeDamage * 1.12 * dmgScale,
          blastRadius: 0,
          color: '#ffd452',
          ageMs: 0,
          maxLifeMs: 600,
          piercing: true,
          gravityScale: 0,
          trail: [{ x: wx, y: wy }],
          hitIds: new Set<string>(),
          armorBypass: 0.35,
          knockback: 150,
          pullForce: 0,
          empShieldDrainMs: 260,
        });
      }
      break;

    case 'flipper':
      ctx.events.emitAudio('melee_flip', { volume: 0.72 });
      ctx.events.emitVfx('slash', originX + ent.facing * 28, originY - 6, {
        angle: ent.facing === 1 ? -0.6 : Math.PI + 0.6,
        radius: secRange * 0.72,
        color: profile.effectColor,
        durationMs: 220,
      });
      ent.vx += ent.facing * profile.lungeSpeed * 0.6;
      // Flipper Lv.6: deflect hostile projectiles in front arc!
      if (secM2) {
        let deflectedAny = false;
        for (const proj of ctx.projectiles) {
          if (!isHostileTeam(ent.team, proj.team)) continue;
          if (proj.kind === 'flame' || proj.kind === 'hook' || proj.kind === 'saw_wave' || proj.parried) continue;
          const dx = proj.x - ent.x;
          const dy = Math.abs(proj.y - originY);
          const inFront = ent.facing === 1 ? dx >= -16 && dx <= 145 : dx <= 16 && dx >= -145;
          if (!inFront || dy > 78) continue;
          deflectedAny = true;
          const origOwner = ctx.entities.find((e) => e.id === proj.ownerId);
          const speed = Math.max(420, Math.hypot(proj.vx, proj.vy) * 1.2);
          if (origOwner && origOwner.alive) {
            const tx = origOwner.x - proj.x;
            const ty = origOwner.y + origOwner.height * 0.45 - proj.y;
            const len = Math.max(1, Math.hypot(tx, ty));
            proj.vx = (tx / len) * speed;
            proj.vy = (ty / len) * speed;
          } else {
            proj.vx = -proj.vx * 1.2;
            proj.vy = -proj.vy * 1.2;
          }
          proj.damage *= 1.25;
          proj.angle = Math.atan2(proj.vy, proj.vx);
          proj.ownerId = ent.id;
          proj.team = ent.team;
          proj.ownerTeam = ent.team;
          proj.parried = true;
          proj.hitIds.clear();
          proj.ageMs = 0;
          proj.maxLifeMs = Math.max(proj.maxLifeMs, 1400);
          ctx.events.emitVfx('hit_text', proj.x, proj.y - 18, {
            text: 'DEFLECT!',
            color: '#ffe066',
            intensity: 1.35,
          });
          ctx.events.emitVfx('spark', proj.x, proj.y, {
            radius: 26,
            color: '#ffe066',
            intensity: 1.2,
          });
          ctx.events.emitAudio('shield_hit', { volume: 0.85, pitch: 1.45 });
        }
        if (deflectedAny) {
          ent.meleeCooldownMs = Math.round(ent.meleeCooldownMs * 0.5);
        }
      }
      // Immediate hydraulic arc hit check.
      executeSingleMeleeArc(ctx, ent, secRange, ent.stats.meleeDamage * dmgScale, {
        knockX: ent.facing * ent.stats.knockback * 0.72,
        knockY: -ent.stats.flipForce,
        stunMs: 560,
        flip: true,
        armorBypass: 0.25,
        shieldDrainMs: secM2 ? 550 : 320,
      });
      // Flipper Lv.3: forward ground shockwave launches enemies not hit by primary arc.
      if (secM1) {
        const waveRange = Math.max(195, secRange + 85);
        const wLeft = ent.facing === 1 ? ent.x : ent.x - waveRange;
        const wRight = ent.facing === 1 ? ent.x + waveRange : ent.x;
        ctx.events.emitVfx('shockwave', originX + ent.facing * 52, ent.y + ent.height - 6, {
          radius: 92,
          color: '#ffae42',
          intensity: 1.15,
          durationMs: 280,
        });
        for (const target of ctx.entities) {
          if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
          if (ent.meleeHitIds.has(target.id)) continue;
          if (target.x >= wLeft && target.x <= wRight && Math.abs(target.y + target.height - (ent.y + ent.height)) <= 72) {
            ent.meleeHitIds.add(target.id);
            applyDamageToEntity(ctx, target, ent.stats.meleeDamage * 0.85 * dmgScale, ent, {
              knockX: ent.facing * 180,
              knockY: -360,
              stunMs: 420,
              armorBypass: 0.25,
            });
          }
        }
      }
      break;

    case 'drill':
      ctx.events.emitAudio('melee_drill', { volume: 0.74 });
      ent.flags.dashing = true;
      ent.vx = ent.facing * profile.lungeSpeed * (secM1 ? 1.18 : 1);
      ctx.events.emitVfx('shockwave', originX, originY, {
        radius: secM2 ? 48 : 34,
        color: secM2 ? '#6be7ff' : profile.effectColor,
        durationMs: 200,
      });
      break;

    case 'flamer':
      ctx.events.emitAudio('melee_flame', { volume: 0.6 });
      spawnFlameCone(
        ctx,
        ent,
        ent.meleeAngle,
        secRange,
        ent.stats.meleeDamage * dmgScale,
        ent.stats.burnDps * dmgScale,
        secM1,
      );
      break;

    case 'hook': {
      ctx.events.emitAudio('melee_hook', { volume: 0.7 });
      const angle = ent.meleeAngle;
      const hx = ent.x + Math.cos(angle) * (ent.width * 0.42 + 12);
      const hy = originY + Math.sin(angle) * 18;
      const hookProj: RuntimeProjectile = {
        id: ctx.nextProjectileId(),
        ownerId: ent.id,
        sourceRefId: ent.id,
        team: ent.team,
        ownerTeam: ent.team,
        kind: 'hook',
        x: hx,
        y: hy,
        prevX: hx,
        prevY: hy,
        vx: Math.cos(angle) * HOOK_PROJECTILE_SPEED,
        vy: Math.sin(angle) * HOOK_PROJECTILE_SPEED,
        radius: 10,
        angle,
        damage: ent.stats.meleeDamage * dmgScale,
        blastRadius: 0,
        color: secM2 ? '#aefaff' : profile.effectColor,
        ageMs: 0,
        maxLifeMs: Math.round((secRange / HOOK_PROJECTILE_SPEED) * 1000) + 60,
        piercing: false,
        gravityScale: 0,
        trail: [{ x: ent.x, y: originY }],
        hitIds: new Set<string>(),
        armorBypass: secM1 ? 0.3 : 0.15,
        knockback: 0,
        pullForce: profile.pullForce,
        empShieldDrainMs: secM1 ? 480 : 0,
      };
      ctx.projectiles.push(hookProj);
      break;
    }

    case 'emp': {
      const empRadius = secRange * (secM2 ? 1.15 : 1);
      const empStunMs =
        ctx.mode === 'pvp' ? (secM1 ? 460 : 280) : (secM1 ? 920 : 520);
      ctx.events.emitAudio('melee_emp', { volume: 0.85, pitch: secM2 ? 0.88 : 1 });
      ctx.events.emitVfx('emp_ring', ent.x, ent.y + ent.height * 0.5, {
        radius: empRadius,
        color: secM2 ? '#a8f8ff' : profile.effectColor,
        secondaryColor: '#ffffff',
        intensity: secM2 ? 1.4 : 1.15,
        durationMs: 320,
      });
      ctx.requestCameraShake(secM2 ? 8 : 5.5);

      const cx = ent.x;
      const cy = ent.y + ent.height * 0.5;

      // Lv.3+: erase hostile projectiles inside the EMP blast ring!
      if (secM1) {
        for (let pi = ctx.projectiles.length - 1; pi >= 0; pi--) {
          const p = ctx.projectiles[pi]!;
          if (!isHostileTeam(ent.team, p.team)) continue;
          if (p.kind === 'orbital_beam' || p.kind === 'hook') continue;
          if (Math.hypot(p.x - cx, p.y - cy) <= empRadius) {
            ctx.events.emitVfx('spark', p.x, p.y, { radius: 14, color: '#66f0ff', intensity: 0.9 });
            ctx.projectiles.splice(pi, 1);
          }
        }
      }

      const hitIdsForChain: RuntimeEntity[] = [];
      for (const target of ctx.entities) {
        if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
        const tDist = Math.hypot(target.x - cx, target.y + target.height * 0.5 - cy);
        if (tDist > empRadius + Math.max(target.width, target.height) * 0.38) continue;

        let brokeShield = false;
        if (target.flags.shielding) {
          brokeShield = drainShieldTimer(ctx, target, secM2 ? 1200 : 560, 'EMP BREAK!');
          if (brokeShield && secM2) {
            addOverdriveGauge(ctx, ent, 22);
          }
        }
        const res = applyDamageToEntity(ctx, target, ent.stats.meleeDamage * dmgScale, ent, {
          armorBypass: secM2 ? 0.35 : 0.22,
          knockX: (target.x >= cx ? 1 : -1) * ent.stats.knockback * 0.85,
          knockY: -130,
          stunMs: empStunMs,
          textLabel: brokeShield ? '破盾!' : undefined,
        });
        if (!res.blocked && target.alive) {
          hitIdsForChain.push(target);
        }
      }

      // Lv.6 blackout: chain lightning across EMP targets.
      if (secM2 && hitIdsForChain.length > 0) {
        for (const t of hitIdsForChain) {
          triggerChainLightning(ctx, ent, ent.team, t.x, t.y + t.height * 0.45, t.id, 12 * dmgScale);
        }
      }

      if (ctx.boss && ctx.boss.alive && isHostileTeam(ent.team, 'boss')) {
        const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
        if (circleIntersectsRect(cx, cy, empRadius, bRect)) {
          applyDamageToBoss(
            ctx,
            ctx.boss,
            ent.stats.meleeDamage * 1.15 * dmgScale,
            ent,
            clamp(cx, bRect.left, bRect.right),
            clamp(cy, bRect.top, bRect.bottom),
            0.4,
          );
        }
      }

      damageWorldObjectsInRect(
        ctx,
        { left: cx - empRadius, right: cx + empRadius, top: cy - empRadius, bottom: cy + empRadius },
        ent.stats.meleeDamage * 0.9 * dmgScale,
        new Set<string>(),
        ent,
        ent.team,
      );
      break;
    }

    case 'turret': {
      if (!ctx.deployables) {
        ctx.deployables = [];
      }
      const maxTurrets = ctx.mode === 'pvp' ? 1 : (secM1 ? 2 : 1);
      const owned = ctx.deployables.filter(
        (d) => d.ownerId === ent.id && d.alive && d.kind === 'turret',
      );
      if (owned.length >= maxTurrets) {
        const oldest = owned[0]!;
        oldest.alive = false;
        detonateDeployableIfTier2(ctx, oldest);
        const idx = ctx.deployables.indexOf(oldest);
        if (idx >= 0) ctx.deployables.splice(idx, 1);
      }

      const deployX = clamp(
        ent.x + ent.facing * 52,
        ctx.bounds.wallInset + 22,
        ctx.bounds.worldWidth - ctx.bounds.wallInset - 22,
      );
      const deployY = clamp(ent.y + ent.height - TURRET_HEIGHT, 60, ctx.bounds.groundY - TURRET_HEIGHT);
      const maxHp =
        ctx.mode === 'pvp'
          ? Math.round(98 * (secM1 ? 1.25 : 1))
          : Math.round(92 * (secM1 ? 1.3 : 1));
      const newTurret: RuntimeDeployable = {
        id: ctx.nextDeployableId ? ctx.nextDeployableId() : `turret_${fallbackDeployableSeq++}`,
        ownerId: ent.id,
        team: ent.team,
        kind: 'turret',
        x: deployX,
        y: deployY,
        width: TURRET_WIDTH,
        height: TURRET_HEIGHT,
        hp: maxHp,
        maxHp,
        aimAngle: ent.facing === 1 ? 0 : Math.PI,
        muzzleFlash: 0,
        lifeRatio: 1,
        alive: true,
        levelTier: secM2 ? 2 : secM1 ? 1 : 0,
        ageMs: 0,
        maxLifeMs: ctx.mode === 'pvp' ? TURRET_LIFE_PVP_MS : TURRET_LIFE_PVE_MS,
        fireCooldownMs: 240,
        missileCooldownMs: 1450,
        vy: -120,
        grounded: false,
        hitFlash: 0,
        damage: ent.stats.meleeDamage * dmgScale,
        range: Math.max(260, secRange),
        detonated: false,
        ownerIsPlayer: ent.isPlayer,
      };
      ctx.deployables.push(newTurret);
      ctx.events.emitAudio('turret_deploy', { volume: 0.72 });
      ctx.events.emitVfx('spark', deployX, deployY + TURRET_HEIGHT * 0.5, {
        radius: 26,
        color: '#7be3f6',
        intensity: 1,
      });
      break;
    }
  }

  return true;
}

function tryApplyFlamerHit(
  source: RuntimeEntity | null,
  targetId: string,
  burnDps: number,
  onHit: () => void,
): void {
  if (!source || !source.alive) {
    return;
  }
  const cd = source.meleeHitCooldowns.get(targetId) ?? 0;
  const castHits = source.flamerCastHits.get(targetId) ?? 0;
  if (cd > 0 || castHits >= FLAMER_MAX_HITS_PER_CAST) {
    return;
  }
  source.meleeHitCooldowns.set(targetId, FLAMER_HIT_COOLDOWN_MS);
  source.flamerCastHits.set(targetId, castHits + 1);
  if (burnDps > 0) {
    // Burn refreshed by caller on hit target.
  }
  onHit();
}

function spawnFlameCone(
  ctx: CombatContext,
  ent: RuntimeEntity,
  baseAngle: number,
  range: number,
  damage: number,
  burnDps: number,
  wideFlamer = false,
): void {
  const originX = ent.x + Math.cos(baseAngle) * (ent.width * 0.44);
  const originY = ent.y + ent.height * 0.45 + Math.sin(baseAngle) * 14;
  const dirX = Math.cos(baseAngle);
  const dirY = Math.sin(baseAngle);
  const puffCount = wideFlamer ? 5 : 3;
  const burnDur = wideFlamer ? 3400 : BURN_DURATION_MS;
  const half = (puffCount - 1) / 2;

  for (let i = 0; i < puffCount; i++) {
    const spread = ((i - half) * (wideFlamer ? 9.5 : 12) + (ctx.rng() - 0.5) * 8) * (Math.PI / 180);
    const angle = baseAngle + spread;
    const speed = 500 + ctx.rng() * 90;
    const maxLifeMs = Math.round((range / speed) * 1000);
    ctx.projectiles.push({
      id: ctx.nextProjectileId(),
      ownerId: ent.id,
      sourceRefId: ent.id,
      team: ent.team,
      ownerTeam: ent.team,
      kind: 'flame',
      x: originX,
      y: originY,
      prevX: originX,
      prevY: originY,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      radius: wideFlamer ? 17 : 15,
      angle,
      damage,
      blastRadius: 0,
      color: i === Math.floor(half) ? '#ffae38' : '#ff5f24',
      ageMs: 0,
      maxLifeMs,
      piercing: true,
      gravityScale: -0.05,
      hitIds: new Set<string>(),
      armorBypass: 0.25,
      knockback: 35,
      pullForce: 0,
      burnDps,
    });
  }
  ctx.events.emitVfx('flame', originX + dirX * 24, originY + dirY * 24, {
    angle: baseAngle,
    radius: range * (wideFlamer ? 0.6 : 0.5),
    color: '#ff5f24',
    secondaryColor: '#ffe066',
    durationMs: 220,
  });

  const perpLimit = wideFlamer ? 82 : 58;
  // Also refresh burn along the aimed cone directly so oblique shots ignite immediately.
  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
    if (target.flags.shielding) continue;
    const relX = target.x - ent.x;
    const relY = target.y + target.height * 0.5 - originY;
    const along = relX * dirX + relY * dirY;
    const perp = Math.abs(relX * -dirY + relY * dirX);
    if (along > 0 && along <= range && perp <= perpLimit) {
      target.flags.burningTimerMs = Math.max(target.flags.burningTimerMs, burnDur);
      target.burnDpsActive = Math.max(target.burnDpsActive, burnDps);
      target.burnSourceId = ent.id;
      target.burnSourceTeam = ent.team;
    }
  }

  // Boss ignition check.
  if (ctx.boss && ctx.boss.alive && isHostileTeam(ent.team, 'boss')) {
    const relX = ctx.boss.x - ent.x;
    const relY = ctx.boss.y + ctx.boss.height * 0.5 - originY;
    const along = relX * dirX + relY * dirY;
    const perp = Math.abs(relX * -dirY + relY * dirX);
    if (along > 0 && along <= range + ctx.boss.width * 0.45 && perp <= ctx.boss.height * 0.6) {
      ctx.boss.burnTimerMs = Math.max(ctx.boss.burnTimerMs, burnDur);
      ctx.boss.burnDpsActive = Math.max(ctx.boss.burnDpsActive, burnDps);
      ctx.boss.burnSourceId = ent.id;
      ctx.boss.burnSourceTeam = ent.team;
    }
  }
}

function executeSingleMeleeArc(
  ctx: CombatContext,
  ent: RuntimeEntity,
  range: number,
  damage: number,
  opts: {
    knockX: number;
    knockY: number;
    stunMs: number;
    flip: boolean;
    armorBypass: number;
    shieldDrainMs?: number;
    drillBlast?: boolean;
  },
): void {
  const reachLeft = ent.facing === 1 ? ent.x - 10 : ent.x - range;
  const reachRight = ent.facing === 1 ? ent.x + range : ent.x + 10;
  const hitbox = {
    left: reachLeft,
    right: reachRight,
    top: ent.y - 16,
    bottom: ent.y + ent.height + 12,
    cx: (reachLeft + reachRight) / 2,
    cy: ent.y + ent.height / 2,
  };

  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
    if (ent.meleeHitIds.has(target.id)) continue;
    if (!circleIntersectsRect(target.x, target.y + target.height * 0.5, Math.max(target.width, target.height) * 0.45, hitbox)) {
      continue;
    }
    ent.meleeHitIds.add(target.id);
    if (opts.shieldDrainMs && target.flags.shielding) {
      drainShieldTimer(ctx, target, opts.shieldDrainMs, 'BREAK!');
      if (!target.flags.shielding) {
        applyDamageToEntity(ctx, target, damage * 0.6, ent, {
          armorBypass: opts.armorBypass,
          knockX: opts.knockX * 0.85,
          knockY: -160,
          stunMs: 320,
        });
        continue;
      }
    }
    const res = applyDamageToEntity(ctx, target, damage, ent, {
      armorBypass: opts.armorBypass,
      knockX: opts.knockX,
      knockY: opts.knockY,
      stunMs: opts.stunMs,
      flip: opts.flip,
    });
    if (res.dealt > 0 && getSynergyTier(ent, 'shred') >= 2 && ent.alive && ent.hp < ent.maxHp) {
      ent.hp = Math.min(ent.maxHp, ent.hp + Math.max(1, Math.round(res.dealt * 0.08)));
    }
    if (opts.drillBlast && !res.blocked) {
      triggerDrillShatterBlast(ctx, ent, target.x, target.y + target.height * 0.5, damage * 0.42);
    }
    if (opts.flip && !res.blocked) {
      ctx.events.emitVfx('flip', target.x, target.y + target.height * 0.5, {
        radius: 48,
        color: '#ffae42',
      });
      ctx.events.emitAudio('flip', { volume: 0.72 });
      ctx.requestHitstop?.(48);
    }
  }

  // Boss hit check.
  if (ctx.boss && ctx.boss.alive && !ent.meleeHitIds.has(ctx.boss.id) && ent.team === 'player') {
    const bossRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
    if (
      hitbox.left < bossRect.right &&
      hitbox.right > bossRect.left &&
      hitbox.top < bossRect.bottom &&
      hitbox.bottom > bossRect.top
    ) {
      ent.meleeHitIds.add(ctx.boss.id);
      applyDamageToBoss(
        ctx,
        ctx.boss,
        damage * (opts.flip ? 1.15 : 1),
        ent,
        clamp(ent.x + ent.facing * 45, bossRect.left, bossRect.right),
        ent.y + ent.height * 0.4,
        opts.armorBypass,
      );
      if (opts.drillBlast) {
        triggerDrillShatterBlast(
          ctx,
          ent,
          clamp(ent.x + ent.facing * 52, bossRect.left, bossRect.right),
          ent.y + ent.height * 0.45,
          damage * 0.42,
        );
      }
    }
  }

  // Crates, destructible props, breakable scaffolds, & secret door melee hit check.
  if (ent.isPlayer) {
    damageWorldObjectsInRect(ctx, hitbox, damage, ent.meleeHitIds, ent, ent.team);
  } else {
    // Enemies can still ignite barrels or break barricades/scaffolds with melee.
    damagePropsAndScaffoldsInRect(ctx, hitbox, damage, ent.meleeHitIds, ent, ent.team);
  }
}

export function damagePlatform(
  ctx: CombatContext,
  platIdx: number,
  damage: number,
  hitX?: number,
  hitY?: number,
): boolean {
  const plat = ctx.platforms[platIdx];
  if (!plat || plat.broken || !plat.breakableHp || plat.breakableHp <= 0) {
    return false;
  }
  const maxHp = plat.maxHp ?? plat.breakableHp;
  const nextHp = (plat.hp ?? maxHp) - damage;
  plat.maxHp = maxHp;
  plat.hp = Math.max(0, nextHp);
  plat.hitFlash = 1;

  const cx = plat.x + plat.width * 0.5;
  const cy = plat.y + plat.height * 0.5;
  ctx.events.emitVfx('spark', hitX ?? cx, hitY ?? cy, {
    radius: 14,
    color: '#e5b869',
    intensity: 0.7,
  });

  if (plat.hp <= 0) {
    plat.broken = true;
    ctx.onPlatformDamaged?.(platIdx, 0, 1, true);
    ctx.onPlatformBroken?.(platIdx);
    ctx.events.emitVfx('rubble', cx, cy, {
      radius: Math.max(48, plat.width * 0.45),
      color: '#9c8b70',
      intensity: 1.25,
    });
    ctx.events.emitVfx('hit_text', cx, plat.y - 12, {
      text: 'BREAK!',
      color: '#ffe066',
      intensity: 1.15,
    });
    ctx.events.emitAudio('crate_break', { volume: 0.78, pitch: 0.85 });
    ctx.requestCameraShake(6);
    return true;
  }

  ctx.onPlatformDamaged?.(platIdx, plat.hp, 1, false);
  return false;
}

export function detonateBarrel(
  ctx: CombatContext,
  barrel: RuntimeProp,
  source: RuntimeEntity | null,
): void {
  if (barrel.detonated) return;
  barrel.detonated = true;
  barrel.alive = false;
  barrel.hp = 0;
  barrel.hitFlash = 1;
  barrel.chainDetonateTimerMs = null;
  barrel.destroyAgeMs = 0;

  const cx = barrel.x + barrel.width * 0.5;
  const cy = barrel.y + barrel.height * 0.5;
  const radius = barrel.blastRadius ?? DEFAULT_BARREL_RADIUS;
  const enemyDmg = barrel.blastDamage ?? DEFAULT_BARREL_DAMAGE;
  const creditSource = ctx.partyMode
    ? source
    : source && source.isPlayer
      ? source
      : (ctx.entities.find((e) => e.isPlayer && e.alive) ?? source ?? null);

  ctx.events.emitVfx('explosion', cx, cy, {
    radius,
    color: '#ff5f24',
    secondaryColor: '#ffe066',
    intensity: 1.5,
  });
  ctx.events.emitVfx('shockwave', cx, cy, {
    radius: radius * 1.05,
    color: '#ff9d2e',
    intensity: 1.25,
    durationMs: 320,
  });
  ctx.events.emitVfx('debris', cx, cy, {
    radius: radius * 0.65,
    intensity: 1.2,
  });
  ctx.events.emitVfx('hit_text', cx, cy - 22, {
    text: 'BOOM!',
    color: '#ffe066',
    intensity: 1.45,
  });
  ctx.events.emitAudio('explosion_lg', { volume: 0.96, pitch: 0.88 });
  ctx.requestCameraShake(14);
  ctx.requestHitstop?.(38);

  // Entities in blast radius: gentle damage cap on player (36), high damage on enemies!
  for (const target of ctx.entities) {
    if (!target.alive) continue;
    const dist = Math.hypot(target.x - cx, target.y + target.height * 0.5 - cy);
    if (dist > radius + Math.max(target.width, target.height) * 0.35) continue;
    const falloff = clamp(1 - (dist / (radius + 45)) * 0.45, 0.45, 1);
    const dir = target.x >= cx ? 1 : -1;
    if (target.team === 'player' && !ctx.partyMode) {
      applyDamageToEntity(ctx, target, BARREL_PLAYER_DAMAGE * falloff, null, {
        armorBypass: 0.1,
        knockX: dir * 210 * falloff,
        knockY: -190 * falloff,
        stunMs: 180,
      });
    } else {
      applyDamageToEntity(ctx, target, enemyDmg * falloff, creditSource, {
        armorBypass: 0.3,
        knockX: dir * 260 * falloff,
        knockY: -220 * falloff,
        stunMs: 240,
      });
    }
  }

  // Boss takes full high-impact barrel blast damage with armor bypass!
  if (ctx.boss && ctx.boss.alive) {
    const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
    if (circleIntersectsRect(cx, cy, radius, bRect)) {
      applyDamageToBoss(ctx, ctx.boss, enemyDmg, creditSource, cx, cy, 0.35);
    }
  }

  // Chain reaction & destruction of nearby props, crates, and breakable scaffolds.
  const blastBox = { left: cx - radius, right: cx + radius, top: cy - radius, bottom: cy + radius };
  for (const other of ctx.props) {
    if (!other.alive || other.id === barrel.id) continue;
    const oRect = getTopLeftRect(other.x, other.y, other.width, other.height);
    if (!circleIntersectsRect(cx, cy, radius, oRect)) continue;
    if (other.kind === 'barrel') {
      if (other.chainDetonateTimerMs === null && !other.detonated) {
        other.chainDetonateTimerMs = BARREL_CHAIN_DELAY_MS;
        other.hitFlash = 1;
      }
    } else {
      damageProp(ctx, other, enemyDmg * 0.85, creditSource);
    }
  }

  for (let i = ctx.crates.length - 1; i >= 0; i--) {
    const crate = ctx.crates[i]!;
    const cRect = getCenteredRect(crate.x, crate.y, crate.width, crate.height);
    if (
      blastBox.left < cRect.right &&
      blastBox.right > cRect.left &&
      blastBox.top < cRect.bottom &&
      blastBox.bottom > cRect.top
    ) {
      damageCrate(ctx, crate, enemyDmg * 0.85, creditSource);
    }
  }

  for (let pIdx = 0; pIdx < ctx.platforms.length; pIdx++) {
    const plat = ctx.platforms[pIdx]!;
    if (plat.broken || !plat.breakableHp || plat.breakableHp <= 0) continue;
    const pRect = getTopLeftRect(plat.x, plat.y, plat.width, plat.height);
    if (circleIntersectsRect(cx, cy, radius, pRect)) {
      damagePlatform(ctx, pIdx, enemyDmg * 0.85);
    }
  }

  ctx.onPropDestroyed?.(barrel, source);
}

export function damageProp(
  ctx: CombatContext,
  prop: RuntimeProp,
  damage: number,
  source: RuntimeEntity | null,
): boolean {
  if (!prop.alive) return false;
  prop.hp -= damage;
  prop.hitFlash = 1;
  const cx = prop.x + prop.width * 0.5;
  const cy = prop.y + prop.height * 0.5;
  ctx.events.emitVfx('spark', cx, cy, {
    radius: prop.kind === 'barrel' ? 14 : 18,
    intensity: 0.7,
  });

  if (prop.hp > 0) return false;

  if (prop.kind === 'barrel') {
    detonateBarrel(ctx, prop, source);
    return true;
  }

  prop.hp = 0;
  prop.alive = false;
  prop.burstLeft = 0;
  prop.telegraphTimerMs = 0;
  prop.destroyAgeMs = 0;

  if (prop.kind === 'barricade') {
    ctx.events.emitVfx('rubble', cx, cy, {
      radius: 48,
      color: '#a8936d',
      intensity: 1.1,
    });
    ctx.events.emitAudio('crate_break', { volume: 0.72, pitch: 0.9 });
  } else {
    ctx.events.emitVfx('explosion', cx, cy, {
      radius: 92,
      color: '#ff7034',
      secondaryColor: '#ffe066',
      intensity: 1.4,
    });
    ctx.events.emitVfx('debris', cx, cy, {
      radius: 68,
      intensity: 1.25,
    });
    ctx.events.emitVfx('rubble', cx, cy, {
      radius: 56,
      color: '#6b6f6a',
      intensity: 1.15,
    });
    ctx.events.emitAudio('explosion_lg', { volume: 0.92, pitch: 0.85 });
    ctx.requestCameraShake(12);
    ctx.requestHitstop?.(42);
  }

  ctx.onPropDestroyed?.(prop, source);
  return true;
}

function damagePropsAndScaffoldsInRect(
  ctx: CombatContext,
  rect: { left: number; right: number; top: number; bottom: number },
  damage: number,
  hitIds?: Set<string>,
  source: RuntimeEntity | null = null,
  team?: TeamSide,
): void {
  for (const prop of ctx.props) {
    if (!prop.alive) continue;
    if (hitIds?.has(prop.id)) continue;
    if (
      (prop.kind === 'bunker_mg' || prop.kind === 'bunker_mortar') &&
      team !== undefined &&
      !isHostileTeam(team, 'enemy')
    ) {
      continue;
    }
    const pRect = getTopLeftRect(prop.x, prop.y, prop.width, prop.height);
    if (rect.left < pRect.right && rect.right > pRect.left && rect.top < pRect.bottom && rect.bottom > pRect.top) {
      hitIds?.add(prop.id);
      damageProp(ctx, prop, damage, source);
    }
  }

  for (let pIdx = 0; pIdx < ctx.platforms.length; pIdx++) {
    const plat = ctx.platforms[pIdx]!;
    if (plat.broken || !plat.breakableHp || plat.breakableHp <= 0) continue;
    const pKey = `plat_idx_${pIdx}`;
    if (hitIds?.has(pKey)) continue;
    const pRect = getTopLeftRect(plat.x, plat.y, plat.width, plat.height);
    if (rect.left < pRect.right && rect.right > pRect.left && rect.top < pRect.bottom && rect.bottom > pRect.top) {
      hitIds?.add(pKey);
      damagePlatform(ctx, pIdx, damage);
    }
  }
}

function damageWorldObjectsInRect(
  ctx: CombatContext,
  rect: { left: number; right: number; top: number; bottom: number },
  damage: number,
  hitIds?: Set<string>,
  source: RuntimeEntity | null = null,
  team?: TeamSide,
): void {
  for (let i = ctx.crates.length - 1; i >= 0; i--) {
    const crate = ctx.crates[i]!;
    if (hitIds?.has(crate.id)) continue;
    const cRect = getCenteredRect(crate.x, crate.y, crate.width, crate.height);
    if (rect.left < cRect.right && rect.right > cRect.left && rect.top < cRect.bottom && rect.bottom > cRect.top) {
      hitIds?.add(crate.id);
      damageCrate(ctx, crate, damage, source);
    }
  }

  if (ctx.secretDoor && ctx.secretDoor.active && !ctx.secretDoor.triggered) {
    if (!hitIds?.has(ctx.secretDoor.id)) {
      const dRect = getTopLeftRect(ctx.secretDoor.x, ctx.secretDoor.y, ctx.secretDoor.width, ctx.secretDoor.height);
      if (rect.left < dRect.right && rect.right > dRect.left && rect.top < dRect.bottom && rect.bottom > dRect.top) {
        hitIds?.add(ctx.secretDoor.id);
        damageSecretDoor(ctx, damage);
      }
    }
  }

  damagePropsAndScaffoldsInRect(ctx, rect, damage, hitIds, source, team);
}

export function stepActiveMelee(ctx: CombatContext, ent: RuntimeEntity, dtMs: number): void {
  if (!ent.flags.meleeActive) return;

  // Immediately interrupt active saw, drill dash, or flamer when stunned, flipped, or shielding.
  if (ent.flags.stunnedTimerMs > 0 || ent.flags.flipped || ent.flags.shielding) {
    ent.meleeTimerMs = 0;
    ent.flags.meleeActive = false;
    ent.flags.dashing = false;
    return;
  }

  ent.meleeTimerMs -= dtMs;
  const secondary = getSecondaryById(ent.blueprint.secondaryId);
  const profile = secondary.profile;
  const secRange = ent.stats.meleeRange;
  const secM1 = hasPartMilestone(ent.blueprint, 'secondary', 1);
  const secM2 = hasPartMilestone(ent.blueprint, 'secondary', 2);
  const dmgScale = ent.enemyMeta?.damageScale ?? 1;

  if (profile.meleeKind === 'saw') {
    ent.meleeTickAccumMs += dtMs;
    const sawKnock = Math.min(30, ent.stats.knockback * 0.15);
    while (ent.meleeTickAccumMs >= SAW_TICK_MS) {
      ent.meleeTickAccumMs -= SAW_TICK_MS;
      // Keep gentle forward pressure so the chainsaw stays locked onto its target.
      if (ent.facing * ent.vx < 160) {
        ent.vx += ent.facing * 45;
      }
      const tickDmg = (ent.stats.sawDps * (SAW_TICK_MS / 1000) + ent.stats.meleeDamage * 0.14) * dmgScale;
      const tempSet = new Set<string>();
      const reachLeft = ent.facing === 1 ? ent.x - 6 : ent.x - secRange;
      const reachRight = ent.facing === 1 ? ent.x + secRange : ent.x + 6;
      const hitbox = {
        left: reachLeft,
        right: reachRight,
        top: ent.y - 10,
        bottom: ent.y + ent.height + 8,
      };

      for (const target of ctx.entities) {
        if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
        const tRect = getCenteredRect(target.x, target.y, target.width, target.height);
        if (hitbox.left < tRect.right && hitbox.right > tRect.left && hitbox.top < tRect.bottom && hitbox.bottom > tRect.top) {
          if (target.flags.shielding) {
            drainShieldTimer(ctx, target, 110, 'SAW!');
          }
          const hitRes = applyDamageToEntity(ctx, target, tickDmg, ent, {
            knockX: ent.facing * sawKnock,
            knockY: -25,
            armorBypass: 0.25,
          });
          // Shred synergy tier 2: 8% melee lifesteal.
          if (hitRes.dealt > 0 && getSynergyTier(ent, 'shred') >= 2 && ent.alive && ent.hp < ent.maxHp) {
            ent.hp = Math.min(ent.maxHp, ent.hp + Math.max(1, Math.round(hitRes.dealt * 0.08)));
          }
          // Chainsaw Lv.3: lifesteal up to 9 HP per tick (capped at 26 per cast).
          if (secM1 && hitRes.dealt > 0 && ent.sawVampHealedThisCast < 26 && ent.hp < ent.maxHp) {
            const heal = Math.min(9, Math.max(1, Math.round(hitRes.dealt * 0.22)), 26 - ent.sawVampHealedThisCast);
            ent.hp = Math.min(ent.maxHp, ent.hp + heal);
            ent.sawVampHealedThisCast += heal;
            ctx.events.emitVfx('spark', ent.x, ent.y + ent.height * 0.35, {
              radius: 14,
              color: '#7ee081',
              intensity: 0.75,
            });
          }
          ctx.events.emitVfx('spark', (ent.x + target.x) * 0.5, target.y + target.height * 0.45, {
            radius: 20,
            color: '#ffd452',
            intensity: 1,
          });
        }
      }

      if (ctx.boss && ctx.boss.alive && ent.team === 'player') {
        const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
        if (hitbox.left < bRect.right && hitbox.right > bRect.left && hitbox.top < bRect.bottom && hitbox.bottom > bRect.top) {
          const bossHit = applyDamageToBoss(
            ctx,
            ctx.boss,
            tickDmg,
            ent,
            clamp(ent.x + ent.facing * 48, bRect.left, bRect.right),
            ent.y + ent.height * 0.45,
            0.25,
          );
          if (secM1 && bossHit.dealt > 0 && ent.sawVampHealedThisCast < 26 && ent.hp < ent.maxHp) {
            const heal = Math.min(9, Math.max(1, Math.round(bossHit.dealt * 0.22)), 26 - ent.sawVampHealedThisCast);
            ent.hp = Math.min(ent.maxHp, ent.hp + heal);
            ent.sawVampHealedThisCast += heal;
          }
        }
      }

      if (ent.isPlayer) {
        damageWorldObjectsInRect(ctx, hitbox, tickDmg * 1.4, tempSet, ent, ent.team);
      } else {
        damagePropsAndScaffoldsInRect(ctx, hitbox, tickDmg * 1.4, tempSet, ent, ent.team);
      }
    }
  } else if (profile.meleeKind === 'drill') {
    // Initial burst thrust + heavy shield-breaking impact (Lv.6 instant shatter + blast).
    executeSingleMeleeArc(ctx, ent, secRange, ent.stats.meleeDamage * dmgScale, {
      knockX: ent.facing * ent.stats.knockback,
      knockY: -180,
      stunMs: ctx.mode === 'pvp' ? 220 : 360,
      flip: false,
      armorBypass: secM2 ? 0.55 : 0.38,
      shieldDrainMs: secM2 ? 1400 : 700,
      drillBlast: secM2,
    });

    // Continuous auger drill sawDps multi-hit & ongoing shield pressure.
    ent.meleeTickAccumMs += dtMs;
    while (ent.meleeTickAccumMs >= SAW_TICK_MS) {
      ent.meleeTickAccumMs -= SAW_TICK_MS;
      const drillTickDmg = ent.stats.sawDps * (SAW_TICK_MS / 1000) * dmgScale;
      if (drillTickDmg <= 0) break;
      const reachLeft = ent.facing === 1 ? ent.x - 6 : ent.x - secRange;
      const reachRight = ent.facing === 1 ? ent.x + secRange : ent.x + 6;
      const hitbox = {
        left: reachLeft,
        right: reachRight,
        top: ent.y - 12,
        bottom: ent.y + ent.height + 10,
      };
      for (const target of ctx.entities) {
        if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
        const tRect = getCenteredRect(target.x, target.y, target.width, target.height);
        if (hitbox.left < tRect.right && hitbox.right > tRect.left && hitbox.top < tRect.bottom && hitbox.bottom > tRect.top) {
          if (target.flags.shielding) {
            drainShieldTimer(ctx, target, secM2 ? 1400 : 240, 'BREAK!');
          }
          const drillRes = applyDamageToEntity(ctx, target, drillTickDmg, ent, {
            knockX: ent.facing * 70,
            knockY: -35,
            armorBypass: secM2 ? 0.55 : 0.38,
          });
          if (drillRes.dealt > 0 && getSynergyTier(ent, 'shred') >= 2 && ent.alive && ent.hp < ent.maxHp) {
            ent.hp = Math.min(ent.maxHp, ent.hp + Math.max(1, Math.round(drillRes.dealt * 0.08)));
          }
          ctx.events.emitVfx('spark', (ent.x + target.x) * 0.5, target.y + target.height * 0.45, {
            radius: 18,
            color: secM2 ? '#6be7ff' : '#f2e8cf',
            intensity: 0.9,
          });
        }
      }
      if (ctx.boss && ctx.boss.alive && ent.team === 'player') {
        const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
        if (hitbox.left < bRect.right && hitbox.right > bRect.left && hitbox.top < bRect.bottom && hitbox.bottom > bRect.top) {
          applyDamageToBoss(
            ctx,
            ctx.boss,
            drillTickDmg,
            ent,
            clamp(ent.x + ent.facing * 52, bRect.left, bRect.right),
            ent.y + ent.height * 0.45,
            secM2 ? 0.55 : 0.38,
          );
        }
      }
      if (ent.isPlayer) {
        damageWorldObjectsInRect(ctx, hitbox, drillTickDmg * 1.4, new Set<string>(), ent, ent.team);
      } else {
        damagePropsAndScaffoldsInRect(ctx, hitbox, drillTickDmg * 1.4, new Set<string>(), ent, ent.team);
      }
    }
  } else if (profile.meleeKind === 'flamer') {
    ent.meleeTickAccumMs += dtMs;
    if (ent.meleeTickAccumMs >= FLAMER_HIT_COOLDOWN_MS) {
      ent.meleeTickAccumMs -= FLAMER_HIT_COOLDOWN_MS;
      spawnFlameCone(
        ctx,
        ent,
        ent.meleeAngle,
        secRange,
        ent.stats.meleeDamage * dmgScale,
        ent.stats.burnDps * dmgScale,
        secM1,
      );
    }
  }

  if (ent.meleeTimerMs <= 0) {
    ent.meleeTimerMs = 0;
    ent.flags.meleeActive = false;
    ent.flags.dashing = false;
  }
}

function triggerDrillShatterBlast(
  ctx: CombatContext,
  ent: RuntimeEntity,
  x: number,
  y: number,
  dmg: number,
): void {
  const radius = 85;
  ctx.events.emitVfx('explosion', x, y, {
    radius,
    color: '#6be7ff',
    secondaryColor: '#ffffff',
    intensity: 1.25,
  });
  ctx.events.emitAudio('explosion_sm', { volume: 0.72, pitch: 1.15 });
  ctx.requestCameraShake(7);
  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
    const dist = Math.hypot(target.x - x, target.y + target.height * 0.5 - y);
    if (dist <= radius + Math.max(target.width, target.height) * 0.35) {
      applyDamageToEntity(ctx, target, dmg, ent, {
        armorBypass: 0.65,
        knockX: (target.x >= x ? 1 : -1) * 180,
        knockY: -160,
        stunMs: 240,
      });
    }
  }
}

function triggerChainLightning(
  ctx: CombatContext,
  source: RuntimeEntity | null,
  sourceTeam: TeamSide,
  fromX: number,
  fromY: number,
  excludeId: string,
  damage: number,
): void {
  let bestTarget: RuntimeEntity | null = null;
  let bestDist = 220;
  for (const cand of ctx.entities) {
    if (!cand.alive || cand.id === excludeId || !isHostileTeam(sourceTeam, cand.team)) continue;
    const d = Math.hypot(cand.x - fromX, cand.y + cand.height * 0.45 - fromY);
    if (d <= bestDist) {
      bestDist = d;
      bestTarget = cand;
    }
  }
  if (bestTarget) {
    const tx = bestTarget.x;
    const ty = bestTarget.y + bestTarget.height * 0.45;
    if (bestTarget.flags.shielding) {
      drainShieldTimer(ctx, bestTarget, 220, 'ARC!');
    }
    applyDamageToEntity(ctx, bestTarget, damage, source, {
      armorBypass: 0.4,
      textLabel: `电弧 ${Math.max(1, Math.round(damage))}`,
    });
    ctx.events.emitVfx('lightning', fromX, fromY, {
      dx: tx - fromX,
      dy: ty - fromY,
      color: '#6be7ff',
      intensity: 1,
      durationMs: 180,
    });
    return;
  }
  // Fall back to Boss if chaining from a nearby minion.
  if (ctx.boss && ctx.boss.alive && ctx.boss.id !== excludeId && isHostileTeam(sourceTeam, 'boss')) {
    const d = Math.hypot(ctx.boss.x - fromX, ctx.boss.y + ctx.boss.height * 0.5 - fromY);
    if (d <= 240) {
      applyDamageToBoss(ctx, ctx.boss, damage, source, ctx.boss.x, ctx.boss.y + ctx.boss.height * 0.5, 0.4);
      ctx.events.emitVfx('lightning', fromX, fromY, {
        dx: ctx.boss.x - fromX,
        dy: ctx.boss.y + ctx.boss.height * 0.5 - fromY,
        color: '#6be7ff',
        intensity: 1,
        durationMs: 180,
      });
    }
  }
}

function triggerHookNova(
  ctx: CombatContext,
  puller: RuntimeEntity | null,
  sourceTeam: TeamSide,
  x: number,
  y: number,
): void {
  // Refund +2 primary magazine rounds (NEVER touch reserveAmmo).
  if (puller && puller.alive) {
    puller.ammo = Math.min(puller.maxAmmo, puller.ammo + 2);
  }
  const radius = 110;
  ctx.events.emitVfx('shockwave', x, y, {
    radius,
    color: '#5ee3ff',
    intensity: 1.2,
    durationMs: 280,
  });
  ctx.events.emitVfx('lightning', x - 34, y, {
    dx: 68,
    dy: 0,
    color: '#aefaff',
    intensity: 1.1,
    durationMs: 200,
  });
  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(sourceTeam, target.team)) continue;
    const dist = Math.hypot(target.x - x, target.y + target.height * 0.5 - y);
    if (dist <= radius + Math.max(target.width, target.height) * 0.3) {
      applyDamageToEntity(ctx, target, 28, puller, {
        armorBypass: 0.35,
        stunMs: 320,
        textLabel: '磁暴 28',
      });
    }
  }
}

function tryFlamerDetonate(
  ctx: CombatContext,
  source: RuntimeEntity | null,
  sourceTeam: TeamSide,
  targetId: string,
  x: number,
  y: number,
  isBurning: boolean,
): void {
  if (!isBurning || !source) return;
  if (source.blueprint.secondaryId !== 'secondary_flamer' || !hasPartMilestone(source.blueprint, 'secondary', 2)) {
    return;
  }
  if ((source.flamerDetonateCooldowns.get(targetId) ?? 0) > 0) return;
  source.flamerDetonateCooldowns.set(targetId, 450);
  const radius = 90;
  ctx.events.emitVfx('explosion', x, y, {
    radius,
    color: '#ff5f24',
    secondaryColor: '#ffe066',
    intensity: 1.25,
  });
  ctx.events.emitVfx('hit_text', x, y - 22, {
    text: 'IGNITE!',
    color: '#ffe066',
    intensity: 1.3,
  });
  ctx.events.emitAudio('explosion_sm', { volume: 0.78, pitch: 0.96 });
  ctx.requestCameraShake(6);
  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(sourceTeam, target.team)) continue;
    const d = Math.hypot(target.x - x, target.y + target.height * 0.5 - y);
    if (d <= radius + Math.max(target.width, target.height) * 0.35) {
      if (target.flags.shielding) {
        drainShieldTimer(ctx, target, 160, 'MELT!');
      }
      applyDamageToEntity(ctx, target, 44, source, {
        armorBypass: 0.35,
        knockY: -120,
      });
    }
  }
  if (ctx.boss && ctx.boss.alive && isHostileTeam(sourceTeam, 'boss')) {
    const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
    if (circleIntersectsRect(x, y, radius, bRect)) {
      applyDamageToBoss(ctx, ctx.boss, 44, source, x, y, 0.35);
    }
  }
}

export function stepShield(
  ctx: CombatContext,
  ent: RuntimeEntity,
  input: InputState,
  dtMs: number,
): void {
  if (!ctx.hasShieldRule || ent.maxShieldCharges <= 0) {
    ent.flags.shielding = false;
    ent.shieldActiveTimerMs = 0;
    ent.shieldElapsedMs = 0;
    ent.shieldCharges = 0;
    ent.shieldCooldownProgress = 0;
    ent.shieldInputPrev = input.shield;
    return;
  }

  if (ent.shieldCooldownMs > 0) {
    ent.shieldCooldownMs = Math.max(0, ent.shieldCooldownMs - dtMs);
  }
  const shieldCooldownBase = (ctx.partyMode ? PVP_PARTY_RULES : PVP_RULES).shieldCooldownMs;
  ent.shieldCooldownProgress =
    shieldCooldownBase > 0
      ? clamp(1 - ent.shieldCooldownMs / shieldCooldownBase, 0, 1)
      : 1;

  if (ent.flags.shielding) {
    ent.shieldActiveTimerMs -= dtMs;
    ent.shieldElapsedMs += dtMs;
    ent.flags.shieldTimerMs = Math.max(0, ent.shieldActiveTimerMs);
    if (ent.shieldActiveTimerMs <= 0) {
      ent.shieldActiveTimerMs = 0;
      ent.shieldElapsedMs = 0;
      ent.flags.shieldTimerMs = 0;
      ent.flags.shielding = false;
      ctx.events.emitVfx('shield_break', ent.x, ent.y + ent.height * 0.5, {
        radius: 52,
        color: '#6be7ff',
      });
      ctx.events.emitAudio('shield_break', { volume: 0.55 });
    }
  }

  const risingEdge = input.shield && !ent.shieldInputPrev;
  ent.shieldInputPrev = input.shield;

  // Strictly consume 1 non-regenerable charge; forbid shielding while stunned or flipped.
  if (
    risingEdge &&
    ent.alive &&
    ent.shieldCharges > 0 &&
    !ent.flags.shielding &&
    ent.shieldCooldownMs <= 0 &&
    ent.flags.stunnedTimerMs <= 0 &&
    !ent.flags.flipped
  ) {
    ent.shieldCharges -= 1;
    ent.flags.shielding = true;
    const shieldDurationMs = ctx.partyMode ? PVP_PARTY_RULES.shieldDurationMs : SHIELD_DURATION_MS;
    ent.shieldActiveTimerMs = shieldDurationMs;
    ent.shieldElapsedMs = 0;
    ent.flags.shieldTimerMs = shieldDurationMs;
    // Dome Lv.6: -22% shield cooldown in PVP.
    const domeCore =
      ent.blueprint.hullId === 'hull_dome' && hasPartMilestone(ent.blueprint, 'hull', 2);
    ent.shieldCooldownMs = Math.round(shieldCooldownBase * (domeCore ? 0.78 : 1));
    ent.shieldCooldownProgress = 0;

    // Opening shield immediately cancels any ongoing melee/dash.
    ent.meleeTimerMs = 0;
    ent.flags.meleeActive = false;
    ent.flags.dashing = false;

    if (ent.isPlayer) {
      ctx.stats.shieldsUsed += 1;
    } else if (ent.team === 'p2') {
      ctx.stats.p2ShieldsUsed = (ctx.stats.p2ShieldsUsed ?? 0) + 1;
    }

    ctx.events.emitAudio('shield_up', { volume: 0.72 });
    ctx.events.emitVfx('shockwave', ent.x, ent.y + ent.height * 0.5, {
      radius: SHIELD_SHOCKWAVE_RADIUS,
      color: '#6be7ff',
      intensity: 1,
      durationMs: 280,
    });

    // Short-range defensive knockback shockwave (does not penetrate already-shielding opponents).
    for (const target of ctx.entities) {
      if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
      if (target.flags.shielding) continue;
      const dx = target.x - ent.x;
      const dy = target.y + target.height * 0.5 - (ent.y + ent.height * 0.5);
      const dist = Math.hypot(dx, dy);
      if (dist <= SHIELD_SHOCKWAVE_RADIUS) {
        const pushDir = dx >= 0 ? 1 : -1;
        applyKnockback(target, pushDir * 320, -140, 260, false);
      }
    }
  }
}

export function stepEntityTimers(ctx: CombatContext, ent: RuntimeEntity, dtMs: number): void {
  const dtSec = dtMs / 1000;
  if (ent.fireCooldownMs > 0) ent.fireCooldownMs = Math.max(0, ent.fireCooldownMs - dtMs);
  if (ent.meleeCooldownMs > 0) ent.meleeCooldownMs = Math.max(0, ent.meleeCooldownMs - dtMs);
  ent.meleeCooldownProgress =
    ent.stats.meleeCooldownMs > 0
      ? clamp(1 - ent.meleeCooldownMs / ent.stats.meleeCooldownMs, 0, 1)
      : 1;

  // Weapon heat dissipation (turbo mayhem locks heat at 0).
  if (ctx.turboMayhemActive) {
    ent.weaponHeat = 0;
  } else if (ent.weaponHeat > 0) {
    const coolRate = ent.fireCooldownMs > 0 ? 0.22 : 0.48;
    ent.weaponHeat = Math.max(0, ent.weaponHeat - coolRate * dtSec);
  }

  // Per-target flamer hit & detonation cooldowns.
  if (ent.meleeHitCooldowns.size > 0) {
    for (const [key, remaining] of ent.meleeHitCooldowns) {
      const next = remaining - dtMs;
      if (next <= 0) ent.meleeHitCooldowns.delete(key);
      else ent.meleeHitCooldowns.set(key, next);
    }
  }
  if (ent.flamerDetonateCooldowns.size > 0) {
    for (const [key, remaining] of ent.flamerDetonateCooldowns) {
      const next = remaining - dtMs;
      if (next <= 0) ent.flamerDetonateCooldowns.delete(key);
      else ent.flamerDetonateCooldowns.set(key, next);
    }
  }

  if (ent.dodgeCooldownMs > 0) ent.dodgeCooldownMs = Math.max(0, ent.dodgeCooldownMs - dtMs);
  if (ent.dodgeCounterTimerMs > 0) ent.dodgeCounterTimerMs = Math.max(0, ent.dodgeCounterTimerMs - dtMs);
  if (ent.viperStrikeCooldownMs > 0) ent.viperStrikeCooldownMs = Math.max(0, ent.viperStrikeCooldownMs - dtMs);
  if (ent.omniDriftCooldownMs > 0) ent.omniDriftCooldownMs = Math.max(0, ent.omniDriftCooldownMs - dtMs);
  if (ent.chainProcCooldownMs > 0) ent.chainProcCooldownMs = Math.max(0, ent.chainProcCooldownMs - dtMs);
  if (ent.critHealCooldownMs > 0) ent.critHealCooldownMs = Math.max(0, ent.critHealCooldownMs - dtMs);
  if (ent.comboGainCooldownMs > 0) ent.comboGainCooldownMs = Math.max(0, ent.comboGainCooldownMs - dtMs);
  if (ent.sawSlamCooldownMs > 0) ent.sawSlamCooldownMs = Math.max(0, ent.sawSlamCooldownMs - dtMs);
  if (ent.postMeleeBuffTimerMs > 0) {
    ent.postMeleeBuffTimerMs = Math.max(0, ent.postMeleeBuffTimerMs - dtMs);
    if (ent.postMeleeBuffTimerMs <= 0) {
      ent.postMeleeDamageReady = false;
    }
  }

  // Bastion Lv.6: out-of-combat self-repair after 4000ms without taking damage.
  ent.outOfCombatTimerMs += dtMs;
  if (
    ent.alive &&
    ent.hp < ent.maxHp &&
    ent.blueprint.hullId === 'hull_bastion' &&
    hasPartMilestone(ent.blueprint, 'hull', 2) &&
    ent.outOfCombatTimerMs >= 4000
  ) {
    ent.bastionRegenAccumMs += dtMs;
    if (ent.bastionRegenAccumMs >= 1000) {
      ent.bastionRegenAccumMs -= 1000;
      const healRate = ctx.mode === 'pvp' ? 0.022 : 0.035;
      const heal = Math.max(2, Math.round(ent.maxHp * healRate));
      ent.hp = Math.min(ent.maxHp, ent.hp + heal);
      ctx.events.emitVfx('hit_text', ent.x, ent.y - 18, {
        text: `+${heal}`,
        color: '#6ef58f',
        intensity: 0.72,
      });
    }
  } else {
    ent.bastionRegenAccumMs = 0;
  }

  if (ent.flags.invulnTimerMs > 0) ent.flags.invulnTimerMs = Math.max(0, ent.flags.invulnTimerMs - dtMs);
  if (ent.flags.stunnedTimerMs > 0) ent.flags.stunnedTimerMs = Math.max(0, ent.flags.stunnedTimerMs - dtMs);
  if (ent.flags.overchargeTimerMs > 0) ent.flags.overchargeTimerMs = Math.max(0, ent.flags.overchargeTimerMs - dtMs);
  if (ent.flags.rapidFireTimerMs > 0) ent.flags.rapidFireTimerMs = Math.max(0, ent.flags.rapidFireTimerMs - dtMs);
  if (ent.hazardInvulnMs > 0) ent.hazardInvulnMs = Math.max(0, ent.hazardInvulnMs - dtMs);

  if (ent.hookedTimerMs > 0) {
    ent.hookedTimerMs = Math.max(0, ent.hookedTimerMs - dtMs);
    if (ent.hookedTimerMs <= 0) {
      ent.flags.hooked = false;
      ent.hookSourceId = null;
    }
  }

  if (ent.comboTimerMs > 0) {
    ent.comboTimerMs -= dtMs;
    if (ent.comboTimerMs <= 0) {
      ent.comboCount = 0;
      ent.comboTimerMs = 0;
      ent.comboDmgAccum = 0;
    }
  }

  if (ent.flags.burningTimerMs > 0) {
    ent.flags.burningTimerMs = Math.max(0, ent.flags.burningTimerMs - dtMs);
    ent.burnTickAccumMs += dtMs;
    while (ent.burnTickAccumMs >= BURN_TICK_MS && ent.alive) {
      ent.burnTickAccumMs -= BURN_TICK_MS;
      const dmg = Math.max(1, ent.burnDpsActive * (BURN_TICK_MS / 1000));
      const burnSource = ent.burnSourceId
        ? (ctx.entities.find((e) => e.id === ent.burnSourceId) ?? null)
        : null;
      applyDamageToEntity(ctx, ent, dmg, burnSource, {
        armorBypass: 0.5,
        ignoreInvuln: false,
        isBurn: true,
        sourceTeam: ent.burnSourceTeam ?? undefined,
      });
      ctx.events.emitVfx('flame', ent.x, ent.y + ent.height * 0.35, {
        radius: 18,
        color: '#ff5f24',
        durationMs: 200,
      });
    }
    if (ent.flags.burningTimerMs <= 0) {
      ent.burnDpsActive = 0;
      ent.burnTickAccumMs = 0;
      ent.burnSourceId = null;
      ent.burnSourceTeam = null;
    }
  }

  stepAmmoRegen(ent, dtMs, ctx.mode, ctx.partyMode, ctx.turboMayhemActive);
}

export function damageCrate(
  ctx: CombatContext,
  crate: { id: string; x: number; y: number; width: number; height: number; hp: number; hitFlash: number; guaranteed?: string },
  damage: number,
  source?: RuntimeEntity | null,
): boolean {
  const idx = ctx.crates.findIndex((c) => c.id === crate.id);
  if (idx < 0) return false;
  const target = ctx.crates[idx]!;
  target.hp -= damage;
  target.hitFlash = 1;
  ctx.events.emitVfx('spark', target.x, target.y + target.height * 0.5, { radius: 12, intensity: 0.55 });
  if (target.hp <= 0) {
    ctx.crates.splice(idx, 1);
    if (ctx.partyMode && source?.team === 'p2') {
      ctx.stats.p2CratesBroken = (ctx.stats.p2CratesBroken ?? 0) + 1;
    } else {
      ctx.stats.cratesBroken += 1;
    }
    ctx.events.emitVfx('crate_break', target.x, target.y + target.height * 0.5, {
      radius: 42,
      intensity: 1,
    });
    ctx.events.emitAudio('crate_break', { volume: 0.72 });
    ctx.onCrateBroken?.(target, source ?? null);
    return true;
  }
  return false;
}

export function damageSecretDoor(ctx: CombatContext, damage: number): boolean {
  const door = ctx.secretDoor;
  if (!door || !door.active || door.triggered) return false;
  door.hp -= damage;
  door.hitFlash = 1;
  ctx.events.emitVfx('spark', door.x + door.width / 2, door.y + door.height * 0.5, {
    radius: 18,
    color: '#ffe066',
    intensity: 0.9,
  });
  ctx.events.emitAudio('hit_armor', { volume: 0.55, pitch: 1.25 });
  if (door.hp <= 0) {
    ctx.onSecretDoorBroken?.(door);
    return true;
  }
  return false;
}

function spawnSubmunitions(
  ctx: CombatContext,
  proj: RuntimeProjectile,
  x: number,
  y: number,
  excludeTargetId?: string,
): void {
  if (proj.isSubmunition || !proj.splitKind) return;
  if (proj.splitKind === 'howitzer_frag') {
    // Directional forward fan of 3 high-velocity AP shrapnel flechettes sweeping behind the target.
    const baseAngle = Math.atan2(proj.vy, proj.vx);
    const fanAngles = [-0.24, 0, 0.24];
    const fragSpeed = 760;
    for (const offset of fanAngles) {
      const a = baseAngle + offset;
      ctx.projectiles.push({
        id: ctx.nextProjectileId(),
        ownerId: proj.ownerId,
        sourceRefId: proj.sourceRefId,
        team: proj.team,
        ownerTeam: proj.ownerTeam,
        kind: 'bullet',
        x,
        y,
        prevX: x,
        prevY: y,
        vx: Math.cos(a) * fragSpeed,
        vy: Math.sin(a) * fragSpeed,
        radius: 4.5,
        angle: a,
        damage: proj.damage * 0.22,
        blastRadius: 0,
        color: '#ffba42',
        ageMs: 0,
        maxLifeMs: 380,
        piercing: false,
        gravityScale: 0.12,
        trail: [{ x, y }],
        hitIds: excludeTargetId ? new Set<string>([excludeTargetId]) : new Set<string>(),
        armorBypass: Math.max(proj.armorBypass, 0.25),
        knockback: 80,
        pullForce: 0,
        isSubmunition: true,
        volleyId: proj.volleyId,
        igniteOnBlast: proj.igniteOnBlast,
        blastBurnDps: proj.blastBurnDps,
      });
    }
    ctx.events.emitVfx('spark', x, y, {
      angle: baseAngle,
      radius: 26,
      color: '#ffba42',
      intensity: 1.1,
    });
  } else if (proj.splitKind === 'mortar_cluster') {
    // Airburst drops 3 diving cluster bomblets fanning down over the target zone.
    const spreadVx = [proj.vx * 0.82 - 45, proj.vx, proj.vx * 1.18 + 45];
    const baseVy = Math.max(60, proj.vy + 45);
    for (const vx of spreadVx) {
      ctx.projectiles.push({
        id: ctx.nextProjectileId(),
        ownerId: proj.ownerId,
        sourceRefId: proj.sourceRefId,
        team: proj.team,
        ownerTeam: proj.ownerTeam,
        kind: 'mortar',
        x,
        y,
        prevX: x,
        prevY: y,
        vx,
        vy: baseVy,
        radius: 6.5,
        angle: Math.atan2(baseVy, vx),
        damage: proj.damage * 0.56,
        blastRadius: 86,
        color: '#ff7034',
        ageMs: 0,
        maxLifeMs: 2200,
        piercing: false,
        gravityScale: 1.35,
        trail: [{ x, y }],
        hitIds: new Set<string>(),
        armorBypass: proj.armorBypass,
        knockback: 130,
        pullForce: 0,
        isSubmunition: true,
        volleyId: proj.volleyId,
        concussionStunMs: proj.concussionStunMs,
      });
    }
  }
}

function triggerBlast(
  ctx: CombatContext,
  proj: RuntimeProjectile,
  x: number,
  y: number,
  excludeTargetId?: string,
): void {
  const radius = proj.blastRadius;
  const source = ctx.entities.find((e) => e.id === proj.ownerId) ?? null;
  ctx.events.emitVfx('explosion', x, y, {
    radius: Math.max(26, radius),
    color: proj.kind === 'plasma' ? '#4cf3ff' : proj.kind === 'party_rocket' ? proj.color : '#ff7b29',
    secondaryColor: '#ffe066',
    intensity: radius >= 80 ? 1.25 : 0.95,
  });
  if (proj.igniteOnBlast || proj.concussionStunMs || proj.singularityRadius) {
    ctx.events.emitVfx('shockwave', x, y, {
      radius: Math.max(radius * 1.1, proj.singularityRadius ?? 0),
      color: proj.singularityRadius ? '#7be3f6' : '#ffae38',
      intensity: 1.15,
      durationMs: 280,
    });
  }
  ctx.events.emitAudio(radius >= 65 ? 'explosion_lg' : 'explosion_sm', {
    volume: radius >= 65 ? 0.72 : 0.48,
  });
  if (radius >= 65) {
    ctx.requestCameraShake(Math.min(9, radius * 0.08));
  }

  if (radius <= 0) return;

  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(proj.team, target.team)) continue;
    if (proj.hitIds.has(target.id)) continue;
    const dist = Math.hypot(target.x - x, target.y + target.height * 0.5 - y);
    if (dist <= radius + Math.max(target.width, target.height) * 0.35) {
      const falloff = clamp(
        1 - (dist / (radius + 45)) * 0.55,
        proj.kind === 'mortar' ? 0.64 : 0.38,
        1,
      );
      const dir = target.x >= x ? 1 : -1;
      applyDamageToEntity(ctx, target, proj.damage * falloff, source, {
        armorBypass: proj.armorBypass,
        knockX: dir * proj.knockback * falloff,
        knockY:
          proj.kind === 'mortar'
            ? -260 * falloff
            : proj.concussionStunMs
              ? -220 * falloff
              : -120 * falloff,
        stunMs: proj.concussionStunMs,
        volleyId: proj.volleyId,
        pelletScale: proj.pelletScale,
      });
      if (proj.cryoSlowMs && proj.cryoSlowMs > 0 && !target.flags.shielding) {
        target.cryoSlowTimerMs = Math.max(target.cryoSlowTimerMs, proj.cryoSlowMs);
        target.flags.chilled = true;
        ctx.events.emitVfx('cryo_burst', target.x, target.y + target.height * 0.4, {
          radius: 36,
          color: '#6be7ff',
          intensity: 0.75,
          durationMs: 220,
        });
        ctx.events.emitAudio('cryo_hit', { volume: 0.55 });
      }
      if (proj.igniteOnBlast && !target.flags.shielding) {
        target.flags.burningTimerMs = Math.max(target.flags.burningTimerMs, 2200);
        target.burnDpsActive = Math.max(target.burnDpsActive, proj.blastBurnDps ?? 18);
        target.burnSourceId = proj.ownerId;
        target.burnSourceTeam = proj.team;
      }
    }
  }

  // Plasma Lv.6 singularity pulls nearby enemies inward toward blast center.
  if (proj.singularityRadius && proj.singularityRadius > 0) {
    for (const target of ctx.entities) {
      if (!target.alive || !isHostileTeam(proj.team, target.team) || target.flags.shielding) continue;
      const dx = x - target.x;
      const dy = y - (target.y + target.height * 0.5);
      const dist = Math.hypot(dx, dy);
      if (dist > 8 && dist <= proj.singularityRadius) {
        const pull = (1 - dist / proj.singularityRadius) * 290;
        target.vx += (dx / dist) * pull;
        target.vy += (dy / dist) * pull * 0.35;
      }
    }
  }

  if (ctx.boss && ctx.boss.alive && isHostileTeam(proj.team, 'boss') && !proj.hitIds.has(ctx.boss.id)) {
    const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
    if (circleIntersectsRect(x, y, radius, bRect)) {
      applyDamageToBoss(ctx, ctx.boss, proj.damage * 0.9, source, x, y, proj.armorBypass, false, proj.volleyId);
      if (proj.igniteOnBlast) {
        ctx.boss.burnTimerMs = Math.max(ctx.boss.burnTimerMs, 2200);
        ctx.boss.burnDpsActive = Math.max(ctx.boss.burnDpsActive, proj.blastBurnDps ?? 18);
        ctx.boss.burnSourceId = proj.ownerId;
        ctx.boss.burnSourceTeam = proj.team;
      }
    }
  }

  const blastBox = { left: x - radius, right: x + radius, top: y - radius, bottom: y + radius };
  if (proj.team === 'player' || (ctx.partyMode && proj.team === 'p2')) {
    damageWorldObjectsInRect(ctx, blastBox, proj.damage * 0.85, proj.hitIds, source, proj.team);
  } else {
    damagePropsAndScaffoldsInRect(ctx, blastBox, proj.damage * 0.85, proj.hitIds, source, proj.team);
  }

  // Spawn Howitzer Lv.3 directional frag or Mortar Lv.3 fallback cluster submunitions (non-recursive).
  spawnSubmunitions(ctx, proj, x, y, excludeTargetId);
}

function projectileHitsRect(
  proj: RuntimeProjectile,
  rect: { left: number; right: number; top: number; bottom: number; cx: number; cy: number },
  useSweep: boolean,
): number | null {
  if (useSweep) {
    const expanded = {
      left: rect.left - proj.radius,
      right: rect.right + proj.radius,
      top: rect.top - proj.radius,
      bottom: rect.bottom + proj.radius,
    };
    return segmentIntersectsRect(proj.prevX, proj.prevY, proj.x, proj.y, expanded);
  }
  return circleIntersectsRect(proj.x, proj.y, proj.radius, rect) ? 1 : null;
}

function triggerAnvilImpact(
  ctx: CombatContext,
  proj: RuntimeProjectile,
  x: number,
  y: number,
): void {
  const radius = Math.max(135, proj.blastRadius);
  const source = ctx.entities.find((e) => e.id === proj.ownerId) ?? null;
  ctx.events.emitVfx('explosion', x, y, {
    radius: radius * 0.9,
    color: '#ffe066',
    secondaryColor: '#ff7034',
    intensity: 1.45,
  });
  ctx.events.emitVfx('shockwave', x, y, {
    radius,
    color: '#ffe066',
    intensity: 1.35,
    durationMs: 320,
  });
  ctx.events.emitVfx('debris', x, y - 6, {
    radius: radius * 0.55,
    intensity: 1.15,
  });
  ctx.events.emitVfx('hit_text', x, y - 34, {
    text: '100T砸扁!',
    color: '#ffe066',
    intensity: 1.5,
  });
  ctx.events.emitAudio('party_anvil', { volume: 0.92 });
  ctx.requestCameraShake(12);

  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(proj.team, target.team)) continue;
    const dist = Math.hypot(target.x - x, target.y + target.height * 0.5 - y);
    if (dist <= radius + Math.max(target.width, target.height) * 0.35 * target.sizeScale) {
      const dir = target.x >= x ? 1 : -1;
      applyDamageToEntity(ctx, target, proj.damage, source, {
        armorBypass: proj.armorBypass,
        knockX: dir * 240,
        knockY: -260,
        stunMs: 360,
        flip: true,
      });
    }
  }
}

export function stepProjectiles(ctx: CombatContext, dtSec: number): boolean {
  const dtMs = dtSec * 1000;

  for (let i = ctx.projectiles.length - 1; i >= 0; i--) {
    const proj = ctx.projectiles[i];
    if (!proj) continue;
    proj.ageMs += dtMs;
    const stepIdx = ctx.projectiles.indexOf(proj);
    if (stepIdx < 0) continue;

    // Party anvil: hover trembling overhead, then slam downward hard!
    if (proj.kind === 'party_anvil') {
      if (proj.anvilHoverMs !== undefined && proj.anvilHoverMs > 0) {
        proj.anvilHoverMs = Math.max(0, proj.anvilHoverMs - dtMs);
        const baseX = proj.anvilTargetX ?? proj.x;
        proj.x = baseX + Math.sin(proj.ageMs * 0.08) * 3;
        proj.vy = 0;
        proj.prevX = proj.x;
        proj.prevY = proj.y;
        continue;
      }
      proj.prevX = proj.x;
      proj.prevY = proj.y;
      proj.x = proj.anvilTargetX ?? proj.x;
      proj.vy = Math.min(1150, proj.vy + GRAVITY * 2.1 * dtSec);
      proj.y += proj.vy * dtSec;
      if (proj.trail) {
        proj.trail.push({ x: proj.x, y: proj.y });
        if (proj.trail.length > 6) proj.trail.shift();
      }

      let impacted = false;
      for (const target of ctx.entities) {
        if (!target.alive || !isHostileTeam(proj.team, target.team)) continue;
        const tw = target.width * target.sizeScale;
        const th = target.height * target.sizeScale;
        const tRect = getCenteredRect(target.x, target.y + target.height - th, tw, th);
        if (projectileHitsRect(proj, tRect, true) !== null) {
          triggerAnvilImpact(ctx, proj, proj.x, proj.y);
          impacted = true;
          break;
        }
      }
      if (!impacted) {
        for (const plat of ctx.platforms) {
          if (plat.broken) continue;
          if (proj.x + proj.radius < plat.x || proj.x - proj.radius > plat.x + plat.width) continue;
          const surfY = getPlatformSurfaceY(plat, proj.x);
          if (proj.prevY + proj.radius <= surfY + 12 && proj.y + proj.radius >= surfY) {
            proj.y = surfY - proj.radius;
            triggerAnvilImpact(ctx, proj, proj.x, proj.y);
            impacted = true;
            break;
          }
        }
      }
      if (!impacted && proj.y + proj.radius >= (proj.anvilGroundY ?? ctx.bounds.groundY)) {
        proj.y = (proj.anvilGroundY ?? ctx.bounds.groundY) - proj.radius;
        triggerAnvilImpact(ctx, proj, proj.x, proj.y);
        impacted = true;
      }
      if (impacted || proj.ageMs >= proj.maxLifeMs) {
        const removeIdx = ctx.projectiles.indexOf(proj);
        if (removeIdx >= 0) ctx.projectiles.splice(removeIdx, 1);
      }
      continue;
    }

    // Decay per-target bounce hit cooldowns for disco balls.
    if (proj.partyBounceCooldowns && proj.partyBounceCooldowns.size > 0) {
      for (const [key, rem] of proj.partyBounceCooldowns) {
        const next = rem - dtMs;
        if (next <= 0) proj.partyBounceCooldowns.delete(key);
        else proj.partyBounceCooldowns.set(key, next);
      }
    }

    if (proj.ageMs >= proj.maxLifeMs) {
      if (
        proj.kind === 'mortar' ||
        proj.kind === 'shell' ||
        proj.kind === 'boss_missile' ||
        proj.kind === 'missile' ||
        proj.kind === 'party_rocket' ||
        proj.kind === 'cryo_orb'
      ) {
        triggerBlast(ctx, proj, proj.x, proj.y);
      }
      const removeIdx = ctx.projectiles.indexOf(proj);
      if (removeIdx >= 0) ctx.projectiles.splice(removeIdx, 1);
      continue;
    }

    // Smooth homing missile steering toward closest living hostile entity or Boss.
    if (proj.homingStrength && proj.homingStrength > 0 && proj.ageMs >= 90) {
      let tx: number | null = null;
      let ty = 0;
      let bestDist = 660;
      for (const cand of ctx.entities) {
        if (!cand.alive || !isHostileTeam(proj.team, cand.team)) continue;
        const d = Math.hypot(cand.x - proj.x, cand.y + cand.height * 0.45 - proj.y);
        if (d < bestDist) {
          bestDist = d;
          tx = cand.x;
          ty = cand.y + cand.height * 0.45;
        }
      }
      if (tx === null && ctx.boss && ctx.boss.alive && isHostileTeam(proj.team, 'boss')) {
        const d = Math.hypot(ctx.boss.x - proj.x, ctx.boss.y + ctx.boss.height * 0.45 - proj.y);
        if (d < 780) {
          tx = ctx.boss.x;
          ty = ctx.boss.y + ctx.boss.height * 0.45;
        }
      }
      if (tx !== null) {
        const curSpeed = Math.max(380, Math.hypot(proj.vx, proj.vy));
        const curAngle = Math.atan2(proj.vy, proj.vx);
        const targetAngle = Math.atan2(ty - proj.y, tx - proj.x);
        let diff = targetAngle - curAngle;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        const maxTurn = proj.homingStrength * dtSec;
        const nextAngle = curAngle + clamp(diff, -maxTurn, maxTurn);
        proj.vx = Math.cos(nextAngle) * curSpeed;
        proj.vy = Math.sin(nextAngle) * curSpeed;
      }
    }

    const prevVy = proj.vy;
    proj.prevX = proj.x;
    proj.prevY = proj.y;
    proj.vy += GRAVITY * proj.gravityScale * dtSec;
    proj.x += proj.vx * dtSec;
    proj.y += proj.vy * dtSec;
    proj.angle = Math.atan2(proj.vy, proj.vx);

    // Mortar Lv.3 airburst: split into 3 diving cluster bomblets right at trajectory apex.
    if (
      proj.splitKind === 'mortar_cluster' &&
      !proj.isSubmunition &&
      prevVy < 0 &&
      proj.vy >= 0
    ) {
      ctx.events.emitVfx('explosion', proj.x, proj.y, {
        radius: 44,
        color: '#ff7034',
        secondaryColor: '#fff08a',
        intensity: 1.05,
      });
      ctx.events.emitVfx('hit_text', proj.x, proj.y - 16, {
        text: 'AIRBURST!',
        color: '#ffbd59',
        intensity: 1.0,
      });
      ctx.events.emitAudio('explosion_sm', { volume: 0.65, pitch: 1.12 });
      spawnSubmunitions(ctx, proj, proj.x, proj.y);
      const airIdx = ctx.projectiles.indexOf(proj);
      if (airIdx >= 0) ctx.projectiles.splice(airIdx, 1);
      continue;
    }

    const stepDist = Math.hypot(proj.x - proj.prevX, proj.y - proj.prevY);
    const useSweep = proj.kind === 'rail' || stepDist > proj.radius * 1.5;

    if (proj.trail) {
      proj.trail.push({ x: proj.x, y: proj.y });
      if (proj.trail.length > 6) proj.trail.shift();
    }

    const source = ctx.entities.find((e) => e.id === proj.ownerId) ?? null;
    let shouldRemove = false;

    // Out of horizontal world bounds (allow high-arc mortar rounds to soar well above viewport).
    const minTopY = proj.kind === 'mortar' ? -950 : -260;
    if (proj.kind === 'disco_ball' && proj.y - proj.radius < 24) {
      proj.y = 24 + proj.radius;
      proj.vy = Math.abs(proj.vy);
      proj.angle = Math.atan2(proj.vy, proj.vx);
      ctx.events.emitAudio('party_boing', { volume: 0.36, pitch: 1.3 });
    } else if (proj.x < -80 || proj.x > ctx.bounds.worldWidth + 80 || proj.y < minTopY) {
      const removeIdx = ctx.projectiles.indexOf(proj);
      if (removeIdx >= 0) ctx.projectiles.splice(removeIdx, 1);
      continue;
    }

    // Steel left/right wall collisions (skip right wall when PVE zone exit is unlocked).
    const hitLeftWall = proj.x - proj.radius <= ctx.bounds.wallInset;
    const hitRightWall =
      !ctx.bounds.unlockRightWall &&
      proj.x + proj.radius >= ctx.bounds.worldWidth - ctx.bounds.wallInset;
    if (proj.kind !== 'flame' && (hitLeftWall || hitRightWall)) {
      proj.x = hitLeftWall
        ? ctx.bounds.wallInset + proj.radius
        : ctx.bounds.worldWidth - ctx.bounds.wallInset - proj.radius;
      if (proj.kind === 'disco_ball') {
        if (proj.bouncesLeft && proj.bouncesLeft > 0) {
          proj.bouncesLeft -= 1;
          proj.vx = -proj.vx;
          proj.angle = Math.atan2(proj.vy, proj.vx);
          proj.prevX = proj.x;
          proj.prevY = proj.y;
          ctx.events.emitAudio('party_boing', { volume: 0.48, pitch: 1.15 });
          ctx.events.emitVfx('shockwave', proj.x, proj.y, {
            radius: 34,
            color: proj.color,
            intensity: 0.9,
            durationMs: 200,
          });
          continue;
        }
      } else if (proj.bouncesLeft && proj.bouncesLeft > 0) {
        // Plasma Lv.3: bounce off side walls once instead of terminating!
        proj.bouncesLeft -= 1;
        proj.vx = -proj.vx;
        proj.angle = Math.atan2(proj.vy, proj.vx);
        proj.damage *= 0.75;
        proj.maxLifeMs += 550;
        proj.prevX = proj.x;
        proj.prevY = proj.y;
        ctx.events.emitVfx('spark', proj.x, proj.y, { radius: 22, color: '#4cf3ff', intensity: 0.95 });
        continue;
      }
      if (proj.blastRadius >= 32 || proj.kind === 'shell' || proj.kind === 'mortar' || proj.kind === 'boss_missile') {
        triggerBlast(ctx, proj, proj.x, proj.y);
      } else {
        ctx.events.emitVfx('spark', proj.x, proj.y, { radius: 14, color: proj.color, intensity: 0.65 });
      }
      const removeIdx = ctx.projectiles.indexOf(proj);
      if (removeIdx >= 0) ctx.projectiles.splice(removeIdx, 1);
      continue;
    }

    // Secret door lock hit check (PVE player shots, deduplicated for piercing rail shots).
    if (
      proj.team === 'player' &&
      ctx.secretDoor &&
      ctx.secretDoor.active &&
      !ctx.secretDoor.triggered &&
      !proj.hitIds.has(ctx.secretDoor.id) &&
      proj.kind !== 'hook'
    ) {
      const doorRect = getTopLeftRect(
        ctx.secretDoor.x,
        ctx.secretDoor.y,
        ctx.secretDoor.width,
        ctx.secretDoor.height,
      );
      if (projectileHitsRect(proj, doorRect, useSweep) !== null) {
        proj.hitIds.add(ctx.secretDoor.id);
        const opened = damageSecretDoor(ctx, proj.damage);
        if (opened) {
          return true;
        }
        if (!proj.piercing) {
          shouldRemove = true;
        }
      }
    }

    // Crate hit check (PVE player shots, or both fighters in party PVP).
    if (
      !shouldRemove &&
      (proj.team === 'player' || (ctx.partyMode && proj.team === 'p2')) &&
      proj.kind !== 'hook'
    ) {
      for (let c = ctx.crates.length - 1; c >= 0; c--) {
        const crate = ctx.crates[c]!;
        if (proj.hitIds.has(crate.id)) continue;
        const cRect = getCenteredRect(crate.x, crate.y, crate.width, crate.height);
        if (projectileHitsRect(proj, cRect, useSweep) !== null) {
          proj.hitIds.add(crate.id);
          damageCrate(ctx, crate, proj.damage, source);
          if (proj.blastRadius >= 40) {
            triggerBlast(ctx, proj, proj.x, proj.y);
          }
          if (!proj.piercing) {
            shouldRemove = true;
            break;
          }
        }
      }
    }

    // Hostile projectile hit check against deployed turrets.
    if (!shouldRemove && ctx.deployables && ctx.deployables.length > 0 && proj.kind !== 'hook') {
      for (const dep of ctx.deployables) {
        if (!dep.alive || !isHostileTeam(proj.team, dep.team)) continue;
        if (proj.hitIds.has(dep.id)) continue;
        const dRect = getCenteredRect(dep.x, dep.y, dep.width, dep.height);
        if (projectileHitsRect(proj, dRect, useSweep) !== null) {
          proj.hitIds.add(dep.id);
          dep.hp = Math.max(0, dep.hp - proj.damage);
          dep.hitFlash = 1;
          ctx.events.emitVfx('spark', dep.x, dep.y + dep.height * 0.4, {
            radius: 14,
            color: '#7be3f6',
            intensity: 0.75,
          });
          if (!proj.piercing) {
            shouldRemove = true;
            break;
          }
        }
      }
    }

    // Entity & destructible/cover prop hit check (sorted by swept t so barricades block shots accurately!).
    if (!shouldRemove) {
      type HitCandidate =
        | { kind: 'entity'; target: RuntimeEntity; t: number }
        | { kind: 'prop'; prop: RuntimeProp; t: number };
      const hits: HitCandidate[] = [];

      for (const target of ctx.entities) {
        if (!target.alive || !isHostileTeam(proj.team, target.team)) continue;
        if (proj.kind !== 'flame' && proj.kind !== 'disco_ball' && proj.hitIds.has(target.id)) {
          continue;
        }
        const tw = target.width * target.sizeScale;
        const th = target.height * target.sizeScale;
        const tRect = getCenteredRect(target.x, target.y + target.height - th, tw, th);
        const hitT = projectileHitsRect(proj, tRect, useSweep);
        if (hitT !== null) {
          hits.push({ kind: 'entity', target, t: hitT });
        }
      }

      if (proj.kind !== 'hook' && ctx.props.length > 0) {
        for (const prop of ctx.props) {
          if (!prop.alive || proj.ownerId === prop.id) continue;
          if (proj.kind !== 'flame' && proj.hitIds.has(prop.id)) continue;
          // Rising mortar shells clear low sandbag barricades cleanly (true indirect fire!).
          if (
            proj.kind === 'mortar' &&
            !proj.isSubmunition &&
            proj.vy < 0 &&
            prop.kind === 'barricade'
          ) {
            continue;
          }
          // Bunkers ignore allied enemy/boss projectiles; barricades & barrels react to both sides.
          if (
            (prop.kind === 'bunker_mg' || prop.kind === 'bunker_mortar') &&
            !isHostileTeam(proj.team, 'enemy')
          ) {
            continue;
          }
          const pRect = getTopLeftRect(prop.x, prop.y, prop.width, prop.height);
          const hitT = projectileHitsRect(proj, pRect, useSweep);
          if (hitT !== null) {
            hits.push({ kind: 'prop', prop, t: hitT });
          }
        }
      }

      hits.sort((a, b) => a.t - b.t);

      for (const candidate of hits) {
        const hitX = proj.prevX + (proj.x - proj.prevX) * candidate.t;
        const hitY = proj.prevY + (proj.y - proj.prevY) * candidate.t;

        if (candidate.kind === 'prop') {
          const prop = candidate.prop;
          proj.hitIds.add(prop.id);
          if (proj.kind === 'flame') {
            tryApplyFlamerHit(source, prop.id, 0, () => {
              damageProp(ctx, prop, proj.damage, source);
            });
            if (prop.kind === 'barricade' || prop.kind === 'bunker_mg' || prop.kind === 'bunker_mortar') {
              shouldRemove = true;
              break;
            }
            continue;
          }
          damageProp(ctx, prop, proj.damage, source);
          if (proj.blastRadius >= 32) {
            triggerBlast(ctx, proj, hitX, hitY);
          }
          // Barricades and armored bunkers physically block ALL projectiles (even railguns).
          if (
            prop.kind === 'barricade' ||
            prop.kind === 'bunker_mg' ||
            prop.kind === 'bunker_mortar' ||
            !proj.piercing
          ) {
            shouldRemove = true;
            break;
          }
          continue;
        }

        const target = candidate.target;

        // Perfect Parry: deflect hostile projectile within first 180ms of opening shield!
        if (
          target.flags.shielding &&
          proj.kind !== 'flame' &&
          proj.kind !== 'hook' &&
          target.shieldElapsedMs <= PARRY_WINDOW_MS &&
          !proj.parried
        ) {
          const speed = Math.hypot(proj.vx, proj.vy) * 1.25;
          if (source && source.alive) {
            const dx = source.x - hitX;
            const dy = source.y + source.height * 0.45 - hitY;
            const len = Math.max(1, Math.hypot(dx, dy));
            proj.vx = (dx / len) * speed;
            proj.vy = (dy / len) * speed;
          } else {
            proj.vx = -proj.vx * 1.25;
            proj.vy = -proj.vy * 1.25;
          }
          proj.angle = Math.atan2(proj.vy, proj.vx);
          proj.ownerId = target.id;
          proj.team = target.team;
          proj.ownerTeam = target.team;
          proj.parried = true;
          proj.hitIds.clear();
          proj.ageMs = 0;
          proj.maxLifeMs = Math.max(proj.maxLifeMs, 1400);
          proj.x = hitX + Math.cos(proj.angle) * (target.width * 0.52 + proj.radius + 6);
          proj.y = hitY + Math.sin(proj.angle) * (proj.radius + 4);
          proj.prevX = proj.x;
          proj.prevY = proj.y;

          const shieldCooldownBase = (ctx.partyMode ? PVP_PARTY_RULES : PVP_RULES).shieldCooldownMs;
          target.shieldCooldownMs = Math.max(0, target.shieldCooldownMs - shieldCooldownBase * 0.25);
          target.shieldParryFlash = 1;
          // Dome Lv.6: perfect parry refills +2 primary magazine rounds (reserveAmmo untouched).
          if (target.blueprint.hullId === 'hull_dome' && hasPartMilestone(target.blueprint, 'hull', 2)) {
            target.ammo = Math.min(target.maxAmmo, target.ammo + 2);
          }
          if (target.isPlayer) {
            ctx.stats.perfectParries = (ctx.stats.perfectParries ?? 0) + 1;
          }

          ctx.events.emitVfx('shield_hit', hitX, hitY, {
            radius: 56,
            color: '#ffffff',
            intensity: 1.4,
          });
          ctx.events.emitVfx('spark', hitX, hitY, {
            radius: 30,
            color: '#ffe066',
            intensity: 1.3,
          });
          ctx.events.emitVfx('hit_text', target.x, target.y - 24, {
            text: 'PARRY!',
            color: '#ffe066',
            intensity: 1.45,
          });
          ctx.events.emitAudio('hit_crit', { volume: 0.85, pitch: 1.2 });
          ctx.events.emitAudio('shield_hit', { volume: 0.9, pitch: 1.55 });
          ctx.requestCameraShake(7);
          ctx.requestHitstop?.(55);
          shouldRemove = false;
          break;
        }

        // Non-parry active shield absorbs projectile (including railgun) and takes EMP/rail drain.
        if (target.flags.shielding) {
          if (proj.kind !== 'flame') {
            ctx.events.emitVfx('shield_hit', hitX, hitY, {
              radius: 42,
              color: proj.kind === 'plasma' ? '#4cf3ff' : '#6be7ff',
              intensity: 0.9,
            });
            ctx.events.emitAudio('shield_hit', { volume: 0.65 });
            if (proj.kind === 'plasma') {
              ctx.events.emitVfx('lightning', hitX, hitY, {
                dx: (ctx.rng() - 0.5) * 44,
                dy: (ctx.rng() - 0.5) * 44,
                color: '#4cf3ff',
                intensity: 0.95,
                durationMs: 120,
              });
            }
            if (proj.empShieldDrainMs && proj.empShieldDrainMs > 0) {
              drainShieldTimer(ctx, target, proj.empShieldDrainMs, 'BREAK!');
              // Hook Lv.3 drains shield and still pulls if shield shattered or hit by hook.
              if (proj.kind === 'hook' && !target.flags.shielding && source && source.alive) {
                const dx = source.x - target.x;
                target.vx = (dx >= 0 ? 1 : -1) * Math.min(proj.pullForce, Math.max(260, Math.abs(dx) * 3.1));
                target.vy = Math.min(target.vy, -190);
                target.flags.grounded = false;
                target.flags.hooked = true;
                target.hookedTimerMs = 280;
                target.hookSourceId = source.id;
              }
            } else {
              ctx.events.emitVfx('hit_text', target.x, target.y - 10, {
                text: 'BLOCK',
                color: '#7be3f6',
                intensity: 0.8,
              });
            }
            shouldRemove = true;
            break;
          }
          continue;
        }

        if (proj.kind === 'flame') {
          tryApplyFlamerHit(source, target.id, proj.burnDps ?? 0, () => {
            const wasBurning = target.flags.burningTimerMs > 0;
            const dir = proj.vx >= 0 ? 1 : -1;
            applyDamageToEntity(ctx, target, proj.damage, source, {
              armorBypass: proj.armorBypass,
              knockX: dir * proj.knockback,
              knockY: -45,
            });
            const wideFlamer =
              source?.blueprint.secondaryId === 'secondary_flamer' &&
              hasPartMilestone(source.blueprint, 'secondary', 1);
            target.flags.burningTimerMs = Math.max(
              target.flags.burningTimerMs,
              wideFlamer ? 3400 : BURN_DURATION_MS,
            );
            target.burnDpsActive = Math.max(target.burnDpsActive, proj.burnDps ?? 16);
            target.burnSourceId = proj.ownerId;
            target.burnSourceTeam = proj.team;
            tryFlamerDetonate(ctx, source, proj.team, target.id, hitX, hitY, wasBurning);
          });
          continue;
        }

        if (proj.kind === 'disco_ball') {
          if (!proj.partyBounceCooldowns) {
            proj.partyBounceCooldowns = new Map<string, number>();
          }
          if ((proj.partyBounceCooldowns.get(target.id) ?? 0) > 0) {
            continue;
          }
          proj.partyBounceCooldowns.set(target.id, 220);
          const dir = proj.vx >= 0 ? 1 : -1;
          applyDamageToEntity(ctx, target, proj.damage, source, {
            armorBypass: proj.armorBypass,
            knockX: dir * proj.knockback,
            knockY: -140,
          });
          proj.vx = -proj.vx * 0.96;
          proj.vy = -Math.max(260, Math.abs(proj.vy) * 0.85);
          proj.angle = Math.atan2(proj.vy, proj.vx);
          ctx.events.emitAudio('party_boing', { volume: 0.56, pitch: 1.25 });
          ctx.events.emitVfx('shockwave', hitX, hitY, {
            radius: 36,
            color: proj.color,
            intensity: 1,
            durationMs: 220,
          });
          continue;
        }

        proj.hitIds.add(target.id);

        if (proj.kind === 'hook') {
          const puller = source;
          const hookM1 =
            puller?.blueprint.secondaryId === 'secondary_hook' &&
            hasPartMilestone(puller.blueprint, 'secondary', 1);
          const hookM2 =
            puller?.blueprint.secondaryId === 'secondary_hook' &&
            hasPartMilestone(puller.blueprint, 'secondary', 2);
          applyDamageToEntity(ctx, target, proj.damage, puller, {
            armorBypass: proj.armorBypass,
            stunMs: hookM1 ? (ctx.mode === 'pvp' ? 420 : 620) : 280,
          });
          if (puller && puller.alive && !target.flags.shielding) {
            const dx = puller.x - target.x;
            const dir = dx >= 0 ? 1 : -1;
            const pullStrength = Math.min(proj.pullForce, Math.max(260, Math.abs(dx) * 3.1));
            target.vx = dir * pullStrength;
            target.vy = Math.min(target.vy, -190);
            target.flags.grounded = false;
            target.flags.hooked = true;
            target.hookedTimerMs = 280;
            target.hookSourceId = puller.id;
            ctx.events.emitVfx('lightning', puller.x, puller.y + puller.height * 0.45, {
              dx: target.x - puller.x,
              dy: target.y + target.height * 0.45 - (puller.y + puller.height * 0.45),
              color: '#5ee3ff',
              intensity: 1,
              durationMs: 260,
            });
          }
          if (hookM2) {
            triggerHookNova(ctx, puller, proj.team, hitX, hitY);
          }
          shouldRemove = true;
          break;
        }

        const dir = proj.vx >= 0 ? 1 : -1;
        const closeShotgunBonus =
          proj.kind === 'pellet' && proj.empShieldBreak && proj.ageMs <= 250;
        const closePelletAp =
          proj.kind === 'pellet' &&
          proj.originX !== undefined &&
          proj.originY !== undefined &&
          Math.hypot(hitX - proj.originX, hitY - proj.originY) <= 200;
        const effectiveArmorBypass = closePelletAp
          ? Math.max(proj.armorBypass, 0.18)
          : proj.armorBypass;
        const directDmgMult = proj.kind === 'shell' && !proj.isSubmunition ? 1.18 : 1;
        const pelletFalloff = getPelletFalloff(proj, hitX, hitY);
        applyDamageToEntity(ctx, target, proj.damage * directDmgMult * pelletFalloff, source, {
          armorBypass: effectiveArmorBypass,
          knockX: dir * proj.knockback * (closeShotgunBonus ? 1.45 : 1),
          knockY: proj.kind === 'mortar' ? -220 : proj.kind === 'shell' ? -110 : -45,
          stunMs: proj.concussionStunMs,
          volleyId: proj.volleyId,
          pelletScale: proj.pelletScale,
        });

        // Cryo orb / cryo chip slow application.
        if ((proj.cryoSlowMs && proj.cryoSlowMs > 0) || proj.kind === 'cryo_orb') {
          if (!target.flags.shielding) {
            target.cryoSlowTimerMs = Math.max(target.cryoSlowTimerMs, proj.cryoSlowMs ?? CRYO_SLOW_DURATION_MS);
            target.flags.chilled = true;
            ctx.events.emitVfx('cryo_burst', hitX, hitY, {
              radius: 34,
              color: '#6be7ff',
              intensity: 0.72,
              durationMs: 220,
            });
            ctx.events.emitAudio('cryo_hit', { volume: 0.48 });
          }
        }

        // Twin MG Lv.6 overheated AP rounds, Shotgun Dragon Breath & Howitzer Lv.6 ignite direct hits.
        if ((proj.overheatedShot || proj.isDragonBreath) && proj.burnDps && !target.flags.shielding) {
          target.flags.burningTimerMs = Math.max(target.flags.burningTimerMs, 1500);
          target.burnDpsActive = Math.max(target.burnDpsActive, proj.burnDps);
          target.burnSourceId = proj.ownerId;
          target.burnSourceTeam = proj.team;
        } else if (proj.igniteOnBlast && !target.flags.shielding) {
          target.flags.burningTimerMs = Math.max(target.flags.burningTimerMs, 2200);
          target.burnDpsActive = Math.max(target.burnDpsActive, proj.blastBurnDps ?? 18);
          target.burnSourceId = proj.ownerId;
          target.burnSourceTeam = proj.team;
        }

        // Railgun Lv.3 innate rail arc (no ICD) + chip_chain_volt / volt synergy arc (450ms ICD).
        const railArcDmg = proj.chainLightningDamage ?? 0;
        let chipArcDmg = proj.chipChainLightningDamage ?? 0;
        if (chipArcDmg > 0 && source && source.chainProcCooldownMs > 0) {
          chipArcDmg = 0;
        } else if (chipArcDmg > 0 && source) {
          source.chainProcCooldownMs = 450;
        }
        if (railArcDmg + chipArcDmg > 0) {
          triggerChainLightning(ctx, source, proj.team, hitX, hitY, target.id, railArcDmg + chipArcDmg);
        }

        if (proj.kind === 'plasma') {
          ctx.events.emitVfx('lightning', hitX, hitY, {
            dx: (ctx.rng() - 0.5) * 36,
            dy: (ctx.rng() - 0.5) * 36,
            color: '#4cf3ff',
            intensity: 0.75,
            durationMs: 110,
          });
        }

        if (proj.blastRadius >= 32) {
          triggerBlast(ctx, proj, hitX, hitY, target.id);
        }

        // Plasma Lv.3: bounce off first enemy hit toward nearby foe or reflect back.
        if (proj.kind === 'plasma' && proj.bouncesLeft && proj.bouncesLeft > 0) {
          proj.bouncesLeft -= 1;
          const speed = Math.hypot(proj.vx, proj.vy);
          const nextEnemy = ctx.entities.find(
            (e) =>
              e.alive &&
              e.id !== target.id &&
              isHostileTeam(proj.team, e.team) &&
              Math.hypot(e.x - hitX, e.y + e.height * 0.45 - hitY) <= 360,
          );
          if (nextEnemy) {
            const dx = nextEnemy.x - hitX;
            const dy = nextEnemy.y + nextEnemy.height * 0.45 - hitY;
            const len = Math.max(1, Math.hypot(dx, dy));
            proj.vx = (dx / len) * speed;
            proj.vy = (dy / len) * speed;
          } else {
            proj.vx = -proj.vx;
            proj.vy = -proj.vy * 0.85;
          }
          proj.angle = Math.atan2(proj.vy, proj.vx);
          proj.damage *= 0.75;
          proj.maxLifeMs += 550;
          proj.x = hitX + Math.cos(proj.angle) * (proj.radius + 8);
          proj.y = hitY + Math.sin(proj.angle) * (proj.radius + 8);
          proj.prevX = proj.x;
          proj.prevY = proj.y;
          ctx.events.emitVfx('spark', hitX, hitY, { radius: 22, color: '#4cf3ff', intensity: 1 });
          shouldRemove = false;
          break;
        }

        if (!proj.piercing) {
          shouldRemove = true;
          break;
        }
      }
    }

    // Boss hit check (supports rail sweep, flame burn/cooldown, and hook grapple pull!).
    if (!shouldRemove && ctx.boss && ctx.boss.alive && isHostileTeam(proj.team, 'boss')) {
      const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
      const hitT =
        (proj.kind === 'flame' || !proj.hitIds.has(ctx.boss.id))
          ? projectileHitsRect(proj, bRect, useSweep)
          : null;
      if (hitT !== null) {
        const hitX = proj.prevX + (proj.x - proj.prevX) * hitT;
        const hitY = proj.prevY + (proj.y - proj.prevY) * hitT;
        if (proj.kind === 'flame') {
          tryApplyFlamerHit(source, ctx.boss.id, proj.burnDps ?? 0, () => {
            const wasBurning = ctx.boss!.burnTimerMs > 0;
            applyDamageToBoss(ctx, ctx.boss!, proj.damage, source, hitX, hitY, proj.armorBypass);
            const wideFlamer =
              source?.blueprint.secondaryId === 'secondary_flamer' &&
              hasPartMilestone(source.blueprint, 'secondary', 1);
            ctx.boss!.burnTimerMs = Math.max(
              ctx.boss!.burnTimerMs,
              wideFlamer ? 3400 : BURN_DURATION_MS,
            );
            ctx.boss!.burnDpsActive = Math.max(ctx.boss!.burnDpsActive, proj.burnDps ?? 16);
            ctx.boss!.burnSourceId = proj.ownerId;
            ctx.boss!.burnSourceTeam = proj.team;
            tryFlamerDetonate(ctx, source, proj.team, ctx.boss!.id, hitX, hitY, wasBurning);
          });
        } else if (proj.kind === 'hook') {
          proj.hitIds.add(ctx.boss.id);
          const hookM2 =
            source?.blueprint.secondaryId === 'secondary_hook' &&
            hasPartMilestone(source.blueprint, 'secondary', 2);
          applyDamageToBoss(ctx, ctx.boss, proj.damage, source, hitX, hitY, proj.armorBypass);
          if (source && source.alive && ctx.boss.alive) {
            const dx = ctx.boss.x - source.x;
            const dir = dx >= 0 ? 1 : -1;
            const pullSpeed = clamp(Math.abs(dx) * 2.2, 340, 620);
            source.vx = dir * pullSpeed;
            source.vy = Math.min(source.vy, -320);
            source.flags.grounded = false;
            source.flags.hooked = true;
            source.hookedTimerMs = 280;
            source.hookSourceId = ctx.boss.id;
            ctx.events.emitVfx('lightning', source.x, source.y + source.height * 0.45, {
              dx: ctx.boss.x - source.x,
              dy: ctx.boss.y + ctx.boss.height * 0.45 - (source.y + source.height * 0.45),
              color: '#5ee3ff',
              intensity: 1.1,
              durationMs: 280,
            });
          }
          if (hookM2) {
            triggerHookNova(ctx, source, proj.team, hitX, hitY);
          }
          shouldRemove = true;
        } else {
          proj.hitIds.add(ctx.boss.id);
          const bossDirectMult = proj.kind === 'shell' && !proj.isSubmunition ? 1.18 : 1;
          const pelletFalloff = getPelletFalloff(proj, hitX, hitY);
          const bossClosePelletAp =
            proj.kind === 'pellet' &&
            proj.originX !== undefined &&
            proj.originY !== undefined &&
            Math.hypot(hitX - proj.originX, hitY - proj.originY) <= 200;
          const bossArmorBypass = bossClosePelletAp
            ? Math.max(proj.armorBypass, 0.18)
            : proj.armorBypass;
          applyDamageToBoss(ctx, ctx.boss, proj.damage * bossDirectMult * pelletFalloff, source, hitX, hitY, bossArmorBypass, false, proj.volleyId);
          if ((proj.cryoSlowMs && proj.cryoSlowMs > 0) || proj.kind === 'cryo_orb') {
            ctx.boss.cryoSlowTimerMs = Math.max(ctx.boss.cryoSlowTimerMs ?? 0, proj.cryoSlowMs ?? CRYO_SLOW_DURATION_MS);
          }
          if ((proj.overheatedShot || proj.isDragonBreath) && proj.burnDps) {
            ctx.boss.burnTimerMs = Math.max(ctx.boss.burnTimerMs, 1200);
            ctx.boss.burnDpsActive = Math.max(ctx.boss.burnDpsActive, proj.burnDps);
            ctx.boss.burnSourceId = proj.ownerId;
            ctx.boss.burnSourceTeam = proj.team;
          } else if (proj.igniteOnBlast) {
            ctx.boss.burnTimerMs = Math.max(ctx.boss.burnTimerMs, 2200);
            ctx.boss.burnDpsActive = Math.max(ctx.boss.burnDpsActive, proj.blastBurnDps ?? 18);
            ctx.boss.burnSourceId = proj.ownerId;
            ctx.boss.burnSourceTeam = proj.team;
          }
          const railArcDmg = proj.chainLightningDamage ?? 0;
          let chipArcDmg = proj.chipChainLightningDamage ?? 0;
          if (chipArcDmg > 0 && source && source.chainProcCooldownMs > 0) {
            chipArcDmg = 0;
          } else if (chipArcDmg > 0 && source) {
            source.chainProcCooldownMs = 450;
          }
          if (railArcDmg + chipArcDmg > 0) {
            triggerChainLightning(ctx, source, proj.team, hitX, hitY, ctx.boss.id, railArcDmg + chipArcDmg);
          }
          if (proj.kind === 'plasma') {
            ctx.events.emitVfx('lightning', hitX, hitY, {
              dx: (ctx.rng() - 0.5) * 42,
              dy: (ctx.rng() - 0.5) * 42,
              color: '#4cf3ff',
              intensity: 0.75,
              durationMs: 110,
            });
          }
          if (proj.blastRadius >= 32) {
            triggerBlast(ctx, proj, hitX, hitY, ctx.boss.id);
          }
          if (!proj.piercing) {
            shouldRemove = true;
          }
        }
      }
    }

    // Ground collision.
    if (!shouldRemove && proj.y + proj.radius >= ctx.bounds.groundY) {
      proj.y = ctx.bounds.groundY - proj.radius;
      if (proj.kind === 'disco_ball') {
        if (proj.bouncesLeft && proj.bouncesLeft > 0) {
          proj.bouncesLeft -= 1;
          proj.vy = -Math.max(320, Math.abs(proj.vy) * 0.92);
          proj.angle = Math.atan2(proj.vy, proj.vx);
          proj.prevX = proj.x;
          proj.prevY = proj.y;
          ctx.events.emitAudio('party_boing', { volume: 0.5, pitch: 1.05 });
          ctx.events.emitVfx('shockwave', proj.x, proj.y, {
            radius: 36,
            color: proj.color,
            intensity: 0.95,
            durationMs: 210,
          });
          continue;
        }
        ctx.events.emitVfx('spark', proj.x, proj.y, { radius: 22, color: proj.color, intensity: 0.9 });
        shouldRemove = true;
      } else if (proj.bouncesLeft && proj.bouncesLeft > 0) {
        // Plasma Lv.3: bounce off ground once!
        proj.bouncesLeft -= 1;
        proj.vy = -Math.max(180, Math.abs(proj.vy) * 0.85);
        proj.angle = Math.atan2(proj.vy, proj.vx);
        proj.damage *= 0.75;
        proj.maxLifeMs += 550;
        proj.prevX = proj.x;
        proj.prevY = proj.y;
        ctx.events.emitVfx('spark', proj.x, proj.y, { radius: 20, color: '#4cf3ff', intensity: 0.9 });
        continue;
      } else if (proj.kind === 'hook' || proj.kind === 'flame' || proj.kind === 'bullet' || proj.kind === 'saw_wave') {
        if (proj.kind === 'bullet') {
          ctx.events.emitVfx('spark', proj.x, proj.y, { radius: 10, intensity: 0.45 });
        }
        shouldRemove = true;
      } else {
        triggerBlast(ctx, proj, proj.x, proj.y);
        shouldRemove = true;
      }
    }

    // Platform collision: skip broken scaffolds; breakable scaffolds take damage; solid platforms block all non-hook shots; descending mortar detonates on elevated one-way platforms.
    if (!shouldRemove && proj.kind !== 'hook') {
      for (let pIdx = 0; pIdx < ctx.platforms.length; pIdx++) {
        const plat = ctx.platforms[pIdx]!;
        if (plat.broken) continue;

        const isBreakable = Boolean(plat.breakableHp && plat.breakableHp > 0);
        const pKey = `plat_idx_${pIdx}`;

        if (plat.oneWay !== false) {
          if (isBreakable && !proj.hitIds.has(pKey)) {
            const sRect = getTopLeftRect(plat.x, plat.y, plat.width, plat.height);
            const hitT = projectileHitsRect(proj, sRect, useSweep);
            if (hitT !== null) {
              const hitX = proj.prevX + (proj.x - proj.prevX) * hitT;
              const hitY = proj.prevY + (proj.y - proj.prevY) * hitT;
              proj.hitIds.add(pKey);
              damagePlatform(ctx, pIdx, proj.damage, hitX, hitY);
              if (proj.blastRadius >= 32) {
                triggerBlast(ctx, proj, hitX, hitY);
              }
              if (!proj.piercing) {
                shouldRemove = true;
                break;
              }
              continue;
            }
          }

          if ((proj.kind === 'mortar' || proj.kind === 'disco_ball') && proj.vy > 0) {
            const surfY = getPlatformSurfaceY(plat, proj.x);
            const prevSurfY = getPlatformSurfaceY(plat, proj.prevX);
            if (
              proj.prevY + proj.radius <= prevSurfY + 8 &&
              proj.y + proj.radius >= surfY &&
              proj.x + proj.radius >= plat.x &&
              proj.x - proj.radius <= plat.x + plat.width
            ) {
              proj.y = surfY - proj.radius;
              if (proj.kind === 'disco_ball') {
                if (proj.bouncesLeft && proj.bouncesLeft > 0) {
                  proj.bouncesLeft -= 1;
                  proj.vy = -Math.max(300, Math.abs(proj.vy) * 0.92);
                  proj.angle = Math.atan2(proj.vy, proj.vx);
                  proj.prevX = proj.x;
                  proj.prevY = proj.y;
                  ctx.events.emitAudio('party_boing', { volume: 0.46, pitch: 1.12 });
                  ctx.events.emitVfx('shockwave', proj.x, proj.y, {
                    radius: 32,
                    color: proj.color,
                    intensity: 0.85,
                    durationMs: 190,
                  });
                } else {
                  shouldRemove = true;
                }
                break;
              }
              triggerBlast(ctx, proj, proj.x, proj.y);
              shouldRemove = true;
              break;
            }
          }
          continue;
        }
        const pTop = Math.min(plat.y, plat.yEnd ?? plat.y);
        const pBottom = Math.max(plat.y, plat.yEnd ?? plat.y) + plat.height;
        const pRect = {
          left: plat.x,
          right: plat.x + plat.width,
          top: pTop,
          bottom: pBottom,
          cx: plat.x + plat.width * 0.5,
          cy: (pTop + pBottom) * 0.5,
        };
        const hitT = projectileHitsRect(proj, pRect, useSweep);
        if (hitT !== null) {
          const hitX = proj.prevX + (proj.x - proj.prevX) * hitT;
          const hitY = proj.prevY + (proj.y - proj.prevY) * hitT;
          if (isBreakable && !proj.hitIds.has(pKey)) {
            proj.hitIds.add(pKey);
            damagePlatform(ctx, pIdx, proj.damage, hitX, hitY);
          }
          if (proj.kind === 'disco_ball') {
            if (proj.bouncesLeft && proj.bouncesLeft > 0) {
              proj.bouncesLeft -= 1;
              const surfY = getPlatformSurfaceY(plat, proj.x);
              if (proj.vy > 0 && proj.prevY + proj.radius <= surfY + 10) {
                proj.y = surfY - proj.radius;
                proj.vy = -Math.max(300, Math.abs(proj.vy) * 0.92);
              } else {
                proj.vx = -proj.vx;
              }
              proj.angle = Math.atan2(proj.vy, proj.vx);
              proj.prevX = proj.x;
              proj.prevY = proj.y;
              ctx.events.emitAudio('party_boing', { volume: 0.46, pitch: 1.12 });
              ctx.events.emitVfx('shockwave', proj.x, proj.y, {
                radius: 32,
                color: proj.color,
                intensity: 0.85,
                durationMs: 190,
              });
              break;
            }
          }
          if (proj.blastRadius >= 32) triggerBlast(ctx, proj, hitX, hitY);
          shouldRemove = true;
          break;
        }
      }
    }

    if (shouldRemove) {
      const curIdx = ctx.projectiles.indexOf(proj);
      if (curIdx >= 0) ctx.projectiles.splice(curIdx, 1);
    }
  }

  return false;
}

/**
 * Triggers landing shockwave milestones for upgraded chassis (Saw Wheel Lv.6 / Quad Leg Lv.3).
 */
export function triggerHardLandingShock(
  ctx: CombatContext,
  ent: RuntimeEntity,
  impactVy: number,
): void {
  if (!ent.alive || ent.sawSlamCooldownMs > 0 || impactVy < 300) return;

  const isSawSlam =
    ent.blueprint.chassisId === 'chassis_saw_wheel' &&
    hasPartMilestone(ent.blueprint, 'chassis', 2);
  const isQuadSlam =
    ent.blueprint.chassisId === 'chassis_quad_leg' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1);
  const isOmniSlam =
    ent.blueprint.chassisId === 'chassis_omni_wheel' &&
    hasPartMilestone(ent.blueprint, 'chassis', 1);
  const isSpringSlam = ent.springBootsTimerMs > 0 && impactVy >= 380;
  if (!isSawSlam && !isQuadSlam && !isOmniSlam && !isSpringSlam) return;

  ent.sawSlamCooldownMs = 1500;
  ent.omniSlamCooldownMs = 1500;
  const radius = isSpringSlam && !isSawSlam && !isQuadSlam && !isOmniSlam ? 155 : isOmniSlam ? 175 : 165;
  const dmg = isSpringSlam && !isSawSlam && !isQuadSlam && !isOmniSlam ? 12 : isOmniSlam ? 34 : isQuadSlam ? 32 : 28;
  const bypass = isQuadSlam ? 0.25 : 0.35;
  const knockY = isSpringSlam ? -360 : isOmniSlam ? -360 : isQuadSlam ? -340 : -300;
  const stunMs = isOmniSlam ? 340 : isQuadSlam ? 280 : isSawSlam ? 180 : 0;
  const color = isSpringSlam ? '#ffe066' : isOmniSlam ? '#66f0ff' : isQuadSlam ? '#ffe066' : '#ffd452';
  const groundY = ent.y + ent.height;

  ctx.events.emitVfx('shockwave', ent.x, groundY, {
    radius,
    color,
    intensity: 1.15,
    durationMs: 280,
  });
  ctx.events.emitVfx('debris', ent.x, groundY - 4, {
    radius: radius * 0.55,
    intensity: 0.9,
  });
  if (isSpringSlam) {
    ctx.events.emitVfx('hit_text', ent.x, ent.y - 22, {
      text: '弹跳震波!',
      color: '#ffe066',
      intensity: 1.25,
    });
    ctx.events.emitAudio('party_boing', { volume: 0.72, pitch: 1.08 });
  } else {
    ctx.events.emitAudio('explosion_sm', { volume: 0.65, pitch: isQuadSlam ? 0.78 : 1.05 });
  }
  ctx.requestCameraShake(7);

  for (const target of ctx.entities) {
    if (!target.alive || target.id === ent.id || !isHostileTeam(ent.team, target.team)) continue;
    const ty = target.y + target.height * 0.5;
    const dist = Math.hypot(target.x - ent.x, ty - groundY);
    if (dist <= radius + Math.max(target.width, target.height) * 0.45) {
      const dir = target.x >= ent.x ? 1 : -1;
      applyDamageToEntity(ctx, target, dmg, ent, {
        armorBypass: bypass,
        knockX: dir * 210,
        knockY,
        stunMs: stunMs || undefined,
      });
    }
  }

  if (ctx.boss && ctx.boss.alive && isHostileTeam(ent.team, 'boss')) {
    const by = ctx.boss.y + ctx.boss.height * 0.5;
    const dist = Math.hypot(ctx.boss.x - ent.x, by - groundY);
    if (dist <= radius + ctx.boss.width * 0.45) {
      applyDamageToBoss(ctx, ctx.boss, dmg, ent, ctx.boss.x, by, bypass);
    }
  }
}
