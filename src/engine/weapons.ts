import {
  PVE_RULES,
  PVP_RULES,
  getDamageMitigationFactor,
  getHullById,
  getPrimaryById,
  getSecondaryById,
  type AudioEventType,
  type GameMode,
  type InputState,
  type PrimaryWeaponId,
} from '@shared/index';
import { applyKnockback, applyRecoil } from './physics';
import {
  GRAVITY,
  circleIntersectsRect,
  clamp,
  getCenteredRect,
  getTopLeftRect,
  isHostileTeam,
  type CombatContext,
  type RuntimeBoss,
  type RuntimeEntity,
  type RuntimeProjectile,
} from './runtime';

export const OVERCHARGE_MULT = 1.45;
export const RAPID_FIRE_MULT = 1.55;
export const WEAK_POINT_MULT = 1.35;
export const SHIELD_SHOCKWAVE_RADIUS = 138;
export const HOOK_PROJECTILE_SPEED = 980;
export const BURN_TICK_MS = 300;
export const SAW_TICK_MS = 80;
export const COMBO_WINDOW_MS = 2800;

export function getEffectiveAmmoRegenMs(ent: RuntimeEntity, mode: GameMode): number {
  const mult = mode === 'pvp' ? PVP_RULES.ammoRegenMultiplier : PVE_RULES.ammoRegenMultiplier;
  return Math.max(120, Math.round(ent.stats.ammoRegenMs * mult));
}

function getAmmoRefillStep(maxAmmo: number): number {
  return maxAmmo >= 12 ? 3 : 1;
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
    sourceTeam?: 'player' | 'enemy' | 'p2' | 'boss';
  },
): DamageResult {
  if (!target.alive) {
    return { dealt: 0, blocked: false, killed: false };
  }
  if (!options?.ignoreInvuln && target.flags.invulnTimerMs > 0) {
    return { dealt: 0, blocked: false, killed: false };
  }

  // Shield absorbs 100% of damage while active.
  if (target.flags.shielding) {
    ctx.events.emitVfx('shield_hit', target.x, target.y + target.height * 0.45, {
      radius: 42,
      color: '#6be7ff',
      intensity: 0.8,
    });
    ctx.events.emitAudio('shield_hit', { volume: 0.65 });
    ctx.events.emitVfx('hit_text', target.x, target.y - 10, {
      text: 'BLOCK',
      color: '#7be3f6',
      intensity: 0.8,
    });
    if (options?.knockX) {
      applyKnockback(target, options.knockX * 0.2, 0, 0, false);
    }
    return { dealt: 0, blocked: true, killed: false };
  }

  const effectiveArmor = target.armor * (1 - clamp(options?.armorBypass ?? 0, 0, 0.9));
  let damage = rawDamage * getDamageMitigationFactor(effectiveArmor);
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
      options.knockX ?? 0,
      options.knockY ?? 0,
      options.stunMs ?? 0,
      options.flip ?? false,
    );
  }

  // Stats & combo bookkeeping.
  if (source) {
    source.damageDealt += finalDamage;
    if (source.isPlayer) {
      ctx.stats.damageDealt += finalDamage;
      source.comboCount += 1;
      source.comboTimerMs = COMBO_WINDOW_MS;
      ctx.stats.maxCombo = Math.max(ctx.stats.maxCombo, source.comboCount);
    }
  }
  if (target.isPlayer) {
    ctx.stats.damageTaken += finalDamage;
  }

  const isCrit = Boolean(options?.crit || finalDamage >= 45);
  ctx.events.emitVfx('hit_text', target.x + (ctx.rng() - 0.5) * 18, target.y - 6, {
    text: options?.textLabel ?? `${finalDamage}`,
    color: isCrit ? '#ffe066' : target.isPlayer ? '#ff6448' : '#ffffff',
    intensity: isCrit ? 1.2 : 0.85,
  });
  ctx.events.emitVfx('spark', target.x, target.y + target.height * 0.45, {
    radius: isCrit ? 22 : 14,
    intensity: isCrit ? 1 : 0.65,
  });
  ctx.events.emitAudio(isCrit ? 'hit_crit' : 'hit_armor', { volume: isCrit ? 0.72 : 0.48 });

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

    if (source) {
      source.kills += 1;
      source.score += target.team === 'enemy' ? 150 : 500;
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
): DamageResult {
  if (!boss.alive || boss.invulnTimerMs > 0) {
    return { dealt: 0, blocked: false, killed: false };
  }

  const distToWeak = Math.hypot(hitX - boss.weakPointX, hitY - boss.weakPointY);
  const hitWeakPoint = boss.weakPointExposed && distToWeak <= 58;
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
    }
  }

  ctx.events.emitVfx('hit_text', hitX, hitY - 8, {
    text: hitWeakPoint ? `${finalDamage}!` : `${finalDamage}`,
    color: hitWeakPoint ? '#ffe066' : '#ffab40',
    intensity: hitWeakPoint ? 1.3 : 0.85,
  });
  ctx.events.emitVfx('spark', hitX, hitY, { radius: 18, intensity: hitWeakPoint ? 1.1 : 0.7 });
  ctx.events.emitAudio(hitWeakPoint ? 'hit_crit' : 'hit_armor', { volume: hitWeakPoint ? 0.72 : 0.45 });
  ctx.onBossDamaged?.(boss, finalDamage);

  if (boss.hp <= 0) {
    boss.alive = false;
    boss.deathExplosionTimerMs = 1500;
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
    if (source) {
      source.kills += 1;
      source.score += 1000;
    }
    return { dealt: finalDamage, blocked: false, killed: true };
  }

  return { dealt: finalDamage, blocked: false, killed: false };
}

export function stepAmmoRegen(ent: RuntimeEntity, dtMs: number, mode: GameMode): void {
  if (ent.ammo >= ent.maxAmmo) {
    ent.ammoRegenTimerMs = 0;
    ent.emergencyRegenTimerMs = 0;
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
  if (ent.flags.stunnedTimerMs > 0 || ent.flags.flipped) return false;
  if (ent.fireCooldownMs > 0 || ent.ammo <= 0) return false;

  const hull = getHullById(ent.blueprint.hullId);
  const primary = getPrimaryById(ent.blueprint.primaryId);
  const profile = primary.profile;

  const rateMult = ent.flags.rapidFireTimerMs > 0 ? RAPID_FIRE_MULT : 1;
  ent.fireCooldownMs = 1000 / Math.max(0.25, ent.stats.fireRate * rateMult);
  ent.ammo -= 1;

  // Determine firing angle.
  let angle = Number.isFinite(input.aimAngle) ? input.aimAngle : ent.facing === 1 ? 0 : Math.PI;
  // Siege mortar automatically arcs slightly upward when aimed flat so it always lobs overhead.
  if (primary.id === 'primary_mortar' && Math.abs(Math.sin(angle)) < 0.36) {
    const dir = Math.cos(angle) >= 0 ? 1 : -1;
    angle = dir === 1 ? -0.52 : Math.PI + 0.52;
  }

  ent.aimAngle = angle;
  if (Math.abs(Math.cos(angle)) > 0.15) {
    ent.facing = Math.cos(angle) >= 0 ? 1 : -1;
  }

  const turretY = ent.y + ent.height * 0.5 + hull.profile.turretOffsetY * 0.65;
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
          ? 900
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
  if (ent.flags.stunnedTimerMs > 0 || ent.flags.flipped) return false;
  if (ent.meleeCooldownMs > 0 || ent.flags.meleeActive) return false;

  const secondary = getSecondaryById(ent.blueprint.secondaryId);
  const profile = secondary.profile;
  const dmgScale = ent.enemyMeta?.damageScale ?? 1;

  ent.meleeCooldownMs = ent.stats.meleeCooldownMs;
  ent.meleeTimerMs = profile.durationMs;
  ent.flags.meleeActive = true;
  ent.meleeHitIds.clear();
  ent.meleeTickAccumMs = 0;
  ent.meleeAngle = ent.facing === 1 ? 0 : Math.PI;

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
      spawnFlameCone(ctx, ent, profile.range, ent.stats.meleeDamage * dmgScale, profile.burnDps * dmgScale);
      break;

    case 'hook': {
      ctx.events.emitAudio('melee_hook', { volume: 0.7 });
      const angle = ent.facing === 1 ? 0 : Math.PI;
      const hookProj: RuntimeProjectile = {
        id: ctx.nextProjectileId(),
        ownerId: ent.id,
        sourceRefId: ent.id,
        team: ent.team,
        ownerTeam: ent.team,
        kind: 'hook',
        x: originX + ent.facing * 12,
        y: originY,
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

function spawnFlameCone(
  ctx: CombatContext,
  ent: RuntimeEntity,
  range: number,
  damage: number,
  burnDps: number,
): void {
  const originX = ent.x + ent.facing * (ent.width * 0.44);
  const originY = ent.y + ent.height * 0.45;
  const baseAngle = ent.facing === 1 ? 0 : Math.PI;
  const puffCount = 3;
  for (let i = 0; i < puffCount; i++) {
    const spread = ((i - 1) * 14 + (ctx.rng() - 0.5) * 10) * (Math.PI / 180);
    const angle = baseAngle + spread;
    const speed = 390 + ctx.rng() * 90;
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
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      radius: 15,
      angle,
      damage: damage * 0.55,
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
    });
  }
  ctx.events.emitVfx('flame', originX + ent.facing * 24, originY, {
    angle: baseAngle,
    radius: range * 0.5,
    color: '#ff5f24',
    secondaryColor: '#ffe066',
    durationMs: 220,
  });

  // Also apply burn refresh directly to any target inside cone.
  for (const target of ctx.entities) {
    if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
    const dx = target.x - ent.x;
    const dy = Math.abs(target.y + target.height * 0.5 - originY);
    if (dx * ent.facing > 0 && Math.abs(dx) <= range && dy <= 58) {
      target.flags.burningTimerMs = Math.max(target.flags.burningTimerMs, 2400);
      target.burnDpsActive = Math.max(target.burnDpsActive, burnDps);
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
      if (ent.isPlayer) {
        ctx.stats.flippedOpponents += 1;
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

  // Crates & secret door melee hit check (PVE only).
  if (ent.isPlayer) {
    damageWorldObjectsInRect(ctx, hitbox, damage, ent.meleeHitIds);
  }
}

function damageWorldObjectsInRect(
  ctx: CombatContext,
  rect: { left: number; right: number; top: number; bottom: number },
  damage: number,
  hitIds?: Set<string>,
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
}

export function stepActiveMelee(ctx: CombatContext, ent: RuntimeEntity, dtMs: number): void {
  if (!ent.flags.meleeActive) return;

  ent.meleeTimerMs -= dtMs;
  const secondary = getSecondaryById(ent.blueprint.secondaryId);
  const profile = secondary.profile;
  const dmgScale = ent.enemyMeta?.damageScale ?? 1;

  if (profile.meleeKind === 'saw') {
    ent.meleeTickAccumMs += dtMs;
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
            knockX: ent.facing * 55,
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
        damageWorldObjectsInRect(ctx, hitbox, tickDmg * 1.4, tempSet);
      }
    }
  } else if (profile.meleeKind === 'drill') {
    executeSingleMeleeArc(ctx, ent, profile.range, ent.stats.meleeDamage * dmgScale, {
      knockX: ent.facing * ent.stats.knockback,
      knockY: -180,
      stunMs: 360,
      flip: false,
      armorBypass: 0.5,
    });
  } else if (profile.meleeKind === 'flamer') {
    ent.meleeTickAccumMs += dtMs;
    if (ent.meleeTickAccumMs >= 110) {
      ent.meleeTickAccumMs -= 110;
      spawnFlameCone(ctx, ent, profile.range, ent.stats.meleeDamage * dmgScale * 0.65, profile.burnDps * dmgScale);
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
    ent.flags.shieldTimerMs = Math.max(0, ent.shieldActiveTimerMs);
    if (ent.shieldActiveTimerMs <= 0) {
      ent.shieldActiveTimerMs = 0;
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

  // Strictly consume 1 non-regenerable charge; does nothing once charges hit 0.
  if (
    risingEdge &&
    ent.alive &&
    ent.shieldCharges > 0 &&
    !ent.flags.shielding &&
    ent.shieldCooldownMs <= 0 &&
    ent.flags.stunnedTimerMs <= 0
  ) {
    ent.shieldCharges -= 1;
    ent.flags.shielding = true;
    ent.shieldActiveTimerMs = PVP_RULES.shieldDurationMs;
    ent.flags.shieldTimerMs = PVP_RULES.shieldDurationMs;
    ent.shieldCooldownMs = PVP_RULES.shieldCooldownMs;
    ent.shieldCooldownProgress = 0;

    if (ent.isPlayer) {
      ctx.stats.shieldsUsed += 1;
    }

    ctx.events.emitAudio('shield_up', { volume: 0.72 });
    ctx.events.emitVfx('shockwave', ent.x, ent.y + ent.height * 0.5, {
      radius: SHIELD_SHOCKWAVE_RADIUS,
      color: '#6be7ff',
      intensity: 1,
      durationMs: 280,
    });

    // Short-range defensive knockback shockwave.
    for (const target of ctx.entities) {
      if (!target.alive || !isHostileTeam(ent.team, target.team)) continue;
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
  if (ent.fireCooldownMs > 0) ent.fireCooldownMs = Math.max(0, ent.fireCooldownMs - dtMs);
  if (ent.meleeCooldownMs > 0) ent.meleeCooldownMs = Math.max(0, ent.meleeCooldownMs - dtMs);
  ent.meleeCooldownProgress =
    ent.stats.meleeCooldownMs > 0
      ? clamp(1 - ent.meleeCooldownMs / ent.stats.meleeCooldownMs, 0, 1)
      : 1;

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
      const dmg = Math.max(3, (ent.burnDpsActive || 20) * (BURN_TICK_MS / 1000));
      applyDamageToEntity(ctx, ent, dmg, null, {
        armorBypass: 0.4,
        ignoreInvuln: true,
        textLabel: `${Math.round(dmg)}`,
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

  if (proj.team === 'player') {
    const blastBox = { left: x - radius, right: x + radius, top: y - radius, bottom: y + radius };
    damageWorldObjectsInRect(ctx, blastBox, proj.damage * 0.85, proj.hitIds);
  }
}

export function stepProjectiles(ctx: CombatContext, dtSec: number): void {
  const dtMs = dtSec * 1000;

  for (let i = ctx.projectiles.length - 1; i >= 0; i--) {
    const proj = ctx.projectiles[i]!;
    proj.ageMs += dtMs;
    if (proj.ageMs >= proj.maxLifeMs) {
      if (proj.kind === 'mortar' || proj.kind === 'shell' || proj.kind === 'boss_missile') {
        triggerBlast(ctx, proj, proj.x, proj.y);
      }
      ctx.projectiles.splice(i, 1);
      continue;
    }

    proj.vy += GRAVITY * proj.gravityScale * dtSec;
    proj.x += proj.vx * dtSec;
    proj.y += proj.vy * dtSec;
    proj.angle = Math.atan2(proj.vy, proj.vx);

    if (proj.trail) {
      proj.trail.push({ x: proj.x, y: proj.y });
      if (proj.trail.length > 6) proj.trail.shift();
    }

    const source = ctx.entities.find((e) => e.id === proj.ownerId) ?? null;
    let shouldRemove = false;

    // Out of horizontal world bounds.
    if (proj.x < -80 || proj.x > ctx.bounds.worldWidth + 80 || proj.y < -260) {
      ctx.projectiles.splice(i, 1);
      continue;
    }

    // Secret door lock hit check (PVE player shots).
    if (
      proj.team === 'player' &&
      ctx.secretDoor &&
      ctx.secretDoor.active &&
      !ctx.secretDoor.triggered &&
      proj.kind !== 'hook'
    ) {
      const doorRect = getTopLeftRect(
        ctx.secretDoor.x,
        ctx.secretDoor.y,
        ctx.secretDoor.width,
        ctx.secretDoor.height,
      );
      if (circleIntersectsRect(proj.x, proj.y, proj.radius, doorRect)) {
        const opened = damageSecretDoor(ctx, proj.damage);
        if (opened) {
          return;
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
        if (circleIntersectsRect(proj.x, proj.y, proj.radius, cRect)) {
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

    // Entity hit check.
    if (!shouldRemove) {
      for (const target of ctx.entities) {
        if (!target.alive || !isHostileTeam(proj.team, target.team)) continue;
        if (proj.hitIds.has(target.id)) continue;
        const tRect = getCenteredRect(target.x, target.y, target.width, target.height);
        if (!circleIntersectsRect(proj.x, proj.y, proj.radius, tRect)) continue;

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

        if (proj.kind === 'flame') {
          target.flags.burningTimerMs = Math.max(target.flags.burningTimerMs, 2200);
          target.burnDpsActive = Math.max(target.burnDpsActive, 22);
        }

        if (proj.blastRadius >= 32) {
          triggerBlast(ctx, proj, proj.x, proj.y);
        }

        if (!proj.piercing) {
          shouldRemove = true;
          break;
        }
      }
    }

    // Boss hit check.
    if (!shouldRemove && ctx.boss && ctx.boss.alive && isHostileTeam(proj.team, 'boss')) {
      if (!proj.hitIds.has(ctx.boss.id)) {
        const bRect = getCenteredRect(ctx.boss.x, ctx.boss.y, ctx.boss.width, ctx.boss.height);
        if (circleIntersectsRect(proj.x, proj.y, proj.radius, bRect)) {
          proj.hitIds.add(ctx.boss.id);
          applyDamageToBoss(ctx, ctx.boss, proj.damage, source, proj.x, proj.y, proj.armorBypass);
          if (proj.blastRadius >= 32) {
            triggerBlast(ctx, proj, proj.x, proj.y);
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

    // Solid (non-oneWay) platform collision.
    if (!shouldRemove && proj.kind !== 'hook') {
      for (const plat of ctx.platforms) {
        if (plat.oneWay !== false) continue;
        const pRect = getTopLeftRect(plat.x, plat.y, plat.width, plat.height);
        if (circleIntersectsRect(proj.x, proj.y, proj.radius, pRect)) {
          if (proj.blastRadius >= 32) triggerBlast(ctx, proj, proj.x, proj.y);
          shouldRemove = true;
          break;
        }
      }
    }

    if (shouldRemove) {
      ctx.projectiles.splice(i, 1);
    }
  }
}
