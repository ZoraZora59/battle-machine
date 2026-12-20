import {
  type CanvasRendererLike,
  type EntitySnapshot,
  type GameSnapshot,
  type MatchEndReason,
  type OnlineSeat,
  type RoomStatePayload,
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
  onChangeVolumes: (bgmVolume: number, sfxVolume: number) => void;
}

export interface BattleResultContext {
  snapshot: GameSnapshot;
  isLocal2P: boolean;
  hasNextStage: boolean;
  newlyUnlockedNames: string[];
  canUpgrade?: boolean;
  online?: OnlineHudContext | null;
  scrapEarnedOverride?: number;
  initialRoom?: RoomStatePayload | null;
}

const END_REASON_LABELS: Record<Exclude<MatchEndReason, null>, string> = {
  hp_zero: 'KO',
  boss_defeated: 'BOSS 击破',
  timeout_hp: '判定胜',
  sudden_death: '骤死决胜',
  disconnect: '对手断线',
  quit: '已退出',
};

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
  if (entity.flags.overchargeTimerMs > 0) pills.push('<span class="buff-pill buff-pill--gold">超载</span>');
  if (entity.flags.rapidFireTimerMs > 0) pills.push('<span class="buff-pill buff-pill--amber">疾射</span>');
  if (entity.flags.burningTimerMs > 0) pills.push('<span class="buff-pill buff-pill--burn">灼烧</span>');
  if (entity.flags.flipped) pills.push('<span class="buff-pill buff-pill--debuff">掀翻</span>');
  if (entity.flags.stunnedTimerMs > 0) pills.push('<span class="buff-pill buff-pill--debuff">眩晕</span>');
  return pills.join('');
}

function buildPauseKeybindsHtml(modeKey: string): string {
  if (modeKey.startsWith('pvp_online')) {
    return `
      <div class="pause-keys">
        <span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span>
        <span class="hud-keypair"><kbd class="keycap">左键</kbd> 主炮</span>
        <span class="hud-keypair"><kbd class="keycap">右键/F</kbd> 副装</span>
        <span class="hud-keypair"><kbd class="keycap">Shift</kbd> 护盾</span>
        <span class="hud-keypair"><kbd class="keycap">J/K/L</kbd> 键盘</span>
      </div>
    `;
  }
  if (modeKey === 'pvp_2p') {
    return `
      <div class="pause-keys">
        <span class="hud-keypair">P1 <kbd class="keycap">WASD</kbd><kbd class="keycap">J</kbd><kbd class="keycap">K</kbd><kbd class="keycap">L</kbd></span>
        <span class="hud-keypair">P2 <kbd class="keycap">←↑↓→</kbd><kbd class="keycap">N</kbd><kbd class="keycap">M</kbd><kbd class="keycap">,</kbd><kbd class="keycap">.</kbd></span>
      </div>
    `;
  }
  if (modeKey.startsWith('pvp')) {
    return `
      <div class="pause-keys">
        <span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span>
        <span class="hud-keypair"><kbd class="keycap">左键</kbd> 主炮</span>
        <span class="hud-keypair"><kbd class="keycap">右键/F</kbd> 副装</span>
        <span class="hud-keypair"><kbd class="keycap">Shift</kbd> 护盾</span>
        <span class="hud-keypair"><kbd class="keycap">J/K/L</kbd> 键盘</span>
        <span class="hud-keypair"><kbd class="keycap">R</kbd> 重开</span>
      </div>
    `;
  }
  return `
    <div class="pause-keys">
      <span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span>
      <span class="hud-keypair"><kbd class="keycap">左键</kbd> 主炮</span>
      <span class="hud-keypair"><kbd class="keycap">右键/F</kbd> 副装</span>
      <span class="hud-keypair"><kbd class="keycap">E</kbd> 暗门</span>
      <span class="hud-keypair"><kbd class="keycap">J/K/L</kbd> 键盘</span>
      <span class="hud-keypair"><kbd class="keycap">R</kbd> 重开</span>
    </div>
  `;
}

export class BattleHudView {
  readonly element: HTMLElement;
  private readonly renderer: CanvasRendererLike;
  private readonly callbacks: BattleHudCallbacks;

  private readonly hudRoot: HTMLElement;
  private readonly pauseDialog: HTMLDialogElement;
  private readonly pauseTitleEl: HTMLElement;
  private readonly pauseNoticeEl: HTMLElement;
  private readonly pauseKeysEl: HTMLElement;
  private readonly pauseActionsEl: HTMLElement;
  private readonly pauseBgmSlider: HTMLInputElement;
  private readonly pauseBgmValEl: HTMLElement;
  private readonly pauseSfxSlider: HTMLInputElement;
  private readonly pauseSfxValEl: HTMLElement;
  private readonly resultDialog: HTMLDialogElement;
  private readonly pauseMuteBtn: HTMLButtonElement;

  private muted: boolean;
  private bgmVolume: number;
  private sfxVolume: number;
  private lastEmblemKey1 = '';
  private lastEmblemKey2 = '';
  private lastModeKey = '';
  private dirtyCache = new Map<string, string>();
  private resultOpenedAtMs = 0;
  private onlineResultSeat: OnlineSeat | null = null;
  private onlineRematchAction: 'rematch' | 'leave' = 'rematch';
  private onlineOpponentLeft = false;
  private bannerTimer: number | null = null;
  private lastZoneBannerKey = '';
  private lastBossPhaseKey = '';
  private lastRoundBannerKey = '';
  private lastSuddenDeath = false;

  // Cached element references for active HUD skeleton
  private elCache: Record<string, HTMLElement | null> = {};

  constructor(
    renderer: CanvasRendererLike,
    muted: boolean,
    volumes: { bgmVolume: number; sfxVolume: number },
    callbacks: BattleHudCallbacks,
  ) {
    this.renderer = renderer;
    this.muted = muted;
    this.bgmVolume = volumes.bgmVolume;
    this.sfxVolume = volumes.sfxVolume;
    this.callbacks = callbacks;

    const bgmPct = Math.round(this.bgmVolume * 100);
    const sfxPct = Math.round(this.sfxVolume * 100);

    const root = document.createElement('div');
    root.className = 'screen-layer battle-hud-layer';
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
          <div class="pause-online-note" data-pause-notice hidden>联机对战实时进行中</div>
          <div class="pause-audio-panel">
            <label class="title-settings-row" for="pause-bgm-slider">
              <span>BGM</span>
              <input id="pause-bgm-slider" class="bm-slider" type="range" min="0" max="100" step="1" value="${bgmPct}" />
              <span class="title-settings-num" data-pause-bgm-val>${bgmPct}%</span>
            </label>
            <label class="title-settings-row" for="pause-sfx-slider">
              <span>SFX</span>
              <input id="pause-sfx-slider" class="bm-slider" type="range" min="0" max="100" step="1" value="${sfxPct}" />
              <span class="title-settings-num" data-pause-sfx-val>${sfxPct}%</span>
            </label>
          </div>
          <div data-pause-keys></div>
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
    this.pauseNoticeEl = root.querySelector('[data-pause-notice]')!;
    this.pauseKeysEl = root.querySelector('[data-pause-keys]')!;
    this.pauseActionsEl = root.querySelector('[data-pause-actions]')!;
    this.pauseBgmSlider = root.querySelector('#pause-bgm-slider')!;
    this.pauseBgmValEl = root.querySelector('[data-pause-bgm-val]')!;
    this.pauseSfxSlider = root.querySelector('#pause-sfx-slider')!;
    this.pauseSfxValEl = root.querySelector('[data-pause-sfx-val]')!;
    this.resultDialog = root.querySelector('#result-dialog')!;
    this.pauseMuteBtn = root.querySelector('[data-pause-mute]')!;

    this.renderPauseActions(false);
    this.pauseMuteBtn.addEventListener('click', () => this.callbacks.onToggleMute());

    const emitVolumes = () => {
      const bgm = Math.max(0, Math.min(100, Number(this.pauseBgmSlider.value) || 0)) / 100;
      const sfx = Math.max(0, Math.min(100, Number(this.pauseSfxSlider.value) || 0)) / 100;
      this.bgmVolume = bgm;
      this.sfxVolume = sfx;
      this.pauseBgmValEl.textContent = `${Math.round(bgm * 100)}%`;
      this.pauseSfxValEl.textContent = `${Math.round(sfx * 100)}%`;
      this.callbacks.onChangeVolumes(bgm, sfx);
    };
    this.pauseBgmSlider.addEventListener('input', emitVolumes);
    this.pauseSfxSlider.addEventListener('input', emitVolumes);

    // 350ms mis-tap guard for Space / Enter right after battle ends
    this.resultDialog.addEventListener(
      'keydown',
      (e) => {
        if (performance.now() - this.resultOpenedAtMs < 350) {
          if (e.code === 'Space' || e.code === 'Enter' || e.code === 'NumpadEnter') {
            e.preventDefault();
            e.stopPropagation();
          }
        }
      },
      true,
    );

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

  fitToCanvas(canvasRect: { left: number; top: number; width: number; height: number }): void {
    this.hudRoot.style.inset = 'auto';
    this.hudRoot.style.left = `${Math.round(canvasRect.left)}px`;
    this.hudRoot.style.top = `${Math.round(canvasRect.top)}px`;
    this.hudRoot.style.width = `${Math.round(canvasRect.width)}px`;
    this.hudRoot.style.height = `${Math.round(canvasRect.height)}px`;
  }

  reset(): void {
    this.lastModeKey = '';
    this.lastEmblemKey1 = '';
    this.lastEmblemKey2 = '';
    this.dirtyCache.clear();
    this.elCache = {};
    this.hudRoot.innerHTML = '';
    this.onlineResultSeat = null;
    this.lastZoneBannerKey = '';
    this.lastBossPhaseKey = '';
    this.lastRoundBannerKey = '';
    this.lastSuddenDeath = false;
    if (this.bannerTimer !== null) {
      window.clearTimeout(this.bannerTimer);
      this.bannerTimer = null;
    }
  }

  private renderPauseActions(isOnline: boolean): void {
    this.pauseTitleEl.textContent = isOnline ? '联机菜单' : '已暂停';
    this.pauseNoticeEl.hidden = !isOnline;
    this.pauseKeysEl.innerHTML = buildPauseKeybindsHtml(this.lastModeKey || (isOnline ? 'pvp_online' : 'pve'));

    if (isOnline) {
      this.pauseActionsEl.innerHTML = `
        <button type="submit" value="resume" class="bm-btn bm-btn--amber">
          ${UI_ICONS.play()}<span>继续</span>
        </button>
        <button type="submit" value="leave" class="bm-btn bm-btn--crimson">
          ${UI_ICONS.home()}<span>离开房间</span>
        </button>
      `;
      return;
    }

    this.pauseActionsEl.innerHTML = `
      <button type="submit" value="resume" class="bm-btn bm-btn--amber">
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
    const hudMute = this.elCache.muteBtn as HTMLButtonElement | null;
    if (hudMute) {
      hudMute.setAttribute('aria-pressed', String(muted));
      hudMute.innerHTML = muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn();
    }
  }

  setVolumes(bgmVolume: number, sfxVolume: number): void {
    this.bgmVolume = bgmVolume;
    this.sfxVolume = sfxVolume;
    const bgmPct = Math.round(bgmVolume * 100);
    const sfxPct = Math.round(sfxVolume * 100);
    this.pauseBgmSlider.value = String(bgmPct);
    this.pauseBgmValEl.textContent = `${bgmPct}%`;
    this.pauseSfxSlider.value = String(sfxPct);
    this.pauseSfxValEl.textContent = `${sfxPct}%`;
  }

  openPause(isOnline = false): void {
    this.renderPauseActions(isOnline);
    this.pauseMuteBtn.setAttribute('aria-pressed', String(this.muted));
    openModalDialog(this.pauseDialog);
  }

  closePause(): void {
    void closeModalDialog(this.pauseDialog, { suppressReturn: true });
  }

  closeResult(): void {
    this.onlineResultSeat = null;
    void closeModalDialog(this.resultDialog, { suppressReturn: true });
  }

  updateOnlineRematchState(room: RoomStatePayload | null, seat: OnlineSeat | null): void {
    if (!this.resultDialog.open) return;
    const rematchBtn = this.resultDialog.querySelector<HTMLButtonElement>('[data-result-rematch]');
    if (!rematchBtn) return;

    const mySeat = seat ?? this.onlineResultSeat ?? 'p1';
    const oppSeat: OnlineSeat = mySeat === 'p1' ? 'p2' : 'p1';
    const oppInfo = room?.players[oppSeat];
    const roomAliveOpponentLeft = Boolean(room && (room.opponentLeft || !oppInfo || !oppInfo.connected));

    if (!room) {
      this.onlineOpponentLeft = false;
      this.onlineRematchAction = 'leave';
      rematchBtn.disabled = false;
      rematchBtn.className = 'bm-btn bm-btn--amber';
      rematchBtn.innerHTML = `${UI_ICONS.home()}<span>返回大厅</span>`;
      return;
    }

    if (roomAliveOpponentLeft) {
      // Keep the room alive and preserve room code via rematch -> lobby (server handles opponentLeft).
      this.onlineOpponentLeft = true;
      this.onlineRematchAction = 'rematch';
      rematchBtn.disabled = false;
      rematchBtn.className = 'bm-btn bm-btn--amber';
      rematchBtn.innerHTML = `${UI_ICONS.home()}<span>返回大厅</span>`;
      return;
    }

    this.onlineOpponentLeft = false;

    const readySeats = room.rematchReadySeats ?? [];
    const selfAgreed = readySeats.includes(mySeat);
    const oppAgreed = readySeats.includes(oppSeat);

    this.onlineRematchAction = 'rematch';
    if (selfAgreed && !oppAgreed) {
      rematchBtn.disabled = true;
      rematchBtn.className = 'bm-btn bm-btn--olive';
      rematchBtn.innerHTML = `${UI_ICONS.clock()}<span>等待对手 (1/2)</span>`;
    } else if (oppAgreed && !selfAgreed) {
      rematchBtn.disabled = false;
      rematchBtn.className = 'bm-btn bm-btn--cyan';
      rematchBtn.innerHTML = `${UI_ICONS.restart()}<span>同意再来一局 (1/2)</span>`;
    } else {
      rematchBtn.disabled = false;
      rematchBtn.className = 'bm-btn bm-btn--amber';
      rematchBtn.innerHTML = `${UI_ICONS.restart()}<span>再来一局</span>`;
    }
  }

  openResult(ctx: BattleResultContext): void {
    const {
      snapshot,
      isLocal2P,
      hasNextStage,
      newlyUnlockedNames,
      canUpgrade,
      online,
      scrapEarnedOverride,
      initialRoom,
    } = ctx;
    const isPve = snapshot.mode === 'pve';
    const scrapDisplay = scrapEarnedOverride ?? snapshot.stats.scrapEarned;
    this.onlineResultSeat = online?.seat ?? null;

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

    const badges: string[] = [];
    if (snapshot.endReason && END_REASON_LABELS[snapshot.endReason]) {
      badges.push(
        `<span class="bm-badge ${snapshot.endReason === 'disconnect' ? 'bm-badge--cyan' : 'bm-badge--amber'}">${END_REASON_LABELS[snapshot.endReason]}</span>`,
      );
    }
    if (s.isNewBestTime) badges.push('<span class="bm-badge bm-badge--gold">NEW BEST</span>');
    if (s.usedSecretDoor) badges.push('<span class="bm-badge bm-badge--amber">暗门突袭</span>');
    if (s.bossDefeated) badges.push('<span class="bm-badge bm-badge--crimson">BOSS 击破</span>');
    if (typeof s.perfectParries === 'number' && s.perfectParries > 0) {
      badges.push(`<span class="bm-badge bm-badge--cyan">弹反×${s.perfectParries}</span>`);
    }

    const gradeHtml = s.grade
      ? `<span class="grade-stamp grade-stamp--${s.grade}" aria-label="评级 ${s.grade}">${s.grade}</span>`
      : '';

    const unlockStripHtml =
      newlyUnlockedNames.length > 0
        ? `<div class="unlock-strip">${newlyUnlockedNames
            .map((name) => `<span class="bm-badge bm-badge--olive">${UI_ICONS.unlock()} ${escapeHtml(name)}</span>`)
            .join('')}</div>`
        : '';

    let statsBlockHtml = '';
    if (isLocal2P) {
      const p1Dmg = Math.round(s.damageDealt ?? p1Ent?.damageDealt ?? 0);
      const p2Dmg = Math.round(s.p2DamageDealt ?? p2Ent?.damageDealt ?? 0);
      const p1Sh = s.shieldsUsed;
      const p2Sh = s.p2ShieldsUsed ?? Math.max(0, (p2Ent?.maxShieldCharges ?? 3) - (p2Ent?.shieldCharges ?? 0));
      const p1Flip = s.flippedOpponents;
      const p2Flip = s.p2FlippedOpponents ?? 0;
      const p1Hp = Math.ceil(Math.max(0, p1Ent?.hp ?? 0));
      const p2Hp = Math.ceil(Math.max(0, p2Ent?.hp ?? 0));
      statsBlockHtml = `
        <div class="result-compare">
          <div class="result-compare__col ${snapshot.winner === 'player' ? 'result-compare__col--win' : ''}">
            <div class="result-compare__head"><span class="bm-badge bm-badge--amber">P1</span><span>${escapeHtml(p1Ent?.name ?? 'P1')}</span></div>
            <div class="result-compare__row"><span>伤害</span><span>${p1Dmg}</span></div>
            <div class="result-compare__row"><span>护盾</span><span>${p1Sh}</span></div>
            <div class="result-compare__row"><span>掀翻</span><span>${p1Flip}</span></div>
            <div class="result-compare__row"><span>剩血</span><span>${p1Hp}</span></div>
          </div>
          <div class="result-compare__col ${snapshot.winner === 'p2' ? 'result-compare__col--win' : ''}">
            <div class="result-compare__head"><span class="bm-badge bm-badge--cyan">P2</span><span>${escapeHtml(p2Ent?.name ?? 'P2')}</span></div>
            <div class="result-compare__row"><span>伤害</span><span>${p2Dmg}</span></div>
            <div class="result-compare__row"><span>护盾</span><span>${p2Sh}</span></div>
            <div class="result-compare__row"><span>掀翻</span><span>${p2Flip}</span></div>
            <div class="result-compare__row"><span>剩血</span><span>${p2Hp}</span></div>
          </div>
        </div>
      `;
    } else {
      const statItems = isPve
        ? [
            { label: '耗时', val: `${Math.round(s.durationSec)}s` },
            { label: '造成伤害', val: `${Math.round(s.damageDealt)}` },
            { label: '击毁敌机', val: `${s.enemiesDestroyed}` },
            { label: '连击', val: `${s.maxCombo}` },
            { label: '得分', val: `${Math.round(s.score ?? 0)}` },
            { label: '废料奖励', val: `+${scrapDisplay}` },
          ]
        : online
          ? [
              { label: '耗时', val: `${Math.round(s.durationSec)}s` },
              { label: '我方伤害', val: `${Math.round(myEnt?.damageDealt ?? 0)}` },
              { label: '对手伤害', val: `${Math.round(foeEnt?.damageDealt ?? 0)}` },
              { label: '剩护盾', val: `${myEnt?.shieldCharges ?? 0}/3` },
              { label: '剩血量', val: `${Math.ceil(Math.max(0, myEnt?.hp ?? 0))}` },
              { label: '废料奖励', val: scrapDisplay > 0 ? `+${scrapDisplay}` : '--' },
            ]
          : [
              { label: '耗时', val: `${Math.round(s.durationSec)}s` },
              { label: '造成伤害', val: `${Math.round(s.damageDealt)}` },
              { label: '承受伤害', val: `${Math.round(s.damageTaken)}` },
              { label: '护盾使用', val: `${s.shieldsUsed}` },
              { label: '掀翻对手', val: `${s.flippedOpponents}` },
              { label: '废料奖励', val: `+${scrapDisplay}` },
            ];
      statsBlockHtml = `
        <div class="result-stats">
          ${statItems
            .map(
              (item) =>
                `<div class="result-stat"><span class="result-stat__label">${item.label}</span><span class="result-stat__val">${item.val}</span></div>`,
            )
            .join('')}
        </div>
      `;
    }

    const actionsHtml = online
      ? `
        <button type="button" class="bm-btn bm-btn--amber" data-result-rematch>
          ${UI_ICONS.restart()}<span>再来一局</span>
        </button>
        <button type="submit" value="menu" class="bm-btn">
          ${UI_ICONS.home()}<span>主菜单</span>
        </button>
      `
      : `
        <button type="submit" value="restart" class="bm-btn bm-btn--orange">
          ${UI_ICONS.restart()}<span>再来一局</span>
        </button>
        ${
          isPve && snapshot.winner === 'player' && hasNextStage
            ? `<button type="submit" value="next" class="bm-btn bm-btn--amber">${UI_ICONS.play()}<span>下一关</span></button>
               <button type="submit" value="garage" class="bm-btn${canUpgrade ? ' bm-btn--amber' : ''}">${UI_ICONS.wrench()}<span>${canUpgrade ? '去强化' : '车库'}</span></button>
               <button type="submit" value="menu" class="bm-btn">${UI_ICONS.home()}<span>主菜单</span></button>`
            : `<button type="submit" value="garage" class="bm-btn bm-btn--amber">${UI_ICONS.wrench()}<span>${isPve && canUpgrade ? '去强化' : '车库'}</span></button>
               <button type="submit" value="menu" class="bm-btn" style="grid-column:1 / -1;">${UI_ICONS.home()}<span>主菜单</span></button>`
        }
      `;

    const body = this.resultDialog.querySelector('[data-result-body]')!;
    body.innerHTML = `
      <div class="dialog-header">
        <div style="display:flex;align-items:center;gap:0.65rem;min-inline-size:0;">
          ${gradeHtml}
          <h1 id="result-title" class="${titleCls}" tabindex="-1">${title}</h1>
        </div>
        <span class="bm-badge">${escapeHtml(snapshot.stageName)}</span>
      </div>

      ${badges.length > 0 ? `<div style="display:flex;flex-wrap:wrap;gap:0.4rem;">${badges.join('')}</div>` : ''}
      ${unlockStripHtml}
      ${statsBlockHtml}

      <form method="dialog" class="dialog-actions">
        ${actionsHtml}
      </form>
    `;

    this.resultOpenedAtMs = performance.now();
    this.onlineRematchAction = 'rematch';
    this.onlineOpponentLeft = false;
    const rematchBtn = body.querySelector<HTMLButtonElement>('[data-result-rematch]');
    if (rematchBtn) {
      rematchBtn.addEventListener('click', () => {
        if (performance.now() - this.resultOpenedAtMs < 350) return;
        if (this.onlineRematchAction === 'leave') {
          this.callbacks.onLeaveRoom?.();
        } else {
          rematchBtn.disabled = true;
          rematchBtn.className = 'bm-btn bm-btn--olive';
          rematchBtn.innerHTML = this.onlineOpponentLeft
            ? `${UI_ICONS.clock()}<span>返回大厅...</span>`
            : `${UI_ICONS.clock()}<span>等待对手 (1/2)</span>`;
          this.callbacks.onRematch?.();
        }
      });
    }
    openModalDialog(this.resultDialog);
    if (online && initialRoom !== undefined) {
      this.updateOnlineRematchState(initialRoom, online.seat);
    }
    const titleEl = this.resultDialog.querySelector<HTMLElement>('#result-title');
    titleEl?.focus({ preventScroll: true });
  }

  private setDirtyText(key: string, el: HTMLElement | null, text: string): void {
    if (!el || this.dirtyCache.get(key) === text) return;
    this.dirtyCache.set(key, text);
    el.textContent = text;
  }

  private setDirtyHtml(key: string, el: HTMLElement | null, html: string): void {
    if (!el || this.dirtyCache.get(key) === html) return;
    this.dirtyCache.set(key, html);
    el.innerHTML = html;
  }

  private setDirtyClass(key: string, el: HTMLElement | null, cls: string): void {
    if (!el || this.dirtyCache.get(key) === cls) return;
    this.dirtyCache.set(key, cls);
    el.className = cls;
  }

  private setDirtyWidth(key: string, el: HTMLElement | null, pct: number): void {
    const val = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
    if (!el || this.dirtyCache.get(key) === val) return;
    this.dirtyCache.set(key, val);
    el.style.inlineSize = val;
  }

  private showBanner(text: string, variant: 'amber' | 'crimson' | 'cyan' = 'amber'): void {
    const el = this.elCache.banner;
    if (!el) return;
    el.textContent = text;
    el.className = `hud-banner hud-banner--${variant}`;
    el.hidden = false;
    el.classList.remove('hud-banner--show');
    void el.offsetWidth;
    el.classList.add('hud-banner--show');
    if (this.bannerTimer !== null) window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => {
      this.bannerTimer = null;
      el.hidden = true;
    }, 1150);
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
    this.dirtyCache.clear();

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
                <div class="bm-hp-bar" data-p1-hp-wrap>
                  <span class="bm-hp-trail" data-p1-hp-trail></span>
                  <span class="bm-hp-fill" data-p1-hp-fill></span>
                </div>
                <div class="hud-mag-row">
                  <progress class="bm-progress bm-progress--ammo" data-p1-regen value="1" max="1" aria-label="主炮装填"></progress>
                  <span class="bm-badge hud-ammo-badge" data-p1-ammo>0/0</span>
                </div>
                <div class="hud-cd-row">
                  <span class="hud-cd-label">近战</span>
                  <div class="hud-cd-track"><span class="hud-cd-fill hud-cd-fill--amber" data-p1-melee-cd></span></div>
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
            <div class="bm-hp-bar bm-hp-bar--boss">
              <span class="bm-hp-trail" data-boss-hp-trail></span>
              <span class="bm-hp-fill bm-hp-fill--boss" data-boss-hp-fill></span>
            </div>
          </div>
        </div>

        <div class="hud-banner" data-banner hidden></div>
        <div class="hud-countdown" data-countdown hidden></div>

        <div class="hud-bottom">
          <div class="hud-keystrip">
            <span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span>
            <span class="hud-keypair"><kbd class="keycap">左键</kbd> 主炮</span>
            <span class="hud-keypair"><kbd class="keycap">右键/F</kbd> 副装</span>
            <span class="hud-keypair"><kbd class="keycap">E</kbd> 暗门</span>
            <span class="hud-keypair"><kbd class="keycap">Esc</kbd> 暂停</span>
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
              <div class="bm-hp-bar" data-p1-hp-wrap>
                <span class="bm-hp-trail" data-p1-hp-trail></span>
                <span class="bm-hp-fill" data-p1-hp-fill></span>
              </div>
              <div class="hud-mag-row">
                <progress class="bm-progress bm-progress--ammo" data-p1-regen value="1" max="1" aria-label="P1 弹药充能"></progress>
                <span class="bm-badge hud-ammo-badge" data-p1-ammo>0/0</span>
                <div class="shield-pips" data-p1-shields aria-label="P1 护盾次数"></div>
              </div>
              <div class="hud-cd-row">
                <span class="hud-cd-label">技</span>
                <div class="hud-cd-track"><span class="hud-cd-fill hud-cd-fill--amber" data-p1-melee-cd></span></div>
                <span class="hud-cd-label">盾</span>
                <div class="hud-cd-track"><span class="hud-cd-fill hud-cd-fill--cyan" data-p1-shield-cd></span></div>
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
            <div class="round-score-row" data-round-row hidden></div>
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
              <div class="bm-hp-bar bm-hp-bar--p2" data-p2-hp-wrap>
                <span class="bm-hp-trail" data-p2-hp-trail></span>
                <span class="bm-hp-fill bm-hp-fill--p2" data-p2-hp-fill></span>
              </div>
              <div class="hud-mag-row" style="justify-content:flex-end;">
                <div class="shield-pips" data-p2-shields aria-label="P2 护盾次数"></div>
                <span class="bm-badge hud-ammo-badge" data-p2-ammo>0/0</span>
                <progress class="bm-progress bm-progress--ammo" data-p2-regen value="1" max="1" aria-label="P2 弹药充能"></progress>
              </div>
              <div class="hud-cd-row">
                <span class="hud-cd-label">盾</span>
                <div class="hud-cd-track"><span class="hud-cd-fill hud-cd-fill--cyan" data-p2-shield-cd></span></div>
                <span class="hud-cd-label">技</span>
                <div class="hud-cd-track"><span class="hud-cd-fill hud-cd-fill--amber" data-p2-melee-cd></span></div>
              </div>
              <div class="buff-strip" style="justify-content:flex-end;" data-p2-buffs></div>
            </div>
          </div>
        </div>

        <div class="hud-banner" data-banner hidden></div>
        <div class="hud-countdown" data-countdown hidden></div>

        <div class="hud-bottom">
          <div class="hud-keystrip">
            ${
              online
                ? `<span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span><span class="hud-keypair"><kbd class="keycap">左键</kbd> 主炮</span><span class="hud-keypair"><kbd class="keycap">右键/F</kbd> 副装</span><span class="hud-keypair"><kbd class="keycap">Shift</kbd> 护盾</span><span class="hud-keypair"><kbd class="keycap">Esc</kbd> 菜单</span>`
                : isLocal2P
                  ? `<span class="hud-keypair">P1 <kbd class="keycap">WASD</kbd><kbd class="keycap">J</kbd><kbd class="keycap">K</kbd><kbd class="keycap">L</kbd></span><span class="hud-keypair">P2 <kbd class="keycap">←↑↓→</kbd><kbd class="keycap">N</kbd><kbd class="keycap">M</kbd><kbd class="keycap">,</kbd><kbd class="keycap">.</kbd></span>`
                  : `<span class="hud-keypair"><kbd class="keycap">WASD</kbd> 移动</span><span class="hud-keypair"><kbd class="keycap">左键</kbd> 主炮</span><span class="hud-keypair"><kbd class="keycap">右键/F</kbd> 副装</span><span class="hud-keypair"><kbd class="keycap">Shift</kbd> 护盾</span><span class="hud-keypair"><kbd class="keycap">Esc</kbd> 暂停</span>`
            }
          </div>
        </div>
      `;
    }

    const q = (sel: string) => this.hudRoot.querySelector<HTMLElement>(sel);
    this.elCache = {
      muteBtn: q('[data-hud-mute]'),
      pauseBtn: q('[data-hud-pause]'),
      banner: q('[data-banner]'),
      countdown: q('[data-countdown]'),
      p1Name: q('[data-p1-name]'),
      p1HpWrap: q('[data-p1-hp-wrap]'),
      p1HpFill: q('[data-p1-hp-fill]'),
      p1HpTrail: q('[data-p1-hp-trail]'),
      p1HpText: q('[data-p1-hp-text]'),
      p1Regen: q('[data-p1-regen]'),
      p1Ammo: q('[data-p1-ammo]'),
      p1MeleeCd: q('[data-p1-melee-cd]'),
      p1ShieldCd: q('[data-p1-shield-cd]'),
      p1Buffs: q('[data-p1-buffs]'),
      p1Shields: q('[data-p1-shields]'),
      p2Name: q('[data-p2-name]'),
      p2HpWrap: q('[data-p2-hp-wrap]'),
      p2HpFill: q('[data-p2-hp-fill]'),
      p2HpTrail: q('[data-p2-hp-trail]'),
      p2HpText: q('[data-p2-hp-text]'),
      p2Regen: q('[data-p2-regen]'),
      p2Ammo: q('[data-p2-ammo]'),
      p2MeleeCd: q('[data-p2-melee-cd]'),
      p2ShieldCd: q('[data-p2-shield-cd]'),
      p2Buffs: q('[data-p2-buffs]'),
      p2Shields: q('[data-p2-shields]'),
      scrap: q('[data-scrap]'),
      zoneLabel: q('[data-zone-label]'),
      zonePips: q('[data-zone-pips]'),
      bossWrap: q('[data-boss-wrap]'),
      bossName: q('[data-boss-name]'),
      bossPhase: q('[data-boss-phase]'),
      bossHpFill: q('[data-boss-hp-fill]'),
      bossHpTrail: q('[data-boss-hp-trail]'),
      doorBadge: q('[data-door-badge]'),
      timer: q('[data-timer]'),
      sdTag: q('[data-sd-tag]'),
      roundRow: q('[data-round-row]'),
      ping: q('[data-ping]'),
    };

    this.elCache.muteBtn?.addEventListener('click', () => {
      this.callbacks.onToggleMute();
    });
    this.elCache.pauseBtn?.addEventListener('click', () => {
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

  private updateFighterBar(
    prefix: 'p1' | 'p2',
    entity: EntitySnapshot,
    isPve: boolean,
  ): void {
    const hpPct = entity.maxHp > 0 ? Math.max(0, Math.min(100, (entity.hp / entity.maxHp) * 100)) : 0;
    const isLowHp = hpPct <= 30;
    const isLowAmmo = entity.ammo <= Math.max(1, Math.floor(entity.maxAmmo * 0.25));

    const wrapCls = `bm-hp-bar${prefix === 'p2' ? ' bm-hp-bar--p2' : ''}${isLowHp ? ' bm-hp-bar--low' : ''}`;
    this.setDirtyClass(`${prefix}_hp_wrap`, this.elCache[`${prefix}HpWrap`], wrapCls);
    this.setDirtyWidth(`${prefix}_hp_fill`, this.elCache[`${prefix}HpFill`], hpPct);
    this.setDirtyWidth(`${prefix}_hp_trail`, this.elCache[`${prefix}HpTrail`], hpPct);
    this.setDirtyText(
      `${prefix}_hp_text`,
      this.elCache[`${prefix}HpText`],
      `${Math.ceil(Math.max(0, entity.hp))}/${entity.maxHp}`,
    );
    this.setDirtyText(`${prefix}_name`, this.elCache[`${prefix}Name`], entity.name);

    const regen = this.elCache[`${prefix}Regen`] as HTMLProgressElement | null;
    if (regen) {
      const nextVal = entity.ammo >= entity.maxAmmo ? 1 : entity.ammoRegenProgress;
      const valStr = nextVal.toFixed(2);
      if (this.dirtyCache.get(`${prefix}_regen`) !== valStr) {
        this.dirtyCache.set(`${prefix}_regen`, valStr);
        regen.value = nextVal;
      }
    }

    const ammoText = isPve
      ? `${entity.ammo}/${entity.maxAmmo} +${entity.reserveAmmo}`
      : `${entity.ammo}/${entity.maxAmmo}`;
    this.setDirtyText(`${prefix}_ammo`, this.elCache[`${prefix}Ammo`], ammoText);
    this.setDirtyClass(
      `${prefix}_ammo_cls`,
      this.elCache[`${prefix}Ammo`],
      `bm-badge hud-ammo-badge${isLowAmmo ? ' hud-ammo-low' : ''}`,
    );

    this.setDirtyWidth(
      `${prefix}_melee_cd`,
      this.elCache[`${prefix}MeleeCd`],
      Math.max(0, Math.min(1, entity.meleeCooldownProgress)) * 100,
    );
    this.setDirtyWidth(
      `${prefix}_shield_cd`,
      this.elCache[`${prefix}ShieldCd`],
      entity.shieldCharges > 0 ? Math.max(0, Math.min(1, entity.shieldCooldownProgress)) * 100 : 0,
    );

    this.setDirtyHtml(`${prefix}_buffs`, this.elCache[`${prefix}Buffs`], renderBuffPills(entity));

    if (!isPve) {
      const pips: string[] = [];
      for (let i = 0; i < entity.maxShieldCharges; i++) {
        pips.push(
          `<span class="shield-pip${i < entity.shieldCharges ? ' shield-pip--active' : ''}"></span>`,
        );
      }
      this.setDirtyHtml(`${prefix}_shields`, this.elCache[`${prefix}Shields`], pips.join(''));
    }
  }

  update(snapshot: GameSnapshot, isLocal2P: boolean, online?: OnlineHudContext | null): void {
    // Skip expensive HUD work while paused or viewing result modal
    if (this.pauseDialog.open || this.resultDialog.open || snapshot.phase === 'paused') {
      return;
    }

    this.ensureSkeleton(snapshot, isLocal2P, online);

    const isPve = snapshot.mode === 'pve';
    const p1 = snapshot.entities.find((e) => e.team === 'player');
    if (p1) {
      this.drawEmblemThumb('[data-p1-emblem]', p1, 1);
      this.updateFighterBar('p1', p1, isPve);
    }

    // Countdown overlay (suppress giant duplicate text during boss_intro; canvas draws it)
    const countdownEl = this.elCache.countdown;
    if (countdownEl) {
      if (snapshot.phase === 'countdown' && snapshot.countdownValue > 0) {
        if (countdownEl.hidden) countdownEl.hidden = false;
        this.setDirtyText('countdown', countdownEl, String(Math.ceil(snapshot.countdownValue)));
      } else if (!countdownEl.hidden) {
        countdownEl.hidden = true;
      }
    }

    // Sudden death transition banner
    if (snapshot.suddenDeath && !this.lastSuddenDeath) {
      this.showBanner('SUDDEN DEATH!', 'crimson');
    }
    this.lastSuddenDeath = snapshot.suddenDeath;

    if (isPve) {
      // Zone name announcement banner
      const zoneKey = `${snapshot.stageId ?? ''}:${snapshot.zoneIndex}:${snapshot.isBossZone ? 1 : 0}`;
      if (zoneKey !== this.lastZoneBannerKey) {
        this.lastZoneBannerKey = zoneKey;
        if (snapshot.isBossZone && snapshot.boss) {
          // Avoid overlapping canvas WARNING banner and boss HP bar during boss_intro.
          if (this.elCache.banner) {
            this.elCache.banner.hidden = true;
          }
          if (snapshot.phase !== 'boss_intro') {
            this.showBanner(`BOSS · ${snapshot.boss.name}`, 'crimson');
          }
        } else if (snapshot.zoneName) {
          this.showBanner(`ZONE ${snapshot.zoneIndex + 1} · ${snapshot.zoneName}`, 'amber');
        }
      }
      if (snapshot.phase === 'boss_intro' && this.elCache.banner && !this.elCache.banner.hidden) {
        this.elCache.banner.hidden = true;
      }

      this.setDirtyText('scrap', this.elCache.scrap, String(snapshot.stats.scrapEarned));
      this.setDirtyText(
        'zoneLabel',
        this.elCache.zoneLabel,
        snapshot.isBossZone ? 'BOSS' : `${snapshot.zoneIndex + 1}/${snapshot.totalZones}`,
      );

      const zonePips = this.elCache.zonePips;
      if (zonePips) {
        const pips: string[] = [];
        for (let i = 0; i < snapshot.totalZones; i++) {
          const done = snapshot.isBossZone || i < snapshot.zoneIndex;
          const now = !snapshot.isBossZone && i === snapshot.zoneIndex;
          pips.push(`<span class="zone-pip${done ? ' zone-pip--done' : ''}${now ? ' zone-pip--now' : ''}"></span>`);
        }
        pips.push(`<span class="zone-pip zone-pip--boss${snapshot.isBossZone ? ' zone-pip--now' : ''}"></span>`);
        this.setDirtyHtml('zonePips', zonePips, pips.join(''));
      }

      const bossWrap = this.elCache.bossWrap;
      if (bossWrap) {
        if (snapshot.boss && snapshot.boss.alive) {
          if (bossWrap.hidden) bossWrap.hidden = false;
          this.setDirtyText('bossName', this.elCache.bossName, snapshot.boss.name);
          const phaseText = `P${snapshot.boss.phase}/${snapshot.boss.totalPhases} · ${snapshot.boss.phaseName}`;
          this.setDirtyText('bossPhase', this.elCache.bossPhase, phaseText);
          const pct = snapshot.boss.maxHp > 0 ? (snapshot.boss.hp / snapshot.boss.maxHp) * 100 : 0;
          this.setDirtyWidth('bossFill', this.elCache.bossHpFill, pct);
          this.setDirtyWidth('bossTrail', this.elCache.bossHpTrail, pct);

          const phaseKey = `${snapshot.boss.id}:${snapshot.boss.phase}`;
          if (this.lastBossPhaseKey && phaseKey !== this.lastBossPhaseKey) {
            this.showBanner(`PHASE ${snapshot.boss.phase} · ${snapshot.boss.phaseName}`, 'crimson');
          }
          this.lastBossPhaseKey = phaseKey;
        } else if (!bossWrap.hidden) {
          bossWrap.hidden = true;
        }
      }

      const doorBadge = this.elCache.doorBadge;
      if (doorBadge) {
        let doorText = '';
        if (snapshot.stats.usedSecretDoor && snapshot.isBossZone) {
          doorText = '暗门突破';
        } else if (snapshot.secretDoor && snapshot.secretDoor.active && !snapshot.isBossZone) {
          doorText = snapshot.secretDoor.promptVisible
            ? '[E] 进入暗门'
            : snapshot.secretDoor.discovered
              ? '暗门已开'
              : '暗门已现';
        }
        doorBadge.hidden = !doorText;
        if (doorText) this.setDirtyText('doorBadge', doorBadge, doorText);
      }
      return;
    }

    // PVP HUD
    const p2 = snapshot.entities.find((e) => e.team === 'p2');
    const timerEl = this.elCache.timer;
    if (timerEl) {
      const sec = Math.max(0, Math.ceil(snapshot.timeRemainingMs / 1000));
      this.setDirtyText('timer', timerEl, String(sec));
      this.setDirtyClass(
        'timerCls',
        timerEl,
        `pvp-timer${snapshot.suddenDeath || sec <= 10 ? ' pvp-timer--danger' : ''}`,
      );
    }

    const sdEl = this.elCache.sdTag;
    if (sdEl && sdEl.hidden === snapshot.suddenDeath) {
      sdEl.hidden = !snapshot.suddenDeath;
    }

    // BO3 round indicators
    const roundRow = this.elCache.roundRow;
    if (roundRow) {
      if (snapshot.bestOf === 3) {
        if (roundRow.hidden) roundRow.hidden = false;
        const p1Won = snapshot.p1RoundsWon ?? 0;
        const p2Won = snapshot.p2RoundsWon ?? 0;
        const rNum = snapshot.roundNumber ?? 1;
        const roundHtml = `
          <span class="round-dot${p1Won >= 1 ? ' round-dot--p1' : ''}"></span>
          <span class="round-dot${p1Won >= 2 ? ' round-dot--p1' : ''}"></span>
          <span class="round-tag">R${rNum}</span>
          <span class="round-dot${p2Won >= 1 ? ' round-dot--p2' : ''}"></span>
          <span class="round-dot${p2Won >= 2 ? ' round-dot--p2' : ''}"></span>
        `;
        this.setDirtyHtml('roundRow', roundRow, roundHtml);

        const rKey = `${rNum}:${p1Won}:${p2Won}`;
        if (this.lastRoundBannerKey && rKey !== this.lastRoundBannerKey) {
          this.showBanner(`ROUND ${rNum}`, 'cyan');
        }
        this.lastRoundBannerKey = rKey;
      } else if (!roundRow.hidden) {
        roundRow.hidden = true;
      }
    }

    if (online) {
      const pingEl = this.elCache.ping;
      if (pingEl) {
        if (online.pingMs == null) {
          this.setDirtyText('ping', pingEl, '--ms');
          this.setDirtyClass('pingCls', pingEl, 'ping-badge');
        } else {
          this.setDirtyText('ping', pingEl, `${online.pingMs}ms`);
          this.setDirtyClass(
            'pingCls',
            pingEl,
            `ping-badge${
              online.pingMs >= 160 ? ' ping-badge--bad' : online.pingMs >= 80 ? ' ping-badge--warn' : ''
            }`,
          );
        }
      }
    }

    if (p2) {
      this.drawEmblemThumb('[data-p2-emblem]', p2, 2);
      this.updateFighterBar('p2', p2, false);
    }
  }
}
