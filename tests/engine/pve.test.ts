import { describe, expect, it } from 'vitest';
import {
  PRESET_BLUEPRINTS,
  PVE_RULES,
  cloneBlueprint,
  createNeutralInput,
  getPveStage,
  rollSecretDoorSpawn,
  type PveStageId,
} from '@shared/index';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import { getEffectiveAmmoRegenMs } from '@engine/weapons';
import { createRuntimeEntity } from '@engine/runtime';

function findSeedWithDoorInZone(stageId: PveStageId, targetZone: number): number {
  for (let seed = 1; seed <= 100; seed++) {
    const s = createGameSession();
    const snap = s.start({
      mode: 'pve',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      pveStageId: stageId,
      seed,
    });
    if (snap.secretDoor && snap.secretDoor.zoneIndex === targetZone) {
      return seed;
    }
  }
  throw new Error(`Could not find seed with secret door in zone ${targetZone}`);
}

function stepFrames(session: ReturnType<typeof createGameSession>, frames: number, input = createNeutralInput()) {
  for (let i = 0; i < frames; i++) {
    session.step(FIXED_DT_MS, input);
    if (session.isFinished()) break;
  }
  return session.getSnapshot();
}

describe('PVE side-scrolling campaign', () => {
  it('enforces PVE rules: short ammo regen, reserve ammo consumption, no shield, no time limit', () => {
    const bp = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
    const rtPve = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 180,
      groundY: 604,
      facing: 1,
      reserveAmmo: bp.hullId ? 24 : 24,
      maxShieldCharges: 0,
    });
    expect(getEffectiveAmmoRegenMs(rtPve, 'pve')).toBeLessThan(getEffectiveAmmoRegenMs(rtPve, 'pvp'));

    const session = createGameSession();
    const startSnap = session.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: 'ruins',
      seed: 12,
    });

    const p1Start = startSnap.entities[0]!;
    expect(startSnap.timeRemainingMs).toBe(0);
    expect(startSnap.rules.timeLimitSec).toBe(0);
    expect(startSnap.rules.hasShield).toBe(false);
    expect(p1Start.maxShieldCharges).toBe(0);
    expect(p1Start.shieldCharges).toBe(0);
    expect(p1Start.reserveAmmo).toBe(p1Start.maxAmmo * PVE_RULES.startingReserveMags);

    // Pressing shield in PVE does nothing.
    stepFrames(session, 5, { ...createNeutralInput(), shield: true });
    expect(session.getSnapshot().entities[0]!.flags.shielding).toBe(false);

    // Fire primary and verify reserveAmmo decreases when regenerating.
    const initialReserve = session.getSnapshot().entities[0]!.reserveAmmo;
    stepFrames(session, 45, { ...createNeutralInput(), aimAngle: 0, firePrimary: true });
    // Stop firing and allow regen to pull from reserve.
    stepFrames(session, 80, createNeutralInput());
    const afterRegen = session.getSnapshot().entities[0]!;
    expect(afterRegen.reserveAmmo).toBeLessThan(initialReserve);
  });

  it('spawns random secret doors in Zone 0 or Zone 1 based on injectable seed/rng', () => {
    const stage = getPveStage('ruins');
    const seenZones = new Set<number>();
    for (let seed = 1; seed <= 30; seed++) {
      const s = createGameSession();
      const snap = s.start({
        mode: 'pve',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pveStageId: 'ruins',
        seed,
      });
      if (snap.secretDoor) {
        expect([0, 1]).toContain(snap.secretDoor.zoneIndex);
        seenZones.add(snap.secretDoor.zoneIndex);
      }
    }
    expect(seenZones.has(0)).toBe(true);
    expect(seenZones.has(1)).toBe(true);

    // Deterministic rollSecretDoorSpawn honors spawnChance.
    expect(rollSecretDoorSpawn(stage, () => 0.99)).toBeNull();
    expect(rollSecretDoorSpawn(stage, () => 0.05)?.zoneIndex).toBe(0);
  });

  it('allows entering boss directly via shoot-to-break, E-key interact, and triggerSecretDoor()', () => {
    const doorSeed = findSeedWithDoorInZone('ruins', 0);

    // Method 1: triggerSecretDoor API.
    {
      const s = createGameSession();
      s.start({
        mode: 'pve',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pveStageId: 'ruins',
        seed: doorSeed,
      });
      s.drainEvents();
      expect(s.triggerSecretDoor()).toBe(true);
      const snap = s.getSnapshot();
      const evts = s.drainEvents();
      expect(snap.isBossZone).toBe(true);
      expect(snap.boss).not.toBeNull();
      expect(snap.boss?.id).toBe('iron_jaw');
      expect(snap.stats.usedSecretDoor).toBe(true);
      expect(evts.audio.some((a) => a.type === 'door_open')).toBe(true);
      expect(evts.audio.some((a) => a.type === 'boss_warning')).toBe(true);
      // Calling again in boss zone returns false.
      expect(s.triggerSecretDoor()).toBe(false);
    }

    // Method 2: Walk near secret door (shooting/jumping past enemies) and press interact (E key).
    {
      const s = createGameSession();
      const start = s.start({
        mode: 'pve',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!), // bastion heavy armor
        pveStageId: 'ruins',
        seed: doorSeed,
      });
      const door = start.secretDoor!;
      const doorCenter = door.x + door.width * 0.5;
      const doorBottom = door.y + door.height;
      for (let i = 0; i < 600; i++) {
        const snap = s.getSnapshot();
        if (snap.isBossZone) break;
        const p1 = snap.entities.find((e) => e.isPlayer)!;
        if (!p1.alive) break;
        const dx = doorCenter - p1.x;
        const aboveDoor = p1.y + p1.height < doorBottom - 40;
        const near = Math.abs(dx) <= 95 && !aboveDoor;
        s.step(FIXED_DT_MS, {
          ...createNeutralInput(),
          right: dx > 16,
          left: dx < -16,
          down: aboveDoor && Math.abs(dx) <= 140,
          jump:
            (aboveDoor && Math.abs(dx) <= 140 && p1.flags.grounded && i % 6 === 0) ||
            (!aboveDoor && i % 42 === 0),
          interact: near && i % 2 === 0,
        });
      }
      const after = s.getSnapshot();
      expect(after.entities.find((e) => e.isPlayer)?.alive).toBe(true);
      expect(after.isBossZone).toBe(true);
      expect(after.stats.usedSecretDoor).toBe(true);
    }

    // Method 3: Shoot secret door lock until HP hits 0 (verifies pause guard + hp/maxHp/hitFlash snapshot + hitIds dedup).
    {
      const s = createGameSession();
      const bp = cloneBlueprint(PRESET_BLUEPRINTS[3]!); // railgun high damage
      const start = s.start({
        mode: 'pve',
        playerBlueprint: bp,
        pveStageId: 'ruins',
        seed: doorSeed,
      });
      expect(start.secretDoor?.maxHp).toBeGreaterThan(0);
      expect(start.secretDoor?.hp).toBe(start.secretDoor?.maxHp);
      s.pause();
      expect(s.triggerSecretDoor()).toBe(false);
      s.resume();

      const door = start.secretDoor!;
      const doorCenter = door.x + door.width * 0.5;
      const doorMidY = door.y + door.height * 0.5;

      let sawDamagedState = false;
      for (let i = 0; i < 500; i++) {
        const snap = s.getSnapshot();
        if (snap.isBossZone) break;
        if (snap.secretDoor && (snap.secretDoor.hp ?? 0) < (snap.secretDoor.maxHp ?? 0)) {
          sawDamagedState = true;
        }
        const p1 = snap.entities.find((e) => e.isPlayer)!;
        const aimAngle = Math.atan2(doorMidY - (p1.y + p1.height * 0.45), doorCenter - p1.x);
        s.step(FIXED_DT_MS, {
          ...createNeutralInput(),
          aimAngle,
          firePrimary: true,
        });
      }
      const after = s.getSnapshot();
      expect(sawDamagedState || after.isBossZone).toBe(true);
      expect(after.isBossZone).toBe(true);
      expect(after.stats.usedSecretDoor).toBe(true);
    }
  });

  it('breaks supply crates, drops pickups, clears zones with GO! unlock, progresses 3 zones, and defeats multi-phase boss', () => {
    const s = createGameSession();
    // Use fast railgun + hover jet so scripted bot clears all 3 zones + multi-phase boss quickly.
    const bp = {
      ...cloneBlueprint(PRESET_BLUEPRINTS[3]!),
      primaryId: 'primary_railgun' as const,
      chassisId: 'chassis_hover_jet' as const,
    };
    const startSnap = s.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: 'ruins',
      seed: 101,
    });
    const crateCountStart = startSnap.crates.length;
    expect(crateCountStart).toBeGreaterThan(0);

    // Ensure at least one crate is destroyed by shooting it directly.
    const firstCrate = startSnap.crates[0]!;
    for (let i = 0; i < 90; i++) {
      const snap = s.getSnapshot();
      if (snap.crates.length < crateCountStart) break;
      const p1 = snap.entities.find((e) => e.isPlayer)!;
      const angle = Math.atan2(firstCrate.y + firstCrate.height * 0.5 - (p1.y + p1.height * 0.4), firstCrate.x - p1.x);
      s.step(FIXED_DT_MS, { ...createNeutralInput(), aimAngle: angle, firePrimary: true });
    }
    expect(s.getSnapshot().stats.cratesBroken).toBeGreaterThanOrEqual(1);
    expect(s.getSnapshot().pickups.length).toBeGreaterThanOrEqual(1);

    // Collect the dropped pickup by walking toward it (drop through one-way ramp when grounded above it).
    for (let i = 0; i < 200; i++) {
      const snap = s.getSnapshot();
      if (snap.stats.pickupsCollected > 0 || snap.pickups.length === 0) break;
      const p1 = snap.entities.find((e) => e.isPlayer)!;
      const pk = snap.pickups[0]!;
      const pickupBelow = pk.y > p1.y + p1.height + 12;
      s.step(FIXED_DT_MS, {
        ...createNeutralInput(),
        right: pk.x > p1.x + 6,
        left: pk.x < p1.x - 6,
        down: pickupBelow,
        jump: pickupBelow && p1.flags.grounded && i % 6 === 0,
      });
    }
    expect(s.getSnapshot().stats.pickupsCollected).toBeGreaterThanOrEqual(1);

    // Scripted player fights through zones via clear + advance arrow until victory or defeat.
    const s2 = createGameSession();
    // Pick a seed with no secret door to exercise the full 3-zone normal path into the boss room.
    let noDoorSeed = 1;
    for (let k = 1; k <= 200; k++) {
      const probe = createGameSession();
      const ps = probe.start({ mode: 'pve', playerBlueprint: bp, pveStageId: 'ruins', seed: k });
      if (!ps.secretDoor) {
        noDoorSeed = k;
        break;
      }
    }

    const sturdyBp = {
      ...cloneBlueprint(PRESET_BLUEPRINTS[0]!),
      primaryId: 'primary_railgun' as const,
      chassisId: 'chassis_quad_leg' as const,
    };
    s2.start({
      mode: 'pve',
      playerBlueprint: sturdyBp,
      pveStageId: 'ruins',
      seed: noDoorSeed,
    });

    const sawPhases = new Set<number>();
    let sawAdvanceArrow = false;
    let enteredBoss = false;

    for (let i = 0; i < 16800; i++) {
      const snap = s2.getSnapshot();
      if (s2.isFinished()) break;
      if (snap.advanceArrowVisible) sawAdvanceArrow = true;
      if (snap.isBossZone && snap.boss) {
        enteredBoss = true;
        sawPhases.add(snap.boss.phase);
      }

      const p1 = snap.entities.find((e) => e.isPlayer)!;
      const input = createNeutralInput();
      input.overdrive = (p1.overdriveGauge ?? 0) >= 100;

      // Grab repair or close buff pickups when safe (never walk blind into active Boss attacks).
      const repair = snap.pickups.find((p) => p.kind === 'repair');
      const closeBuff = snap.pickups.find(
        (p) => (p.kind === 'overcharge' || p.kind === 'rapid_fire') && Math.abs(p.x - p1.x) < 260,
      );
      if (snap.isBossZone && snap.boss && snap.boss.alive) {
        const b = snap.boss;
        const dx = b.x - p1.x;
        input.aimAngle = Math.atan2(b.weakPointY - (p1.y + p1.height * 0.4), b.weakPointX - p1.x);
        input.firePrimary = true;
        const bossDangerous =
          b.attackState === 'charge' ||
          b.attackState === 'slam' ||
          snap.projectiles.some((pr) => pr.team !== 'player' && Math.abs(pr.x - p1.x) < 180);
        if (repair && p1.hp < p1.maxHp * 0.85 && !bossDangerous && Math.abs(repair.x - b.x) > 150) {
          input.right = repair.x > p1.x + 8;
          input.left = repair.x < p1.x - 8;
          input.down = repair.y > p1.y + p1.height + 12;
          input.jump = repair.y > p1.y + p1.height + 12 && p1.flags.grounded && i % 6 === 0;
        } else if (Math.abs(dx) < 340) {
          if (dx > 0 && p1.x > 140) {
            input.left = true;
          } else if (dx <= 0 && p1.x < 1140) {
            input.right = true;
          } else {
            input.jump = i % 18 < 11;
            input.dash = (p1.dashCooldownProgress ?? 0) >= 1;
            input.right = p1.x <= 140;
            input.left = p1.x >= 1140;
          }
        } else if (Math.abs(dx) > 580) {
          input.right = dx > 0;
          input.left = dx <= 0;
        }
        if (bossDangerous) {
          input.jump = i % 24 < 10;
          if (b.attackState === 'charge' && Math.abs(dx) < 220 && (p1.dashCooldownProgress ?? 0) >= 1) {
            input.dash = true;
          }
        }
      } else if (repair && p1.hp < p1.maxHp * 0.9) {
        input.right = repair.x > p1.x + 8;
        input.left = repair.x < p1.x - 8;
        input.down = repair.y > p1.y + p1.height + 12;
        input.jump = repair.y > p1.y + p1.height + 12 && p1.flags.grounded && i % 6 === 0;
      } else if (closeBuff) {
        input.right = closeBuff.x > p1.x + 8;
        input.left = closeBuff.x < p1.x - 8;
      } else {
        const enemies = snap.entities.filter((e) => e.team === 'enemy' && e.alive);
        const bunkers = (snap.props ?? []).filter(
          (p) => p.alive && (p.kind === 'bunker_mg' || p.kind === 'bunker_mortar'),
        );
        const targets: Array<{ x: number; cy: number }> = [
          ...enemies.map((e) => ({ x: e.x, cy: e.y + e.height * 0.4 })),
          ...bunkers.map((b) => ({ x: b.x + b.width * 0.5, cy: b.y + b.height * 0.5 })),
        ];
        if (targets.length > 0) {
          const target = targets.sort((a, b) => Math.abs(a.x - p1.x) - Math.abs(b.x - p1.x))[0]!;
          const dx = target.x - p1.x;
          input.aimAngle = Math.atan2(target.cy - (p1.y + p1.height * 0.4), dx);
          input.firePrimary = true;
          input.fireSecondary = Math.abs(dx) < 130;
          if (Math.abs(dx) > 520 || p1.x < 320) {
            input.right = dx > 0 || p1.x < 320;
            input.left = dx <= 0 && p1.x >= 320;
          } else if (Math.abs(dx) < 280) {
            input.left = dx > 0;
            input.right = dx <= 0;
          }
          // Prefer shooting explosive barrels seated near bunkers/enemies for bonus blast damage.
          const nearbyBarrel = (snap.props ?? []).find(
            (pr) =>
              pr.alive &&
              pr.kind === 'barrel' &&
              Math.abs(pr.x + pr.width * 0.5 - target.x) < 130 &&
              Math.abs(pr.y + pr.height * 0.5 - target.cy) < 100 &&
              Math.abs(pr.x + pr.width * 0.5 - p1.x) > 170,
          );
          if (nearbyBarrel) {
            input.aimAngle = Math.atan2(
              nearbyBarrel.y + nearbyBarrel.height * 0.5 - (p1.y + p1.height * 0.4),
              nearbyBarrel.x + nearbyBarrel.width * 0.5 - p1.x,
            );
          }
          const fallingMortar = snap.projectiles.find(
            (pr) => pr.team !== 'player' && pr.kind === 'mortar' && pr.vy > 0 && Math.abs(pr.x - p1.x) < 135,
          );
          if (fallingMortar) {
            input.left = fallingMortar.x >= p1.x && p1.x > 180;
            input.right = !input.left;
          }
          if (
            snap.hazards.some((h) => h.active && Math.abs(p1.x - (h.x + h.width * 0.5)) < h.width) ||
            snap.projectiles.some((pr) => pr.team !== 'player' && pr.kind !== 'mortar' && Math.abs(pr.x - p1.x) < 220) ||
            (snap.props ?? []).some(
              (pr) => pr.alive && pr.kind === 'barricade' && Math.abs(pr.x + pr.width * 0.5 - p1.x) < 140,
            )
          ) {
            input.jump = i % 18 < 9;
          }
        } else if (snap.advanceArrowVisible) {
          input.right = true;
          input.aimAngle = 0;
          input.jump =
            snap.hazards.some((h) => h.active && Math.abs(p1.x - (h.x + h.width * 0.5)) < h.width) ||
            (snap.props ?? []).some(
              (pr) => pr.alive && pr.kind === 'barricade' && Math.abs(pr.x + pr.width * 0.5 - p1.x) < 95,
            );
        }
      }

      s2.step(FIXED_DT_MS, input);
    }

    const finalSnap = s2.getSnapshot();
    expect(sawAdvanceArrow).toBe(true);
    expect({ enteredBoss, zoneIndex: finalSnap.zoneIndex, phase: finalSnap.phase, hp: finalSnap.entities[0]?.hp }).toEqual(
      expect.objectContaining({ enteredBoss: true }),
    );
    expect(finalSnap.stats.enemiesDestroyed).toBeGreaterThanOrEqual(8);
    expect(sawPhases.size).toBeGreaterThanOrEqual(2);
    expect(finalSnap.phase).toBe('victory');
    expect(finalSnap.winner).toBe('player');
    expect(finalSnap.endReason).toBe('boss_defeated');
    expect(finalSnap.stats.bossDefeated).toBe(true);
    expect(finalSnap.stats.scrapEarned).toBeGreaterThan(0);
    expect(['S', 'A', 'B', 'C']).toContain(finalSnap.stats.grade);
    expect(finalSnap.stats.score ?? 0).toBeGreaterThan(0);
  });

  it('transitions boss across multiple phases (1 -> 2 -> 3) and ends in victory when killed', () => {
    const s = createGameSession();
    const bp = cloneBlueprint(PRESET_BLUEPRINTS[3]!); // railgun
    s.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: 'ruins',
      seed: 1,
    });
    // Jump directly to boss room via secret door trigger.
    s.triggerSecretDoor();

    const phasesSeen = new Set<number>();
    let victoryReached = false;
    for (let i = 0; i < 6000; i++) {
      const snap = s.getSnapshot();
      if (snap.boss) phasesSeen.add(snap.boss.phase);
      if (snap.phase === 'victory') {
        victoryReached = true;
        break;
      }
      if (snap.phase === 'defeat') break;

      const p1 = snap.entities.find((e) => e.isPlayer)!;
      const boss = snap.boss!;
      const dx = boss.x - p1.x;
      // Dodge-kiting bot with railgun firing every cooldown, using overdrive & dash cleanly.
      const input = createNeutralInput();
      input.aimAngle = Math.atan2(boss.weakPointY - (p1.y + p1.height * 0.4), boss.weakPointX - p1.x);
      input.firePrimary = true;
      input.overdrive = (p1.overdriveGauge ?? 0) >= 100;
      const nearProj = snap.projectiles.some(
        (pr) => pr.team !== 'player' && Math.hypot(pr.x - p1.x, pr.y - (p1.y + p1.height * 0.5)) < 175,
      );
      if (Math.abs(dx) < 340) {
        if (dx > 0 && p1.x > 140) {
          input.left = true;
        } else if (dx <= 0 && p1.x < 1140) {
          input.right = true;
        } else {
          // Corner escape: jump & dash across boss.
          input.jump = i % 18 < 11;
          input.dash = (p1.dashCooldownProgress ?? 0) >= 1;
          input.right = p1.x <= 140;
          input.left = p1.x >= 1140;
        }
      } else if (p1.x < 160) {
        input.right = true;
      } else if (p1.x > 1050) {
        input.left = true;
      }
      if (
        nearProj ||
        boss.attackState === 'charge' ||
        boss.attackState === 'slam' ||
        boss.attackState === 'barrage'
      ) {
        input.jump = i % 22 < 10;
        if (boss.attackState === 'charge' && Math.abs(dx) < 220 && (p1.dashCooldownProgress ?? 0) >= 1) {
          input.dash = true;
        }
      }
      s.step(FIXED_DT_MS, input);
    }

    expect(phasesSeen.has(1)).toBe(true);
    expect(s.getSnapshot().stats.damageDealt).toBeGreaterThan(200);
    expect({ victoryReached, phases: Array.from(phasesSeen), phase: s.getSnapshot().phase, hp: s.getSnapshot().boss?.hp }).toEqual(
      expect.objectContaining({ victoryReached: true }),
    );
    expect(phasesSeen.size).toBe(3);
    expect(s.getSnapshot().stats.bossDefeated).toBe(true);
    expect(s.getSnapshot().stats.usedSecretDoor).toBe(true);
    expect(s.getSnapshot().stats.scrapEarned).toBeGreaterThanOrEqual(400);
    expect(s.getSnapshot().boss?.deathProgress).toBe(1);
  });

  it('locks actions during boss_intro, loads stage bossArena, clamps player inside walls against Boss, and scales pveDifficulty', () => {
    const bp = {
      ...cloneBlueprint(PRESET_BLUEPRINTS[3]!),
      secondaryId: 'secondary_flamer' as const,
    };
    const normalS = createGameSession();
    normalS.start({ mode: 'pve', playerBlueprint: bp, pveStageId: 'foundry', pveDifficulty: 'normal', seed: 7 });
    normalS.triggerSecretDoor();
    const normalSnap = normalS.getSnapshot();
    const stageFoundry = getPveStage('foundry');
    expect(normalSnap.phase).toBe('boss_intro');
    expect(normalSnap.platforms.length).toBe(stageFoundry.bossArena!.platforms.length);
    expect(normalSnap.hazards.length).toBe(stageFoundry.bossArena!.hazards.length);

    // During boss_intro, player cannot move or fire.
    const startX = normalSnap.entities[0]!.x;
    const startAmmo = normalSnap.entities[0]!.ammo;
    stepFrames(normalS, 20, { ...createNeutralInput(), right: true, firePrimary: true });
    expect(normalS.getSnapshot().entities[0]!.x).toBe(startX);
    expect(normalS.getSnapshot().entities[0]!.ammo).toBe(startAmmo);

    // After boss_intro ends (~1100ms), phase becomes playing.
    stepFrames(normalS, 60, createNeutralInput());
    expect(normalS.getSnapshot().phase).toBe('playing');

    // Hard difficulty increases Boss maxHp above normal.
    const hardS = createGameSession();
    hardS.start({ mode: 'pve', playerBlueprint: bp, pveStageId: 'foundry', pveDifficulty: 'hard', seed: 7 });
    hardS.triggerSecretDoor();
    expect(hardS.getSnapshot().boss!.maxHp).toBeGreaterThan(normalSnap.boss!.maxHp);

    // Run toward boss and burn it; verify boss burn DoT works and player stays strictly within walls.
    let sawTelegraphPending = false;
    const hpBeforeFight = normalS.getSnapshot().boss!.hp;
    for (let i = 0; i < 180; i++) {
      const snap = normalS.getSnapshot();
      const b = snap.boss!;
      if (b.attackState === 'telegraph' && b.pendingAttack) sawTelegraphPending = true;
      const p1 = snap.entities[0]!;
      expect(p1.x - p1.width * 0.5).toBeGreaterThanOrEqual(snap.wallInset - 0.5);
      expect(p1.x + p1.width * 0.5).toBeLessThanOrEqual(snap.worldWidth - snap.wallInset + 0.5);
      stepFrames(normalS, 1, {
        ...createNeutralInput(),
        right: p1.x < b.x - 90,
        aimAngle: 0,
        fireSecondary: Math.abs(b.x - p1.x) < 180,
      });
    }
    expect(sawTelegraphPending).toBe(true);
    expect(normalS.getSnapshot().boss!.hp).toBeLessThan(hpBeforeFight);
  });

  it('initializes all 5 PVE stages and their unique multi-phase bosses cleanly', () => {
    const cases: Array<{ stageId: PveStageId; bossId: string; totalPhases: number }> = [
      { stageId: 'ruins', bossId: 'iron_jaw', totalPhases: 3 },
      { stageId: 'foundry', bossId: 'furnace_arbiter', totalPhases: 3 },
      { stageId: 'fortress', bossId: 'dome_overlord', totalPhases: 3 },
      { stageId: 'glacier', bossId: 'frost_colossus', totalPhases: 3 },
      { stageId: 'orbital', bossId: 'omega_titan', totalPhases: 4 },
    ];
    for (const c of cases) {
      const s = createGameSession();
      const seed = findSeedWithDoorInZone(c.stageId, 0);
      s.start({
        mode: 'pve',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[0]!),
        pveStageId: c.stageId,
        seed,
      });
      expect(s.triggerSecretDoor()).toBe(true);
      const snap = s.getSnapshot();
      expect(snap.isBossZone).toBe(true);
      expect(snap.boss?.id).toBe(c.bossId);
      expect(snap.boss?.totalPhases).toBe(c.totalPhases);
      stepFrames(s, 180, { ...createNeutralInput(), right: true, firePrimary: true });
      expect(Number.isFinite(s.getSnapshot().boss!.x)).toBe(true);
    }
  });

  it('exposes jumpPads/props, preserves barrels from enemy patrol ram, fires bunkers, gates zoneCleared on bunkers, and smoothly tracks vertical cameraY', () => {
    // Regression: patrolling/jumping enemies brushing past ruins Z0 barrels must not detonate them on opening.
    const idleS = createGameSession();
    idleS.start({
      mode: 'pve',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!),
      pveStageId: 'ruins',
      seed: 1,
    });
    const afterIdle = stepFrames(idleS, 120, createNeutralInput());
    const idleBarrels = (afterIdle.props ?? []).filter((p) => p.kind === 'barrel');
    expect(idleBarrels.length).toBeGreaterThanOrEqual(5);
    expect(idleBarrels.every((b) => b.alive)).toBe(true);

    let noDoorSeed = 1;
    for (let k = 1; k <= 200; k++) {
      const probe = createGameSession();
      const ps = probe.start({
        mode: 'pve',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!),
        pveStageId: 'ruins',
        seed: k,
      });
      if (!ps.secretDoor) {
        noDoorSeed = k;
        break;
      }
    }

    const s = createGameSession();
    const start = s.start({
      mode: 'pve',
      playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!), // railgun
      pveStageId: 'ruins',
      seed: noDoorSeed,
    });
    expect((start.props ?? []).some((p) => p.kind === 'bunker_mg')).toBe(true);
    expect((start.props ?? []).some((p) => p.kind === 'barrel')).toBe(true);
    expect((start.props ?? []).some((p) => p.kind === 'barricade')).toBe(true);

    // Move near the bunker_mg in ruins zone 0 and wait for it to telegraph and fire bullets.
    let bunkerFired = false;
    for (let i = 0; i < 260; i++) {
      const snap = s.getSnapshot();
      const bunker = (snap.props ?? []).find((p) => p.kind === 'bunker_mg' && p.alive);
      if (bunker && snap.projectiles.some((pr) => pr.ownerId === bunker.id)) {
        bunkerFired = true;
        break;
      }
      const p1 = snap.entities[0]!;
      s.step(FIXED_DT_MS, {
        ...createNeutralInput(),
        right: p1.x < 900,
        jump: i % 40 === 0,
      });
    }
    expect(bunkerFired).toBe(true);

    // Destroy all enemies first and verify zoneCleared stays false while bunker_mg is alive, then clears once bunker dies.
    for (let i = 0; i < 900; i++) {
      const snap = s.getSnapshot();
      if (snap.zoneCleared) break;
      const p1 = snap.entities[0]!;
      const enemies = snap.entities.filter((e) => e.team === 'enemy' && e.alive);
      const bunker = (snap.props ?? []).find((p) => p.kind === 'bunker_mg' && p.alive);
      if (enemies.length === 0 && bunker) {
        expect(snap.zoneCleared).toBe(false);
        const angle = Math.atan2(
          bunker.y + bunker.height * 0.5 - (p1.y + p1.height * 0.4),
          bunker.x + bunker.width * 0.5 - p1.x,
        );
        s.step(FIXED_DT_MS, { ...createNeutralInput(), aimAngle: angle, firePrimary: true, right: p1.x < 1050 });
      } else if (enemies.length > 0) {
        const target = enemies.sort((a, b) => Math.abs(a.x - p1.x) - Math.abs(b.x - p1.x))[0]!;
        const angle = Math.atan2(target.y + target.height * 0.4 - (p1.y + p1.height * 0.4), target.x - p1.x);
        s.step(FIXED_DT_MS, { ...createNeutralInput(), aimAngle: angle, firePrimary: true, right: p1.x < target.x - 240 });
      } else {
        s.step(FIXED_DT_MS, createNeutralInput());
      }
    }
    const clearedSnap = s.getSnapshot();
    expect(clearedSnap.zoneCleared).toBe(true);
    expect((clearedSnap.props ?? []).find((p) => p.kind === 'bunker_mg')?.alive).toBe(false);

    // Verify vertical cameraY moves negative when ascending high in fortress Zone 2 (using hover jet + jump pad) and returns to 0.
    const camS = createGameSession();
    camS.start({
      mode: 'pve',
      playerBlueprint: {
        ...cloneBlueprint(PRESET_BLUEPRINTS[3]!),
        chassisId: 'chassis_hover_jet',
      },
      pveStageId: 'ruins',
      seed: 1,
    });
    let minCamY = 0;
    for (let i = 0; i < 80; i++) {
      // Double-jump with hover jet to ascend past y < 290 and confirm smooth negative cameraY tracking.
      const snap = camS.step(FIXED_DT_MS, { ...createNeutralInput(), jump: i < 18 || (i >= 24 && i < 65) });
      minCamY = Math.min(minCamY, snap.cameraY);
    }
    expect(minCamY).toBeLessThan(-5);
    expect(minCamY).toBeGreaterThanOrEqual(-90);
    // Let player fall back to ground and confirm cameraY recovers toward 0.
    const backSnap = stepFrames(camS, 140, createNeutralInput());
    expect(backSnap.cameraY).toBeCloseTo(0, 0);
  });

  it('simulates Glacier ice low-friction, cryo_vent chill, and 3-phase Frost Colossus boss battle', () => {
    const s = createGameSession();
    const bp = {
      ...cloneBlueprint(PRESET_BLUEPRINTS[3]!),
      hullId: 'hull_titan' as const,
      chassisId: 'chassis_quad_leg' as const,
      primaryId: 'primary_railgun' as const,
      upgrades: { hull: 4, chassis: 3, primary: 6, secondary: 0 },
    };
    const start = s.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: 'glacier',
      seed: 1,
    });
    expect(start.platforms.some((p) => p.kind === 'ice_deck' && (p.friction ?? 1) < 0.5)).toBe(true);
    expect(start.hazards.some((h) => h.kind === 'cryo_vent')).toBe(true);

    // Climb onto glacier_z0_ice_1 (x=180..560, y=492) and verify low-friction glide when releasing input.
    stepFrames(s, 22, { ...createNeutralInput(), right: true, jump: true });
    stepFrames(s, 36, { ...createNeutralInput(), right: true });
    let onIce = s.getSnapshot().entities[0]!;
    if (onIce.y + onIce.height > 520) {
      stepFrames(s, 16, { ...createNeutralInput(), jump: true });
      stepFrames(s, 30, { ...createNeutralInput(), right: true });
      onIce = s.getSnapshot().entities[0]!;
    }
    expect(onIce.y + onIce.height).toBeLessThan(520);
    const vxAtRelease = onIce.vx;
    expect(vxAtRelease).toBeGreaterThan(150);
    stepFrames(s, 15, createNeutralInput());
    const vxAfterIceCoast = s.getSnapshot().entities[0]!.vx;
    // On normal ground (decel ~1900px/s^2), 0.25s completely zeroes velocity; on ice_deck, vehicle still glides!
    expect(vxAfterIceCoast).toBeGreaterThan(40);

    // Stand over glacier_cryo_z0_1 (x=560..710) until cryo_vent activates and chills player.
    const cryoVent = start.hazards.find((h) => h.kind === 'cryo_vent')!;
    const ventCenter = cryoVent.x + cryoVent.width * 0.5;
    let sawChilled = false;
    for (let i = 0; i < 360; i++) {
      const snap = s.getSnapshot();
      const p1 = snap.entities[0]!;
      if (p1.flags.chilled && (p1.cryoSlowTimerMs ?? 0) > 0) {
        sawChilled = true;
        break;
      }
      const onPlatAbove = p1.y + p1.height < snap.groundY - 20;
      s.step(FIXED_DT_MS, {
        ...createNeutralInput(),
        right: p1.x < ventCenter - 12,
        left: p1.x > ventCenter + 12,
        down: onPlatAbove,
        jump: onPlatAbove && p1.flags.grounded && i % 6 === 0,
      });
    }
    expect(sawChilled).toBe(true);

    // Jump into Frost Colossus boss fight and clear all 3 phases.
    const bossSeed = findSeedWithDoorInZone('glacier', 0);
    const bs = createGameSession();
    bs.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: 'glacier',
      seed: bossSeed,
    });
    expect(bs.triggerSecretDoor()).toBe(true);
    expect(bs.getSnapshot().boss?.id).toBe('frost_colossus');
    expect(bs.getSnapshot().boss?.totalPhases).toBe(3);

    const phasesSeen = new Set<number>();
    let sawCryoOrb = false;
    for (let i = 0; i < 5500; i++) {
      const snap = bs.getSnapshot();
      if (snap.boss) phasesSeen.add(snap.boss.phase);
      if (snap.projectiles.some((pr) => pr.kind === 'cryo_orb')) sawCryoOrb = true;
      if (bs.isFinished()) break;
      const p1 = snap.entities[0]!;
      const boss = snap.boss!;
      const dx = boss.x - p1.x;
      const input = createNeutralInput();
      input.aimAngle = Math.atan2(boss.weakPointY - (p1.y + p1.height * 0.4), boss.weakPointX - p1.x);
      input.firePrimary = true;
      input.overdrive = (p1.overdriveGauge ?? 0) >= 100;
      if (Math.abs(dx) < 340) {
        input.left = dx > 0;
        input.right = dx <= 0;
      } else if (p1.x < 180) {
        input.right = true;
      } else if (p1.x > 1060) {
        input.left = true;
      }
      if (boss.attackState === 'charge' || boss.attackState === 'slam') {
        input.jump = i % 24 < 10;
      }
      bs.step(FIXED_DT_MS, input);
    }

    expect(phasesSeen.size).toBe(3);
    expect(sawCryoOrb).toBe(true);
    expect(bs.getSnapshot().phase).toBe('victory');
    expect(bs.getSnapshot().stats.bossDefeated).toBe(true);
  });

  it('simulates Orbital updraft_vent lift and 4-phase Omega Titan boss with telegraphed orbital beams', () => {
    const s = createGameSession();
    const bp = {
      ...cloneBlueprint(PRESET_BLUEPRINTS[3]!),
      hullId: 'hull_titan' as const,
      chassisId: 'chassis_quad_leg' as const,
      primaryId: 'primary_railgun' as const,
      pilotId: 'pilot_knox' as const,
      upgrades: { hull: 6, chassis: 3, primary: 6, secondary: 0 },
    };
    const start = s.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: 'orbital',
      seed: 1,
    });
    const updraft = start.hazards.find((h) => h.kind === 'updraft_vent')!;
    expect(updraft).toBeDefined();
    expect(getPveStage('orbital').zones[0]!.hazards.find((h) => h.kind === 'updraft_vent')?.damage).toBe(0);
    const ventCx = updraft.x + updraft.width * 0.5;

    // Walk into updraft_vent (without pressing jump) and confirm player is lifted upward cleanly.
    let liftedAboveGround = false;
    let peakUpwardVy = 0;
    for (let i = 0; i < 240; i++) {
      const snap = s.getSnapshot();
      const p1 = snap.entities[0]!;
      const inVent = Math.abs(p1.x - ventCx) < updraft.width * 0.45;
      if (inVent) {
        peakUpwardVy = Math.min(peakUpwardVy, p1.vy);
        if (!p1.flags.grounded && p1.y + p1.height < snap.groundY - 50) {
          liftedAboveGround = true;
          break;
        }
      }
      s.step(FIXED_DT_MS, {
        ...createNeutralInput(),
        right: p1.x < ventCx - 10,
        left: p1.x > ventCx + 10,
      });
    }
    expect(liftedAboveGround).toBe(true);
    expect(peakUpwardVy).toBeLessThan(-100);

    // Fight 4-phase Omega Titan and verify all 4 phases + telegraphed orbital_strike VFX + victory.
    const bossSeed = findSeedWithDoorInZone('orbital', 0);
    const bs = createGameSession();
    bs.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: 'orbital',
      seed: bossSeed,
    });
    expect(bs.triggerSecretDoor()).toBe(true);
    expect(bs.getSnapshot().boss?.id).toBe('omega_titan');
    expect(bs.getSnapshot().boss?.totalPhases).toBe(4);

    const phasesSeen = new Set<number>();
    let sawSniperLine = false;
    let sawOrbitalStrike = false;

    for (let i = 0; i < 7500; i++) {
      const snap = bs.getSnapshot();
      const evts = bs.drainEvents();
      if (evts.vfx.some((v) => v.type === 'sniper_line')) sawSniperLine = true;
      if (evts.vfx.some((v) => v.type === 'orbital_strike')) sawOrbitalStrike = true;
      if (snap.boss) phasesSeen.add(snap.boss.phase);
      if (bs.isFinished()) break;

      const p1 = snap.entities[0]!;
      const boss = snap.boss!;
      const dx = boss.x - p1.x;
      const input = createNeutralInput();
      input.aimAngle = Math.atan2(boss.weakPointY - (p1.y + p1.height * 0.4), boss.weakPointX - p1.x);
      // Pause fire briefly in Phase 2 (which has 'barrage') until orbital_strike triggers so we verify both the beam and all 4 phases deterministically.
      const holdFireForBeam =
        (boss.phase === 2 && !sawOrbitalStrike && boss.hp < boss.maxHp * 0.58) ||
        (boss.phase === 4 && !sawOrbitalStrike && boss.hp < boss.maxHp * 0.15);
      input.firePrimary = !holdFireForBeam;
      input.overdrive = (p1.overdriveGauge ?? 0) >= 100;
      if (Math.abs(dx) < 340) {
        input.left = dx > 0;
        input.right = dx <= 0;
      } else if (p1.x < 180) {
        input.right = true;
      } else if (p1.x > 1060) {
        input.left = true;
      }
      if (boss.attackState === 'charge' || boss.attackState === 'slam') {
        input.jump = i % 24 < 10;
      }
      bs.step(FIXED_DT_MS, input);
    }

    expect(phasesSeen.size).toBe(4);
    expect(sawSniperLine).toBe(true);
    expect(sawOrbitalStrike).toBe(true);
    expect(bs.getSnapshot().phase).toBe('victory');
    expect(bs.getSnapshot().stats.bossDefeated).toBe(true);
  });

  it('triggers chip_draft on zone clear with enableChipDraft: true, supports reroll & pick, and runs Dash invuln + Overdrive burst', () => {
    // 1. Dash i-frames & Overdrive activation test.
    let noDoorSeed = 1;
    for (let k = 1; k <= 200; k++) {
      const probe = createGameSession();
      const ps = probe.start({
        mode: 'pve',
        playerBlueprint: cloneBlueprint(PRESET_BLUEPRINTS[3]!),
        pveStageId: 'ruins',
        seed: k,
      });
      if (!ps.secretDoor) {
        noDoorSeed = k;
        break;
      }
    }

    const s = createGameSession();
    const bp = {
      ...cloneBlueprint(PRESET_BLUEPRINTS[3]!),
      hullId: 'hull_bastion' as const,
      chassisId: 'chassis_quad_leg' as const,
      primaryId: 'primary_railgun' as const,
      pilotId: 'pilot_maya' as const,
      upgrades: { hull: 4, chassis: 3, primary: 6, secondary: 0 },
    };
    s.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: 'ruins',
      enableChipDraft: true,
      seed: noDoorSeed,
    });
    s.drainEvents();

    // Trigger Dash and verify invulnTimerMs, afterimage VFX, dash_boost audio, and cooldown.
    const dashSnap = stepFrames(s, 1, { ...createNeutralInput(), right: true, dash: true });
    const dashEvts = s.drainEvents();
    const p1Dash = dashSnap.entities[0]!;
    expect(p1Dash.flags.dashing).toBe(true);
    expect(p1Dash.dashTimerMs ?? 0).toBeGreaterThan(0);
    expect(p1Dash.flags.invulnTimerMs).toBeGreaterThanOrEqual(130);
    expect(p1Dash.dashCooldownProgress ?? 1).toBeLessThan(1);
    expect(dashEvts.audio.some((a) => a.type === 'dash_boost')).toBe(true);
    expect(dashEvts.vfx.some((v) => v.type === 'afterimage')).toBe(true);

    // Clear Zone 0 while building overdrive gauge; verify Overdrive activates when ready and chip_draft triggers on clear.
    let sawOverdrive = false;
    let sawOverdriveAudio = false;
    let sawOverdriveVfx = false;
    for (let i = 0; i < 1600; i++) {
      const snap = s.getSnapshot();
      if (snap.phase === 'chip_draft') break;
      const p1 = snap.entities[0]!;
      const enemies = snap.entities.filter((e) => e.team === 'enemy' && e.alive);
      const bunkers = (snap.props ?? []).filter((p) => p.alive && (p.kind === 'bunker_mg' || p.kind === 'bunker_mortar'));
      const targets = [
        ...enemies.map((e) => ({ x: e.x, cy: e.y + e.height * 0.4 })),
        ...bunkers.map((b) => ({ x: b.x + b.width * 0.5, cy: b.y + b.height * 0.5 })),
      ];
      const input = createNeutralInput();
      if ((p1.overdriveGauge ?? 0) >= 100 && !p1.flags.overdriving) {
        input.overdrive = true;
      }
      if (targets.length > 0) {
        const t = targets.sort((a, b) => Math.abs(a.x - p1.x) - Math.abs(b.x - p1.x))[0]!;
        input.aimAngle = Math.atan2(t.cy - (p1.y + p1.height * 0.4), t.x - p1.x);
        input.firePrimary = true;
        input.right = t.x - p1.x > 260;
        input.left = t.x - p1.x < -260;
      }
      const next = s.step(FIXED_DT_MS, input);
      const ev = s.drainEvents();
      if (next.entities[0]!.flags.overdriving) sawOverdrive = true;
      if (ev.audio.some((a) => a.type === 'overdrive_activate')) sawOverdriveAudio = true;
      if (ev.vfx.some((v) => v.type === 'overdrive_burst')) sawOverdriveVfx = true;
    }

    const draftSnap = s.getSnapshot();
    expect(draftSnap.phase).toBe('chip_draft');
    expect(draftSnap.chipDraft).not.toBeNull();
    expect(draftSnap.chipDraft!.choices).toHaveLength(3);
    expect(draftSnap.chipDraft!.rerollsLeft).toBe(1);

    // Simulation tick stays frozen during chip_draft.
    const frozenTick = draftSnap.tick;
    s.step(FIXED_DT_MS * 4, { ...createNeutralInput(), right: true, firePrimary: true });
    expect(s.getSnapshot().tick).toBe(frozenTick);

    // Reroll once -> rerollsLeft drops to 0, second reroll returns false.
    expect(s.rerollChipDraft?.()).toBe(true);
    expect(s.getSnapshot().chipDraft!.rerollsLeft).toBe(0);
    expect(s.rerollChipDraft?.()).toBe(false);

    // Pick a chip -> resumes to zone_clear and records activeChips + stats.chipsPicked.
    const chosenChip = s.getSnapshot().chipDraft!.choices[0]!;
    expect(s.selectChip?.('nonexistent_chip')).toBe(false);
    expect(s.selectChip?.(chosenChip.id)).toBe(true);
    const afterPick = s.getSnapshot();
    expect(afterPick.phase).toBe('zone_clear');
    expect(afterPick.chipDraft).toBeNull();
    expect(afterPick.activeChips?.some((c) => c.id === chosenChip.id && c.stacks === 1)).toBe(true);
    expect(afterPick.stats.chipsPicked).toBe(1);

    // If Zone 0 didn't build 100% overdrive before clearing, verify Overdrive directly in boss room!
    if (!sawOverdrive) {
      const ovS = createGameSession();
      const seed = findSeedWithDoorInZone('ruins', 0);
      ovS.start({ mode: 'pve', playerBlueprint: bp, pveStageId: 'ruins', seed });
      ovS.triggerSecretDoor();
      for (let i = 0; i < 900; i++) {
        const snap = ovS.getSnapshot();
        const p1 = snap.entities[0]!;
        const boss = snap.boss!;
        const ready = (p1.overdriveGauge ?? 0) >= 100;
        const aim = Math.atan2(boss.weakPointY - (p1.y + p1.height * 0.4), boss.weakPointX - p1.x);
        const next = ovS.step(FIXED_DT_MS, {
          ...createNeutralInput(),
          aimAngle: aim,
          firePrimary: true,
          overdrive: ready,
        });
        const ev = ovS.drainEvents();
        if (next.entities[0]!.flags.overdriving) {
          sawOverdrive = true;
          expect(next.entities[0]!.overdriveActiveMs ?? 0).toBeGreaterThan(0);
          expect(next.stats.overdrivesUsed ?? 0).toBeGreaterThanOrEqual(1);
        }
        if (ev.audio.some((a) => a.type === 'overdrive_activate')) sawOverdriveAudio = true;
        if (ev.vfx.some((v) => v.type === 'overdrive_burst')) sawOverdriveVfx = true;
        if (sawOverdrive && sawOverdriveAudio && sawOverdriveVfx) break;
      }
    }
    expect(sawOverdrive).toBe(true);
    expect(sawOverdriveAudio).toBe(true);
    expect(sawOverdriveVfx).toBe(true);
  });
});
