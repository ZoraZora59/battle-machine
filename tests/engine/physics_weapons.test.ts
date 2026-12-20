import { describe, expect, it } from 'vitest';
import {
  PRESET_BLUEPRINTS,
  cloneBlueprint,
  createNeutralInput,
  type PrimaryWeaponId,
  type SecondaryWeaponId,
  type VehicleBlueprint,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';

function bpWith(
  primaryId: PrimaryWeaponId,
  secondaryId: SecondaryWeaponId = 'secondary_chainsaw',
  chassisId: VehicleBlueprint['chassisId'] = 'chassis_twin_tread',
  hullId: VehicleBlueprint['hullId'] = 'hull_bastion',
): VehicleBlueprint {
  const bp = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
  return { ...bp, id: `test_${primaryId}_${secondaryId}`, primaryId, secondaryId, chassisId, hullId };
}

function stepFrames(
  session: ReturnType<typeof createGameSession>,
  count: number,
  p1Input = createNeutralInput(),
  p2Input = createNeutralInput(),
) {
  for (let i = 0; i < count; i++) {
    session.step(FIXED_DT_MS, p1Input, p2Input);
  }
  return session.getSnapshot();
}

describe('physics & weapons simulation', () => {
  it('supports jumping, air jumping on quad_leg, platform landing, and drop-through', () => {
    const session = createGameSession();
    const bp = bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_quad_leg', 'hull_scout');
    session.start({
      mode: 'pvp',
      playerBlueprint: bp,
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      seed: 42,
    });

    const startSnap = session.getSnapshot();
    const groundY = startSnap.groundY;
    const p1StartY = startSnap.entities[0]!.y;

    // First jump.
    stepFrames(session, 1, { ...createNeutralInput(), jump: true });
    stepFrames(session, 10, createNeutralInput());
    const airY1 = session.getSnapshot().entities[0]!.y;
    expect(airY1).toBeLessThan(p1StartY - 60);
    expect(session.getSnapshot().entities[0]!.flags.grounded).toBe(false);

    // Double jump mid-air (release jump then press again).
    const beforeAirJumpVy = session.getSnapshot().entities[0]!.vy;
    stepFrames(session, 1, { ...createNeutralInput(), jump: true });
    const afterAirJumpVy = session.getSnapshot().entities[0]!.vy;
    expect(afterAirJumpVy).toBeLessThan(beforeAirJumpVy - 150);

    // Eventually lands back on ground or one-way platform (iron_pit p1 spawn x=250 is under platform x=240..430 y=492).
    stepFrames(session, 90, createNeutralInput());
    const landed = session.getSnapshot().entities[0]!;
    expect(landed.flags.grounded).toBe(true);
    expect(landed.y + landed.height).toBeLessThanOrEqual(groundY + 1);

    // If on the one-way platform, down+jump drops through toward ground.
    if (landed.y + landed.height < groundY - 20) {
      stepFrames(session, 2, { ...createNeutralInput(), down: true, jump: true });
      stepFrames(session, 35, createNeutralInput());
      const afterDrop = session.getSnapshot().entities[0]!;
      expect(afterDrop.y + afterDrop.height).toBeCloseTo(groundY, 0);
    }
  });

  it('applies recoil and differentiates all 5 primary weapon trajectories', () => {
    const cases: Array<{ id: PrimaryWeaponId; expectedKind: string; expectGravity: boolean; expectPiercing: boolean }> = [
      { id: 'primary_howitzer', expectedKind: 'shell', expectGravity: true, expectPiercing: false },
      { id: 'primary_twin_mg', expectedKind: 'bullet', expectGravity: true, expectPiercing: false },
      { id: 'primary_railgun', expectedKind: 'rail', expectGravity: false, expectPiercing: true },
      { id: 'primary_mortar', expectedKind: 'mortar', expectGravity: true, expectPiercing: false },
      { id: 'primary_plasma', expectedKind: 'plasma', expectGravity: false, expectPiercing: false },
    ];

    for (const c of cases) {
      const session = createGameSession();
      session.start({
        mode: 'pvp',
        playerBlueprint: bpWith(c.id),
        opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'local2p',
        seed: 7,
      });
      const initialX = session.getSnapshot().entities[0]!.x;
      stepFrames(session, 1, { ...createNeutralInput(), aimAngle: 0, firePrimary: true });
      const snap = session.getSnapshot();
      const proj = snap.projectiles[0];
      expect(proj, `missing projectile for ${c.id}`).toBeDefined();
      expect(proj!.kind).toBe(c.expectedKind);
      expect(proj!.piercing).toBe(c.expectPiercing);
      if (c.expectGravity) {
        expect(proj!.gravityScale).toBeGreaterThan(0);
      } else {
        expect(proj!.gravityScale).toBe(0);
      }

      // Twin MG spawns 2 projectiles per burst.
      if (c.id === 'primary_twin_mg') {
        expect(snap.projectiles.length).toBe(2);
      }

      // Recoil pushes shooter left slightly (negative vx).
      expect(snap.entities[0]!.vx).toBeLessThan(0);
      stepFrames(session, 3, createNeutralInput());
      expect(session.getSnapshot().entities[0]!.x).toBeLessThan(initialX);
    }
  });

  it('clamps dt spikes and enforces 60Hz fixed stepping', () => {
    const session = createGameSession();
    session.start({
      mode: 'pvp',
      playerBlueprint: bpWith('primary_twin_mg'),
      opponentBlueprint: bpWith('primary_twin_mg'),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      seed: 1,
    });
    // Huge dt spike (5000ms) is clamped to MAX_STEP_DT_MS (100ms -> 6 ticks).
    const snap = session.step(5000, createNeutralInput(), createNeutralInput());
    expect(snap.tick).toBe(6);
    expect(snap.timeMs).toBeCloseTo(100, 1);
  });

  it('executes all 5 secondary/melee behaviors: saw DPS, flipper launch, drill dash, flamer burn, mag hook pull', () => {
    // Helper to close distance between P1 and P2 in local2p PVP.
    const setupDuel = (sec: SecondaryWeaponId, closeSteps: number) => {
      const s = createGameSession();
      s.start({
        mode: 'pvp',
        playerBlueprint: bpWith('primary_twin_mg', sec, 'chassis_twin_tread', 'hull_scout'),
        opponentBlueprint: bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'local2p',
        seed: 99,
      });
      stepFrames(s, closeSteps, { ...createNeutralInput(), right: true }, { ...createNeutralInput(), left: true });
      return s;
    };

    // 1. Chainsaw continuous DPS + spark VFX.
    {
      const s = setupDuel('secondary_chainsaw', 80);
      const hpBefore = s.getSnapshot().entities[1]!.hp;
      s.drainEvents();
      stepFrames(s, 1, { ...createNeutralInput(), fireSecondary: true });
      stepFrames(s, 22, createNeutralInput());
      const hpAfter = s.getSnapshot().entities[1]!.hp;
      const evts = s.drainEvents();
      expect(hpAfter).toBeLessThan(hpBefore - 15);
      expect(evts.vfx.some((v) => v.type === 'spark')).toBe(true);
    }

    // 2. Flipper upward launch & flipped state.
    {
      const s = setupDuel('secondary_flipper', 80);
      stepFrames(s, 1, { ...createNeutralInput(), fireSecondary: true });
      const p2 = s.getSnapshot().entities[1]!;
      expect(p2.flags.flipped).toBe(true);
      expect(p2.vy).toBeLessThan(-150);
    }

    // 3. Drill forward dash lunge & damage.
    {
      const s = setupDuel('secondary_drill', 74);
      const startVx = s.getSnapshot().entities[0]!.vx;
      const hpBefore = s.getSnapshot().entities[1]!.hp;
      stepFrames(s, 1, { ...createNeutralInput(), right: true, fireSecondary: true });
      expect(s.getSnapshot().entities[0]!.vx).toBeGreaterThan(startVx + 100);
      stepFrames(s, 12, createNeutralInput());
      expect(s.getSnapshot().entities[1]!.hp).toBeLessThan(hpBefore);
    }

    // 4. Flamer cone & burning DoT.
    {
      const s = setupDuel('secondary_flamer', 72);
      stepFrames(s, 1, { ...createNeutralInput(), fireSecondary: true });
      stepFrames(s, 8, createNeutralInput());
      const p2AfterHit = s.getSnapshot().entities[1]!;
      expect(p2AfterHit.flags.burningTimerMs).toBeGreaterThan(0);
      const hpBurnStart = p2AfterHit.hp;
      stepFrames(s, 45, createNeutralInput());
      expect(s.getSnapshot().entities[1]!.hp).toBeLessThan(hpBurnStart);
    }

    // 5. Mag hook pulls distant opponent closer.
    {
      const s = setupDuel('secondary_hook', 56);
      const distBefore = s.getSnapshot().entities[1]!.x - s.getSnapshot().entities[0]!.x;
      expect(distBefore).toBeGreaterThan(130);
      stepFrames(s, 1, { ...createNeutralInput(), fireSecondary: true });
      expect(s.getSnapshot().projectiles.some((p) => p.kind === 'hook')).toBe(true);
      // Step 30 frames to allow hook pull velocity to drag opponent closer.
      stepFrames(s, 30, createNeutralInput());
      const distAfter = s.getSnapshot().entities[1]!.x - s.getSnapshot().entities[0]!.x;
      expect(distAfter).toBeLessThan(distBefore - 40);
    }
  });

  it('deals saw-wheel contact damage when grinding against an opponent', () => {
    const s = createGameSession();
    s.start({
      mode: 'pvp',
      playerBlueprint: bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_spike'),
      opponentBlueprint: bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      seed: 12,
    });
    const hpBefore = s.getSnapshot().entities[1]!.hp;
    stepFrames(s, 120, { ...createNeutralInput(), right: true }, { ...createNeutralInput(), left: true });
    expect(s.getSnapshot().entities[1]!.hp).toBeLessThan(hpBefore);
  });
});
