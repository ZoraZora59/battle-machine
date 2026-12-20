import {
  EMBLEM_GRID_SIZE,
  type EmblemConfig,
  type EmblemIcon,
  type EmblemShape,
} from '@shared/index';
import { INK, shadeColor, tracePolygon, traceRoundRect } from './drawUtils';

const CACHE_SIZE = 128;
const MAX_CACHE_ENTRIES = 64;

const emblemCache = new Map<string, HTMLCanvasElement>();

function hashPixelGrid(grid: readonly string[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let nonEmpty = 0;
  for (let i = 0; i < grid.length; i++) {
    const cell = grid[i];
    if (!cell) continue;
    nonEmpty += 1;
    h1 ^= i + 1;
    h1 = Math.imul(h1, 0x01000193);
    for (let c = 0; c < cell.length; c++) {
      const code = cell.charCodeAt(c);
      h1 ^= code;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= code + ((i & 0xff) << 3);
      h2 = Math.imul(h2, 0x85ebca6b);
    }
  }
  if (nonEmpty === 0) return '0';
  return `${nonEmpty}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function getEmblemCacheKey(emblem: EmblemConfig): string {
  const gridSig = emblem.mode === 'vector' ? 'v' : hashPixelGrid(emblem.pixelGrid);
  return `${emblem.mode}|${emblem.shape}|${emblem.icon}|${emblem.bgColor}|${emblem.fgColor}|${emblem.accentColor}|${emblem.borderColor}|${emblem.code}|${gridSig}`;
}

function createOffscreenCanvas(width: number, height: number): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

function traceEmblemShape(
  ctx: CanvasRenderingContext2D,
  shape: EmblemShape,
  cx: number,
  cy: number,
  r: number,
): void {
  switch (shape) {
    case 'circle':
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.closePath();
      break;
    case 'hex': {
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < 6; i++) {
        const a = (Math.PI / 3) * i - Math.PI / 2;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
      }
      tracePolygon(ctx, pts);
      break;
    }
    case 'diamond':
      tracePolygon(ctx, [
        [cx, cy - r],
        [cx + r * 0.92, cy],
        [cx, cy + r],
        [cx - r * 0.92, cy],
      ]);
      break;
    case 'chevron':
      tracePolygon(ctx, [
        [cx - r * 0.88, cy - r * 0.82],
        [cx + r * 0.88, cy - r * 0.82],
        [cx + r * 0.88, cy + r * 0.16],
        [cx, cy + r * 0.98],
        [cx - r * 0.88, cy + r * 0.16],
      ]);
      break;
    case 'banner':
      tracePolygon(ctx, [
        [cx - r * 0.82, cy - r * 0.92],
        [cx + r * 0.82, cy - r * 0.92],
        [cx + r * 0.82, cy + r * 0.92],
        [cx, cy + r * 0.56],
        [cx - r * 0.82, cy + r * 0.92],
      ]);
      break;
    case 'shield':
    default: {
      ctx.beginPath();
      ctx.moveTo(cx - r * 0.84, cy - r * 0.82);
      ctx.quadraticCurveTo(cx, cy - r * 1.0, cx + r * 0.84, cy - r * 0.82);
      ctx.lineTo(cx + r * 0.78, cy + r * 0.08);
      ctx.quadraticCurveTo(cx + r * 0.62, cy + r * 0.7, cx, cy + r * 0.98);
      ctx.quadraticCurveTo(cx - r * 0.62, cy + r * 0.7, cx - r * 0.78, cy + r * 0.08);
      ctx.closePath();
      break;
    }
  }
}

function drawVectorIcon(
  ctx: CanvasRenderingContext2D,
  icon: EmblemIcon,
  cx: number,
  cy: number,
  r: number,
  fg: string,
  accent: string,
  border: string,
): void {
  if (icon === 'none') return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = border || INK;
  ctx.lineWidth = Math.max(2, r * 0.085);

  switch (icon) {
    case 'gear': {
      const teeth = 8;
      ctx.beginPath();
      for (let i = 0; i < teeth; i++) {
        const a0 = (i / teeth) * Math.PI * 2;
        const a1 = ((i + 0.25) / teeth) * Math.PI * 2;
        const a2 = ((i + 0.52) / teeth) * Math.PI * 2;
        const a3 = ((i + 0.77) / teeth) * Math.PI * 2;
        const inner = r * 0.66;
        const outer = r * 0.94;
        if (i === 0) ctx.moveTo(Math.cos(a0) * inner, Math.sin(a0) * inner);
        else ctx.lineTo(Math.cos(a0) * inner, Math.sin(a0) * inner);
        ctx.lineTo(Math.cos(a1) * outer, Math.sin(a1) * outer);
        ctx.lineTo(Math.cos(a2) * outer, Math.sin(a2) * outer);
        ctx.lineTo(Math.cos(a3) * inner, Math.sin(a3) * inner);
      }
      ctx.closePath();
      ctx.fillStyle = fg;
      ctx.fill();
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'skull': {
      ctx.beginPath();
      ctx.arc(0, -r * 0.14, r * 0.58, Math.PI * 0.85, Math.PI * 0.15, false);
      ctx.lineTo(r * 0.42, r * 0.62);
      ctx.lineTo(-r * 0.42, r * 0.62);
      ctx.closePath();
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = border || INK;
      ctx.beginPath();
      ctx.ellipse(-r * 0.23, -r * 0.08, r * 0.16, r * 0.19, 0, 0, Math.PI * 2);
      ctx.ellipse(r * 0.23, -r * 0.08, r * 0.16, r * 0.19, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(0, r * 0.1);
      ctx.lineTo(-r * 0.09, r * 0.28);
      ctx.lineTo(r * 0.09, r * 0.28);
      ctx.closePath();
      ctx.fill();
      for (const tx of [-0.2, 0, 0.2]) {
        ctx.fillRect(r * tx - r * 0.035, r * 0.4, r * 0.07, r * 0.22);
      }
      break;
    }
    case 'bolt': {
      tracePolygon(ctx, [
        [r * 0.14, -r * 0.92],
        [-r * 0.56, r * 0.08],
        [-r * 0.02, r * 0.08],
        [-r * 0.2, r * 0.92],
        [r * 0.58, -r * 0.16],
        [r * 0.04, -r * 0.16],
      ]);
      ctx.fillStyle = fg;
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'star': {
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < 10; i++) {
        const a = (i * Math.PI) / 5 - Math.PI / 2;
        const rad = i % 2 === 0 ? r * 0.92 : r * 0.4;
        pts.push([Math.cos(a) * rad, Math.sin(a) * rad]);
      }
      tracePolygon(ctx, pts);
      ctx.fillStyle = fg;
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'saw': {
      const teeth = 10;
      ctx.beginPath();
      for (let i = 0; i < teeth; i++) {
        const a0 = (i / teeth) * Math.PI * 2;
        const a1 = ((i + 0.48) / teeth) * Math.PI * 2;
        const a2 = ((i + 0.85) / teeth) * Math.PI * 2;
        if (i === 0) ctx.moveTo(Math.cos(a0) * r * 0.62, Math.sin(a0) * r * 0.62);
        else ctx.lineTo(Math.cos(a0) * r * 0.62, Math.sin(a0) * r * 0.62);
        ctx.lineTo(Math.cos(a1) * r * 0.96, Math.sin(a1) * r * 0.96);
        ctx.lineTo(Math.cos(a2) * r * 0.62, Math.sin(a2) * r * 0.62);
      }
      ctx.closePath();
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.25, 0, Math.PI * 2);
      ctx.fillStyle = fg;
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'fist': {
      ctx.fillStyle = fg;
      traceRoundRect(ctx, -r * 0.56, -r * 0.48, r * 1.12, r * 0.88, r * 0.18);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accent;
      traceRoundRect(ctx, -r * 0.36, r * 0.38, r * 0.72, r * 0.4, r * 0.1);
      ctx.fill();
      ctx.stroke();
      for (const fx of [-0.28, 0, 0.28]) {
        ctx.beginPath();
        ctx.moveTo(fx * r, -r * 0.44);
        ctx.lineTo(fx * r, -r * 0.04);
        ctx.stroke();
      }
      break;
    }
    case 'crosshair': {
      ctx.strokeStyle = fg;
      ctx.lineWidth = r * 0.14;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-r * 0.92, 0);
      ctx.lineTo(r * 0.92, 0);
      ctx.moveTo(0, -r * 0.92);
      ctx.lineTo(0, r * 0.92);
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.18, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'flame': {
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.95);
      ctx.quadraticCurveTo(r * 0.48, -r * 0.25, r * 0.62, r * 0.18);
      ctx.quadraticCurveTo(r * 0.62, r * 0.85, 0, r * 0.85);
      ctx.quadraticCurveTo(-r * 0.62, r * 0.85, -r * 0.62, r * 0.18);
      ctx.quadraticCurveTo(-r * 0.4, -r * 0.3, -r * 0.12, -r * 0.52);
      ctx.quadraticCurveTo(-r * 0.18, -r * 0.18, 0, -r * 0.95);
      ctx.closePath();
      ctx.fillStyle = fg;
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, r * 0.36, r * 0.28, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      break;
    }
    case 'anvil': {
      tracePolygon(ctx, [
        [-r * 0.82, -r * 0.4],
        [r * 0.68, -r * 0.4],
        [r * 0.9, -r * 0.12],
        [r * 0.34, r * 0.08],
        [r * 0.48, r * 0.46],
        [r * 0.62, r * 0.68],
        [-r * 0.62, r * 0.68],
        [-r * 0.44, r * 0.46],
        [-r * 0.34, r * 0.08],
        [-r * 0.62, -r * 0.08],
      ]);
      ctx.fillStyle = fg;
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'wings': {
      for (const dir of [-1, 1] as const) {
        tracePolygon(ctx, [
          [dir * r * 0.12, -r * 0.1],
          [dir * r * 0.96, -r * 0.52],
          [dir * r * 0.82, -r * 0.08],
          [dir * r * 0.92, r * 0.16],
          [dir * r * 0.68, r * 0.3],
          [dir * r * 0.48, r * 0.58],
          [dir * r * 0.12, r * 0.28],
        ]);
        ctx.fillStyle = fg;
        ctx.fill();
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(0, r * 0.02, r * 0.24, 0, Math.PI * 2);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'crown': {
      tracePolygon(ctx, [
        [-r * 0.8, r * 0.56],
        [-r * 0.88, -r * 0.44],
        [-r * 0.34, -r * 0.02],
        [0, -r * 0.68],
        [r * 0.34, -r * 0.02],
        [r * 0.88, -r * 0.44],
        [r * 0.8, r * 0.56],
      ]);
      ctx.fillStyle = fg;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = accent;
      ctx.fillRect(-r * 0.72, r * 0.28, r * 1.44, r * 0.18);
      break;
    }
  }
  ctx.restore();
}

function drawPixelGrid(
  ctx: CanvasRenderingContext2D,
  grid: readonly string[],
  x: number,
  y: number,
  size: number,
): void {
  const cell = size / EMBLEM_GRID_SIZE;
  ctx.save();
  for (let row = 0; row < EMBLEM_GRID_SIZE; row++) {
    for (let col = 0; col < EMBLEM_GRID_SIZE; col++) {
      const color = grid[row * EMBLEM_GRID_SIZE + col];
      if (!color) continue;
      ctx.fillStyle = color;
      // Slightly overdraw by 0.25px to eliminate hairline seams between cells
      ctx.fillRect(x + col * cell, y + row * cell, cell + 0.35, cell + 0.35);
    }
  }
  ctx.restore();
}

function hasAnyPixel(grid: readonly string[]): boolean {
  for (let i = 0; i < grid.length; i++) {
    if (grid[i]) return true;
  }
  return false;
}

export function renderEmblemToContext(
  ctx: CanvasRenderingContext2D,
  emblem: EmblemConfig,
  size: number,
  clearFirst = false,
): void {
  if (size <= 0) return;
  const cx = size * 0.5;
  const cy = size * 0.5;
  const r = size * 0.43;

  if (clearFirst) {
    ctx.clearRect(0, 0, size, size);
  }
  ctx.save();

  // Backing plate shape
  traceEmblemShape(ctx, emblem.shape, cx, cy, r);
  const bgGrad = ctx.createLinearGradient(0, cy - r, 0, cy + r);
  bgGrad.addColorStop(0, shadeColor(emblem.bgColor, 0.22));
  bgGrad.addColorStop(0.6, emblem.bgColor);
  bgGrad.addColorStop(1, shadeColor(emblem.bgColor, -0.28));
  ctx.fillStyle = bgGrad;
  ctx.fill();

  // Clip interior details to emblem shape
  ctx.save();
  ctx.clip();

  // Diagonal subtle industrial sheen
  ctx.fillStyle = 'rgba(255, 244, 214, 0.14)';
  ctx.beginPath();
  ctx.moveTo(cx - r, cy - r);
  ctx.lineTo(cx + r * 0.28, cy - r);
  ctx.lineTo(cx - r * 0.32, cy + r);
  ctx.lineTo(cx - r, cy + r);
  ctx.closePath();
  ctx.fill();

  // Inner trim ring
  ctx.save();
  traceEmblemShape(ctx, emblem.shape, cx, cy, r * 0.86);
  ctx.strokeStyle = emblem.accentColor;
  ctx.globalAlpha = 0.42;
  ctx.lineWidth = Math.max(1.5, size * 0.025);
  ctx.stroke();
  ctx.restore();

  const hasPixels = hasAnyPixel(emblem.pixelGrid);
  const code = (emblem.code ?? '').trim().slice(0, 4).toUpperCase();
  const iconCy = code ? cy - r * 0.16 : cy;
  const iconR = code ? r * 0.54 : r * 0.66;

  if (emblem.mode === 'vector') {
    drawVectorIcon(
      ctx,
      emblem.icon,
      cx,
      iconCy,
      iconR,
      emblem.fgColor,
      emblem.accentColor,
      emblem.borderColor,
    );
  } else if (emblem.mode === 'pixel') {
    if (hasPixels) {
      const pSize = code ? r * 1.12 : r * 1.38;
      drawPixelGrid(ctx, emblem.pixelGrid, cx - pSize * 0.5, iconCy - pSize * 0.5, pSize);
    }
  } else {
    // hybrid: crisp vector icon underneath + hand-drawn 16x16 pixel overlay
    if (hasPixels) {
      ctx.save();
      ctx.globalAlpha = 0.28;
      drawVectorIcon(
        ctx,
        emblem.icon,
        cx,
        iconCy,
        iconR,
        emblem.fgColor,
        emblem.accentColor,
        emblem.borderColor,
      );
      ctx.restore();
      const pSize = code ? r * 1.12 : r * 1.36;
      drawPixelGrid(ctx, emblem.pixelGrid, cx - pSize * 0.5, iconCy - pSize * 0.5, pSize);
    } else {
      drawVectorIcon(
        ctx,
        emblem.icon,
        cx,
        iconCy,
        iconR,
        emblem.fgColor,
        emblem.accentColor,
        emblem.borderColor,
      );
    }
  }

  // Short stenciled code badge at lower portion, adapted to emblem silhouette
  if (code) {
    let bandY = cy + r * 0.4;
    let bandHalfW = r * 0.84;
    let bandH = size * 0.185;
    let fontScale = code.length >= 3 ? 0.13 : 0.152;
    if (emblem.shape === 'banner') {
      bandY = cy + r * 0.22;
      bandHalfW = r * 0.76;
      bandH = size * 0.17;
      fontScale = code.length >= 3 ? 0.12 : 0.14;
    } else if (emblem.shape === 'diamond') {
      bandY = cy + r * 0.24;
      bandHalfW = r * 0.66;
      bandH = size * 0.16;
      fontScale = code.length >= 3 ? 0.11 : 0.13;
    } else if (emblem.shape === 'chevron') {
      bandY = cy + r * 0.2;
      bandHalfW = r * 0.8;
      bandH = size * 0.17;
      fontScale = code.length >= 3 ? 0.12 : 0.14;
    }
    ctx.fillStyle = emblem.borderColor || INK;
    ctx.fillRect(cx - bandHalfW, bandY - bandH * 0.5, bandHalfW * 2, bandH);
    ctx.fillStyle = emblem.accentColor || '#fff2cc';
    ctx.font = `900 ${Math.max(6, Math.round(size * fontScale))}px "Arial Black", "Impact", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(code, cx, bandY + size * 0.008);
  }

  ctx.restore();

  // Outer bold ink frame
  traceEmblemShape(ctx, emblem.shape, cx, cy, r);
  ctx.strokeStyle = emblem.borderColor || INK;
  ctx.lineWidth = Math.max(3, size * 0.055);
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Crisp inner highlight rim
  traceEmblemShape(ctx, emblem.shape, cx, cy, r * 0.94);
  ctx.strokeStyle = 'rgba(255, 244, 214, 0.25)';
  ctx.lineWidth = Math.max(1, size * 0.014);
  ctx.stroke();

  ctx.restore();
}

export function getCachedEmblemCanvas(emblem: EmblemConfig): HTMLCanvasElement | null {
  const key = getEmblemCacheKey(emblem);
  const existing = emblemCache.get(key);
  if (existing) return existing;

  const canvas = createOffscreenCanvas(CACHE_SIZE, CACHE_SIZE);
  if (!canvas) return null;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  renderEmblemToContext(ctx, emblem, CACHE_SIZE, true);

  if (emblemCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = emblemCache.keys().next().value;
    if (firstKey !== undefined) {
      emblemCache.delete(firstKey);
    }
  }
  emblemCache.set(key, canvas);
  return canvas;
}

/**
 * Draw emblem fitted onto a vehicle armor flank.
 * If the caller context is horizontally mirrored (facing === -1), pass counterFlip=true
 * so code letters and asymmetric icons remain readable.
 */
export function drawMountedEmblem(
  ctx: CanvasRenderingContext2D,
  emblem: EmblemConfig,
  cx: number,
  cy: number,
  size: number,
  counterFlip = false,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  if (counterFlip) {
    ctx.scale(-1, 1);
  }

  // Shape-matched dark recess shadow so emblem pops off any paint color
  traceEmblemShape(ctx, emblem.shape, 0, 1.0, size * 0.48);
  ctx.fillStyle = 'rgba(15, 11, 8, 0.46)';
  ctx.fill();

  const cached = getCachedEmblemCanvas(emblem);
  if (cached) {
    ctx.drawImage(cached, -size * 0.54, -size * 0.54, size * 1.08, size * 1.08);
  } else {
    ctx.translate(-size * 0.54, -size * 0.54);
    renderEmblemToContext(ctx, emblem, size * 1.08, false);
  }
  ctx.restore();
}

export function clearEmblemCache(): void {
  emblemCache.clear();
}
