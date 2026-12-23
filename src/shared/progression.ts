import type {
  AchievementDef,
  CareerStats,
  ComboRank,
  ContractProgress,
  ContractTemplateDef,
  PilotId,
  PilotLevelInfo,
  PilotOverdriveMeta,
  PilotRankTier,
  ProgressionReport,
  ProgressionRewardResult,
  SaveData,
  UserPreferences,
} from './types';

export const ACTIVE_CONTRACT_SLOTS = 3;

export const PILOT_OVERDRIVES: Readonly<Record<PilotId, PilotOverdriveMeta>> = {
  pilot_maya: {
    pilotId: 'pilot_maya',
    name: '急速弹幕',
    nameEn: 'Rapid Barrage',
    chip: '无限弹药 · 射速+55%',
    color: '#f2a43b',
    durationMs: 6000,
    effectKey: 'rapid_barrage',
  },
  pilot_knox: {
    pilotId: 'pilot_knox',
    name: '钢铁神盾',
    nameEn: 'Iron Aegis',
    chip: '减伤65% · 霸体回血',
    color: '#ff7b3b',
    durationMs: 6500,
    effectKey: 'iron_aegis',
  },
  pilot_rin: {
    pilotId: 'pilot_rin',
    name: '幻影连斩',
    nameEn: 'Phantom Blade',
    chip: '极速近战 · 移速+45%',
    color: '#4db8d4',
    durationMs: 5500,
    effectKey: 'phantom_blade',
  },
  pilot_vance: {
    pilotId: 'pilot_vance',
    name: '绝对零度',
    nameEn: 'Absolute Zero',
    chip: '冰爆减速 · 暴击+40%',
    color: '#6be7ff',
    durationMs: 6000,
    effectKey: 'cryo_nova',
  },
  pilot_nova: {
    pilotId: 'pilot_nova',
    name: '轨道轰炸',
    nameEn: 'Orbital Barrage',
    chip: '召唤天基光束齐射',
    color: '#d56bff',
    durationMs: 5500,
    effectKey: 'orbital_barrage',
  },
};

export function getPilotOverdrive(pilotId: PilotId): PilotOverdriveMeta {
  return PILOT_OVERDRIVES[pilotId] ?? PILOT_OVERDRIVES.pilot_maya;
}

export const COMBO_RANK_THRESHOLDS: ReadonlyArray<{ rank: ComboRank; minCombo: number; color: string }> = [
  { rank: 'SS', minCombo: 25, color: '#ff4eb8' },
  { rank: 'S', minCombo: 15, color: '#ffd952' },
  { rank: 'A', minCombo: 10, color: '#ff7b29' },
  { rank: 'B', minCombo: 6, color: '#56d8f5' },
  { rank: 'C', minCombo: 3, color: '#6ec47e' },
  { rank: 'D', minCombo: 0, color: '#9ea6a1' },
];

export function getComboRank(comboCount: number): ComboRank {
  const c = Math.max(0, Math.floor(comboCount));
  for (const entry of COMBO_RANK_THRESHOLDS) {
    if (c >= entry.minCombo) return entry.rank;
  }
  return 'D';
}

export const PILOT_RANK_TIERS: readonly PilotRankTier[] = [
  { tier: 1, minLevel: 1, title: '铁锈新兵', titleEn: 'Recruit', color: '#9ea6a1', badge: 'I' },
  { tier: 2, minLevel: 4, title: '车间技士', titleEn: 'Technician', color: '#6ec47e', badge: 'II' },
  { tier: 3, minLevel: 8, title: '钢铁先锋', titleEn: 'Vanguard', color: '#56c4f5', badge: 'III' },
  { tier: 4, minLevel: 13, title: '熔炉重骑', titleEn: 'Iron Knight', color: '#f2a43b', badge: 'IV' },
  { tier: 5, minLevel: 18, title: '风暴王牌', titleEn: 'Storm Ace', color: '#d56bff', badge: 'V' },
  { tier: 6, minLevel: 24, title: '战车元帅', titleEn: 'War Marshal', color: '#ff5b4d', badge: 'VI' },
  { tier: 7, minLevel: 30, title: '泰坦传奇', titleEn: 'Titan Legend', color: '#ffd952', badge: 'VII' },
] as const;

export function getXpForNextLevel(level: number): number {
  const lv = Math.max(1, Math.floor(level));
  return 120 + (lv - 1) * 55 + Math.floor(Math.pow(lv - 1, 1.45) * 14);
}

export function getRankTierForLevel(level: number): PilotRankTier {
  const lv = Math.max(1, Math.floor(level));
  let matched = PILOT_RANK_TIERS[0]!;
  for (const tier of PILOT_RANK_TIERS) {
    if (lv >= tier.minLevel) {
      matched = tier;
    }
  }
  return matched;
}

export function getPilotLevelInfo(xpInput: number): PilotLevelInfo {
  const xp = Number.isFinite(xpInput) ? Math.max(0, Math.floor(xpInput)) : 0;
  let level = 1;
  let remaining = xp;
  let req = getXpForNextLevel(level);

  while (remaining >= req && level < 99) {
    remaining -= req;
    level += 1;
    req = getXpForNextLevel(level);
  }

  return {
    level,
    xp,
    currentLevelXp: remaining,
    nextLevelXp: req,
    progress: req > 0 ? Math.min(1, remaining / req) : 1,
    rank: getRankTierForLevel(level),
  };
}

export function createDefaultCareerStats(): CareerStats {
  return {
    totalKills: 0,
    totalBossKills: 0,
    totalDamageDealt: 0,
    totalMatchesPlayed: 0,
    totalPveClears: 0,
    totalPvpWins: 0,
    totalCratesBroken: 0,
    totalSecretDoorsUsed: 0,
    totalOverdrivesUsed: 0,
    totalPerfectParries: 0,
    totalFlips: 0,
    totalElitesKilled: 0,
    totalChipsPicked: 0,
    maxComboEver: 0,
    totalScrapEarned: 0,
  };
}

export function createDefaultPreferences(): UserPreferences {
  return {
    screenShake: true,
    reducedFlash: false,
    showDpsMeter: true,
  };
}

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  // === Campaign (6) ===
  {
    id: 'ach_first_clear',
    title: '初次突围',
    chip: '通关任意战役',
    category: 'campaign',
    icon: 'star',
    rewardScrap: 100,
    rewardXp: 120,
    target: 1,
    getProgress: (s) => s.clearedStageIds.length,
  },
  {
    id: 'ach_clear_glacier',
    title: '破冰先锋',
    chip: '通关极地钻井',
    category: 'campaign',
    icon: 'crown',
    rewardScrap: 180,
    rewardXp: 200,
    target: 1,
    getProgress: (s) => (s.clearedStageIds.includes('glacier') ? 1 : 0),
  },
  {
    id: 'ach_clear_orbital',
    title: '星轨征服者',
    chip: '通关轨道电梯',
    category: 'campaign',
    icon: 'wings',
    rewardScrap: 260,
    rewardXp: 300,
    target: 1,
    getProgress: (s) => (s.clearedStageIds.includes('orbital') ? 1 : 0),
  },
  {
    id: 'ach_campaign_all',
    title: '全线制霸',
    chip: '通关全部5大战役',
    category: 'campaign',
    icon: 'crown',
    rewardScrap: 450,
    rewardXp: 500,
    target: 5,
    getProgress: (s) => s.clearedStageIds.length,
  },
  {
    id: 'ach_secret_hunter',
    title: '暗门猎人',
    chip: '暗门直通首领3次',
    category: 'campaign',
    icon: 'bolt',
    rewardScrap: 160,
    rewardXp: 160,
    target: 3,
    getProgress: (s) => s.careerStats.totalSecretDoorsUsed,
  },
  {
    id: 'ach_s_rank_master',
    title: '完美指挥官',
    chip: '3个战役达成S评价',
    category: 'campaign',
    icon: 'star',
    rewardScrap: 300,
    rewardXp: 320,
    target: 3,
    getProgress: (s) =>
      Object.values(s.stageBestGrades ?? {}).filter((g) => g === 'S').length,
  },

  // === Combat (7) ===
  {
    id: 'ach_kills_50',
    title: '钢铁清道夫',
    chip: '累计摧毁50台敌机',
    category: 'combat',
    icon: 'crosshair',
    rewardScrap: 120,
    rewardXp: 140,
    target: 50,
    getProgress: (s) => s.careerStats.totalKills,
  },
  {
    id: 'ach_kills_250',
    title: '废铁收割机',
    chip: '累计摧毁250台敌机',
    category: 'combat',
    icon: 'skull',
    rewardScrap: 280,
    rewardXp: 300,
    target: 250,
    getProgress: (s) => s.careerStats.totalKills,
  },
  {
    id: 'ach_boss_slayer',
    title: '巨兽终结者',
    chip: '累计击破10台首领',
    category: 'combat',
    icon: 'skull',
    rewardScrap: 240,
    rewardXp: 260,
    target: 10,
    getProgress: (s) => s.careerStats.totalBossKills,
  },
  {
    id: 'ach_elite_hunter',
    title: '精英克星',
    chip: '累计摧毁15台精英机',
    category: 'combat',
    icon: 'flame',
    rewardScrap: 200,
    rewardXp: 220,
    target: 15,
    getProgress: (s) => s.careerStats.totalElitesKilled,
  },
  {
    id: 'ach_combo_s',
    title: '狂澜连击',
    chip: '单局达成15连击(S)',
    category: 'combat',
    icon: 'bolt',
    rewardScrap: 160,
    rewardXp: 180,
    target: 15,
    getProgress: (s) => s.careerStats.maxComboEver,
  },
  {
    id: 'ach_overdrive_10',
    title: '过载狂人',
    chip: '累计激活过载10次',
    category: 'combat',
    icon: 'bolt',
    rewardScrap: 150,
    rewardXp: 160,
    target: 10,
    getProgress: (s) => s.careerStats.totalOverdrivesUsed,
  },
  {
    id: 'ach_crates_30',
    title: '补给掠夺者',
    chip: '累计击破30个补给箱',
    category: 'combat',
    icon: 'anvil',
    rewardScrap: 120,
    rewardXp: 120,
    target: 30,
    getProgress: (s) => s.careerStats.totalCratesBroken,
  },

  // === Arena & Arcade Modes (6) ===
  {
    id: 'ach_pvp_first',
    title: '擂台首胜',
    chip: '大擂台获胜1场',
    category: 'arena',
    icon: 'fist',
    rewardScrap: 120,
    rewardXp: 140,
    target: 1,
    getProgress: (s) => s.pvpRecord.wins,
  },
  {
    id: 'ach_pvp_10',
    title: '铁笼角斗士',
    chip: '大擂台累计获胜10场',
    category: 'arena',
    icon: 'fist',
    rewardScrap: 260,
    rewardXp: 280,
    target: 10,
    getProgress: (s) => s.pvpRecord.wins,
  },
  {
    id: 'ach_pvp_streak_3',
    title: '三连冠王',
    chip: '大擂台达成3连胜',
    category: 'arena',
    icon: 'crown',
    rewardScrap: 200,
    rewardXp: 220,
    target: 3,
    getProgress: (s) => s.pvpRecord.bestStreak,
  },
  {
    id: 'ach_parry_master',
    title: '精准弹反',
    chip: '累计10次完美格挡',
    category: 'arena',
    icon: 'shield',
    rewardScrap: 180,
    rewardXp: 200,
    target: 10,
    getProgress: (s) => s.careerStats.totalPerfectParries,
  },
  {
    id: 'ach_endless_10',
    title: '无尽死守',
    chip: '无尽模式挺过第10波',
    category: 'arena',
    icon: 'saw',
    rewardScrap: 280,
    rewardXp: 320,
    target: 10,
    getProgress: (s) => s.endlessBestWave,
  },
  {
    id: 'ach_boss_rush',
    title: '首领连斩',
    chip: '通关首领连战模式',
    category: 'arena',
    icon: 'skull',
    rewardScrap: 320,
    rewardXp: 360,
    target: 1,
    getProgress: (s) => (s.bossRushBestTime !== undefined && s.bossRushBestTime > 0 ? 1 : 0),
  },

  // === Mastery & Collection (5) ===
  {
    id: 'ach_tutorial',
    title: '整备完毕',
    chip: '完成新兵训练营',
    category: 'mastery',
    icon: 'gear',
    rewardScrap: 100,
    rewardXp: 100,
    target: 1,
    getProgress: (s) => (s.tutorialCompleted ? 1 : 0),
  },
  {
    id: 'ach_daily_3',
    title: '每日打卡',
    chip: '完成3次每日挑战',
    category: 'mastery',
    icon: 'star',
    rewardScrap: 220,
    rewardXp: 240,
    target: 3,
    getProgress: (s) => s.dailyCompletedDates.length,
  },
  {
    id: 'ach_collector_20',
    title: '军械库藏家',
    chip: '解锁20件部件或涂装',
    category: 'mastery',
    icon: 'anvil',
    rewardScrap: 240,
    rewardXp: 260,
    target: 20,
    getProgress: (s) => s.unlockedPartIds.length,
  },
  {
    id: 'ach_max_upgrade',
    title: '满级精工',
    chip: '任意部件强化至Lv.6',
    category: 'mastery',
    icon: 'gear',
    rewardScrap: 260,
    rewardXp: 280,
    target: 6,
    getProgress: (s) =>
      Object.values(s.partUpgrades ?? {}).reduce<number>((max, v) => Math.max(max, v ?? 0), 0),
  },
  {
    id: 'ach_pilot_lv10',
    title: '王牌机师',
    chip: '驾驶员等级达到Lv.10',
    category: 'mastery',
    icon: 'crown',
    rewardScrap: 300,
    rewardXp: 350,
    target: 10,
    getProgress: (s) => s.pilotLevel,
  },
] as const;

const ACHIEVEMENT_MAP = new Map<string, AchievementDef>(ACHIEVEMENTS.map((a) => [a.id, a]));

export function getAchievementById(id: string): AchievementDef | undefined {
  return ACHIEVEMENT_MAP.get(id);
}

export const CONTRACT_TEMPLATES: readonly ContractTemplateDef[] = [
  {
    id: 'con_kills_12',
    title: '前线清剿',
    chip: '摧毁12台敌机',
    metric: 'kills',
    target: 12,
    rewardScrap: 110,
    rewardXp: 120,
    icon: 'crosshair',
  },
  {
    id: 'con_kills_30',
    title: '重装扫荡',
    chip: '摧毁30台敌机',
    metric: 'kills',
    target: 30,
    rewardScrap: 210,
    rewardXp: 220,
    icon: 'skull',
  },
  {
    id: 'con_boss_2',
    title: '斩首行动',
    chip: '击败2台首领',
    metric: 'boss_kills',
    target: 2,
    rewardScrap: 180,
    rewardXp: 200,
    icon: 'crown',
  },
  {
    id: 'con_dmg_3500',
    title: '火力倾泻',
    chip: '累计造成3500伤害',
    metric: 'damage',
    target: 3500,
    rewardScrap: 130,
    rewardXp: 140,
    icon: 'flame',
  },
  {
    id: 'con_pve_2',
    title: '战役推进',
    chip: '通关2场战役',
    metric: 'pve_clears',
    target: 2,
    rewardScrap: 170,
    rewardXp: 180,
    icon: 'star',
  },
  {
    id: 'con_pvp_2',
    title: '擂台称霸',
    chip: '大擂台获胜2场',
    metric: 'pvp_wins',
    target: 2,
    rewardScrap: 160,
    rewardXp: 180,
    icon: 'fist',
  },
  {
    id: 'con_crates_6',
    title: '物资截获',
    chip: '击破6个补给箱',
    metric: 'crates',
    target: 6,
    rewardScrap: 100,
    rewardXp: 110,
    icon: 'anvil',
  },
  {
    id: 'con_secret_1',
    title: '奇袭暗门',
    chip: '暗门直通首领1次',
    metric: 'secret_doors',
    target: 1,
    rewardScrap: 150,
    rewardXp: 160,
    icon: 'bolt',
  },
  {
    id: 'con_overdrive_3',
    title: '能量过载',
    chip: '激活过载技能3次',
    metric: 'overdrives',
    target: 3,
    rewardScrap: 140,
    rewardXp: 150,
    icon: 'bolt',
  },
  {
    id: 'con_parry_3',
    title: '完美弹反',
    chip: '触发3次完美格挡',
    metric: 'parries',
    target: 3,
    rewardScrap: 160,
    rewardXp: 170,
    icon: 'shield',
  },
  {
    id: 'con_flip_4',
    title: '掀翻表演',
    chip: '掀翻敌机4次',
    metric: 'flips',
    target: 4,
    rewardScrap: 130,
    rewardXp: 140,
    icon: 'saw',
  },
  {
    id: 'con_elites_4',
    title: '精英狩猎',
    chip: '击破4台精英机',
    metric: 'elites',
    target: 4,
    rewardScrap: 180,
    rewardXp: 190,
    icon: 'flame',
  },
  {
    id: 'con_combo_10',
    title: '连击大师',
    chip: '单局达成10连击',
    metric: 'combo',
    target: 10,
    rewardScrap: 140,
    rewardXp: 150,
    icon: 'bolt',
  },
  {
    id: 'con_endless_5',
    title: '无尽坚守',
    chip: '无尽模式达到第5波',
    metric: 'endless_wave',
    target: 5,
    rewardScrap: 190,
    rewardXp: 210,
    icon: 'saw',
  },
  {
    id: 'con_daily_1',
    title: '每日悬赏',
    chip: '完成1次每日挑战',
    metric: 'daily_clear',
    target: 1,
    rewardScrap: 200,
    rewardXp: 220,
    icon: 'star',
  },
] as const;

const CONTRACT_TEMPLATE_MAP = new Map<string, ContractTemplateDef>(
  CONTRACT_TEMPLATES.map((t) => [t.id, t]),
);

export function getContractTemplateById(id: string): ContractTemplateDef | undefined {
  return CONTRACT_TEMPLATE_MAP.get(id);
}

function deterministicUnit(seed: number): number {
  let x = (seed >>> 0) || 1;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return (x >>> 0) / 4294967296;
}

export function rollNextContract(
  existingIds: readonly string[],
  seed: number = Date.now(),
): ContractProgress {
  const existingSet = new Set(existingIds);
  const candidates = CONTRACT_TEMPLATES.filter((t) => !existingSet.has(t.id));
  const pool = candidates.length > 0 ? candidates : CONTRACT_TEMPLATES;
  const idx = Math.floor(deterministicUnit(seed) * pool.length) % pool.length;
  const tpl = pool[idx]!;
  return {
    id: `${tpl.id}_${Math.abs(Math.floor(seed)) % 100000}`,
    templateId: tpl.id,
    title: tpl.title,
    chip: tpl.chip,
    metric: tpl.metric,
    current: 0,
    target: tpl.target,
    rewardScrap: tpl.rewardScrap,
    rewardXp: tpl.rewardXp,
    icon: tpl.icon,
    completed: false,
    claimed: false,
  };
}

export function createInitialContracts(seed: number = 101): ContractProgress[] {
  const list: ContractProgress[] = [];
  const usedTemplateIds: string[] = [];
  for (let i = 0; i < ACTIVE_CONTRACT_SLOTS; i++) {
    const next = rollNextContract(usedTemplateIds, seed + i * 7919);
    usedTemplateIds.push(next.templateId);
    list.push(next);
  }
  return list;
}

export function computeMatchXpAndScrap(report: ProgressionReport): { xp: number; scrapBonus: number } {
  if (report.mode === 'test_range') {
    return { xp: 0, scrapBonus: 0 };
  }
  if (report.mode === 'tutorial') {
    return report.won ? { xp: 100, scrapBonus: 80 } : { xp: 20, scrapBonus: 0 };
  }

  let xp = report.won ? 80 : 30;
  xp += Math.min(200, Math.floor(Math.max(0, report.enemiesDestroyed) * 8));
  xp += Math.min(220, Math.floor(Math.max(0, report.damageDealt) / 35));
  xp += (report.bossKills ?? (report.bossDefeated ? 1 : 0)) * 90;
  xp += Math.min(120, Math.max(0, report.elitesKilled ?? 0) * 20);
  xp += Math.min(80, Math.max(0, report.maxCombo) * 3);
  if (report.mode === 'endless' && report.waveReached) {
    xp += report.waveReached * 28;
  }
  if (report.mode === 'boss_rush' && report.won) {
    xp += 240;
  }
  if (report.dailyDateKey && report.won) {
    xp += 140;
  }

  let scrapBonus = 0;
  if (report.maxCombo >= 15) scrapBonus += 35;
  else if (report.maxCombo >= 10) scrapBonus += 20;
  if ((report.elitesKilled ?? 0) > 0) scrapBonus += (report.elitesKilled ?? 0) * 15;
  if ((report.perfectParries ?? 0) > 0) scrapBonus += (report.perfectParries ?? 0) * 10;

  return {
    xp: Math.max(0, Math.round(xp)),
    scrapBonus: Math.max(0, Math.round(scrapBonus)),
  };
}

export function syncAchievements(save: SaveData): string[] {
  const unlockedSet = new Set(save.unlockedAchievementIds);
  const newlyUnlocked: string[] = [];

  for (const ach of ACHIEVEMENTS) {
    if (unlockedSet.has(ach.id)) continue;
    if (ach.getProgress(save) >= ach.target) {
      unlockedSet.add(ach.id);
      newlyUnlocked.push(ach.id);
    }
  }

  if (newlyUnlocked.length > 0) {
    save.unlockedAchievementIds = Array.from(unlockedSet);
  }
  return newlyUnlocked;
}

function getContractIncrement(metric: ContractProgress['metric'], report: ProgressionReport): {
  mode: 'add' | 'max';
  amount: number;
} {
  switch (metric) {
    case 'kills':
      return { mode: 'add', amount: Math.max(0, Math.floor(report.enemiesDestroyed)) };
    case 'boss_kills':
      return {
        mode: 'add',
        amount: Math.max(0, Math.floor(report.bossKills ?? (report.bossDefeated ? 1 : 0))),
      };
    case 'damage':
      return { mode: 'add', amount: Math.max(0, Math.floor(report.damageDealt)) };
    case 'pve_clears':
      return { mode: 'add', amount: report.mode === 'pve' && report.won ? 1 : 0 };
    case 'pvp_wins':
      return { mode: 'add', amount: report.mode === 'pvp' && report.won ? 1 : 0 };
    case 'crates':
      return { mode: 'add', amount: Math.max(0, Math.floor(report.cratesBroken)) };
    case 'secret_doors':
      return { mode: 'add', amount: report.usedSecretDoor ? 1 : 0 };
    case 'overdrives':
      return { mode: 'add', amount: Math.max(0, Math.floor(report.overdrivesUsed ?? 0)) };
    case 'parries':
      return { mode: 'add', amount: Math.max(0, Math.floor(report.perfectParries ?? 0)) };
    case 'flips':
      return { mode: 'add', amount: Math.max(0, Math.floor(report.flippedOpponents ?? 0)) };
    case 'elites':
      return { mode: 'add', amount: Math.max(0, Math.floor(report.elitesKilled ?? 0)) };
    case 'combo':
      return { mode: 'max', amount: Math.max(0, Math.floor(report.maxCombo)) };
    case 'endless_wave':
      return {
        mode: 'max',
        amount: report.mode === 'endless' ? Math.max(0, Math.floor(report.waveReached ?? 0)) : 0,
      };
    case 'boss_rush_clear':
      return { mode: 'add', amount: report.mode === 'boss_rush' && report.won ? 1 : 0 };
    case 'daily_clear':
      return { mode: 'add', amount: report.dailyDateKey && report.won ? 1 : 0 };
  }
}

export function evaluateProgressionUpdate(
  save: SaveData,
  report: ProgressionReport,
): ProgressionRewardResult {
  const nextSave: SaveData = {
    ...save,
    unlockedPartIds: [...save.unlockedPartIds],
    partUpgrades: { ...(save.partUpgrades ?? {}) },
    blueprints: save.blueprints.map((b) => ({
      ...b,
      emblem: { ...b.emblem, pixelGrid: [...b.emblem.pixelGrid] },
      ...(b.upgrades ? { upgrades: { ...b.upgrades } } : {}),
      ...(b.pvpUpgrades ? { pvpUpgrades: { ...b.pvpUpgrades } } : {}),
    })),
    emblems: save.emblems.map((e) => ({ ...e, pixelGrid: [...e.pixelGrid] })),
    clearedStageIds: [...save.clearedStageIds],
    stageBestTimes: { ...save.stageBestTimes },
    stageBestGrades: { ...(save.stageBestGrades ?? {}) },
    stageBestScores: { ...(save.stageBestScores ?? {}) },
    pvpRecord: { ...save.pvpRecord },
    unlockedAchievementIds: [...save.unlockedAchievementIds],
    claimedAchievementIds: [...save.claimedAchievementIds],
    activeContracts: save.activeContracts.map((c) => ({ ...c })),
    dailyCompletedDates: [...save.dailyCompletedDates],
    dailyBestScores: { ...save.dailyBestScores },
    careerStats: { ...save.careerStats },
    preferences: { ...save.preferences },
  };

  const previousLevel = getPilotLevelInfo(nextSave.pilotXp).level;
  const { xp: xpGained, scrapBonus } = computeMatchXpAndScrap(report);

  if (report.mode !== 'test_range') {
    const bossKills = Math.max(0, Math.floor(report.bossKills ?? (report.bossDefeated ? 1 : 0)));
    nextSave.careerStats.totalMatchesPlayed += 1;
    nextSave.careerStats.totalKills += Math.max(0, Math.floor(report.enemiesDestroyed));
    nextSave.careerStats.totalBossKills += bossKills;
    nextSave.careerStats.totalDamageDealt += Math.max(0, Math.floor(report.damageDealt));
    if (report.mode === 'pve' && report.won) {
      nextSave.careerStats.totalPveClears += 1;
    }
    if (report.mode === 'pvp' && report.won) {
      nextSave.careerStats.totalPvpWins += 1;
    }
    nextSave.careerStats.totalCratesBroken += Math.max(0, Math.floor(report.cratesBroken));
    if (report.usedSecretDoor) {
      nextSave.careerStats.totalSecretDoorsUsed += 1;
    }
    nextSave.careerStats.totalOverdrivesUsed += Math.max(0, Math.floor(report.overdrivesUsed ?? 0));
    nextSave.careerStats.totalPerfectParries += Math.max(0, Math.floor(report.perfectParries ?? 0));
    nextSave.careerStats.totalFlips += Math.max(0, Math.floor(report.flippedOpponents ?? 0));
    nextSave.careerStats.totalElitesKilled += Math.max(0, Math.floor(report.elitesKilled ?? 0));
    nextSave.careerStats.totalChipsPicked += Math.max(0, Math.floor(report.chipsPicked ?? 0));
    nextSave.careerStats.maxComboEver = Math.max(
      nextSave.careerStats.maxComboEver,
      Math.max(0, Math.floor(report.maxCombo)),
    );
    nextSave.careerStats.totalScrapEarned +=
      Math.max(0, Math.floor(report.scrapEarned ?? 0)) + scrapBonus;
  }

  nextSave.pilotXp = Math.max(0, nextSave.pilotXp + xpGained);
  const newLevelInfo = getPilotLevelInfo(nextSave.pilotXp);
  nextSave.pilotLevel = newLevelInfo.level;
  nextSave.scrap = Math.max(0, Math.floor(nextSave.scrap + scrapBonus));

  if (nextSave.activeContracts.length < ACTIVE_CONTRACT_SLOTS) {
    const used = nextSave.activeContracts.map((c) => c.templateId);
    while (nextSave.activeContracts.length < ACTIVE_CONTRACT_SLOTS) {
      const next = rollNextContract(used, nextSave.lastUpdatedAt + nextSave.activeContracts.length * 997);
      used.push(next.templateId);
      nextSave.activeContracts.push(next);
    }
  }

  const completedContractIds: string[] = [];
  if (report.mode !== 'test_range') {
    for (const contract of nextSave.activeContracts) {
      if (contract.completed || contract.claimed) continue;
      const delta = getContractIncrement(contract.metric, report);
      if (delta.amount <= 0) continue;
      if (delta.mode === 'add') {
        contract.current = Math.min(contract.target, contract.current + delta.amount);
      } else {
        contract.current = Math.min(contract.target, Math.max(contract.current, delta.amount));
      }
      if (contract.current >= contract.target) {
        contract.completed = true;
        completedContractIds.push(contract.id);
      }
    }
  }

  const newlyUnlockedAchievementIds = syncAchievements(nextSave);

  return {
    xpGained,
    scrapBonus,
    previousLevel,
    newLevel: newLevelInfo.level,
    leveledUp: newLevelInfo.level > previousLevel,
    newlyUnlockedAchievementIds,
    completedContractIds,
    save: nextSave,
  };
}
