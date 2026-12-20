import type { StorageAdapterLike } from './contracts';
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
  SAVE_VERSION,
  type AiDifficulty,
  type EmblemConfig,
  type PveStageId,
  type SaveData,
  type VehicleBlueprint,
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
    blueprints: save.blueprints.map(cloneBlueprint),
    emblems: save.emblems.map(cloneEmblem),
    clearedStageIds: [...save.clearedStageIds],
    stageBestTimes: { ...save.stageBestTimes },
    pvpRecord: { ...save.pvpRecord },
  };
}

export function createDefaultSaveData(now: number = Date.now()): SaveData {
  const blueprints = PRESET_BLUEPRINTS.map(cloneBlueprint);
  const emblems = PRESET_EMBLEMS.map(cloneEmblem);

  return {
    version: SAVE_VERSION,
    scrap: 240,
    unlockedPartIds: getDefaultUnlockedPartIds(),
    blueprints,
    activeBlueprintId: blueprints[0]?.id ?? 'preset_iron_reaper',
    p2BlueprintId: blueprints[1]?.id ?? 'preset_sand_viper',
    emblems,
    activeEmblemId: emblems[0]?.id ?? 'emblem_iron_gear',
    clearedStageIds: [],
    stageBestTimes: {},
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
  };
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

  const presetBpMap = new Map<string, VehicleBlueprint>(
    PRESET_BLUEPRINTS.map((bp) => [bp.id, cloneBlueprint(bp)]),
  );
  const blueprints: VehicleBlueprint[] = [];
  const seenBp = new Set<string>();
  if (Array.isArray(obj.blueprints)) {
    for (const bp of obj.blueprints) {
      if (!bp || typeof bp !== 'object' || typeof bp.id !== 'string' || seenBp.has(bp.id)) {
        continue;
      }
      seenBp.add(bp.id);
      blueprints.push(cloneBlueprint(bp));
    }
  }
  for (const [id, preset] of presetBpMap.entries()) {
    if (!seenBp.has(id)) {
      blueprints.unshift(preset);
    }
  }

  const emblems: EmblemConfig[] = [];
  const seenEmblem = new Set<string>();
  if (Array.isArray(obj.emblems)) {
    for (const em of obj.emblems) {
      if (!em || typeof em !== 'object' || typeof em.id !== 'string' || seenEmblem.has(em.id)) {
        continue;
      }
      seenEmblem.add(em.id);
      emblems.push(cloneEmblem(em));
    }
  }
  for (const preset of PRESET_EMBLEMS) {
    if (!seenEmblem.has(preset.id)) {
      emblems.unshift(cloneEmblem(preset));
    }
  }

  const clearedStageIds = Array.isArray(obj.clearedStageIds)
    ? obj.clearedStageIds.filter(
        (id): id is PveStageId => id === 'ruins' || id === 'foundry' || id === 'fortress',
      )
    : [];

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
    obj.aiDifficulty === 'easy' || obj.aiDifficulty === 'normal' || obj.aiDifficulty === 'hard'
      ? obj.aiDifficulty
      : defaults.aiDifficulty;

  return {
    version: SAVE_VERSION,
    scrap: typeof obj.scrap === 'number' && Number.isFinite(obj.scrap) ? Math.max(0, Math.floor(obj.scrap)) : defaults.scrap,
    unlockedPartIds: Array.from(unlockedSet),
    blueprints,
    activeBlueprintId,
    p2BlueprintId,
    emblems,
    activeEmblemId,
    clearedStageIds: Array.from(new Set(clearedStageIds)),
    stageBestTimes: obj.stageBestTimes && typeof obj.stageBestTimes === 'object' ? { ...obj.stageBestTimes } : {},
    pvpRecord:
      obj.pvpRecord && typeof obj.pvpRecord === 'object'
        ? {
            wins: Math.max(0, Math.floor(obj.pvpRecord.wins ?? 0)),
            losses: Math.max(0, Math.floor(obj.pvpRecord.losses ?? 0)),
            draws: Math.max(0, Math.floor(obj.pvpRecord.draws ?? 0)),
            winStreak: Math.max(0, Math.floor(obj.pvpRecord.winStreak ?? 0)),
            bestStreak: Math.max(0, Math.floor(obj.pvpRecord.bestStreak ?? 0)),
          }
        : defaults.pvpRecord,
    sandboxAllUnlocked: Boolean(obj.sandboxAllUnlocked),
    muted: Boolean(obj.muted),
    bgmVolume: clampedVol(obj.bgmVolume, defaults.bgmVolume),
    sfxVolume: clampedVol(obj.sfxVolume, defaults.sfxVolume),
    aiDifficulty,
    lastUpdatedAt: typeof obj.lastUpdatedAt === 'number' ? obj.lastUpdatedAt : Date.now(),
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
  setSandboxAllUnlocked(enabled: boolean): SaveData;
  recordStageClear(stageId: PveStageId, durationSec: number, scrapEarned: number): SaveData;
  recordPvpResult(outcome: 'win' | 'loss' | 'draw', scrapEarned?: number): SaveData;
  setMuted(muted: boolean): SaveData;
  setVolumes(bgmVolume: number, sfxVolume: number): SaveData;
  setAiDifficulty(difficulty: AiDifficulty): SaveData;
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
      const copy: VehicleBlueprint = {
        ...cloneBlueprint(blueprint),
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
      const copy: VehicleBlueprint = {
        ...cloneBlueprint(source),
        id: `custom_${Date.now()}_${Math.floor(Math.random() * 10000)}`,
        name: newName ?? `${source.name} 改`,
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
      return { ok: true, save: write(data) };
    },
    setSandboxAllUnlocked(enabled) {
      const data = read();
      data.sandboxAllUnlocked = enabled;
      return write(data);
    },
    recordStageClear(stageId, durationSec, scrapEarned) {
      const data = read();
      if (!data.clearedStageIds.includes(stageId)) {
        data.clearedStageIds.push(stageId);
      }
      const prevBest = data.stageBestTimes[stageId];
      if (typeof durationSec === 'number' && durationSec > 0) {
        if (prevBest === undefined || durationSec < prevBest) {
          data.stageBestTimes[stageId] = Math.round(durationSec * 10) / 10;
        }
      }
      data.scrap = Math.max(0, Math.floor(data.scrap + scrapEarned));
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
  };
}

export const defaultStorage = createStorageManager();
export { MemoryStorageAdapter };
