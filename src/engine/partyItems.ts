import {
  PVP_PARTY_RULES,
  getPlatformSurfaceY,
  type PartyEventId,
  type PartyEventSnapshot,
  type PickupKind,
  type PlatformDef,
} from '@shared/index';
import {
  GRAVITY,
  MAX_FALL_SPEED,
  clamp,
  getCenteredRect,
  getTopLeftRect,
  lerp,
  rectsOverlap,
  type CombatContext,
  type EventQueue,
  type RuntimeCrate,
  type RuntimeDeployable,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimePickup,
  type RuntimeProp,
  type WorldBounds,
} from './runtime';
import { damageProp, detonateBarrel } from './weapons';

export const PARTY_CRATE_WIDTH = 46;
export const PARTY_CRATE_HEIGHT = 46;
export const PARTY_CRATE_HP = 30;
export const PARTY_PICKUP_RADIUS = 19;
export const PARTY_PICKUP_LIFE_MS = 16000;
export const PARTY_MAX_CRATES = 4;
export const PARTY_MAX_EVENT_CRATES = 6;
export const PARTY_MAX_PICKUPS = 7;
export const PARTY_PARACHUTE_VY = 115;
export const PARTY_SWAY_AMP = 26;
export const PARTY_SWAY_FREQ = 2.6;

export const PARTY_BARREL_WIDTH = 34;
export const PARTY_BARREL_HEIGHT = 46;
export const PARTY_BARREL_HP = 32;
export const PARTY_BARREL_RADIUS = 145;
export const PARTY_BARREL_DAMAGE = 68;

export const PARTY_BANANA_WIDTH = 30;
export const PARTY_BANANA_HEIGHT = 22;
export const PARTY_DRONE_WIDTH = 32;
export const PARTY_DRONE_HEIGHT = 24;

export const PARTY_OPENING_DROP_MS = 3500;
export const PARTY_FINALE_DROP_MS = 3500;
export const PARTY_LATE_DROP_MS = 4200;
export const PARTY_EVENT_1_THRESHOLD_MS = 66000;
export const PARTY_EVENT_2_THRESHOLD_MS = 36000;
export const PARTY_RESCUE_HP_THRESHOLD = 0.3;

export const PARTY_PICKUP_KINDS: readonly PickupKind[] = [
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
];

export interface PartyEventMeta {
  name: string;
  color: string;
  icon: string;
  durationMs: number;
}

export const PARTY_EVENT_META: Readonly<Record<PartyEventId, PartyEventMeta>> = {
  airdrop_bonanza: {
    name: '空投大狂欢',
    color: '#ffd06b',
    icon: 'star',
    durationMs: 12000,
  },
  moon_bounce: {
    name: '失重弹跳派对',
    color: '#6be7ff',
    icon: 'wings',
    durationMs: 13000,
  },
  barrel_fiesta: {
    name: '爆爆桶嘉年华',
    color: '#ff7034',
    icon: 'flame',
    durationMs: 12000,
  },
  turbo_mayhem: {
    name: '无限火力热潮',
    color: '#ff4eb8',
    icon: 'bolt',
    durationMs: 12000,
  },
  finale_frenzy: {
    name: '决胜狂欢时刻',
    color: '#ff4b3e',
    icon: 'crown',
    durationMs: PVP_PARTY_RULES.suddenDeathSec * 1000,
  },
};

const RANDOM_EVENT_POOL: readonly PartyEventId[] = [
  'airdrop_bonanza',
  'moon_bounce',
  'barrel_fiesta',
  'turbo_mayhem',
];

const ROCKET_COLORS = ['#ff595e', '#ffca3a', '#8ac926', '#1982c4'] as const;
const DISCO_COLORS = ['#ff4eb8', '#58e0f7', '#ffe066'] as const;

export function rollPartyPickupKind(
  collector: RuntimeEntity,
  opponent: RuntimeEntity,
  rng: () => number,
): PickupKind {
  const oppRatio = opponent.hp / Math.max(1, opponent.maxHp);
  const colRatio = collector.hp / Math.max(1, collector.maxHp);
  const deficit = oppRatio - colRatio;

  let weights: Array<[PickupKind, number]>;
  if (deficit >= 0.25) {
    weights = [
      ['jackpot_star', 16],
      ['giant_mech', 16],
      ['shield_charge', 14],
      ['repair', 16],
      ['homing_flock', 14],
      ['party_drone', 10],
      ['shrink_ray', 3],
      ['spring_boots', 3],
      ['banana_trap', 3],
      ['disco_balls', 3],
      ['anvil_rain', 3],
      ['swap_blink', 3],
      ['overcharge', 3],
      ['rapid_fire', 3],
    ];
  } else if (deficit <= -0.25) {
    weights = [
      ['jackpot_star', 0],
      ['banana_trap', 14],
      ['disco_balls', 14],
      ['spring_boots', 14],
      ['swap_blink', 13],
      ['shrink_ray', 13],
      ['rapid_fire', 11],
      ['overcharge', 11],
      ['anvil_rain', 9],
      ['homing_flock', 5],
      ['party_drone', 5],
      ['shield_charge', 4],
      ['giant_mech', 4],
      ['repair', 3],
    ];
  } else {
    weights = [
      ['shield_charge', 9],
      ['giant_mech', 8],
      ['shrink_ray', 8],
      ['spring_boots', 9],
      ['homing_flock', 9],
      ['banana_trap', 8],
      ['disco_balls', 9],
      ['anvil_rain', 8],
      ['swap_blink', 7],
      ['party_drone', 8],
      ['jackpot_star', 5],
      ['repair', 8],
      ['overcharge', 8],
      ['rapid_fire', 8],
    ];
  }

  let total = 0;
  for (const [, w] of weights) total += w;
  let roll = rng() * total;
  for (const [kind, w] of weights) {
    if (w <= 0) continue;
    roll -= w;
    if (roll <= 0) return kind;
  }
  return 'disco_balls';
}

export function rollPartyCrateTier(rng: () => number): 'normal' | 'mystery' | 'golden' {
  const r = rng();
  if (r < 0.16) return 'golden';
  if (r < 0.64) return 'mystery';
  return 'normal';
}

export function pickPartyEventSchedule(rng: () => number): PartyEventId[] {
  const pool = [...RANDOM_EVENT_POOL];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1)) % (i + 1);
    const tmp = pool[i]!;
    pool[i] = pool[j]!;
    pool[j] = tmp;
  }
  return [pool[0]!, pool[1]!];
}

export function spawnPartyCrate(
  crates: RuntimeCrate[],
  bounds: WorldBounds,
  rng: () => number,
  nextCrateId: () => string,
  events: EventQueue,
  options?: {
    x?: number;
    tier?: 'normal' | 'mystery' | 'golden';
    allowOverflow?: boolean;
    guaranteed?: PickupKind;
    collector?: RuntimeEntity;
    opponent?: RuntimeEntity;
  },
): RuntimeCrate | null {
  const cap = options?.allowOverflow ? PARTY_MAX_EVENT_CRATES : PARTY_MAX_CRATES;
  if (crates.length >= cap) return null;

  const tier = options?.tier ?? rollPartyCrateTier(rng);
  const minX = bounds.wallInset + 56;
  const maxX = Math.max(minX, bounds.worldWidth - bounds.wallInset - 56);
  const rawX =
    options?.x !== undefined ? options.x : minX + rng() * Math.max(1, maxX - minX);
  const baseX = clamp(rawX, minX, maxX);

  let guaranteed: PickupKind | undefined = options?.guaranteed;
  if (tier === 'normal' && !guaranteed) {
    if (options?.collector && options?.opponent) {
      guaranteed = rollPartyPickupKind(options.collector, options.opponent, rng);
    } else {
      guaranteed =
        PARTY_PICKUP_KINDS[Math.floor(rng() * PARTY_PICKUP_KINDS.length) % PARTY_PICKUP_KINDS.length] ??
        'disco_balls';
    }
  }
  if (tier !== 'normal') {
    guaranteed = undefined;
  }

  const crate: RuntimeCrate = {
    id: nextCrateId(),
    x: baseX,
    y: -48,
    width: PARTY_CRATE_WIDTH,
    height: PARTY_CRATE_HEIGHT,
    hp: PARTY_CRATE_HP,
    maxHp: PARTY_CRATE_HP,
    hitFlash: 0,
    dropHint: tier === 'normal' ? (guaranteed ?? 'mystery') : 'mystery',
    guaranteed,
    vy: PARTY_PARACHUTE_VY,
    grounded: false,
    standingPlatformIdx: -1,
    tier,
    parachute: true,
    swayPhase: rng() * Math.PI * 2,
    baseX,
  };
  crates.push(crate);
  events.emitAudio('party_drop', { volume: 0.45, pitch: tier === 'golden' ? 1.28 : 1 });
  return crate;
}

export function spawnPartyPickup(
  pickups: RuntimePickup[],
  bounds: WorldBounds,
  nextPickupId: () => string,
  x: number,
  y: number,
  kind: PickupKind,
  vx = 0,
  vy = -220,
): RuntimePickup {
  while (pickups.length >= PARTY_MAX_PICKUPS) {
    pickups.shift();
  }
  const minX = bounds.wallInset + PARTY_PICKUP_RADIUS + 8;
  const maxX = Math.max(minX, bounds.worldWidth - bounds.wallInset - PARTY_PICKUP_RADIUS - 8);
  const pickup: RuntimePickup = {
    id: nextPickupId(),
    kind,
    x: clamp(x, minX, maxX),
    y: Math.max(40, y),
    vy,
    vx,
    radius: PARTY_PICKUP_RADIUS,
    value: 1,
    bobPhase: 0,
    lifeRatio: 1,
    grounded: false,
    ageMs: 0,
    maxLifeMs: PARTY_PICKUP_LIFE_MS,
    standingPlatformIdx: -1,
  };
  pickups.push(pickup);
  return pickup;
}

export function handlePartyCrateBroken(
  ctx: CombatContext,
  crate: RuntimeCrate,
  breaker: RuntimeEntity,
  opponent: RuntimeEntity,
  pickups: RuntimePickup[],
  nextPickupId: () => string,
): void {
  const cy = crate.y + crate.height * 0.4;
  if (crate.tier === 'golden') {
    const count = ctx.rng() < 0.5 ? 2 : 3;
    const chosen: PickupKind[] = [];
    for (let i = 0; i < count; i++) {
      let picked = rollPartyPickupKind(breaker, opponent, ctx.rng);
      for (let retry = 0; retry < 12 && chosen.includes(picked); retry++) {
        picked = rollPartyPickupKind(breaker, opponent, ctx.rng);
      }
      if (chosen.includes(picked)) {
        const fallback = PARTY_PICKUP_KINDS.find((k) => !chosen.includes(k));
        if (fallback) picked = fallback;
      }
      chosen.push(picked);
    }

    for (let i = 0; i < chosen.length; i++) {
      const spreadIdx = i - (chosen.length - 1) * 0.5;
      spawnPartyPickup(
        pickups,
        ctx.bounds,
        nextPickupId,
        crate.x + spreadIdx * 24,
        cy,
        chosen[i]!,
        spreadIdx * 175,
        -290 - (i % 2) * 45,
      );
    }

    ctx.events.emitVfx('shockwave', crate.x, cy, {
      radius: 120,
      color: '#ffd06b',
      intensity: 1.35,
      durationMs: 320,
    });
    ctx.events.emitVfx('hit_text', crate.x, crate.y - 22, {
      text: 'GOLDEN!',
      color: '#ffd06b',
      intensity: 1.4,
    });
    ctx.events.emitAudio('party_jackpot', { volume: 0.72, pitch: 1.15 });
    return;
  }

  const dropKind =
    crate.tier === 'normal' && crate.guaranteed
      ? crate.guaranteed
      : rollPartyPickupKind(breaker, opponent, ctx.rng);
  spawnPartyPickup(pickups, ctx.bounds, nextPickupId, crate.x, cy, dropKind, 0, -230);
}

export function stepPartyCrates(
  crates: RuntimeCrate[],
  platforms: readonly PlatformDef[],
  bounds: WorldBounds,
  dtSec: number,
  events: EventQueue,
): void {
  const minX = bounds.wallInset + 40;
  const maxX = Math.max(minX, bounds.worldWidth - bounds.wallInset - 40);

  for (const crate of crates) {
    crate.hitFlash = Math.max(0, crate.hitFlash - dtSec * 6);

    if (crate.parachute) {
      const nextPhase = (crate.swayPhase ?? 0) + dtSec * PARTY_SWAY_FREQ;
      crate.swayPhase = nextPhase;
      const baseX = crate.baseX ?? crate.x;
      crate.x = clamp(baseX + Math.sin(nextPhase) * PARTY_SWAY_AMP, minX, maxX);

      const prevBottom = crate.y + crate.height;
      crate.vy = PARTY_PARACHUTE_VY;
      crate.y += crate.vy * dtSec;
      const newBottom = crate.y + crate.height;

      let landed = false;
      for (let i = 0; i < platforms.length; i++) {
        const plat = platforms[i]!;
        if (plat.broken) continue;
        if (crate.x + crate.width * 0.35 < plat.x || crate.x - crate.width * 0.35 > plat.x + plat.width) {
          continue;
        }
        const surfY = getPlatformSurfaceY(plat, crate.x);
        if (prevBottom <= surfY + 10 && newBottom >= surfY) {
          crate.y = surfY - crate.height;
          crate.vy = 0;
          crate.grounded = true;
          crate.parachute = false;
          crate.standingPlatformIdx = i;
          landed = true;
          break;
        }
      }

      if (!landed && crate.y + crate.height >= bounds.groundY) {
        crate.y = bounds.groundY - crate.height;
        crate.vy = 0;
        crate.grounded = true;
        crate.parachute = false;
        crate.standingPlatformIdx = -1;
        landed = true;
      }

      if (landed) {
        events.emitVfx('smoke', crate.x, crate.y + crate.height, {
          radius: 20,
          intensity: 0.5,
        });
        events.emitAudio('party_drop', { volume: 0.34, pitch: 0.92 });
      }
      continue;
    }

    let carried = false;
    if (crate.grounded && crate.standingPlatformIdx >= 0) {
      const plat = platforms[crate.standingPlatformIdx];
      if (plat && !plat.broken) {
        const carryX = ((plat.vx ?? 0) + (plat.conveyorSpeed ?? 0)) * dtSec;
        crate.x = clamp(crate.x + carryX, minX, maxX);
        if (crate.x >= plat.x && crate.x <= plat.x + plat.width) {
          crate.y = getPlatformSurfaceY(plat, crate.x) - crate.height;
          crate.vy = 0;
          carried = true;
        } else {
          crate.grounded = false;
          crate.standingPlatformIdx = -1;
        }
      } else {
        crate.grounded = false;
        crate.standingPlatformIdx = -1;
      }
    }

    if (!carried && (!crate.grounded || crate.y + crate.height < bounds.groundY - 1)) {
      const prevBottom = crate.y + crate.height;
      crate.vy = Math.min(MAX_FALL_SPEED, crate.vy + GRAVITY * dtSec);
      crate.y += crate.vy * dtSec;
      const newBottom = crate.y + crate.height;
      for (let i = 0; i < platforms.length; i++) {
        const plat = platforms[i]!;
        if (plat.broken) continue;
        if (crate.x < plat.x || crate.x > plat.x + plat.width) continue;
        const surfY = getPlatformSurfaceY(plat, crate.x);
        if (crate.vy >= 0 && prevBottom <= surfY + 12 && newBottom >= surfY) {
          crate.y = surfY - crate.height;
          crate.vy = 0;
          crate.grounded = true;
          crate.standingPlatformIdx = i;
          break;
        }
      }
      if (crate.y + crate.height >= bounds.groundY) {
        crate.y = bounds.groundY - crate.height;
        crate.vy = 0;
        crate.grounded = true;
        crate.standingPlatformIdx = -1;
      }
    }
  }
}

export function stepPartyPickups(
  pickups: RuntimePickup[],
  platforms: readonly PlatformDef[],
  bounds: WorldBounds,
  dtSec: number,
  gravityScale = 1,
): void {
  const dtMs = dtSec * 1000;
  const minX = bounds.wallInset + PARTY_PICKUP_RADIUS + 4;
  const maxX = Math.max(minX, bounds.worldWidth - bounds.wallInset - PARTY_PICKUP_RADIUS - 4);

  for (let i = pickups.length - 1; i >= 0; i--) {
    const p = pickups[i]!;
    p.ageMs += dtMs;
    p.bobPhase += dtSec * 5;
    p.lifeRatio = clamp(1 - p.ageMs / p.maxLifeMs, 0, 1);
    if (p.ageMs >= p.maxLifeMs) {
      pickups.splice(i, 1);
      continue;
    }

    if (p.vx && Math.abs(p.vx) > 2) {
      p.x = clamp(p.x + p.vx * dtSec, minX, maxX);
      const drag = p.grounded ? 6.5 : 2.2;
      p.vx *= Math.max(0, 1 - drag * dtSec);
      if (Math.abs(p.vx) <= 2) p.vx = 0;
    }

    let carried = false;
    if (p.grounded && p.standingPlatformIdx >= 0) {
      const plat = platforms[p.standingPlatformIdx];
      if (plat && !plat.broken) {
        const carryX = ((plat.vx ?? 0) + (plat.conveyorSpeed ?? 0)) * dtSec;
        p.x = clamp(p.x + carryX, minX, maxX);
        if (p.x >= plat.x && p.x <= plat.x + plat.width) {
          p.y = getPlatformSurfaceY(plat, p.x) - p.radius;
          p.vy = 0;
          carried = true;
        } else {
          p.grounded = false;
          p.standingPlatformIdx = -1;
        }
      } else {
        p.grounded = false;
        p.standingPlatformIdx = -1;
      }
    }

    if (!carried && (!p.grounded || p.y + p.radius < bounds.groundY - 1)) {
      const prevBottom = p.y + p.radius;
      p.vy = Math.min(760, p.vy + GRAVITY * gravityScale * dtSec);
      p.y += p.vy * dtSec;
      const newBottom = p.y + p.radius;
      for (let pi = 0; pi < platforms.length; pi++) {
        const plat = platforms[pi]!;
        if (plat.broken) continue;
        if (p.x < plat.x || p.x > plat.x + plat.width) continue;
        const surfY = getPlatformSurfaceY(plat, p.x);
        if (p.vy >= 0 && prevBottom <= surfY + 12 && newBottom >= surfY) {
          p.y = surfY - p.radius;
          p.vy = 0;
          p.grounded = true;
          p.standingPlatformIdx = pi;
          break;
        }
      }
      if (p.y + p.radius >= bounds.groundY) {
        p.y = bounds.groundY - p.radius;
        p.vy = 0;
        p.grounded = true;
        p.standingPlatformIdx = -1;
      }
    }
  }
}

export function stepPartyProps(
  ctx: CombatContext,
  props: RuntimeProp[],
  platforms: readonly PlatformDef[],
  hazards: readonly RuntimeHazard[],
  entities: readonly RuntimeEntity[],
  dtSec: number,
  dtMs: number,
): void {
  const minX = ctx.bounds.wallInset;
  const maxX = Math.max(minX, ctx.bounds.worldWidth - ctx.bounds.wallInset);

  for (const prop of props) {
    prop.hitFlash = Math.max(0, prop.hitFlash - dtSec * 6);
    prop.muzzleFlash = Math.max(0, prop.muzzleFlash - dtSec * 9);

    if (!prop.alive) {
      prop.destroyAgeMs += dtMs;
      continue;
    }

    if (prop.kind === 'barrel' && prop.chainDetonateTimerMs !== null) {
      prop.chainDetonateTimerMs -= dtMs;
      prop.hitFlash = 1;
      if (prop.chainDetonateTimerMs <= 0) {
        detonateBarrel(ctx, prop, null);
        continue;
      }
    }

    let carried = false;
    if (prop.grounded && prop.standingPlatformIdx >= 0) {
      const carrier = platforms[prop.standingPlatformIdx];
      if (carrier && !carrier.broken) {
        const carryX = ((carrier.vx ?? 0) + (carrier.conveyorSpeed ?? 0)) * dtSec;
        prop.x = clamp(prop.x + carryX, minX, Math.max(minX, maxX - prop.width));
        const cx = prop.x + prop.width * 0.5;
        if (cx >= carrier.x && cx <= carrier.x + carrier.width) {
          prop.y = getPlatformSurfaceY(carrier, cx) - prop.height;
          prop.vy = 0;
          carried = true;
        } else {
          prop.standingPlatformIdx = -1;
          prop.grounded = false;
        }
      } else {
        prop.standingPlatformIdx = -1;
        prop.grounded = false;
      }
    }

    if (!carried && (!prop.grounded || prop.y + prop.height < ctx.bounds.groundY - 1)) {
      const prevBottom = prop.y + prop.height;
      prop.vy = Math.min(MAX_FALL_SPEED, prop.vy + GRAVITY * (ctx.gravityScale ?? 1) * dtSec);
      prop.y += prop.vy * dtSec;
      const newBottom = prop.y + prop.height;
      const cx = prop.x + prop.width * 0.5;
      for (let i = 0; i < platforms.length; i++) {
        const plat = platforms[i]!;
        if (plat.broken) continue;
        if (cx < plat.x || cx > plat.x + plat.width) continue;
        const surfY = getPlatformSurfaceY(plat, cx);
        if (prop.vy >= 0 && prevBottom <= surfY + 12 && newBottom >= surfY) {
          prop.y = surfY - prop.height;
          prop.vy = 0;
          prop.grounded = true;
          prop.standingPlatformIdx = i;
          break;
        }
      }
      if (prop.y + prop.height >= ctx.bounds.groundY) {
        prop.y = ctx.bounds.groundY - prop.height;
        prop.vy = 0;
        prop.grounded = true;
        prop.standingPlatformIdx = -1;
      }
    }

    if (prop.kind !== 'barrel') continue;
    const bRect = getTopLeftRect(prop.x, prop.y, prop.width, prop.height);
    for (const h of hazards) {
      if (!h.active || h.kind === 'updraft_vent') continue;
      const hRect = getTopLeftRect(h.x, h.y, h.width, h.height);
      if (rectsOverlap(bRect, hRect)) {
        damageProp(ctx, prop, Math.max(60, h.def.damage * 3) * dtSec, null);
        break;
      }
    }
    if (!prop.alive) continue;

    for (const ent of entities) {
      if (!ent.alive) continue;
      if (!(ent.flags.dashing || Math.abs(ent.vx) >= 240)) continue;
      const w = ent.width * ent.sizeScale;
      const h = ent.height * ent.sizeScale;
      const eRect = getCenteredRect(ent.x, ent.y + ent.height - h, w, h);
      if (rectsOverlap(eRect, bRect)) {
        damageProp(ctx, prop, Math.max(prop.hp, PARTY_BARREL_HP), ent);
        break;
      }
    }
  }
}

export function applyPartyPickupEffect(
  ctx: CombatContext,
  collector: RuntimeEntity,
  opponent: RuntimeEntity,
  kind: PickupKind,
  x: number,
  y: number,
): void {
  const cy = collector.y + collector.height * 0.5;
  const oppCy = opponent.y + opponent.height * 0.5;

  let pickupColor = '#ffd06b';

  switch (kind) {
    case 'shield_charge':
      collector.shieldCharges = Math.min(4, collector.shieldCharges + 1);
      collector.maxShieldCharges = Math.max(4, collector.maxShieldCharges);
      collector.partyBubbleTimerMs = Math.max(collector.partyBubbleTimerMs, 3500);
      pickupColor = '#7efaff';
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 24, {
        text: 'BUBBLE!',
        color: '#7efaff',
        intensity: 1.25,
      });
      ctx.events.emitAudio('pickup', { volume: 0.72, pitch: 1.1 });
      break;

    case 'giant_mech':
      collector.giantTimerMs = 7500;
      collector.shrunkTimerMs = 0;
      collector.targetSizeScale = 1.42;
      pickupColor = '#ffaa3b';
      ctx.events.emitVfx('shockwave', collector.x, cy, {
        radius: 140,
        color: '#ffaa3b',
        intensity: 1.3,
        durationMs: 320,
      });
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 28, {
        text: 'GIANT!',
        color: '#ffaa3b',
        intensity: 1.4,
      });
      ctx.events.emitAudio('overdrive_activate', { volume: 0.78, pitch: 0.85 });
      break;

    case 'shrink_ray':
      pickupColor = '#6be7ff';
      ctx.events.emitVfx('lightning', collector.x, cy, {
        dx: opponent.x - collector.x,
        dy: oppCy - cy,
        color: '#6be7ff',
        intensity: 1.25,
        durationMs: 320,
      });
      opponent.shrunkTimerMs = 6500;
      opponent.giantTimerMs = 0;
      opponent.targetSizeScale = 0.68;
      ctx.events.emitVfx('hit_text', opponent.x, opponent.y - 20, {
        text: 'MINI!',
        color: '#6be7ff',
        intensity: 1.3,
      });
      ctx.events.emitAudio('cryo_hit', { volume: 0.75, pitch: 1.35 });
      break;

    case 'spring_boots':
      collector.springBootsTimerMs = 8000;
      collector.airJumpsLeft = Math.max(collector.airJumpsLeft, collector.stats.airJumps + 1);
      pickupColor = '#8ac926';
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 24, {
        text: 'SPRING!',
        color: '#9ef048',
        intensity: 1.25,
      });
      ctx.events.emitAudio('party_boing', { volume: 0.75, pitch: 1.05 });
      break;

    case 'homing_flock': {
      pickupColor = '#ff595e';
      const dirToOpp = opponent.x >= collector.x ? 1 : -1;
      for (let i = 0; i < 4; i++) {
        const offset = (i - 1.5) * 0.24;
        const launchAngle = -Math.PI * 0.5 + dirToOpp * 0.32 + offset;
        const speed = 460;
        const sx = collector.x + (i - 1.5) * 14;
        const sy = collector.y - 8;
        ctx.projectiles.push({
          id: ctx.nextProjectileId(),
          ownerId: collector.id,
          sourceRefId: collector.id,
          team: collector.team,
          ownerTeam: collector.team,
          kind: 'party_rocket',
          x: sx,
          y: sy,
          prevX: sx,
          prevY: sy,
          vx: Math.cos(launchAngle) * speed,
          vy: Math.sin(launchAngle) * speed,
          radius: 7,
          angle: launchAngle,
          damage: 16,
          blastRadius: 48,
          color: ROCKET_COLORS[i % ROCKET_COLORS.length]!,
          ageMs: 0,
          maxLifeMs: 3600,
          piercing: false,
          gravityScale: 0.05,
          homingStrength: 5.2,
          trail: [{ x: sx, y: sy }],
          hitIds: new Set<string>(),
          armorBypass: 0.2,
          knockback: 130,
          pullForce: 0,
        });
      }
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 24, {
        text: 'PARTY!',
        color: '#ffca3a',
        intensity: 1.3,
      });
      ctx.events.emitAudio('fire_missile', { volume: 0.72, pitch: 1.2 });
      break;
    }

    case 'banana_trap': {
      pickupColor = '#ffe066';
      if (!ctx.deployables) ctx.deployables = [];
      const minX = ctx.bounds.wallInset + PARTY_BANANA_WIDTH * 0.5 + 8;
      const maxX = Math.max(
        minX,
        ctx.bounds.worldWidth - ctx.bounds.wallInset - PARTY_BANANA_WIDTH * 0.5 - 8,
      );
      const offsets = [-56, 56];
      for (const ox of offsets) {
        const dep: RuntimeDeployable = {
          id: ctx.nextDeployableId ? ctx.nextDeployableId() : `banana_${ctx.projectiles.length}_${ox}`,
          ownerId: collector.id,
          team: collector.team,
          kind: 'banana_trap',
          x: clamp(collector.x + ox, minX, maxX),
          y: collector.y + collector.height - PARTY_BANANA_HEIGHT - 10,
          width: PARTY_BANANA_WIDTH,
          height: PARTY_BANANA_HEIGHT,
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
          vy: -120,
          grounded: false,
          hitFlash: 0,
          damage: 10,
          range: 0,
          detonated: false,
          ownerIsPlayer: collector.isPlayer,
          standingPlatformIdx: -1,
        };
        ctx.deployables.push(dep);
      }
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 24, {
        text: 'SLIP!',
        color: '#ffe066',
        intensity: 1.2,
      });
      ctx.events.emitAudio('party_drop', { volume: 0.68, pitch: 1.2 });
      break;
    }

    case 'disco_balls': {
      pickupColor = '#ff4eb8';
      const baseAngle = opponent.x >= collector.x ? -0.35 : Math.PI + 0.35;
      const spread = [-0.28, 0, 0.28];
      for (let i = 0; i < spread.length; i++) {
        const angle = baseAngle + spread[i]!;
        const speed = 560;
        const sx = collector.x + Math.cos(angle) * 28;
        const sy = collector.y + collector.height * 0.4;
        ctx.projectiles.push({
          id: ctx.nextProjectileId(),
          ownerId: collector.id,
          sourceRefId: collector.id,
          team: collector.team,
          ownerTeam: collector.team,
          kind: 'disco_ball',
          x: sx,
          y: sy,
          prevX: sx,
          prevY: sy,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          radius: 11,
          angle,
          damage: 15,
          blastRadius: 0,
          color: DISCO_COLORS[i % DISCO_COLORS.length]!,
          ageMs: 0,
          maxLifeMs: 5200,
          piercing: false,
          gravityScale: 0.35,
          bouncesLeft: 6,
          partyBounceCooldowns: new Map<string, number>(),
          trail: [{ x: sx, y: sy }],
          hitIds: new Set<string>(),
          armorBypass: 0.12,
          knockback: 185,
          pullForce: 0,
        });
      }
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 24, {
        text: 'BOING!',
        color: '#ff4eb8',
        intensity: 1.28,
      });
      ctx.events.emitAudio('party_boing', { volume: 0.78, pitch: 1.15 });
      break;
    }

    case 'anvil_rain': {
      pickupColor = '#9aa8b8';
      const minX = ctx.bounds.wallInset + 40;
      const maxX = Math.max(minX, ctx.bounds.worldWidth - ctx.bounds.wallInset - 40);
      const offsets = [-110, 0, 110];
      for (const ox of offsets) {
        const ax = clamp(opponent.x + ox, minX, maxX);
        ctx.projectiles.push({
          id: ctx.nextProjectileId(),
          ownerId: collector.id,
          sourceRefId: collector.id,
          team: collector.team,
          ownerTeam: collector.team,
          kind: 'party_anvil',
          x: ax,
          y: 80,
          prevX: ax,
          prevY: 80,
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
          anvilHoverMs: 650,
          anvilTargetX: ax,
          anvilGroundY: ctx.bounds.groundY,
          trail: [{ x: ax, y: 80 }],
          hitIds: new Set<string>(),
          armorBypass: 0.35,
          knockback: 260,
          pullForce: 0,
        });
      }
      ctx.events.emitVfx('hit_text', opponent.x, 120, {
        text: '100T!',
        color: '#ffe066',
        intensity: 1.38,
      });
      ctx.events.emitAudio('party_drop', { volume: 0.72, pitch: 0.78 });
      break;
    }

    case 'swap_blink':
      pickupColor = '#c57aff';
      collector.swapTimerMs = 450;
      collector.swapPartnerId = opponent.id;
      collector.swapTargetX = opponent.x;
      collector.swapTargetY = oppCy;
      opponent.swapTargetX = collector.x;
      opponent.swapTargetY = cy;
      ctx.events.emitVfx('lightning', collector.x, cy, {
        dx: opponent.x - collector.x,
        dy: oppCy - cy,
        color: '#ff4eb8',
        intensity: 1.2,
        durationMs: 420,
      });
      ctx.events.emitVfx('afterimage', collector.x, cy, {
        radius: 42,
        color: '#ff4eb8',
        intensity: 1.1,
        durationMs: 360,
      });
      ctx.events.emitVfx('afterimage', opponent.x, oppCy, {
        radius: 42,
        color: '#58e0f7',
        intensity: 1.1,
        durationMs: 360,
      });
      ctx.events.emitAudio('party_swap', { volume: 0.7, pitch: 0.85 });
      break;

    case 'party_drone': {
      pickupColor = '#58e0f7';
      if (!ctx.deployables) ctx.deployables = [];
      const existing = ctx.deployables.find(
        (d) => d.alive && d.ownerId === collector.id && d.kind === 'party_drone',
      );
      if (existing) {
        existing.ageMs = 0;
        existing.hp = 38;
        existing.maxHp = 38;
        existing.lifeRatio = 1;
        existing.x = collector.x - collector.facing * 28;
        existing.y = collector.y - 38;
      } else {
        ctx.deployables.push({
          id: ctx.nextDeployableId ? ctx.nextDeployableId() : `drone_${collector.id}`,
          ownerId: collector.id,
          team: collector.team,
          kind: 'party_drone',
          x: collector.x - collector.facing * 28,
          y: collector.y - 38,
          width: PARTY_DRONE_WIDTH,
          height: PARTY_DRONE_HEIGHT,
          hp: 38,
          maxHp: 38,
          aimAngle: collector.facing === 1 ? 0 : Math.PI,
          muzzleFlash: 0,
          lifeRatio: 1,
          alive: true,
          levelTier: 0,
          ageMs: 0,
          maxLifeMs: 10000,
          fireCooldownMs: 260,
          missileCooldownMs: 0,
          vy: 0,
          grounded: false,
          hitFlash: 0,
          damage: 10,
          range: 520,
          detonated: false,
          ownerIsPlayer: collector.isPlayer,
        });
      }
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 24, {
        text: 'DRONE!',
        color: '#58e0f7',
        intensity: 1.2,
      });
      ctx.events.emitAudio('turret_deploy', { volume: 0.65, pitch: 1.25 });
      break;
    }

    case 'jackpot_star': {
      pickupColor = '#ffe066';
      const heal = Math.round(collector.maxHp * 0.25);
      collector.hp = Math.min(collector.maxHp, collector.hp + heal);
      collector.jackpotTimerMs = 5500;
      collector.ammo = collector.maxAmmo;
      collector.weaponHeat = 0;
      ctx.events.emitVfx('overdrive_burst', collector.x, cy, {
        radius: 175,
        color: '#ffe066',
        secondaryColor: '#ff4eb8',
        intensity: 1.45,
        durationMs: 420,
      });
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 30, {
        text: 'JACKPOT!',
        color: '#ffe066',
        intensity: 1.5,
      });
      ctx.events.emitAudio('party_jackpot', { volume: 0.85 });
      break;
    }

    case 'repair': {
      const heal = Math.round(collector.maxHp * 0.3);
      collector.hp = Math.min(collector.maxHp, collector.hp + heal);
      pickupColor = '#6ef58f';
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 22, {
        text: '+HP',
        color: '#6ef58f',
        intensity: 1.2,
      });
      ctx.events.emitAudio('pickup', { volume: 0.72 });
      break;
    }

    case 'overcharge':
      collector.flags.overchargeTimerMs = Math.max(collector.flags.overchargeTimerMs, 8000);
      pickupColor = '#ff9d2e';
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 22, {
        text: 'DMG+!',
        color: '#ff9d2e',
        intensity: 1.2,
      });
      ctx.events.emitAudio('pickup', { volume: 0.72 });
      break;

    case 'rapid_fire':
      collector.flags.rapidFireTimerMs = Math.max(collector.flags.rapidFireTimerMs, 8000);
      pickupColor = '#5ee3ff';
      ctx.events.emitVfx('hit_text', collector.x, collector.y - 22, {
        text: 'ROF+!',
        color: '#5ee3ff',
        intensity: 1.2,
      });
      ctx.events.emitAudio('pickup', { volume: 0.72 });
      break;

    case 'ammo':
    case 'scrap':
      collector.ammo = collector.maxAmmo;
      ctx.events.emitAudio('pickup', { volume: 0.6 });
      break;
  }

  ctx.events.emitVfx('pickup', x, y, {
    radius: 36,
    color: pickupColor,
    intensity: 1.1,
  });
}

export function stepPartyEntityTimers(
  ctx: CombatContext,
  ent: RuntimeEntity,
  entities: readonly RuntimeEntity[],
  dtMs: number,
): void {
  if (ent.partyBubbleTimerMs > 0) {
    ent.partyBubbleTimerMs = Math.max(0, ent.partyBubbleTimerMs - dtMs);
  }
  if (ent.giantTimerMs > 0) {
    ent.giantTimerMs = Math.max(0, ent.giantTimerMs - dtMs);
  }
  if (ent.shrunkTimerMs > 0) {
    ent.shrunkTimerMs = Math.max(0, ent.shrunkTimerMs - dtMs);
  }
  if (ent.springBootsTimerMs > 0) {
    ent.springBootsTimerMs = Math.max(0, ent.springBootsTimerMs - dtMs);
  }
  if (ent.jackpotTimerMs > 0) {
    ent.jackpotTimerMs = Math.max(0, ent.jackpotTimerMs - dtMs);
    ent.weaponHeat = 0;
  }

  ent.targetSizeScale = ent.giantTimerMs > 0 ? 1.42 : ent.shrunkTimerMs > 0 ? 0.68 : 1;
  if (Math.abs(ent.sizeScale - ent.targetSizeScale) > 0.004) {
    ent.sizeScale = lerp(ent.sizeScale, ent.targetSizeScale, clamp((dtMs / 1000) * 10, 0, 1));
  } else {
    ent.sizeScale = ent.targetSizeScale;
  }

  if (ent.swapTimerMs > 0) {
    const partner = ent.swapPartnerId
      ? (entities.find((e) => e.id === ent.swapPartnerId && e.alive) ?? null)
      : null;
    if (!partner || !ent.alive) {
      ent.swapTimerMs = 0;
      ent.swapPartnerId = null;
      ent.swapTargetX = undefined;
      ent.swapTargetY = undefined;
      if (partner) {
        partner.swapTargetX = undefined;
        partner.swapTargetY = undefined;
      }
      return;
    }

    ent.swapTimerMs = Math.max(0, ent.swapTimerMs - dtMs);
    ent.swapTargetX = partner.x;
    ent.swapTargetY = partner.y + partner.height * 0.5;
    partner.swapTargetX = ent.x;
    partner.swapTargetY = ent.y + ent.height * 0.5;

    if (ent.swapTimerMs <= 0) {
      const aX = ent.x;
      const aFeetY = ent.y + ent.height;
      const bX = partner.x;
      const bFeetY = partner.y + partner.height;

      const aHalfW = ent.width * ent.sizeScale * 0.5;
      const bHalfW = partner.width * partner.sizeScale * 0.5;

      ent.x = clamp(
        bX,
        ctx.bounds.wallInset + aHalfW,
        ctx.bounds.worldWidth - ctx.bounds.wallInset - aHalfW,
      );
      partner.x = clamp(
        aX,
        ctx.bounds.wallInset + bHalfW,
        ctx.bounds.worldWidth - ctx.bounds.wallInset - bHalfW,
      );
      ent.y = clamp(bFeetY - ent.height, 24, ctx.bounds.groundY - ent.height);
      partner.y = clamp(aFeetY - partner.height, 24, ctx.bounds.groundY - partner.height);

      ent.standingPlatformIdx = -1;
      partner.standingPlatformIdx = -1;
      ent.flags.grounded = false;
      partner.flags.grounded = false;
      ent.flags.invulnTimerMs = Math.max(ent.flags.invulnTimerMs, 420);
      partner.flags.invulnTimerMs = Math.max(partner.flags.invulnTimerMs, 420);
      ent.vx *= 0.25;
      ent.vy = Math.min(0, ent.vy * 0.25);
      partner.vx *= 0.25;
      partner.vy = Math.min(0, partner.vy * 0.25);

      ent.swapPartnerId = null;
      ent.swapTargetX = undefined;
      ent.swapTargetY = undefined;
      partner.swapTargetX = undefined;
      partner.swapTargetY = undefined;

      ctx.events.emitAudio('party_swap', { volume: 0.85, pitch: 1.2 });
      ctx.events.emitVfx('shockwave', ent.x, ent.y + ent.height * 0.5, {
        radius: 95,
        color: '#ff4eb8',
        intensity: 1.25,
        durationMs: 280,
      });
      ctx.events.emitVfx('shockwave', partner.x, partner.y + partner.height * 0.5, {
        radius: 95,
        color: '#58e0f7',
        intensity: 1.25,
        durationMs: 280,
      });
      ctx.events.emitVfx('hit_text', ent.x, ent.y - 26, {
        text: 'SWAP!',
        color: '#ff4eb8',
        intensity: 1.35,
      });
      ctx.events.emitVfx('hit_text', partner.x, partner.y - 26, {
        text: 'SWAP!',
        color: '#58e0f7',
        intensity: 1.35,
      });
    }
  }
}

export function createPartyEventSnapshot(id: PartyEventId): PartyEventSnapshot {
  const meta = PARTY_EVENT_META[id];
  return {
    id,
    name: meta.name,
    color: meta.color,
    icon: meta.icon,
    remainingMs: meta.durationMs,
    durationMs: meta.durationMs,
  };
}

export function spawnBarrelFiestaProps(
  props: RuntimeProp[],
  bounds: WorldBounds,
  rng: () => number,
  nextPropId: () => string,
): void {
  const count = rng() < 0.5 ? 3 : 4;
  const fractions = count === 3 ? [0.28, 0.5, 0.72] : [0.2, 0.36, 0.64, 0.8];
  const dropY = Math.max(96, bounds.groundY - 220);

  for (const frac of fractions) {
    const x = clamp(
      bounds.worldWidth * frac - PARTY_BARREL_WIDTH * 0.5,
      bounds.wallInset + 16,
      bounds.worldWidth - bounds.wallInset - PARTY_BARREL_WIDTH - 16,
    );
    props.push({
      id: nextPropId(),
      kind: 'barrel',
      x,
      y: dropY,
      width: PARTY_BARREL_WIDTH,
      height: PARTY_BARREL_HEIGHT,
      hp: PARTY_BARREL_HP,
      maxHp: PARTY_BARREL_HP,
      hitFlash: 0,
      facing: 1,
      aimAngle: 0,
      muzzleFlash: 0,
      alive: true,
      blastRadius: PARTY_BARREL_RADIUS,
      blastDamage: PARTY_BARREL_DAMAGE,
      vy: 0,
      grounded: false,
      standingPlatformIdx: -1,
      fireCooldownMs: 0,
      telegraphTimerMs: 0,
      burstLeft: 0,
      burstTimerMs: 0,
      chainDetonateTimerMs: null,
      detonated: false,
      destroyAgeMs: 0,
    });
  }
}

export function resetPartyEntityState(ent: RuntimeEntity): void {
  ent.sizeScale = 1;
  ent.targetSizeScale = 1;
  ent.partyBubbleTimerMs = 0;
  ent.giantTimerMs = 0;
  ent.shrunkTimerMs = 0;
  ent.springBootsTimerMs = 0;
  ent.jackpotTimerMs = 0;
  ent.swapTimerMs = 0;
  ent.swapPartnerId = null;
  ent.swapTargetX = undefined;
  ent.swapTargetY = undefined;
  ent.emergencyDropTriggered = false;
}
