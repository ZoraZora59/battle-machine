import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createGameSession, FIXED_DT_MS } from '@engine/gameLoop';
import { createAudioController } from '@render/audio';
import { createCanvasRenderer } from '@render/canvasRenderer';
import {
  PRESET_BLUEPRINTS,
  PVE_STAGES,
  PVP_ARENAS,
  MemoryStorageAdapter,
  createNeutralInput,
  createStorageManager,
} from '@shared/index';

describe('Cross-module wiring integration', () => {
  it('verifies all 11 referenced background art files exist in public/assets/art and 5 PVP arena arts are unique', () => {
    const publicDir = resolve(process.cwd(), 'public');
    expect(PVE_STAGES).toHaveLength(5);
    expect(PVP_ARENAS).toHaveLength(5);

    const urls = new Set<string>(['/assets/art/title-bg.png']);
    for (const stage of PVE_STAGES) urls.add(stage.bgArt);
    for (const arena of PVP_ARENAS) urls.add(arena.bgArt);

    expect(urls.size).toBe(11);

    for (const url of urls) {
      const diskPath = resolve(publicDir, url.replace(/^\/+/, ''));
      expect(existsSync(diskPath), `Missing art asset: ${diskPath}`).toBe(true);
    }

    const pvpBgUrls = new Set(PVP_ARENAS.map((a) => a.bgArt));
    expect(pvpBgUrls.size).toBe(5);
    expect(pvpBgUrls.size).toBe(PVP_ARENAS.length);
  });

  it('keeps PVP spawn points clear of low platforms overhead', () => {
    for (const arena of PVP_ARENAS) {
      for (const spawnX of [arena.p1SpawnX, arena.p2SpawnX]) {
        const spawnMin = spawnX - 45;
        const spawnMax = spawnX + 45;
        for (const plat of arena.platforms) {
          if (plat.y < 460) continue;
          const overlaps = plat.x < spawnMax && plat.x + plat.width > spawnMin;
          expect(
            overlaps,
            `Arena ${arena.id} spawn x=${spawnX} overlaps low platform x=${plat.x}..${plat.x + plat.width} y=${plat.y}`,
          ).toBe(false);
        }
      }
    }
  });

  it('wires PVE session, pause/resume, secret door, event draining, and storage persistence', () => {
    const storage = createStorageManager(new MemoryStorageAdapter(), 'test_wiring_pve');
    const session = createGameSession();
    const audio = createAudioController();
    const renderer = createCanvasRenderer();

    const bp = storage.getActiveBlueprint();
    const initial = session.start({
      mode: 'pve',
      pveStageId: 'ruins',
      playerBlueprint: bp,
      seed: 42,
    });
    expect(initial.mode).toBe('pve');
    expect(initial.rules.allowPickups).toBe(true);
    expect(initial.rules.hasReserveAmmo).toBe(true);
    expect(initial.rules.hasShield).toBe(false);

    const input = createNeutralInput();
    input.firePrimary = true;
    const afterStep = session.step(FIXED_DT_MS * 4, input);
    expect(afterStep.tick).toBeGreaterThanOrEqual(3);

    const drained = session.drainEvents();
    audio.playBatch(drained.audio);
    renderer.pushVfxEvents(drained.vfx);
    const secondDrain = session.drainEvents();
    expect(secondDrain.vfx.length).toBe(0);
    expect(secondDrain.audio.length).toBe(0);

    expect(session.togglePause()).toBe(true);
    expect(session.getSnapshot().phase).toBe('paused');
    const pausedTick = session.getSnapshot().tick;
    session.step(FIXED_DT_MS * 3, input);
    expect(session.getSnapshot().tick).toBe(pausedTick);
    expect(session.togglePause()).toBe(false);

    const jumped = session.triggerSecretDoor();
    expect(typeof jumped).toBe('boolean');
    if (jumped) {
      const bossSnap = session.getSnapshot();
      expect(bossSnap.isBossZone).toBe(true);
      expect(bossSnap.boss).not.toBeNull();
    }

    const updated = storage.recordStageClear('ruins', 48.3, 160);
    expect(updated.clearedStageIds).toContain('ruins');
    expect(storage.isPartUnlocked('hull_dome')).toBe(true);

    audio.dispose();
    renderer.dispose();
  });

  it('wires PVP session rules cleanly with storage records', () => {
    const storage = createStorageManager(new MemoryStorageAdapter(), 'test_wiring_pvp');
    const session = createGameSession();
    const snap = session.start({
      mode: 'pvp',
      pvpArenaId: 'iron_pit',
      pvpOpponentType: 'ai',
      aiDifficulty: 'normal',
      playerBlueprint: PRESET_BLUEPRINTS[0]!,
      opponentBlueprint: PRESET_BLUEPRINTS[1]!,
      seed: 99,
    });

    expect(snap.mode).toBe('pvp');
    expect(snap.rules.allowPickups).toBe(false);
    expect(snap.rules.allowCrates).toBe(false);
    expect(snap.rules.hasReserveAmmo).toBe(false);
    expect(snap.rules.shieldCharges).toBe(3);
    expect(snap.crates.length).toBe(0);
    expect(snap.pickups.length).toBe(0);
    expect(snap.secretDoor).toBeNull();

    for (const ent of snap.entities) {
      expect(ent.reserveAmmo).toBe(0);
      expect(ent.shieldCharges).toBe(3);
      expect(ent.maxShieldCharges).toBe(3);
    }

    storage.recordPvpResult('win', 80);
    storage.recordPvpResult('win', 80);
    expect(storage.isPartUnlocked('secondary_hook')).toBe(true);
  });

  it('handles audio controller gracefully in headless Node without AudioContext', () => {
    const audio = createAudioController();
    expect(() => {
      audio.unlock();
      audio.setMuted(false);
      audio.setVolumes(0.5, 0.8);
      audio.play({ id: 1, type: 'fire_shell' });
      audio.playBgm('boss');
      audio.stopBgm();
      expect(audio.toggleMute()).toBe(true);
      audio.dispose();
    }).not.toThrow();
  });
});
