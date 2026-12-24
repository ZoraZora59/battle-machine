import {
  AI_DIFFICULTIES,
  ALL_PARTS,
  CHASSIS_CATALOG,
  HULL_CATALOG,
  MAX_PART_UPGRADE_LEVEL,
  PAINT_CATALOG,
  PILOT_CATALOG,
  PRIMARY_CATALOG,
  PVE_STAGES,
  PVP_ARENAS,
  PVP_PARTY_RULES,
  PVP_RULES,
  PVP_UPGRADE_POINT_BUDGET,
  SECONDARY_CATALOG,
  UPGRADABLE_SLOTS,
  cloneBlueprint,
  createZeroUpgrades,
  extractRoomCode,
  formatUpgradeSummary,
  getAiPvpPointBudget,
  isPartUnlockedByContext,
  resolvePveBlueprint,
  resolvePvpBlueprint,
  sumUpgradePoints,
  type AiDifficulty,
  type CanvasRendererLike,
  type EmblemConfig,
  type OnlineSeat,
  type PartDef,
  type PveStageDef,
  type PveStageId,
  type PvpArenaDef,
  type PvpArenaId,
  type PvpRuleMode,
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
  onStartPve: (stageId: PveStageId, bp: VehicleBlueprint, pveDifficulty: AiDifficulty) => void;
  onStartPvp: (opts: {
    arenaId: PvpArenaId;
    opponentType: 'ai' | 'local2p';
    aiDifficulty: AiDifficulty;
    bestOf: 1 | 3;
    ruleMode: PvpRuleMode;
    p1Blueprint: VehicleBlueprint;
    p2Blueprint: VehicleBlueprint;
  }) => void;
  onOnlineCreateRoom?: (arenaId: PvpArenaId, blueprint: VehicleBlueprint, ruleMode: PvpRuleMode, bestOf: 1 | 3) => void;
  onOnlineJoinRoom?: (code: string, blueprint: VehicleBlueprint) => void;
  onOnlineLeaveRoom?: () => void;
  onOnlineSetArena?: (arenaId: PvpArenaId) => void;
  onOnlineSetRuleMode?: (ruleMode: PvpRuleMode) => void;
  onOnlineSetBestOf?: (bestOf: 1 | 3) => void;
  onOnlineSetReady?: (ready: boolean) => void;
  onOnlineUpdateBlueprint?: (blueprint: VehicleBlueprint) => void;
  onUiClick: () => void;
}

const RANDOM_PARTY_NAMES = [
  '彩虹暴龙',
  '棉花糖重坦',
  '电音飞虎',
  '派对小霸王',
  '蹦蹦铁甲',
  '糖果飓风',
  '爆米花重炮',
  '星云泡泡车',
  '闪电团子',
  '蹦迪钢牙',
] as const;

const BRIGHT_PAINT_IDS = new Set([
  'paint_hazard_amber',
  'paint_crimson_rust',
  'paint_cobalt_storm',
  'paint_arctic_camo',
  'paint_gold_champion',
  'paint_neon_cyber',
]);

function pickRandom<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)]!;
}

function buildRandomPartyBlueprint(save: SaveData, emblem?: EmblemConfig): VehicleBlueprint {
  const ctx = {
    unlockedPartIds: save.unlockedPartIds,
    clearedStageIds: save.clearedStageIds,
    pvpWins: save.pvpRecord.wins,
    sandboxAllUnlocked: save.sandboxAllUnlocked,
    unlockedAchievementIds: save.unlockedAchievementIds,
  };
  const unlocked = <T extends PartDef>(list: readonly T[]): T[] => {
    const ok = list.filter((p) => isPartUnlockedByContext(p, ctx));
    return ok.length > 0 ? ok : [list[0]!];
  };

  const hulls = unlocked(HULL_CATALOG);
  const chassis = unlocked(CHASSIS_CATALOG);
  const primaries = unlocked(PRIMARY_CATALOG);
  const secondaries = unlocked(SECONDARY_CATALOG);
  const unlockedPaints = unlocked(PAINT_CATALOG);
  const brightPaints = unlockedPaints.filter((p) => BRIGHT_PAINT_IDS.has(p.id));
  const paints = brightPaints.length > 0 ? brightPaints : unlockedPaints;
  const pilots = unlocked(PILOT_CATALOG);

  const upgrades = createZeroUpgrades();
  let remaining = PVP_UPGRADE_POINT_BUDGET;
  while (remaining > 0) {
    const slot = pickRandom(UPGRADABLE_SLOTS);
    if (upgrades[slot] < MAX_PART_UPGRADE_LEVEL) {
      upgrades[slot] += 1;
      remaining -= 1;
    }
  }

  const baseEmblem = emblem ?? save.emblems[0]!;
  return {
    id: `random_party_${Math.random().toString(36).slice(2, 8)}`,
    name: pickRandom(RANDOM_PARTY_NAMES),
    hullId: pickRandom(hulls).id,
    chassisId: pickRandom(chassis).id,
    primaryId: pickRandom(primaries).id,
    secondaryId: pickRandom(secondaries).id,
    paintId: pickRandom(paints).id,
    pilotId: pickRandom(pilots).id,
    emblem: { ...baseEmblem, pixelGrid: [...baseEmblem.pixelGrid] },
    upgrades: { ...upgrades },
    pvpUpgrades: { ...upgrades },
  };
}

function renderRuleSummaryBadges(ruleMode: PvpRuleMode): string {
  if (ruleMode === 'party') {
    return `
      <span class="bm-badge bm-badge--amber">${UI_ICONS.gift()} 空投道具</span>
      <span class="bm-badge bm-badge--cyan">${UI_ICONS.shield()} ×${PVP_PARTY_RULES.shieldCharges}</span>
    `;
  }
  return `
    <span class="bm-badge bm-badge--crimson">${UI_ICONS.ban()} 无道具</span>
    <span class="bm-badge bm-badge--cyan">${UI_ICONS.shield()} ×${PVP_RULES.shieldCharges}</span>
  `;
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

function renderDifficultyStars(level: number): string {
  const clamped = Math.max(1, Math.min(3, level));
  return `<span class="stage-stars" aria-label="难度 ${clamped} 星">${'★'.repeat(clamped)}${'☆'.repeat(3 - clamped)}</span>`;
}

function getStageFeatureTag(stage: PveStageDef): string {
  const counts = {
    ramp: 0,
    conveyor: 0,
    elevX: 0,
    elevY: 0,
    jumpPad: 0,
    bunker: 0,
    scaffold: 0,
    iceDeck: 0,
    cryoVent: 0,
    updraft: 0,
  };

  for (const zone of stage.zones) {
    for (const p of zone.platforms) {
      if (p.kind === 'ramp' || (p.yEnd !== undefined && p.yEnd !== p.y)) counts.ramp += 1;
      if (p.kind === 'conveyor' || (p.conveyorSpeed !== undefined && p.conveyorSpeed !== 0)) {
        counts.conveyor += 1;
      }
      if (p.kind === 'ice_deck' || (p.friction !== undefined && p.friction < 1)) counts.iceDeck += 1;
      if (p.motion?.axis === 'x') counts.elevX += 1;
      if (p.motion?.axis === 'y') counts.elevY += 1;
      if (p.kind === 'scaffold') counts.scaffold += 1;
    }
    counts.jumpPad += zone.jumpPads?.length ?? 0;
    for (const hz of zone.hazards) {
      if (hz.kind === 'cryo_vent') counts.cryoVent += 1;
      if (hz.kind === 'updraft_vent') counts.updraft += 1;
    }
    for (const prop of zone.props ?? []) {
      if (prop.kind === 'bunker_mg' || prop.kind === 'bunker_mortar') counts.bunker += 1;
    }
  }

  const picked: string[] = [];
  const pick = (ok: boolean, label: string) => {
    if (ok && picked.length < 2 && !picked.includes(label)) picked.push(label);
  };

  if (counts.iceDeck > 0) pick(true, '冰面');
  if (counts.updraft > 0) pick(true, '气流');
  if (counts.cryoVent > 0) pick(true, '极寒');
  if (counts.ramp >= 2) pick(true, '斜坡');
  if (counts.conveyor >= 2) pick(true, '传送带');
  if (counts.elevX >= 2) pick(true, '吊桥');

  if (picked.includes('斜坡')) pick(counts.bunker > 0, '碉堡');
  if (picked.includes('传送带')) pick(counts.elevY > 0, '升降');
  if (picked.includes('吊桥')) pick(counts.jumpPad > 0, '弹射');

  pick(counts.ramp > 0, '斜坡');
  pick(counts.conveyor > 0, '传送带');
  pick(counts.elevX > 0, '吊桥');
  pick(counts.elevY > 0, '升降');
  pick(counts.jumpPad > 0, '弹射');
  pick(counts.bunker > 0, '碉堡');
  pick(counts.scaffold > 0, '脚手架');

  return picked.join('·');
}

function renderArenaMiniMap(arena: PvpArenaDef): string {
  const w = arena.width || 1280;
  const svgH = 54;
  const scaleX = 180 / w;
  const groundSvgY = 46;
  const mapY = (y: number) => Math.max(6, Math.min(groundSvgY, groundSvgY - Math.round((arena.groundY - y) * 0.155)));

  const motionGuides: string[] = [];
  const plats = arena.platforms
    .map((p) => {
      const x1 = Math.round(p.x * scaleX);
      const pw = Math.max(10, Math.round(p.width * scaleX));
      const x2 = x1 + pw;
      const y1 = mapY(p.y);
      const y2 = mapY(p.yEnd ?? p.y);
      const isSlope = p.kind === 'ramp' || (p.yEnd !== undefined && p.yEnd !== p.y);
      const speed = p.conveyorSpeed ?? 0;
      const isConveyor = p.kind === 'conveyor' || speed !== 0;

      if (p.motion) {
        if (p.motion.axis === 'x') {
          const ampPx = Math.max(8, Math.round(p.motion.amplitude * scaleX));
          const tx1 = Math.max(9, x1 - ampPx);
          const tx2 = Math.min(171, x2 + ampPx);
          motionGuides.push(
            `<line x1="${tx1}" y1="${y1}" x2="${tx2}" y2="${y1}" stroke="${arena.accentColor}" stroke-width="1.2" stroke-dasharray="2.5 2" opacity="0.85"/>` +
              `<polygon points="${tx1 - 3},${y1} ${tx1 + 1.5},${y1 - 2.6} ${tx1 + 1.5},${y1 + 2.6}" fill="${arena.accentColor}"/>` +
              `<polygon points="${tx2 + 3},${y1} ${tx2 - 1.5},${y1 - 2.6} ${tx2 - 1.5},${y1 + 2.6}" fill="${arena.accentColor}"/>`,
          );
        } else {
          const cx = x1 + pw / 2;
          const ty1 = Math.max(8, mapY(p.y - p.motion.amplitude));
          const ty2 = Math.min(groundSvgY - 6, mapY(p.y + p.motion.amplitude));
          motionGuides.push(
            `<line x1="${cx}" y1="${ty1}" x2="${cx}" y2="${ty2}" stroke="${arena.accentColor}" stroke-width="1.2" stroke-dasharray="2.5 2" opacity="0.85"/>` +
              `<polygon points="${cx},${ty1 - 3} ${cx - 2.6},${ty1 + 1.5} ${cx + 2.6},${ty1 + 1.5}" fill="${arena.accentColor}"/>` +
              `<polygon points="${cx},${ty2 + 3} ${cx - 2.6},${ty2 - 1.5} ${cx + 2.6},${ty2 - 1.5}" fill="${arena.accentColor}"/>`,
          );
        }
      }

      if (isSlope) {
        return (
          `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#0f0b08" stroke-width="6" stroke-linecap="round"/>` +
          `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${arena.accentColor}" stroke-width="3.2" stroke-linecap="round"/>`
        );
      }

      if (isConveyor) {
        const dir = speed < 0 ? -1 : 1;
        const step = Math.max(8, pw / 3);
        const tris: string[] = [];
        for (let i = 0; i < 3; i++) {
          const cx = x1 + step * (i + 0.5);
          tris.push(
            `<polygon points="${cx + dir * 2.4},${y1} ${cx - dir * 1.8},${y1 - 2.2} ${cx - dir * 1.8},${y1 + 2.2}" fill="#ffd06b"/>`,
          );
        }
        return (
          `<rect x="${x1}" y="${y1 - 3}" width="${pw}" height="6" rx="2" fill="#2b2117" stroke="#f2a43b" stroke-width="1"/>` +
          tris.join('')
        );
      }

      if (p.kind === 'ice_deck' || (p.friction !== undefined && p.friction < 1)) {
        const glints: string[] = [];
        for (let gx = x1 + 6; gx < x2 - 4; gx += 12) {
          glints.push(
            `<line x1="${gx}" y1="${y1 - 2}" x2="${gx + 4}" y2="${y1 + 2}" stroke="#e8fbff" stroke-width="1.1" opacity="0.9"/>`,
          );
        }
        return (
          `<rect x="${x1}" y="${y1 - 2.5}" width="${pw}" height="5" rx="1.5" fill="#46b6d6" stroke="#c8f8ff" stroke-width="1"/>` +
          glints.join('')
        );
      }

      if (p.kind === 'grate') {
        return `<rect x="${x1}" y="${y1 - 2}" width="${pw}" height="4" rx="1" fill="${arena.accentColor}" stroke="#0f0b08" stroke-width="1" stroke-dasharray="4 1.2" opacity="0.92"/>`;
      }

      return `<rect x="${x1}" y="${y1 - 2}" width="${pw}" height="4" rx="1" fill="${arena.accentColor}" stroke="#0f0b08" stroke-width="1"/>`;
    })
    .join('');

  const hazards = arena.hazards
    .map((hz) => {
      const x = Math.round(hz.x * scaleX);
      const hw = Math.max(7, Math.round(hz.width * scaleX));
      const cx = x + hw / 2;
      if (hz.kind === 'steam_jet') {
        return `<rect x="${x}" y="${groundSvgY - 14}" width="${hw}" height="14" fill="#dceef5" opacity="0.5" stroke="#a6c4d1" stroke-width="0.7" stroke-dasharray="2 1.5"/>`;
      }
      if (hz.kind === 'updraft_vent') {
        return (
          `<rect x="${x}" y="${groundSvgY - 26}" width="${hw}" height="26" fill="rgba(126,238,255,0.2)" stroke="#7eeeff" stroke-width="0.8" stroke-dasharray="2 2"/>` +
          `<polyline points="${cx - 3},${groundSvgY - 8} ${cx},${groundSvgY - 12} ${cx + 3},${groundSvgY - 8}" fill="none" stroke="#b8fbff" stroke-width="1.3"/>` +
          `<polyline points="${cx - 3},${groundSvgY - 16} ${cx},${groundSvgY - 20} ${cx + 3},${groundSvgY - 16}" fill="none" stroke="#b8fbff" stroke-width="1.3"/>`
        );
      }
      if (hz.kind === 'cryo_vent') {
        return (
          `<rect x="${x}" y="${groundSvgY - 12}" width="${hw}" height="12" fill="rgba(126,230,255,0.45)" stroke="#d9faff" stroke-width="0.8"/>` +
          `<polygon points="${cx},${groundSvgY - 17} ${cx - 3},${groundSvgY - 11} ${cx + 3},${groundSvgY - 11}" fill="#9ceeff" stroke="#0f0b08" stroke-width="0.6"/>`
        );
      }
      const color =
        hz.kind === 'saw_pit' ? '#ff5745' : hz.kind === 'lava_vent' ? '#ff7a29' : '#c8f6ff';
      return `<rect x="${x}" y="${groundSvgY - 2}" width="${hw}" height="4" fill="${color}" opacity="0.92"/>`;
    })
    .join('');

  const jumpPads = (arena.jumpPads ?? [])
    .map((pad) => {
      const px = Math.round(pad.x * scaleX);
      const pw = Math.max(8, Math.round(pad.width * scaleX));
      const cx = px + pw / 2;
      const baseY = mapY(pad.y);
      return (
        `<rect x="${px}" y="${baseY - 3}" width="${pw}" height="3" rx="0.5" fill="#58e0f7" stroke="#0f0b08" stroke-width="0.8"/>` +
        `<polygon points="${cx},${baseY - 12} ${cx - 3.6},${baseY - 6} ${cx + 3.6},${baseY - 6}" fill="#58e0f7" stroke="#0f0b08" stroke-width="0.8"/>`
      );
    })
    .join('');

  const p1x = Math.round(arena.p1SpawnX * scaleX);
  const p2x = Math.round(arena.p2SpawnX * scaleX);

  return `
    <svg class="arena-minimap" viewBox="0 0 180 ${svgH}" aria-hidden="true">
      <rect x="0" y="0" width="180" height="${svgH}" fill="rgba(15,11,8,0.78)"/>
      <line x1="6" y1="${groundSvgY}" x2="174" y2="${groundSvgY}" stroke="#a99f90" stroke-width="2.4"/>
      ${motionGuides.join('')}
      ${hazards}
      ${plats}
      ${jumpPads}
      <circle cx="${p1x}" cy="${groundSvgY - 5}" r="3.5" fill="#ffd06b" stroke="#0f0b08" stroke-width="1"/>
      <circle cx="${p2x}" cy="${groundSvgY - 5}" r="3.5" fill="#58e0f7" stroke="#0f0b08" stroke-width="1"/>
    </svg>
  `;
}

function pingBadgeHtml(pingMs: number | undefined): string {
  if (typeof pingMs !== 'number' || !Number.isFinite(pingMs)) {
    return '<span class="ping-badge">--ms</span>';
  }
  const cls = pingMs >= 160 ? ' ping-badge--bad' : pingMs >= 80 ? ' ping-badge--warn' : '';
  return `<span class="ping-badge${cls}">${Math.round(pingMs)}ms</span>`;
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
  private pveDifficulty: AiDifficulty = 'normal';
  private pvpBestOf: 1 | 3 = 1;
  private pvpRuleMode: PvpRuleMode = 'party';
  private opponentType: PvpOpponentType = 'ai';
  private p2EmblemId: string;
  private p1RandomBp: VehicleBlueprint | null = null;
  private p2RandomBp: VehicleBlueprint | null = null;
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
  private lastBarStructureKey = '';
  private lastTopRowStructureKey = '';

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
    this.p2EmblemId = this.resolveValidP2EmblemId(save);

    const root = document.createElement('div');
    root.className = 'screen-layer screen-shell';
    this.element = root;

    this.buildDom();
  }

  private resolveValidP2EmblemId(save: SaveData): string {
    if (this.p2EmblemId && save.emblems.some((e) => e.id === this.p2EmblemId)) {
      return this.p2EmblemId;
    }
    return save.emblems[1]?.id ?? save.emblems[0]?.id ?? '';
  }

  private clearCopiedTimer(): void {
    if (this.copyFeedbackTimer) {
      clearTimeout(this.copyFeedbackTimer);
      this.copyFeedbackTimer = null;
    }
    this.copiedInvite = false;
  }

  enterOnlineMode(prefillCode?: string): void {
    this.opponentType = 'online';
    if (prefillCode) {
      this.joinCodeDraft = extractRoomCode(prefillCode);
    }
    this.lastTopRowStructureKey = '';
    this.lastBarStructureKey = '';
    this.renderTopRow();
    this.renderCards();
    this.renderDeployBar();
  }

  setOnlineState(next: Partial<OnlineLobbyUiState>): void {
    const prevRoom = this.onlineState.room;
    this.onlineState = { ...this.onlineState, ...next };
    const room = this.onlineState.room;

    if (prevRoom && !room) {
      this.clearCopiedTimer();
    }
    if (room) {
      this.opponentType = 'online';
      this.selectedArenaId = room.arenaId;
      if (room.ruleMode) this.pvpRuleMode = room.ruleMode;
      if (room.bestOf) this.pvpBestOf = room.bestOf;
    }

    const topKey =
      this.opponentType === 'online' && room
        ? `room_${room.code}_${room.hostSeat}_${this.onlineState.seat ?? 'none'}_${room.ruleMode ?? 'classic'}_${room.bestOf ?? 1}`
        : `mode_${this.opponentType}`;
    const barKey = this.computeDeployBarKey();

    if (topKey === this.lastTopRowStructureKey) {
      this.patchTopRowOnline();
    } else {
      this.renderTopRow();
    }

    this.patchCardsArenaState();

    if (barKey === this.lastBarStructureKey) {
      this.patchOnlineDeployBar();
    } else {
      this.renderDeployBar();
    }
  }

  getLocalBlueprint(): VehicleBlueprint {
    return this.getP1Blueprint();
  }

  private computeDeployBarKey(): string {
    if (this.mode === 'pve') return 'pve';
    if (this.opponentType !== 'online') return `pvp_${this.opponentType}`;
    const room = this.onlineState.room;
    if (!room) return 'online_join';
    return `online_room_${room.code}_${this.onlineState.seat ?? 'none'}_${room.players.p1 ? 1 : 0}_${room.players.p2 ? 1 : 0}`;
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
          <span>${isPve ? '车库' : 'DIY配点'}</span>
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
        <section class="cards-row cards-row--5" data-cards aria-label="${isPve ? '关卡选择' : '擂台选择'}"></section>
        <section class="steel-panel deploy-bar" data-deploy-bar aria-label="出战配置"></section>
      </main>
    `;

    this.muteBtn = this.element.querySelector('[data-mute]');
    const leaveAndRun = (fn: () => void) => {
      this.callbacks.onUiClick();
      if (this.onlineState.room || this.onlineState.connecting) {
        this.clearCopiedTimer();
        this.callbacks.onOnlineLeaveRoom?.();
      }
      fn();
    };
    this.element.querySelector('[data-back]')!.addEventListener('click', () => leaveAndRun(this.callbacks.onBack));
    this.element.querySelector('[data-garage]')!.addEventListener('click', () => leaveAndRun(this.callbacks.onOpenGarage));
    this.element.querySelector('[data-emblem]')!.addEventListener('click', () => leaveAndRun(this.callbacks.onOpenEmblem));
    this.muteBtn!.addEventListener('click', () => this.callbacks.onToggleMute());

    this.renderTopRow();
    this.renderCards();
    this.renderDeployBar();
  }

  private copyInviteUrl(code: string): void {
    const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${code}`;
    const markCopied = () => {
      this.copiedInvite = true;
      this.patchTopRowOnline();
      if (this.copyFeedbackTimer) clearTimeout(this.copyFeedbackTimer);
      this.copyFeedbackTimer = setTimeout(() => {
        this.copiedInvite = false;
        if (this.onlineState.room) this.patchTopRowOnline();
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
  }

  private patchTopRowOnline(): void {
    const row = this.element.querySelector('[data-top-row]');
    if (!row) return;
    const copyLabel = row.querySelector('[data-copy-label]');
    if (copyLabel) {
      copyLabel.textContent = this.copiedInvite ? '✓ 已复制' : '复制链接';
    }
  }

  private renderTopRow(): void {
    const row = this.element.querySelector('[data-top-row]')!;
    if (this.mode === 'pve') {
      this.lastTopRowStructureKey = 'pve';
      row.innerHTML = `
        <span class="bm-badge bm-badge--amber">${UI_ICONS.scrap()} ${this.save.scrap}</span>
        <span class="bm-badge bm-badge--olive">${UI_ICONS.star()} ${this.save.clearedStageIds.length}/${PVE_STAGES.length}</span>
        <div style="display:flex;gap:0.35rem;" role="group" aria-label="PVE 难度">
          <button type="button" class="bm-btn bm-btn--sm" data-pve-diff="normal" aria-pressed="${this.pveDifficulty === 'normal'}">普通</button>
          <button type="button" class="bm-btn bm-btn--sm bm-btn--orange" data-pve-diff="hard" aria-pressed="${this.pveDifficulty === 'hard'}">老兵 +35%⚙</button>
        </div>
        <div class="top-bar__spacer"></div>
        <span class="bm-badge">${UI_ICONS.door()} 暗门 · BOSS</span>
      `;
      row.querySelectorAll<HTMLButtonElement>('[data-pve-diff]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.pveDifficulty = btn.dataset.pveDiff as AiDifficulty;
          this.callbacks.onUiClick();
          this.renderTopRow();
        });
      });
      return;
    }

    const room = this.onlineState.room;
    if (this.opponentType === 'online' && room) {
      const isHost = this.onlineState.seat === room.hostSeat;
      this.lastTopRowStructureKey = `room_${room.code}_${room.hostSeat}_${this.onlineState.seat ?? 'none'}_${room.ruleMode ?? 'classic'}_${room.bestOf ?? 1}`;
      row.innerHTML = `
        <div class="online-room-controls">
          <button type="button" class="online-code-pill" data-code-copy title="点击复制邀请链接">
            <span style="font-size:0.74rem;font-weight:800;color:var(--muted-steel);">房间</span>
            <span class="online-code-pill__val" data-room-code>${escapeHtml(room.code)}</span>
          </button>
          <button type="button" class="bm-btn bm-btn--sm bm-btn--amber" data-copy-invite>
            ${UI_ICONS.copy()}
            <span data-copy-label>${this.copiedInvite ? '✓ 已复制' : '复制链接'}</span>
          </button>
          <button type="button" class="bm-btn bm-btn--sm bm-btn--crimson" data-leave-room>
            <span>离开房间</span>
          </button>
        </div>
        <div style="display:flex;gap:0.28rem;" role="group" aria-label="规则">
          <button type="button" class="bm-btn bm-btn--sm bm-btn--party" data-rule="party" aria-pressed="${this.pvpRuleMode === 'party'}" ${isHost ? '' : 'disabled'}>${UI_ICONS.gift()} 欢乐道具</button>
          <button type="button" class="bm-btn bm-btn--sm" data-rule="classic" aria-pressed="${this.pvpRuleMode === 'classic'}" ${isHost ? '' : 'disabled'}>${UI_ICONS.swords()} 经典竞技</button>
        </div>
        <div style="display:flex;gap:0.28rem;" role="group" aria-label="赛制">
          <button type="button" class="bm-btn bm-btn--sm" data-bo="1" aria-pressed="${this.pvpBestOf === 1}" ${isHost ? '' : 'disabled'}>BO1</button>
          <button type="button" class="bm-btn bm-btn--sm" data-bo="3" aria-pressed="${this.pvpBestOf === 3}" ${isHost ? '' : 'disabled'}>BO3</button>
        </div>
        <div class="top-bar__spacer"></div>
        <div style="display:flex;gap:0.35rem;flex-wrap:wrap;" aria-label="PVP 规则">
          <span class="bm-badge bm-badge--cyan">${UI_ICONS.bolt()} ${PVP_UPGRADE_POINT_BUDGET}点DIY</span>
          <span class="bm-badge bm-badge--amber">${UI_ICONS.clock()} ${PVP_RULES.timeLimitSec}s</span>
          ${renderRuleSummaryBadges(this.pvpRuleMode)}
        </div>
      `;

      row.querySelector('[data-code-copy]')!.addEventListener('click', () => this.copyInviteUrl(room.code));
      row.querySelector('[data-copy-invite]')!.addEventListener('click', () => this.copyInviteUrl(room.code));
      row.querySelector('[data-leave-room]')!.addEventListener('click', () => {
        this.callbacks.onUiClick();
        this.clearCopiedTimer();
        this.callbacks.onOnlineLeaveRoom?.();
      });
      if (isHost) {
        row.querySelectorAll<HTMLButtonElement>('[data-rule]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextRule = btn.dataset.rule === 'classic' ? 'classic' : 'party';
            if (nextRule === this.pvpRuleMode) return;
            this.pvpRuleMode = nextRule;
            this.callbacks.onUiClick();
            this.callbacks.onOnlineSetRuleMode?.(nextRule);
            this.renderTopRow();
          });
        });
        row.querySelectorAll<HTMLButtonElement>('[data-bo]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const nextBo: 1 | 3 = Number(btn.dataset.bo) === 3 ? 3 : 1;
            if (nextBo === this.pvpBestOf) return;
            this.pvpBestOf = nextBo;
            this.callbacks.onUiClick();
            this.callbacks.onOnlineSetBestOf?.(nextBo);
            this.renderTopRow();
          });
        });
      }
      return;
    }

    this.lastTopRowStructureKey = `mode_${this.opponentType}`;
    const rec = this.save.pvpRecord;
    const streakBadge =
      rec.winStreak >= 2
        ? `<span class="bm-badge bm-badge--amber">${UI_ICONS.fire()} 连胜 ${rec.winStreak}</span>`
        : '';

    row.innerHTML = `
      <div style="display:flex;gap:0.35rem;flex-wrap:wrap;" role="group" aria-label="对战类型">
        <button type="button" class="bm-btn bm-btn--sm" data-opp="ai" aria-pressed="${this.opponentType === 'ai'}">1P vs AI</button>
        <button type="button" class="bm-btn bm-btn--sm" data-opp="local2p" aria-pressed="${this.opponentType === 'local2p'}">2P 同屏</button>
        <button type="button" class="bm-btn bm-btn--sm bm-btn--online-tab${this.opponentType === 'online' ? ' is-active' : ''}" data-opp="online" aria-pressed="${this.opponentType === 'online'}">联机对战</button>
      </div>
      <div style="display:flex;gap:0.28rem;" role="group" aria-label="规则">
        <button type="button" class="bm-btn bm-btn--sm bm-btn--party" data-rule="party" aria-pressed="${this.pvpRuleMode === 'party'}">${UI_ICONS.gift()} 欢乐道具</button>
        <button type="button" class="bm-btn bm-btn--sm" data-rule="classic" aria-pressed="${this.pvpRuleMode === 'classic'}">${UI_ICONS.swords()} 经典竞技</button>
      </div>
      ${
        this.opponentType === 'ai'
          ? `<div style="display:flex;gap:0.28rem;" role="group" aria-label="AI 难度">
              ${AI_DIFFICULTIES.map((d) => {
                const labels: Record<AiDifficulty, string> = {
                  rookie: '新手',
                  easy: '简单',
                  normal: '普通',
                  hard: '困难',
                  nightmare: '噩梦',
                };
                return `<button type="button" class="bm-btn bm-btn--sm${d === 'nightmare' ? ' bm-btn--nightmare' : ''}" data-diff="${d}" aria-pressed="${this.save.aiDifficulty === d}">${labels[d]}</button>`;
              }).join('')}
            </div>`
          : ''
      }
      <div style="display:flex;gap:0.28rem;" role="group" aria-label="赛制">
        <button type="button" class="bm-btn bm-btn--sm" data-bo="1" aria-pressed="${this.pvpBestOf === 1}">BO1</button>
        <button type="button" class="bm-btn bm-btn--sm" data-bo="3" aria-pressed="${this.pvpBestOf === 3}">BO3</button>
      </div>
      <div class="top-bar__spacer"></div>
      <div style="display:flex;gap:0.35rem;flex-wrap:wrap;" aria-label="PVP 战绩与规则">
        <span class="bm-badge bm-badge--olive">${UI_ICONS.trophy()} ${rec.wins}-${rec.losses}</span>
        ${streakBadge}
        <span class="bm-badge bm-badge--cyan">${UI_ICONS.bolt()} ${PVP_UPGRADE_POINT_BUDGET}点DIY</span>
        <span class="bm-badge bm-badge--amber">${UI_ICONS.clock()} ${PVP_RULES.timeLimitSec}s</span>
        ${renderRuleSummaryBadges(this.pvpRuleMode)}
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

    row.querySelectorAll<HTMLButtonElement>('[data-rule]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextRule = btn.dataset.rule === 'classic' ? 'classic' : 'party';
        if (nextRule === this.pvpRuleMode) return;
        this.pvpRuleMode = nextRule;
        this.callbacks.onUiClick();
        this.renderTopRow();
      });
    });

    row.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const diff = btn.dataset.diff as AiDifficulty;
        this.save = this.callbacks.onSelectAiDifficulty(diff);
        this.callbacks.onUiClick();
        this.renderTopRow();
        this.renderDeployBar();
      });
    });

    row.querySelectorAll<HTMLButtonElement>('[data-bo]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.pvpBestOf = Number(btn.dataset.bo) === 3 ? 3 : 1;
        this.callbacks.onUiClick();
        this.renderTopRow();
      });
    });
  }

  private patchCardsArenaState(): void {
    if (this.mode !== 'pvp') return;
    const room = this.onlineState.room;
    const isGuestInRoom = Boolean(room && this.onlineState.seat !== room.hostSeat);
    this.element.querySelectorAll<HTMLButtonElement>('[data-arena-id]').forEach((btn) => {
      const id = btn.dataset.arenaId as PvpArenaId;
      btn.setAttribute('aria-pressed', String(this.selectedArenaId === id));
      btn.disabled = isGuestInRoom;
      btn.classList.toggle('stage-card--locked', isGuestInRoom);
    });
  }

  private renderCards(): void {
    const container = this.element.querySelector('[data-cards]')!;
    container.innerHTML = '';

    if (this.mode === 'pve') {
      for (const stage of PVE_STAGES) {
        const cleared = this.save.clearedStageIds.includes(stage.id);
        const bestTime = formatBestTime(this.save.stageBestTimes[stage.id]);
        const bestGrade = this.save.stageBestGrades?.[stage.id];
        const unlockCount = ALL_PARTS.filter(
          (p) => p.unlock.type === 'stage' && p.unlock.stageId === stage.id,
        ).length;
        const featureTag = getStageFeatureTag(stage);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'stage-card';
        btn.setAttribute('aria-pressed', String(this.selectedStageId === stage.id));
        btn.innerHTML = `
          <div class="stage-card__art" style="background:linear-gradient(150deg, ${stage.skyTint}, #18130f);border-block-end:3px solid var(--ink);">
            <img src="${stage.bgArt}" alt="${escapeHtml(stage.name)}" loading="eager" />
            <span class="bm-badge bm-badge--amber stage-card__order">0${stage.order}</span>
            ${
              cleared
                ? `<span class="bm-badge bm-badge--olive stage-card__clear">${bestGrade ? `<strong class="grade-chip grade-chip--${bestGrade}">${bestGrade}</strong>` : UI_ICONS.star()} ${bestTime}</span>`
                : ''
            }
          </div>
          <div class="stage-card__body">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:0.4rem;">
              <h2 class="stage-card__name">${escapeHtml(stage.name)}</h2>
              ${renderDifficultyStars(stage.recommendedDifficulty)}
            </div>
            <div class="stage-card__meta">
              <span class="bm-badge bm-badge--crimson">${UI_ICONS.skull()} ${escapeHtml(stage.boss.name)}</span>
              <span class="bm-badge bm-badge--amber">${UI_ICONS.scrap()} +${stage.scrapReward}</span>
              ${unlockCount > 0 ? `<span class="bm-badge ${cleared ? 'bm-badge--olive' : 'bm-badge--cyan'}">${cleared ? UI_ICONS.unlock() : UI_ICONS.lock()} 部件×${unlockCount}</span>` : ''}
              ${featureTag ? `<span class="bm-badge">${escapeHtml(featureTag)}</span>` : ''}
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
      btn.dataset.arenaId = arena.id;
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
          ${renderArenaMiniMap(arena)}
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
        this.patchCardsArenaState();
      });
      container.appendChild(btn);
    }
  }

  private patchOnlineDeployBar(): void {
    const bar = this.element.querySelector('[data-deploy-bar]');
    if (!bar) return;

    if (!this.onlineState.room) {
      const createBtn = bar.querySelector<HTMLButtonElement>('[data-create-room]');
      const joinBtn = bar.querySelector<HTMLButtonElement>('[data-join-room]');
      if (createBtn) createBtn.disabled = this.onlineState.connecting;
      if (joinBtn) joinBtn.disabled = this.onlineState.connecting;

      const statusEl = bar.querySelector<HTMLElement>('[data-online-status]');
      if (statusEl) {
        statusEl.textContent = this.onlineState.statusText;
        statusEl.hidden = !this.onlineState.statusText;
        statusEl.className = `online-status-msg${this.onlineState.isError ? ' online-status-msg--error' : ''}`;
      }
      return;
    }

    const room = this.onlineState.room;
    const mySeat = this.onlineState.seat;
    const p1Info = room.players.p1;
    const p2Info = room.players.p2;
    const myInfo = mySeat === 'p1' ? p1Info : p2Info;
    const myReady = Boolean(myInfo?.ready);
    const bothPresent = Boolean(p1Info && p2Info);
    const bothReady = Boolean(p1Info?.ready && p2Info?.ready);

    const readyBtn = bar.querySelector<HTMLButtonElement>('[data-ready-btn]');
    if (readyBtn) {
      readyBtn.disabled = !bothPresent || bothReady;
      readyBtn.className = `bm-btn ${myReady ? 'bm-btn--olive' : 'bm-btn--orange'} deploy-cta`;
      const span = readyBtn.querySelector('span');
      if (span) {
        span.textContent = bothReady ? '开战中' : myReady ? '取消准备' : bothPresent ? '准备' : '等待对手';
      }
    }

    const selfBp = bar.querySelector<HTMLSelectElement>('[data-self-bp]');
    const selfEm = bar.querySelector<HTMLSelectElement>('[data-self-em]');
    const selfRnd = bar.querySelector<HTMLButtonElement>('[data-random-self]');
    if (selfBp) selfBp.disabled = myReady;
    if (selfEm) selfEm.disabled = myReady;
    if (selfRnd) selfRnd.disabled = myReady;

    for (const seat of ['p1', 'p2'] as const) {
      const info = room.players[seat];
      const readyEl = bar.querySelector(`[data-seat-ready="${seat}"]`);
      if (readyEl && info) {
        readyEl.className = `bm-badge ${info.ready ? 'bm-badge--olive' : ''}`;
        readyEl.textContent = info.ready ? '已准备' : '待命';
      }
      const pingSlot = bar.querySelector(`[data-seat-ping="${seat}"]`);
      if (pingSlot) {
        pingSlot.innerHTML = pingBadgeHtml(room.seatPingMs?.[seat]);
      }
      if (seat !== mySeat && info) {
        const oppName = bar.querySelector(`[data-seat-name="${seat}"]`);
        const oppEm = bar.querySelector(`[data-seat-em="${seat}"]`);
        const oppBuild = bar.querySelector(`[data-seat-build="${seat}"]`);
        if (oppName) oppName.textContent = info.blueprint.name;
        if (oppEm) oppEm.textContent = info.blueprint.emblem.name;
        if (oppBuild) oppBuild.textContent = `⚡ ${sumUpgradePoints(info.blueprint.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(info.blueprint.upgrades)}`;
      }
    }
  }

  private renderDeployBar(): void {
    const bar = this.element.querySelector('[data-deploy-bar]')!;
    this.lastBarStructureKey = this.computeDeployBarKey();

    const bpOptions = (selectedId: string, randomBp: VehicleBlueprint | null = null) =>
      (randomBp
        ? `<option value="__random__" selected>${escapeHtml(randomBp.name)}</option>`
        : '') +
      this.save.blueprints
        .map(
          (bp) =>
            `<option value="${escapeHtml(bp.id)}" ${!randomBp && bp.id === selectedId ? 'selected' : ''}>${escapeHtml(bp.name)}</option>`,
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
      const resolvedP1 = this.getP1Blueprint();
      const totalLv = sumUpgradePoints(resolvedP1.upgrades);
      bar.innerHTML = `
        <div class="fighter-picker" style="flex:1;max-inline-size:560px;">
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
            <div class="deploy-build-row">
              <span class="deploy-build-chip">总Lv.${totalLv} · ${escapeHtml(formatUpgradeSummary(resolvedP1.upgrades))}</span>
              <button type="button" class="bm-btn bm-btn--amber bm-btn--sm deploy-upgrade-btn" data-quick-upgrade>强化</button>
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
        this.renderDeployBar();
      });
      bar.querySelector<HTMLSelectElement>('#pve-emblem')!.addEventListener('change', (e) => {
        this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
        this.callbacks.onUiClick();
      });
      bar.querySelector('[data-quick-upgrade]')!.addEventListener('click', () => {
        this.callbacks.onUiClick();
        this.callbacks.onOpenGarage();
      });
      bar.querySelector('[data-start]')!.addEventListener('click', () => {
        const bp = this.getP1Blueprint();
        this.callbacks.onUiClick();
        this.callbacks.onStartPve(this.selectedStageId, bp, this.pveDifficulty);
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
                <select id="online-bp" class="bm-select" style="flex:1;min-inline-size:0;">${bpOptions(this.save.activeBlueprintId, this.p1RandomBp)}</select>
                <button type="button" class="bm-btn bm-btn--sm bm-btn--party random-bp-btn" data-random-p1 aria-label="随机战车">
                  ${UI_ICONS.dice()}<span>随机</span>
                </button>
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
                maxlength="200"
                autocomplete="off"
                spellcheck="false"
                placeholder="房间码"
                value="${escapeHtml(this.joinCodeDraft)}"
                aria-label="输入 4 位房间码或粘贴邀请链接"
              />
              <button type="button" class="bm-btn bm-btn--orange" data-join-room ${this.onlineState.connecting ? 'disabled' : ''}>
                <span>加入</span>
              </button>
            </div>
            <div
              class="online-status-msg${this.onlineState.isError ? ' online-status-msg--error' : ''}"
              data-online-status
              aria-live="polite"
              ${this.onlineState.statusText ? '' : 'hidden'}
            >${escapeHtml(this.onlineState.statusText)}</div>
          </div>
        `;

        this.p1Canvas = bar.querySelector('[data-p1-mini]');
        this.p2Canvas = null;

        bar.querySelector<HTMLSelectElement>('#online-bp')!.addEventListener('change', (e) => {
          const val = (e.target as HTMLSelectElement).value;
          if (val === '__random__') return;
          this.p1RandomBp = null;
          this.save = this.callbacks.onSelectBlueprint(val);
          this.callbacks.onUiClick();
          this.renderDeployBar();
        });
        bar.querySelector('[data-random-p1]')!.addEventListener('click', () => {
          const em = this.save.emblems.find((e) => e.id === this.save.activeEmblemId);
          this.p1RandomBp = buildRandomPartyBlueprint(this.save, em);
          this.callbacks.onUiClick();
          this.renderDeployBar();
        });
        bar.querySelector<HTMLSelectElement>('#online-em')!.addEventListener('change', (e) => {
          this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
          const em = this.save.emblems.find((x) => x.id === this.save.activeEmblemId);
          if (this.p1RandomBp && em) {
            this.p1RandomBp = applyEmblem(this.p1RandomBp, em);
          }
          this.callbacks.onUiClick();
        });
        const codeInput = bar.querySelector<HTMLInputElement>('[data-join-code]')!;
        const syncCode = (raw: string) => {
          const clean = extractRoomCode(raw);
          this.joinCodeDraft = clean;
          if (codeInput.value !== clean) codeInput.value = clean;
        };
        codeInput.addEventListener('input', () => syncCode(codeInput.value));
        codeInput.addEventListener('paste', (e) => {
          const pasted = e.clipboardData?.getData('text') ?? '';
          if (pasted) {
            e.preventDefault();
            syncCode(pasted);
          }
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
          this.callbacks.onOnlineCreateRoom?.(
            this.selectedArenaId,
            this.getP1Blueprint(),
            this.pvpRuleMode,
            this.pvpBestOf,
          );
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
          ? `<span data-seat-ready="${seat}" class="bm-badge ${info.ready ? 'bm-badge--olive' : ''}" style="min-block-size:24px;padding:0 0.45rem;font-size:0.74rem;">${info.ready ? '已准备' : '待命'}</span>`
          : '';
        const hostTag =
          info && room.hostSeat === seat
            ? `<span class="bm-badge" style="min-block-size:24px;padding:0 0.4rem;font-size:0.7rem;">房主</span>`
            : '';
        const youTag = isSelf
          ? `<span class="you-tag${seat === 'p2' ? ' you-tag--p2' : ''}">你</span>`
          : '';
        const pingTag = info
          ? `<span data-seat-ping="${seat}">${pingBadgeHtml(room.seatPingMs?.[seat])}</span>`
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
          const selfResolved = this.getP1Blueprint();
          const selfChip = `⚡ ${sumUpgradePoints(selfResolved.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(selfResolved.upgrades)}`;
          return `
            <div class="fighter-picker">
              <canvas class="fighter-mini-canvas" data-${seat}-mini aria-label="${label} 战车预览"></canvas>
              <div class="fighter-picker__fields">
                <div class="fighter-picker__row">
                  <span class="bm-badge ${badgeCls}" style="min-block-size:28px;">${label}</span>
                  ${youTag}
                  ${hostTag}
                  ${readyBadge}
                  ${pingTag}
                </div>
                <div class="fighter-picker__row">
                  <select data-self-bp class="bm-select" style="flex:1;min-inline-size:0;" aria-label="切换本方战车" ${myReady ? 'disabled' : ''}>${bpOptions(this.save.activeBlueprintId, this.p1RandomBp)}</select>
                  <button type="button" class="bm-btn bm-btn--sm bm-btn--party random-bp-btn" data-random-self aria-label="随机战车" ${myReady ? 'disabled' : ''}>
                    ${UI_ICONS.dice()}<span>随机</span>
                  </button>
                </div>
                <select data-self-em class="bm-select" aria-label="切换本方徽章" ${myReady ? 'disabled' : ''}>${emblemOptions(this.save.activeEmblemId)}</select>
                <span class="deploy-build-chip" data-self-build="${seat}">${escapeHtml(selfChip)}</span>
              </div>
            </div>
          `;
        }

        const oppChip = `⚡ ${sumUpgradePoints(info.blueprint.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(info.blueprint.upgrades)}`;
        return `
          <div class="fighter-picker">
            <canvas class="fighter-mini-canvas" data-${seat}-mini aria-label="${label} 战车预览"></canvas>
            <div class="fighter-picker__fields">
              <div class="fighter-picker__row">
                <span class="bm-badge ${badgeCls}" style="min-block-size:28px;">${label}</span>
                ${hostTag}
                ${readyBadge}
                ${pingTag}
              </div>
              <div style="font-weight:900;font-size:0.95rem;" data-seat-name="${seat}">${escapeHtml(info.blueprint.name)}</div>
              <div style="font-size:0.78rem;color:var(--muted-steel);font-weight:700;" data-seat-em="${seat}">${escapeHtml(info.blueprint.emblem.name)}</div>
              <span class="deploy-build-chip" data-seat-build="${seat}">${escapeHtml(oppChip)}</span>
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
          ${!bothPresent || bothReady ? 'disabled' : ''}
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
          const val = (e.target as HTMLSelectElement).value;
          if (val === '__random__') return;
          const hadRandom = this.p1RandomBp !== null;
          this.p1RandomBp = null;
          this.save = this.callbacks.onSelectBlueprint(val);
          this.callbacks.onUiClick();
          const resolved = this.getP1Blueprint();
          if (hadRandom) {
            this.renderDeployBar();
          } else {
            const chipEl = bar.querySelector(`[data-self-build="${mySeat}"]`);
            if (chipEl) {
              chipEl.textContent = `⚡ ${sumUpgradePoints(resolved.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(resolved.upgrades)}`;
            }
          }
          this.callbacks.onOnlineUpdateBlueprint?.(resolved);
        });
      }
      const selfRandomBtn = bar.querySelector<HTMLButtonElement>('[data-random-self]');
      if (selfRandomBtn) {
        selfRandomBtn.addEventListener('click', () => {
          if (myReady) return;
          const em = this.save.emblems.find((e) => e.id === this.save.activeEmblemId);
          this.p1RandomBp = buildRandomPartyBlueprint(this.save, em);
          this.callbacks.onUiClick();
          const resolved = this.getP1Blueprint();
          if (selfBpSelect) {
            selfBpSelect.innerHTML = bpOptions(this.save.activeBlueprintId, this.p1RandomBp);
          }
          const chipEl = bar.querySelector(`[data-self-build="${mySeat}"]`);
          if (chipEl) {
            chipEl.textContent = `⚡ ${sumUpgradePoints(resolved.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(resolved.upgrades)}`;
          }
          this.callbacks.onOnlineUpdateBlueprint?.(resolved);
        });
      }
      const selfEmSelect = bar.querySelector<HTMLSelectElement>('[data-self-em]');
      if (selfEmSelect) {
        selfEmSelect.addEventListener('change', (e) => {
          this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
          const em = this.save.emblems.find((x) => x.id === this.save.activeEmblemId);
          if (this.p1RandomBp && em) {
            this.p1RandomBp = applyEmblem(this.p1RandomBp, em);
          }
          this.callbacks.onUiClick();
          this.callbacks.onOnlineUpdateBlueprint?.(this.getP1Blueprint());
        });
      }
      bar.querySelector('[data-ready-btn]')!.addEventListener('click', () => {
        if (!bothPresent) return;
        this.callbacks.onUiClick();
        this.callbacks.onOnlineSetReady?.(!myReady);
      });
      return;
    }

    this.p2EmblemId = this.resolveValidP2EmblemId(this.save);
    const p1Resolved = this.getP1Blueprint();
    const p2Resolved = this.getP2Blueprint();
    const p1Chip = `⚡ ${sumUpgradePoints(p1Resolved.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(p1Resolved.upgrades)}`;
    const aiPts = getAiPvpPointBudget(this.save.aiDifficulty);
    const p2Chip =
      this.opponentType === 'ai'
        ? this.save.aiDifficulty === 'nightmare'
          ? `AI ${aiPts}点 ★`
          : `AI ${aiPts}点`
        : `⚡ ${sumUpgradePoints(p2Resolved.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(p2Resolved.upgrades)}`;
    bar.innerHTML = `
      <div class="fighter-pickers">
        <div class="fighter-picker">
          <canvas class="fighter-mini-canvas" data-p1-mini aria-label="P1 战车预览"></canvas>
          <div class="fighter-picker__fields">
            <div class="fighter-picker__row">
              <span class="bm-badge bm-badge--amber" style="min-block-size:28px;">P1</span>
              <label for="pvp-p1-bp" class="visually-hidden">P1 战车</label>
              <select id="pvp-p1-bp" class="bm-select" style="flex:1;min-inline-size:0;">${bpOptions(this.save.activeBlueprintId, this.p1RandomBp)}</select>
              <button type="button" class="bm-btn bm-btn--sm bm-btn--party random-bp-btn" data-random-p1 aria-label="P1 随机战车">
                ${UI_ICONS.dice()}<span>随机</span>
              </button>
            </div>
            <label for="pvp-p1-em" class="visually-hidden">P1 徽章</label>
            <select id="pvp-p1-em" class="bm-select">${emblemOptions(this.save.activeEmblemId)}</select>
            <span class="deploy-build-chip" data-p1-build>${escapeHtml(p1Chip)}</span>
          </div>
        </div>

        <div class="fighter-picker">
          <canvas class="fighter-mini-canvas" data-p2-mini aria-label="P2 战车预览"></canvas>
          <div class="fighter-picker__fields">
            <div class="fighter-picker__row">
              <span class="bm-badge bm-badge--cyan" style="min-block-size:28px;">${this.opponentType === 'ai' ? 'AI' : 'P2'}</span>
              <label for="pvp-p2-bp" class="visually-hidden">P2 战车</label>
              <select id="pvp-p2-bp" class="bm-select" style="flex:1;min-inline-size:0;">${bpOptions(this.save.p2BlueprintId, this.p2RandomBp)}</select>
              <button type="button" class="bm-btn bm-btn--sm bm-btn--party random-bp-btn" data-random-p2 aria-label="P2 随机战车">
                ${UI_ICONS.dice()}<span>随机</span>
              </button>
            </div>
            <label for="pvp-p2-em" class="visually-hidden">P2 徽章</label>
            <select id="pvp-p2-em" class="bm-select">${emblemOptions(this.p2EmblemId)}</select>
            <span class="deploy-build-chip" data-p2-build>${escapeHtml(p2Chip)}</span>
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
      const val = (e.target as HTMLSelectElement).value;
      if (val === '__random__') return;
      const hadRandom = this.p1RandomBp !== null;
      this.p1RandomBp = null;
      this.save = this.callbacks.onSelectBlueprint(val);
      this.callbacks.onUiClick();
      if (hadRandom) {
        this.renderDeployBar();
        return;
      }
      const nextP1 = this.getP1Blueprint();
      const chip = bar.querySelector('[data-p1-build]');
      if (chip) {
        chip.textContent = `⚡ ${sumUpgradePoints(nextP1.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(nextP1.upgrades)}`;
      }
    });
    bar.querySelector('[data-random-p1]')!.addEventListener('click', () => {
      const em = this.save.emblems.find((e) => e.id === this.save.activeEmblemId);
      this.p1RandomBp = buildRandomPartyBlueprint(this.save, em);
      this.callbacks.onUiClick();
      this.renderDeployBar();
    });
    bar.querySelector<HTMLSelectElement>('#pvp-p1-em')!.addEventListener('change', (e) => {
      this.save = this.callbacks.onSelectEmblem((e.target as HTMLSelectElement).value);
      const em = this.save.emblems.find((x) => x.id === this.save.activeEmblemId);
      if (this.p1RandomBp && em) {
        this.p1RandomBp = applyEmblem(this.p1RandomBp, em);
      }
      this.callbacks.onUiClick();
    });
    bar.querySelector<HTMLSelectElement>('#pvp-p2-bp')!.addEventListener('change', (e) => {
      const val = (e.target as HTMLSelectElement).value;
      if (val === '__random__') return;
      const hadRandom = this.p2RandomBp !== null;
      this.p2RandomBp = null;
      this.save = this.callbacks.onSelectP2Blueprint(val);
      this.callbacks.onUiClick();
      if (hadRandom) {
        this.renderDeployBar();
        return;
      }
      const nextP2 = this.getP2Blueprint();
      const chip = bar.querySelector('[data-p2-build]');
      if (chip && this.opponentType !== 'ai') {
        chip.textContent = `⚡ ${sumUpgradePoints(nextP2.upgrades)}/${PVP_UPGRADE_POINT_BUDGET} · ${formatUpgradeSummary(nextP2.upgrades)}`;
      }
    });
    bar.querySelector('[data-random-p2]')!.addEventListener('click', () => {
      const validId = this.resolveValidP2EmblemId(this.save);
      const em = this.save.emblems.find((e) => e.id === validId);
      this.p2RandomBp = buildRandomPartyBlueprint(this.save, em);
      this.callbacks.onUiClick();
      this.renderDeployBar();
    });
    bar.querySelector<HTMLSelectElement>('#pvp-p2-em')!.addEventListener('change', (e) => {
      this.p2EmblemId = (e.target as HTMLSelectElement).value;
      const em = this.save.emblems.find((x) => x.id === this.p2EmblemId);
      if (this.p2RandomBp && em) {
        this.p2RandomBp = applyEmblem(this.p2RandomBp, em);
      }
      this.callbacks.onUiClick();
    });
    bar.querySelector('[data-start]')!.addEventListener('click', () => {
      this.callbacks.onUiClick();
      this.callbacks.onStartPvp({
        arenaId: this.selectedArenaId,
        opponentType: this.opponentType === 'local2p' ? 'local2p' : 'ai',
        aiDifficulty: this.save.aiDifficulty,
        bestOf: this.pvpBestOf,
        ruleMode: this.pvpRuleMode,
        p1Blueprint: this.getP1Blueprint(),
        p2Blueprint: this.getP2Blueprint(),
      });
    });
  }

  private getP1Blueprint(): VehicleBlueprint {
    const em = this.save.emblems.find((e) => e.id === this.save.activeEmblemId);
    if (this.mode === 'pvp' && this.p1RandomBp) {
      return resolvePvpBlueprint(applyEmblem(this.p1RandomBp, em));
    }
    const bp =
      this.save.blueprints.find((b) => b.id === this.save.activeBlueprintId) ??
      this.save.blueprints[0]!;
    const withEmblem = applyEmblem(bp, em);
    return this.mode === 'pve'
      ? resolvePveBlueprint(withEmblem, this.save.partUpgrades)
      : resolvePvpBlueprint(withEmblem);
  }

  private getP2Blueprint(): VehicleBlueprint {
    const validId = this.resolveValidP2EmblemId(this.save);
    const em = this.save.emblems.find((e) => e.id === validId);
    if (this.mode === 'pvp' && this.p2RandomBp) {
      return resolvePvpBlueprint(applyEmblem(this.p2RandomBp, em));
    }
    const bp =
      this.save.blueprints.find((b) => b.id === this.save.p2BlueprintId) ??
      this.save.blueprints[1] ??
      this.save.blueprints[0]!;
    const withEmblem = applyEmblem(bp, em);
    return this.mode === 'pve'
      ? resolvePveBlueprint(withEmblem, this.save.partUpgrades)
      : resolvePvpBlueprint(withEmblem);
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
    this.p2EmblemId = this.resolveValidP2EmblemId(save);
    this.updateMute(muted);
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
