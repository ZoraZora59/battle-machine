import type {
  ActiveSynergySnapshot,
  PilotId,
  SynergyTag,
  UpgradablePartId,
  VehicleBlueprint,
} from './types';

export interface SynergyDef {
  id: SynergyTag;
  name: string;
  nameEn: string;
  color: string;
  icon: string;
  tier1Count: 2;
  tier2Count: 3;
  tier1Chip: string;
  tier2Chip: string;
}

export const SYNERGY_DEFS: readonly SynergyDef[] = [
  {
    id: 'heavy',
    name: '重甲铁壁',
    nameEn: 'Heavy Bastion',
    color: '#e09a3e',
    icon: 'shield',
    tier1Count: 2,
    tier2Count: 3,
    tier1Chip: 'HP+10% · 护甲+5',
    tier2Chip: 'HP+18% · 抗击退35%',
  },
  {
    id: 'pyro',
    name: '炙热焦土',
    nameEn: 'Pyro Scorch',
    color: '#ff5f24',
    icon: 'flame',
    tier1Count: 2,
    tier2Count: 3,
    tier1Chip: '灼烧+35% · 命中点火',
    tier2Chip: '灼烧殉爆 · 爆距+20%',
  },
  {
    id: 'volt',
    name: '电磁超导',
    nameEn: 'Volt Overclock',
    color: '#5ee3ff',
    icon: 'bolt',
    tier1Count: 2,
    tier2Count: 3,
    tier1Chip: '装填-15% · 过载+25%',
    tier2Chip: '连锁电弧 · 破盾+35%',
  },
  {
    id: 'shred',
    name: '撕裂狂潮',
    nameEn: 'Shred Frenzy',
    color: '#ff4c5b',
    icon: 'saw',
    tier1Count: 2,
    tier2Count: 3,
    tier1Chip: '近战+20% · 冷却-15%',
    tier2Chip: '近战吸血8% · 连击提速',
  },
  {
    id: 'aerial',
    name: '疾空猎手',
    nameEn: 'Aerial Hunter',
    color: '#8c7bff',
    icon: 'wings',
    tier1Count: 2,
    tier2Count: 3,
    tier1Chip: '移速+10% · 滞空+15%伤',
    tier2Chip: '冲刺冷-30% · 空跳增幅',
  },
  {
    id: 'siege',
    name: '重炮爆破',
    nameEn: 'Siege Artillery',
    color: '#f5c542',
    icon: 'crosshair',
    tier1Count: 2,
    tier2Count: 3,
    tier1Chip: '主炮+12% · 爆距+18%',
    tier2Chip: '主炮+22% · 首领+18%伤',
  },
] as const;

const SYNERGY_MAP = new Map<SynergyTag, SynergyDef>(SYNERGY_DEFS.map((s) => [s.id, s]));

export type SynergyPartId = UpgradablePartId | PilotId;

export const PART_SYNERGY_TAGS: Readonly<Record<SynergyPartId, readonly SynergyTag[]>> = {
  // Hulls (6)
  hull_scout: ['aerial'],
  hull_bastion: ['heavy', 'siege'],
  hull_spike: ['shred', 'heavy'],
  hull_dome: ['volt', 'siege'],
  hull_titan: ['heavy', 'siege'],
  hull_viper: ['aerial', 'shred'],

  // Chassis (6)
  chassis_saw_wheel: ['shred'],
  chassis_twin_tread: ['heavy', 'siege'],
  chassis_quad_leg: ['aerial', 'heavy'],
  chassis_hover_jet: ['aerial', 'volt'],
  chassis_mag_track: ['heavy', 'volt'],
  chassis_omni_wheel: ['aerial', 'shred'],

  // Primary Weapons (7)
  primary_howitzer: ['siege', 'pyro'],
  primary_twin_mg: ['shred'],
  primary_railgun: ['volt', 'siege'],
  primary_mortar: ['siege', 'pyro'],
  primary_plasma: ['volt'],
  primary_shotgun: ['shred', 'pyro'],
  primary_missile: ['siege', 'aerial'],

  // Secondary Weapons (7)
  secondary_chainsaw: ['shred'],
  secondary_flipper: ['heavy', 'shred'],
  secondary_drill: ['shred', 'heavy'],
  secondary_flamer: ['pyro'],
  secondary_hook: ['volt', 'aerial'],
  secondary_emp: ['volt'],
  secondary_turret: ['siege', 'volt'],

  // Pilots (5)
  pilot_maya: ['siege', 'pyro'],
  pilot_knox: ['heavy'],
  pilot_rin: ['aerial', 'shred'],
  pilot_vance: ['heavy', 'volt'],
  pilot_nova: ['volt', 'aerial'],
};

export function getSynergyDef(id: SynergyTag): SynergyDef {
  return SYNERGY_MAP.get(id) ?? SYNERGY_DEFS[0]!;
}

export function getPartSynergyTags(partId: string): readonly SynergyTag[] {
  return (PART_SYNERGY_TAGS as Record<string, readonly SynergyTag[] | undefined>)[partId] ?? [];
}

export interface BuildSynergyReport {
  active: ActiveSynergySnapshot[];
  all: ActiveSynergySnapshot[];
}

export function computeBuildSynergies(
  bp: Pick<VehicleBlueprint, 'hullId' | 'chassisId' | 'primaryId' | 'secondaryId' | 'pilotId'>,
): BuildSynergyReport {
  const counts: Record<SynergyTag, number> = {
    heavy: 0,
    pyro: 0,
    volt: 0,
    shred: 0,
    aerial: 0,
    siege: 0,
  };

  const partIds: SynergyPartId[] = [
    bp.hullId,
    bp.chassisId,
    bp.primaryId,
    bp.secondaryId,
    bp.pilotId,
  ];

  for (const partId of partIds) {
    const tags = PART_SYNERGY_TAGS[partId];
    if (!tags) continue;
    for (const tag of tags) {
      counts[tag] += 1;
    }
  }

  const all: ActiveSynergySnapshot[] = SYNERGY_DEFS.map((def) => {
    const count = counts[def.id];
    const tier: 0 | 1 | 2 = count >= def.tier2Count ? 2 : count >= def.tier1Count ? 1 : 0;
    const activeChip = tier === 2 ? def.tier2Chip : tier === 1 ? def.tier1Chip : '';
    return {
      id: def.id,
      name: def.name,
      nameEn: def.nameEn,
      count,
      tier,
      maxTierCount: def.tier2Count,
      color: def.color,
      icon: def.icon,
      tier1Chip: def.tier1Chip,
      tier2Chip: def.tier2Chip,
      activeChip,
    };
  }).sort((a, b) => b.tier - a.tier || b.count - a.count);

  const active = all.filter((entry) => entry.tier > 0);
  return { active, all };
}
