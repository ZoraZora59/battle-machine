import type { VfxEvent } from '@shared/index';
import { drawComicBurstBubble, drawComicSmokePuff, INK, tracePolygon, withAlpha } from './drawUtils';

const MAX_SMOKE = 200;
const MAX_SPARKS = 240;
const MAX_DEBRIS = 110;
const MAX_FLAMES = 120;
const MAX_RING_FX = 36;
const MAX_SLASHES = 28;
const MAX_LIGHTNING = 24;
const MAX_TEXTS = 40;
const MAX_EXPLOSIONS = 24;
const MAX_SCORCHES = 24;
const MAX_SEEN_IDS = 512;

interface SmokeParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  grow: number;
  life: number;
  maxLife: number;
  color: string;
  outline: number;
  highlight: boolean;
  cluster: boolean;
  lobeAngle: number;
}

interface ScorchMark {
  x: number;
  y: number;
  rx: number;
  ry: number;
  life: number;
  maxLife: number;
  seed: number;
}

interface HexShard {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  vAngle: number;
  size: number;
  life: number;
  maxLife: number;
  color: string;
}

interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
  gravity: number;
}

interface DebrisParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  vAngle: number;
  life: number;
  maxLife: number;
  color: string;
  size: number;
  kind: 'shard' | 'casing' | 'gear' | 'wood' | 'concrete' | 'steel';
  bounces: number;
}

interface FlameParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  maxLife: number;
  color: string;
}

interface ExplosionCore {
  x: number;
  y: number;
  maxRadius: number;
  life: number;
  maxLife: number;
  color: string;
  secondaryColor: string;
  spikes: number;
  rot: number;
}

interface RingFx {
  x: number;
  y: number;
  startR: number;
  endR: number;
  life: number;
  maxLife: number;
  color: string;
  lineWidth: number;
  vy?: number;
  scaleY?: number;
}

interface SlashFx {
  x: number;
  y: number;
  angle: number;
  radius: number;
  life: number;
  maxLife: number;
  color: string;
}

interface LightningFx {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  life: number;
  maxLife: number;
  color: string;
  points: Array<{ x: number; y: number }>;
}

interface AfterimageFx {
  x: number;
  y: number;
  facing: 1 | -1;
  life: number;
  maxLife: number;
  color: string;
  angle: number;
}

interface LaserBeamFx {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  life: number;
  maxLife: number;
  width: number;
  color: string;
  vertical: boolean;
}

interface FloatingText {
  x: number;
  y: number;
  vx: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
  bubble: boolean;
  bubbleFill: string;
  rot: number;
  gravity: number;
  crit: boolean;
}

function pushCapped<T>(arr: T[], item: T, cap: number): void {
  if (arr.length >= cap) {
    arr.shift();
  }
  arr.push(item);
}

export class VfxSystem {
  private smoke: SmokeParticle[] = [];
  private sparks: SparkParticle[] = [];
  private debris: DebrisParticle[] = [];
  private hexShards: HexShard[] = [];
  private flames: FlameParticle[] = [];
  private explosions: ExplosionCore[] = [];
  private rings: RingFx[] = [];
  private slashes: SlashFx[] = [];
  private lightning: LightningFx[] = [];
  private afterimages: AfterimageFx[] = [];
  private beams: LaserBeamFx[] = [];
  private texts: FloatingText[] = [];
  private scorches: ScorchMark[] = [];
  private seenIds = new Set<number>();
  private seenQueue: number[] = [];
  private seenCursor = 0;

  private shakeMagnitude = 0;
  private lastShakeOffset = { x: 0, y: 0 };
  private hitstopTimer = 0;
  private groundY = 604;
  private viewMinX = 0;
  private viewMaxX = 1280;
  private reducedFlash = false;
  private shakeEnabled = true;

  setReducedFlash(enabled: boolean): void {
    this.reducedFlash = enabled;
  }

  setScreenShakeEnabled(enabled: boolean): void {
    this.shakeEnabled = enabled;
    if (!enabled) {
      this.shakeMagnitude = 0;
      this.lastShakeOffset = { x: 0, y: 0 };
    }
  }

  setGroundY(groundY: number): void {
    this.groundY = groundY;
  }

  setViewportBounds(minX: number, maxX: number): void {
    this.viewMinX = minX;
    this.viewMaxX = maxX;
  }

  getShakeMagnitude(): number {
    return this.shakeEnabled ? this.shakeMagnitude : 0;
  }

  getShakeOffset(paused = false): { x: number; y: number } {
    if (!this.shakeEnabled) {
      return { x: 0, y: 0 };
    }
    if (paused) return this.lastShakeOffset;
    if (this.shakeMagnitude <= 0.15) {
      this.lastShakeOffset = { x: 0, y: 0 };
      return this.lastShakeOffset;
    }
    this.lastShakeOffset = {
      x: (Math.random() - 0.5) * 2 * this.shakeMagnitude,
      y: (Math.random() - 0.5) * 2 * this.shakeMagnitude,
    };
    return this.lastShakeOffset;
  }

  consumeHitstop(dtSec: number): number {
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dtSec);
      return dtSec * 0.12;
    }
    return dtSec;
  }

  addShake(amount: number): void {
    if (!this.shakeEnabled) return;
    this.shakeMagnitude = Math.min(20, Math.max(this.shakeMagnitude, amount));
  }

  clear(): void {
    this.smoke.length = 0;
    this.sparks.length = 0;
    this.debris.length = 0;
    this.hexShards.length = 0;
    this.flames.length = 0;
    this.explosions.length = 0;
    this.rings.length = 0;
    this.slashes.length = 0;
    this.lightning.length = 0;
    this.afterimages.length = 0;
    this.beams.length = 0;
    this.texts.length = 0;
    this.scorches.length = 0;
    this.seenIds.clear();
    this.seenQueue.length = 0;
    this.seenCursor = 0;
    this.shakeMagnitude = 0;
    this.lastShakeOffset = { x: 0, y: 0 };
    this.hitstopTimer = 0;
  }

  pushEvents(events: readonly VfxEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.id !== 0) {
        if (this.seenIds.has(ev.id)) continue;
        this.seenIds.add(ev.id);
        if (this.seenQueue.length < MAX_SEEN_IDS) {
          this.seenQueue.push(ev.id);
        } else {
          const evicted = this.seenQueue[this.seenCursor]!;
          this.seenIds.delete(evicted);
          this.seenQueue[this.seenCursor] = ev.id;
          this.seenCursor = (this.seenCursor + 1) % MAX_SEEN_IDS;
        }
      }
      this.spawnFromEvent(ev);
    }
  }

  spawnAmbientExplosion(x: number, y: number, radius = 56, intensity = 1): void {
    this.spawnExplosion(x, y, radius, '#ff8d24', '#ffe96b', intensity, false);
  }

  spawnMuzzleCasing(x: number, y: number, facing: 1 | -1): void {
    pushCapped(
      this.debris,
      {
        x,
        y,
        vx: -facing * (85 + Math.random() * 65),
        vy: -140 - Math.random() * 75,
        angle: Math.random() * Math.PI * 2,
        vAngle: -facing * (12 + Math.random() * 10),
        life: 0.9,
        maxLife: 0.9,
        color: '#e5b94c',
        size: 5,
        kind: 'casing',
        bounces: 0,
      },
      MAX_DEBRIS,
    );
  }

  spawnAmbientSmoke(x: number, y: number, radius = 10, color = '#3c342e', vy = -40): void {
    const life = 0.85;
    pushCapped(
      this.smoke,
      {
        x,
        y,
        vx: (Math.random() - 0.5) * 18,
        vy,
        radius,
        grow: 18,
        life,
        maxLife: life,
        color,
        outline: 0.55,
        highlight: false,
        cluster: radius >= 10,
        lobeAngle: Math.random() * Math.PI * 2,
      },
      MAX_SMOKE,
    );
  }

  spawnScorchMark(x: number, radius: number, y = this.groundY): void {
    const life = 8.5;
    pushCapped(
      this.scorches,
      {
        x,
        y,
        rx: Math.max(18, Math.min(92, radius * 0.82)),
        ry: Math.max(5, Math.min(16, radius * 0.16)),
        life,
        maxLife: life,
        seed: Math.random() * 100,
      },
      MAX_SCORCHES,
    );
  }

  spawnSawSparks(x: number, y: number, dirX: number): void {
    for (let i = 0; i < 3; i++) {
      const life = 0.18 + Math.random() * 0.14;
      pushCapped(
        this.sparks,
        {
          x,
          y,
          vx: dirX * (60 + Math.random() * 140) + (Math.random() - 0.5) * 80,
          vy: -60 - Math.random() * 140,
          life,
          maxLife: life,
          color: i % 2 === 0 ? '#fff09c' : '#ff9a2e',
          size: 2.2 + Math.random() * 2,
          gravity: 540,
        },
        MAX_SPARKS,
      );
    }
  }

  spawnHexShards(x: number, y: number, count: number, color: string): void {
    for (let i = 0; i < count; i++) {
      const a = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const sp = 140 + Math.random() * 210;
      const life = 0.42 + Math.random() * 0.24;
      pushCapped(
        this.hexShards,
        {
          x: x + Math.cos(a) * 26,
          y: y + Math.sin(a) * 22,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 80,
          angle: Math.random() * Math.PI * 2,
          vAngle: (Math.random() - 0.5) * 14,
          size: 8 + Math.random() * 7,
          life,
          maxLife: life,
          color,
        },
        36,
      );
    }
  }

  private pushFloatingText(item: FloatingText): void {
    if (item.bubble) {
      const minX = this.viewMinX + 115;
      const maxX = Math.max(minX, this.viewMaxX - 115);
      item.x = Math.max(minX, Math.min(maxX, item.x));
      item.y = Math.max(118, Math.min(Math.max(160, this.groundY - 46), item.y));

      const norm = item.text.trim().toUpperCase();
      for (let i = 0; i < this.texts.length; i++) {
        const ex = this.texts[i]!;
        if (!ex.bubble) continue;
        const dist = Math.hypot(ex.x - item.x, ex.y - item.y);
        const ageSec = ex.maxLife - ex.life;
        if (ex.text.trim().toUpperCase() === norm && (dist < 90 || (ageSec < 0.18 && dist < 160))) {
          ex.life = Math.max(ex.life, item.life);
          ex.maxLife = Math.max(ex.maxLife, item.maxLife);
          ex.scale = Math.min(1.55, Math.max(ex.scale, item.scale) * 1.08);
          ex.x = Math.max(minX, Math.min(maxX, ex.x * 0.5 + item.x * 0.5));
          ex.y = Math.max(118, Math.min(ex.y, item.y));
          return;
        }
      }
      // Offset overlapping different-word bubbles upward so both read crisply
      for (let pass = 0; pass < 3; pass++) {
        let bumped = false;
        for (let i = 0; i < this.texts.length; i++) {
          const ex = this.texts[i]!;
          if (!ex.bubble) continue;
          if (Math.hypot(ex.x - item.x, ex.y - item.y) < 70) {
            item.y -= 42;
            bumped = true;
            break;
          }
        }
        if (!bumped) break;
      }
      item.y = Math.max(118, item.y);

      // Cap concurrent active comic bubbles at 4 so chaotic moments stay readable
      let bubbleCount = 0;
      for (let i = 0; i < this.texts.length; i++) {
        if (this.texts[i]!.bubble) bubbleCount += 1;
      }
      while (bubbleCount >= 4) {
        const oldestIdx = this.texts.findIndex((t) => t.bubble);
        if (oldestIdx < 0) break;
        this.texts.splice(oldestIdx, 1);
        bubbleCount -= 1;
      }
    }
    pushCapped(this.texts, item, MAX_TEXTS);
  }

  private spawnFromEvent(ev: VfxEvent): void {
    const intensity = Math.max(0.4, Math.min(2.4, ev.intensity ?? 1));
    switch (ev.type) {
      case 'explosion':
        this.spawnExplosion(
          ev.x,
          ev.y,
          ev.radius ?? 56,
          ev.color ?? '#ff8a24',
          ev.secondaryColor ?? '#fff08a',
          intensity,
          true,
        );
        if (Math.abs(ev.y - this.groundY) < (ev.radius ?? 56) * 1.45) {
          this.spawnScorchMark(ev.x, ev.radius ?? 56, this.groundY);
        }
        if ((ev.radius ?? 56) >= 64) {
          const word = (ev.radius ?? 56) >= 92 ? 'BOOM!' : 'BAM!';
          this.pushFloatingText({
            x: ev.x + (Math.random() - 0.5) * 26,
            y: ev.y - (ev.radius ?? 56) * 0.65,
            vx: (Math.random() - 0.5) * 24,
            vy: -68,
            text: word,
            color: '#fff6b8',
            life: 0.58,
            maxLife: 0.58,
            scale: (ev.radius ?? 56) >= 92 ? 1.15 : 0.9,
            bubble: true,
            bubbleFill: '#ff6d1f',
            rot: (Math.random() - 0.5) * 0.28,
            gravity: 30,
            crit: false,
          });
        }
        break;
      case 'muzzle': {
        const ang = ev.angle ?? 0;
        const dx = Math.cos(ang);
        const dy = Math.sin(ang);
        const r = ev.radius ?? 26;
        for (let i = 0; i < 4; i++) {
          const sp = 110 + Math.random() * 180;
          const spread = (Math.random() - 0.5) * 0.45;
          const life = 0.14 + Math.random() * 0.12;
          pushCapped(
            this.sparks,
            {
              x: ev.x,
              y: ev.y,
              vx: Math.cos(ang + spread) * sp,
              vy: Math.sin(ang + spread) * sp,
              life,
              maxLife: life,
              color: i === 0 ? '#fff7c4' : ev.color ?? '#ffae33',
              size: 2.5 + Math.random() * 2,
              gravity: 160,
            },
            MAX_SPARKS,
          );
        }
        pushCapped(
          this.smoke,
          {
            x: ev.x + dx * r * 0.35,
            y: ev.y + dy * r * 0.35,
            vx: dx * 38 + (Math.random() - 0.5) * 18,
            vy: dy * 38 - 18,
            radius: 7 + intensity * 4,
            grow: 20,
            life: 0.36,
            maxLife: 0.36,
            color: '#6b6057',
            outline: 0.45,
            highlight: false,
            cluster: false,
            lobeAngle: Math.random() * Math.PI * 2,
          },
          MAX_SMOKE,
        );
        // Only shell (howitzer) and bullet (twin_mg) eject brass casings
        const col = (ev.color ?? '').toLowerCase();
        const isShell = col === '#ff9d2e' && r <= 23;
        const isBullet = col === '#ffe066' && r <= 18;
        if (isShell || isBullet) {
          this.spawnMuzzleCasing(ev.x - dx * 28, ev.y - dy * 10 - 6, dx >= 0 ? 1 : -1);
        }
        this.addShake(2.2 * intensity);
        break;
      }
      case 'spark': {
        const count = Math.round(5 * intensity);
        for (let i = 0; i < count; i++) {
          const a = ev.angle !== undefined ? ev.angle + (Math.random() - 0.5) * 1.4 : Math.random() * Math.PI * 2;
          const sp = 90 + Math.random() * 210 * intensity;
          const life = 0.2 + Math.random() * 0.18;
          pushCapped(
            this.sparks,
            {
              x: ev.x,
              y: ev.y,
              vx: Math.cos(a) * sp,
              vy: Math.sin(a) * sp - 40,
              life,
              maxLife: life,
              color: i % 3 === 0 ? '#fff7c9' : ev.color ?? '#ffa733',
              size: 2 + Math.random() * 2.4,
              gravity: 520,
            },
            MAX_SPARKS,
          );
        }
        break;
      }
      case 'smoke': {
        const count = Math.max(1, Math.round(2 * intensity));
        for (let i = 0; i < count; i++) {
          const life = 0.65 + Math.random() * 0.45;
          const rad = (ev.radius ?? 11) * (0.75 + Math.random() * 0.45);
          pushCapped(
            this.smoke,
            {
              x: ev.x + (Math.random() - 0.5) * 14,
              y: ev.y + (Math.random() - 0.5) * 10,
              vx: (ev.dx ?? 0) + (Math.random() - 0.5) * 28,
              vy: (ev.dy ?? -48) - Math.random() * 24,
              radius: rad,
              grow: 20 + Math.random() * 14,
              life,
              maxLife: life,
              color: ev.color ?? '#3f3630',
              outline: 0.58,
              highlight: false,
              cluster: rad >= 10,
              lobeAngle: Math.random() * Math.PI * 2,
            },
            MAX_SMOKE,
          );
        }
        break;
      }
      case 'debris':
      case 'crate_break': {
        const count = ev.type === 'crate_break' ? 12 : Math.round(7 * intensity);
        const kindBase = ev.type === 'crate_break' ? 'wood' : 'shard';
        for (let i = 0; i < count; i++) {
          const a = -Math.PI * (0.1 + Math.random() * 0.8);
          const sp = 110 + Math.random() * 230 * intensity;
          const life = 0.75 + Math.random() * 0.45;
          pushCapped(
            this.debris,
            {
              x: ev.x + (Math.random() - 0.5) * 18,
              y: ev.y + (Math.random() - 0.5) * 16,
              vx: Math.cos(a) * sp,
              vy: Math.sin(a) * sp - 60,
              angle: Math.random() * Math.PI * 2,
              vAngle: (Math.random() - 0.5) * 16,
              life,
              maxLife: life,
              color:
                ev.type === 'crate_break'
                  ? i % 3 === 0
                    ? '#c29248'
                    : '#7b5528'
                  : i % 3 === 0
                    ? '#f2a43b'
                    : ev.color ?? '#67645e',
              size: 5 + Math.random() * 5,
              kind: i === 0 && ev.type !== 'crate_break' ? 'gear' : kindBase,
              bounces: 0,
            },
            MAX_DEBRIS,
          );
        }
        if (ev.type === 'crate_break') {
          this.addShake(4.2);
          pushCapped(
            this.smoke,
            {
              x: ev.x,
              y: ev.y,
              vx: 0,
              vy: -20,
              radius: 20,
              grow: 24,
              life: 0.48,
              maxLife: 0.48,
              color: '#9b8667',
              outline: 0.52,
              highlight: true,
              cluster: true,
              lobeAngle: Math.random() * Math.PI * 2,
            },
            MAX_SMOKE,
          );
        }
        break;
      }
      case 'slash': {
        pushCapped(
          this.slashes,
          {
            x: ev.x,
            y: ev.y,
            angle: ev.angle ?? 0,
            radius: ev.radius ?? 56,
            life: 0.2,
            maxLife: 0.2,
            color: ev.color ?? '#ffe275',
          },
          MAX_SLASHES,
        );
        break;
      }
      case 'flame': {
        // Default burning flames upward (-PI/2); explicit directional flamer uses ev.angle
        const isRising = ev.angle === undefined;
        const ang = isRising ? -Math.PI / 2 : ev.angle!;
        const count = Math.round(3 * intensity);
        for (let i = 0; i < count; i++) {
          const spread = (Math.random() - 0.5) * (isRising ? 0.65 : 0.34);
          const sp = isRising ? 48 + Math.random() * 58 : 140 + Math.random() * 140;
          const life = 0.28 + Math.random() * 0.16;
          pushCapped(
            this.flames,
            {
              x: ev.x + (isRising ? (Math.random() - 0.5) * 18 : 0),
              y: ev.y,
              vx: Math.cos(ang + spread) * sp,
              vy: Math.sin(ang + spread) * sp - (isRising ? 28 : 14),
              radius: 8 + Math.random() * 9,
              life,
              maxLife: life,
              color: i === 0 ? '#fff08a' : i === 1 ? '#ff9d26' : '#f04e1f',
            },
            MAX_FLAMES,
          );
        }
        break;
      }
      case 'hit_text': {
        if (!ev.text) return;
        const upper = ev.text.toUpperCase();
        const isComicWord =
          /^(BAM|BOOM|CRUSH|PARRY|BREAK|KO|FLIP|SMASH|CRIT|BLOCK|GUARD|SUDDEN|FIGHT|GO|BOOST|POP|BOING|SLIP|100T|SWAP|JACKPOT|GIANT|MINI|SPRING|PARTY|BUBBLE)!*$/i.test(
            upper.replace(/\s+/g, ''),
          ) ||
          upper.includes('PARRY') ||
          upper.includes('BREAK') ||
          upper.includes('CRUSH') ||
          upper.includes('BOOST') ||
          upper.includes('弹射') ||
          upper.includes('救援空投') ||
          upper.includes('彩泡护盾') ||
          upper.includes('彩泡破') ||
          upper.includes('巨化暴走') ||
          upper.includes('缩小术') ||
          upper.includes('弹簧战车') ||
          upper.includes('礼花飞弹') ||
          upper.includes('香蕉打滑') ||
          upper.includes('弹力球') ||
          upper.includes('弹跳震波') ||
          upper.includes('百吨铁砧') ||
          upper.includes('100T砸扁') ||
          upper.includes('移形换影') ||
          upper.includes('小僚机') ||
          upper.includes('狂欢大奖') ||
          upper.includes('黄金礼盒') ||
          upper.includes('火力超载') ||
          upper.includes('极限疾射') ||
          upper.includes('维修+HP') ||
          upper.includes('空投大狂欢') ||
          upper.includes('失重弹跳派对') ||
          upper.includes('爆爆桶嘉年华') ||
          upper.includes('无限火力热潮') ||
          upper.includes('决胜狂欢时刻') ||
          upper.includes('KO!');
        const isCrit =
          upper.includes('!') ||
          upper.includes('CRIT') ||
          (intensity >= 1.25 && /^\d+$/.test(upper));
        const life = (ev.durationMs ?? (isComicWord ? 860 : 760)) / 1000;
        const bubbleFill = upper.includes('PARRY') || upper.includes('BOOST') || upper.includes('弹射')
          ? '#40d8ff'
          : upper.includes('POP') || upper.includes('BUBBLE') || upper.includes('彩泡')
            ? '#38d9ff'
            : upper.includes('JACKPOT') || upper.includes('狂欢大奖') || upper.includes('无限火力热潮')
              ? '#ff4fa3'
              : upper.includes('SWAP') || upper.includes('移形换影')
                ? '#c94aff'
                : upper.includes('MINI') || upper.includes('缩小术')
                  ? '#9b59ff'
                  : upper.includes('PARTY') || upper.includes('礼花飞弹')
                    ? '#ff5e8a'
                    : upper.includes('SLIP') || upper.includes('香蕉打滑')
                      ? '#f2c81b'
                      : upper.includes('BOING') || upper.includes('SPRING') || upper.includes('弹簧战车') || upper.includes('弹力球') || upper.includes('弹跳震波')
                        ? '#ffd426'
                        : upper.includes('100T') || upper.includes('百吨铁砧')
                          ? '#525f6e'
                          : upper.includes('GIANT') || upper.includes('巨化暴走')
                            ? '#ff9424'
                            : upper.includes('黄金礼盒') || upper.includes('空投大狂欢')
                              ? '#f5a623'
                              : upper.includes('小僚机') || upper.includes('失重弹跳派对') || upper.includes('极限疾射')
                                ? '#29b6e0'
                                : upper.includes('维修+HP')
                                  ? '#2ecc71'
                                  : upper.includes('火力超载') || upper.includes('爆爆桶嘉年华')
                                    ? '#ff7034'
                                    : upper.includes('决胜狂欢时刻')
                                      ? '#e63946'
                                      : upper.includes('救援空投')
                                        ? '#ff9f2e'
                                        : upper.includes('BREAK')
                                          ? '#ff4d2e'
                                          : upper.includes('CRUSH') || upper.includes('KO')
                                            ? '#ff2e2e'
                                            : upper.includes('GUARD') || upper.includes('BLOCK')
                                              ? '#7a8a96'
                                              : '#ffbe2e';
        this.pushFloatingText({
          x: ev.x + (Math.random() - 0.5) * 16,
          y: ev.y,
          vx: isComicWord ? (Math.random() - 0.5) * 28 : (Math.random() - 0.5) * 95,
          vy: isComicWord ? -92 : isCrit ? -168 : -132 - Math.random() * 34,
          text: ev.text,
          color: ev.color ?? (isComicWord ? '#fff9d1' : isCrit ? '#ffe04d' : '#fff4c4'),
          life,
          maxLife: life,
          scale: Math.max(0.85, Math.min(1.65, isCrit ? intensity * 1.18 : intensity)),
          bubble: isComicWord,
          bubbleFill,
          rot: isComicWord ? (Math.random() - 0.5) * 0.24 : 0,
          gravity: isComicWord ? 75 : 340,
          crit: isCrit,
        });
        break;
      }
      case 'shield_hit':
      case 'shield_break':
      case 'shockwave':
      case 'door_open':
      case 'boss_roar': {
        const endR =
          ev.radius ??
          (ev.type === 'boss_roar' ? 220 : ev.type === 'shield_break' ? 110 : ev.type === 'door_open' ? 130 : 88);
        const color =
          ev.color ??
          (ev.type === 'shield_hit'
            ? '#64ecff'
            : ev.type === 'shield_break'
              ? '#ff6b4a'
              : ev.type === 'door_open'
                ? '#ffd452'
                : ev.type === 'boss_roar'
                  ? '#ff7d2a'
                  : '#ffe280');
        const life = ev.type === 'boss_roar' ? 0.58 : 0.34;
        pushCapped(
          this.rings,
          {
            x: ev.x,
            y: ev.y,
            startR: 10,
            endR,
            life,
            maxLife: life,
            color,
            lineWidth: ev.type === 'boss_roar' ? 8 : 4.5,
          },
          MAX_RING_FX,
        );
        if (ev.type === 'shield_hit') {
          this.spawnHexShards(ev.x, ev.y, 4, '#7bf6ff');
        } else if (ev.type === 'shield_break') {
          this.spawnHexShards(ev.x, ev.y, 12, color);
          this.pushFloatingText({
            x: ev.x,
            y: ev.y - 34,
            vx: 0,
            vy: -88,
            text: 'BREAK!',
            color: '#fff8c4',
            life: 0.72,
            maxLife: 0.72,
            scale: 1.12,
            bubble: true,
            bubbleFill: '#ff4b36',
            rot: -0.1,
            gravity: 60,
            crit: true,
          });
          this.addShake(7.5);
          this.hitstopTimer = Math.max(this.hitstopTimer, 0.045);
        } else if (ev.type === 'boss_roar') {
          this.addShake(11);
        } else if (ev.type === 'shockwave') {
          this.addShake(5.5 * intensity);
          if (Math.abs(ev.y - this.groundY) < 48) {
            this.spawnScorchMark(ev.x, endR * 0.65, this.groundY);
          }
        }
        break;
      }
      case 'flip': {
        this.pushFloatingText({
          x: ev.x,
          y: ev.y - 26,
          vx: 0,
          vy: -96,
          text: ev.text ?? 'FLIP!',
          color: '#fff8c4',
          life: 0.74,
          maxLife: 0.74,
          scale: 1.15,
          bubble: true,
          bubbleFill: '#ff9d24',
          rot: 0.08,
          gravity: 60,
          crit: true,
        });
        this.addShake(5.2);
        this.spawnExplosion(ev.x, ev.y + 12, 26, '#ffd257', '#fff8d1', 0.45, false);
        break;
      }
      case 'pickup': {
        pushCapped(
          this.rings,
          {
            x: ev.x,
            y: ev.y,
            startR: 8,
            endR: 48,
            life: 0.3,
            maxLife: 0.3,
            color: ev.color ?? '#8df58c',
            lineWidth: 3.5,
          },
          MAX_RING_FX,
        );
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI * 2 * i) / 6;
          pushCapped(
            this.sparks,
            {
              x: ev.x,
              y: ev.y,
              vx: Math.cos(a) * 90,
              vy: Math.sin(a) * 90 - 40,
              life: 0.32,
              maxLife: 0.32,
              color: ev.color ?? '#b8ffae',
              size: 3,
              gravity: 80,
            },
            MAX_SPARKS,
          );
        }
        if (ev.text) {
          pushCapped(
            this.texts,
            {
              x: ev.x,
              y: ev.y - 16,
              vx: 0,
              vy: -68,
              text: ev.text,
              color: ev.color ?? '#b8ffae',
              life: 0.75,
              maxLife: 0.75,
              scale: 1.0,
              bubble: false,
              bubbleFill: '',
              rot: 0,
              gravity: 25,
              crit: false,
            },
            MAX_TEXTS,
          );
        }
        break;
      }
      case 'lightning': {
        const x2 = ev.x + (ev.dx ?? 120);
        const y2 = ev.y + (ev.dy ?? 0);
        const pts: Array<{ x: number; y: number }> = [{ x: ev.x, y: ev.y }];
        const segs = 6;
        for (let i = 1; i < segs; i++) {
          const t = i / segs;
          pts.push({
            x: ev.x + (x2 - ev.x) * t + (Math.random() - 0.5) * 24,
            y: ev.y + (y2 - ev.y) * t + (Math.random() - 0.5) * 24,
          });
        }
        pts.push({ x: x2, y: y2 });
        pushCapped(
          this.lightning,
          {
            x1: ev.x,
            y1: ev.y,
            x2,
            y2,
            life: 0.16,
            maxLife: 0.16,
            color: ev.color ?? '#7bf2ff',
            points: pts,
          },
          MAX_LIGHTNING,
        );
        break;
      }
      case 'boost': {
        // High-pressure cyan-white steam cone & rising hydraulic speed rings
        const ringCol = ev.color ?? '#6ef4ff';
        for (let r = 0; r < 2; r++) {
          pushCapped(
            this.rings,
            {
              x: ev.x,
              y: ev.y - 6 - r * 14,
              startR: 16 + r * 6,
              endR: (ev.radius ?? 56) + r * 12,
              life: 0.34 + r * 0.08,
              maxLife: 0.34 + r * 0.08,
              color: r === 0 ? '#ffffff' : ringCol,
              lineWidth: r === 0 ? 4.8 : 3.4,
              vy: -210 - r * 70,
              scaleY: 0.32,
            },
            MAX_RING_FX,
          );
        }
        // Upward jetting steam cone puffs
        const puffCount = Math.round(7 * intensity);
        for (let i = 0; i < puffCount; i++) {
          const life = 0.28 + Math.random() * 0.18;
          const spreadX = (Math.random() - 0.5) * 44;
          pushCapped(
            this.smoke,
            {
              x: ev.x + spreadX * 0.55,
              y: ev.y - 4 - Math.random() * 14,
              vx: spreadX * 1.6,
              vy: -220 - Math.random() * 210 * intensity,
              radius: 7 + Math.random() * 7,
              grow: 20,
              life,
              maxLife: life,
              color: i % 2 === 0 ? '#f4fdff' : '#b8f3ff',
              outline: 0.42,
              highlight: true,
              cluster: false,
              lobeAngle: Math.random() * Math.PI * 2,
            },
            MAX_SMOKE,
          );
        }
        // Vertical high-speed cyan/white spark needles
        for (let i = 0; i < 8; i++) {
          const life = 0.22 + Math.random() * 0.14;
          pushCapped(
            this.sparks,
            {
              x: ev.x + (Math.random() - 0.5) * 42,
              y: ev.y - Math.random() * 8,
              vx: (Math.random() - 0.5) * 65,
              vy: -260 - Math.random() * 220,
              life,
              maxLife: life,
              color: i % 2 === 0 ? '#ffffff' : ringCol,
              size: 2.4 + Math.random() * 1.8,
              gravity: 120,
            },
            MAX_SPARKS,
          );
        }
        this.addShake(3.2 * intensity);
        break;
      }
      case 'rubble': {
        // Rotating wood slats, cracked concrete blocks & riveted steel plates
        const count = Math.round(14 * intensity);
        const kinds: Array<'wood' | 'concrete' | 'steel' | 'gear'> = ['wood', 'concrete', 'steel'];
        for (let i = 0; i < count; i++) {
          const a = -Math.PI * (0.08 + Math.random() * 0.84);
          const sp = 115 + Math.random() * 250 * intensity;
          const life = 0.8 + Math.random() * 0.5;
          const kind = i === 0 ? 'gear' : kinds[i % kinds.length]!;
          const color =
            kind === 'wood'
              ? i % 2 === 0
                ? '#ab7c42'
                : '#6e4923'
              : kind === 'concrete'
                ? i % 2 === 0
                  ? '#909188'
                  : '#61625b'
                : kind === 'gear'
                  ? '#d69738'
                  : ev.color ?? '#5e656b';
          pushCapped(
            this.debris,
            {
              x: ev.x + (Math.random() - 0.5) * 38,
              y: ev.y + (Math.random() - 0.5) * 20,
              vx: Math.cos(a) * sp,
              vy: Math.sin(a) * sp - 70,
              angle: Math.random() * Math.PI * 2,
              vAngle: (Math.random() - 0.5) * 18,
              life,
              maxLife: life,
              color,
              size: kind === 'concrete' ? 6.5 + Math.random() * 5 : 5.5 + Math.random() * 5,
              kind,
              bounces: 0,
            },
            MAX_DEBRIS,
          );
        }
        // Billowing dust cloud puffs
        for (let i = 0; i < 5; i++) {
          const life = 0.55 + Math.random() * 0.3;
          pushCapped(
            this.smoke,
            {
              x: ev.x + (Math.random() - 0.5) * 48,
              y: ev.y + (Math.random() - 0.5) * 18,
              vx: (Math.random() - 0.5) * 58,
              vy: -32 - Math.random() * 44,
              radius: 15 + Math.random() * 10,
              grow: 24,
              life,
              maxLife: life,
              color: i % 2 === 0 ? '#9c9282' : '#6c655b',
              outline: 0.52,
              highlight: false,
              cluster: true,
              lobeAngle: Math.random() * Math.PI * 2,
            },
            MAX_SMOKE,
          );
        }
        this.addShake(5.5 * intensity);
        break;
      }
      case 'emp_ring': {
        const endR = ev.radius ?? 175;
        const col = ev.color ?? '#63f0ff';
        for (let r = 0; r < 2; r++) {
          pushCapped(
            this.rings,
            {
              x: ev.x,
              y: ev.y,
              startR: 12 + r * 14,
              endR: endR * (r === 0 ? 1 : 0.72),
              life: 0.34 + r * 0.1,
              maxLife: 0.34 + r * 0.1,
              color: r === 0 ? col : '#ffffff',
              lineWidth: r === 0 ? 6.5 : 3.2,
            },
            MAX_RING_FX,
          );
        }
        // Radial jagged EMP arcs around perimeter
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + Math.random() * 0.35;
          const x2 = ev.x + Math.cos(a) * endR * 0.85;
          const y2 = ev.y + Math.sin(a) * endR * 0.85;
          const pts: Array<{ x: number; y: number }> = [{ x: ev.x, y: ev.y }];
          for (let s = 1; s < 5; s++) {
            const t = s / 5;
            pts.push({
              x: ev.x + (x2 - ev.x) * t + (Math.random() - 0.5) * 26,
              y: ev.y + (y2 - ev.y) * t + (Math.random() - 0.5) * 26,
            });
          }
          pts.push({ x: x2, y: y2 });
          pushCapped(
            this.lightning,
            { x1: ev.x, y1: ev.y, x2, y2, life: 0.22, maxLife: 0.22, color: col, points: pts },
            MAX_LIGHTNING,
          );
        }
        this.spawnHexShards(ev.x, ev.y, 8, col);
        this.addShake(4.8 * intensity);
        break;
      }
      case 'cryo_burst': {
        const rad = ev.radius ?? 68;
        const col = ev.color ?? '#8ef6ff';
        pushCapped(
          this.rings,
          { x: ev.x, y: ev.y, startR: 8, endR: rad * 1.4, life: 0.32, maxLife: 0.32, color: col, lineWidth: 5 },
          MAX_RING_FX,
        );
        this.spawnHexShards(ev.x, ev.y, 10, '#c8fbff');
        for (let i = 0; i < 6; i++) {
          const life = 0.48 + Math.random() * 0.25;
          pushCapped(
            this.smoke,
            {
              x: ev.x + (Math.random() - 0.5) * rad * 0.7,
              y: ev.y + (Math.random() - 0.5) * rad * 0.45,
              vx: (Math.random() - 0.5) * 90,
              vy: -20 - Math.random() * 48,
              radius: 10 + Math.random() * 10,
              grow: 20,
              life,
              maxLife: life,
              color: i % 2 === 0 ? '#e6fcff' : '#80e5ff',
              outline: 0.35,
              highlight: true,
              cluster: false,
              lobeAngle: Math.random() * Math.PI * 2,
            },
            MAX_SMOKE,
          );
        }
        for (let i = 0; i < 8; i++) {
          const a = Math.random() * Math.PI * 2;
          const sp = 90 + Math.random() * 180;
          pushCapped(
            this.sparks,
            {
              x: ev.x,
              y: ev.y,
              vx: Math.cos(a) * sp,
              vy: Math.sin(a) * sp - 40,
              life: 0.3,
              maxLife: 0.3,
              color: i % 2 === 0 ? '#ffffff' : col,
              size: 2.8,
              gravity: 220,
            },
            MAX_SPARKS,
          );
        }
        this.addShake(3.6 * intensity);
        break;
      }
      case 'afterimage': {
        pushCapped(
          this.afterimages,
          {
            x: ev.x,
            y: ev.y,
            facing: (ev.dx ?? 1) >= 0 ? 1 : -1,
            life: (ev.durationMs ?? 240) / 1000,
            maxLife: (ev.durationMs ?? 240) / 1000,
            color: ev.color ?? '#5ee8ff',
            angle: ev.angle ?? 0,
          },
          20,
        );
        break;
      }
      case 'overdrive_burst': {
        const col = ev.color ?? '#ffae38';
        const secCol = ev.secondaryColor ?? '#fff7c4';
        this.spawnExplosion(ev.x, ev.y, ev.radius ?? 96, col, secCol, 1.35 * intensity, !this.reducedFlash);
        for (let r = 0; r < 2; r++) {
          pushCapped(
            this.rings,
            {
              x: ev.x,
              y: ev.y,
              startR: 16,
              endR: (ev.radius ?? 96) * (1.8 + r * 0.55),
              life: 0.42 + r * 0.14,
              maxLife: 0.42 + r * 0.14,
              color: r === 0 ? secCol : col,
              lineWidth: r === 0 ? 7 : 4.5,
            },
            MAX_RING_FX,
          );
        }
        pushCapped(
          this.beams,
          {
            x1: ev.x,
            y1: ev.y - 380,
            x2: ev.x,
            y2: ev.y + 42,
            life: 0.34,
            maxLife: 0.34,
            width: 58,
            color: col,
            vertical: true,
          },
          12,
        );
        this.pushFloatingText({
          x: ev.x,
          y: ev.y - 68,
          vx: 0,
          vy: -76,
          text: ev.text ?? 'OVERDRIVE!',
          color: '#fffce0',
          life: 0.92,
          maxLife: 0.92,
          scale: 1.18,
          bubble: true,
          bubbleFill: col,
          rot: -0.06,
          gravity: 40,
          crit: true,
        });
        this.addShake(9.5 * intensity);
        break;
      }
      case 'sniper_line': {
        const x2 = ev.dx !== undefined ? ev.x + ev.dx : ev.x + 560;
        const y2 = ev.dy !== undefined ? ev.y + ev.dy : ev.y;
        pushCapped(
          this.beams,
          {
            x1: ev.x,
            y1: ev.y,
            x2,
            y2,
            life: (ev.durationMs ?? 200) / 1000,
            maxLife: (ev.durationMs ?? 200) / 1000,
            width: ev.radius ?? 8,
            color: ev.color ?? '#ff3824',
            vertical: false,
          },
          12,
        );
        break;
      }
      case 'orbital_strike': {
        const w = ev.radius ?? 56;
        const col = ev.color ?? '#d56bff';
        pushCapped(
          this.beams,
          {
            x1: ev.x,
            y1: Math.min(-40, ev.y - 680),
            x2: ev.x,
            y2: ev.y + 8,
            life: (ev.durationMs ?? 420) / 1000,
            maxLife: (ev.durationMs ?? 420) / 1000,
            width: w,
            color: col,
            vertical: true,
          },
          12,
        );
        this.spawnExplosion(ev.x, ev.y, Math.max(54, w * 1.15), col, '#ffffff', 1.25 * intensity, !this.reducedFlash);
        this.spawnScorchMark(ev.x, Math.max(52, w * 1.15), ev.y);
        this.addShake(10.5 * intensity);
        break;
      }
    }
  }

  private spawnExplosion(
    x: number,
    y: number,
    radius: number,
    color: string,
    secondary: string,
    intensity: number,
    allowHitstop: boolean,
  ): void {
    pushCapped(
      this.explosions,
      {
        x,
        y,
        maxRadius: radius * 1.15,
        life: 0.34,
        maxLife: 0.34,
        color,
        secondaryColor: secondary,
        spikes: radius > 50 ? 11 : 8,
        rot: Math.random() * Math.PI,
      },
      MAX_EXPLOSIONS,
    );

    // Expanding shock ring
    pushCapped(
      this.rings,
      {
        x,
        y,
        startR: radius * 0.25,
        endR: radius * 1.55,
        life: 0.28,
        maxLife: 0.28,
        color: secondary,
        lineWidth: 4.5,
      },
      MAX_RING_FX,
    );

    // Billowing comic fire puffs (orange -> yellow -> warm white)
    const fireCount = Math.min(10, Math.max(4, Math.round((radius / 14) * intensity)));
    for (let i = 0; i < fireCount; i++) {
      const a = (Math.PI * 2 * i) / fireCount + (Math.random() - 0.5) * 0.5;
      const dist = Math.random() * radius * 0.42;
      const life = 0.32 + Math.random() * 0.2;
      pushCapped(
        this.smoke,
        {
          x: x + Math.cos(a) * dist,
          y: y + Math.sin(a) * dist * 0.72,
          vx: Math.cos(a) * (45 + Math.random() * 85),
          vy: Math.sin(a) * (35 + Math.random() * 65) - 65,
          radius: radius * (0.28 + Math.random() * 0.22),
          grow: radius * 0.55,
          life,
          maxLife: life,
          color: i % 3 === 0 ? secondary : i % 2 === 0 ? color : '#e8581c',
          outline: 0.78,
          highlight: true,
          cluster: false,
          lobeAngle: a,
        },
        MAX_SMOKE,
      );
    }

    // Thick black-brown arcade smoke clouds billowing upward (rendered behind fire puffs!)
    const smokeCount = Math.min(10, Math.max(3, Math.round((radius / 16) * intensity)));
    for (let i = 0; i < smokeCount; i++) {
      const a = -Math.PI * (0.18 + Math.random() * 0.64);
      const dist = Math.random() * radius * 0.55;
      const life = 0.75 + Math.random() * 0.45;
      pushCapped(
        this.smoke,
        {
          x: x + (Math.random() - 0.5) * radius * 0.75,
          y: y - Math.random() * radius * 0.45 + Math.sin(a) * dist * 0.25,
          vx: (Math.random() - 0.5) * 62,
          vy: -55 - Math.random() * 95,
          radius: radius * (0.3 + Math.random() * 0.22),
          grow: radius * 0.45,
          life,
          maxLife: life,
          color: i % 3 === 0 ? '#574636' : i % 2 === 0 ? '#3a2f26' : '#241e19',
          outline: 0.8,
          highlight: false,
          cluster: true,
          lobeAngle: Math.random() * Math.PI * 2,
        },
        MAX_SMOKE,
      );
    }

    // Bright sparks & flying metal shards
    const sparkCount = Math.min(14, Math.round(6 + radius * 0.14));
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 140 + Math.random() * 290 * intensity;
      const life = 0.24 + Math.random() * 0.22;
      pushCapped(
        this.sparks,
        {
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 90,
          life,
          maxLife: life,
          color: i % 2 === 0 ? '#fff2a6' : '#ff9926',
          size: 2.5 + Math.random() * 2.5,
          gravity: 540,
        },
        MAX_SPARKS,
      );
    }

    const debrisCount = radius >= 40 ? 6 : 2;
    for (let i = 0; i < debrisCount; i++) {
      const a = -Math.PI * (0.08 + Math.random() * 0.84);
      const sp = 120 + Math.random() * 260;
      const life = 0.85 + Math.random() * 0.4;
      pushCapped(
        this.debris,
        {
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 70,
          angle: Math.random() * Math.PI * 2,
          vAngle: (Math.random() - 0.5) * 18,
          life,
          maxLife: life,
          color: i % 2 === 0 ? '#4e4842' : '#9c5a2a',
          size: 4.5 + Math.random() * 5,
          kind: i === 0 && radius >= 50 ? 'gear' : 'shard',
          bounces: 0,
        },
        MAX_DEBRIS,
      );
    }

    this.addShake(Math.min(16, (radius / 11) * intensity + 2.5));
    if (allowHitstop && radius >= 62) {
      this.hitstopTimer = Math.max(this.hitstopTimer, 0.032);
    }
  }

  update(rawDtSec: number): void {
    const dt = Math.min(0.05, Math.max(0, rawDtSec));
    this.shakeMagnitude = Math.max(0, this.shakeMagnitude - dt * 32 - this.shakeMagnitude * dt * 4.5);

    for (let i = this.smoke.length - 1; i >= 0; i--) {
      const p = this.smoke[i]!;
      p.life -= dt;
      if (p.life <= 0) {
        this.smoke.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 1 - dt * 2.1;
      p.vy *= 1 - dt * 0.8;
      p.radius += p.grow * dt * (p.life / p.maxLife);
    }

    for (let i = this.flames.length - 1; i >= 0; i--) {
      const f = this.flames[i]!;
      f.life -= dt;
      if (f.life <= 0) {
        this.flames.splice(i, 1);
        continue;
      }
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.vx *= 1 - dt * 2.5;
      f.vy -= 85 * dt;
      f.radius += 26 * dt;
    }

    for (let i = this.hexShards.length - 1; i >= 0; i--) {
      const h = this.hexShards[i]!;
      h.life -= dt;
      if (h.life <= 0) {
        this.hexShards.splice(i, 1);
        continue;
      }
      h.vy += 420 * dt;
      h.x += h.vx * dt;
      h.y += h.vy * dt;
      h.angle += h.vAngle * dt;
    }

    for (let i = this.scorches.length - 1; i >= 0; i--) {
      this.scorches[i]!.life -= dt;
      if (this.scorches[i]!.life <= 0) this.scorches.splice(i, 1);
    }

    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i]!;
      s.life -= dt;
      if (s.life <= 0) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.vy += s.gravity * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
    }

    for (let i = this.debris.length - 1; i >= 0; i--) {
      const d = this.debris[i]!;
      d.life -= dt;
      if (d.life <= 0) {
        this.debris.splice(i, 1);
        continue;
      }
      d.vy += 680 * dt;
      d.x += d.vx * dt;
      d.y += d.vy * dt;
      d.angle += d.vAngle * dt;
      if (d.y > this.groundY - 4 && d.vy > 0 && d.bounces < 3) {
        d.y = this.groundY - 4;
        d.vy *= -0.44;
        d.vx *= 0.68;
        d.vAngle *= 0.7;
        d.bounces += 1;
      }
    }

    for (let i = this.explosions.length - 1; i >= 0; i--) {
      this.explosions[i]!.life -= dt;
      if (this.explosions[i]!.life <= 0) this.explosions.splice(i, 1);
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i]!;
      r.life -= dt;
      if (r.life <= 0) {
        this.rings.splice(i, 1);
        continue;
      }
      if (r.vy) {
        r.y += r.vy * dt;
      }
    }
    for (let i = this.slashes.length - 1; i >= 0; i--) {
      this.slashes[i]!.life -= dt;
      if (this.slashes[i]!.life <= 0) this.slashes.splice(i, 1);
    }
    for (let i = this.lightning.length - 1; i >= 0; i--) {
      this.lightning[i]!.life -= dt;
      if (this.lightning[i]!.life <= 0) this.lightning.splice(i, 1);
    }
    for (let i = this.afterimages.length - 1; i >= 0; i--) {
      this.afterimages[i]!.life -= dt;
      if (this.afterimages[i]!.life <= 0) this.afterimages.splice(i, 1);
    }
    for (let i = this.beams.length - 1; i >= 0; i--) {
      this.beams[i]!.life -= dt;
      if (this.beams[i]!.life <= 0) this.beams.splice(i, 1);
    }
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i]!;
      t.life -= dt;
      if (t.life <= 0) {
        this.texts.splice(i, 1);
        continue;
      }
      t.vy += t.gravity * dt;
      t.x += t.vx * dt;
      t.y += t.vy * dt;
      if (!t.bubble && t.y > this.groundY - 12 && t.vy > 0) {
        t.y = this.groundY - 12;
        t.vy *= -0.42;
        t.vx *= 0.65;
      }
      t.vx *= 1 - dt * 1.4;
    }
  }

  renderBehind(ctx: CanvasRenderingContext2D): void {
    // Ground blast scorch decals underneath entities and platforms
    for (let i = 0; i < this.scorches.length; i++) {
      const s = this.scorches[i]!;
      const fade = Math.min(1, s.life / 2.2);
      ctx.save();
      ctx.globalAlpha = 0.56 * fade;
      ctx.translate(s.x, s.y + 3);
      ctx.fillStyle = '#120d0a';
      ctx.beginPath();
      ctx.ellipse(0, 0, s.rx, s.ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 118, 36, 0.28)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.ellipse(0, 0, s.rx * 0.56, s.ry * 0.52, 0, 0, Math.PI * 2);
      ctx.stroke();
      // Subtle radial soot rays
      ctx.strokeStyle = '#120d0a';
      ctx.lineWidth = 2.2;
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * Math.PI * 2 + s.seed;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * s.rx * 0.4, Math.sin(a) * s.ry * 0.4);
        ctx.lineTo(Math.cos(a) * s.rx * 1.18, Math.sin(a) * s.ry * 1.18);
        ctx.stroke();
      }
      ctx.restore();
    }
  }

  renderFront(ctx: CanvasRenderingContext2D): void {
    // Pass 1: Dark billowing comic smoke clouds UNDER bright fire puffs
    for (let i = 0; i < this.smoke.length; i++) {
      const p = this.smoke[i]!;
      if (p.highlight) continue;
      const ratio = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = Math.min(1, ratio * 1.35);
      if (p.cluster && p.radius > 8) {
        const ox = Math.cos(p.lobeAngle) * p.radius * 0.55;
        const oy = Math.sin(p.lobeAngle) * p.radius * 0.36;
        drawComicSmokePuff(ctx, p.x - ox, p.y + oy * 0.6, p.radius * 0.72, p.color, p.outline * ratio, false);
        drawComicSmokePuff(ctx, p.x + ox * 0.85, p.y - oy * 0.5, p.radius * 0.68, p.color, p.outline * ratio, false);
      }
      drawComicSmokePuff(ctx, p.x, p.y, p.radius, p.color, p.outline * ratio, false);
      ctx.restore();
    }

    // Pass 2: Bright highlighted explosion fire puffs ON TOP of black smoke
    for (let i = 0; i < this.smoke.length; i++) {
      const p = this.smoke[i]!;
      if (!p.highlight) continue;
      const ratio = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = Math.min(1, ratio * 1.35);
      drawComicSmokePuff(ctx, p.x, p.y, p.radius, p.color, p.outline * ratio, true);
      ctx.restore();
    }

    // Flame clouds
    for (let i = 0; i < this.flames.length; i++) {
      const f = this.flames[i]!;
      const ratio = Math.max(0, f.life / f.maxLife);
      ctx.save();
      ctx.globalAlpha = Math.min(1, ratio * 1.4);
      drawComicSmokePuff(ctx, f.x, f.y, f.radius, f.color, 0.55 * ratio, true);
      ctx.restore();
    }

    // Shockwave rings
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i]!;
      const t = 1 - Math.max(0, r.life / r.maxLife);
      const radius = r.startR + (r.endR - r.startR) * (1 - Math.pow(1 - t, 3));
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - t);
      ctx.strokeStyle = r.color;
      ctx.lineWidth = Math.max(1.5, r.lineWidth * (1 - t * 0.7));
      ctx.beginPath();
      if (r.scaleY !== undefined && r.scaleY < 1) {
        ctx.ellipse(r.x, r.y, radius, radius * r.scaleY, 0, 0, Math.PI * 2);
      } else {
        ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Comic starburst explosion cores
    for (let i = 0; i < this.explosions.length; i++) {
      const ex = this.explosions[i]!;
      const t = 1 - Math.max(0, ex.life / ex.maxLife);
      const pop = t < 0.25 ? t / 0.25 : 1;
      const fade = Math.max(0, 1 - (t - 0.15) / 0.85);
      const rad = ex.maxRadius * (0.35 + pop * 0.7);
      ctx.save();
      ctx.translate(ex.x, ex.y);
      ctx.rotate(ex.rot + t * 0.25);
      ctx.globalAlpha = Math.min(1, fade * 1.2);

      // Outer orange jagged star
      ctx.beginPath();
      for (let k = 0; k < ex.spikes * 2; k++) {
        const a = (k / (ex.spikes * 2)) * Math.PI * 2;
        const rr = k % 2 === 0 ? rad : rad * 0.54;
        if (k === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = ex.color;
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Inner incandescent yellow-white core
      ctx.beginPath();
      for (let k = 0; k < ex.spikes * 2; k++) {
        const a = (k / (ex.spikes * 2)) * Math.PI * 2 + 0.15;
        const rr = k % 2 === 0 ? rad * 0.68 : rad * 0.34;
        if (k === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
        else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = ex.secondaryColor;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(0, 0, rad * 0.32 * (1 - t * 0.5), 0, Math.PI * 2);
      ctx.fillStyle = '#fffdf0';
      ctx.fill();

      ctx.restore();
    }

    // Melee slashes
    for (let i = 0; i < this.slashes.length; i++) {
      const s = this.slashes[i]!;
      const ratio = Math.max(0, s.life / s.maxLife);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.angle);
      ctx.globalAlpha = ratio;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 8 * ratio;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(0, 0, s.radius, -0.78, 0.78);
      ctx.stroke();
      ctx.strokeStyle = '#fffbe0';
      ctx.lineWidth = 3 * ratio;
      ctx.beginPath();
      ctx.arc(0, 0, s.radius - 2, -0.62, 0.62);
      ctx.stroke();
      ctx.restore();
    }

    // Dash ghost afterimages (behind bright particles)
    for (let i = 0; i < this.afterimages.length; i++) {
      const a = this.afterimages[i]!;
      const ratio = Math.max(0, a.life / a.maxLife);
      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(a.angle);
      ctx.scale(a.facing, 1);
      ctx.globalAlpha = ratio * 0.42;
      ctx.fillStyle = a.color;
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2;
      // Sleek tank silhouette ghost
      ctx.beginPath();
      ctx.moveTo(-38, -2);
      ctx.lineTo(-34, -36);
      ctx.lineTo(-10, -48);
      ctx.lineTo(28, -38);
      ctx.lineTo(42, -16);
      ctx.lineTo(38, -2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Lingering sniper laser lines & towering orbital strike beam pillars
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i]!;
      const ratio = Math.max(0, b.life / b.maxLife);
      const flashScale = this.reducedFlash ? 0.55 : 1;
      ctx.save();
      ctx.globalAlpha = Math.min(1, ratio * 1.25 * flashScale);
      ctx.lineCap = 'round';
      if (b.vertical) {
        const bw = b.width * (0.45 + ratio * 0.72);
        const grad = ctx.createLinearGradient(b.x1 - bw, 0, b.x1 + bw, 0);
        grad.addColorStop(0, withAlpha(b.color, 0));
        grad.addColorStop(0.28, b.color);
        grad.addColorStop(0.5, '#ffffff');
        grad.addColorStop(0.72, b.color);
        grad.addColorStop(1, withAlpha(b.color, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(b.x1 - bw, b.y1, bw * 2, b.y2 - b.y1);
        ctx.fillStyle = 'rgba(255,255,255,0.88)';
        ctx.fillRect(b.x1 - bw * 0.24, b.y1, bw * 0.48, b.y2 - b.y1);
      } else {
        ctx.strokeStyle = b.color;
        ctx.lineWidth = Math.max(2, b.width * ratio);
        ctx.beginPath();
        ctx.moveTo(b.x1, b.y1);
        ctx.lineTo(b.x2, b.y2);
        ctx.stroke();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = Math.max(1, b.width * 0.4 * ratio);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Lightning bolts
    for (let i = 0; i < this.lightning.length; i++) {
      const l = this.lightning[i]!;
      const ratio = Math.max(0, l.life / l.maxLife);
      ctx.save();
      ctx.globalAlpha = ratio;
      ctx.strokeStyle = l.color;
      ctx.lineWidth = 5 * ratio;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      l.points.forEach((pt, idx) => {
        if (idx === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2 * ratio;
      ctx.stroke();
      ctx.restore();
    }

    // Debris & brass casings
    for (let i = 0; i < this.debris.length; i++) {
      const d = this.debris[i]!;
      const ratio = Math.max(0, d.life / d.maxLife);
      ctx.save();
      ctx.translate(d.x, d.y);
      ctx.rotate(d.angle);
      ctx.globalAlpha = Math.min(1, ratio * 1.8);
      ctx.fillStyle = d.color;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 1.6;
      if (d.kind === 'casing') {
        ctx.fillRect(-d.size * 0.7, -d.size * 0.28, d.size * 1.4, d.size * 0.56);
        ctx.strokeRect(-d.size * 0.7, -d.size * 0.28, d.size * 1.4, d.size * 0.56);
      } else if (d.kind === 'gear') {
        ctx.beginPath();
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * Math.PI * 2;
          const r = k % 2 === 0 ? d.size * 1.15 : d.size * 0.78;
          if (k === 0) ctx.moveTo(Math.cos(a) * r, Math.sin(a) * r);
          else ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
        }
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, d.size * 0.35, 0, Math.PI * 2);
        ctx.fillStyle = INK;
        ctx.fill();
      } else if (d.kind === 'wood') {
        ctx.fillRect(-d.size * 0.95, -d.size * 0.32, d.size * 1.9, d.size * 0.64);
        ctx.strokeRect(-d.size * 0.95, -d.size * 0.32, d.size * 1.9, d.size * 0.64);
        ctx.beginPath();
        ctx.moveTo(-d.size * 0.6, 0);
        ctx.lineTo(d.size * 0.6, 0);
        ctx.stroke();
      } else if (d.kind === 'concrete') {
        ctx.beginPath();
        ctx.moveTo(-d.size * 0.85, -d.size * 0.5);
        ctx.lineTo(d.size * 0.3, -d.size * 0.8);
        ctx.lineTo(d.size * 0.9, -d.size * 0.1);
        ctx.lineTo(d.size * 0.55, d.size * 0.72);
        ctx.lineTo(-d.size * 0.5, d.size * 0.68);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else if (d.kind === 'steel') {
        ctx.fillRect(-d.size * 0.82, -d.size * 0.45, d.size * 1.64, d.size * 0.9);
        ctx.strokeRect(-d.size * 0.82, -d.size * 0.45, d.size * 1.64, d.size * 0.9);
        ctx.fillStyle = '#d4cab8';
        ctx.beginPath();
        ctx.arc(-d.size * 0.48, 0, Math.max(1.1, d.size * 0.14), 0, Math.PI * 2);
        ctx.arc(d.size * 0.48, 0, Math.max(1.1, d.size * 0.14), 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(-d.size, -d.size * 0.4);
        ctx.lineTo(d.size * 0.9, -d.size * 0.2);
        ctx.lineTo(d.size * 0.3, d.size * 0.7);
        ctx.lineTo(-d.size * 0.7, d.size * 0.5);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }

    // Sparks drawn as velocity streaks
    for (let i = 0; i < this.sparks.length; i++) {
      const s = this.sparks[i]!;
      const ratio = Math.max(0, s.life / s.maxLife);
      ctx.save();
      ctx.globalAlpha = Math.min(1, ratio * 1.5);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.size;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(s.x, s.y);
      ctx.lineTo(s.x - s.vx * 0.032, s.y - s.vy * 0.032);
      ctx.stroke();
      ctx.restore();
    }

    // Shattered hexagonal shield shards
    for (let i = 0; i < this.hexShards.length; i++) {
      const h = this.hexShards[i]!;
      const ratio = Math.max(0, h.life / h.maxLife);
      ctx.save();
      ctx.translate(h.x, h.y);
      ctx.rotate(h.angle);
      ctx.globalAlpha = ratio;
      const pts: Array<[number, number]> = [];
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 3) * k;
        pts.push([Math.cos(a) * h.size, Math.sin(a) * h.size * 0.86]);
      }
      tracePolygon(ctx, pts);
      ctx.fillStyle = withAlpha(h.color, 0.52);
      ctx.fill();
      ctx.strokeStyle = '#d4fdff';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // Floating bold comic combat text & starburst onomatopoeia bubbles
    for (let i = 0; i < this.texts.length; i++) {
      const t = this.texts[i]!;
      const ratio = Math.max(0, t.life / t.maxLife);
      const pop =
        ratio > 0.82
          ? 0.72 + (1 - (ratio - 0.82) / 0.18) * 0.58
          : 1 + Math.max(0, (ratio - 0.65) / 0.17) * 0.12;
      if (t.bubble) {
        drawComicBurstBubble(
          ctx,
          t.text,
          t.x,
          t.y,
          t.scale * pop,
          t.bubbleFill,
          t.color,
          t.rot,
          Math.min(1, ratio * 1.9),
        );
      } else {
        ctx.save();
        ctx.translate(t.x, t.y);
        ctx.scale(t.scale * pop, t.scale * pop);
        ctx.globalAlpha = Math.min(1, ratio * 1.9);
        ctx.font = t.crit
          ? '900 24px "Arial Black", "Impact", system-ui, sans-serif'
          : '900 20px "Arial Black", "Impact", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.strokeStyle = INK;
        ctx.lineWidth = t.crit ? 5.6 : 5;
        ctx.lineJoin = 'round';
        ctx.strokeText(t.text, 0, 0);
        ctx.fillStyle = t.color;
        ctx.fillText(t.text, 0, 0);
        ctx.restore();
      }
    }
  }
}
