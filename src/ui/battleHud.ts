import {
  type CanvasRendererLike,
  type EntitySnapshot,
  type GameSnapshot,
  type OnlineSeat,
} from '@shared/index';
import { closeModalDialog, openModalDialog, wireModalDialog } from './dialog';
import { UI_ICONS, escapeHtml } from './icons';

export interface OnlineHudContext {
  seat: OnlineSeat;
  pingMs: number | null;
}

export interface BattleHudCallbacks {
  onResume: () => void;
  onRestart: () => void;
  onNextStage: () => void;
  onGoGarage: () => void;
  onGoMenu: () => void;
  onRematch?: () => void;
  onLeaveRoom?: () => void;
  onTogglePause: () => void;
  onToggleMute: () => void;
}

export interface BattleResultContext {
  snapshot: GameSnapshot;
  isLocal2P: boolean;
  hasNextStage: boolean;
  newlyUnlockedNames: string[];
  online?: OnlineHudContext | null;
  scrapEarnedOverride?: number;
}

function hashPixelGrid(grid: readonly string[]): string {
  let hash = 2166136261;
  for (let i = 0; i < grid.length; i++) {
    const cell = grid[i] ?? '';
    for (let j = 0; j < cell.length; j++) {
      hash ^= cell.charCodeAt(j);
      hash = Math.imul(hash, 16777619);
    }
    hash ^= 124;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

function renderBuffPills(entity: EntitySnapshot): string {
  const pills: string[] = [];
  if (entity.flags.shielding) pills.push('<span class="buff-pill buff-pill--cyan">护盾</span>');
  if (entity.flags.overchargeTimerMs > 0) pills.push('<span class="buff-pill">超载</span>');
  if (entity.flags.rapidFireTimerMs > 0) pills.push('<span class="buff-pill buff-pill--amber">疾射</span>');
  if (entity.flags.burningTimerMs > 0) pills.push('<span class="buff-pill">灼烧</span>');
  if (entity.flags.flipped) pills.push('<span class="buff-pill">掀翻</span>');
  if (entity.flags.stunnedTimerMs > 0) pills.push('<span class="buff-pill">眩晕</span>');
  return pills.join('');
}

export class BattleHudView {
  readonly element: HTMLElement;
  private readonly renderer: CanvasRendererLike;
  private readonly callbacks: BattleHudCallbacks;

  private readonly hudRoot: HTMLElement;
  private readonly pauseDialog: HTMLDialogElement;
  private readonly pauseTitleEl: HTMLElement;
  private readonly pauseActionsEl: HTMLElement;
  private readonly resultDialog: HTMLDialogElement;
  private readonly pauseMuteBtn: HTMLButtonElement;
  private muted: boolean;
  private lastEmblemKey1 = '';
  private lastEmblemKey2 = '';
  private lastModeKey = '';

  constructor(renderer: CanvasRendererLike, muted: boolean, callbacks: BattleHudCallbacks) {
    this.renderer = renderer;
    this.muted = muted;
    this.callbacks = callbacks;

    const root = document.createElement('div');
    root.className = 'screen-layer';
    root.style.pointerEvents = 'none';

    root.innerHTML = `
      <div class="battle-hud" data-hud></div>

      <dialog id="pause-dialog" class="bm-dialog" aria-labelledby="pause-title">
        <div class="dialog-inner">
          <div class="dialog-header">
            <h1 id="pause-title" class="dialog-title" data-pause-title>已暂停</h1>
            <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-pause-mute aria-label="切换静音" aria-pressed="${muted}">
              ${muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
            </button>
          </div>
          <form method="dialog" class="dialog-actions" data-pause-actions></form>
        </div>
      </dialog>

      <dialog id="result-dialog" class="bm-dialog" closedby="none" aria-labelledby="result-title">
        <div class="dialog-inner" data-result-body></div>
      </dialog>
    `;

    this.element = root;
    this.hudRoot = root.querySelector('[data-hud]')!;
    this.pauseDialog = root.querySelector('#pause-dialog')!;
    this.pauseTitleEl = root.querySelector('[data-pause-title]')!;
    this.pauseActionsEl = root.querySelector('[data-pause-actions]')!;
    this.resultDialog = root.querySelector('#result-dialog')!;
    this.pauseMuteBtn = root.querySelector('[data-pause-mute]')!;

    this.renderPauseActions(false);
    this.pauseMuteBtn.addEventListener('click', () => this.callbacks.onToggleMute());

    wireModalDialog(this.pauseDialog, {
      onReturn: (val) => {
        if (val === 'restart') this.callbacks.onRestart();
        else if (val === 'garage') this.callbacks.onGoGarage();
        else if (val === 'menu') this.callbacks.onGoMenu();
        else if (val === 'leave') this.callbacks.onLeaveRoom?.();
        else this.callbacks.onResume();
      },
    });

    wireModalDialog(this.resultDialog, {
      onCancel: () => true,
      onReturn: (val) => {
        if (val === 'restart') this.callbacks.onRestart();
        else if (val === 'rematch') this.callbacks.onRematch?.();
        else if (val === 'next') this.callbacks.onNextStage();
        else if (val === 'garage') this.callbacks.onGoGarage();
        else if (val === 'leave') this.callbacks.onLeaveRoom?.();
        else if (val === 'menu') this.callbacks.onGoMenu();
      },
    });
  }

  private renderPauseActions(isOnline: boolean): void {
    this.pauseTitleEl.textContent = isOnline ? '联机菜单' : '已暂停';
    if (isOnline) {
      this.pauseActionsEl.innerHTML = `
        <button type="submit" value="resume" class="bm-btn bm-btn--amber" autofocus>
          ${UI_ICONS.play()}<span>继续</span>
        </button>
        <button type="submit" value="leave" class="bm-btn bm-btn--crimson">
          ${UI_ICONS.home()}<span>离开房间</span>
        </button>
      `;
      return;
    }

    this.pauseActionsEl.innerHTML = `
      <button type="submit" value="resume" class="bm-btn bm-btn--amber" autofocus>
        ${UI_ICONS.play()}<span>继续</span>
      </button>
      <button type="submit" value="restart" class="bm-btn bm-btn--orange">
        ${UI_ICONS.restart()}<span>重开</span>
      </button>
      <button type="submit" value="garage" class="bm-btn">
        ${UI_ICONS.wrench()}<span>车库</span>
      </button>
      <button type="submit" value="menu" class="bm-btn">
        ${UI_ICONS.home()}<span>主菜单</span>
      </button>
    `;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.pauseMuteBtn.setAttribute('aria-pressed', String(muted));
    this.pauseMuteBtn.innerHTML = muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
    const hudMute = this.hudRoot.querySelector<HTMLButtonElement>('[data-hud-mute]');
    if (hudMute) {
      hudMute.setAttribute('aria-pressed', String(muted));
      hudMute.innerHTML = muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
    }
  }

  openPause(isOnline = false): void {
    this.renderPauseActions(isOnline);
    this.pauseMuteBtn.setAttribute('aria-pressed', String(this.muted));
    openModalDialog(this.pauseDialog);
  }

  closePause(): void {
    void closeModalDialog(this.pauseDialog);
  }

  closeResult(): void {
    void closeModalDialog(this.resultDialog);
  }

  openResult(ctx: BattleResultContext): void {
    const { snapshot, isLocal2P, hasNextStage, newlyUnlockedNames, online, scrapEarnedOverride } = ctx;
    const isPve = snapshot.mode === 'pve';
    const scrapDisplay = scrapEarnedOverride ?? snapshot.stats.scrapEarned;

    let title = '平局';
    let titleCls = 'dialog-title dialog-title--draw';
    if (online) {
      const myTeam = online.seat === 'p1' ? 'player' : 'p2';
      if (snapshot.winner === 'draw') {
        title = 'DRAW · 平局';
        titleCls = 'dialog-title dialog-title--draw';
      } else if (snapshot.winner === myTeam) {
        title = 'VICTORY · 胜利';
        titleCls = 'dialog-title dialog-title--win';
      } else {
        title = 'DEFEAT · 战败';
        titleCls = 'dialog-title dialog-title--loss';
      }
    } else if (snapshot.winner === 'player') {
      title = isPve ? 'VICTORY · 通关' : 'P1 VICTORY';
      titleCls = 'dialog-title dialog-title--win';
    } else if (snapshot.winner === 'p2') {
      title = isLocal2P ? 'P2 VICTORY' : 'DEFEAT';
      titleCls = isLocal2P ? 'dialog-title dialog-title--win' : 'dialog-title dialog-title--loss';
    } else if (snapshot.winner === 'enemy' || snapshot.winner === 'boss') {
      title = 'DEFEAT · 战败';
      titleCls = 'dialog-title dialog-title--loss';
    } else if (snapshot.winner === 'draw') {
      title = 'DRAW · 平局';
      titleCls = 'dialog-title dialog-title--draw';
    }

    const s = snapshot.stats;
    const p1Ent = snapshot.entities.find((e) => e.team === 'player');
    const p2Ent = snapshot.entities.find((e) => e.team === 'p2');
    const myEnt = online ? (online.seat === 'p1' ? p1Ent : p2Ent) : p1Ent;
    const foeEnt = online ? (online.seat === 'p1' ? p2Ent : p1Ent) : p2Ent;

    const statItems = isPve
      ? [
          { label: '耗时', val: `${Math.round(s.durationSec)}s` },
          { label: '造成伤害', val: `${Math.round(s.damageDealt)}` },
          { label: '击毁敌机', val: `${s.enemiesDestroyed}` },
          { label: '摧毁箱子', val: `${s.cratesBroken}` },
          { label: '拾取补给', val: `${s.pickupsCollected}` },
          { label: '废料奖励', val: `+${scrapDisplay}` },
        ]
      : online
        ? [
            { label: '耗时', val: `${Math.round(s.durationSec)}s` },
            { label: '我方伤害', val: `${Math.round(myEnt?.damageDealt ?? 0)}` },
            { label: '对手伤害', val: `${Math.round(foeEnt?.damageDealt ?? 0)}` },
            { label: '剩护盾', val: `${myEnt?.shieldCharges ?? 0}/3` },
            { label: '剩血量', val: `${Math.ceil(Math.max(0, myEnt?.hp ?? 0))}` },
            { label: '废料奖励', val: `+${scrapDisplay}` },
          ]
        : [
            { label: '耗时', val: `${Math.round(s.durationSec)}s` },
            { label: '造成伤害', val: `${Math.round(s.damageDealt)}` },
            { label: '承受伤害', val: `${Math.round(s.damageTaken)}` },
            { label: '护盾使用', val: `${s.shieldsUsed}` },
            { label: '掀翻对手', val: `${s.flippedOpponents}` },
            { label: '废料奖励', val: `+${scrapDisplay}` },
          ];

    const badges: string[] = [];
    if (snapshot.endReason === 'disconnect') {
      badges.push('<span class="bm-badge bm-badge--cyan">对手断线</span>');
    }
    if (s.usedSecretDoor) badges.push('<span class="bm-badge bm-badge--amber">暗门突袭</span>');
    if (s.bossDefeated) badges.push('<span class="bm-badge bm-badge--crimson">BOSS 击破</span>');
    for (const name of newlyUnlockedNames) {
      badges.push(`<span class="bm-badge bm-badge--olive">解锁 · ${escapeHtml(name)}</span>`);
    }

    const actionsHtml = online
      ? `
        <button type="submit" value="rematch" class="bm-btn bm-btn--amber" autofocus>
          ${UI_ICONS.restart()}<span>再来一局</span>
        </button>
        <button type="submit" value="leave" class="bm-btn">
          ${UI_ICONS.home()}<span>主菜单</span>
        </button>
      `
      : `
        <button type="submit" value="restart" class="bm-btn bm-btn--orange" autofocus>
          ${UI_ICONS.restart()}<span>再来一局</span>
        </button>
        ${
          isPve && snapshot.winner === 'player' && hasNextStage
            ? `<button type="submit" value="next" class="bm-btn bm-btn--amber">${UI_ICONS.play()}<span>下一关</span></button>
               <button type="submit" value="garage" class="bm-btn">${UI_ICONS.wrench()}<span>车库</span></button>
               <button type="submit" value="menu" class="bm-btn">${UI_ICONS.home()}<span>主菜单</span></button>`
            : `<button type="submit" value="garage" class="bm-btn bm-btn--amber">${UI_ICONS.wrench()}<span>车库</span></button>
               <button type="submit" value="menu" class="bm-btn" style="grid-column:1 / -1;">${UI_ICONS.home()}<span>主菜单</span></button>`
        }
      `;

    const body = this.resultDialog.querySelector('[data-result-body]')!;
    body.innerHTML = `
      <div class="dialog-header">
        <h1 id="result-title" class="${titleCls}">${title}</h1>
        <span class="bm-badge">${escapeHtml(snapshot.stageName)}</span>
      </div>

      ${badges.length > 0 ? `<div style="display:flex;flex-wrap:wrap;gap:0.4rem;">${badges.join('')}</div>` : ''}

      <div class="result-stats">
        ${statItems
          .map(
            (item) =>
              `<div class="result-stat"><span class="result-stat__label">${item.label}</span><span class="result-stat__val">${item.val}</span></div>`,
          )
          .join('')}
      </div>

      <form method="dialog" class="dialog-actions">
        ${actionsHtml}
      </form>
    `;

    openModalDialog(this.resultDialog);
  }

  private ensureSkeleton(
    snapshot: GameSnapshot,
    isLocal2P: boolean,
    online?: OnlineHudContext | null,
  ): void {
    const modeKey = online
      ? `pvp_online_${online.seat}`
      : `${snapshot.mode}_${isLocal2P ? '2p' : '1p'}`;
    if (this.lastModeKey === modeKey) return;
    this.lastModeKey = modeKey;
    this.lastEmblemKey1 = '';
    this.lastEmblemKey2 = '';

    if (snapshot.mode === 'pve') {
      this.hudRoot.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:0.35rem;">
          <div class="hud-top">
            <div class="hud-card" data-p1-card>
              <canvas class="hud-emblem" width="44" height="44" data-p1-emblem aria-hidden="true"></canvas>
              <div class="hud-bars">
                <div class="hud-row">
                  <span class="hud-name" data-p1-name>P1</span>
                  <span data-p1-hp-text>0/0</span>
                </div>
                <progress class="bm-progress bm-progress--hp" data-p1-hp value="100" max="100" aria-label="玩家生命值"></progress>
                <div class="hud-mag-row">
                  <progress class="bm-progress bm-progress--ammo" data-p1-regen value="1" max="1" aria-label="主炮装填"></progress>
                  <span class="bm-badge" style="min-block-size:20px;padding:0 0.35rem;font-size:0.74rem;" data-p1-ammo>0/0</span>
                </div>
                <div class="buff-strip" data-p1-buffs></div>
              </div>
            </div>

            <div class="hud-center">
              <div class="hud-alert-badge hud-alert-badge--door" data-door-badge hidden></div>
            </div>

            <div class="hud-zone-cluster">
              <span class="bm-badge" style="min-block-size:30px;" data-zone-label>1/3</span>
              <div class="zone-pips" data-zone-pips aria-label="战区进度"></div>
              <span class="bm-badge bm-badge--amber" style="min-block-size:30px;">${UI_ICONS.scrap()}<span data-scrap>0</span></span>
              <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-mute aria-label="切换静音" aria-pressed="${this.muted}">
                ${this.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
              </button>
              <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-pause aria-label="暂停游戏">
                ${UI_ICONS.pause()}
              </button>
            </div>
          </div>

          <div class="boss-bar-wrap" data-boss-wrap hidden>
            <div class="boss-bar-head">
              <span data-boss-name></span>
              <span class="bm-badge bm-badge--crimson" style="min-block-size:22px;padding:0 0.45rem;font-size:0.72rem;" data-boss-phase></span>
            </div>
            <progress class="bm-progress bm-progress--boss" data-boss-hp value="100" max="100" aria-label="BOSS 生命值"></progress>
          </div>
        </div>

        <div class="hud-countdown" data-countdown hidden></div>

        <div class="hud-bottom">
          <div class="hud-keystrip">
            <span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span>
            <span class="hud-keypair"><kbd class="keycap">J</kbd> 主炮</span>
            <span class="hud-keypair"><kbd class="keycap">K</kbd> 近战</span>
            <span class="hud-keypair"><kbd class="keycap">E</kbd> 暗门</span>
            <span class="hud-keypair"><kbd class="keycap">P</kbd> 暂停</span>
            <span class="hud-keypair"><kbd class="keycap">R</kbd> 重开</span>
          </div>
        </div>
      `;
    } else {
      const p1You = online?.seat === 'p1' ? '<span class="you-tag">你</span>' : '';
      const p2You = online?.seat === 'p2' ? '<span class="you-tag you-tag--p2">你</span>' : '';
      const pingSlot = online ? '<span class="ping-badge" data-ping>--ms</span>' : '';

      this.hudRoot.innerHTML = `
        <div class="hud-top">
          <div class="hud-card" data-p1-card>
            <canvas class="hud-emblem" width="44" height="44" data-p1-emblem aria-hidden="true"></canvas>
            <div class="hud-bars">
              <div class="hud-row">
                <span style="display:inline-flex;align-items:center;gap:0.3rem;min-inline-size:0;">
                  <span class="hud-name" data-p1-name>P1</span>
                  ${p1You}
                </span>
                <span data-p1-hp-text>0/0</span>
              </div>
              <progress class="bm-progress bm-progress--hp" data-p1-hp value="100" max="100" aria-label="P1 生命值"></progress>
              <div class="hud-mag-row">
                <progress class="bm-progress bm-progress--ammo" data-p1-regen value="1" max="1" aria-label="P1 弹药充能"></progress>
                <span class="bm-badge" style="min-block-size:20px;padding:0 0.35rem;font-size:0.74rem;" data-p1-ammo>0/0</span>
                <div class="shield-pips" data-p1-shields aria-label="P1 护盾次数"></div>
              </div>
              <div class="buff-strip" data-p1-buffs></div>
            </div>
          </div>

          <div class="hud-center">
            <div style="display:flex;align-items:center;gap:0.4rem;">
              <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-mute aria-label="切换静音" aria-pressed="${this.muted}">
                ${this.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
              </button>
              <div class="pvp-timer" data-timer>90</div>
              <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-pause aria-label="${online ? '联机菜单' : '暂停游戏'}">
                ${UI_ICONS.pause()}
              </button>
            </div>
            ${pingSlot}
            <div class="sudden-death-tag" data-sd-tag hidden>SUDDEN DEATH</div>
          </div>

          <div class="hud-card hud-card--right" data-p2-card>
            <canvas class="hud-emblem" width="44" height="44" data-p2-emblem aria-hidden="true"></canvas>
            <div class="hud-bars">
              <div class="hud-row">
                <span data-p2-hp-text>0/0</span>
                <span style="display:inline-flex;align-items:center;gap:0.3rem;min-inline-size:0;">
                  ${p2You}
                  <span class="hud-name" data-p2-name>P2</span>
                </span>
              </div>
              <progress class="bm-progress bm-progress--p2" data-p2-hp value="100" max="100" aria-label="P2 生命值"></progress>
              <div class="hud-mag-row" style="justify-content:flex-end;">
                <div class="shield-pips" data-p2-shields aria-label="P2 护盾次数"></div>
                <span class="bm-badge" style="min-block-size:20px;padding:0 0.35rem;font-size:0.74rem;" data-p2-ammo>0/0</span>
                <progress class="bm-progress bm-progress--ammo" data-p2-regen value="1" max="1" aria-label="P2 弹药充能"></progress>
              </div>
              <div class="buff-strip" style="justify-content:flex-end;" data-p2-buffs></div>
            </div>
          </div>
        </div>

        <div class="hud-countdown" data-countdown hidden></div>

        <div class="hud-bottom">
          <div class="hud-keystrip">
            ${
              online
                ? `<span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span><span class="hud-keypair"><kbd class="keycap">J</kbd> 主炮</span><span class="hud-keypair"><kbd class="keycap">K</kbd> 近战</span><span class="hud-keypair"><kbd class="keycap">L</kbd> 护盾</span><span class="hud-keypair"><kbd class="keycap">Esc</kbd> 菜单</span>`
                : isLocal2P
                  ? `<span class="hud-keypair">P1 <kbd class="keycap">WASD</kbd><kbd class="keycap">J</kbd><kbd class="keycap">K</kbd><kbd class="keycap">L</kbd></span><span class="hud-keypair">P2 <kbd class="keycap">←↑↓→</kbd><kbd class="keycap">N</kbd><kbd class="keycap">M</kbd><kbd class="keycap">,</kbd></span>`
                  : `<span class="hud-keypair">P1 <kbd class="keycap">WASD</kbd><kbd class="keycap">J</kbd><kbd class="keycap">K</kbd><kbd class="keycap">L</kbd></span><span class="hud-keypair"><kbd class="keycap">P</kbd> 暂停</span><span class="hud-keypair"><kbd class="keycap">R</kbd> 重开</span>`
            }
          </div>
        </div>
      `;
    }

    this.hudRoot.querySelector('[data-hud-mute]')!.addEventListener('click', () => {
      this.callbacks.onToggleMute();
    });
    this.hudRoot.querySelector('[data-hud-pause]')!.addEventListener('click', () => {
      this.callbacks.onTogglePause();
    });
  }

  private drawEmblemThumb(
    selector: string,
    entity: EntitySnapshot | undefined,
    slot: 1 | 2,
  ): void {
    if (!entity) return;
    const em = entity.blueprint.emblem;
    const key = `${em.id}:${em.mode}:${em.shape}:${em.icon}:${em.code}:${em.bgColor}:${em.fgColor}:${em.accentColor}:${em.borderColor}:${hashPixelGrid(em.pixelGrid)}`;
    if (slot === 1 && key === this.lastEmblemKey1) return;
    if (slot === 2 && key === this.lastEmblemKey2) return;
    const canvas = this.hudRoot.querySelector<HTMLCanvasElement>(selector);
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) {
      this.renderer.renderEmblemPreview(ctx, em, canvas.width, canvas.height);
      if (slot === 1) this.lastEmblemKey1 = key;
      else this.lastEmblemKey2 = key;
    }
  }

  update(snapshot: GameSnapshot, isLocal2P: boolean, online?: OnlineHudContext | null): void {
    this.ensureSkeleton(snapshot, isLocal2P, online);

    const p1 = snapshot.entities.find((e) => e.team === 'player');
    if (p1) {
      this.drawEmblemThumb('[data-p1-emblem]', p1, 1);
      const hpPct = p1.maxHp > 0 ? p1.hp / p1.maxHp : 0;
      const hpBar = this.hudRoot.querySelector<HTMLProgressElement>('[data-p1-hp]');
      if (hpBar) {
        hpBar.max = p1.maxHp;
        hpBar.value = Math.max(0, Math.round(p1.hp));
        hpBar.className = `bm-progress ${hpPct <= 0.3 ? 'bm-progress--hp-low' : 'bm-progress--hp'}`;
      }
      const hpText = this.hudRoot.querySelector('[data-p1-hp-text]');
      if (hpText) hpText.textContent = `${Math.ceil(Math.max(0, p1.hp))}/${p1.maxHp}`;
      const p1Name = this.hudRoot.querySelector('[data-p1-name]');
      if (p1Name) p1Name.textContent = p1.name;
      const regen = this.hudRoot.querySelector<HTMLProgressElement>('[data-p1-regen]');
      if (regen) regen.value = p1.ammo >= p1.maxAmmo ? 1 : p1.ammoRegenProgress;
      const ammo = this.hudRoot.querySelector('[data-p1-ammo]');
      if (ammo) {
        ammo.textContent =
          snapshot.mode === 'pve'
            ? `${p1.ammo}/${p1.maxAmmo} +${p1.reserveAmmo}`
            : `${p1.ammo}/${p1.maxAmmo}`;
      }
      const buffs = this.hudRoot.querySelector('[data-p1-buffs]');
      if (buffs) buffs.innerHTML = renderBuffPills(p1);
    }

    const countdownEl = this.hudRoot.querySelector<HTMLElement>('[data-countdown]');
    if (countdownEl) {
      if (snapshot.phase === 'countdown' && snapshot.countdownValue > 0) {
        countdownEl.hidden = false;
        countdownEl.textContent = String(Math.ceil(snapshot.countdownValue));
      } else if (snapshot.phase === 'boss_intro') {
        countdownEl.hidden = false;
        countdownEl.textContent = 'WARNING · BOSS';
      } else {
        countdownEl.hidden = true;
      }
    }

    if (snapshot.mode === 'pve') {
      const scrapEl = this.hudRoot.querySelector('[data-scrap]');
      if (scrapEl) scrapEl.textContent = String(snapshot.stats.scrapEarned);

      const zoneLabel = this.hudRoot.querySelector('[data-zone-label]');
      if (zoneLabel) {
        zoneLabel.textContent = snapshot.isBossZone
          ? 'BOSS'
          : `${snapshot.zoneIndex + 1}/${snapshot.totalZones}`;
      }

      const zonePips = this.hudRoot.querySelector('[data-zone-pips]');
      if (zonePips) {
        const pips: string[] = [];
        for (let i = 0; i < snapshot.totalZones; i++) {
          const done = snapshot.isBossZone || i < snapshot.zoneIndex;
          const now = !snapshot.isBossZone && i === snapshot.zoneIndex;
          pips.push(`<span class="zone-pip${done ? ' zone-pip--done' : ''}${now ? ' zone-pip--now' : ''}"></span>`);
        }
        pips.push(`<span class="zone-pip zone-pip--boss${snapshot.isBossZone ? ' zone-pip--now' : ''}"></span>`);
        zonePips.innerHTML = pips.join('');
      }

      const bossWrap = this.hudRoot.querySelector<HTMLElement>('[data-boss-wrap]');
      if (bossWrap) {
        if (snapshot.boss && snapshot.boss.alive) {
          bossWrap.hidden = false;
          this.hudRoot.querySelector('[data-boss-name]')!.textContent = snapshot.boss.name;
          this.hudRoot.querySelector('[data-boss-phase]')!.textContent =
            `P${snapshot.boss.phase}/${snapshot.boss.totalPhases} · ${snapshot.boss.phaseName}`;
          const bossHp = this.hudRoot.querySelector<HTMLProgressElement>('[data-boss-hp]')!;
          bossHp.max = snapshot.boss.maxHp;
          bossHp.value = Math.max(0, Math.round(snapshot.boss.hp));
        } else {
          bossWrap.hidden = true;
        }
      }

      const doorBadge = this.hudRoot.querySelector<HTMLElement>('[data-door-badge]');
      if (doorBadge) {
        if (snapshot.stats.usedSecretDoor && snapshot.isBossZone) {
          doorBadge.hidden = false;
          doorBadge.textContent = '暗门突破';
        } else if (snapshot.secretDoor && snapshot.secretDoor.active && !snapshot.isBossZone) {
          doorBadge.hidden = false;
          doorBadge.textContent = snapshot.secretDoor.promptVisible
            ? '[E] 进入暗门'
            : snapshot.secretDoor.discovered
              ? '暗门已开'
              : '暗门已现';
        } else {
          doorBadge.hidden = true;
        }
      }
    } else {
      const p2 = snapshot.entities.find((e) => e.team === 'p2');
      const timerEl = this.hudRoot.querySelector<HTMLElement>('[data-timer]');
      const sdEl = this.hudRoot.querySelector<HTMLElement>('[data-sd-tag]');
      if (timerEl) {
        const sec = Math.max(0, Math.ceil(snapshot.timeRemainingMs / 1000));
        timerEl.textContent = String(sec);
        timerEl.className = `pvp-timer${snapshot.suddenDeath || sec <= 10 ? ' pvp-timer--danger' : ''}`;
      }
      if (sdEl) sdEl.hidden = !snapshot.suddenDeath;

      if (online) {
        const pingEl = this.hudRoot.querySelector<HTMLElement>('[data-ping]');
        if (pingEl) {
          if (online.pingMs == null) {
            pingEl.textContent = '--ms';
            pingEl.className = 'ping-badge';
          } else {
            pingEl.textContent = `${online.pingMs}ms`;
            pingEl.className = `ping-badge${
              online.pingMs >= 160 ? ' ping-badge--bad' : online.pingMs >= 80 ? ' ping-badge--warn' : ''
            }`;
          }
        }
      }

      const renderShields = (sel: string, entity: EntitySnapshot | undefined) => {
        const el = this.hudRoot.querySelector(sel);
        if (!el || !entity) return;
        const pips: string[] = [];
        for (let i = 0; i < entity.maxShieldCharges; i++) {
          pips.push(
            `<span class="shield-pip${i < entity.shieldCharges ? ' shield-pip--active' : ''}"></span>`,
          );
        }
        el.innerHTML = pips.join('');
      };
      renderShields('[data-p1-shields]', p1);

      if (p2) {
        this.drawEmblemThumb('[data-p2-emblem]', p2, 2);
        const hpBar = this.hudRoot.querySelector<HTMLProgressElement>('[data-p2-hp]');
        if (hpBar) {
          hpBar.max = p2.maxHp;
          hpBar.value = Math.max(0, Math.round(p2.hp));
          hpBar.className = `bm-progress ${p2.hp / Math.max(1, p2.maxHp) <= 0.3 ? 'bm-progress--hp-low' : 'bm-progress--p2'}`;
        }
        const hpText = this.hudRoot.querySelector('[data-p2-hp-text]');
        if (hpText) hpText.textContent = `${Math.ceil(Math.max(0, p2.hp))}/${p2.maxHp}`;
        const p2Name = this.hudRoot.querySelector('[data-p2-name]');
        if (p2Name) p2Name.textContent = p2.name;
        const regen = this.hudRoot.querySelector<HTMLProgressElement>('[data-p2-regen]');
        if (regen) regen.value = p2.ammo >= p2.maxAmmo ? 1 : p2.ammoRegenProgress;
        const ammo = this.hudRoot.querySelector('[data-p2-ammo]');
        if (ammo) ammo.textContent = `${p2.ammo}/${p2.maxAmmo}`;
        const buffs = this.hudRoot.querySelector('[data-p2-buffs]');
        if (buffs) buffs.innerHTML = renderBuffPills(p2);
        renderShields('[data-p2-shields]', p2);
      }
    }
  }
}
