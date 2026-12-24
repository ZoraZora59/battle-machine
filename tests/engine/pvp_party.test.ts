import { describe, expect, it } from 'vitest';
import {
  PRESET_BLUEPRINTS,
  PVP_ARENAS,
  PVP_PARTY_RULES,
  PVP_RULES,
  buildSnapshotFromWire,
  cloneBlueprint,
  createNeutralInput,
  toWireFrame,
  type PartyEventId,
  type PickupKind,
  type PvpArenaId,
} from '@shared/index';
import { computeAiInput } from '@engine/ai';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import {
  PARTY_BARREL_HP,
  PARTY_EVENT_1_THRESHOLD_MS,
  PARTY_OPENING_DROP_MS,
  PARTY_PICKUP_KINDS,
  applyPartyPickupEffect,
  handlePartyCrateBroken,
  pickPartyEventSchedule,
  rollPartyPickupKind,
  spawnBarrelFiestaProps,
  spawnPartyCrate,
  stepPartyCrates,
  stepPartyEntityTimers,
  stepPartyProps,
} from '@engine/partyItems';
import {
  applyHorizontalMovement,
  resolveEntityCollisions,
  stepJumpPads,
  tryJump,
} from '@engine/physics';
import {
  EventQueue,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  type CombatContext,
  type RuntimeCrate,
  type RuntimeDeployable,
  type RuntimePickup,
  type RuntimeProjectile,
  type RuntimeProp,
  type WorldBounds,
} from '@engine/runtime';
import {
  applyDamageToEntity,
  damageCrate,
  getEffectiveAmmoRegenMs,
  stepAmmoRegen,
  stepDeployables,
  stepEntityTimers,
  stepProjectiles,
  triggerHardLandingShock,
} from '@engine/weapons';

const DEFAULT_BOUNDS: WorldBounds = {
  worldWidth: 1280,
  worldHeight: 720,
  groundY: 604,
  wallInset: 36,
  unlockRightWall: false,
};

function makePair(options?: { p1X?: number; p2X?: number; seed?: number }) {
  const events = new EventQueue();
  const bp1 = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
  const bp2 = cloneBlueprint(PRESET_BLUEPRINTS[1]!);
  const p1 = createRuntimeEntity({
    id: 'p1',
    team: 'player',
    isPlayer: true,
    blueprint: bp1,
    x: options?.p1X ?? 320,
    groundY: DEFAULT_BOUNDS.groundY,
    facing: 1,
    reserveAmmo: 0,
    maxShieldCharges: PVP_PARTY_RULES.shieldCharges,
  });
  const p2 = createRuntimeEntity({
    id: 'p2',
    team: 'p2',
    isPlayer: false,
    blueprint: bp2,
    x: options?.p2X ?? 760,
    groundY: DEFAULT_BOUNDS.groundY,
    facing: -1,
    reserveAmmo: 0,
    maxShieldCharges: PVP_PARTY_RULES.shieldCharges,
  });
  const projectiles: RuntimeProjectile[] = [];
  const deployables: RuntimeDeployable[] = [];
  const crates: RuntimeCrate[] = [];
  const props: RuntimeProp[] = [];
  const pickups: RuntimePickup[] = [];
  let projSeq = 1;
  let depSeq = 1;
  let crateSeq = 1;
  let pickupSeq = 1;
  let propSeq = 1;
  const ctx: CombatContext = {
    mode: 'pvp',
    rng: createRng(options?.seed ?? 42),
    events,
    entities: [p1, p2],
    boss: null,
    projectiles,
    crates,
    props,
    secretDoor: null,
    platforms: [],
    bounds: { ...DEFAULT_BOUNDS },
    stats: createEmptyMatchStats(),
    suddenDeath: false,
    hasShieldRule: true,
    deployables,
    gravityScale: 1,
    partyMode: true,
    turboMayhemActive: false,
    nextEntityId: () => 'unused',
    nextProjectileId: () => `proj_${projSeq++}`,
    nextDeployableId: () => `dep_${depSeq++}`,
    requestCameraShake: () => {},
    onCrateBroken: (crate, breaker) => {
      const atk = breaker ?? p1;
      const opp = atk.id === p1.id ? p2 : p1;
      handlePartyCrateBroken(ctx, crate, atk, opp, pickups, () => `pickup_${pickupSeq++}`);
    },
  };
  return {
    ctx,
    events,
    p1,
    p2,
    projectiles,
    deployables,
    crates,
    props,
    pickups,
    nextCrateId: () => `crate_${crateSeq++}`,
    nextPickupId: () => `pickup_${pickupSeq++}`,
    nextPropId: () => `prop_${propSeq++}`,
  };
}

function findSeedForFirstEvent(target: PartyEventId): number {
  for (let seed = 1; seed < 500; seed++) {
    if (pickPartyEventSchedule(createRng(seed))[0] === target) {
      return seed;
    }
  }
  throw new Error(`No seed found for event ${target}`);
}

function stepSessionFrames(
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

describe('PVP party rules & classic preservation', () => {
  it('exposes PVP_PARTY_RULES with pickups, crates, 4 shields, and faster regen than classic', () => {
    expect(PVP_PARTY_RULES.allowPickups).toBe(true);
    expect(PVP_PARTY_RULES.allowCrates).toBe(true);
    expect(PVP_PARTY_RULES.shieldCharges).toBe(4);
    expect(PVP_PARTY_RULES.suddenDeathDamageMult).toBe(1.5);
    expect(PVP_PARTY_RULES.ammoRegenMultiplier).toBeLessThan(PVP_RULES.ammoRegenMultiplier);

    const { p1 } = makePair();
    expect(getEffectiveAmmoRegenMs(p1, 'pvp', true)).toBeLessThan(
      getEffectiveAmmoRegenMs(p1, 'pvp', false),
    );

    const session = createGameSession();
    const snap = session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: 101,
    });

    expect(snap.rules.pvpRuleMode).toBe('party');
    expect(snap.rules.allowPickups).toBe(true);
    expect(snap.rules.allowCrates).toBe(true);
    expect(snap.rules.shieldCharges).toBe(4);
    expect(snap.entities[0]!.shieldCharges).toBe(4);
    expect(snap.entities[1]!.shieldCharges).toBe(4);
    expect(snap.gravityScale).toBe(1);
    expect(snap.partyEvent).toBeNull();
  });

  it('keeps classic default unchanged when pvpRuleMode is omitted', () => {
    const session = createGameSession();
    const start = session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: 202,
    });

    expect(start.rules.pvpRuleMode).toBe('classic');
    expect(start.rules.shieldCharges).toBe(3);
    expect(start.rules.allowCrates).toBe(false);
    expect(start.rules.allowPickups).toBe(false);
    expect(start.partyEvent).toBeUndefined();

    // Advance well past party opening drop & first event (26s).
    const later = stepSessionFrames(session, Math.ceil(26000 / FIXED_DT_MS));
    expect(later.crates.length).toBe(0);
    expect(later.pickups.length).toBe(0);
    expect(later.partyEvent).toBeUndefined();
    expect(later.entities[0]!.maxShieldCharges).toBe(3);
    expect(later.entities[1]!.maxShieldCharges).toBe(3);
  });
});

describe('party parachute crates & ram-to-break', () => {
  it('drops two symmetric opening parachute crates at t >= 1.2s, sways sinusoidally, and lands softly', () => {
    const session = createGameSession();
    session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: 303,
    });

    const beforeDrop = stepSessionFrames(
      session,
      Math.floor((PARTY_OPENING_DROP_MS - 100) / FIXED_DT_MS),
    );
    expect(beforeDrop.crates.length).toBe(0);

    const dropped = stepSessionFrames(session, 12);
    expect(dropped.crates.length).toBe(2);
    const crate = dropped.crates[0]!;
    expect(crate.parachute).toBe(true);
    expect(dropped.crates[1]!.parachute).toBe(true);

    const xs: number[] = [crate.x];
    let sawLanded = false;
    for (let i = 0; i < 420; i++) {
      session.step(FIXED_DT_MS, createNeutralInput(), createNeutralInput());
      const c = session.getSnapshot().crates.find((item) => item.id === crate.id);
      if (!c) break;
      if (c.parachute) {
        xs.push(c.x);
      } else {
        sawLanded = true;
        break;
      }
    }

    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(2);
    expect(sawLanded).toBe(true);
  });

  it('breaks crates by ramming and credits the rammer, and golden crates drop 2-3 distinct pickups', () => {
    // Golden crate drop test (2-3 distinct kinds across multiple seeds).
    for (let seed = 1; seed <= 12; seed++) {
      const { ctx, p1, p2, crates, pickups, nextCrateId, nextPickupId } = makePair({ seed });
      const golden = spawnPartyCrate(crates, ctx.bounds, ctx.rng, nextCrateId, ctx.events, {
        x: 640,
        tier: 'golden',
      });
      expect(golden).not.toBeNull();
      handlePartyCrateBroken(ctx, golden!, p1, p2, pickups, nextPickupId);
      expect(pickups.length).toBeGreaterThanOrEqual(2);
      expect(pickups.length).toBeLessThanOrEqual(3);
      expect(new Set(pickups.map((p) => p.kind)).size).toBe(pickups.length);
    }

    // Full-session ram-to-break crediting P1 and P2 independently.
    const session = createGameSession();
    session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: 404,
    });

    let crateBrokenByRam = false;
    for (let i = 0; i < 1200; i++) {
      const snap = session.getSnapshot();
      const targetCrate = snap.crates[0];
      const p1 = snap.entities[0]!;
      const p2 = snap.entities[1]!;
      const p1In = createNeutralInput();
      const p2In = createNeutralInput();
      if (targetCrate) {
        const useP1 = Math.abs(targetCrate.x - p1.x) <= Math.abs(targetCrate.x - p2.x);
        const actor = useP1 ? p1 : p2;
        const input = useP1 ? p1In : p2In;
        input.left = targetCrate.x < actor.x - 4;
        input.right = targetCrate.x > actor.x + 4;
        if (targetCrate.y + targetCrate.height < actor.y + 4 && i % 16 < 8) {
          input.jump = true;
        }
      }
      session.step(FIXED_DT_MS, p1In, p2In);
      const after = session.getSnapshot();
      if (after.stats.cratesBroken + (after.stats.p2CratesBroken ?? 0) > 0) {
        crateBrokenByRam = true;
        expect(after.pickups.length + after.stats.pickupsCollected + (after.stats.p2PickupsCollected ?? 0)).toBeGreaterThan(0);
        break;
      }
    }
    expect(crateBrokenByRam).toBe(true);

    // Direct check that P2 breaking a crate credits p2CratesBroken without crediting P1.
    const { ctx, p2, crates, pickups, nextCrateId } = makePair({ p1X: 200, p2X: 800, seed: 19 });
    const c = spawnPartyCrate(crates, ctx.bounds, ctx.rng, nextCrateId, ctx.events, {
      x: 800,
      tier: 'mystery',
    })!;
    c.y = ctx.bounds.groundY - c.height;
    c.parachute = false;
    stepPartyCrates(crates, ctx.platforms, ctx.bounds, FIXED_DT_MS / 1000, ctx.events);
    expect(damageCrate(ctx, c, 999, p2)).toBe(true);
    expect(ctx.stats.cratesBroken).toBe(0);
    expect(ctx.stats.p2CratesBroken).toBe(1);
    expect(pickups.length).toBe(1);
  });
});

describe('all 14 party pickup effects', () => {
  it('covers all 14 kinds in PARTY_PICKUP_KINDS', () => {
    expect(PARTY_PICKUP_KINDS.length).toBe(14);
    expect(new Set(PARTY_PICKUP_KINDS)).toEqual(
      new Set<PickupKind>([
        'shield_charge',
        'giant_mech',
        'shrink_ray',
        'spring_boots',
        'homing_flock',
        'banana_trap',
        'disco_balls',
        'anvil_rain',
        'swap_blink',
        'party_drone',
        'jackpot_star',
        'repair',
        'overcharge',
        'rapid_fire',
      ]),
    );
  });

  it('shield_charge grants bubble absorbing hit without consuming manual shieldCharges + POP!', () => {
    const { ctx, events, p1, p2 } = makePair();
    p1.shieldCharges = 2;
    events.beginStep();
    applyPartyPickupEffect(ctx, p1, p2, 'shield_charge', p1.x, p1.y);
    expect(p1.shieldCharges).toBe(3);
    expect(p1.partyBubbleTimerMs).toBeGreaterThan(0);

    const hpBefore = p1.hp;
    events.beginStep();
    const res = applyDamageToEntity(ctx, p1, 40, p2, { armorBypass: 0.2 });
    expect(res.blocked).toBe(true);
    expect(res.dealt).toBe(0);
    expect(p1.hp).toBe(hpBefore);
    expect(p1.shieldCharges).toBe(3);
    expect(p1.partyBubbleTimerMs).toBe(0);
    expect(events.getStepEvents().vfx.some((v) => v.type === 'hit_text' && v.text === '彩泡破!')).toBe(true);
  });

  it('giant_mech scales to 1.42, grants 28% dmg reduction, flip/stun immunity, and ram flips opponent', () => {
    const { ctx, events, p1, p2 } = makePair({ p1X: 500, p2X: 540 });
    applyPartyPickupEffect(ctx, p1, p2, 'giant_mech', p1.x, p1.y);
    for (let i = 0; i < 60; i++) {
      stepPartyEntityTimers(ctx, p1, [p1, p2], FIXED_DT_MS);
    }
    expect(p1.sizeScale).toBeCloseTo(1.42, 2);

    const ctrl = makePair({ p1X: 500, p2X: 800 });
    const baseRes = applyDamageToEntity(ctrl.ctx, ctrl.p1, 50, ctrl.p2, {
      stunMs: 400,
      flip: true,
    });
    const giantRes = applyDamageToEntity(ctx, p1, 50, p2, {
      stunMs: 400,
      flip: true,
    });
    expect(giantRes.dealt).toBeLessThan(baseRes.dealt);
    expect(giantRes.dealt / baseRes.dealt).toBeCloseTo(0.72, 1);
    expect(p1.flags.flipped).toBe(false);
    expect(p1.flags.stunnedTimerMs).toBe(0);
    expect(ctx.stats.p2FlippedOpponents).toBe(0);

    // Ramming opponent while giant flips them and counts toward flippedOpponents.
    p1.x = 500;
    p2.x = 532;
    p1.vx = 240;
    p2.vx = 0;
    p1.ramCooldownMs = 0;
    resolveEntityCollisions([p1, p2], null, FIXED_DT_MS / 1000, ctx.bounds, {
      onContactDamage: (atk, def, dmg, kx, ky, _reason, flip) => {
        applyDamageToEntity(ctx, def, dmg, atk, { knockX: kx, knockY: ky, flip });
      },
    });
    expect(p2.flags.flipped).toBe(true);
    expect(ctx.stats.flippedOpponents).toBe(1);
    expect(events.drain().vfx.some((v) => v.type === 'hit_text' && v.text === '巨化暴走!')).toBe(true);
  });

  it('shrink_ray scales opponent to 0.68, outgoing dmg 0.75x, and knockback taken 1.35x', () => {
    const { ctx, p1, p2 } = makePair();
    applyPartyPickupEffect(ctx, p1, p2, 'shrink_ray', p1.x, p1.y);
    for (let i = 0; i < 60; i++) {
      stepPartyEntityTimers(ctx, p2, [p1, p2], FIXED_DT_MS);
    }
    expect(p2.sizeScale).toBeCloseTo(0.68, 2);

    const ctrl = makePair();
    const baseDmg = applyDamageToEntity(ctrl.ctx, ctrl.p1, 40, ctrl.p2, {});
    const shrunkDmg = applyDamageToEntity(ctx, p1, 40, p2, {});
    expect(shrunkDmg.dealt / baseDmg.dealt).toBeCloseTo(0.75, 1);

    ctrl.p2.vx = 0;
    p2.vx = 0;
    applyDamageToEntity(ctrl.ctx, ctrl.p2, 5, ctrl.p1, { knockX: 200 });
    applyDamageToEntity(ctx, p2, 5, p1, { knockX: 200 });
    expect(p2.vx / ctrl.p2.vx).toBeCloseTo(1.35, 1);
  });

  it('spring_boots grants higher jump, extra air jump, and hard landing shockwave BOING!', () => {
    const ctrl = makePair();
    const { ctx, events, p1, p2 } = makePair();
    applyPartyPickupEffect(ctx, p1, p2, 'spring_boots', p1.x, p1.y);

    const baseAirJumps = ctrl.p1.stats.airJumps;
    expect(p1.airJumpsLeft).toBeGreaterThanOrEqual(baseAirJumps + 1);

    tryJump(ctrl.p1, true, false, true, [], ctrl.events, FIXED_DT_MS / 1000);
    tryJump(p1, true, false, true, [], events, FIXED_DT_MS / 1000);
    expect(Math.abs(p1.vy)).toBeGreaterThan(Math.abs(ctrl.p1.vy) * 1.25);
    expect(p1.airJumpsLeft).toBe(baseAirJumps + 1);

    // Extra air jump works.
    p1.jumpInputPrev = false;
    tryJump(p1, true, false, true, [], events, FIXED_DT_MS / 1000);
    expect(p1.airJumpsLeft).toBe(baseAirJumps);

    // Jump pad preserves the spring boots bonus air jump.
    p1.airJumpsLeft = 0;
    p1.vy = 0;
    p1.y = ctx.bounds.groundY - p1.height;
    stepJumpPads(
      [
        {
          id: 'pad_spring',
          x: p1.x - 30,
          y: ctx.bounds.groundY - 4,
          width: 60,
          launchVy: -620,
          compression: 0,
          cooldownRatio: 0,
          cooldownTimerMs: 0,
        },
      ],
      [p1],
      FIXED_DT_MS,
      events,
    );
    expect(p1.vy).toBeLessThan(-500);
    expect(p1.airJumpsLeft).toBe(baseAirJumps + 1);

    // Hard landing shockwave damages nearby enemy and emits BOING!
    p2.x = p1.x + 80;
    p2.y = ctx.bounds.groundY - p2.height;
    const p2HpBefore = p2.hp;
    events.beginStep();
    triggerHardLandingShock(ctx, p1, 460);
    expect(p2.hp).toBeLessThan(p2HpBefore);
    expect(events.getStepEvents().vfx.some((v) => v.type === 'hit_text' && v.text === '弹跳震波!')).toBe(true);
  });

  it('homing_flock spawns 4 party_rocket projectiles', () => {
    const { ctx, p1, p2, projectiles } = makePair();
    applyPartyPickupEffect(ctx, p1, p2, 'homing_flock', p1.x, p1.y);
    const rockets = projectiles.filter((pr) => pr.kind === 'party_rocket');
    expect(rockets.length).toBe(4);
    expect(rockets.every((r) => (r.homingStrength ?? 0) > 0)).toBe(true);
  });

  it('banana_trap spawns 2 traps that slip & flip grounded enemy', () => {
    const { ctx, events, p1, p2, deployables } = makePair({ p1X: 500, p2X: 556 });
    applyPartyPickupEffect(ctx, p1, p2, 'banana_trap', p1.x, p1.y);
    const traps = deployables.filter((d) => d.kind === 'banana_trap');
    expect(traps.length).toBe(2);

    // Settle trap to ground beneath P2.
    for (const trap of traps) {
      trap.y = ctx.bounds.groundY - trap.height;
      trap.grounded = true;
    }
    p2.y = ctx.bounds.groundY - p2.height;
    p2.flags.grounded = true;
    p2.x = traps[1]!.x;

    events.beginStep();
    stepDeployables(ctx, FIXED_DT_MS);
    expect(p2.flags.flipped).toBe(true);
    expect(ctx.stats.flippedOpponents).toBe(1);
    expect(deployables.filter((d) => d.kind === 'banana_trap').length).toBe(1);
    expect(events.getStepEvents().vfx.some((v) => v.type === 'hit_text' && v.text === '香蕉打滑!')).toBe(true);
  });

  it('disco_balls spawns 3 bouncing balls reflecting off walls/ground with party_boing & cooldown', () => {
    const { ctx, events, p1, p2, projectiles } = makePair({ p1X: 640, p2X: 900 });
    applyPartyPickupEffect(ctx, p1, p2, 'disco_balls', p1.x, p1.y);
    const balls = projectiles.filter((pr) => pr.kind === 'disco_ball');
    expect(balls.length).toBe(3);

    // Put ball near right wall moving right and verify reflection + party_boing.
    const ball = balls[0]!;
    ball.x = ctx.bounds.worldWidth - ctx.bounds.wallInset - 2;
    ball.y = 320;
    ball.vx = 520;
    ball.vy = 200;
    events.beginStep();
    stepProjectiles(ctx, FIXED_DT_MS / 1000);
    expect(ball.vx).toBeLessThan(0);
    expect(events.getStepEvents().audio.some((a) => a.type === 'party_boing')).toBe(true);

    // Put ball near ground moving down and verify reflection.
    ball.x = 640;
    ball.y = ctx.bounds.groundY - ball.radius - 2;
    ball.vx = 200;
    ball.vy = 520;
    stepProjectiles(ctx, FIXED_DT_MS / 1000);
    expect(ball.vy).toBeLessThan(0);

    // Verify per-target bounce cooldown prevents double hits on consecutive frames.
    const targetBall = balls[1]!;
    targetBall.x = p2.x - 10;
    targetBall.y = p2.y + p2.height * 0.5;
    targetBall.prevX = targetBall.x;
    targetBall.prevY = targetBall.y;
    targetBall.vx = 400;
    targetBall.vy = 0;
    const hpBefore = p2.hp;
    stepProjectiles(ctx, FIXED_DT_MS / 1000);
    const hpAfterFirst = p2.hp;
    expect(hpAfterFirst).toBeLessThan(hpBefore);
    expect(targetBall.partyBounceCooldowns?.get(p2.id) ?? 0).toBeGreaterThan(100);

    targetBall.x = p2.x;
    targetBall.y = p2.y + p2.height * 0.5;
    targetBall.vx = 400;
    targetBall.vy = 0;
    stepProjectiles(ctx, FIXED_DT_MS / 1000);
    expect(p2.hp).toBe(hpAfterFirst);
  });

  it('anvil_rain spawns 3 party_anvil hovering then slamming with 100T!', () => {
    const { ctx, events, p1, p2, projectiles } = makePair({ p1X: 300, p2X: 700 });
    applyPartyPickupEffect(ctx, p1, p2, 'anvil_rain', p1.x, p1.y);
    const anvils = projectiles.filter((pr) => pr.kind === 'party_anvil');
    expect(anvils.length).toBe(3);
    expect(anvils.every((a) => (a.anvilHoverMs ?? 0) > 0)).toBe(true);

    const startY = anvils[0]!.y;
    stepProjectiles(ctx, FIXED_DT_MS / 1000);
    expect(anvils[0]!.y).toBe(startY); // still hovering

    const p2HpBefore = p2.hp;
    let sawImpactText = false;
    let sawAnvilSfx = false;
    for (let i = 0; i < 120; i++) {
      events.beginStep();
      stepProjectiles(ctx, FIXED_DT_MS / 1000);
      const stepEv = events.getStepEvents();
      if (stepEv.vfx.some((v) => v.type === 'hit_text' && v.text === '100T砸扁!')) sawImpactText = true;
      if (stepEv.audio.some((a) => a.type === 'party_anvil')) sawAnvilSfx = true;
      if (projectiles.length === 0) break;
    }
    expect(sawImpactText).toBe(true);
    expect(sawAnvilSfx).toBe(true);
    expect(p2.hp).toBeLessThan(p2HpBefore);
    expect(ctx.stats.flippedOpponents).toBeGreaterThanOrEqual(1);
  });

  it('swap_blink winds up then safely swaps positions with invulnTimerMs', () => {
    const { ctx, p1, p2 } = makePair({ p1X: 200, p2X: 1080 });
    applyPartyPickupEffect(ctx, p1, p2, 'swap_blink', p1.x, p1.y);
    expect(p1.swapTimerMs).toBeGreaterThan(0);
    expect(p1.x).toBe(200);
    expect(p2.x).toBe(1080);

    for (let i = 0; i < 35; i++) {
      stepPartyEntityTimers(ctx, p1, [p1, p2], FIXED_DT_MS);
    }
    expect(p1.swapTimerMs).toBe(0);
    expect(Math.abs(p1.x - 1080)).toBeLessThan(1);
    expect(Math.abs(p2.x - 200)).toBeLessThan(1);
    expect(p1.flags.invulnTimerMs).toBeGreaterThan(0);
    expect(p2.flags.invulnTimerMs).toBeGreaterThan(0);
    expect(p1.x).toBeGreaterThanOrEqual(ctx.bounds.wallInset);
    expect(p1.x).toBeLessThanOrEqual(ctx.bounds.worldWidth - ctx.bounds.wallInset);
  });

  it('party_drone hovers near owner and shoots projectiles at opponent', () => {
    const { ctx, p1, p2, deployables, projectiles } = makePair({ p1X: 400, p2X: 650 });
    applyPartyPickupEffect(ctx, p1, p2, 'party_drone', p1.x, p1.y);
    const drone = deployables.find((d) => d.kind === 'party_drone');
    expect(drone).toBeDefined();
    for (let i = 0; i < 30; i++) {
      stepDeployables(ctx, FIXED_DT_MS);
    }
    expect(projectiles.some((pr) => pr.ownerId === p1.id)).toBe(true);
    expect(Math.hypot(drone!.x - p1.x, drone!.y - p1.y)).toBeLessThan(120);
  });

  it('jackpot_star heals 25%, grants 3x ammo regen, speed boost, and clears heat', () => {
    const { ctx, p1, p2 } = makePair();
    p1.hp = Math.round(p1.maxHp * 0.4);
    p1.weaponHeat = 0.9;
    p1.ammo = 0;
    const hpBefore = p1.hp;
    applyPartyPickupEffect(ctx, p1, p2, 'jackpot_star', p1.x, p1.y);
    expect(p1.hp).toBe(Math.min(p1.maxHp, hpBefore + Math.round(p1.maxHp * 0.25)));
    expect(p1.jackpotTimerMs).toBeGreaterThan(0);
    expect(p1.weaponHeat).toBe(0);

    // 3x ammo regen comparison.
    const ctrl = makePair();
    ctrl.p1.ammo = 0;
    p1.ammo = 0;
    const dt = Math.round(getEffectiveAmmoRegenMs(p1, 'pvp', true) / 2.5);
    stepAmmoRegen(ctrl.p1, dt, 'pvp', true, false);
    stepAmmoRegen(p1, dt, 'pvp', true, false);
    expect(p1.ammo).toBeGreaterThan(ctrl.p1.ammo);

    // Speed boost comparison.
    applyHorizontalMovement(ctrl.p1, 1, 0.5, true, []);
    applyHorizontalMovement(p1, 1, 0.5, true, []);
    expect(p1.vx).toBeGreaterThan(ctrl.p1.vx * 1.15);
  });

  it('buffers regular-time damage in party mode (0.72x) while keeping sudden death multiplier intact', () => {
    const party = makePair();
    const classic = makePair();
    classic.ctx.partyMode = false;

    const partyNormal = applyDamageToEntity(party.ctx, party.p1, 100, party.p2, {});
    const classicNormal = applyDamageToEntity(classic.ctx, classic.p1, 100, classic.p2, {});
    expect(partyNormal.dealt / classicNormal.dealt).toBeCloseTo(0.72, 1);

    const partySd = makePair();
    partySd.ctx.suddenDeath = true;
    const partySdHit = applyDamageToEntity(partySd.ctx, partySd.p1, 100, partySd.p2, {});
    expect(partySdHit.dealt / classicNormal.dealt).toBeCloseTo(PVP_PARTY_RULES.suddenDeathDamageMult, 1);
  });

  it('repair, overcharge, and rapid_fire apply expected buffs', () => {
    const { ctx, p1, p2 } = makePair();
    p1.hp = Math.round(p1.maxHp * 0.5);
    const hpBefore = p1.hp;
    applyPartyPickupEffect(ctx, p1, p2, 'repair', p1.x, p1.y);
    expect(p1.hp).toBe(Math.min(p1.maxHp, hpBefore + Math.round(p1.maxHp * 0.3)));

    applyPartyPickupEffect(ctx, p1, p2, 'overcharge', p1.x, p1.y);
    expect(p1.flags.overchargeTimerMs).toBeGreaterThan(0);

    applyPartyPickupEffect(ctx, p1, p2, 'rapid_fire', p1.x, p1.y);
    expect(p1.flags.rapidFireTimerMs).toBeGreaterThan(0);
  });
});

describe('rubber-banding & emergency rescue airdrop', () => {
  it('boosts comeback items when trailing >= 25% and excludes jackpot_star when leading >= 25%', () => {
    const { p1, p2 } = makePair();
    const rngBehind = createRng(777);
    p1.hp = Math.round(p1.maxHp * 0.3);
    p2.hp = p2.maxHp;

    const behindCounts = new Map<PickupKind, number>();
    for (let i = 0; i < 600; i++) {
      const k = rollPartyPickupKind(p1, p2, rngBehind);
      behindCounts.set(k, (behindCounts.get(k) ?? 0) + 1);
    }
    const comebackSum =
      (behindCounts.get('jackpot_star') ?? 0) +
      (behindCounts.get('giant_mech') ?? 0) +
      (behindCounts.get('shield_charge') ?? 0) +
      (behindCounts.get('repair') ?? 0) +
      (behindCounts.get('homing_flock') ?? 0) +
      (behindCounts.get('party_drone') ?? 0);
    expect(comebackSum).toBeGreaterThan(350);

    const rngAhead = createRng(888);
    p1.hp = p1.maxHp;
    p2.hp = Math.round(p2.maxHp * 0.3);
    let jackpotCountWhenAhead = 0;
    for (let i = 0; i < 600; i++) {
      if (rollPartyPickupKind(p1, p2, rngAhead) === 'jackpot_star') {
        jackpotCountWhenAhead += 1;
      }
    }
    expect(jackpotCountWhenAhead).toBe(0);
  });

  it('triggers emergency rescue airdrop once per fighter per round below 30% HP', () => {
    const session = createGameSession();
    session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!), // railgun for reliable hits
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      skipCountdown: true,
      seed: 515,
    });

    let rescueTexts = 0;
    for (let i = 0; i < 1800; i++) {
      session.step(
        FIXED_DT_MS,
        { ...createNeutralInput(), aimAngle: 0, firePrimary: true },
        createNeutralInput(),
      );
      const drained = session.drainEvents();
      rescueTexts += drained.vfx.filter((v) => v.type === 'hit_text' && v.text === '救援空投!').length;
      if (session.isFinished()) break;
    }

    expect(rescueTexts).toBeGreaterThanOrEqual(1);
    expect(rescueTexts).toBeLessThanOrEqual(2);
  });
});

describe('5 party events & BO3 round reset', () => {
  it('activates airdrop_bonanza, moon_bounce (gravityScale 0.58), barrel_fiesta, and turbo_mayhem', () => {
    // 1) airdrop_bonanza spawns 3 overflow crates (2 mystery + 1 golden)
    const bonanzaSeed = findSeedForFirstEvent('airdrop_bonanza');
    const sBonanza = createGameSession();
    sBonanza.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: bonanzaSeed,
    });
    const framesToEvent1 = Math.ceil((90000 - PARTY_EVENT_1_THRESHOLD_MS + 200) / FIXED_DT_MS);
    const snapB = stepSessionFrames(sBonanza, framesToEvent1);
    expect(snapB.partyEvent?.id).toBe('airdrop_bonanza');
    expect(snapB.crates.some((c) => c.tier === 'golden')).toBe(true);
    expect(snapB.crates.length).toBeGreaterThanOrEqual(3);

    // 2) moon_bounce sets gravityScale to 0.58
    const moonSeed = findSeedForFirstEvent('moon_bounce');
    const sMoon = createGameSession();
    sMoon.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: moonSeed,
    });
    const snapM = stepSessionFrames(sMoon, framesToEvent1);
    expect(snapM.partyEvent?.id).toBe('moon_bounce');
    expect(snapM.gravityScale).toBeCloseTo(0.58, 2);

    // 3) barrel_fiesta spawns barrels that detonate symmetrically
    const barrelSeed = findSeedForFirstEvent('barrel_fiesta');
    const sBarrel = createGameSession();
    sBarrel.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: barrelSeed,
    });
    const snapF = stepSessionFrames(sBarrel, framesToEvent1);
    expect(snapF.partyEvent?.id).toBe('barrel_fiesta');
    expect((snapF.props ?? []).filter((p) => p.kind === 'barrel').length).toBeGreaterThanOrEqual(3);

    // Direct barrel detonation test verifies barrels detonate symmetrically in party mode.
    const { ctx, p1, p2, props, nextPropId } = makePair({ p1X: 360, p2X: 430, seed: 33 });
    spawnBarrelFiestaProps(props, ctx.bounds, ctx.rng, nextPropId);
    expect(props.length).toBeGreaterThanOrEqual(3);
    const nearBarrel = props[0]!;
    nearBarrel.x = p1.x + 10;
    nearBarrel.y = ctx.bounds.groundY - nearBarrel.height;
    nearBarrel.hp = PARTY_BARREL_HP;
    nearBarrel.chainDetonateTimerMs = 10;
    const p1HpBefore = p1.hp;
    const p2HpBefore = p2.hp;
    stepPartyProps(ctx, props, [], [], [p1, p2], FIXED_DT_MS / 1000, FIXED_DT_MS);
    expect(nearBarrel.alive).toBe(false);
    expect(p1.hp).toBeLessThan(p1HpBefore);
    expect(p2.hp).toBeLessThan(p2HpBefore);

    // 4) turbo_mayhem locks heat at 0 and grants 3x regen
    const turboSeed = findSeedForFirstEvent('turbo_mayhem');
    const sTurbo = createGameSession();
    sTurbo.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[2]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: turboSeed,
    });
    const snapT = stepSessionFrames(sTurbo, framesToEvent1);
    expect(snapT.partyEvent?.id).toBe('turbo_mayhem');
    const snapTFire = stepSessionFrames(sTurbo, 20, { ...createNeutralInput(), firePrimary: true });
    expect(snapTFire.entities[0]!.weaponHeat).toBe(0);

    const { ctx: tCtx, p1: tp1 } = makePair();
    tCtx.turboMayhemActive = true;
    tp1.weaponHeat = 0.85;
    stepEntityTimers(tCtx, tp1, FIXED_DT_MS);
    expect(tp1.weaponHeat).toBe(0);
    const normalPair = makePair();
    normalPair.p1.ammo = 0;
    tp1.ammo = 0;
    const regenDt = Math.round(getEffectiveAmmoRegenMs(tp1, 'pvp', true) / 2.5);
    stepAmmoRegen(normalPair.p1, regenDt, 'pvp', true, false);
    stepAmmoRegen(tp1, regenDt, 'pvp', true, true);
    expect(tp1.ammo).toBeGreaterThan(normalPair.p1.ammo);
  });

  it('activates finale_frenzy when entering sudden death', () => {
    const session = createGameSession();
    session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      skipCountdown: true,
      seed: 606,
    });

    const framesTo90s = Math.ceil(90200 / FIXED_DT_MS);
    const snap = stepSessionFrames(session, framesTo90s);
    expect(snap.suddenDeath).toBe(true);
    expect(snap.partyEvent?.id).toBe('finale_frenzy');
  });

  it('resets all party entities, events, gravity, props, crates, pickups, and deployables on BO3 next round', () => {
    const moonSeed = findSeedForFirstEvent('moon_bounce');
    const session = createGameSession();
    session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'local2p',
      pvpRuleMode: 'party',
      pvpBestOf: 3,
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!),
      opponentBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[1]!),
      skipCountdown: true,
      seed: moonSeed,
    });

    // Advance into moon_bounce so gravityScale !== 1 and crates exist, then KO P2.
    stepSessionFrames(session, Math.ceil((90000 - PARTY_EVENT_1_THRESHOLD_MS + 200) / FIXED_DT_MS));
    expect(session.getSnapshot().gravityScale).toBeCloseTo(0.58, 2);

    let switchedToRound2 = false;
    for (let i = 0; i < 3600; i++) {
      const snap = session.getSnapshot();
      const p1 = snap.entities[0]!;
      const p2 = snap.entities[1]!;
      const aimAngle = Math.atan2(p2.y - p1.y, p2.x - p1.x);
      session.step(
        FIXED_DT_MS,
        { ...createNeutralInput(), right: p2.x - p1.x > 160, aimAngle, firePrimary: true },
        createNeutralInput(),
      );
      const after = session.getSnapshot();
      if ((after.roundNumber ?? 1) === 2) {
        switchedToRound2 = true;
        expect(after.crates.length).toBe(0);
        expect(after.pickups.length).toBe(0);
        expect((after.props ?? []).length).toBe(0);
        expect((after.deployables ?? []).length).toBe(0);
        expect(after.partyEvent).toBeNull();
        expect(after.gravityScale).toBe(1);
        for (const ent of after.entities) {
          expect(ent.sizeScale ?? 1).toBe(1);
          expect(ent.flags.partyBubbleTimerMs ?? 0).toBe(0);
          expect(ent.flags.giantTimerMs ?? 0).toBe(0);
          expect(ent.flags.shrunkTimerMs ?? 0).toBe(0);
          expect(ent.flags.springBootsTimerMs ?? 0).toBe(0);
          expect(ent.flags.jackpotTimerMs ?? 0).toBe(0);
          expect(ent.flags.swapTimerMs ?? 0).toBe(0);
        }
        break;
      }
      if (session.isFinished()) break;
    }

    expect(switchedToRound2).toBe(true);
  });
});

describe('AI party awareness', () => {
  it('normal+ chases valuable pickup, jumps over banana_trap, sidesteps anvil; rookie ignores distant crate', () => {
    const { ctx, p1, p2 } = makePair({ p1X: 200, p2X: 600, seed: 99 });
    p1.flags.grounded = true;
    p2.flags.grounded = true;

    // 1) Normal AI chases jackpot_star pickup to the right (even with opponent to the left).
    const jackpot: RuntimePickup = {
      id: 'pk_jackpot',
      kind: 'jackpot_star',
      x: 820,
      y: ctx.bounds.groundY - 19,
      vy: 0,
      radius: 19,
      value: 1,
      bobPhase: 0,
      lifeRatio: 1,
      grounded: true,
      ageMs: 0,
      maxLifeMs: 16000,
      standingPlatformIdx: -1,
    };
    const normalChase = computeAiInput(
      p2,
      p1,
      [],
      [],
      'normal',
      FIXED_DT_MS,
      createRng(1),
      [],
      [],
      [],
      [],
      [jackpot],
      [],
    );
    expect(normalChase.right).toBe(true);

    // 2) Normal AI jumps over hostile banana_trap ahead.
    const banana: RuntimeDeployable = {
      id: 'trap_1',
      ownerId: p1.id,
      team: p1.team,
      kind: 'banana_trap',
      x: p2.x + 60,
      y: ctx.bounds.groundY - 22,
      width: 30,
      height: 22,
      hp: 20,
      maxHp: 20,
      aimAngle: 0,
      muzzleFlash: 0,
      lifeRatio: 1,
      alive: true,
      levelTier: 0,
      ageMs: 0,
      maxLifeMs: 18000,
      fireCooldownMs: 0,
      missileCooldownMs: 0,
      vy: 0,
      grounded: true,
      hitFlash: 0,
      damage: 10,
      range: 0,
      detonated: false,
      ownerIsPlayer: true,
    };
    const normalJumpTrap = computeAiInput(
      p2,
      p1,
      [],
      [],
      'normal',
      FIXED_DT_MS,
      createRng(2),
      [],
      [],
      [],
      [],
      [jackpot],
      [banana],
    );
    expect(normalJumpTrap.jump).toBe(true);

    // 3) Normal AI sidesteps incoming party_anvil directly overhead.
    const anvil: RuntimeProjectile = {
      id: 'anvil_1',
      ownerId: p1.id,
      sourceRefId: p1.id,
      team: p1.team,
      ownerTeam: p1.team,
      kind: 'party_anvil',
      x: p2.x - 10,
      y: 120,
      prevX: p2.x - 10,
      prevY: 120,
      vx: 0,
      vy: 0,
      radius: 20,
      angle: Math.PI * 0.5,
      damage: 24,
      blastRadius: 135,
      color: '#3f4956',
      ageMs: 0,
      maxLifeMs: 4200,
      piercing: false,
      gravityScale: 0,
      anvilHoverMs: 400,
      anvilTargetX: p2.x - 10,
      anvilGroundY: ctx.bounds.groundY,
      hitIds: new Set<string>(),
      armorBypass: 0.35,
      knockback: 260,
      pullForce: 0,
    };
    const normalDodge = computeAiInput(
      p2,
      p1,
      [anvil],
      [],
      'normal',
      FIXED_DT_MS,
      createRng(3),
    );
    expect(normalDodge.right).toBe(true);

    // 4) Rookie AI ignores distant crate and moves toward opponent instead.
    const distantCrate: RuntimeCrate = {
      id: 'crate_far',
      x: 840,
      y: ctx.bounds.groundY - 46,
      width: 46,
      height: 46,
      hp: 30,
      maxHp: 30,
      hitFlash: 0,
      dropHint: 'mystery',
      vy: 0,
      grounded: true,
      standingPlatformIdx: -1,
      tier: 'golden',
      parachute: false,
    };
    const rookie = makePair({ p1X: 200, p2X: 600, seed: 5 }).p2;
    const rookieInput = computeAiInput(
      rookie,
      p1,
      [],
      [],
      'rookie',
      FIXED_DT_MS,
      createRng(4),
      [],
      [],
      [],
      [distantCrate],
      [],
      [],
    );
    expect(rookieInput.left).toBe(true);
    expect(rookieInput.right).toBe(false);
  });
});

describe('full-match party fuzz soak across all 5 PVP arenas', () => {
  const arenaIds: PvpArenaId[] = PVP_ARENAS.map((a) => a.id);

  it('completes cleanly on all 5 arenas with zero NaN/Infinity, wall bounds intact, and wire payload < 64KB', () => {
    let peakBytes = 0;
    let peakArena = '';
    const MAX_WIRE_BYTES = 64 * 1024;

    for (let idx = 0; idx < arenaIds.length; idx++) {
      const arenaId = arenaIds[idx]!;
      const bp1 = cloneBlueprint(PRESET_BLUEPRINTS[idx % PRESET_BLUEPRINTS.length]!);
      const bp2 = cloneBlueprint(PRESET_BLUEPRINTS[(idx + 2) % PRESET_BLUEPRINTS.length]!);
      const session = createGameSession();
      session.start({
        mode: 'pvp',
        pvpArenaId: arenaId,
        pvpOpponentType: 'ai',
        aiDifficulty: 'hard',
        pvpRuleMode: 'party',
        playerBlueprint: bp1,
        opponentBlueprint: bp2,
        skipCountdown: true,
        seed: 1000 + idx * 97,
      });

      const rng = createRng(7000 + idx * 31);
      const maxFrames = Math.ceil(115000 / FIXED_DT_MS);
      for (let frame = 0; frame < maxFrames; frame++) {
        const snapPre = session.getSnapshot();
        const p1 = snapPre.entities[0]!;
        const p2 = snapPre.entities[1]!;
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const target = snapPre.pickups[0] ?? snapPre.crates[0] ?? null;
        const moveX = target ? target.x - p1.x : Math.abs(dx) > 220 ? dx : rng() < 0.5 ? -dx : dx;
        const p1Input = {
          ...createNeutralInput(),
          left: moveX < -12,
          right: moveX > 12,
          jump: frame % 55 === 0 || (target !== null && target.y < p1.y - 40 && frame % 18 === 0),
          aimAngle: Math.atan2(dy, dx),
          aimX: p2.x,
          aimY: p2.y + p2.height * 0.45,
          firePrimary: frame % 3 !== 0,
          fireSecondary: Math.abs(dx) < 160 && frame % 20 === 0,
          shield: frame % 170 === 0,
        };

        const snap = session.step(FIXED_DT_MS, p1Input);
        const drained = session.drainEvents();

        for (const ent of snap.entities) {
          expect(Number.isFinite(ent.x)).toBe(true);
          expect(Number.isFinite(ent.y)).toBe(true);
          expect(Number.isFinite(ent.vx)).toBe(true);
          expect(Number.isFinite(ent.vy)).toBe(true);
          expect(Number.isFinite(ent.hp)).toBe(true);
          expect(ent.x).toBeGreaterThanOrEqual(snap.wallInset - 2);
          expect(ent.x).toBeLessThanOrEqual(snap.worldWidth - snap.wallInset + 2);
        }

        if (frame % 2 === 0 || session.isFinished()) {
          const wire = toWireFrame(snap, drained.vfx, drained.audio);
          const json = JSON.stringify(wire);
          const bytes = Buffer.byteLength(json, 'utf8');
          if (bytes > peakBytes) {
            peakBytes = bytes;
            peakArena = arenaId;
          }
          expect(bytes).toBeLessThan(MAX_WIRE_BYTES);
          // Round-trip sanity check on every sampled peak/party frame.
          const rebuilt = buildSnapshotFromWire(arenaId, bp1, bp2, wire, 'party');
          expect(rebuilt.rules.pvpRuleMode).toBe('party');
        }

        if (session.isFinished()) break;
      }

      expect(session.isFinished()).toBe(true);
    }

    console.log(`[pvp_party fuzz] peak WireFramePayload = ${peakBytes} bytes (arena=${peakArena})`);
    expect(peakBytes).toBeLessThan(MAX_WIRE_BYTES);
  }, 30000);
});
