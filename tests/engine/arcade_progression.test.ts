import { describe, expect, it } from 'vitest';
import {
  ACHIEVEMENTS,
  ACTIVE_CONTRACT_SLOTS,
  CONTRACT_TEMPLATES,
  DAILY_MUTATORS,
  MemoryStorageAdapter,
  PILOT_RANK_TIERS,
  PRESET_BLUEPRINTS,
  PVE_STAGES,
  PVP_RULES,
  SAVE_STORAGE_KEY,
  SAVE_VERSION,
  TACTICAL_CHIPS,
  cloneBlueprint,
  createNeutralInput,
  createStorageManager,
  getDailyChallengeSpec,
  getPilotLevelInfo,
  getXpForNextLevel,
  type PvpArenaId,
  type VehicleBlueprint,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';

function makeStrongPveBuild(overrides?: Partial<VehicleBlueprint>): VehicleBlueprint {
  return {
    ...cloneBlueprint(PRESET_BLUEPRINTS[3]!),
    id: 'test_strong_pve',
    isPreset: false,
    hullId: 'hull_titan',
    chassisId: 'chassis_quad_leg',
    primaryId: 'primary_railgun',
    secondaryId: 'secondary_chainsaw',
    pilotId: 'pilot_knox',
    upgrades: { hull: 6, chassis: 3, primary: 6, secondary: 3 },
    ...overrides,
  };
}

describe('Arcade modes: Endless, Boss Rush, Tutorial, Test Range', () => {
  it('runs EndlessModeState across waves 1..5 with chip drafts, elite affixes, boss wave 5, and daily mutators', () => {
    const bp = makeStrongPveBuild();

    // 1. Determinism & daily mutators: elite_surge + low_gravity + glass_cannon.
    const sA = createGameSession();
    const sB = createGameSession();
    const snapA = sA.start({
      mode: 'endless',
      playerBlueprint: bp,
      pveStageId: 'glacier',
      dailyMutators: ['elite_surge', 'low_gravity', 'glass_cannon'],
      seed: 20260704,
    });
    const snapB = sB.start({
      mode: 'endless',
      playerBlueprint: bp,
      pveStageId: 'glacier',
      dailyMutators: ['elite_surge', 'low_gravity', 'glass_cannon'],
      seed: 20260704,
    });

    expect(snapA.mode).toBe('endless');
    expect(snapA.waveNumber).toBe(1);
    expect(snapA.dailyMutators).toEqual(['elite_surge', 'low_gravity', 'glass_cannon']);
    expect(snapA.entities.map((e) => ({ id: e.id, x: e.x, eliteKind: e.eliteKind }))).toEqual(
      snapB.entities.map((e) => ({ id: e.id, x: e.x, eliteKind: e.eliteKind })),
    );

    // elite_surge guarantees every enemy has an elite affix.
    const enemiesA = snapA.entities.filter((e) => e.team === 'enemy');
    expect(enemiesA.length).toBeGreaterThan(0);
    for (const enemy of enemiesA) {
      expect(['armored', 'berserk', 'volatile']).toContain(enemy.eliteKind);
    }

    // glass_cannon cuts player maxHp by 25% compared to normal endless.
    const sNormal = createGameSession();
    const snapNormal = sNormal.start({
      mode: 'endless',
      playerBlueprint: bp,
      pveStageId: 'glacier',
      seed: 20260704,
    });
    expect(snapA.entities[0]!.maxHp).toBe(Math.round(snapNormal.entities[0]!.maxHp * 0.75));

    // low_gravity lifts player noticeably higher on identical jump input.
    let minLowGravY = snapA.entities[0]!.y;
    let minNormGravY = snapNormal.entities[0]!.y;
    for (let i = 0; i < 45; i++) {
      const inp = { ...createNeutralInput(), jump: i < 20 };
      minLowGravY = Math.min(minLowGravY, sA.step(FIXED_DT_MS, inp).entities[0]!.y);
      minNormGravY = Math.min(minNormGravY, sNormal.step(FIXED_DT_MS, inp).entities[0]!.y);
    }
    expect(minLowGravY).toBeLessThan(minNormGravY - 40);

    // 2. Progress through waves 1 -> 2 -> 3 -> 4 -> 5 (Boss wave!), verifying chip_draft after each clear.
    const run = createGameSession();
    run.start({
      mode: 'endless',
      playerBlueprint: bp,
      pveStageId: 'ruins',
      seed: 42,
    });

    const wavesSeen = new Set<number>([1]);
    let draftsCompleted = 0;
    let sawWave5Boss = false;

    for (let i = 0; i < 9000; i++) {
      const snap = run.getSnapshot();
      if (run.isFinished()) break;
      if (snap.waveNumber) wavesSeen.add(snap.waveNumber);

      if (snap.waveNumber === 5 && snap.boss) {
        sawWave5Boss = true;
        expect(snap.isBossZone).toBe(true);
        expect(snap.boss.id).toBe('iron_jaw');
        break;
      }

      if (snap.phase === 'chip_draft' && snap.chipDraft) {
        expect(snap.chipDraft.choices).toHaveLength(3);
        if (draftsCompleted === 0) {
          expect(run.rerollChipDraft?.()).toBe(true);
          expect(run.getSnapshot().chipDraft!.rerollsLeft).toBe(0);
        }
        const pick = run.getSnapshot().chipDraft!.choices[0]!;
        expect(run.selectChip?.(pick.id)).toBe(true);
        draftsCompleted += 1;
        continue;
      }

      const p1 = snap.entities[0]!;
      const foes = snap.entities.filter((e) => e.team === 'enemy' && e.alive);
      const input = createNeutralInput();
      if ((p1.overdriveGauge ?? 0) >= 100) input.overdrive = true;
      if (foes.length > 0) {
        const t = foes.sort((a, b) => Math.abs(a.x - p1.x) - Math.abs(b.x - p1.x))[0]!;
        const dx = t.x - p1.x;
        input.aimAngle = Math.atan2(t.y + t.height * 0.45 - (p1.y + p1.height * 0.45), dx);
        input.firePrimary = true;
        if (Math.abs(dx) < 220) {
          input.left = dx > 0;
          input.right = dx <= 0;
        } else if (Math.abs(dx) > 540) {
          input.right = dx > 0;
          input.left = dx <= 0;
        }
      }
      run.step(FIXED_DT_MS, input);
    }

    expect(draftsCompleted).toBe(4);
    expect(Array.from(wavesSeen).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(sawWave5Boss).toBe(true);
    expect(run.getSnapshot().activeChips?.length ?? 0).toBeGreaterThanOrEqual(1);
    expect(run.getSnapshot().stats.chipsPicked).toBe(4);
  });

  it('runs BossRushModeState through all 5 bosses sequentially with intermission chip drafts, healing, and final grade', () => {
    const bp = makeStrongPveBuild({
      pilotId: 'pilot_knox',
      primaryId: 'primary_railgun',
      hullId: 'hull_titan',
      chassisId: 'chassis_quad_leg',
      upgrades: { hull: 6, chassis: 3, primary: 6, secondary: 3 },
    });
    const s = createGameSession();
    const start = s.start({
      mode: 'boss_rush',
      playerBlueprint: bp,
      seed: 77,
    });
    expect(start.mode).toBe('boss_rush');
    expect(start.phase).toBe('boss_intro');
    expect(start.bossRushIndex).toBe(1);
    expect(start.bossRushTotal).toBe(5);
    expect(start.boss?.id).toBe('iron_jaw');

    const bossesEncountered: string[] = ['iron_jaw'];
    const indicesSeen = new Set<number>([1]);
    let draftsPicked = 0;

    for (let i = 0; i < 22000; i++) {
      const snap = s.getSnapshot();
      if (s.isFinished()) break;

      if (snap.bossRushIndex) indicesSeen.add(snap.bossRushIndex);
      if (snap.boss && bossesEncountered[bossesEncountered.length - 1] !== snap.boss.id) {
        bossesEncountered.push(snap.boss.id);
      }

      if (snap.phase === 'chip_draft' && snap.chipDraft) {
        const p1 = snap.entities[0]!;
        // Intermission refills ammo and reserve to full.
        expect(p1.ammo).toBe(p1.maxAmmo);
        expect(p1.reserveAmmo).toBeGreaterThan(0);
        // Prefer survival/damage chips when available.
        const preferred =
          snap.chipDraft.choices.find(
            (c) =>
              c.id === 'chip_ap_rounds' ||
              c.id === 'chip_field_repair' ||
              c.id === 'chip_reactive_plate' ||
              c.id === 'chip_quick_loader',
          ) ?? snap.chipDraft.choices[0]!;
        expect(s.selectChip?.(preferred.id)).toBe(true);
        draftsPicked += 1;
        continue;
      }

      if (snap.phase === 'boss_intro') {
        s.step(FIXED_DT_MS, createNeutralInput());
        continue;
      }

      const p1 = snap.entities[0]!;
      const boss = snap.boss;
      const input = createNeutralInput();
      if ((p1.overdriveGauge ?? 0) >= 100) input.overdrive = true;

      if (boss && boss.alive) {
        const dx = boss.x - p1.x;
        input.aimAngle = Math.atan2(boss.weakPointY - (p1.y + p1.height * 0.4), boss.weakPointX - p1.x);
        input.firePrimary = true;
        if (Math.abs(dx) < 340) {
          input.left = dx > 0;
          input.right = dx <= 0;
        } else if (p1.x < 180) {
          input.right = true;
        } else if (p1.x > 1060) {
          input.left = true;
        }
        if (boss.attackState === 'charge' || boss.attackState === 'slam' || snap.projectiles.some((pr) => pr.team !== 'player' && Math.abs(pr.x - p1.x) < 170)) {
          input.jump = i % 22 < 10;
        }
      }
      s.step(FIXED_DT_MS, input);
    }

    const endSnap = s.getSnapshot();
    expect(bossesEncountered).toEqual([
      'iron_jaw',
      'furnace_arbiter',
      'dome_overlord',
      'frost_colossus',
      'omega_titan',
    ]);
    expect(Array.from(indicesSeen).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(draftsPicked).toBe(4);
    expect(endSnap.phase).toBe('victory');
    expect(endSnap.winner).toBe('player');
    expect(endSnap.stats.bossDefeated).toBe(true);
    expect(['S', 'A', 'B', 'C']).toContain(endSnap.stats.grade);
    expect(endSnap.stats.scrapEarned).toBeGreaterThanOrEqual(1000);
  });

  it('completes all 5 event-driven steps of TutorialModeState and awards victory + 200 scrap', () => {
    const s = createGameSession();
    const start = s.start({
      mode: 'tutorial',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      seed: 42,
    });
    expect(start.mode).toBe('tutorial');
    expect(start.tutorialStep?.stepIndex).toBe(0);
    expect(start.tutorialStep?.totalSteps).toBe(5);
    expect(start.tutorialStep?.id).toBe('move_jump');

    const visitedStepIds: string[] = ['move_jump'];

    for (let i = 0; i < 2000; i++) {
      const snap = s.getSnapshot();
      if (s.isFinished()) break;
      const step = snap.tutorialStep!;
      if (visitedStepIds[visitedStepIds.length - 1] !== step.id) {
        visitedStepIds.push(step.id);
      }

      const p1 = snap.entities[0]!;
      const input = createNeutralInput();

      if (step.id === 'move_jump') {
        input.right = true;
        input.jump = i === 10;
      } else if (step.id === 'barrel_boom') {
        const barrel = (snap.props ?? []).find((pr) => pr.kind === 'barrel' && pr.alive);
        if (barrel) {
          input.aimAngle = Math.atan2(
            barrel.y + barrel.height * 0.5 - (p1.y + p1.height * 0.45),
            barrel.x + barrel.width * 0.5 - p1.x,
          );
          input.firePrimary = true;
        }
      } else if (step.id === 'melee_hit') {
        const dummy = snap.entities.find((e) => !e.isPlayer && e.alive);
        if (dummy) {
          const dx = dummy.x - p1.x;
          const dummyBelow = dummy.y > p1.y + 30;
          input.right = dx > 55;
          input.left = dx < -55;
          input.down = dummyBelow;
          input.jump = dummyBelow && p1.flags.grounded && i % 6 === 0;
          input.aimAngle = dx >= 0 ? 0 : Math.PI;
          input.fireSecondary = !dummyBelow && Math.abs(dx) <= 85;
        }
      } else if (step.id === 'dash_dodge') {
        input.right = true;
        input.dash = i % 2 === 0;
      } else if (step.id === 'overdrive_finish') {
        const dummy = snap.entities.find((e) => !e.isPlayer && e.alive);
        input.overdrive = !p1.flags.overdriving;
        if (dummy) {
          input.aimAngle = Math.atan2(
            dummy.y + dummy.height * 0.45 - (p1.y + p1.height * 0.45),
            dummy.x - p1.x,
          );
          input.firePrimary = Boolean(p1.flags.overdriving);
        }
      }

      s.step(FIXED_DT_MS, input);
    }

    const finalSnap = s.getSnapshot();
    expect(visitedStepIds).toEqual([
      'move_jump',
      'barrel_boom',
      'melee_hit',
      'dash_dodge',
      'overdrive_finish',
    ]);
    expect(finalSnap.phase).toBe('victory');
    expect(finalSnap.winner).toBe('player');
    expect(finalSnap.stats.scrapEarned).toBe(200);
    expect(finalSnap.tutorialStep?.completed).toBe(true);
  });

  it('keeps player invincible & ammo-stocked in TestRangeModeState, tracks DPS, and handles triggerTestRangeAction', () => {
    const s = createGameSession();
    const start = s.start({
      mode: 'test_range',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!), // railgun
      seed: 77,
    });
    expect(start.mode).toBe('test_range');
    expect(s.isFinished()).toBe(false);
    expect(start.testRangeMetrics?.activeDummyCount).toBe(2);

    const p1Start = start.entities[0]!;
    const initialMaxHp = p1Start.maxHp;

    // Shoot heavy dummy at x=700 to accumulate damage & DPS while verifying reserveAmmo stays stocked.
    for (let i = 0; i < 120; i++) {
      const snap = s.getSnapshot();
      const p1 = snap.entities[0]!;
      const dummy = snap.entities.find((e) => !e.isPlayer && e.alive)!;
      const aim = Math.atan2(dummy.y + dummy.height * 0.5 - (p1.y + p1.height * 0.45), dummy.x - p1.x);
      s.step(FIXED_DT_MS, { ...createNeutralInput(), aimAngle: aim, firePrimary: true });
    }

    const midSnap = s.getSnapshot();
    expect(s.isFinished()).toBe(false);
    expect(midSnap.entities[0]!.hp).toBe(initialMaxHp);
    expect(midSnap.entities[0]!.reserveAmmo).toBe(midSnap.entities[0]!.maxAmmo * 8);
    expect(midSnap.testRangeMetrics!.totalDamage).toBeGreaterThan(0);
    expect(midSnap.testRangeMetrics!.currentDps).toBeGreaterThan(0);
    expect(midSnap.testRangeMetrics!.peakDps).toBeGreaterThanOrEqual(midSnap.testRangeMetrics!.currentDps);
    expect(midSnap.testRangeMetrics!.shotsFired).toBeGreaterThan(0);
    expect(midSnap.testRangeMetrics!.hitsLanded).toBeGreaterThan(0);
    expect(midSnap.testRangeMetrics!.accuracyPct).toBeGreaterThan(0);

    // triggerTestRangeAction('fill_overdrive') sets overdriveGauge to 100.
    s.triggerTestRangeAction?.('fill_overdrive');
    expect(s.getSnapshot().entities[0]!.overdriveGauge).toBe(100);

    // Ensure barrels exist, destroy one, and verify spawn_barrels restores both cleanly while player stays at full HP.
    s.triggerTestRangeAction?.('spawn_barrels');
    const barrel = s.getSnapshot().props!.find((p) => p.kind === 'barrel' && p.alive)!;
    expect(barrel).toBeDefined();
    for (let i = 0; i < 40; i++) {
      const snap = s.getSnapshot();
      if (!snap.props!.find((p) => p.id === barrel.id)?.alive) break;
      const p1 = snap.entities[0]!;
      const aim = Math.atan2(
        barrel.y + barrel.height * 0.5 - (p1.y + p1.height * 0.45),
        barrel.x + barrel.width * 0.5 - p1.x,
      );
      s.step(FIXED_DT_MS, { ...createNeutralInput(), aimAngle: aim, firePrimary: true });
    }
    expect(s.getSnapshot().props!.find((p) => p.id === barrel.id)?.alive).toBe(false);
    expect(s.getSnapshot().entities[0]!.hp).toBe(initialMaxHp);
    s.triggerTestRangeAction?.('spawn_barrels');
    expect(s.getSnapshot().props!.filter((p) => p.kind === 'barrel' && p.alive)).toHaveLength(2);

    // reset_dummies resets metrics & restores full-HP dummies.
    s.triggerTestRangeAction?.('reset_dummies');
    const afterReset = s.getSnapshot();
    expect(afterReset.testRangeMetrics!.totalDamage).toBe(0);
    expect(afterReset.testRangeMetrics!.peakDps).toBe(0);
    expect(afterReset.testRangeMetrics!.shotsFired).toBe(0);
    expect(afterReset.entities.filter((e) => !e.isPlayer && e.alive).every((d) => d.hp === d.maxHp)).toBe(true);
  });
});

describe('Daily challenge, save v1->v2 migration, achievements, contracts & pilot ranks', () => {
  it('provides 6 DAILY_MUTATORS, 18 TACTICAL_CHIPS, and deterministic getDailyChallengeSpec(dateStr)', () => {
    expect(DAILY_MUTATORS).toHaveLength(6);
    expect(TACTICAL_CHIPS).toHaveLength(18);

    const validMutatorIds = new Set(DAILY_MUTATORS.map((m) => m.id));
    const validStageIds = new Set(PVE_STAGES.map((s) => s.id));

    const spec1 = getDailyChallengeSpec('2026-07-04');
    const spec1Repeat = getDailyChallengeSpec('2026-07-04');
    const spec2 = getDailyChallengeSpec('2026-07-05');

    expect(spec1).toEqual(spec1Repeat);
    expect(spec1.dateKey).toBe('2026-07-04');
    expect(spec1.mutators).toHaveLength(2);
    expect(spec1.mutators[0]).not.toBe(spec1.mutators[1]);
    expect(validMutatorIds.has(spec1.mutators[0])).toBe(true);
    expect(validMutatorIds.has(spec1.mutators[1])).toBe(true);
    expect(validStageIds.has(spec1.arenaTheme)).toBe(true);
    expect(spec1.rewardScrap).toBeGreaterThanOrEqual(360);
    expect(spec1.seed).not.toBe(spec2.seed);
  });

  it('migrates v1 save data losslessly to SAVE_VERSION = 2 and manages 24 achievements, 15 contracts & pilot rank tiers', () => {
    expect(SAVE_VERSION).toBe(2);
    expect(ACHIEVEMENTS).toHaveLength(24);
    expect(CONTRACT_TEMPLATES).toHaveLength(15);
    expect(PILOT_RANK_TIERS).toHaveLength(7);

    // 1. v1 -> v2 lossless migration.
    const adapter = new MemoryStorageAdapter();
    const legacyV1Save = {
      version: 1,
      scrap: 777,
      unlockedPartIds: ['hull_bastion', 'hull_spike', 'primary_railgun'],
      partUpgrades: { primary_howitzer: 4 },
      blueprints: [
        {
          id: 'custom_legacy',
          name: '老兵战车',
          hullId: 'hull_spike',
          chassisId: 'chassis_twin_tread',
          primaryId: 'primary_railgun',
          secondaryId: 'secondary_chainsaw',
          paintId: 'paint_gunmetal',
          pilotId: 'pilot_knox',
          emblem: PRESET_BLUEPRINTS[0]!.emblem,
          isPreset: false,
        },
      ],
      activeBlueprintId: 'custom_legacy',
      p2BlueprintId: 'preset_sand_viper',
      emblems: [],
      activeEmblemId: 'emblem_iron_gear',
      clearedStageIds: ['ruins', 'foundry'],
      stageBestTimes: { ruins: 48.5 },
      pvpRecord: { wins: 3, losses: 1, draws: 0, winStreak: 2, bestStreak: 2 },
      sandboxAllUnlocked: false,
      muted: true,
      bgmVolume: 0.4,
      sfxVolume: 0.7,
      aiDifficulty: 'hard',
      lastUpdatedAt: 1700000000000,
    };
    adapter.setItem(SAVE_STORAGE_KEY, JSON.stringify(legacyV1Save));

    const storage = createStorageManager(adapter);
    const migrated = storage.load();
    expect(migrated.version).toBe(2);
    expect(migrated.scrap).toBe(777);
    expect(migrated.partUpgrades.primary_howitzer).toBe(4);
    expect(migrated.clearedStageIds).toEqual(['ruins', 'foundry']);
    expect(migrated.stageBestTimes.ruins).toBe(48.5);
    expect(migrated.pvpRecord.wins).toBe(3);
    expect(migrated.muted).toBe(true);
    expect(migrated.aiDifficulty).toBe('hard');
    expect(storage.getBlueprint('custom_legacy')?.name).toBe('老兵战车');
    // All 7 preset blueprints restored alongside the custom legacy blueprint.
    expect(migrated.blueprints.length).toBe(PRESET_BLUEPRINTS.length + 1);
    expect(migrated.tutorialCompleted).toBe(false);
    expect(migrated.pilotXp).toBe(0);
    expect(migrated.pilotLevel).toBe(1);
    expect(migrated.activeContracts).toHaveLength(ACTIVE_CONTRACT_SLOTS);
    expect(migrated.preferences).toEqual({
      screenShake: true,
      reducedFlash: false,
      showDpsMeter: true,
    });

    // 2. Complete tutorial -> unlocks ach_tutorial, shows pending rewards, claim awards scrap & XP.
    storage.completeTutorial();
    expect(storage.load().tutorialCompleted).toBe(true);
    expect(storage.load().unlockedAchievementIds).toContain('ach_tutorial');
    expect(storage.getHasPendingRewards()).toBe(true);
    expect(storage.getPendingRewardCount()).toBeGreaterThanOrEqual(1);

    const scrapBeforeClaim = storage.load().scrap;
    const claimAch = storage.claimAchievement('ach_tutorial');
    expect(claimAch.ok).toBe(true);
    expect(claimAch.rewardScrap).toBe(100);
    expect(claimAch.rewardXp).toBe(100);
    expect(claimAch.save.scrap).toBe(scrapBeforeClaim + 100);
    expect(claimAch.save.pilotXp).toBe(100);
    // Double-claiming same achievement fails cleanly.
    expect(storage.claimAchievement('ach_tutorial').ok).toBe(false);

    // 3. applyMatchProgression tracks career stats, XP/level, achievements, and auto-completes active contracts.
    const progRes = storage.applyMatchProgression({
      mode: 'pve',
      won: true,
      durationSec: 65,
      stageId: 'glacier',
      enemiesDestroyed: 40,
      damageDealt: 6000,
      cratesBroken: 10,
      usedSecretDoor: true,
      bossDefeated: true,
      bossKills: 2,
      maxCombo: 18,
      scrapEarned: 420,
      overdrivesUsed: 4,
      perfectParries: 4,
      flippedOpponents: 5,
      elitesKilled: 6,
      chipsPicked: 3,
      waveReached: 6,
      dailyDateKey: '2026-07-04',
    });
    expect(progRes.xpGained).toBeGreaterThan(0);
    expect(progRes.newLevel).toBeGreaterThan(progRes.previousLevel);
    expect(progRes.leveledUp).toBe(true);
    expect(progRes.save.careerStats.totalKills).toBe(40);
    expect(progRes.save.careerStats.maxComboEver).toBe(18);
    expect(progRes.newlyUnlockedAchievementIds).toContain('ach_combo_s');

    // Claim any completed contract and verify replacement keeps 3 active contracts.
    const completedContract = storage.load().activeContracts.find((c) => c.completed && !c.claimed);
    expect(completedContract).toBeDefined();
    const scrapBeforeContract = storage.load().scrap;
    const claimCon = storage.claimContract(completedContract!.id);
    expect(claimCon.ok).toBe(true);
    expect(claimCon.rewardScrap).toBe(completedContract!.rewardScrap);
    expect(claimCon.save.scrap).toBe(scrapBeforeContract + completedContract!.rewardScrap);
    expect(claimCon.save.completedContractCount).toBe(1);
    expect(claimCon.replacement).toBeDefined();
    expect(claimCon.save.activeContracts).toHaveLength(ACTIVE_CONTRACT_SLOTS);
    expect(claimCon.save.activeContracts.some((c) => c.id === claimCon.replacement!.id)).toBe(true);

    // 4. Endless / BossRush / Daily / Preferences persistence.
    storage.recordEndlessRun(12, 18500, 320);
    storage.recordBossRushClear(145.4, 'S+', 650);
    storage.recordDailyCompletion('2026-07-04', 24000, 420);
    storage.setPreferences({ screenShake: false, reducedFlash: true });
    const afterRecords = storage.load();
    expect(afterRecords.endlessBestWave).toBe(12);
    expect(afterRecords.endlessBestScore).toBe(18500);
    expect(afterRecords.bossRushBestTime).toBe(145.4);
    expect(afterRecords.bossRushBestGrade).toBe('S+');
    expect(afterRecords.dailyCompletedDates).toContain('2026-07-04');
    expect(afterRecords.dailyBestScores['2026-07-04']).toBe(24000);
    expect(afterRecords.preferences).toEqual({
      screenShake: false,
      reducedFlash: true,
      showDpsMeter: true,
    });
    expect(afterRecords.unlockedAchievementIds).toContain('ach_endless_10');
    expect(afterRecords.unlockedAchievementIds).toContain('ach_boss_rush');

    // 5. Pilot XP curve monotonically crosses all 7 rank tiers up to Lv.30+.
    let cumulativeXp = 0;
    const seenTiers = new Set<number>([getPilotLevelInfo(0).rank.tier]);
    for (let lv = 1; lv <= 31; lv++) {
      cumulativeXp += getXpForNextLevel(lv);
      const info = getPilotLevelInfo(cumulativeXp);
      expect(info.level).toBe(lv + 1);
      seenTiers.add(info.rank.tier);
    }
    expect(seenTiers.size).toBe(7);
    expect(getPilotLevelInfo(cumulativeXp).rank.tier).toBe(7);
    expect(getPilotLevelInfo(cumulativeXp).rank.title).toBe('泰坦传奇');
  });
});

describe('PVP strict fair invariants on frost_rig & sky_deck', () => {
  const newArenas: readonly PvpArenaId[] = ['frost_rig', 'sky_deck'];

  for (const arenaId of newArenas) {
    it(`enforces zero items, zero reserve, 3 non-regen shields, and disabled dash/overdrive on ${arenaId}`, () => {
      const s = createGameSession();
      const start = s.start({
        mode: 'pvp',
        pvpArenaId: arenaId,
        pvpOpponentType: 'local2p',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[5]!), // preset_frost_breaker
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[6]!), // preset_sky_hunter
        skipCountdown: true,
        seed: 2026,
      });

      expect(start.mode).toBe('pvp');
      expect(start.arenaId).toBe(arenaId);
      expect(start.rules.allowPickups).toBe(false);
      expect(start.rules.allowCrates).toBe(false);
      expect(start.rules.hasReserveAmmo).toBe(false);
      expect(start.rules.hasShield).toBe(true);
      expect(start.rules.shieldCharges).toBe(PVP_RULES.shieldCharges);
      expect(start.pickups).toHaveLength(0);
      expect(start.crates).toHaveLength(0);
      expect(start.secretDoor).toBeNull();

      for (const ent of start.entities) {
        expect(ent.reserveAmmo).toBe(0);
        expect(ent.shieldCharges).toBe(3);
        expect(ent.maxShieldCharges).toBe(3);
        expect(ent.overdriveGauge ?? 0).toBe(0);
      }

      // Attempt to fire, dash, and overdrive repeatedly — dash & overdrive must stay strictly disabled in PVP!
      for (let i = 0; i < 90; i++) {
        const snap = s.step(
          FIXED_DT_MS,
          { ...createNeutralInput(), right: true, firePrimary: true, dash: i % 10 === 0, overdrive: true, aimAngle: 0 },
          { ...createNeutralInput(), left: true, firePrimary: true, dash: i % 10 === 0, overdrive: true, aimAngle: Math.PI },
        );
        expect(snap.pickups).toHaveLength(0);
        expect(snap.crates).toHaveLength(0);
        for (const ent of snap.entities) {
          expect(ent.reserveAmmo).toBe(0);
          expect(ent.overdriveGauge ?? 0).toBe(0);
          expect(ent.overdriveActiveMs ?? 0).toBe(0);
          expect(ent.flags.overdriving ?? false).toBe(false);
          expect(ent.dashTimerMs ?? 0).toBe(0);
          expect(ent.flags.dashing).toBe(false);
        }
      }

      // Arena-specific feature verification.
      const finalSnap = s.getSnapshot();
      if (arenaId === 'frost_rig') {
        expect(finalSnap.platforms.some((p) => p.kind === 'ice_deck')).toBe(true);
        expect(finalSnap.hazards.some((h) => h.kind === 'cryo_vent')).toBe(true);
      } else {
        expect(finalSnap.hazards.some((h) => h.kind === 'updraft_vent')).toBe(true);
        expect(finalSnap.hazards.some((h) => h.kind === 'electric_floor')).toBe(true);
      }
    });
  }
});
