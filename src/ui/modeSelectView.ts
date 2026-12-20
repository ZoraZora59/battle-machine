import {
  PVE_STAGES,
  PVP_ARENAS,
  PVP_RULES,
  cloneBlueprint,
  type AiDifficulty,
  type CanvasRendererLike,
  type EmblemConfig,
  type PveStageId,
  type PvpArenaId,
  type SaveData,
  type VehicleBlueprint,
} from '@shared/index';
import { UI_ICONS, escapeHtml } from './icons';

export interface ModeSelectCallbacks {
  onBack: () => void;
  onOpenGarage: () => void;
  onOpenEmblem: () => void;
  onToggleMute: () => void;
  onSelectBlueprint: (id: string) => SaveData;
  onSelectP2Blueprint: (id: string) => SaveData;
  onSelectEmblem: (id: string) => SaveData;
  onSelectAiDifficulty: (diff: AiDifficulty) => SaveData;
  onStartPve: (stageId: PveStageId, bp: VehicleBlueprint) => void;
  onStartPvp: (opts: {
    arenaId: PvpArenaId;
    opponentType: 'ai' | 'local2p';
    aiDifficulty: AiDifficulty;
    p1Blueprint: VehicleBlueprint;
    p2Blueprint: VehicleBlueprint;
  }) => void;
  onUiClick: () => void;
}

function formatBestTime(sec?: number): string {
  if (!sec || !Number.isFinite(sec)) return '--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function applyEmblem(bp: VehicleBlueprint, em?: EmblemConfig): VehicleBlueprint {
  const copy = cloneBlueprint(bp);
  if (em) {
    copy.emblem = { ...em, pixelGrid: [...em.pixelGrid] };
  }
  return copy;
}

export class ModeSelectView {
  readonly element: HTMLElement;
  private readonly mode: 'pve' | 'pvp';
  private readonly renderer: CanvasRendererLike;
  private readonly callbacks: ModeSelectCallbacks;

  private save: SaveData;
  private muted: boolean;
  private selectedStageId: PveStageId = PVE_STAGES[0]!.id;
  private selectedArenaId: PvpArenaId = PVP_ARENAS[0]!.id;
  private opponentType: 'ai' | 'local2p' = 'ai';
  private p2EmblemId: string;
  private elapsedSec = 0;

  private p1Canvas: HTMLCanvasElement | null = null;
  private p2Canvas: HTMLCanvasElement | null = null;
  private muteBtn: HTMLButtonElement | null = null;

  constructor(
    mode: 'pve' | 'pvp',
    renderer: CanvasRendererLike,
    save: SaveData,
    muted: boolean,
    callbacks: ModeSelectCallbacks,
  ) {
    this.mode = mode;
    this.renderer = renderer;
    this.save = save;
    this.muted = muted;
    this.callbacks = callbacks;
    this.p2EmblemId = save.emblems[1]?.id ?? save.emblems[0]?.id ?? '';

    const root = document.createElement('div');
    root.className = 'screen-layer screen-shell';
    this.element = root;

    this.buildDom();
  }

  private buildDom(): void {
    const isPve = this.mode === 'pve';
    this.element.innerHTML = `
      <header class="top-bar">
        <button type="button" class="bm-btn bm-btn--sm" data-back>
          ${UI_ICONS.back()}
          <span>返回</span>
        </button>
        <h1 class="top-bar__title">${isPve ? 'PVE 闯关' : 'PVP 大擂台'}</h1>
        <div class="top-bar__spacer"></div>
        <button type="button" class="bm-btn bm-btn--sm" data-garage>
          ${UI_ICONS.wrench()}
          <span>车库</span>
        </button>
        <button type="button" class="bm-btn bm-btn--sm" data-emblem>
          ${UI_ICONS.emblem()}
          <span>徽章</span>
        </button>
        <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-mute aria-label="切换静音" aria-pressed="${this.muted}">
          ${this.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
        </button>
      </header>

      <main class="select-layout">
        <div class="select-top-row" data-top-row></div>
        <section class="cards-row" data-cards aria-label="${isPve ? '关卡选择' : '擂台选择'}"></section>
        <section class="steel-panel deploy-bar" data-deploy-bar aria-label="出战配置"></section>
      </main>
    `;

    this.muteBtn = this.element.querySelector('[data-mute]');
    this.element.querySelector('[data-back]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onBack();
    });
    this.element.querySelector('[data-garage]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onOpenGarage();
    });
    this.element.querySelector('[data-emblem]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onOpenEmblem();
    });
    this.muteBtn!.addEventListener('click', () => this.callbacks.onToggleMute());

    this.renderTopRow();
    this.renderCards();
    this.renderDeployBar();
  }

  private renderTopRow(): void {
    const row = this.element.querySelector('[data-top-row]')!;
    if (this.mode === 'pve') {
      row.innerHTML = `
        <span class="bm-badge bm-badge--amber">${UI_ICONS.scrap()} ${this.save.scrap}</span>
        <span class="bm-badge bm-badge--olive">${UI_ICONS.star()} ${this.save.clearedStageIds.length}/${PVE_STAGES.length}</span>
        <span class="bm-badge">${UI_ICONS.door()} 暗门 · 直通 BOSS</span>
      `;
      return;
    }

    row.innerHTML = `
      <div style="display:flex;gap:0.4rem;" role="group" aria-label="对战类型">
        <button type="button" class="bm-btn bm-btn--sm" data-opp="ai" aria-pressed="${this.opponentType === 'ai'}">1P vs AI</button>
        <button type="button" class="bm-btn bm-btn--sm" data-opp="local2p" aria-pressed="${this.opponentType === 'local2p'}">2P 同屏</button>
      </div>
      <div style="display:flex;gap:0.35rem;${this.opponentType === 'ai' ? '' : 'opacity:0.4;pointer-events:none;'}" role="group" aria-label="AI 难度">
        ${(['easy', 'normal', 'hard'] as const)
          .map(
            (d) =>
              `<button type="button" class="bm-btn bm-btn--sm" data-diff="${d}" aria-pressed="${this.save.aiDifficulty === d}">${d === 'easy' ? '简单' : d === 'normal' ? '普通' : '困难'}</button>`,
          )
          .join('')}
      </div>
      <div class="top-bar__spacer"></div>
      <div style="display:flex;gap:0.4rem;flex-wrap:wrap;" aria-label="PVP 规则">
        <span class="bm-badge bm-badge--amber">${UI_ICONS.clock()} ${PVP_RULES.timeLimitSec}s</span>
        <span class="bm-badge bm-badge--cyan">${UI_ICONS.shield()} ×${PVP_RULES.shieldCharges}</span>
        <span class="bm-badge bm-badge--crimson">${UI_ICONS.ban()} 无道具</span>
        <span class="bm-badge">${UI_ICONS.bolt()} 慢充能</span>
      </div>
    `;

    row.querySelectorAll<HTMLButtonElement>('[data-opp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.opponentType = btn.dataset.opp as 'ai' | 'local2p';
        this.callbacks.onUiClick();
        this.renderTopRow();
        this.renderDeployBar();
      });
    });

    row.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const diff = btn.dataset.diff as AiDifficulty;
        this.save = this.callbacks.onSelectAiDifficulty(diff);
        this.callbacks.onUiClick();
        this.renderTopRow();
      });
    });
  }

  private renderCards(): void {
    const container = this.element.querySelector('[data-cards]')!;
    container.innerHTML = '';

    if (this.mode === 'pve') {
      for (const stage of PVE_STAGES) {
        const cleared = this.save.clearedStageIds.includes(stage.id);
        const bestTime = formatBestTime(this.save.stageBestTimes[stage.id]);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'stage-card';
        btn.setAttribute('aria-pressed', String(this.selectedStageId === stage.id));
        btn.innerHTML = `
          <div class="stage-card__art" style="background:linear-gradient(150deg, ${stage.skyTint}, #18130f);border-block-end:3px solid var(--ink);">
            <img src="${stage.bgArt}" alt="${escapeHtml(stage.name)}" loading="eager" />
            <span class="bm-badge bm-badge--amber stage-card__order">0${stage.order}</span>
            ${cleared ? `<span class="bm-badge bm-badge--olive stage-card__clear">${UI_ICONS.star()} ${bestTime}</span>` : ''}
          </div>
          <div class="stage-card__body">
            <h2 class="stage-card__name">${escapeHtml(stage.name)}</h2>
            <div class="stage-card__meta">
              <span class="bm-badge bm-badge--crimson">${UI_ICONS.skull()} ${escapeHtml(stage.boss.name)}</span>
              <span class="bm-badge bm-badge--amber">${UI_ICONS.scrap()} +${stage.scrapReward}</span>
            </div>
          </div>
        `;
        const img = btn.querySelector('img')!;
        img.addEventListener('error', () => {
          img.style.display = 'none';
        });
        btn.addEventListener('click', () => {
          this.selectedStageId = stage.id;
          this.callbacks.onUiClick();
          this.renderCards();
        });
        container.appendChild(btn);
      }
      return;
    }

    for (const arena of PVP_ARENAS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'stage-card';
      btn.setAttribute('aria-pressed', String(this.selectedArenaId === arena.id));
      const hazardChip =
        arena.hazards.length === 0
          ? `<span class="bm-badge">标准</span>`
          : `<span class="bm-badge bm-badge--crimson">${UI_ICONS.fire()} 机关×${arena.hazards.length}</span>`;
      btn.innerHTML = `
        <div class="stage-card__art" style="background:linear-gradient(150deg, ${arena.skyTint}, #18130f);border-block-end:3px solid var(--ink);">
          <img src="${arena.bgArt}" alt="${escapeHtml(arena.name)}" loading="eager" />
          <span class="bm-badge stage-card__order" style="color:${arena.accentColor};">${escapeHtml(arena.nameEn)}</span>
        </div>
        <div class="stage-card__body">
          <h2 class="stage-card__name">${escapeHtml(arena.name)}</h2>
          <div class="stage-card__meta">
            ${hazardChip}
            <span class="bm-badge">平台×${arena.platforms.length}</span>
          </div>
        </div>
      `;
      const img = btn.querySelector('img')!;
      img.addEventListener('error', () => {
        img.style.display = 'none';
      });
      btn.addEventListener('click', () => {
        this.selectedArenaId = arena.id;
        this.callbacks.onUiClick();
        this.renderCards();
      });
      container.appendChild(btn);
    }
  }

  private renderDeployBar(): void {
    const bar = this.element.querySelector('[data-deploy-bar]')!;
    const bpOptions = (selectedId: string) =>
      this.save.blueprints
        .map(
          (bp) =>
            `<option value="${escapeHtml(bp.id)}" ${bp.id === selectedId ? 'selected' : ''}>${escapeHtml(bp.name)}</option>`,
        )
        .join('');
    const emblemOptions = (selectedId: string) =>
      this.save.emblems
        .map(
          (em) =>
            `<option value="${escapeHtml(em.id)}" ${em.id === selectedId ? 'selected' : ''}>${escapeHtml(em.name)}</option>`,
        )
        .join('');

    if (this.mode === 'pve') {
      bar.innerHTML = `
        <div class="fighter-picker" style="flex:1;max-inline-size:520px;">
          <canvas class="fighter-mini-canvas" data-p1-mini aria-label="出战战车预览"></canvas>
          <div class="fighter-picker__fields">
            <div class="fighter-picker__row">
              <span class="bm-badge bm-badge--amber" style="min-block-size:28px;">P1</span>
              <label for="pve-bp" class="visually-hidden">选择出战战车</label>
              <select id="pve-bp" class="bm-select" style="flex:1;min-inline-size:0;">${bpOptions(this.save.activeBlueprintId)}</select>
            </div>
            <div class="fighter-picker__row">
              <label for="pve-emblem" class="visually-hidden">选择战车徽章</label>
              <select id="pve-emblem" class="bm-select" style="flex:1;min-inline-size:0;">${emblemOptions(this.save.activeEmblemId)}</select>
            </div>
          </div>
        </div>
        <button type="button" class="bm-btn bm-btn--amber deploy-cta" data-start>
          ${UI_ICONS.play()}
          <span>出战</span>
        </button>
      `;

      this.p1Canvas = bar.querySelector('[data-p1-mini]');
      this.p2Canvas = null;

      bar.querySelector<HTMLSelectElement>('#pve-bp')!.addEventListener('change', (e) => {
        this.save = this.callbacks.onSelectBlueprint((e.target as HTMLSelectElement).value);
        this.callbacks.onUiClick();
      });
      bar.querySelector<HTMLSelectElement>('#pve-emblem')!.addEventListener('change', (e) => {
        this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
        this.callbacks.onUiClick();
      });
      bar.querySelector('[data-start]')!.addEventListener('click', () => {
        const bp = this.getP1Blueprint();
        this.callbacks.onUiClick();
        this.callbacks.onStartPve(this.selectedStageId, bp);
      });
      return;
    }

    bar.innerHTML = `
      <div class="fighter-pickers">
        <div class="fighter-picker">
          <canvas class="fighter-mini-canvas" data-p1-mini aria-label="P1 战车预览"></canvas>
          <div class="fighter-picker__fields">
            <div class="fighter-picker__row">
              <span class="bm-badge bm-badge--amber" style="min-block-size:28px;">P1</span>
              <label for="pvp-p1-bp" class="visually-hidden">P1 战车</label>
              <select id="pvp-p1-bp" class="bm-select" style="flex:1;min-inline-size:0;">${bpOptions(this.save.activeBlueprintId)}</select>
            </div>
            <label for="pvp-p1-em" class="visually-hidden">P1 徽章</label>
            <select id="pvp-p1-em" class="bm-select">${emblemOptions(this.save.activeEmblemId)}</select>
          </div>
        </div>

        <div class="fighter-picker">
          <canvas class="fighter-mini-canvas" data-p2-mini aria-label="P2 战车预览"></canvas>
          <div class="fighter-picker__fields">
            <div class="fighter-picker__row">
              <span class="bm-badge bm-badge--cyan" style="min-block-size:28px;">${this.opponentType === 'ai' ? 'AI' : 'P2'}</span>
              <label for="pvp-p2-bp" class="visually-hidden">P2 战车</label>
              <select id="pvp-p2-bp" class="bm-select" style="flex:1;min-inline-size:0;">${bpOptions(this.save.p2BlueprintId)}</select>
            </div>
            <label for="pvp-p2-em" class="visually-hidden">P2 徽章</label>
            <select id="pvp-p2-em" class="bm-select">${emblemOptions(this.p2EmblemId)}</select>
          </div>
        </div>
      </div>

      <button type="button" class="bm-btn bm-btn--orange deploy-cta" data-start>
        ${UI_ICONS.swords()}
        <span>开战</span>
      </button>
    `;

    this.p1Canvas = bar.querySelector('[data-p1-mini]');
    this.p2Canvas = bar.querySelector('[data-p2-mini]');

    bar.querySelector<HTMLSelectElement>('#pvp-p1-bp')!.addEventListener('change', (e) => {
      this.save = this.callbacks.onSelectBlueprint((e.target as HTMLSelectElement).value);
      this.callbacks.onUiClick();
    });
    bar.querySelector<HTMLSelectElement>('#pvp-p1-em')!.addEventListener('change', (e) => {
      this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
      this.callbacks.onUiClick();
    });
    bar.querySelector<HTMLSelectElement>('#pvp-p2-bp')!.addEventListener('change', (e) => {
      this.save = this.callbacks.onSelectP2Blueprint((e.target as HTMLSelectElement).value);
      this.callbacks.onUiClick();
    });
    bar.querySelector<HTMLSelectElement>('#pvp-p2-em')!.addEventListener('change', (e) => {
      this.p2EmblemId = (e.target as HTMLSelectElement).value;
      this.callbacks.onUiClick();
    });
    bar.querySelector('[data-start]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onStartPvp({
        arenaId: this.selectedArenaId,
        opponentType: this.opponentType,
        aiDifficulty: this.save.aiDifficulty,
        p1Blueprint: this.getP1Blueprint(),
        p2Blueprint: this.getP2Blueprint(),
      });
    });
  }

  private getP1Blueprint(): VehicleBlueprint {
    const bp =
      this.save.blueprints.find((b) => b.id === this.save.activeBlueprintId) ??
      this.save.blueprints[0]!;
    const em = this.save.emblems.find((e) => e.id === this.save.activeEmblemId);
    return applyEmblem(bp, em);
  }

  private getP2Blueprint(): VehicleBlueprint {
    const bp =
      this.save.blueprints.find((b) => b.id === this.save.p2BlueprintId) ??
      this.save.blueprints[1] ??
      this.save.blueprints[0]!;
    const em = this.save.emblems.find((e) => e.id === this.p2EmblemId);
    return applyEmblem(bp, em);
  }

  updateSave(save: SaveData, muted: boolean): void {
    this.save = save;
    this.muted = muted;
    if (this.muteBtn) {
      this.muteBtn.setAttribute('aria-pressed', String(muted));
      this.muteBtn.innerHTML = muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
    }
    this.renderTopRow();
    this.renderCards();
    this.renderDeployBar();
  }

  render(dtSec: number): void {
    this.elapsedSec += dtSec;
    const drawMini = (canvas: HTMLCanvasElement | null, bp: VehicleBlueprint, facing: 1 | -1) => {
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(96, Math.round(rect.width || 132));
      const h = Math.max(58, Math.round(rect.height || 76));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.renderer.renderVehiclePreview(ctx, bp, w, h, {
        y: h * 0.78,
        scale: Math.min(w / 205, h / 124),
        facing,
        timeSec: this.elapsedSec,
        showGrid: false,
        showGroundShadow: true,
        showEmblem: true,
        bgMode: 'hangar',
      });
      ctx.restore();
    };
    drawMini(this.p1Canvas, this.getP1Blueprint(), 1);
    drawMini(this.p2Canvas, this.getP2Blueprint(), -1);
  }
}
