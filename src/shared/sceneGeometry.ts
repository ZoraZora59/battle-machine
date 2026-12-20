import type { PlatformDef } from './types';

export interface PlatformPose {
  x: number;
  y: number;
  yEnd: number;
  width: number;
  height: number;
  /** Platform linear velocity along X in px/s. */
  vx: number;
  /** Platform linear velocity along Y in px/s. */
  vy: number;
  /** Surface slope angle in radians (`atan2(yEnd - y, max(1, width))`). */
  slopeAngle: number;
}

/**
 * Computes the slope angle (radians) of a platform top surface.
 * Positive values slope downward toward the right; negative slope upward.
 */
export function getPlatformSlopeAngle(plat: {
  y: number;
  yEnd?: number;
  width: number;
}): number {
  return Math.atan2((plat.yEnd ?? plat.y) - plat.y, Math.max(1, plat.width));
}

/**
 * Returns the interpolated top surface Y at `worldX` across `[x, x + width]`.
 * Clamps the interpolation factor to `[0, 1]`.
 */
export function getPlatformSurfaceY(
  plat: { x: number; y: number; yEnd?: number; width: number },
  worldX: number,
): number {
  const yStart = plat.y;
  const yEnd = plat.yEnd ?? plat.y;
  if (yStart === yEnd || plat.width <= 0) {
    return yStart;
  }
  const rawT = (worldX - plat.x) / plat.width;
  const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
  return yStart + (yEnd - yStart) * t;
}

/**
 * Deterministically evaluates the pose and velocity (px/s) of a static/base platform
 * definition at simulation timestamp `timeMs`.
 *
 * Uses `omega = 2 * PI / periodMs` (rad/ms), `offset = amplitude * sin(omega * timeMs + phase)`,
 * and exact derivative `vel = amplitude * omega * 1000 * cos(omega * timeMs + phase)` (px/s).
 */
export function evaluatePlatformPose(def: PlatformDef, timeMs: number): PlatformPose {
  let x = def.x;
  let y = def.y;
  let yEnd = def.yEnd ?? def.y;
  let vx = 0;
  let vy = 0;

  const motion = def.motion;
  if (
    motion &&
    Number.isFinite(motion.amplitude) &&
    Number.isFinite(motion.periodMs) &&
    motion.periodMs > 0
  ) {
    const omega = (Math.PI * 2) / motion.periodMs;
    const phase = motion.phase ?? 0;
    const angle = omega * timeMs + phase;
    const offset = motion.amplitude * Math.sin(angle);
    const velPxPerSec = motion.amplitude * omega * 1000 * Math.cos(angle);

    if (motion.axis === 'x') {
      x += offset;
      vx = velPxPerSec;
    } else {
      y += offset;
      yEnd += offset;
      vy = velPxPerSec;
    }
  }

  return {
    x,
    y,
    yEnd,
    width: def.width,
    height: def.height,
    vx,
    vy,
    slopeAngle: getPlatformSlopeAngle({ y, yEnd, width: def.width }),
  };
}

/**
 * Evaluates a list of static/base platform definitions at `timeMs`, returning cloned
 * `PlatformDef` entries with updated `x`, `y`, optional `yEnd`, `vx`, and `vy` while
 * preserving all other fields (`id`, `kind`, `conveyorSpeed`, `hp`, `broken`, etc.).
 */
export function evaluatePlatforms(defs: readonly PlatformDef[], timeMs: number): PlatformDef[] {
  return defs.map((def) => {
    const pose = evaluatePlatformPose(def, timeMs);
    const next: PlatformDef = {
      ...def,
      x: pose.x,
      y: pose.y,
      vx: pose.vx,
      vy: pose.vy,
    };
    if (def.yEnd !== undefined) {
      next.yEnd = pose.yEnd;
    }
    return next;
  });
}
