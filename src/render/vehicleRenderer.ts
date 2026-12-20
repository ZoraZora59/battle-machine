import {
  getChassisById,
  getHullById,
  getPaintById,
  getPilotById,
  getPrimaryById,
  getSecondaryById,
  type BossSnapshot,
  type ChassisId,
  type EnemyArchetype,
  type EntitySnapshot,
  type HullId,
  type PaintScheme,
  type PartSlot,
  type PilotDef,
  type PrimaryWeaponId,
  type SecondaryWeaponId,
  type VehicleBlueprint,
} from '@shared/index';
import {
  drawDamageCracks,
  drawHazardStripes,
  drawRivet,
  drawRivetRow,
  drawSerratedWheel,
  drawSteelPlate,
  drawWearOverlay,
  INK,
  shadeColor,
  tracePolygon,
  traceRoundRect,
  withAlpha,
} from './drawUtils';
import { drawMountedEmblem } from './emblemRenderer';

export interface VehicleDrawState {
  blueprint: VehicleBlueprint;
  cx: number;
  bottomY: number;
  scale?: number;
  facing: 1 | -1;
  tiltAngle?: number;
  wheelAngle?: number;
  legPhase?: number;
  aimAngle?: number;
  recoilOffset?: number;
  muzzleFlash?: number;
  meleeActive?: boolean;
  meleeTimerMs?: number;
  meleeAngle?: number;
  hpRatio?: number;
  hitFlash?: number;
  shielding?: boolean;
  shieldTimerMs?: number;
  flipped?: boolean;
  stunned?: boolean;
  burning?: boolean;
  overcharge?: boolean;
  rapidFire?: boolean;
  dashing?: boolean;
  grounded?: boolean;
  vx?: number;
  vy?: number;
  timeSec: number;
  showEmblem?: boolean;
  highlightSlot?: PartSlot | null;
  archetype?: EnemyArchetype;
  isEnemy?: boolean;
}

function drawTreadUnit(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  wheelAngle: number,
  paint: PaintScheme,
): void {
  const r = h * 0.5;
  // Dark rubber/iron track belt
  traceRoundRect(ctx, x, y, w, h, r);
  ctx.fillStyle = '#25211d';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.8;
  ctx.stroke();

  // Animated track cleats around perimeter
  const cleatCount = Math.max(8, Math.round(w / 10));
  const phase = ((wheelAngle * 14) % 1 + 1) % 1;
  ctx.save();
  ctx.fillStyle = '#474038';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.1;
  for (let i = 0; i < cleatCount; i++) {
    const t = ((i + phase) / cleatCount);
    const tx = x + 6 + t * (w - 12);
    ctx.fillRect(tx - 2.5, y - 2.2, 5, 4);
    ctx.strokeRect(tx - 2.5, y - 2.2, 5, 4);
    const bx = x + w - 6 - t * (w - 12);
    ctx.fillRect(bx - 2.5, y + h - 1.8, 5, 4);
    ctx.strokeRect(bx - 2.5, y + h - 1.8, 5, 4);
  }
  ctx.restore();

  // Recessed bogie frame
  traceRoundRect(ctx, x + 5, y + 5, w - 10, h - 10, Math.max(3, r - 5));
  ctx.fillStyle = '#181411';
  ctx.fill();

  // Road wheels inside track
  const wheels = w > 54 ? 4 : 3;
  for (let i = 0; i < wheels; i++) {
    const wx = x + r + ((w - r * 2) * i) / Math.max(1, wheels - 1);
    const wy = y + r;
    const wr = r * 0.62;
    ctx.save();
    ctx.translate(wx, wy);
    ctx.rotate(wheelAngle * 1.4);
    ctx.beginPath();
    ctx.arc(0, 0, wr, 0, Math.PI * 2);
    ctx.fillStyle = shadeColor(paint.secondaryColor, 0.08);
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = INK;
    ctx.stroke();

    // Spokes
    ctx.strokeStyle = shadeColor(paint.primaryColor, 0.16);
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-wr * 0.65, 0);
    ctx.lineTo(wr * 0.65, 0);
    ctx.moveTo(0, -wr * 0.65);
    ctx.lineTo(0, wr * 0.65);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, 0, wr * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = '#b4aa97';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
  }
}

function drawChassis(
  ctx: CanvasRenderingContext2D,
  chassisId: ChassisId,
  paint: PaintScheme,
  wheelAngle: number,
  legPhase: number,
  timeSec: number,
  grounded: boolean,
): number {
  switch (chassisId) {
    case 'chassis_saw_wheel': {
      // Rear rugged heavy tread (matching iconic silhouette)
      drawTreadUnit(ctx, -40, -24, 42, 22, wheelAngle, paint);
      // Connecting armored fender strut
      drawSteelPlate(ctx, -18, -32, 34, 15, paint.secondaryColor, shadeColor(paint.secondaryColor, -0.35), 4, 2.4, 0.2);
      // Giant front serrated sawtooth wheel!
      drawSerratedWheel(
        ctx,
        16,
        -22,
        22,
        10,
        wheelAngle * 1.15,
        '#9ea29e',
        paint.secondaryColor,
        2.8,
        8,
      );
      return -22;
    }
    case 'chassis_twin_tread': {
      // Back tread slightly higher/offset for 3D depth
      drawTreadUnit(ctx, -38, -26, 76, 22, wheelAngle * 0.96, {
        ...paint,
        secondaryColor: shadeColor(paint.secondaryColor, -0.25),
      });
      // Armored suspension skirt beam
      drawSteelPlate(ctx, -34, -30, 68, 12, paint.primaryColor, paint.secondaryColor, 3, 2.4, 0.22);
      drawRivetRow(ctx, -26, -24, 26, -24, 5, 1.8);
      // Front primary tread
      drawTreadUnit(ctx, -40, -22, 80, 22, wheelAngle, paint);
      return -24;
    }
    case 'chassis_quad_leg': {
      const drawLeg = (hipX: number, hipY: number, phaseOffset: number, back: boolean) => {
        const stride = Math.sin(legPhase + phaseOffset);
        const lift = Math.max(0, Math.cos(legPhase + phaseOffset)) * (grounded ? 8 : 3);
        const kneeX = hipX + stride * 12 + (hipX < 0 ? -9 : 9);
        const kneeY = hipY + 13 - lift * 0.55;
        const footX = hipX + stride * 18 + (hipX < 0 ? -13 : 13);
        const footY = -3 - lift;

        const legBase = back ? shadeColor(paint.secondaryColor, -0.3) : paint.primaryColor;
        const legDark = back ? shadeColor(paint.secondaryColor, -0.5) : paint.secondaryColor;

        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        // Outer ink stroke
        ctx.strokeStyle = INK;
        ctx.lineWidth = back ? 10.5 : 12.5;
        ctx.beginPath();
        ctx.moveTo(hipX, hipY);
        ctx.lineTo(kneeX, kneeY);
        ctx.lineTo(footX, footY);
        ctx.stroke();

        // Steel fill segment
        ctx.strokeStyle = legBase;
        ctx.lineWidth = back ? 5.5 : 7;
        ctx.stroke();

        // Hydraulic piston line
        ctx.strokeStyle = '#c8c4ba';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(hipX + (hipX < 0 ? 3 : -3), hipY + 2);
        ctx.lineTo(kneeX, kneeY - 2);
        ctx.stroke();

        // Knee joint
        ctx.beginPath();
        ctx.arc(kneeX, kneeY, back ? 5 : 6, 0, Math.PI * 2);
        ctx.fillStyle = legDark;
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.stroke();
        drawRivet(ctx, kneeX, kneeY, 1.8, '#e3ba5a');

        // Clawed foot pad
        tracePolygon(ctx, [
          [footX - 9, footY - 4],
          [footX + 9, footY - 4],
          [footX + 12, footY + 3],
          [footX - 12, footY + 3],
        ]);
        ctx.fillStyle = legDark;
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.2;
        ctx.stroke();
        ctx.restore();
      };

      // Back pair
      drawLeg(-22, -26, Math.PI, true);
      drawLeg(22, -26, 0, true);
      // Lower chassis spine
      drawSteelPlate(ctx, -30, -32, 60, 14, paint.secondaryColor, shadeColor(paint.secondaryColor, -0.35), 5, 2.5, 0.2);
      // Front pair
      drawLeg(-16, -24, 0, false);
      drawLeg(16, -24, Math.PI, false);
      return -28;
    }
    case 'chassis_hover_jet': {
      const hoverBob = Math.sin(timeSec * 8) * 3;
      const drawPod = (px: number) => {
        // Thruster exhaust cone (pulsing plasma-amber flame)
        const flameH = 14 + Math.sin(timeSec * 28 + px) * 5 + (grounded ? 0 : 8);
        ctx.save();
        const flameGrad = ctx.createLinearGradient(px, -16 + hoverBob, px, -16 + hoverBob + flameH);
        flameGrad.addColorStop(0, '#ffffff');
        flameGrad.addColorStop(0.32, '#73f1ff');
        flameGrad.addColorStop(0.75, '#2b9be6');
        flameGrad.addColorStop(1, 'rgba(43, 155, 230, 0)');
        tracePolygon(ctx, [
          [px - 11, -15 + hoverBob],
          [px + 11, -15 + hoverBob],
          [px + 4, -15 + hoverBob + flameH],
          [px, -11 + hoverBob + flameH * 1.2],
          [px - 4, -15 + hoverBob + flameH],
        ]);
        ctx.fillStyle = flameGrad;
        ctx.fill();

        // Ground shimmer ring
        ctx.strokeStyle = withAlpha('#73f1ff', 0.48 + Math.sin(timeSec * 16 + px) * 0.2);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(px, -2, 16 + Math.sin(timeSec * 12) * 3, 3.5, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Nacelle housing
        drawSteelPlate(
          ctx,
          px - 16,
          -28 + hoverBob,
          32,
          14,
          paint.primaryColor,
          paint.secondaryColor,
          6,
          2.6,
          0.32,
        );
        ctx.fillStyle = '#5ee3ff';
        ctx.fillRect(px - 8, -23 + hoverBob, 16, 4);
      };

      drawSteelPlate(
        ctx,
        -34,
        -29 + hoverBob,
        68,
        12,
        paint.secondaryColor,
        shadeColor(paint.secondaryColor, -0.35),
        5,
        2.5,
        0.2,
      );
      drawPod(-24);
      drawPod(24);
      return -28 + hoverBob;
    }
  }
}

function drawPilot(
  ctx: CanvasRenderingContext2D,
  pilot: PilotDef,
  hx: number,
  hy: number,
  state: VehicleDrawState,
): void {
  const bob =
    Math.sin(state.timeSec * 9 + (state.vx ?? 0) * 0.01) * 1.8 -
    Math.min(5, Math.abs(state.recoilOffset ?? 0) * 0.25);
  const lean = Math.max(-0.22, Math.min(0.22, ((state.vx ?? 0) / 360) * 0.12 * state.facing - (state.recoilOffset ?? 0) * 0.02));
  const firing = (state.muzzleFlash ?? 0) > 0.15 || state.meleeActive;
  const shocked = Boolean(state.hitFlash && state.hitFlash > 0.25) || Boolean(state.flipped) || Boolean(state.stunned);

  ctx.save();
  ctx.translate(hx, hy + bob);
  ctx.rotate(lean);

  // Open hatch rim behind pilot
  traceRoundRect(ctx, -15, -4, 30, 8, 3);
  ctx.fillStyle = '#211c17';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Flowing scarf fluttering behind pilot
  const scarfWave = Math.sin(state.timeSec * 14 + Math.abs(state.vx ?? 0) * 0.02) * 3.5;
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(-6, -10);
  ctx.quadraticCurveTo(-18, -14 + scarfWave, -26, -8 - scarfWave * 0.6);
  ctx.lineTo(-22, -2 - scarfWave * 0.4);
  ctx.quadraticCurveTo(-14, -7 + scarfWave * 0.6, -5, -4);
  ctx.closePath();
  ctx.fillStyle = pilot.scarfColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();

  // Torso (vest/jacket)
  traceRoundRect(ctx, -9, -12, 18, 13, 4);
  ctx.fillStyle = pilot.helmetColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.2;
  ctx.stroke();

  // Front arm (gripping control wheel or cheering/waving on attack!)
  ctx.save();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6.5;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(4, -8);
  if (firing) {
    ctx.lineTo(13, -18 + Math.sin(state.timeSec * 24) * 2);
  } else {
    ctx.lineTo(12, -5);
  }
  ctx.stroke();
  ctx.strokeStyle = pilot.skinTone;
  ctx.lineWidth = 3.2;
  ctx.stroke();
  // Glove hand
  ctx.beginPath();
  ctx.arc(firing ? 13 : 12, firing ? -18 : -5, 3.2, 0, Math.PI * 2);
  ctx.fillStyle = pilot.accentColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.restore();

  // Head
  ctx.beginPath();
  ctx.arc(0, -19, 9.2, 0, Math.PI * 2);
  ctx.fillStyle = pilot.skinTone;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.3;
  ctx.stroke();

  // Hair tuft by pilot id
  if (pilot.id === 'pilot_maya') {
    // Ponytail sweeping backward
    ctx.beginPath();
    ctx.moveTo(-6, -24);
    ctx.quadraticCurveTo(-17, -29 + scarfWave * 0.4, -19, -19 + scarfWave * 0.3);
    ctx.quadraticCurveTo(-11, -18, -6, -20);
    ctx.closePath();
    ctx.fillStyle = pilot.hairColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    // Bandana helmet cap
    ctx.beginPath();
    ctx.arc(0, -21, 9.8, Math.PI * 0.96, Math.PI * 2.04);
    ctx.closePath();
    ctx.fillStyle = pilot.helmetColor;
    ctx.fill();
    ctx.stroke();
    // Bangs
    tracePolygon(ctx, [
      [-2, -23],
      [6, -24],
      [9, -19],
      [4, -18],
      [2, -21],
    ]);
    ctx.fillStyle = pilot.hairColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.3;
    ctx.stroke();
  } else if (pilot.id === 'pilot_knox') {
    // Heavy chunky tanker helmet with ear pods
    ctx.beginPath();
    ctx.arc(0, -20.5, 10.6, Math.PI * 0.88, Math.PI * 2.12);
    ctx.closePath();
    ctx.fillStyle = pilot.helmetColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.3;
    ctx.stroke();
    // Ear cup
    ctx.beginPath();
    ctx.arc(-5, -18, 4.2, 0, Math.PI * 2);
    ctx.fillStyle = pilot.accentColor;
    ctx.fill();
    ctx.stroke();
    // Goggles resting on brow
    traceRoundRect(ctx, 1, -26, 9, 5.5, 2.2);
    ctx.fillStyle = pilot.goggleColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  } else {
    // Rin: sleek futuristic aviation visor helmet
    ctx.beginPath();
    ctx.arc(0, -20, 10.4, Math.PI * 0.82, Math.PI * 2.18);
    ctx.closePath();
    ctx.fillStyle = pilot.helmetColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.3;
    ctx.stroke();
    // Glowing wrap-around visor
    traceRoundRect(ctx, 0.5, -22, 10, 6.2, 2.8);
    ctx.fillStyle = pilot.goggleColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.7;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.fillRect(2.5, -20.8, 5.5, 1.8);
  }

  // Facial expression (hidden behind Rin's visor except determined mouth)
  if (pilot.id !== 'pilot_rin') {
    ctx.fillStyle = INK;
    if (shocked) {
      ctx.beginPath();
      ctx.arc(4.2, -17.8, 2.1, 0, Math.PI * 2);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      // Determined anime eye
      ctx.beginPath();
      ctx.ellipse(4.4, -18.2, 1.7, 2.3, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(5, -19, 0.75, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Mouth
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  if (firing) {
    ctx.fillStyle = '#e0674c';
    ctx.arc(5.5, -13.2, 2.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  } else if (shocked) {
    ctx.arc(5.2, -12.6, 2, Math.PI, 0);
    ctx.stroke();
  } else {
    ctx.arc(4.8, -14.2, 2.4, 0.2, Math.PI * 0.72);
    ctx.stroke();
  }

  // Front armored hatch collar lip
  drawSteelPlate(ctx, -16, -2, 32, 7, '#5a554e', '#312c27', 3, 2.3, 0.35);
  ctx.restore();
}

function drawHull(
  ctx: CanvasRenderingContext2D,
  hullId: HullId,
  paint: PaintScheme,
  baseY: number,
  seed: number,
): { turretX: number; turretY: number; hatchX: number; hatchY: number; emblemX: number; emblemY: number; emblemSize: number; secondaryX: number; secondaryY: number } {
  const hull = getHullById(hullId);
  const p = hull.profile;

  switch (hullId) {
    case 'hull_scout': {
      // Exhaust pipe
      drawSteelPlate(ctx, -38, baseY - 36, 9, 20, '#443e38', '#231f1b', 3, 2.2, 0.16);
      // Sloped compact chassis body
      ctx.save();
      tracePolygon(ctx, [
        [-36, baseY - 4],
        [-32, baseY - 26],
        [-8, baseY - 38],
        [24, baseY - 32],
        [38, baseY - 12],
        [34, baseY - 2],
      ]);
      const g = ctx.createLinearGradient(0, baseY - 38, 0, baseY);
      g.addColorStop(0, shadeColor(paint.primaryColor, 0.24));
      g.addColorStop(0.55, paint.primaryColor);
      g.addColorStop(1, paint.secondaryColor);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.clip();
      drawWearOverlay(ctx, -38, baseY - 38, 76, 38, paint.wearLevel, seed);
      // Accent racing stripe
      ctx.fillStyle = paint.accentColor;
      ctx.fillRect(-14, baseY - 18, 54, 5);
      ctx.restore();
      tracePolygon(ctx, [
        [-36, baseY - 4],
        [-32, baseY - 26],
        [-8, baseY - 38],
        [24, baseY - 32],
        [38, baseY - 12],
        [34, baseY - 2],
      ]);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.stroke();

      drawRivetRow(ctx, -28, baseY - 10, 26, baseY - 10, 5, 1.9);
      return {
        turretX: 4,
        turretY: baseY - 27,
        hatchX: -12,
        hatchY: baseY - 36,
        emblemX: p.emblemOffsetX,
        emblemY: baseY - 18,
        emblemSize: p.emblemSize + 2,
        secondaryX: 30,
        secondaryY: baseY - 12,
      };
    }

    case 'hull_bastion': {
      // Twin smokestacks on back
      drawSteelPlate(ctx, -45, baseY - 48, 9, 26, '#48413a', '#24201c', 3, 2.2, 0.16);
      // Rear boxy cargo plate
      drawSteelPlate(ctx, -44, baseY - 34, 22, 24, paint.secondaryColor, shadeColor(paint.secondaryColor, -0.3), 4, 2.6, 0.16);
      // Main chunky armored fortress hull
      drawSteelPlate(ctx, -40, baseY - 38, 84, 38, paint.primaryColor, paint.secondaryColor, 10, 3.2, 0.3);
      drawWearOverlay(ctx, -40, baseY - 38, 84, 38, paint.wearLevel, seed);
      // Upper rounded heavy turret dome
      drawSteelPlate(ctx, -28, baseY - 52, 56, 24, shadeColor(paint.primaryColor, 0.08), paint.secondaryColor, 11, 3, 0.34);
      // Front hazard bumper band
      drawHazardStripes(ctx, 26, baseY - 15, 16, 11, 5, paint.accentColor, '#1f1a15');
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.strokeRect(26, baseY - 15, 16, 11);
      // Heavy bolts
      drawRivetRow(ctx, -32, baseY - 30, 32, baseY - 30, 6, 2.1);
      drawRivetRow(ctx, -32, baseY - 8, 22, baseY - 8, 4, 2.1);
      return {
        turretX: 12,
        turretY: baseY - 38,
        hatchX: -12,
        hatchY: baseY - 50,
        emblemX: 2,
        emblemY: baseY - 19,
        emblemSize: p.emblemSize + 2,
        secondaryX: 38,
        secondaryY: baseY - 14,
      };
    }

    case 'hull_spike': {
      // Rear exhaust horn
      drawSteelPlate(ctx, -42, baseY - 40, 10, 22, '#3d3731', '#1e1b18', 3, 2.2, 0.16);
      // Aggressive curved armored carapace
      drawSteelPlate(ctx, -38, baseY - 40, 78, 38, paint.primaryColor, paint.secondaryColor, 14, 3.2, 0.28);
      drawWearOverlay(ctx, -38, baseY - 40, 78, 38, paint.wearLevel, seed);

      // Spiked steel dorsal crest (iconic from reference art!)
      const spikePts: Array<[number, number, number]> = [
        [-28, baseY - 38, -0.35],
        [-14, baseY - 41, -0.15],
        [34, baseY - 28, 1.15],
        [38, baseY - 16, 1.4],
      ];
      for (const [sx, sy, ang] of spikePts) {
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(ang);
        tracePolygon(ctx, [
          [-6, 4],
          [0, -15],
          [6, 4],
        ]);
        ctx.fillStyle = '#c8c4b8';
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.4;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();
      }
      // Side armored cowling ring
      ctx.beginPath();
      ctx.arc(-18, baseY - 18, 11, 0, Math.PI * 2);
      ctx.fillStyle = shadeColor(paint.secondaryColor, -0.15);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      drawRivetRow(ctx, -30, baseY - 9, 24, baseY - 9, 5, 1.9);
      return {
        turretX: 12,
        turretY: baseY - 30,
        hatchX: -8,
        hatchY: baseY - 41,
        emblemX: 2,
        emblemY: baseY - 18,
        emblemSize: p.emblemSize + 2,
        secondaryX: 34,
        secondaryY: baseY - 14,
      };
    }

    case 'hull_dome': {
      // Twin antenna masts on rear
      ctx.save();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(-26, baseY - 36);
      ctx.lineTo(-34, baseY - 62);
      ctx.moveTo(-19, baseY - 40);
      ctx.lineTo(-22, baseY - 58);
      ctx.stroke();
      ctx.fillStyle = paint.accentColor;
      ctx.beginPath();
      ctx.arc(-34, baseY - 62, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Lower armored base skirt
      drawSteelPlate(ctx, -40, baseY - 22, 82, 22, paint.secondaryColor, shadeColor(paint.secondaryColor, -0.32), 7, 3, 0.2);

      // Rounded armored dome command shell
      ctx.save();
      ctx.beginPath();
      ctx.arc(0, baseY - 20, 34, Math.PI, 0, false);
      ctx.closePath();
      const g = ctx.createRadialGradient(-10, baseY - 42, 4, 0, baseY - 24, 38);
      g.addColorStop(0, shadeColor(paint.primaryColor, 0.34));
      g.addColorStop(0.58, paint.primaryColor);
      g.addColorStop(1, paint.secondaryColor);
      ctx.fillStyle = g;
      ctx.fill();
      ctx.clip();
      drawWearOverlay(ctx, -34, baseY - 54, 68, 36, paint.wearLevel, seed);
      // Glowing command visor slit
      ctx.fillStyle = paint.accentColor;
      ctx.fillRect(10, baseY - 36, 24, 6);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(0, baseY - 20, 34, Math.PI, 0, false);
      ctx.closePath();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3.2;
      ctx.stroke();

      drawRivetRow(ctx, -30, baseY - 12, 30, baseY - 12, 6, 2);
      return {
        turretX: 16,
        turretY: baseY - 30,
        hatchX: -6,
        hatchY: baseY - 52,
        emblemX: 2,
        emblemY: baseY - 12,
        emblemSize: p.emblemSize + 2,
        secondaryX: 36,
        secondaryY: baseY - 12,
      };
    }
  }
}

function drawMuzzleFlash(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  strength: number,
  primaryColor: string,
): void {
  const s = Math.max(0.35, Math.min(1.5, strength));
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);

  // Outer jagged comic flame burst (inspired by reference image)
  tracePolygon(ctx, [
    [-2, -6],
    [14, -18],
    [12, -8],
    [32, -14],
    [22, -4],
    [48, 0],
    [22, 5],
    [30, 14],
    [11, 8],
    [14, 18],
    [-2, 6],
  ]);
  ctx.fillStyle = primaryColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Inner bright yellow-white core
  tracePolygon(ctx, [
    [0, -4],
    [13, -9],
    [14, -3],
    [32, 0],
    [14, 3],
    [13, 9],
    [0, 4],
  ]);
  ctx.fillStyle = '#fff9c4';
  ctx.fill();
  ctx.restore();
}

function drawPrimaryWeapon(
  ctx: CanvasRenderingContext2D,
  weaponId: PrimaryWeaponId,
  tx: number,
  ty: number,
  localAimAngle: number,
  recoil: number,
  muzzleFlash: number,
  paint: PaintScheme,
): void {
  const def = getPrimaryById(weaponId);
  const clampedAngle = Math.max(-1.05, Math.min(0.6, localAimAngle));

  ctx.save();
  ctx.translate(tx, ty);
  ctx.rotate(clampedAngle);
  ctx.translate(-recoil, 0);

  switch (weaponId) {
    case 'primary_howitzer': {
      // Heavy bulbous riveted cannon barrel
      drawSteelPlate(ctx, -10, -10, 26, 20, paint.secondaryColor, '#2b251f', 5, 2.8, 0.25);
      drawSteelPlate(ctx, 12, -8, 28, 16, '#6f6c66', '#3d3a35', 3, 2.8, 0.34);
      // Heavy flared muzzle brake ring
      drawSteelPlate(ctx, 36, -11, 10, 22, '#56524b', '#2b2824', 3, 2.8, 0.35);
      drawRivet(ctx, 18, 0, 1.8, '#e3ba5a');
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 48, 0, 0.8 + muzzleFlash * 0.55, '#ff8e24');
      }
      break;
    }
    case 'primary_twin_mg': {
      // Ammo drum box
      drawSteelPlate(ctx, -10, -9, 20, 18, '#5b564e', '#302c27', 4, 2.5, 0.25);
      drawHazardStripes(ctx, -6, 2, 12, 5, 3, paint.accentColor, '#1f1914');
      // Twin stacked rapid barrels
      drawSteelPlate(ctx, 8, -7.5, 38, 6.5, '#7e7d78', '#41403c', 2, 2.2, 0.32);
      drawSteelPlate(ctx, 8, 1, 38, 6.5, '#72716d', '#383733', 2, 2.2, 0.28);
      // Perforated barrel shroud
      drawSteelPlate(ctx, 12, -9, 14, 18, '#4a4741', '#272420', 2, 2.2, 0.2);
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 47, -4, 0.55 + muzzleFlash * 0.38, '#ffd447');
        drawMuzzleFlash(ctx, 47, 4, 0.5 + muzzleFlash * 0.34, '#ffae30');
      }
      break;
    }
    case 'primary_railgun': {
      // Capacitor breech
      drawSteelPlate(ctx, -12, -11, 24, 22, '#3d4c59', '#212b33', 4, 2.8, 0.28);
      // Dual long rail prongs
      drawSteelPlate(ctx, 10, -8.5, 48, 6, '#90a3b0', '#485661', 2, 2.4, 0.4);
      drawSteelPlate(ctx, 10, 2.5, 48, 6, '#90a3b0', '#485661', 2, 2.4, 0.32);
      // Glowing cyan magnetic coil core
      ctx.fillStyle = '#5ee8ff';
      ctx.fillRect(10, -2.5, 42, 5);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1;
      ctx.strokeRect(10, -2.5, 42, 5);
      // Coil ribs
      for (const rx of [18, 28, 38, 48]) {
        ctx.fillStyle = '#25313b';
        ctx.fillRect(rx, -9, 3, 18);
      }
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 60, 0, 0.9 + muzzleFlash * 0.6, '#58eaff');
      }
      break;
    }
    case 'primary_mortar': {
      // Thick upward-canted siege mortar tube
      ctx.save();
      ctx.rotate(-0.28);
      drawSteelPlate(ctx, -10, -12, 22, 24, paint.secondaryColor, '#26201a', 5, 2.8, 0.22);
      drawSteelPlate(ctx, 8, -13, 28, 26, '#696054', '#38322b', 4, 3, 0.3);
      drawHazardStripes(ctx, 14, -12, 10, 24, 4, '#f2a43b', '#1c1712');
      drawSteelPlate(ctx, 30, -15, 8, 30, '#4d463e', '#26211c', 3, 2.8, 0.35);
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 40, 0, 0.95 + muzzleFlash * 0.5, '#ff7726');
      }
      ctx.restore();
      break;
    }
    case 'primary_plasma': {
      // Rounded energy core housing
      drawSteelPlate(ctx, -10, -11, 24, 22, '#3c5264', '#1f2e3b', 8, 2.8, 0.3);
      drawSteelPlate(ctx, 12, -9, 26, 18, '#668196', '#334654', 5, 2.6, 0.34);
      // Glowing plasma chamber window
      ctx.beginPath();
      ctx.arc(4, 0, 6.2, 0, Math.PI * 2);
      ctx.fillStyle = '#6df7ff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();
      // Emitter ring prongs
      drawSteelPlate(ctx, 34, -12, 9, 24, '#304352', '#1a252e', 3, 2.6, 0.35);
      ctx.fillStyle = '#8efaff';
      ctx.fillRect(36, -6, 5, 12);
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 46, 0, 0.78 + muzzleFlash * 0.45, '#53f3ff');
      }
      break;
    }
  }

  // Pivot gun mount cap
  ctx.beginPath();
  ctx.arc(0, 0, 7.5, 0, Math.PI * 2);
  ctx.fillStyle = paint.accentColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.stroke();
  drawRivet(ctx, 0, 0, 2.2, '#f5e8cc');

  void def;
  ctx.restore();
}

function drawSecondaryWeapon(
  ctx: CanvasRenderingContext2D,
  weaponId: SecondaryWeaponId,
  sx: number,
  sy: number,
  state: VehicleDrawState,
): void {
  const active = Boolean(state.meleeActive);
  const t = state.timeSec;
  const swing = active ? Math.sin(t * 28) * 0.14 : 0;

  ctx.save();
  ctx.translate(sx, sy);

  switch (weaponId) {
    case 'secondary_chainsaw': {
      ctx.rotate(active ? -0.1 + swing : 0.14);
      // Heavy motor housing
      drawSteelPlate(ctx, -10, -8, 18, 16, '#c97e28', '#784612', 4, 2.4, 0.32);
      // Steel guide bar
      const barLen = active ? 46 : 36;
      traceRoundRect(ctx, 6, -6.5, barLen, 13, 6.5);
      ctx.fillStyle = '#8d9292';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.5;
      ctx.stroke();

      // Animated chain teeth
      const teethOffset = active ? (t * 60) % 1 : 0;
      ctx.fillStyle = active ? '#ffe89c' : '#d5d2c7';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.2;
      for (let i = 0; i < 6; i++) {
        const tx = 8 + (((i + teethOffset) / 6) * (barLen - 12));
        tracePolygon(ctx, [
          [tx - 3, -6],
          [tx, -10.5],
          [tx + 3, -6],
        ]);
        ctx.fill();
        ctx.stroke();
        tracePolygon(ctx, [
          [tx - 3, 6],
          [tx, 10.5],
          [tx + 3, 6],
        ]);
        ctx.fill();
        ctx.stroke();
      }
      if (active) {
        ctx.strokeStyle = '#ffec85';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(barLen + 4, 0, 12, -0.9, 0.9);
        ctx.stroke();
      }
      break;
    }

    case 'secondary_flipper': {
      const liftAngle = active ? -0.82 : 0.16;
      // Hydraulic piston rod extending when flipping
      ctx.strokeStyle = INK;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(-4, 6);
      ctx.lineTo(active ? 22 : 12, active ? -16 : 2);
      ctx.stroke();
      ctx.strokeStyle = '#e6e1d3';
      ctx.lineWidth = 3.5;
      ctx.stroke();

      ctx.rotate(liftAngle);
      // Heavy sloped yellow-black flipper wedge scoop
      tracePolygon(ctx, [
        [-4, -4],
        [44, -8],
        [52, 6],
        [-4, 10],
      ]);
      ctx.fillStyle = '#e09a2b';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.lineJoin = 'round';
      ctx.stroke();

      drawHazardStripes(ctx, 2, -2, 34, 6, 4, '#ffd452', '#1c1712');
      drawRivet(ctx, 6, 3, 2, '#f5ebd6');
      break;
    }

    case 'secondary_drill': {
      const thrust = active ? 16 : 0;
      const spinPhase = active ? (t * 28) % 1 : 0;
      ctx.translate(thrust, 0);
      // Motor collar
      drawSteelPlate(ctx, -10, -10, 18, 20, '#5a554f', '#2f2b27', 3, 2.5, 0.25);
      // Conical steel auger drill
      tracePolygon(ctx, [
        [6, -11],
        [44, 0],
        [6, 11],
      ]);
      const dg = ctx.createLinearGradient(6, -11, 6, 11);
      dg.addColorStop(0, '#eef0ec');
      dg.addColorStop(0.5, '#9ea4a3');
      dg.addColorStop(1, '#4c5252');
      ctx.fillStyle = dg;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Helical rotating grooves
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.1;
      for (let i = 0; i < 4; i++) {
        const k = (i + spinPhase) / 4;
        const gx = 8 + k * 32;
        const halfH = (1 - k) * 10;
        ctx.beginPath();
        ctx.moveTo(gx - 3, -halfH);
        ctx.lineTo(gx + 3, halfH);
        ctx.stroke();
      }
      if (active) {
        ctx.strokeStyle = '#fff5bd';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(46, -8);
        ctx.lineTo(58, 0);
        ctx.lineTo(46, 8);
        ctx.stroke();
      }
      break;
    }

    case 'secondary_flamer': {
      // Fuel tank + insulated nozzle
      drawSteelPlate(ctx, -10, -9, 14, 18, '#b53f26', '#692214', 4, 2.4, 0.3);
      drawSteelPlate(ctx, 4, -5, 22, 10, '#6b6761', '#383530', 2, 2.4, 0.28);
      // Perforated heat shield tip
      drawSteelPlate(ctx, 22, -7, 10, 14, '#3d3935', '#1d1b18', 2, 2.4, 0.2);

      // Pilot flame (always lit) or blazing jet cone
      if (active) {
        const wave = Math.sin(t * 36) * 10;
        const coneLen = 112 + wave;
        const fg = ctx.createLinearGradient(32, 0, 32 + coneLen, 0);
        fg.addColorStop(0, '#fffce0');
        fg.addColorStop(0.25, '#ffd04d');
        fg.addColorStop(0.65, '#ff6d1f');
        fg.addColorStop(1, 'rgba(220, 48, 12, 0)');
        ctx.beginPath();
        ctx.moveTo(32, -5);
        ctx.quadraticCurveTo(32 + coneLen * 0.5, -24 + wave * 0.4, 32 + coneLen, -10 + wave * 0.5);
        ctx.lineTo(32 + coneLen + 10, 0);
        ctx.lineTo(32 + coneLen, 12 - wave * 0.4);
        ctx.quadraticCurveTo(32 + coneLen * 0.5, 26 - wave * 0.4, 32, 5);
        ctx.closePath();
        ctx.fillStyle = fg;
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(32, -3);
        ctx.quadraticCurveTo(42, -5 + Math.sin(t * 22) * 2, 44, 0);
        ctx.quadraticCurveTo(40, 4, 32, 3);
        ctx.closePath();
        ctx.fillStyle = '#ff9c2b';
        ctx.fill();
      }
      break;
    }

    case 'secondary_hook': {
      drawSteelPlate(ctx, -10, -8, 22, 16, '#395c70', '#1f3542', 4, 2.4, 0.3);
      const extend = active ? 92 + Math.sin(t * 24) * 10 : 18;
      if (active) {
        // Crackling energy cable
        ctx.strokeStyle = '#73eeff';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(10, 0);
        ctx.lineTo(extend, 0);
        ctx.stroke();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.6;
        ctx.setLineDash([6, 4]);
        ctx.beginPath();
        ctx.moveTo(10, 0);
        ctx.lineTo(extend, 0);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      // Forged electromagnetic claw
      ctx.save();
      ctx.translate(extend, 0);
      tracePolygon(ctx, [
        [-4, -6],
        [10, -14],
        [18, -6],
        [8, -2],
        [8, 2],
        [18, 6],
        [10, 14],
        [-4, 6],
      ]);
      ctx.fillStyle = active ? '#73eeff' : '#85a2b2';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.restore();
      break;
    }
  }
  ctx.restore();
}

function drawShieldDome(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  timeSec: number,
  shieldTimerMs = 0,
): void {
  const pulse = 0.72 + Math.sin(timeSec * 14) * 0.14;
  ctx.save();
  ctx.translate(cx, cy);

  // Expanding activation ripple ring
  if (shieldTimerMs > 1100) {
    const k = 1 - (shieldTimerMs - 1100) / 300;
    ctx.strokeStyle = withAlpha('#8ef8ff', (1 - k) * 0.9);
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx + k * 28, ry + k * 24, 0, 0, Math.PI * 2);
    ctx.stroke();
  }

  const grad = ctx.createRadialGradient(-rx * 0.25, -ry * 0.3, 6, 0, 0, rx * 1.05);
  grad.addColorStop(0, 'rgba(180, 252, 255, 0.22)');
  grad.addColorStop(0.7, 'rgba(66, 214, 255, 0.18)');
  grad.addColorStop(1, 'rgba(66, 214, 255, 0.52)');

  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();

  // Clip hexagonal energy lattice inside dome
  ctx.save();
  ctx.clip();
  ctx.strokeStyle = withAlpha('#96f7ff', 0.32 * pulse);
  ctx.lineWidth = 1.6;
  const step = 18;
  for (let row = -3; row <= 3; row++) {
    for (let col = -4; col <= 4; col++) {
      const hx = col * step * 0.96 + (row % 2 === 0 ? 0 : step * 0.48);
      const hy = row * step * 0.84;
      ctx.beginPath();
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i;
        const px = hx + Math.cos(a) * (step * 0.48);
        const py = hy + Math.sin(a) * (step * 0.48);
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }
  ctx.restore();

  ctx.strokeStyle = '#9cf9ff';
  ctx.lineWidth = 3.2;
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.restore();
}

function drawArchetypeBadge(
  ctx: CanvasRenderingContext2D,
  archetype: EnemyArchetype,
  paint: PaintScheme,
): void {
  if (archetype === 'shield_bruiser') {
    // Heavy bolted front riot shield slab
    drawSteelPlate(ctx, 36, -60, 14, 48, '#73767a', '#35383c', 4, 2.8, 0.35);
    drawHazardStripes(ctx, 38, -50, 10, 28, 4, '#ff7d2e', '#1e1915');
  } else if (archetype === 'saw_roller') {
    drawHazardStripes(ctx, 22, -24, 18, 8, 3, '#ff6830', '#1d1612');
  } else if (archetype === 'plasma_drone') {
    ctx.save();
    ctx.strokeStyle = '#6cf6ff';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, -40, 42, -Math.PI * 0.78, -Math.PI * 0.22);
    ctx.stroke();
    ctx.restore();
  }
  void paint;
}

export function drawVehicle(ctx: CanvasRenderingContext2D, state: VehicleDrawState): void {
  const paint = getPaintById(state.blueprint.paintId);
  const pilot = getPilotById(state.blueprint.pilotId);
  const scale = state.scale ?? 1;
  const hpRatio = Math.max(0, Math.min(1, state.hpRatio ?? 1));
  const seed = state.blueprint.id.length * 13 + state.blueprint.name.length * 7;

  ctx.save();
  ctx.translate(state.cx, state.bottomY);
  ctx.scale(scale, scale);

  // Overcharge golden aura behind vehicle
  if (state.overcharge) {
    ctx.save();
    ctx.globalAlpha = 0.28 + Math.sin(state.timeSec * 16) * 0.1;
    ctx.fillStyle = '#ffbf3b';
    ctx.beginPath();
    ctx.ellipse(0, -40, 62, 46, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Flip/tilt around vehicle center
  const tilt = (state.tiltAngle ?? 0) + (state.flipped ? Math.PI * 0.88 * state.facing : 0);
  if (Math.abs(tilt) > 0.005) {
    ctx.translate(0, -34);
    ctx.rotate(tilt);
    ctx.translate(0, 34);
  }

  // Mirror horizontally for facing === -1
  ctx.save();
  ctx.scale(state.facing, 1);

  // Subtle dash speed lines
  if (state.dashing) {
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 224, 130, 0.75)';
    ctx.lineWidth = 2.8;
    for (const ly of [-52, -34, -18]) {
      ctx.beginPath();
      ctx.moveTo(-52, ly);
      ctx.lineTo(-82 - Math.sin(state.timeSec * 30 + ly) * 10, ly);
      ctx.stroke();
    }
    ctx.restore();
  }

  // 1) Dynamic Chassis / Wheels / Treads / Legs / Jets
  const chassisTopY = drawChassis(
    ctx,
    state.blueprint.chassisId,
    paint,
    state.wheelAngle ?? 0,
    state.legPhase ?? 0,
    state.timeSec,
    state.grounded ?? true,
  );

  // 2) Armor Hull
  const mounts = drawHull(ctx, state.blueprint.hullId, paint, chassisTopY, seed);

  // 3) Custom Emblem mounted cleanly on armor flank (counter-flipped so text reads left-to-right!)
  if (state.showEmblem !== false) {
    drawMountedEmblem(
      ctx,
      state.blueprint.emblem,
      mounts.emblemX,
      mounts.emblemY,
      mounts.emblemSize,
      state.facing === -1,
    );
  }

  // 4) Enemy archetype visual tag
  if (state.archetype) {
    drawArchetypeBadge(ctx, state.archetype, paint);
  }

  // 5) Open-hatch cartoon pilot
  drawPilot(ctx, pilot, mounts.hatchX, mounts.hatchY, state);

  // 6) Primary weapon turret rotating toward aimAngle
  let localAim = state.aimAngle ?? (state.facing === 1 ? 0 : Math.PI);
  if (state.facing === -1) {
    localAim = Math.PI - localAim;
  }
  while (localAim > Math.PI) localAim -= Math.PI * 2;
  while (localAim < -Math.PI) localAim += Math.PI * 2;

  drawPrimaryWeapon(
    ctx,
    state.blueprint.primaryId,
    mounts.turretX,
    mounts.turretY,
    localAim,
    state.recoilOffset ?? 0,
    state.muzzleFlash ?? 0,
    paint,
  );

  // 7) Secondary close-combat weapon
  drawSecondaryWeapon(
    ctx,
    state.blueprint.secondaryId,
    mounts.secondaryX,
    mounts.secondaryY,
    state,
  );

  // 8) Progressive HP damage cracks & burning flames
  if (hpRatio < 0.72) {
    drawDamageCracks(ctx, -10, chassisTopY - 22, 16, 1 - hpRatio, seed);
  }
  if (hpRatio < 0.45 || state.burning) {
    const fH = 14 + Math.sin(state.timeSec * 24) * 5;
    ctx.save();
    ctx.fillStyle = state.burning ? '#ff591c' : '#ff8c24';
    ctx.beginPath();
    ctx.moveTo(-24, chassisTopY - 30);
    ctx.quadraticCurveTo(-18, chassisTopY - 30 - fH, -12, chassisTopY - 30);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#fff08a';
    ctx.beginPath();
    ctx.moveTo(-21, chassisTopY - 30);
    ctx.quadraticCurveTo(-18, chassisTopY - 30 - fH * 0.55, -15, chassisTopY - 30);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  // 9) Hit flash bright cream-white pulse
  if ((state.hitFlash ?? 0) > 0.08) {
    ctx.save();
    ctx.globalAlpha = Math.min(0.65, (state.hitFlash ?? 0) * 0.75);
    ctx.fillStyle = '#fff7df';
    ctx.beginPath();
    ctx.ellipse(0, chassisTopY - 12, 48, 36, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // 10) Garage slot highlight ring
  if (state.highlightSlot) {
    ctx.save();
    ctx.strokeStyle = '#ffdf5e';
    ctx.lineWidth = 3;
    ctx.setLineDash([7, 5]);
    const ringMap: Record<PartSlot, [number, number, number, number]> = {
      chassis: [0, -14, 48, 20],
      hull: [0, chassisTopY - 22, 46, 26],
      primary: [mounts.turretX + 18, mounts.turretY, 34, 18],
      secondary: [mounts.secondaryX + 18, mounts.secondaryY, 30, 18],
      paint: [0, chassisTopY - 18, 52, 34],
      pilot: [mounts.hatchX, mounts.hatchY - 14, 22, 22],
    };
    const [rx, ry, rw, rh] = ringMap[state.highlightSlot];
    ctx.beginPath();
    ctx.ellipse(rx, ry, rw, rh, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  ctx.restore(); // unmirror

  // Rapid-fire chevron badge indicator
  if (state.rapidFire) {
    const ry = -84 + Math.sin(state.timeSec * 12) * 3;
    ctx.save();
    ctx.strokeStyle = '#5ee8ff';
    ctx.lineWidth = 2.8;
    for (const dx of [-8, 2]) {
      ctx.beginPath();
      ctx.moveTo(dx - 5, ry + 5);
      ctx.lineTo(dx, ry);
      ctx.lineTo(dx - 5, ry - 5);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Dizzy stun stars when flipped or stunned
  if (state.flipped || state.stunned) {
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const a = state.timeSec * 6 + (i * Math.PI * 2) / 3;
      const sx = Math.cos(a) * 24;
      const sy = -78 + Math.sin(a) * 6;
      ctx.fillStyle = '#ffe052';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Energy shield hexagonal dome (drawn un-mirrored around center)
  if (state.shielding) {
    drawShieldDome(ctx, 0, -38, 66, 54, state.timeSec, state.shieldTimerMs);
  }

  ctx.restore();
}

export function drawEntityVehicle(
  ctx: CanvasRenderingContext2D,
  entity: EntitySnapshot,
  timeSec: number,
): void {
  if (!entity.alive) return;
  const cx = entity.x;
  const bottomY = entity.y + entity.height;
  drawVehicle(ctx, {
    blueprint: entity.blueprint,
    cx,
    bottomY,
    facing: entity.facing,
    tiltAngle: entity.tiltAngle,
    wheelAngle: entity.wheelAngle,
    legPhase: entity.legPhase,
    aimAngle: entity.aimAngle,
    recoilOffset: entity.recoilOffset,
    muzzleFlash: entity.muzzleFlash,
    meleeActive: entity.flags.meleeActive,
    meleeTimerMs: entity.meleeTimerMs,
    meleeAngle: entity.meleeAngle,
    hpRatio: entity.maxHp > 0 ? entity.hp / entity.maxHp : 0,
    hitFlash: entity.hitFlash,
    shielding: entity.flags.shielding,
    shieldTimerMs: entity.flags.shieldTimerMs,
    flipped: entity.flags.flipped,
    stunned: entity.flags.stunnedTimerMs > 0,
    burning: entity.flags.burningTimerMs > 0,
    overcharge: entity.flags.overchargeTimerMs > 0,
    rapidFire: entity.flags.rapidFireTimerMs > 0,
    dashing: entity.flags.dashing,
    grounded: entity.flags.grounded,
    vx: entity.vx,
    vy: entity.vy,
    timeSec,
    archetype: entity.archetype,
    isEnemy: entity.team === 'enemy',
  });
}

function drawWeakPointReticle(
  ctx: CanvasRenderingContext2D,
  wx: number,
  wy: number,
  exposed: boolean,
  timeSec: number,
): void {
  const pulse = 1 + Math.sin(timeSec * 12) * 0.16;
  ctx.save();
  ctx.translate(wx, wy);
  ctx.scale(pulse, pulse);

  ctx.beginPath();
  ctx.arc(0, 0, exposed ? 18 : 13, 0, Math.PI * 2);
  ctx.fillStyle = exposed ? '#ff551f' : '#733522';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.stroke();

  if (exposed) {
    ctx.beginPath();
    ctx.arc(0, 0, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#fff59c';
    ctx.fill();
    ctx.strokeStyle = '#ff3614';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, 24, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawBoss(
  ctx: CanvasRenderingContext2D,
  boss: BossSnapshot,
  timeSec: number,
): void {
  if (!boss.alive) return;
  const cx = boss.x;
  const bottomY = boss.y + boss.height;
  const hw = boss.width * 0.5;
  const h = boss.height;
  const hpRatio = boss.maxHp > 0 ? boss.hp / boss.maxHp : 0;
  const isOverdrive = boss.phase >= 3 || hpRatio < 0.35;
  const telegraphGlow =
    boss.attackState === 'telegraph' || boss.attackState === 'laser_sweep'
      ? 0.65 + Math.sin(timeSec * 28) * 0.35
      : 0;

  ctx.save();
  ctx.translate(cx, bottomY);

  // Ground menacing shadow
  ctx.fillStyle = 'rgba(10, 8, 6, 0.45)';
  ctx.beginPath();
  ctx.ellipse(0, 2, hw * 1.05, 14, 0, 0, Math.PI * 2);
  ctx.fill();

  // Boss laser sweep beam visual (in world direction before mirror!)
  if (boss.attackState === 'laser_sweep') {
    ctx.save();
    const beamY = -h * 0.58;
    const beamLen = 960;
    const dir = boss.facing;
    const thickness = 26 + Math.sin(timeSec * 40) * 6;
    const grad = ctx.createLinearGradient(0, beamY - thickness, 0, beamY + thickness);
    const beamColor = boss.id === 'dome_overlord' ? '#5ef2ff' : '#ff7726';
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.28, beamColor);
    grad.addColorStop(0.5, '#fffbe0');
    grad.addColorStop(0.72, beamColor);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(dir === 1 ? hw * 0.35 : -hw * 0.35 - beamLen, beamY - thickness, beamLen, thickness * 2);
    ctx.restore();
  } else if (boss.attackState === 'slam') {
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 28);
    ctx.save();
    ctx.strokeStyle = withAlpha('#ffae38', 0.65 * pulse);
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.ellipse(0, 0, hw * (1.0 + boss.attackProgress * 0.9), 18, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.scale(boss.facing, 1);

  const bob =
    boss.attackState === 'charge'
      ? Math.sin(timeSec * 36) * 4
      : Math.sin(timeSec * 3.5) * 3;
  const wheelSpin = timeSec * (boss.attackState === 'charge' ? 8 : 2.5);

  if (boss.id === 'iron_jaw') {
    // Giant rear tread + massive front crushing saw roller
    drawTreadUnit(ctx, -hw + 6, -42, hw * 1.38, 40, wheelSpin, {
      id: 'paint_olive_steel',
      slot: 'paint',
      name: '',
      nameEn: '',
      tag: '',
      iconKey: '',
      weight: 0,
      unlock: { type: 'default' },
      statMods: {},
      primaryColor: boss.primaryColor,
      secondaryColor: boss.secondaryColor,
      accentColor: boss.accentColor,
      trimColor: INK,
      decalTint: '#fff2cc',
      wearLevel: 0.7,
    });
    drawSerratedWheel(ctx, hw * 0.56, -42, 42, 12, wheelSpin * 1.3, '#a6a49e', boss.secondaryColor, 3.6, 13);

    // Towering main armored hull
    drawSteelPlate(
      ctx,
      -hw * 0.9,
      -h + 26 + bob,
      hw * 1.56,
      h - 56,
      boss.primaryColor,
      boss.secondaryColor,
      14,
      3.8,
      0.3,
    );
    drawHazardStripes(ctx, -hw * 0.85, -56 + bob, hw * 1.2, 14, 9, boss.accentColor, '#1b1612');

    // Upper siege cannon deck (Phase 2+ raises twin cannon barrels)
    drawSteelPlate(ctx, -hw * 0.55, -h + 4 + bob, hw * 0.98, 34, shadeColor(boss.primaryColor, -0.1), boss.secondaryColor, 8, 3.4, 0.25);
    drawSteelPlate(ctx, hw * 0.2, -h + 12 + bob, 44, 16, '#52504a', '#292723', 3, 3, 0.3);
    if (boss.phase >= 2) {
      drawSteelPlate(ctx, hw * 0.14, -h - 8 + bob, 48, 12, '#6d665c', '#332f2a', 3, 2.8, 0.35);
    }

    // Articulated chomping Iron Jaw front mandible
    const chomp = boss.attackState === 'charge' ? Math.sin(timeSec * 22) * 14 : Math.sin(timeSec * 4) * 5;
    ctx.save();
    ctx.translate(hw * 0.42, -h * 0.48 + bob);
    // Upper fang jaw
    ctx.save();
    ctx.rotate(-0.2 - chomp * 0.015);
    tracePolygon(ctx, [
      [-10, -24],
      [48, -14],
      [40, 2],
      [26, -6],
      [18, 2],
      [6, -6],
      [-10, 0],
    ]);
    ctx.fillStyle = '#c8c3b8';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.restore();
    // Lower jaw
    ctx.save();
    ctx.rotate(0.22 + chomp * 0.015);
    tracePolygon(ctx, [
      [-10, 2],
      [46, 8],
      [34, 24],
      [-10, 18],
    ]);
    ctx.fillStyle = '#a39e93';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.restore();
    ctx.restore();

    drawRivetRow(ctx, -hw * 0.78, -h + 36 + bob, hw * 0.48, -h + 36 + bob, 7, 3);
  } else if (boss.id === 'furnace_arbiter') {
    // Dual towering smelter smokestacks belching heat
    for (const sx of [-hw * 0.62, -hw * 0.36]) {
      drawSteelPlate(ctx, sx, -h - 24 + bob, 22, 60, '#3d302a', '#1f1814', 4, 3.2, 0.22);
      ctx.fillStyle = isOverdrive ? '#ff591c' : '#ff992b';
      ctx.fillRect(sx + 4, -h - 22 + bob, 14, 8);
    }

    // Heavy armored legs/treads
    drawTreadUnit(ctx, -hw * 0.85, -36, hw * 1.7, 36, wheelSpin * 0.7, {
      id: 'paint_crimson_rust',
      slot: 'paint',
      name: '',
      nameEn: '',
      tag: '',
      iconKey: '',
      weight: 0,
      unlock: { type: 'default' },
      statMods: {},
      primaryColor: boss.primaryColor,
      secondaryColor: boss.secondaryColor,
      accentColor: boss.accentColor,
      trimColor: INK,
      decalTint: '#fff2cc',
      wearLevel: 0.75,
    });

    // Armored smelter torso
    drawSteelPlate(ctx, -hw * 0.78, -h + 18 + bob, hw * 1.56, h - 50, boss.primaryColor, boss.secondaryColor, 16, 4, 0.26);

    // Glowing molten furnace chest crucible!
    const furnaceGlow = 0.75 + Math.sin(timeSec * (isOverdrive ? 20 : 8)) * 0.25;
    traceRoundRect(ctx, -hw * 0.36, -h * 0.66 + bob, hw * 0.72, h * 0.36, 12);
    ctx.fillStyle = '#24120c';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.5;
    ctx.stroke();

    const coreGrad = ctx.createRadialGradient(0, -h * 0.48 + bob, 4, 0, -h * 0.48 + bob, hw * 0.42);
    coreGrad.addColorStop(0, '#fff7c2');
    coreGrad.addColorStop(0.45, '#ffaa2b');
    coreGrad.addColorStop(1, `rgba(220, 48, 12, ${furnaceGlow})`);
    traceRoundRect(ctx, -hw * 0.3, -h * 0.62 + bob, hw * 0.6, h * 0.28, 8);
    ctx.fillStyle = coreGrad;
    ctx.fill();

    // Furnace grate bars
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.5;
    for (const gx of [-22, 0, 22]) {
      ctx.beginPath();
      ctx.moveTo(gx, -h * 0.62 + bob);
      ctx.lineTo(gx, -h * 0.34 + bob);
      ctx.stroke();
    }

    // Slag cannon shoulder arm
    drawSteelPlate(ctx, hw * 0.22, -h * 0.78 + bob, 66, 26, '#5c3c31', '#2e1c16', 6, 3.2, 0.28);
    drawHazardStripes(ctx, hw * 0.45, -h * 0.74 + bob, 20, 18, 5, '#ffae38', '#1f1612');

    // Armored head crown with glowing eyes
    drawSteelPlate(ctx, -38, -h + 2 + bob, 76, 28, shadeColor(boss.primaryColor, 0.12), boss.secondaryColor, 8, 3.2, 0.3);
    ctx.fillStyle = isOverdrive ? '#ff461e' : '#ffdf6b';
    ctx.fillRect(6, -h + 12 + bob, 22, 7);
  } else {
    // dome_overlord: hovering storm fortress citadel!
    const hover = Math.sin(timeSec * 4.5) * 8;
    // Vectored turbine hover plumes underneath
    for (const tx of [-hw * 0.56, 0, hw * 0.56]) {
      const fh = 26 + Math.sin(timeSec * 26 + tx) * 9;
      const g = ctx.createLinearGradient(tx, -28 + hover, tx, -28 + hover + fh);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.45, '#5ee3ff');
      g.addColorStop(1, 'rgba(50,150,255,0)');
      tracePolygon(ctx, [
        [tx - 18, -28 + hover],
        [tx + 18, -28 + hover],
        [tx, -28 + hover + fh],
      ]);
      ctx.fillStyle = g;
      ctx.fill();
      drawSteelPlate(ctx, tx - 22, -40 + hover, 44, 18, '#263848', '#141e27', 5, 3, 0.3);
    }

    // Twin crackling tesla pylons
    for (const px of [-hw * 0.76, hw * 0.76]) {
      drawSteelPlate(ctx, px - 10, -h * 0.85 + hover, 20, h * 0.52, '#3d5870', '#1d2d3a', 4, 3, 0.28);
      for (const ry of [-h * 0.78, -h * 0.68, -h * 0.58]) {
        ctx.fillStyle = '#6cf6ff';
        ctx.fillRect(px - 14, ry + hover, 28, 5);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.6;
        ctx.strokeRect(px - 14, ry + hover, 28, 5);
      }
      ctx.beginPath();
      ctx.arc(px, -h * 0.88 + hover, 12, 0, Math.PI * 2);
      ctx.fillStyle = isOverdrive ? '#ff7442' : '#7bf6ff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.8;
      ctx.stroke();
    }

    // Main lower saucer armor deck
    drawSteelPlate(ctx, -hw * 0.92, -h * 0.52 + hover, hw * 1.84, h * 0.34, boss.primaryColor, boss.secondaryColor, 18, 3.8, 0.32);

    // Massive riveted storm dome cupola
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, -h * 0.48 + hover, hw * 0.64, Math.PI, 0, false);
    ctx.closePath();
    const dg = ctx.createRadialGradient(-24, -h * 0.78 + hover, 10, 0, -h * 0.52 + hover, hw * 0.68);
    dg.addColorStop(0, shadeColor(boss.primaryColor, 0.42));
    dg.addColorStop(0.55, boss.primaryColor);
    dg.addColorStop(1, boss.secondaryColor);
    ctx.fillStyle = dg;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.restore();

    // Glowing panoramic eye slit
    traceRoundRect(ctx, -38, -h * 0.66 + hover, 76, 16, 8);
    ctx.fillStyle = '#0e1922';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.8;
    ctx.stroke();
    ctx.fillStyle = isOverdrive ? '#ff5926' : '#5ee3ff';
    ctx.beginPath();
    ctx.arc(14, -h * 0.58 + hover, 6 + telegraphGlow * 4, 0, Math.PI * 2);
    ctx.fill();

    // Tri-barrel rail turret
    drawSteelPlate(ctx, hw * 0.25, -h * 0.44 + hover, 62, 10, '#8ba3b5', '#3c4e5c', 3, 2.8, 0.38);
    drawSteelPlate(ctx, hw * 0.25, -h * 0.32 + hover, 54, 10, '#7890a3', '#32424f', 3, 2.8, 0.3);
    drawRivetRow(ctx, -hw * 0.75, -h * 0.32 + hover, hw * 0.2, -h * 0.32 + hover, 6, 2.8);
  }

  // Phase 2/3 damage cracks & glowing seam fractures
  if (boss.phase >= 2 || hpRatio < 0.65) {
    drawDamageCracks(ctx, -18, -h * 0.52 + bob, 36, Math.min(1, 1 - hpRatio + 0.2), boss.phase * 17);
  }
  if (isOverdrive) {
    ctx.save();
    ctx.strokeStyle = withAlpha(boss.accentColor, 0.55 + Math.sin(timeSec * 24) * 0.3);
    ctx.lineWidth = 5;
    traceRoundRect(ctx, -hw * 0.88, -h + 10 + bob, hw * 1.76, h - 14, 18);
    ctx.stroke();
    ctx.restore();
  }

  // Telegraph flash warning ring
  if (telegraphGlow > 0.1) {
    ctx.save();
    ctx.globalAlpha = telegraphGlow * 0.5;
    ctx.strokeStyle = '#ffdf4d';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.ellipse(0, -h * 0.5, hw * 1.08, h * 0.56, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Hit flash bright overlay
  if (boss.hitFlash > 0.08) {
    ctx.save();
    ctx.globalAlpha = Math.min(0.6, boss.hitFlash * 0.7);
    ctx.fillStyle = '#fff5dc';
    ctx.beginPath();
    ctx.ellipse(0, -h * 0.5, hw * 0.96, h * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore(); // unmirror

  // Glowing weak point reticle (using snapshot absolute coordinates!)
  drawWeakPointReticle(ctx, boss.weakPointX - cx, boss.weakPointY - bottomY, boss.weakPointExposed, timeSec);

  ctx.restore();
}

export { getHullById, getChassisById, getPrimaryById, getSecondaryById };
