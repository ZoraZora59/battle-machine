import { describe, expect, it } from 'vitest';
import {
  DEFAULT_GROUND_Y,
  MemoryStorageAdapter,
  PRESET_BLUEPRINTS,
  PRESET_EMBLEMS,
  PVE_STAGES,
  PVP_ARENAS,
  SAVE_STORAGE_KEY,
  buildSnapshotFromWire,
  cloneBlueprint,
  compareCombatStats,
  computeCombatStats,
  createDefaultSaveData,
  createNeutralInput,
  createStorageManager,
  estimatePrimaryDps,
  extractRoomCode,
  getDamageMitigationFactor,
  getLockedPartsInBlueprint,
  getPartById,
  getPartUnlockHint,
  getPrimaryById,
  getSecondaryById,
  interpolateSnapshots,
  isBlueprintUnlocked,
  lerpAngle,
  normalizeCombatStats,
  sanitizeBlueprint,
  sanitizeInput,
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

function assertPlatformsReachable(platforms: readonly PlatformDef[], groundY: number): void {
  for (const plat of platforms) {
    const gapFromGround = groundY - plat.y;
    if (gapFromGround <= 112) continue;
    const hasLowerStep = platforms.some((lower) => {
      if (lower === plat || lower.y <= plat.y) return false;
      const vGap = lower.y - plat.y;
      if (vGap > 112) return false;
      const horizGap = Math.max(0, plat.x - (lower.x + lower.width), lower.x - (plat.x + plat.width));
      return horizGap <= 160;
    });
    expect(hasLowerStep, `platform at (${plat.x}, ${plat.y}) unreachable with <=112px step`).toBe(true);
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

  it('keeps secret doors >=60px from hazards and all platforms vertically reachable', () => {
    for (const stage of PVE_STAGES) {
      for (const zone of stage.zones) {
        assertPlatformsReachable(zone.platforms, zone.groundY);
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
          }
        }
      }

      expect(stage.bossArena, `${stage.id} bossArena`).toBeDefined();
      assertPlatformsReachable(stage.bossArena!.platforms, DEFAULT_GROUND_Y);
    }

    for (const arena of PVP_ARENAS) {
      assertPlatformsReachable(arena.platforms, arena.groundY);
    }
  });

  it('checks preset blueprint unlock state and combined unlock hints', () => {
    const save = createDefaultSaveData();
    expect(PRESET_BLUEPRINTS.length).toBe(5);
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
});
