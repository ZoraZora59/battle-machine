import {
  PVE_RULES,
  PVP_RULES,
  getDamageMitigationFactor,
  getHullById,
  getPlatformSurfaceY,
  getPrimaryById,
  getSecondaryById,
  type AudioEventType,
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
  segmentIntersectsRect,
  type CombatContext,
  type RuntimeBoss,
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
export const WEAK_POINT_MULT = 1.35;
export const SHIELD_DURATION_MS = 1150;
export const PARRY_WINDOW_MS = 180;
export const SHIELD_SHOCKWAVE_RADIUS = 138;
export const HOOK_PROJECTILE_SPEED = 980;
export const BURN_TICK_MS = 300;
export const BURN_DURATION_MS = 2400;
export const FLAMER_HIT_COOLDOWN_MS = 130;
export const FLAMER_MAX_HITS_PER_CAST = 3;
export const AMMO_REGEN_DELAY_MS = 260;
export const SAW_TICK_MS = 80;
export const COMBO_WINDOW_MS = 2800;
export const MAX_OBLIQUE_AIM_RAD = (35 * Math.PI) / 180;

export function getEffectiveAmmoRegenMs(ent: RuntimeEntity, mode: GameMode): number {
  const mult = mode === 'pvp' ? PVP_RULES.ammoRegenMultiplier : PVE_RULES.ammoRegenMultiplier;
  return Math.max(120, Math.round(ent.stats.ammoRegenMs * mult));
}

function getAmmoRefillStep(maxAmmo: number): number {
  return maxAmmo >= 14 ? 2 : 1;
}

function getWeaponHeatGain(id: PrimaryWeaponId): number {
  switch (id) {
    case 'primary_twin_mg':
      return 0.085;
    case 'primary_plasma':
      return 0.16;
    case 'primary_howitzer':
      return 0.24;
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

  const effectiveArmor = target.armor * (1 - clamp(options?.armorBypass ?? 0, 0, 0.9));
  let damage = rawDamage * getDamageMitigationFactor(effectiveArmor) * guardFactor;
  if (source && source.flags.overchargeTimerMs > 0) {
    damage *= OVERCHARGE_MULT;
  }
  if (ctx.mode === 'pvp' && ctx.suddenDeath) {
    damage *= PVP_RULES.suddenDeathDamageMult;
  }

  const finalDamage = Math.max(1, Math.round(damage));
  target.hp = Math.max(0, target.hp - finalDamage);
  target.hitFlash = 1;

  if (options?.knockX || options?.knockY || options?.stunMs || options?.flip) {
    applyKnockback(
      target,
      (options.knockX ?? 0) * (guarded ? 0.35 : 1),
      (options.knockY ?? 0) * (guarded ? 0.5 : 1),
      guarded ? Math.round((options.stunMs ?? 0) * 0.4) : (options.stunMs ?? 0),
      guarded ? false : (options.flip ?? false),
    );
  }

  // Stats & combo bookkeeping (supports burn attribution via source / sourceTeam).
  const creditedTeam = source?.team ?? options?.sourceTeam;
  if (source) {
    source.damageDealt += finalDamage;
    if (source.isPlayer) {
      ctx.stats.damageDealt += finalDamage;
      source.comboCount += 1;
      source.comboTimerMs = COMBO_WINDOW_MS;
      ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
    }
  }
  if (creditedTeam === 'p2') {
    ctx.stats.p2DamageDealt = (ctx.stats.p2DamageDealt ?? 0) + finalDamage;
  }
  if (target.isPlayer) {
    ctx.stats.damageTaken += finalDamage;
  }

  const isCrit = Boolean(!guarded && (options?.crit || finalDamage >= 45));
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

    if (source) {
      source.kills += 1;
      const comboBonus = source.isPlayer ? Math.min(200, source.comboCount * 15) : 0;
      source.score += (target.team === 'enemy' ? 150 : 500) + comboBonus;
      if (source.isPlayer) {
        ctx.stats.score = Math.round(source.score);
      }
    }
    if (target.team === 'enemy') {
      ctx.stats.enemiesDestroyed += 1;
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
): DamageResult {
  if (!boss.alive || boss.invulnTimerMs > 0) {
    return { dealt: 0, blocked: false, killed: false };
  }

  const distToWeak = Math.hypot(hitX - boss.weakPointX, hitY - boss.weakPointY);
  const hitWeakPoint = !isBurn && boss.weakPointExposed && distToWeak <= 58;
  const effectiveArmor = boss.armor * (1 - clamp(armorBypass, 0, 0.9));
  let damage = rawDamage * getDamageMitigationFactor(effectiveArmor);
  if (hitWeakPoint) damage *= WEAK_POINT_MULT;
  if (source && source.flags.overchargeTimerMs > 0) damage *= OVERCHARGE_MULT;

  const finalDamage = Math.max(1, Math.round(damage));
  boss.hp = Math.max(0, boss.hp - finalDamage);
  boss.hitFlash = 1;

  if (source) {
    source.damageDealt += finalDamage;
    if (source.isPlayer) {
      ctx.stats.damageDealt += finalDamage;
      source.comboCount += 1;
      source.comboTimerMs = COMBO_WINDOW_MS;
      ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
      source.score += Math.round(finalDamage * (hitWeakPoint ? 1.5 : 0.6));
      ctx.stats.score = Math.round(source.score);
    }
  }

  ctx.events.emitVfx('hit_text', hitX, hitY - 8, {
    text: hitWeakPoint ? `${finalDamage}!` : `${finalDamage}`,
    color: hitWeakPoint ? '#ffe066' : isBurn ? '#ff8a34' : '#ffab40',
    intensity: hitWeakPoint ? 1.3 : 0.85,
  });
  ctx.events.emitVfx('spark', hitX, hitY, { radius: 18, intensity: hitWeakPoint ? 1.1 : 0.7 });
  if (!isBurn) {
    ctx.events.emitAudio(hitWeakPoint ? 'hit_crit' : 'hit_armor', { volume: hitWeakPoint ? 0.72 : 0.45 });
  }
  ctx.onBossDamaged?.(boss, finalDamage);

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
    return { dealt: finalDamage, blocked: false, killed: true };
  }

  return { dealt: finalDamage, blocked: false, killed: false };
}

export function stepAmmoRegen(ent: RuntimeEntity, dtMs: number, mode: GameMode): void {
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

  const refillStep = getAmmoRefillStep(ent.maxAmmo);
  const regenMs = getEffectiveAmmoRegenMs(ent, mode);

  if (mode === 'pvp') {
    // PVP: strictly zero reserve ammo, slow natural recharge only.
    ent.reserveAmmo = 0;
    ent.ammoRegenTimerMs += dtMs;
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
    ent.ammoRegenTimerMs += dtMs;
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
    ent.emergencyRegenTimerMs += dtMs;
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

  const rateMult = ent.flags.rapidFireTimerMs > 0 ? RAPID_FIRE_MULT : 1;
  ent.fireCooldownMs = 1000 / Math.max(0.25, ent.stats.fireRate * rateMult);
  ent.ammo -= 1;
  ent.ammoRegenDelayMs = AMMO_REGEN_DELAY_MS;
  ent.weaponHeat = clamp(ent.weaponHeat + getWeaponHeatGain(primary.id), 0, 1);

  const turretY = ent.y + ent.height * 0.5 + hull.profile.turretOffsetY * 0.65;

  // Determine firing angle.
  let angle = Number.isFinite(input.aimAngle) ? input.aimAngle : ent.facing === 1 ? 0 : Math.PI;
  // Siege mortar uses gentle distance-based parabolic loft when aimed flat so close targets stay hittable.
  if (primary.id === 'primary_mortar' && Math.abs(Math.sin(angle)) < 0.36) {
    const dir = Math.cos(angle) >= 0 ? 1 : -1;
    let lift = 0.16;
    if (input.aimX !== undefined && Number.isFinite(input.aimX)) {
      const aimDist = Math.hypot(input.aimX - ent.x, (input.aimY ?? turretY) - turretY);
      lift = clamp((aimDist - 120) / 720, 0.04, 0.36);
    }
    angle = dir === 1 ? -lift : Math.PI + lift;
  }

  ent.aimAngle = angle;
  if (Math.abs(Math.cos(angle)) > 0.15) {
    ent.facing = Math.cos(angle) >= 0 ? 1 : -1;
  }

  const muzzleX = ent.x + Math.cos(angle) * profile.muzzleLength;
  const muzzleY = turretY + Math.sin(angle) * profile.muzzleLength;

  const burstCount = profile.burstCount;
  const spreadRad = (profile.spreadDeg * Math.PI) / 180;
  const dmgScale = ent.enemyMeta?.damageScale ?? 1;

  for (let i = 0; i < burstCount; i++) {
    const jitter = (ctx.rng() - 0.5) * 2 * spreadRad;
    const shotAngle = angle + jitter;
    const speed = ent.stats.projectileSpeed * (burstCount > 1 ? 0.96 + ctx.rng() * 0.08 : 1);
    const offsetPerp = burstCount > 1 ? (i - (burstCount - 1) / 2) * 7 : 0;
    const px = muzzleX - Math.sin(angle) * offsetPerp;
    const py = muzzleY + Math.cos(angle) * offsetPerp;

    const proj: RuntimeProjectile = {
      id: ctx.nextProjectileId(),
      ownerId: ent.id,
      sourceRefId: ent.id,
      team: ent.team,
      ownerTeam: ent.team,
      kind: profile.projectileKind,
      x: px,
      y: py,
      prevX: px,
      prevY: py,
      vx: Math.cos(shotAngle) * speed,
      vy: Math.sin(shotAngle) * speed,
      radius: profile.projectileRadius,
      angle: shotAngle,
      damage: ent.stats.primaryDamage * dmgScale,
      blastRadius: ent.stats.blastRadius,
      color: profile.projectileColor,
      ageMs: 0,
      maxLifeMs:
        profile.projectileKind === 'rail'
          ? 1400
          : profile.projectileKind === 'mortar'
            ? 3200
            : profile.projectileKind === 'shell'
              ? 2400
              : 1800,
      piercing: profile.piercing,
      gravityScale: profile.gravityScale,
      trail: [{ x: px, y: py }],
      hitIds: new Set<string>(),
      armorBypass: profile.projectileKind === 'rail' ? 0.55 : profile.projectileKind === 'plasma' ? 0.2 : 0,
      knockback: profile.projectileKind === 'shell' || profile.projectileKind === 'mortar' ? 160 : 85,
      pullForce: 0,
      empShieldDrainMs:
        profile.projectileKind === 'rail' ? 380 : profile.projectileKind === 'plasma' ? 260 : 0,
    };
    ctx.projectiles.push(proj);
  }

  applyRecoil(ent, angle, ent.stats.recoil);
  ent.muzzleFlash = 1;
  ctx.events.emitVfx('muzzle', muzzleX, muzzleY, {
    angle,
    radius: profile.projectileKind === 'rail' ? 28 : profile.projectileKind === 'bullet' ? 14 : 22,
    color: profile.projectileColor,
    intensity: 1,
  });
  if (profile.projectileKind === 'rail') {
    ctx.events.emitVfx('lightning', muzzleX, muzzleY, {
      dx: Math.cos(angle) * 260,
      dy: Math.sin(angle) * 260,
      color: '#6be7ff',
      intensity: 0.9,
      durationMs: 140,
    });
    ctx.requestCameraShake(5);
  } else if (profile.projectileKind === 'shell' || profile.projectileKind === 'mortar') {
    ctx.requestCameraShake(3.5);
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
  const dmgScale = ent.enemyMeta?.damageScale ?? 1;
  const allowOblique = profile.meleeKind === 'flamer' || profile.meleeKind === 'hook';
  const resolvedAim = resolveSecondaryAimAngle(ent, input, allowOblique);

  ent.facing = resolvedAim.facing;
  ent.aimAngle = Number.isFinite(input.aimAngle) ? input.aimAngle : resolvedAim.angle;
  ent.meleeCooldownMs = ent.stats.meleeCooldownMs;
  ent.meleeTimerMs = profile.durationMs;
  ent.flags.meleeActive = true;
  ent.meleeHitIds.clear();
  ent.flamerCastHits.clear();
  ent.meleeTickAccumMs = 0;
  ent.meleeAngle = resolvedAim.angle;

  const originX = ent.x + ent.facing * (ent.width * 0.42);
  const originY = ent.y + ent.height * 0.46;

  switch (profile.meleeKind) {
    case 'saw':
      ctx.events.emitAudio('melee_saw', { volume: 0.65 });
      ctx.events.emitVfx('slash', originX + ent.facing * 26, originY, {
        angle: ent.meleeAngle,
        radius: profile.range * 0.62,
        color: profile.effectColor,
        durationMs: profile.durationMs,
      });
      if (profile.lungeSpeed > 0) {
        ent.vx += ent.facing * profile.lungeSpeed * 0.5;
      }
      break;

    case 'flipper':
      ctx.events.emitAudio('melee_flip', { volume: 0.72 });
      ctx.events.emitVfx('slash', originX + ent.facing * 28, originY - 6, {
        angle: ent.facing === 1 ? -0.6 : Math.PI + 0.6,
        radius: profile.range * 0.72,
        color: profile.effectColor,
        durationMs: 220,
      });
      ent.vx += ent.facing * profile.lungeSpeed * 0.6;
      // Immediate hydraulic arc hit check.
      executeSingleMeleeArc(ctx, ent, profile.range, ent.stats.meleeDamage * dmgScale, {
        knockX: ent.facing * ent.stats.knockback * 0.72,
        knockY: -ent.stats.flipForce,
        stunMs: 560,
        flip: true,
        armorBypass: 0.15,
      });
      break;

    case 'drill':
      ctx.events.emitAudio('melee_drill', { volume: 0.74 });
      ent.flags.dashing = true;
      ent.vx = ent.facing * profile.lungeSpeed;
      ctx.events.emitVfx('shockwave', originX, originY, {
        radius: 34,
        color: profile.effectColor,
        durationMs: 200,
      });
      break;

    case 'flamer':
      ctx.events.emitAudio('melee_flame', { volume: 0.6 });
      spawnFlameCone(
        ctx,
        ent,
        ent.meleeAngle,
        profile.range,
        ent.stats.meleeDamage * dmgScale,
        ent.stats.burnDps * dmgScale,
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
        color: profile.effectColor,
        ageMs: 0,
        maxLifeMs: Math.round((profile.range / HOOK_PROJECTILE_SPEED) * 1000) + 60,
        piercing: false,
        gravityScale: 0,
        trail: [{ x: ent.x, y: originY }],
        hitIds: new Set<string>(),
        armorBypass: 0.15,
        knockback: 0,
        pullForce: profile.pullForce,
      };
      ctx.projectiles.push(hookProj);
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
  if (!source) {
    onHit();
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
): void {
  const originX = ent.x + Math.cos(baseAngle) * (ent.width * 0.44);
  const originY = ent.y + ent.height * 0.45 + Math.sin(baseAngle) * 14;
  const dirX = Math.cos(baseAngle);
  const dirY = Math.sin(baseAngle);
  const puffCount = 3;

  for (let i = 0; i < puffCount; i++) {
    const spread = ((i - 1) * 12 + (ctx.rng() - 0.5) * 8) * (Math.PI / 180);
    const angle = baseAngle + spread;
    const speed = 410 + ctx.rng() * 80;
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
      radius: 15,
      angle,
      damage,
      blastRadius: 0,
      color: i === 1 ? '#ffae38' : '#ff5f24',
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
    radius: range * 0.5,
    color: '#ff5f24',
    secondaryColor: '#ffe066',
    durationMs: 220,
  });

  // Also refresh burn along the aimed cone directly so oblique shots ignite immediately.
  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
    if (target.flags.shielding) continue;
    const relX = target.x - ent.x;
    const relY = target.y + target.height * 0.5 - originY;
    const along = relX * dirX + relY * dirY;
    const perp = Math.abs(relX * -dirY + relY * dirX);
    if (along > 0 && along <= range && perp <= 58) {
      target.flags.burningTimerMs = Math.max(target.flags.burningTimerMs, BURN_DURATION_MS);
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
      ctx.boss.burnTimerMs = Math.max(ctx.boss.burnTimerMs, BURN_DURATION_MS);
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
    if (opts.flip && !res.blocked) {
      ctx.events.emitVfx('flip', target.x, target.y + target.height * 0.5, {
        radius: 48,
        color: '#ffae42',
      });
      ctx.events.emitAudio('flip', { volume: 0.72 });
      ctx.requestHitstop?.(48);
      if (ent.isPlayer) {
        ctx.stats.flippedOpponents += 1;
      } else if (ent.team === 'p2') {
        ctx.stats.p2FlippedOpponents = (ctx.stats.p2FlippedOpponents ?? 0) + 1;
      }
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
  const creditSource =
    source && source.isPlayer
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
    if (target.team === 'player') {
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
      damageCrate(ctx, crate, enemyDmg * 0.85);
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
      damageCrate(ctx, crate, damage);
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
  const dmgScale = ent.enemyMeta?.damageScale ?? 1;

  if (profile.meleeKind === 'saw') {
    ent.meleeTickAccumMs += dtMs;
    const sawKnock = Math.max(40, ent.stats.knockback * 0.35);
    while (ent.meleeTickAccumMs >= SAW_TICK_MS) {
      ent.meleeTickAccumMs -= SAW_TICK_MS;
      const tickDmg = (ent.stats.sawDps * (SAW_TICK_MS / 1000) + ent.stats.meleeDamage * 0.14) * dmgScale;
      const tempSet = new Set<string>();
      const reachLeft = ent.facing === 1 ? ent.x - 6 : ent.x - profile.range;
      const reachRight = ent.facing === 1 ? ent.x + profile.range : ent.x + 6;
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
          applyDamageToEntity(ctx, target, tickDmg, ent, {
            knockX: ent.facing * sawKnock,
            knockY: -25,
            armorBypass: 0.1,
          });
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
          applyDamageToBoss(
            ctx,
            ctx.boss,
            tickDmg,
            ent,
            clamp(ent.x + ent.facing * 48, bRect.left, bRect.right),
            ent.y + ent.height * 0.45,
            0.12,
          );
        }
      }

      if (ent.isPlayer) {
        damageWorldObjectsInRect(ctx, hitbox, tickDmg * 1.4, tempSet, ent, ent.team);
      } else {
        damagePropsAndScaffoldsInRect(ctx, hitbox, tickDmg * 1.4, tempSet, ent, ent.team);
      }
    }
  } else if (profile.meleeKind === 'drill') {
    // Initial burst thrust + heavy shield-breaking impact.
    executeSingleMeleeArc(ctx, ent, profile.range, ent.stats.meleeDamage * dmgScale, {
      knockX: ent.facing * ent.stats.knockback,
      knockY: -180,
      stunMs: 360,
      flip: false,
      armorBypass: 0.5,
      shieldDrainMs: 700,
    });

    // Continuous auger drill sawDps multi-hit & ongoing shield pressure.
    ent.meleeTickAccumMs += dtMs;
    while (ent.meleeTickAccumMs >= SAW_TICK_MS) {
      ent.meleeTickAccumMs -= SAW_TICK_MS;
      const drillTickDmg = ent.stats.sawDps * (SAW_TICK_MS / 1000) * dmgScale;
      if (drillTickDmg <= 0) break;
      const reachLeft = ent.facing === 1 ? ent.x - 6 : ent.x - profile.range;
      const reachRight = ent.facing === 1 ? ent.x + profile.range : ent.x + 6;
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
            drainShieldTimer(ctx, target, 240, 'BREAK!');
          }
          applyDamageToEntity(ctx, target, drillTickDmg, ent, {
            knockX: ent.facing * 70,
            knockY: -35,
            armorBypass: 0.45,
          });
          ctx.events.emitVfx('spark', (ent.x + target.x) * 0.5, target.y + target.height * 0.45, {
            radius: 18,
            color: '#f2e8cf',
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
            0.45,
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
        profile.range,
        ent.stats.meleeDamage * dmgScale,
        ent.stats.burnDps * dmgScale,
      );
    }
  }

  if (ent.meleeTimerMs <= 0) {
    ent.meleeTimerMs = 0;
    ent.flags.meleeActive = false;
    ent.flags.dashing = false;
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
  ent.shieldCooldownProgress =
    PVP_RULES.shieldCooldownMs > 0
      ? clamp(1 - ent.shieldCooldownMs / PVP_RULES.shieldCooldownMs, 0, 1)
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
    ent.shieldActiveTimerMs = SHIELD_DURATION_MS;
    ent.shieldElapsedMs = 0;
    ent.flags.shieldTimerMs = SHIELD_DURATION_MS;
    ent.shieldCooldownMs = PVP_RULES.shieldCooldownMs;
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

  // Weapon heat dissipation.
  if (ent.weaponHeat > 0) {
    const coolRate = ent.fireCooldownMs > 0 ? 0.22 : 0.48;
    ent.weaponHeat = Math.max(0, ent.weaponHeat - coolRate * dtSec);
  }

  // Per-target flamer hit cooldowns.
  if (ent.meleeHitCooldowns.size > 0) {
    for (const [key, remaining] of ent.meleeHitCooldowns) {
      const next = remaining - dtMs;
      if (next <= 0) ent.meleeHitCooldowns.delete(key);
      else ent.meleeHitCooldowns.set(key, next);
    }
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
        armorBypass: 0.4,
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

  stepAmmoRegen(ent, dtMs, ctx.mode);
}

export function damageCrate(
  ctx: CombatContext,
  crate: { id: string; x: number; y: number; width: number; height: number; hp: number; hitFlash: number; guaranteed?: string },
  damage: number,
): boolean {
  const idx = ctx.crates.findIndex((c) => c.id === crate.id);
  if (idx < 0) return false;
  const target = ctx.crates[idx]!;
  target.hp -= damage;
  target.hitFlash = 1;
  ctx.events.emitVfx('spark', target.x, target.y + target.height * 0.5, { radius: 12, intensity: 0.55 });
  if (target.hp <= 0) {
    ctx.crates.splice(idx, 1);
    ctx.stats.cratesBroken += 1;
    ctx.events.emitVfx('crate_break', target.x, target.y + target.height * 0.5, {
      radius: 42,
      intensity: 1,
    });
    ctx.events.emitAudio('crate_break', { volume: 0.72 });
    ctx.onCrateBroken?.(target);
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

function triggerBlast(ctx: CombatContext, proj: RuntimeProjectile, x: number, y: number): void {
  const radius = proj.blastRadius;
  const source = ctx.entities.find((e) => e.id === proj.ownerId) ?? null;
  ctx.events.emitVfx('explosion', x, y, {
    radius: Math.max(26, radius),
    color: proj.kind === 'plasma' ? '#4cf3ff' : '#ff7b29',
    secondaryColor: '#ffe066',
    intensity: radius >= 80 ? 1.25 : 0.95,
  });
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
      const falloff = clamp(1 - dist / (radius + 45) * 0.55, 0.38, 1);
      const dir = target.x >= x ? 1 : -1;
      applyDamageToEntity(ctx, target, proj.damage * falloff, source, {
        armorBypass: proj.armorBypass,
        knockX: dir * proj.knockback * falloff,
        knockY: -120 * falloff,
      });
    }
  }

  if (ctx.boss && ctx.boss.alive && isHostileTeam(proj.team, 'boss') && !proj.hitIds.has(ctx.boss.id)) {
    const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
    if (circleIntersectsRect(x, y, radius, bRect)) {
      applyDamageToBoss(ctx, ctx.boss, proj.damage * 0.9, source, x, y, proj.armorBypass);
    }
  }

  const blastBox = { left: x - radius, right: x + radius, top: y - radius, bottom: y + radius };
  if (proj.team === 'player') {
    damageWorldObjectsInRect(ctx, blastBox, proj.damage * 0.85, proj.hitIds, source, proj.team);
  } else {
    damagePropsAndScaffoldsInRect(ctx, blastBox, proj.damage * 0.85, proj.hitIds, source, proj.team);
  }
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

export function stepProjectiles(ctx: CombatContext, dtSec: number): boolean {
  const dtMs = dtSec * 1000;

  for (let i = ctx.projectiles.length - 1; i >= 0; i--) {
    const proj = ctx.projectiles[i];
    if (!proj) continue;
    proj.ageMs += dtMs;
    const stepIdx = ctx.projectiles.indexOf(proj);
    if (stepIdx < 0) continue;
    if (proj.ageMs >= proj.maxLifeMs) {
      if (proj.kind === 'mortar' || proj.kind === 'shell' || proj.kind === 'boss_missile') {
        triggerBlast(ctx, proj, proj.x, proj.y);
      }
      const removeIdx = ctx.projectiles.indexOf(proj);
      if (removeIdx >= 0) ctx.projectiles.splice(removeIdx, 1);
      continue;
    }

    proj.prevX = proj.x;
    proj.prevY = proj.y;
    proj.vy += GRAVITY * proj.gravityScale * dtSec;
    proj.x += proj.vx * dtSec;
    proj.y += proj.vy * dtSec;
    proj.angle = Math.atan2(proj.vy, proj.vx);

    const stepDist = Math.hypot(proj.x - proj.prevX, proj.y - proj.prevY);
    const useSweep = proj.kind === 'rail' || stepDist > proj.radius * 1.5;

    if (proj.trail) {
      proj.trail.push({ x: proj.x, y: proj.y });
      if (proj.trail.length > 6) proj.trail.shift();
    }

    const source = ctx.entities.find((e) => e.id === proj.ownerId) ?? null;
    let shouldRemove = false;

    // Out of horizontal world bounds.
    if (proj.x < -80 || proj.x > ctx.bounds.worldWidth + 80 || proj.y < -260) {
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

    // Crate hit check (PVE player shots).
    if (!shouldRemove && proj.team === 'player' && proj.kind !== 'hook') {
      for (let c = ctx.crates.length - 1; c >= 0; c--) {
        const crate = ctx.crates[c]!;
        if (proj.hitIds.has(crate.id)) continue;
        const cRect = getCenteredRect(crate.x, crate.y, crate.width, crate.height);
        if (projectileHitsRect(proj, cRect, useSweep) !== null) {
          proj.hitIds.add(crate.id);
          damageCrate(ctx, crate, proj.damage);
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

    // Entity & destructible/cover prop hit check (sorted by swept t so barricades block shots accurately!).
    if (!shouldRemove) {
      type HitCandidate =
        | { kind: 'entity'; target: RuntimeEntity; t: number }
        | { kind: 'prop'; prop: RuntimeProp; t: number };
      const hits: HitCandidate[] = [];

      for (const target of ctx.entities) {
        if (!target.alive || !isHostileTeam(proj.team, target.team)) continue;
        if (proj.kind !== 'flame' && proj.hitIds.has(target.id)) continue;
        const tRect = getCenteredRect(target.x, target.y, target.width, target.height);
        const hitT = projectileHitsRect(proj, tRect, useSweep);
        if (hitT !== null) {
          hits.push({ kind: 'entity', target, t: hitT });
        }
      }

      if (proj.kind !== 'hook' && ctx.props.length > 0) {
        for (const prop of ctx.props) {
          if (!prop.alive || proj.ownerId === prop.id) continue;
          if (proj.kind !== 'flame' && proj.hitIds.has(prop.id)) continue;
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

          target.shieldCooldownMs = Math.max(0, target.shieldCooldownMs - PVP_RULES.shieldCooldownMs * 0.25);
          target.shieldParryFlash = 1;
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
            const dir = proj.vx >= 0 ? 1 : -1;
            applyDamageToEntity(ctx, target, proj.damage, source, {
              armorBypass: proj.armorBypass,
              knockX: dir * proj.knockback,
              knockY: -45,
            });
            target.flags.burningTimerMs = Math.max(target.flags.burningTimerMs, BURN_DURATION_MS);
            target.burnDpsActive = Math.max(target.burnDpsActive, proj.burnDps ?? 16);
            target.burnSourceId = proj.ownerId;
            target.burnSourceTeam = proj.team;
          });
          continue;
        }

        proj.hitIds.add(target.id);

        if (proj.kind === 'hook') {
          const puller = source;
          applyDamageToEntity(ctx, target, proj.damage, puller, {
            armorBypass: proj.armorBypass,
            stunMs: 280,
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
          shouldRemove = true;
          break;
        }

        const dir = proj.vx >= 0 ? 1 : -1;
        applyDamageToEntity(ctx, target, proj.damage, source, {
          armorBypass: proj.armorBypass,
          knockX: dir * proj.knockback,
          knockY: proj.kind === 'shell' || proj.kind === 'mortar' ? -130 : -45,
        });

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
          triggerBlast(ctx, proj, hitX, hitY);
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
            applyDamageToBoss(ctx, ctx.boss!, proj.damage, source, hitX, hitY, proj.armorBypass);
            ctx.boss!.burnTimerMs = Math.max(ctx.boss!.burnTimerMs, BURN_DURATION_MS);
            ctx.boss!.burnDpsActive = Math.max(ctx.boss!.burnDpsActive, proj.burnDps ?? 16);
            ctx.boss!.burnSourceId = proj.ownerId;
            ctx.boss!.burnSourceTeam = proj.team;
          });
        } else if (proj.kind === 'hook') {
          proj.hitIds.add(ctx.boss.id);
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
          shouldRemove = true;
        } else {
          proj.hitIds.add(ctx.boss.id);
          applyDamageToBoss(ctx, ctx.boss, proj.damage, source, hitX, hitY, proj.armorBypass);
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
            triggerBlast(ctx, proj, hitX, hitY);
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
      if (proj.kind === 'hook' || proj.kind === 'flame' || proj.kind === 'bullet') {
        if (proj.kind === 'bullet') {
          ctx.events.emitVfx('spark', proj.x, proj.y, { radius: 10, intensity: 0.45 });
        }
      } else {
        triggerBlast(ctx, proj, proj.x, proj.y);
      }
      shouldRemove = true;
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

          if (proj.kind === 'mortar' && proj.vy > 0) {
            const surfY = getPlatformSurfaceY(plat, proj.x);
            const prevSurfY = getPlatformSurfaceY(plat, proj.prevX);
            if (
              proj.prevY + proj.radius <= prevSurfY + 8 &&
              proj.y + proj.radius >= surfY &&
              proj.x + proj.radius >= plat.x &&
              proj.x - proj.radius <= plat.x + plat.width
            ) {
              proj.y = surfY - proj.radius;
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
