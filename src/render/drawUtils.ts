export const INK = '#14100d';
export const INK_SOFT = '#241c16';
export const HIGHLIGHT_WARM = '#fff1cf';
export const STEEL_DARK = '#2a2623';
export const HAZARD_YELLOW = '#f2a830';
export const HAZARD_DARK = '#1e1915';

interface Rgb {
  r: number;
  g: number;
  b: number;
}

const COLOR_CACHE = new Map<string, Rgb>();

export function parseHexColor(hex: string): Rgb {
  const cached = COLOR_CACHE.get(hex);
  if (cached) return cached;

  let clean = hex.trim();
  if (clean.startsWith('#')) {
    clean = clean.slice(1);
  }
  if (clean.length === 3) {
    clean = clean
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (clean.length !== 6 || !/^[0-9a-fA-F]{6}$/.test(clean)) {
    return { r: 120, g: 120, b: 120 };
  }
  const num = parseInt(clean, 16);
  const rgb: Rgb = {
    r: (num >> 16) & 0xff,
    g: (num >> 8) & 0xff,
    b: num & 0xff,
  };
  if (COLOR_CACHE.size < 256) {
    COLOR_CACHE.set(hex, rgb);
  }
  return rgb;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function rgbToHex(r: number, g: number, b: number): string {
  const rr = clampByte(r).toString(16).padStart(2, '0');
  const gg = clampByte(g).toString(16).padStart(2, '0');
  const bb = clampByte(b).toString(16).padStart(2, '0');
  return `#${rr}${gg}${bb}`;
}

export function shadeColor(hex: string, amount: number): string {
  const { r, g, b } = parseHexColor(hex);
  if (amount >= 0) {
    return rgbToHex(r + (255 - r) * amount, g + (255 - g) * amount, b + (255 - b) * amount);
  }
  const factor = 1 + amount;
  return rgbToHex(r * factor, g * factor, b * factor);
}

export function mixColor(hexA: string, hexB: string, t: number): string {
  const a = parseHexColor(hexA);
  const b = parseHexColor(hexB);
  const k = Math.max(0, Math.min(1, t));
  return rgbToHex(
    a.r + (b.r - a.r) * k,
    a.g + (b.g - a.g) * k,
    a.b + (b.b - a.b) * k,
  );
}

export function withAlpha(hex: string, alpha: number): string {
  const { r, g, b } = parseHexColor(hex);
  const a = Math.max(0, Math.min(1, alpha));
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`;
}

/** Deterministic hash in [0, 1). */
export function hash01(seed: number): number {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

export function traceRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number,
): void {
  const r = Math.max(0, Math.min(radius, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

export function tracePolygon(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<readonly [number, number]>,
  closed = true,
): void {
  if (pts.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(pts[0]![0], pts[0]![1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i]![0], pts[i]![1]);
  }
  if (closed) ctx.closePath();
}

export function drawSteelPlate(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  baseColor: string,
  darkColor: string,
  radius = 6,
  strokeWidth = 2.8,
  highlightAlpha = 0.28,
  trimColor = INK,
): void {
  const grad = ctx.createLinearGradient(x, y, x, y + h);
  grad.addColorStop(0, shadeColor(baseColor, 0.2));
  grad.addColorStop(0.28, baseColor);
  grad.addColorStop(0.82, darkColor);
  grad.addColorStop(1, shadeColor(darkColor, -0.25));

  traceRoundRect(ctx, x, y, w, h, radius);
  ctx.fillStyle = grad;
  ctx.fill();

  // Warm upper bevel specular strip
  if (highlightAlpha > 0 && h > 8 && w > 12) {
    ctx.save();
    ctx.clip();
    ctx.fillStyle = `rgba(255, 240, 200, ${highlightAlpha})`;
    ctx.fillRect(x + 2, y + 1.5, w - 4, Math.min(5, h * 0.22));
    // Lower shadow lip
    ctx.fillStyle = 'rgba(10, 8, 6, 0.34)';
    ctx.fillRect(x, y + h - Math.min(6, h * 0.24), w, Math.min(6, h * 0.24));
    // Subtle cross-panel ink seam on wide armor plates
    if (w >= 54 && h >= 22) {
      ctx.strokeStyle = withAlpha(trimColor, 0.28);
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x + w * 0.34, y + 3);
      ctx.lineTo(x + w * 0.34, y + h - 3);
      ctx.stroke();
    }
    ctx.restore();
  }

  traceRoundRect(ctx, x, y, w, h, radius);
  ctx.strokeStyle = trimColor;
  ctx.lineWidth = strokeWidth;
  ctx.lineJoin = 'round';
  ctx.stroke();
}

export function drawRivet(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius = 2.2,
  metalColor = '#9b968d',
): void {
  ctx.beginPath();
  ctx.arc(x, y + 0.5, radius + 0.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(14, 10, 8, 0.65)';
  ctx.fill();

  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = metalColor;
  ctx.fill();
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = INK;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(x - radius * 0.32, y - radius * 0.32, radius * 0.35, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255, 246, 224, 0.65)';
  ctx.fill();
}

export function drawRivetRow(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  count: number,
  radius = 2,
  metalColor = '#b3aca0',
): void {
  if (count <= 0) return;
  if (count === 1) {
    drawRivet(ctx, (x1 + x2) * 0.5, (y1 + y2) * 0.5, radius, metalColor);
    return;
  }
  for (let i = 0; i < count; i++) {
    const t = i / (count - 1);
    drawRivet(ctx, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, radius, metalColor);
  }
}

export function drawHazardStripes(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  stripeWidth = 10,
  yellow = HAZARD_YELLOW,
  dark = HAZARD_DARK,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();

  ctx.fillStyle = dark;
  ctx.fillRect(x, y, w, h);

  ctx.fillStyle = yellow;
  const step = stripeWidth * 2;
  for (let sx = x - h - step; sx < x + w + step; sx += step) {
    ctx.beginPath();
    ctx.moveTo(sx, y + h);
    ctx.lineTo(sx + stripeWidth, y + h);
    ctx.lineTo(sx + stripeWidth + h, y);
    ctx.lineTo(sx + h, y);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

export function drawWearOverlay(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  wearLevel: number,
  seed: number,
): void {
  if (wearLevel <= 0.05) return;
  ctx.save();
  const scratchCount = Math.round(wearLevel * 7);
  ctx.lineCap = 'round';

  for (let i = 0; i < scratchCount; i++) {
    const sx = x + 4 + hash01(seed + i * 11.3) * Math.max(2, w - 8);
    const sy = y + 4 + hash01(seed + i * 17.7) * Math.max(2, h - 8);
    const len = 5 + hash01(seed + i * 23.1) * 11;
    const ang = (hash01(seed + i * 5.9) - 0.5) * 1.1;

    ctx.strokeStyle = 'rgba(20, 14, 10, 0.32)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len);
    ctx.stroke();

    ctx.strokeStyle = 'rgba(255, 240, 208, 0.25)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(sx, sy - 0.9);
    ctx.lineTo(sx + Math.cos(ang) * len, sy + Math.sin(ang) * len - 0.9);
    ctx.stroke();
  }

  // Subtle rust flecks near lower edges
  const rustCount = Math.round(wearLevel * 4);
  for (let i = 0; i < rustCount; i++) {
    const rx = x + 4 + hash01(seed + 99 + i * 13.7) * Math.max(2, w - 8);
    const ry = y + h * (0.52 + hash01(seed + 141 + i * 7.1) * 0.4);
    const rr = 2 + hash01(seed + 211 + i * 3.3) * 4;
    ctx.fillStyle = 'rgba(138, 62, 26, 0.24)';
    ctx.beginPath();
    ctx.arc(rx, ry, rr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

export function drawDamageCracks(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  severity: number,
  seed = 7,
  brightEdge = true,
): void {
  const branches = Math.min(6, 2 + Math.floor(severity * 4));
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < branches; i++) {
    const baseAngle = (Math.PI * 2 * i) / branches + hash01(seed + i * 3.7) * 0.7;
    const segs = 2 + (i % 2);
    const pts: Array<[number, number]> = [[cx, cy]];
    let px = cx;
    let py = cy;
    for (let s = 1; s <= segs; s++) {
      const len = (radius * (0.45 + 0.45 * severity)) / segs;
      const jitter = (hash01(seed + i * 19 + s * 11) - 0.5) * 0.65;
      px += Math.cos(baseAngle + jitter) * len;
      py += Math.sin(baseAngle + jitter) * len;
      pts.push([px, py]);
    }
    if (brightEdge) {
      ctx.strokeStyle = 'rgba(255, 240, 200, 0.52)';
      ctx.lineWidth = 1.2 + severity * 0.7;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0] + 1, pts[0]![1] + 1);
      for (let p = 1; p < pts.length; p++) {
        ctx.lineTo(pts[p]![0] + 1, pts[p]![1] + 1);
      }
      ctx.stroke();
    }
    ctx.strokeStyle = INK;
    ctx.lineWidth = 1.6 + severity * 1.1;
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (let p = 1; p < pts.length; p++) {
      ctx.lineTo(pts[p]![0], pts[p]![1]);
    }
    ctx.stroke();
  }
  ctx.restore();
}

export function drawSerratedWheel(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  teeth: number,
  angle: number,
  rimColor: string,
  hubColor: string,
  strokeWidth = 2.6,
  toothDepth?: number,
): void {
  const depth = toothDepth ?? Math.max(5, radius * 0.28);
  const innerR = radius - depth * 0.52;
  const outerR = radius + depth * 0.48;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);

  // Outer serrated saw teeth
  ctx.beginPath();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const aMid = ((i + 0.36) / teeth) * Math.PI * 2;
    const aTip = ((i + 0.62) / teeth) * Math.PI * 2;
    const aNext = ((i + 0.9) / teeth) * Math.PI * 2;
    const x0 = Math.cos(a0) * innerR;
    const y0 = Math.sin(a0) * innerR;
    if (i === 0) ctx.moveTo(x0, y0);
    else ctx.lineTo(x0, y0);
    ctx.lineTo(Math.cos(aMid) * outerR, Math.sin(aMid) * outerR);
    ctx.lineTo(Math.cos(aTip) * (outerR * 0.96), Math.sin(aTip) * (outerR * 0.96));
    ctx.lineTo(Math.cos(aNext) * innerR, Math.sin(aNext) * innerR);
  }
  ctx.closePath();

  const bladeGrad = ctx.createRadialGradient(-innerR * 0.25, -innerR * 0.25, 2, 0, 0, outerR);
  bladeGrad.addColorStop(0, shadeColor(rimColor, 0.32));
  bladeGrad.addColorStop(0.55, rimColor);
  bladeGrad.addColorStop(1, shadeColor(rimColor, -0.34));
  ctx.fillStyle = bladeGrad;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = strokeWidth;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // Heavy recessed inner drum
  ctx.beginPath();
  ctx.arc(0, 0, innerR * 0.84, 0, Math.PI * 2);
  ctx.fillStyle = shadeColor(hubColor, -0.25);
  ctx.fill();
  ctx.stroke();

  // Inner metallic ring with rivets
  ctx.beginPath();
  ctx.arc(0, 0, innerR * 0.6, 0, Math.PI * 2);
  ctx.fillStyle = hubColor;
  ctx.fill();
  ctx.lineWidth = Math.max(1.8, strokeWidth * 0.72);
  ctx.stroke();

  const spokeCount = Math.min(6, Math.max(4, Math.floor(teeth / 2)));
  for (let i = 0; i < spokeCount; i++) {
    const a = (i / spokeCount) * Math.PI * 2;
    drawRivet(
      ctx,
      Math.cos(a) * innerR * 0.45,
      Math.sin(a) * innerR * 0.45,
      Math.max(1.4, radius * 0.08),
      '#d2cab8',
    );
  }

  // Center axle cap
  ctx.beginPath();
  ctx.arc(0, 0, innerR * 0.24, 0, Math.PI * 2);
  ctx.fillStyle = '#d99e3a';
  ctx.fill();
  ctx.lineWidth = Math.max(1.5, strokeWidth * 0.65);
  ctx.strokeStyle = INK;
  ctx.stroke();

  ctx.restore();
}

export function drawComicSmokePuff(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  outlineAlpha = 0.85,
  highlight = false,
): void {
  if (r <= 0.6) return;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  if (outlineAlpha > 0) {
    ctx.strokeStyle = withAlpha(INK, outlineAlpha);
    ctx.lineWidth = Math.max(1.2, Math.min(3.2, r * 0.14));
    ctx.stroke();
  }
  if (highlight && r > 5) {
    ctx.beginPath();
    ctx.arc(x - r * 0.25, y - r * 0.25, r * 0.42, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 245, 210, 0.35)';
    ctx.fill();
  }
}

export type IndustrialIconKind =
  | 'repair'
  | 'ammo'
  | 'overcharge'
  | 'rapid_fire'
  | 'scrap'
  | 'mystery'
  | 'boss'
  | 'shield_charge'
  | 'giant_mech'
  | 'shrink_ray'
  | 'spring_boots'
  | 'homing_flock'
  | 'banana_trap'
  | 'disco_balls'
  | 'anvil_rain'
  | 'swap_blink'
  | 'party_drone'
  | 'jackpot_star';

/**
 * Bold-ink hand-drawn vector icons replacing system emoji/ASCII glyphs.
 */
export function drawIndustrialIcon(
  ctx: CanvasRenderingContext2D,
  kind: IndustrialIconKind,
  cx: number,
  cy: number,
  r: number,
  color: string,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.strokeStyle = INK;
  ctx.fillStyle = color;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(1.2, r * 0.16);

  switch (kind) {
    case 'repair': {
      const arm = r * 0.32;
      const len = r * 0.78;
      tracePolygon(ctx, [
        [-arm, -len],
        [arm, -len],
        [arm, -arm],
        [len, -arm],
        [len, arm],
        [arm, arm],
        [arm, len],
        [-arm, len],
        [-arm, arm],
        [-len, arm],
        [-len, -arm],
        [-arm, -arm],
      ]);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'ammo': {
      // Twin brass cartridge shells
      for (const ox of [-r * 0.32, r * 0.32]) {
        tracePolygon(ctx, [
          [ox - r * 0.2, r * 0.72],
          [ox + r * 0.2, r * 0.72],
          [ox + r * 0.2, -r * 0.2],
          [ox, -r * 0.78],
          [ox - r * 0.2, -r * 0.2],
        ]);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#d4822a';
        ctx.fillRect(ox - r * 0.18, r * 0.42, r * 0.36, r * 0.24);
        ctx.fillStyle = color;
      }
      break;
    }
    case 'overcharge': {
      tracePolygon(ctx, [
        [r * 0.16, -r * 0.86],
        [-r * 0.56, r * 0.08],
        [-r * 0.04, r * 0.08],
        [-r * 0.22, r * 0.86],
        [r * 0.58, -r * 0.14],
        [r * 0.06, -r * 0.14],
      ]);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'rapid_fire': {
      for (const ox of [-r * 0.34, r * 0.18]) {
        tracePolygon(ctx, [
          [ox - r * 0.28, -r * 0.56],
          [ox + r * 0.06, -r * 0.56],
          [ox + r * 0.46, 0],
          [ox + r * 0.06, r * 0.56],
          [ox - r * 0.28, r * 0.56],
          [ox + r * 0.12, 0],
        ]);
        ctx.fill();
        ctx.stroke();
      }
      break;
    }
    case 'scrap': {
      const teeth = 8;
      ctx.beginPath();
      for (let i = 0; i < teeth; i++) {
        const a0 = (i / teeth) * Math.PI * 2;
        const a1 = ((i + 0.22) / teeth) * Math.PI * 2;
        const a2 = ((i + 0.52) / teeth) * Math.PI * 2;
        const a3 = ((i + 0.74) / teeth) * Math.PI * 2;
        const inner = r * 0.56;
        const outer = r * 0.84;
        if (i === 0) ctx.moveTo(Math.cos(a0) * inner, Math.sin(a0) * inner);
        else ctx.lineTo(Math.cos(a0) * inner, Math.sin(a0) * inner);
        ctx.lineTo(Math.cos(a1) * outer, Math.sin(a1) * outer);
        ctx.lineTo(Math.cos(a2) * outer, Math.sin(a2) * outer);
        ctx.lineTo(Math.cos(a3) * inner, Math.sin(a3) * inner);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.26, 0, Math.PI * 2);
      ctx.fillStyle = INK;
      ctx.fill();
      break;
    }
    case 'boss': {
      ctx.beginPath();
      ctx.arc(0, -r * 0.1, r * 0.56, Math.PI * 0.88, Math.PI * 0.12, false);
      ctx.lineTo(r * 0.38, r * 0.58);
      ctx.lineTo(-r * 0.38, r * 0.58);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(-r * 0.22, -r * 0.08, r * 0.14, 0, Math.PI * 2);
      ctx.arc(r * 0.22, -r * 0.08, r * 0.14, 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'mystery': {
      ctx.fillStyle = color;
      ctx.font = `900 ${Math.round(r * 1.45)}px "Arial Black", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(2, r * 0.24);
      ctx.strokeText('?', 0, r * 0.06);
      ctx.fillText('?', 0, r * 0.06);
      break;
    }
    case 'shield_charge': {
      // Double-ring glossy bubble shield with shine arc
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.84, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(color, 0.38);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(1.8, r * 0.22);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(color, 0.68);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.3, r * 0.14);
      ctx.stroke();

      // Glossy specular shine arc
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = Math.max(1.4, r * 0.17);
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.56, Math.PI * 1.06, Math.PI * 1.54);
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(-r * 0.32, r * 0.26, Math.max(1.1, r * 0.11), 0, Math.PI * 2);
      ctx.fill();
      break;
    }
    case 'giant_mech': {
      // Bold upward crowned chevron / power fist emblem
      tracePolygon(ctx, [
        [-r * 0.72, -r * 0.24],
        [-r * 0.36, -r * 0.82],
        [0, -r * 0.44],
        [r * 0.36, -r * 0.82],
        [r * 0.72, -r * 0.24],
        [r * 0.5, -r * 0.18],
        [0, -r * 0.46],
        [-r * 0.5, -r * 0.18],
      ]);
      ctx.fillStyle = '#ffe966';
      ctx.fill();
      ctx.stroke();

      tracePolygon(ctx, [
        [-r * 0.76, r * 0.22],
        [0, -r * 0.34],
        [r * 0.76, r * 0.22],
        [r * 0.44, r * 0.22],
        [r * 0.44, r * 0.78],
        [-r * 0.44, r * 0.78],
        [-r * 0.44, r * 0.22],
      ]);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.stroke();

      // Inner power bar highlight
      ctx.fillStyle = '#fff8c8';
      ctx.fillRect(-r * 0.18, r * 0.08, r * 0.36, r * 0.48);
      break;
    }
    case 'shrink_ray': {
      // Four inward-pointing shrink arrows around a tiny center dot
      for (let i = 0; i < 4; i++) {
        ctx.save();
        ctx.rotate((i * Math.PI) / 2 + Math.PI / 4);
        tracePolygon(ctx, [
          [r * 0.28, 0],
          [r * 0.62, -r * 0.26],
          [r * 0.58, -r * 0.08],
          [r * 0.9, -r * 0.08],
          [r * 0.9, r * 0.08],
          [r * 0.58, r * 0.08],
          [r * 0.62, r * 0.26],
        ]);
        ctx.fillStyle = i % 2 === 0 ? color : '#f2b8ff';
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(1.8, r * 0.18), 0, Math.PI * 2);
      ctx.fillStyle = '#fff6ff';
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'spring_boots': {
      // Golden zigzag coiled spring with sturdy top & bottom plates
      const coilW = r * 0.54;
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(2.6, r * 0.36);
      ctx.beginPath();
      ctx.moveTo(-coilW, r * 0.52);
      ctx.lineTo(coilW, r * 0.26);
      ctx.lineTo(-coilW, 0);
      ctx.lineTo(coilW, -r * 0.26);
      ctx.lineTo(-coilW, -r * 0.48);
      ctx.stroke();

      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.4, r * 0.2);
      ctx.stroke();

      // Top launch plate
      traceRoundRect(ctx, -r * 0.72, -r * 0.76, r * 1.44, r * 0.28, r * 0.1);
      ctx.fillStyle = '#fff08a';
      ctx.fill();
      ctx.lineWidth = Math.max(1.2, r * 0.15);
      ctx.strokeStyle = INK;
      ctx.stroke();

      // Bottom boot sole plate
      traceRoundRect(ctx, -r * 0.68, r * 0.5, r * 1.36, r * 0.26, r * 0.1);
      ctx.fillStyle = shadeColor(color, -0.22);
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'homing_flock': {
      // Twin angled party rockets with starburst plumes
      const drawMiniRocket = (ox: number, oy: number, ang: number, bodyCol: string) => {
        ctx.save();
        ctx.translate(ox, oy);
        ctx.rotate(ang);
        // Starburst exhaust plume
        tracePolygon(ctx, [
          [-r * 0.44, 0],
          [-r * 0.86, -r * 0.24],
          [-r * 0.66, 0],
          [-r * 0.86, r * 0.24],
        ]);
        ctx.fillStyle = '#fff078';
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = Math.max(1, r * 0.12);
        ctx.stroke();

        // Fins
        tracePolygon(ctx, [
          [-r * 0.44, -r * 0.34],
          [-r * 0.16, -r * 0.16],
          [-r * 0.44, -r * 0.08],
        ]);
        ctx.fillStyle = '#ff9d2e';
        ctx.fill();
        ctx.stroke();
        tracePolygon(ctx, [
          [-r * 0.44, r * 0.34],
          [-r * 0.16, r * 0.16],
          [-r * 0.44, r * 0.08],
        ]);
        ctx.fill();
        ctx.stroke();

        // Rocket body
        traceRoundRect(ctx, -r * 0.42, -r * 0.18, r * 0.68, r * 0.36, r * 0.12);
        ctx.fillStyle = '#fff5ea';
        ctx.fill();
        ctx.stroke();
        // Cone nose
        tracePolygon(ctx, [
          [r * 0.2, -r * 0.19],
          [r * 0.56, 0],
          [r * 0.2, r * 0.19],
        ]);
        ctx.fillStyle = bodyCol;
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      };
      drawMiniRocket(-r * 0.16, r * 0.2, -0.78, color);
      drawMiniRocket(r * 0.2, -r * 0.08, -0.46, '#58e8ff');
      break;
    }
    case 'banana_trap': {
      // Dark oil droplet underneath
      ctx.beginPath();
      ctx.ellipse(0, r * 0.52, r * 0.72, r * 0.24, 0, 0, Math.PI * 2);
      ctx.fillStyle = '#292128';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(1.2, r * 0.14);
      ctx.stroke();
      ctx.fillStyle = '#8b6bff';
      ctx.beginPath();
      ctx.ellipse(-r * 0.24, r * 0.48, r * 0.22, r * 0.08, -0.2, 0, Math.PI * 2);
      ctx.fill();

      // Playful bright yellow crescent banana peel
      ctx.beginPath();
      ctx.moveTo(-r * 0.68, r * 0.38);
      ctx.quadraticCurveTo(-r * 0.24, r * 0.48, r * 0.04, -r * 0.46);
      ctx.lineTo(r * 0.22, -r * 0.46);
      ctx.quadraticCurveTo(r * 0.22, r * 0.14, r * 0.72, r * 0.36);
      ctx.quadraticCurveTo(r * 0.22, r * 0.52, -r * 0.06, r * 0.14);
      ctx.quadraticCurveTo(-r * 0.24, r * 0.52, -r * 0.68, r * 0.38);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(1.4, r * 0.16);
      ctx.stroke();

      // Dark brown stem cap
      traceRoundRect(ctx, -r * 0.02, -r * 0.7, r * 0.28, r * 0.28, r * 0.06);
      ctx.fillStyle = '#5c3818';
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'disco_balls': {
      // Faceted sparkling disco sphere with four-point shine ticks
      const br = r * 0.66;
      ctx.beginPath();
      ctx.arc(0, 0, br, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();

      ctx.save();
      ctx.clip();
      const facetCols = ['#ff55e0', '#5ee8ff', '#ffe55c', '#ffffff'];
      const cell = br * 0.46;
      let idx = 0;
      for (let gx = -br; gx < br; gx += cell) {
        for (let gy = -br; gy < br; gy += cell) {
          ctx.fillStyle = facetCols[idx % facetCols.length]!;
          ctx.fillRect(gx, gy, cell - 1, cell - 1);
          idx += 1;
        }
      }
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(0.8, r * 0.08);
      for (let k = -1; k <= 1; k++) {
        ctx.beginPath();
        ctx.moveTo(-br, k * br * 0.34);
        ctx.lineTo(br, k * br * 0.34);
        ctx.stroke();
        ctx.beginPath();
        ctx.ellipse(0, 0, Math.max(1.5, Math.abs(k) * br * 0.56 + br * 0.14), br, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();

      ctx.beginPath();
      ctx.arc(0, 0, br, 0, Math.PI * 2);
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(1.4, r * 0.16);
      ctx.stroke();

      // Four-point shine ticks
      for (const [sx, sy, sr] of [
        [-r * 0.68, -r * 0.56, r * 0.24],
        [r * 0.72, -r * 0.32, r * 0.2],
      ]) {
        tracePolygon(ctx, [
          [sx!, sy! - sr!],
          [sx! + sr! * 0.28, sy! - sr! * 0.28],
          [sx! + sr!, sy!],
          [sx! + sr! * 0.28, sy! + sr! * 0.28],
          [sx!, sy! + sr!],
          [sx! - sr! * 0.28, sy! + sr! * 0.28],
          [sx! - sr!, sy!],
          [sx! - sr! * 0.28, sy! - sr! * 0.28],
        ]);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
      }
      break;
    }
    case 'anvil_rain': {
      // Iconic heavy steel blacksmith anvil silhouette
      tracePolygon(ctx, [
        [-r * 0.9, -r * 0.34],
        [-r * 0.42, -r * 0.48],
        [r * 0.76, -r * 0.48],
        [r * 0.76, -r * 0.16],
        [r * 0.42, -r * 0.08],
        [r * 0.34, r * 0.32],
        [r * 0.68, r * 0.48],
        [r * 0.68, r * 0.72],
        [-r * 0.58, r * 0.72],
        [-r * 0.58, r * 0.48],
        [-r * 0.24, r * 0.32],
        [-r * 0.3, -r * 0.06],
      ]);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.stroke();

      // Top face steel bevel highlight
      ctx.fillStyle = '#e5eef5';
      ctx.fillRect(-r * 0.34, -r * 0.42, r * 0.98, r * 0.14);
      break;
    }
    case 'swap_blink': {
      // Curved twin bidirectional teleport swap arrows
      const arcR = r * 0.56;
      const drawArcArrow = (startA: number, endA: number, tipX: number, tipY: number, tipDir: number, col: string) => {
        ctx.strokeStyle = INK;
        ctx.lineWidth = Math.max(2.6, r * 0.36);
        ctx.beginPath();
        ctx.arc(0, 0, arcR, startA, endA);
        ctx.stroke();

        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1.4, r * 0.2);
        ctx.stroke();

        ctx.save();
        ctx.translate(tipX, tipY);
        ctx.rotate(tipDir);
        tracePolygon(ctx, [
          [r * 0.32, 0],
          [-r * 0.14, -r * 0.24],
          [-r * 0.14, r * 0.24],
        ]);
        ctx.fillStyle = col;
        ctx.fill();
        ctx.strokeStyle = INK;
        ctx.lineWidth = Math.max(1.1, r * 0.12);
        ctx.stroke();
        ctx.restore();
      };
      drawArcArrow(Math.PI * 1.05, Math.PI * 1.88, Math.cos(Math.PI * 1.88) * arcR, Math.sin(Math.PI * 1.88) * arcR, Math.PI * 0.4, color);
      drawArcArrow(Math.PI * 0.05, Math.PI * 0.88, Math.cos(Math.PI * 0.88) * arcR, Math.sin(Math.PI * 0.88) * arcR, Math.PI * 1.4, '#ff6be8');
      break;
    }
    case 'party_drone': {
      // Rotor mast & spinning top blades
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(1.5, r * 0.18);
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.36);
      ctx.lineTo(0, -r * 0.72);
      ctx.stroke();

      traceRoundRect(ctx, -r * 0.76, -r * 0.82, r * 1.52, r * 0.2, r * 0.1);
      ctx.fillStyle = '#e8f5ff';
      ctx.fill();
      ctx.stroke();

      // Cute round dome body
      ctx.beginPath();
      ctx.arc(0, r * 0.06, r * 0.56, Math.PI, 0, false);
      ctx.lineTo(r * 0.56, r * 0.34);
      ctx.lineTo(-r * 0.56, r * 0.34);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.stroke();

      // Dark visor strip + bright optic eye
      traceRoundRect(ctx, -r * 0.38, -r * 0.08, r * 0.76, r * 0.3, r * 0.12);
      ctx.fillStyle = '#1d242b';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(r * 0.12, r * 0.07, Math.max(1.5, r * 0.14), 0, Math.PI * 2);
      ctx.fillStyle = '#fff59c';
      ctx.fill();

      // Tiny hover glow nub
      ctx.beginPath();
      ctx.arc(0, r * 0.52, r * 0.2, 0, Math.PI * 2);
      ctx.fillStyle = '#6ef6ff';
      ctx.fill();
      ctx.stroke();
      break;
    }
    case 'jackpot_star': {
      // Plump bold-outlined five-point jackpot star with inner highlight
      const spikes = 5;
      ctx.beginPath();
      for (let i = 0; i < spikes * 2; i++) {
        const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI * 0.5;
        const rr = i % 2 === 0 ? r * 0.92 : r * 0.44;
        if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(1.6, r * 0.2);
      ctx.stroke();

      ctx.beginPath();
      for (let i = 0; i < spikes * 2; i++) {
        const a = (i / (spikes * 2)) * Math.PI * 2 - Math.PI * 0.5;
        const rr = i % 2 === 0 ? r * 0.48 : r * 0.24;
        if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = '#fffbe0';
      ctx.fill();
      break;
    }
  }
  ctx.restore();
}

/**
 * Jagged comic speech/SFX starburst bubble for onomatopoeia (BAM!, BOOM!, PARRY!, KO!).
 */
export function drawComicBurstBubble(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  scale: number,
  fillColor: string,
  textColor: string,
  rotation = -0.08,
  alpha = 1,
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rotation);
  ctx.scale(scale, scale);
  ctx.globalAlpha = alpha;

  ctx.font = '900 20px "Arial Black", "Impact", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif';
  const measuredW = ctx.measureText(text).width;
  const rx = Math.max(40, measuredW * 0.62 + 16);
  const ry = 22;
  const spikes = 12;
  ctx.beginPath();
  for (let i = 0; i < spikes * 2; i++) {
    const a = (i / (spikes * 2)) * Math.PI * 2;
    const isOuter = i % 2 === 0;
    const px = Math.cos(a) * rx * (isOuter ? 1.18 : 0.84);
    const py = Math.sin(a) * ry * (isOuter ? 1.24 : 0.82);
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();

  // Drop shadow offset
  ctx.save();
  ctx.translate(3, 3.5);
  ctx.fillStyle = INK;
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = fillColor;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 3.2;
  ctx.lineJoin = 'round';
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 4.6;
  ctx.strokeText(text, 0, 1);
  ctx.fillStyle = textColor;
  ctx.fillText(text, 0, 1);
  ctx.restore();
}
