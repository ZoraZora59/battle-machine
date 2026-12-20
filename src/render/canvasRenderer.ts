import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  type CanvasRendererLike,
  type EmblemConfig,
  type GameSnapshot,
  type TitleShowcaseOptions,
  type VehicleBlueprint,
  type VehiclePreviewOptions,
  type VfxEvent,
} from '@shared/index';
import { drawRivet, drawSteelPlate, INK, tracePolygon, withAlpha } from './drawUtils';
import { clearEmblemCache, renderEmblemToContext } from './emblemRenderer';
import { drawBoss, drawEntityVehicle, drawVehicle } from './vehicleRenderer';
import { VfxSystem } from './vfx';
import {
  AssetImageCache,
  drawBackground,
  drawCrate,
  drawEntityWorldHud,
  drawGroundDeck,
  drawHazard,
  drawPickup,
  drawPlatform,
  drawProjectile,
  drawScreenOverlays,
  drawSecretDoor,
} from './worldRenderer';

const DEFAULT_PRELOAD_URLS = [
  '/assets/art/title-bg.png',
  '/assets/art/bg-ruins.png',
  '/assets/art/bg-foundry.png',
  '/assets/art/bg-fortress.png',
  '/assets/art/bg-arena.png',
];

function drawHangarBackdrop(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  groundY: number,
  bgMode: 'transparent' | 'hangar' | 'blueprint',
  timeSec: number,
): void {
  if (bgMode === 'transparent') return;

  if (bgMode === 'blueprint') {
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, '#13283c');
    grad.addColorStop(1, '#0b1826');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(104, 210, 255, 0.14)';
    ctx.lineWidth = 1;
    const step = 24;
    for (let x = 0; x <= width; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }
    for (let y = 0; y <= height; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(104, 210, 255, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, groundY);
    ctx.lineTo(width, groundY);
    ctx.stroke();
    return;
  }

  // Hangar industrial steel turntable spotlight backdrop
  const bg = ctx.createLinearGradient(0, 0, 0, height);
  bg.addColorStop(0, '#1f1b17');
  bg.addColorStop(0.68, '#2d2620');
  bg.addColorStop(1, '#1a1612');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, width, height);

  // Overhead warm spotlight beam
  const spotX = width * 0.5;
  const spotGrad = ctx.createLinearGradient(spotX, 0, spotX, groundY + 12);
  spotGrad.addColorStop(0, 'rgba(255, 224, 152, 0.24)');
  spotGrad.addColorStop(0.65, 'rgba(255, 198, 108, 0.08)');
  spotGrad.addColorStop(1, 'rgba(255, 198, 108, 0)');
  tracePolygon(ctx, [
    [spotX - 70, 0],
    [spotX + 70, 0],
    [spotX + 185, groundY + 12],
    [spotX - 185, groundY + 12],
  ]);
  ctx.fillStyle = spotGrad;
  ctx.fill();

  // Subtle wall paneling lines
  ctx.strokeStyle = 'rgba(15, 11, 8, 0.45)';
  ctx.lineWidth = 2;
  for (let x = 64; x < width; x += 96) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, groundY);
    ctx.stroke();
  }

  // Raised steel turntable pedestal
  const pedW = Math.min(width * 0.78, 340);
  const pedX = spotX - pedW * 0.5;
  drawSteelPlate(ctx, pedX, groundY - 2, pedW, 18, '#5a5248', '#2a241f', 4, 2.8, 0.3);
  drawRivet(ctx, pedX + 14, groundY + 7, 2, '#c8bca6');
  drawRivet(ctx, pedX + pedW - 14, groundY + 7, 2, '#c8bca6');

  // Rotating subtle floor beacon highlight
  const scan = Math.sin(timeSec * 1.4) * (pedW * 0.32);
  ctx.fillStyle = withAlpha('#f5b841', 0.28);
  ctx.fillRect(spotX + scan - 22, groundY + 1, 44, 4);
}

export function createCanvasRenderer(): CanvasRendererLike {
  let canvas: HTMLCanvasElement | null = null;
  let lastSnapshotTick = -1;
  let battleTimeSec = 0;
  let lastTitleExplosionBucket = -1;
  let lastTitleTimeSec: number | null = null;
  let lastSmokeEmitTime = 0;

  const imageCache = new AssetImageCache();
  const battleVfx = new VfxSystem();
  const showcaseVfx = new VfxSystem();

  function applyLogicalCanvasSize(target: HTMLCanvasElement, cssW?: number, cssH?: number): void {
    const dpr = typeof window !== 'undefined' ? Math.max(1, Math.min(2, window.devicePixelRatio || 1)) : 1;
    const width = cssW && cssW > 0 ? cssW : LOGICAL_WIDTH;
    const height = cssH && cssH > 0 ? cssH : LOGICAL_HEIGHT;

    const aspect = LOGICAL_WIDTH / LOGICAL_HEIGHT;
    const fitW = width / height > aspect ? Math.round(height * aspect) : Math.round(width);
    const fitH = Math.round(fitW / aspect);

    target.width = Math.round(LOGICAL_WIDTH * dpr);
    target.height = Math.round(LOGICAL_HEIGHT * dpr);
    target.style.width = `${fitW}px`;
    target.style.height = `${fitH}px`;

    const ctx = target.getContext('2d');
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  return {
    init(target: HTMLCanvasElement): void {
      canvas = target;
      applyLogicalCanvasSize(target);
      void imageCache.preload(DEFAULT_PRELOAD_URLS);
    },

    resize(width?: number, height?: number): void {
      if (!canvas) return;
      if (width && height) {
        applyLogicalCanvasSize(canvas, width, height);
      } else {
        const parent = canvas.parentElement;
        if (parent) {
          applyLogicalCanvasSize(canvas, parent.clientWidth, parent.clientHeight);
        } else {
          applyLogicalCanvasSize(canvas);
        }
      }
    },

    setAssetBasePath(basePath: string): void {
      imageCache.setBasePath(basePath);
    },

    async preloadAssets(urls: string[]): Promise<void> {
      await imageCache.preload(urls);
    },

    renderBattle(ctx: CanvasRenderingContext2D, snapshot: GameSnapshot, dtSec: number): void {
      const clampedDt = Math.max(0, Math.min(0.05, dtSec));
      const vfxDt = snapshot.phase === 'paused' ? 0 : battleVfx.consumeHitstop(clampedDt);
      battleTimeSec += vfxDt;

      // Consume any VFX events carried inside the snapshot once per tick
      if (snapshot.tick !== lastSnapshotTick) {
        lastSnapshotTick = snapshot.tick;
        if (snapshot.vfxEvents && snapshot.vfxEvents.length > 0) {
          battleVfx.pushEvents(snapshot.vfxEvents);
        }
      }

      battleVfx.setGroundY(snapshot.groundY);
      if (snapshot.phase !== 'paused') {
        battleVfx.update(vfxDt);

        // Emit subtle ambient smoke & sparks from damaged vehicles/bosses
        if (battleTimeSec - lastSmokeEmitTime > 0.14) {
          lastSmokeEmitTime = battleTimeSec;
          for (const ent of snapshot.entities) {
            if (!ent.alive) continue;
            const hpRatio = ent.maxHp > 0 ? ent.hp / ent.maxHp : 1;
            if (hpRatio < 0.65 || ent.flags.burningTimerMs > 0) {
              battleVfx.spawnAmbientSmoke(
                ent.x + (Math.random() - 0.5) * 20,
                ent.y + 12,
                hpRatio < 0.35 ? 11 : 7,
                hpRatio < 0.35 ? '#261f1a' : '#574c42',
                -48,
              );
            }
            if (ent.flags.meleeActive && ent.blueprint.secondaryId === 'secondary_chainsaw') {
              battleVfx.spawnSawSparks(ent.x + ent.facing * 52, ent.y + ent.height * 0.62, ent.facing);
            }
          }
          if (snapshot.boss && snapshot.boss.alive) {
            const bRatio = snapshot.boss.maxHp > 0 ? snapshot.boss.hp / snapshot.boss.maxHp : 1;
            if (bRatio < 0.6 || snapshot.boss.phase >= 2) {
              battleVfx.spawnAmbientSmoke(
                snapshot.boss.x + (Math.random() - 0.5) * snapshot.boss.width * 0.5,
                snapshot.boss.y + 20,
                14,
                '#2b221c',
                -62,
              );
            }
          }
        }
      }

      // Compute DPR-independent logical viewport shake offset
      const snapShake = snapshot.cameraShake ?? 0;
      const shakeOffset = battleVfx.getShakeOffset();
      const totalShakeX =
        shakeOffset.x + (snapShake > 0.1 ? (Math.random() - 0.5) * snapShake * 1.4 : 0);
      const totalShakeY =
        shakeOffset.y + (snapShake > 0.1 ? (Math.random() - 0.5) * snapShake * 1.2 : 0);

      // 1) Parallax Background (screen space)
      ctx.save();
      const hasBgArt = Boolean(imageCache.get(snapshot.bgArt));
      drawBackground(
        ctx,
        imageCache,
        snapshot.bgArt,
        LOGICAL_WIDTH,
        LOGICAL_HEIGHT,
        snapshot.groundY,
        snapshot.cameraX,
        battleTimeSec,
        snapshot.skyTint,
        snapshot.mode === 'pvp' ? 0 : 0.28,
      );

      // 2) World Space Layer
      ctx.save();
      ctx.translate(-Math.round(snapshot.cameraX) + totalShakeX, -Math.round(snapshot.cameraY) + totalShakeY);

      // Ground deck & arena walls
      drawGroundDeck(
        ctx,
        snapshot.worldWidth,
        snapshot.groundY,
        snapshot.worldHeight,
        snapshot.wallInset,
        snapshot.mode === 'pvp',
        snapshot.accentColor,
        hasBgArt,
      );

      // One-way elevated platforms
      for (const plat of snapshot.platforms) {
        drawPlatform(ctx, plat);
      }

      // Environmental hazards (saw pits / lava vents / steam jets / electric floors)
      for (const hazard of snapshot.hazards) {
        drawHazard(ctx, hazard, battleTimeSec);
      }

      // Random secret door blast hatch (PVE only)
      if (snapshot.secretDoor && snapshot.secretDoor.active) {
        drawSecretDoor(ctx, snapshot.secretDoor, battleTimeSec);
      }

      // Destructible military supply crates
      for (const crate of snapshot.crates) {
        drawCrate(ctx, crate);
      }

      // Collectible pickups
      for (const pickup of snapshot.pickups) {
        drawPickup(ctx, pickup, battleTimeSec);
      }

      // Contact shadows under entities
      for (const ent of snapshot.entities) {
        if (!ent.alive) continue;
        const distFromGround = Math.max(0, snapshot.groundY - (ent.y + ent.height));
        const shadowScale = Math.max(0.35, 1 - distFromGround / 320);
        ctx.fillStyle = `rgba(12, 9, 6, ${(0.4 * shadowScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(ent.x, snapshot.groundY + 2, 42 * shadowScale, 8 * shadowScale, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Boss behind/aligned with combatants
      if (snapshot.boss && snapshot.boss.alive) {
        drawBoss(ctx, snapshot.boss, battleTimeSec);
      }

      // Entities (enemies first, then P2, then P1 on top for visual clarity)
      const ordered = [...snapshot.entities].sort((a, b) => {
        const rank = (e: typeof a) => (e.isPlayer ? 3 : e.team === 'p2' ? 2 : 1);
        return rank(a) - rank(b);
      });
      for (const ent of ordered) {
        drawEntityVehicle(ctx, ent, battleTimeSec);
      }

      // Projectiles
      for (const proj of snapshot.projectiles) {
        drawProjectile(ctx, proj, battleTimeSec);
      }

      // VFX particles / comic explosions / hit text
      battleVfx.renderFront(ctx);

      // Compact world-space HP & PVP shield pips above combatants
      for (const ent of ordered) {
        drawEntityWorldHud(ctx, ent, snapshot.mode === 'pvp');
      }

      ctx.restore(); // end world space

      // 3) Screen space overlays (GO! arrow, Boss warning banner, sudden death vignette)
      drawScreenOverlays(ctx, snapshot, battleTimeSec);
      ctx.restore();
    },

    renderVehiclePreview(
      ctx: CanvasRenderingContext2D,
      blueprint: VehicleBlueprint,
      width: number,
      height: number,
      options?: VehiclePreviewOptions,
    ): void {
      const timeSec = options?.timeSec ?? 0;
      const facing = options?.facing ?? 1;
      const scale = options?.scale ?? Math.min(width / 170, height / 138);
      const cx = options?.x ?? width * 0.5;
      const bottomY = options?.y ?? height * 0.78;
      const bgMode = options?.bgMode ?? 'hangar';

      ctx.save();
      ctx.clearRect(0, 0, width, height);

      drawHangarBackdrop(ctx, width, height, bottomY, bgMode, timeSec);

      // Optional tint plate for subtle card accents
      if (options?.tintColor && bgMode !== 'transparent') {
        ctx.fillStyle = withAlpha(options.tintColor, 0.14);
        ctx.fillRect(0, 0, width, height);
      }

      if (options?.showGrid) {
        ctx.strokeStyle = 'rgba(242, 164, 59, 0.14)';
        ctx.lineWidth = 1;
        for (let x = 0; x <= width; x += 28) {
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, height);
          ctx.stroke();
        }
        for (let y = 0; y <= height; y += 28) {
          ctx.beginPath();
          ctx.moveTo(0, y);
          ctx.lineTo(width, y);
          ctx.stroke();
        }
      }

      if (options?.showGroundShadow !== false) {
        ctx.fillStyle = 'rgba(10, 8, 6, 0.44)';
        ctx.beginPath();
        ctx.ellipse(cx, bottomY + 3, 52 * scale, 10 * scale, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      const firePulse = options?.fireDemo ? Math.max(0, Math.sin(timeSec * 14)) : 0;
      const recoil = options?.fireDemo ? firePulse * 9 : 0;
      const meleeDemo = Boolean(options?.meleeDemo);

      drawVehicle(ctx, {
        blueprint,
        cx,
        bottomY,
        scale,
        facing,
        wheelAngle: timeSec * (meleeDemo ? 3.2 : 0.9),
        legPhase: timeSec * (meleeDemo ? 6.5 : 2.2),
        aimAngle: facing === 1 ? -0.04 + Math.sin(timeSec * 1.8) * 0.08 : Math.PI + 0.04,
        recoilOffset: recoil,
        muzzleFlash: firePulse > 0.35 ? firePulse : 0,
        meleeActive: meleeDemo,
        hpRatio: 1,
        grounded: true,
        vx: meleeDemo ? facing * 90 : 0,
        timeSec,
        showEmblem: options?.showEmblem !== false,
        highlightSlot: options?.highlightSlot ?? null,
      });

      ctx.restore();
    },

    renderEmblemPreview(
      ctx: CanvasRenderingContext2D,
      emblem: EmblemConfig,
      width: number,
      height: number,
    ): void {
      ctx.save();
      ctx.clearRect(0, 0, width, height);
      const size = Math.min(width, height);
      ctx.translate((width - size) * 0.5, (height - size) * 0.5);
      renderEmblemToContext(ctx, emblem, size);
      ctx.restore();
    },

    renderTitleShowcase(
      ctx: CanvasRenderingContext2D,
      width: number,
      height: number,
      options: TitleShowcaseOptions,
    ): void {
      const t = options.timeSec;
      const groundY = Math.round(height * 0.84);
      const bgUrl = options.bgArt ?? '/assets/art/title-bg.png';
      const hasTitleArt = Boolean(imageCache.get(bgUrl));

      ctx.save();
      ctx.clearRect(0, 0, width, height);

      // Cover-render title artwork (or rich industrial dusk fallback)
      drawBackground(
        ctx,
        imageCache,
        bgUrl,
        width,
        height,
        groundY,
        0,
        t,
        '#b89c78',
        0,
      );

      if (hasTitleArt) {
        // Subtle left-side scrim keeps minimalist title typography ultra-legible
        const scrim = ctx.createLinearGradient(0, 0, width * 0.62, 0);
        scrim.addColorStop(0, 'rgba(14, 11, 8, 0.72)');
        scrim.addColorStop(0.65, 'rgba(14, 11, 8, 0.34)');
        scrim.addColorStop(1, 'rgba(14, 11, 8, 0)');
        ctx.fillStyle = scrim;
        ctx.fillRect(0, 0, width * 0.62, height);
      }

      // Live patrolling duel demo silhouettes along the right-lower stage
      const leftX = width * 0.58 + Math.sin(t * 0.85) * 28;
      const rightX = width * 0.86 + Math.cos(t * 0.75) * 22;
      const fireBeat = (t % 2.4);
      const firingLeft = fireBeat > 0.25 && fireBeat < 0.45;
      const firingRight = fireBeat > 1.35 && fireBeat < 1.55;

      const dtTitle = lastTitleTimeSec === null ? 0.016 : Math.max(0, Math.min(0.05, t - lastTitleTimeSec));
      lastTitleTimeSec = t;
      showcaseVfx.setGroundY(groundY);
      showcaseVfx.update(dtTitle);

      if (options.explodeCycle !== false) {
        const bucket = Math.floor(t / 2.2);
        if (bucket !== lastTitleExplosionBucket) {
          lastTitleExplosionBucket = bucket;
          showcaseVfx.spawnAmbientExplosion(
            rightX - 30 + Math.sin(bucket * 3.1) * 44,
            groundY - 56 - Math.abs(Math.cos(bucket * 1.9)) * 42,
            66,
            1.15,
          );
          showcaseVfx.spawnAmbientSmoke(leftX - 40, groundY - 40, 12, '#3a3028', -46);
        }
      }

      const scale = Math.max(0.75, Math.min(1.2, width / 1180));

      // Ground shadows
      ctx.fillStyle = 'rgba(10, 8, 6, 0.48)';
      ctx.beginPath();
      ctx.ellipse(leftX, groundY + 2, 52 * scale, 10 * scale, 0, 0, Math.PI * 2);
      ctx.ellipse(rightX, groundY + 2, 50 * scale, 9 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      drawVehicle(ctx, {
        blueprint: options.leftBlueprint,
        cx: leftX,
        bottomY: groundY,
        scale,
        facing: 1,
        wheelAngle: t * 2.4,
        legPhase: t * 4.2,
        aimAngle: -0.05,
        recoilOffset: firingLeft ? 8 : 0,
        muzzleFlash: firingLeft ? 1.15 : 0,
        meleeActive: fireBeat > 0.6 && fireBeat < 1.1,
        vx: 110,
        grounded: true,
        timeSec: t,
      });

      drawVehicle(ctx, {
        blueprint: options.rightBlueprint,
        cx: rightX,
        bottomY: groundY,
        scale: scale * 0.94,
        facing: -1,
        wheelAngle: -t * 1.8,
        legPhase: t * 3.5,
        aimAngle: Math.PI + 0.08,
        recoilOffset: firingRight ? 7 : 0,
        muzzleFlash: firingRight ? 1.0 : 0,
        hpRatio: 0.58,
        vx: -70,
        grounded: true,
        timeSec: t,
      });

      // Occasional glowing tracer streaking between demo machines
      if (firingLeft) {
        const px = leftX + 68 * scale + (fireBeat - 0.25) * 900;
        ctx.strokeStyle = '#ffeb75';
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(px - 36, groundY - 46 * scale);
        ctx.lineTo(px, groundY - 46 * scale);
        ctx.stroke();
      }

      showcaseVfx.renderFront(ctx);

      // Clean ground framing lip
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, groundY + 1);
      ctx.lineTo(width, groundY + 1);
      ctx.stroke();

      ctx.restore();
    },

    pushVfxEvents(events: VfxEvent[]): void {
      battleVfx.pushEvents(events);
    },

    clearVfx(): void {
      battleVfx.clear();
      showcaseVfx.clear();
      lastSnapshotTick = -1;
      lastSmokeEmitTime = 0;
    },

    dispose(): void {
      battleVfx.clear();
      showcaseVfx.clear();
      clearEmblemCache();
      imageCache.clear();
      canvas = null;
    },
  };
}
