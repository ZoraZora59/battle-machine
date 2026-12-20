import type { VfxEvent } from '@shared/index';
import { drawComicSmokePuff, INK } from './drawUtils';

const MAX_SMOKE = 180;
const MAX_SPARKS = 220;
const MAX_DEBRIS = 96;
const MAX_FLAMES = 120;
const MAX_RING_FX = 32;
const MAX_SLASHES = 28;
const MAX_LIGHTNING = 24;
const MAX_TEXTS = 36;
const MAX_EXPLOSIONS = 22;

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
  kind: 'shard' | 'casing' | 'gear' | 'wood';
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

interface FloatingText {
  x: number;
  y: number;
  vy: number;
  text: string;
  color: string;
  life: number;
  maxLife: number;
  scale: number;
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
  private flames: FlameParticle[] = [];
  private explosions: ExplosionCore[] = [];
  private rings: RingFx[] = [];
  private slashes: SlashFx[] = [];
  private lightning: LightningFx[] = [];
  private texts: FloatingText[] = [];
  private seenIds = new Set<number>();

  private shakeMagnitude = 0;
  private hitstopTimer = 0;
  private groundY = 604;

  setGroundY(groundY: number): void {
    this.groundY = groundY;
  }

  getShakeOffset(): { x: number; y: number } {
    if (this.shakeMagnitude <= 0.15) return { x: 0, y: 0 };
    return {
      x: (Math.random() - 0.5) * 2 * this.shakeMagnitude,
      y: (Math.random() - 0.5) * 2 * this.shakeMagnitude,
    };
  }

  consumeHitstop(dtSec: number): number {
    if (this.hitstopTimer > 0) {
      this.hitstopTimer = Math.max(0, this.hitstopTimer - dtSec);
      return dtSec * 0.12;
    }
    return dtSec;
  }

  addShake(amount: number): void {
    this.shakeMagnitude = Math.min(20, Math.max(this.shakeMagnitude, amount));
  }

  clear(): void {
    this.smoke.length = 0;
    this.sparks.length = 0;
    this.debris.length = 0;
    this.flames.length = 0;
    this.explosions.length = 0;
    this.rings.length = 0;
    this.slashes.length = 0;
    this.lightning.length = 0;
    this.texts.length = 0;
    this.seenIds.clear();
    this.shakeMagnitude = 0;
    this.hitstopTimer = 0;
  }

  pushEvents(events: readonly VfxEvent[]): void {
    for (let i = 0; i < events.length; i++) {
      const ev = events[i]!;
      if (ev.id !== 0) {
        if (this.seenIds.has(ev.id)) continue;
        this.seenIds.add(ev.id);
        if (this.seenIds.size > 400) {
          this.seenIds.clear();
          this.seenIds.add(ev.id);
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
    pushCapped(
      this.smoke,
      {
        x,
        y,
        vx: (Math.random() - 0.5) * 18,
        vy,
        radius,
        grow: 18,
        life: 0.85,
        maxLife: 0.85,
        color,
        outline: 0.5,
        highlight: false,
      },
      MAX_SMOKE,
    );
  }

  spawnSawSparks(x: number, y: number, dirX: number): void {
    for (let i = 0; i < 3; i++) {
      pushCapped(
        this.sparks,
        {
          x,
          y,
          vx: dirX * (60 + Math.random() * 140) + (Math.random() - 0.5) * 80,
          vy: -60 - Math.random() * 140,
          life: 0.18 + Math.random() * 0.14,
          maxLife: 0.32,
          color: i % 2 === 0 ? '#fff09c' : '#ff9a2e',
          size: 2.2 + Math.random() * 2,
          gravity: 540,
        },
        MAX_SPARKS,
      );
    }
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
        break;
      case 'muzzle': {
        const ang = ev.angle ?? 0;
        const dx = Math.cos(ang);
        const dy = Math.sin(ang);
        const r = ev.radius ?? 26;
        for (let i = 0; i < 4; i++) {
          const sp = 110 + Math.random() * 180;
          const spread = (Math.random() - 0.5) * 0.45;
          pushCapped(
            this.sparks,
            {
              x: ev.x,
              y: ev.y,
              vx: Math.cos(ang + spread) * sp,
              vy: Math.sin(ang + spread) * sp,
              life: 0.14 + Math.random() * 0.12,
              maxLife: 0.26,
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
            outline: 0.42,
            highlight: false,
          },
          MAX_SMOKE,
        );
        this.spawnMuzzleCasing(ev.x - dx * 28, ev.y - dy * 10 - 6, dx >= 0 ? 1 : -1);
        this.addShake(2.2 * intensity);
        break;
      }
      case 'spark': {
        const count = Math.round(5 * intensity);
        for (let i = 0; i < count; i++) {
          const a = ev.angle !== undefined ? ev.angle + (Math.random() - 0.5) * 1.4 : Math.random() * Math.PI * 2;
          const sp = 90 + Math.random() * 210 * intensity;
          pushCapped(
            this.sparks,
            {
              x: ev.x,
              y: ev.y,
              vx: Math.cos(a) * sp,
              vy: Math.sin(a) * sp - 40,
              life: 0.2 + Math.random() * 0.18,
              maxLife: 0.38,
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
          pushCapped(
            this.smoke,
            {
              x: ev.x + (Math.random() - 0.5) * 14,
              y: ev.y + (Math.random() - 0.5) * 10,
              vx: (ev.dx ?? 0) + (Math.random() - 0.5) * 28,
              vy: (ev.dy ?? -48) - Math.random() * 24,
              radius: (ev.radius ?? 11) * (0.75 + Math.random() * 0.45),
              grow: 20 + Math.random() * 14,
              life: 0.65 + Math.random() * 0.45,
              maxLife: 1.1,
              color: ev.color ?? '#3f3630',
              outline: 0.55,
              highlight: false,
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
          pushCapped(
            this.debris,
            {
              x: ev.x + (Math.random() - 0.5) * 18,
              y: ev.y + (Math.random() - 0.5) * 16,
              vx: Math.cos(a) * sp,
              vy: Math.sin(a) * sp - 60,
              angle: Math.random() * Math.PI * 2,
              vAngle: (Math.random() - 0.5) * 16,
              life: 0.75 + Math.random() * 0.45,
              maxLife: 1.2,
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
              outline: 0.5,
              highlight: true,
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
        const ang = ev.angle ?? 0;
        const count = Math.round(3 * intensity);
        for (let i = 0; i < count; i++) {
          const spread = (Math.random() - 0.5) * 0.34;
          const sp = 140 + Math.random() * 140;
          pushCapped(
            this.flames,
            {
              x: ev.x,
              y: ev.y,
              vx: Math.cos(ang + spread) * sp,
              vy: Math.sin(ang + spread) * sp - 20,
              radius: 8 + Math.random() * 9,
              life: 0.28 + Math.random() * 0.14,
              maxLife: 0.42,
              color: i === 0 ? '#fff08a' : i === 1 ? '#ff9d26' : '#f04e1f',
            },
            MAX_FLAMES,
          );
        }
        break;
      }
      case 'hit_text': {
        if (!ev.text) return;
        pushCapped(
          this.texts,
          {
            x: ev.x + (Math.random() - 0.5) * 14,
            y: ev.y,
            vy: -76 - Math.random() * 24,
            text: ev.text,
            color: ev.color ?? '#fff2b0',
            life: (ev.durationMs ?? 780) / 1000,
            maxLife: (ev.durationMs ?? 780) / 1000,
            scale: Math.max(0.85, Math.min(1.55, intensity)),
          },
          MAX_TEXTS,
        );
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
        pushCapped(
          this.rings,
          {
            x: ev.x,
            y: ev.y,
            startR: 10,
            endR,
            life: ev.type === 'boss_roar' ? 0.58 : 0.34,
            maxLife: ev.type === 'boss_roar' ? 0.58 : 0.34,
            color,
            lineWidth: ev.type === 'boss_roar' ? 8 : 4.5,
          },
          MAX_RING_FX,
        );
        if (ev.type === 'boss_roar') this.addShake(11);
        else if (ev.type === 'shield_break') {
          this.addShake(7);
          this.hitstopTimer = Math.max(this.hitstopTimer, 0.045);
        } else if (ev.type === 'shockwave') {
          this.addShake(5.5 * intensity);
        }
        break;
      }
      case 'flip': {
        pushCapped(
          this.texts,
          {
            x: ev.x,
            y: ev.y - 24,
            vy: -92,
            text: ev.text ?? 'FLIP!',
            color: '#ffd04d',
            life: 0.72,
            maxLife: 0.72,
            scale: 1.25,
          },
          MAX_TEXTS,
        );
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
              vy: -62,
              text: ev.text,
              color: ev.color ?? '#b8ffae',
              life: 0.75,
              maxLife: 0.75,
              scale: 1.0,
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
      pushCapped(
        this.smoke,
        {
          x: x + Math.cos(a) * dist,
          y: y + Math.sin(a) * dist * 0.72,
          vx: Math.cos(a) * (45 + Math.random() * 85),
          vy: Math.sin(a) * (35 + Math.random() * 65) - 65,
          radius: radius * (0.28 + Math.random() * 0.22),
          grow: radius * 0.55,
          life: 0.32 + Math.random() * 0.2,
          maxLife: 0.52,
          color: i % 3 === 0 ? secondary : i % 2 === 0 ? color : '#e8581c',
          outline: 0.75,
          highlight: true,
        },
        MAX_SMOKE,
      );
    }

    // Thick black-brown arcade smoke clouds billowing upward
    const smokeCount = Math.min(10, Math.max(3, Math.round((radius / 16) * intensity)));
    for (let i = 0; i < smokeCount; i++) {
      const a = -Math.PI * (0.18 + Math.random() * 0.64);
      const dist = Math.random() * radius * 0.55;
      pushCapped(
        this.smoke,
        {
          x: x + (Math.random() - 0.5) * radius * 0.75,
          y: y - Math.random() * radius * 0.45 + Math.sin(a) * dist * 0.25,
          vx: (Math.random() - 0.5) * 62,
          vy: -55 - Math.random() * 95,
          radius: radius * (0.3 + Math.random() * 0.22),
          grow: radius * 0.45,
          life: 0.75 + Math.random() * 0.45,
          maxLife: 1.2,
          color: i % 3 === 0 ? '#574636' : i % 2 === 0 ? '#3a2f26' : '#241e19',
          outline: 0.78,
          highlight: false,
        },
        MAX_SMOKE,
      );
    }

    // Bright sparks & flying metal shards
    const sparkCount = Math.min(14, Math.round(6 + radius * 0.14));
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 140 + Math.random() * 290 * intensity;
      pushCapped(
        this.sparks,
        {
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 90,
          life: 0.24 + Math.random() * 0.22,
          maxLife: 0.46,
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
      pushCapped(
        this.debris,
        {
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 70,
          angle: Math.random() * Math.PI * 2,
          vAngle: (Math.random() - 0.5) * 18,
          life: 0.85 + Math.random() * 0.4,
          maxLife: 1.25,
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
      f.vy -= 45 * dt;
      f.radius += 26 * dt;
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
      this.rings[i]!.life -= dt;
      if (this.rings[i]!.life <= 0) this.rings.splice(i, 1);
    }
    for (let i = this.slashes.length - 1; i >= 0; i--) {
      this.slashes[i]!.life -= dt;
      if (this.slashes[i]!.life <= 0) this.slashes.splice(i, 1);
    }
    for (let i = this.lightning.length - 1; i >= 0; i--) {
      this.lightning[i]!.life -= dt;
      if (this.lightning[i]!.life <= 0) this.lightning.splice(i, 1);
    }
    for (let i = this.texts.length - 1; i >= 0; i--) {
      const t = this.texts[i]!;
      t.life -= dt;
      if (t.life <= 0) {
        this.texts.splice(i, 1);
        continue;
      }
      t.y += t.vy * dt;
      t.vy *= 1 - dt * 2.2;
    }
  }

  renderBehind(_ctx: CanvasRenderingContext2D): void {
    // Reserved for distant ground scorch or background haze if needed
  }

  renderFront(ctx: CanvasRenderingContext2D): void {
    // Smoke billows first (under bright flame starbursts)
    for (let i = 0; i < this.smoke.length; i++) {
      const p = this.smoke[i]!;
      const ratio = Math.max(0, p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = Math.min(1, ratio * 1.35);
      drawComicSmokePuff(ctx, p.x, p.y, p.radius, p.color, p.outline * ratio, p.highlight);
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
      ctx.arc(r.x, r.y, radius, 0, Math.PI * 2);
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
        ctx.fillRect(-d.size * 0.8, -d.size * 0.34, d.size * 1.6, d.size * 0.68);
        ctx.strokeRect(-d.size * 0.8, -d.size * 0.34, d.size * 1.6, d.size * 0.68);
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

    // Floating bold comic combat text
    for (let i = 0; i < this.texts.length; i++) {
      const t = this.texts[i]!;
      const ratio = Math.max(0, t.life / t.maxLife);
      const pop = ratio > 0.82 ? 1 + (1 - (ratio - 0.82) / 0.18) * 0.25 : 1;
      ctx.save();
      ctx.translate(t.x, t.y);
      ctx.scale(t.scale * pop, t.scale * pop);
      ctx.globalAlpha = Math.min(1, ratio * 1.9);
      ctx.font = '900 20px "Arial Black", "Impact", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 5;
      ctx.lineJoin = 'round';
      ctx.strokeText(t.text, 0, 0);
      ctx.fillStyle = t.color;
      ctx.fillText(t.text, 0, 0);
      ctx.restore();
    }
  }
}
