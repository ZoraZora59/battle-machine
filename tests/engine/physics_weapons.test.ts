import { describe, expect, it } from 'vitest';
import {
  PRESET_BLUEPRINTS,
  cloneBlueprint,
  createNeutralInput,
  evaluatePlatforms,
  getPlatformSlopeAngle,
  getPlatformSurfaceY,
  type PlatformDef,
  type PrimaryWeaponId,
  type SecondaryWeaponId,
  type VehicleBlueprint,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import { createRuntimeJumpPads, stepEntityPhysics, stepJumpPads, tryJump } from '@engine/physics';
import {
  EventQueue,
  createEmptyMatchStats,
  createRuntimeEntity,
  type CombatContext,
  type RuntimeBoss,
  type RuntimeCrate,
  type RuntimeProp,
  type WorldBounds,
} from '@engine/runtime';
import { computeAiInput } from '@engine/ai';
import { computeEnemyInput, createEnemyEntity, createRuntimeBoss } from '@engine/enemies';
import {
  BARREL_CHAIN_DELAY_MS,
  BARREL_PLAYER_DAMAGE,
  damagePlatform,
  damageProp,
  stepProjectiles,
} from '@engine/weapons';
import { getPveStage } from '@shared/index';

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

  it('drives smoothly up and down ramps, aligns tiltAngle, boosts uphill jumps, and supports slope drop-through', () => {
    const events = new EventQueue();
    const bp = bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout');
    const ent = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 150,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const bounds: WorldBounds = { worldWidth: 1280, worldHeight: 720, groundY: 604, wallInset: 36 };
    const ramp: PlatformDef = {
      id: 'test_ramp',
      x: 180,
      y: 598,
      yEnd: 492,
      width: 260,
      height: 22,
      oneWay: true,
      kind: 'ramp',
    };
    const expectedSlope = getPlatformSlopeAngle(ramp);
    expect(expectedSlope).toBeLessThan(-0.3);

    // Drive right smoothly onto and up the ramp without hopping.
    let climbed = false;
    for (let i = 0; i < 65; i++) {
      ent.vx = 260;
      stepEntityPhysics(ent, FIXED_DT_MS / 1000, bounds, [ramp], events);
      if (ent.x >= 260 && ent.x <= 400) {
        expect(ent.flags.grounded).toBe(true);
        const surfY = getPlatformSurfaceY(ramp, ent.x);
        expect(ent.y + ent.height).toBeCloseTo(surfY, 1);
        climbed = true;
      }
    }
    expect(climbed).toBe(true);
    expect(ent.tiltAngle).toBeLessThan(-0.2);

    // Uphill jump boost gives higher upward launch velocity than flat ground jump.
    const flatEnt = createRuntimeEntity({
      id: 'flat',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 100,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    flatEnt.vx = 260;
    tryJump(flatEnt, true, false, true, [ramp], events);
    ent.x = 300;
    ent.y = getPlatformSurfaceY(ramp, 300) - ent.height;
    ent.vx = 260;
    ent.vy = 0;
    ent.flags.grounded = true;
    ent.standingPlatformIdx = 0;
    ent.jumpInputPrev = false;
    tryJump(ent, true, false, true, [ramp], events);
    expect(ent.vy).toBeLessThan(flatEnt.vy - 20);

    // Driving downhill stays glued to the ramp surface without bouncing.
    ent.x = 400;
    ent.y = getPlatformSurfaceY(ramp, 400) - ent.height;
    ent.vx = -240;
    ent.vy = 0;
    ent.flags.grounded = true;
    ent.standingPlatformIdx = 0;
    for (let i = 0; i < 30; i++) {
      ent.vx = -240;
      stepEntityPhysics(ent, FIXED_DT_MS / 1000, bounds, [ramp], events);
      expect(ent.flags.grounded).toBe(true);
      expect(ent.y + ent.height).toBeCloseTo(getPlatformSurfaceY(ramp, ent.x), 1);
    }

    // S + Jump drops cleanly through a sloped one-way ramp.
    ent.jumpInputPrev = false;
    const dropped = tryJump(ent, true, true, true, [ramp], events);
    expect(dropped).toBe(true);
    expect(ent.dropThroughTimerMs).toBeGreaterThan(0);
    expect(ent.flags.grounded).toBe(false);

    // Leaving the slope returns tiltAngle smoothly toward 0.
    ent.x = 120;
    ent.y = 604 - ent.height;
    ent.vx = 0;
    ent.vy = 0;
    ent.flags.grounded = true;
    ent.standingPlatformIdx = -1;
    ent.dropThroughTimerMs = 0;
    for (let i = 0; i < 40; i++) {
      stepEntityPhysics(ent, FIXED_DT_MS / 1000, bounds, [ramp], events);
    }
    expect(Math.abs(ent.tiltAngle)).toBeLessThan(0.02);
  });

  it('carries entities on moving vertical/horizontal platforms and pushes on conveyors', () => {
    const events = new EventQueue();
    const bp = bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout');
    const bounds: WorldBounds = { worldWidth: 1280, worldHeight: 720, groundY: 604, wallInset: 36 };

    // Vertical elevator carry (both up and down without detaching).
    const baseElevY: PlatformDef[] = [
      {
        id: 'elev_y',
        x: 300,
        y: 440,
        width: 180,
        height: 22,
        oneWay: true,
        kind: 'elevator',
        motion: { axis: 'y', amplitude: 70, periodMs: 2400, phase: 0 },
      },
    ];
    const riderY = createRuntimeEntity({
      id: 'ry',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 390,
      groundY: 440,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    riderY.standingPlatformIdx = 0;
    let minRiderY = riderY.y;
    let maxRiderY = riderY.y;
    for (let t = 1; t <= 160; t++) {
      const evaluated = evaluatePlatforms(baseElevY, t * FIXED_DT_MS);
      stepEntityPhysics(riderY, FIXED_DT_MS / 1000, bounds, evaluated, events);
      expect(riderY.flags.grounded).toBe(true);
      expect(riderY.y + riderY.height).toBeCloseTo(evaluated[0]!.y, 1);
      minRiderY = Math.min(minRiderY, riderY.y);
      maxRiderY = Math.max(maxRiderY, riderY.y);
    }
    expect(maxRiderY - minRiderY).toBeGreaterThan(120);

    // Horizontal moving bridge carry.
    const baseElevX: PlatformDef[] = [
      {
        id: 'elev_x',
        x: 400,
        y: 420,
        width: 180,
        height: 22,
        oneWay: true,
        kind: 'elevator',
        motion: { axis: 'x', amplitude: 120, periodMs: 2000, phase: 0 },
      },
    ];
    const riderX = createRuntimeEntity({
      id: 'rx',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 490,
      groundY: 420,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    riderX.standingPlatformIdx = 0;
    const startX = riderX.x;
    for (let t = 1; t <= 30; t++) {
      const evaluated = evaluatePlatforms(baseElevX, t * FIXED_DT_MS);
      stepEntityPhysics(riderX, FIXED_DT_MS / 1000, bounds, evaluated, events);
    }
    expect(riderX.x - startX).toBeGreaterThan(95);

    // Conveyor horizontal push (and stays clamped within world walls).
    const convPlat: PlatformDef[] = [
      { id: 'conv', x: 100, y: 490, width: 400, height: 22, oneWay: true, kind: 'conveyor', conveyorSpeed: 150 },
    ];
    const riderC = createRuntimeEntity({
      id: 'rc',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 200,
      groundY: 490,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    riderC.standingPlatformIdx = 0;
    for (let i = 0; i < 60; i++) {
      stepEntityPhysics(riderC, FIXED_DT_MS / 1000, bounds, convPlat, events);
    }
    expect(riderC.x).toBeGreaterThan(330);
    expect(riderC.vx).toBe(0);
  });

  it('launches entities via hydraulic jump pads, restores air jumps, compresses, and respects cooldown', () => {
    const events = new EventQueue();
    const bp = bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_quad_leg', 'hull_scout');
    const ent = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 528,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    ent.airJumpsLeft = 0;
    const pads = createRuntimeJumpPads([
      { id: 'pad_1', x: 496, y: 604, width: 64, launchVy: -880, launchVx: 140, cooldownMs: 650 },
    ]);

    stepJumpPads(pads, [ent], FIXED_DT_MS, events);
    expect(ent.vy).toBe(-880);
    expect(ent.vx).toBe(140);
    expect(ent.flags.grounded).toBe(false);
    expect(ent.airJumpsLeft).toBeGreaterThan(0);
    expect(pads[0]!.compression).toBe(1);
    expect(pads[0]!.cooldownTimerMs).toBe(650);

    const drained = events.drain();
    expect(drained.vfx.some((e) => e.type === 'boost')).toBe(true);
    expect(drained.vfx.some((e) => e.type === 'hit_text' && e.text === 'BOOST!')).toBe(true);
    expect(drained.audio.some((e) => e.type === 'jump' && (e.pitch ?? 1) > 1.3)).toBe(true);

    // Compression rebounds smoothly and cooldown prevents double-trigger.
    ent.y = 604 - ent.height;
    ent.vy = 0;
    stepJumpPads(pads, [ent], 200, events);
    expect(pads[0]!.compression).toBeLessThan(1);
    expect(ent.vy).toBe(0);
  });

  it('supports barrel chain detonation, gentle player cap, heavy boss damage, barricade blocking, and scaffold breaking', () => {
    const events = new EventQueue();
    const bp = bpWith('primary_railgun', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout');
    const player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 200,
      groundY: 604,
      facing: 1,
      reserveAmmo: 16,
      maxShieldCharges: 0,
    });
    const enemy = createEnemyEntity('e1', 'scout_bot', 310, 604, 1, 1);
    const boss = createRuntimeBoss(getPveStage('ruins').boss, 1280, 604, 1, 1);
    boss.x = 340;
    boss.y = 604 - boss.height;

    const brokenIndices: number[] = [];
    let hitstopRequested = 0;
    const barrel1: RuntimeProp = {
      id: 'b1',
      kind: 'barrel',
      x: 260,
      y: 604 - 46,
      width: 34,
      height: 46,
      hp: 20,
      maxHp: 20,
      hitFlash: 0,
      facing: 1,
      aimAngle: 0,
      muzzleFlash: 0,
      alive: true,
      blastRadius: 145,
      blastDamage: 95,
      vy: 0,
      grounded: true,
      standingPlatformIdx: -1,
      fireCooldownMs: 0,
      telegraphTimerMs: 0,
      burstLeft: 0,
      burstTimerMs: 0,
      chainDetonateTimerMs: null,
      detonated: false,
      destroyAgeMs: 0,
    };
    const barrel2: RuntimeProp = {
      ...barrel1,
      id: 'b2',
      x: 350,
    };
    const barricade: RuntimeProp = {
      ...barrel1,
      id: 'bar1',
      kind: 'barricade',
      x: 520,
      y: 604 - 42,
      width: 66,
      height: 42,
      hp: 40,
      maxHp: 40,
      dropGuaranteed: 'repair',
    };
    const scaf: PlatformDef = {
      id: 'scaf1',
      x: 240,
      y: 520,
      width: 220,
      height: 22,
      oneWay: true,
      kind: 'scaffold',
      breakableHp: 30,
      hp: 30,
      maxHp: 30,
      broken: false,
    };
    const crates: RuntimeCrate[] = [
      {
        id: 'c1',
        x: 320,
        y: 520 - 44,
        width: 44,
        height: 44,
        hp: 35,
        maxHp: 35,
        hitFlash: 0,
        vy: 0,
        grounded: true,
        standingPlatformIdx: 0,
      },
    ];
    const props: RuntimeProp[] = [barrel1, barrel2, barricade];
    const ctx: CombatContext = {
      mode: 'pve',
      rng: () => 0.5,
      events,
      entities: [player, enemy],
      boss: boss as RuntimeBoss,
      projectiles: [],
      crates,
      props,
      secretDoor: null,
      platforms: [scaf],
      bounds: { worldWidth: 1280, worldHeight: 720, groundY: 604, wallInset: 36 },
      stats: createEmptyMatchStats(),
      suddenDeath: false,
      hasShieldRule: false,
      nextEntityId: () => 'e_next',
      nextProjectileId: () => 'p_next',
      requestCameraShake: () => {},
      requestHitstop: (ms) => {
        hitstopRequested = Math.max(hitstopRequested, ms);
      },
      onPlatformBroken: (idx) => brokenIndices.push(idx),
    };

    const playerHpBefore = player.hp;
    const bossHpBefore = boss.hp;
    const enemyHpBefore = enemy.hp;

    // Detonate barrel1 -> caps player dmg <= 36, hits enemy & boss hard, triggers 38ms hitstop, queues barrel2 chain (90ms), breaks scaffold!
    expect(damageProp(ctx, barrel1, 30, player)).toBe(true);
    expect(barrel1.alive).toBe(false);
    expect(playerHpBefore - player.hp).toBeLessThanOrEqual(BARREL_PLAYER_DAMAGE);
    expect(enemyHpBefore - enemy.hp).toBeGreaterThan(45);
    expect(bossHpBefore - boss.hp).toBeGreaterThan(60);
    expect(hitstopRequested).toBeGreaterThanOrEqual(38);
    expect(barrel2.chainDetonateTimerMs).toBe(BARREL_CHAIN_DELAY_MS);
    expect(scaf.broken).toBe(true);
    expect(brokenIndices).toContain(0);

    const blastEvts = events.drain();
    expect(blastEvts.vfx.some((e) => e.type === 'hit_text' && e.text === 'BOOM!')).toBe(true);
    expect(blastEvts.vfx.some((e) => e.type === 'rubble')).toBe(true);
    expect(blastEvts.audio.some((e) => e.type === 'explosion_lg')).toBe(true);

    // Barricade physically blocks even piercing railgun shots and stops ground vehicle walk-through.
    const hiddenTarget = createEnemyEntity('e2', 'scout_bot', 640, 604, 1, 1);
    ctx.entities.push(hiddenTarget);
    const hiddenHp = hiddenTarget.hp;
    ctx.projectiles.push({
      id: 'rail_test',
      ownerId: player.id,
      sourceRefId: player.id,
      team: 'player',
      ownerTeam: 'player',
      kind: 'rail',
      x: 480,
      y: 604 - 22,
      prevX: 480,
      prevY: 604 - 22,
      vx: 1800,
      vy: 0,
      radius: 5,
      angle: 0,
      damage: 25,
      blastRadius: 0,
      color: '#6be7ff',
      ageMs: 0,
      maxLifeMs: 1000,
      piercing: true,
      gravityScale: 0,
      hitIds: new Set<string>(),
      armorBypass: 0.5,
      knockback: 50,
      pullForce: 0,
    });
    stepProjectiles(ctx, 0.1);
    expect(hiddenTarget.hp).toBe(hiddenHp);
    expect(barricade.hp).toBe(15);

    const walker = createRuntimeEntity({
      id: 'w1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 480,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    for (let i = 0; i < 20; i++) {
      walker.vx = 280;
      stepEntityPhysics(walker, FIXED_DT_MS / 1000, ctx.bounds, [], events, [barricade]);
    }
    expect(walker.x + walker.width * 0.5).toBeLessThanOrEqual(barricade.x + 0.5);

    // Direct damage breaks barricade & scaffold cleanly.
    const scaf2: PlatformDef = {
      id: 'scaf2',
      x: 700,
      y: 420,
      width: 200,
      height: 22,
      oneWay: true,
      kind: 'scaffold',
      breakableHp: 25,
      hp: 25,
      maxHp: 25,
      broken: false,
    };
    ctx.platforms = [scaf2];
    expect(damagePlatform(ctx, 0, 30)).toBe(true);
    expect(scaf2.broken).toBe(true);
    expect(damageProp(ctx, barricade, 20, player)).toBe(true);
    expect(barricade.alive).toBe(false);
  });

  it('adapts enemy and PVP AI for barricades, low-HP barrels, and jump pads', () => {
    const bp = bpWith('primary_twin_mg', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout');
    const player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 520,
      groundY: 400,
      facing: -1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    const enemy = createEnemyEntity('e1', 'scout_bot', 300, 604, 1, 1);
    enemy.enemyMeta!.jumpCooldownMs = 0;
    const criticalBarrel: RuntimeProp = {
      id: 'crit_brl',
      kind: 'barrel',
      x: 325,
      y: 604 - 46,
      width: 34,
      height: 46,
      hp: 8,
      maxHp: 28,
      hitFlash: 0,
      facing: 1,
      aimAngle: 0,
      muzzleFlash: 0,
      alive: true,
      vy: 0,
      grounded: true,
      standingPlatformIdx: -1,
      fireCooldownMs: 0,
      telegraphTimerMs: 0,
      burstLeft: 0,
      burstTimerMs: 0,
      chainDetonateTimerMs: null,
      detonated: false,
      destroyAgeMs: 0,
    };
    const eInputAvoid = computeEnemyInput(enemy, player, 16, () => 0.1, [], undefined, [], [criticalBarrel]);
    expect(eInputAvoid.left).toBe(true);

    // Jump pad pursuit when player is elevated.
    const pads = createRuntimeJumpPads([
      { id: 'pad_ai', x: 380, y: 604, width: 64, launchVy: -860, cooldownMs: 700 },
    ]);
    const aiSelf = createRuntimeEntity({
      id: 'p2',
      team: 'p2',
      isPlayer: false,
      blueprint: bp,
      x: 300,
      groundY: 604,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 3,
    });
    const aiInput = computeAiInput(aiSelf, player, [], [], 'normal', 16, () => 0.5, [], pads, []);
    expect(aiInput.right).toBe(true);
    expect(aiInput.jump).toBe(true);
  });

  it('supports backpedal kiting facing lock and scrolling-world mortar aiming', () => {
    // Backpedal kiting in PVP: hold left while aiming right -> facing stays right and shots travel right.
    const pvp = createGameSession();
    pvp.start({
      mode: 'pvp',
      pvpOpponentType: 'local2p',
      pvpArenaId: 'iron_pit',
      playerBlueprint: bpWith('primary_howitzer', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      opponentBlueprint: bpWith('primary_twin_mg', 'secondary_flipper', 'chassis_twin_tread', 'hull_scout'),
      skipCountdown: true,
      seed: 1,
    });
    const pvpStart = pvp.getSnapshot();
    const p1Start = pvpStart.entities.find((e) => e.team === 'player')!;
    const afterKite = stepFrames(pvp, 6, {
      ...createNeutralInput(),
      left: true,
      aimX: p1Start.x + 360,
      aimY: p1Start.y + 20,
      aimAngle: 0,
      firePrimary: true,
    });
    const p1After = afterKite.entities.find((e) => e.team === 'player')!;
    expect(p1After.facing).toBe(1);
    expect(p1After.x).toBeLessThan(p1Start.x);
    expect(afterKite.projectiles.some((pr) => pr.team === 'player' && pr.vx > 0)).toBe(true);

    // Scrolling-world mortar aim in PVE: cursor in world coordinates (1650) right of scrolled player (1200) launches right.
    const pve = createGameSession();
    pve.start({
      mode: 'pve',
      pveStageId: 'ruins',
      playerBlueprint: bpWith('primary_mortar', 'secondary_chainsaw', 'chassis_twin_tread', 'hull_scout'),
      seed: 1,
    });
    let scrolledSnap = pve.getSnapshot();
    for (let i = 0; i < 360; i++) {
      scrolledSnap = pve.step(FIXED_DT_MS, {
        ...createNeutralInput(),
        right: true,
        jump: i % 30 < 8,
        aimAngle: 0,
      });
      if (scrolledSnap.entities[0]!.x >= 1150) break;
    }
    const p1WorldX = scrolledSnap.entities[0]!.x;
    expect(p1WorldX).toBeGreaterThanOrEqual(800);
    expect(scrolledSnap.cameraX).toBeGreaterThan(100);
    const mortarSnap = pve.step(FIXED_DT_MS, {
      ...createNeutralInput(),
      aimX: p1WorldX + 420,
      aimY: scrolledSnap.groundY,
      aimAngle: -0.6,
      firePrimary: true,
    });
    const shell = mortarSnap.projectiles.find((pr) => pr.team === 'player' && pr.kind === 'mortar');
    expect(shell).toBeDefined();
    expect(shell!.vx).toBeGreaterThan(200);
    expect(shell!.vy).toBeLessThan(-400);
  });
});
