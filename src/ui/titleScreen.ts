import type { CanvasRendererLike, VehicleBlueprint } from '@shared/index';
import { UI_ICONS } from './icons';

export interface TitleScreenCallbacks {
  onNavigatePve: () => void;
  onNavigatePvp: () => void;
  onNavigateGarage: () => void;
  onNavigateEmblem: () => void;
  onToggleMute: () => void;
  onToggleSandbox: (enabled: boolean) => void;
}

export interface TitleScreenState {
  scrap: number;
  muted: boolean;
  sandboxAllUnlocked: boolean;
  leftBlueprint: VehicleBlueprint;
  rightBlueprint: VehicleBlueprint;
}

export class TitleScreenView {
  readonly element: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly scrapValueEl: HTMLElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly sandboxInput: HTMLInputElement;
  private readonly renderer: CanvasRendererLike;
  private state: TitleScreenState;
  private elapsedSec = 0;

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

    root.innerHTML = `
      <canvas class="title-screen__canvas" aria-hidden="true"></canvas>
      <div class="title-screen__scrim" aria-hidden="true"></div>

      <header class="title-screen__topbar">
        <span class="bm-badge bm-badge--amber" aria-label="废料币">
          ${UI_ICONS.scrap()}
          <span data-scrap>${initialState.scrap}</span>
        </span>
        <label class="bm-switch-label" for="title-sandbox-switch">
          <span>全解锁</span>
          <input id="title-sandbox-switch" type="checkbox" switch ${initialState.sandboxAllUnlocked ? 'checked' : ''} />
        </label>
        <button type="button" class="bm-btn bm-btn--icon" data-mute aria-label="切换静音" aria-pressed="${initialState.muted}">
          ${initialState.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
        </button>
      </header>

      <section class="title-screen__hero">
        <div class="title-logo">
          <h1 class="title-logo__en">BATTLE<br/>MACHINE</h1>
          <span class="title-logo__zh">钢铁战车大擂台</span>
        </div>

        <nav class="title-menu" aria-label="主功能导航">
          <button type="button" class="bm-btn bm-btn--amber title-menu__btn" data-nav="pve">
            ${UI_ICONS.swords()}
            <span>PVE 闯关</span>
          </button>
          <button type="button" class="bm-btn bm-btn--orange title-menu__btn" data-nav="pvp">
            ${UI_ICONS.arena()}
            <span>PVP 擂台</span>
          </button>
          <button type="button" class="bm-btn title-menu__btn" data-nav="garage">
            ${UI_ICONS.wrench()}
            <span>战车车库</span>
          </button>
          <button type="button" class="bm-btn title-menu__btn" data-nav="emblem">
            ${UI_ICONS.emblem()}
            <span>徽章工坊</span>
          </button>
        </nav>
      </section>

      <footer class="title-screen__footer">
        <span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span>
        <span class="hud-keypair"><kbd class="keycap">J</kbd> 主炮</span>
        <span class="hud-keypair"><kbd class="keycap">K</kbd> 近战</span>
        <span class="hud-keypair"><kbd class="keycap">M</kbd> 静音</span>
      </footer>
    `;

    this.element = root;
    this.canvas = root.querySelector('canvas')!;
    this.ctx = this.canvas.getContext('2d');
    this.scrapValueEl = root.querySelector('[data-scrap]')!;
    this.muteBtn = root.querySelector('[data-mute]')!;
    this.sandboxInput = root.querySelector('#title-sandbox-switch')!;

    root.querySelector('[data-nav="pve"]')!.addEventListener('click', callbacks.onNavigatePve);
    root.querySelector('[data-nav="pvp"]')!.addEventListener('click', callbacks.onNavigatePvp);
    root.querySelector('[data-nav="garage"]')!.addEventListener('click', callbacks.onNavigateGarage);
    root.querySelector('[data-nav="emblem"]')!.addEventListener('click', callbacks.onNavigateEmblem);
    this.muteBtn.addEventListener('click', callbacks.onToggleMute);
    this.sandboxInput.addEventListener('change', () => {
      callbacks.onToggleSandbox(this.sandboxInput.checked);
    });
  }

  updateState(next: Partial<TitleScreenState>): void {
    this.state = { ...this.state, ...next };
    this.scrapValueEl.textContent = String(this.state.scrap);
    this.muteBtn.setAttribute('aria-pressed', String(this.state.muted));
    this.muteBtn.innerHTML = this.state.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
    this.sandboxInput.checked = this.state.sandboxAllUnlocked;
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
