import {
  DEFAULT_GROUND_Y,
  UPGRADABLE_SLOTS,
  getActiveMilestoneCount,
  getHullById,
  getPlatformSurfaceY,
  getSlotUpgradeLevel,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  type CrateSnapshot,
  type EntitySnapshot,
  type GameSnapshot,
  type HazardSnapshot,
  type JumpPadSnapshot,
  type PickupKind,
  type PickupSnapshot,
  type PlatformDef,
  type ProjectileSnapshot,
  type SecretDoorSnapshot,
  type StagePropSnapshot,
} from '@shared/index';
import {
  drawDamageCracks,
  drawHazardStripes,
  drawIndustrialIcon,
  drawRivet,
  drawRivetRow,
  drawSerratedWheel,
  drawSteelPlate,
  hash01,
  INK,
  mixColor,
  shadeColor,
  tracePolygon,
  traceRoundRect,
  withAlpha,
} from './drawUtils';

const RETRY_COOLDOWN_MS = 3000;

function readViteBaseUrl(): string {
  try {
    const env = (import.meta as unknown as { env?: { BASE_URL?: string } }).env;
    const raw = env?.BASE_URL;
    if (typeof raw === 'string' && raw.length > 0 && raw !== '/') {
      return raw.replace(/\/+$/, '');
    }
  } catch {
    // Headless Node environment without Vite import.meta.env
  }
  return '';
}

export class AssetImageCache {
  private basePath = readViteBaseUrl();
  private images = new Map<string, HTMLImageElement>();
  private inFlight = new Map<string, Promise<void>>();
  private failedAt = new Map<string, number>();

  setBasePath(basePath: string): void {
    this.basePath = basePath.replace(/\/+$/, '');
  }

  private resolveUrl(url: string): string {
    if (!url) return url;
    if (/^(https?:|data:|blob:)/.test(url)) return url;
    const base = this.basePath;
    if (!base) {
      return url;
    }
    if (url.startsWith('/')) {
      return `${base}${url}`;
    }
    if (url.startsWith('./')) {
      return `${base}/${url.slice(2)}`;
    }
    return `${base}/${url}`;
  }

  preload(urls: readonly string[]): Promise<void> {
    if (typeof Image === 'undefined') return Promise.resolve();
    const tasks = urls.map((url) => this.loadOne(url, true));
    return Promise.allSettled(tasks).then(() => undefined);
  }

  private loadOne(url: string, forceRetry = false): Promise<void> {
    if (this.images.has(url)) {
      return Promise.resolve();
    }
    const existing = this.inFlight.get(url);
    if (existing) {
      return existing;
    }
    if (!forceRetry) {
      const failTime = this.failedAt.get(url);
      if (failTime !== undefined && Date.now() - failTime < RETRY_COOLDOWN_MS) {
        return Promise.resolve();
      }
    }

    const promise = new Promise<void>((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        this.inFlight.delete(url);
        this.failedAt.delete(url);
        this.images.set(url, img);
        resolve();
      };
      img.onerror = () => {
        this.inFlight.delete(url);
        this.failedAt.set(url, Date.now());
        resolve();
      };
      img.src = this.resolveUrl(url);
    });

    this.inFlight.set(url, promise);
    return promise;
  }

  get(url: string): HTMLImageElement | null {
    if (!url) return null;
    const img = this.images.get(url);
    if (img && img.complete && img.naturalWidth > 0) {
      return img;
    }
    if (!this.inFlight.has(url) && typeof Image !== 'undefined') {
      void this.loadOne(url, false);
    }
    return null;
  }

  clear(): void {
    this.images.clear();
    this.inFlight.clear();
    this.failedAt.clear();
  }
}

export function drawProceduralBackground(
  ctx: CanvasRenderingContext2D,
  themeKey: string,
  width: number,
  height: number,
  groundY: number,
  cameraX: number,
  timeSec: number,
  skyTint?: string,
  cameraY = 0,
): void {
  const isGlacier = themeKey.includes('glacier') || themeKey.includes('frost');
  const isOrbital = themeKey.includes('orbital') || themeKey.includes('sky');
  const isFoundry = themeKey.includes('foundry') || themeKey.includes('furnace');
  const isFortress = themeKey.includes('fortress') || themeKey.includes('dock');
  const isArena =
    !isGlacier && !isOrbital && (themeKey.includes('arena') || themeKey.includes('pit'));
  const vertShift = Math.max(-28, Math.min(28, -cameraY * 0.25));

  // Atmospheric gradient sky (overscanned vertically so upward cameraY never reveals bare gap)
  const skyGrad = ctx.createLinearGradient(0, -40, 0, groundY + vertShift + 40);
  if (isGlacier) {
    skyGrad.addColorStop(0, '#0f283b');
    skyGrad.addColorStop(0.48, '#285675');
    skyGrad.addColorStop(1, '#84b8d1');
  } else if (isOrbital) {
    skyGrad.addColorStop(0, '#14112e');
    skyGrad.addColorStop(0.42, '#432863');
    skyGrad.addColorStop(0.78, '#b85b6a');
    skyGrad.addColorStop(1, '#f0a66e');
  } else if (isFoundry) {
    skyGrad.addColorStop(0, '#1e1210');
    skyGrad.addColorStop(0.55, '#4c261c');
    skyGrad.addColorStop(1, '#9e4b24');
  } else if (isFortress) {
    skyGrad.addColorStop(0, '#162432');
    skyGrad.addColorStop(0.55, '#2b4054');
    skyGrad.addColorStop(1, '#4c677d');
  } else if (isArena) {
    skyGrad.addColorStop(0, '#1b1614');
    skyGrad.addColorStop(0.5, '#332821');
    skyGrad.addColorStop(1, '#594230');
  } else {
    // Ruins dusk battlefront matching reference image
    skyGrad.addColorStop(0, '#6a7f8c');
    skyGrad.addColorStop(0.45, skyTint || '#bfa88a');
    skyGrad.addColorStop(1, '#9c7858');
  }
  ctx.fillStyle = skyGrad;
  ctx.fillRect(-40, -40, width + 80, height + 80);

  ctx.save();
  ctx.translate(0, Math.round(vertShift));

  // Far parallax smoke plumes / storm clouds (world-indexed to prevent scroll flicker!)
  const farSpan = 210;
  const farStartIdx = Math.floor((cameraX * 0.14) / farSpan) - 2;
  const farEndIdx = farStartIdx + Math.ceil(width / farSpan) + 5;
  ctx.save();
  if (isGlacier) {
    // Soft arctic aurora ribbon drifting high in sky
    const ag = ctx.createLinearGradient(0, 30, 0, 210);
    ag.addColorStop(0, 'rgba(98, 255, 224, 0)');
    ag.addColorStop(0.5, `rgba(98, 245, 232, ${(0.18 + Math.sin(timeSec * 0.9) * 0.06).toFixed(3)})`);
    ag.addColorStop(1, 'rgba(130, 180, 255, 0)');
    ctx.fillStyle = ag;
    ctx.beginPath();
    ctx.moveTo(0, 140);
    for (let x = 0; x <= width; x += 64) {
      ctx.lineTo(x, 110 + Math.sin(timeSec * 0.6 + x * 0.008) * 32);
    }
    ctx.lineTo(width, 230);
    ctx.lineTo(0, 230);
    ctx.closePath();
    ctx.fill();
  } else if (isOrbital) {
    // Curved orbital planetary ring arc & distant sun glow
    ctx.strokeStyle = 'rgba(255, 210, 152, 0.25)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.ellipse(width * 0.5, groundY + 460, width * 0.92, 520, -0.05, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(110, 242, 255, 0.28)';
    ctx.lineWidth = 2.5;
    ctx.stroke();
  }

  for (let i = farStartIdx; i <= farEndIdx; i++) {
    const x = Math.round(i * farSpan - cameraX * 0.14);
    const cloudY = 95 + hash01(i * 1.37 + 11.3) * 90;
    const cloudColor = isGlacier
      ? 'rgba(218, 244, 255, 0.26)'
      : isOrbital
        ? 'rgba(255, 196, 158, 0.22)'
        : isFoundry
          ? 'rgba(56, 26, 18, 0.55)'
          : isFortress
            ? 'rgba(20, 32, 46, 0.6)'
            : isArena
              ? 'rgba(22, 18, 16, 0.45)'
              : 'rgba(66, 56, 48, 0.42)';
    ctx.fillStyle = cloudColor;
    ctx.beginPath();
    ctx.arc(x, cloudY, 74, 0, Math.PI * 2);
    ctx.arc(x + 68, cloudY - 18, 86, 0, Math.PI * 2);
    ctx.arc(x + 136, cloudY + 6, 68, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  // Midground architecture by theme (stable world indices, zero scroll flicker!)
  const midSpan = isFortress ? 260 : isGlacier ? 220 : 180;
  const midStartIdx = Math.floor((cameraX * 0.32) / midSpan) - 2;
  const midEndIdx = midStartIdx + Math.ceil(width / midSpan) + 4;
  if (isGlacier) {
    // Jagged glacial peaks & steel polar research rigs
    for (let i = midStartIdx; i <= midEndIdx; i++) {
      const x = Math.round(i * midSpan - cameraX * 0.32);
      const peakH = 190 + (Math.abs(i * 47) % 130);
      tracePolygon(ctx, [
        [x - 20, groundY],
        [x + 62, groundY - peakH],
        [x + 118, groundY - peakH * 0.62],
        [x + 158, groundY - peakH * 0.85],
        [x + 235, groundY],
      ]);
      ctx.fillStyle = '#3c6b87';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.stroke();
      // Bright snowcap bevel facet
      tracePolygon(ctx, [
        [x + 62, groundY - peakH],
        [x + 88, groundY - peakH + 46],
        [x + 42, groundY - peakH + 62],
      ]);
      ctx.fillStyle = '#d9f4ff';
      ctx.fill();
      if (Math.abs(i) % 2 === 0) {
        // Polar steel rig tower
        drawSteelPlate(ctx, x + 98, groundY - 170, 32, 170, '#5a6d7a', '#2c3840', 3, 2.2, 0.25);
        ctx.fillStyle = '#78f2ff';
        ctx.fillRect(x + 106, groundY - 150, 16, 6);
      }
    }
  } else if (isOrbital) {
    // Silhouetted orbital shipyards, skybridge trusses & sunward beacon towers
    for (let i = midStartIdx; i <= midEndIdx; i++) {
      const x = Math.round(i * midSpan - cameraX * 0.32);
      const towerH = 180 + (Math.abs(i * 37) % 150);
      ctx.fillStyle = '#2d1e4a';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.fillRect(x + 24, groundY - towerH, 68, towerH);
      ctx.strokeRect(x + 24, groundY - towerH, 68, towerH);
      // Glowing orbital windows & beacon mast
      ctx.fillStyle = Math.abs(i) % 2 === 0 ? '#63f7ff' : '#ff4eb8';
      for (let wy = groundY - towerH + 22; wy < groundY - 36; wy += 32) {
        ctx.fillRect(x + 36, wy, 44, 6);
      }
      ctx.strokeStyle = '#ff98d6';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(x + 58, groundY - towerH);
      ctx.lineTo(x + 58, groundY - towerH - 42);
      ctx.stroke();
      ctx.fillStyle = '#fff5b8';
      ctx.beginPath();
      ctx.arc(x + 58, groundY - towerH - 42, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (isFoundry) {
    // Massive steel columns, hanging chains & molten slag glow
    for (let i = midStartIdx; i <= midEndIdx; i++) {
      const x = Math.round(i * midSpan - cameraX * 0.32);
      ctx.fillStyle = '#2d1c17';
      ctx.fillRect(x + 20, 0, 38, groundY);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.strokeRect(x + 20, 0, 38, groundY);
      const glow = 0.25 + Math.sin(timeSec * 3 + i * 1.7) * 0.08;
      ctx.fillStyle = `rgba(255, 118, 36, ${glow})`;
      ctx.fillRect(x + 76, groundY - 96, 86, 96);
      ctx.strokeStyle = '#1b1411';
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(x + 118, 0);
      ctx.lineTo(x + 118, 220 + Math.sin(timeSec * 0.9 + i * 2.1) * 6);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  } else if (isFortress) {
    // Radar towers, turbine fans & distant lightning flashes
    if (Math.sin(timeSec * 0.7) > 0.96) {
      ctx.fillStyle = 'rgba(180, 232, 255, 0.16)';
      ctx.fillRect(0, 0, width, groundY);
    }
    for (let i = midStartIdx; i <= midEndIdx; i++) {
      const x = Math.round(i * midSpan - cameraX * 0.32);
      ctx.fillStyle = '#22313f';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.fillRect(x + 28, groundY - 320, 96, 320);
      ctx.strokeRect(x + 28, groundY - 320, 96, 320);
      ctx.save();
      ctx.translate(x + 188, groundY - 190);
      ctx.rotate(timeSec * 0.55 + i * 0.4);
      ctx.strokeStyle = '#182430';
      ctx.lineWidth = 8;
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * 48, Math.sin(a) * 48);
        ctx.stroke();
      }
      ctx.restore();
      ctx.beginPath();
      ctx.arc(x + 188, groundY - 190, 52, 0, Math.PI * 2);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      ctx.stroke();
    }
  } else if (isArena) {
    // Heavy steel cage spotlights, spectator bleachers, gear walls
    ctx.save();
    for (let i = 0; i < 3; i++) {
      const lx = width * (0.2 + i * 0.3);
      const sway = Math.sin(timeSec * 1.1 + i * 2) * 70;
      const sg = ctx.createLinearGradient(lx, 0, lx + sway, groundY);
      sg.addColorStop(0, 'rgba(255, 224, 150, 0.24)');
      sg.addColorStop(1, 'rgba(255, 224, 150, 0)');
      tracePolygon(ctx, [
        [lx - 26, 0],
        [lx + 26, 0],
        [lx + sway + 170, groundY],
        [lx + sway - 170, groundY],
      ]);
      ctx.fillStyle = sg;
      ctx.fill();
    }
    ctx.restore();

    drawSerratedWheel(ctx, width * 0.22, groundY - 175, 118, 12, timeSec * 0.2, '#3d342d', '#241e1a', 3, 14);
    drawSerratedWheel(ctx, width * 0.78, groundY - 185, 132, 14, -timeSec * 0.16, '#3b322b', '#221c18', 3, 15);

    ctx.fillStyle = 'rgba(24, 19, 16, 0.58)';
    ctx.fillRect(0, groundY - 120, width, 120);
    ctx.strokeStyle = 'rgba(18, 14, 11, 0.35)';
    ctx.lineWidth = 1.5;
    for (let gx = -height; gx < width + height; gx += 42) {
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx + 160, groundY);
      ctx.stroke();
    }
  } else {
    // Ruined city industrial buildings with cracked roofs & glowing horizon
    const glowGrad = ctx.createLinearGradient(0, groundY - 160, 0, groundY);
    glowGrad.addColorStop(0, 'rgba(255, 145, 56, 0)');
    glowGrad.addColorStop(1, 'rgba(245, 132, 42, 0.28)');
    ctx.fillStyle = glowGrad;
    ctx.fillRect(0, groundY - 160, width, 160);

    for (let i = midStartIdx; i <= midEndIdx; i++) {
      const x = Math.round(i * midSpan - cameraX * 0.32);
      const bh = 180 + (Math.abs(i * 53) % 140);
      const bw = 112 + (Math.abs(i * 29) % 44);
      ctx.fillStyle = '#5a5043';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      tracePolygon(ctx, [
        [x, groundY],
        [x, groundY - bh],
        [x + bw * 0.65, groundY - bh + 10],
        [x + bw * 0.78, groundY - bh + 44],
        [x + bw, groundY - bh + 32],
        [x + bw, groundY],
      ]);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#2d2620';
      for (let wy = groundY - bh + 48; wy < groundY - 56; wy += 36) {
        for (let wx = x + 16; wx < x + bw - 28; wx += 30) {
          ctx.fillRect(wx, wy, 16, 22);
        }
      }
    }
  }
  ctx.restore();
}

export function drawAtmosphereOverlay(
  ctx: CanvasRenderingContext2D,
  themeKey: string,
  width: number,
  height: number,
  groundY: number,
  timeSec: number,
  cameraX = 0,
): void {
  const isGlacier = themeKey.includes('glacier') || themeKey.includes('frost');
  const isOrbital = themeKey.includes('orbital') || themeKey.includes('sky');
  const isFoundry = themeKey.includes('foundry') || themeKey.includes('furnace');
  const isFortress = themeKey.includes('fortress') || themeKey.includes('dock');
  const isArena =
    themeKey.includes('arena') ||
    themeKey.includes('pit') ||
    themeKey.includes('dock') ||
    themeKey.includes('furnace') ||
    themeKey.includes('frost') ||
    themeKey.includes('sky');

  ctx.save();
  if (isArena) {
    // Sweeping industrial arena spotlights
    for (let i = 0; i < 2; i++) {
      const lx = width * (i === 0 ? 0.16 : 0.84);
      const sway = Math.sin(timeSec * 0.85 + i * 2.4) * 140 + (i === 0 ? 110 : -110);
      const sg = ctx.createLinearGradient(lx, 0, lx + sway, groundY);
      const beamCol = isGlacier
        ? '148, 240, 255'
        : isOrbital
          ? '230, 148, 255'
          : isFortress
            ? '170, 232, 255'
            : isFoundry
              ? '255, 190, 110'
              : '255, 226, 154';
      sg.addColorStop(0, `rgba(${beamCol}, 0.14)`);
      sg.addColorStop(0.7, `rgba(${beamCol}, 0.04)`);
      sg.addColorStop(1, `rgba(${beamCol}, 0)`);
      tracePolygon(ctx, [
        [lx - 22, 0],
        [lx + 22, 0],
        [lx + sway + 125, groundY],
        [lx + sway - 125, groundY],
      ]);
      ctx.fillStyle = sg;
      ctx.fill();
    }

    // Distant cheering spectator silhouettes along bottom apron railing
    ctx.fillStyle = 'rgba(14, 10, 8, 0.55)';
    for (let sx = 72; sx < width - 72; sx += 26) {
      const seed = sx * 0.13;
      if (hash01(seed) < 0.22) continue;
      const bounce = Math.abs(Math.sin(timeSec * (2.6 + hash01(seed + 4) * 1.8) + seed)) * 5;
      const sy = height - 8 - bounce;
      const r = 6 + hash01(seed + 9) * 2.5;
      ctx.beginPath();
      ctx.arc(sx, sy - 10, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(sx - r * 1.15, sy - 4, r * 2.3, 18);
    }
  }

  if (isGlacier) {
    // Low frost mist hugging glacial floor
    const mist = ctx.createLinearGradient(0, groundY - 96, 0, groundY + 12);
    mist.addColorStop(0, 'rgba(195, 244, 255, 0)');
    mist.addColorStop(1, 'rgba(195, 244, 255, 0.22)');
    ctx.fillStyle = mist;
    ctx.fillRect(0, groundY - 96, width, 108);

    // Swirling polar snowfall flakes
    for (let i = 0; i < 42; i++) {
      const spd = 72 + (i % 5) * 28;
      const drift = Math.sin(timeSec * (1.2 + (i % 3) * 0.4) + i * 1.7) * 32;
      const sx = ((hash01(i * 13.7) * width - timeSec * 52 - cameraX * 0.16 + drift) % width + width) % width;
      const sy = (hash01(i * 19.3) * groundY + timeSec * spd) % groundY;
      const r = 1.6 + (i % 3) * 1.1;
      ctx.fillStyle = i % 4 === 0 ? 'rgba(170, 245, 255, 0.72)' : 'rgba(244, 252, 255, 0.68)';
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (isOrbital) {
    // Sweeping sunlit high-altitude cloud streams
    for (let i = 0; i < 7; i++) {
      const cy = 65 + hash01(i * 7.1) * (groundY - 190);
      const cw = 180 + (i % 3) * 95;
      const spd = 28 + (i % 4) * 16;
      const cx = ((hash01(i * 5.9) * (width + cw) - timeSec * spd - cameraX * 0.1) % (width + cw) + (width + cw)) % (width + cw) - cw;
      const cg = ctx.createLinearGradient(cx, cy, cx + cw, cy);
      cg.addColorStop(0, 'rgba(255, 214, 168, 0)');
      cg.addColorStop(0.5, i % 2 === 0 ? 'rgba(255, 224, 184, 0.16)' : 'rgba(182, 134, 255, 0.14)');
      cg.addColorStop(1, 'rgba(255, 214, 168, 0)');
      ctx.fillStyle = cg;
      ctx.fillRect(cx, cy, cw, 16 + (i % 3) * 8);
    }
    // Golden orbital sunset dust motes
    for (let i = 0; i < 22; i++) {
      const dx = ((hash01(i * 11.1) * width + timeSec * (24 + (i % 4) * 8) - cameraX * 0.12) % width + width) % width;
      const dy = 70 + hash01(i * 6.7) * (groundY - 110) + Math.sin(timeSec * 1.6 + i) * 12;
      ctx.fillStyle = i % 3 === 0 ? 'rgba(110, 246, 255, 0.42)' : 'rgba(255, 232, 168, 0.42)';
      ctx.beginPath();
      ctx.arc(dx, dy, 1.5 + (i % 3) * 0.85, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (isFoundry) {
    // Bottom warm molten heat glow pulse
    const pulse = 0.09 + Math.sin(timeSec * 2.4) * 0.04;
    const heat = ctx.createLinearGradient(0, groundY - 140, 0, groundY);
    heat.addColorStop(0, 'rgba(255, 88, 24, 0)');
    heat.addColorStop(1, `rgba(255, 92, 24, ${pulse})`);
    ctx.fillStyle = heat;
    ctx.fillRect(0, groundY - 140, width, 140);

    // Rising embers drifting upward
    for (let i = 0; i < 24; i++) {
      const speed = 42 + hash01(i * 3.1) * 58;
      const life = ((timeSec * speed + i * 37) % (groundY + 60)) / (groundY + 60);
      const ex = (hash01(i * 7.3) * width - cameraX * 0.15 + Math.sin(timeSec * 2.2 + i) * 28 + width * 2) % width;
      const ey = groundY + 12 - life * (groundY + 40);
      const alpha = Math.sin(life * Math.PI) * 0.85;
      ctx.fillStyle = i % 3 === 0 ? `rgba(255, 240, 148, ${alpha})` : `rgba(255, 118, 32, ${alpha})`;
      ctx.beginPath();
      ctx.arc(ex, ey, 1.8 + (i % 3) * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (isFortress) {
    // Occasional distant storm lightning flash
    const flashWave = Math.sin(timeSec * 0.91) * Math.sin(timeSec * 2.37);
    if (flashWave > 0.94) {
      ctx.fillStyle = `rgba(195, 238, 255, ${(flashWave - 0.94) * 3.2})`;
      ctx.fillRect(0, 0, width, groundY);
    }

    // Slanted rain streaks
    ctx.strokeStyle = 'rgba(186, 224, 245, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < 52; i++) {
      const spd = 620 + (i % 5) * 90;
      const rx = ((hash01(i * 11.7) * (width + 200) - timeSec * 145) % (width + 200) + (width + 200)) % (width + 200) - 100;
      const ry = (hash01(i * 17.3) * groundY + timeSec * spd) % groundY;
      ctx.moveTo(rx, ry);
      ctx.lineTo(rx - 9, ry + 26);
    }
    ctx.stroke();

    // Wet deck splash ripples along ground line
    ctx.strokeStyle = 'rgba(205, 238, 255, 0.34)';
    ctx.lineWidth = 1.4;
    for (let i = 0; i < 10; i++) {
      const t = (timeSec * 2.4 + i * 0.37) % 1;
      const sx = hash01(i * 23.1) * width;
      ctx.globalAlpha = 1 - t;
      ctx.beginPath();
      ctx.ellipse(sx, groundY + 4 + (i % 3) * 8, 4 + t * 14, 1.5 + t * 3, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  } else if (!isArena) {
    // Ruins drifting dust motes & lazy rising horizon smoke plumes
    for (let i = 0; i < 18; i++) {
      const dx = ((hash01(i * 9.7) * width + timeSec * (18 + (i % 4) * 9) - cameraX * 0.12) % width + width) % width;
      const dy = 120 + hash01(i * 5.3) * (groundY - 150) + Math.sin(timeSec * 1.4 + i) * 14;
      ctx.fillStyle = 'rgba(232, 206, 166, 0.24)';
      ctx.beginPath();
      ctx.arc(dx, dy, 1.6 + (i % 3) * 0.9, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let i = 0; i < 2; i++) {
      const px = width * (0.28 + i * 0.44) - (cameraX * 0.15) % 180;
      for (let k = 0; k < 4; k++) {
        const life = (timeSec * 0.22 + k * 0.25 + i * 0.12) % 1;
        ctx.fillStyle = `rgba(54, 46, 40, ${(1 - life) * 0.16})`;
        ctx.beginPath();
        ctx.arc(px + life * 48 + Math.sin(timeSec + k) * 8, groundY - 40 - life * 240, 22 + life * 34, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

export function drawBackground(
  ctx: CanvasRenderingContext2D,
  cache: AssetImageCache,
  bgArt: string,
  width: number,
  height: number,
  groundY: number,
  cameraX: number,
  timeSec: number,
  skyTint?: string,
  parallaxFactor = 0.28,
  shakeX = 0,
  shakeY = 0,
  cameraY = 0,
  verticalParallax = 0.25,
): void {
  const img = cache.get(bgArt);
  if (!img) {
    ctx.save();
    ctx.translate(shakeX, shakeY);
    drawProceduralBackground(ctx, bgArt, width, height, groundY, cameraX, timeSec, skyTint, cameraY);
    drawAtmosphereOverlay(ctx, bgArt, width, height, groundY, timeSec, cameraX);
    ctx.restore();
    return;
  }

  // 1.07x overscan scale + clamped vertical cameraY*0.25 linkage guarantees zero black border gaps even when camera tilts up onto high bridges!
  const overscan = 1.07;
  const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight) * overscan;
  const drawW = Math.ceil(img.naturalWidth * scale);
  const drawH = Math.ceil(img.naturalHeight * scale);
  const minOffsetY = height - drawH;
  const rawOffsetY = Math.round((height - drawH) * 0.5 - cameraY * verticalParallax + shakeY);
  const offsetY = Math.max(minOffsetY, Math.min(0, rawOffsetY));
  const period = drawW * 2;
  const rawScroll = Math.round(cameraX * parallaxFactor - shakeX);
  const scroll = ((rawScroll % period) + period) % period;

  ctx.save();
  for (let start = -scroll - drawW; start < width + drawW; start += drawW) {
    const sx = Math.round(start);
    const tileIdx = Math.round((start + scroll) / drawW);
    const flipped = Math.abs(tileIdx) % 2 === 1;
    if (flipped) {
      ctx.save();
      ctx.translate(sx + drawW + 1, offsetY);
      ctx.scale(-1, 1);
      ctx.drawImage(img, 0, 0, drawW + 1, drawH);
      ctx.restore();
    } else {
      ctx.drawImage(img, sx, offsetY, drawW + 1, drawH);
    }
  }

  // Subtle atmospheric darkening scrim so bold ink foreground vehicles pop effortlessly
  const scrimBottom = Math.min(height, Math.max(120, groundY - cameraY * verticalParallax + shakeY));
  const scrim = ctx.createLinearGradient(0, 0, 0, scrimBottom);
  scrim.addColorStop(0, 'rgba(18, 14, 10, 0.14)');
  scrim.addColorStop(1, 'rgba(18, 14, 10, 0.28)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, width, scrimBottom);

  // Dynamic living atmosphere layered on top of real PNG art!
  drawAtmosphereOverlay(ctx, bgArt, width, height, groundY, timeSec, cameraX);
  ctx.restore();
}

export function drawGroundDeck(
  ctx: CanvasRenderingContext2D,
  worldWidth: number,
  groundY: number,
  worldHeight: number,
  wallInset: number,
  isPvp: boolean,
  accentColor: string,
  hasArt = false,
): void {
  const deckH = worldHeight - groundY;

  if (!hasArt) {
    // Full procedural steel/gravel deck slab
    const g = ctx.createLinearGradient(0, groundY, 0, worldHeight);
    g.addColorStop(0, '#5a4d3f');
    g.addColorStop(0.18, '#3f352b');
    g.addColorStop(1, '#1e1915');
    ctx.fillStyle = g;
    ctx.fillRect(-100, groundY, worldWidth + 200, deckH + 80);

    // Scattered hand-drawn rubble rocks along lower deck
    for (let x = 24; x < worldWidth; x += 92) {
      const rx = x + hash01(x * 0.13) * 44;
      const ry = groundY + 34 + hash01(x * 0.27) * 42;
      const rw = 10 + hash01(x * 0.31) * 16;
      const rh = 6 + hash01(x * 0.43) * 8;
      ctx.fillStyle = '#4f4337';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      traceRoundRect(ctx, rx, ry, rw, rh, 3);
      ctx.fill();
      ctx.stroke();
    }
  } else {
    // Subtle grounding scrim so foreground artwork remains visible while vehicles pop
    const g = ctx.createLinearGradient(0, groundY, 0, worldHeight);
    g.addColorStop(0, 'rgba(18, 14, 10, 0.32)');
    g.addColorStop(0.28, 'rgba(18, 14, 10, 0.18)');
    g.addColorStop(1, 'rgba(12, 9, 6, 0.48)');
    ctx.fillStyle = g;
    ctx.fillRect(-100, groundY, worldWidth + 200, deckH + 80);
  }

  // Crisp riveted steel curb trim along the walkable surface line
  const tileW = 128;
  ctx.save();
  ctx.globalAlpha = hasArt ? 0.72 : 1;
  for (let x = -tileW; x < worldWidth + tileW; x += tileW) {
    drawSteelPlate(ctx, x, groundY, tileW, hasArt ? 12 : 20, '#695b4c', '#3c3329', 2, 2.2, 0.26);
    drawRivet(ctx, x + 14, groundY + (hasArt ? 6 : 10), hasArt ? 1.8 : 2.2, '#b8ab97');
    drawRivet(ctx, x + tileW - 14, groundY + (hasArt ? 6 : 10), hasArt ? 1.8 : 2.2, '#b8ab97');
  }
  ctx.restore();

  // Top dark ink horizon line
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3.5;
  ctx.beginPath();
  ctx.moveTo(-100, groundY);
  ctx.lineTo(worldWidth + 100, groundY);
  ctx.stroke();

  // Steel boundary walls for PVP arena (or zone left wall)
  if (isPvp) {
    drawHazardStripes(ctx, 0, groundY - 220, wallInset, 220, 12, '#e8a234', '#1f1a15');
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4;
    ctx.strokeRect(0, groundY - 220, wallInset, 220);

    drawHazardStripes(ctx, worldWidth - wallInset, groundY - 220, wallInset, 220, 12, '#e8a234', '#1f1a15');
    ctx.strokeRect(worldWidth - wallInset, groundY - 220, wallInset, 220);

    // Arena edge accent glow strip
    ctx.fillStyle = accentColor;
    ctx.fillRect(wallInset - 4, groundY - 210, 4, 200);
    ctx.fillRect(worldWidth - wallInset, groundY - 210, 4, 200);
  } else {
    drawHazardStripes(ctx, 0, groundY - 120, Math.max(20, wallInset * 0.7), 120, 10, '#d6972e', '#1e1915');
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.strokeRect(0, groundY - 120, Math.max(20, wallInset * 0.7), 120);
  }
}

function drawArrowLamp(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  dir: 'up' | 'down' | 'left' | 'right',
  litColor: string | null,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  if (dir === 'down') ctx.rotate(Math.PI);
  else if (dir === 'right') ctx.rotate(Math.PI * 0.5);
  else if (dir === 'left') ctx.rotate(-Math.PI * 0.5);

  if (litColor) {
    const glow = ctx.createRadialGradient(0, 0, 1, 0, 0, 11);
    glow.addColorStop(0, withAlpha(litColor, 0.72));
    glow.addColorStop(1, withAlpha(litColor, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 11, 0, Math.PI * 2);
    ctx.fill();
  }

  tracePolygon(ctx, [
    [0, -5.2],
    [5.2, 1.5],
    [2.1, 1.5],
    [2.1, 5.2],
    [-2.1, 5.2],
    [-2.1, 1.5],
    [-5.2, 1.5],
  ]);
  ctx.fillStyle = litColor ?? '#2a2e30';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.restore();
}

function drawRampPlatform(
  ctx: CanvasRenderingContext2D,
  p: PlatformDef,
  groundY: number,
): void {
  const { x, width: w, height: h } = p;
  const yL = p.y;
  const yR = p.yEnd ?? p.y;

  ctx.save();

  // 1) Industrial triangular truss support struts extending strictly down to groundY
  const bays = Math.max(2, Math.round(w / 78));
  const bayW = w / bays;
  const baseLimit = groundY;

  // Diagonal truss web lines behind vertical columns
  ctx.lineCap = 'round';
  for (let i = 0; i < bays; i++) {
    const x0 = x + i * bayW;
    const x1 = x0 + bayW;
    const top0 = getPlatformSurfaceY(p, x0) + h - 2;
    const top1 = getPlatformSurfaceY(p, x1) + h - 2;
    const h0 = baseLimit - top0;
    const h1 = baseLimit - top1;
    if (h0 > 18 || h1 > 18) {
      // Dark ink border stroke
      ctx.strokeStyle = INK;
      ctx.lineWidth = 7.5;
      ctx.beginPath();
      ctx.moveTo(x0, top0);
      ctx.lineTo(x1, baseLimit - 4);
      if (h1 > 28 && h0 > 28) {
        ctx.moveTo(x1, top1);
        ctx.lineTo(x0, baseLimit - 4);
      }
      ctx.stroke();

      // Steel truss fill highlight
      ctx.strokeStyle = '#504b44';
      ctx.lineWidth = 3.2;
      ctx.stroke();
    }
  }

  // Vertical steel column posts & bolted floor anchor shoes
  for (let i = 0; i <= bays; i++) {
    const cx = x + i * bayW;
    const topY = getPlatformSurfaceY(p, cx) + h - 4;
    const colH = baseLimit - topY;
    if (colH > 6) {
      drawSteelPlate(ctx, cx - 5, topY, 10, colH, '#5c5851', '#2d2a25', 2, 2.2, 0.22);
      if (baseLimit <= groundY + 4 && colH > 12) {
        drawSteelPlate(ctx, cx - 11, baseLimit - 8, 22, 8, '#4f4a43', '#24201c', 2, 2, 0.18);
        drawRivet(ctx, cx - 7, baseLimit - 4, 1.3, '#c8bca6');
        drawRivet(ctx, cx + 7, baseLimit - 4, 1.3, '#c8bca6');
      }
    }
  }

  // 2) Sloped riveted steel girder beam
  const beamGrad = ctx.createLinearGradient(x, Math.min(yL, yR), x, Math.max(yL, yR) + h);
  beamGrad.addColorStop(0, '#8d887e');
  beamGrad.addColorStop(0.35, '#666159');
  beamGrad.addColorStop(1, '#312e29');

  tracePolygon(ctx, [
    [x, yL],
    [x + w, yR],
    [x + w, yR + h],
    [x, yL + h],
  ]);
  ctx.fillStyle = beamGrad;
  ctx.fill();

  // Clip interior details inside sloped beam
  ctx.save();
  ctx.clip();

  // Warm upper bevel specular strip running along the ramp deck
  ctx.strokeStyle = 'rgba(255, 240, 200, 0.34)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(x, yL + 2.5);
  ctx.lineTo(x + w, yR + 2.5);
  ctx.stroke();

  // Lower shadow lip
  ctx.strokeStyle = 'rgba(10, 8, 6, 0.42)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(x, yL + h - 2);
  ctx.lineTo(x + w, yR + h - 2);
  ctx.stroke();

  // Cross girder plate seams
  ctx.strokeStyle = withAlpha(INK, 0.38);
  ctx.lineWidth = 2;
  for (let i = 1; i < bays; i++) {
    const sx = x + i * bayW;
    const sy = getPlatformSurfaceY(p, sx);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx, sy + h);
    ctx.stroke();
  }

  // Yellow-black hazard stripe end plates spanning full vertical height of sloped end caps
  const capTop = Math.min(yL, yR) - 4;
  const capH = Math.max(yL, yR) - Math.min(yL, yR) + h + 8;
  drawHazardStripes(ctx, x, capTop, 24, capH, 5, '#f2b138', '#1e1915');
  drawHazardStripes(ctx, x + w - 24, capTop, 24, capH, 5, '#f2b138', '#1e1915');
  ctx.restore();

  // Bold comic ink outer stroke
  tracePolygon(ctx, [
    [x, yL],
    [x + w, yR],
    [x + w, yR + h],
    [x, yL + h],
  ]);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Running-surface curb grip highlight
  ctx.strokeStyle = '#d1c7b4';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x + 2, yL + 1.5);
  ctx.lineTo(x + w - 2, yR + 1.5);
  ctx.stroke();

  // Rivet line along sloped web centerline
  drawRivetRow(
    ctx,
    x + 32,
    getPlatformSurfaceY(p, x + 32) + h * 0.56,
    x + w - 32,
    getPlatformSurfaceY(p, x + w - 32) + h * 0.56,
    Math.max(2, Math.floor(w / 52)),
    1.85,
  );
  ctx.restore();
}

function drawElevatorPlatform(
  ctx: CanvasRenderingContext2D,
  p: PlatformDef,
  groundY: number,
  timeSec: number,
  timeMs?: number,
): void {
  const { x, y, width: w, height: h } = p;
  const isHorizontal = p.motion?.axis === 'x';
  const vx = p.vx ?? 0;
  const vy = p.vy ?? 0;

  ctx.save();

  if (isHorizontal) {
    // Compute world-locked stationary horizontal I-beam track when timeMs is available
    let trackX = x - 18;
    let trackW = w + 36;
    if (p.motion && p.motion.periodMs > 0) {
      const amp = Math.abs(p.motion.amplitude);
      if (timeMs !== undefined) {
        const omega = (Math.PI * 2) / p.motion.periodMs;
        const offset = p.motion.amplitude * Math.sin(omega * timeMs + (p.motion.phase ?? 0));
        const baseX = x - offset;
        trackX = baseX - amp - 18;
        trackW = w + amp * 2 + 36;
      } else {
        trackX = x - amp * 0.25 - 16;
        trackW = w + amp * 0.5 + 32;
      }
    }

    const railY = y + h + 8;
    // Overhead/under-deck steel I-beam rail
    drawSteelPlate(ctx, trackX, railY, trackW, 12, '#4a4e52', '#232629', 2, 2.6, 0.22);
    ctx.strokeStyle = 'rgba(255, 240, 200, 0.22)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(trackX + 4, railY + 2.5);
    ctx.lineTo(trackX + trackW - 4, railY + 2.5);
    ctx.stroke();
    // Recessed web notches along rail
    ctx.fillStyle = '#1b1e20';
    for (let rx = trackX + 16; rx < trackX + trackW - 18; rx += 28) {
      ctx.fillRect(rx, railY + 4, 12, 4);
    }
    // End bumper stops with amber hazard caps
    drawHazardStripes(ctx, trackX - 8, railY - 4, 12, 20, 4, '#f2a930', '#1c1713');
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.2;
    ctx.strokeRect(trackX - 8, railY - 4, 12, 20);
    drawHazardStripes(ctx, trackX + trackW - 4, railY - 4, 12, 20, 4, '#f2a930', '#1c1713');
    ctx.strokeRect(trackX + trackW - 4, railY - 4, 12, 20);

    // Dual trolley bogie roller brackets clinging under the platform
    const spin = timeSec * (vx * 0.14);
    for (const bx of [x + 26, x + w - 26]) {
      drawSteelPlate(ctx, bx - 14, y + h - 2, 28, 13, '#63686d', '#2e3134', 3, 2.2, 0.2);
      for (const wx of [bx - 7, bx + 7]) {
        drawSerratedWheel(ctx, wx, railY + 2, 5.5, 6, spin, '#adb3b8', '#42464a', 1.5, 1.8);
      }
    }
  } else {
    // Vertical guide rails & thick iron hoist chains extending cleanly up to rafters
    const topReach = Math.min(-200, y - 420);
    const botReach = Math.max(y + h, groundY);
    for (const rx of [x + 10, x + w - 10]) {
      // Guide rail channel running from ceiling to ground behind deck
      ctx.fillStyle = '#25292b';
      ctx.fillRect(rx - 4, topReach, 8, botReach - topReach);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.strokeRect(rx - 4, topReach, 8, botReach - topReach);

      // Subtle guide slot ticks
      ctx.fillStyle = '#474c50';
      for (let ty = topReach + 12; ty < botReach - 8; ty += 22) {
        ctx.fillRect(rx - 1.5, ty, 3, 8);
      }

      // Thick alternating iron hoist chain running upward from deck bracket
      const chainX = rx < x + w * 0.5 ? rx + 11 : rx - 11;
      for (let cy = y - 6; cy > topReach - 14; cy -= 11) {
        const even = Math.abs(Math.round(cy / 11)) % 2 === 0;
        ctx.fillStyle = even ? '#6b6760' : '#4a4641';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.8;
        traceRoundRect(ctx, chainX - (even ? 3.2 : 2.2), cy - 6, even ? 6.4 : 4.4, 9, 2);
        ctx.fill();
        ctx.stroke();
      }
      // Pulley clamp collar attached to top of elevator deck
      drawSteelPlate(ctx, rx - 7, y - 6, 14, 12, '#73797e', '#363b3e', 3, 2, 0.28);
      drawRivet(ctx, rx, y, 1.6, '#d6ccb8');
    }
  }

  // Heavy steel moving deck body
  drawSteelPlate(ctx, x, y, w, h, '#6d7880', '#343c42', 4, 3, 0.34);
  drawHazardStripes(ctx, x + 3, y + 2, 22, 6, 4, '#f2b138', '#1e1915');
  drawHazardStripes(ctx, x + w - 25, y + 2, 22, 6, 4, '#f2b138', '#1e1915');
  drawRivetRow(ctx, x + 44, y + h * 0.56, x + w - 44, y + h * 0.56, Math.max(2, Math.floor((w - 50) / 48)), 1.9);

  // Glowing cyan/amber directional indicator arrow lamps responding live to vx / vy!
  const lampY = y + h * 0.52;
  const pulse = 0.78 + Math.sin(timeSec * 12) * 0.22;
  if (isHorizontal) {
    const leftLit = vx < -6 ? withAlpha('#5eeeff', pulse) : null;
    const rightLit = vx > 6 ? withAlpha('#ffb838', pulse) : null;
    drawArrowLamp(ctx, x + 18, lampY + 2, 'left', leftLit);
    drawArrowLamp(ctx, x + w - 18, lampY + 2, 'right', rightLit);
  } else {
    const upLit = vy < -6 ? withAlpha('#5eeeff', pulse) : null;
    const downLit = vy > 6 ? withAlpha('#ffb838', pulse) : null;
    drawArrowLamp(ctx, x + 18, lampY + 2, 'up', upLit);
    drawArrowLamp(ctx, x + w - 18, lampY + 2, 'down', downLit);
  }

  ctx.restore();
}

function drawConveyorPlatform(
  ctx: CanvasRenderingContext2D,
  p: PlatformDef,
  timeSec: number,
): void {
  const { x, y, width: w, height: h } = p;
  const speed = p.conveyorSpeed ?? 0;
  const dir = speed >= 0 ? 1 : -1;
  const r = Math.max(9, h * 0.52);
  const leftCx = x + r;
  const rightCx = x + w - r;
  const cy = y + h * 0.5;
  const spacing = 28;
  const scroll = ((timeSec * speed) % spacing + spacing) % spacing;

  ctx.save();

  // Inner dark rubberized belt body
  traceRoundRect(ctx, x, y, w, h, h * 0.48);
  ctx.fillStyle = '#24221f';
  ctx.fill();

  // Clipped moving tread cleats & amber directional arrows
  ctx.save();
  traceRoundRect(ctx, x + 2, y + 1, w - 4, h - 2, h * 0.46);
  ctx.clip();

  // Alternating metallic belt slats
  ctx.fillStyle = '#383430';
  for (let bx = x - spacing + scroll; bx < x + w + spacing; bx += spacing) {
    ctx.fillRect(bx, y + 1, 8, h - 2);
  }

  // Scrolling crisp amber chevron arrows clipped safely clear of both end roller bearing rings
  const arrowMinX = leftCx + r + 14;
  const arrowMaxX = rightCx - r - 14;
  if (arrowMaxX > arrowMinX) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(arrowMinX, y + 1, arrowMaxX - arrowMinX, h - 2);
    ctx.clip();
    ctx.strokeStyle = '#f2a830';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let ax = x - spacing + scroll + 14; ax < x + w + spacing; ax += spacing) {
      if (ax + 5 < arrowMinX || ax - 5 > arrowMaxX) continue;
      ctx.beginPath();
      ctx.moveTo(ax - 4 * dir, cy - 4.5);
      ctx.lineTo(ax + 3.5 * dir, cy);
      ctx.lineTo(ax - 4 * dir, cy + 4.5);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Subtle top glossy rim
  ctx.fillStyle = 'rgba(255, 240, 200, 0.16)';
  ctx.fillRect(x, y, w, 4);
  ctx.restore();

  // Top moving rubberized teeth bumps projecting cleanly above belt line
  ctx.fillStyle = '#5c554c';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.6;
  for (let tx = x + r - spacing + scroll; tx < x + w - r + spacing; tx += spacing) {
    if (tx < x + r || tx > x + w - r - 6) continue;
    ctx.fillRect(tx, y - 2.5, 7, 3.5);
    ctx.strokeRect(tx, y - 2.5, 7, 3.5);
  }

  // Belt frame heavy ink outline
  traceRoundRect(ctx, x, y, w, h, h * 0.48);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.stroke();

  // Lower girder housing bar connecting rollers
  drawSteelPlate(ctx, x + r, y + h - 4, Math.max(8, w - r * 2), 6, '#57534d', '#2b2824', 2, 1.8, 0.18);

  // Rotating riveted end roller drums
  const rollAngle = (timeSec * speed) / Math.max(4, r);
  for (const rcx of [leftCx, rightCx]) {
    ctx.save();
    ctx.translate(rcx, cy);
    ctx.rotate(rollAngle);

    ctx.beginPath();
    ctx.arc(0, 0, r * 0.92, 0, Math.PI * 2);
    ctx.fillStyle = '#6f7370';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Inner hub ring & 4 rotating rivets
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.56, 0, Math.PI * 2);
    ctx.fillStyle = '#3d3f3d';
    ctx.fill();
    ctx.stroke();

    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * r * 0.36, Math.sin(a) * r * 0.36, 1.7, 0, Math.PI * 2);
      ctx.fillStyle = '#d4cab8';
      ctx.fill();
    }

    // Center brass axle bolt
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(2.4, r * 0.2), 0, Math.PI * 2);
    ctx.fillStyle = '#e5a438';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawScaffoldPlatform(
  ctx: CanvasRenderingContext2D,
  p: PlatformDef,
  timeSec: number,
): void {
  const { x, y, width: w, height: h } = p;
  const maxHp = p.maxHp ?? p.breakableHp ?? 50;
  const hp = p.hp ?? maxHp;
  const hpRatio = maxHp > 0 ? Math.max(0, Math.min(1, hp / maxHp)) : 1;
  const flashing = (p.hitFlash ?? 0) > 0.08;
  const jitterX = flashing ? Math.sin(timeSec * 85) * 2.2 : 0;
  const sagY = hpRatio < 0.45 ? (0.45 - hpRatio) * 7 : 0;

  ctx.save();
  ctx.translate(jitterX, sagY);

  // Under-deck crossed wood/steel X-bracing struts
  const bays = Math.max(2, Math.round(w / 68));
  const bayW = w / bays;
  const strutDrop = 22;
  for (let i = 0; i < bays; i++) {
    const bx = x + i * bayW;
    const intact = hpRatio > 0.35 || i % 2 === 0;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(bx + 4, y + h - 2);
    ctx.lineTo(bx + bayW - 4, y + h + strutDrop);
    if (intact) {
      ctx.moveTo(bx + bayW - 4, y + h - 2);
      ctx.lineTo(bx + 4, y + h + strutDrop);
    } else {
      // Splintered dangling broken brace
      ctx.moveTo(bx + bayW - 4, y + h - 2);
      ctx.lineTo(bx + bayW * 0.56, y + h + strutDrop * 0.58);
    }
    ctx.stroke();

    ctx.strokeStyle = i % 2 === 0 ? '#7d562d' : '#586066';
    ctx.lineWidth = 2.6;
    ctx.stroke();
  }

  // Timber & steel hybrid plank deck
  const baseCol = flashing ? '#fff2cc' : '#a8763e';
  const darkCol = flashing ? '#ffd480' : '#5e3d1d';
  drawSteelPlate(ctx, x, y, w, h, baseCol, darkCol, 3, 2.8, 0.24);

  // Individual plank dividers & wood grain lines
  ctx.strokeStyle = withAlpha(INK, 0.65);
  ctx.lineWidth = 2;
  for (let px = x + 36; px < x + w - 18; px += 38) {
    ctx.beginPath();
    ctx.moveTo(px, y + 2);
    ctx.lineTo(px, y + h - 2);
    ctx.stroke();
    // Tiny loose nail rivets beside seam
    drawRivet(ctx, px - 5, y + 6, 1.3, '#8f9499');
    drawRivet(ctx, px + 5, y + h - 6, 1.3, '#8f9499');
  }

  // Bolted iron reinforcement corner gussets (tilted slightly loose when heavily damaged)
  const looseRot = hpRatio < 0.55 ? 0.14 : 0;
  for (const [cx, sign] of [
    [x, 1],
    [x + w - 16, -1],
  ] as const) {
    ctx.save();
    ctx.translate(cx + 8, y + h * 0.5);
    ctx.rotate(looseRot * sign);
    drawSteelPlate(ctx, -8, -h * 0.5 - 1, 16, h + 2, '#5a6166', '#2e3336', 2, 2.2, 0.22);
    drawRivet(ctx, 0, -4, 1.7, '#d1c7b4');
    drawRivet(ctx, 0, 4, 1.7, '#d1c7b4');
    ctx.restore();
  }

  // Hazard warning trim markers at ends
  drawHazardStripes(ctx, x + 16, y + 2, 16, 5, 4, '#f2b138', '#1e1915');
  drawHazardStripes(ctx, x + w - 32, y + 2, 16, 5, 4, '#f2b138', '#1e1915');

  // Progressive splinter cracks as scaffold weakens
  if (hpRatio < 0.9) {
    const sev = 1 - hpRatio + 0.15;
    drawDamageCracks(ctx, x + w * 0.32, y + h * 0.5, 22, sev, Math.round(x + 7), true);
    drawDamageCracks(ctx, x + w * 0.68, y + h * 0.5, 24, sev, Math.round(x + 29), true);
  }

  // Compact durability bar when damaged
  if (hpRatio < 0.99) {
    const bw = Math.min(86, w * 0.42);
    const bx = x + (w - bw) * 0.5;
    const by = y - 10;
    traceRoundRect(ctx, bx, by, bw, 5.5, 2);
    ctx.fillStyle = '#181310';
    ctx.fill();
    if (hpRatio > 0) {
      traceRoundRect(ctx, bx + 1, by + 1, (bw - 2) * hpRatio, 3.5, 1.5);
      ctx.fillStyle = hpRatio > 0.45 ? '#f5a836' : '#ff4b36';
      ctx.fill();
    }
    traceRoundRect(ctx, bx, by, bw, 5.5, 2);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  ctx.restore();
}

export function drawPlatform(
  ctx: CanvasRenderingContext2D,
  p: PlatformDef,
  groundY = DEFAULT_GROUND_Y,
  timeSec = 0,
  timeMs?: number,
): void {
  if (p.broken) return;

  if (p.kind === 'ramp' || (p.yEnd !== undefined && p.yEnd !== p.y)) {
    drawRampPlatform(ctx, p, groundY);
    return;
  }
  if (p.kind === 'elevator') {
    drawElevatorPlatform(ctx, p, groundY, timeSec, timeMs);
    return;
  }
  if (p.kind === 'conveyor') {
    drawConveyorPlatform(ctx, p, timeSec);
    return;
  }
  if (p.kind === 'scaffold') {
    drawScaffoldPlatform(ctx, p, timeSec);
    return;
  }

  const { x, y, width, height } = p;
  if (p.kind === 'crate_stack') {
    drawSteelPlate(ctx, x, y, width, height, '#856037', '#4f371e', 4, 2.8, 0.25);
    for (let sx = x + 28; sx < x + width - 16; sx += 44) {
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sx, y + 2);
      ctx.lineTo(sx, y + height - 2);
      ctx.stroke();
    }
  } else if (p.kind === 'grate') {
    drawSteelPlate(ctx, x, y, width, height, '#586166', '#2e3438', 3, 2.8, 0.25);
    ctx.fillStyle = '#1b1f22';
    for (let gx = x + 10; gx < x + width - 12; gx += 16) {
      ctx.fillRect(gx, y + 5, 8, Math.max(4, height - 10));
    }
  } else if (p.kind === 'bridge') {
    drawSteelPlate(ctx, x, y, width, height, '#756654', '#3f362c', 3, 2.8, 0.3);
    // Support truss struts
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    for (let tx = x + 16; tx < x + width - 20; tx += 36) {
      ctx.beginPath();
      ctx.moveTo(tx, y + height);
      ctx.lineTo(tx + 18, y + height + 10);
      ctx.lineTo(tx + 36, y + height);
      ctx.stroke();
    }
  } else if (p.kind === 'ice_deck') {
    // Low-friction crystalline ice deck with diagonal specular stripes & icicles underneath
    const ig = ctx.createLinearGradient(x, y, x, y + height);
    ig.addColorStop(0, '#dbf8ff');
    ig.addColorStop(0.35, '#86d8f0');
    ig.addColorStop(1, '#397b99');
    traceRoundRect(ctx, x, y, width, height, 5);
    ctx.fillStyle = ig;
    ctx.fill();

    // Diagonal translucent glossy ice sheen stripes
    ctx.save();
    traceRoundRect(ctx, x + 2, y + 1, width - 4, height - 2, 4);
    ctx.clip();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.45)';
    for (let sx = x - 18; sx < x + width + 24; sx += 38) {
      tracePolygon(ctx, [
        [sx, y + height],
        [sx + 10, y + height],
        [sx + 24, y],
        [sx + 14, y],
      ]);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    ctx.fillRect(x, y, width, 3.5);
    ctx.restore();

    traceRoundRect(ctx, x, y, width, height, 5);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.8;
    ctx.stroke();

    // Soft rounded hanging frost glaze along bottom rim (4–9px, avoids reading like spikes)
    ctx.save();
    const baseY = y + height - 0.5;
    ctx.beginPath();
    ctx.moveTo(x + 6, baseY);
    for (let ix = x + 6; ix < x + width - 10; ix += 22) {
      const segW = Math.min(22, x + width - 6 - ix);
      const drop = 4 + hash01(ix * 0.23) * 5;
      ctx.quadraticCurveTo(ix + segW * 0.35, baseY + drop, ix + segW * 0.55, baseY + drop * 0.85);
      ctx.quadraticCurveTo(ix + segW * 0.82, baseY + drop * 0.35, ix + segW, baseY);
    }
    ctx.closePath();
    ctx.fillStyle = 'rgba(208, 246, 255, 0.72)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(66, 138, 174, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();

    // Crisp icy cyan caution corners instead of yellow
    drawHazardStripes(ctx, x + 3, y + 2, 18, 5, 4, '#6cf6ff', '#1b3545');
    drawHazardStripes(ctx, x + width - 21, y + 2, 18, 5, 4, '#6cf6ff', '#1b3545');
    return;
  } else {
    drawSteelPlate(ctx, x, y, width, height, '#7a7e7b', '#3e4240', 4, 2.8, 0.32);
  }

  // Crisp yellow-black hazard trim strip on top leading edges for instant one-way readability
  drawHazardStripes(ctx, x + 3, y + 2, 22, 6, 4, '#f2b138', '#1e1915');
  drawHazardStripes(ctx, x + width - 25, y + 2, 22, 6, 4, '#f2b138', '#1e1915');
  drawRivetRow(ctx, x + 34, y + height * 0.55, x + width - 34, y + height * 0.55, Math.max(2, Math.floor(width / 56)), 1.9);
}

export function drawJumpPads(
  ctx: CanvasRenderingContext2D,
  jumpPads: readonly JumpPadSnapshot[] | undefined,
  timeSec: number,
): void {
  if (!jumpPads || jumpPads.length === 0) return;

  for (const pad of jumpPads) {
    const { x, y, width: w } = pad;
    const cx = x + w * 0.5;
    const comp = Math.max(0, Math.min(1, pad.compression ?? 0));
    const ready = (pad.cooldownRatio ?? 0) <= 0.05;
    const baseH = 9;
    const plateH = 10;
    const liftH = 18 - comp * 12;
    const baseY = y - baseH;
    const plateY = baseY - liftH - plateH;

    ctx.save();

    // Subtle upward ready aura
    if (ready) {
      const auraPulse = 0.24 + Math.sin(timeSec * 6.5 + x * 0.05) * 0.12;
      const aura = ctx.createLinearGradient(cx, plateY - 30, cx, plateY);
      aura.addColorStop(0, 'rgba(76, 236, 255, 0)');
      aura.addColorStop(1, `rgba(76, 236, 255, ${auraPulse})`);
      ctx.fillStyle = aura;
      tracePolygon(ctx, [
        [x + 6, plateY],
        [x + w - 6, plateY],
        [x + w - 12, plateY - 30],
        [x + 12, plateY - 30],
      ]);
      ctx.fill();
    }

    // Center coiled steel hydraulic spring (visibly compresses as comp -> 1)
    const coils = 4;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - 8, baseY);
    for (let i = 1; i <= coils; i++) {
      const t = i / (coils + 1);
      ctx.lineTo(i % 2 === 0 ? cx - 9 : cx + 9, baseY - t * liftH);
    }
    ctx.lineTo(cx, plateY + plateH);
    ctx.stroke();
    ctx.strokeStyle = '#9ea6ab';
    ctx.lineWidth = 2.2;
    ctx.stroke();

    // Twin hydraulic telescoping pistons
    for (const px of [x + 13, x + w - 13]) {
      // Chrome inner rod rising into top launch plate
      drawSteelPlate(ctx, px - 3.2, plateY + plateH - 2, 6.4, liftH + 4, '#dfe7eb', '#7d8a91', 2, 1.8, 0.35);
      // Outer riveted dark steel cylinder jacket mounted to base
      const cylH = Math.max(5, Math.min(12, liftH * 0.65));
      drawSteelPlate(ctx, px - 5.5, baseY - cylH, 11, cylH + 2, '#5c6266', '#2a2e30', 2, 2, 0.25);
    }

    // Bolted deck base plate sitting directly on pad.y
    drawSteelPlate(ctx, x, baseY, w, baseH, '#4f5254', '#26282a', 2.5, 2.4, 0.22);
    drawRivet(ctx, x + 7, baseY + baseH * 0.5, 1.5, '#c8bca6');
    drawRivet(ctx, x + w - 7, baseY + baseH * 0.5, 1.5, '#c8bca6');

    // Warning launch top plate (amber hazard stripes + glowing cyan-blue center deck)
    const accentCol = ready ? '#54eeff' : '#d69738';
    drawSteelPlate(ctx, x - 2, plateY, w + 4, plateH, '#697075', '#34393d', 3.5, 2.6, 0.32);
    drawHazardStripes(ctx, x, plateY + 1.5, 14, plateH - 3, 4, '#f2b138', '#1e1915');
    drawHazardStripes(ctx, x + w - 14, plateY + 1.5, 14, plateH - 3, 4, '#f2b138', '#1e1915');
    ctx.fillStyle = accentCol;
    ctx.fillRect(x + 16, plateY + 2, Math.max(8, w - 32), 4.5);

    // Animated upward chevron indicator just above the launch pad
    if (ready) {
      const bob = (timeSec * 22) % 10;
      ctx.strokeStyle = withAlpha('#6af2ff', 0.85 - bob * 0.06);
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - 8, plateY - 6 - bob);
      ctx.lineTo(cx, plateY - 12 - bob);
      ctx.lineTo(cx + 8, plateY - 6 - bob);
      ctx.stroke();
    }

    // High-pressure white steam jet burst when compressed/triggered!
    if (comp > 0.14) {
      const steamAlpha = Math.min(1, comp * 1.1);
      ctx.globalAlpha = steamAlpha;
      for (const side of [-1, 1] as const) {
        const sx = cx + side * (w * 0.42);
        const plumeLen = 14 + comp * 24;
        tracePolygon(ctx, [
          [sx, baseY - 2],
          [sx + side * plumeLen, baseY - 10 - comp * 14],
          [sx + side * (plumeLen * 0.72), baseY + 2],
        ]);
        ctx.fillStyle = '#effcff';
        ctx.fill();
        ctx.strokeStyle = withAlpha(INK, 0.42);
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      // Rising vertical steam blast streaks
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.6;
      for (let i = -2; i <= 2; i++) {
        const lx = cx + i * (w * 0.16);
        const len = 14 + comp * 28;
        ctx.beginPath();
        ctx.moveTo(lx, plateY);
        ctx.lineTo(lx, plateY - len);
        ctx.stroke();
      }
    }

    ctx.restore();
  }
}

function drawFlameDangerIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  r: number,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  // Outer dark-inked crimson-orange flame silhouette
  ctx.beginPath();
  ctx.moveTo(0, -r * 1.1);
  ctx.quadraticCurveTo(r * 0.65, -r * 0.3, r * 0.72, r * 0.32);
  ctx.quadraticCurveTo(r * 0.68, r * 0.96, 0, r * 1.0);
  ctx.quadraticCurveTo(-r * 0.68, r * 0.96, -r * 0.72, r * 0.32);
  ctx.quadraticCurveTo(-r * 0.6, -r * 0.15, -r * 0.25, -r * 0.48);
  ctx.quadraticCurveTo(-r * 0.12, -r * 0.08, -r * 0.08, -r * 0.32);
  ctx.quadraticCurveTo(-r * 0.05, -r * 0.72, 0, -r * 1.1);
  ctx.closePath();
  ctx.fillStyle = '#e8381c';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = Math.max(1.4, r * 0.22);
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Inner bright yellow tongue
  ctx.beginPath();
  ctx.moveTo(0, -r * 0.34);
  ctx.quadraticCurveTo(r * 0.34, r * 0.14, r * 0.3, r * 0.56);
  ctx.quadraticCurveTo(0, r * 0.85, -r * 0.3, r * 0.56);
  ctx.quadraticCurveTo(-r * 0.34, r * 0.14, 0, -r * 0.34);
  ctx.closePath();
  ctx.fillStyle = '#ffe55c';
  ctx.fill();
  ctx.restore();
}

export function drawStageProps(
  ctx: CanvasRenderingContext2D,
  props: readonly StagePropSnapshot[] | undefined,
  timeSec: number,
): void {
  if (!props || props.length === 0) return;

  for (const prop of props) {
    const { x, y, width: w, height: h } = prop;
    const cx = x + w * 0.5;
    const hpRatio = prop.maxHp > 0 ? Math.max(0, Math.min(1, prop.hp / prop.maxHp)) : 1;
    const flashing = prop.hitFlash > 0.08;

    if (prop.kind === 'barrel') {
      if (!prop.alive) continue;
      const dangerPulse = hpRatio < 0.6 ? 0.5 + Math.sin(timeSec * 24 + x * 0.1) * 0.5 : 0;
      const jitter = hpRatio < 0.45 ? Math.sin(timeSec * 52 + y) * 1.2 : 0;

      ctx.save();
      ctx.translate(jitter, 0);

      // Cylindrical red hazard drum gradient
      const drumGrad = ctx.createLinearGradient(x, y, x + w, y);
      if (flashing) {
        drumGrad.addColorStop(0, '#fff7dc');
        drumGrad.addColorStop(0.5, '#ffd080');
        drumGrad.addColorStop(1, '#fff0c2');
      } else {
        const mainRed = dangerPulse > 0.35 ? mixColor('#b8241a', '#ff4d2e', dangerPulse) : '#b8241a';
        drumGrad.addColorStop(0, shadeColor(mainRed, 0.25));
        drumGrad.addColorStop(0.32, shadeColor(mainRed, 0.42));
        drumGrad.addColorStop(0.75, mainRed);
        drumGrad.addColorStop(1, shadeColor(mainRed, -0.42));
      }

      traceRoundRect(ctx, x + 2, y + 3, w - 4, h - 4, 5);
      ctx.fillStyle = drumGrad;
      ctx.fill();

      // Yellow central warning band
      const bandY = y + h * 0.34;
      const bandH = h * 0.34;
      ctx.fillStyle = flashing ? '#fffbe0' : '#f2b138';
      ctx.fillRect(x + 2.5, bandY, w - 5, bandH);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + 2, bandY);
      ctx.lineTo(x + w - 2, bandY);
      ctx.moveTo(x + 2, bandY + bandH);
      ctx.lineTo(x + w - 2, bandY + bandH);
      ctx.stroke();

      // Drum outer bold ink outline
      traceRoundRect(ctx, x + 2, y + 3, w - 4, h - 4, 5);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.8;
      ctx.stroke();

      // Raised steel chime rims & rolling ribs
      for (const ry of [y + 3, y + h - 5]) {
        drawSteelPlate(ctx, x, ry, w, 5, '#595550', '#2b2824', 2, 2.2, 0.25);
      }
      // Top screw bung cap
      ctx.fillStyle = '#383430';
      ctx.fillRect(x + w * 0.62, y - 1, 6, 4);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(x + w * 0.62, y - 1, 6, 4);

      // Hand-drawn flame danger icon (no emoji!)
      drawFlameDangerIcon(ctx, cx, bandY + bandH * 0.5, Math.min(w, bandH) * 0.44);

      // Progressive cracks & sizzling spark warning when damaged
      if (hpRatio < 0.85) {
        drawDamageCracks(ctx, cx, y + h * 0.24, w * 0.38, 1 - hpRatio + 0.15, Math.round(x + 13), true);
      }
      if (hpRatio < 0.6) {
        // Pulsing danger glow halo & sizzling top fuse spark
        const glowAlpha = 0.22 + dangerPulse * 0.28;
        ctx.strokeStyle = `rgba(255, 72, 36, ${glowAlpha})`;
        ctx.lineWidth = 3;
        traceRoundRect(ctx, x - 2, y, w + 4, h + 1, 6);
        ctx.stroke();

        const spR = 3.5 + dangerPulse * 3;
        ctx.fillStyle = dangerPulse > 0.5 ? '#fff7a8' : '#ff7b24';
        ctx.beginPath();
        ctx.arc(x + w * 0.65, y - 3, spR, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
      continue;
    }

    if (prop.kind === 'barricade') {
      if (!prop.alive) continue;

      ctx.save();
      // Jagged low barbed-wire coil along top ridge
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.beginPath();
      const loops = Math.max(3, Math.floor(w / 14));
      for (let i = 0; i <= loops; i++) {
        const bx = x + 6 + (i / loops) * (w - 12);
        const by = y - 3 + (i % 2 === 0 ? -3 : 3);
        if (i === 0) ctx.moveTo(bx, by);
        else ctx.lineTo(bx, by);
      }
      ctx.stroke();
      for (let i = 1; i < loops; i++) {
        const bx = x + 6 + (i / loops) * (w - 12);
        ctx.beginPath();
        ctx.moveTo(bx - 3, y - 5);
        ctx.lineTo(bx + 3, y - 1);
        ctx.moveTo(bx + 3, y - 5);
        ctx.lineTo(bx - 3, y - 1);
        ctx.stroke();
      }

      // Layered olive-khaki combat sandbag stacks (missing chunks appear at low HP!)
      const rows = 3;
      const bagH = h / rows;
      for (let row = 0; row < rows; row++) {
        const by = y + row * bagH;
        const cols = row === 1 ? 3 : 2;
        const bagW = (w - (row === 1 ? 4 : 0)) / cols;
        for (let col = 0; col < cols; col++) {
          // Knock out top corner bag when damaged below thresholds
          if (hpRatio < 0.7 && row === 0 && col === 0) continue;
          if (hpRatio < 0.4 && row === 0 && col === cols - 1) continue;
          const bx = x + (row === 1 ? 2 : 0) + col * bagW;
          const colBase = flashing
            ? '#fff3d4'
            : (row + col) % 2 === 0
              ? '#ad986e'
              : '#99845c';
          const colDark = flashing ? '#ffd888' : '#635337';
          drawSteelPlate(ctx, bx + 0.5, by + 0.5, bagW - 1, bagH - 0.5, colBase, colDark, 7, 2.5, 0.22);
          // Tied sack seam stitch line
          ctx.strokeStyle = withAlpha(INK, 0.4);
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(bx + 6, by + bagH * 0.5);
          ctx.lineTo(bx + bagW - 6, by + bagH * 0.5);
          ctx.stroke();
        }
      }

      // Crossed bolted steel reinforcement X-bars pinned across front
      ctx.strokeStyle = INK;
      ctx.lineWidth = 6.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x + 8, y + 8);
      ctx.lineTo(x + w - 8, y + h - 4);
      ctx.moveTo(x + w - 8, y + 8);
      ctx.lineTo(x + 8, y + h - 4);
      ctx.stroke();
      ctx.strokeStyle = flashing ? '#fffbe6' : '#586066';
      ctx.lineWidth = 3;
      ctx.stroke();
      drawRivet(ctx, cx, y + h * 0.54, 2.2, '#d1c7b4');

      // Progressive cracks & breach marks
      if (hpRatio < 0.85) {
        drawDamageCracks(ctx, cx, y + h * 0.55, Math.min(w, h) * 0.55, 1 - hpRatio + 0.15, Math.round(x + 21), true);
      }

      if (hpRatio < 0.99) {
        const bw = Math.min(54, w * 0.82);
        const bx = cx - bw * 0.5;
        const by = y - 12;
        traceRoundRect(ctx, bx, by, bw, 5, 2);
        ctx.fillStyle = '#181310';
        ctx.fill();
        if (hpRatio > 0) {
          traceRoundRect(ctx, bx + 1, by + 1, (bw - 2) * hpRatio, 3, 1.2);
          ctx.fillStyle = '#f2b138';
          ctx.fill();
        }
        traceRoundRect(ctx, bx, by, bw, 5, 2);
        ctx.strokeStyle = INK;
        ctx.lineWidth = 1.6;
        ctx.stroke();
      }
      ctx.restore();
      continue;
    }

    // Armored fixed turret bunkers ('bunker_mg' | 'bunker_mortar')
    const isMortar = prop.kind === 'bunker_mortar';
    const baseY = y + h;

    if (!prop.alive) {
      // Charred ruined bunker plinth so cleared emplacement remains readable
      ctx.save();
      tracePolygon(ctx, [
        [x + 2, baseY],
        [x + 12, baseY - 18],
        [x + w * 0.36, baseY - 13],
        [x + w * 0.52, baseY - 22],
        [x + w * 0.72, baseY - 14],
        [x + w - 10, baseY - 17],
        [x + w - 2, baseY],
      ]);
      ctx.fillStyle = '#26211d';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Glowing ember crack inside rubble
      ctx.fillStyle = `rgba(255, 108, 28, ${0.42 + Math.sin(timeSec * 5 + x) * 0.22})`;
      ctx.fillRect(cx - 10, baseY - 10, 20, 4);
      ctx.restore();
      continue;
    }

    ctx.save();
    // Sloped concrete/steel armored casemate body
    const concreteTop = flashing ? '#fff4d6' : '#85857c';
    const concreteBot = flashing ? '#ffd280' : '#4a4b45';
    const hullGrad = ctx.createLinearGradient(x, y, x, baseY);
    hullGrad.addColorStop(0, concreteTop);
    hullGrad.addColorStop(0.55, concreteBot);
    hullGrad.addColorStop(1, '#2d2e29');

    tracePolygon(ctx, [
      [x, baseY],
      [x + 10, y + h * 0.34],
      [x + 22, y + h * 0.2],
      [x + w - 22, y + h * 0.2],
      [x + w - 10, y + h * 0.34],
      [x + w, baseY],
    ]);
    ctx.fillStyle = hullGrad;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // Riveted steel foundation skirt + hazard trim
    drawSteelPlate(ctx, x + 2, baseY - 12, w - 4, 12, '#4d4e4a', '#242522', 2, 2.4, 0.2);
    drawHazardStripes(ctx, x + 8, baseY - 9, w - 16, 5, 5, '#e89d2c', '#1c1814');

    // Armored dark embrasure viewing slit
    const slitY = y + h * 0.44;
    traceRoundRect(ctx, x + 16, slitY, w - 32, 12, 3);
    ctx.fillStyle = prop.muzzleFlash > 0.1 ? '#ff9d2e' : '#120e0b';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.4;
    ctx.stroke();

    // Corner armor rivets
    drawRivet(ctx, x + 16, y + h * 0.32, 2, '#ccc2b0');
    drawRivet(ctx, x + w - 16, y + h * 0.32, 2, '#ccc2b0');
    drawRivet(ctx, x + 12, baseY - 20, 2, '#ccc2b0');
    drawRivet(ctx, x + w - 12, baseY - 20, 2, '#ccc2b0');

    // Rotating gun turret cupola & barrels driven by prop.aimAngle
    const pivotX = cx;
    const pivotY = isMortar ? y + h * 0.24 : y + h * 0.49;

    // Cupola armored dome collar on top
    ctx.beginPath();
    ctx.arc(cx, y + h * 0.24, isMortar ? 24 : 18, Math.PI, 0, false);
    ctx.closePath();
    ctx.fillStyle = flashing ? '#fff4d6' : isMortar ? '#5d4a3a' : '#565c61';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.8;
    ctx.stroke();

    ctx.save();
    ctx.translate(pivotX, pivotY);
    ctx.rotate(prop.aimAngle);
    if (isMortar) {
      // Heavy squat siege mortar tube + recoil sleeve
      drawSteelPlate(ctx, -10, -11, 44, 22, '#695443', '#30251c', 4, 2.8, 0.32);
      drawHazardStripes(ctx, 24, -10, 8, 20, 4, '#f2a830', '#1c1612');
      // Reinforced flared muzzle collar
      drawSteelPlate(ctx, 30, -13, 10, 26, '#878b8e', '#3e4142', 2, 2.4, 0.34);

      if (prop.muzzleFlash > 0.05) {
        const fScale = 0.7 + prop.muzzleFlash * 0.65;
        ctx.fillStyle = '#ff9824';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(46, 0, 14 * fScale, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fff9c4';
        ctx.beginPath();
        ctx.arc(44, 0, 7 * fScale, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Twin heavy machine-gun barrels with perforated cooling shrouds
      drawSteelPlate(ctx, -10, -9, 20, 18, '#535a5f', '#272b2e', 4, 2.2, 0.28);
      for (const oy of [-5.5, 5.5]) {
        drawSteelPlate(ctx, 6, oy - 3, 36, 6, '#767d82', '#35393d', 2, 2, 0.34);
        // Cooling jacket vents
        ctx.fillStyle = '#1d2022';
        for (let vx = 14; vx <= 30; vx += 6) {
          ctx.fillRect(vx, oy - 1.2, 3, 2.4);
        }
      }
      if (prop.muzzleFlash > 0.05) {
        const len = 12 + prop.muzzleFlash * 16;
        for (const oy of [-5.5, 5.5]) {
          tracePolygon(ctx, [
            [42, oy - 5],
            [42 + len, oy],
            [42, oy + 5],
          ]);
          ctx.fillStyle = '#ffe966';
          ctx.fill();
          ctx.strokeStyle = '#ff7d1c';
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
      }
    }
    ctx.restore();

    // Progressive structural battle cracks
    if (hpRatio < 0.78) {
      drawDamageCracks(ctx, cx, y + h * 0.68, w * 0.34, 1 - hpRatio + 0.15, Math.round(x + 41), true);
    }

    // Compact overhead bunker HP bar (always visible while alive since bunkers count toward zone clear!)
    const bw = 60;
    const bh = 7;
    const bx = cx - bw * 0.5;
    const by = y - 14;
    traceRoundRect(ctx, bx, by, bw, bh, 2.5);
    ctx.fillStyle = '#181310';
    ctx.fill();
    if (hpRatio > 0) {
      traceRoundRect(ctx, bx + 1.5, by + 1.5, (bw - 3) * hpRatio, bh - 3, 1.5);
      ctx.fillStyle = hpRatio > 0.35 ? '#ff7d2e' : '#ff3d2e';
      ctx.fill();
    }
    traceRoundRect(ctx, bx, by, bw, bh, 2.5);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();
  }
}

export function drawForegroundParallax(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cameraX: number,
  cameraY: number,
  timeSec: number,
): void {
  // Subtle 1.12x parallax silhouettes tucked strictly to extreme left/right margins & far upper corners
  ctx.save();
  const topShift = Math.max(-10, Math.min(8, -cameraY * 0.12));
  const span = 820;
  const scroll = ((Math.round(cameraX * 1.12) % span) + span) % span;

  // Ultra-restrained top corner diagonal girder gussets (keeps center HUD 100% clear)
  ctx.fillStyle = 'rgba(13, 10, 8, 0.68)';
  tracePolygon(ctx, [
    [0, 0],
    [130, 0],
    [0, 62 + topShift],
  ]);
  ctx.fill();
  tracePolygon(ctx, [
    [width, 0],
    [width - 130, 0],
    [width, 62 + topShift],
  ]);
  ctx.fill();

  // Outer-edge passing heavy steel pillars & occasional distant hanging crane hook
  for (let px = -scroll; px < width + span; px += span) {
    const drawEdgeBeam = (bx: number) => {
      const dist = Math.min(Math.abs(bx), Math.abs(width - bx));
      if (dist > 46) return;
      const fade = Math.max(0, Math.min(1, (46 - dist) / 30));
      ctx.save();
      ctx.globalAlpha = fade;
      ctx.fillStyle = 'rgba(14, 11, 8, 0.62)';
      ctx.fillRect(bx - 16, 0, 32, height);
      ctx.strokeStyle = 'rgba(255, 224, 168, 0.08)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx + (bx < width * 0.5 ? 15 : -15), 0);
      ctx.lineTo(bx + (bx < width * 0.5 ? 15 : -15), height);
      ctx.stroke();

      // Occasional swaying silhouette hook near extreme corner
      const sway = Math.sin(timeSec * 0.9 + bx * 0.01) * 4;
      const hookX = bx + (bx < width * 0.5 ? 24 : -24) + sway;
      ctx.strokeStyle = 'rgba(14, 11, 8, 0.72)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(hookX, 0);
      ctx.lineTo(hookX, 92 + topShift);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(hookX + (bx < width * 0.5 ? 5 : -5), 100 + topShift, 8, Math.PI * 0.1, Math.PI * 1.15);
      ctx.stroke();
      ctx.restore();
    };
    drawEdgeBeam(px);
  }
  ctx.restore();
}

export function drawHazard(ctx: CanvasRenderingContext2D, h: HazardSnapshot, timeSec: number): void {
  ctx.save();
  switch (h.kind) {
    case 'saw_pit': {
      // Recessed trench clipped cleanly so saw blades stay inside slot!
      ctx.fillStyle = '#120e0b';
      ctx.fillRect(h.x, h.y + 4, h.width, h.height + 4);
      ctx.save();
      ctx.beginPath();
      ctx.rect(h.x - 2, h.y - 22, h.width + 4, 34);
      ctx.clip();
      const bladeCount = Math.max(2, Math.round(h.width / 46));
      for (let i = 0; i < bladeCount; i++) {
        const bx = h.x + ((i + 0.5) / bladeCount) * h.width;
        drawSerratedWheel(ctx, bx, h.y + 12, 20, 10, timeSec * 12 + i, '#d4d6d2', '#524b44', 2.4, 7);
      }
      ctx.restore();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(h.x, h.y + 12);
      ctx.lineTo(h.x + h.width, h.y + 12);
      ctx.stroke();
      drawHazardStripes(ctx, h.x - 10, h.y + 10, 12, 12, 3);
      drawHazardStripes(ctx, h.x + h.width - 2, h.y + 10, 12, 12, 3);
      break;
    }
    case 'lava_vent': {
      drawSteelPlate(ctx, h.x - 6, h.y + 6, h.width + 12, h.height, '#3d241c', '#1c100c', 3, 2.5, 0.15);
      if (h.active) {
        // Exact 52px eruption column aligned with hitbox above ground (h.y - 40 .. h.y + 12)
        const g = ctx.createLinearGradient(0, h.y - 40, 0, h.y + 12);
        g.addColorStop(0, 'rgba(255, 110, 24, 0.35)');
        g.addColorStop(0.28, '#ff591c');
        g.addColorStop(0.75, '#ffab2e');
        g.addColorStop(1, '#fff5a8');
        ctx.fillStyle = g;
        ctx.beginPath();
        const cols = Math.max(4, Math.round(h.width / 20));
        ctx.moveTo(h.x + 4, h.y + 12);
        for (let i = 0; i <= cols; i++) {
          const px = h.x + 4 + (i / cols) * (h.width - 8);
          const wave = Math.sin(timeSec * 28 + i * 2.3) * 5;
          ctx.lineTo(px, h.y - 40 + (i % 2 === 0 ? wave : wave - 4));
        }
        ctx.lineTo(h.x + h.width - 4, h.y + 12);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // Crisp glowing crust line at base
        ctx.fillStyle = '#fff59c';
        ctx.fillRect(h.x + 6, h.y + 4, h.width - 12, 6);
      } else if (h.warning) {
        ctx.fillStyle = `rgba(255, 118, 28, ${0.45 + Math.sin(timeSec * 24) * 0.35})`;
        ctx.fillRect(h.x + 6, h.y + 2, h.width - 12, 8);
      } else {
        ctx.fillStyle = '#852916';
        ctx.fillRect(h.x + 6, h.y + 8, h.width - 12, 6);
      }
      break;
    }
    case 'steam_jet': {
      // Pressurized brass/steel floor vent nozzle
      drawSteelPlate(ctx, h.x, h.y + h.height - 14, h.width, 16, '#5e5a54', '#2e2a26', 3, 2.4, 0.25);
      drawHazardStripes(ctx, h.x + 3, h.y + h.height - 11, h.width - 6, 5, 4);
      if (h.active) {
        const cx = h.x + h.width * 0.5;
        const baseY = h.y + h.height - 14;
        const topY = h.y;
        const wobble = Math.sin(timeSec * 34) * 4;
        const halfBase = h.width * 0.28;
        const halfTop = h.width * 0.58;

        // Tapered heavy comic blast vapor column
        const sg = ctx.createLinearGradient(0, baseY, 0, topY);
        sg.addColorStop(0, 'rgba(255, 255, 255, 0.96)');
        sg.addColorStop(0.55, 'rgba(226, 238, 244, 0.86)');
        sg.addColorStop(1, 'rgba(210, 224, 232, 0.16)');
        tracePolygon(ctx, [
          [cx - halfBase, baseY],
          [cx - halfBase * 1.15 - wobble * 0.3, (baseY + topY) * 0.5],
          [cx - halfTop, topY + 12],
          [cx - halfTop * 0.35 + wobble, topY],
          [cx + halfTop * 0.45 - wobble, topY + 4],
          [cx + halfTop, topY + 14],
          [cx + halfBase * 1.15 + wobble * 0.3, (baseY + topY) * 0.5],
          [cx + halfBase, baseY],
        ]);
        ctx.fillStyle = sg;
        ctx.fill();
        ctx.strokeStyle = withAlpha(INK, 0.65);
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // High-pressure speed lines rushing upward inside jet
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2;
        for (let i = -1; i <= 1; i++) {
          const lx = cx + i * (h.width * 0.18);
          const flow = (timeSec * 120 + i * 18) % Math.max(16, h.height - 20);
          ctx.beginPath();
          ctx.moveTo(lx, baseY - flow * 0.5);
          ctx.lineTo(lx, Math.max(topY + 6, baseY - flow * 0.5 - 22));
          ctx.stroke();
        }
      } else if (h.warning) {
        ctx.fillStyle = `rgba(255, 200, 90, ${0.4 + Math.sin(timeSec * 24) * 0.3})`;
        ctx.fillRect(h.x + 6, h.y + h.height - 20, h.width - 12, 6);
      }
      break;
    }
    case 'electric_floor': {
      drawSteelPlate(ctx, h.x, h.y + 6, h.width, h.height - 2, '#344859', '#192530', 3, 2.4, 0.25);
      // Side insulator posts
      drawSteelPlate(ctx, h.x - 4, h.y - 2, 10, 18, '#53738c', '#223342', 3, 2, 0.3);
      drawSteelPlate(ctx, h.x + h.width - 6, h.y - 2, 10, 18, '#53738c', '#223342', 3, 2, 0.3);
      if (h.active) {
        ctx.strokeStyle = '#6cf6ff';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        const segs = 6;
        for (let i = 0; i <= segs; i++) {
          const ex = h.x + (i / segs) * h.width;
          const ey = h.y + 2 + Math.sin(timeSec * 45 + i * 2.1) * 12;
          if (i === 0) ctx.moveTo(ex, ey);
          else ctx.lineTo(ex, ey);
        }
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.stroke();
      } else if (h.warning) {
        ctx.fillStyle = `rgba(104, 240, 255, ${0.35 + Math.sin(timeSec * 26) * 0.3})`;
        ctx.fillRect(h.x + 6, h.y + 2, h.width - 12, 5);
      }
      break;
    }
    case 'cryo_vent': {
      // Pressurized liquid-nitrogen polar frost grate valve
      drawSteelPlate(ctx, h.x - 4, h.y + 6, h.width + 8, h.height, '#3c5d73', '#1c3140', 4, 2.5, 0.28);
      drawHazardStripes(ctx, h.x + 2, h.y + 8, h.width - 4, 6, 5, '#7ef6ff', '#162936');
      if (h.active) {
        const g = ctx.createLinearGradient(0, h.y - 54, 0, h.y + 12);
        g.addColorStop(0, 'rgba(180, 248, 255, 0.08)');
        g.addColorStop(0.35, 'rgba(104, 232, 255, 0.68)');
        g.addColorStop(0.8, 'rgba(210, 252, 255, 0.92)');
        g.addColorStop(1, '#ffffff');
        ctx.fillStyle = g;
        ctx.beginPath();
        const cols = Math.max(5, Math.round(h.width / 22));
        ctx.moveTo(h.x + 2, h.y + 10);
        for (let i = 0; i <= cols; i++) {
          const px = h.x + 2 + (i / cols) * (h.width - 4);
          const wave = Math.sin(timeSec * 22 + i * 1.9) * 8;
          ctx.lineTo(px, h.y - 50 + (i % 2 === 0 ? wave : wave - 6));
        }
        ctx.lineTo(h.x + h.width - 2, h.y + 10);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(220, 252, 255, 0.85)';
        ctx.lineWidth = 2;
        ctx.stroke();

        // Swirling diamond cryo crystals rising inside mist
        for (let i = 0; i < 6; i++) {
          const life = (timeSec * 2.2 + i * 0.17) % 1;
          const cx = h.x + 12 + hash01(i * 9.3 + h.x) * Math.max(10, h.width - 24);
          const cy = h.y + 6 - life * 58;
          ctx.fillStyle = `rgba(255, 255, 255, ${(1 - life) * 0.85})`;
          tracePolygon(ctx, [
            [cx, cy - 5],
            [cx + 4, cy],
            [cx, cy + 5],
            [cx - 4, cy],
          ]);
          ctx.fill();
        }
      } else if (h.warning) {
        const pulse = 0.4 + Math.sin(timeSec * 22) * 0.35;
        ctx.fillStyle = `rgba(128, 242, 255, ${pulse})`;
        ctx.fillRect(h.x + 4, h.y + 1, h.width - 8, 8);
      }
      break;
    }
    case 'updraft_vent': {
      // Giant vertical orbital air-lift turbine vent with rising wind ribbon streams
      const baseY = h.y + h.height;
      // Soft translucent upward column guide
      const ag = ctx.createLinearGradient(0, h.y, 0, baseY);
      ag.addColorStop(0, 'rgba(130, 242, 255, 0)');
      ag.addColorStop(0.5, 'rgba(130, 242, 255, 0.14)');
      ag.addColorStop(1, 'rgba(180, 250, 255, 0.34)');
      ctx.fillStyle = ag;
      ctx.fillRect(h.x, h.y, h.width, h.height);

      // Floor turbine fan grating housing
      drawSteelPlate(ctx, h.x - 6, baseY - 14, h.width + 12, 16, '#485d6b', '#212d36', 4, 2.6, 0.28);
      drawHazardStripes(ctx, h.x, baseY - 11, h.width, 5, 6, '#6cf6ff', '#162129');

      // Animated rising wind streaks & upward chevron arrows
      ctx.lineCap = 'round';
      for (let i = 0; i < 4; i++) {
        const sx = h.x + ((i + 0.5) / 4) * h.width;
        const cycle = (timeSec * 1.9 + i * 0.26) % 1;
        const sy = baseY - 16 - cycle * Math.max(40, h.height - 26);
        const alpha = Math.sin(cycle * Math.PI) * 0.72;
        ctx.strokeStyle = `rgba(218, 252, 255, ${alpha.toFixed(3)})`;
        ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(sx + Math.sin(cycle * 9 + i) * 5, sy + 24);
        ctx.lineTo(sx - Math.sin(cycle * 9 + i) * 5, sy);
        ctx.stroke();
      }
      // Subtle repeating rising chevron signifier in column center
      const cx = h.x + h.width * 0.5;
      for (let k = 0; k < 2; k++) {
        const cPhase = (timeSec * 1.3 + k * 0.5) % 1;
        const cy = baseY - 24 - cPhase * Math.max(40, h.height - 40);
        const ca = Math.sin(cPhase * Math.PI) * 0.58;
        ctx.strokeStyle = `rgba(128, 245, 255, ${ca.toFixed(3)})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(cx - 16, cy + 9);
        ctx.lineTo(cx, cy - 4);
        ctx.lineTo(cx + 16, cy + 9);
        ctx.stroke();
      }
      break;
    }
  }
  ctx.restore();
}

export function drawZoneGate(
  ctx: CanvasRenderingContext2D,
  worldWidth: number,
  groundY: number,
  zoneCleared: boolean,
  isBossZone: boolean,
  timeSec: number,
): void {
  if (isBossZone) return;
  const gateW = 36;
  const gateH = 196;
  const gx = worldWidth - gateW - 4;
  const openLift = zoneCleared ? Math.min(1, 0.85 + Math.sin(timeSec * 4) * 0.02) : 0;
  const topY = groundY - gateH;

  ctx.save();
  // Dark doorway arch frame
  drawSteelPlate(ctx, gx - 8, topY - 14, gateW + 14, gateH + 14, '#3e3a35', '#1d1a17', 6, 3.2, 0.2);

  // Backlit passage visible once cleared
  if (zoneCleared) {
    const passGrad = ctx.createLinearGradient(gx, topY, gx + gateW, topY);
    passGrad.addColorStop(0, 'rgba(255, 206, 86, 0.16)');
    passGrad.addColorStop(1, 'rgba(255, 196, 66, 0.55)');
    ctx.fillStyle = passGrad;
    ctx.fillRect(gx, topY, gateW, gateH);
  }

  // Sliding heavy steel shutter bulkhead
  const shutterH = Math.round(gateH * (1 - openLift));
  if (shutterH > 8) {
    drawSteelPlate(ctx, gx, topY, gateW, shutterH, '#6b655c', '#36322c', 2, 2.8, 0.28);
    drawHazardStripes(ctx, gx + 2, topY + shutterH - 18, gateW - 4, 14, 5, '#e89d2c', '#1a1511');
  }

  // Status siren light on top (Red locked -> Green open)
  const beaconColor = zoneCleared ? '#5ef27b' : Math.sin(timeSec * 8) > 0 ? '#ff4b36' : '#85241a';
  ctx.beginPath();
  ctx.arc(gx + gateW * 0.5, topY - 22, 8, 0, Math.PI * 2);
  ctx.fillStyle = beaconColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.2;
  ctx.stroke();
  ctx.restore();
}

const PICKUP_COLORS: Record<PickupKind, string> = {
  repair: '#62e879',
  ammo: '#ffc93b',
  overcharge: '#ff7829',
  rapid_fire: '#59e8ff',
  scrap: '#f0cf5b',
  shield_charge: '#56ecff',
  giant_mech: '#ffbe38',
  shrink_ray: '#b975ff',
  spring_boots: '#ffe047',
  homing_flock: '#ff5e8a',
  banana_trap: '#ffe33b',
  disco_balls: '#ff55e0',
  anvil_rain: '#9aa8b8',
  swap_blink: '#48f5d8',
  party_drone: '#75f59c',
  jackpot_star: '#ffd83b',
};

function drawParachuteCanopy(
  ctx: CanvasRenderingContext2D,
  cx: number,
  topY: number,
  boxW: number,
  swayPhase: number,
): void {
  const sway = Math.sin(swayPhase) * 0.14;
  ctx.save();
  ctx.translate(cx, topY + 2);
  ctx.rotate(sway);

  const canopyY = -44;
  const canopyRx = Math.max(30, boxW * 0.88);
  const canopyRy = 22;

  // 4 taut bold-ink shroud lines anchoring canopy hem to crate top corners/edges
  const anchorOffsets = [
    [-canopyRx * 0.92, -boxW * 0.4],
    [-canopyRx * 0.34, -boxW * 0.18],
    [canopyRx * 0.34, boxW * 0.18],
    [canopyRx * 0.92, boxW * 0.4],
  ];
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.1;
  for (const [tx, bx] of anchorOffsets) {
    ctx.beginPath();
    ctx.moveTo(tx!, canopyY + 2);
    ctx.lineTo(bx!, -1);
    ctx.stroke();
  }

  // Striped comic parachute canopy (coral-orange & cream)
  const stripes = 5;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(0, canopyY, canopyRx, canopyRy, 0, Math.PI, 0, false);
  for (let i = stripes; i > 0; i--) {
    const xRight = -canopyRx + ((canopyRx * 2) * i) / stripes;
    const xLeft = -canopyRx + ((canopyRx * 2) * (i - 1)) / stripes;
    ctx.quadraticCurveTo((xLeft + xRight) * 0.5, canopyY + 6, xLeft, canopyY);
  }
  ctx.closePath();
  ctx.fillStyle = '#fff3d6';
  ctx.fill();

  ctx.clip();
  for (let i = 0; i < stripes; i++) {
    if (i % 2 === 1) continue;
    const sx = -canopyRx + ((canopyRx * 2) * i) / stripes;
    const sw = (canopyRx * 2) / stripes;
    ctx.fillStyle = '#ff6b42';
    ctx.fillRect(sx, canopyY - canopyRy - 4, sw, canopyRy + 14);
  }
  // Curved dome highlight
  ctx.fillStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.beginPath();
  ctx.ellipse(-canopyRx * 0.24, canopyY - canopyRy * 0.48, canopyRx * 0.45, canopyRy * 0.28, -0.25, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Bold ink outer outline & vertical seam ribs
  ctx.beginPath();
  ctx.ellipse(0, canopyY, canopyRx, canopyRy, 0, Math.PI, 0, false);
  for (let i = stripes; i > 0; i--) {
    const xRight = -canopyRx + ((canopyRx * 2) * i) / stripes;
    const xLeft = -canopyRx + ((canopyRx * 2) * (i - 1)) / stripes;
    ctx.quadraticCurveTo((xLeft + xRight) * 0.5, canopyY + 6, xLeft, canopyY);
  }
  ctx.closePath();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.6;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.lineWidth = 1.6;
  for (let i = 1; i < stripes; i++) {
    const frac = i / stripes;
    const hx = -canopyRx + canopyRx * 2 * frac;
    const ctrlX = hx * 0.45;
    ctx.beginPath();
    ctx.moveTo(0, canopyY - canopyRy);
    ctx.quadraticCurveTo(ctrlX, canopyY - canopyRy * 0.55, hx, canopyY + 1);
    ctx.stroke();
  }
  ctx.restore();
}

function drawFourPointGlint(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
): void {
  tracePolygon(ctx, [
    [x, y - r],
    [x + r * 0.26, y - r * 0.26],
    [x + r, y],
    [x + r * 0.26, y + r * 0.26],
    [x, y + r],
    [x - r * 0.26, y + r * 0.26],
    [x - r, y],
    [x - r * 0.26, y - r * 0.26],
  ]);
  ctx.fillStyle = color;
  ctx.fill();
}

export function drawCrate(ctx: CanvasRenderingContext2D, c: CrateSnapshot, timeSec = 0): void {
  const { y, width: w, height: h } = c;
  const x = c.x - w * 0.5;
  const cx = c.x;
  const cy = y + h * 0.5;
  const hpRatio = c.maxHp > 0 ? Math.max(0, Math.min(1, c.hp / c.maxHp)) : 1;
  const tier = c.tier ?? 'normal';
  const flash = c.hitFlash > 0.1;

  ctx.save();

  // Swaying striped comic parachute canopy when airborne
  if (c.parachute) {
    drawParachuteCanopy(ctx, cx, y, w, c.swayPhase ?? timeSec * 2.6);
  }

  if (tier === 'golden') {
    // Pulsing golden aura halo behind radiant gift box
    const pulse = 0.8 + Math.sin(timeSec * 8 + cx * 0.03) * 0.2;
    const aura = ctx.createRadialGradient(cx, cy, w * 0.2, cx, cy, Math.max(w, h) * 0.96 * pulse);
    aura.addColorStop(0, 'rgba(255, 224, 96, 0.58)');
    aura.addColorStop(0.6, 'rgba(255, 184, 38, 0.22)');
    aura.addColorStop(1, 'rgba(255, 184, 38, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, Math.max(w, h) * 0.96 * pulse, 0, Math.PI * 2);
    ctx.fill();

    // Gold-armored gift box body
    drawSteelPlate(
      ctx,
      x,
      y,
      w,
      h,
      flash ? '#fff8d6' : '#ffcf3d',
      flash ? '#ffe285' : '#c97b14',
      5,
      3,
      0.42,
    );

    // Bold crimson-gold ribbon cross-straps
    ctx.fillStyle = '#e83e49';
    ctx.fillRect(cx - 5, y + 1.5, 10, h - 3);
    ctx.fillRect(x + 1.5, cy - 5, w - 3, 10);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.strokeRect(cx - 5, y + 1.5, 10, h - 3);
    ctx.strokeRect(x + 1.5, cy - 5, w - 3, 10);

    // Cute top ribbon bow flaps
    tracePolygon(ctx, [
      [cx, y + 1],
      [cx - 11, y - 8],
      [cx - 14, y - 1],
    ]);
    ctx.fillStyle = '#ff5964';
    ctx.fill();
    ctx.stroke();
    tracePolygon(ctx, [
      [cx, y + 1],
      [cx + 11, y - 8],
      [cx + 14, y - 1],
    ]);
    ctx.fill();
    ctx.stroke();

    // Corner star glints
    const gs = 4 + Math.sin(timeSec * 9) * 1.4;
    drawFourPointGlint(ctx, x + 5, y + 5, gs, '#fffbe0');
    drawFourPointGlint(ctx, x + w - 5, y + h - 5, gs * 0.85, '#fffbe0');
  } else if (tier === 'mystery') {
    // Rich royal-violet / amber diagonal comic mystery box
    drawSteelPlate(
      ctx,
      x,
      y,
      w,
      h,
      flash ? '#f7e6ff' : '#8546d6',
      flash ? '#dfabff' : '#4a1f82',
      5,
      2.8,
      0.34,
    );

    // Diagonal amber mystery stripe clipped inside crate
    ctx.save();
    traceRoundRect(ctx, x + 2, y + 2, w - 4, h - 4, 4);
    ctx.clip();
    drawHazardStripes(ctx, x, y + h * 0.68, w, h * 0.32, 8, '#f7b93e', '#321459');
    ctx.restore();

    // Riveted amber corner caps
    ctx.fillStyle = '#ffbd38';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    for (const [bx, by] of [
      [x, y],
      [x + w - 8, y],
      [x, y + h - 8],
      [x + w - 8, y + h - 8],
    ]) {
      ctx.fillRect(bx!, by!, 8, 8);
      ctx.strokeRect(bx!, by!, 8, 8);
    }

    // Subtle corner star glints
    const gs = 3.2 + Math.sin(timeSec * 7 + cx * 0.05) * 1.1;
    drawFourPointGlint(ctx, x + w - 9, y + 9, gs, '#ffe985');
    drawFourPointGlint(ctx, x + 9, y + h - 10, gs * 0.8, '#d9b3ff');
  } else {
    // Base wooden military crate with riveted steel corner brackets
    drawSteelPlate(ctx, x, y, w, h, flash ? '#fff2cc' : '#a87b3d', flash ? '#ffd880' : '#63431e', 4, 2.8, 0.28);

    // Diagonal bracing plank
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(x + 5, y + 5);
    ctx.lineTo(x + w - 5, y + h - 5);
    ctx.moveTo(x + w - 5, y + 5);
    ctx.lineTo(x + 5, y + h - 5);
    ctx.stroke();

    // Steel corner straps
    ctx.fillStyle = '#4f4a43';
    for (const [bx, by] of [
      [x, y],
      [x + w - 9, y],
      [x, y + h - 9],
      [x + w - 9, y + h - 9],
    ]) {
      ctx.fillRect(bx!, by!, 9, 9);
      ctx.strokeRect(bx!, by!, 9, 9);
    }
  }

  // Progressive splinter cracks when damaged
  if (hpRatio < 0.85) {
    drawDamageCracks(ctx, cx, cy, Math.min(w, h) * 0.48, 1 - hpRatio + 0.15, Math.round(c.x + c.y), true);
  }

  // Bold hand-drawn center medallion
  if (tier === 'golden') {
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(cx, cy, 12.2, 0, Math.PI * 2);
    ctx.fill();
    drawIndustrialIcon(ctx, 'jackpot_star', cx, cy, 9.2, '#ffe142');
  } else if (tier === 'mystery') {
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(cx, cy, 11.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#ffcb47';
    ctx.lineWidth = 1.8;
    ctx.stroke();
    drawIndustrialIcon(ctx, 'mystery', cx, cy, 8.8, '#ffe052');
  } else if (c.dropHint) {
    const iconColor = c.dropHint === 'mystery' ? '#ffe052' : PICKUP_COLORS[c.dropHint];
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(cx, cy, 10.5, 0, Math.PI * 2);
    ctx.fill();
    drawIndustrialIcon(ctx, c.dropHint, cx, cy, 7.5, iconColor);
  }
  ctx.restore();
}

export function drawPickup(ctx: CanvasRenderingContext2D, p: PickupSnapshot, timeSec: number): void {
  const by = p.y + Math.sin(timeSec * 5 + p.bobPhase) * 5;
  const r = Math.max(12, p.radius);
  const color = PICKUP_COLORS[p.kind];
  const isPremium = p.kind === 'jackpot_star' || p.kind === 'giant_mech';

  ctx.save();
  if (p.lifeRatio < 0.25 && Math.sin(timeSec * 22) > 0) {
    ctx.globalAlpha = 0.45;
  }

  const glow = ctx.createRadialGradient(p.x, by, 2, p.x, by, r * (isPremium ? 2.4 : 1.9));
  glow.addColorStop(0, withAlpha(color, isPremium ? 0.72 : 0.55));
  glow.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(p.x, by, r * (isPremium ? 2.4 : 1.9), 0, Math.PI * 2);
  ctx.fill();

  // Animated double pulsing golden concentric rings for jackpot_star & giant_mech
  if (isPremium) {
    for (let k = 0; k < 2; k++) {
      const phase = (timeSec * 1.8 + k * 0.5 + p.bobPhase * 0.2) % 1;
      const ringR = r * (1.05 + phase * 1.15);
      ctx.strokeStyle = withAlpha('#ffe14d', (1 - phase) * 0.85);
      ctx.lineWidth = 2.6 - phase * 1.2;
      ctx.beginPath();
      ctx.arc(p.x, by, ringR, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (p.kind === 'jackpot_star') {
      for (let i = 0; i < 4; i++) {
        const a = timeSec * 2.8 + (i * Math.PI) / 2;
        drawFourPointGlint(ctx, p.x + Math.cos(a) * (r + 7), by + Math.sin(a) * (r + 7), 4.2, '#fff8c4');
      }
    }
  }

  ctx.beginPath();
  ctx.arc(p.x, by, r, 0, Math.PI * 2);
  ctx.fillStyle = isPremium ? '#382510' : '#251e18';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(p.x, by, r - 3, 0, Math.PI * 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  drawIndustrialIcon(ctx, p.kind, p.x, by, r * 0.68, color);
  ctx.restore();
}

export function drawSecretDoor(
  ctx: CanvasRenderingContext2D,
  door: SecretDoorSnapshot,
  timeSec: number,
): void {
  const { x, y, width: w, height: h } = door;
  const cx = x + w * 0.5;
  const open = Math.max(0, Math.min(1, door.openProgress));

  ctx.save();

  // Glowing tunnel portal inside when unlocking/open
  const glowColor = open > 0.2 ? '#ffae38' : '#e08b28';
  const beamAlpha = 0.2 + Math.sin(timeSec * 6 + door.pulsePhase) * 0.12 + open * 0.4;
  const portalGrad = ctx.createRadialGradient(cx, y + h * 0.55, 4, cx, y + h * 0.55, w * 0.95);
  portalGrad.addColorStop(0, withAlpha(glowColor, beamAlpha));
  portalGrad.addColorStop(1, withAlpha(glowColor, 0));
  ctx.fillStyle = portalGrad;
  ctx.beginPath();
  ctx.arc(cx, y + h * 0.55, w * 0.95, 0, Math.PI * 2);
  ctx.fill();

  // Outer heavy riveted steel blast-hatch frame
  drawSteelPlate(ctx, x - 8, y - 10, w + 16, h + 10, '#5a5248', '#2a241f', 10, 3.6, 0.28);
  drawHazardStripes(ctx, x - 6, y - 6, w + 12, 12, 8, '#f2a930', '#1a1511');
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.strokeRect(x - 6, y - 6, w + 12, 12);

  // Dark tunnel recess
  ctx.fillStyle = '#140f0c';
  ctx.fillRect(x + 4, y + 10, w - 8, h - 10);

  if (open > 0.05) {
    // Swirling golden-orange boss tunnel portal
    const tunnelGrad = ctx.createRadialGradient(cx, y + h * 0.56, 4, cx, y + h * 0.56, w * 0.52);
    tunnelGrad.addColorStop(0, '#fff4b8');
    tunnelGrad.addColorStop(0.55, '#ff8d24');
    tunnelGrad.addColorStop(1, '#3b190c');
    ctx.fillStyle = tunnelGrad;
    ctx.fillRect(x + 6, y + 12, w - 12, h - 12);
  }

  // Sliding split armored blast doors
  const doorHalf = (w - 8) * 0.5;
  const slideOffset = open * (doorHalf - 4);
  const doorBase = (door.hitFlash ?? 0) > 0.08 ? '#fff4d4' : '#787064';
  const doorDark = (door.hitFlash ?? 0) > 0.08 ? '#ffcf70' : '#403a33';
  // Left leaf
  drawSteelPlate(ctx, x + 4, y + 10, doorHalf - slideOffset, h - 10, doorBase, doorDark, 2, 2.6, 0.25);
  // Right leaf
  drawSteelPlate(ctx, x + 4 + doorHalf + slideOffset, y + 10, doorHalf - slideOffset, h - 10, doorBase, doorDark, 2, 2.6, 0.25);

  // Damage cracks on blast door when taking fire
  if (door.hp !== undefined && door.maxHp !== undefined && door.maxHp > 0 && door.hp < door.maxHp) {
    const dmgRatio = 1 - Math.max(0, door.hp / door.maxHp);
    drawDamageCracks(ctx, cx, y + h * 0.55, w * 0.36, dmgRatio, 31, true);
    // Compact durability bar above hatch
    const bw = w - 6;
    const bx = cx - bw * 0.5;
    const by = y - 34;
    traceRoundRect(ctx, bx, by, bw, 6, 2);
    ctx.fillStyle = '#181310';
    ctx.fill();
    traceRoundRect(ctx, bx + 1, by + 1, (bw - 2) * (1 - dmgRatio), 4, 1.5);
    ctx.fillStyle = '#ffaa38';
    ctx.fill();
    traceRoundRect(ctx, bx, by, bw, 6, 2);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }

  // Armored wheel lock in center when closed
  if (open < 0.75) {
    ctx.save();
    ctx.globalAlpha = 1 - open;
    drawSerratedWheel(ctx, cx, y + h * 0.54, 15, 8, open * Math.PI * 2, '#f2a43b', '#383028', 2.4, 4);
    ctx.restore();
  }

  // Rotating amber beacon siren on top!
  const sirenOn = Math.sin(timeSec * 9) > -0.2;
  ctx.beginPath();
  ctx.arc(cx, y - 18, 9, 0, Math.PI * 2);
  ctx.fillStyle = sirenOn ? '#ffbf3b' : '#734d1a';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2.4;
  ctx.stroke();

  if (sirenOn) {
    const sweepAngle = Math.sin(timeSec * 5) * 0.6;
    ctx.save();
    ctx.translate(cx, y - 18);
    ctx.rotate(sweepAngle);
    const beam = ctx.createLinearGradient(0, 0, 0, -56);
    beam.addColorStop(0, 'rgba(255, 198, 66, 0.55)');
    beam.addColorStop(1, 'rgba(255, 198, 66, 0)');
    tracePolygon(ctx, [
      [-6, 0],
      [-26, -54],
      [26, -54],
      [6, 0],
    ]);
    ctx.fillStyle = beam;
    ctx.fill();
    ctx.restore();
  }

  // Minimal floating [E] prompt badge when player is near or discovered
  if (door.promptVisible) {
    const py = y - 44 + Math.sin(timeSec * 8) * 3;
    drawSteelPlate(ctx, cx - 22, py - 14, 44, 28, '#ffbe3d', '#c97e1c', 6, 2.8, 0.35);
    ctx.fillStyle = INK;
    ctx.font = '900 15px "Arial Black", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('E', cx, py + 0.5);
  } else if (door.discovered || door.active) {
    ctx.fillStyle = '#ffd257';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3.5;
    ctx.font = '900 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.strokeText('BOSS', cx, y - 34);
    ctx.fillText('BOSS', cx, y - 34);
  }

  ctx.restore();
}

export function drawProjectile(
  ctx: CanvasRenderingContext2D,
  p: ProjectileSnapshot,
  timeSec: number,
  paused = false,
): void {
  // Draw smoke/energy trail if provided
  if (p.trail && p.trail.length > 1) {
    ctx.save();
    if (p.kind === 'disco_ball') {
      const hueColors = ['#ff4eb8', '#58e0f7', '#ffe066', '#9b59ff'];
      ctx.lineWidth = Math.max(3, p.radius * 0.85);
      ctx.lineCap = 'round';
      for (let i = 1; i < p.trail.length; i++) {
        const a = p.trail[i - 1]!;
        const b = p.trail[i]!;
        const frac = i / p.trail.length;
        ctx.strokeStyle = withAlpha(hueColors[i % hueColors.length]!, 0.2 + frac * 0.55);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    } else {
      ctx.strokeStyle = withAlpha(p.kind === 'rail' ? '#6be7ff' : p.color, 0.45);
      ctx.lineWidth = Math.max(2, p.radius * 0.9);
      ctx.lineCap = 'round';
      ctx.beginPath();
      p.trail.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.stroke();
    }
    ctx.restore();
  }

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.angle);

  switch (p.kind) {
    case 'shell': {
      // Elongated sleek armor-piercing howitzer shell with bright golden tail core
      tracePolygon(ctx, [
        [-p.radius * 1.9, -p.radius * 0.52],
        [p.radius * 0.8, -p.radius * 0.62],
        [p.radius * 2.05, 0],
        [p.radius * 0.8, p.radius * 0.62],
        [-p.radius * 1.9, p.radius * 0.52],
      ]);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.fillStyle = '#fff9c4';
      ctx.beginPath();
      ctx.ellipse(-p.radius * 1.5, 0, p.radius * 0.65, p.radius * 0.32, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'bullet': {
      // Stretched tracer slug (overheated AP rounds tint orange-red via p.color)
      traceRoundRect(ctx, -10, -3.2, 20, 6.4, 3);
      ctx.fillStyle = p.color || '#ffe975';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      break;
    }
    case 'rail': {
      // Hyper-velocity glowing cyan beam bolt
      ctx.fillStyle = '#5eeeff';
      ctx.fillRect(-34, -5, 68, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-28, -2, 56, 4);
      ctx.strokeStyle = withAlpha('#6be7ff', 0.8);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(-6, 0, 5, 11, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'mortar': {
      // Plump finned aerial siege bomb with blinking crimson-orange nose fuse
      tracePolygon(ctx, [
        [-p.radius * 1.55, -p.radius * 1.0],
        [-p.radius * 0.65, 0],
        [-p.radius * 1.55, p.radius * 1.0],
      ]);
      ctx.fillStyle = '#4e443b';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(0, 0, p.radius * 1.28, p.radius * 1.04, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#332d27';
      ctx.fill();
      ctx.stroke();

      // Blinking hazard fuse cone
      const blink = paused ? 1 : 0.6 + Math.sin(timeSec * 36) * 0.4;
      ctx.fillStyle = blink > 0.75 ? '#ffeb70' : '#ff5221';
      ctx.beginPath();
      ctx.arc(p.radius * 0.72, 0, p.radius * 0.46, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      break;
    }
    case 'plasma': {
      const pulse = 1 + Math.sin(timeSec * 30) * 0.14;
      ctx.scale(pulse, pulse);
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 1.45, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(p.color, 0.35);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 0.95, 0, Math.PI * 2);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(-2, -2, p.radius * 0.42, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      break;
    }
    case 'flame': {
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 1.2, 0, Math.PI * 2);
      ctx.fillStyle = p.color || '#ff7726';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(2, 0, p.radius * 0.6, 0, Math.PI * 2);
      ctx.fillStyle = '#fff59c';
      ctx.fill();
      break;
    }
    case 'boss_orb': {
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 1.2, 0, Math.PI * 2);
      ctx.fillStyle = p.color || '#ff521c';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 0.55, 0, Math.PI * 2);
      ctx.fillStyle = '#fff4ad';
      ctx.fill();
      break;
    }
    case 'boss_missile': {
      traceRoundRect(ctx, -14, -6, 28, 12, 5);
      ctx.fillStyle = '#c4422a';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      // Exhaust flame frozen cleanly when paused
      const flicker = paused ? 4 : Math.abs(Math.sin(timeSec * 42 + p.x * 0.05)) * 8;
      tracePolygon(ctx, [
        [-14, -4],
        [-24 - flicker, 0],
        [-14, 4],
      ]);
      ctx.fillStyle = '#ffd24d';
      ctx.fill();
      break;
    }
    case 'saw_wave': {
      // Crescent amber-gold saw blade wave with spinning inner teeth glint
      const r = Math.max(12, p.radius * 1.15);
      const spin = paused ? 0 : Math.sin(timeSec * 36) * 0.14;
      ctx.rotate(spin);
      ctx.beginPath();
      ctx.arc(-r * 0.35, 0, r, -Math.PI * 0.44, Math.PI * 0.44, false);
      ctx.quadraticCurveTo(r * 0.15, 0, -r * 0.35 + Math.cos(Math.PI * 0.44) * r, -Math.sin(Math.PI * 0.44) * r);
      ctx.closePath();
      ctx.fillStyle = p.color || '#ffd452';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.stroke();

      // Inner white crescent highlight arc
      ctx.beginPath();
      ctx.arc(-r * 0.42, 0, r * 0.84, -Math.PI * 0.36, Math.PI * 0.36, false);
      ctx.strokeStyle = '#fff7c8';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      break;
    }
    case 'hook': {
      tracePolygon(ctx, [
        [-6, -6],
        [8, -12],
        [14, -4],
        [6, 0],
        [14, 4],
        [8, 12],
        [-6, 6],
      ]);
      ctx.fillStyle = '#6cf6ff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      break;
    }
    case 'pellet': {
      // Superheated steel buckshot bead with fiery orange-gold streak tail
      ctx.strokeStyle = withAlpha(p.color || '#ff9e38', 0.72);
      ctx.lineWidth = Math.max(2.6, p.radius * 0.9);
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-16, 0);
      ctx.lineTo(0, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(3.6, p.radius), 0, Math.PI * 2);
      ctx.fillStyle = '#fff5b8';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      break;
    }
    case 'missile': {
      // Sleek finned homing missile + billowing white smoke cone & fiery thruster
      const flicker = paused ? 5 : Math.abs(Math.sin(timeSec * 40 + p.x * 0.04)) * 7;
      ctx.fillStyle = 'rgba(242, 242, 240, 0.78)';
      ctx.beginPath();
      ctx.arc(-20, 0, 5 + (paused ? 0 : Math.sin(timeSec * 28) * 1.4), 0, Math.PI * 2);
      ctx.fill();
      tracePolygon(ctx, [
        [-12, -4],
        [-22 - flicker, 0],
        [-12, 4],
      ]);
      ctx.fillStyle = '#ffdf5e';
      ctx.fill();
      // Tail stabilizer fins
      tracePolygon(ctx, [
        [-12, -9],
        [-5, -4],
        [-12, -3],
      ]);
      ctx.fillStyle = '#595550';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      tracePolygon(ctx, [
        [-12, 9],
        [-5, 4],
        [-12, 3],
      ]);
      ctx.fill();
      ctx.stroke();
      // Missile body + pointed crimson seeker cone
      traceRoundRect(ctx, -11, -4.8, 19, 9.6, 3);
      ctx.fillStyle = '#e8e4da';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();
      tracePolygon(ctx, [
        [7, -4.8],
        [15, 0],
        [7, 4.8],
      ]);
      ctx.fillStyle = p.color || '#ff5230';
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'cryo_orb': {
      // Rotating crystalline ice-orb sphere with radiating frost halo
      ctx.rotate(paused ? 0 : timeSec * 8);
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 1.45, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha('#7ef6ff', 0.32);
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const rr = i % 2 === 0 ? p.radius * 1.25 : p.radius * 0.72;
        if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = p.color || '#8ef6ff';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, p.radius * 0.44, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      break;
    }
    case 'turret_bullet': {
      // Crisp bright cyan-gold compact autocannon dart
      traceRoundRect(ctx, -8, -2.6, 16, 5.2, 2.5);
      ctx.fillStyle = p.color || '#6cf6b8';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-3, -1.1, 8, 2.2);
      break;
    }
    case 'emp_wave': {
      // Expanding electromagnetic crescent arc crackling with blue-white charge
      const r = Math.max(16, p.radius * 1.4);
      ctx.strokeStyle = p.color || '#63f0ff';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(-r * 0.3, 0, r, -0.78, 0.78);
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(-r * 0.3, 0, r * 0.94, -0.62, 0.62);
      ctx.stroke();
      break;
    }
    case 'orbital_beam': {
      // Undo projectile rotation so vertical sky pillar stays perfectly upright!
      ctx.rotate(-p.angle);
      const prog = p.maxLifeMs > 0 ? Math.min(1, p.ageMs / p.maxLifeMs) : 0.6;
      const col = p.color || '#e066ff';
      const beamTop = -Math.max(520, p.y + 80);
      const beamBottom = 64;
      if (prog < 0.45) {
        // Red pulsing targeting warning column before orbital discharge
        const blink = 0.42 + Math.sin(timeSec * 36) * 0.3;
        const ww = Math.max(8, p.radius * 0.85);
        ctx.fillStyle = withAlpha('#ff3824', blink * 0.48);
        ctx.fillRect(-ww, beamTop, ww * 2, beamBottom - beamTop);
        ctx.strokeStyle = withAlpha('#ff4d36', blink * 0.9);
        ctx.lineWidth = 2.5;
        ctx.setLineDash([12, 8]);
        ctx.beginPath();
        ctx.moveTo(0, beamTop);
        ctx.lineTo(0, beamBottom);
        ctx.stroke();
        ctx.setLineDash([]);
      } else {
        // Blinding thick white-blue-violet orbital laser beam
        const w = Math.max(26, p.radius * 2.2);
        const bg = ctx.createLinearGradient(-w, 0, w, 0);
        bg.addColorStop(0, withAlpha(col, 0));
        bg.addColorStop(0.24, col);
        bg.addColorStop(0.5, '#ffffff');
        bg.addColorStop(0.76, '#63f7ff');
        bg.addColorStop(1, withAlpha('#63f7ff', 0));
        ctx.fillStyle = bg;
        ctx.fillRect(-w, beamTop, w * 2, beamBottom - beamTop);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(-w * 0.32, beamTop, w * 0.64, beamBottom - beamTop);
      }
      break;
    }
    case 'party_rocket': {
      // Festive candy-striped party rocket with bright sparkling star exhaust
      const flick = Math.sin(timeSec * 42 + p.x * 0.1) * 3;
      drawFourPointGlint(ctx, -18 - flick * 0.5, 0, 7 + Math.abs(flick) * 0.5, '#ffe566');
      drawFourPointGlint(ctx, -15, 0, 4.5, '#ff59a8');

      // Festive tail fins
      const finCol = p.color || '#ff5e8a';
      tracePolygon(ctx, [
        [-12, -10],
        [-4, -4.5],
        [-12, -3],
      ]);
      ctx.fillStyle = finCol;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      tracePolygon(ctx, [
        [-12, 10],
        [-4, 4.5],
        [-12, 3],
      ]);
      ctx.fill();
      ctx.stroke();

      // Candy-striped rocket barrel
      ctx.save();
      traceRoundRect(ctx, -11, -5.5, 19, 11, 3.5);
      ctx.fillStyle = '#fffaf0';
      ctx.fill();
      ctx.clip();
      ctx.fillStyle = finCol;
      for (let sx = -14; sx < 12; sx += 7) {
        tracePolygon(ctx, [
          [sx, -7],
          [sx + 3.5, -7],
          [sx + 1, 7],
          [sx - 2.5, 7],
        ]);
        ctx.fill();
      }
      ctx.restore();
      traceRoundRect(ctx, -11, -5.5, 19, 11, 3.5);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();

      // Pointy party cone nose
      tracePolygon(ctx, [
        [7, -5.5],
        [16, 0],
        [7, 5.5],
      ]);
      ctx.fillStyle = '#ffe142';
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'disco_ball': {
      // Spinning rainbow-faceted neon disco sphere with glowing magenta/cyan/gold aura
      ctx.rotate(paused ? 0 : timeSec * 9);
      const dr = Math.max(9, p.radius * 1.08);
      const halo = ctx.createRadialGradient(0, 0, dr * 0.4, 0, 0, dr * 2.1);
      halo.addColorStop(0, withAlpha('#ff4eb8', 0.65));
      halo.addColorStop(0.5, withAlpha('#58e0f7', 0.35));
      halo.addColorStop(1, withAlpha('#ffe066', 0));
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(0, 0, dr * 2.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.beginPath();
      ctx.arc(0, 0, dr, 0, Math.PI * 2);
      ctx.fillStyle = '#1e1033';
      ctx.fill();
      ctx.clip();

      const palette = ['#ff4eb8', '#58e0f7', '#ffe066', '#9b59ff', '#62ffad', '#ffffff'];
      const cell = dr * 0.48;
      const shift = Math.floor(timeSec * 8);
      let idx = 0;
      for (let gx = -dr; gx < dr; gx += cell) {
        for (let gy = -dr; gy < dr; gy += cell) {
          ctx.fillStyle = palette[(idx + shift) % palette.length]!;
          ctx.fillRect(gx, gy, cell - 1, cell - 1);
          idx += 1;
        }
      }
      ctx.restore();

      ctx.beginPath();
      ctx.arc(0, 0, dr, 0, Math.PI * 2);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      drawFourPointGlint(ctx, -dr * 0.45, -dr * 0.45, dr * 0.42, '#ffffff');
      drawFourPointGlint(ctx, dr * 0.6, -dr * 0.2, dr * 0.3, '#ffe866');
      break;
    }
    case 'party_anvil': {
      // Always render heavy cartoon anvil upright regardless of velocity angle!
      ctx.rotate(-p.angle);
      const hovering = Math.abs(p.vy) < 40;
      if (hovering) {
        ctx.translate(Math.sin(timeSec * 52 + p.x) * 2.2, Math.cos(timeSec * 44) * 1.4);
      }
      const s = Math.max(1, p.radius / 18);
      ctx.scale(s, s);

      // Beveled dark-steel cartoon anvil silhouette
      tracePolygon(ctx, [
        [-28, -11],
        [-14, -17],
        [24, -17],
        [24, -6],
        [13, -3],
        [11, 8],
        [21, 12],
        [21, 20],
        [-19, 20],
        [-19, 12],
        [-9, 8],
        [-11, -2],
      ]);
      const grad = ctx.createLinearGradient(0, -17, 0, 20);
      grad.addColorStop(0, '#5a6875');
      grad.addColorStop(0.45, '#333c45');
      grad.addColorStop(1, '#1c2126');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Top glossy steel bevel highlight
      ctx.fillStyle = 'rgba(225, 240, 255, 0.45)';
      ctx.fillRect(-12, -15, 33, 4);

      // Crisp white "100T" stencil stamped across chest
      ctx.font = '900 10px "Arial Black", "Impact", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.6;
      ctx.strokeText('100T', 2, 1);
      ctx.fillStyle = '#fff9f0';
      ctx.fillText('100T', 2, 1);
      break;
    }
  }
  ctx.restore();
}

/**
 * Flashing crimson-gold ground target marker straight below falling/hovering party anvils.
 */
export function drawAnvilImpactMarker(
  ctx: CanvasRenderingContext2D,
  p: ProjectileSnapshot,
  groundY: number,
  timeSec: number,
): void {
  if (p.kind !== 'party_anvil') return;
  const dist = Math.max(0, groundY - p.y);
  const urgency = Math.max(0, Math.min(1, 1 - dist / 520));
  const blink = 0.5 + Math.sin(timeSec * (16 + urgency * 18)) * 0.45;
  const baseRx = Math.max(30, Math.min(76, (p.blastRadius || 135) * 0.48));
  const innerRx = baseRx * (0.45 + (1 - urgency) * 0.55);

  ctx.save();
  ctx.translate(p.x, groundY - 2);
  // Darkened anvil shadow core
  ctx.beginPath();
  ctx.ellipse(0, 0, baseRx, 11, 0, 0, Math.PI * 2);
  ctx.fillStyle = withAlpha('#1a0c0e', 0.28 + urgency * 0.28);
  ctx.fill();

  // Flashing crimson-gold warning ellipse
  ctx.strokeStyle = withAlpha(blink > 0.5 ? '#ff3b30' : '#ffcf38', 0.68 + urgency * 0.32);
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.ellipse(0, 0, innerRx, 11 * (innerRx / baseRx), 0, 0, Math.PI * 2);
  ctx.stroke();

  // Subtle vertical drop guide ticks while hovering
  if (dist > 36) {
    ctx.strokeStyle = withAlpha('#ffcf38', 0.26 * (0.5 + blink * 0.5));
    ctx.lineWidth = 1.8;
    ctx.setLineDash([6, 8]);
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(0, -Math.min(dist - 22, 160));
    ctx.stroke();
    ctx.setLineDash([]);
  }
  ctx.restore();

  // Top-edge warning chevron if anvil is hovering above viewport top
  if (p.y < 18) {
    const bob = Math.sin(timeSec * 24) * 3;
    ctx.save();
    ctx.translate(p.x, 24 + bob);
    tracePolygon(ctx, [
      [-10, -10],
      [10, -10],
      [0, 6],
    ]);
    ctx.fillStyle = '#ff3b30';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();
  }
}

/**
 * Draws crackling magenta-cyan teleport rings and dashed energy arc between swapping fighters.
 */
export function drawSwapTelegraph(
  ctx: CanvasRenderingContext2D,
  entities: readonly EntitySnapshot[],
  timeSec: number,
): void {
  for (let i = 0; i < entities.length; i++) {
    const ent = entities[i]!;
    if (!ent.alive) continue;
    const swapTimer = ent.flags.swapTimerMs ?? 0;
    if (swapTimer <= 0 || ent.swapTargetX === undefined || ent.swapTargetY === undefined) continue;

    const x1 = ent.x;
    const feet1 = ent.y + ent.height;
    const cy1 = ent.y + ent.height * 0.5;
    const x2 = ent.swapTargetX;
    const cy2 = ent.swapTargetY;

    // Locate partner entity near swap target for exact feet ring placement
    let feet2 = cy2 + 34;
    for (let j = 0; j < entities.length; j++) {
      const cand = entities[j]!;
      if (!cand.alive || cand.id === ent.id) continue;
      if (Math.hypot(cand.x - x2, cand.y + cand.height * 0.5 - cy2) < 90) {
        feet2 = cand.y + cand.height;
        break;
      }
    }

    const pulse = 0.78 + Math.sin(timeSec * 28) * 0.22;
    const ringPairs: ReadonlyArray<readonly [number, number, string, string]> = [
      [x1, feet1, '#ff4ee8', '#52f6ff'],
      [x2, feet2, '#52f6ff', '#ff4ee8'],
    ];

    ctx.save();
    for (const [rx, ry, cOuter, cInner] of ringPairs) {
      // Glowing floor teleport disc
      const disc = ctx.createRadialGradient(rx, ry, 4, rx, ry, 54 * pulse);
      disc.addColorStop(0, withAlpha(cInner, 0.52));
      disc.addColorStop(0.65, withAlpha(cOuter, 0.28));
      disc.addColorStop(1, withAlpha(cOuter, 0));
      ctx.fillStyle = disc;
      ctx.beginPath();
      ctx.ellipse(rx, ry, 54 * pulse, 15 * pulse, 0, 0, Math.PI * 2);
      ctx.fill();

      // Crackling concentric neon rings
      ctx.strokeStyle = cOuter;
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.ellipse(rx, ry, 46 * pulse, 11.5 * pulse, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([8, 6]);
      ctx.lineDashOffset = -timeSec * 65;
      ctx.beginPath();
      ctx.ellipse(rx, ry, 34, 8.5, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Lively dashed magenta-cyan arc connecting both fighters
    const midX = (x1 + x2) * 0.5;
    const midY = Math.min(cy1, cy2) - Math.max(54, Math.min(130, Math.abs(x2 - x1) * 0.22));
    ctx.strokeStyle = '#ff4ee8';
    ctx.lineWidth = 5;
    ctx.setLineDash([12, 10]);
    ctx.lineDashOffset = -timeSec * 140;
    ctx.beginPath();
    ctx.moveTo(x1, cy1);
    ctx.quadraticCurveTo(midX, midY, x2, cy2);
    ctx.stroke();

    ctx.strokeStyle = '#52f6ff';
    ctx.lineWidth = 2.4;
    ctx.lineDashOffset = timeSec * 140;
    ctx.stroke();
    ctx.setLineDash([]);

    // Traveling warp orb glint along arc
    const t = (timeSec * 3.2) % 1;
    const inv = 1 - t;
    const ox = inv * inv * x1 + 2 * inv * t * midX + t * t * x2;
    const oy = inv * inv * cy1 + 2 * inv * t * midY + t * t * cy2;
    drawFourPointGlint(ctx, ox, oy, 9, '#ffffff');
    ctx.restore();
  }
}

/**
 * Dreamy upward-floating golden & cyan star dust overlay during moon_bounce low-gravity party events.
 */
export function drawMoonBounceOverlay(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  groundY: number,
  timeSec: number,
): void {
  ctx.save();
  // Subtle buoyant cyan-indigo rim glow near bottom & top edges
  const rim = ctx.createLinearGradient(0, groundY - 120, 0, height);
  rim.addColorStop(0, 'rgba(94, 232, 255, 0)');
  rim.addColorStop(1, 'rgba(94, 232, 255, 0.12)');
  ctx.fillStyle = rim;
  ctx.fillRect(0, groundY - 120, width, height - (groundY - 120));

  for (let i = 0; i < 24; i++) {
    const speed = 34 + (i % 5) * 14;
    const life = ((timeSec * speed + i * 53) % (groundY + 40)) / (groundY + 40);
    const sx =
      ((hash01(i * 13.3 + 2.7) * width + Math.sin(timeSec * 1.4 + i) * 26) % width + width) % width;
    const sy = groundY + 12 - life * (groundY + 32);
    const alpha = Math.sin(life * Math.PI) * 0.72;
    const col = i % 2 === 0 ? withAlpha('#7bf6ff', alpha) : withAlpha('#ffe978', alpha);
    if (i % 3 === 0) {
      drawFourPointGlint(ctx, sx, sy, 3.6 + (i % 3) * 1.1, col);
    } else {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(sx, sy, 1.8 + (i % 3) * 0.9, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

const MORTAR_GRAVITY_BASE = 1350;

/**
 * Draws a real-time ground impact warning reticle + off-screen apex arrow for mortar bombs.
 */
export function drawMortarImpactMarker(
  ctx: CanvasRenderingContext2D,
  p: ProjectileSnapshot,
  groundY: number,
  timeSec: number,
): void {
  if (p.kind !== 'mortar') return;

  // Solve p.y + p.vy*t + 0.5*g*t^2 = groundY for positive impact time t.
  const g = MORTAR_GRAVITY_BASE * Math.max(0.2, p.gravityScale);
  const a = 0.5 * g;
  const b = p.vy;
  const c = p.y - groundY;
  const disc = b * b - 4 * a * c;
  if (disc >= 0) {
    const t = (-b + Math.sqrt(disc)) / (2 * a);
    if (t > 0 && t < 3.5) {
      const impactX = p.x + p.vx * t;
      const urgency = Math.max(0, Math.min(1, 1 - t / 1.6));
      const baseRx = Math.max(24, Math.min(125, p.blastRadius * 0.85));
      const ringRx = baseRx * (1.28 - urgency * 0.28);
      const pulse = 0.55 + Math.sin(timeSec * (14 + urgency * 18)) * 0.35;

      ctx.save();
      ctx.translate(impactX, groundY - 2);
      // Translucent blast zone fill
      ctx.beginPath();
      ctx.ellipse(0, 0, baseRx, 12, 0, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha('#ff5724', 0.14 + urgency * 0.18);
      ctx.fill();

      // Shrinking timing ring
      ctx.strokeStyle = withAlpha('#ff8c3a', 0.55 + urgency * 0.45);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(0, 0, ringRx, 12 * (1.28 - urgency * 0.28), 0, 0, Math.PI * 2);
      ctx.stroke();

      // Crisp inner crosshair
      ctx.strokeStyle = withAlpha('#ffe066', 0.75 * pulse + 0.2);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(-12, 0);
      ctx.lineTo(12, 0);
      ctx.moveTo(0, -6);
      ctx.lineTo(0, 6);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Off-screen high-arc indicator arrow pinned at top edge of world viewport.
  if (p.y < 12) {
    const pulseY = Math.sin(timeSec * 22) * 3;
    ctx.save();
    ctx.translate(p.x, 24 + pulseY);
    tracePolygon(ctx, [
      [-10, -10],
      [10, -10],
      [0, 6],
    ]);
    ctx.fillStyle = '#ff5e2b';
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff394';
    ctx.beginPath();
    ctx.arc(0, -4, 2.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
}

export function drawEntityWorldHud(
  ctx: CanvasRenderingContext2D,
  entity: EntitySnapshot,
  isPvp: boolean,
): void {
  if (!entity.alive) return;
  const cx = entity.x;
  // Dynamically lift world HP bar above actual hull + hatch + pilot helmet silhouette
  const hull = getHullById(entity.blueprint.hullId);
  const chassisExtra =
    entity.blueprint.chassisId === 'chassis_quad_leg' || entity.blueprint.chassisId === 'chassis_hover_jet'
      ? 30
      : 24;
  const hullTop = hull.id === 'hull_dome' ? 54 : hull.id === 'hull_bastion' ? 52 : hull.id === 'hull_spike' ? 42 : 38;
  const pilotHelmetHeight = 32;
  const sizeScale = entity.sizeScale ?? 1;
  const visualHeightAboveFeet = (chassisExtra + hullTop + pilotHelmetHeight) * sizeScale;
  const bottomY = entity.y + entity.height;
  const topY = Math.min(entity.y - 28 * sizeScale, bottomY - visualHeightAboveFeet - 16 * Math.max(0.85, sizeScale));
  const barW = entity.isPlayer || entity.team === 'p2' ? 68 : 54;
  const barH = 8;
  const ratio = entity.maxHp > 0 ? Math.max(0, Math.min(1, entity.hp / entity.maxHp)) : 0;

  ctx.save();
  // HP plate background
  traceRoundRect(ctx, cx - barW * 0.5, topY, barW, barH, 3);
  ctx.fillStyle = '#181310';
  ctx.fill();

  // Fill color differentiated cleanly by team
  const hpColor =
    entity.team === 'player'
      ? ratio > 0.35
        ? '#6de36b'
        : '#ff4b36'
      : entity.team === 'p2'
        ? ratio > 0.35
          ? '#56d8f5'
          : '#ff4b36'
        : '#ff8a30';
  if (ratio > 0) {
    traceRoundRect(ctx, cx - barW * 0.5 + 1.5, topY + 1.5, (barW - 3) * ratio, barH - 3, 2);
    ctx.fillStyle = hpColor;
    ctx.fill();
  }
  traceRoundRect(ctx, cx - barW * 0.5, topY, barW, barH, 3);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Milestone star pips (compact amber/cyan diamonds to the left of world HP bar)
  const milestoneCount = getActiveMilestoneCount(entity.blueprint);
  if (milestoneCount > 0) {
    const pipColors: string[] = [];
    for (const slot of UPGRADABLE_SLOTS) {
      const lv = getSlotUpgradeLevel(entity.blueprint, slot);
      if (lv >= 6) pipColors.push('#5ee8ff');
      else if (lv >= 3) pipColors.push('#ffd452');
    }
    const baseX = cx - barW * 0.5 - 7;
    const midY = topY + barH * 0.5;
    for (let i = 0; i < pipColors.length; i++) {
      const px = baseX - i * 8;
      ctx.beginPath();
      ctx.moveTo(px, midY - 4);
      ctx.lineTo(px + 3.6, midY);
      ctx.lineTo(px, midY + 4);
      ctx.lineTo(px - 3.6, midY);
      ctx.closePath();
      ctx.fillStyle = pipColors[i]!;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
  }

  // PVP fixed shield charge pips directly under world bar
  if (isPvp && entity.maxShieldCharges > 0) {
    const pipW = 12;
    const gap = 4;
    const totalW = entity.maxShieldCharges * pipW + (entity.maxShieldCharges - 1) * gap;
    const startX = cx - totalW * 0.5;
    for (let i = 0; i < entity.maxShieldCharges; i++) {
      const filled = i < entity.shieldCharges;
      ctx.fillStyle = filled ? '#6cf6ff' : '#2e2b29';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      traceRoundRect(ctx, startX + i * (pipW + gap), topY - 8, pipW, 5.5, 2);
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Draws a minimal diegetic world-space target arrow/light pillar during tutorial mode (no long prose).
 */
export function drawTutorialWorldBeacon(
  ctx: CanvasRenderingContext2D,
  snapshot: GameSnapshot,
  timeSec: number,
): void {
  const step = snapshot.tutorialStep;
  if (!step || step.completed) return;

  const player = snapshot.entities.find((e) => e.isPlayer && e.alive);
  if (!player) return;

  const id = step.id.toLowerCase();
  let targetX = player.x + 220;
  let targetY = snapshot.groundY;
  let beaconColor = '#ffbe38';

  if (id.includes('move') || id.includes('jump')) {
    const pad = snapshot.jumpPads?.[0];
    const plat = snapshot.platforms.find((p) => !p.broken && p.y < snapshot.groundY - 40);
    if (pad) {
      targetX = pad.x + pad.width * 0.5;
      targetY = pad.y;
    } else if (plat) {
      targetX = plat.x + plat.width * 0.5;
      targetY = plat.y;
    } else {
      targetX = Math.min(snapshot.worldWidth - 120, player.x + 210);
      targetY = snapshot.groundY;
    }
    beaconColor = '#63f7ff';
  } else if (id.includes('barrel')) {
    const barrel = snapshot.props?.find((pr) => pr.kind === 'barrel' && pr.alive);
    if (barrel) {
      targetX = barrel.x + barrel.width * 0.5;
      targetY = barrel.y;
    } else {
      targetX = Math.min(snapshot.worldWidth - 120, player.x + 220);
    }
    beaconColor = '#ff7024';
  } else if (id.includes('door') && snapshot.secretDoor && snapshot.secretDoor.active) {
    targetX = snapshot.secretDoor.x + snapshot.secretDoor.width * 0.5;
    targetY = snapshot.secretDoor.y;
    beaconColor = '#ffae38';
  } else if (
    id.includes('melee') ||
    id.includes('primary') ||
    id.includes('secondary') ||
    id.includes('overdrive') ||
    id.includes('attack')
  ) {
    const enemy = snapshot.entities.find((e) => !e.isPlayer && e.alive);
    const crate = snapshot.crates[0];
    if (enemy) {
      targetX = enemy.x;
      targetY = enemy.y;
      beaconColor = id.includes('overdrive') ? '#d56bff' : '#ff5926';
    } else if (crate) {
      targetX = crate.x;
      targetY = crate.y;
      beaconColor = '#ff9e38';
    } else if (id.includes('overdrive')) {
      targetX = player.x;
      targetY = player.y;
      beaconColor = '#d56bff';
    }
  } else if (id.includes('dash')) {
    targetX = player.x + player.facing * 92;
    targetY = player.y + 18;
    beaconColor = '#63f7ff';
  } else {
    targetX = player.x + 150;
    targetY = player.y;
    beaconColor = '#63f7ff';
  }

  const pulse = 0.55 + Math.sin(timeSec * 6.5) * 0.28;
  const bob = Math.sin(timeSec * 9) * 8;

  ctx.save();
  // Vertical translucent light pillar anchored at target
  const grad = ctx.createLinearGradient(targetX, targetY - 190, targetX, targetY + 12);
  grad.addColorStop(0, withAlpha(beaconColor, 0));
  grad.addColorStop(1, withAlpha(beaconColor, 0.26 * pulse));
  ctx.fillStyle = grad;
  ctx.fillRect(targetX - 24, targetY - 190, 48, 202);

  // Downward bouncing bold comic chevron arrow
  const ay = targetY - 68 + bob;
  tracePolygon(ctx, [
    [targetX - 18, ay - 22],
    [targetX + 18, ay - 22],
    [targetX + 18, ay - 4],
    [targetX + 26, ay - 4],
    [targetX, ay + 20],
    [targetX - 26, ay - 4],
    [targetX - 18, ay - 4],
  ]);
  ctx.fillStyle = beaconColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3.2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Compact key glyph cap inside/above arrow (zero descriptive text)
  if (step.keyHint) {
    const label = step.keyHint.trim();
    ctx.font = '900 13px "Arial Black", monospace';
    const textW = typeof ctx.measureText === 'function' ? ctx.measureText(label).width : label.length * 9;
    const boxW = Math.max(48, Math.ceil(textW) + 22);
    drawSteelPlate(ctx, targetX - boxW * 0.5, ay - 54, boxW, 24, '#1e1915', '#14100d', 5, 2.4, 0.2, beaconColor);
    ctx.fillStyle = '#fff9d6';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, targetX, ay - 41.5);
  }
  ctx.restore();
}

export function drawScreenOverlays(
  ctx: CanvasRenderingContext2D,
  snapshot: GameSnapshot,
  timeSec: number,
  reducedFlash = false,
): void {
  // Flashing comic GO! >>> arrow when zone is cleared
  if (snapshot.advanceArrowVisible && (snapshot.mode === 'pve' || snapshot.mode === 'tutorial') && !snapshot.isBossZone) {
    const pulse = Math.sin(timeSec * 10);
    if (reducedFlash || pulse > -0.45) {
      const ax = LOGICAL_WIDTH - 118 + (reducedFlash ? 0 : pulse * 10);
      const ay = 268;
      ctx.save();
      tracePolygon(ctx, [
        [ax - 44, ay - 22],
        [ax + 8, ay - 22],
        [ax + 8, ay - 38],
        [ax + 54, ay],
        [ax + 8, ay + 38],
        [ax + 8, ay + 22],
        [ax - 44, ay + 22],
      ]);
      ctx.fillStyle = '#ffbe2e';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 5;
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.fillStyle = INK;
      ctx.font = '900 28px "Arial Black", "Impact", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('GO!', ax - 6, ay + 1);
      ctx.restore();
    }
  }

  // Boss intro dramatic comic warning stripe banner
  if (snapshot.phase === 'boss_intro') {
    const barY = LOGICAL_HEIGHT * 0.36;
    ctx.save();
    ctx.fillStyle = 'rgba(18, 12, 10, 0.82)';
    ctx.fillRect(0, barY - 46, LOGICAL_WIDTH, 92);
    drawHazardStripes(ctx, 0, barY - 52, LOGICAL_WIDTH, 10, 14, '#ff5926', '#181210');
    drawHazardStripes(ctx, 0, barY + 42, LOGICAL_WIDTH, 10, 14, '#ff5926', '#181210');

    const blink = reducedFlash || Math.sin(timeSec * 18) > -0.35;
    if (blink) {
      ctx.fillStyle = '#ffdf5e';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 6;
      ctx.font = '900 40px "Arial Black", "Impact", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const label = snapshot.boss ? `WARNING · ${snapshot.boss.name}` : 'WARNING · BOSS';
      ctx.strokeText(label, LOGICAL_WIDTH * 0.5, barY + 2);
      ctx.fillText(label, LOGICAL_WIDTH * 0.5, barY + 2);
    }
    ctx.restore();
  }

  // Sudden death intense crimson edge vignette pulse
  if (snapshot.suddenDeath && (snapshot.phase === 'sudden_death' || snapshot.phase === 'playing')) {
    const pulse = reducedFlash ? 0.16 : 0.22 + Math.sin(timeSec * 12) * 0.12;
    const vg = ctx.createRadialGradient(
      LOGICAL_WIDTH * 0.5,
      LOGICAL_HEIGHT * 0.5,
      LOGICAL_WIDTH * 0.32,
      LOGICAL_WIDTH * 0.5,
      LOGICAL_HEIGHT * 0.5,
      LOGICAL_WIDTH * 0.62,
    );
    vg.addColorStop(0, 'rgba(255, 42, 24, 0)');
    vg.addColorStop(1, `rgba(255, 38, 22, ${pulse})`);
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
  }

  // Warm comic dust/vignette frame
  const edgeGrad = ctx.createRadialGradient(
    LOGICAL_WIDTH * 0.5,
    LOGICAL_HEIGHT * 0.48,
    LOGICAL_WIDTH * 0.38,
    LOGICAL_WIDTH * 0.5,
    LOGICAL_HEIGHT * 0.5,
    LOGICAL_WIDTH * 0.66,
  );
  edgeGrad.addColorStop(0, 'rgba(0,0,0,0)');
  edgeGrad.addColorStop(1, 'rgba(12,9,6,0.28)');
  ctx.fillStyle = edgeGrad;
  ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
}

export interface AimCrosshairOptions {
  firingPrimary?: boolean;
  firingSecondary?: boolean;
  shielding?: boolean;
  mortarPreview?: {
    originX: number;
    originY: number;
    cameraX: number;
    cameraY: number;
    groundY: number;
    gravityScale?: number;
    blastRadius?: number;
  };
}

/**
 * Draws the industrial comic-steel tactical aim crosshair plus optional dotted
 * high-arc trajectory preview when the active player has the siege mortar equipped.
 */
export function drawAimCrosshair(
  ctx: CanvasRenderingContext2D,
  screenX: number,
  screenY: number,
  timeSec: number,
  opts: AimCrosshairOptions = {},
): void {
  const { firingPrimary = false, firingSecondary = false, shielding = false, mortarPreview } = opts;

  // Optional mortar parabolic arc preview dots & dashed landing ellipse
  if (mortarPreview) {
    const gScale = mortarPreview.gravityScale ?? 1.35;
    const g = MORTAR_GRAVITY_BASE * gScale;
    const worldAimX = screenX + mortarPreview.cameraX;
    const worldAimY = screenY + mortarPreview.cameraY;
    const rawDx = worldAimX - mortarPreview.originX;
    const dir: 1 | -1 = Math.abs(rawDx) > 8 ? (rawDx >= 0 ? 1 : -1) : 1;
    const clampedAbsDx = Math.max(95, Math.min(740, Math.abs(rawDx)));
    const dx = dir * clampedAbsDx;
    const approxAngle = dir === 1 ? -0.95 : Math.PI + 0.95;
    const muzzleX = mortarPreview.originX + Math.cos(approxAngle) * 34;
    const muzzleY = mortarPreview.originY + Math.sin(approxAngle) * 34;
    const targetY = Math.max(140, Math.min(mortarPreview.groundY, worldAimY));
    const flightTime = Math.max(0.68, Math.min(1.18, 0.64 + clampedAbsDx / 1350));
    const vx = dx / flightTime;
    const vy = Math.max(
      -1220,
      Math.min(-520, (targetY - muzzleY - 0.5 * g * flightTime * flightTime) / flightTime),
    );

    ctx.save();
    for (let i = 1; i <= 8; i++) {
      const frac = i / 9;
      const t = flightTime * frac;
      const px = muzzleX + vx * t - mortarPreview.cameraX;
      const py = muzzleY + vy * t + 0.5 * g * t * t - mortarPreview.cameraY;
      if (px < -10 || px > LOGICAL_WIDTH + 10 || py < -12 || py > LOGICAL_HEIGHT + 12) continue;
      const r = 3.6 - frac * 1.1;
      const alpha = 0.72 - frac * 0.34;
      ctx.beginPath();
      ctx.arc(px, py, r + 1.2, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(INK, alpha * 0.75);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha('#ff9e3d', alpha);
      ctx.fill();
    }

    // Dashed landing blast zone preview on groundY
    const disc = vy * vy - 4 * (0.5 * g) * (muzzleY - mortarPreview.groundY);
    if (disc >= 0) {
      const hitT = (-vy + Math.sqrt(disc)) / g;
      if (hitT > 0 && hitT < 3.5) {
        const landX = muzzleX + vx * hitT - mortarPreview.cameraX;
        const landY = mortarPreview.groundY - mortarPreview.cameraY - 2;
        const rx = Math.max(24, Math.min(125, (mortarPreview.blastRadius ?? 112) * 0.85));
        ctx.save();
        ctx.setLineDash([7, 5]);
        ctx.lineDashOffset = -timeSec * 18;
        ctx.strokeStyle = withAlpha('#ff7034', 0.62);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(landX, landY, rx, 11, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // Industrial comic-steel tactical crosshair
  const gap = firingPrimary ? 10 : 6.5;
  const tickLen = firingPrimary ? 9.5 : 7.5;
  const ringR = firingPrimary ? 16 : 12.5;
  const mainColor = firingPrimary ? '#ff8e3c' : firingSecondary ? '#ffd666' : '#f7b93e';

  ctx.save();
  ctx.translate(screenX, screenY);

  // Subtle pulse halo when firing secondary or raising shield
  if (firingSecondary || shielding) {
    const pulseR = ringR + 4 + Math.sin(timeSec * 20) * 2.5;
    ctx.beginPath();
    ctx.arc(0, 0, pulseR, 0, Math.PI * 2);
    ctx.strokeStyle = withAlpha(shielding ? '#5ee3ff' : '#ff6b35', 0.72);
    ctx.lineWidth = 2.6;
    ctx.stroke();
  }

  // Outer reticle ring (dark ink rim + amber core)
  ctx.beginPath();
  ctx.arc(0, 0, ringR, 0, Math.PI * 2);
  ctx.strokeStyle = withAlpha(INK, 0.82);
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.strokeStyle = withAlpha(mainColor, 0.88);
  ctx.lineWidth = 1.8;
  ctx.stroke();

  // 4-way crosshair ticks
  ctx.lineCap = 'round';
  const drawTicks = (stroke: string, width: number) => {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(gap, 0);
    ctx.lineTo(gap + tickLen, 0);
    ctx.moveTo(-gap, 0);
    ctx.lineTo(-(gap + tickLen), 0);
    ctx.moveTo(0, gap);
    ctx.lineTo(0, gap + tickLen);
    ctx.moveTo(0, -gap);
    ctx.lineTo(0, -(gap + tickLen));
    ctx.stroke();
  };
  drawTicks(INK, 4.6);
  drawTicks(mainColor, 2.2);

  // Central ink-rimmed dot
  ctx.beginPath();
  ctx.arc(0, 0, 3.3, 0, Math.PI * 2);
  ctx.fillStyle = INK;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, 0, 2, 0, Math.PI * 2);
  ctx.fillStyle = '#fff3c4';
  ctx.fill();

  ctx.restore();
}
