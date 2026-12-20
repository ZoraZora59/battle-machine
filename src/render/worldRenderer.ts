import {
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
  drawHazardStripes,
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

export class AssetImageCache {
  private basePath = '';
  private images = new Map<string, HTMLImageElement | null>();
  private loading = new Set<string>();

  setBasePath(basePath: string): void {
    this.basePath = basePath.replace(/\/+$/, '');
  }

  private resolveUrl(url: string): string {
    if (!this.basePath) return url;
    if (/^(https?:|data:|blob:)/.test(url)) return url;
    if (url.startsWith('/')) return `${this.basePath}${url}`;
    return `${this.basePath}/${url}`;
  }

  preload(urls: readonly string[]): Promise<void> {
    if (typeof Image === 'undefined') return Promise.resolve();
    const tasks = urls.map((url) => this.loadOne(url));
    return Promise.allSettled(tasks).then(() => undefined);
  }

  private loadOne(url: string): Promise<void> {
    if (this.images.has(url) || this.loading.has(url)) {
      return Promise.resolve();
    }
    this.loading.add(url);
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        this.loading.delete(url);
        this.images.set(url, img);
        resolve();
      };
      img.onerror = () => {
        this.loading.delete(url);
        this.images.set(url, null);
        resolve();
      };
      img.src = this.resolveUrl(url);
    });
  }

  get(url: string): HTMLImageElement | null {
    if (!url) return null;
    if (!this.images.has(url) && !this.loading.has(url) && typeof Image !== 'undefined') {
      void this.loadOne(url);
    }
    const img = this.images.get(url);
    if (img && img.complete && img.naturalWidth > 0) {
      return img;
    }
    return null;
  }

  clear(): void {
    this.images.clear();
    this.loading.clear();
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

  // Far parallax smoke plumes / storm clouds
  const farScroll = -((cameraX * 0.14) % 420);
  ctx.save();
  for (let x = farScroll - 420; x < width + 420; x += 210) {
    const cloudY = 95 + hash01(x * 0.01) * 90;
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

  // Midground architecture by theme
  const midScroll = -((cameraX * 0.32) % 360);
  if (isFoundry) {
    // Massive steel columns, hanging chains & molten slag glow
    for (let x = midScroll - 360; x < width + 360; x += 180) {
      ctx.fillStyle = '#2d1c17';
      ctx.fillRect(x + 20, 0, 38, groundY);
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.strokeRect(x + 20, 0, 38, groundY);
      // Molten vat glow band behind columns
      const glow = 0.25 + Math.sin(timeSec * 3 + x) * 0.08;
      ctx.fillStyle = `rgba(255, 118, 36, ${glow})`;
      ctx.fillRect(x + 76, groundY - 96, 86, 96);
      // Hanging crane chain
      ctx.strokeStyle = '#1b1411';
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 6]);
      ctx.beginPath();
      ctx.moveTo(x + 118, 0);
      ctx.lineTo(x + 118, 220 + Math.sin(timeSec * 0.9 + x) * 6);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  } else if (isFortress) {
    // Radar towers, turbine fans & distant lightning flashes
    if (Math.sin(timeSec * 0.7) > 0.96) {
      ctx.fillStyle = 'rgba(180, 232, 255, 0.16)';
      ctx.fillRect(0, 0, width, groundY);
    }
    for (let x = midScroll - 360; x < width + 360; x += 260) {
      ctx.fillStyle = '#22313f';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.fillRect(x + 28, groundY - 320, 96, 320);
      ctx.strokeRect(x + 28, groundY - 320, 96, 320);
      // Giant slow fan wheel
      ctx.save();
      ctx.translate(x + 188, groundY - 190);
      ctx.rotate(timeSec * 0.55);
      ctx.strokeStyle = '#182430';
      ctx.lineWidth = 8;
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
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

    // Giant rotating arena gears in back wall
    drawSerratedWheel(ctx, width * 0.22, groundY - 175, 118, 12, timeSec * 0.2, '#3d342d', '#241e1a', 3, 14);
    drawSerratedWheel(ctx, width * 0.78, groundY - 185, 132, 14, -timeSec * 0.16, '#3b322b', '#221c18', 3, 15);

    // Bleacher steel girders & chain-link cage cross-hatch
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

    for (let x = midScroll - 360; x < width + 360; x += 180) {
      const idx = Math.floor((x - midScroll) / 180);
      const bh = 180 + (Math.abs(idx * 53) % 140);
      const bw = 112 + (Math.abs(idx * 29) % 44);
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

      // Broken dark windows
      ctx.fillStyle = '#2d2620';
      for (let wy = groundY - bh + 48; wy < groundY - 56; wy += 36) {
        for (let wx = x + 16; wx < x + bw - 28; wx += 30) {
          ctx.fillRect(wx, wy, 16, 22);
        }
      }
    }
  }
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
): void {
  const img = cache.get(bgArt);
  if (!img) {
    drawProceduralBackground(ctx, bgArt, width, height, groundY, cameraX, timeSec, skyTint);
    return;
  }

  // Cover-scale image to logical height & seamlessly mirror-tile horizontally for parallax scrolling
  const scale = Math.max(width / img.naturalWidth, height / img.naturalHeight);
  const drawW = Math.ceil(img.naturalWidth * scale);
  const drawH = Math.ceil(img.naturalHeight * scale);
  const offsetY = Math.round((height - drawH) * 0.5);
  const period = drawW * 2;
  const scroll = ((cameraX * parallaxFactor) % period + period) % period;

  ctx.save();
  for (let start = -scroll - drawW; start < width + drawW; start += drawW) {
    const tileIdx = Math.round((start + scroll) / drawW);
    const flipped = Math.abs(tileIdx) % 2 === 1;
    if (flipped) {
      ctx.save();
      ctx.translate(start + drawW, offsetY);
      ctx.scale(-1, 1);
      ctx.drawImage(img, 0, 0, drawW, drawH);
      ctx.restore();
    } else {
      ctx.drawImage(img, start, offsetY, drawW, drawH);
    }
  }

  // Subtle atmospheric darkening scrim so bold ink foreground vehicles pop effortlessly
  const scrim = ctx.createLinearGradient(0, 0, 0, groundY);
  scrim.addColorStop(0, 'rgba(18, 14, 10, 0.14)');
  scrim.addColorStop(1, 'rgba(18, 14, 10, 0.28)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, 0, width, groundY);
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
      // Recessed trench
      ctx.fillStyle = '#14100d';
      ctx.fillRect(h.x, h.y + 4, h.width, h.height);
      const bladeCount = Math.max(2, Math.round(h.width / 46));
      for (let i = 0; i < bladeCount; i++) {
        const bx = h.x + ((i + 0.5) / bladeCount) * h.width;
        drawSerratedWheel(ctx, bx, h.y + 10, 20, 10, timeSec * 12 + i, '#d4d6d2', '#524b44', 2.4, 7);
      }
      drawHazardStripes(ctx, h.x - 10, h.y + 12, 12, 10, 3);
      drawHazardStripes(ctx, h.x + h.width - 2, h.y + 12, 12, 10, 3);
      break;
    }
    case 'lava_vent': {
      drawSteelPlate(ctx, h.x - 6, h.y + 6, h.width + 12, h.height, '#3d241c', '#1c100c', 3, 2.5, 0.15);
      if (h.active) {
        const g = ctx.createLinearGradient(0, h.y - 42, 0, h.y + 10);
        g.addColorStop(0, 'rgba(255, 86, 20, 0)');
        g.addColorStop(0.6, '#ff681c');
        g.addColorStop(1, '#fff08a');
        ctx.fillStyle = g;
        ctx.fillRect(h.x + 4, h.y - 42, h.width - 8, 52);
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
      // Floor vent nozzle
      drawSteelPlate(ctx, h.x, h.y + h.height - 14, h.width, 16, '#5e5a54', '#2e2a26', 3, 2.4, 0.25);
      if (h.active) {
        const alpha = 0.72 + Math.sin(timeSec * 30) * 0.18;
        ctx.fillStyle = `rgba(240, 245, 248, ${alpha})`;
        ctx.strokeStyle = withAlpha('#2c3033', 0.45);
        ctx.lineWidth = 2;
        for (let i = 0; i < 4; i++) {
          const py = h.y + h.height - 18 - i * (h.height * 0.24);
          const pr = h.width * (0.36 + (i * 0.12)) + Math.sin(timeSec * 22 + i) * 4;
          ctx.beginPath();
          ctx.arc(h.x + h.width * 0.5, py, pr, 0, Math.PI * 2);
          ctx.fill();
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

export function drawCrate(ctx: CanvasRenderingContext2D, c: CrateSnapshot): void {
  const { y, width: w, height: h } = c;
  const x = c.x - w * 0.5;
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

  // Subtle drop icon stencil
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
    ctx.arc(x + w * 0.5, y + h * 0.5, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = iconColor;
    ctx.font = '900 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const glyph =
      c.dropHint === 'repair'
        ? '+'
        : c.dropHint === 'ammo'
          ? 'A'
          : c.dropHint === 'overcharge'
            ? '!'
            : c.dropHint === 'rapid_fire'
              ? '»'
              : '$';
    ctx.fillText(glyph, x + w * 0.5, y + h * 0.5 + 0.5);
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
  // Blink when expiring
  if (p.lifeRatio < 0.25 && Math.sin(timeSec * 22) > 0) {
    ctx.globalAlpha = 0.45;
  }

  // Halo glow
  const glow = ctx.createRadialGradient(p.x, by, 2, p.x, by, r * 1.9);
  glow.addColorStop(0, withAlpha(color, 0.55));
  glow.addColorStop(1, withAlpha(color, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(p.x, by, r * 1.9, 0, Math.PI * 2);
  ctx.fill();

  // Heavy icon medallion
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

  ctx.fillStyle = color;
  ctx.font = '900 13px "Arial Black", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const symbol =
    p.kind === 'repair'
      ? '+'
      : p.kind === 'ammo'
        ? 'AM'
        : p.kind === 'overcharge'
          ? '⚡'
          : p.kind === 'rapid_fire'
            ? '»'
            : '⚙';
  ctx.fillText(symbol, p.x, by + 0.5);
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
  // Left leaf
  drawSteelPlate(ctx, x + 4, y + 10, doorHalf - slideOffset, h - 10, '#787064', '#403a33', 2, 2.6, 0.25);
  // Right leaf
  drawSteelPlate(ctx, x + 4 + doorHalf + slideOffset, y + 10, doorHalf - slideOffset, h - 10, '#787064', '#403a33', 2, 2.6, 0.25);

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

export function drawProjectile(ctx: CanvasRenderingContext2D, p: ProjectileSnapshot, timeSec: number): void {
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
      // Exhaust flame
      tracePolygon(ctx, [
        [-14, -4],
        [-24 - Math.random() * 8, 0],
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
  const topY = entity.y - 26;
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
