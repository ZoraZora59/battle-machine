import type { StorageAdapterLike } from './contracts';
import { sanitizeBlueprint, sanitizeEmblem } from './netProtocol';
import {
  PRESET_BLUEPRINTS,
  PRESET_EMBLEMS,
  cloneBlueprint,
  getDefaultUnlockedPartIds,
  getPartById,
  getPartUnlockCost,
  isPartUnlockedByContext,
} from './partsCatalog';
import {
  ACHIEVEMENTS,
  ACTIVE_CONTRACT_SLOTS,
  createDefaultCareerStats,
  createDefaultPreferences,
  createInitialContracts,
  evaluateProgressionUpdate,
  getAchievementById,
  getContractTemplateById,
  getPilotLevelInfo,
  rollNextContract,
  syncAchievements,
} from './progression';
import {
  AI_DIFFICULTIES,
  PVP_UPGRADE_POINT_BUDGET,
  clampLevel,
  clampUpgradeBudget,
  getNextUpgradeCost,
  isUpgradablePartId,
} from './upgrades';
import {
  SAVE_VERSION,
  type AiDifficulty,
  type BossRushGrade,
  type CareerStats,
  type ContractProgress,
  type EmblemConfig,
  type ProgressionReport,
  type ProgressionRewardResult,
  type PveStageId,
  type SaveData,
  type UpgradablePartId,
  type UserPreferences,
  type VehicleBlueprint,
  type VehicleUpgradeLevels,
} from './types';

export const SAVE_STORAGE_KEY = 'battle_machine_save_v1';

class MemoryStorageAdapter implements StorageAdapterLike {
  private readonly store = new Map<string, string>();

  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }
}

function getDefaultAdapter(): StorageAdapterLike {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      const probeKey = '__bm_probe__';
      window.localStorage.setItem(probeKey, '1');
      window.localStorage.removeItem(probeKey);
      return window.localStorage;
    }
  } catch {
    // Fallback to in-memory store when storage is unavailable or blocked.
  }
  return new MemoryStorageAdapter();
}

function cloneEmblem(emblem: EmblemConfig): EmblemConfig {
  return {
    ...emblem,
    pixelGrid: [...emblem.pixelGrid],
  };
}

function cloneSave(save: SaveData): SaveData {
  return {
    ...save,
    unlockedPartIds: [...save.unlockedPartIds],
    partUpgrades: { ...(save.partUpgrades ?? {}) },
    blueprints: save.blueprints.map(cloneBlueprint),
    emblems: save.emblems.map(cloneEmblem),
    clearedStageIds: [...save.clearedStageIds],
    stageBestTimes: { ...save.stageBestTimes },
    stageBestGrades: { ...(save.stageBestGrades ?? {}) },
    stageBestScores: { ...(save.stageBestScores ?? {}) },
    pvpRecord: { ...save.pvpRecord },
    unlockedAchievementIds: [...(save.unlockedAchievementIds ?? [])],
    claimedAchievementIds: [...(save.claimedAchievementIds ?? [])],
    activeContracts: (save.activeContracts ?? []).map((c) => ({ ...c })),
    dailyCompletedDates: [...(save.dailyCompletedDates ?? [])],
    dailyBestScores: { ...(save.dailyBestScores ?? {}) },
    careerStats: { ...(save.careerStats ?? createDefaultCareerStats()) },
    preferences: { ...(save.preferences ?? createDefaultPreferences()) },
  };
}

const VALID_STAGE_IDS = new Set<string>(['ruins', 'foundry', 'fortress', 'glacier', 'orbital']);
const VALID_ACHIEVEMENT_IDS = new Set<string>(ACHIEVEMENTS.map((a) => a.id));
const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const GRADE_RANK: Readonly<Record<'S' | 'A' | 'B' | 'C', number>> = {
  S: 4,
  A: 3,
  B: 2,
  C: 1,
};
const BOSS_RUSH_GRADE_RANK: Readonly<Record<BossRushGrade, number>> = {
  'S+': 5,
  S: 4,
  A: 3,
  B: 2,
  C: 1,
};

function nonNegInt(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function buildUniqueBlueprintName(baseName: string, existingNames: Set<string>): string {
  const trimmed = baseName.trim() || '自定义战车';
  const root = trimmed.replace(/\s+#\d+$/, '').trim() || trimmed;
  let suffix = 2;
  while (existingNames.has(`${root} #${suffix}`)) {
    suffix += 1;
  }
  return `${root} #${suffix}`;
}

export function createDefaultSaveData(now: number = Date.now()): SaveData {
  const blueprints = PRESET_BLUEPRINTS.map(cloneBlueprint);
  const emblems = PRESET_EMBLEMS.map(cloneEmblem);

  return {
    version: SAVE_VERSION,
    scrap: 240,
    unlockedPartIds: getDefaultUnlockedPartIds(),
    partUpgrades: {},
    blueprints,
    activeBlueprintId: blueprints[0]?.id ?? 'preset_iron_reaper',
    p2BlueprintId: blueprints[1]?.id ?? 'preset_sand_viper',
    emblems,
    activeEmblemId: emblems[0]?.id ?? 'emblem_iron_gear',
    clearedStageIds: [],
    stageBestTimes: {},
    stageBestGrades: {},
    stageBestScores: {},
    pvpRecord: {
      wins: 0,
      losses: 0,
      draws: 0,
      winStreak: 0,
      bestStreak: 0,
    },
    sandboxAllUnlocked: false,
    muted: false,
    bgmVolume: 0.55,
    sfxVolume: 0.8,
    aiDifficulty: 'normal',
    lastUpdatedAt: now,
    tutorialCompleted: false,
    pilotXp: 0,
    pilotLevel: 1,
    unlockedAchievementIds: [],
    claimedAchievementIds: [],
    activeContracts: createInitialContracts(now),
    completedContractCount: 0,
    endlessBestWave: 0,
    endlessBestScore: 0,
    dailyCompletedDates: [],
    dailyBestScores: {},
    careerStats: createDefaultCareerStats(),
    preferences: createDefaultPreferences(),
  };
}

function sanitizeCareerStats(raw: unknown): CareerStats {
  const base = createDefaultCareerStats();
  if (!raw || typeof raw !== 'object') return base;
  const src = raw as Partial<CareerStats>;
  return {
    totalKills: nonNegInt(src.totalKills),
    totalBossKills: nonNegInt(src.totalBossKills),
    totalDamageDealt: nonNegInt(src.totalDamageDealt),
    totalMatchesPlayed: nonNegInt(src.totalMatchesPlayed),
    totalPveClears: nonNegInt(src.totalPveClears),
    totalPvpWins: nonNegInt(src.totalPvpWins),
    totalCratesBroken: nonNegInt(src.totalCratesBroken),
    totalSecretDoorsUsed: nonNegInt(src.totalSecretDoorsUsed),
    totalOverdrivesUsed: nonNegInt(src.totalOverdrivesUsed),
    totalPerfectParries: nonNegInt(src.totalPerfectParries),
    totalFlips: nonNegInt(src.totalFlips),
    totalElitesKilled: nonNegInt(src.totalElitesKilled),
    totalChipsPicked: nonNegInt(src.totalChipsPicked),
    maxComboEver: nonNegInt(src.maxComboEver),
    totalScrapEarned: nonNegInt(src.totalScrapEarned),
  };
}

function sanitizePreferences(raw: unknown): UserPreferences {
  const base = createDefaultPreferences();
  if (!raw || typeof raw !== 'object') return base;
  const src = raw as Partial<UserPreferences>;
  return {
    screenShake: typeof src.screenShake === 'boolean' ? src.screenShake : base.screenShake,
    reducedFlash: typeof src.reducedFlash === 'boolean' ? src.reducedFlash : base.reducedFlash,
    showDpsMeter: typeof src.showDpsMeter === 'boolean' ? src.showDpsMeter : base.showDpsMeter,
  };
}

function sanitizeContracts(raw: unknown, seed: number): ContractProgress[] {
  const list: ContractProgress[] = [];
  const seenTemplate = new Set<string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const src = item as Partial<ContractProgress>;
      if (typeof src.templateId !== 'string') continue;
      const tpl = getContractTemplateById(src.templateId);
      if (!tpl || seenTemplate.has(tpl.id)) continue;
      seenTemplate.add(tpl.id);
      const current = Math.min(tpl.target, nonNegInt(src.current));
      const completed = Boolean(src.completed) || current >= tpl.target;
      const claimed = completed && Boolean(src.claimed);
      list.push({
        id: typeof src.id === 'string' && src.id.trim() ? src.id.trim() : `${tpl.id}_restored`,
        templateId: tpl.id,
        title: tpl.title,
        chip: tpl.chip,
        metric: tpl.metric,
        current,
        target: tpl.target,
        rewardScrap: tpl.rewardScrap,
        rewardXp: tpl.rewardXp,
        icon: tpl.icon,
        completed,
        claimed,
      });
      if (list.length >= ACTIVE_CONTRACT_SLOTS) break;
    }
  }
  while (list.length < ACTIVE_CONTRACT_SLOTS) {
    const next = rollNextContract(Array.from(seenTemplate), seed + list.length * 7919);
    seenTemplate.add(next.templateId);
    list.push(next);
  }
  return list;
}

function mergeWithDefaults(raw: unknown): SaveData {
  const defaults = createDefaultSaveData();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }
  const obj = raw as Partial<SaveData>;

  const unlockedSet = new Set<string>(defaults.unlockedPartIds);
  if (Array.isArray(obj.unlockedPartIds)) {
    for (const id of obj.unlockedPartIds) {
      if (typeof id === 'string') unlockedSet.add(id);
    }
  }

  const partUpgrades: Partial<Record<UpgradablePartId, number>> = {};
  if (obj.partUpgrades && typeof obj.partUpgrades === 'object') {
    for (const [k, v] of Object.entries(obj.partUpgrades)) {
      if (!isUpgradablePartId(k)) continue;
      const lv = clampLevel(v);
      if (lv > 0) partUpgrades[k] = lv;
    }
  }

  const presetBpMap = new Map<string, VehicleBlueprint>(
    PRESET_BLUEPRINTS.map((bp) => [bp.id, cloneBlueprint(bp)]),
  );
  const blueprints: VehicleBlueprint[] = [];
  const seenBp = new Set<string>();
  if (Array.isArray(obj.blueprints)) {
    for (const bp of obj.blueprints) {
      if (!bp || typeof bp !== 'object') continue;
      const rawId = (bp as { id?: unknown }).id;
      if (typeof rawId !== 'string' || !rawId.trim() || seenBp.has(rawId.trim())) {
        continue;
      }
      const presetFallback = presetBpMap.get(rawId.trim());
      const sanitized = sanitizeBlueprint(bp, presetFallback);
      if (seenBp.has(sanitized.id)) continue;
      seenBp.add(sanitized.id);
      const rawUpdatedAt = (bp as { updatedAt?: unknown }).updatedAt;
      const cleaned: VehicleBlueprint = {
        ...sanitized,
        isPreset: presetBpMap.has(sanitized.id),
        ...(typeof rawUpdatedAt === 'number' && Number.isFinite(rawUpdatedAt) && rawUpdatedAt > 0
          ? { updatedAt: rawUpdatedAt }
          : {}),
      };
      blueprints.push(cleaned);
    }
  }
  for (const [id, preset] of presetBpMap.entries()) {
    if (!seenBp.has(id)) {
      blueprints.unshift(preset);
    }
  }

  const emblems: EmblemConfig[] = [];
  const seenEmblem = new Set<string>();
  const defaultEmblemFallback = PRESET_EMBLEMS[0]!;
  if (Array.isArray(obj.emblems)) {
    for (const em of obj.emblems) {
      if (!em || typeof em !== 'object') continue;
      const rawId = (em as { id?: unknown }).id;
      if (typeof rawId !== 'string' || !rawId.trim() || seenEmblem.has(rawId.trim())) {
        continue;
      }
      const presetEmblem = PRESET_EMBLEMS.find((p) => p.id === rawId.trim());
      const sanitized = sanitizeEmblem(em, presetEmblem ?? defaultEmblemFallback);
      if (seenEmblem.has(sanitized.id)) continue;
      seenEmblem.add(sanitized.id);
      emblems.push(sanitized);
    }
  }
  for (const preset of PRESET_EMBLEMS) {
    if (!seenEmblem.has(preset.id)) {
      emblems.unshift(cloneEmblem(preset));
    }
  }

  const clearedStageIds = Array.isArray(obj.clearedStageIds)
    ? obj.clearedStageIds.filter((id): id is PveStageId => typeof id === 'string' && VALID_STAGE_IDS.has(id))
    : [];

  const stageBestTimes: Partial<Record<PveStageId, number>> = {};
  if (obj.stageBestTimes && typeof obj.stageBestTimes === 'object') {
    for (const [k, v] of Object.entries(obj.stageBestTimes)) {
      if (VALID_STAGE_IDS.has(k) && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        stageBestTimes[k as PveStageId] = Math.round(v * 10) / 10;
      }
    }
  }

  const stageBestGrades: Partial<Record<PveStageId, 'S' | 'A' | 'B' | 'C'>> = {};
  if (obj.stageBestGrades && typeof obj.stageBestGrades === 'object') {
    for (const [k, v] of Object.entries(obj.stageBestGrades)) {
      if (VALID_STAGE_IDS.has(k) && typeof v === 'string' && v in GRADE_RANK) {
        stageBestGrades[k as PveStageId] = v as 'S' | 'A' | 'B' | 'C';
      }
    }
  }

  const stageBestScores: Partial<Record<PveStageId, number>> = {};
  if (obj.stageBestScores && typeof obj.stageBestScores === 'object') {
    for (const [k, v] of Object.entries(obj.stageBestScores)) {
      if (VALID_STAGE_IDS.has(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        stageBestScores[k as PveStageId] = Math.round(v);
      }
    }
  }

  const activeBlueprintId =
    typeof obj.activeBlueprintId === 'string' &&
    blueprints.some((bp) => bp.id === obj.activeBlueprintId)
      ? obj.activeBlueprintId
      : defaults.activeBlueprintId;

  const p2BlueprintId =
    typeof obj.p2BlueprintId === 'string' && blueprints.some((bp) => bp.id === obj.p2BlueprintId)
      ? obj.p2BlueprintId
      : defaults.p2BlueprintId;

  const activeEmblemId =
    typeof obj.activeEmblemId === 'string' && emblems.some((em) => em.id === obj.activeEmblemId)
      ? obj.activeEmblemId
      : defaults.activeEmblemId;

  const clampedVol = (v: unknown, fallback: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : fallback;

  const aiDifficulty: AiDifficulty =
    typeof obj.aiDifficulty === 'string' && AI_DIFFICULTIES.includes(obj.aiDifficulty as AiDifficulty)
      ? (obj.aiDifficulty as AiDifficulty)
      : defaults.aiDifficulty;

  const pilotXp = nonNegInt(obj.pilotXp);
  const pilotLevel = getPilotLevelInfo(pilotXp).level;

  const unlockedAchievementIds = Array.isArray(obj.unlockedAchievementIds)
    ? Array.from(
        new Set(
          obj.unlockedAchievementIds.filter(
            (id): id is string => typeof id === 'string' && VALID_ACHIEVEMENT_IDS.has(id),
          ),
        ),
      )
    : [];
  const unlockedAchSet = new Set(unlockedAchievementIds);
  const claimedAchievementIds = Array.isArray(obj.claimedAchievementIds)
    ? Array.from(
        new Set(
          obj.claimedAchievementIds.filter(
            (id): id is string => typeof id === 'string' && unlockedAchSet.has(id),
          ),
        ),
      )
    : [];

  const lastUpdatedAt = typeof obj.lastUpdatedAt === 'number' && Number.isFinite(obj.lastUpdatedAt)
    ? obj.lastUpdatedAt
    : Date.now();
  const activeContracts = sanitizeContracts(obj.activeContracts, lastUpdatedAt);

  const dailyCompletedDates = Array.isArray(obj.dailyCompletedDates)
    ? Array.from(
        new Set(
          obj.dailyCompletedDates.filter(
            (d): d is string => typeof d === 'string' && DATE_KEY_RE.test(d),
          ),
        ),
      )
    : [];

  const dailyBestScores: Record<string, number> = {};
  if (obj.dailyBestScores && typeof obj.dailyBestScores === 'object') {
    for (const [k, v] of Object.entries(obj.dailyBestScores)) {
      if (DATE_KEY_RE.test(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0) {
        dailyBestScores[k] = Math.round(v);
      }
    }
  }

  const bossRushBestTime =
    typeof obj.bossRushBestTime === 'number' && Number.isFinite(obj.bossRushBestTime) && obj.bossRushBestTime > 0
      ? Math.round(obj.bossRushBestTime * 10) / 10
      : undefined;
  const bossRushBestGrade =
    typeof obj.bossRushBestGrade === 'string' && obj.bossRushBestGrade in BOSS_RUSH_GRADE_RANK
      ? (obj.bossRushBestGrade as BossRushGrade)
      : undefined;

  return {
    version: SAVE_VERSION,
    scrap: typeof obj.scrap === 'number' && Number.isFinite(obj.scrap) ? Math.max(0, Math.floor(obj.scrap)) : defaults.scrap,
    unlockedPartIds: Array.from(unlockedSet),
    partUpgrades,
    blueprints,
    activeBlueprintId,
    p2BlueprintId,
    emblems,
    activeEmblemId,
    clearedStageIds: Array.from(new Set(clearedStageIds)),
    stageBestTimes,
    stageBestGrades,
    stageBestScores,
    pvpRecord:
      obj.pvpRecord && typeof obj.pvpRecord === 'object'
        ? {
            wins: nonNegInt(obj.pvpRecord.wins),
            losses: nonNegInt(obj.pvpRecord.losses),
            draws: nonNegInt(obj.pvpRecord.draws),
            winStreak: nonNegInt(obj.pvpRecord.winStreak),
            bestStreak: nonNegInt(obj.pvpRecord.bestStreak),
          }
        : defaults.pvpRecord,
    sandboxAllUnlocked: Boolean(obj.sandboxAllUnlocked),
    muted: Boolean(obj.muted),
    bgmVolume: clampedVol(obj.bgmVolume, defaults.bgmVolume),
    sfxVolume: clampedVol(obj.sfxVolume, defaults.sfxVolume),
    aiDifficulty,
    lastUpdatedAt,
    tutorialCompleted: Boolean(obj.tutorialCompleted),
    pilotXp,
    pilotLevel,
    unlockedAchievementIds,
    claimedAchievementIds,
    activeContracts,
    completedContractCount: nonNegInt(obj.completedContractCount),
    endlessBestWave: nonNegInt(obj.endlessBestWave),
    endlessBestScore: nonNegInt(obj.endlessBestScore),
    ...(bossRushBestTime !== undefined ? { bossRushBestTime } : {}),
    ...(bossRushBestGrade !== undefined ? { bossRushBestGrade } : {}),
    dailyCompletedDates,
    dailyBestScores,
    careerStats: sanitizeCareerStats(obj.careerStats),
    preferences: sanitizePreferences(obj.preferences),
  };
}

export interface StorageManager {
  load(): SaveData;
  save(data: SaveData): SaveData;
  reset(): SaveData;
  listBlueprints(): VehicleBlueprint[];
  getBlueprint(id: string): VehicleBlueprint | undefined;
  getActiveBlueprint(): VehicleBlueprint;
  getP2Blueprint(): VehicleBlueprint;
  saveBlueprint(blueprint: VehicleBlueprint): SaveData;
  duplicateBlueprint(id: string, newName?: string): VehicleBlueprint | null;
  deleteBlueprint(id: string): { ok: boolean; save: SaveData };
  setActiveBlueprint(id: string): SaveData;
  setP2Blueprint(id: string): SaveData;
  listEmblems(): EmblemConfig[];
  getEmblem(id: string): EmblemConfig | undefined;
  getActiveEmblem(): EmblemConfig;
  saveEmblem(emblem: EmblemConfig): SaveData;
  deleteEmblem(id: string): { ok: boolean; save: SaveData };
  setActiveEmblem(id: string): SaveData;
  addScrap(amount: number): SaveData;
  isPartUnlocked(partId: string): boolean;
  unlockPart(partId: string, overrideCost?: number): { ok: boolean; reason?: 'not_found' | 'already_unlocked' | 'insufficient_scrap'; save: SaveData };
  getPartLevel(partId: UpgradablePartId): number;
  upgradePart(partId: UpgradablePartId): { ok: boolean; reason?: 'invalid_part' | 'locked' | 'max_level' | 'insufficient_scrap'; level: number; save: SaveData };
  setPartLevelSandbox(partId: UpgradablePartId, level: number): SaveData;
  updateBlueprintPvpUpgrades(blueprintId: string, pvpUpgrades: VehicleUpgradeLevels): { blueprintId: string; save: SaveData };
  setSandboxAllUnlocked(enabled: boolean): SaveData;
  recordStageClear(
    stageId: PveStageId,
    durationSec: number,
    scrapEarned: number,
    grade?: 'S' | 'A' | 'B' | 'C',
    score?: number,
  ): SaveData;
  recordPvpResult(outcome: 'win' | 'loss' | 'draw', scrapEarned?: number): SaveData;
  setMuted(muted: boolean): SaveData;
  setVolumes(bgmVolume: number, sfxVolume: number): SaveData;
  setAiDifficulty(difficulty: AiDifficulty): SaveData;
  completeTutorial(): SaveData;
  applyMatchProgression(report: ProgressionReport): ProgressionRewardResult;
  claimAchievement(id: string): {
    ok: boolean;
    rewardScrap: number;
    rewardXp: number;
    leveledUp: boolean;
    save: SaveData;
  };
  claimContract(id: string): {
    ok: boolean;
    rewardScrap: number;
    rewardXp: number;
    leveledUp: boolean;
    replacement?: ContractProgress;
    save: SaveData;
  };
  recordEndlessRun(wave: number, score: number, scrap: number): SaveData;
  recordBossRushClear(durationSec: number, grade: BossRushGrade, scrap: number): SaveData;
  recordDailyCompletion(dateKey: string, score: number, scrap: number): SaveData;
  setPreferences(partial: Partial<UserPreferences>): SaveData;
  getHasPendingRewards(): boolean;
  getPendingRewardCount(): number;
}

export function createStorageManager(
  adapter: StorageAdapterLike = getDefaultAdapter(),
  storageKey: string = SAVE_STORAGE_KEY,
): StorageManager {
  let cache: SaveData | null = null;

  const read = (): SaveData => {
    if (cache) return cloneSave(cache);
    try {
      const raw = adapter.getItem(storageKey);
      if (!raw) {
        cache = createDefaultSaveData();
        return cloneSave(cache);
      }
      const parsed: unknown = JSON.parse(raw);
      cache = mergeWithDefaults(parsed);
      return cloneSave(cache);
    } catch {
      cache = createDefaultSaveData();
      return cloneSave(cache);
    }
  };

  const write = (data: SaveData): SaveData => {
    const normalized = mergeWithDefaults({ ...data, lastUpdatedAt: Date.now() });
    cache = normalized;
    try {
      adapter.setItem(storageKey, JSON.stringify(normalized));
    } catch {
      // Keep in-memory cache intact if quota is exceeded.
    }
    return cloneSave(normalized);
  };

  const presetBlueprintIds = new Set<string>(PRESET_BLUEPRINTS.map((b) => b.id));
  const presetEmblemIds = new Set<string>(PRESET_EMBLEMS.map((e) => e.id));

  return {
    load: read,
    save: write,
    reset() {
      try {
        adapter.removeItem(storageKey);
      } catch {
        // Ignore storage errors.
      }
      return write(createDefaultSaveData());
    },
    listBlueprints() {
      return read().blueprints;
    },
    getBlueprint(id) {
      return read().blueprints.find((bp) => bp.id === id);
    },
    getActiveBlueprint() {
      const data = read();
      return (
        data.blueprints.find((bp) => bp.id === data.activeBlueprintId) ??
        data.blueprints[0] ??
        cloneBlueprint(PRESET_BLUEPRINTS[0]!)
      );
    },
    getP2Blueprint() {
      const data = read();
      return (
        data.blueprints.find((bp) => bp.id === data.p2BlueprintId) ??
        data.blueprints[1] ??
        data.blueprints[0] ??
        cloneBlueprint(PRESET_BLUEPRINTS[1]!)
      );
    },
    saveBlueprint(blueprint) {
      const data = read();
      const sanitized = sanitizeBlueprint(blueprint);
      const existing = data.blueprints.find((bp) => bp.id === sanitized.id);
      const isProtectedPreset =
        presetBlueprintIds.has(sanitized.id) ||
        Boolean(blueprint.isPreset) ||
        Boolean(existing?.isPreset);

      if (isProtectedPreset) {
        const existingNames = new Set(data.blueprints.map((bp) => bp.name));
        const copy: VehicleBlueprint = {
          ...sanitized,
          id: `custom_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
          name: buildUniqueBlueprintName(sanitized.name, existingNames),
          isPreset: false,
          updatedAt: Date.now(),
        };
        data.blueprints.push(copy);
        data.activeBlueprintId = copy.id;
        return write(data);
      }

      const copy: VehicleBlueprint = {
        ...sanitized,
        isPreset: false,
        updatedAt: Date.now(),
      };
      const idx = data.blueprints.findIndex((bp) => bp.id === copy.id);
      if (idx >= 0) {
        data.blueprints[idx] = copy;
      } else {
        data.blueprints.push(copy);
      }
      data.activeBlueprintId = copy.id;
      return write(data);
    },
    duplicateBlueprint(id, newName) {
      const data = read();
      const source = data.blueprints.find((bp) => bp.id === id);
      if (!source) return null;
      const existingNames = new Set(data.blueprints.map((bp) => bp.name));
      const copy: VehicleBlueprint = {
        ...cloneBlueprint(source),
        id: `custom_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
        name: newName ?? buildUniqueBlueprintName(source.name, existingNames),
        isPreset: false,
        updatedAt: Date.now(),
      };
      data.blueprints.push(copy);
      data.activeBlueprintId = copy.id;
      write(data);
      return cloneBlueprint(copy);
    },
    deleteBlueprint(id) {
      const data = read();
      if (presetBlueprintIds.has(id)) {
        return { ok: false, save: data };
      }
      const next = data.blueprints.filter((bp) => bp.id !== id);
      if (next.length === data.blueprints.length) {
        return { ok: false, save: data };
      }
      data.blueprints = next;
      if (data.activeBlueprintId === id) {
        data.activeBlueprintId = data.blueprints[0]?.id ?? 'preset_iron_reaper';
      }
      if (data.p2BlueprintId === id) {
        data.p2BlueprintId = data.blueprints[1]?.id ?? data.blueprints[0]?.id ?? 'preset_sand_viper';
      }
      return { ok: true, save: write(data) };
    },
    setActiveBlueprint(id) {
      const data = read();
      if (data.blueprints.some((bp) => bp.id === id)) {
        data.activeBlueprintId = id;
        return write(data);
      }
      return data;
    },
    setP2Blueprint(id) {
      const data = read();
      if (data.blueprints.some((bp) => bp.id === id)) {
        data.p2BlueprintId = id;
        return write(data);
      }
      return data;
    },
    listEmblems() {
      return read().emblems;
    },
    getEmblem(id) {
      return read().emblems.find((em) => em.id === id);
    },
    getActiveEmblem() {
      const data = read();
      return (
        data.emblems.find((em) => em.id === data.activeEmblemId) ??
        data.emblems[0] ??
        cloneEmblem(PRESET_EMBLEMS[0]!)
      );
    },
    saveEmblem(emblem) {
      const data = read();
      const copy = cloneEmblem(emblem);
      const idx = data.emblems.findIndex((em) => em.id === copy.id);
      if (idx >= 0) {
        data.emblems[idx] = copy;
      } else {
        data.emblems.push(copy);
      }
      data.activeEmblemId = copy.id;
      return write(data);
    },
    deleteEmblem(id) {
      const data = read();
      if (presetEmblemIds.has(id)) {
        return { ok: false, save: data };
      }
      const next = data.emblems.filter((em) => em.id !== id);
      if (next.length === data.emblems.length) {
        return { ok: false, save: data };
      }
      data.emblems = next;
      if (data.activeEmblemId === id) {
        data.activeEmblemId = data.emblems[0]?.id ?? 'emblem_iron_gear';
      }
      return { ok: true, save: write(data) };
    },
    setActiveEmblem(id) {
      const data = read();
      if (data.emblems.some((em) => em.id === id)) {
        data.activeEmblemId = id;
        return write(data);
      }
      return data;
    },
    addScrap(amount) {
      const data = read();
      data.scrap = Math.max(0, Math.floor(data.scrap + amount));
      return write(data);
    },
    isPartUnlocked(partId) {
      const part = getPartById(partId);
      if (!part) return false;
      const data = read();
      return isPartUnlockedByContext(part, {
        unlockedPartIds: data.unlockedPartIds,
        clearedStageIds: data.clearedStageIds,
        pvpWins: data.pvpRecord.wins,
        sandboxAllUnlocked: data.sandboxAllUnlocked,
        unlockedAchievementIds: data.unlockedAchievementIds,
      });
    },
    unlockPart(partId, overrideCost) {
      const data = read();
      const part = getPartById(partId);
      if (!part) {
        return { ok: false, reason: 'not_found', save: data };
      }
      const unlocked = isPartUnlockedByContext(part, {
        unlockedPartIds: data.unlockedPartIds,
        clearedStageIds: data.clearedStageIds,
        pvpWins: data.pvpRecord.wins,
        sandboxAllUnlocked: data.sandboxAllUnlocked,
        unlockedAchievementIds: data.unlockedAchievementIds,
      });
      if (unlocked) {
        return { ok: false, reason: 'already_unlocked', save: data };
      }
      const cost = overrideCost ?? getPartUnlockCost(part);
      if (data.scrap < cost) {
        return { ok: false, reason: 'insufficient_scrap', save: data };
      }
      data.scrap -= cost;
      data.unlockedPartIds.push(part.id);
      syncAchievements(data);
      return { ok: true, save: write(data) };
    },
    getPartLevel(partId) {
      if (!isUpgradablePartId(partId)) return 0;
      const data = read();
      return clampLevel(data.partUpgrades?.[partId]);
    },
    upgradePart(partId) {
      const data = read();
      if (!isUpgradablePartId(partId)) {
        return { ok: false, reason: 'invalid_part', level: 0, save: data };
      }
      const part = getPartById(partId);
      if (!part) {
        return { ok: false, reason: 'invalid_part', level: 0, save: data };
      }
      const unlocked = isPartUnlockedByContext(part, {
        unlockedPartIds: data.unlockedPartIds,
        clearedStageIds: data.clearedStageIds,
        pvpWins: data.pvpRecord.wins,
        sandboxAllUnlocked: data.sandboxAllUnlocked,
        unlockedAchievementIds: data.unlockedAchievementIds,
      });
      const currentLv = clampLevel(data.partUpgrades?.[partId]);
      if (!unlocked) {
        return { ok: false, reason: 'locked', level: currentLv, save: data };
      }
      const cost = getNextUpgradeCost(currentLv);
      if (cost === null) {
        return { ok: false, reason: 'max_level', level: currentLv, save: data };
      }
      if (data.scrap < cost) {
        return { ok: false, reason: 'insufficient_scrap', level: currentLv, save: data };
      }
      const nextLv = currentLv + 1;
      data.scrap -= cost;
      data.partUpgrades = { ...(data.partUpgrades ?? {}), [partId]: nextLv };
      syncAchievements(data);
      return { ok: true, level: nextLv, save: write(data) };
    },
    setPartLevelSandbox(partId, level) {
      const data = read();
      if (!data.sandboxAllUnlocked || !isUpgradablePartId(partId)) {
        return data;
      }
      const nextLv = clampLevel(level);
      const nextMap = { ...(data.partUpgrades ?? {}) };
      if (nextLv <= 0) {
        delete nextMap[partId];
      } else {
        nextMap[partId] = nextLv;
      }
      data.partUpgrades = nextMap;
      return write(data);
    },
    updateBlueprintPvpUpgrades(blueprintId, pvpUpgrades) {
      const data = read();
      const clean = clampUpgradeBudget(pvpUpgrades, PVP_UPGRADE_POINT_BUDGET);
      const idx = data.blueprints.findIndex((bp) => bp.id === blueprintId);
      if (idx < 0) {
        return { blueprintId, save: data };
      }
      const existing = data.blueprints[idx]!;
      const isProtectedPreset =
        presetBlueprintIds.has(existing.id) || Boolean(existing.isPreset);
      if (isProtectedPreset) {
        const existingNames = new Set(data.blueprints.map((bp) => bp.name));
        const copy: VehicleBlueprint = {
          ...cloneBlueprint(existing),
          id: `custom_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
          name: buildUniqueBlueprintName(existing.name, existingNames),
          pvpUpgrades: clean,
          isPreset: false,
          updatedAt: Date.now(),
        };
        data.blueprints.push(copy);
        data.activeBlueprintId = copy.id;
        return { blueprintId: copy.id, save: write(data) };
      }
      const updated: VehicleBlueprint = {
        ...cloneBlueprint(existing),
        pvpUpgrades: clean,
        updatedAt: Date.now(),
      };
      data.blueprints[idx] = updated;
      return { blueprintId: updated.id, save: write(data) };
    },
    setSandboxAllUnlocked(enabled) {
      const data = read();
      data.sandboxAllUnlocked = enabled;
      return write(data);
    },
    recordStageClear(stageId, durationSec, scrapEarned, grade, score) {
      const data = read();
      if (!data.clearedStageIds.includes(stageId)) {
        data.clearedStageIds.push(stageId);
      }
      const prevBest = data.stageBestTimes[stageId];
      if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
        if (prevBest === undefined || durationSec < prevBest) {
          data.stageBestTimes[stageId] = Math.round(durationSec * 10) / 10;
        }
      }
      if (grade && grade in GRADE_RANK) {
        const grades = (data.stageBestGrades ??= {});
        const prevGrade = grades[stageId];
        if (!prevGrade || GRADE_RANK[grade] > GRADE_RANK[prevGrade]) {
          grades[stageId] = grade;
        }
      }
      if (typeof score === 'number' && Number.isFinite(score) && score >= 0) {
        const scores = (data.stageBestScores ??= {});
        const prevScore = scores[stageId];
        if (prevScore === undefined || score > prevScore) {
          scores[stageId] = Math.round(score);
        }
      }
      data.scrap = Math.max(0, Math.floor(data.scrap + scrapEarned));
      syncAchievements(data);
      return write(data);
    },
    recordPvpResult(outcome, scrapEarned = 0) {
      const data = read();
      if (outcome === 'win') {
        data.pvpRecord.wins += 1;
        data.pvpRecord.winStreak += 1;
        data.pvpRecord.bestStreak = Math.max(data.pvpRecord.bestStreak, data.pvpRecord.winStreak);
      } else if (outcome === 'loss') {
        data.pvpRecord.losses += 1;
        data.pvpRecord.winStreak = 0;
      } else {
        data.pvpRecord.draws += 1;
      }
      data.scrap = Math.max(0, Math.floor(data.scrap + scrapEarned));
      syncAchievements(data);
      return write(data);
    },
    setMuted(muted) {
      const data = read();
      data.muted = muted;
      return write(data);
    },
    setVolumes(bgmVolume, sfxVolume) {
      const data = read();
      data.bgmVolume = Math.max(0, Math.min(1, bgmVolume));
      data.sfxVolume = Math.max(0, Math.min(1, sfxVolume));
      return write(data);
    },
    setAiDifficulty(difficulty) {
      const data = read();
      data.aiDifficulty = difficulty;
      return write(data);
    },
    completeTutorial() {
      const data = read();
      data.tutorialCompleted = true;
      syncAchievements(data);
      return write(data);
    },
    applyMatchProgression(report) {
      const data = read();
      const result = evaluateProgressionUpdate(data, report);
      const saved = write(result.save);
      return {
        ...result,
        save: saved,
      };
    },
    claimAchievement(id) {
      const data = read();
      const ach = getAchievementById(id);
      if (
        !ach ||
        !data.unlockedAchievementIds.includes(id) ||
        data.claimedAchievementIds.includes(id)
      ) {
        return { ok: false, rewardScrap: 0, rewardXp: 0, leveledUp: false, save: data };
      }
      const prevLevel = getPilotLevelInfo(data.pilotXp).level;
      data.claimedAchievementIds.push(id);
      data.scrap = Math.max(0, Math.floor(data.scrap + ach.rewardScrap));
      data.pilotXp = Math.max(0, Math.floor(data.pilotXp + ach.rewardXp));
      const newLevel = getPilotLevelInfo(data.pilotXp).level;
      data.pilotLevel = newLevel;
      data.careerStats.totalScrapEarned += ach.rewardScrap;
      syncAchievements(data);
      const saved = write(data);
      return {
        ok: true,
        rewardScrap: ach.rewardScrap,
        rewardXp: ach.rewardXp,
        leveledUp: newLevel > prevLevel,
        save: saved,
      };
    },
    claimContract(id) {
      const data = read();
      const idx = data.activeContracts.findIndex((c) => c.id === id);
      if (idx < 0) {
        return { ok: false, rewardScrap: 0, rewardXp: 0, leveledUp: false, save: data };
      }
      const contract = data.activeContracts[idx]!;
      if (!contract.completed || contract.claimed) {
        return { ok: false, rewardScrap: 0, rewardXp: 0, leveledUp: false, save: data };
      }
      const prevLevel = getPilotLevelInfo(data.pilotXp).level;
      data.scrap = Math.max(0, Math.floor(data.scrap + contract.rewardScrap));
      data.pilotXp = Math.max(0, Math.floor(data.pilotXp + contract.rewardXp));
      const newLevel = getPilotLevelInfo(data.pilotXp).level;
      data.pilotLevel = newLevel;
      data.completedContractCount += 1;
      data.careerStats.totalScrapEarned += contract.rewardScrap;

      const existingTemplateIds = data.activeContracts.map((c) => c.templateId);
      const replacement = rollNextContract(
        existingTemplateIds,
        Date.now() + data.completedContractCount * 1013,
      );
      data.activeContracts[idx] = replacement;
      syncAchievements(data);
      const saved = write(data);
      return {
        ok: true,
        rewardScrap: contract.rewardScrap,
        rewardXp: contract.rewardXp,
        leveledUp: newLevel > prevLevel,
        replacement: { ...replacement },
        save: saved,
      };
    },
    recordEndlessRun(wave, score, scrap) {
      const data = read();
      const safeWave = nonNegInt(wave);
      const safeScore = nonNegInt(score);
      const safeScrap = nonNegInt(scrap);
      if (safeWave > data.endlessBestWave) data.endlessBestWave = safeWave;
      if (safeScore > data.endlessBestScore) data.endlessBestScore = safeScore;
      data.scrap = Math.max(0, Math.floor(data.scrap + safeScrap));
      syncAchievements(data);
      return write(data);
    },
    recordBossRushClear(durationSec, grade, scrap) {
      const data = read();
      if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
        const rounded = Math.round(durationSec * 10) / 10;
        if (data.bossRushBestTime === undefined || rounded < data.bossRushBestTime) {
          data.bossRushBestTime = rounded;
        }
      }
      if (grade in BOSS_RUSH_GRADE_RANK) {
        const prev = data.bossRushBestGrade;
        if (!prev || BOSS_RUSH_GRADE_RANK[grade] > BOSS_RUSH_GRADE_RANK[prev]) {
          data.bossRushBestGrade = grade;
        }
      }
      data.scrap = Math.max(0, Math.floor(data.scrap + nonNegInt(scrap)));
      syncAchievements(data);
      return write(data);
    },
    recordDailyCompletion(dateKey, score, scrap) {
      const data = read();
      if (DATE_KEY_RE.test(dateKey)) {
        if (!data.dailyCompletedDates.includes(dateKey)) {
          data.dailyCompletedDates.push(dateKey);
        }
        const safeScore = nonNegInt(score);
        const prev = data.dailyBestScores[dateKey];
        if (prev === undefined || safeScore > prev) {
          data.dailyBestScores[dateKey] = safeScore;
        }
      }
      data.scrap = Math.max(0, Math.floor(data.scrap + nonNegInt(scrap)));
      syncAchievements(data);
      return write(data);
    },
    setPreferences(partial) {
      const data = read();
      data.preferences = {
        ...data.preferences,
        ...(typeof partial.screenShake === 'boolean' ? { screenShake: partial.screenShake } : {}),
        ...(typeof partial.reducedFlash === 'boolean' ? { reducedFlash: partial.reducedFlash } : {}),
        ...(typeof partial.showDpsMeter === 'boolean' ? { showDpsMeter: partial.showDpsMeter } : {}),
      };
      return write(data);
    },
    getPendingRewardCount() {
      const data = read();
      const unclaimedAch = data.unlockedAchievementIds.filter(
        (id) => !data.claimedAchievementIds.includes(id),
      ).length;
      const unclaimedContracts = data.activeContracts.filter(
        (c) => c.completed && !c.claimed,
      ).length;
      return unclaimedAch + unclaimedContracts;
    },
    getHasPendingRewards() {
      const data = read();
      const hasAch = data.unlockedAchievementIds.some(
        (id) => !data.claimedAchievementIds.includes(id),
      );
      if (hasAch) return true;
      return data.activeContracts.some((c) => c.completed && !c.claimed);
    },
  };
}

export const defaultStorage = createStorageManager();
export { MemoryStorageAdapter };
