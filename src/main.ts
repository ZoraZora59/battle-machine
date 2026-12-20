import { createGameSession } from '@engine/gameLoop';
import { createAudioController } from '@render/audio';
import { createCanvasRenderer } from '@render/canvasRenderer';
import {
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  PRESET_BLUEPRINTS,
  createNeutralInput,
  defaultStorage,
} from '@shared/index';

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const canvas = document.createElement('canvas');
  canvas.width = LOGICAL_WIDTH;
  canvas.height = LOGICAL_HEIGHT;
  canvas.style.display = 'block';
  canvas.style.width = '100vw';
  canvas.style.height = '100vh';
  canvas.style.objectFit = 'contain';
  root.appendChild(canvas);

  const renderer = createCanvasRenderer();
  renderer.init(canvas);

  const audio = createAudioController();
  const save = defaultStorage.load();
  audio.setMuted(save.muted);
  audio.setVolumes(save.bgmVolume, save.sfxVolume);

  const session = createGameSession();
  const bp = defaultStorage.getActiveBlueprint() ?? PRESET_BLUEPRINTS[0]!;
  session.start({
    mode: 'pve',
    pveStageId: 'ruins',
    playerBlueprint: bp,
  });

  const ctx = canvas.getContext('2d');
  if (ctx) {
    const snap = session.step(16.67, createNeutralInput());
    renderer.renderBattle(ctx, snap, 1 / 60);
  }
}

bootstrap();
