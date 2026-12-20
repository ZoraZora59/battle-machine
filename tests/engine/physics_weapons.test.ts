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
      skipCountdown: true,
      seed: 42,
    });

    const startSnap = session.getSnapshot();
    const groundY = startSnap.groundY;
    const p1StartY = startSnap.entities[0]!.y;

    // First jump (hold jump to verify full jump reach).
    stepFrames(session, 11, { ...createNeutralInput(), jump: true });
    const airY1 = session.getSnapshot().entities[0]!.y;
    expect(airY1).toBeLessThan(p1StartY - 60);
    expect(session.getSnapshot().entities[0]!.flags.grounded).toBe(false);

    // Double jump mid-air (release jump then press again).
    stepFrames(session, 1, createNeutralInput());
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

  it('supports variable jump height, landing squash, coyote time, jump buffer, and input latch', () => {
    const bp = bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout');

    // Variable jump height: brief tap produces lower arc than holding jump.
    const shortS = createGameSession();
    shortS.start({ mode: 'pvp', playerBlueprint: bp, opponentBlueprint: bp, pvpArenaId: 'iron_pit', pvpOpponentType: 'local2p', skipCountdown: true, seed: 1 });
    const baseY = shortS.getSnapshot().entities[0]!.y;
    let shortMinY = baseY;
    stepFrames(shortS, 1, { ...createNeutralInput(), jump: true });
    for (let i = 0; i < 30; i++) {
      shortMinY = Math.min(shortMinY, stepFrames(shortS, 1, createNeutralInput()).entities[0]!.y);
    }

    const fullS = createGameSession();
    fullS.start({ mode: 'pvp', playerBlueprint: bp, opponentBlueprint: bp, pvpArenaId: 'iron_pit', pvpOpponentType: 'local2p', skipCountdown: true, seed: 1 });
    let fullMinY = baseY;
    for (let i = 0; i < 30; i++) {
      fullMinY = Math.min(fullMinY, stepFrames(fullS, 1, { ...createNeutralInput(), jump: true }).entities[0]!.y);
    }
    expect(fullMinY).toBeLessThan(shortMinY - 35);

    // Landing squash triggers on hard touchdown.
    stepFrames(fullS, 60, createNeutralInput());
    let sawSquash = false;
    const landS = createGameSession();
    landS.start({ mode: 'pvp', playerBlueprint: bp, opponentBlueprint: bp, pvpArenaId: 'iron_pit', pvpOpponentType: 'local2p', skipCountdown: true, seed: 1 });
    stepFrames(landS, 20, { ...createNeutralInput(), jump: true });
    for (let i = 0; i < 60; i++) {
      if ((stepFrames(landS, 1, createNeutralInput()).entities[0]!.landingSquash ?? 0) > 0.1) sawSquash = true;
    }
    expect(sawSquash).toBe(true);

    // Jump buffer (120ms): pressing jump shortly before landing triggers jump upon touchdown.
    const bufS = createGameSession();
    bufS.start({ mode: 'pvp', playerBlueprint: bp, opponentBlueprint: bp, pvpArenaId: 'iron_pit', pvpOpponentType: 'local2p', skipCountdown: true, seed: 1 });
    stepFrames(bufS, 1, { ...createNeutralInput(), jump: true });
    stepFrames(bufS, 2, createNeutralInput());
    // Wait until descending near the ground (~4 frames before landing).
    for (let i = 0; i < 40; i++) {
      const p1 = stepFrames(bufS, 1, createNeutralInput()).entities[0]!;
      if (!p1.flags.grounded && p1.vy > 0 && bufS.getSnapshot().groundY - (p1.y + p1.height) < 35) break;
    }
    // Tap jump mid-air (no air jumps on twin_tread) and release.
    stepFrames(bufS, 1, { ...createNeutralInput(), jump: true });
    let bounced = false;
    for (let i = 0; i < 12; i++) {
      const p1 = stepFrames(bufS, 1, createNeutralInput()).entities[0]!;
      if (p1.vy < -150) {
        bounced = true;
        break;
      }
    }
    expect(bounced).toBe(true);

    // Input latch preserves brief press+release between 60Hz ticks on high-refresh displays.
    const latchS = createGameSession();
    latchS.start({ mode: 'pvp', playerBlueprint: bp, opponentBlueprint: bp, pvpArenaId: 'iron_pit', pvpOpponentType: 'local2p', skipCountdown: true, seed: 1 });
    latchS.step(6, { ...createNeutralInput(), jump: true }, createNeutralInput());
    latchS.step(6, createNeutralInput(), createNeutralInput());
    const afterTick = latchS.step(6, createNeutralInput(), createNeutralInput());
    expect(afterTick.tick).toBe(1);
    expect(afterTick.entities[0]!.flags.grounded).toBe(false);
    expect(afterTick.entities[0]!.vy).toBeLessThan(-100);
  });

  it('applies recoil, weaponHeat, 260ms ammo regen delay, and differentiates all 5 primary weapon trajectories', () => {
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
        skipCountdown: true,
        seed: 7,
      });
      const initialX = session.getSnapshot().entities[0]!.x;
      stepFrames(session, 1, { ...createNeutralInput(), aimAngle: 0, firePrimary: true });
      const snap = session.getSnapshot();
      const proj = snap.projectiles[0];
      expect(proj, `missing projectile for ${c.id}`).toBeDefined();
      expect(proj!.kind).toBe(c.expectedKind);
      expect(proj!.piercing).toBe(c.expectPiercing);
      expect(snap.entities[0]!.weaponHeat).toBeGreaterThan(0);
      if (c.expectGravity) {
        expect(proj!.gravityScale).toBeGreaterThan(0);
      } else {
        expect(proj!.gravityScale).toBe(0);
      }

      if (c.id === 'primary_railgun') {
        expect(proj!.maxLifeMs).toBeGreaterThanOrEqual(1400);
      }

      // Twin MG spawns 2 projectiles per burst.
      if (c.id === 'primary_twin_mg') {
        expect(snap.projectiles.length).toBe(2);
      }

      // Verify 260ms regen delay: ammoRegenProgress stays 0 during first ~200ms after firing.
      const heatAfterShot = snap.entities[0]!.weaponHeat ?? 0;
      stepFrames(session, 10, createNeutralInput());
      expect(session.getSnapshot().entities[0]!.ammoRegenProgress).toBe(0);
      expect(session.getSnapshot().entities[0]!.weaponHeat ?? 0).toBeLessThan(heatAfterShot);

      // Recoil pushes shooter left slightly (negative vx).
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
      skipCountdown: true,
      seed: 1,
    });
    // Huge dt spike (5000ms) is clamped to MAX_STEP_DT_MS (100ms -> 6 ticks).
    const snap = session.step(5000, createNeutralInput(), createNeutralInput());
    expect(snap.tick).toBe(6);
    expect(snap.timeMs).toBeCloseTo(100, 1);
  });

  it('executes all 5 secondary/melee behaviors cleanly with aim support, flamer cooldown, and drill shield-break', () => {
    // Helper to close distance between P1 and P2 in local2p PVP.
    const setupDuel = (sec: SecondaryWeaponId, closeSteps: number) => {
      const s = createGameSession();
      s.start({
        mode: 'pvp',
        playerBlueprint: bpWith('primary_twin_mg', sec, 'chassis_twin_tread', 'hull_scout'),
        opponentBlueprint: bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
        pvpArenaId: 'iron_pit',
        pvpOpponentType: 'local2p',
        skipCountdown: true,
        seed: 99,
      });
      stepFrames(s, closeSteps + 18, { ...createNeutralInput(), right: true }, { ...createNeutralInput(), left: true });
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

    // 2. Flipper upward launch & keeps entity flipped in mid-air beyond 680ms until landing.
    {
      const s = setupDuel('secondary_flipper', 80);
      stepFrames(s, 1, { ...createNeutralInput(), fireSecondary: true });
      const p2 = s.getSnapshot().entities[1]!;
      expect(p2.flags.flipped).toBe(true);
      expect(p2.vy).toBeLessThan(-150);
      // Step 42 frames (~700ms) -> still airborne if launched high, must stay flipped until grounded.
      stepFrames(s, 42, createNeutralInput());
      const midSnap = s.getSnapshot().entities[1]!;
      if (!midSnap.flags.grounded) {
        expect(midSnap.flags.flipped).toBe(true);
      }
      // Step further until grounded -> recovers cleanly.
      stepFrames(s, 60, createNeutralInput());
      expect(s.getSnapshot().entities[1]!.flags.flipped).toBe(false);
    }

    // 3. Drill forward dash lunge, damage, and shield-break pressure.
    {
      const s = setupDuel('secondary_drill', 74);
      const startVx = s.getSnapshot().entities[0]!.vx;
      const hpBefore = s.getSnapshot().entities[1]!.hp;
      stepFrames(s, 1, { ...createNeutralInput(), right: true, fireSecondary: true });
      expect(s.getSnapshot().entities[0]!.vx).toBeGreaterThan(startVx + 100);
      stepFrames(s, 12, createNeutralInput());
      expect(s.getSnapshot().entities[1]!.hp).toBeLessThan(hpBefore);

      // Shield-break check: P2 raises shield out of shockwave range, then P1 drills through and shatters it.
      const s2 = setupDuel('secondary_drill', 62);
      stepFrames(s2, 1, createNeutralInput(), { ...createNeutralInput(), shield: true });
      expect(s2.getSnapshot().entities[1]!.flags.shielding).toBe(true);
      s2.drainEvents();
      stepFrames(s2, 10, { ...createNeutralInput(), right: true });
      stepFrames(s2, 1, { ...createNeutralInput(), aimAngle: 0, fireSecondary: true });
      stepFrames(s2, 22, createNeutralInput());
      expect(s2.getSnapshot().entities[1]!.flags.shielding).toBe(false);
      expect(s2.drainEvents().vfx.some((v) => v.type === 'shield_break')).toBe(true);
    }

    // 4. Flamer cone (backing left while aiming right still hits!), 130ms hit cooldown (no 12-hit instakill), and burn attribution.
    {
      const s = setupDuel('secondary_flamer', 72);
      const hpBefore = s.getSnapshot().entities[1]!.hp;
      stepFrames(s, 1, { ...createNeutralInput(), left: true, aimAngle: 0, fireSecondary: true });
      stepFrames(s, 28, createNeutralInput());
      const p2AfterHit = s.getSnapshot().entities[1]!;
      expect(p2AfterHit.flags.burningTimerMs).toBeGreaterThan(0);
      // Bounded damage: max 3 hits (~39 raw -> < 80 after armor, nowhere near 12-hit instakill).
      expect(hpBefore - p2AfterHit.hp).toBeGreaterThan(0);
      expect(hpBefore - p2AfterHit.hp).toBeLessThan(70);
      const dmgDealtBeforeBurn = s.getSnapshot().stats.damageDealt;
      const hpBurnStart = p2AfterHit.hp;
      stepFrames(s, 45, createNeutralInput());
      expect(s.getSnapshot().entities[1]!.hp).toBeLessThan(hpBurnStart);
      // Burn DoT is attributed to P1!
      expect(s.getSnapshot().stats.damageDealt).toBeGreaterThan(dmgDealtBeforeBurn);
    }

    // 5. Mag hook pulls distant opponent closer (backing left while aiming right still hits!) and clamps oblique aim to ±35°.
    {
      const s = setupDuel('secondary_hook', 56);
      const distBefore = s.getSnapshot().entities[1]!.x - s.getSnapshot().entities[0]!.x;
      expect(distBefore).toBeGreaterThan(130);
      stepFrames(s, 1, { ...createNeutralInput(), left: true, aimAngle: 0, fireSecondary: true });
      const hookProj = s.getSnapshot().projectiles.find((p) => p.kind === 'hook');
      expect(hookProj).toBeDefined();
      expect(Math.cos(hookProj!.angle)).toBeGreaterThan(0.95);
      stepFrames(s, 30, createNeutralInput());
      const distAfter = s.getSnapshot().entities[1]!.x - s.getSnapshot().entities[0]!.x;
      expect(distAfter).toBeLessThan(distBefore - 40);

      // Oblique angle clamped to ±35° (~0.611 rad).
      const sOblique = setupDuel('secondary_hook', 40);
      stepFrames(sOblique, 1, { ...createNeutralInput(), aimAngle: -1.1, fireSecondary: true });
      const obliqueHook = sOblique.getSnapshot().projectiles.find((p) => p.kind === 'hook');
      expect(obliqueHook).toBeDefined();
      expect(obliqueHook!.angle).toBeCloseTo((-35 * Math.PI) / 180, 2);
    }
  });

  it('triggers perfect parry within 180ms shield window, reflects projectile, and locks firing while shielded', () => {
    const s = createGameSession();
    s.start({
      mode: 'pvp',
      playerBlueprint: bpWith('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      opponentBlueprint: bpWith('primary_plasma', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      skipCountdown: true,
      seed: 19,
    });

    // Bring fighters closer, then P2 fires plasma; wait until it's nearly hitting P1 and pop shield.
    stepFrames(s, 40, { ...createNeutralInput(), right: true }, { ...createNeutralInput(), left: true });
    stepFrames(s, 1, createNeutralInput(), { ...createNeutralInput(), aimAngle: Math.PI, firePrimary: true });

    let parried = false;
    for (let i = 0; i < 60; i++) {
      const snap = s.getSnapshot();
      const p1 = snap.entities[0]!;
      const inc = snap.projectiles.find((p) => p.team === 'p2');
      const popShield = Boolean(inc && inc.x - p1.x < 105 && !p1.flags.shielding);
      stepFrames(s, 1, { ...createNeutralInput(), shield: popShield, firePrimary: p1.flags.shielding }, createNeutralInput());
      const evts = s.drainEvents();
      if (evts.vfx.some((v) => v.type === 'hit_text' && v.text === 'PARRY!')) {
        parried = true;
        break;
      }
    }
    expect(parried).toBe(true);
    const snap = s.getSnapshot();
    expect(snap.stats.perfectParries).toBeGreaterThanOrEqual(1);
    expect(snap.entities[0]!.shieldParryFlash ?? 0).toBeGreaterThan(0);
    // Reflected projectile now belongs to P1.
    expect(snap.projectiles.some((p) => p.team === 'player')).toBe(true);
    // Firing primary while shielded is locked.
    const ammoBefore = snap.entities[0]!.ammo;
    stepFrames(s, 1, { ...createNeutralInput(), firePrimary: true });
    expect(s.getSnapshot().entities[0]!.ammo).toBe(ammoBefore);
  });

  it('deals saw-wheel contact damage when grinding against an opponent and prevents fleeing ram counter-damage', () => {
    const s = createGameSession();
    s.start({
      mode: 'pvp',
      playerBlueprint: bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_saw_wheel', 'hull_spike'),
      opponentBlueprint: bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      skipCountdown: true,
      seed: 12,
    });
    const hpBefore = s.getSnapshot().entities[1]!.hp;
    stepFrames(s, 120, { ...createNeutralInput(), right: true }, { ...createNeutralInput(), left: true });
    expect(s.getSnapshot().entities[1]!.hp).toBeLessThan(hpBefore);

    // One-sided ram: stationary P2 must not counter-damage charging P1 via ram.
    const sRam = createGameSession();
    sRam.start({
      mode: 'pvp',
      playerBlueprint: bpWith('primary_twin_mg', 'secondary_drill', 'chassis_twin_tread', 'hull_spike'),
      opponentBlueprint: bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      skipCountdown: true,
      seed: 15,
    });
    stepFrames(sRam, 240, { ...createNeutralInput(), right: true }, createNeutralInput());
    const p1Ram = sRam.getSnapshot().entities[0]!;
    const p2Ram = sRam.getSnapshot().entities[1]!;
    expect(p2Ram.hp).toBeLessThan(p2Ram.maxHp);
    expect(p1Ram.hp).toBe(p1Ram.maxHp);
  });

  it('supports coyote time when walking off a ledge', () => {
    const s = createGameSession();
    const bp = bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout');
    s.start({
      mode: 'pvp',
      playerBlueprint: bp,
      opponentBlueprint: bp,
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      skipCountdown: true,
      seed: 5,
    });
    // Move right and jump onto left platform (iron_pit spawn x=170, platform x=270..460, y=492).
    stepFrames(s, 36, { ...createNeutralInput(), right: true });
    stepFrames(s, 22, { ...createNeutralInput(), jump: true });
    stepFrames(s, 45, createNeutralInput());
    const onPlat = s.getSnapshot().entities[0]!;
    expect(onPlat.flags.grounded).toBe(true);
    expect(onPlat.y + onPlat.height).toBeLessThan(s.getSnapshot().groundY - 50);

    // Walk right off the platform edge until airborne (3 frames into coyote time < 110ms).
    for (let i = 0; i < 60; i++) {
      const snap = stepFrames(s, 1, { ...createNeutralInput(), right: true });
      if (!snap.entities[0]!.flags.grounded) break;
    }
    stepFrames(s, 2, { ...createNeutralInput(), right: true });
    expect(s.getSnapshot().entities[0]!.flags.grounded).toBe(false);
    // Coyote jump succeeds even though grounded is false and twin_tread has 0 airJumps!
    stepFrames(s, 1, { ...createNeutralInput(), jump: true });
    expect(s.getSnapshot().entities[0]!.vy).toBeLessThan(-400);
  });
});
