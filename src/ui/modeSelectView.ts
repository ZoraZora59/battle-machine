import {
  PVE_STAGES,
  PVP_ARENAS,
  PVP_RULES,
  cloneBlueprint,
  normalizeRoomCode,
  type AiDifficulty,
  type CanvasRendererLike,
  type EmblemConfig,
  type OnlineSeat,
  type PveStageId,
  type PvpArenaId,
  type RoomStatePayload,
  type SaveData,
  type VehicleBlueprint,
} from '@shared/index';
import { UI_ICONS, escapeHtml } from './icons';

export type PvpOpponentType = 'ai' | 'local2p' | 'online';

export interface OnlineLobbyUiState {
  room: RoomStatePayload | null;
  seat: OnlineSeat | null;
  statusText: string;
  isError: boolean;
  connecting: boolean;
}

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
  onOnlineCreateRoom?: (arenaId: PvpArenaId, blueprint: VehicleBlueprint) => void;
  onOnlineJoinRoom?: (code: string, blueprint: VehicleBlueprint) => void;
  onOnlineLeaveRoom?: () => void;
  onOnlineSetArena?: (arenaId: PvpArenaId) => void;
  onOnlineSetReady?: (ready: boolean) => void;
  onOnlineUpdateBlueprint?: (blueprint: VehicleBlueprint) => void;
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
  private opponentType: PvpOpponentType = 'ai';
  private p2EmblemId: string;
  private elapsedSec = 0;

  private joinCodeDraft = '';
  private copyFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private copiedInvite = false;
  private onlineState: OnlineLobbyUiState = {
    room: null,
    seat: null,
    statusText: '',
    isError: false,
    connecting: false,
  };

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

  enterOnlineMode(prefillCode?: string): void {
    this.opponentType = 'online';
    if (prefillCode) {
      this.joinCodeDraft = normalizeRoomCode(prefillCode);
    }
    this.renderTopRow();
    this.renderCards();
    this.renderDeployBar();
  }

  setOnlineState(next: Partial<OnlineLobbyUiState>): void {
    this.onlineState = { ...this.onlineState, ...next };
    if (this.onlineState.room) {
      this.opponentType = 'online';
      this.selectedArenaId = this.onlineState.room.arenaId;
    }
    this.renderTopRow();
    this.renderCards();
    this.renderDeployBar();
  }

  getLocalBlueprint(): VehicleBlueprint {
    return this.getP1Blueprint();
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
      if (this.onlineState.room) {
        this.callbacks.onOnlineLeaveRoom?.();
      }
      this.callbacks.onBack();
    });
    this.element.querySelector('[data-garage]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      if (this.onlineState.room) {
        this.callbacks.onOnlineLeaveRoom?.();
      }
      this.callbacks.onOpenGarage();
    });
    this.element.querySelector('[data-emblem]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      if (this.onlineState.room) {
        this.callbacks.onOnlineLeaveRoom?.();
      }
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

    const room = this.onlineState.room;
    if (this.opponentType === 'online' && room) {
      row.innerHTML = `
        <div class="online-room-controls">
          <div class="online-code-pill">
            <span style="font-size:0.76rem;font-weight:800;color:var(--muted-steel);">房间</span>
            <span class="online-code-pill__val" data-room-code>${escapeHtml(room.code)}</span>
          </div>
          <button type="button" class="bm-btn bm-btn--sm bm-btn--amber" data-copy-invite>
            ${UI_ICONS.copy()}
            <span>${this.copiedInvite ? '✓ 已复制' : '复制链接'}</span>
          </button>
          <button type="button" class="bm-btn bm-btn--sm bm-btn--crimson" data-leave-room>
            <span>离开房间</span>
          </button>
        </div>
        <div class="top-bar__spacer"></div>
        <div style="display:flex;gap:0.4rem;flex-wrap:wrap;" aria-label="PVP 规则">
          <span class="bm-badge bm-badge--amber">${UI_ICONS.clock()} ${PVP_RULES.timeLimitSec}s</span>
          <span class="bm-badge bm-badge--cyan">${UI_ICONS.shield()} ×${PVP_RULES.shieldCharges}</span>
          <span class="bm-badge bm-badge--crimson">${UI_ICONS.ban()} 无道具</span>
          <span class="bm-badge">${UI_ICONS.bolt()} 慢充能</span>
        </div>
      `;

      row.querySelector('[data-copy-invite]')!.addEventListener('click', () => {
        const inviteUrl = `${window.location.origin}/?room=${room.code}`;
        const markCopied = () => {
          this.copiedInvite = true;
          this.renderTopRow();
          if (this.copyFeedbackTimer) clearTimeout(this.copyFeedbackTimer);
          this.copyFeedbackTimer = setTimeout(() => {
            this.copiedInvite = false;
            if (this.onlineState.room) this.renderTopRow();
          }, 1800);
        };
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard.writeText(inviteUrl).then(markCopied).catch(() => {
            window.prompt('复制邀请链接', inviteUrl);
          });
        } else {
          window.prompt('复制邀请链接', inviteUrl);
        }
        this.callbacks.onUiClick();
      });

      row.querySelector('[data-leave-room]')!.addEventListener('click', () => {
        this.callbacks.onUiClick();
        this.callbacks.onOnlineLeaveRoom?.();
      });
      return;
    }

    row.innerHTML = `
      <div style="display:flex;gap:0.4rem;flex-wrap:wrap;" role="group" aria-label="对战类型">
        <button type="button" class="bm-btn bm-btn--sm" data-opp="ai" aria-pressed="${this.opponentType === 'ai'}">1P vs AI</button>
        <button type="button" class="bm-btn bm-btn--sm" data-opp="local2p" aria-pressed="${this.opponentType === 'local2p'}">2P 同屏</button>
        <button type="button" class="bm-btn bm-btn--sm bm-btn--cyan" data-opp="online" aria-pressed="${this.opponentType === 'online'}">联机对战</button>
      </div>
      ${
        this.opponentType === 'ai'
          ? `<div style="display:flex;gap:0.35rem;" role="group" aria-label="AI 难度">
              ${(['easy', 'normal', 'hard'] as const)
                .map(
                  (d) =>
                    `<button type="button" class="bm-btn bm-btn--sm" data-diff="${d}" aria-pressed="${this.save.aiDifficulty === d}">${d === 'easy' ? '简单' : d === 'normal' ? '普通' : '困难'}</button>`,
                )
                .join('')}
            </div>`
          : ''
      }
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
        const nextType = btn.dataset.opp as PvpOpponentType;
        if (nextType === this.opponentType) return;
        this.opponentType = nextType;
        this.callbacks.onUiClick();
        this.renderTopRow();
        this.renderCards();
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

    const room = this.onlineState.room;
    const isGuestInRoom = Boolean(room && this.onlineState.seat !== room.hostSeat);

    for (const arena of PVP_ARENAS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `stage-card${isGuestInRoom ? ' stage-card--locked' : ''}`;
      btn.setAttribute('aria-pressed', String(this.selectedArenaId === arena.id));
      if (isGuestInRoom) btn.disabled = true;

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
        if (isGuestInRoom) return;
        this.selectedArenaId = arena.id;
        this.callbacks.onUiClick();
        if (room) {
          this.callbacks.onOnlineSetArena?.(arena.id);
        }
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

    if (this.opponentType === 'online') {
      const room = this.onlineState.room;
      const mySeat = this.onlineState.seat;

      if (!room) {
        bar.innerHTML = `
          <div class="fighter-picker" style="flex:1;max-inline-size:440px;">
            <canvas class="fighter-mini-canvas" data-p1-mini aria-label="出战战车预览"></canvas>
            <div class="fighter-picker__fields">
              <div class="fighter-picker__row">
                <span class="bm-badge bm-badge--amber" style="min-block-size:28px;">我方</span>
                <label for="online-bp" class="visually-hidden">选择出战战车</label>
                <select id="online-bp" class="bm-select" style="flex:1;min-inline-size:0;">${bpOptions(this.save.activeBlueprintId)}</select>
              </div>
              <label for="online-em" class="visually-hidden">选择徽章</label>
              <select id="online-em" class="bm-select">${emblemOptions(this.save.activeEmblemId)}</select>
            </div>
          </div>

          <div class="online-room-controls" style="flex-direction:column;align-items:flex-end;">
            <div class="online-room-controls">
              <button type="button" class="bm-btn bm-btn--amber" data-create-room ${this.onlineState.connecting ? 'disabled' : ''}>
                ${UI_ICONS.plus()}
                <span>创建房间</span>
              </button>
              <input
                type="text"
                class="online-code-input"
                data-join-code
                maxlength="4"
                autocomplete="off"
                spellcheck="false"
                placeholder="房间码"
                value="${escapeHtml(this.joinCodeDraft)}"
                aria-label="输入 4 位房间码"
              />
              <button type="button" class="bm-btn bm-btn--orange" data-join-room ${this.onlineState.connecting ? 'disabled' : ''}>
                <span>加入</span>
              </button>
            </div>
            ${
              this.onlineState.statusText
                ? `<div class="online-status-msg${this.onlineState.isError ? ' online-status-msg--error' : ''}" aria-live="polite">${escapeHtml(this.onlineState.statusText)}</div>`
                : ''
            }
          </div>
        `;

        this.p1Canvas = bar.querySelector('[data-p1-mini]');
        this.p2Canvas = null;

        bar.querySelector<HTMLSelectElement>('#online-bp')!.addEventListener('change', (e) => {
          this.save = this.callbacks.onSelectBlueprint((e.target as HTMLSelectElement).value);
          this.callbacks.onUiClick();
        });
        bar.querySelector<HTMLSelectElement>('#online-em')!.addEventListener('change', (e) => {
          this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
          this.callbacks.onUiClick();
        });
        const codeInput = bar.querySelector<HTMLInputElement>('[data-join-code]')!;
        codeInput.addEventListener('input', () => {
          const clean = normalizeRoomCode(codeInput.value);
          this.joinCodeDraft = clean;
          if (codeInput.value !== clean) codeInput.value = clean;
        });
        codeInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            this.callbacks.onUiClick();
            this.callbacks.onOnlineJoinRoom?.(this.joinCodeDraft, this.getP1Blueprint());
          }
        });
        bar.querySelector('[data-create-room]')!.addEventListener('click', () => {
          this.callbacks.onUiClick();
          this.callbacks.onOnlineCreateRoom?.(this.selectedArenaId, this.getP1Blueprint());
        });
        bar.querySelector('[data-join-room]')!.addEventListener('click', () => {
          this.callbacks.onUiClick();
          this.callbacks.onOnlineJoinRoom?.(this.joinCodeDraft, this.getP1Blueprint());
        });
        return;
      }

      // Inside room lobby
      const p1Info = room.players.p1;
      const p2Info = room.players.p2;
      const isP1Self = mySeat === 'p1';
      const isP2Self = mySeat === 'p2';
      const myInfo = isP1Self ? p1Info : p2Info;
      const myReady = Boolean(myInfo?.ready);
      const bothPresent = Boolean(p1Info && p2Info);
      const bothReady = Boolean(p1Info?.ready && p2Info?.ready);

      const renderSeatSlot = (seat: OnlineSeat, isSelf: boolean, info: typeof p1Info) => {
        const badgeCls = seat === 'p1' ? 'bm-badge--amber' : 'bm-badge--cyan';
        const label = seat === 'p1' ? 'P1' : 'P2';
        const readyBadge = info
          ? info.ready
            ? `<span class="bm-badge bm-badge--olive" style="min-block-size:24px;padding:0 0.45rem;font-size:0.74rem;">已准备</span>`
            : `<span class="bm-badge" style="min-block-size:24px;padding:0 0.45rem;font-size:0.74rem;">待命</span>`
          : '';
        const hostTag =
          info && room.hostSeat === seat
            ? `<span class="bm-badge" style="min-block-size:24px;padding:0 0.4rem;font-size:0.7rem;">房主</span>`
            : '';
        const youTag = isSelf
          ? `<span class="you-tag${seat === 'p2' ? ' you-tag--p2' : ''}">你</span>`
          : '';

        if (!info) {
          return `
            <div class="fighter-picker">
              <div class="fighter-mini-placeholder">等待加入</div>
              <div class="fighter-picker__fields">
                <div class="fighter-picker__row">
                  <span class="bm-badge ${badgeCls}" style="min-block-size:28px;">${label}</span>
                  <span class="online-status-msg">空位</span>
                </div>
              </div>
            </div>
          `;
        }

        if (isSelf) {
          return `
            <div class="fighter-picker">
              <canvas class="fighter-mini-canvas" data-${seat}-mini aria-label="${label} 战车预览"></canvas>
              <div class="fighter-picker__fields">
                <div class="fighter-picker__row">
                  <span class="bm-badge ${badgeCls}" style="min-block-size:28px;">${label}</span>
                  ${youTag}
                  ${hostTag}
                  ${readyBadge}
                </div>
                <select data-self-bp class="bm-select" aria-label="切换本方战车" ${myReady ? 'disabled' : ''}>${bpOptions(this.save.activeBlueprintId)}</select>
                <select data-self-em class="bm-select" aria-label="切换本方徽章" ${myReady ? 'disabled' : ''}>${emblemOptions(this.save.activeEmblemId)}</select>
              </div>
            </div>
          `;
        }

        return `
          <div class="fighter-picker">
            <canvas class="fighter-mini-canvas" data-${seat}-mini aria-label="${label} 战车预览"></canvas>
            <div class="fighter-picker__fields">
              <div class="fighter-picker__row">
                <span class="bm-badge ${badgeCls}" style="min-block-size:28px;">${label}</span>
                ${hostTag}
                ${readyBadge}
              </div>
              <div style="font-weight:900;font-size:0.95rem;">${escapeHtml(info.blueprint.name)}</div>
              <div style="font-size:0.78rem;color:var(--muted-steel);font-weight:700;">${escapeHtml(info.blueprint.emblem.name)}</div>
            </div>
          </div>
        `;
      };

      bar.innerHTML = `
        <div class="fighter-pickers">
          ${renderSeatSlot('p1', isP1Self, p1Info)}
          ${renderSeatSlot('p2', isP2Self, p2Info)}
        </div>

        <button
          type="button"
          class="bm-btn ${myReady ? 'bm-btn--olive' : 'bm-btn--orange'} deploy-cta"
          data-ready-btn
          ${bothReady ? 'disabled' : ''}
        >
          ${UI_ICONS.swords()}
          <span>${bothReady ? '开战中' : myReady ? '取消准备' : bothPresent ? '准备' : '等待对手'}</span>
        </button>
      `;

      this.p1Canvas = bar.querySelector('[data-p1-mini]');
      this.p2Canvas = bar.querySelector('[data-p2-mini]');

      const selfBpSelect = bar.querySelector<HTMLSelectElement>('[data-self-bp]');
      if (selfBpSelect) {
        selfBpSelect.addEventListener('change', (e) => {
          this.save = this.callbacks.onSelectBlueprint((e.target as HTMLSelectElement).value);
          this.callbacks.onUiClick();
          this.callbacks.onOnlineUpdateBlueprint?.(this.getP1Blueprint());
        });
      }
      const selfEmSelect = bar.querySelector<HTMLSelectElement>('[data-self-em]');
      if (selfEmSelect) {
        selfEmSelect.addEventListener('change', (e) => {
          this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
          this.callbacks.onUiClick();
          this.callbacks.onOnlineUpdateBlueprint?.(this.getP1Blueprint());
        });
      }
      bar.querySelector('[data-ready-btn]')!.addEventListener('click', () => {
        this.callbacks.onUiClick();
        this.callbacks.onOnlineSetReady?.(!myReady);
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
        opponentType: this.opponentType === 'local2p' ? 'local2p' : 'ai',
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

    const room = this.onlineState.room;
    if (this.opponentType === 'online' && room) {
      if (room.players.p1) {
        drawMini(this.p1Canvas, room.players.p1.blueprint, 1);
      }
      if (room.players.p2) {
        drawMini(this.p2Canvas, room.players.p2.blueprint, -1);
      }
      return;
    }

    drawMini(this.p1Canvas, this.getP1Blueprint(), 1);
    drawMini(this.p2Canvas, this.getP2Blueprint(), -1);
  }
}
