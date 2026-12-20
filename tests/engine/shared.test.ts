import { describe, expect, it } from 'vitest';
import {
  MemoryStorageAdapter,
  PRESET_BLUEPRINTS,
  PRESET_EMBLEMS,
  cloneBlueprint,
  compareCombatStats,
  computeCombatStats,
  createStorageManager,
  estimatePrimaryDps,
  getDamageMitigationFactor,
  normalizeCombatStats,
} from '@shared/index';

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
});
