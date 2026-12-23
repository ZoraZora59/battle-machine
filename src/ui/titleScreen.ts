import {
  PVE_STAGES,
  getPilotLevelInfo,
  type CanvasRendererLike,
  type PvpRecord,
  type UserPreferences,
  type VehicleBlueprint,
} from '@shared/index';
import { UI_ICONS, escapeHtml } from './icons';

export interface TitleScreenCallbacks {
  onNavigatePve: () => void;
  onNavigateArcade: () => void;
  onNavigatePvp: () => void;
  onNavigateGarage: () => void;
  onNavigateEmblem: () => void;
  onOpenCareer: () => void;
  onStartTutorial: () => void;
  onToggleMute: () => void;
  onToggleSandbox: (enabled: boolean) => void;
  onChangeVolumes: (bgmVolume: number, sfxVolume: number) => void;
  onChangePreferences: (partial: Partial<UserPreferences>) => void;
  onResetSave: () => void;
}

export interface TitleScreenState {
  scrap: number;
  muted: boolean;
  sandboxAllUnlocked: boolean;
  bgmVolume: number;
  sfxVolume: number;
  clearedStageCount: number;
  pvpRecord: PvpRecord;
  pilotXp: number;
  tutorialCompleted: boolean;
  dailyCompletedToday: boolean;
  pendingRewardCount: number;
  hasGarageAction: boolean;
  preferences: UserPreferences;
  leftBlueprint: VehicleBlueprint;
  rightBlueprint: VehicleBlueprint;
}

export class TitleScreenView {
  readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly careerTopBtn: HTMLButtonElement;
  private readonly scrapValueEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly settingsBtn: HTMLButtonElement;
  private readonly settingsPanel: HTMLElement;
  private readonly sandboxInput: HTMLInputElement;
  private readonly shakeInput: HTMLInputElement;
  private readonly flashInput: HTMLInputElement;
  private readonly dpsInput: HTMLInputElement;
  private readonly resetBtn: HTMLButtonElement;
  private readonly bgmSlider: HTMLInputElement;
  private readonly bgmValEl: HTMLElement;
  private readonly sfxSlider: HTMLInputElement;
  private readonly sfxValEl: HTMLElement;
  private readonly tutorialCtaBtn: HTMLButtonElement;
  private readonly tutorialCornerBtn: HTMLButtonElement;
  private readonly pveProgressEl: HTMLElement;
  private readonly arcadeDotEl: HTMLElement;
  private readonly pvpProgressEl: HTMLElement;
  private readonly garageDotEl: HTMLElement;
  private readonly careerPillEl: HTMLElement;
  private readonly renderer: CanvasRendererLike;
  private state: TitleScreenState;
  private settingsOpen = false;
  private resetArmed = false;
  private resetTimer: number | null = null;
  private elapsedSec = 0;

  private readonly boundDocClick = (e: MouseEvent) => {
    if (!this.settingsOpen) return;
    const target = e.target as Node | null;
    if (
      target &&
      !this.settingsPanel.contains(target) &&
      !this.settingsBtn.contains(target)
    ) {
      this.setSettingsOpen(false);
    }
  };

  private readonly boundDocKey = (e: KeyboardEvent) => {
    if (this.settingsOpen && e.key === 'Escape') {
      e.preventDefault();
      this.setSettingsOpen(false);
      this.settingsBtn.focus();
    }
  };

  constructor(
    renderer: CanvasRendererLike,
    initialState: TitleScreenState,
    callbacks: TitleScreenCallbacks,
  ) {
    this.renderer = renderer;
    this.state = initialState;

    const root = document.createElement('main');
    root.className = 'screen-layer title-screen';
    root.setAttribute('aria-label', 'Battle Machine 主菜单');

    const bgmPct = Math.round(initialState.bgmVolume * 100);
    const sfxPct = Math.round(initialState.sfxVolume * 100);

    root.innerHTML = `
      <canvas class="title-screen__canvas" aria-hidden="true"></canvas>
      <div class="title-screen__scrim" aria-hidden="true"></div>

      <header class="title-screen__topbar">
        <button type="button" class="bm-btn bm-btn--sm title-rank-chip" data-career-top aria-label="战勋档案"></button>
        <span class="bm-badge bm-badge--amber" aria-label="废料币">
          ${UI_ICONS.scrap()}
          <span data-scrap>${initialState.scrap}</span>
        </span>
        <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-mute aria-label="切换静音" aria-pressed="${initialState.muted}">
          ${initialState.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
        </button>
        <div class="title-settings-anchor">
          <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-settings-btn aria-label="设置" aria-expanded="false" aria-controls="title-settings-panel">
            ${UI_ICONS.settings()}
          </button>
          <div id="title-settings-panel" class="steel-panel title-settings-panel" data-settings-panel hidden>
            <label class="title-settings-row" for="title-bgm-slider">
              <span>BGM</span>
              <input id="title-bgm-slider" class="bm-slider" type="range" min="0" max="100" step="1" value="${bgmPct}" />
              <span class="title-settings-num" data-bgm-val>${bgmPct}%</span>
            </label>
            <label class="title-settings-row" for="title-sfx-slider">
              <span>SFX</span>
              <input id="title-sfx-slider" class="bm-slider" type="range" min="0" max="100" step="1" value="${sfxPct}" />
              <span class="title-settings-num" data-sfx-val>${sfxPct}%</span>
            </label>
            <label class="bm-switch-label title-settings-switch" for="title-shake-switch">
              <span>屏幕震动</span>
              <input id="title-shake-switch" type="checkbox" switch ${initialState.preferences.screenShake ? 'checked' : ''} />
            </label>
            <label class="bm-switch-label title-settings-switch" for="title-flash-switch">
              <span>减弱闪烁</span>
              <input id="title-flash-switch" type="checkbox" switch ${initialState.preferences.reducedFlash ? 'checked' : ''} />
            </label>
            <label class="bm-switch-label title-settings-switch" for="title-dps-switch">
              <span>DPS面板</span>
              <input id="title-dps-switch" type="checkbox" switch ${initialState.preferences.showDpsMeter ? 'checked' : ''} />
            </label>
            <label class="bm-switch-label title-settings-switch" for="title-sandbox-switch">
              <span>全解锁</span>
              <input id="title-sandbox-switch" type="checkbox" switch ${initialState.sandboxAllUnlocked ? 'checked' : ''} />
            </label>
            <div class="title-settings-divider"></div>
            <button type="button" class="bm-btn bm-btn--sm" data-replay-tutorial>
              ${UI_ICONS.target()}<span>重玩新兵演习</span>
            </button>
            <button type="button" class="bm-btn bm-btn--crimson bm-btn--sm" data-reset-save>
              ${UI_ICONS.trash()}<span>重置存档</span>
            </button>
          </div>
        </div>
      </header>

      <section class="title-screen__hero">
        <div class="title-logo">
          <h1 class="title-logo__en">BATTLE<br/>MACHINE</h1>
          <span class="title-logo__zh">钢铁战车大擂台</span>
        </div>

        <nav class="title-menu" aria-label="主功能导航">
          <button type="button" class="bm-btn bm-btn--amber title-menu__btn title-menu__btn--tutorial" data-nav="tutorial">
            <span class="title-menu__btn-main">${UI_ICONS.target()}<span>新兵演习 · 45s</span></span>
            <span class="title-menu__pill title-menu__pill--gold">+200⚙</span>
          </button>
          <button type="button" class="bm-btn bm-btn--amber title-menu__btn title-menu__btn--primary" data-nav="pve">
            <span class="title-menu__btn-main">${UI_ICONS.swords()}<span>战役闯关</span></span>
            <span class="title-menu__pill" data-pve-progress></span>
          </button>
          <button type="button" class="bm-btn bm-btn--cyan title-menu__btn title-menu__btn--primary" data-nav="arcade">
            <span class="title-menu__btn-main">${UI_ICONS.infinity()}<span>街机挑战</span></span>
            <span class="title-menu__pill title-menu__pill--hot" data-arcade-dot hidden>今日</span>
          </button>
          <button type="button" class="bm-btn bm-btn--orange title-menu__btn title-menu__btn--primary" data-nav="pvp">
            <span class="title-menu__btn-main">${UI_ICONS.arena()}<span>PVP 擂台</span></span>
            <span class="title-menu__pill" data-pvp-progress></span>
          </button>
          <button type="button" class="bm-btn title-menu__btn title-menu__btn--primary" data-nav="garage">
            <span class="title-menu__btn-main">${UI_ICONS.wrench()}<span>战车车库</span></span>
            <span class="pulse-dot pulse-dot--amber" data-garage-dot hidden aria-hidden="true"></span>
          </button>
          <button type="button" class="bm-btn title-menu__btn" data-nav="emblem">
            <span class="title-menu__btn-main">${UI_ICONS.emblem()}<span>徽章工坊</span></span>
          </button>
          <button type="button" class="bm-btn title-menu__btn" data-nav="career">
            <span class="title-menu__btn-main">${UI_ICONS.medal()}<span>战勋悬赏</span></span>
            <span class="title-menu__pill title-menu__pill--alert" data-career-pill hidden></span>
          </button>
        </nav>
      </section>

      <footer class="title-screen__footer">
        <span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span>
        <span class="hud-keypair"><kbd class="keycap">左键</kbd> 主炮</span>
        <span class="hud-keypair"><kbd class="keycap">右键/F</kbd> 副装</span>
        <span class="hud-keypair"><kbd class="keycap">Shift</kbd> 冲刺/护盾</span>
        <span class="hud-keypair"><kbd class="keycap">Q</kbd> 过载</span>
        <button type="button" class="bm-btn bm-btn--sm title-footer-tut" data-corner-tut hidden aria-label="新兵演习">
          ${UI_ICONS.target()}<span>演习</span>
        </button>
      </footer>
    `;

    this.element = root;
    this.canvas = root.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d');
    this.careerTopBtn = root.querySelector('[data-career-top]')!;
    this.scrapValueEl = root.querySelector('[data-scrap]')!;
    this.muteBtn = root.querySelector('[data-mute]')!;
    this.settingsBtn = root.querySelector('[data-settings-btn]')!;
    this.settingsPanel = root.querySelector('[data-settings-panel]')!;
    this.sandboxInput = root.querySelector('#title-sandbox-switch')!;
    this.shakeInput = root.querySelector('#title-shake-switch')!;
    this.flashInput = root.querySelector('#title-flash-switch')!;
    this.dpsInput = root.querySelector('#title-dps-switch')!;
    this.resetBtn = root.querySelector('[data-reset-save]')!;
    this.bgmSlider = root.querySelector('#title-bgm-slider')!;
    this.bgmValEl = root.querySelector('[data-bgm-val]')!;
    this.sfxSlider = root.querySelector('#title-sfx-slider')!;
    this.sfxValEl = root.querySelector('[data-sfx-val]')!;
    this.tutorialCtaBtn = root.querySelector('[data-nav="tutorial"]')!;
    this.tutorialCornerBtn = root.querySelector('[data-corner-tut]')!;
    this.pveProgressEl = root.querySelector('[data-pve-progress]')!;
    this.arcadeDotEl = root.querySelector('[data-arcade-dot]')!;
    this.pvpProgressEl = root.querySelector('[data-pvp-progress]')!;
    this.garageDotEl = root.querySelector('[data-garage-dot]')!;
    this.careerPillEl = root.querySelector('[data-career-pill]')!;

    this.careerTopBtn.addEventListener('click', callbacks.onOpenCareer);
    root.querySelector('[data-nav="tutorial"]')!.addEventListener('click', callbacks.onStartTutorial);
    this.tutorialCornerBtn.addEventListener('click', callbacks.onStartTutorial);
    root.querySelector('[data-nav="pve"]')!.addEventListener('click', callbacks.onNavigatePve);
    root.querySelector('[data-nav="arcade"]')!.addEventListener('click', callbacks.onNavigateArcade);
    root.querySelector('[data-nav="pvp"]')!.addEventListener('click', callbacks.onNavigatePvp);
    root.querySelector('[data-nav="garage"]')!.addEventListener('click', callbacks.onNavigateGarage);
    root.querySelector('[data-nav="emblem"]')!.addEventListener('click', callbacks.onNavigateEmblem);
    root.querySelector('[data-nav="career"]')!.addEventListener('click', callbacks.onOpenCareer);
    this.muteBtn.addEventListener('click', callbacks.onToggleMute);
    this.settingsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setSettingsOpen(!this.settingsOpen);
    });
    this.sandboxInput.addEventListener('change', () => {
      callbacks.onToggleSandbox(this.sandboxInput.checked);
    });
    this.shakeInput.addEventListener('change', () => {
      callbacks.onChangePreferences({ screenShake: this.shakeInput.checked });
    });
    this.flashInput.addEventListener('change', () => {
      callbacks.onChangePreferences({ reducedFlash: this.flashInput.checked });
    });
    this.dpsInput.addEventListener('change', () => {
      callbacks.onChangePreferences({ showDpsMeter: this.dpsInput.checked });
    });
    root.querySelector('[data-replay-tutorial]')!.addEventListener('click', () => {
      this.setSettingsOpen(false);
      callbacks.onStartTutorial();
    });
    this.resetBtn.addEventListener('click', () => {
      if (!this.resetArmed) {
        this.armResetConfirm();
        return;
      }
      this.disarmResetConfirm();
      this.setSettingsOpen(false);
      callbacks.onResetSave();
    });

    const emitVolumes = () => {
      const bgm = Math.max(0, Math.min(100, Number(this.bgmSlider.value) || 0)) / 100;
      const sfx = Math.max(0, Math.min(100, Number(this.sfxSlider.value) || 0)) / 100;
      this.bgmValEl.textContent = `${Math.round(bgm * 100)}%`;
      this.sfxValEl.textContent = `${Math.round(sfx * 100)}%`;
      this.state.bgmVolume = bgm;
      this.state.sfxVolume = sfx;
      callbacks.onChangeVolumes(bgm, sfx);
    };
    this.bgmSlider.addEventListener('input', emitVolumes);
    this.sfxSlider.addEventListener('input', emitVolumes);

    document.addEventListener('pointerdown', this.boundDocClick);
    document.addEventListener('keydown', this.boundDocKey);

    this.syncDynamicUi();
  }

  private armResetConfirm(): void {
    this.resetArmed = true;
    this.resetBtn.innerHTML = `${UI_ICONS.trash()}<span>确认重置?</span>`;
    this.resetBtn.classList.add('is-armed');
    if (this.resetTimer !== null) window.clearTimeout(this.resetTimer);
    this.resetTimer = window.setTimeout(() => this.disarmResetConfirm(), 3500);
  }

  private disarmResetConfirm(): void {
    this.resetArmed = false;
    if (this.resetTimer !== null) {
      window.clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
    this.resetBtn.innerHTML = `${UI_ICONS.trash()}<span>重置存档</span>`;
    this.resetBtn.classList.remove('is-armed');
  }

  private setSettingsOpen(open: boolean): void {
    this.settingsOpen = open;
    this.settingsPanel.hidden = !open;
    this.settingsBtn.setAttribute('aria-expanded', String(open));
    this.settingsBtn.setAttribute('aria-pressed', String(open));
    if (!open) this.disarmResetConfirm();
  }

  private syncDynamicUi(): void {
    const info = getPilotLevelInfo(this.state.pilotXp);
    const pending = this.state.pendingRewardCount;
    this.careerTopBtn.style.borderColor = info.rank.color;
    this.careerTopBtn.innerHTML = `
      <span class="title-rank-badge" style="color:${info.rank.color};">Lv.${info.level}</span>
      <span class="title-rank-name">${escapeHtml(info.rank.title)}</span>
      ${pending > 0 ? `<span class="pulse-dot pulse-dot--red" aria-label="${pending} 项可领取"></span>` : ''}
    `;

    this.scrapValueEl.textContent = String(this.state.scrap);
    this.muteBtn.setAttribute('aria-pressed', String(this.state.muted));
    this.muteBtn.innerHTML = this.state.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
    this.sandboxInput.checked = this.state.sandboxAllUnlocked;
    this.shakeInput.checked = this.state.preferences.screenShake;
    this.flashInput.checked = this.state.preferences.reducedFlash;
    this.dpsInput.checked = this.state.preferences.showDpsMeter;

    const bgmPct = Math.round(this.state.bgmVolume * 100);
    const sfxPct = Math.round(this.state.sfxVolume * 100);
    this.bgmSlider.value = String(bgmPct);
    this.bgmValEl.textContent = `${bgmPct}%`;
    this.sfxSlider.value = String(sfxPct);
    this.sfxValEl.textContent = `${sfxPct}%`;

    this.tutorialCtaBtn.hidden = this.state.tutorialCompleted;
    this.tutorialCornerBtn.hidden = !this.state.tutorialCompleted;
    this.pveProgressEl.textContent = `${this.state.clearedStageCount}/${PVE_STAGES.length} ★`;
    this.arcadeDotEl.hidden = this.state.dailyCompletedToday;
    this.pvpProgressEl.textContent = `${this.state.pvpRecord.wins}-${this.state.pvpRecord.losses}`;
    this.garageDotEl.hidden = !this.state.hasGarageAction;

    if (pending > 0) {
      this.careerPillEl.hidden = false;
      this.careerPillEl.textContent = String(pending);
    } else {
      this.careerPillEl.hidden = true;
    }
  }

  updateState(next: Partial<TitleScreenState>): void {
    this.state = { ...this.state, ...next };
    this.syncDynamicUi();
  }

  resize(): void {
    const rect = this.element.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(240, Math.round(rect.height));
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
  }

  render(dtSec: number): void {
    this.elapsedSec += dtSec;
    if (!this.ctx) return;
    this.resize();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = this.canvas.width / dpr;
    const h = this.canvas.height / dpr;
    this.ctx.save();
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.renderer.renderTitleShowcase(this.ctx, w, h, {
      timeSec: this.elapsedSec,
      leftBlueprint: this.state.leftBlueprint,
      rightBlueprint: this.state.rightBlueprint,
      bgArt: '/assets/art/title-bg.png',
      explodeCycle: true,
    });
    this.ctx.restore();
  }
}
