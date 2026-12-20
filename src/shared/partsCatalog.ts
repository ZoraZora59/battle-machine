import {
  EMBLEM_PIXEL_COUNT,
  type ChassisDef,
  type ChassisId,
  type EmblemConfig,
  type HullDef,
  type HullId,
  type PaintId,
  type PaintScheme,
  type PartDef,
  type PartId,
  type PartSlot,
  type PilotDef,
  type PilotId,
  type PrimaryWeaponDef,
  type PrimaryWeaponId,
  type PveStageId,
  type SaveData,
  type SecondaryWeaponDef,
  type SecondaryWeaponId,
  type VehicleBlueprint,
} from './types';

export function createEmptyPixelGrid(): string[] {
  return Array.from({ length: EMBLEM_PIXEL_COUNT }, () => '');
}

function buildPixelGrid(rows: string[], palette: Record<string, string>): string[] {
  const grid = createEmptyPixelGrid();
  for (let y = 0; y < Math.min(16, rows.length); y++) {
    const row = rows[y] ?? '';
    for (let x = 0; x < Math.min(16, row.length); x++) {
      const ch = row[x];
      if (!ch || ch === '.') continue;
      const color = palette[ch];
      if (color) {
        grid[y * 16 + x] = color;
      }
    }
  }
  return grid;
}

export const HULL_CATALOG: readonly HullDef[] = [
  {
    id: 'hull_scout',
    slot: 'hull',
    name: '轻型侦察',
    nameEn: 'Scout Mk-I',
    tag: '机动',
    iconKey: 'hull_scout',
    weight: 18,
    unlock: { type: 'default' },
    statMods: { hp: 230, armor: 10, moveSpeed: 28, jumpPower: 28 },
    profile: {
      bodyWidth: 74,
      bodyHeight: 40,
      turretOffsetY: -18,
      hatchOffsetX: -12,
      hatchOffsetY: -22,
      emblemOffsetX: 12,
      emblemOffsetY: 0,
      emblemSize: 20,
      ramDamageBonus: 0,
    },
  },
  {
    id: 'hull_bastion',
    slot: 'hull',
    name: '重甲壁垒',
    nameEn: 'Bastion IV',
    tag: '重甲',
    iconKey: 'hull_bastion',
    weight: 34,
    unlock: { type: 'default' },
    statMods: { hp: 340, armor: 24, moveSpeed: -22, jumpPower: -16, recoil: -4 },
    profile: {
      bodyWidth: 88,
      bodyHeight: 48,
      turretOffsetY: -22,
      hatchOffsetX: -16,
      hatchOffsetY: -26,
      emblemOffsetX: 10,
      emblemOffsetY: 2,
      emblemSize: 24,
      ramDamageBonus: 6,
    },
  },
  {
    id: 'hull_spike',
    slot: 'hull',
    name: '尖刺突击',
    nameEn: 'Spike Ram',
    tag: '冲撞',
    iconKey: 'hull_spike',
    weight: 26,
    unlock: { type: 'scrap', cost: 180 },
    statMods: { hp: 285, armor: 17, moveSpeed: 10, meleeDamage: 10, knockback: 55 },
    profile: {
      bodyWidth: 82,
      bodyHeight: 44,
      turretOffsetY: -19,
      hatchOffsetX: -14,
      hatchOffsetY: -24,
      emblemOffsetX: 4,
      emblemOffsetY: 2,
      emblemSize: 21,
      ramDamageBonus: 14,
      spikeCount: 5,
    },
  },
  {
    id: 'hull_dome',
    slot: 'hull',
    name: '圆穹指挥',
    nameEn: 'Dome Command',
    tag: '均衡',
    iconKey: 'hull_dome',
    weight: 28,
    unlock: { type: 'stage', stageId: 'ruins', scrapCost: 260 },
    statMods: {
      hp: 310,
      armor: 20,
      moveSpeed: 6,
      jumpPower: 10,
      ammoRegenMs: -120,
      magSize: 2,
    },
    profile: {
      bodyWidth: 84,
      bodyHeight: 48,
      turretOffsetY: -24,
      hatchOffsetX: -8,
      hatchOffsetY: -28,
      emblemOffsetX: 14,
      emblemOffsetY: 4,
      emblemSize: 22,
      ramDamageBonus: 4,
    },
  },
] as const;

export const CHASSIS_CATALOG: readonly ChassisDef[] = [
  {
    id: 'chassis_saw_wheel',
    slot: 'chassis',
    name: '旋转锯齿轮',
    nameEn: 'Saw Wheel',
    tag: '撕裂',
    iconKey: 'chassis_saw_wheel',
    weight: 16,
    unlock: { type: 'default' },
    statMods: { moveSpeed: 290, jumpPower: 645, sawDps: 24, meleeDamage: 4 },
    profile: {
      clearance: 26,
      grip: 0.92,
      airJumps: 0,
      hoverLift: 0,
      recoilResist: 0.72,
      contactSawDps: 24,
      wheelRadius: 24,
    },
  },
  {
    id: 'chassis_twin_tread',
    slot: 'chassis',
    name: '双联履带',
    nameEn: 'Twin Tread',
    tag: '稳固',
    iconKey: 'chassis_twin_tread',
    weight: 24,
    unlock: { type: 'default' },
    statMods: { moveSpeed: 248, jumpPower: 630, armor: 8, hp: 35, recoil: -6 },
    profile: {
      clearance: 22,
      grip: 1.0,
      airJumps: 0,
      hoverLift: 0,
      recoilResist: 0.9,
      contactSawDps: 0,
      wheelRadius: 18,
    },
  },
  {
    id: 'chassis_quad_leg',
    slot: 'chassis',
    name: '四足步甲',
    nameEn: 'Quad Walker',
    tag: '跃击',
    iconKey: 'chassis_quad_leg',
    weight: 20,
    unlock: { type: 'scrap', cost: 220 },
    statMods: { moveSpeed: 272, jumpPower: 695, armor: 4, knockback: 25 },
    profile: {
      clearance: 32,
      grip: 0.96,
      airJumps: 1,
      hoverLift: 0,
      recoilResist: 0.85,
      contactSawDps: 0,
      wheelRadius: 20,
    },
  },
  {
    id: 'chassis_hover_jet',
    slot: 'chassis',
    name: '悬浮喷射',
    nameEn: 'Hover Jet',
    tag: '悬浮',
    iconKey: 'chassis_hover_jet',
    weight: 12,
    unlock: { type: 'stage', stageId: 'foundry', scrapCost: 320 },
    statMods: { moveSpeed: 332, jumpPower: 665, hp: -20, ammoRegenMs: -60 },
    profile: {
      clearance: 30,
      grip: 0.78,
      airJumps: 1,
      hoverLift: 0.28,
      recoilResist: 0.6,
      contactSawDps: 0,
      wheelRadius: 16,
    },
  },
] as const;

export const PRIMARY_CATALOG: readonly PrimaryWeaponDef[] = [
  {
    id: 'primary_howitzer',
    slot: 'primary',
    name: '重型榴弹炮',
    nameEn: 'Heavy Howitzer',
    tag: '重炮',
    iconKey: 'primary_howitzer',
    weight: 18,
    unlock: { type: 'default' },
    statMods: {
      primaryDamage: 38,
      fireRate: 1.6,
      projectileSpeed: 850,
      recoil: 24,
      magSize: 6,
      ammoRegenMs: 1020,
      blastRadius: 52,
    },
    profile: {
      projectileKind: 'shell',
      damage: 38,
      fireRate: 1.6,
      projectileSpeed: 850,
      recoil: 24,
      magSize: 6,
      ammoRegenMs: 1020,
      blastRadius: 52,
      burstCount: 1,
      spreadDeg: 0.9,
      gravityScale: 0.14,
      piercing: false,
      projectileRadius: 8,
      muzzleLength: 48,
      projectileColor: '#ffb338',
    },
  },
  {
    id: 'primary_twin_mg',
    slot: 'primary',
    name: '双管连射机炮',
    nameEn: 'Twin Autocannon',
    tag: '连射',
    iconKey: 'primary_twin_mg',
    weight: 14,
    unlock: { type: 'default' },
    statMods: {
      primaryDamage: 9,
      fireRate: 5.4,
      projectileSpeed: 900,
      recoil: 7,
      magSize: 14,
      ammoRegenMs: 780,
      blastRadius: 16,
    },
    profile: {
      projectileKind: 'bullet',
      damage: 9,
      fireRate: 5.4,
      projectileSpeed: 900,
      recoil: 7,
      magSize: 14,
      ammoRegenMs: 780,
      blastRadius: 16,
      burstCount: 2,
      spreadDeg: 4.5,
      gravityScale: 0.04,
      piercing: false,
      projectileRadius: 5,
      muzzleLength: 44,
      projectileColor: '#ffe066',
    },
  },
  {
    id: 'primary_railgun',
    slot: 'primary',
    name: '穿甲轨道炮',
    nameEn: 'Armor Railgun',
    tag: '穿透',
    iconKey: 'primary_railgun',
    weight: 22,
    unlock: { type: 'scrap', cost: 240 },
    statMods: {
      primaryDamage: 66,
      fireRate: 0.95,
      projectileSpeed: 1320,
      recoil: 34,
      magSize: 4,
      ammoRegenMs: 1480,
      blastRadius: 22,
    },
    profile: {
      projectileKind: 'rail',
      damage: 66,
      fireRate: 0.95,
      projectileSpeed: 1320,
      recoil: 34,
      magSize: 4,
      ammoRegenMs: 1480,
      blastRadius: 22,
      burstCount: 1,
      spreadDeg: 0.3,
      gravityScale: 0,
      piercing: true,
      projectileRadius: 6,
      muzzleLength: 52,
      projectileColor: '#6be7ff',
    },
  },
  {
    id: 'primary_mortar',
    slot: 'primary',
    name: '迫击炮',
    nameEn: 'Siege Mortar',
    tag: '曲射',
    iconKey: 'primary_mortar',
    weight: 20,
    unlock: { type: 'scrap', cost: 200 },
    statMods: {
      primaryDamage: 64,
      fireRate: 0.88,
      projectileSpeed: 840,
      recoil: 26,
      magSize: 4,
      ammoRegenMs: 1420,
      blastRadius: 112,
    },
    profile: {
      projectileKind: 'mortar',
      damage: 64,
      fireRate: 0.88,
      projectileSpeed: 840,
      recoil: 26,
      magSize: 4,
      ammoRegenMs: 1420,
      blastRadius: 112,
      burstCount: 1,
      spreadDeg: 1.6,
      gravityScale: 1.35,
      piercing: false,
      projectileRadius: 10,
      muzzleLength: 34,
      projectileColor: '#ff5e2b',
    },
  },
  {
    id: 'primary_plasma',
    slot: 'primary',
    name: '等离子脉冲炮',
    nameEn: 'Plasma Pulse',
    tag: '能量',
    iconKey: 'primary_plasma',
    weight: 16,
    unlock: { type: 'stage', stageId: 'fortress', scrapCost: 360 },
    statMods: {
      primaryDamage: 38,
      fireRate: 2.8,
      projectileSpeed: 840,
      recoil: 14,
      magSize: 9,
      ammoRegenMs: 920,
      blastRadius: 48,
    },
    profile: {
      projectileKind: 'plasma',
      damage: 38,
      fireRate: 2.8,
      projectileSpeed: 840,
      recoil: 14,
      magSize: 9,
      ammoRegenMs: 920,
      blastRadius: 48,
      burstCount: 1,
      spreadDeg: 1.5,
      gravityScale: 0,
      piercing: false,
      projectileRadius: 8,
      muzzleLength: 40,
      projectileColor: '#4cf3ff',
    },
  },
] as const;

export const SECONDARY_CATALOG: readonly SecondaryWeaponDef[] = [
  {
    id: 'secondary_chainsaw',
    slot: 'secondary',
    name: '高速电锯',
    nameEn: 'Ripper Saw',
    tag: '切割',
    iconKey: 'secondary_chainsaw',
    weight: 10,
    unlock: { type: 'default' },
    statMods: {
      meleeDamage: 22,
      meleeRange: 84,
      knockback: 180,
      flipForce: 0,
      sawDps: 88,
      meleeCooldownMs: 360,
    },
    profile: {
      meleeKind: 'saw',
      damage: 22,
      range: 84,
      knockback: 180,
      flipForce: 0,
      sawDps: 88,
      cooldownMs: 360,
      durationMs: 320,
      lungeSpeed: 120,
      pullForce: 0,
      burnDps: 0,
      arcDeg: 55,
      effectColor: '#ffd452',
    },
  },
  {
    id: 'secondary_flipper',
    slot: 'secondary',
    name: '液压掀翻铲',
    nameEn: 'Hydro Flipper',
    tag: '掀翻',
    iconKey: 'secondary_flipper',
    weight: 13,
    unlock: { type: 'default' },
    statMods: {
      meleeDamage: 30,
      meleeRange: 92,
      knockback: 360,
      flipForce: 620,
      sawDps: 0,
      meleeCooldownMs: 780,
    },
    profile: {
      meleeKind: 'flipper',
      damage: 30,
      range: 92,
      knockback: 360,
      flipForce: 620,
      sawDps: 0,
      cooldownMs: 780,
      durationMs: 220,
      lungeSpeed: 150,
      pullForce: 0,
      burnDps: 0,
      arcDeg: 95,
      effectColor: '#ffae42',
    },
  },
  {
    id: 'secondary_drill',
    slot: 'secondary',
    name: '螺旋冲撞钻',
    nameEn: 'Auger Drill',
    tag: '突刺',
    iconKey: 'secondary_drill',
    weight: 14,
    unlock: { type: 'scrap', cost: 190 },
    statMods: {
      meleeDamage: 38,
      meleeRange: 108,
      knockback: 310,
      flipForce: 0,
      sawDps: 56,
      meleeCooldownMs: 680,
    },
    profile: {
      meleeKind: 'drill',
      damage: 38,
      range: 108,
      knockback: 310,
      flipForce: 0,
      sawDps: 56,
      cooldownMs: 680,
      durationMs: 280,
      lungeSpeed: 420,
      pullForce: 0,
      burnDps: 0,
      arcDeg: 40,
      effectColor: '#f2e8cf',
    },
  },
  {
    id: 'secondary_flamer',
    slot: 'secondary',
    name: '近距喷火器',
    nameEn: 'Pyro Torch',
    tag: '灼烧',
    iconKey: 'secondary_flamer',
    weight: 11,
    unlock: { type: 'scrap', cost: 210 },
    statMods: {
      meleeDamage: 13,
      meleeRange: 146,
      knockback: 90,
      flipForce: 0,
      sawDps: 0,
      meleeCooldownMs: 760,
    },
    profile: {
      meleeKind: 'flamer',
      damage: 13,
      range: 146,
      knockback: 90,
      flipForce: 0,
      sawDps: 0,
      cooldownMs: 760,
      durationMs: 360,
      lungeSpeed: 0,
      pullForce: 0,
      burnDps: 16,
      arcDeg: 42,
      effectColor: '#ff5f24',
    },
  },
  {
    id: 'secondary_hook',
    slot: 'secondary',
    name: '电磁牵引钩',
    nameEn: 'Mag Hook',
    tag: '牵引',
    iconKey: 'secondary_hook',
    weight: 12,
    unlock: { type: 'pvpWins', wins: 2, scrapCost: 250 },
    statMods: {
      meleeDamage: 24,
      meleeRange: 290,
      knockback: 60,
      flipForce: 0,
      sawDps: 0,
      meleeCooldownMs: 920,
    },
    profile: {
      meleeKind: 'hook',
      damage: 24,
      range: 290,
      knockback: 60,
      flipForce: 0,
      sawDps: 0,
      cooldownMs: 920,
      durationMs: 260,
      lungeSpeed: 0,
      pullForce: 540,
      burnDps: 0,
      arcDeg: 28,
      effectColor: '#5ee3ff',
    },
  },
] as const;

export const PAINT_CATALOG: readonly PaintScheme[] = [
  {
    id: 'paint_olive_steel',
    slot: 'paint',
    name: '橄榄铁锈',
    nameEn: 'Olive Steel',
    tag: '野战',
    iconKey: 'paint_olive_steel',
    weight: 0,
    unlock: { type: 'default' },
    statMods: {},
    primaryColor: '#6d7350',
    secondaryColor: '#484d37',
    accentColor: '#d98a2b',
    trimColor: '#25211c',
    decalTint: '#f0dfbe',
    wearLevel: 0.65,
  },
  {
    id: 'paint_gunmetal',
    slot: 'paint',
    name: '重钢灰银',
    nameEn: 'Gunmetal Iron',
    tag: '原钢',
    iconKey: 'paint_gunmetal',
    weight: 0,
    unlock: { type: 'default' },
    statMods: {},
    primaryColor: '#7f8482',
    secondaryColor: '#4d5252',
    accentColor: '#f2a43b',
    trimColor: '#1f1b18',
    decalTint: '#f7ebd2',
    wearLevel: 0.55,
  },
  {
    id: 'paint_hazard_amber',
    slot: 'paint',
    name: '工业警示黄',
    nameEn: 'Hazard Amber',
    tag: '工程',
    iconKey: 'paint_hazard_amber',
    weight: 0,
    unlock: { type: 'default' },
    statMods: {},
    primaryColor: '#d6972e',
    secondaryColor: '#694e2c',
    accentColor: '#26211c',
    trimColor: '#1b1612',
    decalTint: '#fff2cc',
    wearLevel: 0.72,
  },
  {
    id: 'paint_crimson_rust',
    slot: 'paint',
    name: '赤铁焦红',
    nameEn: 'Crimson Rust',
    tag: '赤焰',
    iconKey: 'paint_crimson_rust',
    weight: 0,
    unlock: { type: 'scrap', cost: 120 },
    statMods: {},
    primaryColor: '#9f4230',
    secondaryColor: '#592920',
    accentColor: '#f4b942',
    trimColor: '#1e1614',
    decalTint: '#fcecd2',
    wearLevel: 0.68,
  },
  {
    id: 'paint_cobalt_storm',
    slot: 'paint',
    name: '风暴钴蓝',
    nameEn: 'Cobalt Storm',
    tag: '雷霆',
    iconKey: 'paint_cobalt_storm',
    weight: 0,
    unlock: { type: 'scrap', cost: 150 },
    statMods: {},
    primaryColor: '#3f6a8a',
    secondaryColor: '#263e52',
    accentColor: '#7be3f6',
    trimColor: '#181c21',
    decalTint: '#edf7fb',
    wearLevel: 0.45,
  },
] as const;

export const PILOT_CATALOG: readonly PilotDef[] = [
  {
    id: 'pilot_maya',
    slot: 'pilot',
    name: '玛雅',
    nameEn: 'Maya',
    tag: '技师',
    iconKey: 'pilot_maya',
    weight: 0,
    unlock: { type: 'default' },
    statMods: { ammoRegenMs: -40 },
    helmetColor: '#5a6345',
    scarfColor: '#8d9b65',
    skinTone: '#f1c7a4',
    hairColor: '#c9863a',
    goggleColor: '#66d3e8',
    accentColor: '#e8a23f',
    trait: '快装填',
  },
  {
    id: 'pilot_knox',
    slot: 'pilot',
    name: '诺克斯',
    nameEn: 'Knox',
    tag: '重炮',
    iconKey: 'pilot_knox',
    weight: 0,
    unlock: { type: 'default' },
    statMods: { hp: 20, armor: 2 },
    helmetColor: '#4b443e',
    scarfColor: '#b84c35',
    skinTone: '#dfa882',
    hairColor: '#3c2e26',
    goggleColor: '#f5b841',
    accentColor: '#d97236',
    trait: '耐冲击',
  },
  {
    id: 'pilot_rin',
    slot: 'pilot',
    name: '凛',
    nameEn: 'Rin',
    tag: '突击',
    iconKey: 'pilot_rin',
    weight: 0,
    unlock: { type: 'scrap', cost: 160 },
    statMods: { moveSpeed: 12, meleeDamage: 4 },
    helmetColor: '#384f61',
    scarfColor: '#f0b643',
    skinTone: '#f3d2b9',
    hairColor: '#252630',
    goggleColor: '#7be3f6',
    accentColor: '#4db8d4',
    trait: '疾驱',
  },
] as const;

export const PRESET_EMBLEMS: readonly EmblemConfig[] = [
  {
    id: 'emblem_iron_gear',
    name: '铁齿徽记',
    mode: 'hybrid',
    shape: 'shield',
    icon: 'gear',
    bgColor: '#2d2620',
    fgColor: '#f2a43b',
    accentColor: '#f7ebd2',
    borderColor: '#14100d',
    code: '01',
    pixelGrid: buildPixelGrid(
      [
        '......OOOO......',
        '....OOYYYYOO....',
        '..OOYWWWWWWYOO..',
        '.OYW..OOOO..WYO.',
        '.OY..OYYYYO..YO.',
        'OY..OY....YO..YO',
        'OY.OY..WW..YO.YO',
        'OY.OY.W..W.YO.YO',
        'OY.OY.W..W.YO.YO',
        'OY.OY..WW..YO.YO',
        'OY..OY....YO..YO',
        '.OY..OYYYYO..YO.',
        '.OYW..OOOO..WYO.',
        '..OOYWWWWWWYOO..',
        '....OOYYYYOO....',
        '......OOOO......',
      ],
      { O: '#14100d', Y: '#f2a43b', W: '#f7ebd2' },
    ),
  },
  {
    id: 'emblem_viper_bolt',
    name: '毒蛇雷霆',
    mode: 'hybrid',
    shape: 'chevron',
    icon: 'bolt',
    bgColor: '#4c5436',
    fgColor: '#ffe066',
    accentColor: '#d9532f',
    borderColor: '#14100d',
    code: 'V2',
    pixelGrid: buildPixelGrid(
      [
        '........OOOOO...',
        '.......OYYYYO...',
        '......OYYYYO....',
        '.....OYYYYO.....',
        '....OYYYYO......',
        '...OYYYYOOOOOO..',
        '..OYYYYYYYYYYO..',
        '..OOOYYYYYYYOO..',
        '......OYYYYO....',
        '.....OYYYYO.....',
        '....OYYRRO......',
        '...OYYRRO.......',
        '..OYYRRO........',
        '..OYRRO.........',
        '..ORRO..........',
        '..OOO...........',
      ],
      { O: '#14100d', Y: '#ffe066', R: '#d9532f' },
    ),
  },
  {
    id: 'emblem_hazard_skull',
    name: '警戒骸骨',
    mode: 'hybrid',
    shape: 'hex',
    icon: 'skull',
    bgColor: '#d6972e',
    fgColor: '#1b1612',
    accentColor: '#f7ebd2',
    borderColor: '#14100d',
    code: 'X3',
    pixelGrid: buildPixelGrid(
      [
        '....OOOOOOOO....',
        '..OOWWWWWWWWOO..',
        '.OWWWWWWWWWWWWO.',
        '.OWWWWWWWWWWWWO.',
        'OWWWOOOWWOOOWWWO',
        'OWWOOOOOWOOOOWWO',
        'OWWOOOOOWOOOOWWO',
        'OWWWOOOWWOOOWWWO',
        '.OWWWWWOWWWWWWO.',
        '.OWWWWOOOWWWWWO.',
        '..OWWWWWWWWWWO..',
        '...OWOOWWOOWO...',
        '...OWOOWWOOWO...',
        '...OOOOOOOOOO...',
        '................',
        '................',
      ],
      { O: '#14100d', W: '#f7ebd2' },
    ),
  },
  {
    id: 'emblem_pyro_flame',
    name: '赤焰獠牙',
    mode: 'hybrid',
    shape: 'diamond',
    icon: 'flame',
    bgColor: '#6b291e',
    fgColor: '#ff7b29',
    accentColor: '#ffe066',
    borderColor: '#14100d',
    code: 'F4',
    pixelGrid: buildPixelGrid(
      [
        '.......OO.......',
        '......ORRO......',
        '.....ORRRRO.....',
        '.....ORYYRO.....',
        '....ORRYRRO..O..',
        '...ORRRYYRO.ORO.',
        '..ORRRYYYYOORRO.',
        '..ORRYYYYYYYRRO.',
        '.ORRRYYYYYYRRRO.',
        '.ORRRYYWWYYRRRO.',
        '.ORRRYYWWYYRRRO.',
        '..ORRRYYYYRRRO..',
        '..OORRRYYRRROO..',
        '...OORRRRRROO...',
        '.....OOOOOO.....',
        '................',
      ],
      { O: '#14100d', R: '#ff6024', Y: '#ffc43d', W: '#fff4cc' },
    ),
  },
  {
    id: 'emblem_storm_wing',
    name: '雷穹之翼',
    mode: 'hybrid',
    shape: 'circle',
    icon: 'wings',
    bgColor: '#22384c',
    fgColor: '#7be3f6',
    accentColor: '#f7ebd2',
    borderColor: '#14100d',
    code: 'S5',
    pixelGrid: buildPixelGrid(
      [
        '................',
        'OO............OO',
        'OCOO...OO...OOCO',
        'OCCCO.OWWO.OCCCO',
        '.OCCCOOWWOCCCOC.',
        '.OCCCCOWWCCCCO..',
        '..OCCCOWWCCCO...',
        '...OCCOWWCCO....',
        '....OCOWWCO.....',
        '.....OOWWOO.....',
        '......OWWO......',
        '.....OWCCWO.....',
        '....OO.OO.OO....',
        '................',
        '................',
        '................',
      ],
      { O: '#14100d', C: '#7be3f6', W: '#f7ebd2' },
    ),
  },
] as const;

function cloneEmblem(emblem: EmblemConfig): EmblemConfig {
  return {
    ...emblem,
    pixelGrid: [...emblem.pixelGrid],
  };
}

export const PRESET_BLUEPRINTS: readonly VehicleBlueprint[] = [
  {
    id: 'preset_iron_reaper',
    name: '铁齿收割者',
    hullId: 'hull_bastion',
    chassisId: 'chassis_saw_wheel',
    primaryId: 'primary_howitzer',
    secondaryId: 'secondary_chainsaw',
    paintId: 'paint_gunmetal',
    pilotId: 'pilot_maya',
    emblem: cloneEmblem(PRESET_EMBLEMS[0]!),
    pvpUpgrades: { hull: 1, chassis: 0, primary: 6, secondary: 3 },
    isPreset: true,
    roleTag: '重炮切割',
  },
  {
    id: 'preset_sand_viper',
    name: '沙丘毒蛇',
    hullId: 'hull_scout',
    chassisId: 'chassis_twin_tread',
    primaryId: 'primary_twin_mg',
    secondaryId: 'secondary_flipper',
    paintId: 'paint_olive_steel',
    pilotId: 'pilot_knox',
    emblem: cloneEmblem(PRESET_EMBLEMS[1]!),
    pvpUpgrades: { hull: 1, chassis: 0, primary: 6, secondary: 3 },
    isPreset: true,
    roleTag: '连射掀翻',
  },
  {
    id: 'preset_hazard_bull',
    name: '警示公牛',
    hullId: 'hull_spike',
    chassisId: 'chassis_twin_tread',
    primaryId: 'primary_mortar',
    secondaryId: 'secondary_drill',
    paintId: 'paint_hazard_amber',
    pilotId: 'pilot_knox',
    emblem: cloneEmblem(PRESET_EMBLEMS[2]!),
    pvpUpgrades: { hull: 3, chassis: 1, primary: 3, secondary: 3 },
    isPreset: true,
    roleTag: '曲射冲钻',
  },
  {
    id: 'preset_pyro_strider',
    name: '赤焰行者',
    hullId: 'hull_scout',
    chassisId: 'chassis_quad_leg',
    primaryId: 'primary_railgun',
    secondaryId: 'secondary_flamer',
    paintId: 'paint_crimson_rust',
    pilotId: 'pilot_rin',
    emblem: cloneEmblem(PRESET_EMBLEMS[3]!),
    pvpUpgrades: { hull: 0, chassis: 4, primary: 3, secondary: 3 },
    isPreset: true,
    roleTag: '跃击穿甲',
  },
  {
    id: 'preset_storm_dome',
    name: '风暴穹顶',
    hullId: 'hull_dome',
    chassisId: 'chassis_hover_jet',
    primaryId: 'primary_plasma',
    secondaryId: 'secondary_hook',
    paintId: 'paint_cobalt_storm',
    pilotId: 'pilot_maya',
    emblem: cloneEmblem(PRESET_EMBLEMS[4]!),
    pvpUpgrades: { hull: 3, chassis: 1, primary: 3, secondary: 3 },
    isPreset: true,
    roleTag: '悬浮牵引',
  },
] as const;

const HULL_MAP = new Map<HullId, HullDef>(HULL_CATALOG.map((p) => [p.id, p]));
const CHASSIS_MAP = new Map<ChassisId, ChassisDef>(CHASSIS_CATALOG.map((p) => [p.id, p]));
const PRIMARY_MAP = new Map<PrimaryWeaponId, PrimaryWeaponDef>(
  PRIMARY_CATALOG.map((p) => [p.id, p]),
);
const SECONDARY_MAP = new Map<SecondaryWeaponId, SecondaryWeaponDef>(
  SECONDARY_CATALOG.map((p) => [p.id, p]),
);
const PAINT_MAP = new Map<PaintId, PaintScheme>(PAINT_CATALOG.map((p) => [p.id, p]));
const PILOT_MAP = new Map<PilotId, PilotDef>(PILOT_CATALOG.map((p) => [p.id, p]));

export const ALL_PARTS: readonly PartDef[] = [
  ...HULL_CATALOG,
  ...CHASSIS_CATALOG,
  ...PRIMARY_CATALOG,
  ...SECONDARY_CATALOG,
  ...PAINT_CATALOG,
  ...PILOT_CATALOG,
];

const ALL_PARTS_MAP = new Map<string, PartDef>(ALL_PARTS.map((p) => [p.id, p]));

export const PARTS_BY_SLOT: Readonly<Record<PartSlot, readonly PartDef[]>> = {
  hull: HULL_CATALOG,
  chassis: CHASSIS_CATALOG,
  primary: PRIMARY_CATALOG,
  secondary: SECONDARY_CATALOG,
  paint: PAINT_CATALOG,
  pilot: PILOT_CATALOG,
};

export function getHullById(id: HullId): HullDef {
  return HULL_MAP.get(id) ?? HULL_CATALOG[0]!;
}

export function getChassisById(id: ChassisId): ChassisDef {
  return CHASSIS_MAP.get(id) ?? CHASSIS_CATALOG[0]!;
}

export function getPrimaryById(id: PrimaryWeaponId): PrimaryWeaponDef {
  return PRIMARY_MAP.get(id) ?? PRIMARY_CATALOG[0]!;
}

export function getSecondaryById(id: SecondaryWeaponId): SecondaryWeaponDef {
  return SECONDARY_MAP.get(id) ?? SECONDARY_CATALOG[0]!;
}

export function getPaintById(id: PaintId): PaintScheme {
  return PAINT_MAP.get(id) ?? PAINT_CATALOG[0]!;
}

export function getPilotById(id: PilotId): PilotDef {
  return PILOT_MAP.get(id) ?? PILOT_CATALOG[0]!;
}

export function getPartById(id: string): PartDef | undefined {
  return ALL_PARTS_MAP.get(id);
}

export function getPartBySlotAndId(slot: PartSlot, id: PartId): PartDef {
  switch (slot) {
    case 'hull':
      return getHullById(id as HullId);
    case 'chassis':
      return getChassisById(id as ChassisId);
    case 'primary':
      return getPrimaryById(id as PrimaryWeaponId);
    case 'secondary':
      return getSecondaryById(id as SecondaryWeaponId);
    case 'paint':
      return getPaintById(id as PaintId);
    case 'pilot':
      return getPilotById(id as PilotId);
  }
}

export function getDefaultUnlockedPartIds(): string[] {
  return ALL_PARTS.filter((part) => part.unlock.type === 'default').map((part) => part.id);
}

export function getPartUnlockCost(part: PartDef): number {
  if (part.unlock.type === 'default') return 0;
  if (part.unlock.type === 'scrap') return part.unlock.cost;
  return part.unlock.scrapCost ?? 0;
}

export interface UnlockProgressContext {
  unlockedPartIds: readonly string[];
  clearedStageIds: readonly PveStageId[];
  pvpWins: number;
  sandboxAllUnlocked: boolean;
}

export function isPartUnlockedByContext(part: PartDef, ctx: UnlockProgressContext): boolean {
  if (ctx.sandboxAllUnlocked) return true;
  if (part.unlock.type === 'default') return true;
  if (ctx.unlockedPartIds.includes(part.id)) return true;
  if (part.unlock.type === 'stage') {
    return ctx.clearedStageIds.includes(part.unlock.stageId);
  }
  if (part.unlock.type === 'pvpWins') {
    return ctx.pvpWins >= part.unlock.wins;
  }
  return false;
}

const STAGE_SHORT_NAMES: Readonly<Record<PveStageId, string>> = {
  ruins: '废墟',
  foundry: '熔炉',
  fortress: '要塞',
};

function toUnlockContext(save: SaveData | UnlockProgressContext): UnlockProgressContext {
  if ('pvpRecord' in save) {
    return {
      unlockedPartIds: save.unlockedPartIds,
      clearedStageIds: save.clearedStageIds,
      pvpWins: save.pvpRecord.wins,
      sandboxAllUnlocked: save.sandboxAllUnlocked,
    };
  }
  return save;
}

export function getLockedPartsInBlueprint(
  bp: VehicleBlueprint,
  save: SaveData | UnlockProgressContext,
): PartDef[] {
  const ctx = toUnlockContext(save);
  const parts: PartDef[] = [
    getHullById(bp.hullId),
    getChassisById(bp.chassisId),
    getPrimaryById(bp.primaryId),
    getSecondaryById(bp.secondaryId),
    getPaintById(bp.paintId),
    getPilotById(bp.pilotId),
  ];
  return parts.filter((part) => !isPartUnlockedByContext(part, ctx));
}

export function isBlueprintUnlocked(
  bp: VehicleBlueprint,
  save: SaveData | UnlockProgressContext,
): boolean {
  return getLockedPartsInBlueprint(bp, save).length === 0;
}

export function getPartUnlockHint(
  part: PartDef,
  save?: SaveData | UnlockProgressContext,
): string {
  if (save && isPartUnlockedByContext(part, toUnlockContext(save))) {
    return '';
  }
  if (part.unlock.type === 'default') return '';
  if (part.unlock.type === 'scrap') {
    return `${part.unlock.cost}⚙`;
  }
  if (part.unlock.type === 'stage') {
    const milestone = `通关${STAGE_SHORT_NAMES[part.unlock.stageId]}`;
    return part.unlock.scrapCost ? `${milestone} / ${part.unlock.scrapCost}⚙` : milestone;
  }
  const milestone = `PVP胜${part.unlock.wins}场`;
  return part.unlock.scrapCost ? `${milestone} / ${part.unlock.scrapCost}⚙` : milestone;
}

export function cloneBlueprint(blueprint: VehicleBlueprint): VehicleBlueprint {
  return {
    ...blueprint,
    emblem: cloneEmblem(blueprint.emblem),
    ...(blueprint.upgrades ? { upgrades: { ...blueprint.upgrades } } : {}),
    ...(blueprint.pvpUpgrades ? { pvpUpgrades: { ...blueprint.pvpUpgrades } } : {}),
  };
}
