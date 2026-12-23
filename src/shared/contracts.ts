import type {
  AudioEvent,
  EmblemConfig,
  GameConfig,
  GameSnapshot,
  InputState,
  PartSlot,
  VehicleBlueprint,
  VfxEvent,
} from './types';

export type BgmTrackId =
  | 'title'
  | 'garage'
  | 'ruins'
  | 'foundry'
  | 'fortress'
  | 'glacier'
  | 'orbital'
  | 'endless'
  | 'tutorial'
  | 'boss'
  | 'pvp'
  | 'victory'
  | 'defeat';

export interface DrainedEvents {
  vfx: VfxEvent[];
  audio: AudioEvent[];
}

export interface GameSessionLike {
  start(config: GameConfig): GameSnapshot;
  step(dtMs: number, p1Input: InputState, p2Input?: InputState): GameSnapshot;
  getSnapshot(): GameSnapshot;
  drainEvents(): DrainedEvents;
  pause(): void;
  resume(): void;
  togglePause(): boolean;
  triggerSecretDoor(): boolean;
  reset(): void;
  isPaused(): boolean;
  isFinished(): boolean;
  selectChip?(chipId: string): boolean;
  rerollChipDraft?(): boolean;
  triggerTestRangeAction?(action: 'reset_dummies' | 'fill_overdrive' | 'spawn_barrels'): void;
}

export interface VehiclePreviewOptions {
  x?: number;
  y?: number;
  scale?: number;
  facing?: 1 | -1;
  timeSec?: number;
  showGrid?: boolean;
  showGroundShadow?: boolean;
  showEmblem?: boolean;
  highlightSlot?: PartSlot | null;
  fireDemo?: boolean;
  meleeDemo?: boolean;
  bgMode?: 'transparent' | 'hangar' | 'blueprint';
  tintColor?: string;
}

export interface TitleShowcaseOptions {
  timeSec: number;
  leftBlueprint: VehicleBlueprint;
  rightBlueprint: VehicleBlueprint;
  bgArt?: string;
  explodeCycle?: boolean;
}

export interface CanvasRendererLike {
  init(canvas: HTMLCanvasElement): void;
  resize(width?: number, height?: number): void;
  setAssetBasePath?(basePath: string): void;
  preloadAssets(urls: string[]): Promise<void>;
  renderBattle(ctx: CanvasRenderingContext2D, snapshot: GameSnapshot, dtSec: number): void;
  renderVehiclePreview(
    ctx: CanvasRenderingContext2D,
    blueprint: VehicleBlueprint,
    width: number,
    height: number,
    options?: VehiclePreviewOptions,
  ): void;
  renderEmblemPreview(
    ctx: CanvasRenderingContext2D,
    emblem: EmblemConfig,
    width: number,
    height: number,
  ): void;
  renderTitleShowcase(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    options: TitleShowcaseOptions,
  ): void;
  pushVfxEvents(events: VfxEvent[]): void;
  clearVfx(): void;
  dispose(): void;
}

export interface AudioControllerLike {
  unlock(): Promise<void> | void;
  play(event: AudioEvent): void;
  playBatch(events: AudioEvent[]): void;
  playBgm(track: BgmTrackId): void;
  stopBgm(): void;
  setMuted(muted: boolean): void;
  isMuted(): boolean;
  toggleMute(): boolean;
  setVolumes(bgmVolume: number, sfxVolume: number): void;
  dispose(): void;
}

export interface StorageAdapterLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}
