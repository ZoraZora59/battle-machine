import {
  PRESET_BLUEPRINTS,
  cloneBlueprint,
  createNeutralInput,
  type BossDef,
  type EnemyArchetype,
  type EnemyEliteKind,
  type InputState,
  type PlatformDef,
  type VehicleBlueprint,
} from '@shared/index';
import { applyDamageToBoss, applyDamageToEntity, BURN_TICK_MS, CRYO_SLOW_DURATION_MS } from './weapons';
import {
  BOSS_DEATH_DURATION_MS,
  clamp,
  createRuntimeEntity,
  type CombatContext,
  type EnemyAiMemory,
  type EventQueue,
  type RuntimeBoss,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeJumpPad,
  type RuntimeProjectile,
  type RuntimeProp,
  type WorldBounds,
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
  sniper_mech: {
    label: '狙击重机',
    blueprint: makeBlueprint('enemy_sniper_mech', '狙击重机', 2, {
      hullId: 'hull_viper',
      chassisId: 'chassis_quad_leg',
      primaryId: 'primary_railgun',
      secondaryId: 'secondary_emp',
      paintId: 'paint_neon_cyber',
    }),
    preferredRangeMin: 360,
    preferredRangeMax: 660,
    aggression: 0.52,
    baseHpScale: 0.56,
  },
  cryo_bomber: {
    label: '寒霜投弹手',
    blueprint: makeBlueprint('enemy_cryo_bomber', '寒霜投弹手', 5, {
      hullId: 'hull_dome',
      chassisId: 'chassis_mag_track',
      primaryId: 'primary_mortar',
      secondaryId: 'secondary_emp',
      paintId: 'paint_arctic_camo',
    }),
    preferredRangeMin: 240,
    preferredRangeMax: 490,
    aggression: 0.62,
    baseHpScale: 0.72,
  },
};

export function applyEliteAffix(
  enemy: RuntimeEntity,
  eliteKind?: EnemyEliteKind,
): RuntimeEntity {
  if (!eliteKind) return enemy;
  enemy.eliteKind = eliteKind;
  switch (eliteKind) {
    case 'armored':
      enemy.maxHp = Math.round(enemy.maxHp * 1.65);
      enemy.hp = enemy.maxHp;
      enemy.armor += 16;
      break;
    case 'berserk':
      enemy.maxHp = Math.round(enemy.maxHp * 1.25);
      enemy.hp = enemy.maxHp;
      if (enemy.enemyMeta) {
        enemy.enemyMeta.damageScale *= 1.25;
      }
      break;
    case 'volatile':
      enemy.maxHp = Math.round(enemy.maxHp * 1.35);
      enemy.hp = enemy.maxHp;
      break;
  }
  return enemy;
}

export function createEnemyEntity(
  id: string,
  archetype: EnemyArchetype,
  x: number,
  groundY: number,
  hpScale = 1,
  damageScale = 1,
  blueprintId?: string,
  eliteKind?: EnemyEliteKind,
): RuntimeEntity {
  const cfg = ARCHETYPE_CONFIGS[archetype];
  const matchedPreset = blueprintId
    ? PRESET_BLUEPRINTS.find((b) => b.id === blueprintId)
    : undefined;
  const resolvedBp: VehicleBlueprint = matchedPreset
    ? {
        ...cloneBlueprint(matchedPreset),
        id: `enemy_${archetype}_${matchedPreset.id}`,
        name: cfg.label,
        isPreset: false,
      }
    : cfg.blueprint;

  const meta: EnemyAiMemory = {
    actionTimerMs: 0,
    strafeDir: -1,
    jumpCooldownMs: 800,
    jumpHoldMs: 0,
    guardTimerMs: archetype === 'shield_bruiser' ? 1200 : 0,
    guardCooldownMs: archetype === 'shield_bruiser' ? 2200 : 0,
    firePauseTimerMs: 500 + (x % 600),
    damageScale:
      damageScale *
      (archetype === 'mortar_buggy' || archetype === 'cryo_bomber'
        ? 0.42
        : archetype === 'sniper_mech'
          ? 0.62
          : 0.48),
    preferredRangeMin: cfg.preferredRangeMin,
    preferredRangeMax: cfg.preferredRangeMax,
    aggression: cfg.aggression,
  };

  const entity = createRuntimeEntity({
    id,
    team: 'enemy',
    isPlayer: false,
    name: cfg.label,
    archetype,
    blueprint: resolvedBp,
    x,
    groundY,
    facing: -1,
    reserveAmmo: 999,
    maxShieldCharges: 0,
    hpScale: cfg.baseHpScale * hpScale,
    eliteKind,
    enemyMeta: meta,
  });
  return applyEliteAffix(entity, eliteKind);
}

function isHazardAhead(
  x: number,
  y: number,
  height: number,
  moveDir: number,
  hazards: readonly RuntimeHazard[],
): boolean {
  if (moveDir === 0 || hazards.length === 0) return false;
  const probeX = x + moveDir * 95;
  const feetY = y + height;
  for (const h of hazards) {
    if (!h.active && !h.warning) continue;
    if (feetY < h.y - 24) continue;
    if (probeX >= h.x - 18 && probeX <= h.x + h.width + 18) {
      return true;
    }
    if (x >= h.x - 10 && x <= h.x + h.width + 10) {
      return true;
    }
  }
  return false;
}

function findBarricadeAhead(
  enemy: RuntimeEntity,
  moveDir: number,
  props: readonly RuntimeProp[],
): RuntimeProp | null {
  if (moveDir === 0 || props.length === 0) return null;
  const eTop = enemy.y;
  const eBottom = enemy.y + enemy.height;
  for (const prop of props) {
    if (!prop.alive || prop.kind !== 'barricade') continue;
    if (eBottom <= prop.y + 8 || eTop >= prop.y + prop.height - 6) continue;
    const dist = moveDir === 1 ? prop.x - (enemy.x + enemy.width * 0.5) : enemy.x - enemy.width * 0.5 - (prop.x + prop.width);
    if (dist >= -12 && dist <= 115) {
      return prop;
    }
  }
  return null;
}

function findCriticalBarrelNearby(
  enemy: RuntimeEntity,
  props: readonly RuntimeProp[],
): RuntimeProp | null {
  if (props.length === 0) return null;
  const ey = enemy.y + enemy.height * 0.5;
  for (const prop of props) {
    if (!prop.alive || prop.kind !== 'barrel') continue;
    const isCritical = prop.hp <= prop.maxHp * 0.5 || prop.chainDetonateTimerMs !== null;
    if (!isCritical) continue;
    const bx = prop.x + prop.width * 0.5;
    const by = prop.y + prop.height * 0.5;
    if (Math.hypot(bx - enemy.x, by - ey) <= 150) {
      return prop;
    }
  }
  return null;
}

export function computeEnemyInput(
  enemy: RuntimeEntity,
  player: RuntimeEntity | undefined,
  dtMs: number,
  rng: () => number,
  hazards: readonly RuntimeHazard[] = [],
  bounds?: WorldBounds,
  platforms: readonly PlatformDef[] = [],
  props: readonly RuntimeProp[] = [],
  jumpPads: readonly RuntimeJumpPad[] = [],
  events?: EventQueue,
): InputState {
  const input = createNeutralInput();
  if (!enemy.alive || !player || !player.alive || !enemy.enemyMeta) {
    return input;
  }

  const meta = enemy.enemyMeta;
  meta.actionTimerMs -= dtMs;
  if (meta.jumpCooldownMs > 0) meta.jumpCooldownMs -= dtMs;
  if (meta.jumpHoldMs > 0) meta.jumpHoldMs = Math.max(0, meta.jumpHoldMs - dtMs);
  if (meta.firePauseTimerMs > 0) meta.firePauseTimerMs -= dtMs;

  // Periodic front armor guard cycle for shield_bruiser.
  if (enemy.archetype === 'shield_bruiser') {
    if (meta.guardTimerMs > 0) {
      meta.guardTimerMs = Math.max(0, meta.guardTimerMs - dtMs);
      if (meta.guardTimerMs <= 0) {
        meta.guardCooldownMs = 2100 + rng() * 600;
      }
    } else if (meta.guardCooldownMs > 0) {
      meta.guardCooldownMs = Math.max(0, meta.guardCooldownMs - dtMs);
      if (meta.guardCooldownMs <= 0) {
        meta.guardTimerMs = 1400 + rng() * 350;
      }
    }
  }

  const dx = player.x - enemy.x;
  const dy = player.y + player.height * 0.5 - (enemy.y + enemy.height * 0.5);
  const absDx = Math.abs(dx);
  const dirToPlayer: 1 | -1 = dx >= 0 ? 1 : -1;

  input.aimAngle = Math.atan2(dy - 6, dx);

  const minWallX = (bounds?.wallInset ?? 36) + 96;
  const maxWallX = (bounds?.worldWidth ?? 1280) - (bounds?.wallInset ?? 36) - 96;
  const nearLeftWall = enemy.x <= minWallX;
  const nearRightWall = enemy.x >= maxWallX;

  let moveDir: -1 | 0 | 1 = 0;
  if (absDx > meta.preferredRangeMax) {
    moveDir = dirToPlayer;
  } else if (absDx < meta.preferredRangeMin) {
    if (enemy.archetype === 'saw_roller' || enemy.archetype === 'flamer_walker') {
      // Rushers keep pressing in.
      moveDir = dirToPlayer;
    } else if ((dirToPlayer === 1 && nearLeftWall) || (dirToPlayer === -1 && nearRightWall)) {
      // Anti-stuck: leap past player instead of backing endlessly into a wall.
      moveDir = dirToPlayer;
      if (meta.jumpCooldownMs <= 0 && enemy.flags.grounded) {
        meta.jumpHoldMs = 260;
        meta.jumpCooldownMs = 1300;
      }
    } else {
      // Ranged units kite backward.
      moveDir = (dirToPlayer * -1) as 1 | -1;
    }
  } else if (meta.actionTimerMs <= 0) {
    meta.strafeDir = nearLeftWall ? 1 : nearRightWall ? -1 : rng() < 0.5 ? 1 : -1;
    meta.actionTimerMs = 600 + rng() * 900;
    moveDir = meta.strafeDir;
  } else {
    if (nearLeftWall && meta.strafeDir === -1) meta.strafeDir = 1;
    else if (nearRightWall && meta.strafeDir === 1) meta.strafeDir = -1;
    moveDir = meta.strafeDir;
  }

  // Avoid hugging low-health / chain-detonating barrels.
  const dangerBarrel = findCriticalBarrelNearby(enemy, props);
  if (dangerBarrel) {
    const barrelCx = dangerBarrel.x + dangerBarrel.width * 0.5;
    moveDir = enemy.x >= barrelCx ? (nearRightWall ? -1 : 1) : nearLeftWall ? 1 : -1;
  } else if (dy < -75 && enemy.archetype !== 'plasma_drone' && jumpPads.length > 0) {
    // Steer toward a nearby ready jump pad when chasing an elevated player.
    const feetY = enemy.y + enemy.height;
    let bestPad: RuntimeJumpPad | null = null;
    let bestDist = 145;
    for (const pad of jumpPads) {
      if (pad.cooldownTimerMs > 0 || Math.abs(feetY - pad.y) > 40) continue;
      const dist = Math.abs(pad.x + pad.width * 0.5 - enemy.x);
      if (dist < bestDist) {
        bestDist = dist;
        bestPad = pad;
      }
    }
    if (bestPad) {
      const padCx = bestPad.x + bestPad.width * 0.5;
      moveDir = Math.abs(padCx - enemy.x) > 10 ? (padCx > enemy.x ? 1 : -1) : moveDir;
    }
  } else if (dy < -75 && enemy.archetype !== 'plasma_drone' && platforms.length > 0 && absDx > 120) {
    // Prefer climbing a nearby upward ramp toward an elevated player.
    const ramp = platforms.find(
      (p) =>
        !p.broken &&
        p.yEnd !== undefined &&
        p.yEnd !== p.y &&
        enemy.x >= p.x - 80 &&
        enemy.x <= p.x + p.width + 80,
    );
    if (ramp && ramp.yEnd !== undefined) {
      moveDir = ramp.yEnd < ramp.y ? 1 : -1;
    }
  }

  if (moveDir === 1) input.right = true;
  else if (moveDir === -1) input.left = true;

  // Barricade handling: jump over or blast through cover blocking forward movement.
  const barricadeAhead = findBarricadeAhead(enemy, moveDir, props);
  if (barricadeAhead && enemy.archetype !== 'plasma_drone') {
    if (meta.jumpCooldownMs <= 0 && enemy.flags.grounded && rng() < 0.65) {
      meta.jumpHoldMs = 260;
      meta.jumpCooldownMs = 1350;
    } else if (meta.firePauseTimerMs <= 0 && enemy.fireCooldownMs <= 0) {
      input.aimAngle = Math.atan2(
        barricadeAhead.y + barricadeAhead.height * 0.5 - (enemy.y + enemy.height * 0.45),
        barricadeAhead.x + barricadeAhead.width * 0.5 - enemy.x,
      );
      input.firePrimary = true;
      meta.firePauseTimerMs = 1000 + rng() * 500;
    }
  }

  // Jump over upcoming active/warning hazards or chase elevated players.
  if (
    meta.jumpCooldownMs <= 0 &&
    enemy.flags.grounded &&
    enemy.archetype !== 'plasma_drone' &&
    (dy < -85 || isHazardAhead(enemy.x, enemy.y, enemy.height, moveDir, hazards))
  ) {
    meta.jumpHoldMs = 260;
    meta.jumpCooldownMs = 1450;
  }
  input.jump = meta.jumpHoldMs > 0;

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
      if (canShoot && absDx >= 220 && absDx < 640) {
        input.firePrimary = true;
        input.aimX = player.x + (rng() - 0.5) * 220;
        input.aimY = player.y + player.height;
        meta.firePauseTimerMs = 2300 + rng() * 900;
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
    case 'sniper_mech':
      if (enemy.flags.stunnedTimerMs > 0 || enemy.flags.flipped || absDx < 140) {
        enemy.sniperLockProgress = 0;
      } else if (enemy.sniperLockProgress > 0 || (canShoot && absDx >= 180 && absDx < 820)) {
        const wasZero = enemy.sniperLockProgress <= 0;
        enemy.sniperLockProgress = clamp(enemy.sniperLockProgress + dtMs / 900, 0, 1);
        enemy.sniperTargetX = player.x;
        enemy.sniperTargetY = player.y + player.height * 0.45;
        input.aimAngle = Math.atan2(
          enemy.sniperTargetY - (enemy.y + enemy.height * 0.45),
          enemy.sniperTargetX - enemy.x,
        );
        enemy.facing = dirToPlayer;
        input.left = false;
        input.right = false;
        if (wasZero) {
          events?.emitAudio('sniper_lock', { volume: 0.45 });
        }
        if (enemy.sniperLockProgress >= 1) {
          input.firePrimary = true;
          enemy.sniperLockProgress = 0;
          meta.firePauseTimerMs = 2200 + rng() * 850;
        }
      }
      if (absDx < 145 && meta.firePauseTimerMs <= 0) {
        input.fireSecondary = true;
        meta.firePauseTimerMs = 1600 + rng() * 600;
      }
      break;
    case 'cryo_bomber':
      if (canShoot && absDx >= 180 && absDx < 620) {
        input.firePrimary = true;
        input.aimX = player.x + (rng() - 0.5) * 140;
        input.aimY = player.y + player.height;
        meta.firePauseTimerMs = 2100 + rng() * 750;
      } else if (absDx < 150 && meta.firePauseTimerMs <= 0) {
        input.fireSecondary = true;
        meta.firePauseTimerMs = 1500 + rng() * 600;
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

  // Always aim forward toward player when firing melee/secondary (never strike behind while kiting!).
  if (input.fireSecondary && absDx < 300) {
    input.aimAngle = Math.atan2(dy - 6, dx);
    enemy.facing = dirToPlayer;
  }

  return input;
}

function computeLaserLength(
  originX: number,
  originY: number,
  angle: number,
  bounds: WorldBounds,
  maxLen = 840,
): number {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  let best = maxLen;
  if (dx < -1e-5) {
    best = Math.min(best, (bounds.wallInset - originX) / dx);
  } else if (dx > 1e-5) {
    best = Math.min(best, (bounds.worldWidth - bounds.wallInset - originX) / dx);
  }
  if (dy > 1e-5) {
    best = Math.min(best, (bounds.groundY - originY) / dy);
  } else if (dy < -1e-5) {
    best = Math.min(best, (24 - originY) / dy);
  }
  return clamp(best, 80, maxLen);
}

export function createRuntimeBoss(
  def: BossDef,
  worldWidth: number,
  groundY: number,
  hpScale = 1,
  damageScale = 1,
): RuntimeBoss {
  const firstPhase = def.phases[0]!;
  const maxHp = Math.max(200, Math.round(def.maxHp * hpScale));
  const phaseThresholds = def.phases
    .filter((p) => p.phase > 1)
    .map((p) => Math.floor(maxHp * p.hpRatioThreshold))
    .sort((a, b) => b - a);
  const isStage1To3 =
    def.id === 'iron_jaw' || def.id === 'furnace_arbiter' || def.id === 'dome_overlord';
  const initIdleMs = isStage1To3 ? 990 : 1100;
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
    hp: maxHp,
    maxHp,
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
    attackTimerMs: initIdleMs,
    stateDurationMs: initIdleMs,
    pendingAttack: null,
    attackPatternIndex: 0,
    subTimerMs: 0,
    laserAngle: Math.PI,
    laserLength: 0,
    deathExplosionTimerMs: 0,
    deathProgress: 0,
    summonedCount: 0,
    phaseTransitionFlashMs: 0,
    chargeDir: -1,
    contactDamageCooldownMs: 0,
    invulnTimerMs: 0,
    speedMult: firstPhase.speedMult,
    fireRateMult: firstPhase.fireRateMult,
    burnTimerMs: 0,
    burnTickAccumMs: 0,
    burnDpsActive: 0,
    burnSourceId: null,
    burnSourceTeam: null,
    damageScale,
    phaseThresholds,
    cryoSlowTimerMs: 0,
    orbitalStrikes: [],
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
      boss.deathProgress = clamp(1 - Math.max(0, boss.deathExplosionTimerMs) / BOSS_DEATH_DURATION_MS, 0, 1);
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
        boss.deathProgress = 1;
        callbacks.onDeathSequenceComplete();
      }
    }
    return;
  }

  if (boss.invulnTimerMs > 0) boss.invulnTimerMs = Math.max(0, boss.invulnTimerMs - dtMs);
  if (boss.phaseTransitionFlashMs > 0) {
    boss.phaseTransitionFlashMs = Math.max(0, boss.phaseTransitionFlashMs - dtMs);
  }
  if (boss.cryoSlowTimerMs && boss.cryoSlowTimerMs > 0) {
    boss.cryoSlowTimerMs = Math.max(0, boss.cryoSlowTimerMs - dtMs);
  }
  const chillMult = boss.cryoSlowTimerMs && boss.cryoSlowTimerMs > 0 ? 0.72 : 1;

  // Step Omega Titan telegraphed orbital beams even between attack states.
  if (boss.orbitalStrikes && boss.orbitalStrikes.length > 0) {
    for (let si = boss.orbitalStrikes.length - 1; si >= 0; si--) {
      const st = boss.orbitalStrikes[si]!;
      st.timerMs -= dtMs;
      if (st.timerMs <= 0) {
        boss.orbitalStrikes.splice(si, 1);
        ctx.events.emitVfx('orbital_strike', st.x, ctx.bounds.groundY, {
          radius: st.radius,
          color: '#e066ff',
          secondaryColor: '#ffffff',
          intensity: 1.45,
          durationMs: 420,
        });
        ctx.events.emitVfx('explosion', st.x, ctx.bounds.groundY - 24, {
          radius: st.radius * 0.9,
          color: '#e066ff',
          secondaryColor: '#ffe066',
          intensity: 1.25,
        });
        ctx.events.emitAudio('explosion_lg', { volume: 0.85, pitch: 1.05 });
        ctx.requestCameraShake(10);
        if (player && player.alive && Math.abs(player.x - st.x) <= st.radius * 0.76 + player.width * 0.35) {
          applyDamageToEntity(ctx, player, st.damage, null, {
            armorBypass: 0.4,
            knockX: (player.x >= st.x ? 1 : -1) * 200,
            knockY: -220,
            stunMs: 280,
          });
        }
      }
    }
  }

  // Burn DoT on Boss (attributed back to attacking player).
  if (boss.burnTimerMs > 0) {
    boss.burnTimerMs = Math.max(0, boss.burnTimerMs - dtMs);
    boss.burnTickAccumMs += dtMs;
    while (boss.burnTickAccumMs >= BURN_TICK_MS && boss.alive) {
      boss.burnTickAccumMs -= BURN_TICK_MS;
      const dmg = Math.max(1, boss.burnDpsActive * (BURN_TICK_MS / 1000));
      const burnSource = boss.burnSourceId
        ? (ctx.entities.find((e) => e.id === boss.burnSourceId) ?? null)
        : null;
      applyDamageToBoss(
        ctx,
        boss,
        dmg,
        burnSource,
        boss.x + (ctx.rng() - 0.5) * boss.width * 0.35,
        boss.y + boss.height * 0.45,
        0.35,
        true,
      );
      ctx.events.emitVfx('flame', boss.x + (ctx.rng() - 0.5) * boss.width * 0.4, boss.y + boss.height * 0.5, {
        radius: 26,
        color: '#ff5f24',
        durationMs: 220,
      });
    }
    if (boss.burnTimerMs <= 0) {
      boss.burnDpsActive = 0;
      boss.burnTickAccumMs = 0;
      boss.burnSourceId = null;
      boss.burnSourceTeam = null;
    }
    if (!boss.alive) return;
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
    boss.pendingAttack = null;
    boss.laserLength = 0;
    boss.attackTimerMs = 1100;
    boss.stateDurationMs = 1100;
    boss.invulnTimerMs = 1150;
    boss.weakPointExposed = true;
    boss.phaseTransitionFlashMs = 1100;
    boss.vx = 0;

    // Knockback wave gives player breathing room during Boss phase transition.
    if (player && player.alive && Math.abs(player.x - boss.x) <= 360) {
      const pushDir = player.x >= boss.x ? 1 : -1;
      player.vx = pushDir * 360;
      player.vy = Math.min(player.vy, -240);
      player.flags.grounded = false;
    }

    ctx.events.emitVfx('boss_roar', boss.x, boss.y + boss.height * 0.45, {
      radius: 170,
      color: boss.accentColor,
      intensity: 1.4,
      durationMs: 700,
    });
    ctx.events.emitVfx('shockwave', boss.x, boss.y + boss.height * 0.65, {
      radius: 260,
      color: boss.accentColor,
      intensity: 1.25,
      durationMs: 420,
    });
    ctx.events.emitAudio('boss_warning', { volume: 0.9 });
    ctx.requestCameraShake(13);
    ctx.requestHitstop?.(60);
  }

  const activePhaseDef = def.phases.find((p) => p.phase === boss.phase) ?? def.phases[0]!;
  // Lock boss facing during charge AND laser_sweep so telegraph and sweep stay fair.
  if (player && player.alive && boss.attackState !== 'charge' && boss.attackState !== 'laser_sweep') {
    boss.facing = player.x < boss.x ? -1 : 1;
  }

  boss.attackTimerMs -= dtMs;
  boss.attackProgress = clamp(1 - boss.attackTimerMs / Math.max(1, boss.stateDurationMs), 0, 1);

  switch (boss.attackState) {
    case 'idle': {
      boss.weakPointExposed = false;
      boss.laserLength = 0;
      if (player) {
        const dist = player.x - boss.x;
        const desiredDist = Math.abs(dist);
        const preferred =
          def.id === 'iron_jaw' || def.id === 'frost_colossus'
            ? 200
            : def.id === 'furnace_arbiter'
              ? 260
              : 300;
        const maxRange = def.id === 'iron_jaw' ? 420 : 480;
        if (desiredDist > maxRange) {
          boss.vx =
            Math.sign(dist) *
            (def.id === 'dome_overlord' || def.id === 'omega_titan' ? 128 : 98) *
            boss.speedMult *
            chillMult;
        } else if (desiredDist < preferred) {
          boss.vx = -Math.sign(dist) * 65 * boss.speedMult * chillMult;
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
        const baseTelegraph = def.id === 'furnace_arbiter' ? 720 : def.id === 'dome_overlord' ? 660 : 690;
        boss.stateDurationMs = clamp(Math.round(baseTelegraph - (boss.phase - 1) * 40), 600, 720);
        boss.attackTimerMs = boss.stateDurationMs;
        boss.weakPointExposed = true;
        boss.vx = 0;
        boss.chargeDir = player && player.x < boss.x ? -1 : 1;
        boss.facing = boss.chargeDir;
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
            boss.stateDurationMs = def.id === 'iron_jaw' ? 1050 : 880;
            boss.facing = boss.chargeDir;
            boss.vx = boss.chargeDir * (def.id === 'iron_jaw' ? 470 : 430) * boss.speedMult;
            ctx.events.emitVfx('boss_roar', boss.x, boss.y + boss.height * 0.5, {
              radius: 90,
              color: boss.accentColor,
            });
            break;
          case 'barrage':
            boss.stateDurationMs = Math.round(
              (def.id === 'furnace_arbiter' ? 1580 : 1420) / Math.max(1, boss.fireRateMult * 0.75),
            );
            break;
          case 'slam':
            boss.stateDurationMs = 980;
            boss.vy = def.id === 'iron_jaw' ? -540 : -510;
            break;
          case 'summon':
            boss.stateDurationMs = 900;
            break;
          case 'laser_sweep': {
            boss.stateDurationMs = def.id === 'furnace_arbiter' ? 1450 : 1320;
            boss.laserAngle = boss.facing === -1 ? Math.PI + 0.55 : -0.55;
            const originX = boss.x + boss.facing * (boss.width * 0.3);
            const originY = boss.y + boss.height * 0.52;
            boss.laserLength = computeLaserLength(originX, originY, boss.laserAngle, ctx.bounds);
            ctx.events.emitAudio(def.id === 'dome_overlord' ? 'fire_rail' : 'fire_plasma', {
              volume: 0.85,
              pitch: 0.78,
            });
            break;
          }
        }
        boss.attackTimerMs = boss.stateDurationMs;
      }
      break;
    }

    case 'charge': {
      boss.vx =
        boss.chargeDir *
        (def.id === 'iron_jaw' || def.id === 'frost_colossus' ? 468 : def.id === 'omega_titan' ? 495 : 430) *
        boss.speedMult *
        chillMult;
      boss.facing = boss.chargeDir;
      if (def.id === 'frost_colossus' && Math.floor(boss.attackTimerMs / 90) !== Math.floor((boss.attackTimerMs + dtMs) / 90)) {
        ctx.events.emitVfx('cryo_burst', boss.x - boss.chargeDir * (boss.width * 0.3), boss.y + boss.height * 0.65, {
          radius: 42,
          color: '#78f2ff',
          intensity: 0.75,
          durationMs: 180,
        });
      }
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
      const baseInterval =
        def.id === 'dome_overlord' || def.id === 'omega_titan'
          ? 410
          : def.id === 'furnace_arbiter'
            ? 520
            : def.id === 'frost_colossus'
              ? 460
              : 480;
      const fireInterval = Math.max(220, Math.round(baseInterval / (boss.fireRateMult * chillMult)));
      if (boss.subTimerMs <= 0 && player) {
        boss.subTimerMs = fireInterval;
        const turretX = boss.x + boss.facing * (boss.width * 0.36);
        const turretY = boss.y + boss.height * 0.34;
        const baseAngle = Math.atan2(player.y + player.height * 0.45 - turretY, player.x - turretX);
        const count =
          def.id === 'omega_titan'
            ? Math.min(4, 2 + Math.floor(boss.phase * 0.75))
            : def.id === 'dome_overlord'
              ? Math.min(4, 2 + boss.phase - 1)
              : boss.phase >= 3
                ? 3
                : 2;
        for (let k = 0; k < count; k++) {
          const spreadStep = def.id === 'furnace_arbiter' || def.id === 'frost_colossus' ? 0.21 : 0.16;
          const offset = (k - (count - 1) / 2) * spreadStep;
          const angle = baseAngle + offset;
          const isFrostOrb = def.id === 'frost_colossus';
          const isMissile =
            !isFrostOrb &&
            (def.id === 'omega_titan' || ((def.id === 'furnace_arbiter' || boss.phase >= 2) && k === 1));
          const speed = isMissile ? 520 : isFrostOrb ? 450 + boss.phase * 35 : 470 + boss.phase * 40;
          const rawDmg = (isMissile ? 24 : 18 + boss.phase * 2) * boss.damageScale;
          const proj: RuntimeProjectile = {
            id: ctx.nextProjectileId(),
            ownerId: boss.id,
            sourceRefId: boss.id,
            team: 'boss',
            ownerTeam: 'boss',
            kind: isFrostOrb ? 'cryo_orb' : isMissile ? 'boss_missile' : 'boss_orb',
            x: turretX,
            y: turretY,
            prevX: turretX,
            prevY: turretY,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            radius: isMissile ? 10 : 12,
            angle,
            damage: rawDmg,
            blastRadius: isMissile ? 58 : isFrostOrb ? 56 : 34,
            color: isFrostOrb ? '#78f2ff' : isMissile ? '#ff7034' : boss.accentColor,
            ageMs: 0,
            maxLifeMs: 2900,
            piercing: false,
            gravityScale: isFrostOrb ? 0.28 : isMissile ? 0.22 : 0.06,
            trail: [{ x: turretX, y: turretY }],
            hitIds: new Set<string>(),
            armorBypass: 0.1,
            knockback: 140,
            pullForce: 0,
            ...(isFrostOrb ? { cryoSlowMs: CRYO_SLOW_DURATION_MS } : {}),
            ...(def.id === 'omega_titan' && isMissile ? { homingStrength: 2.6 } : {}),
          };
          ctx.projectiles.push(proj);
        }
        // Omega Titan Phase 2+ schedules a telegraphed orbital beam on the player's position.
        if (def.id === 'omega_titan' && boss.phase >= 2 && (!boss.orbitalStrikes || boss.orbitalStrikes.length < 2)) {
          const strikeX = clamp(player.x, ctx.bounds.wallInset + 64, ctx.bounds.worldWidth - ctx.bounds.wallInset - 64);
          boss.orbitalStrikes = boss.orbitalStrikes ?? [];
          boss.orbitalStrikes.push({
            x: strikeX,
            timerMs: 1050,
            maxTimerMs: 1050,
            radius: 78,
            damage: (19 + boss.phase * 3.5) * boss.damageScale,
          });
          ctx.events.emitVfx('sniper_line', strikeX, 0, {
            dx: 0,
            dy: ctx.bounds.groundY,
            color: '#e066ff',
            intensity: 1.25,
            durationMs: 1020,
          });
          ctx.events.emitAudio('sniper_lock', { volume: 0.52, pitch: 0.85 });
        }
        ctx.events.emitVfx('muzzle', turretX, turretY, {
          angle: baseAngle,
          radius: 26,
          color: boss.accentColor,
        });
        ctx.events.emitAudio(
          isFrostOrbAudio(def.id, boss.phase),
          { volume: 0.58 },
        );
      }
      if (boss.attackTimerMs <= 0) {
        const isStage1To3 =
          def.id === 'iron_jaw' || def.id === 'furnace_arbiter' || def.id === 'dome_overlord';
        boss.attackState = 'idle';
        boss.stateDurationMs = Math.max(
          isStage1To3 ? 610 : 680,
          Math.round((1080 - boss.phase * 120) * (isStage1To3 ? 0.9 : 1)),
        );
        boss.attackTimerMs = boss.stateDurationMs;
      }
      break;
    }

    case 'slam': {
      boss.vx = player ? Math.sign(player.x - boss.x) * 140 * boss.speedMult : 0;
      if (boss.attackTimerMs <= 0) {
        const isStage1To3 =
          def.id === 'iron_jaw' || def.id === 'furnace_arbiter' || def.id === 'dome_overlord';
        boss.attackState = 'idle';
        boss.stateDurationMs = isStage1To3 ? 880 : 980;
        boss.attackTimerMs = boss.stateDurationMs;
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
        const isStage1To3 =
          def.id === 'iron_jaw' || def.id === 'furnace_arbiter' || def.id === 'dome_overlord';
        boss.attackState = 'idle';
        boss.stateDurationMs = isStage1To3 ? 810 : 900;
        boss.attackTimerMs = boss.stateDurationMs;
      }
      break;
    }

    case 'laser_sweep': {
      boss.vx = 0;
      const startAngle = boss.facing === -1 ? Math.PI + 0.55 : -0.55;
      const endAngle = boss.facing === -1 ? Math.PI - 0.35 : 0.35;
      boss.laserAngle = startAngle + (endAngle - startAngle) * boss.attackProgress;
      const originX = boss.x + boss.facing * (boss.width * 0.3);
      // Lowered origin so hugging short hulls cannot trivially ignore the sweep.
      const originY = boss.y + boss.height * 0.52;
      boss.laserLength = computeLaserLength(originX, originY, boss.laserAngle, ctx.bounds);

      boss.subTimerMs -= dtMs;
      if (boss.subTimerMs <= 0) {
        boss.subTimerMs = 95;
        const endX = originX + Math.cos(boss.laserAngle) * boss.laserLength;
        const endY = originY + Math.sin(boss.laserAngle) * boss.laserLength;
        ctx.events.emitVfx('lightning', originX, originY, {
          dx: endX - originX,
          dy: endY - originY,
          color: boss.accentColor,
          intensity: 1.2,
          durationMs: 120,
        });
        ctx.events.emitAudio('fire_plasma', { volume: 0.3, pitch: 1.45 });

        if (player && player.alive) {
          const px = player.x;
          const py = player.y + player.height * 0.5;
          const dirX = Math.cos(boss.laserAngle);
          const dirY = Math.sin(boss.laserAngle);
          const relX = px - originX;
          const relY = py - originY;
          const proj = relX * dirX + relY * dirY;
          if (proj > 0 && proj < boss.laserLength) {
            const perpDist = Math.abs(relX * -dirY + relY * dirX);
            if (perpDist <= Math.max(player.width, player.height) * 0.45) {
              applyDamageToEntity(ctx, player, (10 + boss.phase * 2) * boss.damageScale, null, {
                armorBypass: 0.3,
                knockX: boss.facing * 90,
                knockY: -70,
              });
              if (def.id === 'frost_colossus' && !player.flags.shielding) {
                player.cryoSlowTimerMs = Math.max(player.cryoSlowTimerMs, 2000);
                player.flags.chilled = true;
                ctx.events.emitAudio('cryo_hit', { volume: 0.52 });
              }
            }
          }
        }
      }

      if (boss.attackTimerMs <= 0) {
        boss.laserLength = 0;
        boss.attackState = 'stunned';
        boss.stateDurationMs = 600;
        boss.attackTimerMs = 600;
        boss.weakPointExposed = true;
      }
      break;
    }

    case 'stunned': {
      boss.vx *= 0.86;
      boss.laserLength = 0;
      boss.weakPointExposed = true;
      if (boss.attackTimerMs <= 0) {
        const isStage1To3 =
          def.id === 'iron_jaw' || def.id === 'furnace_arbiter' || def.id === 'dome_overlord';
        boss.attackState = 'idle';
        boss.stateDurationMs = Math.max(
          isStage1To3 ? 540 : 600,
          Math.round((960 - boss.phase * 100) * (isStage1To3 ? 0.9 : 1)),
        );
        boss.attackTimerMs = boss.stateDurationMs;
      }
      break;
    }
  }

  // Boss physics & horizontal clamp (charge bounce flips facing synchronously!).
  boss.vy += 1250 * dtSec;
  boss.x += boss.vx * dtSec;
  boss.y += boss.vy * dtSec;

  const minX = ctx.bounds.wallInset + boss.width * 0.5;
  const maxX = ctx.bounds.worldWidth - ctx.bounds.wallInset - boss.width * 0.5;
  if (boss.x < minX) {
    boss.x = minX;
    if (boss.attackState === 'charge') {
      boss.chargeDir = 1;
      boss.facing = 1;
      ctx.requestCameraShake(7);
      ctx.events.emitVfx('spark', minX - boss.width * 0.4, boss.y + boss.height * 0.5, {
        radius: 36,
        color: boss.accentColor,
      });
    }
    boss.vx = 0;
  } else if (boss.x > maxX) {
    boss.x = maxX;
    if (boss.attackState === 'charge') {
      boss.chargeDir = -1;
      boss.facing = -1;
      ctx.requestCameraShake(7);
      ctx.events.emitVfx('spark', maxX + boss.width * 0.4, boss.y + boss.height * 0.5, {
        radius: 36,
        color: boss.accentColor,
      });
    }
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
      // Only hit players standing on the arena ground floor (not safely on elevated platforms!).
      const playerBottom = player ? player.y + player.height : -999;
      if (
        player &&
        player.alive &&
        Math.abs(playerBottom - ctx.bounds.groundY) < 16 &&
        Math.abs(player.x - boss.x) <= 320
      ) {
        applyDamageToEntity(ctx, player, (26 + boss.phase * 4) * boss.damageScale, null, {
          knockX: (player.x >= boss.x ? 1 : -1) * 280,
          knockY: -360,
          stunMs: 420,
          flip: true,
        });
        if (def.id === 'frost_colossus' && !player.flags.shielding) {
          player.cryoSlowTimerMs = Math.max(player.cryoSlowTimerMs, 2400);
          player.flags.chilled = true;
          ctx.events.emitVfx('cryo_burst', boss.x, ctx.bounds.groundY - 12, {
            radius: 260,
            color: '#78f2ff',
            intensity: 1.3,
            durationMs: 360,
          });
        }
      }
    }
  }

  // World-space weak point coordinates (flips cleanly with boss.facing).
  boss.weakPointX = boss.x + (boss.facing === -1 ? def.weakPointOffset.x : -def.weakPointOffset.x);
  boss.weakPointY = boss.y + boss.height * 0.5 + def.weakPointOffset.y;
}

function isFrostOrbAudio(defId: BossDef['id'], phase: number): 'fire_missile' | 'fire_mortar' | 'fire_plasma' {
  if (defId === 'omega_titan') return 'fire_missile';
  if (defId === 'frost_colossus') return 'fire_plasma';
  return phase >= 2 ? 'fire_mortar' : 'fire_plasma';
}
