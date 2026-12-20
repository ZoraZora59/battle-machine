import {
  EMBLEM_GRID_SIZE,
  PRESET_EMBLEMS,
  cloneBlueprint,
  createEmptyPixelGrid,
  type CanvasRendererLike,
  type EmblemConfig,
  type EmblemIcon,
  type EmblemMode,
  type EmblemShape,
  type SaveData,
  type VehicleBlueprint,
} from '@shared/index';
import { bindImeSafeEnter } from './dialog';
import { UI_ICONS, emblemGlyphLabel, emblemShapeIcon } from './icons';

const SHAPES: readonly EmblemShape[] = ['shield', 'circle', 'hex', 'diamond', 'chevron', 'banner'];
const ICONS: readonly EmblemIcon[] = [
  'gear',
  'skull',
  'bolt',
  'star',
  'saw',
  'fist',
  'crosshair',
  'flame',
  'anvil',
  'wings',
  'crown',
  'none',
];
const MODES: ReadonlyArray<{ mode: EmblemMode; label: string }> = [
  { mode: 'vector', label: '矢量' },
  { mode: 'pixel', label: '像素' },
  { mode: 'hybrid', label: '混合' },
];
const PALETTE: readonly string[] = [
  '#14100d',
  '#f7ebd2',
  '#f2a43b',
  '#ffe066',
  '#d9532f',
  '#ff5f24',
  '#7be3f6',
  '#3f6a8a',
  '#7ea650',
  '#8c7b67',
  '#ff4d6d',
  '#b57edc',
];

function cloneEmblem(em: EmblemConfig): EmblemConfig {
  return { ...em, pixelGrid: [...em.pixelGrid] };
}

function buildUniqueEmblemName(baseName: string, existingNames: Set<string>): string {
  const trimmed = baseName.trim() || '自定义徽章';
  const root = trimmed.replace(/\s+#\d+$/, '').trim() || trimmed;
  let suffix = 2;
  while (existingNames.has(`${root} #${suffix}`.slice(0, 12))) {
    suffix += 1;
  }
  return `${root} #${suffix}`.slice(0, 12);
}

function traceLine(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  visit: (x: number, y: number) => void,
): void {
  let cx = x0;
  let cy = y0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;

  for (;;) {
    visit(cx, cy);
    if (cx === x1 && cy === y1) break;
    const e2 = err * 2;
    if (e2 > -dy) {
      err -= dy;
      cx += sx;
    }
    if (e2 < dx) {
      err += dx;
      cy += sy;
    }
  }
}

export interface EmblemEditorCallbacks {
  onBack: () => void;
  onSaveEmblem: (emblem: EmblemConfig) => SaveData;
  onDeleteEmblem: (id: string) => SaveData;
  onEquipToVehicle: (emblem: EmblemConfig) => SaveData;
  onToggleMute: () => void;
  onUiClick: () => void;
  onUiEquip: () => void;
}

export class EmblemEditorView {
  readonly element: HTMLElement;
  private readonly renderer: CanvasRendererLike;
  private readonly callbacks: EmblemEditorCallbacks;
  private readonly presetIds = new Set(PRESET_EMBLEMS.map((e) => e.id));

  private save: SaveData;
  private targetVehicle: VehicleBlueprint;
  private draft: EmblemConfig;
  private activeColor = '#f2a43b';
  private tool: 'brush' | 'eraser' | 'fill' = 'brush';
  private mirrorX = false;
  private undoStack: string[][] = [];
  private redoStack: string[][] = [];
  private isPainting = false;
  private activePaintMode: 'brush' | 'eraser' = 'brush';
  private lastPaintCell: { x: number; y: number } | null = null;
  private hoverCell: { x: number; y: number } | null = null;
  private boardDirty = true;
  private previewDirty = true;
  private elapsedSec = 0;

  private readonly editorColEl: HTMLElement;
  private readonly previewCanvas: HTMLCanvasElement;
  private readonly previewCtx: CanvasRenderingContext2D | null;
  private readonly tankCanvas: HTMLCanvasElement;
  private readonly tankCtx: CanvasRenderingContext2D | null;
  private readonly pixelCanvas: HTMLCanvasElement;
  private readonly pixelCtx: CanvasRenderingContext2D | null;
  private readonly nameInput: HTMLInputElement;
  private readonly codeInput: HTMLInputElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly redoBtn: HTMLButtonElement;
  private readonly deleteBtn: HTMLButtonElement;
  private readonly libListEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly equipBtn: HTMLButtonElement;
  private readonly saveBtn: HTMLButtonElement;
  private readonly layerTagPixelEl: HTMLElement;
  private readonly layerTagVectorEl: HTMLElement;
  private equipFlashTimer: number | null = null;
  private saveFlashTimer: number | null = null;

  private readonly boundKeyDown = (e: KeyboardEvent) => {
    if (!this.element.isConnected) return;
    if (!(e.metaKey || e.ctrlKey)) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.code === 'KeyZ' && !e.shiftKey) {
      e.preventDefault();
      this.performUndo();
    } else if ((e.code === 'KeyZ' && e.shiftKey) || e.code === 'KeyY') {
      e.preventDefault();
      this.performRedo();
    }
  };

  constructor(
    renderer: CanvasRendererLike,
    save: SaveData,
    targetVehicle: VehicleBlueprint,
    muted: boolean,
    callbacks: EmblemEditorCallbacks,
  ) {
    this.renderer = renderer;
    this.save = save;
    this.targetVehicle = cloneBlueprint(targetVehicle);
    this.callbacks = callbacks;

    const currentEmblem =
      targetVehicle.emblem ??
      save.emblems.find((e) => e.id === save.activeEmblemId) ??
      PRESET_EMBLEMS[0]!;
    this.draft = cloneEmblem(currentEmblem);

    const root = document.createElement('div');
    root.className = 'screen-layer screen-shell';

    root.innerHTML = `
      <header class="top-bar">
        <button type="button" class="bm-btn bm-btn--sm" data-back>
          ${UI_ICONS.back()}
          <span>返回</span>
        </button>
        <h1 class="top-bar__title">徽章工坊</h1>
        <div class="top-bar__spacer"></div>
        <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-mute aria-label="切换静音" aria-pressed="${muted}">
          ${muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
        </button>
        <button type="button" class="bm-btn bm-btn--amber bm-btn--sm" data-equip>
          ${UI_ICONS.emblem()}
          <span>装备到战车</span>
        </button>
      </header>

      <main class="emblem-layout">
        <section class="steel-panel emblem-preview-col" aria-label="徽章预览">
          <div class="emblem-preview-main">
            <canvas data-emblem-preview width="180" height="180" style="inline-size:168px;block-size:168px;" aria-label="当前徽章实时预览"></canvas>
          </div>
          <div class="emblem-mode-row" role="group" aria-label="渲染模式">
            ${MODES.map(
              (m) =>
                `<button type="button" class="bm-btn bm-btn--sm" data-mode="${m.mode}" aria-pressed="${this.draft.mode === m.mode}">${m.label}</button>`,
            ).join('')}
          </div>
          <div class="emblem-preview-tank">
            <canvas data-tank-preview aria-label="战车侧翼实装微预览"></canvas>
          </div>
          <div style="display:flex;gap:0.4rem;">
            <label for="emblem-name" class="visually-hidden">徽章名称</label>
            <input id="emblem-name" class="bm-input" type="text" maxlength="12" autocomplete="off" spellcheck="false" style="flex:1;min-inline-size:0;" />
            <button type="button" class="bm-btn bm-btn--olive bm-btn--sm" data-save>
              ${UI_ICONS.save()}
              <span>保存</span>
            </button>
          </div>
        </section>

        <section class="steel-panel emblem-editor-col" data-editor-col data-emblem-mode="${this.draft.mode}" aria-label="双层徽章编辑">
          <div class="pixel-board-wrap" data-pixel-section>
            <div class="pixel-tools" role="toolbar" aria-label="像素工具">
              <button type="button" class="bm-btn bm-btn--sm" data-tool="brush" aria-pressed="true" aria-label="画笔">
                ${UI_ICONS.brush()}
              </button>
              <button type="button" class="bm-btn bm-btn--sm" data-tool="fill" aria-pressed="false" aria-label="填充">
                ${UI_ICONS.bucket()}
              </button>
              <button type="button" class="bm-btn bm-btn--sm" data-tool="eraser" aria-pressed="false" aria-label="橡皮">
                ${UI_ICONS.eraser()}
              </button>
              <button type="button" class="bm-btn bm-btn--sm" data-mirror aria-pressed="false" aria-label="镜像">
                ${UI_ICONS.mirror()}
              </button>
              <button type="button" class="bm-btn bm-btn--sm" data-undo aria-label="撤销" disabled>
                ${UI_ICONS.undo()}
              </button>
              <button type="button" class="bm-btn bm-btn--sm" data-redo aria-label="重做" disabled>
                ${UI_ICONS.redo()}
              </button>
              <button type="button" class="bm-btn bm-btn--crimson bm-btn--sm" data-clear aria-label="清空">
                ${UI_ICONS.trash()}
              </button>
            </div>

            <div class="layer-head">
              <span class="layer-chip" data-layer-pixel>像素层</span>
            </div>
            <canvas class="pixel-canvas" data-pixel-canvas width="384" height="384" aria-label="16×16 像素画板"></canvas>

            <div class="palette-row" aria-label="画笔调色板">
              ${PALETTE.map(
                (color) =>
                  `<button type="button" class="swatch-btn" data-swatch="${color}" style="background:${color}" aria-label="画笔颜色 ${color}" aria-pressed="${color === this.activeColor}"></button>`,
              ).join('')}
              <label for="pixel-custom-color" class="visually-hidden">自定义画笔颜色</label>
              <input id="pixel-custom-color" type="color" value="${this.activeColor}" style="inline-size:30px;block-size:26px;padding:0;border:2px solid var(--ink);background:#14100d;cursor:pointer;" />
            </div>
          </div>

          <div class="vector-controls bm-scroll" data-vector-section>
            <div class="layer-head">
              <span class="layer-chip" data-layer-vector>矢量层</span>
            </div>
            <div>
              <div class="hud-row" style="margin-block-end:0.3rem;"><span>底纹</span></div>
              <div class="ctrl-grid" data-shapes>
                ${SHAPES.map(
                  (shape) =>
                    `<button type="button" class="bm-btn bm-btn--sm" data-shape="${shape}" aria-label="底纹 ${shape}" aria-pressed="${this.draft.shape === shape}">${emblemShapeIcon(shape)}</button>`,
                ).join('')}
              </div>
            </div>

            <div>
              <div class="hud-row" style="margin-block-end:0.3rem;"><span>图案</span></div>
              <div class="ctrl-grid ctrl-grid--icons" data-icons>
                ${ICONS.map(
                  (icon) =>
                    `<button type="button" class="bm-btn bm-btn--sm" style="padding:0.25rem;font-size:0.78rem;" data-icon="${icon}" aria-pressed="${this.draft.icon === icon}">${emblemGlyphLabel(icon)}</button>`,
                ).join('')}
              </div>
            </div>

            <div>
              <div class="hud-row" style="margin-block-end:0.3rem;"><span>配色</span></div>
              <div class="color-row">
                <label class="color-chip" for="em-bg">底色<input id="em-bg" type="color" data-color="bgColor" value="${this.draft.bgColor}" /></label>
                <label class="color-chip" for="em-fg">主色<input id="em-fg" type="color" data-color="fgColor" value="${this.draft.fgColor}" /></label>
                <label class="color-chip" for="em-ac">辅色<input id="em-ac" type="color" data-color="accentColor" value="${this.draft.accentColor}" /></label>
                <label class="color-chip" for="em-bd">描边<input id="em-bd" type="color" data-color="borderColor" value="${this.draft.borderColor}" /></label>
              </div>
            </div>

            <div style="display:flex;align-items:center;gap:0.5rem;">
              <label for="em-code" style="font-size:0.82rem;font-weight:800;white-space:nowrap;">代号</label>
              <input id="em-code" class="bm-input" type="text" maxlength="4" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" style="flex:1;min-inline-size:0;font-family:var(--font-mono);text-transform:uppercase;" />
            </div>
          </div>
        </section>

        <section class="steel-panel emblem-library" aria-label="徽章库">
          <div class="emblem-lib-list" data-lib-list></div>
          <button type="button" class="bm-btn bm-btn--sm" data-dup>
            ${UI_ICONS.copy()}
            <span>复制</span>
          </button>
          <button type="button" class="bm-btn bm-btn--crimson bm-btn--sm" data-del>
            ${UI_ICONS.trash()}
            <span>删除</span>
          </button>
        </section>
      </main>
    `;

    this.element = root;
    this.editorColEl = root.querySelector('[data-editor-col]')!;
    this.previewCanvas = root.querySelector('[data-emblem-preview]')!;
    this.previewCtx = this.previewCanvas.getContext('2d');
    this.tankCanvas = root.querySelector('[data-tank-preview]')!;
    this.tankCtx = this.tankCanvas.getContext('2d');
    this.pixelCanvas = root.querySelector('[data-pixel-canvas]')!;
    this.pixelCtx = this.pixelCanvas.getContext('2d');
    this.nameInput = root.querySelector('#emblem-name')!;
    this.codeInput = root.querySelector('#em-code')!;
    this.undoBtn = root.querySelector('[data-undo]')!;
    this.redoBtn = root.querySelector('[data-redo]')!;
    this.deleteBtn = root.querySelector('[data-del]')!;
    this.libListEl = root.querySelector('[data-lib-list]')!;
    this.muteBtn = root.querySelector('[data-mute]')!;
    this.equipBtn = root.querySelector('[data-equip]')!;
    this.saveBtn = root.querySelector('[data-save]')!;
    this.layerTagPixelEl = root.querySelector('[data-layer-pixel]')!;
    this.layerTagVectorEl = root.querySelector('[data-layer-vector]')!;

    this.bindEvents();
    this.syncControls();
    this.renderLibrary();
    this.boardDirty = true;
    this.previewDirty = true;
  }

  private bindEvents(): void {
    const root = this.element;
    window.addEventListener('keydown', this.boundKeyDown);

    root.querySelector('[data-back]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onBack();
    });
    this.muteBtn.addEventListener('click', () => this.callbacks.onToggleMute());

    this.saveBtn.addEventListener('click', () => this.saveCurrent());
    bindImeSafeEnter(this.nameInput, () => this.saveCurrent());
    this.nameInput.addEventListener('input', () => {
      this.draft.name = this.nameInput.value;
    });

    this.codeInput.addEventListener('input', () => {
      this.draft.code = this.codeInput.value.slice(0, 4).toUpperCase();
      this.previewDirty = true;
    });

    this.equipBtn.addEventListener('click', () => {
      const saved = this.ensureCustomIdForSave();
      this.save = this.callbacks.onEquipToVehicle(cloneEmblem(saved));
      this.targetVehicle = { ...this.targetVehicle, emblem: cloneEmblem(saved) };
      this.callbacks.onUiEquip();
      this.syncControls();
      this.renderLibrary();
      this.previewDirty = true;
      this.flashEquipFeedback();
    });

    root.querySelector('[data-dup]')!.addEventListener('click', () => {
      const existingNames = new Set(this.save.emblems.map((e) => e.name));
      this.draft = {
        ...cloneEmblem(this.draft),
        id: `emblem_custom_${Date.now()}`,
        name: buildUniqueEmblemName(this.draft.name, existingNames),
      };
      this.clearHistory();
      this.save = this.callbacks.onSaveEmblem(cloneEmblem(this.draft));
      this.callbacks.onUiClick();
      this.syncControls();
      this.renderLibrary();
      this.boardDirty = true;
      this.previewDirty = true;
    });

    this.deleteBtn.addEventListener('click', () => {
      if (this.presetIds.has(this.draft.id)) return;
      this.save = this.callbacks.onDeleteEmblem(this.draft.id);
      const next =
        this.save.emblems.find((e) => e.id === this.save.activeEmblemId) ??
        this.save.emblems[0] ??
        PRESET_EMBLEMS[0]!;
      this.draft = cloneEmblem(next);
      this.clearHistory();
      this.callbacks.onUiClick();
      this.syncControls();
      this.renderLibrary();
      this.boardDirty = true;
      this.previewDirty = true;
    });

    root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.draft.mode = btn.dataset.mode as EmblemMode;
        this.callbacks.onUiClick();
        this.syncControls();
        this.previewDirty = true;
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-shape]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.draft.shape = btn.dataset.shape as EmblemShape;
        this.callbacks.onUiClick();
        this.syncControls();
        this.previewDirty = true;
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-icon]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.draft.icon = btn.dataset.icon as EmblemIcon;
        this.callbacks.onUiClick();
        this.syncControls();
        this.previewDirty = true;
      });
    });

    root.querySelectorAll<HTMLInputElement>('[data-color]').forEach((input) => {
      input.addEventListener('input', () => {
        const key = input.dataset.color as 'bgColor' | 'fgColor' | 'accentColor' | 'borderColor';
        this.draft[key] = input.value;
        this.previewDirty = true;
      });
    });

    root.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.tool = btn.dataset.tool as 'brush' | 'eraser' | 'fill';
        this.callbacks.onUiClick();
        this.syncControls();
      });
    });

    const mirrorBtn = root.querySelector<HTMLButtonElement>('[data-mirror]')!;
    mirrorBtn.addEventListener('click', () => {
      this.mirrorX = !this.mirrorX;
      mirrorBtn.setAttribute('aria-pressed', String(this.mirrorX));
      this.callbacks.onUiClick();
      this.boardDirty = true;
      this.drawPixelBoard();
    });

    this.undoBtn.addEventListener('click', () => this.performUndo());
    this.redoBtn.addEventListener('click', () => this.performRedo());

    root.querySelector('[data-clear]')!.addEventListener('click', () => {
      this.pushUndo();
      this.draft.pixelGrid = createEmptyPixelGrid();
      this.boardDirty = true;
      this.previewDirty = true;
      this.drawPixelBoard();
      this.callbacks.onUiClick();
    });

    const customPicker = root.querySelector<HTMLInputElement>('#pixel-custom-color')!;
    root.querySelectorAll<HTMLButtonElement>('[data-swatch]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeColor = btn.dataset.swatch!;
        customPicker.value = this.activeColor;
        if (this.tool === 'eraser') this.tool = 'brush';
        this.syncControls();
      });
    });
    customPicker.addEventListener('input', () => {
      this.activeColor = customPicker.value;
      if (this.tool === 'eraser') this.tool = 'brush';
      this.syncControls();
    });

    this.pixelCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.pixelCanvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      e.preventDefault();
      const cell = this.cellFromEvent(e);
      if (!cell) return;
      this.pixelCanvas.setPointerCapture(e.pointerId);
      this.pushUndo();

      if (e.button === 2) {
        this.activePaintMode = 'eraser';
        this.isPainting = true;
        this.lastPaintCell = cell;
        this.applyPixel(cell.x, cell.y, '');
      } else if (this.tool === 'fill') {
        this.isPainting = false;
        this.lastPaintCell = null;
        this.floodFill(cell.x, cell.y, this.activeColor);
      } else {
        this.activePaintMode = this.tool;
        this.isPainting = true;
        this.lastPaintCell = cell;
        this.applyPixel(cell.x, cell.y, this.activePaintMode === 'eraser' ? '' : this.activeColor);
      }

      this.boardDirty = true;
      this.previewDirty = true;
      this.drawPixelBoard();
    });

    this.pixelCanvas.addEventListener('pointermove', (e) => {
      const cell = this.cellFromEvent(e);
      const hoverChanged =
        cell?.x !== this.hoverCell?.x || cell?.y !== this.hoverCell?.y;
      this.hoverCell = cell;
      if (this.isPainting && cell) {
        const color = this.activePaintMode === 'eraser' ? '' : this.activeColor;
        const from = this.lastPaintCell ?? cell;
        traceLine(from.x, from.y, cell.x, cell.y, (px, py) => {
          this.applyPixel(px, py, color);
        });
        this.lastPaintCell = cell;
        this.boardDirty = true;
        this.previewDirty = true;
      } else if (hoverChanged) {
        this.boardDirty = true;
      }
      if (this.boardDirty) this.drawPixelBoard();
    });

    const endPaint = () => {
      this.isPainting = false;
      this.lastPaintCell = null;
    };
    this.pixelCanvas.addEventListener('pointerup', endPaint);
    this.pixelCanvas.addEventListener('pointercancel', endPaint);
    this.pixelCanvas.addEventListener('pointerleave', () => {
      if (this.hoverCell !== null) {
        this.hoverCell = null;
        this.boardDirty = true;
        this.drawPixelBoard();
      }
    });
  }

  private clearHistory(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.syncHistoryButtons();
  }

  private syncHistoryButtons(): void {
    this.undoBtn.disabled = this.undoStack.length === 0;
    this.redoBtn.disabled = this.redoStack.length === 0;
  }

  private pushUndo(): void {
    this.undoStack.push([...this.draft.pixelGrid]);
    if (this.undoStack.length > 32) this.undoStack.shift();
    this.redoStack = [];
    this.syncHistoryButtons();
  }

  private performUndo(): void {
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push([...this.draft.pixelGrid]);
    this.draft.pixelGrid = prev;
    this.boardDirty = true;
    this.previewDirty = true;
    this.syncHistoryButtons();
    this.drawPixelBoard();
    this.callbacks.onUiClick();
  }

  private performRedo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push([...this.draft.pixelGrid]);
    this.draft.pixelGrid = next;
    this.boardDirty = true;
    this.previewDirty = true;
    this.syncHistoryButtons();
    this.drawPixelBoard();
    this.callbacks.onUiClick();
  }

  private floodFill(startX: number, startY: number, fillColor: string): void {
    const applyOne = (sx: number, sy: number) => {
      const target = this.draft.pixelGrid[sy * EMBLEM_GRID_SIZE + sx] ?? '';
      if (target === fillColor) return;
      const queue: Array<[number, number]> = [[sx, sy]];
      const visited = new Uint8Array(EMBLEM_GRID_SIZE * EMBLEM_GRID_SIZE);
      while (queue.length > 0) {
        const [x, y] = queue.pop()!;
        if (x < 0 || x >= EMBLEM_GRID_SIZE || y < 0 || y >= EMBLEM_GRID_SIZE) continue;
        const idx = y * EMBLEM_GRID_SIZE + x;
        if (visited[idx]) continue;
        if ((this.draft.pixelGrid[idx] ?? '') !== target) continue;
        visited[idx] = 1;
        this.draft.pixelGrid[idx] = fillColor;
        queue.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
      }
    };
    applyOne(startX, startY);
    if (this.mirrorX) {
      applyOne(EMBLEM_GRID_SIZE - 1 - startX, startY);
    }
  }

  private ensureCustomIdForSave(): EmblemConfig {
    if (this.presetIds.has(this.draft.id)) {
      this.draft = {
        ...cloneEmblem(this.draft),
        id: `emblem_custom_${Date.now()}`,
        name: (this.nameInput.value.trim() || this.draft.name || '自定义徽章').slice(0, 12),
      };
    } else {
      this.draft.name = (this.nameInput.value.trim() || this.draft.name || '自定义徽章').slice(0, 12);
    }
    return this.draft;
  }

  private flashEquipFeedback(): void {
    if (this.equipFlashTimer !== null) window.clearTimeout(this.equipFlashTimer);
    this.equipBtn.classList.remove('bm-btn--amber');
    this.equipBtn.classList.add('bm-btn--olive');
    this.equipBtn.innerHTML = `${UI_ICONS.check()}<span>已装备</span>`;
    this.equipFlashTimer = window.setTimeout(() => {
      this.equipFlashTimer = null;
      this.equipBtn.classList.remove('bm-btn--olive');
      this.equipBtn.classList.add('bm-btn--amber');
      this.equipBtn.innerHTML = `${UI_ICONS.emblem()}<span>装备到战车</span>`;
    }, 1500);
  }

  private flashSaveFeedback(): void {
    if (this.saveFlashTimer !== null) window.clearTimeout(this.saveFlashTimer);
    this.saveBtn.innerHTML = `${UI_ICONS.check()}<span>已保存</span>`;
    this.saveFlashTimer = window.setTimeout(() => {
      this.saveFlashTimer = null;
      this.saveBtn.innerHTML = `${UI_ICONS.save()}<span>保存</span>`;
    }, 1200);
  }

  private saveCurrent(): void {
    const saved = this.ensureCustomIdForSave();
    this.save = this.callbacks.onSaveEmblem(cloneEmblem(saved));
    this.callbacks.onUiEquip();
    this.syncControls();
    this.renderLibrary();
    this.previewDirty = true;
    this.flashSaveFeedback();
  }

  private cellFromEvent(e: PointerEvent): { x: number; y: number } | null {
    const rect = this.pixelCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * EMBLEM_GRID_SIZE);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * EMBLEM_GRID_SIZE);
    if (x < 0 || x >= EMBLEM_GRID_SIZE || y < 0 || y >= EMBLEM_GRID_SIZE) return null;
    return { x, y };
  }

  private applyPixel(x: number, y: number, color: string): void {
    this.draft.pixelGrid[y * EMBLEM_GRID_SIZE + x] = color;
    if (this.mirrorX) {
      const mx = EMBLEM_GRID_SIZE - 1 - x;
      this.draft.pixelGrid[y * EMBLEM_GRID_SIZE + mx] = color;
    }
  }

  private syncControls(): void {
    this.nameInput.value = this.draft.name;
    this.codeInput.value = this.draft.code;
    this.deleteBtn.disabled = this.presetIds.has(this.draft.id);
    this.editorColEl.dataset.emblemMode = this.draft.mode;
    const pixelOn = this.draft.mode === 'pixel' || this.draft.mode === 'hybrid';
    const vectorOn = this.draft.mode === 'vector' || this.draft.mode === 'hybrid';
    this.layerTagPixelEl.dataset.active = String(pixelOn);
    this.layerTagVectorEl.dataset.active = String(vectorOn);
    this.layerTagPixelEl.textContent = pixelOn ? '像素层 · 启用' : '像素层 · 隐藏';
    this.layerTagVectorEl.textContent = vectorOn ? '矢量层 · 启用' : '矢量层 · 隐藏';
    this.syncHistoryButtons();

    this.element.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === this.draft.mode));
    });
    this.element.querySelectorAll<HTMLButtonElement>('[data-shape]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.shape === this.draft.shape));
    });
    this.element.querySelectorAll<HTMLButtonElement>('[data-icon]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.icon === this.draft.icon));
    });
    this.element.querySelectorAll<HTMLButtonElement>('[data-tool]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.tool === this.tool));
    });
    this.element.querySelectorAll<HTMLButtonElement>('[data-swatch]').forEach((btn) => {
      btn.setAttribute(
        'aria-pressed',
        String(this.tool !== 'eraser' && btn.dataset.swatch === this.activeColor),
      );
    });
    this.element.querySelectorAll<HTMLInputElement>('[data-color]').forEach((input) => {
      const key = input.dataset.color as 'bgColor' | 'fgColor' | 'accentColor' | 'borderColor';
      input.value = this.draft[key];
    });
  }

  private renderLibrary(): void {
    this.libListEl.innerHTML = '';
    for (const em of this.save.emblems) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'emblem-lib-item';
      btn.setAttribute('aria-pressed', String(em.id === this.draft.id));

      const thumb = document.createElement('canvas');
      thumb.width = 36;
      thumb.height = 36;
      thumb.style.inlineSize = '30px';
      thumb.style.blockSize = '30px';
      const tCtx = thumb.getContext('2d');
      if (tCtx) {
        this.renderer.renderEmblemPreview(tCtx, em, 36, 36);
      }

      const label = document.createElement('span');
      label.textContent = `${this.presetIds.has(em.id) ? '★ ' : ''}${em.name}`;
      btn.appendChild(thumb);
      btn.appendChild(label);

      btn.addEventListener('click', () => {
        this.draft = cloneEmblem(em);
        this.clearHistory();
        this.callbacks.onUiClick();
        this.syncControls();
        this.renderLibrary();
        this.boardDirty = true;
        this.previewDirty = true;
        this.drawPixelBoard();
      });

      this.libListEl.appendChild(btn);
    }
  }

  private drawPixelBoard(): void {
    const ctx = this.pixelCtx;
    if (!ctx) return;

    const rect = this.pixelCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssSize = Math.max(220, Math.round(rect.width || 336));
    const backing = Math.round(cssSize * dpr);
    if (this.pixelCanvas.width !== backing || this.pixelCanvas.height !== backing) {
      this.pixelCanvas.width = backing;
      this.pixelCanvas.height = backing;
    }

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const size = cssSize;
    const cell = size / EMBLEM_GRID_SIZE;

    for (let y = 0; y < EMBLEM_GRID_SIZE; y++) {
      for (let x = 0; x < EMBLEM_GRID_SIZE; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#2b241e' : '#211c17';
        ctx.fillRect(x * cell, y * cell, cell, cell);
        const px = this.draft.pixelGrid[y * EMBLEM_GRID_SIZE + x];
        if (px) {
          ctx.fillStyle = px;
          ctx.fillRect(x * cell, y * cell, cell, cell);
        }
      }
    }

    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.lineWidth = 1;
    for (let i = 1; i < EMBLEM_GRID_SIZE; i++) {
      const pos = Math.round(i * cell) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pos, 0);
      ctx.lineTo(pos, size);
      ctx.moveTo(0, pos);
      ctx.lineTo(size, pos);
      ctx.stroke();
    }

    if (this.mirrorX) {
      ctx.strokeStyle = 'rgba(94, 227, 255, 0.9)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(size / 2, 0);
      ctx.lineTo(size / 2, size);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (this.hoverCell) {
      ctx.strokeStyle = '#ffd06b';
      ctx.lineWidth = 2;
      ctx.strokeRect(
        this.hoverCell.x * cell + 1,
        this.hoverCell.y * cell + 1,
        cell - 2,
        cell - 2,
      );
      if (this.mirrorX) {
        const mx = EMBLEM_GRID_SIZE - 1 - this.hoverCell.x;
        ctx.strokeStyle = 'rgba(94, 227, 255, 0.8)';
        ctx.strokeRect(mx * cell + 1, this.hoverCell.y * cell + 1, cell - 2, cell - 2);
      }
    }

    ctx.restore();
    this.boardDirty = false;
  }

  updateMute(muted: boolean): void {
    this.muteBtn.setAttribute('aria-pressed', String(muted));
    this.muteBtn.innerHTML = muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
  }

  updateTargetVehicle(vehicle: VehicleBlueprint, save: SaveData, syncDraft = false): void {
    this.targetVehicle = cloneBlueprint(vehicle);
    this.save = save;
    if (syncDraft) {
      const next =
        vehicle.emblem ??
        save.emblems.find((e) => e.id === save.activeEmblemId) ??
        PRESET_EMBLEMS[0]!;
      this.draft = cloneEmblem(next);
      this.clearHistory();
      this.syncControls();
      this.boardDirty = true;
    } else {
      const external = save.emblems.find((e) => e.id === this.draft.id);
      if (!external) {
        const fallback =
          save.emblems.find((e) => e.id === save.activeEmblemId) ?? PRESET_EMBLEMS[0]!;
        this.draft = cloneEmblem(fallback);
        this.clearHistory();
        this.syncControls();
        this.boardDirty = true;
      }
    }
    this.previewDirty = true;
    this.renderLibrary();
  }

  render(dtSec: number): void {
    this.elapsedSec += dtSec;

    if (this.boardDirty) {
      this.drawPixelBoard();
    }

    if (this.previewCtx && this.previewDirty) {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const css = 168;
      const backing = Math.round(css * dpr);
      if (this.previewCanvas.width !== backing || this.previewCanvas.height !== backing) {
        this.previewCanvas.width = backing;
        this.previewCanvas.height = backing;
      }
      this.previewCtx.save();
      this.previewCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.renderer.renderEmblemPreview(this.previewCtx, this.draft, css, css);
      this.previewCtx.restore();
      this.previewDirty = false;
    }

    if (this.tankCtx) {
      const wrap = this.tankCanvas.parentElement;
      if (wrap) {
        const rect = wrap.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(180, Math.round(rect.width));
        const h = Math.max(110, Math.round(rect.height));
        if (this.tankCanvas.width !== Math.round(w * dpr) || this.tankCanvas.height !== Math.round(h * dpr)) {
          this.tankCanvas.width = Math.round(w * dpr);
          this.tankCanvas.height = Math.round(h * dpr);
        }
        const previewBp: VehicleBlueprint = {
          ...this.targetVehicle,
          emblem: this.draft,
        };
        this.tankCtx.save();
        this.tankCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this.renderer.renderVehiclePreview(this.tankCtx, previewBp, w, h, {
          scale: Math.min(w / 220, h / 145) * 1.15,
          facing: 1,
          timeSec: this.elapsedSec,
          showGrid: false,
          showGroundShadow: true,
          showEmblem: true,
          bgMode: 'blueprint',
        });
        this.tankCtx.restore();
      }
    }
  }
}
