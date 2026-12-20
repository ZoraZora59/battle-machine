import {
  getHullById,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  type CrateSnapshot,
  type EntitySnapshot,
  type GameSnapshot,
  type HazardSnapshot,
  type PickupSnapshot,
  type PlatformDef,
  type ProjectileSnapshot,
  type SecretDoorSnapshot,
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
): void {
  const isFoundry = themeKey.includes('foundry');
  const isFortress = themeKey.includes('fortress');
  const isArena = themeKey.includes('arena') || themeKey.includes('pit') || themeKey.includes('dock');

  // Atmospheric gradient sky
  const skyGrad = ctx.createLinearGradient(0, 0, 0, groundY);
  if (isFoundry) {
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
  ctx.fillRect(0, 0, width, height);

  // Far parallax smoke plumes / storm clouds (world-indexed to prevent scroll flicker!)
  const farSpan = 210;
  const farStartIdx = Math.floor((cameraX * 0.14) / farSpan) - 2;
  const farEndIdx = farStartIdx + Math.ceil(width / farSpan) + 5;
  ctx.save();
  for (let i = farStartIdx; i <= farEndIdx; i++) {
    const x = Math.round(i * farSpan - cameraX * 0.14);
    const cloudY = 95 + hash01(i * 1.37 + 11.3) * 90;
    const cloudColor = isFoundry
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
  const midSpan = isFortress ? 260 : 180;
  const midStartIdx = Math.floor((cameraX * 0.32) / midSpan) - 2;
  const midEndIdx = midStartIdx + Math.ceil(width / midSpan) + 4;
  if (isFoundry) {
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
  const isFoundry = themeKey.includes('foundry') || themeKey.includes('furnace');
  const isFortress = themeKey.includes('fortress') || themeKey.includes('dock');
  const isArena = themeKey.includes('arena') || themeKey.includes('pit') || themeKey.includes('dock') || themeKey.includes('furnace');

  ctx.save();
  if (isArena) {
    // Sweeping industrial arena spotlights
    for (let i = 0; i < 2; i++) {
      const lx = width * (i === 0 ? 0.16 : 0.84);
      const sway = Math.sin(timeSec * 0.85 + i * 2.4) * 140 + (i === 0 ? 110 : -110);
      const sg = ctx.createLinearGradient(lx, 0, lx + sway, groundY);
      const beamCol = isFortress ? '170, 232, 255' : isFoundry ? '255, 190, 110' : '255, 226, 154';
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

  if (isFoundry) {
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
): void {
  const img = cache.get(bgArt);
  if (!img) {
    ctx.save();
    ctx.translate(shakeX, shakeY);
    drawProceduralBackground(ctx, bgArt, width, height, groundY, cameraX, timeSec, skyTint);
    drawAtmosphereOverlay(ctx, bgArt, width, height, groundY, timeSec, cameraX);
    ctx.restore();
    return;
  }

  // 1.035x overscan scale + synced camera shake eliminates black border gaps & ground line tearing!
  const overscan = 1.035;
  const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight) * overscan;
  const drawW = Math.ceil(img.naturalWidth * scale);
  const drawH = Math.ceil(img.naturalHeight * scale);
  const offsetY = Math.round((height - drawH) * 0.5 + shakeY);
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
  const scrim = ctx.createLinearGradient(0, 0, 0, groundY);
  scrim.addColorStop(0, 'rgba(18, 14, 10, 0.14)');
  scrim.addColorStop(1, 'rgba(18, 14, 10, 0.28)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, width, groundY);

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

export function drawPlatform(ctx: CanvasRenderingContext2D, p: PlatformDef): void {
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
  } else {
    drawSteelPlate(ctx, x, y, width, height, '#7a7e7b', '#3e4240', 4, 2.8, 0.32);
  }

  // Crisp yellow-black hazard trim strip on top leading edges for instant one-way readability
  drawHazardStripes(ctx, x + 3, y + 2, 22, 6, 4, '#f2b138', '#1e1915');
  drawHazardStripes(ctx, x + width - 25, y + 2, 22, 6, 4, '#f2b138', '#1e1915');
  drawRivetRow(ctx, x + 34, y + height * 0.55, x + width - 34, y + height * 0.55, Math.max(2, Math.floor(width / 56)), 1.9);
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

export function drawCrate(ctx: CanvasRenderingContext2D, c: CrateSnapshot): void {
  const { y, width: w, height: h } = c;
  const x = c.x - w * 0.5;
  const hpRatio = c.maxHp > 0 ? Math.max(0, Math.min(1, c.hp / c.maxHp)) : 1;
  ctx.save();
  // Base wooden military crate with riveted steel corner brackets
  drawSteelPlate(ctx, x, y, w, h, c.hitFlash > 0.1 ? '#fff2cc' : '#a87b3d', c.hitFlash > 0.1 ? '#ffd880' : '#63431e', 4, 2.8, 0.28);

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
  for (const [cx, cy] of [
    [x, y],
    [x + w - 9, y],
    [x, y + h - 9],
    [x + w - 9, y + h - 9],
  ]) {
    ctx.fillRect(cx!, cy!, 9, 9);
    ctx.strokeRect(cx!, cy!, 9, 9);
  }

  // Progressive splinter cracks when damaged
  if (hpRatio < 0.85) {
    drawDamageCracks(ctx, x + w * 0.5, y + h * 0.5, Math.min(w, h) * 0.48, 1 - hpRatio + 0.15, Math.round(c.x + c.y), true);
  }

  // Bold hand-drawn drop icon medallion (no ASCII/emoji!)
  if (c.dropHint && c.dropHint !== 'mystery') {
    const iconColor =
      c.dropHint === 'repair'
        ? '#7ef58a'
        : c.dropHint === 'ammo'
          ? '#ffd447'
          : c.dropHint === 'overcharge'
            ? '#ff7d2a'
            : c.dropHint === 'rapid_fire'
              ? '#6cf6ff'
              : '#e6c563';
    ctx.fillStyle = INK;
    ctx.beginPath();
    ctx.arc(x + w * 0.5, y + h * 0.5, 10.5, 0, Math.PI * 2);
    ctx.fill();
    drawIndustrialIcon(ctx, c.dropHint, x + w * 0.5, y + h * 0.5, 7.5, iconColor);
  }
  ctx.restore();
}

export function drawPickup(ctx: CanvasRenderingContext2D, p: PickupSnapshot, timeSec: number): void {
  const by = p.y + Math.sin(timeSec * 5 + p.bobPhase) * 5;
  const r = Math.max(12, p.radius);
  const color =
    p.kind === 'repair'
      ? '#62e879'
      : p.kind === 'ammo'
        ? '#ffc93b'
        : p.kind === 'overcharge'
          ? '#ff7829'
          : p.kind === 'rapid_fire'
            ? '#59e8ff'
            : '#f0cf5b';

  ctx.save();
  if (p.lifeRatio < 0.25 && Math.sin(timeSec * 22) > 0) {
    ctx.globalAlpha = 0.45;
  }

  const glow = ctx.createRadialGradient(p.x, by, 2, p.x, by, r * 1.9);
  glow.addColorStop(0, withAlpha(color, 0.55));
  glow.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(p.x, by, r * 1.9, 0, Math.PI * 2);
  ctx.fill();

  ctx.beginPath();
  ctx.arc(p.x, by, r, 0, Math.PI * 2);
  ctx.fillStyle = '#251e18';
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
    ctx.strokeStyle = withAlpha(p.kind === 'rail' ? '#6be7ff' : p.color, 0.45);
    ctx.lineWidth = Math.max(2, p.radius * 0.9);
    ctx.lineCap = 'round';
    ctx.beginPath();
    p.trail.forEach((pt, idx) => {
      if (idx === 0) ctx.moveTo(pt.x, pt.y);
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.angle);

  switch (p.kind) {
    case 'shell': {
      // Heavy riveted artillery shell
      traceRoundRect(ctx, -p.radius * 1.4, -p.radius * 0.72, p.radius * 2.8, p.radius * 1.44, p.radius * 0.6);
      ctx.fillStyle = p.color;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.fillStyle = '#fff5b8';
      ctx.beginPath();
      ctx.arc(-p.radius * 1.2, 0, p.radius * 0.42, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'bullet': {
      // Stretched golden tracer slug
      traceRoundRect(ctx, -10, -3.2, 20, 6.4, 3);
      ctx.fillStyle = '#ffe975';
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
      // Chunky finned aerial bomb with glowing fuse
      tracePolygon(ctx, [
        [-p.radius * 1.4, -p.radius * 0.9],
        [-p.radius * 0.7, 0],
        [-p.radius * 1.4, p.radius * 0.9],
      ]);
      ctx.fillStyle = '#52493f';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.beginPath();
      ctx.ellipse(0, 0, p.radius * 1.15, p.radius * 0.92, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#3d3731';
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#ff6d24';
      ctx.beginPath();
      ctx.arc(p.radius * 0.6, 0, p.radius * 0.42, 0, Math.PI * 2);
      ctx.fill();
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
  }
  ctx.restore();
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
  const visualHeightAboveFeet = chassisExtra + hullTop + pilotHelmetHeight;
  const bottomY = entity.y + entity.height;
  const topY = Math.min(entity.y - 28, bottomY - visualHeightAboveFeet - 16);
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

export function drawScreenOverlays(
  ctx: CanvasRenderingContext2D,
  snapshot: GameSnapshot,
  timeSec: number,
): void {
  // Flashing comic GO! >>> arrow when zone is cleared
  if (snapshot.advanceArrowVisible && snapshot.mode === 'pve' && !snapshot.isBossZone) {
    const pulse = Math.sin(timeSec * 10);
    if (pulse > -0.45) {
      const ax = LOGICAL_WIDTH - 118 + pulse * 10;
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

    const blink = Math.sin(timeSec * 18) > -0.35;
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
    const pulse = 0.22 + Math.sin(timeSec * 12) * 0.12;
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
