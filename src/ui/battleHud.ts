import {
  COMBO_RANK_THRESHOLDS,
  getDailyMutatorById,
  getPilotLevelInfo,
  getPilotOverdrive,
  type CanvasRendererLike,
  type ChipDraftSnapshot,
  type ComboRank,
  type EntitySnapshot,
  type GameSnapshot,
  type MatchEndReason,
  type OnlineSeat,
  type ProgressionRewardResult,
  type RoomStatePayload,
} from '@shared/index';
import { closeModalDialog, openModalDialog, wireModalDialog } from './dialog';
import { UI_ICONS, escapeHtml, resolveMetaIcon } from './icons';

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
  onSelectChip?: (chipId: string) => void;
  onRerollChipDraft?: () => void;
  onSkipTutorial?: () => void;
  onTestRangeAction?: (action: 'reset_dummies' | 'fill_overdrive' | 'spawn_barrels') => void;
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
  progression?: ProgressionRewardResult | null;
}

const END_REASON_LABELS: Record<Exclude<MatchEndReason, null>, string> = {
  hp_zero: 'KO',
  boss_defeated: 'BOSS 击破',
  timeout_hp: '判定胜',
  sudden_death: '骤死决胜',
  disconnect: '对手断线',
  quit: '已退出',
};

const COMBO_RANK_COLOR_MAP = new Map<ComboRank, string>(
  COMBO_RANK_THRESHOLDS.map((entry) => [entry.rank, entry.color]),
);

const RARITY_LABELS: Record<'common' | 'rare' | 'epic', string> = {
  common: '普通',
  rare: '稀有',
  epic: '史诗',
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
  if (entity.flags.overdriving) pills.push('<span class="buff-pill buff-pill--gold">过载中</span>');
  if (entity.flags.shielding) pills.push('<span class="buff-pill buff-pill--cyan">护盾</span>');
  if ((entity.flags.partyBubbleTimerMs ?? 0) > 0) pills.push('<span class="buff-pill buff-pill--rainbow">彩泡</span>');
  if ((entity.flags.giantTimerMs ?? 0) > 0) pills.push('<span class="buff-pill buff-pill--gold">巨化</span>');
  if ((entity.flags.shrunkTimerMs ?? 0) > 0) pills.push('<span class="buff-pill buff-pill--violet">迷你</span>');
  if ((entity.flags.springBootsTimerMs ?? 0) > 0) pills.push('<span class="buff-pill buff-pill--amber">弹簧</span>');
  if ((entity.flags.jackpotTimerMs ?? 0) > 0) pills.push('<span class="buff-pill buff-pill--rainbow">狂欢</span>');
  if (entity.flags.overchargeTimerMs > 0) pills.push('<span class="buff-pill buff-pill--gold">超载</span>');
  if (entity.flags.rapidFireTimerMs > 0) pills.push('<span class="buff-pill buff-pill--amber">疾射</span>');
  if (entity.flags.burningTimerMs > 0) pills.push('<span class="buff-pill buff-pill--burn">灼烧</span>');
  if (entity.flags.chilled) pills.push('<span class="buff-pill buff-pill--cryo">冰缓</span>');
  if (entity.flags.flipped) pills.push('<span class="buff-pill buff-pill--debuff">掀翻</span>');
  if (entity.flags.stunnedTimerMs > 0) pills.push('<span class="buff-pill buff-pill--debuff">眩晕</span>');
  return pills.join('');
}

function computePartyTitle(
  stats: GameSnapshot['stats'],
  ent: EntitySnapshot | undefined,
  isP1: boolean,
  opponentEnt: EntitySnapshot | undefined,
  excludeLabel?: string,
): { label: string; color: string } {
  const pickups = isP1 ? stats.pickupsCollected : (stats.p2PickupsCollected ?? 0);
  const crates = isP1 ? stats.cratesBroken : (stats.p2CratesBroken ?? 0);
  const flips = isP1 ? stats.flippedOpponents : (stats.p2FlippedOpponents ?? 0);
  const myDmg = isP1
    ? (stats.damageDealt ?? ent?.damageDealt ?? 0)
    : (stats.p2DamageDealt ?? ent?.damageDealt ?? 0);
  const oppDmg = isP1
    ? (stats.p2DamageDealt ?? opponentEnt?.damageDealt ?? 0)
    : (stats.damageDealt ?? opponentEnt?.damageDealt ?? 0);
  const shieldsUsed = isP1 ? stats.shieldsUsed : (stats.p2ShieldsUsed ?? 0);
  const myHpRatio = ent && ent.maxHp > 0 ? Math.max(0, ent.hp) / ent.maxHp : 0;

  const candidates: Array<{ label: string; color: string }> = [];
  if (flips >= 2) candidates.push({ label: '整活大师', color: '#ff66d9' });
  if (pickups >= 4) candidates.push({ label: '道具达人', color: '#ffd93d' });
  if (crates >= 4) candidates.push({ label: '拆箱狂魔', color: '#ff8a3d' });
  if (myDmg > oppDmg && myDmg > 0) candidates.push({ label: '火力全开', color: '#ff5d73' });
  if (ent?.alive && ((ent.maxShieldCharges > 0 && myHpRatio >= 0.45) || shieldsUsed >= 2)) {
    candidates.push({ label: '铜墙铁壁', color: '#58e0f7' });
  }

  if (excludeLabel) {
    const distinct = candidates.find((c) => c.label !== excludeLabel);
    if (distinct) return distinct;
  }
  return candidates[0] ?? { label: '快乐参与', color: '#9ec068' };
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
      <span class="hud-keypair"><kbd class="keycap">Shift</kbd> 冲刺</span>
      <span class="hud-keypair"><kbd class="keycap">Q</kbd> 过载</span>
      <span class="hud-keypair"><kbd class="keycap">E</kbd> 暗门</span>
      <span class="hud-keypair"><kbd class="keycap">R</kbd> 重开</span>
    </div>
  `;
}

function formatGradeClass(grade: string): string {
  return grade === 'S+' ? 'Splus' : grade;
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
  private readonly chipDraftDialog: HTMLDialogElement;
  private readonly chipDraftBody: HTMLElement;
  private readonly resultDialog: HTMLDialogElement;
  private readonly pauseMuteBtn: HTMLButtonElement;

  private muted: boolean;
  private bgmVolume: number;
  private sfxVolume: number;
  private showDpsMeter = true;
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
  private lastWaveBanner = 0;
  private lastSuddenDeath = false;
  private lastPartyEventId: string | null = null;
  private lastPartyEventRemainingMs = 0;
  private lastChipDraftKey = '';
  private activeChipDraft: ChipDraftSnapshot | null = null;

  private elCache: Record<string, HTMLElement | null> = {};

  private readonly boundDraftKeyDown = (e: KeyboardEvent) => {
    if (!this.chipDraftDialog.open || !this.activeChipDraft) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const code = e.code;
    const pickIdx =
      code === 'Digit1' || code === 'Numpad1'
        ? 0
        : code === 'Digit2' || code === 'Numpad2'
          ? 1
          : code === 'Digit3' || code === 'Numpad3'
            ? 2
            : -1;
    if (pickIdx >= 0) {
      const choice = this.activeChipDraft.choices[pickIdx];
      if (choice) {
        e.preventDefault();
        e.stopPropagation();
        this.callbacks.onSelectChip?.(choice.id);
      }
      return;
    }
    if (code === 'KeyR' && this.activeChipDraft.rerollsLeft > 0) {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onRerollChipDraft?.();
    }
  };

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

      <dialog id="chip-draft-dialog" class="bm-dialog chip-draft-dialog" closedby="none" aria-labelledby="chip-draft-title">
        <div class="dialog-inner chip-draft-inner" data-chip-draft-body></div>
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
    this.chipDraftDialog = root.querySelector('#chip-draft-dialog')!;
    this.chipDraftBody = root.querySelector('[data-chip-draft-body]')!;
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

    wireModalDialog(this.chipDraftDialog, {
      onCancel: () => true,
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

    window.addEventListener('keydown', this.boundDraftKeyDown, true);
  }

  fitToCanvas(canvasRect: { left: number; top: number; width: number; height: number }): void {
    this.hudRoot.style.inset = 'auto';
    this.hudRoot.style.left = `${Math.round(canvasRect.left)}px`;
    this.hudRoot.style.top = `${Math.round(canvasRect.top)}px`;
    this.hudRoot.style.width = `${Math.round(canvasRect.width)}px`;
    this.hudRoot.style.height = `${Math.round(canvasRect.height)}px`;
  }

  setShowDpsMeter(show: boolean): void {
    this.showDpsMeter = show;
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
    this.lastWaveBanner = 0;
    this.lastSuddenDeath = false;
    this.lastPartyEventId = null;
    this.lastPartyEventRemainingMs = 0;
    this.lastChipDraftKey = '';
    this.activeChipDraft = null;
    this.closeChipDraft();
    if (this.bannerTimer !== null) {
      window.clearTimeout(this.bannerTimer);
      this.bannerTimer = null;
    }
  }

  private renderPauseActions(isOnline: boolean): void {
    this.pauseTitleEl.textContent = isOnline ? '联机菜单' : '已暂停';
    this.pauseNoticeEl.hidden = !isOnline;
    this.pauseKeysEl.innerHTML = buildPauseKeybindsHtml(
      this.lastModeKey || (isOnline ? 'pvp_online' : 'pve'),
    );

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

  closeChipDraft(): void {
    this.activeChipDraft = null;
    this.lastChipDraftKey = '';
    if (this.chipDraftDialog.open) {
      void closeModalDialog(this.chipDraftDialog, { suppressReturn: true });
    }
  }

  private renderChipDraft(draft: ChipDraftSnapshot): void {
    this.activeChipDraft = draft;
    const cardsHtml = draft.choices
      .map((chip, idx) => {
        const rarityCls = `chip-card--${chip.rarity}`;
        return `
          <button
            type="button"
            class="chip-card ${rarityCls}"
            data-pick-chip="${escapeHtml(chip.id)}"
            style="--chip-color:${chip.color};"
          >
            <div class="chip-card__top">
              <kbd class="keycap">${idx + 1}</kbd>
              <span class="chip-card__rarity">${RARITY_LABELS[chip.rarity]}</span>
            </div>
            <div class="chip-card__icon">${resolveMetaIcon(chip.icon, 28)}</div>
            <div class="chip-card__name">${escapeHtml(chip.name)}</div>
            <div class="chip-card__effect">${escapeHtml(chip.chip)}</div>
            <span class="chip-card__tag">${escapeHtml(chip.tag)}</span>
          </button>
        `;
      })
      .join('');

    this.chipDraftBody.innerHTML = `
      <div class="dialog-header">
        <div style="display:flex;align-items:center;gap:0.6rem;">
          <h2 id="chip-draft-title" class="dialog-title chip-draft-title" tabindex="-1">战地芯片</h2>
          <span class="bm-badge bm-badge--amber">${escapeHtml(draft.roundLabel)}</span>
        </div>
        <button
          type="button"
          class="bm-btn bm-btn--cyan bm-btn--sm"
          data-reroll-chip
          ${draft.rerollsLeft > 0 ? '' : 'disabled'}
        >
          ${UI_ICONS.restart()}<span>刷新 (${draft.rerollsLeft})</span>
          <kbd class="keycap">R</kbd>
        </button>
      </div>
      <div class="chip-card-grid">${cardsHtml}</div>
    `;

    this.chipDraftBody.querySelectorAll<HTMLButtonElement>('[data-pick-chip]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chipId = btn.dataset.pickChip;
        if (chipId) this.callbacks.onSelectChip?.(chipId);
      });
    });

    this.chipDraftBody.querySelector('[data-reroll-chip]')?.addEventListener('click', () => {
      if (draft.rerollsLeft > 0) this.callbacks.onRerollChipDraft?.();
    });

    openModalDialog(this.chipDraftDialog);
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
    const roomAliveOpponentLeft = Boolean(
      room && (room.opponentLeft || !oppInfo || !oppInfo.connected),
    );

    if (!room) {
      this.onlineOpponentLeft = false;
      this.onlineRematchAction = 'leave';
      rematchBtn.disabled = false;
      rematchBtn.className = 'bm-btn bm-btn--amber';
      rematchBtn.innerHTML = `${UI_ICONS.home()}<span>返回大厅</span>`;
      return;
    }

    if (roomAliveOpponentLeft) {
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
    this.closeChipDraft();
    const {
      snapshot,
      isLocal2P,
      hasNextStage,
      newlyUnlockedNames,
      canUpgrade,
      online,
      scrapEarnedOverride,
      initialRoom,
      progression,
    } = ctx;
    const isPvp = snapshot.mode === 'pvp';
    const isPve = snapshot.mode === 'pve';
    const isEndless = snapshot.mode === 'endless';
    const isBossRush = snapshot.mode === 'boss_rush';
    const isTutorial = snapshot.mode === 'tutorial';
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
    } else if (isTutorial && snapshot.winner === 'player') {
      title = '演习完成';
      titleCls = 'dialog-title dialog-title--win';
    } else if (isEndless) {
      title = `WAVE ${snapshot.stats.waveReached ?? snapshot.waveNumber ?? 1}`;
      titleCls = 'dialog-title dialog-title--win';
    } else if (snapshot.winner === 'player') {
      title = isPvp ? 'P1 VICTORY' : 'VICTORY · 通关';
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
    const isParty = isPvp && snapshot.rules.pvpRuleMode === 'party';
    const p1Ent = snapshot.entities.find((e) => e.team === 'player');
    const p2Ent = snapshot.entities.find((e) => e.team === 'p2');
    const myEnt = online ? (online.seat === 'p1' ? p1Ent : p2Ent) : p1Ent;
    const foeEnt = online ? (online.seat === 'p1' ? p2Ent : p1Ent) : p2Ent;
    const myIsP1 = !online || online.seat === 'p1';

    const badges: string[] = [];
    if (snapshot.endReason && END_REASON_LABELS[snapshot.endReason]) {
      const reasonLabel =
        isTutorial && snapshot.endReason === 'boss_defeated'
          ? '演习通关'
          : END_REASON_LABELS[snapshot.endReason];
      badges.push(
        `<span class="bm-badge ${snapshot.endReason === 'disconnect' ? 'bm-badge--cyan' : isTutorial ? 'bm-badge--olive' : 'bm-badge--amber'}">${reasonLabel}</span>`,
      );
    }
    if (s.isNewBestTime) badges.push('<span class="bm-badge bm-badge--gold">NEW BEST</span>');
    if (s.usedSecretDoor) badges.push('<span class="bm-badge bm-badge--amber">暗门突袭</span>');
    if (s.bossDefeated && !isBossRush && !isTutorial) badges.push('<span class="bm-badge bm-badge--crimson">BOSS 击破</span>');
    if (typeof s.perfectParries === 'number' && s.perfectParries > 0) {
      badges.push(`<span class="bm-badge bm-badge--cyan">弹反×${s.perfectParries}</span>`);
    }
    if (isParty && !isLocal2P) {
      const myTitle = computePartyTitle(s, myEnt, myIsP1, foeEnt);
      badges.push(
        `<span class="party-title-badge" style="--pt-color:${myTitle.color};">${UI_ICONS.party()} ${escapeHtml(myTitle.label)}</span>`,
      );
    }
    if (progression) {
      if (progression.newlyUnlockedAchievementIds.length > 0) {
        badges.push(
          `<span class="bm-badge bm-badge--gold">${UI_ICONS.medal()} 战勋+${progression.newlyUnlockedAchievementIds.length}</span>`,
        );
      }
      if (progression.completedContractIds.length > 0) {
        badges.push(
          `<span class="bm-badge bm-badge--olive">${UI_ICONS.target()} 悬赏+${progression.completedContractIds.length}</span>`,
        );
      }
    }

    const gradeHtml = s.grade
      ? `<span class="grade-stamp grade-stamp--${formatGradeClass(s.grade)}" aria-label="评级 ${s.grade}">${s.grade}</span>`
      : '';

    const unlockStripHtml =
      newlyUnlockedNames.length > 0
        ? `<div class="unlock-strip">${newlyUnlockedNames
            .map((name) => `<span class="bm-badge bm-badge--olive">${UI_ICONS.unlock()} ${escapeHtml(name)}</span>`)
            .join('')}</div>`
        : '';

    let xpBlockHtml = '';
    if (progression && progression.xpGained > 0) {
      const info = getPilotLevelInfo(progression.save.pilotXp);
      const pct = Math.min(100, Math.max(0, info.progress * 100));
      xpBlockHtml = `
        <div class="result-xp-strip">
          <div class="result-xp-head">
            <span class="result-xp-rank" style="color:${info.rank.color};">Lv.${info.level} · ${escapeHtml(info.rank.title)}</span>
            <span class="result-xp-gain">+${progression.xpGained} XP</span>
            ${progression.leveledUp ? '<span class="bm-badge bm-badge--gold result-lvlup-chip">LEVEL UP!</span>' : ''}
          </div>
          <div class="career-bar career-bar--sm">
            <span class="career-bar__fill" style="inline-size:${pct.toFixed(1)}%;background:${info.rank.color};"></span>
          </div>
        </div>
      `;
    }

    let statsBlockHtml = '';
    if (isLocal2P) {
      const p1Dmg = Math.round(s.damageDealt ?? p1Ent?.damageDealt ?? 0);
      const p2Dmg = Math.round(s.p2DamageDealt ?? p2Ent?.damageDealt ?? 0);
      const p1Sh = s.shieldsUsed;
      const p2Sh =
        s.p2ShieldsUsed ??
        Math.max(0, (p2Ent?.maxShieldCharges ?? 3) - (p2Ent?.shieldCharges ?? 0));
      const p1Flip = s.flippedOpponents;
      const p2Flip = s.p2FlippedOpponents ?? 0;
      const p1Hp = Math.ceil(Math.max(0, p1Ent?.hp ?? 0));
      const p2Hp = Math.ceil(Math.max(0, p2Ent?.hp ?? 0));
      const p1Title = isParty ? computePartyTitle(s, p1Ent, true, p2Ent) : null;
      const p2Title = isParty
        ? computePartyTitle(s, p2Ent, false, p1Ent, p1Title?.label)
        : null;
      statsBlockHtml = `
        <div class="result-compare">
          <div class="result-compare__col ${snapshot.winner === 'player' ? 'result-compare__col--win' : ''}">
            <div class="result-compare__head">
              <span class="bm-badge bm-badge--amber">P1</span>
              <span>${escapeHtml(p1Ent?.name ?? 'P1')}</span>
              ${p1Title ? `<span class="party-title-badge" style="--pt-color:${p1Title.color};">${escapeHtml(p1Title.label)}</span>` : ''}
            </div>
            <div class="result-compare__row"><span>伤害</span><span>${p1Dmg}</span></div>
            ${isParty ? `<div class="result-compare__row"><span>道具</span><span>${s.pickupsCollected}</span></div>` : ''}
            <div class="result-compare__row"><span>护盾</span><span>${p1Sh}</span></div>
            <div class="result-compare__row"><span>掀翻</span><span>${p1Flip}</span></div>
            <div class="result-compare__row"><span>剩血</span><span>${p1Hp}</span></div>
          </div>
          <div class="result-compare__col ${snapshot.winner === 'p2' ? 'result-compare__col--win' : ''}">
            <div class="result-compare__head">
              <span class="bm-badge bm-badge--cyan">P2</span>
              <span>${escapeHtml(p2Ent?.name ?? 'P2')}</span>
              ${p2Title ? `<span class="party-title-badge" style="--pt-color:${p2Title.color};">${escapeHtml(p2Title.label)}</span>` : ''}
            </div>
            <div class="result-compare__row"><span>伤害</span><span>${p2Dmg}</span></div>
            ${isParty ? `<div class="result-compare__row"><span>道具</span><span>${s.p2PickupsCollected ?? 0}</span></div>` : ''}
            <div class="result-compare__row"><span>护盾</span><span>${p2Sh}</span></div>
            <div class="result-compare__row"><span>掀翻</span><span>${p2Flip}</span></div>
            <div class="result-compare__row"><span>剩血</span><span>${p2Hp}</span></div>
          </div>
        </div>
      `;
    } else {
      const bonusScrap = progression?.scrapBonus ?? 0;
      const scrapValText =
        scrapDisplay + bonusScrap > 0 ? `+${scrapDisplay + bonusScrap}` : '--';
      const myPickups = myIsP1 ? s.pickupsCollected : (s.p2PickupsCollected ?? 0);
      const statItems = !isPvp
        ? [
            { label: '耗时', val: `${Math.round(s.durationSec)}s` },
            { label: '造成伤害', val: `${Math.round(s.damageDealt)}` },
            {
              label: isEndless ? '波次' : isBossRush ? '首领' : '击毁敌机',
              val: isEndless
                ? `W${s.waveReached ?? snapshot.waveNumber ?? 1}`
                : isBossRush
                  ? `${snapshot.bossRushIndex ?? 0}/${snapshot.bossRushTotal ?? 5}`
                  : `${s.enemiesDestroyed}`,
            },
            { label: '最高连击', val: `${s.maxCombo}` },
            { label: '得分', val: `${Math.round(s.score ?? 0)}` },
            { label: '废料奖励', val: scrapValText },
          ]
        : online
          ? isParty
            ? [
                { label: '耗时', val: `${Math.round(s.durationSec)}s` },
                { label: '我方伤害', val: `${Math.round(myEnt?.damageDealt ?? 0)}` },
                { label: '对手伤害', val: `${Math.round(foeEnt?.damageDealt ?? 0)}` },
                { label: '道具', val: `${myPickups}` },
                { label: '剩护盾', val: `${myEnt?.shieldCharges ?? 0}/${myEnt?.maxShieldCharges ?? 4}` },
                { label: '废料奖励', val: scrapValText },
              ]
            : [
                { label: '耗时', val: `${Math.round(s.durationSec)}s` },
                { label: '我方伤害', val: `${Math.round(myEnt?.damageDealt ?? 0)}` },
                { label: '对手伤害', val: `${Math.round(foeEnt?.damageDealt ?? 0)}` },
                { label: '剩护盾', val: `${myEnt?.shieldCharges ?? 0}/${myEnt?.maxShieldCharges ?? 3}` },
                { label: '剩血量', val: `${Math.ceil(Math.max(0, myEnt?.hp ?? 0))}` },
                { label: '废料奖励', val: scrapValText },
              ]
          : isParty
            ? [
                { label: '耗时', val: `${Math.round(s.durationSec)}s` },
                { label: '造成伤害', val: `${Math.round(s.damageDealt)}` },
                { label: '道具', val: `${s.pickupsCollected}` },
                { label: '护盾使用', val: `${s.shieldsUsed}` },
                { label: '掀翻对手', val: `${s.flippedOpponents}` },
                { label: '废料奖励', val: scrapValText },
              ]
            : [
                { label: '耗时', val: `${Math.round(s.durationSec)}s` },
                { label: '造成伤害', val: `${Math.round(s.damageDealt)}` },
                { label: '承受伤害', val: `${Math.round(s.damageTaken)}` },
                { label: '护盾使用', val: `${s.shieldsUsed}` },
                { label: '掀翻对手', val: `${s.flippedOpponents}` },
                { label: '废料奖励', val: scrapValText },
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
               <button type="submit" value="garage" class="bm-btn${canUpgrade ? ' bm-btn--amber' : ''}">${UI_ICONS.wrench()}<span>${canUpgrade ? '强化车库' : '车库'}</span></button>
               <button type="submit" value="menu" class="bm-btn">${UI_ICONS.home()}<span>主菜单</span></button>`
            : `<button type="submit" value="garage" class="bm-btn${canUpgrade ? ' bm-btn--amber' : ''}">${UI_ICONS.wrench()}<span>${!isPvp && canUpgrade ? '强化车库' : '车库'}</span></button>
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
      ${xpBlockHtml}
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

    const isPvp = snapshot.mode === 'pvp';
    const isTutorial = snapshot.mode === 'tutorial';
    const isTestRange = snapshot.mode === 'test_range';

    if (!isPvp) {
      const rightClusterHtml = isTutorial
        ? `
          <button type="button" class="bm-btn bm-btn--orange bm-btn--sm" data-skip-tut>跳过演习</button>
          <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-mute aria-label="切换静音" aria-pressed="${this.muted}">
            ${this.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
          </button>
          <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-pause aria-label="暂停游戏">
            ${UI_ICONS.pause()}
          </button>
        `
        : isTestRange
          ? `
          <div class="dps-panel" data-dps-panel>
            <div class="dps-panel__grid">
              <div class="dps-cell"><span>DPS</span><strong data-dps-cur>0</strong></div>
              <div class="dps-cell"><span>PEAK</span><strong data-dps-peak>0</strong></div>
              <div class="dps-cell"><span>DMG</span><strong data-dps-total>0</strong></div>
              <div class="dps-cell"><span>ACC</span><strong data-dps-acc>0%</strong></div>
            </div>
            <div class="dps-panel__actions">
              <button type="button" class="bm-btn bm-btn--sm" data-tr-action="reset_dummies">重置靶机</button>
              <button type="button" class="bm-btn bm-btn--cyan bm-btn--sm" data-tr-action="fill_overdrive">满充能</button>
              <button type="button" class="bm-btn bm-btn--orange bm-btn--sm" data-tr-action="spawn_barrels">油桶</button>
              <button type="button" class="bm-btn bm-btn--amber bm-btn--sm" data-tr-garage>返回车库</button>
            </div>
          </div>
          <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-mute aria-label="切换静音" aria-pressed="${this.muted}">
            ${this.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
          </button>
        `
          : `
          <div class="combo-rank-badge" data-combo-wrap hidden>
            <span class="combo-rank-letter" data-combo-rank>D</span>
            <span class="combo-rank-num" data-combo-count>0</span>
          </div>
          <span class="bm-badge" style="min-block-size:30px;" data-zone-label>1/3</span>
          <div class="zone-pips" data-zone-pips aria-label="进度"></div>
          <span class="bm-badge bm-badge--amber" style="min-block-size:30px;">${UI_ICONS.scrap()}<span data-scrap>0</span></span>
          <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-mute aria-label="切换静音" aria-pressed="${this.muted}">
            ${this.muted ? UI_ICONS.volumeOff() : UI_ICONS.volumeOn()}
          </button>
          <button type="button" class="bm-btn bm-btn--icon bm-btn--sm" data-hud-pause aria-label="暂停游戏">
            ${UI_ICONS.pause()}
          </button>
        `;

      const centerHtml = isTutorial
        ? `<div class="tutorial-bar" data-tut-bar></div>`
        : `<div class="hud-mutator-row" data-mutator-row hidden></div>
           <div class="hud-alert-badge hud-alert-badge--door" data-door-badge hidden></div>`;

      this.hudRoot.innerHTML = `
        <div style="display:flex;flex-direction:column;gap:0.35rem;">
          <div class="hud-top hud-top--pve">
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
                  <span class="hud-cd-label">冲刺</span>
                  <div class="hud-cd-track"><span class="hud-cd-fill hud-cd-fill--cyan" data-p1-dash-cd></span></div>
                </div>
                <div class="hud-od-row" data-p1-od-wrap>
                  <span class="hud-od-label" data-p1-od-label>Q 过载</span>
                  <div class="hud-od-track"><span class="hud-od-fill" data-p1-od-fill></span></div>
                  <span class="hud-od-pct" data-p1-od-pct>0%</span>
                </div>
                <div class="buff-strip" data-p1-buffs></div>
              </div>
            </div>

            <div class="hud-center">${centerHtml}</div>

            <div class="hud-zone-cluster">${rightClusterHtml}</div>
          </div>

          <div class="hud-chip-strip" data-chip-strip hidden></div>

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
            <span class="hud-keypair"><kbd class="keycap">Shift</kbd> 冲刺</span>
            <span class="hud-keypair"><kbd class="keycap">Q</kbd> 过载</span>
            ${snapshot.mode === 'pve' ? `<span class="hud-keypair"><kbd class="keycap">E</kbd> 暗门</span>` : ''}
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
            <div class="party-event-pill" data-party-event hidden></div>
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
      p1DashCd: q('[data-p1-dash-cd]'),
      p1OdWrap: q('[data-p1-od-wrap]'),
      p1OdLabel: q('[data-p1-od-label]'),
      p1OdFill: q('[data-p1-od-fill]'),
      p1OdPct: q('[data-p1-od-pct]'),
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
      comboWrap: q('[data-combo-wrap]'),
      comboRank: q('[data-combo-rank]'),
      comboCount: q('[data-combo-count]'),
      chipStrip: q('[data-chip-strip]'),
      mutatorRow: q('[data-mutator-row]'),
      bossWrap: q('[data-boss-wrap]'),
      bossName: q('[data-boss-name]'),
      bossPhase: q('[data-boss-phase]'),
      bossHpFill: q('[data-boss-hp-fill]'),
      bossHpTrail: q('[data-boss-hp-trail]'),
      doorBadge: q('[data-door-badge]'),
      tutBar: q('[data-tut-bar]'),
      dpsPanel: q('[data-dps-panel]'),
      dpsCur: q('[data-dps-cur]'),
      dpsPeak: q('[data-dps-peak]'),
      dpsTotal: q('[data-dps-total]'),
      dpsAcc: q('[data-dps-acc]'),
      timer: q('[data-timer]'),
      sdTag: q('[data-sd-tag]'),
      partyEvent: q('[data-party-event]'),
      roundRow: q('[data-round-row]'),
      ping: q('[data-ping]'),
    };

    this.elCache.muteBtn?.addEventListener('click', () => {
      this.callbacks.onToggleMute();
    });
    this.elCache.pauseBtn?.addEventListener('click', () => {
      this.callbacks.onTogglePause();
    });
    this.hudRoot.querySelector('[data-skip-tut]')?.addEventListener('click', () => {
      this.callbacks.onSkipTutorial?.();
    });
    this.hudRoot.querySelector('[data-tr-garage]')?.addEventListener('click', () => {
      this.callbacks.onGoGarage();
    });
    this.hudRoot.querySelectorAll<HTMLButtonElement>('[data-tr-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.trAction as 'reset_dummies' | 'fill_overdrive' | 'spawn_barrels';
        this.callbacks.onTestRangeAction?.(action);
      });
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
    isPvp: boolean,
  ): void {
    const hpPct =
      entity.maxHp > 0 ? Math.max(0, Math.min(100, (entity.hp / entity.maxHp) * 100)) : 0;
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

    const ammoText = !isPvp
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

    if (!isPvp && prefix === 'p1') {
      const dashPct = Math.max(0, Math.min(1, entity.dashCooldownProgress ?? 1)) * 100;
      this.setDirtyWidth('p1_dash_cd', this.elCache.p1DashCd, dashPct);

      const gauge = Math.max(0, Math.min(100, entity.overdriveGauge ?? 0));
      const overdriving = Boolean(entity.flags.overdriving || (entity.overdriveActiveMs ?? 0) > 0);
      const ready = gauge >= 100 && !overdriving;
      const odMeta = getPilotOverdrive(entity.blueprint.pilotId);

      const odWrap = this.elCache.p1OdWrap;
      this.setDirtyClass(
        'p1_od_wrap_cls',
        odWrap,
        `hud-od-row${ready ? ' is-ready' : overdriving ? ' is-active' : ''}`,
      );
      const odFill = this.elCache.p1OdFill;
      if (odFill) {
        odFill.style.background = overdriving
          ? `linear-gradient(90deg, #ffe37a, ${odMeta.color})`
          : ready
            ? `linear-gradient(90deg, ${odMeta.color}, #ffe37a)`
            : odMeta.color;
        this.setDirtyWidth('p1_od_fill', odFill, overdriving ? 100 : gauge);
      }
      this.setDirtyText(
        'p1_od_label',
        this.elCache.p1OdLabel,
        overdriving ? odMeta.name : ready ? 'Q 过载!' : 'Q 过载',
      );
      this.setDirtyText(
        'p1_od_pct',
        this.elCache.p1OdPct,
        overdriving
          ? `${Math.ceil((entity.overdriveActiveMs ?? 0) / 1000)}s`
          : `${Math.round(gauge)}%`,
      );
    }

    this.setDirtyWidth(
      `${prefix}_shield_cd`,
      this.elCache[`${prefix}ShieldCd`],
      entity.shieldCharges > 0 ? Math.max(0, Math.min(1, entity.shieldCooldownProgress)) * 100 : 0,
    );

    this.setDirtyHtml(`${prefix}_buffs`, this.elCache[`${prefix}Buffs`], renderBuffPills(entity));

    if (isPvp) {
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
    // Handle chip draft dialog state transitions before skipping paused updates.
    if (snapshot.phase === 'chip_draft' && snapshot.chipDraft) {
      const draftKey = `${snapshot.chipDraft.roundLabel}:${snapshot.chipDraft.rerollsLeft}:${snapshot.chipDraft.choices.map((c) => c.id).join(',')}`;
      if (draftKey !== this.lastChipDraftKey || !this.chipDraftDialog.open) {
        this.lastChipDraftKey = draftKey;
        this.renderChipDraft(snapshot.chipDraft);
      }
      return;
    } else if (this.chipDraftDialog.open) {
      this.closeChipDraft();
    }

    if (this.pauseDialog.open || this.resultDialog.open || snapshot.phase === 'paused') {
      return;
    }

    this.ensureSkeleton(snapshot, isLocal2P, online);

    const isPvp = snapshot.mode === 'pvp';
    const p1 = snapshot.entities.find((e) => e.team === 'player');
    if (p1) {
      this.drawEmblemThumb('[data-p1-emblem]', p1, 1);
      this.updateFighterBar('p1', p1, isPvp);
    }

    const countdownEl = this.elCache.countdown;
    if (countdownEl) {
      if (snapshot.phase === 'countdown' && snapshot.countdownValue > 0) {
        if (countdownEl.hidden) countdownEl.hidden = false;
        this.setDirtyText('countdown', countdownEl, String(Math.ceil(snapshot.countdownValue)));
      } else if (!countdownEl.hidden) {
        countdownEl.hidden = true;
      }
    }

    if (snapshot.suddenDeath && !this.lastSuddenDeath) {
      this.showBanner('SUDDEN DEATH!', 'crimson');
    }
    this.lastSuddenDeath = snapshot.suddenDeath;

    if (!isPvp) {
      // Active chips icon strip
      const chipStrip = this.elCache.chipStrip;
      if (chipStrip) {
        const chips = snapshot.activeChips ?? [];
        chipStrip.hidden = chips.length === 0;
        if (chips.length > 0) {
          const chipsHtml = chips
            .map(
              (c) =>
                `<span class="hud-chip-badge" style="border-color:${c.color};color:${c.color};" title="${escapeHtml(`${c.name}: ${c.chip}`)}">${resolveMetaIcon(c.icon, 13)}${c.stacks > 1 ? `<span>×${c.stacks}</span>` : ''}</span>`,
            )
            .join('');
          this.setDirtyHtml('chipStrip', chipStrip, chipsHtml);
        }
      }

      // Daily mutators row
      const mutRow = this.elCache.mutatorRow;
      if (mutRow) {
        const muts = snapshot.dailyMutators ?? [];
        mutRow.hidden = muts.length === 0;
        if (muts.length > 0) {
          const mutHtml = muts
            .map((id) => {
              const def = getDailyMutatorById(id);
              return `<span class="hud-mutator-chip" style="border-color:${def.color};color:${def.color};">${resolveMetaIcon(def.icon, 12)} ${escapeHtml(def.name)}</span>`;
            })
            .join('');
          this.setDirtyHtml('mutatorRow', mutRow, mutHtml);
        }
      }

      // Tutorial step bar
      if (snapshot.mode === 'tutorial' && snapshot.tutorialStep) {
        const tut = snapshot.tutorialStep;
        const bar = this.elCache.tutBar;
        if (bar) {
          const pips = Array.from({ length: tut.totalSteps }, (_, idx) => {
            const cls =
              idx < tut.stepIndex
                ? 'tut-pip--done'
                : idx === tut.stepIndex
                  ? 'tut-pip--now'
                  : '';
            return `<span class="tut-pip ${cls}"></span>`;
          }).join('');
          const pct = Math.min(100, Math.max(0, tut.progress * 100));
          this.setDirtyHtml(
            'tutBar',
            bar,
            `<div class="tut-pips">${pips}</div>
             <div class="tut-step-info">
               <span class="tut-step-title">${escapeHtml(tut.title)}</span>
               <kbd class="keycap">${escapeHtml(tut.keyHint)}</kbd>
             </div>
             <div class="tut-progress-track"><span class="tut-progress-fill" style="inline-size:${pct.toFixed(0)}%"></span></div>`,
          );
        }
        return;
      }

      // Test range DPS panel
      if (snapshot.mode === 'test_range') {
        const panel = this.elCache.dpsPanel;
        if (panel) {
          panel.hidden = !this.showDpsMeter;
        }
        const m = snapshot.testRangeMetrics;
        if (m) {
          this.setDirtyText('dpsCur', this.elCache.dpsCur, String(Math.round(m.currentDps)));
          this.setDirtyText('dpsPeak', this.elCache.dpsPeak, String(Math.round(m.peakDps)));
          this.setDirtyText('dpsTotal', this.elCache.dpsTotal, String(Math.round(m.totalDamage)));
          this.setDirtyText('dpsAcc', this.elCache.dpsAcc, `${Math.round(m.accuracyPct)}%`);
        }
        return;
      }

      // Combo Rank badge
      const comboWrap = this.elCache.comboWrap;
      if (comboWrap) {
        const combo = p1?.comboCount ?? 0;
        const rank: ComboRank = snapshot.comboRank ?? 'D';
        const showCombo = combo >= 2;
        comboWrap.hidden = !showCombo;
        if (showCombo) {
          const color = COMBO_RANK_COLOR_MAP.get(rank) ?? '#f2a43b';
          if (this.elCache.comboRank) {
            this.elCache.comboRank.style.color = color;
          }
          comboWrap.style.borderColor = color;
          this.setDirtyText('comboRank', this.elCache.comboRank, rank);
          this.setDirtyText('comboCount', this.elCache.comboCount, `×${combo}`);
        }
      }

      // Banners & progress cluster by mode
      if (snapshot.mode === 'endless') {
        const wave = snapshot.waveNumber ?? 1;
        this.setDirtyText('zoneLabel', this.elCache.zoneLabel, `WAVE ${wave}`);
        if (this.elCache.zonePips) {
          const sub = ((wave - 1) % 5) + 1;
          const pips = Array.from({ length: 5 }, (_, idx) => {
            const done = idx + 1 < sub;
            const now = idx + 1 === sub;
            return `<span class="zone-pip${idx === 4 ? ' zone-pip--boss' : ''}${done ? ' zone-pip--done' : ''}${now ? ' zone-pip--now' : ''}"></span>`;
          }).join('');
          this.setDirtyHtml('zonePips', this.elCache.zonePips, pips);
        }
        if (wave > this.lastWaveBanner) {
          this.lastWaveBanner = wave;
          this.showBanner(`WAVE ${wave}`, wave % 5 === 0 ? 'crimson' : 'amber');
        }
      } else if (snapshot.mode === 'boss_rush') {
        const idx = snapshot.bossRushIndex ?? 1;
        const total = snapshot.bossRushTotal ?? 5;
        this.setDirtyText('zoneLabel', this.elCache.zoneLabel, `BOSS ${idx}/${total}`);
        if (this.elCache.zonePips) {
          const pips = Array.from({ length: total }, (_, i) => {
            const done = i + 1 < idx;
            const now = i + 1 === idx;
            return `<span class="zone-pip zone-pip--boss${done ? ' zone-pip--done' : ''}${now ? ' zone-pip--now' : ''}"></span>`;
          }).join('');
          this.setDirtyHtml('zonePips', this.elCache.zonePips, pips);
        }
      } else {
        // Standard PVE zone banner
        const zoneKey = `${snapshot.stageId ?? ''}:${snapshot.zoneIndex}:${snapshot.isBossZone ? 1 : 0}`;
        if (zoneKey !== this.lastZoneBannerKey) {
          this.lastZoneBannerKey = zoneKey;
          if (snapshot.isBossZone && snapshot.boss) {
            if (this.elCache.banner) this.elCache.banner.hidden = true;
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
            pips.push(
              `<span class="zone-pip${done ? ' zone-pip--done' : ''}${now ? ' zone-pip--now' : ''}"></span>`,
            );
          }
          pips.push(
            `<span class="zone-pip zone-pip--boss${snapshot.isBossZone ? ' zone-pip--now' : ''}"></span>`,
          );
          this.setDirtyHtml('zonePips', zonePips, pips.join(''));
        }
      }

      this.setDirtyText('scrap', this.elCache.scrap, String(snapshot.stats.scrapEarned));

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

    const partyEventEl = this.elCache.partyEvent;
    if (partyEventEl) {
      const evt = snapshot.partyEvent;
      if (evt && evt.remainingMs > 0) {
        const secLeft = Math.max(1, Math.ceil(evt.remainingMs / 1000));
        if (partyEventEl.hidden) partyEventEl.hidden = false;
        partyEventEl.style.setProperty('--party-evt-color', evt.color);
        this.setDirtyHtml(
          'partyEvent',
          partyEventEl,
          `${resolveMetaIcon(evt.icon, 14)}<span>${escapeHtml(evt.name)}</span><strong class="party-event-pill__sec">${secLeft}s</strong>`,
        );
        const retriggered =
          evt.id !== this.lastPartyEventId || evt.remainingMs > this.lastPartyEventRemainingMs + 1500;
        if (retriggered) {
          this.lastPartyEventId = evt.id;
          this.showBanner(evt.name, 'amber');
        }
        this.lastPartyEventRemainingMs = evt.remainingMs;
      } else {
        if (!partyEventEl.hidden) partyEventEl.hidden = true;
        this.lastPartyEventId = null;
        this.lastPartyEventRemainingMs = 0;
      }
    }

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
      this.updateFighterBar('p2', p2, true);
    }
  }
}
