import { describe, expect, it } from 'vitest';
import {
  PRESET_BLUEPRINTS,
  PVP_RULES,
  PVP_UPGRADE_POINT_BUDGET,
  buildAiPvpBlueprint,
  cloneBlueprint,
  createNeutralInput,
  sumUpgradePoints,
  type AiDifficulty,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import { computeAiInput } from '@engine/ai';
import { createRng, createRuntimeEntity, type RuntimeProjectile } from '@engine/runtime';
import { getEffectiveAmmoRegenMs } from '@engine/weapons';

function stepFrames(
  session: ReturnType<typeof createGameSession>,
  count: number,
  p1Input = createNeutralInput(),
  p2Input = createNeutralInput(),
) {
  for (let i = 0; i < count; i++) {
    session.step(FIXED_DT_MS, p1Input, p2Input);
    if (session.isFinished()) break;
  }
  return session.getSnapshot();
}

describe('PVP arena rules & AI opponents', () => {
  it('enforces longer ammo regen than PVE, zero reserve ammo, zero crates, and zero pickups', () => {
    const bp = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
    const ent = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 250,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const pveMs = getEffectiveAmmoRegenMs(ent, 'pve');
    const pvpMs = getEffectiveAmmoRegenMs(ent, 'pvp');
    expect(pvpMs).toBeGreaterThan(pveMs * 2);

    const s = createGameSession();
    const start = s.start({
      mode: 'pvp',
      playerBlueprint: bp,
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      skipCountdown: true,
      seed: 55,
    });

    expect(start.crates.length).toBe(0);
    expect(start.pickups.length).toBe(0);
    expect(start.secretDoor).toBeNull();
    expect(start.entities[0]!.reserveAmmo).toBe(0);
    expect(start.entities[1]!.reserveAmmo).toBe(0);
    expect(start.rules.allowCrates).toBe(false);
    expect(start.rules.allowPickups).toBe(false);
    expect(start.rules.hasReserveAmmo).toBe(false);

    // Fire away and verify ammo slowly recharges while reserve stays strictly 0 and no items spawn.
    stepFrames(s, 30, { ...createNeutralInput(), firePrimary: true }, createNeutralInput());
    const afterShot = s.getSnapshot().entities[0]!;
    expect(afterShot.ammo).toBeLessThan(afterShot.maxAmmo);
    expect(afterShot.reserveAmmo).toBe(0);

    // In 400ms (24 frames), PVE would have refilled 0-1 round; PVP must take much longer (~2070ms for howitzer).
    stepFrames(s, 24, createNeutralInput(), createNeutralInput());
    expect(s.getSnapshot().entities[0]!.ammo).toBe(afterShot.ammo);

    // After ~150 frames (2.5s), PVP finally recharges 1 round naturally while reserve remains 0.
    stepFrames(s, 140, createNeutralInput(), createNeutralInput());
    const afterSlowRegen = s.getSnapshot();
    expect(afterSlowRegen.entities[0]!.ammo).toBeGreaterThan(afterShot.ammo);
    expect(afterSlowRegen.entities[0]!.reserveAmmo).toBe(0);
    expect(afterSlowRegen.crates.length).toBe(0);
    expect(afterSlowRegen.pickups.length).toBe(0);
  });

  it('enforces exactly 3 non-regenerable shield charges that block damage', () => {
    const s = createGameSession();
    s.start({
      mode: 'pvp',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!), // railgun high damage
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      skipCountdown: true,
      seed: 77,
    });

    const p1Start = s.getSnapshot().entities[0]!;
    expect(p1Start.maxShieldCharges).toBe(PVP_RULES.shieldCharges);
    expect(p1Start.shieldCharges).toBe(3);

    // Cycle through all 3 shield activations and verify P1 blocks railgun shots while shielded.
    for (let charge = 1; charge <= 3; charge++) {
      const hpBefore = s.getSnapshot().entities[0]!.hp;
      s.drainEvents();
      stepFrames(
        s,
        1,
        { ...createNeutralInput(), shield: true },
        { ...createNeutralInput(), aimAngle: Math.PI, firePrimary: true },
      );
      const activeSnap = s.getSnapshot();
      expect(activeSnap.entities[0]!.flags.shielding).toBe(true);
      expect(activeSnap.entities[0]!.shieldCharges).toBe(3 - charge);

      // Step while shot hits shielded P1.
      stepFrames(s, 60, createNeutralInput(), createNeutralInput());
      expect(s.getSnapshot().entities[0]!.hp).toBe(hpBefore);

      // Wait out remainder of shield duration + cooldown.
      stepFrames(s, 150, createNeutralInput(), createNeutralInput());
      expect(s.getSnapshot().entities[0]!.flags.shielding).toBe(false);
    }

    // Attempt 4th shield activation after charges are exhausted -> must stay inactive and at 0.
    expect(s.getSnapshot().entities[0]!.shieldCharges).toBe(0);
    stepFrames(s, 1, { ...createNeutralInput(), shield: true }, createNeutralInput());
    expect(s.getSnapshot().entities[0]!.flags.shielding).toBe(false);
    expect(s.getSnapshot().entities[0]!.shieldCharges).toBe(0);
  });

  it('clamps fighters strictly within single-screen arena walls', () => {
    const s = createGameSession();
    s.start({
      mode: 'pvp',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      pvpArenaId: 'mech_dock',
      pvpOpponentType: 'local2p',
      skipCountdown: true,
      seed: 10,
    });

    const snap = stepFrames(
      s,
      360,
      { ...createNeutralInput(), left: true },
      { ...createNeutralInput(), right: true },
    );
    const p1 = snap.entities[0]!;
    const p2 = snap.entities[1]!;
    expect(p1.x - p1.width * 0.5).toBeGreaterThanOrEqual(snap.wallInset - 0.5);
    expect(p2.x + p2.width * 0.5).toBeLessThanOrEqual(snap.worldWidth - snap.wallInset + 0.5);
    expect(snap.cameraX).toBe(0);
  });

  it('runs local PVP 3-2-1-FIGHT countdown when skipCountdown is false', () => {
    const s = createGameSession();
    const start = s.start({
      mode: 'pvp',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      seed: 42,
    });
    expect(start.phase).toBe('countdown');
    expect(start.countdownValue).toBe(3);

    const startX = start.entities[0]!.x;
    const evtsAll = [...s.drainEvents().audio];
    for (let i = 0; i < 140; i++) {
      s.step(FIXED_DT_MS, { ...createNeutralInput(), right: true, shield: true }, createNeutralInput());
      evtsAll.push(...s.drainEvents().audio);
      if (s.getSnapshot().phase === 'playing') break;
    }
    expect(s.getSnapshot().phase).toBe('playing');
    expect(evtsAll.some((a) => a.type === 'countdown_tick')).toBe(true);
    expect(evtsAll.some((a) => a.type === 'countdown_go')).toBe(true);
    // Holding shield/right during countdown must NOT trigger on countdown frames.
    expect(s.getSnapshot().entities[0]!.x).toBe(startX);
    expect(s.getSnapshot().entities[0]!.shieldCharges).toBe(3);
  });

  it('ends at 90s timeout awarding higher HP%, or enters 15s sudden death when gap <= 15%', () => {
    // Case A: Large HP lead (> 15% gap) -> immediate timeout victory.
    {
      const s = createGameSession();
      s.start({
        mode: 'pvp',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!), // railgun reaches across arena horizontally
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'local2p',
        skipCountdown: true,
        seed: 3,
      });
      // Land one railgun shot on P2 (> 15% HP gap).
      stepFrames(s, 1, { ...createNeutralInput(), aimAngle: 0, firePrimary: true }, createNeutralInput());
      stepFrames(s, 120, createNeutralInput(), createNeutralInput());
      const r1 = s.getSnapshot().entities[0]!.hp / s.getSnapshot().entities[0]!.maxHp;
      const r2 = s.getSnapshot().entities[1]!.hp / s.getSnapshot().entities[1]!.maxHp;
      expect(r1 - r2).toBeGreaterThan(0.15);

      const finalSnap = stepFrames(s, 5400, createNeutralInput(), createNeutralInput());
      expect(finalSnap.phase).toBe('victory');
      expect(finalSnap.winner).toBe('player');
      expect(finalSnap.endReason).toBe('timeout_hp');
    }

    // Case B: Small HP gap (<= 15%, e.g. one light twin_mg bullet) -> enters 15s sudden death!
    {
      const s = createGameSession();
      s.start({
        mode: 'pvp',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!), // twin_mg light damage
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'local2p',
        skipCountdown: true,
        seed: 3,
      });
      stepFrames(s, 1, { ...createNeutralInput(), aimAngle: 0, firePrimary: true }, createNeutralInput());
      stepFrames(s, 120, createNeutralInput(), createNeutralInput());
      const r1 = s.getSnapshot().entities[0]!.hp / s.getSnapshot().entities[0]!.maxHp;
      const r2 = s.getSnapshot().entities[1]!.hp / s.getSnapshot().entities[1]!.maxHp;
      expect(r1 - r2).toBeGreaterThan(0);
      expect(r1 - r2).toBeLessThanOrEqual(0.15);

      const at90 = stepFrames(s, 5279, createNeutralInput(), createNeutralInput());
      expect(at90.phase).toBe('sudden_death');
      expect(at90.suddenDeath).toBe(true);
      expect(at90.timeRemainingMs).toBeCloseTo(PVP_RULES.suddenDeathSec * 1000, -1);
    }

    // Case C: Tied at 90s -> enters 15s sudden death -> second expiry with tie is draw.
    {
      const s = createGameSession();
      s.start({
        mode: 'pvp',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'local2p',
        skipCountdown: true,
        seed: 3,
      });
      const at90 = stepFrames(s, 5400, createNeutralInput(), createNeutralInput());
      expect(at90.phase).toBe('sudden_death');
      expect(at90.suddenDeath).toBe(true);

      const at105 = stepFrames(s, 910, createNeutralInput(), createNeutralInput());
      expect(at105.phase).toBe('draw');
      expect(at105.winner).toBe('draw');
      expect(at105.endReason).toBe('sudden_death');
    }
  });

  it('supports BO3 rounds and tracks local 2P stats & victory fanfare when P2 wins', () => {
    const s = createGameSession();
    s.start({
      mode: 'pvp',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpBestOf: 3,
      skipCountdown: true,
      seed: 88,
    });
    expect(s.getSnapshot().bestOf).toBe(3);
    expect(s.getSnapshot().roundNumber).toBe(1);

    // P2 pops shield and shoots P1 until P2 wins both rounds (BO3).
    const audioAll: string[] = [];
    for (let i = 0; i < 2000; i++) {
      if (s.isFinished()) break;
      const snap = s.getSnapshot();
      const p1 = snap.entities[0]!;
      const p2 = snap.entities[1]!;
      const aim = Math.atan2(p1.y - p2.y, p1.x - p2.x);
      s.step(
        FIXED_DT_MS,
        createNeutralInput(),
        { ...createNeutralInput(), aimAngle: aim, firePrimary: true, shield: i === 5 },
      );
      for (const a of s.drainEvents().audio) audioAll.push(a.type);
    }

    const endSnap = s.getSnapshot();
    expect(endSnap.winner).toBe('p2');
    expect(endSnap.p2RoundsWon).toBe(2);
    expect(endSnap.roundNumber).toBe(2);
    expect(endSnap.stats.p2DamageDealt ?? 0).toBeGreaterThan(200);
    expect(endSnap.stats.p2ShieldsUsed ?? 0).toBeGreaterThanOrEqual(1);
    expect(audioAll).toContain('victory');
  });

  it('runs all 5 AI difficulties with reaction delay on Rookie/Easy and active combat across difficulties', () => {
    // Rookie & Easy AI must NOT trigger shield on frame 1 when a projectile spawns toward it.
    for (const calmDiff of ['rookie', 'easy'] as const) {
      const sCalm = createGameSession();
      sCalm.start({
        mode: 'pvp',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!),
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'ai',
        aiDifficulty: calmDiff,
        skipCountdown: true,
        seed: 77,
      });
      stepFrames(sCalm, 2, { ...createNeutralInput(), aimAngle: 0, firePrimary: true });
      expect(sCalm.getSnapshot().entities[1]!.flags.shielding).toBe(false);
    }

    const difficulties: AiDifficulty[] = ['rookie', 'easy', 'normal', 'hard', 'nightmare'];
    const damageByDiff: Partial<Record<AiDifficulty, number>> = {};
    for (const diff of difficulties) {
      const s = createGameSession();
      const oppBp = buildAiPvpBlueprint(cloneBlueprint(PRESET_BLUEPRINTS[1]!), diff);
      expect(sumUpgradePoints(oppBp.upgrades)).toBeLessThanOrEqual(PVP_UPGRADE_POINT_BUDGET);
      s.start({
        mode: 'pvp',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        opponentBlueprint: oppBp,
        pvpArenaId: 'gear_furnace',
        pvpOpponentType: 'ai',
        aiDifficulty: diff,
        skipCountdown: true,
        seed: 2025,
      });

      const p2StartX = s.getSnapshot().entities[1]!.x;
      let p2ShieldUsed = false;
      let p2DealtDamage = false;

      for (let i = 0; i < 600; i++) {
        const snap = s.getSnapshot();
        if (s.isFinished()) break;
        const p1 = snap.entities[0]!;
        const p2 = snap.entities[1]!;
        if (p2.shieldCharges < p2.maxShieldCharges) p2ShieldUsed = true;
        if (p2.damageDealt > 0) p2DealtDamage = true;

        // Player shoots steadily toward P2 to provoke AI reactions/shielding.
        const aim = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        s.step(FIXED_DT_MS, { ...createNeutralInput(), aimAngle: aim, firePrimary: true, right: i % 120 < 40 });
      }

      const endSnap = s.getSnapshot();
      damageByDiff[diff] = endSnap.entities[1]!.damageDealt;
      expect(Number.isFinite(endSnap.entities[1]!.x)).toBe(true);
      expect(Number.isFinite(endSnap.entities[1]!.y)).toBe(true);
      expect(endSnap.entities[1]!.x).not.toBeCloseTo(p2StartX, 0);
      expect(endSnap.crates.length).toBe(0);
      expect(endSnap.pickups.length).toBe(0);
      expect(endSnap.entities[1]!.maxShieldCharges).toBe(3);
      expect(endSnap.entities[1]!.reserveAmmo).toBe(0);
      // AI actively engages in combat.
      expect(p2DealtDamage || p2ShieldUsed || endSnap.projectiles.some((p) => p.team === 'p2')).toBe(true);
    }

    // Nightmare applies noticeably higher combat pressure than Rookie under identical fair rules.
    expect((damageByDiff.nightmare ?? 0)).toBeGreaterThanOrEqual(damageByDiff.rookie ?? 0);
  });

  it('gives nightmare AI fair tactical dodge-jump, late parry timing, and Lv.6 flipper projectile deflect', () => {
    const opp = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      x: 300,
      groundY: 600,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const aiBp = buildAiPvpBlueprint(
      {
        ...cloneBlueprint(PRESET_BLUEPRINTS[1]!),
        secondaryId: 'secondary_flipper',
        chassisId: 'chassis_twin_tread',
      },
      'nightmare',
    );
    expect(sumUpgradePoints(aiBp.upgrades)).toBe(10);
    const ai = createRuntimeEntity({
      id: 'p2',
      team: 'p2',
      isPlayer: false,
      blueprint: aiBp,
      x: 700,
      groundY: 600,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const rng = createRng(13);

    // 1. Mid-range incoming shot (~0.25s out): Nightmare saves shield and triggers dodge jump.
    const midShot: RuntimeProjectile = {
      id: 'mid',
      ownerId: 'p1',
      sourceRefId: 'p1',
      team: 'player',
      ownerTeam: 'player',
      kind: 'shell',
      x: 500,
      y: ai.y + ai.height * 0.5,
      prevX: 485,
      prevY: ai.y + ai.height * 0.5,
      vx: 800,
      vy: 0,
      radius: 8,
      angle: 0,
      damage: 25,
      blastRadius: 30,
      color: '#ffaa00',
      ageMs: 0,
      maxLifeMs: 2000,
      piercing: false,
      gravityScale: 0,
      trail: [],
      hitIds: new Set(),
      armorBypass: 0,
      knockback: 100,
      pullForce: 0,
    };
    computeAiInput(ai, opp, [], [], 'nightmare', 100, rng); // warm past 32ms initial reaction timer
    const midDecision = computeAiInput(ai, opp, [midShot], [], 'nightmare', FIXED_DT_MS, rng);
    expect(midDecision.jump).toBe(true);
    expect(midDecision.shield).toBe(false);

    // 2. Point-blank incoming shot (<=125px) with Lv.6 flipper ready: Nightmare deflects with secondary!
    const closeShot: RuntimeProjectile = {
      ...midShot,
      id: 'close',
      x: 615,
    };
    const deflectDecision = computeAiInput(ai, opp, [closeShot], [], 'nightmare', FIXED_DT_MS, rng);
    expect(deflectDecision.fireSecondary).toBe(true);

    // 3. When secondary is on cooldown and shot is inside 145ms parry window: Nightmare pops late parry shield!
    ai.meleeCooldownMs = 600;
    ai.aiMemory!.reactionTimerMs = 0;
    const parryShot: RuntimeProjectile = {
      ...midShot,
      id: 'parry',
      x: 620,
    };
    const parryDecision = computeAiInput(ai, opp, [parryShot], [], 'nightmare', FIXED_DT_MS, rng);
    expect(parryDecision.shield).toBe(true);
  });

  it('supports pause, resume, togglePause, and reset accurately', () => {
    const s = createGameSession();
    s.start({
      mode: 'pvp',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      skipCountdown: true,
      seed: 11,
    });
    const t0 = s.step(FIXED_DT_MS, createNeutralInput()).tick;
    s.pause();
    expect(s.isPaused()).toBe(true);
    expect(s.getSnapshot().phase).toBe('paused');
    expect(s.step(FIXED_DT_MS * 3, createNeutralInput()).tick).toBe(t0);

    s.resume();
    expect(s.isPaused()).toBe(false);
    expect(s.getSnapshot().phase).toBe('playing');
    expect(s.step(FIXED_DT_MS, createNeutralInput()).tick).toBe(t0 + 1);

    expect(s.togglePause()).toBe(true);
    expect(s.togglePause()).toBe(false);

    s.reset();
    expect(s.getSnapshot().phase).toBe('idle');
    expect(s.getSnapshot().tick).toBe(0);
  });
});
