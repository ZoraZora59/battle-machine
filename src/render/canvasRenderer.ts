import {
  getPlatformSlopeAngle,
  getPlatformSurfaceY,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  type CanvasRendererLike,
  type EmblemConfig,
  type GameSnapshot,
  type PlatformDef,
  type TitleShowcaseOptions,
  type UserPreferences,
  type VehicleBlueprint,
  type VehiclePreviewOptions,
  type VfxEvent,
} from '@shared/index';
import { drawRivet, drawSteelPlate, INK, tracePolygon, withAlpha } from './drawUtils';
import { clearEmblemCache, renderEmblemToContext } from './emblemRenderer';
import {
  drawBoss,
  drawBossLaserOverlay,
  drawDeployable,
  drawEntityVehicle,
  drawSniperLockLine,
  drawVehicle,
} from './vehicleRenderer';
import { VfxSystem } from './vfx';
import {
  AssetImageCache,
  drawAnvilImpactMarker,
  drawBackground,
  drawCrate,
  drawEntityWorldHud,
  drawForegroundParallax,
  drawGroundDeck,
  drawHazard,
  drawJumpPads,
  drawMoonBounceOverlay,
  drawMortarImpactMarker,
  drawPickup,
  drawPlatform,
  drawProjectile,
  drawScreenOverlays,
  drawSecretDoor,
  drawStageProps,
  drawSwapTelegraph,
  drawTutorialWorldBeacon,
  drawZoneGate,
} from './worldRenderer';

const DEFAULT_PRELOAD_URLS = [
  '/assets/art/title-bg.png',
  '/assets/art/bg-ruins.png',
  '/assets/art/bg-foundry.png',
  '/assets/art/bg-fortress.png',
  '/assets/art/bg-glacier.png',
  '/assets/art/bg-orbital.png',
  '/assets/art/bg-arena.png',
  '/assets/art/bg-arena-furnace.png',
  '/assets/art/bg-arena-dock.png',
  '/assets/art/bg-arena-frost.png',
  '/assets/art/bg-arena-sky.png',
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

export function createCanvasRenderer(): CanvasRendererLike & {
  setPreferences(prefs: Partial<UserPreferences>): void;
} {
  let canvas: HTMLCanvasElement | null = null;
  let lastSnapshotTick = -1;
  let lastRoundNumber = -1;
  let battleTimeSec = 0;
  let lastTitleExplosionBucket = -1;
  let lastTitleTimeSec: number | null = null;
  let lastSmokeEmitTime = 0;
  let lastBackingW = 0;
  let lastBackingH = 0;
  let lastDpr = 0;
  let lastStyleW = '';
  let lastStyleH = '';
  let lastShakeX = 0;
  let lastShakeY = 0;
  const preferences: UserPreferences = {
    screenShake: true,
    reducedFlash: false,
    showDpsMeter: true,
  };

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
    const backingW = Math.round(LOGICAL_WIDTH * dpr);
    const backingH = Math.round(LOGICAL_HEIGHT * dpr);

    // Avoid backing-store reallocation & style layout thrashing when unchanged
    if (target.width !== backingW || target.height !== backingH || lastBackingW !== backingW || lastBackingH !== backingH || lastDpr !== dpr) {
      target.width = backingW;
      target.height = backingH;
      lastBackingW = backingW;
      lastBackingH = backingH;
      lastDpr = dpr;
      const ctx = target.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }
    }

    const nextStyleW = `${fitW}px`;
    const nextStyleH = `${fitH}px`;
    if (lastStyleW !== nextStyleW) {
      target.style.width = nextStyleW;
      lastStyleW = nextStyleW;
    }
    if (lastStyleH !== nextStyleH) {
      target.style.height = nextStyleH;
      lastStyleH = nextStyleH;
    }
  }

  function findSupportSurfaceInfo(
    x: number,
    feetY: number,
    platforms: readonly PlatformDef[],
    groundY: number,
  ): { y: number; slopeAngle: number } {
    let bestY = groundY;
    let bestSlope = 0;
    for (let i = 0; i < platforms.length; i++) {
      const p = platforms[i]!;
      if (p.broken) continue;
      if (x >= p.x - 18 && x <= p.x + p.width + 18) {
        const surfY = getPlatformSurfaceY(p, x);
        if (surfY >= feetY - 16 && surfY < bestY) {
          bestY = surfY;
          bestSlope = getPlatformSlopeAngle(p);
        }
      }
    }
    return { y: bestY, slopeAngle: bestSlope };
  }

  function drawHookTether(
    ctx: CanvasRenderingContext2D,
    ownerX: number,
    ownerY: number,
    hookX: number,
    hookY: number,
    timeSec: number,
  ): void {
    ctx.save();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ownerX, ownerY);
    ctx.lineTo(hookX, hookY);
    ctx.stroke();

    ctx.strokeStyle = '#5ee8ff';
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    ctx.moveTo(ownerX, ownerY);
    const segs = 6;
    for (let i = 1; i < segs; i++) {
      const t = i / segs;
      const jitter = Math.sin(timeSec * 38 + i * 2.3) * 3.5;
      ctx.lineTo(ownerX + (hookX - ownerX) * t, ownerY + (hookY - ownerY) * t + jitter);
    }
    ctx.lineTo(hookX, hookY);
    ctx.stroke();

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([7, 7]);
    ctx.lineDashOffset = -timeSec * 120;
    ctx.beginPath();
    ctx.moveTo(ownerX, ownerY);
    ctx.lineTo(hookX, hookY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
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
      const paused = snapshot.phase === 'paused';
      const clampedDt = Math.max(0, Math.min(0.05, dtSec));
      const slowScale =
        snapshot.slowMoScale !== undefined && snapshot.slowMoScale > 0 && snapshot.slowMoScale < 1
          ? snapshot.slowMoScale
          : 1;
      const vfxDt = paused ? 0 : battleVfx.consumeHitstop(clampedDt * slowScale);
      battleTimeSec += vfxDt;

      // Clear lingering smoke/damage VFX cleanly when BO3 switches rounds
      if (
        snapshot.roundNumber !== undefined &&
        lastRoundNumber !== -1 &&
        snapshot.roundNumber !== lastRoundNumber
      ) {
        battleVfx.clear();
        lastSmokeEmitTime = 0;
        lastShakeX = 0;
        lastShakeY = 0;
      }
      lastRoundNumber = snapshot.roundNumber ?? -1;

      // Consume any VFX events carried inside the snapshot once per tick
      if (snapshot.tick !== lastSnapshotTick) {
        lastSnapshotTick = snapshot.tick;
        if (snapshot.vfxEvents && snapshot.vfxEvents.length > 0) {
          battleVfx.pushEvents(snapshot.vfxEvents);
        }
      }

      battleVfx.setGroundY(snapshot.groundY);
      battleVfx.setViewportBounds(snapshot.cameraX, snapshot.cameraX + LOGICAL_WIDTH);
      if (!paused) {
        battleVfx.update(vfxDt);

        // Emit exhaust smoke, damage sparks & wreckage blasts
        if (battleTimeSec - lastSmokeEmitTime > 0.14) {
          lastSmokeEmitTime = battleTimeSec;
          for (const ent of snapshot.entities) {
            if (!ent.alive) continue;
            const hpRatio = ent.maxHp > 0 ? ent.hp / ent.maxHp : 1;
            // Subtle tailpipe exhaust when driving
            if (Math.abs(ent.vx) > 40) {
              battleVfx.spawnAmbientSmoke(
                ent.x - ent.facing * 38,
                ent.y + ent.height - 46,
                5 + Math.random() * 2.5,
                '#766d63',
                -24,
              );
            }
            if (hpRatio < 0.65 || ent.flags.burningTimerMs > 0) {
              battleVfx.spawnAmbientSmoke(
                ent.x + (Math.random() - 0.5) * 20,
                ent.y + 12,
                hpRatio < 0.35 ? 11 : 7,
                hpRatio < 0.35 ? '#261f1a' : '#574c42',
                -48,
              );
              if (hpRatio < 0.4) {
                battleVfx.spawnSawSparks(ent.x + (Math.random() - 0.5) * 22, ent.y + ent.height * 0.45, Math.random() < 0.5 ? -1 : 1);
              }
            }
            if (ent.flags.meleeActive && ent.blueprint.secondaryId === 'secondary_chainsaw') {
              battleVfx.spawnSawSparks(ent.x + ent.facing * 52, ent.y + ent.height * 0.62, ent.facing);
            }
            if (ent.flags.chilled || (ent.cryoSlowTimerMs ?? 0) > 0) {
              battleVfx.spawnAmbientSmoke(
                ent.x + (Math.random() - 0.5) * 32,
                ent.y + ent.height * 0.55,
                8,
                '#c4f8ff',
                16,
              );
            }
            if (ent.flags.overdriving || (ent.overdriveActiveMs ?? 0) > 0) {
              battleVfx.spawnSawSparks(ent.x + (Math.random() - 0.5) * 38, ent.y + ent.height * 0.35, Math.random() < 0.5 ? -1 : 1);
            }
            if ((ent.flags.jackpotTimerMs ?? 0) > 0) {
              const rainbow = ['#ff4eb8', '#ffe047', '#58f7ff', '#7dff86', '#ff8c38', '#c870ff'];
              const col = rainbow[Math.floor(battleTimeSec * 12) % rainbow.length]!;
              battleVfx.pushEvents([
                {
                  id: 0,
                  type: 'spark',
                  x: ent.x + (Math.random() - 0.5) * 58 * (ent.sizeScale ?? 1),
                  y: ent.y + ent.height * (0.2 + Math.random() * 0.55),
                  color: col,
                  intensity: 0.65,
                },
              ]);
            } else if ((ent.flags.giantTimerMs ?? 0) > 0) {
              battleVfx.pushEvents([
                {
                  id: 0,
                  type: 'spark',
                  x: ent.x + (Math.random() - 0.5) * 62 * (ent.sizeScale ?? 1),
                  y: ent.y + ent.height * (0.25 + Math.random() * 0.5),
                  color: '#ffd845',
                  intensity: 0.55,
                },
              ]);
            }
          }
          if (snapshot.props && snapshot.props.length > 0) {
            for (const prop of snapshot.props) {
              if (!prop.alive) continue;
              const pRatio = prop.maxHp > 0 ? prop.hp / prop.maxHp : 1;
              if ((prop.kind === 'bunker_mg' || prop.kind === 'bunker_mortar') && pRatio < 0.65) {
                battleVfx.spawnAmbientSmoke(
                  prop.x + prop.width * (0.25 + Math.random() * 0.5),
                  prop.y + 16,
                  pRatio < 0.35 ? 12 : 8,
                  '#261f1a',
                  -52,
                );
              } else if (prop.kind === 'barrel' && pRatio < 0.5) {
                battleVfx.spawnSawSparks(prop.x + prop.width * 0.65, prop.y, Math.random() < 0.5 ? -1 : 1);
              }
            }
          }
          if (snapshot.boss && (snapshot.boss.alive || (snapshot.boss.deathProgress ?? 0) > 0)) {
            const bRatio = snapshot.boss.maxHp > 0 ? snapshot.boss.hp / snapshot.boss.maxHp : 1;
            const dyingBoss = !snapshot.boss.alive || (snapshot.boss.deathProgress ?? 0) > 0;
            if (dyingBoss || bRatio < 0.6 || snapshot.boss.phase >= 2) {
              battleVfx.spawnAmbientSmoke(
                snapshot.boss.x + (Math.random() - 0.5) * snapshot.boss.width * 0.6,
                snapshot.boss.y + 20 + Math.random() * 35,
                dyingBoss ? 18 : 14,
                dyingBoss ? '#1f1916' : '#2b221c',
                dyingBoss ? -78 : -62,
              );
              if (dyingBoss) {
                battleVfx.spawnSawSparks(
                  snapshot.boss.x + (Math.random() - 0.5) * snapshot.boss.width * 0.5,
                  snapshot.boss.y + snapshot.boss.height * 0.5,
                  Math.random() < 0.5 ? -1 : 1,
                );
              }
            }
          }
        }
      }

      // Unified Math.max camera shake (eliminates double-stacking) & freezes when paused or disabled
      const snapShake = preferences.screenShake ? (snapshot.cameraShake ?? 0) : 0;
      const vfxShake = preferences.screenShake ? battleVfx.getShakeMagnitude() : 0;
      const fusedShake = Math.max(snapShake * 0.85, vfxShake);
      if (!paused) {
        if (!preferences.screenShake || fusedShake <= 0.15) {
          lastShakeX = 0;
          lastShakeY = 0;
        } else {
          // Clamped strictly inside 1.07x background overscan margin (±44px X, ±25px Y)
          lastShakeX = Math.max(-18, Math.min(18, (Math.random() - 0.5) * 2 * fusedShake));
          lastShakeY = Math.max(-12, Math.min(12, (Math.random() - 0.5) * 1.4 * fusedShake));
        }
      }
      const totalShakeX = Math.round(lastShakeX);
      const totalShakeY = Math.round(lastShakeY);

      // 1) Parallax Background (screen space with 1.07x overscan, cameraY*0.25 linkage & synced shake)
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
        totalShakeX,
        totalShakeY,
        snapshot.cameraY,
        snapshot.mode === 'pvp' ? 0 : 0.25,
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

      // PVE / tutorial zone exit steel bulkhead gate (slides open once zone is cleared!)
      if (snapshot.mode === 'pve' || snapshot.mode === 'tutorial') {
        drawZoneGate(
          ctx,
          snapshot.worldWidth,
          snapshot.groundY,
          snapshot.zoneCleared,
          snapshot.isBossZone,
          battleTimeSec,
        );
      }

      // One-way elevated platforms (ramps, elevators, conveyors, destructible scaffolds)
      for (const plat of snapshot.platforms) {
        drawPlatform(ctx, plat, snapshot.groundY, battleTimeSec, snapshot.timeMs);
      }

      // Ground scorch marks underneath entities & props
      battleVfx.renderBehind(ctx);

      // Environmental hazards (saw pits / lava vents / steam jets / electric floors)
      for (const hazard of snapshot.hazards) {
        drawHazard(ctx, hazard, battleTimeSec);
      }

      // Hydraulic launch jump pads
      drawJumpPads(ctx, snapshot.jumpPads, battleTimeSec);

      // Random secret door blast hatch (PVE only)
      if (snapshot.secretDoor && snapshot.secretDoor.active) {
        drawSecretDoor(ctx, snapshot.secretDoor, battleTimeSec);
      }

      // Destructible military supply crates
      for (const crate of snapshot.crates) {
        drawCrate(ctx, crate, battleTimeSec);
      }

      // Collectible pickups
      for (const pickup of snapshot.pickups) {
        drawPickup(ctx, pickup, battleTimeSec);
      }

      // Explosive barrels, sandbag barricades & fixed armored turret bunkers
      drawStageProps(ctx, snapshot.props, battleTimeSec);

      // Slope-aware contact shadows projected directly onto ground, ramp, or moving platform beneath each vehicle!
      const entityGroundDists = new Map<string, number>();
      for (const ent of snapshot.entities) {
        if (!ent.alive) continue;
        const feetY = ent.y + ent.height;
        const support = findSupportSurfaceInfo(ent.x, feetY, snapshot.platforms, snapshot.groundY);
        const distFromSupport = Math.max(0, support.y - feetY);
        entityGroundDists.set(ent.id, distFromSupport);
        const shadowScale = Math.max(0.35, 1 - distFromSupport / 280) * (ent.sizeScale ?? 1);
        ctx.save();
        ctx.translate(ent.x, support.y + 2);
        if (support.slopeAngle !== 0) {
          ctx.rotate(support.slopeAngle);
        }
        ctx.fillStyle = `rgba(12, 9, 6, ${(0.42 * shadowScale).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(0, 0, 42 * shadowScale, 8 * shadowScale, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // Boss (kept visible while alive OR during 1.5s death explosion wreckage!)
      if (snapshot.boss && (snapshot.boss.alive || (snapshot.boss.deathProgress ?? 0) > 0)) {
        drawBoss(ctx, snapshot.boss, battleTimeSec, snapshot.groundY);
      }

      // Entities (enemies first, then P2, then P1 on top for visual clarity)
      const ordered = [...snapshot.entities].sort((a, b) => {
        const rank = (e: typeof a) => (e.isPlayer ? 3 : e.team === 'p2' ? 2 : 1);
        return rank(a) - rank(b);
      });
      const isVictory = snapshot.phase === 'victory';
      const entityById = new Map<string, typeof ordered[number]>();
      for (const ent of ordered) {
        entityById.set(ent.id, ent);
        drawEntityVehicle(
          ctx,
          ent,
          battleTimeSec,
          entityGroundDists.get(ent.id) ?? 0,
          isVictory && ent.isPlayer,
        );
      }

      // Deployed automatic sentry turrets, banana traps & party mini-drones
      if (snapshot.deployables && snapshot.deployables.length > 0) {
        for (const dep of snapshot.deployables) {
          drawDeployable(ctx, dep, battleTimeSec);
        }
      }

      // Teleport swap telegraph rings and connecting neon energy arc
      drawSwapTelegraph(ctx, ordered, battleTimeSec);

      // Live electromagnetic tether cables from firing vehicle to real flying hook projectiles
      for (const proj of snapshot.projectiles) {
        if (proj.kind !== 'hook') continue;
        const owner = entityById.get(proj.ownerId);
        if (owner && owner.alive) {
          drawHookTether(
            ctx,
            owner.x + owner.facing * 32,
            owner.y + owner.height - 28,
            proj.x,
            proj.y,
            battleTimeSec,
          );
        }
      }

      // Sniper mech crimson laser lock lines across world space
      for (const ent of ordered) {
        drawSniperLockLine(ctx, ent, battleTimeSec);
      }

      // Mortar & party anvil ground impact warning reticles & high-arc apex arrows
      for (const proj of snapshot.projectiles) {
        if (proj.kind === 'mortar') {
          drawMortarImpactMarker(ctx, proj, snapshot.groundY, battleTimeSec);
        } else if (proj.kind === 'party_anvil') {
          drawAnvilImpactMarker(ctx, proj, snapshot.groundY, battleTimeSec);
        }
      }

      // Projectiles
      for (const proj of snapshot.projectiles) {
        drawProjectile(ctx, proj, battleTimeSec, paused);
      }

      // Foreground Boss laser sweep beam (drawn IN FRONT of combatants!)
      if (snapshot.boss && snapshot.boss.alive && snapshot.boss.attackState === 'laser_sweep') {
        drawBossLaserOverlay(ctx, snapshot.boss, snapshot.groundY, battleTimeSec);
      }

      // Minimal diegetic tutorial target beacon arrow/light pillar
      if (snapshot.tutorialStep) {
        drawTutorialWorldBeacon(ctx, snapshot, battleTimeSec);
      }

      // VFX particles / comic explosions / starburst bubbles / hit text
      battleVfx.renderFront(ctx);

      // Compact world-space HP & PVP shield pips lifted cleanly above pilot helmet
      for (const ent of ordered) {
        drawEntityWorldHud(ctx, ent, snapshot.mode === 'pvp');
      }

      ctx.restore(); // end world space

      // Subtle 1.12x foreground framing girders/hooks for PVE/tutorial/arcade depth
      if (snapshot.mode !== 'pvp') {
        drawForegroundParallax(
          ctx,
          LOGICAL_WIDTH,
          LOGICAL_HEIGHT,
          snapshot.cameraX,
          snapshot.cameraY,
          battleTimeSec,
        );
      }

      // Low-gravity moon bounce star dust overlay
      if ((snapshot.gravityScale ?? 1) < 0.85) {
        drawMoonBounceOverlay(ctx, LOGICAL_WIDTH, LOGICAL_HEIGHT, snapshot.groundY, battleTimeSec);
      }

      // 3) Screen space overlays (GO! arrow, Boss warning banner, sudden death vignette)
      drawScreenOverlays(ctx, snapshot, battleTimeSec, preferences.reducedFlash);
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
      const previewElev = blueprint.primaryId === 'primary_mortar' ? -0.62 : -0.04;
      const previewSway = Math.sin(timeSec * 1.8) * 0.08;

      drawVehicle(ctx, {
        blueprint,
        cx,
        bottomY,
        scale,
        facing,
        wheelAngle: timeSec * (meleeDemo ? 3.2 : 0.9),
        legPhase: timeSec * (meleeDemo ? 6.5 : 2.2),
        aimAngle:
          facing === 1
            ? previewElev + previewSway
            : Math.PI - (previewElev + previewSway),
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
      const groundY = Math.min(height - 56, Math.round(height * 0.84) + 22);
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

      // Live patrolling duel demo positioned on lower-left foreground stage, leaving right hero tank unobstructed!
      const leftPhase = t * 0.85;
      const rightPhase = t * 0.72;
      const leftX = width * 0.14 + Math.sin(leftPhase) * 20;
      const rightX = width * 0.34 + Math.cos(rightPhase) * 16;
      const leftVx = Math.cos(leftPhase) * 17;
      const rightVx = -Math.sin(rightPhase) * 11.5;
      const fireBeat = t % 2.4;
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
            (leftX + rightX) * 0.5 + Math.sin(bucket * 3.1) * 32,
            groundY - 52 - Math.abs(Math.cos(bucket * 1.9)) * 28,
            52,
            0.95,
          );
          showcaseVfx.spawnAmbientSmoke(leftX - 36, groundY - 36, 11, '#3a3028', -46);
        }
      }

      const scale = Math.max(0.54, Math.min(0.78, (width / 1420) * 0.78));

      // Ground shadows
      ctx.fillStyle = 'rgba(10, 8, 6, 0.48)';
      ctx.beginPath();
      ctx.ellipse(leftX, groundY + 2, 50 * scale, 9 * scale, 0, 0, Math.PI * 2);
      ctx.ellipse(rightX, groundY + 2, 48 * scale, 8.5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      drawVehicle(ctx, {
        blueprint: options.leftBlueprint,
        cx: leftX,
        bottomY: groundY,
        scale,
        facing: 1,
        wheelAngle: Math.sin(leftPhase) * 1.8 + t * 0.4,
        legPhase: t * 3.6,
        aimAngle: -0.05,
        recoilOffset: firingLeft ? 8 : 0,
        muzzleFlash: firingLeft ? 1.1 : 0,
        meleeActive: fireBeat > 0.6 && fireBeat < 1.05,
        vx: leftVx * 4,
        grounded: true,
        timeSec: t,
      });

      drawVehicle(ctx, {
        blueprint: options.rightBlueprint,
        cx: rightX,
        bottomY: groundY,
        scale: scale * 0.94,
        facing: -1,
        // World wheel rotation sign matches horizontal travel (- left, + right)
        wheelAngle: Math.cos(rightPhase) * 1.6 - t * 0.4,
        legPhase: t * 3.2,
        aimAngle: Math.PI + 0.06,
        recoilOffset: firingRight ? 7 : 0,
        muzzleFlash: firingRight ? 0.95 : 0,
        hpRatio: 0.64,
        vx: rightVx * 4,
        grounded: true,
        timeSec: t,
      });

      // Occasional glowing tracer streaking between left-stage demo machines
      if (firingLeft) {
        const span = Math.max(20, rightX - leftX - 48 * scale);
        const px = leftX + 48 * scale + ((fireBeat - 0.25) / 0.2) * span;
        ctx.strokeStyle = '#ffeb75';
        ctx.lineWidth = 3.5;
        ctx.beginPath();
        ctx.moveTo(px - 28, groundY - 46 * scale);
        ctx.lineTo(px, groundY - 46 * scale);
        ctx.stroke();
      }

      showcaseVfx.renderFront(ctx);

      // Ground framing lip softly fading out before x = 44% so it never cuts across the hero tank roller
      const lipEndX = Math.round(width * 0.44);
      const lipGrad = ctx.createLinearGradient(0, 0, lipEndX, 0);
      lipGrad.addColorStop(0, INK);
      lipGrad.addColorStop(0.65, INK);
      lipGrad.addColorStop(1, withAlpha(INK, 0));
      ctx.strokeStyle = lipGrad;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, groundY + 1);
      ctx.lineTo(lipEndX, groundY + 1);
      ctx.stroke();

      ctx.restore();
    },

    setPreferences(prefs: Partial<UserPreferences>): void {
      if (prefs.screenShake !== undefined) {
        preferences.screenShake = Boolean(prefs.screenShake);
        battleVfx.setScreenShakeEnabled(preferences.screenShake);
        if (!preferences.screenShake) {
          lastShakeX = 0;
          lastShakeY = 0;
        }
      }
      if (prefs.reducedFlash !== undefined) {
        preferences.reducedFlash = Boolean(prefs.reducedFlash);
        battleVfx.setReducedFlash(preferences.reducedFlash);
      }
      if (prefs.showDpsMeter !== undefined) {
        preferences.showDpsMeter = Boolean(prefs.showDpsMeter);
      }
    },

    pushVfxEvents(events: VfxEvent[]): void {
      battleVfx.pushEvents(events);
    },

    clearVfx(): void {
      battleVfx.clear();
      showcaseVfx.clear();
      lastSnapshotTick = -1;
      lastRoundNumber = -1;
      lastSmokeEmitTime = 0;
      lastShakeX = 0;
      lastShakeY = 0;
    },

    dispose(): void {
      battleVfx.clear();
      showcaseVfx.clear();
      clearEmblemCache();
      imageCache.clear();
      canvas = null;
      lastRoundNumber = -1;
      lastBackingW = 0;
      lastBackingH = 0;
      lastDpr = 0;
      lastStyleW = '';
      lastStyleH = '';
      lastShakeX = 0;
      lastShakeY = 0;
    },
  };
}
