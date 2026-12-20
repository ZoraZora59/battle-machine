import {
  DEFAULT_GROUND_Y,
  LOGICAL_HEIGHT,
  LOGICAL_WIDTH,
  type PveModeRules,
  type PveStageDef,
  type PveStageId,
  type PvpArenaDef,
  type PvpArenaId,
  type PvpModeRules,
} from './types';

export const PVE_RULES: Readonly<PveModeRules> = {
  ammoRegenMultiplier: 0.62,
  hasReserveAmmo: true,
  startingReserveMags: 4,
  maxReserveMags: 8,
  allowPickups: true,
  allowCrates: true,
  hasShield: false,
  shieldCharges: 0,
  shieldDurationMs: 0,
  shieldCooldownMs: 0,
  timeLimitSec: 0,
  suddenDeathSec: 0,
  secretDoorEnabled: true,
};

export const PVP_RULES: Readonly<PvpModeRules> = {
  ammoRegenMultiplier: 1.8,
  hasReserveAmmo: false,
  startingReserveMags: 0,
  maxReserveMags: 0,
  allowPickups: false,
  allowCrates: false,
  hasShield: true,
  shieldCharges: 3,
  shieldDurationMs: 1400,
  shieldCooldownMs: 3200,
  timeLimitSec: 90,
  suddenDeathSec: 15,
  suddenDeathDamageMult: 1.6,
  secretDoorEnabled: false,
};

export const PVE_STAGES: readonly PveStageDef[] = [
  {
    id: 'ruins',
    order: 1,
    name: '废墟前线',
    nameEn: 'Ruined Frontline',
    theme: 'ruins',
    bgArt: '/assets/art/bg-ruins.png',
    groundY: DEFAULT_GROUND_Y,
    accentColor: '#e09a3e',
    skyTint: '#c8b89b',
    recommendedDifficulty: 1,
    scrapReward: 160,
    secretDoorRule: {
      allowedZoneIndices: [0, 1],
      spawnChance: 0.85,
      candidateXOffsets: [550, 980, 1065],
      width: 82,
      height: 112,
      targetBoss: true,
      label: '暗门 · BOSS',
    },
    zones: [
      {
        index: 0,
        name: '断壁街口',
        width: 1560,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 320, y: 492, width: 220, height: 22, oneWay: true, kind: 'steel' },
          { x: 760, y: 492, width: 210, height: 22, oneWay: true, kind: 'bridge' },
          { x: 1160, y: 500, width: 200, height: 22, oneWay: true, kind: 'crate_stack' },
        ],
        crateSpawns: [
          { x: 420, y: DEFAULT_GROUND_Y - 44, guaranteed: 'ammo' },
          { x: 890, y: 492 - 44, guaranteed: 'repair' },
          { x: 1240, y: DEFAULT_GROUND_Y - 44 },
        ],
        enemies: [
          { enemyType: 'scout_bot', blueprintId: 'preset_sand_viper', xOffset: 620, hpScale: 0.65, damageScale: 0.65 },
          { enemyType: 'saw_roller', blueprintId: 'preset_iron_reaper', xOffset: 980, hpScale: 0.72, damageScale: 0.7 },
          { enemyType: 'scout_bot', blueprintId: 'preset_sand_viper', xOffset: 1280, delayMs: 400, hpScale: 0.7, damageScale: 0.65 },
        ],
        hazards: [],
      },
      {
        index: 1,
        name: '坍塌货运道',
        width: 1680,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 260, y: 492, width: 240, height: 22, oneWay: true, kind: 'bridge' },
          { x: 640, y: 416, width: 280, height: 22, oneWay: true, kind: 'steel' },
          { x: 1160, y: 492, width: 220, height: 22, oneWay: true, kind: 'grate' },
        ],
        crateSpawns: [
          { x: 380, y: 492 - 44, guaranteed: 'ammo' },
          { x: 760, y: 416 - 44, guaranteed: 'overcharge' },
          { x: 1180, y: DEFAULT_GROUND_Y - 44, guaranteed: 'repair' },
        ],
        enemies: [
          { enemyType: 'saw_roller', blueprintId: 'preset_iron_reaper', xOffset: 540, hpScale: 0.78, damageScale: 0.75 },
          { enemyType: 'mortar_buggy', blueprintId: 'preset_hazard_bull', xOffset: 940, hpScale: 0.8, damageScale: 0.75 },
          { enemyType: 'scout_bot', blueprintId: 'preset_sand_viper', xOffset: 1260, hpScale: 0.75, damageScale: 0.72 },
          { enemyType: 'shield_bruiser', blueprintId: 'preset_iron_reaper', xOffset: 1460, delayMs: 650, hpScale: 0.9, damageScale: 0.8 },
        ],
        hazards: [
          { id: 'ruins_saw_1', kind: 'saw_pit', x: 700, y: DEFAULT_GROUND_Y - 12, width: 150, height: 20, damage: 18 },
        ],
      },
      {
        index: 2,
        name: '兵营闸门',
        width: 1740,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 240, y: 492, width: 210, height: 22, oneWay: true, kind: 'steel' },
          { x: 640, y: 492, width: 320, height: 22, oneWay: true, kind: 'bridge' },
          { x: 1160, y: 492, width: 240, height: 22, oneWay: true, kind: 'steel' },
        ],
        crateSpawns: [
          { x: 320, y: DEFAULT_GROUND_Y - 44, guaranteed: 'repair' },
          { x: 790, y: 492 - 44, guaranteed: 'rapid_fire' },
          { x: 1280, y: 492 - 44, guaranteed: 'ammo' },
        ],
        enemies: [
          { enemyType: 'mortar_buggy', blueprintId: 'preset_hazard_bull', xOffset: 610, hpScale: 0.88, damageScale: 0.8 },
          { enemyType: 'saw_roller', blueprintId: 'preset_iron_reaper', xOffset: 940, hpScale: 0.85, damageScale: 0.82 },
          { enemyType: 'flamer_walker', blueprintId: 'preset_pyro_strider', xOffset: 1240, hpScale: 0.88, damageScale: 0.8 },
          { enemyType: 'shield_bruiser', blueprintId: 'preset_iron_reaper', xOffset: 1490, delayMs: 500, hpScale: 1.0, damageScale: 0.85 },
        ],
        hazards: [
          { id: 'ruins_steam_1', kind: 'steam_jet', x: 990, y: DEFAULT_GROUND_Y - 76, width: 58, height: 76, damage: 14, intervalMs: 3600, activeMs: 1100 },
        ],
      },
    ],
    bossArena: {
      platforms: [
        { x: 160, y: 494, width: 230, height: 22, oneWay: true, kind: 'bridge' },
        { x: 890, y: 494, width: 230, height: 22, oneWay: true, kind: 'bridge' },
        { x: 360, y: 398, width: 220, height: 22, oneWay: true, kind: 'bridge' },
        { x: 540, y: 548, width: 140, height: 22, oneWay: true, kind: 'crate_stack' },
      ],
      hazards: [],
      crateSpawns: [
        { x: 240, y: 494 - 44, guaranteed: 'repair' },
        { x: 460, y: 398 - 44, guaranteed: 'ammo' },
        { x: 1000, y: 494 - 44, guaranteed: 'overcharge' },
      ],
    },
    boss: {
      id: 'iron_jaw',
      name: '铁颚攻城巨兽',
      nameEn: 'Iron Jaw Behemoth',
      maxHp: 980,
      armor: 16,
      width: 196,
      height: 152,
      primaryColor: '#5c5f52',
      secondaryColor: '#363830',
      accentColor: '#f28b30',
      weakPointOffset: { x: -42, y: -32 },
      scrapReward: 180,
      phases: [
        {
          phase: 1,
          hpRatioThreshold: 1,
          name: '撞角推进',
          attackPattern: ['barrage', 'charge'],
          speedMult: 1.0,
          fireRateMult: 1.0,
        },
        {
          phase: 2,
          hpRatioThreshold: 0.65,
          name: '炮口齐射',
          attackPattern: ['barrage', 'slam', 'summon'],
          speedMult: 1.2,
          fireRateMult: 1.3,
          summonTypes: ['saw_roller'],
        },
        {
          phase: 3,
          hpRatioThreshold: 0.32,
          name: '过载狂颚',
          attackPattern: ['charge', 'barrage', 'slam'],
          speedMult: 1.45,
          fireRateMult: 1.55,
        },
      ],
    },
  },
  {
    id: 'foundry',
    order: 2,
    name: '钢铁熔炉',
    nameEn: 'Iron Foundry',
    theme: 'foundry',
    bgArt: '/assets/art/bg-foundry.png',
    groundY: DEFAULT_GROUND_Y,
    accentColor: '#ff6d2d',
    skyTint: '#593327',
    recommendedDifficulty: 2,
    scrapReward: 240,
    secretDoorRule: {
      allowedZoneIndices: [0, 1],
      spawnChance: 0.8,
      candidateXOffsets: [320, 990, 1380],
      width: 82,
      height: 112,
      targetBoss: true,
      label: '暗门 · BOSS',
    },
    zones: [
      {
        index: 0,
        name: '铸铁引桥',
        width: 1640,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 280, y: 492, width: 220, height: 22, oneWay: true, kind: 'grate' },
          { x: 640, y: 432, width: 320, height: 22, oneWay: true, kind: 'bridge' },
          { x: 1120, y: 492, width: 240, height: 22, oneWay: true, kind: 'grate' },
        ],
        crateSpawns: [
          { x: 360, y: 492 - 44, guaranteed: 'ammo' },
          { x: 780, y: 432 - 44, guaranteed: 'repair' },
          { x: 1240, y: DEFAULT_GROUND_Y - 44, guaranteed: 'scrap' },
        ],
        enemies: [
          { enemyType: 'flamer_walker', blueprintId: 'preset_pyro_strider', xOffset: 600, hpScale: 0.92, damageScale: 0.9 },
          { enemyType: 'mortar_buggy', blueprintId: 'preset_hazard_bull', xOffset: 980, hpScale: 0.95, damageScale: 0.9 },
          { enemyType: 'saw_roller', blueprintId: 'preset_iron_reaper', xOffset: 1280, hpScale: 0.95, damageScale: 0.9 },
          { enemyType: 'plasma_drone', blueprintId: 'preset_storm_dome', xOffset: 1460, delayMs: 500, hpScale: 0.85, damageScale: 0.85 },
        ],
        hazards: [
          { id: 'foundry_lava_1', kind: 'lava_vent', x: 520, y: DEFAULT_GROUND_Y - 12, width: 120, height: 20, damage: 22, intervalMs: 3800, activeMs: 1400 },
        ],
      },
      {
        index: 1,
        name: '高炉回廊',
        width: 1760,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 240, y: 494, width: 240, height: 22, oneWay: true, kind: 'steel' },
          { x: 600, y: 424, width: 250, height: 22, oneWay: true, kind: 'grate' },
          { x: 960, y: 492, width: 240, height: 22, oneWay: true, kind: 'bridge' },
          { x: 1320, y: 432, width: 220, height: 22, oneWay: true, kind: 'steel' },
        ],
        crateSpawns: [
          { x: 350, y: DEFAULT_GROUND_Y - 44, guaranteed: 'repair' },
          { x: 720, y: 424 - 44, guaranteed: 'overcharge' },
          { x: 1080, y: 492 - 44, guaranteed: 'ammo' },
        ],
        enemies: [
          { enemyType: 'shield_bruiser', blueprintId: 'preset_iron_reaper', xOffset: 560, hpScale: 1.05, damageScale: 0.95 },
          { enemyType: 'flamer_walker', blueprintId: 'preset_pyro_strider', xOffset: 880, hpScale: 1.0, damageScale: 0.95 },
          { enemyType: 'mortar_buggy', blueprintId: 'preset_hazard_bull', xOffset: 1200, hpScale: 1.0, damageScale: 0.95 },
          { enemyType: 'plasma_drone', blueprintId: 'preset_storm_dome', xOffset: 1480, delayMs: 650, hpScale: 0.92, damageScale: 0.95 },
        ],
        hazards: [
          { id: 'foundry_lava_2', kind: 'lava_vent', x: 760, y: DEFAULT_GROUND_Y - 12, width: 130, height: 20, damage: 24, intervalMs: 3400, activeMs: 1300 },
          { id: 'foundry_steam_1', kind: 'steam_jet', x: 1220, y: DEFAULT_GROUND_Y - 82, width: 64, height: 82, damage: 18, intervalMs: 3000, activeMs: 1100 },
        ],
      },
      {
        index: 2,
        name: '钢水倾泻口',
        width: 1800,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 260, y: 492, width: 230, height: 22, oneWay: true, kind: 'grate' },
          { x: 620, y: 418, width: 340, height: 22, oneWay: true, kind: 'steel' },
          { x: 1140, y: 492, width: 280, height: 22, oneWay: true, kind: 'bridge' },
        ],
        crateSpawns: [
          { x: 380, y: 492 - 44, guaranteed: 'rapid_fire' },
          { x: 790, y: 418 - 44, guaranteed: 'repair' },
          { x: 1280, y: DEFAULT_GROUND_Y - 44, guaranteed: 'ammo' },
        ],
        enemies: [
          { enemyType: 'flamer_walker', blueprintId: 'preset_pyro_strider', xOffset: 560, hpScale: 1.08, damageScale: 1.0 },
          { enemyType: 'shield_bruiser', blueprintId: 'preset_iron_reaper', xOffset: 860, hpScale: 1.12, damageScale: 1.0 },
          { enemyType: 'plasma_drone', blueprintId: 'preset_storm_dome', xOffset: 1180, hpScale: 1.0, damageScale: 1.0 },
          { enemyType: 'mortar_buggy', blueprintId: 'preset_hazard_bull', xOffset: 1460, hpScale: 1.08, damageScale: 1.0 },
          { enemyType: 'saw_roller', blueprintId: 'preset_iron_reaper', xOffset: 1620, delayMs: 800, hpScale: 1.05, damageScale: 1.0 },
        ],
        hazards: [
          { id: 'foundry_saw_1', kind: 'saw_pit', x: 680, y: DEFAULT_GROUND_Y - 12, width: 140, height: 20, damage: 22 },
          { id: 'foundry_lava_3', kind: 'lava_vent', x: 1080, y: DEFAULT_GROUND_Y - 12, width: 140, height: 20, damage: 24, intervalMs: 3200, activeMs: 1300 },
        ],
      },
    ],
    bossArena: {
      platforms: [
        { x: 130, y: 492, width: 240, height: 22, oneWay: true, kind: 'grate' },
        { x: 910, y: 492, width: 240, height: 22, oneWay: true, kind: 'grate' },
        { x: 390, y: 394, width: 500, height: 22, oneWay: true, kind: 'grate' },
      ],
      hazards: [
        { id: 'boss_foundry_steam_l', kind: 'steam_jet', x: 360, y: DEFAULT_GROUND_Y - 82, width: 58, height: 82, damage: 16, intervalMs: 3600, activeMs: 1100 },
        { id: 'boss_foundry_steam_r', kind: 'steam_jet', x: 862, y: DEFAULT_GROUND_Y - 82, width: 58, height: 82, damage: 16, intervalMs: 3600, activeMs: 1100 },
        { id: 'boss_foundry_lava_c', kind: 'lava_vent', x: 560, y: DEFAULT_GROUND_Y - 12, width: 160, height: 20, damage: 22, intervalMs: 4200, activeMs: 1200 },
      ],
      crateSpawns: [
        { x: 220, y: 492 - 44, guaranteed: 'ammo' },
        { x: 640, y: 394 - 44, guaranteed: 'repair' },
        { x: 1020, y: 492 - 44, guaranteed: 'rapid_fire' },
      ],
    },
    boss: {
      id: 'furnace_arbiter',
      name: '熔炉裁决者',
      nameEn: 'Furnace Arbiter',
      maxHp: 1320,
      armor: 20,
      width: 210,
      height: 168,
      primaryColor: '#7a3425',
      secondaryColor: '#3b211b',
      accentColor: '#ffae38',
      weakPointOffset: { x: -24, y: -46 },
      scrapReward: 260,
      phases: [
        {
          phase: 1,
          hpRatioThreshold: 1,
          name: '熔渣轰炸',
          attackPattern: ['barrage', 'slam'],
          speedMult: 1.05,
          fireRateMult: 1.1,
        },
        {
          phase: 2,
          hpRatioThreshold: 0.66,
          name: '热能扫射',
          attackPattern: ['laser_sweep', 'summon', 'barrage'],
          speedMult: 1.25,
          fireRateMult: 1.35,
          summonTypes: ['flamer_walker'],
        },
        {
          phase: 3,
          hpRatioThreshold: 0.34,
          name: '炉心暴走',
          attackPattern: ['charge', 'laser_sweep', 'slam', 'barrage'],
          speedMult: 1.48,
          fireRateMult: 1.65,
        },
      ],
    },
  },
  {
    id: 'fortress',
    order: 3,
    name: '风暴要塞',
    nameEn: 'Storm Fortress',
    theme: 'fortress',
    bgArt: '/assets/art/bg-fortress.png',
    groundY: DEFAULT_GROUND_Y,
    accentColor: '#56d8f5',
    skyTint: '#2b3e52',
    recommendedDifficulty: 3,
    scrapReward: 340,
    secretDoorRule: {
      allowedZoneIndices: [0, 1],
      spawnChance: 0.78,
      candidateXOffsets: [380, 920, 1400],
      width: 82,
      height: 112,
      targetBoss: true,
      label: '暗门 · BOSS',
    },
    zones: [
      {
        index: 0,
        name: '雷塔外垣',
        width: 1700,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 260, y: 492, width: 220, height: 22, oneWay: true, kind: 'steel' },
          { x: 610, y: 422, width: 290, height: 22, oneWay: true, kind: 'bridge' },
          { x: 1080, y: 492, width: 240, height: 22, oneWay: true, kind: 'grate' },
        ],
        crateSpawns: [
          { x: 350, y: DEFAULT_GROUND_Y - 44, guaranteed: 'ammo' },
          { x: 760, y: 422 - 44, guaranteed: 'repair' },
          { x: 1190, y: 492 - 44, guaranteed: 'overcharge' },
        ],
        enemies: [
          { enemyType: 'plasma_drone', blueprintId: 'preset_storm_dome', xOffset: 580, hpScale: 1.05, damageScale: 1.05 },
          { enemyType: 'shield_bruiser', blueprintId: 'preset_iron_reaper', xOffset: 900, hpScale: 1.15, damageScale: 1.05 },
          { enemyType: 'mortar_buggy', blueprintId: 'preset_hazard_bull', xOffset: 1240, hpScale: 1.12, damageScale: 1.05 },
          { enemyType: 'flamer_walker', blueprintId: 'preset_pyro_strider', xOffset: 1500, delayMs: 500, hpScale: 1.1, damageScale: 1.05 },
        ],
        hazards: [
          { id: 'fort_elec_1', kind: 'electric_floor', x: 680, y: DEFAULT_GROUND_Y - 12, width: 150, height: 20, damage: 24, intervalMs: 3200, activeMs: 1200 },
        ],
      },
      {
        index: 1,
        name: '高压机库',
        width: 1820,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 240, y: 492, width: 220, height: 22, oneWay: true, kind: 'steel' },
          { x: 580, y: 416, width: 280, height: 22, oneWay: true, kind: 'grate' },
          { x: 980, y: 492, width: 250, height: 22, oneWay: true, kind: 'bridge' },
          { x: 1360, y: 422, width: 240, height: 22, oneWay: true, kind: 'steel' },
        ],
        crateSpawns: [
          { x: 340, y: 492 - 44, guaranteed: 'rapid_fire' },
          { x: 720, y: 416 - 44, guaranteed: 'repair' },
          { x: 1470, y: 422 - 44, guaranteed: 'ammo' },
        ],
        enemies: [
          { enemyType: 'shield_bruiser', blueprintId: 'preset_iron_reaper', xOffset: 540, hpScale: 1.2, damageScale: 1.1 },
          { enemyType: 'plasma_drone', blueprintId: 'preset_storm_dome', xOffset: 860, hpScale: 1.12, damageScale: 1.1 },
          { enemyType: 'flamer_walker', blueprintId: 'preset_pyro_strider', xOffset: 1180, hpScale: 1.16, damageScale: 1.1 },
          { enemyType: 'mortar_buggy', blueprintId: 'preset_hazard_bull', xOffset: 1460, hpScale: 1.18, damageScale: 1.1 },
          { enemyType: 'saw_roller', blueprintId: 'preset_iron_reaper', xOffset: 1660, delayMs: 700, hpScale: 1.2, damageScale: 1.1 },
        ],
        hazards: [
          { id: 'fort_elec_2', kind: 'electric_floor', x: 580, y: DEFAULT_GROUND_Y - 12, width: 150, height: 20, damage: 26, intervalMs: 2800, activeMs: 1100 },
          { id: 'fort_elec_3', kind: 'electric_floor', x: 1120, y: DEFAULT_GROUND_Y - 12, width: 150, height: 20, damage: 26, intervalMs: 2800, activeMs: 1100 },
        ],
      },
      {
        index: 2,
        name: '穹顶前庭',
        width: 1860,
        groundY: DEFAULT_GROUND_Y,
        platforms: [
          { x: 260, y: 492, width: 220, height: 22, oneWay: true, kind: 'bridge' },
          { x: 610, y: 416, width: 350, height: 22, oneWay: true, kind: 'steel' },
          { x: 1140, y: 492, width: 280, height: 22, oneWay: true, kind: 'grate' },
        ],
        crateSpawns: [
          { x: 360, y: DEFAULT_GROUND_Y - 44, guaranteed: 'repair' },
          { x: 800, y: 416 - 44, guaranteed: 'overcharge' },
          { x: 1260, y: 492 - 44, guaranteed: 'rapid_fire' },
          { x: 1540, y: DEFAULT_GROUND_Y - 44, guaranteed: 'ammo' },
        ],
        enemies: [
          { enemyType: 'plasma_drone', blueprintId: 'preset_storm_dome', xOffset: 540, hpScale: 1.2, damageScale: 1.15 },
          { enemyType: 'shield_bruiser', blueprintId: 'preset_iron_reaper', xOffset: 840, hpScale: 1.28, damageScale: 1.15 },
          { enemyType: 'mortar_buggy', blueprintId: 'preset_hazard_bull', xOffset: 1140, hpScale: 1.22, damageScale: 1.15 },
          { enemyType: 'flamer_walker', blueprintId: 'preset_pyro_strider', xOffset: 1420, hpScale: 1.22, damageScale: 1.15 },
          { enemyType: 'plasma_drone', blueprintId: 'preset_storm_dome', xOffset: 1640, delayMs: 650, hpScale: 1.2, damageScale: 1.15 },
        ],
        hazards: [
          { id: 'fort_saw_1', kind: 'saw_pit', x: 760, y: DEFAULT_GROUND_Y - 12, width: 160, height: 20, damage: 24 },
          { id: 'fort_steam_1', kind: 'steam_jet', x: 1180, y: DEFAULT_GROUND_Y - 84, width: 64, height: 84, damage: 20, intervalMs: 2800, activeMs: 1100 },
        ],
      },
    ],
    bossArena: {
      platforms: [
        { x: 120, y: 494, width: 220, height: 22, oneWay: true, kind: 'steel' },
        { x: 940, y: 494, width: 220, height: 22, oneWay: true, kind: 'steel' },
        { x: 200, y: 392, width: 240, height: 22, oneWay: true, kind: 'steel' },
        { x: 840, y: 392, width: 240, height: 22, oneWay: true, kind: 'steel' },
      ],
      hazards: [
        { id: 'boss_fort_elec_l', kind: 'electric_floor', x: 350, y: DEFAULT_GROUND_Y - 12, width: 160, height: 20, damage: 24, intervalMs: 3200, activeMs: 1100 },
        { id: 'boss_fort_elec_r', kind: 'electric_floor', x: 770, y: DEFAULT_GROUND_Y - 12, width: 160, height: 20, damage: 24, intervalMs: 3200, activeMs: 1100 },
      ],
      crateSpawns: [
        { x: 310, y: 392 - 44, guaranteed: 'repair' },
        { x: 950, y: 392 - 44, guaranteed: 'overcharge' },
        { x: 640, y: DEFAULT_GROUND_Y - 44, guaranteed: 'ammo' },
      ],
    },
    boss: {
      id: 'dome_overlord',
      name: '穹顶霸主',
      nameEn: 'Dome Overlord',
      maxHp: 1680,
      armor: 24,
      width: 224,
      height: 176,
      primaryColor: '#365670',
      secondaryColor: '#1f2d3b',
      accentColor: '#5ee3ff',
      weakPointOffset: { x: 0, y: -56 },
      scrapReward: 380,
      phases: [
        {
          phase: 1,
          hpRatioThreshold: 1,
          name: '雷网压制',
          attackPattern: ['barrage', 'laser_sweep'],
          speedMult: 1.1,
          fireRateMult: 1.15,
        },
        {
          phase: 2,
          hpRatioThreshold: 0.65,
          name: '机甲投放',
          attackPattern: ['slam', 'summon', 'laser_sweep', 'barrage'],
          speedMult: 1.32,
          fireRateMult: 1.4,
          summonTypes: ['plasma_drone', 'saw_roller'],
        },
        {
          phase: 3,
          hpRatioThreshold: 0.35,
          name: '风暴天罚',
          attackPattern: ['charge', 'laser_sweep', 'barrage', 'slam'],
          speedMult: 1.55,
          fireRateMult: 1.75,
        },
      ],
    },
  },
] as const;

export const PVP_ARENAS: readonly PvpArenaDef[] = [
  {
    id: 'iron_pit',
    name: '钢铁大擂台',
    nameEn: 'Iron Pit',
    bgArt: '/assets/art/bg-arena.png',
    width: LOGICAL_WIDTH,
    height: LOGICAL_HEIGHT,
    groundY: DEFAULT_GROUND_Y,
    wallInset: 48,
    p1SpawnX: 170,
    p2SpawnX: 1110,
    accentColor: '#f29f38',
    skyTint: '#3a2d24',
    platforms: [
      { x: 270, y: 492, width: 190, height: 22, oneWay: true, kind: 'steel' },
      { x: 520, y: 422, width: 240, height: 22, oneWay: true, kind: 'bridge' },
      { x: 820, y: 492, width: 190, height: 22, oneWay: true, kind: 'steel' },
    ],
    hazards: [],
  },
  {
    id: 'gear_furnace',
    name: '齿轮熔坑',
    nameEn: 'Gear Furnace',
    bgArt: '/assets/art/bg-arena-furnace.png',
    width: LOGICAL_WIDTH,
    height: LOGICAL_HEIGHT,
    groundY: DEFAULT_GROUND_Y,
    wallInset: 48,
    p1SpawnX: 165,
    p2SpawnX: 1115,
    accentColor: '#ff6429',
    skyTint: '#4d261d',
    platforms: [
      { x: 275, y: 492, width: 180, height: 22, oneWay: true, kind: 'grate' },
      { x: 480, y: 468, width: 320, height: 22, oneWay: true, kind: 'bridge' },
      { x: 825, y: 492, width: 180, height: 22, oneWay: true, kind: 'grate' },
    ],
    hazards: [
      { id: 'arena_saw_center', kind: 'saw_pit', x: 560, y: DEFAULT_GROUND_Y - 12, width: 160, height: 20, damage: 16 },
    ],
  },
  {
    id: 'mech_dock',
    name: '双层机甲坞',
    nameEn: 'Twin Mech Dock',
    bgArt: '/assets/art/bg-arena-dock.png',
    width: LOGICAL_WIDTH,
    height: LOGICAL_HEIGHT,
    groundY: DEFAULT_GROUND_Y,
    wallInset: 48,
    p1SpawnX: 165,
    p2SpawnX: 1115,
    accentColor: '#56d8f5',
    skyTint: '#233240',
    platforms: [
      { x: 265, y: 494, width: 185, height: 22, oneWay: true, kind: 'steel' },
      { x: 830, y: 494, width: 185, height: 22, oneWay: true, kind: 'steel' },
      { x: 380, y: 388, width: 200, height: 22, oneWay: true, kind: 'grate' },
      { x: 700, y: 388, width: 200, height: 22, oneWay: true, kind: 'grate' },
    ],
    hazards: [
      { id: 'arena_steam_l', kind: 'steam_jet', x: 460, y: DEFAULT_GROUND_Y - 76, width: 52, height: 76, damage: 12, intervalMs: 4200, activeMs: 1100 },
      { id: 'arena_steam_r', kind: 'steam_jet', x: 768, y: DEFAULT_GROUND_Y - 76, width: 52, height: 76, damage: 12, intervalMs: 4200, activeMs: 1100 },
    ],
  },
] as const;

const PVE_STAGE_MAP = new Map<PveStageId, PveStageDef>(PVE_STAGES.map((s) => [s.id, s]));
const PVP_ARENA_MAP = new Map<PvpArenaId, PvpArenaDef>(PVP_ARENAS.map((a) => [a.id, a]));

export function getPveStage(id?: PveStageId): PveStageDef {
  if (id && PVE_STAGE_MAP.has(id)) {
    return PVE_STAGE_MAP.get(id)!;
  }
  return PVE_STAGES[0]!;
}

export function getPvpArena(id?: PvpArenaId): PvpArenaDef {
  if (id && PVP_ARENA_MAP.has(id)) {
    return PVP_ARENA_MAP.get(id)!;
  }
  return PVP_ARENAS[0]!;
}

export interface SecretDoorRollResult {
  zoneIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
}

export function rollSecretDoorSpawn(
  stage: PveStageDef,
  rng: () => number = Math.random,
): SecretDoorRollResult | null {
  const rule = stage.secretDoorRule;
  if (rule.allowedZoneIndices.length === 0 || rule.candidateXOffsets.length === 0) {
    return null;
  }
  if (rng() > rule.spawnChance) {
    return null;
  }
  const zoneIdx =
    rule.allowedZoneIndices[Math.floor(rng() * rule.allowedZoneIndices.length) % rule.allowedZoneIndices.length] ??
    0;
  const zone = stage.zones[zoneIdx] ?? stage.zones[0];
  if (!zone) return null;

  const rawX =
    rule.candidateXOffsets[Math.floor(rng() * rule.candidateXOffsets.length) % rule.candidateXOffsets.length] ??
    zone.width * 0.55;
  const clampedX = Math.max(180, Math.min(zone.width - 220, rawX));

  return {
    zoneIndex: zoneIdx,
    x: clampedX,
    y: zone.groundY - rule.height,
    width: rule.width,
    height: rule.height,
    label: rule.label,
  };
}
