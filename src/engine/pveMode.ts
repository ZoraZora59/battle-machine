import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  PVE_RULES,
  cloneBlueprint,
  getPveStage,
  rollSecretDoorSpawn,
  type BossDef,
  type EnemyArchetype,
  type EnemySpawnDef,
  type GameConfig,
  type GamePhase,
  type GameSnapshot,
  type HazardDef,
  type InputState,
  type MatchEndReason,
  type MatchStats,
  type PickupKind,
  type PlatformDef,
  type PveStageDef,
  type TeamSide,
} from '@shared/index';
import { computeEnemyInput, createEnemyEntity, createRuntimeBoss, stepBoss } from './enemies';
import { applyHorizontalMovement, resolveEntityCollisions, stepEntityPhysics, tryJump } from './physics';
import {
  EventQueue,
  GRAVITY,
  clamp,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  getCenteredRect,
  lerp,
  rectsOverlap,
  toBossSnapshot,
  toCrateSnapshot,
  toEntitySnapshot,
  toHazardSnapshot,
  toPickupSnapshot,
  toProjectileSnapshot,
  toSecretDoorSnapshot,
  type CombatContext,
  type RuntimeBoss,
  type RuntimeCrate,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimePickup,
  type RuntimeProjectile,
  type RuntimeSecretDoor,
  type WorldBounds,
} from './runtime';
import {
  applyDamageToBoss,
  applyDamageToEntity,
  stepActiveMelee,
  stepEntityTimers,
  stepProjectiles,
  stepShield,
  tryFirePrimary,
  tryTriggerSecondary,
} from './weapons';

const CRATE_WIDTH = 44;
const CRATE_HEIGHT = 44;
const CRATE_MAX_HP = 35;
const SECRET_DOOR_MAX_HP = 60;
const PICKUP_LIFE_MS = 18000;
const ENEMY_DROP_CHANCE = 0.35;
const OVERCHARGE_DURATION_MS = 8000;
const RAPID_FIRE_DURATION_MS = 8000;
const SCRAP_PICKUP_VALUE = 25;
const SECRET_DOOR_BONUS_SCRAP = 100;
const BOSS_INTRO_MS = 1100;
const HAZARD_WARNING_MS = 600;
const HAZARD_INVULN_MS = 650;

export function createRuntimeHazards(defs: readonly HazardDef[]): RuntimeHazard[] {
  return defs.map((def) => ({
    id: def.id,
    kind: def.kind,
    x: def.x,
    y: def.y,
    width: def.width,
    height: def.height,
    active: def.kind === 'saw_pit',
    warning: false,
    cycleProgress: 0,
    def,
    timerMs: 0,
  }));
}

export function stepHazards(
  ctx: CombatContext,
  hazards: RuntimeHazard[],
  entities: RuntimeEntity[],
  dtMs: number,
): void {
  for (const h of hazards) {
    if (h.def.kind === 'saw_pit') {
      h.active = true;
      h.warning = false;
      h.cycleProgress = (h.cycleProgress + dtMs / 1000) % 1;
    } else {
      const interval = Math.max(1200, h.def.intervalMs ?? 3200);
      const activeMs = Math.min(interval - 300, h.def.activeMs ?? 1100);
      h.timerMs = (h.timerMs + dtMs) % interval;
      h.cycleProgress = h.timerMs / interval;
      const activeStart = interval - activeMs;
      h.active = h.timerMs >= activeStart;
      h.warning = !h.active && h.timerMs >= Math.max(0, activeStart - HAZARD_WARNING_MS);
    }

    if (!h.active) continue;
    const hRect = {
      left: h.x,
      right: h.x + h.width,
      top: h.y,
      bottom: h.y + h.height,
      cx: h.x + h.width * 0.5,
      cy: h.y + h.height * 0.5,
    };

    for (const ent of entities) {
      if (!ent.alive || ent.hazardInvulnMs > 0) continue;
      // Hover jets skim briefly above low floor traps only while airborne.
      if (ent.y + ent.height < h.y + 4) continue;
      const eRect = getCenteredRect(ent.x, ent.y, ent.width * 0.85, ent.height);
      if (rectsOverlap(eRect, hRect)) {
        ent.hazardInvulnMs = HAZARD_INVULN_MS;
        applyDamageToEntity(ctx, ent, h.def.damage, null, {
          armorBypass: 0.25,
          knockX: ent.vx >= 0 ? -90 : 90,
          knockY: -220,
          stunMs: 180,
          ignoreInvuln: true,
        });
      }
    }
  }
}

const PICKUP_WEIGHTS: ReadonlyArray<{ kind: PickupKind; weight: number }> = [
  { kind: 'ammo', weight: 32 },
  { kind: 'repair', weight: 28 },
  { kind: 'overcharge', weight: 14 },
  { kind: 'rapid_fire', weight: 14 },
  { kind: 'scrap', weight: 12 },
];

function rollPickupKind(rng: () => number): PickupKind {
  const total = PICKUP_WEIGHTS.reduce((sum, item) => sum + item.weight, 0);
  let r = rng() * total;
  for (const item of PICKUP_WEIGHTS) {
    r -= item.weight;
    if (r <= 0) return item.kind;
  }
  return 'ammo';
}

interface PendingEnemySpawn {
  def: EnemySpawnDef;
  remainingMs: number;
}

export class PveModeState {
  readonly mode = 'pve' as const;
  private stage: PveStageDef;
  private rng: () => number;
  private events: EventQueue;

  private tick = 0;
  private timeMs = 0;
  private phase: GamePhase = 'playing';
  private phaseTimerMs = 0;
  private zoneIndex = 0;
  private isBossZone = false;
  private zoneCleared = false;
  private advanceArrowVisible = false;
  private cameraX = 0;
  private cameraShake = 0;

  private platforms: PlatformDef[] = [];
  private hazards: RuntimeHazard[] = [];
  private entities: RuntimeEntity[] = [];
  private player!: RuntimeEntity;
  private boss: RuntimeBoss | null = null;
  private bossDef: BossDef;
  private projectiles: RuntimeProjectile[] = [];
  private pickups: RuntimePickup[] = [];
  private crates: RuntimeCrate[] = [];
  private secretDoor: RuntimeSecretDoor | null = null;
  private pendingSpawns: PendingEnemySpawn[] = [];
  private stats: MatchStats = createEmptyMatchStats();
  private winner: TeamSide | 'draw' | null = null;
  private endReason: MatchEndReason = null;

  private entitySeq = 1;
  private projSeq = 1;
  private crateSeq = 1;
  private pickupSeq = 1;
  private bounds: WorldBounds;

  constructor(config: GameConfig, events: EventQueue) {
    this.stage = getPveStage(config.pveStageId);
    this.bossDef = this.stage.boss;
    this.rng = createRng(config.seed);
    this.events = events;

    const firstZone = this.stage.zones[0]!;
    this.bounds = {
      worldWidth: firstZone.width,
      worldHeight: LOGICAL_HEIGHT,
      groundY: firstZone.groundY,
      wallInset: 36,
      unlockRightWall: false,
    };

    const bp = cloneBlueprint(config.playerBlueprint);
    this.player = createRuntimeEntity({
      id: 'p1',
      team: 'player',
      isPlayer: true,
      blueprint: bp,
      x: 180,
      groundY: firstZone.groundY,
      facing: 1,
      reserveAmmo: 0,
      maxShieldCharges: 0,
    });
    // PVE starting reserve ammo derived strictly from PVE_RULES.
    this.player.reserveAmmo = this.player.stats.magSize * PVE_RULES.startingReserveMags;
    this.entities = [this.player];

    // Roll optional random secret door across Zone 0 / Zone 1 using injectable seed RNG.
    if (PVE_RULES.secretDoorEnabled) {
      const rolled = rollSecretDoorSpawn(this.stage, this.rng);
      if (rolled) {
        this.secretDoor = {
          id: 'secret_door_boss',
          x: rolled.x,
          y: rolled.y,
          width: rolled.width,
          height: rolled.height,
          zoneIndex: rolled.zoneIndex,
          active: false,
          discovered: false,
          openProgress: 0,
          promptVisible: false,
          pulsePhase: 0,
          label: rolled.label,
          hp: SECRET_DOOR_MAX_HP,
          maxHp: SECRET_DOOR_MAX_HP,
          hitFlash: 0,
          triggered: false,
        };
      }
    }

    this.loadZone(0);
  }

  private loadZone(index: number): void {
    const zone = this.stage.zones[index] ?? this.stage.zones[0]!;
    this.zoneIndex = index;
    this.isBossZone = false;
    this.zoneCleared = false;
    this.advanceArrowVisible = false;
    this.phase = 'playing';
    this.phaseTimerMs = 0;

    this.bounds = {
      worldWidth: zone.width,
      worldHeight: LOGICAL_HEIGHT,
      groundY: zone.groundY,
      wallInset: 36,
      unlockRightWall: false,
    };

    this.platforms = zone.platforms.map((p) => ({ ...p }));
    this.hazards = createRuntimeHazards(zone.hazards);
    this.projectiles = [];
    this.pickups = [];
    this.crates = zone.crateSpawns.map((cs) => ({
      id: `crate_${this.crateSeq++}`,
      x: cs.x,
      y: cs.y,
      width: CRATE_WIDTH,
      height: CRATE_HEIGHT,
      hp: CRATE_MAX_HP,
      maxHp: CRATE_MAX_HP,
      hitFlash: 0,
      dropHint: cs.guaranteed ?? 'mystery',
      guaranteed: cs.guaranteed,
    }));

    this.player.x = 160;
    this.player.y = zone.groundY - this.player.height;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.facing = 1;
    this.player.flags.grounded = true;
    this.entities = [this.player];
    this.pendingSpawns = [];

    for (const def of zone.enemies) {
      if ((def.delayMs ?? 0) > 0) {
        this.pendingSpawns.push({ def, remainingMs: def.delayMs ?? 0 });
      } else {
        this.spawnEnemyFromDef(def);
      }
    }

    if (this.secretDoor) {
      const inThisZone = this.secretDoor.zoneIndex === index && !this.secretDoor.triggered;
      this.secretDoor.active = inThisZone;
      if (inThisZone) {
        this.secretDoor.discovered = true;
      }
      this.secretDoor.promptVisible = false;
    }

    this.cameraX = 0;
  }

  private spawnEnemyFromDef(def: EnemySpawnDef): void {
    const x = clamp(def.xOffset, 120, this.bounds.worldWidth - 100);
    const enemy = createEnemyEntity(
      `enemy_${this.entitySeq++}`,
      def.enemyType,
      x,
      this.bounds.groundY,
      def.hpScale ?? 1,
      def.damageScale ?? 1,
      def.blueprintId,
    );
    this.entities.push(enemy);
  }

  private summonBossMinion(archetype: EnemyArchetype, x: number): void {
    const minion = createEnemyEntity(
      `enemy_${this.entitySeq++}`,
      archetype,
      x,
      this.bounds.groundY,
      0.55,
      0.75,
    );
    this.entities.push(minion);
  }

  private enterBossZone(viaSecretDoor: boolean): void {
    this.isBossZone = true;
    this.zoneIndex = this.stage.zones.length;
    this.zoneCleared = false;
    this.advanceArrowVisible = false;
    this.phase = 'boss_intro';
    this.phaseTimerMs = BOSS_INTRO_MS;

    this.bounds = {
      worldWidth: LOGICAL_WIDTH,
      worldHeight: LOGICAL_HEIGHT,
      groundY: this.stage.groundY,
      wallInset: 40,
      unlockRightWall: false,
    };

    this.platforms = [
      { x: 180, y: 486, width: 220, height: 22, oneWay: true, kind: 'steel' },
      { x: 520, y: 422, width: 240, height: 22, oneWay: true, kind: 'bridge' },
      { x: 880, y: 486, width: 220, height: 22, oneWay: true, kind: 'steel' },
    ];
    this.hazards = [];
    this.projectiles = [];
    this.pickups = [];
    this.pendingSpawns = [];
    this.crates = [
      {
        id: `crate_${this.crateSeq++}`,
        x: 290,
        y: 486 - CRATE_HEIGHT,
        width: CRATE_WIDTH,
        height: CRATE_HEIGHT,
        hp: CRATE_MAX_HP,
        maxHp: CRATE_MAX_HP,
        hitFlash: 0,
        dropHint: 'ammo',
        guaranteed: 'ammo',
      },
      {
        id: `crate_${this.crateSeq++}`,
        x: 640,
        y: 422 - CRATE_HEIGHT,
        width: CRATE_WIDTH,
        height: CRATE_HEIGHT,
        hp: CRATE_MAX_HP,
        maxHp: CRATE_MAX_HP,
        hitFlash: 0,
        dropHint: 'repair',
        guaranteed: 'repair',
      },
    ];

    this.player.x = 180;
    this.player.y = this.bounds.groundY - this.player.height;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.facing = 1;
    this.player.flags.grounded = true;
    this.entities = [this.player];

    if (this.secretDoor) {
      this.secretDoor.active = false;
      this.secretDoor.promptVisible = false;
      if (viaSecretDoor) {
        this.secretDoor.triggered = true;
        this.secretDoor.openProgress = 1;
      }
    }

    this.boss = createRuntimeBoss(this.bossDef, this.bounds.worldWidth, this.bounds.groundY);
    this.cameraX = 0;
    this.cameraShake = 10;

    this.events.emitVfx('boss_roar', this.boss.x, this.boss.y + this.boss.height * 0.45, {
      radius: 200,
      color: this.boss.accentColor,
      intensity: 1.4,
      durationMs: 800,
    });
    this.events.emitAudio('boss_warning', { volume: 0.92 });
  }

  triggerSecretDoor(): boolean {
    if (this.isBossZone || !this.secretDoor || this.secretDoor.triggered) {
      return false;
    }
    if (this.phase === 'victory' || this.phase === 'defeat') {
      return false;
    }
    this.secretDoor.triggered = true;
    this.secretDoor.active = true;
    this.secretDoor.discovered = true;
    this.secretDoor.openProgress = 1;
    this.stats.usedSecretDoor = true;
    this.events.emitVfx('door_open', this.secretDoor.x + this.secretDoor.width * 0.5, this.secretDoor.y + this.secretDoor.height * 0.5, {
      radius: 90,
      color: '#ffd452',
      intensity: 1.2,
    });
    this.events.emitVfx('hit_text', this.player.x, this.player.y - 24, {
      text: 'SECRET -> BOSS!',
      color: '#ffe066',
      intensity: 1.3,
    });
    this.events.emitAudio('door_open', { volume: 0.9 });
    this.enterBossZone(true);
    return true;
  }

  private spawnPickup(x: number, y: number, kind: PickupKind): void {
    const value =
      kind === 'scrap'
        ? SCRAP_PICKUP_VALUE
        : kind === 'ammo'
          ? this.player.stats.magSize * 2
          : kind === 'repair'
            ? Math.round(this.player.maxHp * 0.35)
            : 8000;
    this.pickups.push({
      id: `pickup_${this.pickupSeq++}`,
      kind,
      x: clamp(x, 60, this.bounds.worldWidth - 60),
      y,
      vy: -240,
      radius: 17,
      value,
      bobPhase: this.rng() * Math.PI * 2,
      lifeRatio: 1,
      grounded: false,
      ageMs: 0,
      maxLifeMs: PICKUP_LIFE_MS,
    });
  }

  private stepPickups(dtSec: number): void {
    const dtMs = dtSec * 1000;
    for (let i = this.pickups.length - 1; i >= 0; i--) {
      const p = this.pickups[i]!;
      p.ageMs += dtMs;
      p.bobPhase += dtSec * 4.5;
      p.lifeRatio = clamp(1 - p.ageMs / p.maxLifeMs, 0, 1);
      if (p.ageMs >= p.maxLifeMs) {
        this.pickups.splice(i, 1);
        continue;
      }

      if (!p.grounded) {
        const prevBottom = p.y + p.radius;
        p.vy = Math.min(720, p.vy + GRAVITY * 0.8 * dtSec);
        p.y += p.vy * dtSec;
        const newBottom = p.y + p.radius;
        for (const plat of this.platforms) {
          if (p.x >= plat.x && p.x <= plat.x + plat.width && p.vy >= 0 && prevBottom <= plat.y + 8 && newBottom >= plat.y) {
            p.y = plat.y - p.radius;
            p.vy = 0;
            p.grounded = true;
            break;
          }
        }
        if (p.y + p.radius >= this.bounds.groundY) {
          p.y = this.bounds.groundY - p.radius;
          p.vy = 0;
          p.grounded = true;
        }
      }

      if (this.player.alive) {
        const dist = Math.hypot(p.x - this.player.x, p.y - (this.player.y + this.player.height * 0.5));
        if (dist <= p.radius + Math.max(this.player.width, this.player.height) * 0.52) {
          this.collectPickup(p);
          this.pickups.splice(i, 1);
        }
      }
    }
  }

  private collectPickup(p: RuntimePickup): void {
    this.stats.pickupsCollected += 1;
    let label = '';
    let color = '#ffe066';

    switch (p.kind) {
      case 'ammo': {
        const maxReserve = this.player.stats.magSize * PVE_RULES.maxReserveMags;
        this.player.reserveAmmo = Math.min(maxReserve, this.player.reserveAmmo + p.value);
        this.player.ammo = this.player.maxAmmo;
        this.player.ammoRegenTimerMs = 0;
        this.player.ammoRegenProgress = 0;
        label = `+${p.value} AMMO`;
        color = '#ffe066';
        break;
      }
      case 'repair':
        this.player.hp = Math.min(this.player.maxHp, this.player.hp + p.value);
        label = `+${p.value} HP`;
        color = '#6ef58f';
        break;
      case 'overcharge':
        this.player.flags.overchargeTimerMs = Math.max(
          this.player.flags.overchargeTimerMs,
          OVERCHARGE_DURATION_MS,
        );
        label = 'OVERCHARGE';
        color = '#ff9d2e';
        break;
      case 'rapid_fire':
        this.player.flags.rapidFireTimerMs = Math.max(
          this.player.flags.rapidFireTimerMs,
          RAPID_FIRE_DURATION_MS,
        );
        label = 'RAPID FIRE';
        color = '#5ee3ff';
        break;
      case 'scrap':
        this.stats.scrapEarned += p.value;
        label = `+${p.value} SCRAP`;
        color = '#ffd452';
        break;
    }

    this.events.emitVfx('pickup', p.x, p.y, { radius: 34, color });
    this.events.emitVfx('hit_text', this.player.x, this.player.y - 18, { text: label, color });
    this.events.emitAudio('pickup', { volume: 0.72 });
  }

  private buildCombatContext(): CombatContext {
    return {
      mode: 'pve',
      rng: this.rng,
      events: this.events,
      entities: this.entities,
      boss: this.boss,
      projectiles: this.projectiles,
      crates: this.crates,
      secretDoor: this.secretDoor,
      platforms: this.platforms,
      bounds: this.bounds,
      stats: this.stats,
      suddenDeath: false,
      hasShieldRule: PVE_RULES.hasShield,
      nextEntityId: () => `enemy_${this.entitySeq++}`,
      nextProjectileId: () => `proj_${this.projSeq++}`,
      requestCameraShake: (amount) => {
        this.cameraShake = Math.max(this.cameraShake, amount);
      },
      onCrateBroken: (crate) => {
        const dropKind = crate.guaranteed ?? rollPickupKind(this.rng);
        this.spawnPickup(crate.x, crate.y + crate.height * 0.4, dropKind);
      },
      onSecretDoorBroken: () => {
        this.triggerSecretDoor();
      },
      onEntityKilled: (victim) => {
        if (victim.team === 'enemy' && this.rng() < ENEMY_DROP_CHANCE) {
          this.spawnPickup(victim.x, victim.y + victim.height * 0.45, rollPickupKind(this.rng));
        }
      },
    };
  }

  step(dtMs: number, p1Input: InputState): void {
    if (this.phase === 'victory' || this.phase === 'defeat' || this.phase === 'draw') {
      return;
    }

    const dtSec = dtMs / 1000;
    this.tick += 1;
    this.timeMs += dtMs;
    this.stats.durationSec = Math.round(this.timeMs / 100) / 10;
    this.cameraShake = Math.max(0, this.cameraShake - dtSec * 28);

    if (this.phase === 'boss_intro') {
      this.phaseTimerMs -= dtMs;
      if (this.phaseTimerMs <= 0) {
        this.phase = 'playing';
        this.phaseTimerMs = 0;
      }
    }

    // Release delayed enemy spawns.
    for (let i = this.pendingSpawns.length - 1; i >= 0; i--) {
      const pending = this.pendingSpawns[i]!;
      pending.remainingMs -= dtMs;
      if (pending.remainingMs <= 0) {
        this.pendingSpawns.splice(i, 1);
        this.spawnEnemyFromDef(pending.def);
      }
    }

    const ctx = this.buildCombatContext();

    // Update crate & door hit flashes.
    for (const c of this.crates) {
      c.hitFlash = Math.max(0, c.hitFlash - dtSec * 6);
    }
    if (this.secretDoor && this.secretDoor.active && !this.secretDoor.triggered) {
      this.secretDoor.pulsePhase += dtSec * 4;
      this.secretDoor.hitFlash = Math.max(0, this.secretDoor.hitFlash - dtSec * 6);
      const doorCx = this.secretDoor.x + this.secretDoor.width * 0.5;
      const near =
        Math.abs(this.player.x - doorCx) <= this.secretDoor.width * 0.85 + 48 &&
        Math.abs(this.player.y + this.player.height - (this.secretDoor.y + this.secretDoor.height)) <= 90;
      this.secretDoor.promptVisible = near;

      const interactPressed = p1Input.interact && !this.player.interactInputPrev;
      this.player.interactInputPrev = p1Input.interact;
      if (near && interactPressed) {
        this.triggerSecretDoor();
        return;
      }
    } else {
      this.player.interactInputPrev = p1Input.interact;
    }

    // Step player and enemies.
    for (const ent of this.entities) {
      if (!ent.alive) continue;
      const input = ent.isPlayer ? p1Input : computeEnemyInput(ent, this.player, dtMs, this.rng);
      const canControl = ent.flags.stunnedTimerMs <= 0 && !ent.flags.flipped;
      const moveDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);

      stepEntityTimers(ctx, ent, dtMs);
      stepShield(ctx, ent, input, dtMs);
      applyHorizontalMovement(ent, moveDir, dtSec, canControl);

      const jumpPressed = input.jump && !ent.jumpInputPrev;
      ent.jumpInputPrev = input.jump;
      tryJump(ent, jumpPressed, input.down, input.jump, this.platforms, this.events);

      if (Number.isFinite(input.aimAngle)) {
        ent.aimAngle = input.aimAngle;
      }
      tryFirePrimary(ctx, ent, input);
      tryTriggerSecondary(ctx, ent, input);
      stepActiveMelee(ctx, ent, dtMs);
      stepEntityPhysics(ent, dtSec, this.bounds, this.platforms, this.events);
    }

    // Remove dead enemy corpses promptly after spawning explosion VFX.
    this.entities = this.entities.filter((e) => e.isPlayer || e.alive);

    // Step Boss if in boss zone.
    if (this.boss) {
      stepBoss(ctx, this.boss, this.bossDef, this.player, dtSec, {
        onSummonEnemy: (archetype, x) => this.summonBossMinion(archetype, x),
        onDeathSequenceComplete: () => {
          this.stats.bossDefeated = true;
          this.stats.scrapEarned +=
            this.stage.scrapReward +
            this.bossDef.scrapReward +
            (this.stats.usedSecretDoor ? SECRET_DOOR_BONUS_SCRAP : 0);
          this.winner = 'player';
          this.endReason = 'boss_defeated';
          this.phase = 'victory';
          this.events.emitAudio('victory', { volume: 0.9 });
        },
      });
    }

    // Collisions, projectiles, hazards, pickups.
    resolveEntityCollisions(this.entities, this.boss, dtSec, {
      onContactDamage: (atk, def, dmg, kx, ky, reason) => {
        applyDamageToEntity(ctx, def, dmg, atk, {
          knockX: kx,
          knockY: ky,
          armorBypass: reason === 'saw' ? 0.1 : 0.15,
        });
      },
      onBossContact: (_boss, victim, dmg, kx) => {
        applyDamageToEntity(ctx, victim, dmg, null, {
          knockX: kx,
          knockY: -220,
          stunMs: 260,
        });
      },
    });

    stepProjectiles(ctx, dtSec);
    stepHazards(ctx, this.hazards, this.entities, dtMs);
    this.stepPickups(dtSec);

    // Boss hit by enemy? Already guarded by isHostileTeam.
    if (this.boss && this.boss.alive && this.player.alive && this.boss.hp <= 0) {
      applyDamageToBoss(ctx, this.boss, 0, this.player, this.boss.x, this.boss.y);
    }

    // Check player defeat.
    if (!this.player.alive) {
      this.winner = this.isBossZone ? 'boss' : 'enemy';
      this.endReason = 'hp_zero';
      this.phase = 'defeat';
      this.events.emitAudio('defeat', { volume: 0.85 });
      return;
    }

    // Zone clear & GO! progression logic (non-boss zones).
    if (!this.isBossZone) {
      const aliveEnemies = this.entities.filter((e) => e.team === 'enemy' && e.alive).length;
      if (!this.zoneCleared && aliveEnemies === 0 && this.pendingSpawns.length === 0) {
        this.zoneCleared = true;
        this.advanceArrowVisible = true;
        this.bounds.unlockRightWall = true;
        if (this.phase === 'playing') {
          this.phase = 'zone_clear';
        }
        this.events.emitAudio('zone_clear', { volume: 0.82 });
        this.events.emitVfx('hit_text', this.player.x, this.player.y - 36, {
          text: 'GO! >>>',
          color: '#ffe066',
          intensity: 1.3,
        });
      }

      if (this.zoneCleared && this.player.x >= this.bounds.worldWidth - this.bounds.wallInset - this.player.width * 0.45) {
        if (this.zoneIndex + 1 < this.stage.zones.length) {
          this.loadZone(this.zoneIndex + 1);
        } else {
          this.enterBossZone(false);
        }
      }
    }

    // Smooth camera tracking clamped to world bounds.
    const maxCamX = Math.max(0, this.bounds.worldWidth - LOGICAL_WIDTH);
    const targetCamX = clamp(this.player.x - LOGICAL_WIDTH * 0.42, 0, maxCamX);
    this.cameraX = lerp(this.cameraX, targetCamX, clamp(dtSec * 7.5, 0, 1));
  }

  getSnapshot(overridePhase?: GamePhase): GameSnapshot {
    const stepEvts = this.events.getStepEvents();
    const currentZone = this.stage.zones[Math.min(this.zoneIndex, this.stage.zones.length - 1)]!;
    return {
      tick: this.tick,
      timeMs: this.timeMs,
      mode: 'pve',
      phase: overridePhase ?? this.phase,
      phaseTimerMs: this.phaseTimerMs,
      countdownValue: 0,
      timeRemainingMs: 0,
      suddenDeath: false,
      stageId: this.stage.id,
      arenaId: undefined,
      stageName: this.stage.name,
      bgArt: this.stage.bgArt,
      skyTint: this.stage.skyTint,
      accentColor: this.stage.accentColor,
      zoneIndex: this.zoneIndex,
      totalZones: this.stage.zones.length,
      zoneName: this.isBossZone ? this.bossDef.name : currentZone.name,
      isBossZone: this.isBossZone,
      zoneCleared: this.zoneCleared,
      advanceArrowVisible: this.advanceArrowVisible,
      cameraX: this.cameraX,
      cameraY: 0,
      cameraShake: this.cameraShake,
      worldWidth: this.bounds.worldWidth,
      worldHeight: this.bounds.worldHeight,
      groundY: this.bounds.groundY,
      wallInset: this.bounds.wallInset,
      platforms: this.platforms.map((p) => ({ ...p })),
      hazards: this.hazards.map(toHazardSnapshot),
      entities: this.entities.map(toEntitySnapshot),
      boss: this.boss ? toBossSnapshot(this.boss) : null,
      projectiles: this.projectiles.map(toProjectileSnapshot),
      pickups: this.pickups.map(toPickupSnapshot),
      crates: this.crates.map(toCrateSnapshot),
      secretDoor: this.secretDoor ? toSecretDoorSnapshot(this.secretDoor) : null,
      vfxEvents: stepEvts.vfx,
      audioEvents: stepEvts.audio,
      winner: this.winner,
      endReason: this.endReason,
      stats: { ...this.stats },
      rules: {
        allowPickups: PVE_RULES.allowPickups,
        allowCrates: PVE_RULES.allowCrates,
        hasReserveAmmo: PVE_RULES.hasReserveAmmo,
        hasShield: PVE_RULES.hasShield,
        shieldCharges: PVE_RULES.shieldCharges,
        timeLimitSec: PVE_RULES.timeLimitSec,
        suddenDeathSec: PVE_RULES.suddenDeathSec,
      },
    };
  }

  getActivePhase(): GamePhase {
    return this.phase;
  }

  isFinished(): boolean {
    return this.phase === 'victory' || this.phase === 'defeat' || this.phase === 'draw';
  }
}
