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

/**
 * Minimal Phase 0 stub implementing CanvasRendererLike.
 * Replaced by full illustrated Canvas 2D renderer in Phase 1.
 */
export function createCanvasRenderer(): CanvasRendererLike {
  let canvas: HTMLCanvasElement | null = null;

  return {
    init(target: HTMLCanvasElement): void {
      canvas = target;
      canvas.width = LOGICAL_WIDTH;
      canvas.height = LOGICAL_HEIGHT;
    },

    resize(width: number = LOGICAL_WIDTH, height: number = LOGICAL_HEIGHT): void {
      if (!canvas) return;
      canvas.width = width;
      canvas.height = height;
    },

    async preloadAssets(_urls: string[]): Promise<void> {
      // Stub: Phase 1 loads background and art assets.
    },

    renderBattle(ctx: CanvasRenderingContext2D, snapshot: GameSnapshot, _dtSec: number): void {
      ctx.fillStyle = '#241c16';
      ctx.fillRect(0, 0, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      ctx.fillStyle = '#3d3024';
      ctx.fillRect(0, snapshot.groundY, LOGICAL_WIDTH, LOGICAL_HEIGHT - snapshot.groundY);
      ctx.fillStyle = '#f2a43b';
      ctx.font = 'bold 28px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('BATTLE MACHINE', LOGICAL_WIDTH / 2, LOGICAL_HEIGHT / 2 - 12);
      ctx.fillStyle = '#e8dcc2';
      ctx.font = '16px system-ui, sans-serif';
      ctx.fillText(snapshot.stageName, LOGICAL_WIDTH / 2, LOGICAL_HEIGHT / 2 + 20);
    },

    renderVehiclePreview(
      ctx: CanvasRenderingContext2D,
      blueprint: VehicleBlueprint,
      width: number,
      height: number,
      _options?: VehiclePreviewOptions,
    ): void {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#2d241c';
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = '#f2a43b';
      ctx.font = 'bold 16px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(blueprint.name, width / 2, height / 2);
    },

    renderEmblemPreview(
      ctx: CanvasRenderingContext2D,
      emblem: EmblemConfig,
      width: number,
      height: number,
    ): void {
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = emblem.bgColor;
      ctx.fillRect(0, 0, width, height);
      ctx.strokeStyle = emblem.borderColor;
      ctx.lineWidth = 4;
      ctx.strokeRect(2, 2, width - 4, height - 4);
      ctx.fillStyle = emblem.fgColor;
      ctx.font = 'bold 20px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(emblem.code, width / 2, height / 2);
    },

    renderTitleShowcase(
      ctx: CanvasRenderingContext2D,
      width: number,
      height: number,
      _options: TitleShowcaseOptions,
    ): void {
      ctx.fillStyle = '#1e1712';
      ctx.fillRect(0, 0, width, height);
    },

    pushVfxEvents(_events: VfxEvent[]): void {
      // Stub
    },

    clearVfx(): void {
      // Stub
    },

    dispose(): void {
      canvas = null;
    },
  };
}
