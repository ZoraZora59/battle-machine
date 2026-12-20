import {
  PRESET_BLUEPRINTS,
  cloneBlueprint,
  createNeutralInput,
  type BossDef,
  type EnemyArchetype,
  type InputState,
  type VehicleBlueprint,
} from '@shared/index';
import { applyDamageToEntity } from './weapons';
import {
  clamp,
  createRuntimeEntity,
  type CombatContext,
  type EnemyAiMemory,
  type RuntimeBoss,
  type RuntimeEntity,
  type RuntimeProjectile,
} from './runtime';

interface ArchetypeConfig {
  label: string;
  blueprint: VehicleBlueprint;
  preferredRangeMin: number;
  preferredRangeMax: number;
  aggression: number;
  baseHpScale: number;
}

function makeBlueprint(
  id: string,
  name: string,
  presetIndex: number,
  overrides: Partial<Pick<VehicleBlueprint, 'hullId' | 'chassisId' | 'primaryId' | 'secondaryId' | 'paintId' | 'pilotId'>>,
): VehicleBlueprint {
  const base = cloneBlueprint(PRESET_BLUEPRINTS[presetIndex] ?? PRESET_BLUEPRINTS[0]!);
  return {
    ...base,
    id,
    name,
    isPreset: false,
    ...overrides,
  };
}

const ARCHETYPE_CONFIGS: Readonly<Record<EnemyArchetype, ArchetypeConfig>> = {
  scout_bot: {
    label: '侦察机兵',
    blueprint: makeBlueprint('enemy_scout_bot', '侦察机兵', 1, {
      hullId: 'hull_scout',
      chassisId: 'chassis_twin_tread',
      primaryId: 'primary_twin_mg',
      secondaryId: 'secondary_flipper',
      paintId: 'paint_olive_steel',
    }),
    preferredRangeMin: 220,
    preferredRangeMax: 380,
    aggression: 0.55,
    baseHpScale: 0.52,
  },
  saw_roller: {
    label: '锯轮狂徒',
    blueprint: makeBlueprint('enemy_saw_roller', '锯轮狂徒', 0, {
      hullId: 'hull_spike',
      chassisId: 'chassis_saw_wheel',
      primaryId: 'primary_twin_mg',
      secondaryId: 'secondary_chainsaw',
      paintId: 'paint_crimson_rust',
    }),
    preferredRangeMin: 0,
    preferredRangeMax: 95,
    aggression: 0.95,
    baseHpScale: 0.65,
  },
  mortar_buggy: {
    label: '迫击炮车',
    blueprint: makeBlueprint('enemy_mortar_buggy', '迫击炮车', 2, {
      hullId: 'hull_scout',
      chassisId: 'chassis_twin_tread',
      primaryId: 'primary_mortar',
      secondaryId: 'secondary_drill',
      paintId: 'paint_hazard_amber',
    }),
    preferredRangeMin: 340,
    preferredRangeMax: 560,
    aggression: 0.35,
    baseHpScale: 0.62,
  },
  shield_bruiser: {
    label: '重甲铁卫',
    blueprint: makeBlueprint('enemy_shield_bruiser', '重甲铁卫', 0, {
      hullId: 'hull_bastion',
      chassisId: 'chassis_twin_tread',
      primaryId: 'primary_howitzer',
      secondaryId: 'secondary_flipper',
      paintId: 'paint_gunmetal',
    }),
    preferredRangeMin: 70,
    preferredRangeMax: 220,
    aggression: 0.78,
    baseHpScale: 0.85,
  },
  flamer_walker: {
    label: '烈焰步兵',
    blueprint: makeBlueprint('enemy_flamer_walker', '烈焰步兵', 3, {
      hullId: 'hull_spike',
      chassisId: 'chassis_quad_leg',
      primaryId: 'primary_howitzer',
      secondaryId: 'secondary_flamer',
      paintId: 'paint_crimson_rust',
    }),
    preferredRangeMin: 60,
    preferredRangeMax: 150,
    aggression: 0.85,
    baseHpScale: 0.68,
  },
  plasma_drone: {
    label: '等离子浮机',
    blueprint: makeBlueprint('enemy_plasma_drone', '等离子浮机', 4, {
      hullId: 'hull_dome',
      chassisId: 'chassis_hover_jet',
      primaryId: 'primary_plasma',
      secondaryId: 'secondary_hook',
      paintId: 'paint_cobalt_storm',
    }),
    preferredRangeMin: 200,
    preferredRangeMax: 360,
    aggression: 0.68,
    baseHpScale: 0.64,
  },
};

export function createEnemyEntity(
  id: string,
  archetype: EnemyArchetype,
  x: number,
  groundY: number,
  hpScale = 1,
  damageScale = 1,
  _blueprintId?: string,
): RuntimeEntity {
  const cfg = ARCHETYPE_CONFIGS[archetype];
  const meta: EnemyAiMemory = {
    actionTimerMs: 0,
    strafeDir: -1,
    jumpCooldownMs: 800,
    guardTimerMs: 0,
    firePauseTimerMs: 500 + (x % 600),
    damageScale: damageScale * 0.52,
    preferredRangeMin: cfg.preferredRangeMin,
    preferredRangeMax: cfg.preferredRangeMax,
    aggression: cfg.aggression,
  };

  return createRuntimeEntity({
    id,
    team: 'enemy',
    isPlayer: false,
    name: cfg.label,
    archetype,
    blueprint: cfg.blueprint,
    x,
    groundY,
    facing: -1,
    reserveAmmo: 999,
    maxShieldCharges: 0,
    hpScale: cfg.baseHpScale * hpScale,
    enemyMeta: meta,
  });
}

export function computeEnemyInput(
  enemy: RuntimeEntity,
  player: RuntimeEntity | undefined,
  dtMs: number,
  rng: () => number,
): InputState {
  const input = createNeutralInput();
  if (!enemy.alive || !player || !player.alive || !enemy.enemyMeta) {
    return input;
  }

  const meta = enemy.enemyMeta;
  meta.actionTimerMs -= dtMs;
  if (meta.jumpCooldownMs > 0) meta.jumpCooldownMs -= dtMs;
  if (meta.firePauseTimerMs > 0) meta.firePauseTimerMs -= dtMs;

  const dx = player.x - enemy.x;
  const dy = player.y + player.height * 0.5 - (enemy.y + enemy.height * 0.5);
  const absDx = Math.abs(dx);
  const dirToPlayer: 1 | -1 = dx >= 0 ? 1 : -1;

  input.aimAngle = Math.atan2(dy - 6, dx);

  if (absDx > meta.preferredRangeMax) {
    if (dirToPlayer === 1) input.right = true;
    else input.left = true;
  } else if (absDx < meta.preferredRangeMin) {
    if (enemy.archetype === 'saw_roller' || enemy.archetype === 'flamer_walker') {
      // Rushers keep pressing in.
      if (dirToPlayer === 1) input.right = true;
      else input.left = true;
    } else {
      // Ranged units kite backward.
      if (dirToPlayer === 1) input.left = true;
      else input.right = true;
    }
  } else if (meta.actionTimerMs <= 0) {
    meta.strafeDir = rng() < 0.5 ? 1 : -1;
    meta.actionTimerMs = 600 + rng() * 900;
  } else {
    if (meta.strafeDir === 1) input.right = true;
    else input.left = true;
  }

  // Hop up to chase player or dodge.
  if (meta.jumpCooldownMs <= 0 && (dy < -85 || (enemy.archetype === 'plasma_drone' && rng() < 0.04))) {
    input.jump = true;
    meta.jumpCooldownMs = enemy.archetype === 'plasma_drone' ? 1400 : 2200;
  }

  // Archetype-specific arcade-paced weapon triggers (fair fire cadence with pauses).
  const canShoot = meta.firePauseTimerMs <= 0 && enemy.fireCooldownMs <= 0;
  switch (enemy.archetype) {
    case 'saw_roller':
      input.fireSecondary = absDx <= 105 && meta.firePauseTimerMs <= 200;
      if (input.fireSecondary) {
        meta.firePauseTimerMs = 900 + rng() * 500;
      } else if (canShoot && absDx > 160 && absDx < 460) {
        input.firePrimary = true;
        meta.firePauseTimerMs = 1900 + rng() * 800;
      }
      break;
    case 'flamer_walker':
      if (absDx <= 155 && meta.firePauseTimerMs <= 0) {
        input.fireSecondary = true;
        meta.firePauseTimerMs = 1200 + rng() * 600;
      } else if (canShoot && absDx > 180 && absDx < 520) {
        input.firePrimary = true;
        meta.firePauseTimerMs = 1700 + rng() * 700;
      }
      break;
    case 'shield_bruiser':
      if (absDx <= 100 && meta.firePauseTimerMs <= 0) {
        input.fireSecondary = true;
        meta.firePauseTimerMs = 1300 + rng() * 600;
      } else if (canShoot && absDx >= 100 && absDx < 600) {
        input.firePrimary = true;
        meta.firePauseTimerMs = 1550 + rng() * 650;
      }
      break;
    case 'mortar_buggy':
      if (canShoot && absDx >= 180 && absDx < 760) {
        input.firePrimary = true;
        meta.firePauseTimerMs = 1900 + rng() * 800;
      }
      input.fireSecondary = absDx < 95 && meta.firePauseTimerMs <= 0;
      break;
    case 'plasma_drone':
      if (canShoot && absDx < 660) {
        input.firePrimary = true;
        meta.firePauseTimerMs = 1400 + rng() * 650;
      } else if (absDx > 170 && absDx < 280 && meta.firePauseTimerMs <= 0) {
        input.fireSecondary = true;
        meta.firePauseTimerMs = 2400 + rng() * 800;
      }
      break;
    case 'scout_bot':
    default:
      if (canShoot && absDx < 600) {
        input.firePrimary = true;
        meta.firePauseTimerMs = 1250 + rng() * 650;
      }
      input.fireSecondary = absDx < 80 && meta.firePauseTimerMs <= 0;
      break;
  }

  // Ensure facing toward player when attacking at close range.
  if (input.fireSecondary && absDx < 180) {
    enemy.facing = dirToPlayer;
  }

  return input;
}

export function createRuntimeBoss(def: BossDef, worldWidth: number, groundY: number): RuntimeBoss {
  const firstPhase = def.phases[0]!;
  const startX = Math.max(worldWidth - def.width * 0.9 - 80, worldWidth * 0.72);
  const startY = groundY - def.height;
  return {
    id: def.id,
    name: def.name,
    nameEn: def.nameEn,
    x: startX,
    y: startY,
    vx: 0,
    vy: 0,
    width: def.width,
    height: def.height,
    facing: -1,
    hp: def.maxHp,
    maxHp: def.maxHp,
    armor: def.armor,
    phase: firstPhase.phase,
    totalPhases: def.phases.length,
    phaseName: firstPhase.name,
    attackState: 'idle',
    attackProgress: 0,
    weakPointX: startX + def.weakPointOffset.x,
    weakPointY: startY + def.height * 0.5 + def.weakPointOffset.y,
    weakPointExposed: false,
    hitFlash: 0,
    alive: true,
    primaryColor: def.primaryColor,
    secondaryColor: def.secondaryColor,
    accentColor: def.accentColor,
    attackTimerMs: 1100,
    stateDurationMs: 1100,
    pendingAttack: null,
    attackPatternIndex: 0,
    subTimerMs: 0,
    laserAngle: Math.PI,
    deathExplosionTimerMs: 0,
    summonedCount: 0,
    phaseTransitionFlashMs: 0,
    chargeDir: -1,
    contactDamageCooldownMs: 0,
    invulnTimerMs: 0,
    speedMult: firstPhase.speedMult,
    fireRateMult: firstPhase.fireRateMult,
  };
}

export interface BossStepCallbacks {
  onSummonEnemy: (archetype: EnemyArchetype, x: number) => void;
  onDeathSequenceComplete: () => void;
}

export function stepBoss(
  ctx: CombatContext,
  boss: RuntimeBoss,
  def: BossDef,
  player: RuntimeEntity | undefined,
  dtSec: number,
  callbacks: BossStepCallbacks,
): void {
  const dtMs = dtSec * 1000;
  boss.hitFlash = Math.max(0, boss.hitFlash - dtSec * 6.5);

  if (!boss.alive) {
    if (boss.deathExplosionTimerMs > 0) {
      boss.deathExplosionTimerMs -= dtMs;
      boss.subTimerMs -= dtMs;
      if (boss.subTimerMs <= 0) {
        boss.subTimerMs = 170;
        const ex = boss.x + (ctx.rng() - 0.5) * boss.width * 0.85;
        const ey = boss.y + ctx.rng() * boss.height * 0.85;
        ctx.events.emitVfx('explosion', ex, ey, { radius: 75 + ctx.rng() * 45, intensity: 1.3 });
        ctx.events.emitVfx('debris', ex, ey, { radius: 60, intensity: 1 });
        ctx.events.emitAudio('explosion_lg', { volume: 0.72 });
        ctx.requestCameraShake(9);
      }
      if (boss.deathExplosionTimerMs <= 0) {
        callbacks.onDeathSequenceComplete();
      }
    }
    return;
  }

  if (boss.invulnTimerMs > 0) boss.invulnTimerMs = Math.max(0, boss.invulnTimerMs - dtMs);
  if (boss.phaseTransitionFlashMs > 0) {
    boss.phaseTransitionFlashMs = Math.max(0, boss.phaseTransitionFlashMs - dtMs);
  }

  // Check multi-phase transitions based on HP ratio thresholds.
  const hpRatio = boss.hp / Math.max(1, boss.maxHp);
  let targetPhase = def.phases[0]!;
  for (const p of def.phases) {
    if (hpRatio <= p.hpRatioThreshold) {
      targetPhase = p;
    }
  }
  if (targetPhase.phase > boss.phase) {
    boss.phase = targetPhase.phase;
    boss.phaseName = targetPhase.name;
    boss.speedMult = targetPhase.speedMult;
    boss.fireRateMult = targetPhase.fireRateMult;
    boss.attackPatternIndex = 0;
    boss.attackState = 'stunned';
    boss.attackTimerMs = 950;
    boss.stateDurationMs = 950;
    boss.weakPointExposed = true;
    boss.phaseTransitionFlashMs = 950;
    boss.vx = 0;
    ctx.events.emitVfx('boss_roar', boss.x, boss.y + boss.height * 0.45, {
      radius: 170,
      color: boss.accentColor,
      intensity: 1.4,
      durationMs: 700,
    });
    ctx.events.emitVfx('shockwave', boss.x, boss.y + boss.height * 0.65, {
      radius: 240,
      color: boss.accentColor,
      intensity: 1.2,
      durationMs: 420,
    });
    ctx.events.emitAudio('boss_warning', { volume: 0.9 });
    ctx.requestCameraShake(13);
  }

  const activePhaseDef = def.phases.find((p) => p.phase === boss.phase) ?? def.phases[0]!;
  if (player && player.alive && boss.attackState !== 'charge') {
    boss.facing = player.x < boss.x ? -1 : 1;
  }

  boss.attackTimerMs -= dtMs;
  boss.attackProgress = clamp(1 - boss.attackTimerMs / Math.max(1, boss.stateDurationMs), 0, 1);

  switch (boss.attackState) {
    case 'idle': {
      boss.weakPointExposed = false;
      // Gently patrol toward preferred spacing.
      if (player) {
        const dist = player.x - boss.x;
        const desiredDist = Math.abs(dist);
        if (desiredDist > 460) {
          boss.vx = Math.sign(dist) * 95 * boss.speedMult;
        } else if (desiredDist < 220) {
          boss.vx = -Math.sign(dist) * 65 * boss.speedMult;
        } else {
          boss.vx *= 0.9;
        }
      }
      if (boss.attackTimerMs <= 0) {
        const nextPattern =
          activePhaseDef.attackPattern[boss.attackPatternIndex % activePhaseDef.attackPattern.length] ?? 'barrage';
        boss.attackPatternIndex += 1;
        boss.pendingAttack = nextPattern;
        boss.attackState = 'telegraph';
        boss.stateDurationMs = Math.max(420, Math.round(680 / Math.max(0.8, boss.speedMult * 0.85)));
        boss.attackTimerMs = boss.stateDurationMs;
        boss.weakPointExposed = true;
        boss.vx = 0;
        boss.chargeDir = player && player.x < boss.x ? -1 : 1;
        ctx.events.emitVfx('spark', boss.weakPointX, boss.weakPointY, {
          radius: 30,
          color: boss.accentColor,
          intensity: 1,
        });
      }
      break;
    }

    case 'telegraph': {
      boss.vx = 0;
      boss.weakPointExposed = true;
      if (boss.attackTimerMs <= 0) {
        const atk = boss.pendingAttack ?? 'barrage';
        boss.pendingAttack = null;
        boss.attackState = atk;
        boss.subTimerMs = 0;
        boss.weakPointExposed = atk === 'barrage' || atk === 'laser_sweep';
        switch (atk) {
          case 'charge':
            boss.stateDurationMs = 900;
            boss.facing = boss.chargeDir;
            boss.vx = boss.chargeDir * 440 * boss.speedMult;
            ctx.events.emitVfx('boss_roar', boss.x, boss.y + boss.height * 0.5, {
              radius: 90,
              color: boss.accentColor,
            });
            break;
          case 'barrage':
            boss.stateDurationMs = Math.round(1450 / Math.max(1, boss.fireRateMult * 0.75));
            break;
          case 'slam':
            boss.stateDurationMs = 820;
            boss.vy = -520;
            break;
          case 'summon':
            boss.stateDurationMs = 900;
            break;
          case 'laser_sweep':
            boss.stateDurationMs = 1300;
            boss.laserAngle = boss.facing === -1 ? Math.PI + 0.55 : -0.55;
            break;
        }
        boss.attackTimerMs = boss.stateDurationMs;
      }
      break;
    }

    case 'charge': {
      boss.vx = boss.chargeDir * 430 * boss.speedMult;
      if (boss.attackTimerMs <= 0) {
        boss.vx = 0;
        boss.attackState = 'stunned';
        boss.stateDurationMs = 680;
        boss.attackTimerMs = 680;
        boss.weakPointExposed = true;
      }
      break;
    }

    case 'barrage': {
      boss.vx *= 0.85;
      boss.subTimerMs -= dtMs;
      const fireInterval = Math.max(240, Math.round(480 / boss.fireRateMult));
      if (boss.subTimerMs <= 0 && player) {
        boss.subTimerMs = fireInterval;
        const turretX = boss.x + boss.facing * (boss.width * 0.36);
        const turretY = boss.y + boss.height * 0.34;
        const baseAngle = Math.atan2(player.y + player.height * 0.45 - turretY, player.x - turretX);
        const count = boss.phase >= 3 ? 3 : 2;
        for (let k = 0; k < count; k++) {
          const offset = (k - (count - 1) / 2) * 0.16;
          const angle = baseAngle + offset;
          const isMissile = boss.phase >= 2 && k === 1;
          const speed = isMissile ? 520 : 470 + boss.phase * 40;
          const proj: RuntimeProjectile = {
            id: ctx.nextProjectileId(),
            ownerId: boss.id,
            sourceRefId: boss.id,
            team: 'boss',
            ownerTeam: 'boss',
            kind: isMissile ? 'boss_missile' : 'boss_orb',
            x: turretX,
            y: turretY,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            radius: isMissile ? 10 : 12,
            angle,
            damage: isMissile ? 24 : 18 + boss.phase * 2,
            blastRadius: isMissile ? 58 : 34,
            color: isMissile ? '#ff7034' : boss.accentColor,
            ageMs: 0,
            maxLifeMs: 2800,
            piercing: false,
            gravityScale: isMissile ? 0.18 : 0.06,
            trail: [{ x: turretX, y: turretY }],
            hitIds: new Set<string>(),
            armorBypass: 0.1,
            knockback: 140,
            pullForce: 0,
          };
          ctx.projectiles.push(proj);
        }
        ctx.events.emitVfx('muzzle', turretX, turretY, {
          angle: baseAngle,
          radius: 26,
          color: boss.accentColor,
        });
        ctx.events.emitAudio(boss.phase >= 2 ? 'fire_mortar' : 'fire_plasma', { volume: 0.58 });
      }
      if (boss.attackTimerMs <= 0) {
        boss.attackState = 'idle';
        boss.stateDurationMs = Math.max(700, 1100 - boss.phase * 120);
        boss.attackTimerMs = boss.stateDurationMs;
      }
      break;
    }

    case 'slam': {
      boss.vx = player ? Math.sign(player.x - boss.x) * 140 * boss.speedMult : 0;
      if (boss.attackTimerMs <= 0) {
        boss.attackState = 'idle';
        boss.stateDurationMs = 980;
        boss.attackTimerMs = 980;
      }
      break;
    }

    case 'summon': {
      if (boss.subTimerMs === 0) {
        boss.subTimerMs = 1;
        const activeAllies = ctx.entities.filter((e) => e.alive && e.team === 'enemy').length;
        const types = activePhaseDef.summonTypes ?? ['saw_roller'];
        if (activeAllies < 3) {
          const spawnCount = Math.min(2, 3 - activeAllies);
          for (let i = 0; i < spawnCount; i++) {
            const archetype = types[i % types.length] ?? 'saw_roller';
            const sx = clamp(boss.x + boss.facing * (140 + i * 90), 140, ctx.bounds.worldWidth - 140);
            callbacks.onSummonEnemy(archetype, sx);
            ctx.events.emitVfx('shockwave', sx, ctx.bounds.groundY - 30, {
              radius: 56,
              color: boss.accentColor,
            });
          }
          ctx.events.emitAudio('boss_warning', { volume: 0.65, pitch: 1.25 });
        }
      }
      if (boss.attackTimerMs <= 0) {
        boss.attackState = 'idle';
        boss.stateDurationMs = 900;
        boss.attackTimerMs = 900;
      }
      break;
    }

    case 'laser_sweep': {
      boss.vx = 0;
      const startAngle = boss.facing === -1 ? Math.PI + 0.55 : -0.55;
      const endAngle = boss.facing === -1 ? Math.PI - 0.35 : 0.35;
      boss.laserAngle = startAngle + (endAngle - startAngle) * boss.attackProgress;
      const originX = boss.x + boss.facing * (boss.width * 0.3);
      const originY = boss.y + boss.height * 0.38;
      const beamLen = 780;

      boss.subTimerMs -= dtMs;
      if (boss.subTimerMs <= 0) {
        boss.subTimerMs = 95;
        const endX = originX + Math.cos(boss.laserAngle) * beamLen;
        const endY = originY + Math.sin(boss.laserAngle) * beamLen;
        ctx.events.emitVfx('lightning', originX, originY, {
          dx: endX - originX,
          dy: endY - originY,
          color: boss.accentColor,
          intensity: 1.2,
          durationMs: 120,
        });

        if (player && player.alive) {
          const px = player.x;
          const py = player.y + player.height * 0.5;
          const dirX = Math.cos(boss.laserAngle);
          const dirY = Math.sin(boss.laserAngle);
          const relX = px - originX;
          const relY = py - originY;
          const proj = relX * dirX + relY * dirY;
          if (proj > 0 && proj < beamLen) {
            const perpDist = Math.abs(relX * -dirY + relY * dirX);
            if (perpDist <= Math.max(player.width, player.height) * 0.45) {
              applyDamageToEntity(ctx, player, 10 + boss.phase * 2, null, {
                armorBypass: 0.3,
                knockX: boss.facing * 90,
                knockY: -70,
              });
            }
          }
        }
      }

      if (boss.attackTimerMs <= 0) {
        boss.attackState = 'stunned';
        boss.stateDurationMs = 600;
        boss.attackTimerMs = 600;
        boss.weakPointExposed = true;
      }
      break;
    }

    case 'stunned': {
      boss.vx *= 0.86;
      boss.weakPointExposed = true;
      if (boss.attackTimerMs <= 0) {
        boss.attackState = 'idle';
        boss.stateDurationMs = Math.max(600, 960 - boss.phase * 100);
        boss.attackTimerMs = boss.stateDurationMs;
      }
      break;
    }
  }

  // Boss physics & horizontal clamp.
  boss.vy += 1250 * dtSec;
  boss.x += boss.vx * dtSec;
  boss.y += boss.vy * dtSec;

  const minX = ctx.bounds.wallInset + boss.width * 0.5;
  const maxX = ctx.bounds.worldWidth - ctx.bounds.wallInset - boss.width * 0.5;
  if (boss.x < minX) {
    boss.x = minX;
    if (boss.attackState === 'charge') boss.chargeDir = 1;
    boss.vx = 0;
  } else if (boss.x > maxX) {
    boss.x = maxX;
    if (boss.attackState === 'charge') boss.chargeDir = -1;
    boss.vx = 0;
  }

  if (boss.y + boss.height >= ctx.bounds.groundY) {
    const slamImpact = boss.attackState === 'slam' && boss.vy > 0 && boss.subTimerMs === 0;
    boss.y = ctx.bounds.groundY - boss.height;
    boss.vy = 0;
    if (slamImpact) {
      boss.subTimerMs = 1;
      ctx.events.emitVfx('shockwave', boss.x, ctx.bounds.groundY - 6, {
        radius: 260,
        color: '#ff9d2e',
        intensity: 1.3,
        durationMs: 360,
      });
      ctx.events.emitVfx('explosion', boss.x, ctx.bounds.groundY - 24, {
        radius: 96,
        intensity: 1.1,
      });
      ctx.events.emitAudio('explosion_lg', { volume: 0.88 });
      ctx.requestCameraShake(12);
      if (player && player.alive && player.flags.grounded && Math.abs(player.x - boss.x) <= 320) {
        applyDamageToEntity(ctx, player, 26 + boss.phase * 4, null, {
          knockX: (player.x >= boss.x ? 1 : -1) * 280,
          knockY: -360,
          stunMs: 420,
          flip: true,
        });
      }
    }
  }

  // World-space weak point coordinates (flips cleanly with boss.facing).
  boss.weakPointX = boss.x + (boss.facing === -1 ? def.weakPointOffset.x : -def.weakPointOffset.x);
  boss.weakPointY = boss.y + boss.height * 0.5 + def.weakPointOffset.y;
}
