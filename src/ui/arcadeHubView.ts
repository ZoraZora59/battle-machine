import {
  PVE_STAGES,
  cloneBlueprint,
  computeBuildSynergies,
  formatUpgradeSummary,
  getDailyChallengeSpec,
  getDailyMutatorById,
  resolvePveBlueprint,
  sumUpgradePoints,
  type CanvasRendererLike,
  type DailyChallengeSpec,
  type EmblemConfig,
  type SaveData,
  type VehicleBlueprint,
} from '@shared/index';
import { UI_ICONS, escapeHtml, resolveMetaIcon } from './icons';

export type ArcadeModeChoice = 'endless' | 'boss_rush' | 'daily';

export interface ArcadeHubCallbacks {
  onBack: () => void;
  onOpenGarage: () => void;
  onToggleMute: () => void;
  onSelectBlueprint: (id: string) => SaveData;
  onSelectEmblem: (id: string) => SaveData;
  onStartEndless: (bp: VehicleBlueprint) => void;
  onStartBossRush: (bp: VehicleBlueprint) => void;
  onStartDaily: (bp: VehicleBlueprint, spec: DailyChallengeSpec) => void;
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

export class ArcadeHubView {
  readonly element: HTMLElement;
  private readonly renderer: CanvasRendererLike;
  private readonly callbacks: ArcadeHubCallbacks;

  private save: SaveData;
  private muted: boolean;
  private selected: ArcadeModeChoice = 'endless';
  private dailySpec: DailyChallengeSpec;
  private elapsedSec = 0;

  private muteBtn: HTMLButtonElement | null = null;
  private cardsEl: HTMLElement | null = null;
  private deployBarEl: HTMLElement | null = null;
  private miniCanvas: HTMLCanvasElement | null = null;

  constructor(
    renderer: CanvasRendererLike,
    save: SaveData,
    muted: boolean,
    callbacks: ArcadeHubCallbacks,
  ) {
    this.renderer = renderer;
    this.save = save;
    this.muted = muted;
    this.callbacks = callbacks;
    this.dailySpec = getDailyChallengeSpec();

    const root = document.createElement('div');
    root.className = 'screen-layer screen-shell';
    this.element = root;

    this.buildDom();
  }

  private buildDom(): void {
    this.element.innerHTML = `
      <header class="top-bar">
        <button type="button" class="bm-btn bm-btn--sm" data-back>
          ${UI_ICONS.back()}
          <span>返回</span>
        </button>
        <h1 class="top-bar__title">街机挑战</h1>
        <div class="top-bar__spacer"></div>
        <span class="bm-badge bm-badge--amber" aria-label="废料币">
          ${UI_ICONS.scrap()}
          <span data-scrap>${this.save.scrap}</span>
        </span>
        <button type="button" class="bm-btn bm-btn--sm" data-garage>
          ${UI_ICONS.wrench()}
          <span>车库</span>
        </button>
        <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-mute aria-label="切换静音" aria-pressed="${this.muted}">
          ${this.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
        </button>
      </header>

      <main class="arcade-layout">
        <section class="arcade-cards" data-arcade-cards aria-label="街机模式选择"></section>
        <section class="steel-panel deploy-bar" data-arcade-deploy aria-label="出战配置"></section>
      </main>
    `;

    this.muteBtn = this.element.querySelector('[data-mute]');
    this.cardsEl = this.element.querySelector('[data-arcade-cards]');
    this.deployBarEl = this.element.querySelector('[data-arcade-deploy]');

    this.element.querySelector('[data-back]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onBack();
    });
    this.element.querySelector('[data-garage]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onOpenGarage();
    });
    this.muteBtn!.addEventListener('click', () => this.callbacks.onToggleMute());

    this.renderCards();
    this.renderDeployBar();
  }

  private getResolvedBlueprint(): VehicleBlueprint {
    const bp =
      this.save.blueprints.find((b) => b.id === this.save.activeBlueprintId) ??
      this.save.blueprints[0]!;
    const em = this.save.emblems.find((e) => e.id === this.save.activeEmblemId);
    return resolvePveBlueprint(applyEmblem(bp, em), this.save.partUpgrades);
  }

  private launchChoice(choice: ArcadeModeChoice): void {
    const bp = this.getResolvedBlueprint();
    this.callbacks.onUiClick();
    if (choice === 'endless') {
      this.callbacks.onStartEndless(bp);
    } else if (choice === 'boss_rush') {
      this.callbacks.onStartBossRush(bp);
    } else {
      this.callbacks.onStartDaily(bp, this.dailySpec);
    }
  }

  private renderCards(): void {
    if (!this.cardsEl) return;
    this.dailySpec = getDailyChallengeSpec();
    const spec = this.dailySpec;
    const dailyDone = this.save.dailyCompletedDates.includes(spec.dateKey);
    const dailyBest = this.save.dailyBestScores[spec.dateKey];
    const themeStage = PVE_STAGES.find((s) => s.id === spec.arenaTheme) ?? PVE_STAGES[0]!;
    const mutators = spec.mutators.map((id) => getDailyMutatorById(id));

    this.cardsEl.innerHTML = `
      <article class="arcade-card arcade-card--endless${this.selected === 'endless' ? ' is-selected' : ''}" data-card="endless" tabindex="0" role="button" aria-pressed="${this.selected === 'endless'}">
        <div class="arcade-card__art" style="background:linear-gradient(155deg,#3d2618,#16110e);">
          <img src="/assets/art/bg-foundry.png" alt="无尽擂台" loading="eager" />
          <span class="bm-badge bm-badge--amber arcade-card__tag">${UI_ICONS.infinity()} ENDLESS</span>
        </div>
        <div class="arcade-card__body">
          <div class="arcade-card__head">
            <h2 class="arcade-card__title">无尽擂台</h2>
            <button type="button" class="bm-btn bm-btn--amber bm-btn--sm" data-launch="endless">出战</button>
          </div>
          <div class="arcade-card__metrics">
            <span class="bm-badge bm-badge--amber">最高波次 ${this.save.endlessBestWave > 0 ? `W${this.save.endlessBestWave}` : '--'}</span>
            <span class="bm-badge">最高分 ${this.save.endlessBestScore > 0 ? this.save.endlessBestScore : '--'}</span>
          </div>
          <div class="arcade-card__chips">
            <span class="arcade-mini-chip">波次芯片3选1</span>
            <span class="arcade-mini-chip">每5波首领</span>
          </div>
        </div>
      </article>

      <article class="arcade-card arcade-card--rush${this.selected === 'boss_rush' ? ' is-selected' : ''}" data-card="boss_rush" tabindex="0" role="button" aria-pressed="${this.selected === 'boss_rush'}">
        <div class="arcade-card__art" style="background:linear-gradient(155deg,#3a1b19,#16100e);">
          <img src="/assets/art/bg-orbital.png" alt="首领车轮战" loading="eager" />
          <span class="bm-badge bm-badge--crimson arcade-card__tag">${UI_ICONS.skull()} 5 BOSS</span>
        </div>
        <div class="arcade-card__body">
          <div class="arcade-card__head">
            <h2 class="arcade-card__title">首领车轮战</h2>
            <button type="button" class="bm-btn bm-btn--orange bm-btn--sm" data-launch="boss_rush">出战</button>
          </div>
          <div class="arcade-card__metrics">
            <span class="bm-badge bm-badge--cyan">最快 ${formatBestTime(this.save.bossRushBestTime)}</span>
            <span class="bm-badge ${this.save.bossRushBestGrade ? 'bm-badge--gold' : ''}">评级 ${this.save.bossRushBestGrade ?? '--'}</span>
          </div>
          <div class="arcade-card__chips">
            <span class="arcade-mini-chip">5大首领连战</span>
            <span class="arcade-mini-chip">战间回复45%</span>
          </div>
        </div>
      </article>

      <article class="arcade-card arcade-card--daily${this.selected === 'daily' ? ' is-selected' : ''}" data-card="daily" tabindex="0" role="button" aria-pressed="${this.selected === 'daily'}">
        <div class="arcade-card__art" style="background:linear-gradient(155deg,#182f3a,#14110f);">
          <img src="${themeStage.bgArt}" alt="每日挑战" loading="eager" />
          <span class="bm-badge bm-badge--cyan arcade-card__tag">${UI_ICONS.calendar()} ${escapeHtml(spec.dateKey)}</span>
          ${
            dailyDone
              ? `<span class="bm-badge bm-badge--olive arcade-card__done">${UI_ICONS.check()} 今日已完成</span>`
              : `<span class="bm-badge bm-badge--gold arcade-card__done">首胜 +${spec.rewardScrap}⚙</span>`
          }
        </div>
        <div class="arcade-card__body">
          <div class="arcade-card__head">
            <h2 class="arcade-card__title">每日挑战</h2>
            <button type="button" class="bm-btn bm-btn--cyan bm-btn--sm" data-launch="daily">出战</button>
          </div>
          <div class="arcade-card__metrics">
            ${mutators
              .map(
                (m) =>
                  `<span class="bm-badge mutator-chip" style="border-color:${m.color};color:${m.color};">${resolveMetaIcon(m.icon, 14)} ${escapeHtml(m.name)}</span>`,
              )
              .join('')}
          </div>
          <div class="arcade-card__chips">
            <span class="arcade-mini-chip">${escapeHtml(themeStage.name)}</span>
            ${typeof dailyBest === 'number' ? `<span class="arcade-mini-chip">今日最佳 ${dailyBest}</span>` : `<span class="arcade-mini-chip">双词条限定</span>`}
          </div>
        </div>
      </article>
    `;

    this.cardsEl.querySelectorAll('img').forEach((img) => {
      img.addEventListener('error', () => {
        img.style.display = 'none';
      });
    });

    this.cardsEl.querySelectorAll<HTMLElement>('[data-card]').forEach((card) => {
      const mode = card.dataset.card as ArcadeModeChoice;
      card.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('[data-launch]')) return;
        this.selected = mode;
        this.callbacks.onUiClick();
        this.renderCards();
        this.syncDeployCta();
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          if ((e.target as HTMLElement).closest('[data-launch]')) return;
          e.preventDefault();
          this.selected = mode;
          this.callbacks.onUiClick();
          this.renderCards();
          this.syncDeployCta();
        }
      });
    });

    this.cardsEl.querySelectorAll<HTMLButtonElement>('[data-launch]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const mode = btn.dataset.launch as ArcadeModeChoice;
        this.selected = mode;
        this.launchChoice(mode);
      });
    });
  }

  private syncDeployCta(): void {
    const cta = this.deployBarEl?.querySelector<HTMLButtonElement>('[data-start-selected]');
    if (!cta) return;
    const labels: Record<ArcadeModeChoice, string> = {
      endless: '进入无尽',
      boss_rush: '挑战首领',
      daily: '每日出战',
    };
    const cls: Record<ArcadeModeChoice, string> = {
      endless: 'bm-btn bm-btn--amber deploy-cta',
      boss_rush: 'bm-btn bm-btn--orange deploy-cta',
      daily: 'bm-btn bm-btn--cyan deploy-cta',
    };
    cta.className = cls[this.selected];
    const labelSpan = cta.querySelector('span');
    if (labelSpan) labelSpan.textContent = labels[this.selected];
  }

  private renderDeployBar(): void {
    if (!this.deployBarEl) return;
    const resolved = this.getResolvedBlueprint();
    const totalLv = sumUpgradePoints(resolved.upgrades);
    const synergies = computeBuildSynergies(resolved).active;

    const bpOptions = this.save.blueprints
      .map(
        (bp) =>
          `<option value="${escapeHtml(bp.id)}" ${bp.id === this.save.activeBlueprintId ? 'selected' : ''}>${escapeHtml(bp.name)}</option>`,
      )
      .join('');
    const emOptions = this.save.emblems
      .map(
        (em) =>
          `<option value="${escapeHtml(em.id)}" ${em.id === this.save.activeEmblemId ? 'selected' : ''}>${escapeHtml(em.name)}</option>`,
      )
      .join('');

    this.deployBarEl.innerHTML = `
      <div class="fighter-picker" style="flex:1;max-inline-size:660px;">
        <canvas class="fighter-mini-canvas" data-arcade-mini aria-label="出战战车预览"></canvas>
        <div class="fighter-picker__fields">
          <div class="fighter-picker__row">
            <span class="bm-badge bm-badge--amber" style="min-block-size:28px;">P1</span>
            <select class="bm-select" data-arcade-bp aria-label="选择战车" style="flex:1;min-inline-size:0;">${bpOptions}</select>
            <select class="bm-select" data-arcade-em aria-label="选择徽章" style="max-inline-size:150px;">${emOptions}</select>
          </div>
          <div class="deploy-build-row">
            <span class="deploy-build-chip">总Lv.${totalLv} · ${escapeHtml(formatUpgradeSummary(resolved.upgrades))}</span>
            ${synergies
              .map(
                (s) =>
                  `<span class="synergy-chip-mini synergy-chip-mini--t${s.tier}" style="border-color:${s.color};color:${s.color};">${resolveMetaIcon(s.icon, 12)} ${escapeHtml(s.name)}${s.tier === 2 ? 'II' : 'I'}</span>`,
              )
              .join('')}
          </div>
        </div>
      </div>
      <button type="button" class="bm-btn bm-btn--amber deploy-cta" data-start-selected>
        ${UI_ICONS.play()}
        <span>进入无尽</span>
      </button>
    `;

    this.miniCanvas = this.deployBarEl.querySelector('[data-arcade-mini]');

    this.deployBarEl.querySelector<HTMLSelectElement>('[data-arcade-bp]')!.addEventListener('change', (e) => {
      this.save = this.callbacks.onSelectBlueprint((e.target as HTMLSelectElement).value);
      this.callbacks.onUiClick();
      this.renderDeployBar();
    });
    this.deployBarEl.querySelector<HTMLSelectElement>('[data-arcade-em]')!.addEventListener('change', (e) => {
      this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
      this.callbacks.onUiClick();
    });
    this.deployBarEl.querySelector('[data-start-selected]')!.addEventListener('click', () => {
      this.launchChoice(this.selected);
    });

    this.syncDeployCta();
  }

  updateMute(muted: boolean): void {
    this.muted = muted;
    if (this.muteBtn) {
      this.muteBtn.setAttribute('aria-pressed', String(muted));
      this.muteBtn.innerHTML = muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
    }
  }

  updateSave(save: SaveData, muted: boolean): void {
    this.save = save;
    const scrapEl = this.element.querySelector('[data-scrap]');
    if (scrapEl) scrapEl.textContent = String(save.scrap);
    this.updateMute(muted);
    this.renderCards();
    this.renderDeployBar();
  }

  render(dtSec: number): void {
    this.elapsedSec += dtSec;
    if (!this.miniCanvas) return;
    const ctx = this.miniCanvas.getContext('2d');
    if (!ctx) return;
    const rect = this.miniCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(96, Math.round(rect.width || 132));
    const h = Math.max(58, Math.round(rect.height || 76));
    if (this.miniCanvas.width !== Math.round(w * dpr) || this.miniCanvas.height !== Math.round(h * dpr)) {
      this.miniCanvas.width = Math.round(w * dpr);
      this.miniCanvas.height = Math.round(h * dpr);
    }
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.renderer.renderVehiclePreview(ctx, this.getResolvedBlueprint(), w, h, {
      y: h * 0.78,
      scale: Math.min(w / 205, h / 124),
      facing: 1,
      timeSec: this.elapsedSec,
      showGrid: false,
      showGroundShadow: true,
      showEmblem: true,
      bgMode: 'hangar',
    });
    ctx.restore();
  }
}
