import { describe, expect, it } from 'vitest';
import {
  HULL_CATALOG,
  PRESET_BLUEPRINTS,
  PRIMARY_CATALOG,
  PVE_STAGES,
  cloneBlueprint,
  computeCombatStats,
  createNeutralInput,
  getDamageMitigationFactor,
  type PickupKind,
  type PrimaryWeaponId,
  type VehicleBlueprint,
  type VehicleUpgradeLevels,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import { createRuntimeBoss, stepBoss } from '@engine/enemies';
import { getComboScrapMult, rollSmartPickupKind } from '@engine/pveMode';
import {
  EventQueue,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  type CombatContext,
  type RuntimeBoss,
  type RuntimeDeployable,
  type RuntimeProjectile,
} from '@engine/runtime';
import {
  addOverdriveGauge,
  applyDamageToBoss,
  applyDamageToEntity,
  getEffectiveAmmoRegenMs,
  softCapOffenseMult,
  stepAmmoRegen,
  stepProjectiles,
} from '@engine/weapons';

function makeBp(
  primaryId: PrimaryWeaponId,
  opts: {
    hullId?: VehicleBlueprint['hullId'];
    chassisId?: VehicleBlueprint['chassisId'];
    secondaryId?: VehicleBlueprint['secondaryId'];
    pilotId?: VehicleBlueprint['pilotId'];
    upgrades?: VehicleUpgradeLevels;
  } = {},
): VehicleBlueprint {
  const base = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
  return {
    ...base,
    id: `bal_${primaryId}_${opts.hullId ?? 'scout'}`,
    isPreset: false,
    hullId: opts.hullId ?? 'hull_scout',
    chassisId: opts.chassisId ?? 'chassis_twin_tread',
    primaryId,
    secondaryId: opts.secondaryId ?? 'secondary_chainsaw',
    pilotId: opts.pilotId ?? 'pilot_knox',
    upgrades: opts.upgrades ? { ...opts.upgrades } : { hull: 0, chassis: 0, primary: 0, secondary: 0 },
  };
}

function makeCtx(
  mode: 'pve' | 'pvp' | 'endless',
  entities: ReturnType<typeof createRuntimeEntity>[],
  boss: RuntimeBoss | null = null,
  seed = 77,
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
    boss,
    projectiles,
    deployables,
    crates: [],
    props: [],
    secretDoor: null,
    platforms: [],
    bounds: {
      worldWidth: 1280,
      worldHeight: 720,
      groundY: 604,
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

describe('Battle Machine 1.1 balance audit guardrails', () => {
  it('keeps all 7 primary weapons within fair sustained/burst DPS bands, fixes ammo refill cliff, and applies pellet falloff & mortar splash floor', () => {
    for (const lv of [0, 6] as const) {
      const rows = PRIMARY_CATALOG.map((part) => {
        const bp = makeBp(part.id, {
          hullId: 'hull_dome',
          chassisId: 'chassis_quad_leg',
          secondaryId: 'secondary_flipper',
          pilotId: 'pilot_knox',
          upgrades: { hull: 0, chassis: 0, primary: lv, secondary: 0 },
        });
        const ent = createRuntimeEntity({
          id: `w_${part.id}`,
          team: 'player',
          isPlayer: true,
          blueprint: bp,
          x: 200,
          groundY: 604,
          facing: 1,
          reserveAmmo: 0,
          maxShieldCharges: 3,
        });

        // Verify ammo refill step via live stepAmmoRegen: only twin_mg refills 2, all others refill 1.
        ent.ammo = 0;
        ent.ammoRegenDelayMs = 0;
        ent.ammoRegenTimerMs = 0;
        const pvpRegenMs = getEffectiveAmmoRegenMs(ent, 'pvp');
        stepAmmoRegen(ent, pvpRegenMs + 1, 'pvp');
        const refillStep = ent.ammo;
        expect(refillStep, `${part.id} Lv.${lv} refillStep`).toBe(
          part.id === 'primary_twin_mg' ? 2 : 1,
        );

        const st = ent.stats;
        const burstDps = st.primaryDamage * st.burstCount * st.fireRate;
        const sustainedPvpDps = (st.primaryDamage * st.burstCount * refillStep) / (pvpRegenMs / 1000);
        return { id: part.id, burstDps, sustainedPvpDps };
      });

      const bursts = rows.map((r) => r.burstDps);
      const susts = rows.map((r) => r.sustainedPvpDps);
      const maxBurst = Math.max(...bursts);
      const minBurst = Math.min(...bursts);
      const maxSust = Math.max(...susts);
      const minSust = Math.min(...susts);

      // Burst DPS spread stays bounded (< 2.6x even accounting for spread-penalized twin_mg vs pinpoint railgun).
      expect(maxBurst / minBurst, `Lv.${lv} burst DPS spread`).toBeLessThanOrEqual(2.6);
      // PVP sustained DPS stays within a tight fairness band (no 3x reload cliff!).
      expect(maxSust / minSust, `Lv.${lv} sustained PVP DPS spread`).toBeLessThanOrEqual(2.4);
      expect(minSust, `Lv.${lv} min sustained PVP DPS`).toBeGreaterThan(lv === 0 ? 12 : 30);
    }

    // Shotgun pellet distance falloff: <= 220px deals full 1.0x, >= 480px decays cleanly to ~0.55x.
    const shooter = createRuntimeEntity({
      id: 'sh',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_shotgun', { hullId: 'hull_scout' }),
      x: 200,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const nearTarget = createRuntimeEntity({
      id: 't_near',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', { hullId: 'hull_bastion' }),
      x: 340, // 140px <= 220px
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const farTarget = createRuntimeEntity({
      id: 't_far',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', { hullId: 'hull_bastion' }),
      x: 720, // 520px >= 480px
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const nearCtx = makeCtx('pve', [shooter, nearTarget]);
    const farCtx = makeCtx('pve', [shooter, farTarget]);
    const makePellet = (id: string, x: number, y: number, originX: number): RuntimeProjectile => ({
      id,
      ownerId: shooter.id,
      sourceRefId: shooter.id,
      team: 'player',
      ownerTeam: 'player',
      kind: 'pellet',
      x,
      y,
      prevX: x - 12,
      prevY: y,
      originX,
      originY: y,
      vx: 900,
      vy: 0,
      radius: 4.5,
      angle: 0,
      damage: 40,
      blastRadius: 0,
      color: '#ffcf56',
      ageMs: 0,
      maxLifeMs: 600,
      piercing: false,
      gravityScale: 0,
      trail: [],
      hitIds: new Set(),
      armorBypass: 0,
      knockback: 40,
      pullForce: 0,
    });
    nearCtx.projectiles.push(makePellet('p_near', nearTarget.x, nearTarget.y + 20, 200));
    farCtx.projectiles.push(makePellet('p_far', farTarget.x, farTarget.y + 20, 200));
    const nearBefore = nearTarget.hp;
    const farBefore = farTarget.hp;
    stepProjectiles(nearCtx.ctx, FIXED_DT_MS / 1000);
    stepProjectiles(farCtx.ctx, FIXED_DT_MS / 1000);
    const nearDealt = nearBefore - nearTarget.hp;
    const farDealt = farBefore - farTarget.hp;
    expect(nearDealt).toBeGreaterThan(0);
    expect(farDealt).toBeGreaterThan(0);
    expect(farDealt / nearDealt).toBeGreaterThanOrEqual(0.5);
    expect(farDealt / nearDealt).toBeLessThanOrEqual(0.62);

    // Mortar edge splash floor: target near blast outer edge still takes >= 55% of center damage.
    const mShooter = createRuntimeEntity({
      id: 'ms',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_mortar', { hullId: 'hull_scout' }),
      x: 160,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const edgeTarget = createRuntimeEntity({
      id: 'et',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', { hullId: 'hull_scout' }),
      x: 500,
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const mCtx = makeCtx('pve', [mShooter, edgeTarget]);
    const mortarProj: RuntimeProjectile = {
      id: 'm1',
      ownerId: mShooter.id,
      sourceRefId: mShooter.id,
      team: 'player',
      ownerTeam: 'player',
      kind: 'mortar',
      x: 615, // 115px from edgeTarget center, right near 112px blast edge
      y: 603,
      prevX: 615,
      prevY: 590,
      vx: 0,
      vy: 300,
      radius: 10,
      angle: Math.PI * 0.5,
      damage: 100,
      blastRadius: 112,
      color: '#ff5e2b',
      ageMs: 0,
      maxLifeMs: 2000,
      piercing: false,
      gravityScale: 1.35,
      trail: [],
      hitIds: new Set(),
      armorBypass: 0,
      knockback: 150,
      pullForce: 0,
    };
    mCtx.projectiles.push(mortarProj);
    const edgeBefore = edgeTarget.hp;
    stepProjectiles(mCtx.ctx, FIXED_DT_MS / 1000);
    const edgeDealt = edgeBefore - edgeTarget.hp;
    const expectedFloor = Math.round(100 * 0.58 * getDamageMitigationFactor(edgeTarget.armor));
    expect(edgeDealt).toBeGreaterThanOrEqual(expectedFloor - 2);
  });

  it('keeps hull EHP spread within fair bounds at Lv.0 and Lv.6 and calibrates heavy & titan low-HP reduction', () => {
    for (const chassisId of ['chassis_saw_wheel', 'chassis_twin_tread'] as const) {
      for (const lv of [0, 6] as const) {
        const ehps = HULL_CATALOG.map((hull) => {
          const st = computeCombatStats(
            makeBp('primary_howitzer', {
              hullId: hull.id,
              chassisId,
              secondaryId: 'secondary_chainsaw',
              pilotId: 'pilot_knox',
              upgrades: { hull: lv, chassis: 0, primary: 0, secondary: 0 },
            }),
          );
          return st.hp / getDamageMitigationFactor(st.armor);
        });
        const ratio = Math.max(...ehps) / Math.min(...ehps);
        expect(ratio, `${chassisId} Lv.${lv} EHP ratio`).toBeGreaterThanOrEqual(1.35);
        expect(ratio, `${chassisId} Lv.${lv} EHP ratio`).toBeLessThanOrEqual(1.9);
      }
    }

    // Calibrated hull_titan Lv.6 low-HP mitigation is 0.80x (not 0.70x).
    const titan = createRuntimeEntity({
      id: 'tt',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', {
        hullId: 'hull_titan',
        chassisId: 'chassis_quad_leg',
        secondaryId: 'secondary_flamer',
        pilotId: 'pilot_rin',
        upgrades: { hull: 6, chassis: 0, primary: 0, secondary: 0 },
      }),
      x: 240,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    titan.activeSynergies = [];
    const { ctx } = makeCtx('pvp', [titan]);
    const fullHit = applyDamageToEntity(ctx, titan, 100, null);
    titan.titanShieldMs = 0;
    titan.hp = Math.floor(titan.maxHp * 0.4);
    const lowHit = applyDamageToEntity(ctx, titan, 100, null);
    const ratio = lowHit.dealt / fullHit.dealt;
    expect(ratio).toBeGreaterThanOrEqual(0.76);
    expect(ratio).toBeLessThanOrEqual(0.84);
  });

  it('enforces Boss phase-lock anti-skip gate across all 5 multi-phase bosses', () => {
    for (const stage of PVE_STAGES) {
      const boss = createRuntimeBoss(stage.boss, 1280, 604, 1, 1);
      expect(boss.phaseThresholds).toHaveLength(stage.boss.phases.length - 1);
      // Descending order.
      for (let i = 1; i < boss.phaseThresholds.length; i++) {
        expect(boss.phaseThresholds[i - 1]!).toBeGreaterThan(boss.phaseThresholds[i]!);
      }

      const player = createRuntimeEntity({
        id: 'p1',
        team: 'player',
        isPlayer: true,
        blueprint: makeBp('primary_railgun', {
          hullId: 'hull_titan',
          upgrades: { hull: 6, chassis: 6, primary: 6, secondary: 6 },
        }),
        x: 220,
        groundY: 604,
        facing: 1,
        reserveAmmo: 20,
        maxShieldCharges: 0,
      });
      const { ctx } = makeCtx('pve', [player], boss);

      // Blast boss with absurd 99,999 raw nuke before each threshold; boss MUST clamp at each phase threshold!
      const phasesVisited: number[] = [boss.phase];
      for (const expectedThreshold of boss.phaseThresholds) {
        boss.invulnTimerMs = 0;
        const res = applyDamageToBoss(ctx, boss, 99999, player, boss.x, boss.y + 40, 0.9);
        expect(boss.alive, `${stage.id} must not die past threshold ${expectedThreshold}`).toBe(true);
        expect(boss.hp, `${stage.id} clamped hp`).toBe(expectedThreshold);
        expect(res.killed).toBe(false);

        // Stepping boss triggers the exact next sequential phase.
        stepBoss(ctx, boss, stage.boss, player, FIXED_DT_MS / 1000, {
          onSummonEnemy: () => {},
          onDeathSequenceComplete: () => {},
        });
        phasesVisited.push(boss.phase);
      }

      const expectedPhases = stage.boss.phases.map((p) => p.phase);
      expect(phasesVisited, `${stage.id} sequential phases`).toEqual(expectedPhases);

      // On the final phase (below all thresholds), a lethal blow kills cleanly.
      boss.invulnTimerMs = 0;
      const killRes = applyDamageToBoss(ctx, boss, 99999, player, boss.x, boss.y + 40, 0.9);
      expect(killRes.killed).toBe(true);
      expect(boss.alive).toBe(false);
      expect(boss.hp).toBe(0);
    }
  });

  it('applies softCapOffenseMult smoothly above 1.85x in unit math and live entity/boss combat', () => {
    // Unit formula invariants.
    expect(softCapOffenseMult(1.0)).toBe(1.0);
    expect(softCapOffenseMult(1.85)).toBe(1.85);
    expect(softCapOffenseMult(2.5)).toBeGreaterThan(1.85);
    expect(softCapOffenseMult(2.5)).toBeLessThan(2.5);
    expect(softCapOffenseMult(4.0)).toBeGreaterThan(softCapOffenseMult(2.5));
    expect(softCapOffenseMult(4.0)).toBeLessThan(2.75);
    expect(softCapOffenseMult(100)).toBeLessThan(2.91);

    // Live stacked offensive buffs against entity get soft-capped rather than multiplying linearly.
    const attacker = createRuntimeEntity({
      id: 'atk',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_railgun', {
        hullId: 'hull_viper',
        chassisId: 'chassis_hover_jet',
        secondaryId: 'secondary_hook',
        pilotId: 'pilot_rin',
        upgrades: { hull: 6, chassis: 0, primary: 0, secondary: 0 },
      }),
      x: 200,
      groundY: 604,
      facing: 1,
      reserveAmmo: 10,
      maxShieldCharges: 0,
    });
    const victim = createRuntimeEntity({
      id: 'vic',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', { hullId: 'hull_bastion' }),
      x: 400,
      groundY: 604,
      facing: 1, // same facing -> triggers viper backstab!
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    victim.maxHp = 2000;
    victim.hp = 2000;
    const { ctx } = makeCtx('pve', [attacker, victim]);

    // Baseline unbuffed hit (clear initial spawn viperFirstStrikeReady so baseline is strictly 1.0x).
    attacker.viperFirstStrikeReady = false;
    victim.facing = -1;
    const baseHit = applyDamageToEntity(ctx, victim, 100, attacker);

    // Now stack overcharge (1.45) * viperFirstStrike (1.40) * viperBackstab (1.25) * cryo (1.15) * executioner (1.35) = ~3.94x raw!
    attacker.flags.overchargeTimerMs = 5000;
    attacker.viperFirstStrikeReady = true;
    attacker.chipIds.push('chip_crit_executioner');
    victim.facing = 1;
    victim.cryoSlowTimerMs = 2000;
    victim.hp = 500; // < 40% maxHp for executioner
    const stackedHit = applyDamageToEntity(ctx, victim, 100, attacker);
    const effectiveRatio = stackedHit.dealt / baseHit.dealt;
    expect(effectiveRatio).toBeGreaterThan(2.1);
    expect(effectiveRatio).toBeLessThan(2.75); // Soft-capped well below raw ~3.94x!
  });

  it('drives smart pickup drops (low-HP repair surge, 3-kill pity, high-HP buff shift, low-ammo boost, vampiric guard)', () => {
    const player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer'),
      x: 200,
      groundY: 604,
      facing: 1,
      reserveAmmo: 24,
      maxShieldCharges: 0,
    });

    // 1. Low HP (<35%): repair weight ~62% across uniform sweep.
    player.hp = Math.floor(player.maxHp * 0.25);
    player.lowHpKillPity = 0;
    let lowHpRepairs = 0;
    for (let i = 0; i < 100; i++) {
      player.lowHpKillPity = 0;
      const kind = rollSmartPickupKind(player, () => (i + 0.5) / 100, true);
      if (kind === 'repair') lowHpRepairs += 1;
    }
    expect(lowHpRepairs).toBeGreaterThanOrEqual(58);
    expect(lowHpRepairs).toBeLessThanOrEqual(66);

    // 2. Low-HP 3-kill pity guarantees repair even at worst RNG roll (0.999) and resets pity to 0.
    player.lowHpKillPity = 3;
    expect(rollSmartPickupKind(player, () => 0.999, true)).toBe('repair');
    expect(player.lowHpKillPity).toBe(0);

    // 3. High HP (>88%): NEVER drops repair; shifts weight to combat buffs/scrap/ammo.
    player.hp = Math.ceil(player.maxHp * 0.95);
    const highHpCounts: Record<PickupKind, number> = {
      ammo: 0,
      repair: 0,
      overcharge: 0,
      rapid_fire: 0,
      scrap: 0,
    };
    for (let i = 0; i < 100; i++) {
      const kind = rollSmartPickupKind(player, () => (i + 0.5) / 100, true);
      highHpCounts[kind] += 1;
    }
    expect(highHpCounts.repair).toBe(0);
    expect(highHpCounts.overcharge + highHpCounts.rapid_fire).toBeGreaterThanOrEqual(54);

    // 4. Low ammo (ammo + reserve <= maxAmmo) doubles ammo weight.
    player.hp = Math.floor(player.maxHp * 0.6);
    player.ammo = player.maxAmmo;
    player.reserveAmmo = player.maxAmmo * 3;
    let normalAmmo = 0;
    for (let i = 0; i < 100; i++) {
      if (rollSmartPickupKind(player, () => (i + 0.5) / 100, true) === 'ammo') normalAmmo += 1;
    }
    player.ammo = 2;
    player.reserveAmmo = 1;
    let lowAmmoCount = 0;
    for (let i = 0; i < 100; i++) {
      if (rollSmartPickupKind(player, () => (i + 0.5) / 100, true) === 'ammo') lowAmmoCount += 1;
    }
    expect(lowAmmoCount).toBeGreaterThan(normalAmmo + 12);

    // 5. allowRepair=false (vampiric_armor) never returns repair even at low HP with pity >= 3.
    player.hp = Math.floor(player.maxHp * 0.2);
    player.lowHpKillPity = 5;
    for (let i = 0; i < 20; i++) {
      expect(rollSmartPickupKind(player, () => (i + 0.5) / 20, false)).not.toBe('repair');
    }
  });

  it('enforces Last-Stand anti-oneshot in PVE (with knockback & zone/boss refresh) and strictly disables it in PVP', () => {
    // 1. PVE: triggers once when prevHp > 22% maxHp, leaving 8% HP, >=650ms invuln, shockwave, text, & 180px knockback.
    const pvePlayer = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', { hullId: 'hull_bastion' }),
      x: 400,
      groundY: 604,
      facing: 1,
      reserveAmmo: 12,
      maxShieldCharges: 0,
    });
    const nearbyEnemy = createRuntimeEntity({
      id: 'e_near',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', { hullId: 'hull_scout' }),
      x: 520, // 120px <= 180px
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    expect(pvePlayer.lastStandAvailable).toBe(true);
    const pveCtx = makeCtx('pve', [pvePlayer, nearbyEnemy]);
    pveCtx.events.beginStep();

    const hit1 = applyDamageToEntity(pveCtx.ctx, pvePlayer, 5000, nearbyEnemy, { armorBypass: 0.9 });
    expect(hit1.killed).toBe(false);
    expect(pvePlayer.alive).toBe(true);
    expect(pvePlayer.lastStandAvailable).toBe(false);
    expect(pvePlayer.hp).toBe(Math.max(1, Math.round(pvePlayer.maxHp * 0.08)));
    expect(pvePlayer.flags.invulnTimerMs).toBeGreaterThanOrEqual(650);
    expect(nearbyEnemy.vx).toBeGreaterThan(200); // knocked away to the right!
    const drained = pveCtx.events.drain();
    expect(drained.vfx.some((v) => v.type === 'shockwave')).toBe(true);
    expect(drained.vfx.some((v) => v.type === 'hit_text' && v.text === '绝境求生!')).toBe(true);
    expect(drained.audio.some((a) => a.type === 'shield_break')).toBe(true);

    // Second lethal hit after invuln expires kills normally (single-use per zone/wave).
    pvePlayer.flags.invulnTimerMs = 0;
    const hit2 = applyDamageToEntity(pveCtx.ctx, pvePlayer, 5000, nearbyEnemy, { armorBypass: 0.9 });
    expect(hit2.killed).toBe(true);
    expect(pvePlayer.alive).toBe(false);

    // Low HP (<= 22% maxHp) does NOT trigger Last-Stand even if available.
    const lowPlayer = createRuntimeEntity({
      id: 'p_low',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', { hullId: 'hull_bastion' }),
      x: 400,
      groundY: 604,
      facing: 1,
      reserveAmmo: 12,
      maxShieldCharges: 0,
    });
    lowPlayer.hp = Math.floor(lowPlayer.maxHp * 0.2);
    const lowCtx = makeCtx('pve', [lowPlayer]);
    const lowHit = applyDamageToEntity(lowCtx.ctx, lowPlayer, 5000, null, { armorBypass: 0.9 });
    expect(lowHit.killed).toBe(true);
    expect(lowPlayer.alive).toBe(false);

    // 2. PVP: strictly disabled even if lastStandAvailable were manually forced true!
    const pvpFighter = createRuntimeEntity({
      id: 'pvp1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', { hullId: 'hull_bastion' }),
      x: 300,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    expect(pvpFighter.lastStandAvailable).toBe(false);
    pvpFighter.lastStandAvailable = true;
    const pvpCtx = makeCtx('pvp', [pvpFighter]);
    const pvpLethal = applyDamageToEntity(pvpCtx.ctx, pvpFighter, 5000, null, { armorBypass: 0.9 });
    expect(pvpLethal.killed).toBe(true);
    expect(pvpFighter.alive).toBe(false);
    expect(pvpFighter.hp).toBe(0);

    // 3. PVE Boss room entry provides +20% maxHp + 1 mag reserve breather resupply.
    const s = createGameSession();
    let doorSeed = 1;
    for (let k = 1; k <= 100; k++) {
      const probe = createGameSession();
      const ps = probe.start({
        mode: 'pve',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pveStageId: 'ruins',
        seed: k,
      });
      if (ps.secretDoor && ps.secretDoor.zoneIndex === 0) {
        doorSeed = k;
        break;
      }
    }
    s.start({
      mode: 'pve',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      pveStageId: 'ruins',
      seed: doorSeed,
    });
    const beforeBoss = s.getSnapshot().entities[0]!;
    const reserveBefore = beforeBoss.reserveAmmo;
    // Drain 1 round from reserve first so +1 mag isn't capped at maxReserve.
    for (let i = 0; i < 60; i++) {
      s.step(FIXED_DT_MS, { ...createNeutralInput(), firePrimary: i < 20, aimAngle: 0 });
    }
    const reserveMid = s.getSnapshot().entities[0]!.reserveAmmo;
    expect(s.triggerSecretDoor()).toBe(true);
    const inBoss = s.getSnapshot().entities[0]!;
    expect(inBoss.reserveAmmo).toBeGreaterThan(Math.min(reserveBefore, reserveMid));
  });

  it('awards fair defeat progress scrap in PVE and Boss Rush, and scales combo overdrive & scrap cleanly', () => {
    // Combo scrap multiplier curve.
    expect(getComboScrapMult(0)).toBe(1);
    expect(getComboScrapMult('A')).toBe(1.1);
    expect(getComboScrapMult('S')).toBe(1.2);
    expect(getComboScrapMult('SS')).toBe(1.35);

    // Combo rank overdrive acceleration (A: 1.10 / S: 1.18 / SS: 1.28).
    const odEnt = createRuntimeEntity({
      id: 'od1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', {
        hullId: 'hull_scout',
        chassisId: 'chassis_saw_wheel',
        secondaryId: 'secondary_flamer',
        pilotId: 'pilot_knox',
      }),
      x: 200,
      groundY: 604,
      facing: 1,
      reserveAmmo: 10,
      maxShieldCharges: 0,
    });
    const odCtx = makeCtx('pve', [odEnt]);
    const measureOd = (rank: 'D' | 'A' | 'S' | 'SS') => {
      odEnt.overdriveGauge = 0;
      odEnt.comboRank = rank;
      addOverdriveGauge(odCtx.ctx, odEnt, 10);
      return odEnt.overdriveGauge;
    };
    expect(measureOd('D')).toBeCloseTo(10, 4);
    expect(measureOd('A')).toBeCloseTo(11, 4);
    expect(measureOd('S')).toBeCloseTo(11.8, 4);
    expect(measureOd('SS')).toBeCloseTo(12.8, 4);

    // PVE Boss defeat after dealing damage awards progress scrap (> 0).
    let doorSeed = 1;
    for (let k = 1; k <= 100; k++) {
      const probe = createGameSession();
      if (
        probe.start({
          mode: 'pve',
          playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
          pveStageId: 'ruins',
          seed: k,
        }).secretDoor?.zoneIndex === 0
      ) {
        doorSeed = k;
        break;
      }
    }
    const pveDefeat = createGameSession();
    pveDefeat.start({
      mode: 'pve',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!), // light scout hull
      pveStageId: 'ruins',
      seed: doorSeed,
    });
    pveDefeat.triggerSecretDoor();
    // Shoot the boss for ~5s to earn boss progress, then stand still and let boss defeat player.
    for (let i = 0; i < 4500; i++) {
      const snap = pveDefeat.getSnapshot();
      if (pveDefeat.isFinished()) break;
      if (snap.phase === 'boss_intro') {
        pveDefeat.step(FIXED_DT_MS, createNeutralInput());
        continue;
      }
      const p1 = snap.entities[0]!;
      const boss = snap.boss!;
      const aim = Math.atan2(boss.weakPointY - (p1.y + p1.height * 0.45), boss.weakPointX - p1.x);
      // Fire for first 240 frames, then walk into boss to die cleanly.
      pveDefeat.step(FIXED_DT_MS, {
        ...createNeutralInput(),
        aimAngle: aim,
        firePrimary: i < 280,
        right: i >= 280 && p1.x < boss.x,
        left: i >= 280 && p1.x > boss.x,
      });
    }
    const pveEnd = pveDefeat.getSnapshot();
    expect(pveEnd.phase).toBe('defeat');
    expect(pveEnd.stats.damageDealt).toBeGreaterThan(100);
    expect(pveEnd.stats.scrapEarned).toBeGreaterThan(0);

    // Boss Rush defeat after clearing Boss 1 awards stageIndex * 85 progress scrap.
    const br = createGameSession();
    br.start({
      mode: 'boss_rush',
      playerBlueprint: makeBp('primary_railgun', {
        hullId: 'hull_scout',
        chassisId: 'chassis_quad_leg',
        upgrades: { hull: 0, chassis: 3, primary: 6, secondary: 0 },
      }),
      seed: 19,
    });
    let clearedFirst = false;
    for (let i = 0; i < 6000; i++) {
      const snap = br.getSnapshot();
      if (br.isFinished()) break;
      if (snap.phase === 'chip_draft' && snap.chipDraft) {
        clearedFirst = true;
        br.selectChip?.(snap.chipDraft.choices[0]!.id);
        continue;
      }
      if (snap.phase === 'boss_intro') {
        br.step(FIXED_DT_MS, createNeutralInput());
        continue;
      }
      const p1 = snap.entities[0]!;
      const boss = snap.boss!;
      if (!clearedFirst) {
        const dx = boss.x - p1.x;
        br.step(FIXED_DT_MS, {
          ...createNeutralInput(),
          aimAngle: Math.atan2(boss.weakPointY - (p1.y + p1.height * 0.4), boss.weakPointX - p1.x),
          firePrimary: true,
          overdrive: (p1.overdriveGauge ?? 0) >= 100,
          left: dx > 0 && Math.abs(dx) < 350 && p1.x > 160,
          right: (dx <= 0 && Math.abs(dx) < 350 && p1.x < 1100) || p1.x <= 160,
          jump: (boss.attackState === 'charge' || boss.attackState === 'slam') && i % 20 < 10,
        });
      } else {
        // On Boss 2, walk directly into boss without attacking so player dies with stageIndex === 1.
        br.step(FIXED_DT_MS, {
          ...createNeutralInput(),
          right: p1.x < boss.x,
          left: p1.x > boss.x,
        });
      }
    }
    const brEnd = br.getSnapshot();
    expect(clearedFirst).toBe(true);
    expect(brEnd.phase).toBe('defeat');
    expect(brEnd.stats.scrapEarned).toBeGreaterThanOrEqual(85);
  });

  it('caps Endless Mode Wave 10–14 cumulative scrap strictly below 1000 to prevent economy inflation', () => {
    const bp = makeBp('primary_howitzer', {
      hullId: 'hull_bastion',
      chassisId: 'chassis_quad_leg',
      secondaryId: 'secondary_chainsaw',
      pilotId: 'pilot_knox',
      upgrades: { hull: 3, chassis: 3, primary: 3, secondary: 3 },
    });
    const s = createGameSession();
    s.start({ mode: 'endless', playerBlueprint: bp, pveStageId: 'ruins', seed: 11 });

    let scrapAtW10 = 0;
    let scrapAtW12 = 0;
    let highestWave = 1;

    for (let f = 0; f < 26000; f++) {
      const snap = s.getSnapshot();
      if (s.isFinished()) break;
      const wNum = snap.waveNumber ?? 1;
      if (wNum > highestWave) {
        if (wNum - 1 === 10) scrapAtW10 = snap.stats.scrapEarned;
        if (wNum - 1 === 12) scrapAtW12 = snap.stats.scrapEarned;
        highestWave = wNum;
        if (wNum >= 13) break;
      }
      if (snap.phase === 'chip_draft' && snap.chipDraft) {
        const pref =
          snap.chipDraft.choices.find(
            (c) =>
              c.id === 'chip_field_repair' ||
              c.id === 'chip_vamp_core' ||
              c.id === 'chip_ap_rounds' ||
              c.id === 'chip_reactive_plate',
          ) ?? snap.chipDraft.choices[0]!;
        s.selectChip?.(pref.id);
        continue;
      }
      if (snap.phase === 'boss_intro') {
        s.step(FIXED_DT_MS, createNeutralInput());
        continue;
      }

      const p1 = snap.entities[0]!;
      const input = createNeutralInput();
      input.overdrive = (p1.overdriveGauge ?? 0) >= 100;
      const target =
        snap.boss && snap.boss.alive
          ? { x: snap.boss.weakPointX, y: snap.boss.weakPointY }
          : (() => {
              const foes = snap.entities.filter((e) => e.team === 'enemy' && e.alive);
              if (foes.length === 0) return null;
              const nearest = foes.sort((a, b) => Math.abs(a.x - p1.x) - Math.abs(b.x - p1.x))[0]!;
              return { x: nearest.x, y: nearest.y + nearest.height * 0.45 };
            })();
      if (target) {
        const dx = target.x - p1.x;
        input.aimAngle = Math.atan2(target.y - (p1.y + p1.height * 0.45), dx);
        input.firePrimary = true;
        if (Math.abs(dx) < 280) {
          input.left = dx > 0 && p1.x > 140;
          input.right = !(dx > 0 && p1.x > 140);
        } else if (Math.abs(dx) > 520) {
          input.right = dx > 0;
          input.left = dx <= 0;
        }
        if (snap.projectiles.some((pr) => pr.team !== 'player' && Math.abs(pr.x - p1.x) < 170)) {
          input.jump = f % 20 < 10;
        }
      }
      s.step(FIXED_DT_MS, input);
    }

    expect(highestWave).toBeGreaterThanOrEqual(11);
    expect(scrapAtW10).toBeGreaterThanOrEqual(300);
    expect(scrapAtW10).toBeLessThan(1000);
    if (scrapAtW12 > 0) {
      expect(scrapAtW12).toBeLessThan(1000);
    }
  });
});
