import type {
  AiDifficulty,
  PartMilestoneDef,
  PartUpgradeTrack,
  SaveData,
  UpgradablePartId,
  UpgradableSlot,
  VehicleBlueprint,
  VehicleUpgradeLevels,
} from './types';

export const MAX_PART_UPGRADE_LEVEL = 6;
export const MILESTONE_TIER1_LEVEL = 3;
export const MILESTONE_TIER2_LEVEL = 6;
export const PVP_UPGRADE_POINT_BUDGET = 10;
export const PVE_UPGRADE_COSTS = [55, 95, 150, 220, 310, 420] as const;

export const UPGRADABLE_SLOTS: readonly UpgradableSlot[] = [
  'hull',
  'chassis',
  'primary',
  'secondary',
] as const;

const SLOT_LABELS: Readonly<Record<UpgradableSlot, string>> = {
  hull: '体',
  chassis: '行',
  primary: '炮',
  secondary: '副',
};

export const PART_UPGRADE_TRACKS: Readonly<Record<UpgradablePartId, PartUpgradeTrack>> = {
  // === Primary Weapons (5) ===
  primary_howitzer: {
    partId: 'primary_howitzer',
    slot: 'primary',
    perLevelChip: '伤+4.1 速+0.08 装填-30',
    perLevel: { primaryDamage: 4.1, fireRate: 0.08, blastRadius: 3, ammoRegenMs: -30 },
    atLevels: {
      2: { magSize: 1 },
      4: { magSize: 1 },
      6: { magSize: 1, blastRadius: 18 },
    },
    milestone1: {
      level: 3,
      id: 'howitzer_frag',
      name: '定向破片',
      chip: '前向穿扫×3',
    },
    milestone2: {
      level: 6,
      id: 'howitzer_thermobaric',
      name: '炽焰温压',
      chip: '范围+18 · 灼烧',
    },
  },
  primary_twin_mg: {
    partId: 'primary_twin_mg',
    slot: 'primary',
    perLevelChip: '伤+0.80 速+0.16 装填-30',
    perLevel: { primaryDamage: 0.80, fireRate: 0.16, magSize: 2, spreadDeg: -0.25, ammoRegenMs: -30 },
    atLevels: {
      3: { burstCount: 1 },
    },
    milestone1: {
      level: 3,
      id: 'mg_triple_burst',
      name: '三联齐射',
      chip: '齐射×3',
    },
    milestone2: {
      level: 6,
      id: 'mg_overheat_ap',
      name: '过热穿甲',
      chip: '高热+25% · 破甲',
    },
  },
  primary_railgun: {
    partId: 'primary_railgun',
    slot: 'primary',
    perLevelChip: '伤+6.6 速+0.025 装填-65',
    perLevel: { primaryDamage: 6.6, fireRate: 0.025, ammoRegenMs: -65, projectileSpeed: 40 },
    atLevels: {
      3: { magSize: 1 },
      6: { magSize: 1 },
    },
    milestone1: {
      level: 3,
      id: 'rail_arc',
      name: '电磁裂弧',
      chip: '命中连锁电弧',
    },
    milestone2: {
      level: 6,
      id: 'rail_super_emp',
      name: '超导破盾',
      chip: '穿甲75% · 重破盾',
    },
  },
  primary_mortar: {
    partId: 'primary_mortar',
    slot: 'primary',
    perLevelChip: '伤+6.3 爆+6 装填-44',
    perLevel: { primaryDamage: 6.3, blastRadius: 6, ammoRegenMs: -44 },
    atLevels: {
      3: { magSize: 1 },
      6: { magSize: 1 },
    },
    milestone1: {
      level: 3,
      id: 'mortar_cluster',
      name: '空爆弹雨',
      chip: '顶峰分裂×3',
    },
    milestone2: {
      level: 6,
      id: 'mortar_concussion',
      name: '震荡地裂',
      chip: '眩晕0.42s · 破甲',
    },
  },
  primary_plasma: {
    partId: 'primary_plasma',
    slot: 'primary',
    perLevelChip: '伤+4.0 速+0.14 装填-38',
    perLevel: { primaryDamage: 4.0, fireRate: 0.14, blastRadius: 3.5, magSize: 1, ammoRegenMs: -38 },
    milestone1: {
      level: 3,
      id: 'plasma_ricochet',
      name: '能量弹射',
      chip: '弹射×1',
    },
    milestone2: {
      level: 6,
      id: 'plasma_singularity',
      name: '过载奇点',
      chip: '引力聚敌 · 破盾',
    },
  },
  primary_shotgun: {
    partId: 'primary_shotgun',
    slot: 'primary',
    perLevelChip: '伤+0.75 速+0.08 扩-0.35',
    perLevel: { primaryDamage: 0.75, fireRate: 0.08, spreadDeg: -0.35 },
    atLevels: {
      3: { burstCount: 1 },
      6: { burstCount: 1, magSize: 2 },
    },
    milestone1: {
      level: 3,
      id: 'shotgun_magnum',
      name: '重装弹簇',
      chip: '弹丸+1 · 近距击退',
    },
    milestone2: {
      level: 6,
      id: 'shotgun_dragon',
      name: '龙息炽散',
      chip: '燃烧 · 弹丸+1 · 弹容+2',
    },
  },
  primary_missile: {
    partId: 'primary_missile',
    slot: 'primary',
    perLevelChip: '伤+1.1 爆+2 装填-24',
    perLevel: { primaryDamage: 1.1, blastRadius: 2, ammoRegenMs: -24 },
    atLevels: {
      3: { burstCount: 1 },
      6: { magSize: 2 },
    },
    milestone1: {
      level: 3,
      id: 'missile_salvo',
      name: '三联蜂群',
      chip: '齐射×3 · 强追踪',
    },
    milestone2: {
      level: 6,
      id: 'missile_thermo',
      name: '温压核弹头',
      chip: '弹容+2 · 破盾爆破',
    },
  },

  // === Secondary Weapons (7) ===
  secondary_chainsaw: {
    partId: 'secondary_chainsaw',
    slot: 'secondary',
    perLevelChip: '锯+9.5 伤+3.3 距+5 冷-22',
    perLevel: { sawDps: 9.5, meleeDamage: 3.3, meleeRange: 5, meleeCooldownMs: -22 },
    milestone1: {
      level: 3,
      id: 'saw_vamp',
      name: '吸血锯齿',
      chip: '切割回血',
    },
    milestone2: {
      level: 6,
      id: 'saw_wave',
      name: '锯刃气浪',
      chip: '斩出远程锯波',
    },
  },
  secondary_flipper: {
    partId: 'secondary_flipper',
    slot: 'secondary',
    perLevelChip: '伤+5.5 掀+22 击退+24',
    perLevel: { meleeDamage: 5.5, flipForce: 22, knockback: 24, meleeCooldownMs: -34 },
    milestone1: {
      level: 3,
      id: 'flipper_quake',
      name: '高压震地',
      chip: '前向震波浮空',
    },
    milestone2: {
      level: 6,
      id: 'flipper_deflect',
      name: '重压弹反',
      chip: '挥铲反弹炮弹',
    },
  },
  secondary_drill: {
    partId: 'secondary_drill',
    slot: 'secondary',
    perLevelChip: '伤+3.4 锯+5.5 距+3 冷-20',
    perLevel: { meleeDamage: 3.4, sawDps: 5.5, meleeRange: 3, meleeCooldownMs: -20 },
    milestone1: {
      level: 3,
      id: 'drill_armor',
      name: '钻甲霸体',
      chip: '冲刺减伤60% · 霸体',
    },
    milestone2: {
      level: 6,
      id: 'drill_shatter',
      name: '碎盾爆钻',
      chip: '瞬破护盾 · 爆破',
    },
  },
  secondary_flamer: {
    partId: 'secondary_flamer',
    slot: 'secondary',
    perLevelChip: '伤+2.3 灼+4 距+9 冷-30',
    perLevel: { meleeDamage: 2.3, burnDps: 4.0, meleeRange: 9, meleeCooldownMs: -30 },
    milestone1: {
      level: 3,
      id: 'flamer_wide',
      name: '宽幅烈焰',
      chip: '5股火浪 · 长灼烧',
    },
    milestone2: {
      level: 6,
      id: 'flamer_detonate',
      name: '爆燃引爆',
      chip: '灼烧目标殉爆',
    },
  },
  secondary_hook: {
    partId: 'secondary_hook',
    slot: 'secondary',
    perLevelChip: '伤+3 距+12 冷-36',
    perLevel: { meleeDamage: 3.0, meleeRange: 12, meleeCooldownMs: -36 },
    milestone1: {
      level: 3,
      id: 'hook_shock',
      name: '高压麻痹',
      chip: '长眩晕 · 削盾',
    },
    milestone2: {
      level: 6,
      id: 'hook_nova',
      name: '磁暴回拉',
      chip: '回弹+2 · 磁暴环',
    },
  },
  secondary_emp: {
    partId: 'secondary_emp',
    slot: 'secondary',
    perLevelChip: '伤+2.2 距+8 冷-30',
    perLevel: { meleeDamage: 2.2, meleeRange: 8, knockback: 12, meleeCooldownMs: -30 },
    milestone1: {
      level: 3,
      id: 'emp_overclock',
      name: '高压脉震',
      chip: '眩晕延长 · 清弹幕',
    },
    milestone2: {
      level: 6,
      id: 'emp_blackout',
      name: '全域断电',
      chip: '瞬破护盾 · 连锁雷环',
    },
  },
  secondary_turret: {
    partId: 'secondary_turret',
    slot: 'secondary',
    perLevelChip: '伤+2.5 距+10 冷-50',
    perLevel: { meleeDamage: 2.5, meleeRange: 10, meleeCooldownMs: -50 },
    milestone1: {
      level: 3,
      id: 'turret_twin',
      name: '双联速射台',
      chip: '双发连射 · 耐久+40%',
    },
    milestone2: {
      level: 6,
      id: 'turret_missile_pod',
      name: '导弹防空塔',
      chip: '间歇齐射微型导弹',
    },
  },

  // === Hulls (6) ===
  hull_scout: {
    partId: 'hull_scout',
    slot: 'hull',
    perLevelChip: 'HP+20 甲+1.5 速+6 装填-18',
    perLevel: { hp: 20, armor: 1.5, moveSpeed: 6, jumpPower: 5, ammoRegenMs: -18 },
    milestone1: {
      level: 3,
      id: 'scout_evade',
      name: '轻盈闪避',
      chip: '起跳短暂无敌',
    },
    milestone2: {
      level: 6,
      id: 'scout_speedload',
      name: '疾风装填',
      chip: '高速装填+35%',
    },
  },
  hull_bastion: {
    partId: 'hull_bastion',
    slot: 'hull',
    perLevelChip: 'HP+22 甲+2.5 后坐-1',
    perLevel: { hp: 22, armor: 2.5, recoil: -1 },
    milestone1: {
      level: 3,
      id: 'bastion_thorns',
      name: '反震装甲',
      chip: '近距反伤18%',
    },
    milestone2: {
      level: 6,
      id: 'bastion_regen',
      name: '壁垒自修',
      chip: '脱战缓修生命',
    },
  },
  hull_spike: {
    partId: 'hull_spike',
    slot: 'hull',
    perLevelChip: 'HP+17 甲+1.5 近+2.5 击退+12',
    perLevel: { hp: 17, armor: 1.5, meleeDamage: 2.5, knockback: 12 },
    milestone1: {
      level: 3,
      id: 'spike_ram_stun',
      name: '重刺破甲',
      chip: '冲撞+12 · 眩晕',
    },
    milestone2: {
      level: 6,
      id: 'spike_frenzy',
      name: '狂飙冲锋',
      chip: '近战后提速增伤',
    },
  },
  hull_dome: {
    partId: 'hull_dome',
    slot: 'hull',
    perLevelChip: 'HP+20 甲+1.9 装填-20',
    perLevel: { hp: 20, armor: 1.9, ammoRegenMs: -20 },
    atLevels: {
      4: { magSize: 1 },
    },
    milestone1: {
      level: 3,
      id: 'dome_firecontrol',
      name: '战术火控',
      chip: '连击暴击+15%',
    },
    milestone2: {
      level: 6,
      id: 'dome_core',
      name: '能量核心',
      chip: '盾冷-22% / 增益+45%',
    },
  },
  hull_titan: {
    partId: 'hull_titan',
    slot: 'hull',
    perLevelChip: 'HP+16 甲+1.4 后坐-1',
    perLevel: { hp: 16, armor: 1.4, recoil: -1 },
    milestone1: {
      level: 3,
      id: 'titan_aegis',
      name: '反应装甲板',
      chip: '定时格挡重击35%',
    },
    milestone2: {
      level: 6,
      id: 'titan_fortress',
      name: '泰坦不屈核',
      chip: '低血减伤30% · 反震',
    },
  },
  hull_viper: {
    partId: 'hull_viper',
    slot: 'hull',
    perLevelChip: 'HP+16 甲+1.5 速+7 近+2',
    perLevel: { hp: 16, armor: 1.5, moveSpeed: 7, jumpPower: 5, meleeDamage: 2 },
    milestone1: {
      level: 3,
      id: 'viper_phase',
      name: '影袭残像',
      chip: '冲刺无敌 · 冷却-25%',
    },
    milestone2: {
      level: 6,
      id: 'viper_execute',
      name: '致命收割',
      chip: '冲刺后首击暴击+40%',
    },
  },

  // === Chassis (6) ===
  chassis_saw_wheel: {
    partId: 'chassis_saw_wheel',
    slot: 'chassis',
    perLevelChip: 'HP+7 甲+1 速+5 锯+4.5 装填-8',
    perLevel: { hp: 7, armor: 1.0, moveSpeed: 5, contactSawDps: 4.5, meleeDamage: 2, ammoRegenMs: -8 },
    milestone1: {
      level: 3,
      id: 'saw_wheel_shred',
      name: '碎铁碾压',
      chip: '碾压破甲35%',
    },
    milestone2: {
      level: 6,
      id: 'saw_wheel_slam',
      name: '涡轮锯轮',
      chip: '重落释放锯震',
    },
  },
  chassis_twin_tread: {
    partId: 'chassis_twin_tread',
    slot: 'chassis',
    perLevelChip: 'HP+8 甲+1.2 速+3.5 后坐-1.5',
    perLevel: { hp: 8, armor: 1.2, moveSpeed: 3.5, recoil: -1.5 },
    milestone1: {
      level: 3,
      id: 'tread_siege',
      name: '稳固炮台',
      chip: '站桩射速+18% · 稳瞄',
    },
    milestone2: {
      level: 6,
      id: 'tread_anchor',
      name: '重装锚定',
      chip: '抗击退45% · 抗掀翻',
    },
  },
  chassis_quad_leg: {
    partId: 'chassis_quad_leg',
    slot: 'chassis',
    perLevelChip: 'HP+7 甲+0.8 跃+10 击退+10',
    perLevel: { hp: 7, armor: 0.8, moveSpeed: 5, jumpPower: 10, knockback: 10 },
    atLevels: {
      6: { airJumps: 1 },
    },
    milestone1: {
      level: 3,
      id: 'quad_stomp',
      name: '重力踏击',
      chip: '重落震飞敌机',
    },
    milestone2: {
      level: 6,
      id: 'quad_triple_jump',
      name: '三段跃击',
      chip: '空中跳跃+1',
    },
  },
  chassis_hover_jet: {
    partId: 'chassis_hover_jet',
    slot: 'chassis',
    perLevelChip: 'HP+4 速+6 跃+5 装填-14',
    perLevel: { hp: 4, moveSpeed: 6, jumpPower: 5, ammoRegenMs: -14 },
    milestone1: {
      level: 3,
      id: 'hover_air_aim',
      name: '悬空稳瞄',
      chip: '滞空主炮+15%',
    },
    milestone2: {
      level: 6,
      id: 'hover_dash',
      name: '喷射突进',
      chip: '空跳水平推进',
    },
  },
  chassis_mag_track: {
    partId: 'chassis_mag_track',
    slot: 'chassis',
    perLevelChip: 'HP+8 甲+1.2 速+4 后坐-1.5',
    perLevel: { hp: 8, armor: 1.2, moveSpeed: 4, recoil: -1.5 },
    milestone1: {
      level: 3,
      id: 'mag_cryo_immune',
      name: '磁锁防滑',
      chip: '免疫冰面打滑与减速',
    },
    milestone2: {
      level: 6,
      id: 'mag_flux',
      name: '磁暴过载轮',
      chip: '移动充能 · 碰触电击',
    },
  },
  chassis_omni_wheel: {
    partId: 'chassis_omni_wheel',
    slot: 'chassis',
    perLevelChip: 'HP+7 速+8 锯+4 冷-16',
    perLevel: { hp: 7, moveSpeed: 8, jumpPower: 7, meleeDamage: 2.5, contactSawDps: 4, meleeCooldownMs: -16 },
    atLevels: {
      6: { airJumps: 1 },
    },
    milestone1: {
      level: 3,
      id: 'omni_drift',
      name: '零摩擦漂移',
      chip: '转向瞬加速 · 闪避弹幕',
    },
    milestone2: {
      level: 6,
      id: 'omni_vortex',
      name: '涡轮三段跳',
      chip: '空跳+1 · 冲刺增距',
    },
  },
};

const VALID_UPGRADABLE_SLOT_SET = new Set<string>(UPGRADABLE_SLOTS);
const VALID_UPGRADABLE_PART_SET = new Set<string>(Object.keys(PART_UPGRADE_TRACKS));

export function createZeroUpgrades(): VehicleUpgradeLevels {
  return { hull: 0, chassis: 0, primary: 0, secondary: 0 };
}

export function isUpgradableSlot(slot: string): slot is UpgradableSlot {
  return VALID_UPGRADABLE_SLOT_SET.has(slot);
}

export function isUpgradablePartId(partId: string): partId is UpgradablePartId {
  return VALID_UPGRADABLE_PART_SET.has(partId);
}

export function getUpgradeTrack(partId: UpgradablePartId): PartUpgradeTrack {
  return PART_UPGRADE_TRACKS[partId];
}

export function getNextUpgradeCost(currentLevel: number): number | null {
  const lv = clampLevel(currentLevel);
  if (lv >= MAX_PART_UPGRADE_LEVEL) return null;
  return PVE_UPGRADE_COSTS[lv] ?? null;
}

export function clampLevel(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_PART_UPGRADE_LEVEL, Math.floor(value)));
}

export function sanitizeUpgradeLevels(raw?: Partial<VehicleUpgradeLevels> | null): VehicleUpgradeLevels {
  if (!raw || typeof raw !== 'object') {
    return createZeroUpgrades();
  }
  return {
    hull: clampLevel(raw.hull),
    chassis: clampLevel(raw.chassis),
    primary: clampLevel(raw.primary),
    secondary: clampLevel(raw.secondary),
  };
}

export function sumUpgradePoints(levels?: Partial<VehicleUpgradeLevels> | null): number {
  const clean = sanitizeUpgradeLevels(levels);
  return clean.hull + clean.chassis + clean.primary + clean.secondary;
}

export function clampUpgradeBudget(
  levels?: Partial<VehicleUpgradeLevels> | null,
  budget: number = PVP_UPGRADE_POINT_BUDGET,
): VehicleUpgradeLevels {
  const clean = sanitizeUpgradeLevels(levels);
  const maxBudget = Math.max(0, Math.floor(budget));
  let total = sumUpgradePoints(clean);
  if (total <= maxBudget) return clean;

  // Deterministic trim order preserves weapon build identity as long as possible.
  const trimOrder: UpgradableSlot[] = ['chassis', 'hull', 'secondary', 'primary'];
  for (const slot of trimOrder) {
    if (total <= maxBudget) break;
    const excess = total - maxBudget;
    const drop = Math.min(clean[slot], excess);
    clean[slot] -= drop;
    total -= drop;
  }
  return clean;
}

export function getBlueprintPartIdForSlot(
  bp: Pick<VehicleBlueprint, 'hullId' | 'chassisId' | 'primaryId' | 'secondaryId'>,
  slot: UpgradableSlot,
): UpgradablePartId {
  switch (slot) {
    case 'hull':
      return bp.hullId;
    case 'chassis':
      return bp.chassisId;
    case 'primary':
      return bp.primaryId;
    case 'secondary':
      return bp.secondaryId;
  }
}

export const PRESET_PVP_UPGRADE_BUILDS: Readonly<Record<string, VehicleUpgradeLevels>> = {
  preset_iron_reaper: { hull: 1, chassis: 3, primary: 3, secondary: 3 },
  preset_sand_viper: { hull: 3, chassis: 1, primary: 3, secondary: 3 },
  preset_hazard_bull: { hull: 2, chassis: 2, primary: 3, secondary: 3 },
  preset_pyro_strider: { hull: 3, chassis: 1, primary: 3, secondary: 3 },
  preset_storm_dome: { hull: 1, chassis: 3, primary: 3, secondary: 3 },
  preset_frost_breaker: { hull: 2, chassis: 1, primary: 4, secondary: 3 },
  preset_sky_hunter: { hull: 2, chassis: 4, primary: 2, secondary: 2 },
};

export function getPresetDefaultPvpUpgrades(bp: VehicleBlueprint): VehicleUpgradeLevels {
  const preset = PRESET_PVP_UPGRADE_BUILDS[bp.id];
  if (preset) {
    return clampUpgradeBudget(preset, PVP_UPGRADE_POINT_BUDGET);
  }
  return { hull: 1, chassis: 0, primary: 6, secondary: 3 };
}

export function getPveLevelsForBlueprint(
  bp: Pick<VehicleBlueprint, 'hullId' | 'chassisId' | 'primaryId' | 'secondaryId'>,
  partUpgrades?: Partial<Record<UpgradablePartId, number>> | null,
): VehicleUpgradeLevels {
  if (!partUpgrades) return createZeroUpgrades();
  return {
    hull: clampLevel(partUpgrades[bp.hullId]),
    chassis: clampLevel(partUpgrades[bp.chassisId]),
    primary: clampLevel(partUpgrades[bp.primaryId]),
    secondary: clampLevel(partUpgrades[bp.secondaryId]),
  };
}

function cloneBlueprintShallow(bp: VehicleBlueprint): VehicleBlueprint {
  return {
    ...bp,
    emblem: { ...bp.emblem, pixelGrid: [...bp.emblem.pixelGrid] },
    ...(bp.upgrades ? { upgrades: sanitizeUpgradeLevels(bp.upgrades) } : {}),
    ...(bp.pvpUpgrades ? { pvpUpgrades: sanitizeUpgradeLevels(bp.pvpUpgrades) } : {}),
  };
}

export function resolvePveBlueprint(
  bp: VehicleBlueprint,
  partUpgrades?: Partial<Record<UpgradablePartId, number>> | null,
): VehicleBlueprint {
  const copy = cloneBlueprintShallow(bp);
  copy.upgrades = getPveLevelsForBlueprint(bp, partUpgrades);
  return copy;
}

export function resolvePvpBlueprint(
  bp: VehicleBlueprint,
  budget: number = PVP_UPGRADE_POINT_BUDGET,
): VehicleBlueprint {
  const copy = cloneBlueprintShallow(bp);
  const raw = bp.pvpUpgrades ?? getPresetDefaultPvpUpgrades(bp);
  const clean = clampUpgradeBudget(raw, budget);
  copy.pvpUpgrades = { ...clean };
  copy.upgrades = { ...clean };
  return copy;
}

export function enforcePvpBlueprintBudget(
  bp: VehicleBlueprint,
  budget: number = PVP_UPGRADE_POINT_BUDGET,
): VehicleBlueprint {
  const copy = cloneBlueprintShallow(bp);
  if (copy.upgrades) {
    copy.upgrades = clampUpgradeBudget(copy.upgrades, budget);
  }
  if (copy.pvpUpgrades) {
    copy.pvpUpgrades = clampUpgradeBudget(copy.pvpUpgrades, budget);
  }
  return copy;
}

export const AI_DIFFICULTIES: readonly AiDifficulty[] = [
  'rookie',
  'easy',
  'normal',
  'hard',
  'nightmare',
];

export function getAiPvpPointBudget(difficulty: AiDifficulty): number {
  switch (difficulty) {
    case 'rookie':
      return 0;
    case 'easy':
      return 4;
    case 'normal':
      return 7;
    case 'hard':
    case 'nightmare':
      return PVP_UPGRADE_POINT_BUDGET;
  }
}

export function buildAiPvpBlueprint(
  bp: VehicleBlueprint,
  difficulty: AiDifficulty,
): VehicleBlueprint {
  const copy = cloneBlueprintShallow(bp);
  const budget = getAiPvpPointBudget(difficulty);
  if (budget === 0) {
    const zeros = createZeroUpgrades();
    copy.upgrades = zeros;
    copy.pvpUpgrades = { ...zeros };
    return copy;
  }

  const isMelee =
    bp.secondaryId === 'secondary_chainsaw' ||
    bp.secondaryId === 'secondary_drill' ||
    bp.chassisId === 'chassis_saw_wheel';
  const isNightmareMelee =
    isMelee || bp.secondaryId === 'secondary_flipper';
  const isControlSecondary =
    bp.secondaryId === 'secondary_hook' ||
    bp.secondaryId === 'secondary_flipper' ||
    bp.secondaryId === 'secondary_flamer' ||
    bp.secondaryId === 'secondary_emp' ||
    bp.secondaryId === 'secondary_turret';
  const isAgileChassis =
    bp.chassisId === 'chassis_quad_leg' ||
    bp.chassisId === 'chassis_hover_jet' ||
    bp.chassisId === 'chassis_omni_wheel';

  let build: VehicleUpgradeLevels;
  if (difficulty === 'nightmare') {
    if (isNightmareMelee) {
      build =
        bp.chassisId === 'chassis_saw_wheel' || bp.chassisId === 'chassis_quad_leg'
          ? { hull: 1, chassis: 3, primary: 0, secondary: 6 }
          : { hull: 1, chassis: 0, primary: 3, secondary: 6 };
    } else if (isAgileChassis && !isControlSecondary) {
      build = { hull: 1, chassis: 3, primary: 6, secondary: 0 };
    } else {
      build = { hull: 1, chassis: 0, primary: 6, secondary: 3 };
    }
  } else if (budget === 4) {
    build = isMelee
      ? { hull: 1, chassis: 0, primary: 0, secondary: 3 }
      : { hull: 1, chassis: 0, primary: 3, secondary: 0 };
  } else if (budget === 7) {
    build = isMelee
      ? { hull: 1, chassis: 0, primary: 3, secondary: 3 }
      : { hull: 1, chassis: 0, primary: 3, secondary: 3 };
  } else {
    build = isMelee
      ? { hull: 1, chassis: 3, primary: 0, secondary: 6 }
      : { hull: 1, chassis: 0, primary: 6, secondary: 3 };
  }
  const clean = clampUpgradeBudget(build, budget);
  copy.upgrades = clean;
  copy.pvpUpgrades = { ...clean };
  return copy;
}

export function getSlotUpgradeLevel(
  bp: Pick<VehicleBlueprint, 'upgrades'>,
  slot: UpgradableSlot,
): number {
  return bp.upgrades ? clampLevel(bp.upgrades[slot]) : 0;
}

export function hasPartMilestone(
  bp: Pick<VehicleBlueprint, 'upgrades'>,
  slot: UpgradableSlot,
  tier: 1 | 2,
): boolean {
  const lv = getSlotUpgradeLevel(bp, slot);
  return lv >= (tier === 1 ? MILESTONE_TIER1_LEVEL : MILESTONE_TIER2_LEVEL);
}

export function getActiveMilestoneCount(
  bp: Pick<VehicleBlueprint, 'upgrades'>,
): number {
  if (!bp.upgrades) return 0;
  let count = 0;
  for (const slot of UPGRADABLE_SLOTS) {
    const lv = clampLevel(bp.upgrades[slot]);
    if (lv >= MILESTONE_TIER1_LEVEL) count += 1;
    if (lv >= MILESTONE_TIER2_LEVEL) count += 1;
  }
  return count;
}

export function getSlotMilestones(
  bp: Pick<VehicleBlueprint, 'hullId' | 'chassisId' | 'primaryId' | 'secondaryId'>,
  slot: UpgradableSlot,
): [PartMilestoneDef, PartMilestoneDef] {
  const track = getUpgradeTrack(getBlueprintPartIdForSlot(bp, slot));
  return [track.milestone1, track.milestone2];
}

export function formatUpgradeSummary(levels?: Partial<VehicleUpgradeLevels> | null): string {
  const clean = sanitizeUpgradeLevels(levels);
  return UPGRADABLE_SLOTS.map((slot) => `${SLOT_LABELS[slot]}${clean[slot]}`).join(' ');
}

export function canAffordAnyBlueprintUpgrade(
  bp: VehicleBlueprint,
  save: Pick<SaveData, 'scrap' | 'partUpgrades' | 'sandboxAllUnlocked'>,
): boolean {
  if (save.sandboxAllUnlocked) return false;
  for (const slot of UPGRADABLE_SLOTS) {
    const partId = getBlueprintPartIdForSlot(bp, slot);
    const lv = clampLevel(save.partUpgrades?.[partId]);
    const cost = getNextUpgradeCost(lv);
    if (cost !== null && save.scrap >= cost) {
      return true;
    }
  }
  return false;
}
