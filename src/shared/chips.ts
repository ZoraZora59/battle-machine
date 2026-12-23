import type {
  ChipRarity,
  DailyChallengeSpec,
  DailyMutatorDef,
  DailyMutatorId,
  PveStageId,
  TacticalChipDef,
} from './types';

export const TACTICAL_CHIPS: readonly TacticalChipDef[] = [
  // === Common (8) ===
  {
    id: 'chip_ap_rounds',
    name: '穿甲弹芯',
    nameEn: 'AP Core',
    rarity: 'common',
    tag: '火力',
    chip: '主炮伤+16%',
    color: '#f2a43b',
    icon: 'crosshair',
    stackable: true,
    maxStacks: 3,
    effectKey: 'primary_damage_pct',
    value: 0.16,
  },
  {
    id: 'chip_quick_loader',
    name: '快装弹鼓',
    nameEn: 'Quick Drum',
    rarity: 'common',
    tag: '装填',
    chip: '装填速度+22%',
    color: '#6ec47e',
    icon: 'gear',
    stackable: true,
    maxStacks: 3,
    effectKey: 'ammo_regen_pct',
    value: 0.22,
  },
  {
    id: 'chip_reactive_plate',
    name: '反应装甲',
    nameEn: 'Reactive Plate',
    rarity: 'common',
    tag: '生存',
    chip: '上限+60 · 回血60',
    color: '#e09a3e',
    icon: 'shield',
    stackable: true,
    maxStacks: 3,
    effectKey: 'max_hp_flat',
    value: 60,
  },
  {
    id: 'chip_servo_boost',
    name: '伺服推进',
    nameEn: 'Servo Boost',
    rarity: 'common',
    tag: '机动',
    chip: '移速+14% · 冲刺冷-20%',
    color: '#7be3f6',
    icon: 'wings',
    stackable: true,
    maxStacks: 2,
    effectKey: 'mobility_pct',
    value: 0.14,
    secondaryValue: 0.2,
  },
  {
    id: 'chip_serrated_edge',
    name: '锯齿淬火',
    nameEn: 'Tempered Teeth',
    rarity: 'common',
    tag: '近战',
    chip: '近战伤+24% · 冷却-15%',
    color: '#ff6b57',
    icon: 'saw',
    stackable: true,
    maxStacks: 3,
    effectKey: 'melee_power_pct',
    value: 0.24,
    secondaryValue: 0.15,
  },
  {
    id: 'chip_extended_mag',
    name: '扩容弹匣',
    nameEn: 'Extended Mag',
    rarity: 'common',
    tag: '弹容',
    chip: '弹匣+30% · 储备+2匣',
    color: '#f5c542',
    icon: 'anvil',
    stackable: true,
    maxStacks: 2,
    effectKey: 'mag_size_pct',
    value: 0.3,
    secondaryValue: 2,
  },
  {
    id: 'chip_blast_charge',
    name: '高爆装药',
    nameEn: 'HE Charge',
    rarity: 'common',
    tag: '爆破',
    chip: '爆距+25% · 爆伤+12%',
    color: '#ff7b29',
    icon: 'flame',
    stackable: true,
    maxStacks: 2,
    effectKey: 'blast_radius_pct',
    value: 0.25,
    secondaryValue: 0.12,
  },
  {
    id: 'chip_field_repair',
    name: '战地快修',
    nameEn: 'Field Patch',
    rarity: 'common',
    tag: '回复',
    chip: '回复45%HP · 护甲+4',
    color: '#52d68a',
    icon: 'star',
    stackable: true,
    maxStacks: 3,
    effectKey: 'heal_pct_armor',
    value: 0.45,
    secondaryValue: 4,
  },

  // === Rare (6) ===
  {
    id: 'chip_vamp_core',
    name: '吸血核心',
    nameEn: 'Siphon Core',
    rarity: 'rare',
    tag: '回复',
    chip: '击杀回血12% · 暴击回血',
    color: '#e84a7f',
    icon: 'skull',
    stackable: true,
    maxStacks: 2,
    effectKey: 'kill_heal_pct',
    value: 0.12,
  },
  {
    id: 'chip_chain_volt',
    name: '连锁雷弧',
    nameEn: 'Arc Chain',
    rarity: 'rare',
    tag: '电磁',
    chip: '主炮命中弹射电弧18伤',
    color: '#56d8f5',
    icon: 'bolt',
    stackable: true,
    maxStacks: 2,
    effectKey: 'chain_lightning_dmg',
    value: 18,
  },
  {
    id: 'chip_pyro_napalm',
    name: '凝固汽油',
    nameEn: 'Napalm Gel',
    rarity: 'rare',
    tag: '烈焰',
    chip: '攻击点燃目标 · 灼烧+14',
    color: '#ff5f24',
    icon: 'flame',
    stackable: true,
    maxStacks: 2,
    effectKey: 'ignite_burn_dps',
    value: 14,
  },
  {
    id: 'chip_cryo_rounds',
    name: '极寒弹头',
    nameEn: 'Cryo Tips',
    rarity: 'rare',
    tag: '寒霜',
    chip: '命中冰缓30% · 易伤+15%',
    color: '#6be7ff',
    icon: 'crown',
    stackable: false,
    maxStacks: 1,
    effectKey: 'cryo_slow_ms',
    value: 1600,
    secondaryValue: 0.15,
  },
  {
    id: 'chip_overdrive_cell',
    name: '过载电池',
    nameEn: 'Overdrive Cell',
    rarity: 'rare',
    tag: '过载',
    chip: '过载充能+45% · 时长+25%',
    color: '#b47bff',
    icon: 'bolt',
    stackable: true,
    maxStacks: 2,
    effectKey: 'overdrive_charge_pct',
    value: 0.45,
    secondaryValue: 0.25,
  },
  {
    id: 'chip_dash_shock',
    name: '闪爆推力',
    nameEn: 'Shock Dash',
    rarity: 'rare',
    tag: '机动',
    chip: '冲刺释放震荡波35伤',
    color: '#63f7ff',
    icon: 'wings',
    stackable: true,
    maxStacks: 2,
    effectKey: 'dash_shock_dmg',
    value: 35,
  },

  // === Epic (4) ===
  {
    id: 'chip_twin_salvo',
    name: '双联过载炮',
    nameEn: 'Salvo Matrix',
    rarity: 'epic',
    tag: '史诗',
    chip: '主炮额外齐射+1发',
    color: '#ffd952',
    icon: 'crosshair',
    stackable: false,
    maxStacks: 1,
    effectKey: 'bonus_burst',
    value: 1,
  },
  {
    id: 'chip_orbital_support',
    name: '轨道支援信标',
    nameEn: 'Orbital Beacon',
    rarity: 'epic',
    tag: '史诗',
    chip: '每6秒天基光束轰击65伤',
    color: '#d56bff',
    icon: 'star',
    stackable: false,
    maxStacks: 1,
    effectKey: 'auto_orbital_sec',
    value: 6,
    secondaryValue: 65,
  },
  {
    id: 'chip_titan_second_wind',
    name: '不屈反应炉',
    nameEn: 'Phoenix Core',
    rarity: 'epic',
    tag: '史诗',
    chip: '濒死复活50%HP并爆破清屏',
    color: '#ff944d',
    icon: 'crown',
    stackable: false,
    maxStacks: 1,
    effectKey: 'revive_charge',
    value: 1,
  },
  {
    id: 'chip_crit_executioner',
    name: '处决火控芯',
    nameEn: 'Executioner AI',
    rarity: 'epic',
    tag: '史诗',
    chip: '暴击+25% · 残血+45%伤',
    color: '#ff4c78',
    icon: 'skull',
    stackable: false,
    maxStacks: 1,
    effectKey: 'crit_execute',
    value: 0.25,
    secondaryValue: 0.45,
  },
] as const;

const CHIP_MAP = new Map<string, TacticalChipDef>(TACTICAL_CHIPS.map((c) => [c.id, c]));

const RARITY_WEIGHTS: Readonly<Record<ChipRarity, number>> = {
  common: 55,
  rare: 32,
  epic: 13,
};

export function getChipById(id: string): TacticalChipDef | undefined {
  return CHIP_MAP.get(id);
}

export function rollChipDraftChoices(
  ownedIds: readonly string[],
  rng: () => number = Math.random,
  count: number = 3,
): TacticalChipDef[] {
  const stackCounts = new Map<string, number>();
  for (const id of ownedIds) {
    stackCounts.set(id, (stackCounts.get(id) ?? 0) + 1);
  }

  let pool = TACTICAL_CHIPS.filter((chip) => {
    const owned = stackCounts.get(chip.id) ?? 0;
    const cap = chip.maxStacks ?? (chip.stackable ? 3 : 1);
    return owned < cap;
  });

  if (pool.length === 0) {
    pool = [...TACTICAL_CHIPS];
  }

  const chosen: TacticalChipDef[] = [];
  const available = [...pool];
  const targetCount = Math.min(Math.max(1, Math.floor(count)), available.length);

  for (let i = 0; i < targetCount; i++) {
    let totalWeight = 0;
    for (const item of available) {
      totalWeight += RARITY_WEIGHTS[item.rarity];
    }
    const r = Math.max(0, Math.min(0.999999, rng())) * totalWeight;
    let acc = 0;
    let pickIdx = available.length - 1;
    for (let j = 0; j < available.length; j++) {
      acc += RARITY_WEIGHTS[available[j]!.rarity];
      if (r < acc) {
        pickIdx = j;
        break;
      }
    }
    const [picked] = available.splice(pickIdx, 1);
    if (picked) {
      chosen.push({ ...picked });
    }
  }

  return chosen;
}

export const DAILY_MUTATORS: readonly DailyMutatorDef[] = [
  {
    id: 'low_gravity',
    name: '低重力场',
    nameEn: 'Low Gravity',
    chip: '重力-38% · 滞空飙升',
    color: '#8c7bff',
    icon: 'wings',
  },
  {
    id: 'glass_cannon',
    name: '玻璃大炮',
    nameEn: 'Glass Cannon',
    chip: '全场伤+60% · 血量-25%',
    color: '#ff4c5b',
    icon: 'crosshair',
  },
  {
    id: 'vampiric_armor',
    name: '噬血装甲',
    nameEn: 'Vampiric Armor',
    chip: '击杀回血18% · 无补给包',
    color: '#e84a7f',
    icon: 'skull',
  },
  {
    id: 'turbo_reload',
    name: '极速弹链',
    nameEn: 'Turbo Reload',
    chip: '装填×2 · 射速+30%',
    color: '#f5c542',
    icon: 'gear',
  },
  {
    id: 'cryo_storm',
    name: '极寒风暴',
    nameEn: 'Cryo Storm',
    chip: '周期冰缓 · 护甲+8',
    color: '#56d8f5',
    icon: 'crown',
  },
  {
    id: 'elite_surge',
    name: '精英狂潮',
    nameEn: 'Elite Surge',
    chip: '全员精英化 · 废料×1.8',
    color: '#ff7b29',
    icon: 'flame',
  },
] as const;

const DAILY_MUTATOR_MAP = new Map<DailyMutatorId, DailyMutatorDef>(
  DAILY_MUTATORS.map((m) => [m.id, m]),
);

const DAILY_STAGE_THEMES: readonly PveStageId[] = [
  'ruins',
  'foundry',
  'fortress',
  'glacier',
  'orbital',
];

export function getDailyMutatorById(id: DailyMutatorId): DailyMutatorDef {
  return DAILY_MUTATOR_MAP.get(id) ?? DAILY_MUTATORS[0]!;
}

export function formatDailyDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function hashString32(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function getDailyChallengeSpec(dateKey?: string): DailyChallengeSpec {
  const normalizedKey =
    typeof dateKey === 'string' && DATE_KEY_RE.test(dateKey.trim())
      ? dateKey.trim()
      : formatDailyDateKey();
  const seed = hashString32(`battle_machine_daily_${normalizedKey}`);
  const rng = mulberry32(seed);

  const ids = DAILY_MUTATORS.map((m) => m.id);
  const firstIdx = Math.floor(rng() * ids.length) % ids.length;
  const first = ids[firstIdx]!;
  const rest = ids.filter((id) => id !== first);
  const secondIdx = Math.floor(rng() * rest.length) % rest.length;
  const second = rest[secondIdx]!;

  const themeIdx = Math.floor(rng() * DAILY_STAGE_THEMES.length) % DAILY_STAGE_THEMES.length;
  const arenaTheme = DAILY_STAGE_THEMES[themeIdx]!;
  const rewardScrap = 360 + Math.floor(rng() * 5) * 30;

  return {
    dateKey: normalizedKey,
    seed,
    mutators: [first, second],
    arenaTheme,
    rewardScrap,
  };
}
