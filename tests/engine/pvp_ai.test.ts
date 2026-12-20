import { describe, expect, it } from 'vitest';
import {
  PRESET_BLUEPRINTS,
  PVP_RULES,
  cloneBlueprint,
  createNeutralInput,
  type AiDifficulty,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import { createRuntimeEntity } from '@engine/runtime';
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

  it('ends at 90s timeout awarding higher HP%, or enters 15s sudden death on a tie', () => {
    // Case A: Non-tied timeout -> higher HP% wins.
    {
      const s = createGameSession();
      s.start({
        mode: 'pvp',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!), // railgun reaches across arena horizontally
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'local2p',
        seed: 3,
      });
      // P1 lands one shot on P2 then both wait until 90s ends.
      stepFrames(s, 1, { ...createNeutralInput(), aimAngle: 0, firePrimary: true }, createNeutralInput());
      stepFrames(s, 120, createNeutralInput(), createNeutralInput());
      expect(s.getSnapshot().entities[1]!.hp / s.getSnapshot().entities[1]!.maxHp).toBeLessThan(
        s.getSnapshot().entities[0]!.hp / s.getSnapshot().entities[0]!.maxHp,
      );

      // Fast-forward remaining time (~90s = 5400 frames).
      const finalSnap = stepFrames(s, 5400, createNeutralInput(), createNeutralInput());
      expect(finalSnap.phase).toBe('victory');
      expect(finalSnap.winner).toBe('player');
      expect(finalSnap.endReason).toBe('timeout_hp');
    }

    // Case B: Tied at 90s -> enters 15s sudden death -> second expiry with tie is draw.
    {
      const s = createGameSession();
      s.start({
        mode: 'pvp',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'local2p',
        seed: 3,
      });
      // Exactly 90 seconds = 5400 fixed frames.
      const at90 = stepFrames(s, 5400, createNeutralInput(), createNeutralInput());
      expect(at90.phase).toBe('sudden_death');
      expect(at90.suddenDeath).toBe(true);
      expect(at90.timeRemainingMs).toBeCloseTo(PVP_RULES.suddenDeathSec * 1000, -1);

      // Finish 15s sudden death still tied -> draw.
      const at105 = stepFrames(s, 910, createNeutralInput(), createNeutralInput());
      expect(at105.phase).toBe('draw');
      expect(at105.winner).toBe('draw');
      expect(at105.endReason).toBe('sudden_death');
    }
  });

  it('runs all 3 AI difficulties cleanly with active combat, movement, and shielding', () => {
    const difficulties: AiDifficulty[] = ['easy', 'normal', 'hard'];
    for (const diff of difficulties) {
      const s = createGameSession();
      s.start({
        mode: 'pvp',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
        pvpArenaId: 'gear_furnace',
        pvpOpponentType: 'ai',
        aiDifficulty: diff,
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
      expect(Number.isFinite(endSnap.entities[1]!.x)).toBe(true);
      expect(Number.isFinite(endSnap.entities[1]!.y)).toBe(true);
      expect(endSnap.entities[1]!.x).not.toBeCloseTo(p2StartX, 0);
      expect(endSnap.crates.length).toBe(0);
      expect(endSnap.pickups.length).toBe(0);
      // AI actively engages in combat.
      expect(p2DealtDamage || p2ShieldUsed || endSnap.projectiles.some((p) => p.team === 'p2')).toBe(true);
    }
  });

  it('supports pause, resume, togglePause, and reset accurately', () => {
    const s = createGameSession();
    s.start({
      mode: 'pvp',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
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
