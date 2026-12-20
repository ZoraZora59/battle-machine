import { getChassisById, getHullById, type PlatformDef } from '@shared/index';
import {
  GRAVITY,
  MAX_FALL_SPEED,
  clamp,
  getCenteredRect,
  isHostileTeam,
  lerp,
  rectsOverlap,
  type EventQueue,
  type RuntimeBoss,
  type RuntimeEntity,
  type WorldBounds,
} from './runtime';

export const PLATFORM_DROP_MS = 230;
export const FLIP_DURATION_MS = 680;
export const GROUND_ACCEL = 2200;
export const AIR_ACCEL = 1150;
export const GROUND_FRICTION = 1900;
export const AIR_DRAG = 320;
export const MIN_RAM_SPEED = 185;
export const CONTACT_SAW_INTERVAL_MS = 140;

export function applyHorizontalMovement(
  ent: RuntimeEntity,
  moveDir: number,
  dtSec: number,
  canControl: boolean,
): void {
  const chassis = getChassisById(ent.blueprint.chassisId);
  const effectiveDir = canControl ? clamp(moveDir, -1, 1) : 0;

  if (ent.flags.dashing) {
    // Drill dash manages its own momentum with minimal drag.
    ent.vx *= Math.pow(0.88, dtSec * 60);
    return;
  }

  if (ent.flags.hooked) {
    return;
  }

  const grip = chassis.profile.grip;
  const maxSpeed = ent.stats.moveSpeed;
  const targetVx = effectiveDir * maxSpeed;

  if (effectiveDir !== 0 && !ent.flags.flipped && ent.flags.stunnedTimerMs <= 0) {
    const accel = (ent.flags.grounded ? GROUND_ACCEL : AIR_ACCEL) * grip;
    if (ent.vx < targetVx) {
      ent.vx = Math.min(targetVx, ent.vx + accel * dtSec);
    } else if (ent.vx > targetVx) {
      ent.vx = Math.max(targetVx, ent.vx - accel * dtSec);
    }
    ent.facing = effectiveDir > 0 ? 1 : -1;
  } else {
    const decel = (ent.flags.grounded ? GROUND_FRICTION : AIR_DRAG) * grip;
    if (Math.abs(ent.vx) <= decel * dtSec) {
      ent.vx = 0;
    } else {
      ent.vx -= Math.sign(ent.vx) * decel * dtSec;
    }
  }
}

export function tryJump(
  ent: RuntimeEntity,
  jumpPressed: boolean,
  downHeld: boolean,
  jumpHeld: boolean,
  platforms: readonly PlatformDef[],
  events: EventQueue,
): boolean {
  const chassis = getChassisById(ent.blueprint.chassisId);

  // Subtle hover lift while holding jump or descending with hover jet chassis.
  if (chassis.profile.hoverLift > 0 && !ent.flags.grounded && ent.vy > -60 && jumpHeld) {
    ent.vy -= GRAVITY * chassis.profile.hoverLift * 0.0167 * 2.1;
  }

  if (!jumpPressed || ent.flags.stunnedTimerMs > 0 || ent.flags.flipped) {
    return false;
  }

  const feetY = ent.y + ent.height;
  const standingOnOneWay =
    ent.flags.grounded &&
    platforms.some(
      (p) =>
        p.oneWay !== false &&
        Math.abs(feetY - p.y) <= 6 &&
        ent.x + ent.width * 0.42 > p.x &&
        ent.x - ent.width * 0.42 < p.x + p.width,
    );

  if (downHeld && standingOnOneWay) {
    ent.dropThroughTimerMs = PLATFORM_DROP_MS;
    ent.flags.grounded = false;
    ent.vy = 115;
    ent.y += 4;
    return true;
  }

  if (ent.flags.grounded) {
    ent.vy = -ent.stats.jumpPower;
    ent.flags.grounded = false;
    ent.airJumpsLeft = chassis.profile.airJumps;
    events.emitAudio('jump', { volume: 0.42, pitch: 0.96 + Math.min(0.2, chassis.profile.airJumps * 0.1) });
    events.emitVfx('smoke', ent.x, ent.y + ent.height, { radius: 16, intensity: 0.5 });
    return true;
  }

  if (ent.airJumpsLeft > 0) {
    ent.airJumpsLeft -= 1;
    ent.vy = -ent.stats.jumpPower * 0.92;
    events.emitAudio('jump', { volume: 0.38, pitch: 1.18 });
    events.emitVfx('shockwave', ent.x, ent.y + ent.height, {
      radius: 26,
      color: chassis.profile.hoverLift > 0 ? '#6be7ff' : '#ffd452',
      intensity: 0.45,
      durationMs: 220,
    });
    return true;
  }

  return false;
}

export function applyRecoil(ent: RuntimeEntity, aimAngle: number, recoilAmount: number): void {
  const chassis = getChassisById(ent.blueprint.chassisId);
  const resistFactor = 1 - clamp(chassis.profile.recoilResist * 0.45, 0, 0.55);
  const impulse = recoilAmount * 3.8 * resistFactor;
  ent.vx -= Math.cos(aimAngle) * impulse;
  if (!ent.flags.grounded && Math.sin(aimAngle) > 0.25) {
    ent.vy -= Math.sin(aimAngle) * impulse * 0.55;
  }
  ent.recoilOffset = Math.min(18, Math.max(ent.recoilOffset, recoilAmount * 0.45));
}

export function applyKnockback(
  target: RuntimeEntity,
  kx: number,
  ky: number,
  stunMs: number,
  flip = false,
): void {
  const massScale = clamp(70 / Math.max(35, target.stats.weight), 0.58, 1.38);
  target.vx += kx * massScale;
  if (ky !== 0) {
    target.vy = Math.min(target.vy, ky * massScale);
    if (ky < -60) {
      target.flags.grounded = false;
    }
  }
  if (stunMs > 0) {
    target.flags.stunnedTimerMs = Math.max(target.flags.stunnedTimerMs, stunMs);
  }
  if (flip) {
    target.flags.flipped = true;
    target.flipDurationMs = Math.max(target.flipDurationMs, FLIP_DURATION_MS);
    target.flags.flipProgress = 0;
  }
}

export function stepEntityPhysics(
  ent: RuntimeEntity,
  dtSec: number,
  bounds: WorldBounds,
  platforms: readonly PlatformDef[],
  events: EventQueue,
): void {
  const dtMs = dtSec * 1000;
  const chassis = getChassisById(ent.blueprint.chassisId);

  if (ent.dropThroughTimerMs > 0) {
    ent.dropThroughTimerMs = Math.max(0, ent.dropThroughTimerMs - dtMs);
  }

  const prevBottom = ent.y + ent.height;
  const wasGrounded = ent.flags.grounded;
  const prevVy = ent.vy;

  // Apply gravity (softened slightly on hover jet chassis when descending).
  const gravityFactor =
    chassis.profile.hoverLift > 0 && ent.vy > 0 && !ent.flags.flipped
      ? 1 - chassis.profile.hoverLift * 0.72
      : 1;
  ent.vy = Math.min(MAX_FALL_SPEED, ent.vy + GRAVITY * gravityFactor * dtSec);

  ent.x += ent.vx * dtSec;
  ent.y += ent.vy * dtSec;

  // Ceiling clamp.
  if (ent.y < 24) {
    ent.y = 24;
    if (ent.vy < 0) ent.vy = 0;
  }

  // Horizontal world bounds clamp.
  const halfW = ent.width / 2;
  const minX = bounds.wallInset + halfW;
  const maxX = bounds.unlockRightWall
    ? bounds.worldWidth - halfW * 0.25
    : bounds.worldWidth - bounds.wallInset - halfW;

  if (ent.x < minX) {
    ent.x = minX;
    if (ent.vx < 0) ent.vx = ent.flags.flipped ? -ent.vx * 0.35 : 0;
  } else if (ent.x > maxX) {
    ent.x = maxX;
    if (ent.vx > 0) ent.vx = ent.flags.flipped ? -ent.vx * 0.35 : 0;
  }

  // Platform & ground landing resolution.
  ent.flags.grounded = false;
  const newBottom = ent.y + ent.height;
  const footLeft = ent.x - halfW * 0.84;
  const footRight = ent.x + halfW * 0.84;

  for (const plat of platforms) {
    const horizOverlap = footRight > plat.x && footLeft < plat.x + plat.width;
    if (!horizOverlap) continue;

    if (plat.oneWay !== false) {
      if (ent.dropThroughTimerMs > 0) continue;
      if (ent.vy >= 0 && prevBottom <= plat.y + 10 && newBottom >= plat.y) {
        ent.y = plat.y - ent.height;
        ent.vy = 0;
        ent.flags.grounded = true;
        break;
      }
    } else {
      const entityRect = getCenteredRect(ent.x, ent.y, ent.width, ent.height);
      const platRect = {
        left: plat.x,
        right: plat.x + plat.width,
        top: plat.y,
        bottom: plat.y + plat.height,
        cx: plat.x + plat.width / 2,
        cy: plat.y + plat.height / 2,
      };
      if (!rectsOverlap(entityRect, platRect)) continue;

      if (prevBottom <= plat.y + 10 && ent.vy >= 0) {
        ent.y = plat.y - ent.height;
        ent.vy = 0;
        ent.flags.grounded = true;
      } else if (entityRect.top < platRect.bottom && prevBottom > platRect.bottom && ent.vy < 0) {
        ent.y = platRect.bottom;
        ent.vy = 0;
      } else if (ent.x < platRect.cx) {
        ent.x = platRect.left - halfW;
        ent.vx = Math.min(0, ent.vx);
      } else {
        ent.x = platRect.right + halfW;
        ent.vx = Math.max(0, ent.vx);
      }
    }
  }

  if (ent.y + ent.height >= bounds.groundY) {
    ent.y = bounds.groundY - ent.height;
    ent.vy = 0;
    ent.flags.grounded = true;
  }

  if (ent.flags.grounded) {
    ent.airJumpsLeft = chassis.profile.airJumps;
    if (!wasGrounded && prevVy > 220) {
      events.emitAudio('land', { volume: clamp(prevVy / 900, 0.2, 0.6) });
      events.emitVfx('smoke', ent.x, ent.y + ent.height, { radius: 18, intensity: 0.45 });
    }
  }

  // Visual kinematics: wheel spin, walker stride, tilt / flip tumble.
  const wheelRadius = Math.max(10, chassis.profile.wheelRadius);
  ent.wheelAngle += (ent.vx * dtSec) / wheelRadius;
  if (Math.abs(ent.vx) > 8 && ent.flags.grounded) {
    ent.legPhase += Math.abs(ent.vx) * dtSec * 0.055;
  }

  if (ent.flags.flipped) {
    ent.flipDurationMs = Math.max(0, ent.flipDurationMs - dtMs);
    ent.flags.flipProgress = 1 - ent.flipDurationMs / FLIP_DURATION_MS;
    ent.tiltAngle = ent.flags.flipProgress * Math.PI * 2 * (ent.facing === 1 ? -1 : 1);
    if (ent.flipDurationMs <= 0 && ent.flags.grounded) {
      ent.flags.flipped = false;
      ent.flags.flipProgress = 0;
      ent.tiltAngle = 0;
    } else if (ent.flipDurationMs <= 0) {
      ent.flags.flipped = false;
      ent.flags.flipProgress = 0;
      ent.tiltAngle = 0;
    }
  } else {
    const targetTilt = clamp(ent.vx / Math.max(180, ent.stats.moveSpeed), -1, 1) * 0.085;
    ent.tiltAngle = lerp(ent.tiltAngle, targetTilt, clamp(dtSec * 12, 0, 1));
  }

  // Decay visual timers.
  ent.recoilOffset = Math.max(0, ent.recoilOffset - dtSec * 42);
  ent.muzzleFlash = Math.max(0, ent.muzzleFlash - dtSec * 9.5);
  ent.hitFlash = Math.max(0, ent.hitFlash - dtSec * 6.5);
}

export interface ContactCollisionCallbacks {
  onContactDamage: (
    attacker: RuntimeEntity,
    defender: RuntimeEntity,
    rawDamage: number,
    knockX: number,
    knockY: number,
    reason: 'saw' | 'ram',
  ) => void;
  onBossContact?: (boss: RuntimeBoss, victim: RuntimeEntity, rawDamage: number, knockX: number) => void;
}

export function resolveEntityCollisions(
  entities: RuntimeEntity[],
  boss: RuntimeBoss | null,
  dtSec: number,
  callbacks: ContactCollisionCallbacks,
): void {
  const dtMs = dtSec * 1000;

  for (const ent of entities) {
    if (ent.contactSawTickMs > 0) ent.contactSawTickMs = Math.max(0, ent.contactSawTickMs - dtMs);
    if (ent.ramCooldownMs > 0) ent.ramCooldownMs = Math.max(0, ent.ramCooldownMs - dtMs);
  }

  for (let i = 0; i < entities.length; i++) {
    const a = entities[i]!;
    if (!a.alive) continue;

    for (let j = i + 1; j < entities.length; j++) {
      const b = entities[j]!;
      if (!b.alive) continue;

      const rectA = getCenteredRect(a.x, a.y, a.width, a.height);
      const rectB = getCenteredRect(b.x, b.y, b.width, b.height);
      if (!rectsOverlap(rectA, rectB)) continue;

      const overlapX = Math.min(rectA.right, rectB.right) - Math.max(rectA.left, rectB.left);
      const overlapY = Math.min(rectA.bottom, rectB.bottom) - Math.max(rectA.top, rectB.top);

      if (overlapX > 0 && overlapY > 0) {
        const dir = a.x <= b.x ? -1 : 1;
        const pushFactor = isHostileTeam(a.team, b.team) ? 0.52 : 0.35;
        if (overlapX < overlapY * 1.45) {
          const totalMass = a.stats.weight + b.stats.weight;
          const aShare = b.stats.weight / totalMass;
          const bShare = a.stats.weight / totalMass;
          a.x += dir * overlapX * aShare * pushFactor * 2;
          b.x -= dir * overlapX * bShare * pushFactor * 2;
        }
      }

      if (!isHostileTeam(a.team, b.team)) continue;

      const chassisA = getChassisById(a.blueprint.chassisId);
      const chassisB = getChassisById(b.blueprint.chassisId);
      const hullA = getHullById(a.blueprint.hullId);
      const hullB = getHullById(b.blueprint.hullId);

      // Saw-wheel contact grinding damage.
      if (chassisA.profile.contactSawDps > 0 && a.contactSawTickMs <= 0) {
        const tickDmg = chassisA.profile.contactSawDps * (CONTACT_SAW_INTERVAL_MS / 1000);
        const dir = b.x >= a.x ? 1 : -1;
        callbacks.onContactDamage(a, b, tickDmg, dir * 65, -35, 'saw');
        a.contactSawTickMs = CONTACT_SAW_INTERVAL_MS;
      }
      if (chassisB.profile.contactSawDps > 0 && b.contactSawTickMs <= 0) {
        const tickDmg = chassisB.profile.contactSawDps * (CONTACT_SAW_INTERVAL_MS / 1000);
        const dir = a.x >= b.x ? 1 : -1;
        callbacks.onContactDamage(b, a, tickDmg, dir * 65, -35, 'saw');
        b.contactSawTickMs = CONTACT_SAW_INTERVAL_MS;
      }

      // High-speed ramming / spike hull impact damage.
      const relSpeed = Math.abs(a.vx - b.vx);
      if (relSpeed > MIN_RAM_SPEED || a.flags.dashing || b.flags.dashing) {
        if (Math.abs(a.vx) > Math.abs(b.vx) && a.ramCooldownMs <= 0) {
          const ramDmg = 8 + hullA.profile.ramDamageBonus + (a.flags.dashing ? 12 : 0);
          const dir = b.x >= a.x ? 1 : -1;
          callbacks.onContactDamage(a, b, ramDmg, dir * 180, -140, 'ram');
          a.ramCooldownMs = 380;
        } else if (Math.abs(b.vx) > Math.abs(a.vx) && b.ramCooldownMs <= 0) {
          const ramDmg = 8 + hullB.profile.ramDamageBonus + (b.flags.dashing ? 12 : 0);
          const dir = a.x >= b.x ? 1 : -1;
          callbacks.onContactDamage(b, a, ramDmg, dir * 180, -140, 'ram');
          b.ramCooldownMs = 380;
        }
      }
    }
  }

  // Entity vs Boss separation & charge contact.
  if (boss && boss.alive) {
    if (boss.contactDamageCooldownMs > 0) {
      boss.contactDamageCooldownMs = Math.max(0, boss.contactDamageCooldownMs - dtMs);
    }
    const bossRect = getCenteredRect(boss.x, boss.y, boss.width, boss.height);
    for (const ent of entities) {
      if (!ent.alive || !isHostileTeam(boss.id === 'iron_jaw' ? 'boss' : 'boss', ent.team)) continue;
      const entRect = getCenteredRect(ent.x, ent.y, ent.width, ent.height);
      if (!rectsOverlap(entRect, bossRect)) continue;

      const pushDir = ent.x < boss.x ? -1 : 1;
      const overlapX = Math.min(entRect.right, bossRect.right) - Math.max(entRect.left, bossRect.left);
      if (overlapX > 0) {
        ent.x += pushDir * (overlapX + 2);
      }

      if (boss.contactDamageCooldownMs <= 0 && callbacks.onBossContact) {
        const dmg = boss.attackState === 'charge' ? 28 : 14;
        const knock = boss.attackState === 'charge' ? 320 : 170;
        callbacks.onBossContact(boss, ent, dmg, pushDir * knock);
        boss.contactDamageCooldownMs = boss.attackState === 'charge' ? 420 : 620;
      }
    }
  }
}
