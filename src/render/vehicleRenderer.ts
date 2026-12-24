import {
  getChassisById,
  getHullById,
  getPaintById,
  getPilotById,
  getPrimaryById,
  getSecondaryById,
  getSlotUpgradeLevel,
  type BossSnapshot,
  type ChassisId,
  type DeployableSnapshot,
  type EnemyArchetype,
  type EnemyEliteKind,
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
  weaponHeat?: number;
  landingSquash?: number;
  shieldParryFlash?: number;
  shielding?: boolean;
  shieldTimerMs?: number;
  flipped?: boolean;
  stunned?: boolean;
  burning?: boolean;
  overcharge?: boolean;
  rapidFire?: boolean;
  overdriving?: boolean;
  overdriveColor?: string;
  chilled?: boolean;
  eliteKind?: EnemyEliteKind;
  sniperLockProgress?: number;
  sniperTargetX?: number;
  sniperTargetY?: number;
  dashing?: boolean;
  grounded?: boolean;
  groundDist?: number;
  victory?: boolean;
  partyBubble?: boolean;
  giant?: boolean;
  shrunk?: boolean;
  springBoots?: boolean;
  jackpot?: boolean;
  vx?: number;
  vy?: number;
  timeSec: number;
  showEmblem?: boolean;
  highlightSlot?: PartSlot | null;
  archetype?: EnemyArchetype;
  isEnemy?: boolean;
}

let hitFlashScratch: HTMLCanvasElement | null = null;

function getHitFlashScratch(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!hitFlashScratch) {
    hitFlashScratch = document.createElement('canvas');
    hitFlashScratch.width = 200;
    hitFlashScratch.height = 170;
  }
  return hitFlashScratch;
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
  ctx.strokeStyle = paint.trimColor || INK;
  ctx.lineWidth = 2.8;
  ctx.stroke();

  // Animated track cleats around perimeter (matched velocity wheelAngle * 2.2)
  const cleatCount = Math.max(8, Math.round(w / 10));
  const phase = ((wheelAngle * 2.2) % 1 + 1) % 1;
  ctx.save();
  ctx.fillStyle = '#474038';
  ctx.strokeStyle = paint.trimColor || INK;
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
  groundDist = 0,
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

        // Ground shimmer ring fades away smoothly as craft rises above deck/platform
        const hoverFade = grounded ? 1 : Math.max(0, 1 - groundDist / 95);
        if (hoverFade > 0.05) {
          ctx.strokeStyle = withAlpha('#73f1ff', (0.48 + Math.sin(timeSec * 16 + px) * 0.18) * hoverFade);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(px, Math.max(-2, Math.min(92, groundDist)), (16 + Math.sin(timeSec * 12) * 3) * (0.65 + hoverFade * 0.35), 3.5, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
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
    case 'chassis_mag_track': {
      // Magnetic levitation hover arc track with glowing cyan coils & anchored armor bumper
      const magPulse = 0.65 + Math.sin(timeSec * 16) * 0.3;
      const hoverBob = Math.sin(timeSec * 7.2) * 1.8;

      // Ground magnetic induction arcs underneath track
      const fade = grounded ? 1 : Math.max(0.12, 1 - groundDist / 90);
      if (fade > 0.08) {
        ctx.save();
        ctx.strokeStyle = withAlpha('#38e8ff', 0.62 * magPulse * fade);
        ctx.lineWidth = 2.6;
        const arcY = Math.max(0, Math.min(84, groundDist - 2));
        for (const cx of [-26, 0, 26]) {
          ctx.beginPath();
          ctx.ellipse(cx, arcY, 13 + magPulse * 3, 3.2, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        // Subtle vertical arc ticks between track bottom and induction ring
        ctx.lineWidth = 1.6;
        ctx.strokeStyle = withAlpha('#a8f8ff', 0.55 * fade);
        for (const cx of [-22, 0, 22]) {
          ctx.beginPath();
          ctx.moveTo(cx, -5 + hoverBob);
          ctx.lineTo(cx + Math.sin(timeSec * 38 + cx) * 3, arcY);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Outer heavy beveled mag-rail frame
      drawSteelPlate(
        ctx,
        -42,
        -25 + hoverBob,
        84,
        19,
        '#3a4e61',
        '#1d2a36',
        7,
        2.9,
        0.34,
        paint.trimColor || INK,
      );
      // Recessed glowing cyan magnetic track strip
      traceRoundRect(ctx, -36, -15 + hoverBob, 72, 6, 3);
      ctx.fillStyle = '#0d1a26';
      ctx.fill();
      ctx.fillStyle = withAlpha('#48f2ff', 0.72 + magPulse * 0.25);
      const waveShift = ((timeSec * 90) % 18 + 18) % 18;
      for (let gx = -34 + waveShift * 0.5; gx < 32; gx += 18) {
        ctx.fillRect(gx, -14 + hoverBob, 11, 4);
      }

      // Three protruding copper-cyan levitation coil pods
      for (const cx of [-26, 0, 26]) {
        drawSteelPlate(
          ctx,
          cx - 7,
          -28 + hoverBob,
          14,
          14,
          paint.primaryColor,
          paint.secondaryColor,
          3,
          2.2,
          0.3,
          paint.trimColor || INK,
        );
        ctx.fillStyle = '#7bf8ff';
        ctx.fillRect(cx - 4, -22 + hoverBob, 8, 4.5);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.2;
        ctx.strokeRect(cx - 4, -22 + hoverBob, 8, 4.5);
        drawRivet(ctx, cx, -25.5 + hoverBob, 1.3, '#e8e0cf');
      }

      // Armored sloped front prow skid guard
      tracePolygon(ctx, [
        [34, -24 + hoverBob],
        [46, -18 + hoverBob],
        [42, -8 + hoverBob],
        [34, -10 + hoverBob],
      ]);
      ctx.fillStyle = paint.accentColor;
      ctx.fill();
      ctx.strokeStyle = paint.trimColor || INK;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      return -28 + hoverBob;
    }
    case 'chassis_omni_wheel': {
      // Giant omnidirectional claw-tread heavy wheels with articulated steel suspension arms
      const drawOmniPod = (wx: number, wy: number, r: number, spinMul: number, isFront: boolean) => {
        ctx.save();
        ctx.translate(wx, wy);
        ctx.rotate(wheelAngle * spinMul);

        // Heavy tire drum ring
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, Math.PI * 2);
        ctx.fillStyle = '#25211e';
        ctx.fill();
        ctx.strokeStyle = paint.trimColor || INK;
        ctx.lineWidth = 3;
        ctx.stroke();

        // 8 radial steel omni-roller claws around perimeter
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          ctx.save();
          ctx.rotate(a);
          tracePolygon(ctx, [
            [r - 5, -5.2],
            [r + 4.8, -3.2],
            [r + 6.2, 0],
            [r + 4.8, 3.2],
            [r - 5, 5.2],
          ]);
          ctx.fillStyle = i % 2 === 0 ? '#aeb8bf' : '#78848c';
          ctx.fill();
          ctx.strokeStyle = INK;
          ctx.lineWidth = 1.8;
          ctx.lineJoin = 'round';
          ctx.stroke();
          // Bright diagonal claw grip edge
          ctx.fillStyle = isFront ? paint.accentColor : '#dbe4e8';
          ctx.fillRect(r - 1.5, -2.1, 4.5, 1.8);
          ctx.restore();
        }

        // Inner armored turbine hub
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
        ctx.fillStyle = paint.secondaryColor;
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // Cross locking spokes
        ctx.strokeStyle = '#d4dce0';
        ctx.lineWidth = 2.6;
        for (let k = 0; k < 4; k++) {
          const a = (k * Math.PI) / 4;
          ctx.beginPath();
          ctx.moveTo(Math.cos(a) * -r * 0.56, Math.sin(a) * -r * 0.56);
          ctx.lineTo(Math.cos(a) * r * 0.56, Math.sin(a) * r * 0.56);
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(0, 0, r * 0.28, 0, Math.PI * 2);
        ctx.fillStyle = '#f2a43b';
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.restore();
      };

      // High-clearance suspension bridge spine
      drawSteelPlate(
        ctx,
        -34,
        -34,
        68,
        13,
        paint.secondaryColor,
        shadeColor(paint.secondaryColor, -0.35),
        4,
        2.6,
        0.22,
        paint.trimColor || INK,
      );
      drawHazardStripes(ctx, -22, -31, 44, 5, 4, paint.accentColor, '#1b1612');
      // Suspension fender struts gripping the giant wheels
      drawSteelPlate(ctx, -38, -28, 22, 10, paint.primaryColor, paint.secondaryColor, 3, 2.2, 0.26, paint.trimColor || INK);
      drawSteelPlate(ctx, 16, -28, 22, 10, paint.primaryColor, paint.secondaryColor, 3, 2.2, 0.26, paint.trimColor || INK);

      // Rear & front oversized omni-claw wheels
      drawOmniPod(-24, -22, 19.5, 1.0, false);
      drawOmniPod(24, -22, 20.5, 1.08, true);
      return -28;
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
  const shocked =
    Boolean(state.hitFlash && state.hitFlash > 0.25) ||
    Boolean(state.flipped) ||
    Boolean(state.stunned) ||
    Boolean(state.burning) ||
    (state.hpRatio ?? 1) < 0.3;
  const celebrating = Boolean(state.victory);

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
  if (firing || celebrating) {
    ctx.lineTo(13, -20 + Math.sin(state.timeSec * 24) * 2.5);
  } else {
    ctx.lineTo(12, -5);
  }
  ctx.stroke();
  ctx.strokeStyle = pilot.skinTone;
  ctx.lineWidth = 3.2;
  ctx.stroke();
  // Glove hand
  ctx.beginPath();
  ctx.arc(firing || celebrating ? 13 : 12, firing || celebrating ? -20 : -5, 3.2, 0, Math.PI * 2);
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
  } else if (pilot.id === 'pilot_vance') {
    // Vance: polar cryo ranger helmet with fur-lined collar, swept frosty scarf & wide ski visor
    traceRoundRect(ctx, -11, -13, 22, 6, 3);
    ctx.fillStyle = '#e6f5fa';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, -20.5, 10.6, Math.PI * 0.84, Math.PI * 2.16);
    ctx.closePath();
    ctx.fillStyle = pilot.helmetColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.3;
    ctx.stroke();
    // Side cryo earpiece antenna
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-7, -21);
    ctx.lineTo(-10, -31);
    ctx.stroke();
    ctx.fillStyle = '#66e6ff';
    ctx.beginPath();
    ctx.arc(-10, -31, 2.2, 0, Math.PI * 2);
    ctx.fill();
    // Polar ski visor goggles glowing ice-cyan
    traceRoundRect(ctx, -0.5, -22.5, 11, 7, 3);
    ctx.fillStyle = pilot.goggleColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.78)';
    ctx.fillRect(1.5, -21, 6.5, 2.2);
    // Frosted face mask edge
    ctx.fillStyle = '#314454';
    ctx.fillRect(1, -15.2, 8.5, 3.6);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.2;
    ctx.strokeRect(1, -15.2, 8.5, 3.6);
  } else if (pilot.id === 'pilot_nova') {
    // Nova: sleek orbital star-ace helmet with twin fin wings, violet ponytail & magenta-cyan AR visor
    ctx.beginPath();
    ctx.moveTo(-7, -23);
    ctx.quadraticCurveTo(-18, -30 + scarfWave * 0.4, -22, -20 + scarfWave * 0.3);
    ctx.quadraticCurveTo(-13, -17, -6, -19);
    ctx.closePath();
    ctx.fillStyle = pilot.hairColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.9;
    ctx.stroke();

    // Swept orbital ear wing fin
    tracePolygon(ctx, [
      [-6, -24],
      [-15, -33],
      [-4, -29],
    ]);
    ctx.fillStyle = pilot.accentColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(0, -20.5, 10.6, Math.PI * 0.8, Math.PI * 2.2);
    ctx.closePath();
    ctx.fillStyle = pilot.helmetColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.3;
    ctx.stroke();
    // Luminous cyan-to-magenta AR visor sweep
    const vg = ctx.createLinearGradient(0, -23, 11, -17);
    vg.addColorStop(0, '#63f7ff');
    vg.addColorStop(1, '#ff4eb8');
    traceRoundRect(ctx, -0.5, -22.5, 11.2, 6.4, 3);
    ctx.fillStyle = vg;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.7;
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.82)';
    ctx.fillRect(2, -21, 5, 1.8);
    // Tiny orbital crown star crest
    ctx.fillStyle = '#ffe58f';
    ctx.beginPath();
    ctx.arc(-2, -27.5, 2.2, 0, Math.PI * 2);
    ctx.fill();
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

  // Facial expression (hidden behind full visors except determined mouth)
  if (pilot.id !== 'pilot_rin' && pilot.id !== 'pilot_vance' && pilot.id !== 'pilot_nova') {
    ctx.fillStyle = INK;
    if (shocked) {
      ctx.beginPath();
      ctx.arc(4.2, -17.8, 2.2, 0, Math.PI * 2);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // Comic sweat drop on brow when low HP / burning / hit!
      ctx.fillStyle = '#73eeff';
      ctx.beginPath();
      ctx.moveTo(-1.5, -24.5);
      ctx.quadraticCurveTo(1.5, -19.5, -1.5, -18.5);
      ctx.quadraticCurveTo(-4.5, -19.5, -1.5, -24.5);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 0.9;
      ctx.stroke();
    } else if (celebrating) {
      // Happy curved eye arc
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.arc(4.4, -17.2, 2.2, Math.PI * 1.1, Math.PI * 1.9);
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
      // Fierce angled angry brow when firing / attacking
      if (firing) {
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(1.6, -21.8);
        ctx.lineTo(6.8, -19.8);
        ctx.stroke();
      }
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
  } else if (celebrating) {
    ctx.fillStyle = '#ff8b70';
    ctx.arc(4.9, -14.2, 2.8, 0, Math.PI);
    ctx.closePath();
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

function drawPaintPatternOverlay(
  ctx: CanvasRenderingContext2D,
  paint: PaintScheme,
  x: number,
  y: number,
  w: number,
  h: number,
  seed: number,
): void {
  if (paint.id === 'paint_arctic_camo') {
    // Angular splinter arctic glacier camo polygons + cyan frost sheen
    ctx.save();
    ctx.fillStyle = 'rgba(240, 250, 255, 0.52)';
    tracePolygon(ctx, [
      [x + w * 0.08, y + h * 0.1],
      [x + w * 0.36, y + h * 0.04],
      [x + w * 0.24, y + h * 0.58],
      [x + w * 0.02, y + h * 0.44],
    ]);
    ctx.fill();
    tracePolygon(ctx, [
      [x + w * 0.56, y + h * 0.32],
      [x + w * 0.88, y + h * 0.18],
      [x + w * 0.96, y + h * 0.68],
      [x + w * 0.64, y + h * 0.72],
    ]);
    ctx.fill();
    ctx.fillStyle = 'rgba(66, 104, 130, 0.38)';
    tracePolygon(ctx, [
      [x + w * 0.32, y + h * 0.46],
      [x + w * 0.58, y + h * 0.4],
      [x + w * 0.48, y + h * 0.96],
      [x + w * 0.2, y + h * 0.9],
    ]);
    ctx.fill();
    // Crisp cyan ice accent seam
    ctx.strokeStyle = 'rgba(114, 240, 255, 0.72)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y + h * 0.24);
    ctx.lineTo(x + w, y + h * 0.14);
    ctx.stroke();
    ctx.restore();
  } else if (paint.id === 'paint_gold_champion') {
    // Gleaming specular gold championship bands + gleaming diamond highlights
    ctx.save();
    const sheen = ctx.createLinearGradient(x, y, x + w * 0.9, y + h);
    sheen.addColorStop(0, 'rgba(255, 250, 210, 0.45)');
    sheen.addColorStop(0.32, 'rgba(255, 250, 210, 0.0)');
    sheen.addColorStop(0.5, 'rgba(255, 244, 168, 0.56)');
    sheen.addColorStop(0.68, 'rgba(255, 244, 168, 0.0)');
    sheen.addColorStop(1, 'rgba(156, 98, 12, 0.28)');
    ctx.fillStyle = sheen;
    ctx.fillRect(x, y, w, h);

    // Champion twin cream-gold racing pinstripe
    ctx.fillStyle = 'rgba(255, 250, 214, 0.68)';
    ctx.fillRect(x, y + h * 0.18, w, 3.2);
    ctx.fillStyle = 'rgba(110, 68, 8, 0.48)';
    ctx.fillRect(x, y + h * 0.26, w, 2.2);
    ctx.restore();
  } else if (paint.id === 'paint_neon_cyber') {
    // Glowing cyberpunk magenta + cyan circuit grid trace lines
    ctx.save();
    ctx.fillStyle = 'rgba(12, 10, 26, 0.34)';
    ctx.fillRect(x, y + h * 0.62, w, h * 0.38);
    ctx.strokeStyle = 'rgba(99, 247, 255, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + 6, y + h * 0.28);
    ctx.lineTo(x + w * 0.44, y + h * 0.28);
    ctx.lineTo(x + w * 0.56, y + h * 0.52);
    ctx.lineTo(x + w - 6, y + h * 0.52);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 62, 165, 0.88)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(x + 2, y + h * 0.72);
    ctx.lineTo(x + w * 0.68, y + h * 0.72);
    ctx.lineTo(x + w * 0.78, y + h * 0.3);
    ctx.lineTo(x + w - 2, y + h * 0.3);
    ctx.stroke();

    ctx.fillStyle = '#63f7ff';
    ctx.beginPath();
    ctx.arc(x + w * 0.44, y + h * 0.28, 2.2, 0, Math.PI * 2);
    ctx.arc(x + w * 0.68, y + h * 0.72, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  void seed;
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
      const trim = paint.trimColor || INK;
      drawSteelPlate(ctx, -38, baseY - 36, 9, 20, '#443e38', '#231f1b', 3, 2.2, 0.16, trim);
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
      drawPaintPatternOverlay(ctx, paint, -38, baseY - 38, 76, 38, seed);
      // Accent racing stripe + decal trim
      ctx.fillStyle = paint.accentColor;
      ctx.fillRect(-14, baseY - 18, 54, 5);
      ctx.fillStyle = withAlpha(paint.decalTint || '#f7ebd2', 0.26);
      ctx.fillRect(-26, baseY - 28, 54, 3);
      ctx.restore();
      tracePolygon(ctx, [
        [-36, baseY - 4],
        [-32, baseY - 26],
        [-8, baseY - 38],
        [24, baseY - 32],
        [38, baseY - 12],
        [34, baseY - 2],
      ]);
      ctx.strokeStyle = trim;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.stroke();

      drawRivetRow(ctx, -28, baseY - 10, 26, baseY - 10, 5, 1.9, paint.decalTint || '#b3aca0');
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
      const trim = paint.trimColor || INK;
      // Twin smokestacks on back
      drawSteelPlate(ctx, -45, baseY - 48, 9, 26, '#48413a', '#24201c', 3, 2.2, 0.16, trim);
      // Rear boxy cargo plate
      drawSteelPlate(ctx, -44, baseY - 34, 22, 24, paint.secondaryColor, shadeColor(paint.secondaryColor, -0.3), 4, 2.6, 0.16, trim);
      // Main chunky armored fortress hull with clipped wear overlay
      drawSteelPlate(ctx, -40, baseY - 38, 84, 38, paint.primaryColor, paint.secondaryColor, 10, 3.2, 0.3, trim);
      ctx.save();
      traceRoundRect(ctx, -39, baseY - 37, 82, 36, 9);
      ctx.clip();
      drawWearOverlay(ctx, -40, baseY - 38, 84, 38, paint.wearLevel, seed);
      drawPaintPatternOverlay(ctx, paint, -40, baseY - 38, 84, 38, seed);
      // Decal accent stencil stripe
      ctx.fillStyle = withAlpha(paint.decalTint || '#f7ebd2', 0.28);
      ctx.fillRect(-38, baseY - 29, 78, 4);
      ctx.restore();
      // Upper rounded heavy turret dome
      drawSteelPlate(ctx, -28, baseY - 52, 56, 24, shadeColor(paint.primaryColor, 0.08), paint.secondaryColor, 11, 3, 0.34, trim);
      // Front hazard bumper band
      drawHazardStripes(ctx, 26, baseY - 15, 16, 11, 5, paint.accentColor, trim);
      ctx.strokeStyle = trim;
      ctx.lineWidth = 2;
      ctx.strokeRect(26, baseY - 15, 16, 11);
      // Heavy bolts
      drawRivetRow(ctx, -32, baseY - 30, 32, baseY - 30, 6, 2.1, paint.decalTint || '#b3aca0');
      drawRivetRow(ctx, -32, baseY - 8, 22, baseY - 8, 4, 2.1, paint.decalTint || '#b3aca0');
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
      const trim = paint.trimColor || INK;
      // Rear exhaust horn
      drawSteelPlate(ctx, -42, baseY - 40, 10, 22, '#3d3731', '#1e1b18', 3, 2.2, 0.16, trim);
      // Aggressive curved armored carapace with clipped wear overlay
      drawSteelPlate(ctx, -38, baseY - 40, 78, 38, paint.primaryColor, paint.secondaryColor, 14, 3.2, 0.28, trim);
      ctx.save();
      traceRoundRect(ctx, -37, baseY - 39, 76, 36, 13);
      ctx.clip();
      drawWearOverlay(ctx, -38, baseY - 40, 78, 38, paint.wearLevel, seed);
      drawPaintPatternOverlay(ctx, paint, -38, baseY - 40, 78, 38, seed);
      ctx.fillStyle = withAlpha(paint.decalTint || '#f7ebd2', 0.22);
      ctx.fillRect(-34, baseY - 31, 68, 4);
      ctx.restore();

      // Spiked steel dorsal crest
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
        ctx.strokeStyle = trim;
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
      ctx.strokeStyle = trim;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      drawRivetRow(ctx, -30, baseY - 9, 24, baseY - 9, 5, 1.9, paint.decalTint || '#b3aca0');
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
      const trim = paint.trimColor || INK;
      // Twin antenna masts on rear
      ctx.save();
      ctx.strokeStyle = trim;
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
      drawSteelPlate(ctx, -40, baseY - 22, 82, 22, paint.secondaryColor, shadeColor(paint.secondaryColor, -0.32), 7, 3, 0.2, trim);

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
      drawPaintPatternOverlay(ctx, paint, -34, baseY - 54, 68, 36, seed);
      // Glowing command visor slit
      ctx.fillStyle = paint.accentColor;
      ctx.fillRect(10, baseY - 36, 24, 6);
      ctx.restore();
      ctx.beginPath();
      ctx.arc(0, baseY - 20, 34, Math.PI, 0, false);
      ctx.closePath();
      ctx.strokeStyle = trim;
      ctx.lineWidth = 3.2;
      ctx.stroke();

      drawRivetRow(ctx, -30, baseY - 12, 30, baseY - 12, 6, 2, paint.decalTint || '#b3aca0');
      return {
        turretX: 16,
        turretY: baseY - 30,
        hatchX: -6,
        hatchY: baseY - 52,
        // Placed cleanly on the upper dome flank instead of clipping the lower skirt edge
        emblemX: -8,
        emblemY: baseY - 34,
        emblemSize: p.emblemSize,
        secondaryX: 36,
        secondaryY: baseY - 12,
      };
    }

    case 'hull_titan': {
      // Ultra-heavy Titan Bulwark: twin-layer composite armor blocks + shoulder reactive armor bricks
      const trim = paint.trimColor || INK;
      // Dual heavy rear reactor exhaust stacks
      drawSteelPlate(ctx, -49, baseY - 54, 11, 32, '#423c36', '#211d1a', 3, 2.4, 0.16, trim);
      drawSteelPlate(ctx, -39, baseY - 58, 9, 28, '#534b43', '#292420', 3, 2.2, 0.2, trim);

      // Base massive armored skirt hull
      drawSteelPlate(ctx, -44, baseY - 40, 92, 40, paint.secondaryColor, shadeColor(paint.secondaryColor, -0.34), 8, 3.4, 0.26, trim);
      // Upper layered bulwark chest plate with clipped paint & wear
      drawSteelPlate(ctx, -38, baseY - 52, 82, 42, paint.primaryColor, paint.secondaryColor, 9, 3.3, 0.34, trim);
      ctx.save();
      traceRoundRect(ctx, -37, baseY - 51, 80, 40, 8);
      ctx.clip();
      drawWearOverlay(ctx, -38, baseY - 52, 82, 42, paint.wearLevel, seed);
      drawPaintPatternOverlay(ctx, paint, -38, baseY - 52, 82, 42, seed);
      ctx.fillStyle = withAlpha(paint.decalTint || '#f7ebd2', 0.24);
      ctx.fillRect(-38, baseY - 36, 82, 4);
      ctx.restore();

      // Rear & front bolted reactive armor shoulder bricks (ERA blocks)
      for (const bx of [-42, -26, 20, 34]) {
        const tilted = bx > 0;
        ctx.save();
        ctx.translate(bx, baseY - 44);
        ctx.rotate(tilted ? 0.22 : -0.18);
        drawSteelPlate(ctx, -7, -10, 14, 18, shadeColor(paint.primaryColor, 0.12), paint.secondaryColor, 3, 2.4, 0.38, trim);
        ctx.fillStyle = paint.accentColor;
        ctx.fillRect(-4.5, -2, 9, 4);
        drawRivet(ctx, 0, -6.5, 1.4, '#e8dfcc');
        ctx.restore();
      }

      // Heavy reinforced lower bulldozer bumper with hazard stripes
      drawSteelPlate(ctx, 26, baseY - 22, 22, 20, '#5a5650', '#2b2824', 4, 2.8, 0.28, trim);
      drawHazardStripes(ctx, 29, baseY - 18, 16, 12, 5, paint.accentColor, trim);
      ctx.strokeStyle = trim;
      ctx.lineWidth = 2;
      ctx.strokeRect(29, baseY - 18, 16, 12);

      // Massive recessed turret bastion collar
      drawSteelPlate(ctx, -18, baseY - 58, 44, 16, shadeColor(paint.primaryColor, 0.14), paint.secondaryColor, 6, 2.8, 0.32, trim);
      drawRivetRow(ctx, -34, baseY - 10, 22, baseY - 10, 5, 2.1, paint.decalTint || '#c8bfb0');
      drawRivetRow(ctx, -28, baseY - 45, 26, baseY - 45, 5, 2.0, paint.decalTint || '#c8bfb0');

      return {
        turretX: 14,
        turretY: baseY - 44,
        hatchX: -12,
        hatchY: baseY - 56,
        emblemX: -2,
        emblemY: baseY - 24,
        emblemSize: p.emblemSize + 3,
        secondaryX: 40,
        secondaryY: baseY - 16,
      };
    }

    case 'hull_viper': {
      // Sleek low-slung predatory assault hull + swept rear aero stabilizer spoiler
      const trim = paint.trimColor || INK;
      // Tall swept rear aero spoiler wing
      tracePolygon(ctx, [
        [-30, baseY - 26],
        [-42, baseY - 52],
        [-34, baseY - 54],
        [-22, baseY - 30],
      ]);
      ctx.fillStyle = paint.secondaryColor;
      ctx.fill();
      ctx.strokeStyle = trim;
      ctx.lineWidth = 2.6;
      ctx.lineJoin = 'round';
      ctx.stroke();

      tracePolygon(ctx, [
        [-50, baseY - 54],
        [-28, baseY - 50],
        [-30, baseY - 43],
        [-48, baseY - 47],
      ]);
      ctx.fillStyle = paint.accentColor;
      ctx.fill();
      ctx.strokeStyle = trim;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Rear twin jet vents
      drawSteelPlate(ctx, -40, baseY - 22, 12, 14, '#36323a', '#1b1820', 3, 2.2, 0.16, trim);
      ctx.fillStyle = '#5ee8ff';
      ctx.fillRect(-39, baseY - 18, 5, 6);

      // Low aggressive wedge carapace
      ctx.save();
      tracePolygon(ctx, [
        [-36, baseY - 2],
        [-34, baseY - 24],
        [-14, baseY - 34],
        [20, baseY - 28],
        [46, baseY - 10],
        [40, baseY - 1],
      ]);
      const vg = ctx.createLinearGradient(-10, baseY - 34, 24, baseY);
      vg.addColorStop(0, shadeColor(paint.primaryColor, 0.28));
      vg.addColorStop(0.55, paint.primaryColor);
      vg.addColorStop(1, paint.secondaryColor);
      ctx.fillStyle = vg;
      ctx.fill();
      ctx.clip();
      drawWearOverlay(ctx, -38, baseY - 34, 86, 34, paint.wearLevel, seed);
      drawPaintPatternOverlay(ctx, paint, -38, baseY - 34, 86, 34, seed);
      // Swept forward fang racing stripe
      tracePolygon(ctx, [
        [-24, baseY - 22],
        [38, baseY - 12],
        [36, baseY - 6],
        [-28, baseY - 15],
      ]);
      ctx.fillStyle = paint.accentColor;
      ctx.fill();
      ctx.restore();

      tracePolygon(ctx, [
        [-36, baseY - 2],
        [-34, baseY - 24],
        [-14, baseY - 34],
        [20, baseY - 28],
        [46, baseY - 10],
        [40, baseY - 1],
      ]);
      ctx.strokeStyle = trim;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Forward recessed amber/cyan predator eye vent
      tracePolygon(ctx, [
        [20, baseY - 22],
        [35, baseY - 16],
        [32, baseY - 12],
        [19, baseY - 17],
      ]);
      ctx.fillStyle = '#fff5b8';
      ctx.fill();
      ctx.strokeStyle = trim;
      ctx.lineWidth = 1.6;
      ctx.stroke();

      drawRivetRow(ctx, -26, baseY - 6, 30, baseY - 6, 5, 1.7, paint.decalTint || '#c2b9ab');

      return {
        turretX: 6,
        turretY: baseY - 25,
        hatchX: -12,
        hatchY: baseY - 32,
        emblemX: 0,
        emblemY: baseY - 16,
        emblemSize: p.emblemSize + 1,
        secondaryX: 35,
        secondaryY: baseY - 10,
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
  weaponHeat = 0,
  timeSec = 0,
): void {
  const def = getPrimaryById(weaponId);
  const clampedAngle =
    weaponId === 'primary_mortar'
      ? Math.max(-1.25, Math.min(0.45, localAimAngle))
      : Math.max(-1.05, Math.min(0.6, localAimAngle));
  const heat = Math.max(0, Math.min(1, weaponHeat));
  const trim = paint.trimColor || INK;
  // Blend heat glow tint over barrels as weaponHeat climbs
  const drawHeatTint = (x: number, y: number, w: number, h: number) => {
    if (heat <= 0.18) return;
    ctx.save();
    ctx.globalAlpha = Math.min(0.72, (heat - 0.18) * 0.88);
    ctx.fillStyle = heat > 0.72 ? '#ff3c1f' : '#ff8a24';
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  };

  ctx.save();
  ctx.translate(tx, ty);
  ctx.rotate(clampedAngle);
  // Keep turret breech anchored on pivot; only barrels recoil backward!

  switch (weaponId) {
    case 'primary_howitzer': {
      // Sleek elongated direct-fire assault cannon with dual-baffle muzzle brake & reinforcing ribs
      drawSteelPlate(ctx, -12, -10, 24, 20, paint.secondaryColor, '#2b251f', 4, 2.8, 0.24, trim);
      ctx.save();
      ctx.translate(-recoil, 0);
      drawSteelPlate(ctx, 10, -7, 38, 14, '#7a766e', '#3d3a35', 2, 2.6, 0.36, trim);
      drawHeatTint(14, -6, 30, 12);
      // Mid reinforcing collar rib
      drawSteelPlate(ctx, 20, -9, 7, 18, '#55514b', '#26231f', 2, 2.2, 0.3, trim);
      // Dual-baffle slotted muzzle brake
      drawSteelPlate(ctx, 44, -10, 13, 20, '#5a564f', '#282521', 2, 2.6, 0.36, trim);
      ctx.fillStyle = '#181410';
      ctx.fillRect(46.5, -7, 3, 14);
      ctx.fillRect(51.5, -7, 3, 14);
      drawRivet(ctx, 15, 0, 1.7, '#e3ba5a');
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 58, 0, 0.85 + muzzleFlash * 0.55, '#ffb338');
      }
      ctx.restore();
      break;
    }
    case 'primary_twin_mg': {
      const topFiring = Math.floor(timeSec * 22) % 2 === 0;
      const topKick = muzzleFlash > 0.05 && topFiring ? recoil : recoil * 0.35;
      const botKick = muzzleFlash > 0.05 && !topFiring ? recoil : recoil * 0.35;
      // Anchored ammo drum box
      drawSteelPlate(ctx, -10, -9, 20, 18, '#5b564e', '#302c27', 4, 2.5, 0.25, trim);
      drawHazardStripes(ctx, -6, 2, 12, 5, 3, paint.accentColor, '#1f1914');
      // Upper barrel (alternating recoil + flash)
      ctx.save();
      ctx.translate(-topKick, 0);
      drawSteelPlate(ctx, 8, -7.5, 38, 6.5, '#7e7d78', '#41403c', 2, 2.2, 0.32, trim);
      drawHeatTint(16, -6.8, 28, 5.2);
      if (muzzleFlash > 0.05 && topFiring) {
        drawMuzzleFlash(ctx, 47, -4, 0.62 + muzzleFlash * 0.42, '#ffd447');
      }
      ctx.restore();
      // Lower barrel
      ctx.save();
      ctx.translate(-botKick, 0);
      drawSteelPlate(ctx, 8, 1, 38, 6.5, '#72716d', '#383733', 2, 2.2, 0.28, trim);
      drawHeatTint(16, 1.8, 28, 5.2);
      if (muzzleFlash > 0.05 && !topFiring) {
        drawMuzzleFlash(ctx, 47, 4, 0.6 + muzzleFlash * 0.4, '#ffae30');
      }
      ctx.restore();
      // Anchored perforated barrel shroud
      drawSteelPlate(ctx, 12, -9, 14, 18, '#4a4741', '#272420', 2, 2.2, 0.2, trim);
      break;
    }
    case 'primary_railgun': {
      // Anchored capacitor breech
      drawSteelPlate(ctx, -12, -11, 24, 22, '#3d4c59', '#212b33', 4, 2.8, 0.28, trim);
      // Charge aura pulse around coil chamber
      const pulse = 0.55 + Math.sin(timeSec * 12) * 0.35;
      ctx.save();
      ctx.strokeStyle = withAlpha('#6be7ff', 0.35 + pulse * 0.4);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(30, 0, 12 + pulse * 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      // Recoiling dual long rail prongs
      ctx.save();
      ctx.translate(-recoil, 0);
      drawSteelPlate(ctx, 10, -8.5, 48, 6, '#90a3b0', '#485661', 2, 2.4, 0.4, trim);
      drawSteelPlate(ctx, 10, 2.5, 48, 6, '#90a3b0', '#485661', 2, 2.4, 0.32, trim);
      ctx.fillStyle = heat > 0.6 ? '#ff9f4d' : '#5ee8ff';
      ctx.fillRect(10, -2.5, 42, 5);
      ctx.strokeStyle = trim;
      ctx.lineWidth = 1;
      ctx.strokeRect(10, -2.5, 42, 5);
      for (const rx of [18, 28, 38, 48]) {
        ctx.fillStyle = '#25313b';
        ctx.fillRect(rx, -9, 3, 18);
      }
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 60, 0, 0.9 + muzzleFlash * 0.6, '#58eaff');
      }
      ctx.restore();
      break;
    }
    case 'primary_mortar': {
      // Stubby ultra-wide siege mortar tube with twin hydraulic recoil cylinders & flared bell muzzle
      drawSteelPlate(ctx, -11, -14, 22, 28, paint.secondaryColor, '#26201a', 5, 2.8, 0.22, trim);
      ctx.save();
      ctx.translate(-recoil, 0);
      // Twin side recoil pistons
      drawSteelPlate(ctx, 4, -17, 16, 5.5, '#9d9589', '#4c463f', 2, 2, 0.3, trim);
      drawSteelPlate(ctx, 4, 11.5, 16, 5.5, '#9d9589', '#4c463f', 2, 2, 0.3, trim);
      // Short massive barrel
      drawSteelPlate(ctx, 6, -14, 24, 28, '#696054', '#342e28', 4, 3, 0.3, trim);
      drawHeatTint(8, -12, 20, 24);
      drawHazardStripes(ctx, 12, -13, 11, 26, 4, '#ff6d24', '#1c1712');
      // Flared wide bell muzzle ring
      tracePolygon(ctx, [
        [27, -14],
        [36, -19],
        [38, -19],
        [38, 19],
        [36, 19],
        [27, 14],
      ]);
      ctx.fillStyle = '#48413a';
      ctx.fill();
      ctx.strokeStyle = trim;
      ctx.lineWidth = 2.8;
      ctx.stroke();
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 40, 0, 1.05 + muzzleFlash * 0.55, '#ff5e2b');
      }
      ctx.restore();
      break;
    }
    case 'primary_plasma': {
      // Anchored rounded energy core housing
      drawSteelPlate(ctx, -10, -11, 24, 22, '#3c5264', '#1f2e3b', 8, 2.8, 0.3, trim);
      const pulse = 0.5 + Math.sin(timeSec * 16) * 0.5;
      ctx.save();
      ctx.strokeStyle = withAlpha('#5cf5ff', 0.3 + pulse * 0.45);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(4, 0, 8.5 + pulse * 2.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      ctx.save();
      ctx.translate(-recoil, 0);
      drawSteelPlate(ctx, 12, -9, 26, 18, '#668196', '#334654', 5, 2.6, 0.34, trim);
      ctx.beginPath();
      ctx.arc(4, 0, 6.2, 0, Math.PI * 2);
      ctx.fillStyle = heat > 0.7 ? '#ff8b4a' : '#6df7ff';
      ctx.fill();
      ctx.strokeStyle = trim;
      ctx.lineWidth = 2;
      ctx.stroke();
      drawSteelPlate(ctx, 34, -12, 9, 24, '#304352', '#1a252e', 3, 2.6, 0.35, trim);
      ctx.fillStyle = '#8efaff';
      ctx.fillRect(36, -6, 5, 12);
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 46, 0, 0.78 + muzzleFlash * 0.45, '#53f3ff');
      }
      ctx.restore();
      break;
    }
    case 'primary_shotgun': {
      // Heavy wide-bore double-barrel flak shotgun with perforated heat shroud vents
      drawSteelPlate(ctx, -12, -12, 24, 24, paint.secondaryColor, '#27221d', 5, 2.8, 0.24, trim);
      drawHazardStripes(ctx, -8, 4, 14, 5, 3, '#ff9824', '#1a1511');
      ctx.save();
      ctx.translate(-recoil * 1.15, 0);
      // Thick twin parallel flak barrels
      drawSteelPlate(ctx, 8, -10.5, 34, 9.5, '#868077', '#3f3b36', 2, 2.6, 0.36, trim);
      drawSteelPlate(ctx, 8, 1, 34, 9.5, '#767068', '#36322d', 2, 2.6, 0.28, trim);
      drawHeatTint(12, -9.5, 26, 7.5);
      drawHeatTint(12, 2, 26, 7.5);
      // Perforated cooling shroud slots
      ctx.fillStyle = '#181411';
      for (const vx of [15, 22, 29]) {
        ctx.fillRect(vx, -7.2, 4, 3);
        ctx.fillRect(vx, 4.2, 4, 3);
      }
      // Flared wide twin muzzle choke collar
      drawSteelPlate(ctx, 37, -13, 10, 26, '#504b45', '#23201c', 2, 2.8, 0.3, trim);
      ctx.fillStyle = '#14100d';
      ctx.fillRect(43, -9.5, 3, 7);
      ctx.fillRect(43, 2.5, 3, 7);
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 49, 0, 1.18 + muzzleFlash * 0.65, '#ffaa30');
      }
      ctx.restore();
      break;
    }
    case 'primary_missile': {
      // Quad-cell honeycomb homing missile launcher pod with glowing red warhead tips
      drawSteelPlate(ctx, -12, -13, 20, 26, paint.secondaryColor, '#26211c', 4, 2.8, 0.24, trim);
      ctx.save();
      ctx.translate(-recoil * 0.7, 0);
      // Armored boxy launcher pod
      drawSteelPlate(ctx, 4, -17, 36, 34, '#6d7069', '#343732', 5, 3, 0.32, trim);
      drawHazardStripes(ctx, 10, -15, 22, 5, 4, paint.accentColor, '#1c1712');
      // 2x2 honeycomb missile cell recesses + protruding warhead cones
      for (const cy of [-7.5, 7.5]) {
        for (const cx of [14, 28]) {
          ctx.beginPath();
          ctx.arc(cx, cy, 5.4, 0, Math.PI * 2);
          ctx.fillStyle = '#171412';
          ctx.fill();
          ctx.strokeStyle = trim;
          ctx.lineWidth = 1.6;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(cx + 1.2, cy, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = muzzleFlash > 0.2 && cx === 28 ? '#ffe56b' : '#ff5733';
          ctx.fill();
          ctx.strokeStyle = INK;
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      }
      // Upper radar rangefinder dome
      drawSteelPlate(ctx, 8, -22, 16, 6, '#3e5363', '#1e2b35', 3, 2, 0.3, trim);
      ctx.fillStyle = '#63f7ff';
      ctx.fillRect(19, -20.5, 3.5, 3);
      if (muzzleFlash > 0.05) {
        drawMuzzleFlash(ctx, 42, -7.5, 0.75 + muzzleFlash * 0.5, '#ff8e30');
        drawMuzzleFlash(ctx, 42, 7.5, 0.65 + muzzleFlash * 0.45, '#ffd452');
      }
      ctx.restore();
      break;
    }
  }

  // Pivot gun mount cap
  ctx.beginPath();
  ctx.arc(0, 0, 7.5, 0, Math.PI * 2);
  ctx.fillStyle = paint.accentColor;
  ctx.fill();
  ctx.strokeStyle = trim;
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
      // Compact electromagnetic winch housing (real flying claw & tether cable drawn from live hook projectile!)
      drawSteelPlate(ctx, -10, -8, 22, 16, '#395c70', '#1f3542', 4, 2.4, 0.3);
      ctx.fillStyle = active ? '#73eeff' : '#4fa6bd';
      ctx.fillRect(4, -3, 6, 6);
      // Stowed claw tip when idle
      if (!active) {
        ctx.save();
        ctx.translate(16, 0);
        tracePolygon(ctx, [
          [-4, -6],
          [8, -11],
          [14, -5],
          [6, -1.5],
          [6, 1.5],
          [14, 5],
          [8, 11],
          [-4, 6],
        ]);
        ctx.fillStyle = '#85a2b2';
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.2;
        ctx.lineJoin = 'round';
        ctx.stroke();
        ctx.restore();
      } else {
        // Muzzle discharge halo while tether is deployed
        ctx.strokeStyle = withAlpha('#73eeff', 0.65 + Math.sin(t * 28) * 0.25);
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(13, 0, 7 + Math.sin(t * 24) * 2, -1.2, 1.2);
        ctx.stroke();
      }
      break;
    }

    case 'secondary_emp': {
      // Electromagnetic pulse resonant coil tower with crackling plasma rings
      const pulse = active ? 0.9 + Math.sin(t * 36) * 0.25 : 0.45 + Math.sin(t * 8) * 0.2;
      drawSteelPlate(ctx, -10, -9, 18, 18, '#364d61', '#1b2936', 4, 2.5, 0.28);
      // Central resonant core mast
      drawSteelPlate(ctx, 5, -5.5, 24, 11, '#587894', '#273a4a', 3, 2.4, 0.34);
      // Three copper/cyan toroidal tesla induction rings
      for (const rx of [12, 19, 26]) {
        traceRoundRect(ctx, rx - 2.2, -11.5, 4.4, 23, 2.2);
        ctx.fillStyle = active ? '#88faff' : '#58dff7';
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.8;
        ctx.stroke();
      }
      // Emitter orb tip
      ctx.beginPath();
      ctx.arc(32, 0, active ? 7.5 : 5, 0, Math.PI * 2);
      ctx.fillStyle = active ? '#ffffff' : '#6beeff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();

      if (active) {
        ctx.strokeStyle = withAlpha('#6beeff', pulse);
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(32, 0, 14 + Math.sin(t * 28) * 4, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(32, 0, 22 + Math.cos(t * 24) * 5, -0.9, 0.9);
        ctx.stroke();
      }
      break;
    }

    case 'secondary_turret': {
      // Folded deployable sentry turret mounting rack with glowing ammo pack
      const deployAngle = active ? -0.35 : 0.08;
      ctx.rotate(deployAngle);
      // Steel mounting bracket
      drawSteelPlate(ctx, -10, -8, 20, 16, '#5c6157', '#2f322c', 3, 2.4, 0.25);
      // Folded mini sentry pod
      drawSteelPlate(ctx, 6, -9, 22, 18, '#7a8a91', '#38454a', 4, 2.4, 0.3);
      ctx.fillStyle = active ? '#7ef5a8' : '#5ee8ff';
      ctx.fillRect(10, -4, 6, 8);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(10, -4, 6, 8);
      // Folded twin barrels & compact folded tripod legs
      drawSteelPlate(ctx, 25, -5.5, 11, 4.5, '#adb6ba', '#4c5457', 1.5, 1.8, 0.35);
      drawSteelPlate(ctx, 25, 1, 11, 4.5, '#adb6ba', '#4c5457', 1.5, 1.8, 0.35);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(12, 8);
      ctx.lineTo(4, 15);
      ctx.moveTo(22, 8);
      ctx.lineTo(28, 15);
      ctx.stroke();
      if (active) {
        ctx.strokeStyle = '#7bf5a8';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(17, 0, 16, -0.7, 0.7);
        ctx.stroke();
      }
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
  parryFlash = 0,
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

  // Perfect Parry dazzling golden-white flare ring
  if (parryFlash > 0.05) {
    ctx.strokeStyle = withAlpha('#fff28c', Math.min(1, parryFlash * 1.1));
    ctx.lineWidth = 6 + parryFlash * 6;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx + (1 - parryFlash) * 26, ry + (1 - parryFlash) * 22, 0, 0, Math.PI * 2);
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

function drawArchetypeForeground(
  ctx: CanvasRenderingContext2D,
  archetype: EnemyArchetype,
  timeSec: number,
  sniperLockProgress = 0,
): void {
  if (archetype === 'shield_bruiser') {
    // Anchored heavy bolted front riot shield slab rendered cleanly in foreground covering fender & wheels
    drawSteelPlate(ctx, 26, -40, 14, 10, '#44464a', '#242629', 2, 2.2, 0.2);
    drawSteelPlate(ctx, 37, -64, 15, 58, '#7d8186', '#35383c', 4, 3, 0.38);
    drawHazardStripes(ctx, 39, -52, 11, 34, 4, '#ff7d2e', '#1e1915');
    drawRivet(ctx, 44.5, -58, 1.8, '#e3ba5a');
    drawRivet(ctx, 44.5, -12, 1.8, '#e3ba5a');
  } else if (archetype === 'sniper_mech') {
    // Elongated sniper barrel shroud + optical red laser rangefinder scope
    drawSteelPlate(ctx, 18, -56, 36, 7, '#4f545c', '#25282e', 2, 2.2, 0.34);
    drawSteelPlate(ctx, 48, -58, 8, 11, '#31343a', '#17181c', 1.5, 2, 0.28);
    // Optical top scope lens glowing crimson
    drawSteelPlate(ctx, 6, -66, 20, 9, '#393e45', '#1d2024', 3, 2, 0.28);
    const lockGlow = sniperLockProgress > 0.05 ? 0.75 + Math.sin(timeSec * 30) * 0.25 : 0.45;
    ctx.beginPath();
    ctx.arc(27, -61.5, sniperLockProgress > 0.6 ? 4.4 : 3.2, 0, Math.PI * 2);
    ctx.fillStyle = withAlpha('#ff3824', lockGlow);
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  } else if (archetype === 'cryo_bomber') {
    // Pressurized icy blue-white cryo crystal tank strapped to rear dorsal deck
    drawSteelPlate(ctx, -38, -68, 22, 34, '#cfeefa', '#5ea6c4', 8, 2.6, 0.42);
    ctx.fillStyle = '#5ee8ff';
    ctx.fillRect(-33, -62, 12, 22);
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.fillRect(-31, -60, 4, 18);
    // Steel containment straps
    ctx.fillStyle = '#334857';
    ctx.fillRect(-39, -56, 24, 4);
    ctx.fillRect(-39, -42, 24, 4);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.strokeRect(-39, -56, 24, 4);
    ctx.strokeRect(-39, -42, 24, 4);
    // Frost vent plume
    const frostPuff = 0.45 + Math.sin(timeSec * 14) * 0.25;
    ctx.fillStyle = withAlpha('#c4f8ff', frostPuff);
    ctx.beginPath();
    ctx.arc(-27, -73 - Math.sin(timeSec * 8) * 3, 5.5, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawArchetypeBadge(
  ctx: CanvasRenderingContext2D,
  archetype: EnemyArchetype,
  paint: PaintScheme,
): void {
  if (archetype === 'saw_roller') {
    drawHazardStripes(ctx, 22, -24, 18, 8, 3, '#ff6830', '#1d1612');
  } else if (archetype === 'plasma_drone') {
    ctx.save();
    ctx.strokeStyle = '#6cf6ff';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, -40, 42, -Math.PI * 0.78, -Math.PI * 0.22);
    ctx.stroke();
    ctx.restore();
  } else if (archetype === 'sniper_mech') {
    ctx.save();
    ctx.strokeStyle = '#ff4430';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, -42, 46, -Math.PI * 0.65, -Math.PI * 0.35);
    ctx.stroke();
    ctx.restore();
  } else if (archetype === 'cryo_bomber') {
    ctx.save();
    ctx.strokeStyle = '#8ef6ff';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(-24, -52, 16, Math.PI * 0.7, Math.PI * 1.6);
    ctx.stroke();
    ctx.restore();
  }
  void paint;
}

function drawUpgradeEvolution(
  ctx: CanvasRenderingContext2D,
  state: VehicleDrawState,
  chassisTopY: number,
  mounts: {
    turretX: number;
    turretY: number;
    secondaryX: number;
    secondaryY: number;
    emblemX: number;
    emblemY: number;
    hatchX: number;
    hatchY: number;
  },
  localAim: number,
): void {
  const hullLv = getSlotUpgradeLevel(state.blueprint, 'hull');
  const chassisLv = getSlotUpgradeLevel(state.blueprint, 'chassis');
  const primaryLv = getSlotUpgradeLevel(state.blueprint, 'primary');
  const secondaryLv = getSlotUpgradeLevel(state.blueprint, 'secondary');
  if (hullLv < 3 && chassisLv < 3 && primaryLv < 3 && secondaryLv < 3) return;

  const pulse = 0.72 + Math.sin(state.timeSec * 10) * 0.28;

  // Chassis evolution: gold reinforced guard rails (Lv.3+) & cyan hover pulse (Lv.6)
  if (chassisLv >= 3) {
    ctx.save();
    drawSteelPlate(ctx, -34, chassisTopY + 1, 68, 7, '#f2a43b', '#8d5314', 3, 2, 0.35);
    drawRivetRow(ctx, -26, chassisTopY + 4.5, 26, chassisTopY + 4.5, 4, 1.5);
    if (chassisLv >= 6) {
      ctx.strokeStyle = withAlpha('#58e0f7', 0.55 + pulse * 0.35);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(0, -4, 42, 7, 0, Math.PI * 0.08, Math.PI * 0.92);
      ctx.stroke();
      ctx.fillStyle = withAlpha('#9df8ff', 0.7 * pulse);
      for (const px of [-24, 0, 24]) {
        ctx.beginPath();
        ctx.arc(px, chassisTopY + 10 + Math.sin(state.timeSec * 14 + px) * 2, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // Hull evolution: amber shoulder trim (Lv.3+) & pulsing cyan energy core (Lv.6)
  if (hullLv >= 3) {
    ctx.save();
    // Upper shoulder gold trim plate
    drawSteelPlate(ctx, -26, chassisTopY - 38, 42, 6, '#f6b849', '#945b17', 2, 1.8, 0.4);
    ctx.fillStyle = '#ffe59c';
    ctx.fillRect(-20, chassisTopY - 37, 16, 2);
    if (hullLv >= 6) {
      // Compact energy core placed away from emblem flank
      const coreX = mounts.emblemX > 0 ? -24 : 24;
      const coreY = chassisTopY - 22;
      ctx.beginPath();
      ctx.arc(coreX, coreY, 6.8 + pulse * 1.4, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha('#5ee8ff', 0.25 * pulse);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(coreX, coreY, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = '#ffd452';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(coreX, coreY, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#5ee8ff';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(coreX - 1, coreY - 1, 1.2, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
    }
    ctx.restore();
  }

  // Primary evolution: gold breech collar (Lv.3+) & cyan muzzle charge ring (Lv.6)
  if (primaryLv >= 3) {
    ctx.save();
    ctx.translate(mounts.turretX, mounts.turretY);
    ctx.rotate(localAim);
    traceRoundRect(ctx, 2, -6.5, 10, 13, 2);
    ctx.fillStyle = '#f2a43b';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.fillStyle = '#ffe7a3';
    ctx.fillRect(4, -4.5, 2.5, 9);
    if (primaryLv >= 6) {
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.ellipse(24, 0, 3.2, 8 + pulse * 1.6, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = withAlpha('#5ee8ff', 0.78 + pulse * 0.22);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.ellipse(24, 0, 3.2, 8 + pulse * 1.6, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Secondary evolution: amber guard claw (Lv.3+) & cyan blade edge glint (Lv.6)
  if (secondaryLv >= 3) {
    ctx.save();
    ctx.translate(mounts.secondaryX, mounts.secondaryY);
    tracePolygon(ctx, [
      [-4, -8],
      [9, -6],
      [13, 0],
      [9, 6],
      [-4, 8],
    ]);
    ctx.fillStyle = '#f2a43b';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    if (secondaryLv >= 6) {
      const tipX = 24 + pulse * 3;
      ctx.beginPath();
      ctx.moveTo(14, -7);
      ctx.lineTo(tipX, 0);
      ctx.lineTo(14, 7);
      ctx.lineTo(18, 0);
      ctx.closePath();
      ctx.fillStyle = '#5ee8ff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
    ctx.restore();
  }
}

function renderVehicleRig(
  ctx: CanvasRenderingContext2D,
  state: VehicleDrawState,
  paint: PaintScheme,
  pilot: PilotDef,
  seed: number,
  hpRatio: number,
): void {
  // 1) Dynamic Chassis / Wheels / Treads / Legs / Jets (wheelAngle * facing aligns world rolling!)
  const chassisTopY = drawChassis(
    ctx,
    state.blueprint.chassisId,
    paint,
    (state.wheelAngle ?? 0) * state.facing,
    state.legPhase ?? 0,
    state.timeSec,
    state.grounded ?? true,
    state.groundDist ?? 0,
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

  // 4) Enemy archetype background tag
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
  // O(1) angle normalization
  localAim = Math.atan2(Math.sin(localAim), Math.cos(localAim));

  drawPrimaryWeapon(
    ctx,
    state.blueprint.primaryId,
    mounts.turretX,
    mounts.turretY,
    localAim,
    state.recoilOffset ?? 0,
    state.muzzleFlash ?? 0,
    paint,
    state.weaponHeat ?? 0,
    state.timeSec,
  );

  // 7) Secondary close-combat weapon
  drawSecondaryWeapon(
    ctx,
    state.blueprint.secondaryId,
    mounts.secondaryX,
    mounts.secondaryY,
    state,
  );

  // 8) Foreground enemy attachments (shield_bruiser riot shield, sniper scope, cryo canister!)
  if (state.archetype) {
    drawArchetypeForeground(ctx, state.archetype, state.timeSec, state.sniperLockProgress ?? 0);
  }

  // 8.5) Upgrade milestone visual evolution (Lv.3+ gold trim, Lv.6 cyan awakened core/rings)
  drawUpgradeEvolution(ctx, state, chassisTopY, mounts, localAim);

  // 9) Progressive HP damage cracks & burning flames
  if (hpRatio < 0.72) {
    drawDamageCracks(ctx, -10, chassisTopY - 22, 16, 1 - hpRatio, seed, true);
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
}

export function drawVehicle(ctx: CanvasRenderingContext2D, state: VehicleDrawState): void {
  const paint = getPaintById(state.blueprint.paintId);
  const pilot = getPilotById(state.blueprint.pilotId);
  const scale = state.scale ?? 1;
  const hpRatio = Math.max(0, Math.min(1, state.hpRatio ?? 1));
  const seed = state.blueprint.id.length * 13 + state.blueprint.name.length * 7;
  const squash = Math.max(0, Math.min(1, state.landingSquash ?? 0));

  ctx.save();
  ctx.translate(state.cx, state.bottomY);
  ctx.scale(scale, scale);

  // Giant power aura behind hull (warm pulsing golden comic outline)
  if (state.giant) {
    const gPulse = 0.86 + Math.sin(state.timeSec * 14) * 0.14;
    ctx.save();
    const gGrad = ctx.createRadialGradient(0, -44, 14, 0, -44, 78 * gPulse);
    gGrad.addColorStop(0, 'rgba(255, 224, 96, 0.36)');
    gGrad.addColorStop(0.65, 'rgba(255, 166, 36, 0.22)');
    gGrad.addColorStop(1, 'rgba(255, 166, 36, 0)');
    ctx.fillStyle = gGrad;
    ctx.beginPath();
    ctx.ellipse(0, -44, 76 * gPulse, 62 * gPulse, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = INK;
    ctx.lineWidth = 6.2;
    ctx.beginPath();
    ctx.ellipse(0, -44, 64 * gPulse, 52 * gPulse, 0, Math.PI * 0.96, Math.PI * 2.04);
    ctx.stroke();
    ctx.strokeStyle = '#ffd845';
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.restore();
  }

  // Jackpot rotating rainbow superstar energy halo rings behind vehicle
  if (state.jackpot) {
    const rainbow = ['#ff4eb8', '#ffe047', '#58f7ff', '#7dff86', '#ff8c38', '#c870ff'];
    ctx.save();
    ctx.translate(0, -44);
    for (let ring = 0; ring < 2; ring++) {
      ctx.save();
      ctx.rotate(state.timeSec * (ring === 0 ? 2.4 : -3.1));
      const rx = ring === 0 ? 74 : 58;
      const ry = ring === 0 ? 60 : 48;
      const segs = rainbow.length;
      for (let i = 0; i < segs; i++) {
        const a0 = (i / segs) * Math.PI * 2;
        const a1 = a0 + (Math.PI * 2) / segs - 0.14;
        ctx.strokeStyle = rainbow[i]!;
        ctx.lineWidth = ring === 0 ? 4.4 : 2.8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, a0, a1);
        ctx.stroke();
      }
      ctx.restore();
    }
    ctx.restore();
  }

  // Overcharge golden aura behind vehicle (never upside-down!)
  if (state.overcharge) {
    ctx.save();
    ctx.globalAlpha = 0.28 + Math.sin(state.timeSec * 16) * 0.1;
    ctx.fillStyle = '#ffbf3b';
    ctx.beginPath();
    ctx.ellipse(0, -40, 62, 46, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Overdrive pilot energy aura behind vehicle
  if (state.overdriving) {
    const odColor = state.overdriveColor || '#ffae38';
    const odPulse = 0.75 + Math.sin(state.timeSec * 22) * 0.25;
    ctx.save();
    const grad = ctx.createRadialGradient(0, -42, 12, 0, -42, 74 * odPulse);
    grad.addColorStop(0, withAlpha('#ffffff', 0.42));
    grad.addColorStop(0.5, withAlpha(odColor, 0.36));
    grad.addColorStop(1, withAlpha(odColor, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, -42, 74 * odPulse, 0, Math.PI * 2);
    ctx.fill();

    // Jagged rising overdrive energy flames
    ctx.strokeStyle = withAlpha(odColor, 0.85);
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = -Math.PI + (i / 5) * Math.PI;
      const fx = Math.cos(a) * 52;
      const fy = -26 + Math.sin(a) * 32;
      const lift = 18 + Math.sin(state.timeSec * 26 + i * 1.9) * 10;
      ctx.moveTo(fx, fy);
      ctx.lineTo(fx * 1.08, fy - lift);
    }
    ctx.stroke();

    // Ground energy ring
    ctx.strokeStyle = withAlpha(odColor, 0.78);
    ctx.lineWidth = 3.5;
    ctx.beginPath();
    ctx.ellipse(0, 0, 58 + Math.sin(state.timeSec * 16) * 4, 11, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Elite enemy halo behind vehicle (armored / berserk / volatile)
  if (state.eliteKind) {
    ctx.save();
    if (state.eliteKind === 'armored') {
      ctx.strokeStyle = withAlpha('#ffbe38', 0.82);
      ctx.lineWidth = 3.6;
      ctx.setLineDash([12, 6]);
      ctx.lineDashOffset = -state.timeSec * 36;
      ctx.beginPath();
      ctx.ellipse(0, -42, 58, 44, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    } else if (state.eliteKind === 'berserk') {
      const pulse = 0.7 + Math.sin(state.timeSec * 24) * 0.25;
      ctx.strokeStyle = withAlpha('#ff2e2e', pulse);
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.ellipse(0, -42, 58, 46, 0, 0, Math.PI * 2);
      ctx.stroke();
      // Rising scarlet rage spikes
      ctx.fillStyle = withAlpha('#ff3824', 0.78);
      for (let i = -2; i <= 2; i++) {
        const sx = i * 18;
        const sh = 14 + Math.sin(state.timeSec * 22 + i * 1.7) * 6;
        tracePolygon(ctx, [
          [sx - 6, -12],
          [sx, -12 - sh],
          [sx + 6, -12],
        ]);
        ctx.fill();
      }
    } else if (state.eliteKind === 'volatile') {
      const blink = 0.45 + Math.sin(state.timeSec * 20) * 0.45;
      ctx.strokeStyle = withAlpha('#ff7824', blink);
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.ellipse(0, -42, 54 + blink * 6, 40 + blink * 5, 0, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 4; i++) {
        const a = state.timeSec * 3.5 + (i * Math.PI) / 2;
        ctx.fillStyle = blink > 0.65 ? '#fff59c' : '#ff5e1c';
        ctx.beginPath();
        ctx.arc(Math.cos(a) * 52, -42 + Math.sin(a) * 34, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  // Subtle cyan ground energy halo when any combat slot hits awakened Lv.6
  const hasAwakenedSlot =
    getSlotUpgradeLevel(state.blueprint, 'hull') >= 6 ||
    getSlotUpgradeLevel(state.blueprint, 'chassis') >= 6 ||
    getSlotUpgradeLevel(state.blueprint, 'primary') >= 6 ||
    getSlotUpgradeLevel(state.blueprint, 'secondary') >= 6;
  if (hasAwakenedSlot) {
    ctx.save();
    const haloPulse = 0.24 + Math.sin(state.timeSec * 6) * 0.08;
    ctx.strokeStyle = withAlpha('#5ee8ff', haloPulse);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.ellipse(0, 0, 52, 10, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Independent save/restore isolates body tiltAngle & landingSquash so HUD/stars/shield stay upright!
  ctx.save();
  if (squash > 0.01) {
    ctx.scale(1 + squash * 0.14, 1 - squash * 0.16);
  }
  const tilt = state.tiltAngle ?? 0;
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

  renderVehicleRig(ctx, state, paint, pilot, seed, hpRatio);

  // Contour-hugging pure white hit flash using offscreen silhouette mask (browser-safe, skips gracefully in Node)
  if ((state.hitFlash ?? 0) > 0.08) {
    const scratch = getHitFlashScratch();
    if (scratch) {
      const sctx = scratch.getContext('2d');
      if (sctx) {
        sctx.clearRect(0, 0, scratch.width, scratch.height);
        sctx.save();
        sctx.translate(92, 132);
        // Preserve state.facing so aimAngle, wheelAngle & emblem counter-flip match the real rig!
        renderVehicleRig(sctx, { ...state, hitFlash: 0, highlightSlot: null }, paint, pilot, seed, hpRatio);
        sctx.globalCompositeOperation = 'source-in';
        sctx.fillStyle = '#fffef2';
        sctx.fillRect(-92, -132, scratch.width, scratch.height);
        sctx.restore();
        ctx.save();
        ctx.globalAlpha = Math.min(0.86, (state.hitFlash ?? 0) * 0.9);
        ctx.drawImage(scratch, -92, -132);
        ctx.restore();
      }
    } else {
      ctx.save();
      ctx.globalAlpha = Math.min(0.65, (state.hitFlash ?? 0) * 0.75);
      ctx.fillStyle = '#fffef2';
      traceRoundRect(ctx, -40, -58, 84, 52, 12);
      ctx.fill();
      ctx.restore();
    }
  }

  ctx.restore(); // unmirror
  ctx.restore(); // untilt/unsquash

  // Rapid-fire chevron badge indicator (always upright above vehicle)
  if (state.rapidFire) {
    const ry = -96 + Math.sin(state.timeSec * 12) * 3;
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

  // Dizzy stun stars when flipped or stunned (always upright!)
  if (state.flipped || state.stunned) {
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const a = state.timeSec * 6 + (i * Math.PI * 2) / 3;
      const sx = Math.cos(a) * 26;
      const sy = -94 + Math.sin(a) * 6;
      ctx.fillStyle = '#ffe052';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(sx, sy, 4.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  // Gleaming golden zigzag spring coils flashing underneath chassis
  if (state.springBoots) {
    const bounce = Math.sin(state.timeSec * 18) * 2.5;
    ctx.save();
    for (const sx of [-24, 24]) {
      const topY = -20 + bounce * 0.4;
      const botY = 4;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 6.2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(sx - 8, topY);
      ctx.lineTo(sx + 8, topY + (botY - topY) * 0.25);
      ctx.lineTo(sx - 8, topY + (botY - topY) * 0.5);
      ctx.lineTo(sx + 8, topY + (botY - topY) * 0.75);
      ctx.lineTo(sx - 8, botY - 2);
      ctx.stroke();

      ctx.strokeStyle = Math.sin(state.timeSec * 24) > 0 ? '#fff59c' : '#ffca28';
      ctx.lineWidth = 3;
      ctx.stroke();

      traceRoundRect(ctx, sx - 11, botY - 3, 22, 5.5, 2.5);
      ctx.fillStyle = '#ffe142';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Playful tiny violet sparkle pips orbiting near shrunk mini-hull
  if (state.shrunk) {
    ctx.save();
    for (let i = 0; i < 4; i++) {
      const a = state.timeSec * 5.2 + (i * Math.PI) / 2;
      const sx = Math.cos(a) * 48;
      const sy = -36 + Math.sin(a * 1.4) * 26;
      const r = 4.4 + (i % 2) * 1.6;
      tracePolygon(ctx, [
        [sx, sy - r],
        [sx + r * 0.3, sy - r * 0.3],
        [sx + r, sy],
        [sx + r * 0.3, sy + r * 0.3],
        [sx, sy + r],
        [sx - r * 0.3, sy + r * 0.3],
        [sx - r, sy],
        [sx - r * 0.3, sy - r * 0.3],
      ]);
      ctx.fillStyle = i % 2 === 0 ? '#e3b8ff' : '#ff70f5';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Sparkling foreground star glints for jackpot superstar state
  if (state.jackpot) {
    ctx.save();
    for (let i = 0; i < 5; i++) {
      const a = state.timeSec * 4.2 + (i * Math.PI * 2) / 5;
      const sx = Math.cos(a) * 62;
      const sy = -46 + Math.sin(a) * 48;
      const r = 5.5 + Math.sin(state.timeSec * 16 + i * 2) * 2;
      tracePolygon(ctx, [
        [sx, sy - r],
        [sx + r * 0.28, sy - r * 0.28],
        [sx + r, sy],
        [sx + r * 0.28, sy + r * 0.28],
        [sx, sy + r],
        [sx - r * 0.28, sy + r * 0.28],
        [sx - r, sy],
        [sx - r * 0.28, sy - r * 0.28],
      ]);
      ctx.fillStyle = i % 2 === 0 ? '#fffbe0' : '#6be7ff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.restore();
  }

  // Iridescent rainbow soap-bubble shield dome for partyBubble
  if (state.partyBubble) {
    ctx.save();
    const wobbleX = 1 + Math.sin(state.timeSec * 9) * 0.025;
    const wobbleY = 1 + Math.cos(state.timeSec * 8) * 0.025;
    ctx.translate(0, -42);
    ctx.scale(wobbleX, wobbleY);

    const bGrad = ctx.createRadialGradient(-22, -22, 8, 0, 0, 74);
    bGrad.addColorStop(0, 'rgba(255, 255, 255, 0.34)');
    bGrad.addColorStop(0.58, 'rgba(110, 240, 255, 0.14)');
    bGrad.addColorStop(0.84, 'rgba(255, 110, 232, 0.28)');
    bGrad.addColorStop(1, 'rgba(255, 230, 120, 0.48)');
    ctx.fillStyle = bGrad;
    ctx.beginPath();
    ctx.ellipse(0, 0, 72, 60, 0, 0, Math.PI * 2);
    ctx.fill();

    // Iridescent outer rim cycle
    const rimGrad = ctx.createLinearGradient(-72, -60, 72, 60);
    const shift = (Math.sin(state.timeSec * 3.2) + 1) * 0.5;
    rimGrad.addColorStop(0, shift > 0.5 ? '#58f7ff' : '#ff6be8');
    rimGrad.addColorStop(0.5, '#ffe57a');
    rimGrad.addColorStop(1, shift > 0.5 ? '#ff6be8' : '#58f7ff');
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = 3.2;
    ctx.stroke();

    // Glossy specular curved highlight arcs
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.ellipse(0, 0, 62, 50, 0, Math.PI * 1.08, Math.PI * 1.48);
    ctx.stroke();
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.ellipse(0, 0, 56, 44, 0, Math.PI * 0.18, Math.PI * 0.32);
    ctx.stroke();
    ctx.restore();
  }

  // Energy shield hexagonal dome (always upright & centered!)
  if (state.shielding || (state.shieldParryFlash ?? 0) > 0.05) {
    drawShieldDome(
      ctx,
      0,
      -42,
      68,
      56,
      state.timeSec,
      state.shieldTimerMs,
      state.shieldParryFlash ?? 0,
    );
  }

  // Chilled / frost-slow translucent ice crystal encasement
  if (state.chilled) {
    ctx.save();
    const frostPulse = 0.72 + Math.sin(state.timeSec * 10) * 0.15;
    ctx.fillStyle = withAlpha('#8ef2ff', 0.24 * frostPulse);
    ctx.strokeStyle = withAlpha('#c4fbff', 0.85);
    ctx.lineWidth = 2.2;
    tracePolygon(ctx, [
      [-46, -6],
      [-40, -34],
      [-24, -46],
      [-14, -22],
      [-18, -2],
    ]);
    ctx.fill();
    ctx.stroke();
    tracePolygon(ctx, [
      [16, -2],
      [22, -32],
      [34, -48],
      [44, -22],
      [46, -4],
    ]);
    ctx.fill();
    ctx.stroke();
    // Frost shard glint line
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-34, -28);
    ctx.lineTo(-26, -38);
    ctx.moveTo(28, -26);
    ctx.lineTo(34, -38);
    ctx.stroke();
    ctx.restore();
  }

  // Upright compact elite crest diamond badge above shoulder (no long text)
  if (state.eliteKind) {
    const badgeColor =
      state.eliteKind === 'armored'
        ? '#ffbe38'
        : state.eliteKind === 'berserk'
          ? '#ff3824'
          : '#ff7d24';
    ctx.save();
    ctx.translate(0, -104 + Math.sin(state.timeSec * 8) * 2.5);
    tracePolygon(ctx, [
      [0, -8],
      [8, 0],
      [0, 8],
      [-8, 0],
    ]);
    ctx.fillStyle = badgeColor;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff9d6';
    ctx.beginPath();
    ctx.arc(0, 0, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

export function drawEntityVehicle(
  ctx: CanvasRenderingContext2D,
  entity: EntitySnapshot,
  timeSec: number,
  groundDist = 0,
  victory = false,
): void {
  if (!entity.alive) return;
  const cx = entity.x;
  const bottomY = entity.y + entity.height;
  const pilot = getPilotById(entity.blueprint.pilotId);
  drawVehicle(ctx, {
    blueprint: entity.blueprint,
    cx,
    bottomY,
    scale: entity.sizeScale ?? 1,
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
    weaponHeat: entity.weaponHeat ?? 0,
    landingSquash: entity.landingSquash ?? 0,
    shieldParryFlash: entity.shieldParryFlash ?? 0,
    shielding: entity.flags.shielding,
    shieldTimerMs: entity.flags.shieldTimerMs,
    flipped: entity.flags.flipped,
    stunned: entity.flags.stunnedTimerMs > 0,
    burning: entity.flags.burningTimerMs > 0,
    overcharge: entity.flags.overchargeTimerMs > 0,
    rapidFire: entity.flags.rapidFireTimerMs > 0,
    overdriving: Boolean(entity.flags.overdriving || (entity.overdriveActiveMs ?? 0) > 0),
    overdriveColor: pilot.overdriveColor,
    chilled: Boolean(entity.flags.chilled || (entity.cryoSlowTimerMs ?? 0) > 0),
    eliteKind: entity.eliteKind,
    sniperLockProgress: entity.sniperLockProgress ?? 0,
    sniperTargetX: entity.sniperTargetX,
    sniperTargetY: entity.sniperTargetY,
    dashing: entity.flags.dashing,
    grounded: entity.flags.grounded,
    groundDist,
    victory,
    partyBubble: (entity.flags.partyBubbleTimerMs ?? 0) > 0,
    giant: (entity.flags.giantTimerMs ?? 0) > 0,
    shrunk: (entity.flags.shrunkTimerMs ?? 0) > 0,
    springBoots: (entity.flags.springBootsTimerMs ?? 0) > 0,
    jackpot: (entity.flags.jackpotTimerMs ?? 0) > 0,
    vx: entity.vx,
    vy: entity.vy,
    timeSec,
    archetype: entity.archetype,
    isEnemy: entity.team === 'enemy',
  });
}

/**
 * Draws the sniper mech's world-space crimson laser lock sightline & pulsing target reticle.
 */
export function drawSniperLockLine(
  ctx: CanvasRenderingContext2D,
  entity: EntitySnapshot,
  timeSec: number,
): void {
  if (!entity.alive || entity.archetype !== 'sniper_mech') return;
  const prog = entity.sniperLockProgress ?? 0;
  if (prog <= 0.02) return;
  const tx = entity.sniperTargetX;
  const ty = entity.sniperTargetY;
  if (tx === undefined || ty === undefined) return;

  const ox = entity.x + entity.facing * 26;
  const oy = entity.y + entity.height - 61;
  const critical = prog > 0.72;
  const blink = critical ? (Math.sin(timeSec * 48) > -0.2 ? 1 : 0.35) : 0.65 + prog * 0.35;

  ctx.save();
  // Soft outer crimson beam glow
  ctx.strokeStyle = withAlpha('#ff3824', (0.28 + prog * 0.35) * blink);
  ctx.lineWidth = critical ? 6 : 3.6;
  ctx.beginPath();
  ctx.moveTo(ox, oy);
  ctx.lineTo(tx, ty);
  ctx.stroke();

  // Sharp core laser sightline
  ctx.strokeStyle = critical ? '#fff0b8' : '#ff4d36';
  ctx.lineWidth = critical ? 2.2 : 1.6;
  if (!critical) {
    ctx.setLineDash([12, 6]);
    ctx.lineDashOffset = -timeSec * 90;
  }
  ctx.beginPath();
  ctx.moveTo(ox, oy);
  ctx.lineTo(tx, ty);
  ctx.stroke();
  ctx.setLineDash([]);

  // Target lock crosshair ring shrinking toward center
  const rr = Math.max(7, 26 - prog * 18);
  ctx.strokeStyle = critical ? '#fff08a' : '#ff3b24';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(tx, ty, rr, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#ff3824';
  ctx.beginPath();
  ctx.arc(tx, ty, 3.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Draws a deployed automatic sentry turret with tripod base, rotating barrel, life ring & HP bar.
 */
export function drawDeployableTurret(
  ctx: CanvasRenderingContext2D,
  turret: DeployableSnapshot,
  timeSec: number,
): void {
  if (!turret.alive) return;
  const cx = turret.x;
  const bottomY = turret.y + turret.height;
  const headY = bottomY - 26;
  const isPlayerTeam = turret.team === 'player' || turret.team === 'p2';
  const accent = isPlayerTeam ? (turret.team === 'p2' ? '#56d8f5' : '#63f7b8') : '#ff7d2e';
  const bodyColor = isPlayerTeam ? '#5b7685' : '#734239';
  const bodyDark = isPlayerTeam ? '#2d3d47' : '#3d201a';
  const tier = Math.max(1, turret.levelTier || 1);

  ctx.save();
  // Ground shadow
  ctx.fillStyle = 'rgba(10, 8, 6, 0.36)';
  ctx.beginPath();
  ctx.ellipse(cx, bottomY + 1, 20, 4.5, 0, 0, Math.PI * 2);
  ctx.fill();

  // Life duration ring underneath tripod base
  const lifeRatio = Math.max(0, Math.min(1, turret.lifeRatio));
  ctx.strokeStyle = withAlpha(INK, 0.55);
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.ellipse(cx, bottomY - 1, 22, 6, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = lifeRatio > 0.25 ? accent : '#ff4b36';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.ellipse(cx, bottomY - 1, 22, 6, 0, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * lifeRatio);
  ctx.stroke();

  // Heavy bolted tripod legs
  ctx.lineCap = 'round';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(cx, headY + 6);
  ctx.lineTo(cx - 17, bottomY - 1);
  ctx.moveTo(cx, headY + 6);
  ctx.lineTo(cx + 17, bottomY - 1);
  ctx.moveTo(cx, headY + 6);
  ctx.lineTo(cx, bottomY - 2);
  ctx.stroke();
  ctx.strokeStyle = '#6c7275';
  ctx.lineWidth = 3.2;
  ctx.stroke();

  // Swiveling turret hub pedestal
  drawSteelPlate(ctx, cx - 10, headY - 2, 20, 14, '#4e5459', '#25282b', 4, 2.2, 0.26);

  // Rotating turret weapon head
  ctx.save();
  ctx.translate(cx, headY - 2);
  ctx.rotate(turret.aimAngle);
  // Rear ammunition box
  drawSteelPlate(ctx, -16, -9, 14, 18, bodyDark, '#1a1614', 3, 2, 0.16);
  // Gun barrel(s): dual heavy barrels at tier >= 2!
  if (tier >= 2) {
    drawSteelPlate(ctx, 4, -8, 22, 6, '#adb6ba', '#4c5457', 1.5, 2, 0.34);
    drawSteelPlate(ctx, 4, 2, 22, 6, '#adb6ba', '#4c5457', 1.5, 2, 0.3);
  } else {
    drawSteelPlate(ctx, 4, -4, 22, 8, '#adb6ba', '#4c5457', 1.5, 2, 0.34);
  }
  // Armored head housing
  drawSteelPlate(ctx, -9, -11, 20, 22, bodyColor, bodyDark, 6, 2.4, 0.34);
  // Glowing optic sensor dot
  ctx.beginPath();
  ctx.arc(6, -5, 3, 0, Math.PI * 2);
  ctx.fillStyle = tier >= 3 ? '#ffe052' : accent;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.2;
  ctx.stroke();
  if (turret.muzzleFlash > 0.05) {
    drawMuzzleFlash(ctx, 27, 0, 0.45 + turret.muzzleFlash * 0.35, accent);
  }
  ctx.restore();

  // Compact overhead HP bar
  const barW = 34;
  const hpRatio = turret.maxHp > 0 ? Math.max(0, Math.min(1, turret.hp / turret.maxHp)) : 0;
  const bx = cx - barW * 0.5;
  const by = headY - 24;
  traceRoundRect(ctx, bx, by, barW, 5, 2);
  ctx.fillStyle = '#181310';
  ctx.fill();
  if (hpRatio > 0) {
    traceRoundRect(ctx, bx + 1, by + 1, (barW - 2) * hpRatio, 3, 1.2);
    ctx.fillStyle = hpRatio > 0.35 ? accent : '#ff4b36';
    ctx.fill();
  }
  traceRoundRect(ctx, bx, by, barW, 5, 2);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.4;
  ctx.stroke();

  void timeSec;
  ctx.restore();
}

/**
 * Unified deployable renderer supporting sentry turrets, banana oil traps, and cute party mini-drones.
 */
export function drawDeployable(
  ctx: CanvasRenderingContext2D,
  dep: DeployableSnapshot,
  timeSec: number,
): void {
  if (!dep.alive) return;
  if (dep.kind === 'turret') {
    drawDeployableTurret(ctx, dep, timeSec);
    return;
  }

  if (dep.kind === 'banana_trap') {
    const cx = dep.x;
    const deckY = dep.y + dep.height;
    ctx.save();
    if (dep.lifeRatio < 0.2 && Math.sin(timeSec * 20) > 0) {
      ctx.globalAlpha = 0.45;
    }

    // Dark glossy oil puddle on deck with subtle rainbow hazard sheen
    ctx.beginPath();
    ctx.ellipse(cx, deckY - 2, 24, 6.5, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#241c24';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    const sheen = ctx.createLinearGradient(cx - 18, deckY - 6, cx + 18, deckY + 2);
    sheen.addColorStop(0, 'rgba(130, 88, 255, 0.55)');
    sheen.addColorStop(0.5, 'rgba(82, 232, 255, 0.42)');
    sheen.addColorStop(1, 'rgba(255, 110, 210, 0.45)');
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.ellipse(cx - 4, deckY - 3.5, 13, 2.8, -0.1, 0, Math.PI * 2);
    ctx.fill();

    // Bright yellow cartoon banana peel flared playfully on top
    const wobble = Math.sin(timeSec * 4.5 + cx * 0.05) * 0.06;
    ctx.translate(cx, deckY - 4);
    ctx.rotate(wobble);

    // Back center peel flap
    tracePolygon(ctx, [
      [-4, -2],
      [-2, -16],
      [4, -16],
      [6, -2],
    ]);
    ctx.fillStyle = '#f2c21a';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Left curled yellow petal
    ctx.beginPath();
    ctx.moveTo(-2, -12);
    ctx.quadraticCurveTo(-16, -9, -18, 2);
    ctx.quadraticCurveTo(-10, 4, -2, -3);
    ctx.closePath();
    ctx.fillStyle = '#ffe53b';
    ctx.fill();
    ctx.stroke();

    // Right curled yellow petal
    ctx.beginPath();
    ctx.moveTo(2, -12);
    ctx.quadraticCurveTo(16, -9, 18, 2);
    ctx.quadraticCurveTo(10, 4, 2, -3);
    ctx.closePath();
    ctx.fillStyle = '#ffe53b';
    ctx.fill();
    ctx.stroke();

    // Stem tip cap
    traceRoundRect(ctx, -3, -20, 6, 5.5, 1.5);
    ctx.fillStyle = '#5c3818';
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }

  // 'party_drone': cute hovering dome mini-drone with spinning top twin rotor & optic eye
  const cx = dep.x;
  const hoverBob = Math.sin(timeSec * 7.5 + cx * 0.04) * 4;
  const cy = dep.y + dep.height * 0.5 + hoverBob;
  const isPlayerTeam = dep.team === 'player' || dep.team === 'p2';
  const accent = isPlayerTeam ? (dep.team === 'p2' ? '#56d8f5' : '#63f7b8') : '#ff7d2e';
  const domeColor = isPlayerTeam ? (dep.team === 'p2' ? '#3d98d1' : '#3ec78e') : '#cf5d42';
  const lifeRatio = Math.max(0, Math.min(1, dep.lifeRatio));

  ctx.save();
  // Compact circular life arc around drone
  ctx.strokeStyle = withAlpha(INK, 0.45);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(cx, cy, 24, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = lifeRatio > 0.25 ? accent : '#ff4b36';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(cx, cy, 24, -Math.PI * 0.5, -Math.PI * 0.5 + Math.PI * 2 * lifeRatio);
  ctx.stroke();

  // Soft downward hover thruster plume
  const plumeH = 10 + Math.sin(timeSec * 28) * 3.5;
  const pGrad = ctx.createLinearGradient(cx, cy + 10, cx, cy + 10 + plumeH);
  pGrad.addColorStop(0, '#ffffff');
  pGrad.addColorStop(0.45, withAlpha(accent, 0.85));
  pGrad.addColorStop(1, withAlpha(accent, 0));
  tracePolygon(ctx, [
    [cx - 6, cy + 10],
    [cx + 6, cy + 10],
    [cx, cy + 12 + plumeH],
  ]);
  ctx.fillStyle = pGrad;
  ctx.fill();

  // Spinning top twin rotor mast & oscillating blades
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(cx, cy - 11);
  ctx.lineTo(cx, cy - 20);
  ctx.stroke();
  const span = 12 + Math.abs(Math.sin(timeSec * 42)) * 12;
  ctx.fillStyle = 'rgba(235, 250, 255, 0.5)';
  ctx.beginPath();
  ctx.ellipse(cx, cy - 20, span + 3, 2.8, 0, 0, Math.PI * 2);
  ctx.fill();
  traceRoundRect(ctx, cx - span, cy - 22, span * 2, 4, 2);
  ctx.fillStyle = '#e8f5ff';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.6;
  ctx.stroke();

  // Tiny swivel blaster barrel angled toward target
  ctx.save();
  ctx.translate(cx, cy + 5);
  ctx.rotate(dep.aimAngle);
  drawSteelPlate(ctx, 4, -2.5, 16, 5, '#cfd8dc', '#546e7a', 1.5, 1.6, 0.35);
  if (dep.muzzleFlash > 0.05) {
    drawMuzzleFlash(ctx, 21, 0, 0.38 + dep.muzzleFlash * 0.25, accent);
  }
  ctx.restore();

  // Cute round dome body
  ctx.beginPath();
  ctx.arc(cx, cy + 1, 14, Math.PI, 0, false);
  ctx.lineTo(cx + 14, cy + 9);
  ctx.quadraticCurveTo(cx, cy + 13, cx - 14, cy + 9);
  ctx.closePath();
  ctx.fillStyle = domeColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  // Friendly glowing optic eye visor
  traceRoundRect(ctx, cx - 9, cy - 3, 18, 7.5, 3.5);
  ctx.fillStyle = '#182028';
  ctx.fill();
  const eyeX = cx + Math.cos(dep.aimAngle) * 3.5;
  const eyeY = cy + 0.8 + Math.sin(dep.aimAngle) * 1.4;
  ctx.beginPath();
  ctx.arc(eyeX, eyeY, 2.8, 0, Math.PI * 2);
  ctx.fillStyle = '#fff9c4';
  ctx.fill();

  // Top glossy dome shine
  ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
  ctx.beginPath();
  ctx.ellipse(cx - 5, cy - 7, 5, 2.4, -0.4, 0, Math.PI * 2);
  ctx.fill();

  // Compact HP bar when damaged
  if (dep.hp < dep.maxHp && dep.maxHp > 0) {
    const barW = 28;
    const hpRatio = Math.max(0, Math.min(1, dep.hp / dep.maxHp));
    traceRoundRect(ctx, cx - barW * 0.5, cy - 30, barW, 4.5, 2);
    ctx.fillStyle = '#181310';
    ctx.fill();
    traceRoundRect(ctx, cx - barW * 0.5 + 1, cy - 29, (barW - 2) * hpRatio, 2.5, 1);
    ctx.fillStyle = hpRatio > 0.35 ? accent : '#ff4b36';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.2;
    traceRoundRect(ctx, cx - barW * 0.5, cy - 30, barW, 4.5, 2);
    ctx.stroke();
  }
  ctx.restore();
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

function getBossLaserSpec(boss: BossSnapshot): {
  originX: number;
  originY: number;
  angle: number;
  length: number;
} {
  const originX = boss.x + boss.facing * (boss.width * 0.3);
  const originY = boss.y + boss.height * 0.38;
  const startAngle = boss.facing === -1 ? Math.PI + 0.55 : -0.55;
  const endAngle = boss.facing === -1 ? Math.PI - 0.35 : 0.35;
  const angle =
    boss.laserAngle !== undefined
      ? boss.laserAngle
      : startAngle + (endAngle - startAngle) * boss.attackProgress;
  const length = boss.laserLength !== undefined ? boss.laserLength : 780;
  return { originX, originY, angle, length };
}

/**
 * Foreground boss laser sweep beam (drawn AFTER combatants so beam sweeps crisply in front!).
 */
export function drawBossLaserOverlay(
  ctx: CanvasRenderingContext2D,
  boss: BossSnapshot,
  groundY: number,
  timeSec: number,
): void {
  if (!boss.alive || boss.attackState !== 'laser_sweep') return;
  const { originX, originY, angle, length } = getBossLaserSpec(boss);
  const beamColor =
    boss.id === 'dome_overlord'
      ? '#5ef2ff'
      : boss.id === 'frost_colossus'
        ? '#7ef6ff'
        : boss.id === 'omega_titan'
          ? '#e066ff'
          : '#ff7726';
  const thickness = 20 + Math.sin(timeSec * 42) * 5;

  // Clip ray visually at ground line if pointing downward into deck
  let effLen = length;
  const sinA = Math.sin(angle);
  if (sinA > 0.02) {
    const hitT = (groundY - originY) / sinA;
    if (hitT > 0 && hitT < effLen) {
      effLen = hitT;
    }
  }
  const endX = originX + Math.cos(angle) * effLen;
  const endY = originY + Math.sin(angle) * effLen;

  ctx.save();
  ctx.translate(originX, originY);
  ctx.rotate(angle);

  const grad = ctx.createLinearGradient(0, -thickness, 0, thickness);
  grad.addColorStop(0, 'rgba(255,255,255,0)');
  grad.addColorStop(0.26, beamColor);
  grad.addColorStop(0.5, '#fffde6');
  grad.addColorStop(0.74, beamColor);
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, -thickness, effLen, thickness * 2);

  // Hot white plasma core stripe
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, -thickness * 0.24, effLen, thickness * 0.48);

  // Source charging flare orb
  ctx.beginPath();
  ctx.arc(0, 0, thickness * 0.92, 0, Math.PI * 2);
  ctx.fillStyle = '#fff9d1';
  ctx.fill();
  ctx.strokeStyle = beamColor;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();

  // Scorching ground/endpoint impact sparks
  ctx.save();
  ctx.translate(endX, endY);
  ctx.fillStyle = beamColor;
  ctx.beginPath();
  ctx.arc(0, 0, 18 + Math.sin(timeSec * 36) * 5, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = '#fffdf0';
  ctx.beginPath();
  ctx.arc(0, 0, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffe97d';
  ctx.lineWidth = 2.6;
  for (let i = 0; i < 6; i++) {
    const a = timeSec * 18 + (i * Math.PI * 2) / 6;
    const len = 18 + ((i * 11) % 16);
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 6, Math.sin(a) * 6);
    ctx.lineTo(Math.cos(a) * len, Math.sin(a) * len);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawBoss(
  ctx: CanvasRenderingContext2D,
  boss: BossSnapshot,
  timeSec: number,
  groundY = 604,
): void {
  const deathProgress = Math.max(0, Math.min(1, boss.deathProgress ?? 0));
  if (!boss.alive && deathProgress <= 0) return;
  const dying = !boss.alive || deathProgress > 0;

  const cx = boss.x;
  const bottomY = boss.y + boss.height;
  const hw = boss.width * 0.5;
  const h = boss.height;
  const hpRatio = boss.maxHp > 0 ? boss.hp / boss.maxHp : 0;
  const isOverdrive = boss.phase >= 3 || hpRatio < 0.35;
  const telegraphGlow =
    !dying && (boss.attackState === 'telegraph' || boss.attackState === 'laser_sweep')
      ? 0.65 + Math.sin(timeSec * 28) * 0.35
      : 0;
  const hoverOffset =
    boss.id === 'dome_overlord' || boss.id === 'omega_titan'
      ? dying
        ? Math.sin(timeSec * 22) * 3
        : Math.sin(timeSec * 4.5) * 8
      : 0;
  const bodyMotion =
    boss.id === 'dome_overlord' || boss.id === 'omega_titan'
      ? hoverOffset
      : boss.attackState === 'charge'
        ? Math.sin(timeSec * 36) * 4
        : Math.sin(timeSec * 3.5) * 3;

  ctx.save();
  const deathShakeX = dying ? Math.sin(timeSec * 65) * (5 + deathProgress * 7) : 0;
  const deathShakeY = dying ? Math.cos(timeSec * 58) * (3 + deathProgress * 4) + deathProgress * 18 : 0;
  ctx.translate(cx + deathShakeX, bottomY + deathShakeY);

  // Ground menacing shadow
  ctx.fillStyle = 'rgba(10, 8, 6, 0.45)';
  ctx.beginPath();
  ctx.ellipse(0, 2 - deathShakeY, hw * 1.05, 14, 0, 0, Math.PI * 2);
  ctx.fill();

  // 5 Distinct attack telegraphs in world space!
  if (!dying && boss.attackState === 'telegraph' && boss.pendingAttack) {
    const pulse = 0.55 + Math.sin(timeSec * 26) * 0.4;
    ctx.save();
    switch (boss.pendingAttack) {
      case 'charge': {
        // Bold crimson ground arrow runway across charge path
        const dir = boss.facing;
        const len = 360;
        ctx.fillStyle = withAlpha('#ff3b24', 0.22 + pulse * 0.16);
        ctx.fillRect(dir === 1 ? hw * 0.4 : -hw * 0.4 - len, -22, len, 22);
        ctx.strokeStyle = withAlpha('#ffdf5e', 0.85 * pulse);
        ctx.lineWidth = 4;
        for (let i = 0; i < 4; i++) {
          const ax = dir * (hw * 0.55 + i * 74 + ((timeSec * 160) % 74));
          ctx.beginPath();
          ctx.moveTo(ax - dir * 16, -19);
          ctx.lineTo(ax + dir * 12, -11);
          ctx.lineTo(ax - dir * 16, -3);
          ctx.stroke();
        }
        break;
      }
      case 'laser_sweep': {
        // Thin crimson targeting sightline + glowing charging core orb
        const spec = getBossLaserSpec(boss);
        const startAngle = boss.facing === -1 ? Math.PI + 0.55 : -0.55;
        const ox = spec.originX - cx;
        const oy = spec.originY - bottomY;
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(startAngle);
        ctx.strokeStyle = withAlpha('#ff3824', 0.65 + pulse * 0.35);
        ctx.lineWidth = 3;
        ctx.setLineDash([12, 8]);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(spec.length, 0);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(0, 0, 12 + pulse * 10, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(boss.accentColor, 0.85);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(0, 0, 6 + pulse * 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        break;
      }
      case 'slam': {
        // Expanding crimson danger impact zone on ground
        ctx.fillStyle = withAlpha('#ff3b24', 0.25 + pulse * 0.2);
        ctx.beginPath();
        ctx.ellipse(0, 0, hw * 1.65, 20, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = withAlpha('#ffdf5e', 0.9 * pulse);
        ctx.lineWidth = 4;
        ctx.setLineDash([10, 8]);
        ctx.stroke();
        ctx.setLineDash([]);
        break;
      }
      case 'barrage': {
        // Pulsing red lock flash on boss cannon muzzle
        const mx = boss.facing * hw * 0.42;
        const my = -h * 0.66 + bodyMotion;
        ctx.strokeStyle = withAlpha('#ff3824', pulse);
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.arc(mx, my, 20 + pulse * 10, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = '#ffdf5e';
        ctx.beginPath();
        ctx.arc(mx, my, 7 + pulse * 4, 0, Math.PI * 2);
        ctx.fill();
        break;
      }
      case 'summon': {
        // Vertical orbital drop beacon pillars on spawn coordinates
        for (const offset of [140, 230]) {
          const sx = boss.facing * offset;
          const beam = ctx.createLinearGradient(sx, 0, sx, -420);
          beam.addColorStop(0, withAlpha(boss.accentColor, 0.48 * pulse));
          beam.addColorStop(1, withAlpha(boss.accentColor, 0));
          ctx.fillStyle = beam;
          ctx.fillRect(sx - 28, -420, 56, 420);
          ctx.strokeStyle = withAlpha('#fff2a6', 0.75 * pulse);
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(sx, 0, 28, 8, 0, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }
    }
    ctx.restore();
  } else if (!dying && boss.attackState === 'slam') {
    const pulse = 0.5 + 0.5 * Math.sin(timeSec * 28);
    ctx.save();
    ctx.strokeStyle = withAlpha('#ffae38', 0.65 * pulse);
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.ellipse(0, Math.max(0, groundY - bottomY), hw * (1.0 + boss.attackProgress * 0.9), 18, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.scale(boss.facing, 1);

  if (dying) {
    ctx.rotate(-0.08 * deathProgress);
  }

  const bob = bodyMotion;
  const wheelSpin = dying ? 0 : timeSec * (boss.attackState === 'charge' ? 8 : 2.5);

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
  } else if (boss.id === 'frost_colossus') {
    // Frost Colossus: twin giant counter-rotating helical ice drills + crystalline frosted carapace
    // Heavy frosted treads
    drawTreadUnit(ctx, -hw * 0.88, -38, hw * 1.76, 38, wheelSpin * 0.85, {
      id: 'paint_arctic_camo',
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
      decalTint: '#eefaff',
      wearLevel: 0.45,
    });

    // Main glacial armored fortress body
    drawSteelPlate(ctx, -hw * 0.8, -h + 22 + bob, hw * 1.6, h - 56, boss.primaryColor, boss.secondaryColor, 16, 4, 0.32);

    // Jagged translucent crystalline ice dorsal armor plates
    for (const [ix, ih] of [
      [-hw * 0.62, 42],
      [-hw * 0.25, 56],
      [hw * 0.12, 48],
    ] as const) {
      tracePolygon(ctx, [
        [ix - 18, -h + 28 + bob],
        [ix - 4, -h + 28 - ih + bob],
        [ix + 20, -h + 28 + bob],
      ]);
      ctx.fillStyle = '#9ef4ff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.stroke();
      // White specular facet highlight
      tracePolygon(ctx, [
        [ix - 12, -h + 26 + bob],
        [ix - 4, -h + 32 - ih + bob],
        [ix + 4, -h + 26 + bob],
      ]);
      ctx.fillStyle = 'rgba(255,255,255,0.68)';
      ctx.fill();
    }

    // Glowing cryo heart window in torso
    const cryoGlow = 0.72 + Math.sin(timeSec * (isOverdrive ? 20 : 8)) * 0.25;
    traceRoundRect(ctx, -hw * 0.3, -h * 0.62 + bob, hw * 0.6, h * 0.34, 12);
    ctx.fillStyle = '#0e2230';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.4;
    ctx.stroke();
    const cg = ctx.createRadialGradient(0, -h * 0.45 + bob, 4, 0, -h * 0.45 + bob, hw * 0.34);
    cg.addColorStop(0, '#ffffff');
    cg.addColorStop(0.42, '#7ef6ff');
    cg.addColorStop(1, withAlpha('#1a7fa6', cryoGlow));
    traceRoundRect(ctx, -hw * 0.24, -h * 0.58 + bob, hw * 0.48, h * 0.26, 8);
    ctx.fillStyle = cg;
    ctx.fill();

    // Giant twin helical ice drill arms (upper & lower, rotating fast during charge!)
    const drillSpin = dying ? 0 : (timeSec * (boss.attackState === 'charge' ? 28 : 10)) % 1;
    const drawIceDrill = (dy: number, scale: number, dirSign: number) => {
      ctx.save();
      ctx.translate(hw * 0.46, dy + bob);
      ctx.scale(scale, scale);
      drawSteelPlate(ctx, -18, -20, 32, 40, '#3a5d73', '#1c303d', 6, 3, 0.32);
      tracePolygon(ctx, [
        [10, -24],
        [84, 0],
        [10, 24],
      ]);
      const dg = ctx.createLinearGradient(10, -24, 10, 24);
      dg.addColorStop(0, '#f0fdff');
      dg.addColorStop(0.45, '#72e3f7');
      dg.addColorStop(1, '#266882');
      ctx.fillStyle = dg;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3.2;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      for (let i = 0; i < 4; i++) {
        const k = (i + (dirSign > 0 ? drillSpin : 1 - drillSpin)) / 4;
        const gx = 12 + k * 66;
        const hh = (1 - k) * 22;
        ctx.beginPath();
        ctx.moveTo(gx - 5, -hh);
        ctx.lineTo(gx + 5, hh);
        ctx.stroke();
      }
      ctx.restore();
    };
    drawIceDrill(-h * 0.68, 0.85, -1);
    drawIceDrill(-h * 0.36, 1.05, 1);

    // Visor crown head
    drawSteelPlate(ctx, -34, -h + 4 + bob, 72, 26, '#5f91ad', '#2c4a5e', 8, 3.2, 0.34);
    ctx.fillStyle = isOverdrive ? '#ff5436' : '#9af9ff';
    ctx.fillRect(4, -h + 13 + bob, 26, 7);
    drawRivetRow(ctx, -hw * 0.72, -48 + bob, hw * 0.32, -48 + bob, 5, 2.6, '#d9f6ff');
  } else if (boss.id === 'omega_titan') {
    // Omega Titan: heavy levitating orbital dreadnought battleship with twin wing thrusters & orbital cannons
    const hover = hoverOffset;

    // Swept rear & side armored thruster wings
    for (const side of [-1, 1] as const) {
      const wx = side * hw * 0.82;
      tracePolygon(ctx, [
        [side * hw * 0.4, -h * 0.54 + hover],
        [wx + side * 26, -h * 0.78 + hover],
        [wx + side * 12, -h * 0.34 + hover],
        [side * hw * 0.42, -h * 0.24 + hover],
      ]);
      ctx.fillStyle = shadeColor(boss.primaryColor, side > 0 ? 0.12 : -0.08);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3.8;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Violet-cyan plasma thruster plume underneath each wing
      const plumeH = 34 + Math.sin(timeSec * 28 + side) * 10;
      const pg = ctx.createLinearGradient(wx, -h * 0.34 + hover, wx, -h * 0.34 + hover + plumeH);
      pg.addColorStop(0, '#ffffff');
      pg.addColorStop(0.32, '#63f7ff');
      pg.addColorStop(0.7, '#e066ff');
      pg.addColorStop(1, 'rgba(224,102,255,0)');
      tracePolygon(ctx, [
        [wx - 18, -h * 0.34 + hover],
        [wx + 18, -h * 0.34 + hover],
        [wx, -h * 0.34 + hover + plumeH],
      ]);
      ctx.fillStyle = pg;
      ctx.fill();

      // Wingtip neon energy trim strip
      ctx.fillStyle = isOverdrive ? '#ff4d94' : '#63f7ff';
      ctx.fillRect(wx - 12, -h * 0.46 + hover, 24, 6);
    }

    // Central dreadnought thruster belly cone
    const midPlume = 28 + Math.sin(timeSec * 32) * 8;
    const mpg = ctx.createLinearGradient(0, -34 + hover, 0, -34 + hover + midPlume);
    mpg.addColorStop(0, '#ffffff');
    mpg.addColorStop(0.5, '#e066ff');
    mpg.addColorStop(1, 'rgba(224,102,255,0)');
    tracePolygon(ctx, [
      [-28, -34 + hover],
      [28, -34 + hover],
      [0, -34 + hover + midPlume],
    ]);
    ctx.fillStyle = mpg;
    ctx.fill();

    // Main hexagonal battleship hull
    drawSteelPlate(ctx, -hw * 0.78, -h * 0.72 + hover, hw * 1.56, h * 0.48, boss.primaryColor, boss.secondaryColor, 18, 4.2, 0.34);

    // Upper orbital command bridge citadel with glowing energy pylons
    drawSteelPlate(ctx, -hw * 0.46, -h * 0.94 + hover, hw * 0.92, h * 0.3, shadeColor(boss.primaryColor, 0.16), boss.secondaryColor, 12, 3.6, 0.38);
    // Glowing neon cyber circuit trim lines across hull
    ctx.strokeStyle = '#63f7ff';
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-hw * 0.7, -h * 0.56 + hover);
    ctx.lineTo(-hw * 0.3, -h * 0.56 + hover);
    ctx.lineTo(-hw * 0.18, -h * 0.36 + hover);
    ctx.moveTo(hw * 0.7, -h * 0.56 + hover);
    ctx.lineTo(hw * 0.3, -h * 0.56 + hover);
    ctx.stroke();

    // Twin front orbital rail cannons
    drawSteelPlate(ctx, hw * 0.32, -h * 0.56 + hover, 70, 12, '#8c80b8', '#332954', 3, 2.8, 0.38);
    drawSteelPlate(ctx, hw * 0.3, -h * 0.38 + hover, 62, 12, '#7b6ea8', '#2a2147', 3, 2.8, 0.34);
    ctx.fillStyle = '#e066ff';
    ctx.fillRect(hw * 0.46, -h * 0.52 + hover, 36, 4);
    ctx.fillRect(hw * 0.42, -h * 0.34 + hover, 32, 4);

    // Central orbital bridge eye slit
    traceRoundRect(ctx, -36, -h * 0.84 + hover, 72, 15, 7);
    ctx.fillStyle = '#120a24';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.8;
    ctx.stroke();
    ctx.fillStyle = isOverdrive ? '#ff427d' : '#63f7ff';
    ctx.beginPath();
    ctx.arc(12, -h * 0.765 + hover, 6.2 + telegraphGlow * 3.5, 0, Math.PI * 2);
    ctx.fill();

    // Floating orbital ring halo encircling core
    ctx.save();
    ctx.strokeStyle = withAlpha('#e066ff', 0.65 + Math.sin(timeSec * 12) * 0.25);
    ctx.lineWidth = 3.2;
    ctx.setLineDash([14, 10]);
    ctx.lineDashOffset = -timeSec * 52;
    ctx.beginPath();
    ctx.ellipse(0, -h * 0.48 + hover, hw * 0.98, 22, -0.06, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();

    drawRivetRow(ctx, -hw * 0.68, -h * 0.32 + hover, hw * 0.18, -h * 0.32 + hover, 6, 2.6, '#d9d2ff');
  } else {
    // dome_overlord: hovering storm fortress citadel (synced hoverOffset!)
    const hover = hoverOffset;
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

  // Phase 2/3 damage cracks & glowing seam fractures (synced with bodyMotion/hover!)
  if (dying || boss.phase >= 2 || hpRatio < 0.65) {
    drawDamageCracks(ctx, -18, -h * 0.52 + bodyMotion, dying ? 48 : 36, dying ? 1 : Math.min(1, 1 - hpRatio + 0.2), boss.phase * 17, true);
  }
  if (isOverdrive && !dying) {
    ctx.save();
    ctx.strokeStyle = withAlpha(boss.accentColor, 0.55 + Math.sin(timeSec * 24) * 0.3);
    ctx.lineWidth = 5;
    traceRoundRect(ctx, -hw * 0.88, -h + 10 + bodyMotion, hw * 1.76, h - 14, 18);
    ctx.stroke();
    ctx.restore();
  }

  // Dying chain-explosion internal flare cores across wreckage during 1.5s deathProgress!
  if (dying) {
    ctx.save();
    const coreCount = 3 + Math.floor(deathProgress * 3);
    for (let i = 0; i < coreCount; i++) {
      const flick = Math.sin(timeSec * 28 + i * 2.7);
      if (flick < -0.25) continue;
      const fx = Math.sin(i * 4.3 + Math.floor(timeSec * 8)) * hw * 0.55;
      const fy = -h * (0.28 + (i % 3) * 0.22) + bodyMotion;
      const fr = 16 + flick * 12 + deathProgress * 10;
      ctx.fillStyle = i % 2 === 0 ? '#ff6d1f' : '#fff59c';
      ctx.beginPath();
      ctx.arc(fx, fy, fr, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Telegraph flash warning ring
  if (telegraphGlow > 0.1) {
    ctx.save();
    ctx.globalAlpha = telegraphGlow * 0.5;
    ctx.strokeStyle = '#ffdf4d';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.ellipse(0, -h * 0.5 + bodyMotion, hw * 1.08, h * 0.56, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Hit flash bright overlay
  if (boss.hitFlash > 0.08) {
    ctx.save();
    ctx.globalAlpha = Math.min(0.65, boss.hitFlash * 0.72);
    ctx.fillStyle = '#fffef2';
    ctx.beginPath();
    ctx.ellipse(0, -h * 0.5 + bodyMotion, hw * 0.96, h * 0.5, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  ctx.restore(); // unmirror

  // Glowing weak point reticle (synced with dome_overlord hoverOffset!)
  if (!dying) {
    drawWeakPointReticle(
      ctx,
      boss.weakPointX - cx,
      boss.weakPointY - bottomY + hoverOffset,
      boss.weakPointExposed,
      timeSec,
    );
  }

  ctx.restore();
}

export { getHullById, getChassisById, getPrimaryById, getSecondaryById };
