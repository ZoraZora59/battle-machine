import { describe, expect, it } from 'vitest';
import {
  CHASSIS_CATALOG,
  HULL_CATALOG,
  PRESET_BLUEPRINTS,
  PRIMARY_CATALOG,
  PVE_STAGES,
  SECONDARY_CATALOG,
  cloneBlueprint,
  computeCombatStats,
  createNeutralInput,
  getDamageMitigationFactor,
  normalizeCombatStats,
  type PrimaryWeaponId,
  type PvePickupKind,
  type VehicleBlueprint,
  type VehicleUpgradeLevels,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import { createRuntimeBoss, stepBoss } from '@engine/enemies';
import { tryJump } from '@engine/physics';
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
  applyChipImmediateEffect,
  applyDamageToBoss,
  applyDamageToEntity,
  getEffectiveAmmoRegenMs,
  softCapOffenseMult,
  stepAmmoRegen,
  stepCryoAndOverdrive,
  stepEntityTimers,
  stepProjectiles,
  tryActivateOverdrive,
  tryFirePrimary,
  tryTriggerSecondary,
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
    const highHpCounts: Record<PvePickupKind, number> = {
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

function averageRanks(values: readonly number[]): number[] {
  const indexed = values.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && Math.abs(indexed[j + 1]!.v - indexed[i]!.v) < 1e-9) {
      j += 1;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k]!.idx] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

function spearmanRho(xs: readonly number[], ys: readonly number[]): number {
  const rx = averageRanks(xs);
  const ry = averageRanks(ys);
  const mx = rx.reduce((s, v) => s + v, 0) / rx.length;
  const my = ry.reduce((s, v) => s + v, 0) / ry.length;
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < rx.length; i++) {
    const a = rx[i]! - mx;
    const b = ry[i]! - my;
    num += a * b;
    dx2 += a * a;
    dy2 += b * b;
  }
  return dx2 > 1e-12 && dy2 > 1e-12 ? num / Math.sqrt(dx2 * dy2) : 0;
}

describe('Battle Machine 1.2 balance audit guardrails', () => {
  it('keeps garage normalizeCombatStats firepower honest across all 7 primary weapons (shotgun Lv.0 >= 30, Spearman rho >= 0.75)', () => {
    for (const lv of [0, 6] as const) {
      const firepowers: number[] = [];
      const compositeDpsList: number[] = [];
      let shotgunFp = 0;

      for (const part of PRIMARY_CATALOG) {
        const bp = makeBp(part.id, {
          hullId: 'hull_dome',
          chassisId: 'chassis_quad_leg',
          secondaryId: 'secondary_flipper',
          pilotId: 'pilot_knox',
          upgrades: { hull: 0, chassis: 0, primary: lv, secondary: 0 },
        });
        const stats = computeCombatStats(bp);
        const norm = normalizeCombatStats(stats);
        const ent = createRuntimeEntity({
          id: `hon_${part.id}_${lv}`,
          team: 'player',
          isPlayer: true,
          blueprint: bp,
          x: 200,
          groundY: 604,
          facing: 1,
          reserveAmmo: 0,
          maxShieldCharges: 3,
        });
        ent.ammo = 0;
        ent.ammoRegenDelayMs = 0;
        ent.ammoRegenTimerMs = 0;
        const pvpRegenMs = getEffectiveAmmoRegenMs(ent, 'pvp');
        const pveRegenMs = getEffectiveAmmoRegenMs(ent, 'pve');
        stepAmmoRegen(ent, pvpRegenMs + 1, 'pvp');
        const refillStep = Math.max(1, ent.ammo);

        const perShot = stats.primaryDamage * stats.burstCount;
        const burstDps = perShot * stats.fireRate;
        const pvpSust = (perShot * refillStep) / (pvpRegenMs / 1000);
        const pveSust = (perShot * refillStep) / (pveRegenMs / 1000);
        const compositeDps = 0.4 * burstDps + 0.35 * pvpSust + 0.25 * pveSust;

        firepowers.push(norm.firepower);
        compositeDpsList.push(compositeDps);
        if (part.id === 'primary_shotgun') {
          shotgunFp = norm.firepower;
        }
      }

      if (lv === 0) {
        expect(shotgunFp, 'primary_shotgun Lv.0 firepower').toBeGreaterThanOrEqual(30);
      }
      const rho = spearmanRho(firepowers, compositeDpsList);
      expect(rho, `Lv.${lv} Spearman rho`).toBeGreaterThanOrEqual(0.75);
    }
  });

  it('enforces PVP slot guardrails for 6 hulls, 6 chassis, and 7 secondaries (turret cap 1, EMP stun <= 550ms, viper PVP jump phase/execute)', () => {
    // Catalog completeness & valid combat stat envelopes for all 6 hulls, 6 chassis, and 7 secondaries.
    expect(HULL_CATALOG).toHaveLength(6);
    expect(CHASSIS_CATALOG).toHaveLength(6);
    expect(SECONDARY_CATALOG).toHaveLength(7);
    for (const hull of HULL_CATALOG) {
      for (const chassis of CHASSIS_CATALOG) {
        const st = computeCombatStats(
          makeBp('primary_howitzer', {
            hullId: hull.id,
            chassisId: chassis.id,
            secondaryId: 'secondary_drill',
            upgrades: { hull: 6, chassis: 6, primary: 0, secondary: 0 },
          }),
        );
        expect(st.jumpPower, `${hull.id}+${chassis.id} jumpPower`).toBeGreaterThanOrEqual(590);
        expect(st.hp).toBeGreaterThan(200);
      }
    }

    // 1. PVP secondary_turret strictly caps at 1 active turret even at Lv.6.
    const engineer = createRuntimeEntity({
      id: 'eng',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', {
        hullId: 'hull_dome',
        chassisId: 'chassis_quad_leg',
        secondaryId: 'secondary_turret',
        upgrades: { hull: 1, chassis: 0, primary: 3, secondary: 6 },
      }),
      x: 240,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const pvpTurretCtx = makeCtx('pvp', [engineer]);
    expect(
      tryTriggerSecondary(pvpTurretCtx.ctx, engineer, {
        ...createNeutralInput(),
        fireSecondary: true,
        aimAngle: 0,
      }),
    ).toBe(true);
    expect(pvpTurretCtx.deployables).toHaveLength(1);
    engineer.meleeCooldownMs = 0;
    engineer.flags.meleeActive = false;
    expect(
      tryTriggerSecondary(pvpTurretCtx.ctx, engineer, {
        ...createNeutralInput(),
        fireSecondary: true,
        aimAngle: 0,
      }),
    ).toBe(true);
    expect(pvpTurretCtx.deployables).toHaveLength(1);

    // 2. PVP secondary_emp Lv.6 stun stays <= 550ms.
    const empUser = createRuntimeEntity({
      id: 'emp_u',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', {
        hullId: 'hull_dome',
        chassisId: 'chassis_quad_leg',
        secondaryId: 'secondary_emp',
        upgrades: { hull: 1, chassis: 0, primary: 3, secondary: 6 },
      }),
      x: 300,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const empVictim = createRuntimeEntity({
      id: 'emp_v',
      team: 'p2',
      isPlayer: false,
      blueprint: makeBp('primary_howitzer', {
        hullId: 'hull_scout',
        chassisId: 'chassis_quad_leg',
        secondaryId: 'secondary_flipper',
      }),
      x: 410,
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const pvpEmpCtx = makeCtx('pvp', [empUser, empVictim]);
    expect(
      tryTriggerSecondary(pvpEmpCtx.ctx, empUser, {
        ...createNeutralInput(),
        fireSecondary: true,
        aimAngle: 0,
      }),
    ).toBe(true);
    expect(empVictim.flags.stunnedTimerMs).toBeGreaterThan(0);
    expect(empVictim.flags.stunnedTimerMs).toBeLessThanOrEqual(550);

    // 3. hull_viper in PVP (no Dash, maxShieldCharges > 0) triggers viper_phase & viper_execute via jump.
    const viper = createRuntimeEntity({
      id: 'vp_pvp',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_howitzer', {
        hullId: 'hull_viper',
        chassisId: 'chassis_quad_leg',
        secondaryId: 'secondary_flipper',
        upgrades: { hull: 6, chassis: 0, primary: 3, secondary: 1 },
      }),
      x: 240,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const target = createRuntimeEntity({
      id: 'vp_tgt',
      team: 'p2',
      isPlayer: false,
      blueprint: makeBp('primary_howitzer', { hullId: 'hull_bastion' }),
      x: 420,
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const pvpViperCtx = makeCtx('pvp', [viper, target]);
    viper.viperFirstStrikeReady = false;
    viper.viperStrikeCooldownMs = 0;
    viper.dodgeCooldownMs = 0;
    viper.flags.invulnTimerMs = 0;

    const baseHit = applyDamageToEntity(pvpViperCtx.ctx, target, 40, viper);
    expect(tryJump(viper, true, false, true, [], pvpViperCtx.events, FIXED_DT_MS / 1000)).toBe(true);
    expect(viper.flags.invulnTimerMs).toBeGreaterThanOrEqual(150);
    expect(viper.viperFirstStrikeReady).toBe(true);
    const execHit = applyDamageToEntity(pvpViperCtx.ctx, target, 40, viper);
    expect(viper.viperFirstStrikeReady).toBe(false);
    expect(execHit.dealt).toBeGreaterThan(baseHit.dealt);
  });

  it('normalizes multi-pellet combo (+1 per 5-pellet shotgun volley) and overdrive charge (<= 25% diff for equal total damage)', () => {
    // 1. Single 5-pellet Lv.0 shotgun volley hits close target and increments combo strictly by 1.
    const shotgunner = createRuntimeEntity({
      id: 'sg1',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_shotgun', { hullId: 'hull_scout', chassisId: 'chassis_twin_tread' }),
      x: 200,
      groundY: 604,
      facing: 1,
      reserveAmmo: 12,
      maxShieldCharges: 0,
    });
    const dummy = createRuntimeEntity({
      id: 'dm1',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', { hullId: 'hull_bastion' }),
      x: 295,
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    dummy.maxHp = 2000;
    dummy.hp = 2000;
    const { ctx, projectiles } = makeCtx('pve', [shotgunner, dummy]);
    expect(
      tryFirePrimary(ctx, shotgunner, {
        ...createNeutralInput(),
        firePrimary: true,
        aimAngle: 0,
      }),
    ).toBe(true);
    expect(projectiles).toHaveLength(5);

    const hpBefore = dummy.hp;
    for (let t = 0; t < 20 && projectiles.length > 0; t++) {
      stepProjectiles(ctx, FIXED_DT_MS / 1000);
    }
    expect(hpBefore - dummy.hp).toBeGreaterThanOrEqual(25);
    expect(shotgunner.comboCount).toBe(1);

    // 2. Equal total damage (5 pellets x 10 raw vs 1 shell x 50 raw) yields Overdrive charge within <= 25%.
    const multiAttacker = createRuntimeEntity({
      id: 'od_m',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_shotgun', { hullId: 'hull_scout' }),
      x: 200,
      groundY: 604,
      facing: 1,
      reserveAmmo: 10,
      maxShieldCharges: 0,
    });
    const singleAttacker = createRuntimeEntity({
      id: 'od_s',
      team: 'player',
      isPlayer: true,
      blueprint: makeBp('primary_railgun', { hullId: 'hull_scout' }),
      x: 200,
      groundY: 604,
      facing: 1,
      reserveAmmo: 10,
      maxShieldCharges: 0,
    });
    const targetM = createRuntimeEntity({
      id: 'tm',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', { hullId: 'hull_scout' }),
      x: 340,
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const targetS = createRuntimeEntity({
      id: 'ts',
      team: 'enemy',
      isPlayer: false,
      blueprint: makeBp('primary_twin_mg', { hullId: 'hull_scout' }),
      x: 340,
      groundY: 604,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    targetM.armor = 0;
    targetS.armor = 0;
    targetM.maxHp = 2000;
    targetM.hp = 2000;
    targetS.maxHp = 2000;
    targetS.hp = 2000;

    const ctxM = makeCtx('pve', [multiAttacker, targetM]);
    const ctxS = makeCtx('pve', [singleAttacker, targetS]);
    multiAttacker.overdriveGauge = 0;
    singleAttacker.overdriveGauge = 0;
    for (let i = 0; i < 5; i++) {
      applyDamageToEntity(ctxM.ctx, targetM, 10, multiAttacker, { volleyId: 999 });
    }
    applyDamageToEntity(ctxS.ctx, targetS, 50, singleAttacker, { volleyId: 1000 });
    expect(multiAttacker.comboCount).toBe(1);
    expect(singleAttacker.comboCount).toBe(1);
    const diffRatio =
      Math.abs(multiAttacker.overdriveGauge - singleAttacker.overdriveGauge) /
      Math.max(1e-6, Math.max(multiAttacker.overdriveGauge, singleAttacker.overdriveGauge));
    expect(diffRatio).toBeLessThanOrEqual(0.25);
  });

  it('keeps chip_twin_salvo and chip_chain_volt fair between single-shot and multi-pellet weapons (<= 1.60x)', () => {
    const measureChip = (weaponId: PrimaryWeaponId, chipIds: string[]): { totalDmg: number; chainDmg: number } => {
      const shooter = createRuntimeEntity({
        id: `sh_${weaponId}`,
        team: 'player',
        isPlayer: true,
        blueprint: makeBp(weaponId, {
          hullId: 'hull_dome',
          chassisId: 'chassis_quad_leg',
          secondaryId: 'secondary_flipper',
          pilotId: 'pilot_knox',
        }),
        x: 200,
        groundY: 604,
        facing: 1,
        reserveAmmo: 999,
        maxShieldCharges: 0,
      });
      shooter.activeSynergies = [];
      for (const cid of chipIds) applyChipImmediateEffect(shooter, cid);

      const dummyA = createRuntimeEntity({
        id: 'da',
        team: 'enemy',
        isPlayer: false,
        blueprint: makeBp('primary_twin_mg', { hullId: 'hull_scout' }),
        x: 340,
        groundY: 604,
        facing: -1,
        reserveAmmo: 0,
        maxShieldCharges: 0,
      });
      dummyA.maxHp = 50000;
      dummyA.hp = 50000;
      dummyA.armor = 10;

      const dummyB = createRuntimeEntity({
        id: 'db',
        team: 'enemy',
        isPlayer: false,
        blueprint: makeBp('primary_twin_mg', { hullId: 'hull_scout' }),
        x: 420,
        groundY: 604,
        facing: -1,
        reserveAmmo: 0,
        maxShieldCharges: 0,
      });
      dummyB.y = 460;
      dummyB.maxHp = 50000;
      dummyB.hp = 50000;
      dummyB.armor = 10;

      const { ctx } = makeCtx('pve', [shooter, dummyA, dummyB], null, 37);
      for (let t = 0; t < 300; t++) {
        shooter.x = 200;
        shooter.vx = 0;
        shooter.vy = 0;
        shooter.reserveAmmo = 999;
        dummyA.x = 340;
        dummyA.vx = 0;
        dummyA.vy = 0;
        dummyB.x = 420;
        dummyB.y = 460;
        dummyB.vx = 0;
        dummyB.vy = 0;

        stepEntityTimers(ctx, shooter, FIXED_DT_MS);
        stepEntityTimers(ctx, dummyA, FIXED_DT_MS);
        stepEntityTimers(ctx, dummyB, FIXED_DT_MS);

        const aimY = dummyA.y + dummyA.height * 0.45;
        tryFirePrimary(ctx, shooter, {
          ...createNeutralInput(),
          aimX: dummyA.x,
          aimY,
          aimAngle: Math.atan2(aimY - (shooter.y + shooter.height * 0.42), dummyA.x - shooter.x),
          firePrimary: true,
        });
        stepProjectiles(ctx, FIXED_DT_MS / 1000);
        if ((t & 63) === 63) ctx.events.drain();
      }
      ctx.events.drain();
      const dmgA = 50000 - dummyA.hp;
      const dmgB = 50000 - dummyB.hp;
      return { totalDmg: dmgA + dmgB, chainDmg: dmgB };
    };

    const singles: PrimaryWeaponId[] = ['primary_railgun', 'primary_howitzer'];
    const multis: PrimaryWeaponId[] = ['primary_shotgun', 'primary_twin_mg'];

    for (const chipId of ['chip_twin_salvo', 'chip_chain_volt'] as const) {
      const calcGainPct = (w: PrimaryWeaponId) => {
        const base = measureChip(w, []);
        const modded = measureChip(w, [chipId]);
        if (chipId === 'chip_chain_volt') {
          expect(modded.chainDmg, `${w} chainDmg`).toBeGreaterThan(0);
        }
        return ((modded.totalDmg - base.totalDmg) / Math.max(1, base.totalDmg)) * 100;
      };
      const singleAvg = (calcGainPct(singles[0]!) + calcGainPct(singles[1]!)) / 2;
      const multiAvg = (calcGainPct(multis[0]!) + calcGainPct(multis[1]!)) / 2;
      const ratio = Math.max(singleAvg, multiAvg) / Math.max(1e-6, Math.min(singleAvg, multiAvg));
      expect(singleAvg, `${chipId} singleAvg`).toBeGreaterThan(15);
      expect(multiAvg, `${chipId} multiAvg`).toBeGreaterThan(15);
      expect(ratio, `${chipId} fairness ratio`).toBeLessThanOrEqual(1.6);
    }
  });

  it('activates distinct Overdrive combat mechanics for all 5 pilots (Knox, Rin, Vance, Maya, Nova)', () => {
    const makePilotEnt = (pilotId: VehicleBlueprint['pilotId'], x = 220) => {
      const ent = createRuntimeEntity({
        id: `p_${pilotId}`,
        team: 'player',
        isPlayer: true,
        blueprint: makeBp('primary_howitzer', {
          hullId: 'hull_dome',
          chassisId: 'chassis_quad_leg',
          secondaryId: 'secondary_flipper',
          pilotId,
        }),
        x,
        groundY: 604,
        facing: 1,
        reserveAmmo: 20,
        maxShieldCharges: 0,
      });
      ent.activeSynergies = [];
      ent.overdriveGauge = 100;
      return ent;
    };

    const makeFoe = (id: string, x = 350) => {
      const foe = createRuntimeEntity({
        id,
        team: 'enemy',
        isPlayer: false,
        blueprint: makeBp('primary_twin_mg', { hullId: 'hull_bastion' }),
        x,
        groundY: 604,
        facing: -1,
        reserveAmmo: 0,
        maxShieldCharges: 0,
      });
      foe.maxHp = 2000;
      foe.hp = 2000;
      return foe;
    };

    const odInput = { ...createNeutralInput(), overdrive: true };

    // 1. Knox (iron_aegis): +damage boost, heavy damage reduction, and periodic proximity shockwave.
    const knox = makePilotEnt('pilot_knox', 220);
    const knoxFoe = makeFoe('kf', 340);
    const kCtx = makeCtx('pve', [knox, knoxFoe]);
    const kBaseDealt = applyDamageToEntity(kCtx.ctx, knoxFoe, 40, knox).dealt;
    const kBaseTaken = applyDamageToEntity(kCtx.ctx, knox, 50, knoxFoe).dealt;
    expect(tryActivateOverdrive(kCtx.ctx, knox, odInput)).toBe(true);
    const kOdDealt = applyDamageToEntity(kCtx.ctx, knoxFoe, 40, knox).dealt;
    const kOdTaken = applyDamageToEntity(kCtx.ctx, knox, 50, knoxFoe).dealt;
    expect(kOdDealt).toBeGreaterThan(kBaseDealt);
    expect(kOdTaken).toBeLessThan(kBaseTaken * 0.5);
    knoxFoe.x = 320;
    const foeHpBeforeWave = knoxFoe.hp;
    for (let i = 0; i < 80; i++) {
      stepCryoAndOverdrive(kCtx.ctx, knox, FIXED_DT_MS);
    }
    expect(knoxFoe.hp).toBeLessThan(foeHpBeforeWave);

    // 2. Rin (phantom_blade): damage reduction, lifesteal on hit, and faster fire rate.
    const rin = makePilotEnt('pilot_rin', 220);
    const rinFoe = makeFoe('rf', 420);
    const rCtx = makeCtx('pve', [rin, rinFoe]);
    const rBaseTaken = applyDamageToEntity(rCtx.ctx, rin, 50, rinFoe).dealt;
    tryFirePrimary(rCtx.ctx, rin, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    const rBaseFireCd = rin.fireCooldownMs;
    rin.fireCooldownMs = 0;
    rin.hp = Math.floor(rin.maxHp * 0.5);
    expect(tryActivateOverdrive(rCtx.ctx, rin, odInput)).toBe(true);
    const rOdTaken = applyDamageToEntity(rCtx.ctx, rin, 50, rinFoe).dealt;
    expect(rOdTaken).toBeLessThan(rBaseTaken * 0.8);
    const rHpBeforeLifesteal = rin.hp;
    applyDamageToEntity(rCtx.ctx, rinFoe, 80, rin);
    expect(rin.hp).toBeGreaterThan(rHpBeforeLifesteal);
    tryFirePrimary(rCtx.ctx, rin, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(rin.fireCooldownMs).toBeLessThan(rBaseFireCd);

    // 3. Vance (cryo_nova): instant HP heal, cryo chill + damage amplification, and faster fire rate.
    const vance = makePilotEnt('pilot_vance', 220);
    const vanceFoe = makeFoe('vf', 360);
    const vCtx = makeCtx('pve', [vance, vanceFoe]);
    tryFirePrimary(vCtx.ctx, vance, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    const vBaseFireCd = vance.fireCooldownMs;
    vance.fireCooldownMs = 0;
    const vBaseDealt = applyDamageToEntity(vCtx.ctx, vanceFoe, 40, vance).dealt;
    vance.hp = Math.floor(vance.maxHp * 0.5);
    const vHpBeforeOd = vance.hp;
    expect(tryActivateOverdrive(vCtx.ctx, vance, odInput)).toBe(true);
    expect(vance.hp).toBeGreaterThan(vHpBeforeOd);
    expect(vanceFoe.cryoSlowTimerMs).toBeGreaterThan(0);
    const vOdDealt = applyDamageToEntity(vCtx.ctx, vanceFoe, 40, vance).dealt;
    expect(vOdDealt).toBeGreaterThan(vBaseDealt);
    tryFirePrimary(vCtx.ctx, vance, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(vance.fireCooldownMs).toBeLessThan(vBaseFireCd);

    // 4. Maya (rapid_barrage): faster fire rate & ammo preservation during overdrive.
    const maya = makePilotEnt('pilot_maya', 220);
    const mCtx = makeCtx('pve', [maya]);
    tryFirePrimary(mCtx.ctx, maya, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    const mBaseFireCd = maya.fireCooldownMs;
    maya.fireCooldownMs = 0;
    expect(tryActivateOverdrive(mCtx.ctx, maya, odInput)).toBe(true);
    const ammoAfterOd = maya.ammo;
    tryFirePrimary(mCtx.ctx, maya, { ...createNeutralInput(), firePrimary: true, aimAngle: 0 });
    expect(maya.fireCooldownMs).toBeLessThan(mBaseFireCd);
    expect(maya.ammo).toBe(ammoAfterOd);

    // 5. Nova (orbital_barrage): spawns periodic orbital beam strikes & grants overdrive damage reduction.
    const nova = makePilotEnt('pilot_nova', 220);
    const novaFoe = makeFoe('nf', 440);
    const nCtx = makeCtx('pve', [nova, novaFoe]);
    const nBaseTaken = applyDamageToEntity(nCtx.ctx, nova, 50, novaFoe).dealt;
    expect(tryActivateOverdrive(nCtx.ctx, nova, odInput)).toBe(true);
    const nOdTaken = applyDamageToEntity(nCtx.ctx, nova, 50, novaFoe).dealt;
    expect(nOdTaken).toBeLessThan(nBaseTaken);
    const nFoeHpBefore = novaFoe.hp;
    for (let i = 0; i < 65; i++) {
      stepCryoAndOverdrive(nCtx.ctx, nova, FIXED_DT_MS);
    }
    expect(novaFoe.hp).toBeLessThan(nFoeHpBefore);
  });
});
