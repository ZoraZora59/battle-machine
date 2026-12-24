import { describe, expect, it } from 'vitest';
import {
  ALL_PARTS,
  MAX_PART_UPGRADE_LEVEL,
  PART_UPGRADE_TRACKS,
  PRESET_BLUEPRINTS,
  PVE_UPGRADE_COSTS,
  PVP_UPGRADE_POINT_BUDGET,
  buildAiPvpBlueprint,
  clampUpgradeBudget,
  cloneBlueprint,
  computeCombatStats,
  createNeutralInput,
  createStorageManager,
  isUpgradablePartId,
  sumUpgradePoints,
  type PrimaryWeaponId,
  type SecondaryWeaponId,
  type UpgradablePartId,
  type VehicleBlueprint,
  type VehicleUpgradeLevels,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import {
  EventQueue,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  type CombatContext,
  type RuntimeDeployable,
  type RuntimeProjectile,
} from '@engine/runtime';
import {
  applyHorizontalMovement,
  applyKnockback,
  stepDash,
  stepEntityPhysics,
  tryDash,
  tryJump,
} from '@engine/physics';
import {
  applyDamageToEntity,
  stepActiveMelee,
  stepCryoAndOverdrive,
  stepDeployables,
  stepEntityTimers,
  stepProjectiles,
  stepShield,
  triggerDashEffects,
  triggerHardLandingShock,
  tryFirePrimary,
  tryTriggerSecondary,
} from '@engine/weapons';

function makeBp(
  primaryId: PrimaryWeaponId,
  secondaryId: SecondaryWeaponId,
  chassisId: VehicleBlueprint['chassisId'],
  hullId: VehicleBlueprint['hullId'],
  upgrades?: VehicleUpgradeLevels,
): VehicleBlueprint {
  const base = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
  return {
    ...base,
    id: `upg_${primaryId}_${secondaryId}_${chassisId}_${hullId}`,
    isPreset: false,
    primaryId,
    secondaryId,
    chassisId,
    hullId,
    upgrades: upgrades ? { ...upgrades } : undefined,
  };
}

function makeMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
}

function makeContext(
  mode: 'pve' | 'pvp',
  entities: ReturnType<typeof createRuntimeEntity>[],
  seed = 101,
): {
  ctx: CombatContext;
  events: EventQueue;
  projectiles: RuntimeProjectile[];
  deployables: RuntimeDeployable[];
} {
  const events = new EventQueue();
  const projectiles: RuntimeProjectile[] = [];
  const deployables: RuntimeDeployable[] = [];
  let projSeq = 1;
  let entSeq = 100;
  let depSeq = 1;
  const ctx: CombatContext = {
    mode,
    rng: createRng(seed),
    events,
    entities,
    boss: null,
    projectiles,
    deployables,
    crates: [],
    props: [],
    secretDoor: null,
    platforms: [],
    bounds: {
      worldWidth: 1280,
      worldHeight: 720,
      groundY: 600,
      wallInset: 36,
      unlockRightWall: false,
    },
    stats: createEmptyMatchStats(),
    suddenDeath: false,
    hasShieldRule: mode === 'pvp',
    nextEntityId: () => `e_${entSeq++}`,
    nextProjectileId: () => `p_${projSeq++}`,
    nextDeployableId: () => `dep_${depSeq++}`,
    requestCameraShake: () => {},
  };
  return { ctx, events, projectiles, deployables };
}

function zeroLevels(): VehicleUpgradeLevels {
  return { hull: 0, chassis: 0, primary: 0, secondary: 0 };
}

function runCombatTicks(
  ctx: CombatContext,
  events: EventQueue,
  ticks: number,
  inputMap: Record<string, ReturnType<typeof createNeutralInput>> = {},
): void {
  const dtSec = FIXED_DT_MS / 1000;
  for (let i = 0; i < ticks; i++) {
    events.beginStep();
    for (const ent of ctx.entities) {
      if (!ent.alive) continue;
      const inp = inputMap[ent.id] ?? createNeutralInput();
      stepEntityTimers(ctx, ent, FIXED_DT_MS);
      stepShield(ctx, ent, inp, FIXED_DT_MS);
      tryFirePrimary(ctx, ent, inp);
      tryTriggerSecondary(ctx, ent, inp);
      stepActiveMelee(ctx, ent, FIXED_DT_MS);
      stepEntityPhysics(ent, dtSec, ctx.bounds, ctx.platforms, events, undefined, (le, vy) =>
        triggerHardLandingShock(ctx, le, vy),
      );
    }
    stepProjectiles(ctx, dtSec);
  }
}

describe('shared upgrade tracks, storage & budgets', () => {
  it('defines tracks with Lv.3 & Lv.6 milestones for all 26 combat parts', () => {
    const combatParts = ALL_PARTS.filter(
      (p) => p.slot === 'hull' || p.slot === 'chassis' || p.slot === 'primary' || p.slot === 'secondary',
    );
    expect(combatParts).toHaveLength(26);
    expect(Object.keys(PART_UPGRADE_TRACKS)).toHaveLength(26);

    for (const part of combatParts) {
      expect(isUpgradablePartId(part.id)).toBe(true);
      const track = PART_UPGRADE_TRACKS[part.id as UpgradablePartId];
      expect(track.partId).toBe(part.id);
      expect(track.slot).toBe(part.slot);
      expect(track.milestone1.level).toBe(3);
      expect(track.milestone2.level).toBe(6);
      expect(track.milestone1.name.length).toBeGreaterThan(0);
      expect(track.milestone2.name.length).toBeGreaterThan(0);
    }
  });

  it('keeps bare Lv.0 blueprints 100% backward compatible and scales Lv.6 stats cleanly', () => {
    const bare = makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout');
    const explicitZero = makeBp(
      'primary_howitzer',
      'secondary_chainsaw',
      'chassis_saw_wheel',
      'hull_scout',
      zeroLevels(),
    );
    expect(computeCombatStats(bare)).toEqual(computeCombatStats(explicitZero));

    const maxBp = makeBp(
      'primary_howitzer',
      'secondary_chainsaw',
      'chassis_quad_leg',
      'hull_bastion',
      { hull: 6, chassis: 6, primary: 6, secondary: 6 },
    );
    const baseStats = computeCombatStats(
      makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_quad_leg', 'hull_bastion'),
    );
    const maxStats = computeCombatStats(maxBp);
    expect(maxStats.hp).toBeGreaterThan(baseStats.hp);
    expect(maxStats.armor).toBeGreaterThan(baseStats.armor);
    expect(maxStats.primaryDamage).toBeGreaterThan(baseStats.primaryDamage);
    expect(maxStats.meleeDamage).toBeGreaterThan(baseStats.meleeDamage);
    expect(maxStats.airJumps).toBe(2);
  });

  it('clamps PVP upgrade budgets to 10 and assigns AI points across all 5 difficulties', () => {
    const cheated = clampUpgradeBudget(
      { hull: 6, chassis: 6, primary: 6, secondary: 6 },
      PVP_UPGRADE_POINT_BUDGET,
    );
    expect(sumUpgradePoints(cheated)).toBe(10);

    const meleeBase = makeBp('primary_twin_mg', 'secondary_drill', 'chassis_saw_wheel', 'hull_spike');
    const rangedBase = makeBp('primary_railgun', 'secondary_hook', 'chassis_twin_tread', 'hull_dome');
    expect(sumUpgradePoints(buildAiPvpBlueprint(meleeBase, 'rookie').upgrades)).toBe(0);
    expect(sumUpgradePoints(buildAiPvpBlueprint(meleeBase, 'easy').upgrades)).toBe(4);
    expect(sumUpgradePoints(buildAiPvpBlueprint(meleeBase, 'normal').upgrades)).toBe(7);
    expect(sumUpgradePoints(buildAiPvpBlueprint(meleeBase, 'hard').upgrades)).toBe(10);
    expect(sumUpgradePoints(buildAiPvpBlueprint(meleeBase, 'nightmare').upgrades)).toBe(10);
    expect(sumUpgradePoints(buildAiPvpBlueprint(rangedBase, 'nightmare').upgrades)).toBe(10);

    // Storage persists rookie and nightmare aiDifficulty cleanly
    const mem = makeMemoryStorage();
    const storage = createStorageManager(mem);
    storage.setAiDifficulty('rookie');
    expect(createStorageManager(mem).load().aiDifficulty).toBe('rookie');
    storage.setAiDifficulty('nightmare');
    expect(createStorageManager(mem).load().aiDifficulty).toBe('nightmare');
  });

  it('persists PVE part upgrades with incremental costs, locks, cap, and protects presets in PVP DIY', () => {
    const mem = makeMemoryStorage();
    const storage = createStorageManager(mem);

    // Give plenty of scrap via clearing stages and bonus scrap
    storage.addScrap(2000);
    const initialScrap = storage.load().scrap;

    // Locked part must reject upgrade (hull_dome requires fortress clear / unlock)
    const lockedRes = storage.upgradePart('hull_dome');
    expect(lockedRes.ok).toBe(false);
    expect(lockedRes.reason).toBe('locked');

    // Upgrade default unlocked primary_howitzer from Lv.0 -> Lv.6
    let expectedScrap = initialScrap;
    for (let lv = 0; lv < MAX_PART_UPGRADE_LEVEL; lv++) {
      const res = storage.upgradePart('primary_howitzer');
      expect(res.ok).toBe(true);
      expect(res.level).toBe(lv + 1);
      expectedScrap -= PVE_UPGRADE_COSTS[lv]!;
      expect(res.save.scrap).toBe(expectedScrap);
    }

    // Lv.7 must reject as max_level
    const overRes = storage.upgradePart('primary_howitzer');
    expect(overRes.ok).toBe(false);
    expect(overRes.reason).toBe('max_level');

    // Insufficient scrap check
    const brokeStorage = createStorageManager(makeMemoryStorage());
    brokeStorage.addScrap(-9999);
    const poorRes = brokeStorage.upgradePart('primary_howitzer');
    expect(poorRes.ok).toBe(false);
    expect(poorRes.reason).toBe('insufficient_scrap');

    // Reload from backing storage confirms persistence
    const reloaded = createStorageManager(mem).load();
    expect(reloaded.partUpgrades.primary_howitzer).toBe(6);

    // Updating PVP upgrades on a preset clones it instead of mutating the preset
    const presetId = PRESET_BLUEPRINTS[0]!.id;
    const diyRes = storage.updateBlueprintPvpUpgrades(presetId, {
      hull: 6,
      chassis: 6,
      primary: 6,
      secondary: 6,
    });
    expect(diyRes.blueprintId).not.toBe(presetId);
    const clonedBp = diyRes.save.blueprints.find((b) => b.id === diyRes.blueprintId)!;
    expect(clonedBp.isPreset).toBe(false);
    expect(sumUpgradePoints(clonedBp.pvpUpgrades)).toBe(10);
    const origPreset = diyRes.save.blueprints.find((b) => b.id === presetId)!;
    expect(origPreset.isPreset).toBe(true);
  });
});

describe('primary weapon milestone mechanics', () => {
  it('howitzer Lv.3 fires 3 forward AP shrapnel flechettes and Lv.6 ignites direct hits', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'e1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 420,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    foe.maxHp = 800;
    foe.hp = 800;
    const { ctx, events } = makeContext('pve', [p1, foe]);
    let fragCount = 0;
    let fragLowGravity = false;
    runCombatTicks(ctx, events, 1, { p1: { ...createNeutralInput(), firePrimary: true, aimAngle: 0 } });
    for (let i = 0; i < 40; i++) {
      runCombatTicks(ctx, events, 1);
      const frags = ctx.projectiles.filter((p) => p.isSubmunition && p.kind === 'bullet');
      if (frags.length >= 3) {
        fragCount = frags.length;
        fragLowGravity = frags.every((f) => f.gravityScale <= 0.2 && f.vx > 400);
      }
    }
    expect(fragCount).toBe(3);
    expect(fragLowGravity).toBe(true);
    expect(foe.flags.burningTimerMs).toBeGreaterThan(0);
  });

  it('twin_mg Lv.3 fires 3-round burst and Lv.6 fires orange-red overheated AP rounds', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events, projectiles } = makeContext('pve', [p1]);
    p1.weaponHeat = 0.9;
    events.beginStep();
    tryFirePrimary(ctx, p1, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(projectiles.length).toBe(3);
    expect(projectiles.some((p) => p.overheatedShot && p.color === '#ff5733')).toBe(true);
  });

  it('railgun Lv.3 chains lightning to a second target and Lv.6 deals bonus shield break', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_railgun', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foeA = createRuntimeEntity({
      id: 'e1',
      team: 'p2',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 420,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const foeB = createRuntimeEntity({
      id: 'e2',
      team: 'p2',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 470,
      groundY: 460,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events } = makeContext('pvp', [p1, foeA, foeB]);
    const foeBStartHp = foeB.hp;

    // Fire at unshielded foeA first -> chain lightning hits nearby foeB
    runCombatTicks(ctx, events, 15, { p1: { ...createNeutralInput(), firePrimary: true, aimAngle: 0 } });
    expect(foeB.hp).toBeLessThan(foeBStartHp);

    // Now test Lv.6 railgun shattering shield immediately (720ms EMP drain vs 650ms remaining shield)
    const sLv6 = createRuntimeEntity({
      id: 's1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_railgun', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const shielded = createRuntimeEntity({
      id: 'sh',
      team: 'p2',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 420,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const ctx2 = makeContext('pvp', [sLv6, shielded]);
    shielded.flags.shielding = true;
    shielded.shieldElapsedMs = 300;
    shielded.shieldActiveTimerMs = 650;
    shielded.flags.shieldTimerMs = 650;
    runCombatTicks(ctx2.ctx, ctx2.events, 12, {
      s1: { ...createNeutralInput(), firePrimary: true, aimAngle: 0 },
    });
    expect(shielded.flags.shielding).toBe(false);
  });

  it('mortar Lv.3 airbursts 3 diving cluster bombs at apex and Lv.6 concusses/stuns enemies', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_mortar', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'e1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 520,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events } = makeContext('pve', [p1, foe]);
    let airburstClusterCount = 0;
    let sawAirburstMidair = false;
    let sawStun = false;
    runCombatTicks(ctx, events, 1, {
      p1: { ...createNeutralInput(), firePrimary: true, aimAngle: 0 },
    });
    for (let i = 0; i < 120; i++) {
      const activeSub = ctx.projectiles.find((p) => p.isSubmunition && p.kind === 'mortar');
      if (activeSub && !sawStun) {
        foe.x = activeSub.x;
      }
      runCombatTicks(ctx, events, 1);
      const subs = ctx.projectiles.filter((p) => p.isSubmunition && p.kind === 'mortar');
      if (subs.length === 3 && subs.every((s) => s.y < 420 && s.vy > 0)) {
        airburstClusterCount = 3;
        sawAirburstMidair = true;
      }
      if (foe.flags.stunnedTimerMs > 0) sawStun = true;
    }
    expect(airburstClusterCount).toBe(3);
    expect(sawAirburstMidair).toBe(true);
    expect(sawStun).toBe(true);
  });

  it('differentiates flat direct-fire howitzer from high-arc indirect-fire mortar clearing barricades', () => {
    const howitzerStats = computeCombatStats(
      makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
    );
    const mortarStats = computeCombatStats(
      makeBp('primary_mortar', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
    );
    expect(howitzerStats.fireRate).toBeGreaterThan(mortarStats.fireRate * 1.6);
    expect(mortarStats.blastRadius).toBeGreaterThanOrEqual(110);
    expect(mortarStats.blastRadius).toBeGreaterThan(howitzerStats.blastRadius * 1.9);

    const howEnt = createRuntimeEntity({
      id: 'hw',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const morEnt = createRuntimeEntity({
      id: 'mr',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_mortar', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const c1 = makeContext('pve', [howEnt]);
    tryFirePrimary(c1.ctx, howEnt, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(c1.projectiles[0]!.gravityScale).toBeLessThan(0.25);

    const c2 = makeContext('pve', [morEnt]);
    // Place a sandbag barricade directly in front of the mortar to prove rising shell clears it cleanly.
    c2.ctx.props.push({
      id: 'cover_1',
      kind: 'barricade',
      x: 290,
      y: 520,
      width: 44,
      height: 80,
      hp: 100,
      maxHp: 100,
      hitFlash: 0,
      facing: 1,
      aimAngle: 0,
      muzzleFlash: 0,
      alive: true,
      vy: 0,
      grounded: true,
      standingPlatformIdx: -1,
      fireCooldownMs: 0,
      telegraphTimerMs: 0,
      burstLeft: 0,
      burstTimerMs: 0,
      chainDetonateTimerMs: null,
      detonated: false,
      destroyAgeMs: 0,
    });
    tryFirePrimary(c2.ctx, morEnt, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(c2.projectiles[0]!.vy).toBeLessThan(-450);
    runCombatTicks(c2.ctx, c2.events, 18);
    expect(c2.ctx.props[0]!.hp).toBe(100);
    expect(c2.projectiles.some((p) => p.kind === 'mortar' && p.x > 334)).toBe(true);
  });

  it('plasma Lv.3 bounces off ground and Lv.6 pulls nearby enemies inward', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_plasma', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events, projectiles } = makeContext('pve', [p1]);
    events.beginStep();
    tryFirePrimary(ctx, p1, { ...createNeutralInput(), firePrimary: true, aimAngle: 0.7 });
    const plasma = projectiles[0]!;
    expect(plasma.bouncesLeft).toBeGreaterThanOrEqual(1);
    plasma.y = ctx.bounds.groundY - plasma.radius + 2;
    plasma.vy = 260;
    stepProjectiles(ctx, FIXED_DT_MS / 1000);
    expect(projectiles.length).toBe(1);
    expect(projectiles[0]!.vy).toBeLessThan(0);

    // Singularity pull on blast
    const foe = createRuntimeEntity({
      id: 'e1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 560,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const ctx2 = makeContext('pve', [p1, foe]);
    const foeStartX = foe.x;
    ctx2.events.beginStep();
    p1.fireCooldownMs = 0;
    tryFirePrimary(ctx2.ctx, p1, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    const shot = ctx2.projectiles[0]!;
    expect(shot.singularityRadius).toBeGreaterThan(0);
    // Detonate near x=480 (left of foe at 560) and step physics so velocity pulls foe inward
    shot.x = 480;
    shot.prevX = 460;
    shot.y = ctx2.ctx.bounds.groundY - shot.radius;
    shot.bouncesLeft = 0;
    stepProjectiles(ctx2.ctx, FIXED_DT_MS / 1000);
    runCombatTicks(ctx2.ctx, ctx2.events, 6);
    expect(foe.x).toBeLessThan(foeStartX);
  });
});

describe('secondary weapon, hull & chassis milestones', () => {
  it('chainsaw Lv.3 heals on hit and Lv.6 launches saw_wave projectiles', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 6,
      }),
      x: 220,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    p1.hp = Math.round(p1.maxHp * 0.5);
    const foe = createRuntimeEntity({
      id: 'e1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 270,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const hpBefore = p1.hp;
    const { ctx, events, projectiles } = makeContext('pve', [p1, foe]);
    runCombatTicks(ctx, events, 12, {
      p1: { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 },
    });
    expect(p1.hp).toBeGreaterThan(hpBefore);
    expect(projectiles.some((p) => p.kind === 'saw_wave')).toBe(true);
  });

  it('flipper Lv.6 deflects enemy projectiles and flips their team', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_flipper', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 6,
      }),
      x: 250,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events, projectiles } = makeContext('pvp', [p1]);
    projectiles.push({
      id: 'enemy_shell',
      ownerId: 'p2',
      sourceRefId: 'p2',
      team: 'p2',
      ownerTeam: 'p2',
      kind: 'shell',
      x: 310,
      y: p1.y + p1.height * 0.5,
      prevX: 320,
      prevY: p1.y + p1.height * 0.5,
      vx: -400,
      vy: 0,
      radius: 8,
      angle: Math.PI,
      damage: 20,
      blastRadius: 30,
      color: '#ff9922',
      ageMs: 0,
      maxLifeMs: 2000,
      piercing: false,
      gravityScale: 0,
      trail: [],
      hitIds: new Set(),
      armorBypass: 0,
      knockback: 100,
      pullForce: 0,
    });
    events.beginStep();
    tryTriggerSecondary(ctx, p1, { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 });
    expect(projectiles[0]!.team).toBe('player');
    expect(projectiles[0]!.vx).toBeGreaterThan(0);
  });

  it('drill Lv.3 reduces incoming damage while dashing and Lv.6 triggers shatter blast', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_drill', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 6,
      }),
      x: 240,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'e1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 360,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events } = makeContext('pve', [p1, foe]);
    events.beginStep();
    tryTriggerSecondary(ctx, p1, { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 });
    expect(p1.flags.dashing).toBe(true);
    const dmgDash = applyDamageToEntity(ctx, p1, 50, foe);
    const baseP1 = createRuntimeEntity({
      id: 'base',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_drill', 'chassis_saw_wheel', 'hull_scout'),
      x: 240,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const dmgNormal = applyDamageToEntity(ctx, baseP1, 50, foe);
    expect(dmgDash.dealt).toBeLessThan(dmgNormal.dealt * 0.6);

    // Run until dash ends and triggers Lv.6 shatter shockwave
    const startFoeHp = foe.hp;
    runCombatTicks(ctx, events, 35);
    expect(foe.hp).toBeLessThan(startFoeHp);
  });

  it('flamer Lv.3 sprays 5 flame puffs and Lv.6 detonates burning foes for bonus burst', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_flamer', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 6,
      }),
      x: 220,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'e1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 320,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events, projectiles } = makeContext('pve', [p1, foe]);
    foe.flags.burningTimerMs = 2000;
    foe.burnDpsActive = 20;
    events.beginStep();
    tryTriggerSecondary(ctx, p1, { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 });
    expect(projectiles.filter((p) => p.kind === 'flame').length).toBeGreaterThanOrEqual(5);

    const hpBefore = foe.hp;
    let sawDetonate = false;
    for (let i = 0; i < 20; i++) {
      runCombatTicks(ctx, events, 1);
      if (events.drain().vfx.some((v) => v.type === 'hit_text' && v.text === 'IGNITE!')) {
        sawDetonate = true;
      }
    }
    expect(foe.hp).toBeLessThan(hpBefore - 20);
    expect(sawDetonate).toBe(true);
  });

  it('hook Lv.3 stuns and Lv.6 refills +2 magazine ammo without adding reserveAmmo in PVP', () => {
    const p1 = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_hook', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 6,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    p1.ammo = Math.max(0, p1.maxAmmo - 3);
    const foe = createRuntimeEntity({
      id: 'p2',
      team: 'p2',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 340,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const ammoBefore = p1.ammo;
    const { ctx, events } = makeContext('pvp', [p1, foe]);
    runCombatTicks(ctx, events, 25, {
      p1: { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 },
    });
    expect(foe.flags.stunnedTimerMs).toBeGreaterThan(0);
    expect(p1.ammo).toBe(Math.min(p1.maxAmmo, ammoBefore + 2));
    expect(p1.reserveAmmo).toBe(0);
  });

  it('handles bastion thorns non-recursively, bastion regen, quad_leg triple jump & saw_wheel slam', () => {
    // 1. Bastion thorns non-recursion
    const b1 = createRuntimeEntity({
      id: 'b1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_bastion', {
        hull: 6,
        chassis: 0,
        primary: 0,
        secondary: 0,
      }),
      x: 220,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const b2 = createRuntimeEntity({
      id: 'b2',
      team: 'p2',
      isPlayer: false,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_bastion', {
        hull: 6,
        chassis: 0,
        primary: 0,
        secondary: 0,
      }),
      x: 270,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events } = makeContext('pvp', [b1, b2]);
    const b1HpBefore = b1.hp;
    const res = applyDamageToEntity(ctx, b2, 24, b1);
    expect(res.dealt).toBeGreaterThan(0);
    expect(b1.hp).toBeLessThan(b1HpBefore);

    // 2. Bastion Lv.6 out-of-combat self-repair after 4s
    b1.outOfCombatTimerMs = 4500;
    const regenHpBefore = b1.hp;
    stepEntityTimers(ctx, b1, 1100);
    expect(b1.hp).toBeGreaterThan(regenHpBefore);

    // 3. Quad leg Lv.6 has 2 air jumps (triple jump)
    const quad = createRuntimeEntity({
      id: 'q1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_quad_leg', 'hull_scout', {
        hull: 0,
        chassis: 6,
        primary: 0,
        secondary: 0,
      }),
      x: 400,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    expect(quad.stats.airJumps).toBe(2);
    expect(tryJump(quad, true, false, true, [], events, 1 / 60)).toBe(true);
    expect(tryJump(quad, true, false, true, [], events, 1 / 60)).toBe(true);
    expect(tryJump(quad, true, false, true, [], events, 1 / 60)).toBe(true);
    expect(tryJump(quad, true, false, true, [], events, 1 / 60)).toBe(false);

    // 4. Saw wheel Lv.6 hard landing shockwave damages nearby foe
    const saw = createRuntimeEntity({
      id: 'sw1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout', {
        hull: 0,
        chassis: 6,
        primary: 0,
        secondary: 0,
      }),
      x: 500,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const bystander = createRuntimeEntity({
      id: 'bs1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout'),
      x: 560,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const slamCtx = makeContext('pve', [saw, bystander]);
    const bsBefore = bystander.hp;
    triggerHardLandingShock(slamCtx.ctx, saw, 480);
    expect(bystander.hp).toBeLessThan(bsBefore);
  });

  it('scout Lv.3 grants jump dodge invuln and PVP session clamps cheated blueprints to <= 10 points', () => {
    const scout = createRuntimeEntity({
      id: 'sc1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_scout', {
        hull: 6,
        chassis: 0,
        primary: 0,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const events = new EventQueue();
    expect(tryJump(scout, true, false, true, [], events, 1 / 60)).toBe(true);
    expect(scout.flags.invulnTimerMs).toBeGreaterThanOrEqual(150);

    // PvpModeState anti-cheat budget enforcement
    const cheated = makeBp(
      'primary_howitzer',
      'secondary_chainsaw',
      'chassis_twin_tread',
      'hull_bastion',
      { hull: 6, chassis: 6, primary: 6, secondary: 6 },
    );
    const session = createGameSession();
    const snap = session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      playerBlueprint: cheated,
      opponentBlueprint: cheated,
      skipCountdown: true,
      seed: 9,
    });
    const p1 = snap.entities.find((e) => e.team === 'player')!;
    const p2 = snap.entities.find((e) => e.team === 'p2')!;
    expect(sumUpgradePoints(p1.blueprint.upgrades)).toBeLessThanOrEqual(PVP_UPGRADE_POINT_BUDGET);
    expect(sumUpgradePoints(p2.blueprint.upgrades)).toBeLessThanOrEqual(PVP_UPGRADE_POINT_BUDGET);
    expect(p1.reserveAmmo).toBe(0);
    expect(p1.shieldCharges).toBe(3);
  });
});

describe('Battle Machine 1.0 new parts Lv.1..6 & Lv.3/Lv.6 milestones', () => {
  it('scales Lv.1..6 combat stats monotonically across all 8 new parts', () => {
    const verifyScaling = (
      makeForLevel: (lv: number) => VehicleBlueprint,
      metric: (s: ReturnType<typeof computeCombatStats>) => number,
      label: string,
    ) => {
      let prev = metric(computeCombatStats(makeForLevel(0)));
      for (let lv = 1; lv <= MAX_PART_UPGRADE_LEVEL; lv++) {
        const curr = metric(computeCombatStats(makeForLevel(lv)));
        expect(curr, `${label} Lv.${lv}`).toBeGreaterThan(prev);
        prev = curr;
      }
    };

    verifyScaling(
      (lv) => makeBp('primary_shotgun', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout', { hull: 0, chassis: 0, primary: lv, secondary: 0 }),
      (s) => s.primaryDamage,
      'primary_shotgun',
    );
    verifyScaling(
      (lv) => makeBp('primary_missile', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout', { hull: 0, chassis: 0, primary: lv, secondary: 0 }),
      (s) => s.primaryDamage + s.blastRadius,
      'primary_missile',
    );
    verifyScaling(
      (lv) => makeBp('primary_howitzer', 'secondary_emp', 'chassis_twin_tread', 'hull_scout', { hull: 0, chassis: 0, primary: 0, secondary: lv }),
      (s) => s.meleeDamage + s.meleeRange,
      'secondary_emp',
    );
    verifyScaling(
      (lv) => makeBp('primary_howitzer', 'secondary_turret', 'chassis_twin_tread', 'hull_scout', { hull: 0, chassis: 0, primary: 0, secondary: lv }),
      (s) => s.meleeDamage + s.meleeRange,
      'secondary_turret',
    );
    verifyScaling(
      (lv) => makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_titan', { hull: lv, chassis: 0, primary: 0, secondary: 0 }),
      (s) => s.hp + s.armor,
      'hull_titan',
    );
    verifyScaling(
      (lv) => makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_viper', { hull: lv, chassis: 0, primary: 0, secondary: 0 }),
      (s) => s.hp + s.moveSpeed + s.jumpPower,
      'hull_viper',
    );
    verifyScaling(
      (lv) => makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_mag_track', 'hull_scout', { hull: 0, chassis: lv, primary: 0, secondary: 0 }),
      (s) => s.hp + s.armor + s.moveSpeed,
      'chassis_mag_track',
    );
    verifyScaling(
      (lv) => makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_omni_wheel', 'hull_scout', { hull: 0, chassis: lv, primary: 0, secondary: 0 }),
      (s) => s.moveSpeed + s.jumpPower + s.meleeDamage,
      'chassis_omni_wheel',
    );
  });

  it('primary_shotgun Lv.3 fires expanded magnum spread and Lv.6 adds extra pellet, ignites & drains shields', () => {
    const lv0Stats = computeCombatStats(
      makeBp('primary_shotgun', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
    );
    const lv3Stats = computeCombatStats(
      makeBp('primary_shotgun', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 3,
        secondary: 0,
      }),
    );
    const lv6Stats = computeCombatStats(
      makeBp('primary_shotgun', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
    );
    expect(lv3Stats.burstCount).toBe(lv0Stats.burstCount + 1);
    expect(lv6Stats.burstCount).toBe(lv0Stats.burstCount + 2);
    expect(lv6Stats.magSize).toBe(lv0Stats.magSize + 2);

    const pLv3 = createRuntimeEntity({
      id: 'p3',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_shotgun', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 3,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const c3 = makeContext('pve', [pLv3]);
    c3.events.beginStep();
    tryFirePrimary(c3.ctx, pLv3, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(c3.projectiles.length).toBe(lv3Stats.burstCount);
    expect(c3.projectiles.every((p) => p.kind === 'pellet')).toBe(true);
    expect(c3.projectiles.every((p) => p.originX !== undefined && p.originY !== undefined)).toBe(true);
    expect(c3.projectiles.every((p) => p.knockback >= 105)).toBe(true);

    // Lv.6 dragon breath ignites target and carries shield drain.
    const pLv6 = createRuntimeEntity({
      id: 'p6',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_shotgun', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'e1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_bastion'),
      x: 320,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const c6 = makeContext('pve', [pLv6, foe]);
    c6.events.beginStep();
    tryFirePrimary(c6.ctx, pLv6, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(c6.projectiles.every((p) => p.isDragonBreath && (p.empShieldDrainMs ?? 0) >= 220)).toBe(true);
    runCombatTicks(c6.ctx, c6.events, 18);
    expect(foe.flags.burningTimerMs).toBeGreaterThan(0);
  });

  it('primary_missile Lv.3 launches 3 homing missiles and Lv.6 burns & drains shields', () => {
    const pLv0 = createRuntimeEntity({
      id: 'm0',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_missile', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const c0 = makeContext('pve', [pLv0]);
    tryFirePrimary(c0.ctx, pLv0, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(c0.projectiles).toHaveLength(2);
    expect(c0.projectiles[0]!.homingStrength).toBeCloseTo(2.8, 2);

    const pLv6 = createRuntimeEntity({
      id: 'm6',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_missile', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 6,
        secondary: 0,
      }),
      x: 200,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'e1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_bastion'),
      x: 520,
      groundY: 420,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const c6 = makeContext('pve', [pLv6, foe]);
    c6.events.beginStep();
    // Aim horizontally while target sits elevated at y=420 -> missiles steer upward to hit!
    tryFirePrimary(c6.ctx, pLv6, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(c6.projectiles).toHaveLength(3);
    expect(c6.projectiles.every((p) => p.kind === 'missile' && (p.homingStrength ?? 0) >= 3.5)).toBe(true);
    expect(c6.projectiles.every((p) => p.armorShred && p.igniteOnBlast && (p.empShieldDrainMs ?? 0) >= 240)).toBe(true);

    const foeStartHp = foe.hp;
    runCombatTicks(c6.ctx, c6.events, 45);
    expect(foe.hp).toBeLessThan(foeStartHp);
    expect(foe.flags.burningTimerMs).toBeGreaterThan(0);
  });

  it('secondary_emp Lv.3 erases hostile projectiles with extended stun and Lv.6 shatters shields & chains arcs', () => {
    const pLv3 = createRuntimeEntity({
      id: 'e3',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_emp', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 3,
      }),
      x: 300,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe1 = createRuntimeEntity({
      id: 'f1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      x: 420,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const c3 = makeContext('pve', [pLv3, foe1]);
    c3.projectiles.push({
      id: 'hostile_shell',
      ownerId: 'f1',
      sourceRefId: 'f1',
      team: 'enemy',
      ownerTeam: 'enemy',
      kind: 'shell',
      x: 360,
      y: 560,
      prevX: 370,
      prevY: 560,
      vx: -350,
      vy: 0,
      radius: 7,
      angle: Math.PI,
      damage: 25,
      blastRadius: 30,
      color: '#ff9922',
      ageMs: 0,
      maxLifeMs: 2000,
      piercing: false,
      gravityScale: 0,
      trail: [],
      hitIds: new Set(),
      armorBypass: 0,
      knockback: 100,
      pullForce: 0,
    });
    c3.events.beginStep();
    tryTriggerSecondary(c3.ctx, pLv3, { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 });
    expect(c3.projectiles).toHaveLength(0);
    expect(foe1.flags.stunnedTimerMs).toBeGreaterThanOrEqual(900);

    // Lv.6 shatters active shield, awards overdrive gauge, and chains lightning to a second nearby foe.
    const pLv6 = createRuntimeEntity({
      id: 'e6',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_emp', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 6,
      }),
      x: 300,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const shielded = createRuntimeEntity({
      id: 'sh1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_bastion'),
      x: 470,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    shielded.flags.shielding = true;
    shielded.shieldActiveTimerMs = 1100;
    shielded.flags.shieldTimerMs = 1100;
    shielded.shieldElapsedMs = 400;
    const neighbor = createRuntimeEntity({
      id: 'nb1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      x: 610,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const nbHpBefore = neighbor.hp;
    const c6 = makeContext('pve', [pLv6, shielded, neighbor]);
    c6.events.beginStep();
    tryTriggerSecondary(c6.ctx, pLv6, { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 });
    expect(shielded.flags.shielding).toBe(false);
    expect(pLv6.overdriveGauge).toBeGreaterThanOrEqual(22);
    expect(neighbor.hp).toBeLessThan(nbHpBefore);
  });

  it('secondary_turret Lv.3 deploys up to 2 twin-shot turrets and Lv.6 fires homing missiles & detonates on expiry', () => {
    const pLv3 = createRuntimeEntity({
      id: 't3',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_turret', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 3,
      }),
      x: 240,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'tf1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_bastion'),
      x: 420,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const c3 = makeContext('pve', [pLv3, foe]);
    c3.events.beginStep();
    tryTriggerSecondary(c3.ctx, pLv3, { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 });
    pLv3.meleeCooldownMs = 0;
    pLv3.flags.meleeActive = false;
    tryTriggerSecondary(c3.ctx, pLv3, { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 });
    expect(c3.deployables).toHaveLength(2);
    expect(c3.deployables[0]!.maxHp).toBeGreaterThan(110);
    expect(c3.deployables[0]!.levelTier).toBe(1);

    // Step deployables until twin piercing turret_bullets fire.
    let sawTwinBullets = false;
    for (let i = 0; i < 30; i++) {
      stepDeployables(c3.ctx, FIXED_DT_MS);
      const bullets = c3.projectiles.filter((p) => p.kind === 'turret_bullet' && p.piercing);
      if (bullets.length >= 2) {
        sawTwinBullets = true;
        break;
      }
    }
    expect(sawTwinBullets).toBe(true);

    // Lv.6 turret fires homing missiles and self-destructs with radial blast on expiry.
    const pLv6 = createRuntimeEntity({
      id: 't6',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_turret', 'chassis_twin_tread', 'hull_scout', {
        hull: 0,
        chassis: 0,
        primary: 0,
        secondary: 6,
      }),
      x: 240,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe2 = createRuntimeEntity({
      id: 'tf2',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_bastion'),
      x: 360,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const c6 = makeContext('pve', [pLv6, foe2]);
    tryTriggerSecondary(c6.ctx, pLv6, { ...createNeutralInput(), fireSecondary: true, aimAngle: 0 });
    expect(c6.deployables[0]!.levelTier).toBe(2);
    c6.deployables[0]!.missileCooldownMs = 0;
    stepDeployables(c6.ctx, FIXED_DT_MS);
    expect(c6.projectiles.some((p) => p.kind === 'missile' && p.sourceTurretId === c6.deployables[0]!.id)).toBe(true);

    // Force turret expiry -> detonates and damages nearby foe2.
    const foe2HpBefore = foe2.hp;
    c6.deployables[0]!.ageMs = c6.deployables[0]!.maxLifeMs;
    stepDeployables(c6.ctx, FIXED_DT_MS);
    expect(c6.deployables).toHaveLength(0);
    expect(foe2.hp).toBeLessThan(foe2HpBefore);
  });

  it('hull_titan Lv.3 triggers reaction shield on heavy hits and Lv.6 resists flips, reduces low-HP damage & reflects thorns', () => {
    const titan = createRuntimeEntity({
      id: 'tt1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_titan', {
        hull: 6,
        chassis: 0,
        primary: 0,
        secondary: 0,
      }),
      x: 240,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const attacker = createRuntimeEntity({
      id: 'att1',
      team: 'p2',
      isPlayer: false,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_titan', {
        hull: 6,
        chassis: 0,
        primary: 0,
        secondary: 0,
      }),
      x: 330,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx } = makeContext('pvp', [titan, attacker]);

    // Heavy hit (>=22) triggers Lv.3 titanShieldMs and Lv.6 non-recursive thorns reflection.
    const attHpBefore = attacker.hp;
    const hit1 = applyDamageToEntity(ctx, titan, 40, attacker);
    expect(titan.titanShieldMs).toBeGreaterThan(0);
    expect(attacker.hp).toBeLessThan(attHpBefore);

    // Subsequent hit while reaction shield is active deals ~35% less damage.
    const hit2 = applyDamageToEntity(ctx, titan, 40, attacker);
    expect(hit2.dealt).toBeLessThan(hit1.dealt);

    // Low HP (<=45%) triggers additional 30% fortress damage reduction.
    titan.titanShieldMs = 0;
    titan.hp = Math.floor(titan.maxHp * 0.4);
    const lowHpHit = applyDamageToEntity(ctx, titan, 40, attacker);
    expect(lowHpHit.dealt).toBeLessThan(hit1.dealt);

    // Lv.6 Titan resists flip knockback cleanly.
    applyKnockback(titan, 200, -350, 400, true);
    expect(titan.flags.flipped).toBe(false);
  });

  it('hull_viper Lv.3 enhances dash invuln/cooldown & backstab crit and Lv.6 boosts post-dash strike & resets cooldowns on kill', () => {
    const viper = createRuntimeEntity({
      id: 'vp1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_viper', {
        hull: 6,
        chassis: 0,
        primary: 0,
        secondary: 0,
      }),
      x: 240,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'vf1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_bastion'),
      x: 420,
      groundY: 600,
      facing: 1, // same facing -> backstab!
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events } = makeContext('pve', [viper, foe]);
    const dashed = tryDash(viper, 1, { ...createNeutralInput(), dash: true }, events);
    expect(dashed).toBe(true);
    expect(viper.flags.invulnTimerMs).toBeGreaterThanOrEqual(220);
    expect(viper.dashMaxCooldownMs).toBeLessThan(1800);
    expect(viper.viperFirstStrikeReady).toBe(true);

    // First strike consumes viperFirstStrikeReady (+40% crit) and backstab (+25%).
    const dmgFirst = applyDamageToEntity(ctx, foe, 40, viper);
    expect(viper.viperFirstStrikeReady).toBe(false);
    foe.facing = -1;
    const dmgNormal = applyDamageToEntity(ctx, foe, 40, viper);
    expect(dmgFirst.dealt).toBeGreaterThan(dmgNormal.dealt * 1.4);

    // Kill halves remaining dash & melee cooldowns.
    viper.dashCooldownMs = 1000;
    viper.meleeCooldownMs = 600;
    foe.hp = 5;
    applyDamageToEntity(ctx, foe, 40, viper);
    expect(foe.alive).toBe(false);
    expect(viper.dashCooldownMs).toBe(500);
    expect(viper.meleeCooldownMs).toBe(300);
  });

  it('chassis_mag_track Lv.3 ignores ice slip/cryo slow & arcs on dash and Lv.6 builds overdrive & zaps on motion', () => {
    const icePlat = {
      id: 'ice',
      x: 0,
      y: 600,
      width: 1280,
      height: 22,
      oneWay: true,
      kind: 'ice_deck' as const,
      friction: 0.2,
    };
    const mag = createRuntimeEntity({
      id: 'mg1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_mag_track', 'hull_scout', {
        hull: 0,
        chassis: 6,
        primary: 0,
        secondary: 0,
      }),
      x: 240,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const normal = createRuntimeEntity({
      id: 'nm1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      x: 240,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'mf1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      x: 310,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events } = makeContext('pve', [mag, normal, foe]);

    // Ice friction immunity: mag_track Lv.3 decelerates much faster on ice than normal tread.
    mag.standingPlatformIdx = 0;
    normal.standingPlatformIdx = 0;
    mag.vx = 240;
    normal.vx = 240;
    applyHorizontalMovement(mag, 0, 0.1, true, [icePlat]);
    applyHorizontalMovement(normal, 0, 0.1, true, [icePlat]);
    expect(mag.vx).toBeLessThan(normal.vx - 80);

    // Cryo immunity: cryoSlowTimerMs clears immediately on stepCryoAndOverdrive.
    mag.cryoSlowTimerMs = 2000;
    stepCryoAndOverdrive(ctx, mag, FIXED_DT_MS);
    expect(mag.cryoSlowTimerMs).toBe(0);
    expect(mag.flags.chilled).toBe(false);

    // Dash triggers Lv.3 magnetic arc damage to nearby foe.
    const foeHpBeforeDash = foe.hp;
    tryDash(mag, 1, { ...createNeutralInput(), dash: true }, events, (d) => triggerDashEffects(ctx, d));
    expect(foe.hp).toBeLessThan(foeHpBeforeDash);
    stepDash(mag, 300, events);

    // Lv.6 mag_flux: moving rapidly builds overdrive gauge & zaps adjacent enemy.
    const foeHpBeforeFlux = foe.hp;
    mag.vx = 240;
    mag.overdriveGauge = 0;
    mag.magFluxAccumMs = 0;
    for (let i = 0; i < 45; i++) {
      stepCryoAndOverdrive(ctx, mag, FIXED_DT_MS);
    }
    expect(mag.overdriveGauge).toBeGreaterThan(0);
    expect(foe.hp).toBeLessThan(foeHpBeforeFlux);
  });

  it('chassis_omni_wheel Lv.3 boosts drift reversal & landing slam and Lv.6 grants triple jump & extended dash', () => {
    const omni = createRuntimeEntity({
      id: 'om1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_omni_wheel', 'hull_scout', {
        hull: 0,
        chassis: 6,
        primary: 0,
        secondary: 0,
      }),
      x: 300,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const omniLv0 = createRuntimeEntity({
      id: 'om0',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', 'secondary_chainsaw', 'chassis_omni_wheel', 'hull_scout'),
      x: 300,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const foe = createRuntimeEntity({
      id: 'of1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      x: 420,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const { ctx, events } = makeContext('pve', [omni, foe]);

    // Lv.3 drift reversal accelerates significantly faster than Lv.0.
    omni.vx = 250;
    omniLv0.vx = 250;
    applyHorizontalMovement(omni, -1, 0.05, true, []);
    applyHorizontalMovement(omniLv0, -1, 0.05, true, []);
    expect(omni.vx).toBeLessThan(omniLv0.vx - 80);

    // Lv.3 hard landing slam damages & stuns nearby foe.
    const foeHpBefore = foe.hp;
    triggerHardLandingShock(ctx, omni, 450);
    expect(foe.hp).toBeLessThan(foeHpBefore);
    expect(foe.flags.stunnedTimerMs).toBeGreaterThanOrEqual(300);

    // Lv.6 grants 2 air jumps (3 total jumps) and extended 280ms dash.
    expect(omni.stats.airJumps).toBe(2);
    expect(tryJump(omni, true, false, true, [], events, 1 / 60)).toBe(true);
    expect(tryJump(omni, true, false, true, [], events, 1 / 60)).toBe(true);
    expect(tryJump(omni, true, false, true, [], events, 1 / 60)).toBe(true);
    expect(tryJump(omni, true, false, true, [], events, 1 / 60)).toBe(false);

    expect(tryDash(omni, 1, { ...createNeutralInput(), dash: true }, events)).toBe(true);
    expect(omni.dashTimerMs).toBe(280);
  });
});
