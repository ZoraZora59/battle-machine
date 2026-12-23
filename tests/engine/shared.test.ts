import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GROUND_Y,
  MemoryStorageAdapter,
  PART_SYNERGY_TAGS,
  PRESET_BLUEPRINTS,
  PRESET_EMBLEMS,
  PVE_STAGES,
  PVP_ARENAS,
  SAVE_STORAGE_KEY,
  SYNERGY_DEFS,
  ALL_PARTS,
  PILOT_CATALOG,
  buildSnapshotFromWire,
  cloneBlueprint,
  compareCombatStats,
  computeBuildSynergies,
  computeCombatStats,
  createDefaultSaveData,
  createNeutralInput,
  createStorageManager,
  estimatePrimaryDps,
  evaluatePlatformPose,
  evaluatePlatforms,
  extractRoomCode,
  getDamageMitigationFactor,
  getLockedPartsInBlueprint,
  getPartById,
  getPartUnlockHint,
  getPlatformSlopeAngle,
  getPlatformSurfaceY,
  getPrimaryById,
  getSecondaryById,
  interpolateSnapshots,
  isBlueprintUnlocked,
  lerpAngle,
  normalizeCombatStats,
  sanitizeBlueprint,
  sanitizeInput,
  type JumpPadDef,
  type PlatformDef,
  type VehicleBlueprint,
} from '@shared/index';

function simulateEulerJumpHeight(jumpPower: number, gravity: number = 1350, dt: number = 1 / 60): number {
  let y = 0;
  let vy = -jumpPower;
  let maxHeight = 0;
  for (let i = 0; i < 300; i++) {
    vy += gravity * dt;
    y += vy * dt;
    if (-y > maxHeight) maxHeight = -y;
    if (vy > 0) break;
  }
  return maxHeight;
}

function getPlatformXSpan(plat: PlatformDef): { minX: number; maxX: number } {
  const ampX = plat.motion?.axis === 'x' ? Math.abs(plat.motion.amplitude) : 0;
  return { minX: plat.x - ampX, maxX: plat.x + plat.width + ampX };
}

function getPlatformYSpan(plat: PlatformDef): { minY: number; maxY: number } {
  const yStart = plat.y;
  const yEnd = plat.yEnd ?? plat.y;
  const ampY = plat.motion?.axis === 'y' ? Math.abs(plat.motion.amplitude) : 0;
  return {
    minY: Math.min(yStart, yEnd) - ampY,
    maxY: Math.max(yStart, yEnd) + ampY,
  };
}

function assertPlatformsReachable(
  platforms: readonly PlatformDef[],
  groundY: number,
  jumpPads: readonly JumpPadDef[] = [],
  label: string = 'arena',
): void {
  for (const plat of platforms) {
    const platY = getPlatformYSpan(plat);
    const platX = getPlatformXSpan(plat);
    // Entry height is the lowest point (e.g. bottom of a ramp or bottom of a vertical elevator stroke).
    const entryY = platY.maxY;
    if (groundY - entryY <= 112) continue;

    const hasJumpPad = jumpPads.some((pad) => {
      if (pad.y < entryY) return false;
      const apex = simulateEulerJumpHeight(Math.abs(pad.launchVy));
      if (pad.y - entryY > apex) return false;
      const horizGap = Math.max(0, platX.minX - (pad.x + pad.width), pad.x - platX.maxX);
      return horizGap <= 220;
    });
    if (hasJumpPad) continue;

    const hasLowerStep = platforms.some((lower) => {
      if (lower === plat) return false;
      const lowerY = getPlatformYSpan(lower);
      const lowerX = getPlatformXSpan(lower);
      // Exit height is the highest point reached by the lower platform (top of ramp or elevator apex).
      const stepY = lowerY.minY;
      // Allow stepping up from a surface lower than or overlapping the entry height (e.g. elevator peak).
      const vGap = stepY - entryY;
      if (vGap > 112 || vGap < -120) return false;
      const horizGap = Math.max(0, platX.minX - lowerX.maxX, lowerX.minX - platX.maxX);
      return horizGap <= 160;
    });
    expect(
      hasLowerStep,
      `${label}: platform ${plat.id ?? ''} at (${plat.x}, ${plat.y}) entryY=${entryY} unreachable`,
    ).toBe(true);
  }
}

describe('shared stats & storage regressions', () => {
  it('computes deterministic combat stats reflecting hull, chassis, and weapons', () => {
    const light = cloneBlueprint(PRESET_BLUEPRINTS[1]!); // hull_scout + twin_tread + twin_mg
    const heavy = cloneBlueprint(PRESET_BLUEPRINTS[0]!); // hull_bastion + saw_wheel + howitzer

    const lightStats = computeCombatStats(light);
    const heavyStats = computeCombatStats(heavy);

    expect(heavyStats.hp).toBeGreaterThan(lightStats.hp);
    expect(heavyStats.armor).toBeGreaterThan(lightStats.armor);
    expect(heavyStats.weight).toBeGreaterThan(lightStats.weight);
    expect(heavyStats.primaryDamage).toBeGreaterThan(lightStats.primaryDamage);
    expect(lightStats.fireRate).toBeGreaterThan(heavyStats.fireRate);
    expect(heavyStats.sawDps).toBeGreaterThan(0);

    const normHeavy = normalizeCombatStats(heavyStats);
    const normLight = normalizeCombatStats(lightStats);
    for (const v of [...Object.values(normHeavy), ...Object.values(normLight)]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(100);
    }

    const diff = compareCombatStats(lightStats, heavyStats);
    expect(diff.armor).toBeGreaterThan(0);
    expect(estimatePrimaryDps(lightStats)).toBeGreaterThan(0);
    expect(getDamageMitigationFactor(0)).toBe(1);
    expect(getDamageMitigationFactor(50)).toBeLessThan(getDamageMitigationFactor(10));
  });

  it('persists save data via MemoryStorageAdapter and protects presets', () => {
    const adapter = new MemoryStorageAdapter();
    const storage = createStorageManager(adapter, 'test_bm_key');

    const initial = storage.load();
    expect(initial.blueprints.length).toBe(PRESET_BLUEPRINTS.length);
    expect(initial.emblems.length).toBe(PRESET_EMBLEMS.length);

    // Preset blueprints/emblems cannot be deleted.
    const presetDel = storage.deleteBlueprint(PRESET_BLUEPRINTS[0]!.id);
    expect(presetDel.ok).toBe(false);
    const emblemDel = storage.deleteEmblem(PRESET_EMBLEMS[0]!.id);
    expect(emblemDel.ok).toBe(false);

    // Custom duplicate -> reload -> delete.
    const dup = storage.duplicateBlueprint(PRESET_BLUEPRINTS[0]!.id, '自定义测试车');
    expect(dup).not.toBeNull();
    expect(dup!.isPreset).toBe(false);

    const storage2 = createStorageManager(adapter, 'test_bm_key');
    expect(storage2.getBlueprint(dup!.id)?.name).toBe('自定义测试车');

    const customDel = storage2.deleteBlueprint(dup!.id);
    expect(customDel.ok).toBe(true);
    expect(storage2.getBlueprint(dup!.id)).toBeUndefined();

    // Unlocking parts & recording stage clear / PVP results.
    storage2.addScrap(500);
    const unlockRes = storage2.unlockPart('hull_spike');
    expect(unlockRes.ok).toBe(true);
    expect(storage2.isPartUnlocked('hull_spike')).toBe(true);

    storage2.recordStageClear('ruins', 42.3, 160);
    const afterStage = storage2.load();
    expect(afterStage.clearedStageIds).toContain('ruins');
    expect(afterStage.stageBestTimes.ruins).toBe(42.3);

    storage2.recordPvpResult('win', 90);
    expect(storage2.load().pvpRecord.wins).toBe(1);
    expect(storage2.load().pvpRecord.winStreak).toBe(1);
  });

  it('guarantees jump reachability for all presets and the heaviest combo', () => {
    for (const bp of PRESET_BLUEPRINTS) {
      const stats = computeCombatStats(bp);
      expect(stats.jumpPower, bp.id).toBeGreaterThanOrEqual(590);
      expect(simulateEulerJumpHeight(stats.jumpPower), bp.id).toBeGreaterThanOrEqual(124);
    }

    const ironReaperStats = computeCombatStats(PRESET_BLUEPRINTS[0]!);
    expect(ironReaperStats.jumpPower).toBeGreaterThanOrEqual(615);
    expect(ironReaperStats.jumpPower).toBeLessThanOrEqual(630);

    const heaviest: VehicleBlueprint = {
      ...cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      id: 'heavy_test',
      hullId: 'hull_bastion',
      chassisId: 'chassis_twin_tread',
      primaryId: 'primary_railgun',
      secondaryId: 'secondary_drill',
    };
    const heavyStats = computeCombatStats(heaviest);
    expect(heavyStats.jumpPower).toBeGreaterThanOrEqual(590);
    expect(simulateEulerJumpHeight(heavyStats.jumpPower)).toBeGreaterThanOrEqual(124);

    // 1.0 heaviest combinations with hull_titan must also clear >= 124px single jump height.
    const titanHeaviest: VehicleBlueprint = {
      ...cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      id: 'heavy_titan_tread',
      hullId: 'hull_titan',
      chassisId: 'chassis_twin_tread',
      primaryId: 'primary_railgun',
      secondaryId: 'secondary_drill',
    };
    const titanHeavyStats = computeCombatStats(titanHeaviest);
    expect(titanHeavyStats.jumpPower).toBeGreaterThanOrEqual(590);
    expect(simulateEulerJumpHeight(titanHeavyStats.jumpPower)).toBeGreaterThanOrEqual(124);

    const titanMagHeaviest: VehicleBlueprint = {
      ...titanHeaviest,
      id: 'heavy_titan_mag',
      chassisId: 'chassis_mag_track',
    };
    const titanMagStats = computeCombatStats(titanMagHeaviest);
    expect(titanMagStats.jumpPower).toBeGreaterThanOrEqual(590);
    expect(simulateEulerJumpHeight(titanMagStats.jumpPower)).toBeGreaterThanOrEqual(124);
  });

  it('balances weapons, separates contactSawDps, and keeps stat bars consistent', () => {
    const twinMg = getPrimaryById('primary_twin_mg').profile;
    expect(twinMg.damage).toBe(9);
    expect(twinMg.fireRate).toBe(5.4);
    expect(twinMg.burstCount).toBe(2);
    expect(twinMg.magSize).toBe(14);
    expect(twinMg.ammoRegenMs).toBe(780);
    expect(twinMg.spreadDeg).toBe(4.5);

    const flamer = getSecondaryById('secondary_flamer').profile;
    expect(flamer.cooldownMs).toBe(760);
    expect(flamer.durationMs).toBe(360);
    expect(flamer.damage).toBe(13);
    expect(flamer.burnDps).toBe(16);
    expect(flamer.flipForce).toBe(0);

    const drill = getSecondaryById('secondary_drill').profile;
    expect(drill.sawDps).toBe(56);
    expect(drill.flipForce).toBe(0);

    expect(getSecondaryById('secondary_chainsaw').profile.flipForce).toBe(0);
    expect(getSecondaryById('secondary_hook').profile.flipForce).toBe(0);
    expect(getSecondaryById('secondary_flipper').profile.flipForce).toBe(620);

    const sawWheelFlipper = computeCombatStats({
      ...cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      secondaryId: 'secondary_flipper',
    });
    expect(sawWheelFlipper.sawDps).toBe(0);
    expect(sawWheelFlipper.contactSawDps).toBe(24);

    const flamerStats = computeCombatStats({
      ...cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      chassisId: 'chassis_twin_tread',
      secondaryId: 'secondary_flamer',
    });
    expect(flamerStats.burnDps).toBe(16);
    expect(normalizeCombatStats(flamerStats).melee).toBeGreaterThan(0);

    const baseKnox = computeCombatStats({
      ...cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      hullId: 'hull_scout',
      pilotId: 'pilot_knox',
    });
    const withMaya = computeCombatStats({
      ...cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      hullId: 'hull_scout',
      pilotId: 'pilot_maya',
    });
    const withDome = computeCombatStats({
      ...cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      hullId: 'hull_dome',
      pilotId: 'pilot_knox',
    });
    expect(normalizeCombatStats(withMaya).fireRate).toBeGreaterThan(normalizeCombatStats(baseKnox).fireRate);
    expect(normalizeCombatStats(withDome).firepower).toBeGreaterThan(normalizeCombatStats(baseKnox).firepower);
    expect(normalizeCombatStats(withDome).fireRate).toBeGreaterThan(normalizeCombatStats(baseKnox).fireRate);
  });

  it('keeps secret doors >=60px from hazards and barrels, and all platforms reachable', () => {
    const widthRanges: Record<string, [number, number]> = {
      ruins: [1950, 2150],
      foundry: [2000, 2200],
      fortress: [2050, 2250],
      glacier: [2100, 2250],
      orbital: [2140, 2260],
    };

    expect(PVE_STAGES).toHaveLength(5);
    expect(PVP_ARENAS).toHaveLength(5);

    for (const stage of PVE_STAGES) {
      const [minW, maxW] = widthRanges[stage.id]!;
      for (const zone of stage.zones) {
        expect(zone.width, `${stage.id} z${zone.index} width`).toBeGreaterThanOrEqual(minW);
        expect(zone.width, `${stage.id} z${zone.index} width`).toBeLessThanOrEqual(maxW);
        assertPlatformsReachable(zone.platforms, zone.groundY, zone.jumpPads ?? [], `${stage.id} z${zone.index}`);

        for (const prop of zone.props ?? []) {
          expect(prop.x, `${stage.id} z${zone.index} prop ${prop.id}`).toBeGreaterThanOrEqual(0);
          expect(prop.x + prop.width, `${stage.id} z${zone.index} prop ${prop.id}`).toBeLessThanOrEqual(zone.width);
        }
        for (const pad of zone.jumpPads ?? []) {
          expect(pad.x, `${stage.id} z${zone.index} pad ${pad.id}`).toBeGreaterThanOrEqual(0);
          expect(pad.x + pad.width, `${stage.id} z${zone.index} pad ${pad.id}`).toBeLessThanOrEqual(zone.width);
          expect(pad.launchVy).toBeLessThan(0);
        }

        if (stage.secretDoorRule.allowedZoneIndices.includes(zone.index)) {
          for (const doorX of stage.secretDoorRule.candidateXOffsets) {
            const doorLeft = doorX;
            const doorRight = doorX + stage.secretDoorRule.width;
            expect(doorLeft, `${stage.id} z${zone.index} doorX`).toBeGreaterThanOrEqual(180);
            expect(doorLeft, `${stage.id} z${zone.index} doorX max`).toBeLessThanOrEqual(zone.width - 220);
            for (const hz of zone.hazards) {
              const gap = Math.max(hz.x - doorRight, doorLeft - (hz.x + hz.width));
              expect(
                gap,
                `${stage.id} zone ${zone.index} door [${doorLeft},${doorRight}] vs hazard ${hz.id} [${hz.x},${hz.x + hz.width}]`,
              ).toBeGreaterThanOrEqual(60);
            }
            for (const prop of zone.props ?? []) {
              if (prop.kind !== 'barrel') continue;
              const gap = Math.max(prop.x - doorRight, doorLeft - (prop.x + prop.width));
              expect(
                gap,
                `${stage.id} zone ${zone.index} door [${doorLeft},${doorRight}] vs barrel ${prop.id} [${prop.x},${prop.x + prop.width}]`,
              ).toBeGreaterThanOrEqual(60);
            }
          }
        }
      }

      expect(stage.bossArena, `${stage.id} bossArena`).toBeDefined();
      assertPlatformsReachable(
        stage.bossArena!.platforms,
        DEFAULT_GROUND_Y,
        stage.bossArena!.jumpPads ?? [],
        `${stage.id} bossArena`,
      );
      expect(stage.bossArena!.props?.some((p) => p.kind === 'barrel')).toBe(true);
    }

    // Verify PVE key mechanical signatures across all 5 stages.
    const [ruins, foundry, fortress, glacier, orbital] = PVE_STAGES;
    expect(ruins!.zones[0]!.platforms.some((p) => p.kind === 'ramp')).toBe(true);
    expect(ruins!.zones[0]!.props?.some((p) => p.kind === 'bunker_mg')).toBe(true);
    expect(ruins!.zones[1]!.platforms.some((p) => p.kind === 'scaffold' && p.breakableHp === 45)).toBe(true);
    expect((ruins!.zones[1]!.jumpPads?.length ?? 0) > 0).toBe(true);
    expect(ruins!.zones[1]!.platforms.some((p) => p.kind === 'conveyor')).toBe(true);
    expect(ruins!.zones[2]!.platforms.some((p) => p.kind === 'elevator' && p.motion?.axis === 'y')).toBe(true);
    expect(ruins!.zones[2]!.props?.some((p) => p.kind === 'bunker_mortar')).toBe(true);
    expect(foundry!.zones[0]!.platforms.filter((p) => p.kind === 'conveyor').length).toBeGreaterThanOrEqual(2);
    expect(foundry!.zones[0]!.platforms.some((p) => p.motion?.axis === 'x')).toBe(true);
    expect(foundry!.zones[1]!.platforms.filter((p) => p.kind === 'elevator' && p.motion?.axis === 'y').length).toBeGreaterThanOrEqual(2);
    expect(foundry!.zones[1]!.platforms.some((p) => p.kind === 'scaffold' && (p.breakableHp ?? 0) > 0)).toBe(true);
    expect(foundry!.zones[2]!.props?.some((p) => p.kind === 'bunker_mortar')).toBe(true);
    expect(fortress!.zones[0]!.props?.some((p) => p.kind === 'bunker_mg')).toBe(true);
    expect(fortress!.zones[0]!.props?.some((p) => p.kind === 'bunker_mortar')).toBe(true);
    expect(fortress!.zones[1]!.platforms.filter((p) => p.motion?.axis === 'x').length).toBeGreaterThanOrEqual(2);
    expect(fortress!.zones[2]!.platforms.filter((p) => p.motion?.axis === 'y').length).toBeGreaterThanOrEqual(2);
    // Stage 4: Glacier Rig
    expect(glacier!.id).toBe('glacier');
    expect(glacier!.bgArt).toBe('/assets/art/bg-glacier.png');
    expect(glacier!.zones[0]!.platforms.some((p) => p.kind === 'ice_deck' && (p.friction ?? 1) < 1)).toBe(true);
    expect(glacier!.zones[0]!.hazards.some((h) => h.kind === 'cryo_vent')).toBe(true);
    expect(glacier!.zones[0]!.enemies.some((e) => e.enemyType === 'sniper_mech')).toBe(true);
    expect(glacier!.zones[0]!.enemies.some((e) => e.enemyType === 'cryo_bomber')).toBe(true);
    expect(glacier!.boss.id).toBe('frost_colossus');
    expect(glacier!.boss.phases).toHaveLength(3);
    // Stage 5: Orbital Elevator
    expect(orbital!.id).toBe('orbital');
    expect(orbital!.bgArt).toBe('/assets/art/bg-orbital.png');
    expect(orbital!.zones[0]!.hazards.some((h) => h.kind === 'updraft_vent')).toBe(true);
    expect(orbital!.zones[1]!.platforms.filter((p) => p.motion?.axis === 'x').length).toBeGreaterThanOrEqual(2);
    expect(orbital!.bossArena!.hazards.some((h) => h.kind === 'updraft_vent')).toBe(true);
    expect(orbital!.boss.id).toBe('omega_titan');
    expect(orbital!.boss.phases).toHaveLength(4);

    for (const arena of PVP_ARENAS) {
      assertPlatformsReachable(arena.platforms, arena.groundY, arena.jumpPads ?? [], `pvp ${arena.id}`);
    }
  });

  it('evaluates deterministic platform poses, slope surface interpolation, and velocities in px/s', () => {
    const ramp: PlatformDef = {
      id: 'test_ramp',
      x: 100,
      y: 500,
      yEnd: 400,
      width: 200,
      height: 22,
      kind: 'ramp',
    };
    expect(getPlatformSurfaceY(ramp, 50)).toBe(500);
    expect(getPlatformSurfaceY(ramp, 100)).toBe(500);
    expect(getPlatformSurfaceY(ramp, 200)).toBe(450);
    expect(getPlatformSurfaceY(ramp, 300)).toBe(400);
    expect(getPlatformSurfaceY(ramp, 500)).toBe(400);
    expect(getPlatformSlopeAngle(ramp)).toBeCloseTo(Math.atan2(-100, 200), 6);

    const staticPose = evaluatePlatformPose(ramp, 1234);
    expect(staticPose.vx).toBe(0);
    expect(staticPose.vy).toBe(0);
    expect(staticPose.yEnd).toBe(400);

    const elevator: PlatformDef = {
      id: 'test_elev',
      x: 300,
      y: 440,
      yEnd: 420,
      width: 150,
      height: 22,
      kind: 'elevator',
      breakableHp: 80,
      hp: 55,
      maxHp: 80,
      broken: false,
      conveyorSpeed: 90,
      motion: { axis: 'y', amplitude: 80, periodMs: 4000, phase: Math.PI / 6 },
    };
    const t = 750;
    const pose = evaluatePlatformPose(elevator, t);
    const epsMs = 0.5;
    const poseBefore = evaluatePlatformPose(elevator, t - epsMs);
    const poseAfter = evaluatePlatformPose(elevator, t + epsMs);
    const numVy = ((poseAfter.y - poseBefore.y) / (2 * epsMs)) * 1000;
    expect(pose.vy).toBeCloseTo(numVy, 3);
    expect(pose.vx).toBe(0);
    expect(pose.yEnd - pose.y).toBeCloseTo(-20, 6);

    const moverX: PlatformDef = {
      id: 'test_x',
      x: 500,
      y: 430,
      width: 200,
      height: 22,
      kind: 'elevator',
      motion: { axis: 'x', amplitude: 110, periodMs: 4200, phase: 0 },
    };
    const xPose = evaluatePlatformPose(moverX, 1050); // quarter period -> sin=1, cos=0
    expect(xPose.x).toBeCloseTo(610, 4);
    expect(xPose.vx).toBeCloseTo(0, 4);
    const xPoseZero = evaluatePlatformPose(moverX, 0);
    expect(xPoseZero.x).toBeCloseTo(500, 4);
    expect(xPoseZero.vx).toBeCloseTo((110 * Math.PI * 2) / 4.2, 4);

    const [evaluated] = evaluatePlatforms([elevator], t);
    expect(evaluated!.id).toBe('test_elev');
    expect(evaluated!.hp).toBe(55);
    expect(evaluated!.maxHp).toBe(80);
    expect(evaluated!.broken).toBe(false);
    expect(evaluated!.conveyorSpeed).toBe(90);
    expect(evaluated!.y).toBeCloseTo(pose.y, 6);
    expect(evaluated!.yEnd).toBeCloseTo(pose.yEnd, 6);
    expect(evaluated!.vy).toBeCloseTo(pose.vy, 6);
    // Does not mutate source definition.
    expect(elevator.y).toBe(440);
  });

  it('keeps all PVP arenas strictly mirror-symmetric, spawn-clear, and feature-complete', () => {
    for (const arena of PVP_ARENAS) {
      expect(arena.p1SpawnX + arena.p2SpawnX, `${arena.id} spawn symmetry`).toBe(arena.width);

      // Spawns ±45px clear of low platforms (y >= 460 or yEnd >= 460).
      for (const spawnX of [arena.p1SpawnX, arena.p2SpawnX]) {
        const spawnMin = spawnX - 45;
        const spawnMax = spawnX + 45;
        for (const plat of arena.platforms) {
          const maxY = Math.max(plat.y, plat.yEnd ?? plat.y);
          if (maxY < 460) continue;
          const overlaps = plat.x < spawnMax && plat.x + plat.width > spawnMin;
          expect(overlaps, `${arena.id} spawn ${spawnX} overlaps low plat ${plat.id}`).toBe(false);
        }
      }

      // Mirror symmetry for platforms.
      for (const plat of arena.platforms) {
        const mirrorX = arena.width - (plat.x + plat.width);
        const match = arena.platforms.find((other) => {
          if (Math.abs(other.x - mirrorX) > 0.5 || other.width !== plat.width) return false;
          if (other.y !== (plat.yEnd ?? plat.y) || (other.yEnd ?? other.y) !== plat.y) return false;
          if (plat.conveyorSpeed !== undefined) {
            return other.conveyorSpeed === -plat.conveyorSpeed;
          }
          if (plat.motion?.axis === 'y') {
            return (
              other.motion?.axis === 'y' &&
              other.motion.amplitude === plat.motion.amplitude &&
              other.motion.periodMs === plat.motion.periodMs &&
              (other.motion.phase ?? 0) === (plat.motion.phase ?? 0)
            );
          }
          return true;
        });
        expect(match, `${arena.id} platform ${plat.id} lacks mirror match`).toBeDefined();
      }

      // Mirror symmetry for hazards and jumpPads.
      for (const hz of arena.hazards) {
        const mirrorX = arena.width - (hz.x + hz.width);
        const match = arena.hazards.find(
          (other) => other.kind === hz.kind && other.x === mirrorX && other.width === hz.width && other.y === hz.y,
        );
        expect(match, `${arena.id} hazard ${hz.id} lacks mirror match`).toBeDefined();
      }
      for (const pad of arena.jumpPads ?? []) {
        const mirrorX = arena.width - (pad.x + pad.width);
        const match = (arena.jumpPads ?? []).find(
          (other) => other.x === mirrorX && other.width === pad.width && other.y === pad.y && other.launchVy === pad.launchVy,
        );
        expect(match, `${arena.id} jumpPad ${pad.id} lacks mirror match`).toBeDefined();
      }
    }

    const [ironPit, gearFurnace, mechDock, frostRig, skyDeck] = PVP_ARENAS;
    expect(ironPit!.bgArt).toBe('/assets/art/bg-arena.png');
    expect(ironPit!.platforms.filter((p) => p.kind === 'ramp').length).toBe(2);
    expect(gearFurnace!.bgArt).toBe('/assets/art/bg-arena-furnace.png');
    expect(gearFurnace!.platforms.filter((p) => p.kind === 'conveyor').length).toBe(2);
    expect(gearFurnace!.platforms.some((p) => p.kind === 'elevator' && p.motion?.axis === 'x')).toBe(true);
    expect(mechDock!.bgArt).toBe('/assets/art/bg-arena-dock.png');
    expect(mechDock!.platforms.filter((p) => p.kind === 'elevator' && p.motion?.axis === 'y').length).toBe(2);
    expect((mechDock!.jumpPads?.length ?? 0)).toBe(2);
    expect(frostRig!.id).toBe('frost_rig');
    expect(frostRig!.bgArt).toBe('/assets/art/bg-arena-frost.png');
    expect(frostRig!.platforms.filter((p) => p.kind === 'ice_deck').length).toBe(3);
    expect(frostRig!.hazards.filter((h) => h.kind === 'cryo_vent').length).toBe(2);
    expect((frostRig!.jumpPads?.length ?? 0)).toBe(2);
    expect(skyDeck!.id).toBe('sky_deck');
    expect(skyDeck!.bgArt).toBe('/assets/art/bg-arena-sky.png');
    expect(skyDeck!.platforms.filter((p) => p.kind === 'elevator' && p.motion?.axis === 'x').length).toBe(2);
    expect(skyDeck!.hazards.some((h) => h.kind === 'updraft_vent')).toBe(true);
    expect(skyDeck!.hazards.filter((h) => h.kind === 'electric_floor').length).toBe(2);
    expect((skyDeck!.jumpPads?.length ?? 0)).toBe(2);
  });

  it('computes all 6 build synergies purely across Tier 0/1/2 and tags every combat part and pilot', () => {
    expect(SYNERGY_DEFS).toHaveLength(6);
    const synergyIds = SYNERGY_DEFS.map((s) => s.id);
    expect(synergyIds).toEqual(['heavy', 'pyro', 'volt', 'shred', 'aerial', 'siege']);

    const combatAndPilots = [
      ...ALL_PARTS.filter(
        (p) => p.slot === 'hull' || p.slot === 'chassis' || p.slot === 'primary' || p.slot === 'secondary',
      ),
      ...PILOT_CATALOG,
    ];
    expect(combatAndPilots).toHaveLength(31);
    for (const part of combatAndPilots) {
      const tags = (PART_SYNERGY_TAGS as Record<string, readonly string[] | undefined>)[part.id];
      expect(tags && tags.length > 0, `missing synergy tags for ${part.id}`).toBe(true);
    }

    const cases: Array<{
      tag: (typeof SYNERGY_DEFS)[number]['id'];
      tier2Build: Pick<VehicleBlueprint, 'hullId' | 'chassisId' | 'primaryId' | 'secondaryId' | 'pilotId'>;
      tier1Build: Pick<VehicleBlueprint, 'hullId' | 'chassisId' | 'primaryId' | 'secondaryId' | 'pilotId'>;
    }> = [
      {
        tag: 'heavy',
        tier2Build: { hullId: 'hull_titan', chassisId: 'chassis_twin_tread', primaryId: 'primary_howitzer', secondaryId: 'secondary_flipper', pilotId: 'pilot_knox' },
        tier1Build: { hullId: 'hull_bastion', chassisId: 'chassis_saw_wheel', primaryId: 'primary_twin_mg', secondaryId: 'secondary_chainsaw', pilotId: 'pilot_knox' },
      },
      {
        tag: 'pyro',
        tier2Build: { hullId: 'hull_scout', chassisId: 'chassis_saw_wheel', primaryId: 'primary_shotgun', secondaryId: 'secondary_flamer', pilotId: 'pilot_maya' },
        tier1Build: { hullId: 'hull_scout', chassisId: 'chassis_saw_wheel', primaryId: 'primary_howitzer', secondaryId: 'secondary_flamer', pilotId: 'pilot_knox' },
      },
      {
        tag: 'volt',
        tier2Build: { hullId: 'hull_dome', chassisId: 'chassis_mag_track', primaryId: 'primary_railgun', secondaryId: 'secondary_emp', pilotId: 'pilot_nova' },
        tier1Build: { hullId: 'hull_scout', chassisId: 'chassis_saw_wheel', primaryId: 'primary_plasma', secondaryId: 'secondary_emp', pilotId: 'pilot_knox' },
      },
      {
        tag: 'shred',
        tier2Build: { hullId: 'hull_spike', chassisId: 'chassis_saw_wheel', primaryId: 'primary_twin_mg', secondaryId: 'secondary_chainsaw', pilotId: 'pilot_rin' },
        tier1Build: { hullId: 'hull_bastion', chassisId: 'chassis_saw_wheel', primaryId: 'primary_howitzer', secondaryId: 'secondary_chainsaw', pilotId: 'pilot_knox' },
      },
      {
        tag: 'aerial',
        tier2Build: { hullId: 'hull_viper', chassisId: 'chassis_omni_wheel', primaryId: 'primary_missile', secondaryId: 'secondary_hook', pilotId: 'pilot_rin' },
        tier1Build: { hullId: 'hull_scout', chassisId: 'chassis_hover_jet', primaryId: 'primary_howitzer', secondaryId: 'secondary_flamer', pilotId: 'pilot_knox' },
      },
      {
        tag: 'siege',
        tier2Build: { hullId: 'hull_titan', chassisId: 'chassis_twin_tread', primaryId: 'primary_mortar', secondaryId: 'secondary_turret', pilotId: 'pilot_maya' },
        tier1Build: { hullId: 'hull_bastion', chassisId: 'chassis_saw_wheel', primaryId: 'primary_howitzer', secondaryId: 'secondary_chainsaw', pilotId: 'pilot_knox' },
      },
    ];

    for (const c of cases) {
      const r2 = computeBuildSynergies(c.tier2Build);
      expect(r2.all).toHaveLength(6);
      const entry2 = r2.all.find((e) => e.id === c.tag)!;
      expect(entry2.count, `${c.tag} tier2 count`).toBeGreaterThanOrEqual(3);
      expect(entry2.tier, `${c.tag} tier2`).toBe(2);
      expect(entry2.activeChip).toBe(entry2.tier2Chip);
      expect(r2.active.some((e) => e.id === c.tag && e.tier === 2)).toBe(true);
      expect(r2.active.every((e) => e.tier > 0)).toBe(true);
      // Sorted descending by tier then count.
      for (let i = 1; i < r2.all.length; i++) {
        const prev = r2.all[i - 1]!;
        const curr = r2.all[i]!;
        expect(prev.tier > curr.tier || (prev.tier === curr.tier && prev.count >= curr.count)).toBe(true);
      }

      const r1 = computeBuildSynergies(c.tier1Build);
      const entry1 = r1.all.find((e) => e.id === c.tag)!;
      expect(entry1.count, `${c.tag} tier1 count`).toBe(2);
      expect(entry1.tier, `${c.tag} tier1`).toBe(1);
      expect(entry1.activeChip).toBe(entry1.tier1Chip);
    }

    // Build with zero active synergies (each tag appears at most once).
    const noSyn = computeBuildSynergies({
      hullId: 'hull_scout', // aerial
      chassisId: 'chassis_saw_wheel', // shred
      primaryId: 'primary_plasma', // volt
      secondaryId: 'secondary_flamer', // pyro
      pilotId: 'pilot_knox', // heavy
    });
    expect(noSyn.active).toHaveLength(0);
    expect(noSyn.all.every((e) => e.tier === 0 && e.activeChip === '')).toBe(true);
  });

  it('checks preset blueprint unlock state and combined unlock hints', () => {
    const save = createDefaultSaveData();
    expect(PRESET_BLUEPRINTS.length).toBe(7);
    expect(PRESET_BLUEPRINTS[5]!.id).toBe('preset_frost_breaker');
    expect(PRESET_BLUEPRINTS[6]!.id).toBe('preset_sky_hunter');
    expect(isBlueprintUnlocked(PRESET_BLUEPRINTS[0]!, save)).toBe(true);
    expect(isBlueprintUnlocked(PRESET_BLUEPRINTS[1]!, save)).toBe(true);
    expect(getLockedPartsInBlueprint(PRESET_BLUEPRINTS[0]!, save)).toHaveLength(0);
    expect(getLockedPartsInBlueprint(PRESET_BLUEPRINTS[1]!, save)).toHaveLength(0);
    expect(isBlueprintUnlocked(PRESET_BLUEPRINTS[4]!, save)).toBe(false);
    expect(getLockedPartsInBlueprint(PRESET_BLUEPRINTS[4]!, save).length).toBeGreaterThan(0);

    expect(getPartUnlockHint(getPartById('hull_dome')!, save)).toBe('通关废墟 / 260⚙');
    expect(getPartUnlockHint(getPartById('secondary_hook')!, save)).toBe('PVP胜2场 / 250⚙');
    expect(getPartUnlockHint(getPartById('hull_spike')!, save)).toBe('180⚙');
  });

  it('recovers from corrupt blueprint/emblem entries, protects presets, deduplicates names, and tracks grades/scores', () => {
    const adapter = new MemoryStorageAdapter();
    adapter.setItem(
      SAVE_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        scrap: 420,
        blueprints: [
          null,
          { id: 'bad_parts', name: '损坏战车', hullId: 'ghost_hull', chassisId: 123, primaryId: 'primary_mortar', emblem: { shape: 'invalid', pixelGrid: 'oops', bgColor: 'red' } },
          { id: 'custom_ok', name: '完好战车', hullId: 'hull_scout', chassisId: 'chassis_twin_tread', primaryId: 'primary_twin_mg', secondaryId: 'secondary_flipper', paintId: 'paint_olive_steel', pilotId: 'pilot_knox', emblem: PRESET_EMBLEMS[0] },
        ],
        emblems: [{ id: 'bad_em', name: '坏徽章', mode: 'nope', bgColor: 'nope', pixelGrid: [123, '#AABBCC'] }],
      }),
    );

    const storage = createStorageManager(adapter);
    const loaded = storage.load();
    expect(loaded.scrap).toBe(420);
    expect(storage.getBlueprint('custom_ok')?.name).toBe('完好战车');
    const repaired = storage.getBlueprint('bad_parts');
    expect(repaired?.hullId).toBe('hull_bastion');
    expect(repaired?.primaryId).toBe('primary_mortar');
    expect(repaired?.emblem.pixelGrid.length).toBe(256);
    const repairedEm = storage.getEmblem('bad_em');
    expect(repairedEm?.mode).toBe('hybrid');
    expect(repairedEm?.pixelGrid[1]).toBe('#aabbcc');

    // Saving a preset blueprint ID must clone instead of overwriting preset.
    const presetAttempt = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
    presetAttempt.primaryId = 'primary_railgun';
    const afterSavePreset = storage.saveBlueprint(presetAttempt);
    expect(storage.getBlueprint('preset_iron_reaper')?.primaryId).toBe('primary_howitzer');
    expect(afterSavePreset.activeBlueprintId).not.toBe('preset_iron_reaper');
    expect(storage.getBlueprint(afterSavePreset.activeBlueprintId)?.isPreset).toBe(false);

    // Duplicate naming uses #2 / #3 rather than chaining " 改".
    const dup2 = storage.duplicateBlueprint('preset_sand_viper');
    const dup3 = storage.duplicateBlueprint('preset_sand_viper');
    const dup4 = storage.duplicateBlueprint(dup3!.id);
    expect(dup2?.name).toBe('沙丘毒蛇 #2');
    expect(dup3?.name).toBe('沙丘毒蛇 #3');
    expect(dup4?.name).toBe('沙丘毒蛇 #4');

    // Optional grade & score persistence keeping best values.
    storage.recordStageClear('ruins', 50.2, 160, 'A', 12000);
    storage.recordStageClear('ruins', 62.0, 80, 'C', 8000);
    storage.recordStageClear('ruins', 41.5, 80, 'S', 18500);
    const finalSave = storage.load();
    expect(finalSave.stageBestTimes.ruins).toBe(41.5);
    expect(finalSave.stageBestGrades?.ruins).toBe('S');
    expect(finalSave.stageBestScores?.ruins).toBe(18500);
  });

  it('hardens netProtocol input angles, string sanitization, room URL extraction, and interpolation', () => {
    expect(sanitizeInput({ aimAngle: 1e308 }).aimAngle).toBe(0);
    expect(sanitizeInput({ aimAngle: -1e308 }).aimAngle).toBe(0);
    expect(sanitizeInput({ aimAngle: Number.NaN }).aimAngle).toBe(0);
    expect(sanitizeInput({ aimAngle: Number.POSITIVE_INFINITY }).aimAngle).toBe(0);
    expect(sanitizeInput({ ...createNeutralInput(), aimAngle: Math.PI * 3 }).aimAngle).toBeCloseTo(Math.PI, 4);

    // Optional pointer world coordinates aimX/aimY: preserve finite, clamp out-of-range, drop invalid.
    const validPtr = sanitizeInput({ aimX: 1650, aimY: 480 });
    expect(validPtr.aimX).toBe(1650);
    expect(validPtr.aimY).toBe(480);
    const clampedPtr = sanitizeInput({ aimX: 99999, aimY: -999 });
    expect(clampedPtr.aimX).toBe(4000);
    expect(clampedPtr.aimY).toBe(-200);
    const invalidPtr = sanitizeInput({ aimX: Number.NaN, aimY: Number.POSITIVE_INFINITY });
    expect('aimX' in invalidPtr).toBe(false);
    expect('aimY' in invalidPtr).toBe(false);

    // Shortest arc across +/- PI
    const mid = lerpAngle(Math.PI - 0.1, -Math.PI + 0.1, 0.5);
    expect(Math.abs(Math.abs(mid) - Math.PI)).toBeLessThan(0.05);

    expect(extractRoomCode('https://battle.example.com/play?room=k7p9&ref=1#top')).toBe('K7P9');
    expect(extractRoomCode('?room=ab34')).toBe('AB34');
    expect(extractRoomCode('ab-34')).toBe('AB34');

    // Unicode surrogate-pair safe + bidi/control stripping
    const bp = sanitizeBlueprint({
      id: 'u1',
      name: `a\u202eb\u0000🚀${'c'.repeat(20)}`,
    });
    expect(bp.name.includes('\u202e')).toBe(false);
    expect(bp.name.includes('\u0000')).toBe(false);
    expect(Array.from(bp.name).length).toBeLessThanOrEqual(18);
    expect(bp.name.includes('🚀')).toBe(true);

    // Interpolation wraps tiltAngle, interpolates projectile angle, trims trail, and preserves optional fields.
    const makeStats = () => ({
      durationSec: 12,
      damageDealt: 100,
      damageTaken: 50,
      enemiesDestroyed: 0,
      cratesBroken: 0,
      pickupsCollected: 0,
      scrapEarned: 0,
      usedSecretDoor: false,
      bossDefeated: false,
      maxCombo: 2,
      shieldsUsed: 1,
      flippedOpponents: 0,
      p2DamageDealt: 50,
      p2ShieldsUsed: 2,
      p2FlippedOpponents: 1,
      perfectParries: 1,
    });
    const makeSnap = (tick: number, x: number, tilt: number, angle: number, trail: Array<{ x: number; y: number }>) =>
      buildSnapshotFromWire('iron_pit', PRESET_BLUEPRINTS[0]!, PRESET_BLUEPRINTS[1]!, {
        tick,
        timeMs: tick * 16,
        phase: 'playing',
        countdownValue: 0,
        timeRemainingMs: 60000,
        suddenDeath: false,
        cameraShake: 0,
        hazards: [],
        entities: [
          {
            id: 'p1',
            team: 'player',
            isPlayer: true,
            name: 'P1',
            x,
            y: 400,
            vx: 10,
            vy: 0,
            width: 80,
            height: 60,
            facing: 1,
            tiltAngle: tilt,
            wheelAngle: 0,
            legPhase: 0,
            aimAngle: angle,
            recoilOffset: 0,
            muzzleFlash: 0,
            hp: 200,
            maxHp: 200,
            armor: 10,
            ammo: 5,
            maxAmmo: 6,
            ammoRegenProgress: 0,
            reserveAmmo: 0,
            shieldCharges: 3,
            maxShieldCharges: 3,
            shieldCooldownProgress: 0,
            meleeCooldownProgress: 0,
            meleeTimerMs: 0,
            meleeAngle: 0,
            hitFlash: 0,
            alive: true,
            score: 0,
            damageDealt: 100,
            kills: 0,
            weaponHeat: tick === 1 ? 0.2 : 0.8,
            landingSquash: tick === 1 ? 0 : 0.4,
            shieldParryFlash: tick === 1 ? 0 : 0.6,
            comboCount: 3,
            flags: {
              flipped: false,
              flipProgress: 0,
              shielding: false,
              shieldTimerMs: 0,
              invulnTimerMs: 0,
              burningTimerMs: 0,
              stunnedTimerMs: 0,
              overchargeTimerMs: 0,
              rapidFireTimerMs: 0,
              hooked: false,
              grounded: true,
              dashing: false,
              meleeActive: false,
            },
          },
        ],
        projectiles: [
          {
            id: 'proj1',
            ownerId: 'p1',
            team: 'player',
            kind: 'shell',
            x,
            y: 380,
            vx: 100,
            vy: 0,
            radius: 6,
            angle,
            damage: 20,
            blastRadius: 40,
            color: '#ff9d2e',
            ageMs: 100,
            maxLifeMs: 2000,
            piercing: false,
            gravityScale: 0,
            trail,
          },
        ],
        vfxEvents: [],
        audioEvents: [],
        winner: null,
        endReason: null,
        stats: makeStats(),
        roundNumber: 2,
        p1RoundsWon: 1,
        p2RoundsWon: 0,
        bestOf: 3,
      });

    const prev = makeSnap(1, 100, Math.PI - 0.1, Math.PI - 0.2, [{ x: 80, y: 380 }, { x: 100, y: 380 }]);
    const curr = makeSnap(2, 140, -Math.PI + 0.1, -Math.PI + 0.2, [
      { x: 100, y: 380 },
      { x: 120, y: 380 },
      { x: 140, y: 380 },
    ]);
    const interp = interpolateSnapshots(prev, curr, 0.5);
    expect(Math.abs(Math.abs(interp.entities[0]!.tiltAngle) - Math.PI)).toBeLessThan(0.05);
    expect(Math.abs(Math.abs(interp.projectiles[0]!.angle) - Math.PI)).toBeLessThan(0.05);
    expect(interp.projectiles[0]!.x).toBe(120);
    expect(interp.projectiles[0]!.trail!.every((pt) => pt.x <= 120.5)).toBe(true);
    expect(interp.entities[0]!.weaponHeat).toBeCloseTo(0.5, 4);
    expect(interp.entities[0]!.landingSquash).toBeCloseTo(0.2, 4);
    expect(interp.entities[0]!.shieldParryFlash).toBeCloseTo(0.3, 4);
    expect(interp.entities[0]!.comboCount).toBe(3);
    expect(interp.roundNumber).toBe(2);
    expect(interp.p1RoundsWon).toBe(1);
    expect(interp.p2RoundsWon).toBe(0);
    expect(interp.bestOf).toBe(3);
    expect(interp.stats.p2DamageDealt).toBe(50);
    expect(interp.stats.p2ShieldsUsed).toBe(2);
    expect(interp.stats.p2FlippedOpponents).toBe(1);
    expect(interp.stats.perfectParries).toBe(1);
  });

  it('synchronizes dynamic platforms and passes through jumpPads/props during snapshot interpolation', () => {
    const emptyStats = {
      durationSec: 1,
      damageDealt: 0,
      damageTaken: 0,
      enemiesDestroyed: 0,
      cratesBroken: 0,
      pickupsCollected: 0,
      scrapEarned: 0,
      usedSecretDoor: false,
      bossDefeated: false,
      maxCombo: 0,
      shieldsUsed: 0,
      flippedOpponents: 0,
    };
    const makeWireSnap = (arenaId: 'gear_furnace' | 'mech_dock', timeMs: number) =>
      buildSnapshotFromWire(arenaId, PRESET_BLUEPRINTS[0]!, PRESET_BLUEPRINTS[1]!, {
        tick: Math.round(timeMs / 16),
        timeMs,
        phase: 'playing',
        countdownValue: 0,
        timeRemainingMs: 90000 - timeMs,
        suddenDeath: false,
        cameraShake: 0,
        hazards: [],
        entities: [],
        projectiles: [],
        vfxEvents: [],
        audioEvents: [],
        winner: null,
        endReason: null,
        stats: emptyStats,
      });

    // gear_furnace central bridge moves on X axis with period 4200ms, amplitude 110px.
    const gfPrev = makeWireSnap('gear_furnace', 0);
    const gfCurr = makeWireSnap('gear_furnace', 1050); // quarter period
    const gfBaseBridge = PVP_ARENAS.find((a) => a.id === 'gear_furnace')!.platforms.find((p) => p.motion?.axis === 'x')!;
    expect(gfPrev.platforms.find((p) => p.id === gfBaseBridge.id)!.x).toBeCloseTo(gfBaseBridge.x, 4);
    expect(gfCurr.platforms.find((p) => p.id === gfBaseBridge.id)!.x).toBeCloseTo(gfBaseBridge.x + 110, 4);

    const gfInterp = interpolateSnapshots(gfPrev, gfCurr, 0.5);
    const expectedMid = evaluatePlatformPose(gfBaseBridge, 525);
    const interpBridge = gfInterp.platforms.find((p) => p.id === gfBaseBridge.id)!;
    expect(interpBridge.x).toBeCloseTo(expectedMid.x, 4);
    expect(interpBridge.vx).toBeCloseTo(expectedMid.vx, 4);

    // mech_dock passes through jumpPads and interpolates compression cleanly + preserves props.
    const mdPrev = makeWireSnap('mech_dock', 0);
    const mdCurr = makeWireSnap('mech_dock', 1000);
    expect(mdPrev.jumpPads?.length).toBe(2);
    expect(mdPrev.jumpPads![0]!.compression).toBe(0);
    mdCurr.jumpPads![0]!.compression = 0.8;
    mdCurr.props = [
      {
        id: 'test_brl',
        kind: 'barrel',
        x: 500,
        y: 558,
        width: 34,
        height: 46,
        hp: 28,
        maxHp: 28,
        hitFlash: 0,
        facing: 1,
        aimAngle: 0,
        muzzleFlash: 0,
        alive: true,
      },
    ];
    const mdInterp = interpolateSnapshots(mdPrev, mdCurr, 0.5);
    const mdElev = PVP_ARENAS.find((a) => a.id === 'mech_dock')!.platforms.find((p) => p.id === 'pvp_dock_elev_l')!;
    expect(mdInterp.platforms.find((p) => p.id === mdElev.id)!.y).toBeCloseTo(evaluatePlatformPose(mdElev, 500).y, 4);
    expect(mdInterp.jumpPads![0]!.compression).toBeCloseTo(0.4, 4);
    expect(mdInterp.props?.[0]?.id).toBe('test_brl');
  });
});
