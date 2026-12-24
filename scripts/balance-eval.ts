import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  CHASSIS_CATALOG,
  HULL_CATALOG,
  PILOT_CATALOG,
  PRESET_BLUEPRINTS,
  PRESET_PVP_UPGRADE_BUILDS,
  PRIMARY_CATALOG,
  PVE_STAGES,
  PVP_RULES,
  SECONDARY_CATALOG,
  clampUpgradeBudget,
  cloneBlueprint,
  computeCombatStats,
  createNeutralInput,
  getChassisById,
  getDamageMitigationFactor,
  getHullById,
  getPrimaryById,
  getPveStage,
  getSecondaryById,
  normalizeCombatStats,
  rollSecretDoorSpawn,
  sanitizeUpgradeLevels,
  type ChassisId,
  type EntitySnapshot,
  type GameSnapshot,
  type HullId,
  type InputState,
  type PilotId,
  type PrimaryWeaponId,
  type PveStageId,
  type PvpArenaId,
  type SecondaryWeaponId,
  type VehicleBlueprint,
  type VehicleUpgradeLevels,
} from '@shared/index';
import { computeAiInput } from '@engine/ai';
import { createRuntimeBoss, stepBoss } from '@engine/enemies';
import { FIXED_DT_MS, createGameSession } from '@engine/gameLoop';
import {
  EventQueue,
  createEmptyMatchStats,
  createRng,
  createRuntimeEntity,
  type CombatContext,
  type EnemyAiMemory,
  type RuntimeBoss,
  type RuntimeDeployable,
  type RuntimeEntity,
  type RuntimeHazard,
  type RuntimeJumpPad,
  type RuntimeProjectile,
} from '@engine/runtime';
import {
  applyChipImmediateEffect,
  applyDamageToBoss,
  getEffectiveAmmoRegenMs,
  stepAmmoRegen,
  stepEntityTimers,
  stepProjectiles,
  tryFirePrimary,
} from '@engine/weapons';

// =============================================================================
// Types & Gate Model
// =============================================================================

type GateStatus = 'PASS' | 'WARN' | 'FAIL';

interface GateCheck {
  id: string;
  layer: 1 | 2 | 3 | 4;
  label: string;
  status: GateStatus;
  value: string;
  target: string;
  detail?: string;
}

interface CliOptions {
  mode: 'quick' | 'full';
  jsonPath: string | null;
}

interface PrimaryStaticRow {
  id: PrimaryWeaponId;
  name: string;
  level: 0 | 3 | 6;
  refillStep: number;
  burstDps: number;
  pvpSustainedDps: number;
  pveSustainedDps: number;
  compositeDps: number;
  garageFirepower: number;
  rawBudget: number;
  epi: number;
}

interface SecondaryStaticRow {
  id: SecondaryWeaponId;
  name: string;
  level: 0 | 3 | 6;
  cycleDps: number;
  utilityBudget: number;
  rawBudget: number;
  epi: number;
}

interface HullStaticRow {
  id: HullId;
  name: string;
  level: 0 | 3 | 6;
  ehp: number;
  mobilityComp: number;
  ammoComp: number;
  rawBudget: number;
  epi: number;
}

interface ChassisStaticRow {
  id: ChassisId;
  name: string;
  level: 0 | 3 | 6;
  ehpDelta: number;
  mobilityScore: number;
  contactUtilityScore: number;
  rawBudget: number;
  epi: number;
}

interface CategoryEpiSummary {
  category: 'primary' | 'secondary' | 'hull' | 'chassis';
  lv0Ratio: number;
  lv3Ratio: number;
  lv6Ratio: number;
  lv0Range: [number, number];
  lv3Range: [number, number];
  lv6Range: [number, number];
}

interface Layer1Report {
  primary: PrimaryStaticRow[];
  secondary: SecondaryStaticRow[];
  hull: HullStaticRow[];
  chassis: ChassisStaticRow[];
  epiSummary: CategoryEpiSummary[];
  honesty: {
    spearmanLv0: number;
    spearmanLv6: number;
    shotgunLv0Firepower: number;
    shotgunLv6Firepower: number;
    lv0Pairs: Array<{ id: PrimaryWeaponId; firepower: number; compositeDps: number }>;
    lv6Pairs: Array<{ id: PrimaryWeaponId; firepower: number; compositeDps: number }>;
  };
  score: number;
  maxScore: number;
  status: GateStatus;
}

interface PvpContestantResult {
  id: string;
  name: string;
  matches: number;
  wins: number;
  losses: number;
  draws: number;
  winRatePct: number;
  avgHpDiffPct: number;
  elo: number;
  avgSec: number;
}

interface PvpBracketReport {
  id: string;
  title: string;
  kind: 'single_slot' | 'preset';
  arenas: PvpArenaId[];
  totalMatches: number;
  avgSec: number;
  minWrPct: number;
  maxWrPct: number;
  eloSpread: number;
  status: GateStatus;
  score: number;
  maxScore: number;
  contestants: PvpContestantResult[];
}

interface Layer2Report {
  arenas: PvpArenaId[];
  totalMatches: number;
  brackets: PvpBracketReport[];
  score: number;
  maxScore: number;
  status: GateStatus;
}

interface PveContestantResult {
  id: string;
  name: string;
  runs: number;
  clears: number;
  clearRatePct: number;
  clearSec: number;
  endHpPct: number;
  dmgTaken: number;
  maxCombo: number;
  overdrivesUsed: number;
}

interface PveSlotReport {
  slot: 'primary' | 'secondary' | 'hull' | 'chassis' | 'pilot';
  title: string;
  clearSecRatio: number;
  minEndHpPct: number;
  maxComboRatio?: number;
  overdrivesRatio?: number;
  status: GateStatus;
  rows: PveContestantResult[];
}

interface Layer3Report {
  stages: PveStageId[];
  seedsPerStage: Record<string, number[]>;
  uniqueRuns: number;
  slots: PveSlotReport[];
  score: number;
  maxScore: number;
  status: GateStatus;
}

interface ChipWeaponSample {
  weaponId: PrimaryWeaponId;
  group: 'single' | 'multi';
  baseValue: number;
  chipValue: number;
  gainValue: number;
  gainPct: number;
}

interface ChipFairnessRow {
  chipId: string;
  metric: string;
  singleAvg: number;
  multiAvg: number;
  ratio: number;
  status: GateStatus;
  samples: ChipWeaponSample[];
}

interface BossPacingRow {
  stageId: PveStageId;
  bossId: string;
  bossName: string;
  victory: boolean;
  durationSec: number;
  phasesSeen: number[];
  expectedPhases: number[];
  sequentialPhasesOk: boolean;
  antiSkipVerified: boolean;
  status: GateStatus;
  note: string;
}

interface EndlessEconomyRun {
  seed: number;
  waveReached: number;
  wave10Scrap: number;
  wave10Sec: number;
}

interface Layer4Report {
  chips: ChipFairnessRow[];
  bosses: BossPacingRow[];
  endless: {
    runs: EndlessEconomyRun[];
    avgWave10Scrap: number;
    minWave10Scrap: number;
    maxWave10Scrap: number;
    status: GateStatus;
  };
  score: number;
  maxScore: number;
  status: GateStatus;
}

interface ImbalanceHighlight {
  severity: 'FAIL' | 'WARN';
  layer: 1 | 2 | 3 | 4;
  area: string;
  summary: string;
}

interface BalanceEvalReport {
  version: string;
  mode: 'quick' | 'full';
  compositeScore: number;
  overallStatus: GateStatus;
  gateCounts: { pass: number; warn: number; fail: number };
  gates: GateCheck[];
  topImbalances: ImbalanceHighlight[];
  layer1: Layer1Report;
  layer2: Layer2Report;
  layer3: Layer3Report;
  layer4: Layer4Report;
  deterministicDigest: string;
  runtime: {
    elapsedSec: number;
    layerSec: { l1: number; l2: number; l3: number; l4: number };
  };
}

// =============================================================================
// Utilities: CLI, Deterministic Hashing, Math & Statistics
// =============================================================================

function parseArgs(argv: string[]): CliOptions {
  let mode: 'quick' | 'full' = 'full';
  let jsonPath: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--quick') {
      mode = 'quick';
    } else if (arg === '--full') {
      mode = 'full';
    } else if (arg === '--json') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('Missing path argument after --json');
      }
      jsonPath = next;
      i += 1;
    } else if (arg.startsWith('--json=')) {
      jsonPath = arg.slice('--json='.length);
    }
  }
  return { mode, jsonPath };
}

function hash32(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

function ratioMaxMin(values: readonly number[]): number {
  if (values.length === 0) return 1;
  const maxVal = Math.max(...values);
  const minVal = Math.min(...values);
  if (minVal <= 0) return maxVal <= 0 ? 1 : 99.99;
  return maxVal / minVal;
}

/** Average-rank assignment handling ties accurately for Spearman rank correlation. */
function averageRanks(values: readonly number[]): number[] {
  const indexed = values.map((v, idx) => ({ v, idx })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < indexed.length) {
    let j = i;
    while (j + 1 < indexed.length && Math.abs(indexed[j + 1]!.v - indexed[i]!.v) < 1e-9) {
      j += 1;
    }
    const avgRank = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) {
      ranks[indexed[k]!.idx] = avgRank;
    }
    i = j + 1;
  }
  return ranks;
}

function spearmanCorrelation(xs: readonly number[], ys: readonly number[]): number {
  if (xs.length !== ys.length || xs.length < 2) return 0;
  const rx = averageRanks(xs);
  const ry = averageRanks(ys);
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx2 = 0;
  let dy2 = 0;
  for (let i = 0; i < rx.length; i++) {
    const a = rx[i]! - mx;
    const b = ry[i]! - my;
    num += a * b;
    dx2 += a * a;
    dy2 += b * b;
  }
  if (dx2 <= 1e-12 || dy2 <= 1e-12) return 0;
  return num / Math.sqrt(dx2 * dy2);
}

/**
 * Minorization-Maximization (Hunter 2004) Bradley-Terry Elo solver.
 * Applies slight symmetric Laplace prior (eps = 0.25) so 0%/100% outliers stay finite.
 */
function solveBradleyTerryElo(
  n: number,
  winsMatrix: number[][],
  matchesMatrix: number[][],
  priorEps = 0.25,
): number[] {
  const p = new Array<number>(n).fill(1);
  for (let iter = 0; iter < 250; iter++) {
    const next = new Array<number>(n).fill(1);
    for (let i = 0; i < n; i++) {
      let wi = 0;
      let denom = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const w = winsMatrix[i]![j]! + priorEps;
        const m = matchesMatrix[i]![j]! + 2 * priorEps;
        wi += w;
        denom += m / (p[i]! + p[j]!);
      }
      next[i] = denom > 0 ? wi / denom : 1;
    }
    // Geometric mean normalization so mean Elo === 1500.
    let logSum = 0;
    for (let i = 0; i < n; i++) logSum += Math.log(Math.max(1e-9, next[i]!));
    const geom = Math.exp(logSum / n);
    for (let i = 0; i < n; i++) p[i] = next[i]! / geom;
  }
  const scale = 400 / Math.LN10;
  return p.map((pi) => Math.round(1500 + scale * Math.log(Math.max(1e-9, pi))));
}

function worstStatus(statuses: readonly GateStatus[]): GateStatus {
  if (statuses.includes('FAIL')) return 'FAIL';
  if (statuses.includes('WARN')) return 'WARN';
  return 'PASS';
}

function linearDecayScore(
  val: number,
  idealMax: number,
  passMax: number,
  warnMax: number,
  zeroAt: number,
  maxPts: number,
): number {
  if (val <= idealMax) return maxPts;
  if (val <= passMax) {
    const t = (val - idealMax) / Math.max(1e-6, passMax - idealMax);
    return maxPts * (1 - 0.12 * t);
  }
  if (val <= warnMax) {
    const t = (val - passMax) / Math.max(1e-6, warnMax - passMax);
    return maxPts * (0.88 - 0.23 * t);
  }
  const t = clamp((val - warnMax) / Math.max(1e-6, zeroAt - warnMax), 0, 1);
  return maxPts * (0.65 * (1 - t));
}

// =============================================================================
// Blueprint Factories
// =============================================================================

const BASE_HULL: HullId = 'hull_dome';
const BASE_CHASSIS: ChassisId = 'chassis_quad_leg';
const BASE_PRIMARY: PrimaryWeaponId = 'primary_howitzer';
const BASE_SECONDARY: SecondaryWeaponId = 'secondary_flipper';
const BASE_PILOT: PilotId = 'pilot_knox';

function makeBlueprint(opts: {
  id: string;
  name?: string;
  hullId?: HullId;
  chassisId?: ChassisId;
  primaryId?: PrimaryWeaponId;
  secondaryId?: SecondaryWeaponId;
  pilotId?: PilotId;
  upgrades?: VehicleUpgradeLevels;
}): VehicleBlueprint {
  const template = cloneBlueprint(PRESET_BLUEPRINTS[0]!);
  const upgrades = sanitizeUpgradeLevels(opts.upgrades);
  return {
    ...template,
    id: opts.id,
    name: opts.name ?? opts.id,
    isPreset: false,
    hullId: opts.hullId ?? BASE_HULL,
    chassisId: opts.chassisId ?? BASE_CHASSIS,
    primaryId: opts.primaryId ?? BASE_PRIMARY,
    secondaryId: opts.secondaryId ?? BASE_SECONDARY,
    pilotId: opts.pilotId ?? BASE_PILOT,
    upgrades: { ...upgrades },
    pvpUpgrades: { ...upgrades },
  };
}

function makePresetPvpBlueprint(bp: VehicleBlueprint): VehicleBlueprint {
  const copy = cloneBlueprint(bp);
  const presetBuild = PRESET_PVP_UPGRADE_BUILDS[bp.id] ?? bp.pvpUpgrades;
  const clean = clampUpgradeBudget(presetBuild);
  copy.upgrades = { ...clean };
  copy.pvpUpgrades = { ...clean };
  return copy;
}

// =============================================================================
// Layer 1 — Static Value Budget (EPI) & Garage Stat Honesty
// =============================================================================

function observeRefillStep(bp: VehicleBlueprint): {
  refillStep: number;
  pvpRegenMs: number;
  pveRegenMs: number;
} {
  const ent = createRuntimeEntity({
    id: 'probe',
    team: 'player',
    isPlayer: true,
    blueprint: bp,
    x: 200,
    groundY: 604,
    facing: 1,
    reserveAmmo: 0,
    maxShieldCharges: 3,
  });
  ent.ammo = 0;
  ent.ammoRegenDelayMs = 0;
  ent.ammoRegenTimerMs = 0;
  const pvpRegenMs = getEffectiveAmmoRegenMs(ent, 'pvp');
  const pveRegenMs = getEffectiveAmmoRegenMs(ent, 'pve');
  stepAmmoRegen(ent, pvpRegenMs + 1, 'pvp');
  return { refillStep: Math.max(1, ent.ammo), pvpRegenMs, pveRegenMs };
}

function normalizeEpi<T extends { level: 0 | 3 | 6; rawBudget: number; epi: number }>(
  rows: T[],
): void {
  for (const lv of [0, 3, 6] as const) {
    const subset = rows.filter((r) => r.level === lv);
    const avg = mean(subset.map((r) => r.rawBudget));
    for (const r of subset) {
      r.epi = avg > 0 ? round1((r.rawBudget / avg) * 100) : 100;
    }
  }
}

function summarizeCategoryEpi(
  category: CategoryEpiSummary['category'],
  rows: ReadonlyArray<{ level: 0 | 3 | 6; epi: number }>,
): CategoryEpiSummary {
  const calc = (lv: 0 | 3 | 6): { ratio: number; range: [number, number] } => {
    const vals = rows.filter((r) => r.level === lv).map((r) => r.epi);
    const mn = Math.min(...vals);
    const mx = Math.max(...vals);
    return { ratio: round2(mx / Math.max(1e-6, mn)), range: [round1(mn), round1(mx)] };
  };
  const r0 = calc(0);
  const r3 = calc(3);
  const r6 = calc(6);
  return {
    category,
    lv0Ratio: r0.ratio,
    lv3Ratio: r3.ratio,
    lv6Ratio: r6.ratio,
    lv0Range: r0.range,
    lv3Range: r3.range,
    lv6Range: r6.range,
  };
}

function evaluateLayer1(gates: GateCheck[]): Layer1Report {
  const levels: readonly (0 | 3 | 6)[] = [0, 3, 6];

  // 1. Primary (7 parts x Lv.0/3/6)
  const primaryRows: PrimaryStaticRow[] = [];
  for (const lv of levels) {
    for (const part of PRIMARY_CATALOG) {
      const bp = makeBlueprint({
        id: `l1_pri_${part.id}_${lv}`,
        primaryId: part.id,
        upgrades: { hull: 0, chassis: 0, primary: lv, secondary: 0 },
      });
      const stats = computeCombatStats(bp);
      const norm = normalizeCombatStats(stats);
      const { refillStep, pvpRegenMs, pveRegenMs } = observeRefillStep(bp);
      const perShot = stats.primaryDamage * stats.burstCount;
      const burstDps = perShot * stats.fireRate;
      const pvpSustainedDps = (perShot * refillStep) / (pvpRegenMs / 1000);
      const pveSustainedDps = (perShot * refillStep) / (pveRegenMs / 1000);
      const compositeDps = 0.4 * burstDps + 0.35 * pvpSustainedDps + 0.25 * pveSustainedDps;
      const utilityBonus =
        stats.blastRadius * 0.12 +
        stats.magSize * 0.45 +
        (part.profile.piercing ? 6 : 0) +
        (part.id === 'primary_missile' ? 5 : 0);
      const rawBudget = compositeDps + utilityBonus;
      primaryRows.push({
        id: part.id,
        name: part.name,
        level: lv,
        refillStep,
        burstDps: round1(burstDps),
        pvpSustainedDps: round1(pvpSustainedDps),
        pveSustainedDps: round1(pveSustainedDps),
        compositeDps: round1(compositeDps),
        garageFirepower: norm.firepower,
        rawBudget: round1(rawBudget),
        epi: 100,
      });
    }
  }
  normalizeEpi(primaryRows);

  // 2. Secondary (7 parts x Lv.0/3/6)
  const secondaryRows: SecondaryStaticRow[] = [];
  for (const lv of levels) {
    for (const part of SECONDARY_CATALOG) {
      const bp = makeBlueprint({
        id: `l1_sec_${part.id}_${lv}`,
        secondaryId: part.id,
        upgrades: { hull: 0, chassis: 0, primary: 0, secondary: lv },
      });
      const stats = computeCombatStats(bp);
      const prof = part.profile;
      const cycleSec = Math.max(0.25, (stats.meleeCooldownMs + prof.durationMs * 0.4) / 1000);

      let activeDmg = stats.meleeDamage;
      if (prof.meleeKind === 'saw') {
        activeDmg += stats.sawDps * (prof.durationMs / 1000) * 0.85 + (lv >= 6 ? stats.meleeDamage * 0.9 : 0);
      } else if (prof.meleeKind === 'drill') {
        activeDmg += stats.sawDps * (prof.durationMs / 1000) * 0.65;
      } else if (prof.meleeKind === 'flamer') {
        activeDmg = stats.meleeDamage * 2.2 + stats.burnDps * (lv >= 3 ? 2.8 : 2.1);
      } else if (prof.meleeKind === 'turret') {
        // Active turret output amortized over cooldown cycle.
        const shotsPerSec = lv >= 3 ? 3.2 : 1.7;
        const dmgScale = lv >= 3 ? 0.52 : 0.68;
        const missileBonus = lv >= 6 ? stats.meleeDamage * 0.4 : 0;
        activeDmg = stats.meleeDamage * dmgScale * shotsPerSec * 1.15 + missileBonus;
      }
      const cycleDps = activeDmg / cycleSec;

      const controlBudget =
        stats.flipForce * 0.032 +
        prof.pullForce * 0.034 +
        stats.knockback * 0.018 +
        (prof.meleeKind === 'emp' ? 22 + (lv >= 3 ? 10 : 0) : 0);
      const shieldBreakBudget =
        prof.meleeKind === 'emp'
          ? 16 + (lv >= 6 ? 12 : 0)
          : prof.meleeKind === 'drill'
            ? 14 + (lv >= 6 ? 10 : 0)
            : prof.meleeKind === 'flamer'
              ? 10 + (lv >= 6 ? 6 : 0)
              : prof.meleeKind === 'flipper'
                ? 8 + (lv >= 6 ? 10 : 0)
                : prof.meleeKind === 'hook'
                  ? lv >= 3
                    ? 12
                    : 4
                  : prof.meleeKind === 'saw'
                    ? 6 + (lv >= 3 ? 8 : 0)
                    : 4;
      const deployAndRangeBudget =
        Math.min(340, stats.meleeRange) * 0.08 +
        prof.lungeSpeed * 0.025 +
        (prof.meleeKind === 'turret' ? 18 + (lv >= 3 ? 10 : 0) : 0);
      const utilityBudget = controlBudget + shieldBreakBudget + deployAndRangeBudget;
      const rawBudget = cycleDps + utilityBudget;

      secondaryRows.push({
        id: part.id,
        name: part.name,
        level: lv,
        cycleDps: round1(cycleDps),
        utilityBudget: round1(utilityBudget),
        rawBudget: round1(rawBudget),
        epi: 100,
      });
    }
  }
  normalizeEpi(secondaryRows);

  // 3. Hull (6 parts x Lv.0/3/6)
  const hullRows: HullStaticRow[] = [];
  for (const lv of levels) {
    for (const part of HULL_CATALOG) {
      const bp = makeBlueprint({
        id: `l1_hull_${part.id}_${lv}`,
        hullId: part.id,
        upgrades: { hull: lv, chassis: 0, primary: 0, secondary: 0 },
      });
      const stats = computeCombatStats(bp);
      const ehp = stats.hp / getDamageMitigationFactor(stats.armor);
      const mobilityComp = (stats.moveSpeed - 255) * 0.85 + (stats.jumpPower - 660) * 0.35;
      const ammoComp =
        (stats.magSize - 6) * 20 +
        (1040 - stats.ammoRegenMs) * 0.42 +
        (stats.fireRate - 1.62) * 165 +
        (stats.meleeDamage - 30) * 2.4 +
        part.profile.ramDamageBonus * 1.8;
      const rawBudget = Math.max(50, ehp + mobilityComp + ammoComp);
      hullRows.push({
        id: part.id,
        name: part.name,
        level: lv,
        ehp: round1(ehp),
        mobilityComp: round1(mobilityComp),
        ammoComp: round1(ammoComp),
        rawBudget: round1(rawBudget),
        epi: 100,
      });
    }
  }
  normalizeEpi(hullRows);

  // 4. Chassis (6 parts x Lv.0/3/6)
  const hullOnlyBaseStats = computeCombatStats(
    makeBlueprint({ id: 'l1_ch_ref', chassisId: 'chassis_quad_leg' }),
  );
  // Reference baseline EHP without chassis HP/armor mods: hull_dome + pilot_knox.
  const baseHullDef = getHullById(BASE_HULL);
  const basePilotHp = 20;
  const basePilotArmor = 2;
  const baseNoChassisHp = (baseHullDef.statMods.hp ?? 280) + basePilotHp;
  const baseNoChassisArmor = (baseHullDef.statMods.armor ?? 16) + basePilotArmor;
  const baseNoChassisEhp = baseNoChassisHp / getDamageMitigationFactor(baseNoChassisArmor);

  const chassisRows: ChassisStaticRow[] = [];
  for (const lv of levels) {
    for (const part of CHASSIS_CATALOG) {
      const bp = makeBlueprint({
        id: `l1_ch_${part.id}_${lv}`,
        chassisId: part.id,
        upgrades: { hull: 0, chassis: lv, primary: 0, secondary: 0 },
      });
      const stats = computeCombatStats(bp);
      const ehp = stats.hp / getDamageMitigationFactor(stats.armor);
      const ehpDelta = ehp - baseNoChassisEhp;
      const mobilityScore =
        stats.moveSpeed * 0.55 +
        stats.jumpPower * 0.18 +
        stats.airJumps * 45 +
        part.profile.hoverLift * 60;
      const contactUtilityScore =
        stats.contactSawDps * 1.45 +
        (stats.meleeDamage - hullOnlyBaseStats.meleeDamage) * 2.2 +
        (24 - stats.recoil) * 1.8 +
        (920 - stats.ammoRegenMs) * 0.35;
      const rawBudget = Math.max(80, 120 + ehpDelta + mobilityScore + contactUtilityScore);
      chassisRows.push({
        id: part.id,
        name: part.name,
        level: lv,
        ehpDelta: round1(ehpDelta),
        mobilityScore: round1(mobilityScore),
        contactUtilityScore: round1(contactUtilityScore),
        rawBudget: round1(rawBudget),
        epi: 100,
      });
    }
  }
  normalizeEpi(chassisRows);

  const epiSummary: CategoryEpiSummary[] = [
    summarizeCategoryEpi('primary', primaryRows),
    summarizeCategoryEpi('secondary', secondaryRows),
    summarizeCategoryEpi('hull', hullRows),
    summarizeCategoryEpi('chassis', chassisRows),
  ];

  // 5. Garage Honesty Check (7 primaries Lv.0 & Lv.6)
  const lv0Primaries = primaryRows.filter((r) => r.level === 0);
  const lv6Primaries = primaryRows.filter((r) => r.level === 6);
  const spearmanLv0 = round3(
    spearmanCorrelation(
      lv0Primaries.map((r) => r.garageFirepower),
      lv0Primaries.map((r) => r.compositeDps),
    ),
  );
  const spearmanLv6 = round3(
    spearmanCorrelation(
      lv6Primaries.map((r) => r.garageFirepower),
      lv6Primaries.map((r) => r.compositeDps),
    ),
  );
  const shotgunLv0 = lv0Primaries.find((r) => r.id === 'primary_shotgun')!;
  const shotgunLv6 = lv6Primaries.find((r) => r.id === 'primary_shotgun')!;

  const lv0RhoStatus: GateStatus =
    spearmanLv0 >= 0.75 ? 'PASS' : spearmanLv0 >= 0.6 ? 'WARN' : 'FAIL';
  const lv6RhoStatus: GateStatus =
    spearmanLv6 >= 0.75 ? 'PASS' : spearmanLv6 >= 0.6 ? 'WARN' : 'FAIL';
  const shotgunFpStatus: GateStatus =
    shotgunLv0.garageFirepower >= 30
      ? 'PASS'
      : shotgunLv0.garageFirepower >= 24
        ? 'WARN'
        : 'FAIL';

  gates.push(
    {
      id: 'L1_spearman_lv0',
      layer: 1,
      label: '车库火力诚实度 Spearman (Lv.0)',
      status: lv0RhoStatus,
      value: `rho=${spearmanLv0.toFixed(3)}`,
      target: '>= 0.750',
    },
    {
      id: 'L1_spearman_lv6',
      layer: 1,
      label: '车库火力诚实度 Spearman (Lv.6)',
      status: lv6RhoStatus,
      value: `rho=${spearmanLv6.toFixed(3)}`,
      target: '>= 0.750',
    },
    {
      id: 'L1_shotgun_fp',
      layer: 1,
      label: '霰弹枪 Lv.0 车库火力条',
      status: shotgunFpStatus,
      value: `${shotgunLv0.garageFirepower}`,
      target: '>= 30',
    },
  );

  // Layer 1 Scoring (15 pts max): 10 pts Honesty + 5 pts Static EPI compactness.
  const rhoScore = (rho: number, maxPts: number): number => {
    if (rho >= 0.9) return maxPts;
    if (rho >= 0.75) return maxPts * (0.88 + 0.12 * ((rho - 0.75) / 0.15));
    if (rho >= 0.5) return maxPts * (0.4 + 0.48 * ((rho - 0.5) / 0.25));
    return maxPts * clamp((rho + 0.2) / 0.7, 0, 1) * 0.4;
  };
  const sgScore =
    shotgunLv0.garageFirepower >= 36
      ? 3
      : shotgunLv0.garageFirepower >= 30
        ? 2.65 + 0.35 * ((shotgunLv0.garageFirepower - 30) / 6)
        : 2.65 * clamp(shotgunLv0.garageFirepower / 30, 0, 1);

  const avgEpiRatio = mean(
    epiSummary.flatMap((c) => [c.lv0Ratio, c.lv3Ratio, c.lv6Ratio]),
  );
  const epiScore = linearDecayScore(avgEpiRatio, 1.25, 1.48, 1.65, 2.1, 5);
  const score = round1(rhoScore(spearmanLv0, 3.5) + rhoScore(spearmanLv6, 3.5) + sgScore + epiScore);

  return {
    primary: primaryRows,
    secondary: secondaryRows,
    hull: hullRows,
    chassis: chassisRows,
    epiSummary,
    honesty: {
      spearmanLv0,
      spearmanLv6,
      shotgunLv0Firepower: shotgunLv0.garageFirepower,
      shotgunLv6Firepower: shotgunLv6.garageFirepower,
      lv0Pairs: lv0Primaries.map((r) => ({
        id: r.id,
        firepower: r.garageFirepower,
        compositeDps: r.compositeDps,
      })),
      lv6Pairs: lv6Primaries.map((r) => ({
        id: r.id,
        firepower: r.garageFirepower,
        compositeDps: r.compositeDps,
      })),
    },
    score,
    maxScore: 15,
    status: worstStatus([lv0RhoStatus, lv6RhoStatus, shotgunFpStatus]),
  };
}

// =============================================================================
// Layer 2 — 60Hz Multi-Arena Controlled PVP Round-Robin + Bradley-Terry Elo
// =============================================================================

interface AiFighterTracker {
  stats: ReturnType<typeof computeCombatStats>;
  upgradeLevels: VehicleUpgradeLevels;
  prevAmmo: number;
  fireCooldownMs: number;
  shieldElapsedMs: number;
  airJumpsLeft: number;
  jumpInputPrev: boolean;
  aiMemory: RuntimeEntity['aiMemory'];
}

function createAiFighterTracker(bp: VehicleBlueprint): AiFighterTracker {
  const upgradeLevels = sanitizeUpgradeLevels(bp.upgrades);
  const stats = computeCombatStats(bp, upgradeLevels);
  return {
    stats,
    upgradeLevels,
    prevAmmo: stats.magSize,
    fireCooldownMs: 0,
    shieldElapsedMs: 0,
    airJumpsLeft: stats.airJumps,
    jumpInputPrev: false,
    aiMemory: undefined,
  };
}

function makeAiRuntimeProxy(
  snap: EntitySnapshot,
  tracker: AiFighterTracker,
  dtMs: number,
): RuntimeEntity {
  if (snap.ammo < tracker.prevAmmo) {
    tracker.fireCooldownMs = 1000 / Math.max(0.25, tracker.stats.fireRate);
  } else if (tracker.fireCooldownMs > 0) {
    tracker.fireCooldownMs = Math.max(0, tracker.fireCooldownMs - dtMs);
  }
  tracker.prevAmmo = snap.ammo;

  if (snap.flags.shielding) {
    tracker.shieldElapsedMs += dtMs;
  } else {
    tracker.shieldElapsedMs = 0;
  }

  if (snap.flags.grounded) {
    tracker.airJumpsLeft = tracker.stats.airJumps;
  }

  const meleeCooldownMs =
    snap.meleeCooldownProgress >= 0.999
      ? 0
      : Math.round((1 - snap.meleeCooldownProgress) * tracker.stats.meleeCooldownMs);
  const shieldCooldownMs =
    snap.shieldCooldownProgress >= 0.999
      ? 0
      : Math.round((1 - snap.shieldCooldownProgress) * PVP_RULES.shieldCooldownMs);

  return {
    ...snap,
    stats: tracker.stats,
    upgradeLevels: tracker.upgradeLevels,
    fireCooldownMs: tracker.fireCooldownMs,
    meleeCooldownMs,
    shieldCooldownMs,
    shieldElapsedMs: tracker.shieldElapsedMs,
    airJumpsLeft: tracker.airJumpsLeft,
    jumpInputPrev: tracker.jumpInputPrev,
    aiMemory: tracker.aiMemory,
  } as unknown as RuntimeEntity;
}

interface PvpSingleMatchResult {
  winner: 'p1' | 'p2' | 'draw';
  p1HpRatio: number;
  p2HpRatio: number;
  durationSec: number;
}

function runPvpMatch(
  bp1: VehicleBlueprint,
  bp2: VehicleBlueprint,
  arenaId: PvpArenaId,
  matchSeed: number,
): PvpSingleMatchResult {
  const session = createGameSession();
  const rng1 = createRng(hash32(`p1|${matchSeed}`));
  const rng2 = createRng(hash32(`p2|${matchSeed}`));
  const t1 = createAiFighterTracker(bp1);
  const t2 = createAiFighterTracker(bp2);

  let snap = session.start({
    mode: 'pvp',
    playerBlueprint: bp1,
    opponentBlueprint: bp2,
    pvpArenaId: arenaId,
    pvpOpponentType: 'local2p',
    aiDifficulty: 'hard',
    pvpBestOf: 1,
    skipCountdown: true,
    seed: matchSeed,
  });

  const maxTicks = 6800; // 90s + 15s sudden death + slow-mo safety margin
  for (let tick = 0; tick < maxTicks && !session.isFinished(); tick++) {
    const e1Snap = snap.entities[0]!;
    const e2Snap = snap.entities[1]!;

    const p1Proxy = makeAiRuntimeProxy(e1Snap, t1, FIXED_DT_MS);
    const p2Proxy = makeAiRuntimeProxy(e2Snap, t2, FIXED_DT_MS);

    const projectiles = snap.projectiles as unknown as RuntimeProjectile[];
    const hazards = snap.hazards as unknown as RuntimeHazard[];
    const jumpPads = (snap.jumpPads ?? []).map((jp) => ({
      ...jp,
      cooldownTimerMs: (jp.cooldownRatio ?? 0) * (jp.cooldownMs ?? 850),
    })) as unknown as RuntimeJumpPad[];

    const in1 = computeAiInput(
      p1Proxy,
      p2Proxy,
      projectiles,
      snap.platforms,
      'hard',
      FIXED_DT_MS,
      rng1,
      hazards,
      jumpPads,
    );
    const in2 = computeAiInput(
      p2Proxy,
      p1Proxy,
      projectiles,
      snap.platforms,
      'hard',
      FIXED_DT_MS,
      rng2,
      hazards,
      jumpPads,
    );

    t1.aiMemory = p1Proxy.aiMemory;
    t2.aiMemory = p2Proxy.aiMemory;
    if (!e1Snap.flags.grounded && in1.jump && !t1.jumpInputPrev && t1.airJumpsLeft > 0) {
      t1.airJumpsLeft -= 1;
    }
    if (!e2Snap.flags.grounded && in2.jump && !t2.jumpInputPrev && t2.airJumpsLeft > 0) {
      t2.airJumpsLeft -= 1;
    }
    t1.jumpInputPrev = in1.jump;
    t2.jumpInputPrev = in2.jump;

    snap = session.step(FIXED_DT_MS, in1, in2);
    if ((tick & 31) === 31) {
      session.drainEvents();
    }
  }
  session.drainEvents();

  const p1End = snap.entities[0]!;
  const p2End = snap.entities[1]!;
  const p1HpRatio = clamp(p1End.hp / Math.max(1, p1End.maxHp), 0, 1);
  const p2HpRatio = clamp(p2End.hp / Math.max(1, p2End.maxHp), 0, 1);

  let winner: 'p1' | 'p2' | 'draw' = 'draw';
  if (snap.winner === 'player') winner = 'p1';
  else if (snap.winner === 'p2') winner = 'p2';

  return {
    winner,
    p1HpRatio,
    p2HpRatio,
    durationSec: snap.stats.durationSec,
  };
}

interface BracketEntry {
  id: string;
  name: string;
  blueprint: VehicleBlueprint;
}

function runPvpRoundRobinBracket(opts: {
  id: string;
  title: string;
  kind: 'single_slot' | 'preset';
  maxScore: number;
  arenas: PvpArenaId[];
  replicates: number;
  entries: BracketEntry[];
}): PvpBracketReport {
  const n = opts.entries.length;
  const wins = new Array<number>(n).fill(0);
  const losses = new Array<number>(n).fill(0);
  const draws = new Array<number>(n).fill(0);
  const matches = new Array<number>(n).fill(0);
  const hpDiffSum = new Array<number>(n).fill(0);
  const secSum = new Array<number>(n).fill(0);
  const winsMatrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const matchesMatrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));

  let totalMatches = 0;
  let totalSec = 0;

  for (const arenaId of opts.arenas) {
    for (let rep = 0; rep < opts.replicates; rep++) {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          if (i === j) continue;
          const a = opts.entries[i]!;
          const b = opts.entries[j]!;
          const matchSeed = hash32(`pvp|${opts.id}|${arenaId}|${a.id}|${b.id}|r${rep}`);
          const res = runPvpMatch(a.blueprint, b.blueprint, arenaId, matchSeed);

          totalMatches += 1;
          totalSec += res.durationSec;

          matches[i]! += 1;
          matches[j]! += 1;
          secSum[i]! += res.durationSec;
          secSum[j]! += res.durationSec;
          matchesMatrix[i]![j]! += 1;
          matchesMatrix[j]![i]! += 1;

          const diffPct = (res.p1HpRatio - res.p2HpRatio) * 100;
          hpDiffSum[i]! += diffPct;
          hpDiffSum[j]! -= diffPct;

          if (res.winner === 'p1') {
            wins[i]! += 1;
            losses[j]! += 1;
            winsMatrix[i]![j]! += 1;
          } else if (res.winner === 'p2') {
            wins[j]! += 1;
            losses[i]! += 1;
            winsMatrix[j]![i]! += 1;
          } else {
            draws[i]! += 1;
            draws[j]! += 1;
            winsMatrix[i]![j]! += 0.5;
            winsMatrix[j]![i]! += 0.5;
          }
        }
      }
    }
  }

  const elos = solveBradleyTerryElo(n, winsMatrix, matchesMatrix);
  const contestants: PvpContestantResult[] = opts.entries.map((entry, i) => {
    const m = Math.max(1, matches[i]!);
    const wr = ((wins[i]! + 0.5 * draws[i]!) / m) * 100;
    return {
      id: entry.id,
      name: entry.name,
      matches: matches[i]!,
      wins: wins[i]!,
      losses: losses[i]!,
      draws: draws[i]!,
      winRatePct: round1(wr),
      avgHpDiffPct: round1(hpDiffSum[i]! / m),
      elo: elos[i]!,
      avgSec: round1(secSum[i]! / m),
    };
  });

  contestants.sort((a, b) => b.winRatePct - a.winRatePct || b.elo - a.elo);

  const wrs = contestants.map((c) => c.winRatePct);
  const minWrPct = round1(Math.min(...wrs));
  const maxWrPct = round1(Math.max(...wrs));
  const maxDev = Math.max(...wrs.map((w) => Math.abs(w - 50)));
  const eloSpread = Math.max(...elos) - Math.min(...elos);

  const passBand = opts.kind === 'preset' ? 14 : 12; // 36-64% vs 38-62%
  const warnBand = opts.kind === 'preset' ? 17 : 15; // 33-67% vs 35-65%
  const idealBand = opts.kind === 'preset' ? 7 : 6;

  let status: GateStatus;
  if (minWrPct >= 50 - passBand && maxWrPct <= 50 + passBand) {
    status = 'PASS';
  } else if (minWrPct >= 50 - warnBand && maxWrPct <= 50 + warnBand) {
    status = 'WARN';
  } else {
    status = 'FAIL';
  }

  const score = round1(
    linearDecayScore(maxDev, idealBand, passBand, warnBand, warnBand + 20, opts.maxScore),
  );

  return {
    id: opts.id,
    title: opts.title,
    kind: opts.kind,
    arenas: [...opts.arenas],
    totalMatches,
    avgSec: round1(totalSec / Math.max(1, totalMatches)),
    minWrPct,
    maxWrPct,
    eloSpread,
    status,
    score,
    maxScore: opts.maxScore,
    contestants,
  };
}

function evaluateLayer2(mode: 'quick' | 'full', gates: GateCheck[]): Layer2Report {
  const arenas: PvpArenaId[] =
    mode === 'quick' ? ['iron_pit', 'frost_rig'] : ['iron_pit', 'frost_rig', 'sky_deck'];
  const replicates = mode === 'quick' ? 2 : 12;

  const brackets: PvpBracketReport[] = [
    runPvpRoundRobinBracket({
      id: 'primary_lv0',
      title: '7 主武器 (Lv.0)',
      kind: 'single_slot',
      maxScore: 6,
      arenas,
      replicates,
      entries: PRIMARY_CATALOG.map((p) => ({
        id: p.id,
        name: p.name,
        blueprint: makeBlueprint({
          id: `rr_pri0_${p.id}`,
          name: p.name,
          primaryId: p.id,
          upgrades: { hull: 0, chassis: 0, primary: 0, secondary: 0 },
        }),
      })),
    }),
    runPvpRoundRobinBracket({
      id: 'primary_diy',
      title: '7 主武器 (DIY 1/0/6/3)',
      kind: 'single_slot',
      maxScore: 7,
      arenas,
      replicates,
      entries: PRIMARY_CATALOG.map((p) => ({
        id: p.id,
        name: p.name,
        blueprint: makeBlueprint({
          id: `rr_pri6_${p.id}`,
          name: p.name,
          primaryId: p.id,
          upgrades: { hull: 1, chassis: 0, primary: 6, secondary: 3 },
        }),
      })),
    }),
    runPvpRoundRobinBracket({
      id: 'secondary_diy',
      title: '7 副装具 (DIY 1/0/3/6)',
      kind: 'single_slot',
      maxScore: 7,
      arenas,
      replicates,
      entries: SECONDARY_CATALOG.map((p) => ({
        id: p.id,
        name: p.name,
        blueprint: makeBlueprint({
          id: `rr_sec_${p.id}`,
          name: p.name,
          secondaryId: p.id,
          upgrades: { hull: 1, chassis: 0, primary: 3, secondary: 6 },
        }),
      })),
    }),
    runPvpRoundRobinBracket({
      id: 'hull_diy',
      title: '6 车体 (DIY 6/0/3/1)',
      kind: 'single_slot',
      maxScore: 6,
      arenas,
      replicates,
      entries: HULL_CATALOG.map((p) => ({
        id: p.id,
        name: p.name,
        blueprint: makeBlueprint({
          id: `rr_hull_${p.id}`,
          name: p.name,
          hullId: p.id,
          upgrades: { hull: 6, chassis: 0, primary: 3, secondary: 1 },
        }),
      })),
    }),
    runPvpRoundRobinBracket({
      id: 'chassis_diy',
      title: '6 底盘 (DIY 1/6/3/0)',
      kind: 'single_slot',
      maxScore: 6,
      arenas,
      replicates,
      entries: CHASSIS_CATALOG.map((p) => ({
        id: p.id,
        name: p.name,
        blueprint: makeBlueprint({
          id: `rr_ch_${p.id}`,
          name: p.name,
          chassisId: p.id,
          upgrades: { hull: 1, chassis: 6, primary: 3, secondary: 0 },
        }),
      })),
    }),
    runPvpRoundRobinBracket({
      id: 'pilot_diy',
      title: '5 驾驶员 (DIY 2/2/3/3)',
      kind: 'single_slot',
      maxScore: 5,
      arenas,
      replicates,
      entries: PILOT_CATALOG.map((p) => ({
        id: p.id,
        name: p.name,
        blueprint: makeBlueprint({
          id: `rr_pilot_${p.id}`,
          name: p.name,
          pilotId: p.id,
          upgrades: { hull: 2, chassis: 2, primary: 3, secondary: 3 },
        }),
      })),
    }),
    runPvpRoundRobinBracket({
      id: 'presets_diy',
      title: '7 预设蓝图 (10pt DIY)',
      kind: 'preset',
      maxScore: 8,
      arenas,
      replicates,
      entries: PRESET_BLUEPRINTS.map((bp) => ({
        id: bp.id,
        name: bp.name,
        blueprint: makePresetPvpBlueprint(bp),
      })),
    }),
  ];

  for (const b of brackets) {
    const target = b.kind === 'preset' ? '36%–64%' : '38%–62%';
    const top = b.contestants[0]!;
    const bot = b.contestants[b.contestants.length - 1]!;
    gates.push({
      id: `L2_${b.id}`,
      layer: 2,
      label: `PVP ${b.title}`,
      status: b.status,
      value: `${b.minWrPct.toFixed(1)}%–${b.maxWrPct.toFixed(1)}% (Elo Δ${b.eloSpread})`,
      target,
      detail: `Top: ${top.id} ${top.winRatePct.toFixed(1)}% / Bot: ${bot.id} ${bot.winRatePct.toFixed(1)}%`,
    });
  }

  const totalMatches = brackets.reduce((s, b) => s + b.totalMatches, 0);
  const score = round1(brackets.reduce((s, b) => s + b.score, 0));

  return {
    arenas,
    totalMatches,
    brackets,
    score,
    maxScore: 45,
    status: worstStatus(brackets.map((b) => b.status)),
  };
}

// =============================================================================
// Layer 3 — PVE Cross-Slot Clear Efficiency & Multi-Pellet Fairness
// =============================================================================

function findNoSecretDoorSeeds(stageId: PveStageId, count: number): number[] {
  const stage = getPveStage(stageId);
  const seeds: number[] = [];
  for (let seed = 101; seed < 5000 && seeds.length < count; seed++) {
    if (rollSecretDoorSpawn(stage, createRng(seed)) === null) {
      seeds.push(seed);
    }
  }
  return seeds;
}

function findZone0SecretDoorSeed(stageId: PveStageId): number {
  const stage = getPveStage(stageId);
  for (let seed = 1; seed < 5000; seed++) {
    const rolled = rollSecretDoorSpawn(stage, createRng(seed));
    if (rolled && rolled.zoneIndex === 0) {
      return seed;
    }
  }
  return 1;
}

interface PveBotMemory {
  jumpHoldTicks: number;
  strafeSign: 1 | -1;
  strafeTimerTicks: number;
  lastX: number;
  stuckTicks: number;
}

function createPveBotMemory(): PveBotMemory {
  return {
    jumpHoldTicks: 0,
    strafeSign: 1,
    strafeTimerTicks: 40,
    lastX: 0,
    stuckTicks: 0,
  };
}

function computePveBotInput(
  snap: GameSnapshot,
  tick: number,
  mem: PveBotMemory,
  opts: { allowSecondaryAggression: boolean } = { allowSecondaryAggression: true },
): InputState {
  const input = createNeutralInput();
  const p1 = snap.entities[0];
  if (!p1 || !p1.alive) return input;
  if (snap.phase === 'boss_intro' || snap.phase === 'chip_draft') return input;

  const primary = getPrimaryById(p1.blueprint.primaryId);
  const secondary = getSecondaryById(p1.blueprint.secondaryId);
  const secRange = secondary.profile.range;
  const secReady = p1.meleeCooldownProgress >= 0.99;

  if (mem.jumpHoldTicks > 0) mem.jumpHoldTicks -= 1;
  mem.strafeTimerTicks -= 1;
  if (mem.strafeTimerTicks <= 0) {
    mem.strafeSign = mem.strafeSign === 1 ? -1 : 1;
    mem.strafeTimerTicks = 45 + (tick % 35);
  }
  if (Math.abs(p1.x - mem.lastX) < 1.2) {
    mem.stuckTicks += 1;
  } else {
    mem.stuckTicks = 0;
  }
  mem.lastX = p1.x;

  // Always activate Overdrive immediately when full and there is an active threat.
  const hostileEntities = snap.entities.filter((e) => e.team === 'enemy' && e.alive);
  const hostileBunkers = (snap.props ?? []).filter(
    (pr) => pr.alive && (pr.kind === 'bunker_mg' || pr.kind === 'bunker_mortar'),
  );
  const hasBoss = Boolean(snap.boss && snap.boss.alive);
  const hasHostiles = hasBoss || hostileEntities.length > 0 || hostileBunkers.length > 0;

  if ((p1.overdriveGauge ?? 0) >= 100 && hasHostiles) {
    input.overdrive = true;
  }

  // Helper: check active/warning floor hazards near a position.
  const isHazardAt = (probeX: number): boolean => {
    for (const h of snap.hazards) {
      if (h.kind === 'updraft_vent') continue;
      if (!h.active && !h.warning) continue;
      if (probeX >= h.x - 18 && probeX <= h.x + h.width + 18) return true;
    }
    return false;
  };

  // Zone cleared: sprint right to advance to next zone / boss.
  if (snap.zoneCleared && !snap.isBossZone) {
    input.right = true;
    if ((p1.dashCooldownProgress ?? 0) >= 0.99 && p1.flags.grounded) {
      input.dash = true;
    }
    const barAhead = (snap.props ?? []).some(
      (pr) =>
        pr.alive &&
        pr.kind === 'barricade' &&
        pr.x > p1.x &&
        pr.x - p1.x < 120,
    );
    if (
      (isHazardAt(p1.x) || isHazardAt(p1.x + 85) || barAhead || mem.stuckTicks > 20) &&
      p1.flags.grounded
    ) {
      mem.jumpHoldTicks = 16;
    }
    if (mem.jumpHoldTicks > 0) input.jump = true;
    return input;
  }

  // Pick nearest priority target (Boss weakpoint > nearby enemy > nearest bunker > blocking barricade).
  let targetX = p1.x + 300;
  let targetY = p1.y + p1.height * 0.45;
  let targetKind: 'boss' | 'enemy' | 'bunker' | 'barricade' | 'none' = 'none';
  let targetDist = Infinity;

  if (snap.boss && snap.boss.alive) {
    // Also check if a summoned minion is dangerously close (< 220px).
    const closeMinion = hostileEntities.find((e) => Math.abs(e.x - p1.x) < 210);
    if (closeMinion) {
      targetX = closeMinion.x;
      targetY = closeMinion.y + closeMinion.height * 0.45;
      targetKind = 'enemy';
      targetDist = Math.hypot(targetX - p1.x, targetY - (p1.y + p1.height * 0.45));
    } else {
      targetX = snap.boss.weakPointX;
      targetY = snap.boss.weakPointY;
      targetKind = 'boss';
      targetDist = Math.hypot(targetX - p1.x, targetY - (p1.y + p1.height * 0.45));
    }
  } else {
    for (const e of hostileEntities) {
      const ex = e.x;
      const ey = e.y + e.height * 0.45;
      const d = Math.hypot(ex - p1.x, ey - (p1.y + p1.height * 0.45));
      if (d < targetDist) {
        targetDist = d;
        targetX = ex;
        targetY = ey;
        targetKind = 'enemy';
      }
    }
    for (const b of hostileBunkers) {
      const bx = b.x + b.width * 0.5;
      const by = b.y + b.height * 0.45;
      const d = Math.hypot(bx - p1.x, by - (p1.y + p1.height * 0.45));
      if (d < targetDist) {
        targetDist = d;
        targetX = bx;
        targetY = by;
        targetKind = 'bunker';
      }
    }
  }

  // Check if a low-HP repair or low-ammo pickup is very close and worthwhile.
  const hpRatio = p1.hp / Math.max(1, p1.maxHp);
  const lowAmmo = p1.ammo + p1.reserveAmmo <= p1.maxAmmo;
  const urgentPickup = snap.pickups.find((pk) => {
    const dist = Math.hypot(pk.x - p1.x, pk.y - (p1.y + p1.height * 0.5));
    if (dist > 220) return false;
    if (pk.kind === 'repair' && hpRatio < 0.65) return true;
    if (pk.kind === 'ammo' && lowAmmo) return true;
    if ((pk.kind === 'overcharge' || pk.kind === 'rapid_fire') && dist < 150) return true;
    return false;
  });

  const dx = targetX - p1.x;
  const absDx = Math.abs(dx);
  const dy = targetY - (p1.y + p1.height * 0.45);
  const dirToTarget: 1 | -1 = dx >= 0 ? 1 : -1;

  // Ideal combat band tuned by weapon & secondary readiness.
  let idealMin = 175;
  let idealMax = 360;
  if (primary.id === 'primary_shotgun') {
    idealMin = 70;
    idealMax = 185;
  } else if (primary.id === 'primary_railgun' || primary.id === 'primary_mortar' || primary.id === 'primary_missile') {
    idealMin = 240;
    idealMax = 470;
  }

  // Actively close in to trigger close-range secondary weapons on non-charging enemies so secondary slot truly contributes!
  const isCloseSecondary =
    secondary.id === 'secondary_chainsaw' ||
    secondary.id === 'secondary_flipper' ||
    secondary.id === 'secondary_drill' ||
    secondary.id === 'secondary_flamer' ||
    secondary.id === 'secondary_emp';
  const bossDangerous =
    snap.boss &&
    snap.boss.alive &&
    (snap.boss.attackState === 'charge' ||
      snap.boss.attackState === 'slam' ||
      snap.boss.attackState === 'laser_sweep');

  if (
    opts.allowSecondaryAggression &&
    isCloseSecondary &&
    secReady &&
    targetKind === 'enemy' &&
    Math.abs(dy) < 95 &&
    absDx < 275 &&
    hpRatio > 0.35
  ) {
    idealMin = 25;
    idealMax = Math.max(70, secRange * 0.82);
  } else if (targetKind === 'boss') {
    idealMin = bossDangerous ? 310 : primary.id === 'primary_shotgun' ? 115 : 220;
    idealMax = bossDangerous ? 520 : primary.id === 'primary_shotgun' ? 235 : 430;
  }

  let moveDir: -1 | 0 | 1 = 0;
  if (urgentPickup && !bossDangerous) {
    moveDir = urgentPickup.x >= p1.x ? 1 : -1;
  } else if (targetKind === 'none') {
    moveDir = 1;
  } else if (absDx > idealMax) {
    moveDir = dirToTarget;
  } else if (absDx < idealMin) {
    // Avoid backing into walls.
    if (
      (dirToTarget === 1 && p1.x < snap.wallInset + 110) ||
      (dirToTarget === -1 && p1.x > snap.worldWidth - snap.wallInset - 110)
    ) {
      moveDir = dirToTarget;
      if (p1.flags.grounded) mem.jumpHoldTicks = 18;
    } else {
      moveDir = (dirToTarget * -1) as 1 | -1;
    }
  } else {
    moveDir = mem.strafeSign;
  }

  // Dodge incoming hostile projectiles or Boss charge/slam/laser.
  const incomingProj = snap.projectiles.some((pr) => {
    if (pr.team === 'player') return false;
    const pdx = p1.x - pr.x;
    const pdy = p1.y + p1.height * 0.5 - pr.y;
    if (Math.hypot(pdx, pdy) > 190) return false;
    return pdx * pr.vx + pdy * pr.vy > 0;
  });

  const hazardNow = isHazardAt(p1.x) || isHazardAt(p1.x + moveDir * 78);
  const barBlocking = (snap.props ?? []).some((pr) => {
    if (!pr.alive || pr.kind !== 'barricade') return false;
    const dist = moveDir === 1 ? pr.x - (p1.x + p1.width * 0.5) : p1.x - p1.width * 0.5 - (pr.x + pr.width);
    return dist >= -8 && dist <= 95 && Math.abs(pr.y + pr.height - (p1.y + p1.height)) < 48;
  });

  if (
    (hazardNow || incomingProj || bossDangerous || barBlocking || mem.stuckTicks > 24 || (dy < -115 && absDx < 240)) &&
    p1.flags.grounded
  ) {
    mem.jumpHoldTicks = 16;
  }
  if ((bossDangerous || incomingProj) && (p1.dashCooldownProgress ?? 0) >= 0.99 && absDx < 280) {
    input.dash = true;
  }

  input.right = moveDir === 1;
  input.left = moveDir === -1;
  if (mem.jumpHoldTicks > 0) {
    input.jump = true;
  }

  // Aiming (always pass aimX/aimY so mortar solves exact ballistic loft onto bunkers & bosses).
  const muzzleY = p1.y + p1.height * 0.42;
  input.aimX = targetX;
  input.aimY = targetY;
  input.aimAngle = Math.atan2(targetY - muzzleY, targetX - p1.x);

  // Fire primary whenever a hostile target is in sight.
  if (targetKind !== 'none' && absDx < 760) {
    input.firePrimary = true;
  }

  // Fire secondary appropriately for all 7 secondary types.
  if (secReady && targetKind !== 'none') {
    if (secondary.id === 'secondary_turret') {
      if (absDx <= 520) input.fireSecondary = true;
    } else if (secondary.id === 'secondary_hook') {
      if (absDx >= 110 && absDx <= secRange + 10 && Math.abs(dy) < 110) input.fireSecondary = true;
    } else if (secondary.id === 'secondary_emp') {
      if (absDx <= secRange + 15 && Math.abs(dy) < 120) input.fireSecondary = true;
    } else {
      if (absDx <= secRange + 28 && Math.abs(dy) < 100) input.fireSecondary = true;
    }
  }

  return input;
}

interface SinglePveRunMetrics {
  cleared: boolean;
  clearSec: number;
  endHpPct: number;
  dmgTaken: number;
  maxCombo: number;
  overdrivesUsed: number;
}

function runPveStageBot(
  bp: VehicleBlueprint,
  stageId: PveStageId,
  seed: number,
): SinglePveRunMetrics {
  const session = createGameSession();
  const mem = createPveBotMemory();
  let snap = session.start({
    mode: 'pve',
    playerBlueprint: bp,
    pveStageId: stageId,
    pveDifficulty: 'normal',
    enableChipDraft: false,
    seed,
  });

  const maxTicks = 18000; // 300s hard cap
  for (let tick = 0; tick < maxTicks && !session.isFinished(); tick++) {
    const input = computePveBotInput(snap, tick, mem);
    snap = session.step(FIXED_DT_MS, input);
    if ((tick & 31) === 31) {
      session.drainEvents();
    }
  }
  session.drainEvents();

  const p1 = snap.entities[0]!;
  const cleared = snap.phase === 'victory';
  const endHpPct = cleared ? clamp((p1.hp / Math.max(1, p1.maxHp)) * 100, 0, 100) : 0;

  return {
    cleared,
    clearSec: cleared ? snap.stats.durationSec : 300,
    endHpPct: round1(endHpPct),
    dmgTaken: Math.round(snap.stats.damageTaken),
    maxCombo: snap.stats.maxCombo,
    overdrivesUsed: snap.stats.overdrivesUsed ?? 0,
  };
}

function evaluateLayer3(mode: 'quick' | 'full', gates: GateCheck[]): Layer3Report {
  const stages: PveStageId[] = mode === 'quick' ? ['fortress'] : ['fortress', 'glacier'];
  const seedsCount = mode === 'quick' ? 1 : 3;
  const seedsPerStage: Record<string, number[]> = {};
  for (const st of stages) {
    seedsPerStage[st] = findNoSecretDoorSeeds(st, seedsCount);
  }

  const lv3: VehicleUpgradeLevels = { hull: 3, chassis: 3, primary: 3, secondary: 3 };
  const runCache = new Map<string, SinglePveRunMetrics>();

  const evalBuild = (bp: VehicleBlueprint, id: string, name: string): PveContestantResult => {
    const bpKey = `${bp.hullId}|${bp.chassisId}|${bp.primaryId}|${bp.secondaryId}|${bp.pilotId}`;
    const samples: SinglePveRunMetrics[] = [];
    for (const st of stages) {
      for (const seed of seedsPerStage[st]!) {
        const cacheKey = `${bpKey}|${st}|${seed}`;
        let res = runCache.get(cacheKey);
        if (!res) {
          res = runPveStageBot(bp, st, seed);
          runCache.set(cacheKey, res);
        }
        samples.push(res);
      }
    }
    const clears = samples.filter((s) => s.cleared).length;
    return {
      id,
      name,
      runs: samples.length,
      clears,
      clearRatePct: round1((clears / Math.max(1, samples.length)) * 100),
      clearSec: round1(mean(samples.map((s) => s.clearSec))),
      endHpPct: round1(mean(samples.map((s) => s.endHpPct))),
      dmgTaken: Math.round(mean(samples.map((s) => s.dmgTaken))),
      maxCombo: round1(mean(samples.map((s) => s.maxCombo))),
      overdrivesUsed: round2(mean(samples.map((s) => s.overdrivesUsed))),
    };
  };

  // 1. 7 Primaries
  const primaryRows = PRIMARY_CATALOG.map((p) =>
    evalBuild(
      makeBlueprint({ id: `pve_pri_${p.id}`, primaryId: p.id, upgrades: lv3 }),
      p.id,
      p.name,
    ),
  );
  // 2. 7 Secondaries
  const secondaryRows = SECONDARY_CATALOG.map((p) =>
    evalBuild(
      makeBlueprint({ id: `pve_sec_${p.id}`, secondaryId: p.id, upgrades: lv3 }),
      p.id,
      p.name,
    ),
  );
  // 3. 6 Hulls
  const hullRows = HULL_CATALOG.map((p) =>
    evalBuild(
      makeBlueprint({ id: `pve_hull_${p.id}`, hullId: p.id, upgrades: lv3 }),
      p.id,
      p.name,
    ),
  );
  // 4. 6 Chassis
  const chassisRows = CHASSIS_CATALOG.map((p) =>
    evalBuild(
      makeBlueprint({ id: `pve_ch_${p.id}`, chassisId: p.id, upgrades: lv3 }),
      p.id,
      p.name,
    ),
  );
  // 5. 5 Pilots
  const pilotRows = PILOT_CATALOG.map((p) =>
    evalBuild(
      makeBlueprint({ id: `pve_pilot_${p.id}`, pilotId: p.id, upgrades: lv3 }),
      p.id,
      p.name,
    ),
  );

  const priClearRatio = round2(ratioMaxMin(primaryRows.map((r) => r.clearSec)));
  const priComboRatio = round2(ratioMaxMin(primaryRows.map((r) => Math.max(1, r.maxCombo))));
  const priOdRatio = round2(ratioMaxMin(primaryRows.map((r) => Math.max(0.5, r.overdrivesUsed))));
  const secClearRatio = round2(ratioMaxMin(secondaryRows.map((r) => r.clearSec)));
  const hullClearRatio = round2(ratioMaxMin(hullRows.map((r) => r.clearSec)));
  const chassisClearRatio = round2(ratioMaxMin(chassisRows.map((r) => r.clearSec)));
  const pilotClearRatio = round2(ratioMaxMin(pilotRows.map((r) => r.clearSec)));
  const pilotMinEndHp = round1(Math.min(...pilotRows.map((r) => r.endHpPct)));

  const anyPrimaryUnclear = primaryRows.some((r) => r.clears < r.runs);
  const anySecondaryUnclear = secondaryRows.some((r) => r.clears < r.runs);
  const anyPilotUnclear = pilotRows.some((r) => r.clears < r.runs);

  const stPriClear: GateStatus =
    anyPrimaryUnclear || priClearRatio > 1.85 ? 'FAIL' : priClearRatio <= 1.6 ? 'PASS' : 'WARN';
  const stSecClear: GateStatus =
    anySecondaryUnclear || secClearRatio > 1.9 ? 'FAIL' : secClearRatio <= 1.65 ? 'PASS' : 'WARN';
  const stPilot: GateStatus =
    anyPilotUnclear || pilotClearRatio > 1.55 || pilotMinEndHp < 25
      ? 'FAIL'
      : pilotClearRatio <= 1.35 && pilotMinEndHp >= 35
        ? 'PASS'
        : 'WARN';
  const stCombo: GateStatus =
    priComboRatio <= 2.2 ? 'PASS' : priComboRatio <= 2.6 ? 'WARN' : 'FAIL';
  const stOd: GateStatus =
    priOdRatio <= 1.8 ? 'PASS' : priOdRatio <= 2.15 ? 'WARN' : 'FAIL';

  const stHull: GateStatus =
    hullRows.some((r) => r.clears < r.runs) || hullClearRatio > 1.8
      ? 'FAIL'
      : hullClearRatio <= 1.55
        ? 'PASS'
        : 'WARN';
  const stChassis: GateStatus =
    chassisRows.some((r) => r.clears < r.runs) || chassisClearRatio > 1.8
      ? 'FAIL'
      : chassisClearRatio <= 1.55
        ? 'PASS'
        : 'WARN';

  gates.push(
    {
      id: 'L3_primary_clear',
      layer: 3,
      label: 'PVE 7 主武通关耗时极差',
      status: stPriClear,
      value: `${priClearRatio.toFixed(2)}x`,
      target: '<= 1.60x',
    },
    {
      id: 'L3_secondary_clear',
      layer: 3,
      label: 'PVE 7 副装通关耗时极差',
      status: stSecClear,
      value: `${secClearRatio.toFixed(2)}x`,
      target: '<= 1.65x',
    },
    {
      id: 'L3_pilot_clear_hp',
      layer: 3,
      label: 'PVE 5 驾驶员通关极差 & 终血',
      status: stPilot,
      value: `${pilotClearRatio.toFixed(2)}x / minHP ${pilotMinEndHp.toFixed(1)}%`,
      target: '<= 1.35x & >= 35%',
    },
    {
      id: 'L3_primary_combo',
      layer: 3,
      label: 'PVE 7 主武 MaxCombo 公平性',
      status: stCombo,
      value: `${priComboRatio.toFixed(2)}x`,
      target: '<= 2.20x',
    },
    {
      id: 'L3_primary_overdrive',
      layer: 3,
      label: 'PVE 7 主武 Overdrive 次数公平性',
      status: stOd,
      value: `${priOdRatio.toFixed(2)}x`,
      target: '<= 1.80x',
    },
  );

  const slots: PveSlotReport[] = [
    {
      slot: 'primary',
      title: '7 主武器 (Lv.3)',
      clearSecRatio: priClearRatio,
      minEndHpPct: round1(Math.min(...primaryRows.map((r) => r.endHpPct))),
      maxComboRatio: priComboRatio,
      overdrivesRatio: priOdRatio,
      status: worstStatus([stPriClear, stCombo, stOd]),
      rows: primaryRows,
    },
    {
      slot: 'secondary',
      title: '7 副装具 (Lv.3)',
      clearSecRatio: secClearRatio,
      minEndHpPct: round1(Math.min(...secondaryRows.map((r) => r.endHpPct))),
      status: stSecClear,
      rows: secondaryRows,
    },
    {
      slot: 'hull',
      title: '6 车体 (Lv.3)',
      clearSecRatio: hullClearRatio,
      minEndHpPct: round1(Math.min(...hullRows.map((r) => r.endHpPct))),
      status: stHull,
      rows: hullRows,
    },
    {
      slot: 'chassis',
      title: '6 底盘 (Lv.3)',
      clearSecRatio: chassisClearRatio,
      minEndHpPct: round1(Math.min(...chassisRows.map((r) => r.endHpPct))),
      status: stChassis,
      rows: chassisRows,
    },
    {
      slot: 'pilot',
      title: '5 驾驶员 (Lv.3)',
      clearSecRatio: pilotClearRatio,
      minEndHpPct: pilotMinEndHp,
      status: stPilot,
      rows: pilotRows,
    },
  ];

  // Layer 3 Scoring (25 pts max): 5 gates x 5 pts.
  const sPri = anyPrimaryUnclear ? 1 : linearDecayScore(priClearRatio, 1.25, 1.6, 1.85, 2.5, 5);
  const sSec = anySecondaryUnclear ? 1 : linearDecayScore(secClearRatio, 1.25, 1.65, 1.9, 2.5, 5);
  const sPilotClear = anyPilotUnclear ? 0.5 : linearDecayScore(pilotClearRatio, 1.15, 1.35, 1.55, 2.0, 3);
  const sPilotHp =
    pilotMinEndHp >= 50
      ? 2
      : pilotMinEndHp >= 35
        ? 1.76 + 0.24 * ((pilotMinEndHp - 35) / 15)
        : 1.76 * clamp(pilotMinEndHp / 35, 0, 1);
  const sCombo = linearDecayScore(priComboRatio, 1.45, 2.2, 2.6, 4.0, 5);
  const sOd = linearDecayScore(priOdRatio, 1.3, 1.8, 2.15, 3.5, 5);
  const score = round1(sPri + sSec + sPilotClear + sPilotHp + sCombo + sOd);

  return {
    stages,
    seedsPerStage,
    uniqueRuns: runCache.size,
    slots,
    score,
    maxScore: 25,
    status: worstStatus([stPriClear, stSecClear, stPilot, stCombo, stOd]),
  };
}

// =============================================================================
// Layer 4 — Chip Fairness, Boss Pacing & Endless Economy
// =============================================================================

function makeCombatSandbox(entities: RuntimeEntity[], boss: RuntimeBoss | null, seed: number): {
  ctx: CombatContext;
  projectiles: RuntimeProjectile[];
} {
  const events = new EventQueue();
  const projectiles: RuntimeProjectile[] = [];
  const deployables: RuntimeDeployable[] = [];
  let projSeq = 1;
  let entSeq = 100;
  let depSeq = 1;
  const ctx: CombatContext = {
    mode: 'pve',
    rng: createRng(seed),
    events,
    entities,
    boss,
    projectiles,
    deployables,
    crates: [],
    props: [],
    secretDoor: null,
    platforms: [],
    bounds: {
      worldWidth: 1280,
      worldHeight: 720,
      groundY: 604,
      wallInset: 36,
      unlockRightWall: false,
    },
    stats: createEmptyMatchStats(),
    suddenDeath: false,
    hasShieldRule: false,
    nextEntityId: () => `sb_e_${entSeq++}`,
    nextProjectileId: () => `sb_p_${projSeq++}`,
    nextDeployableId: () => `sb_d_${depSeq++}`,
    requestCameraShake: () => {},
  };
  return { ctx, projectiles };
}

function measureWeaponChipWindow(opts: {
  weaponId: PrimaryWeaponId;
  chipIds: string[];
  ticks: number;
  seed: number;
  lowShooterHp?: boolean;
  executePhaseTarget?: boolean;
}): { dmgA: number; dmgB: number; totalDmg: number; healed: number } {
  const bp = makeBlueprint({
    id: `chip_${opts.weaponId}`,
    primaryId: opts.weaponId,
    upgrades: { hull: 0, chassis: 0, primary: 0, secondary: 0 },
  });
  const shooter = createRuntimeEntity({
    id: 'shooter',
    team: 'player',
    isPlayer: true,
    blueprint: bp,
    x: 200,
    groundY: 604,
    facing: 1,
    reserveAmmo: 999,
    maxShieldCharges: 0,
  });
  // Isolate pure chip impact without build synergies confounding single-shot vs multi-pellet weapons.
  shooter.activeSynergies = [];
  for (const cid of opts.chipIds) {
    applyChipImmediateEffect(shooter, cid);
  }
  if (opts.lowShooterHp) {
    shooter.maxHp = 2000;
    shooter.hp = 100;
  }

  const dummyBp = makeBlueprint({
    id: 'dummy',
    hullId: 'hull_scout',
    chassisId: 'chassis_twin_tread',
    primaryId: 'primary_twin_mg',
    secondaryId: 'secondary_chainsaw',
  });
  const dummyAStartHp = opts.executePhaseTarget ? 15000 : 50000;
  const dummyA = createRuntimeEntity({
    id: 'dummy_a',
    team: 'enemy',
    isPlayer: false,
    blueprint: dummyBp,
    x: 340, // 140px away (within shotgun full damage range)
    groundY: 604,
    facing: -1,
    reserveAmmo: 0,
    maxShieldCharges: 0,
  });
  dummyA.maxHp = 50000;
  dummyA.hp = dummyAStartHp;
  dummyA.armor = 10;

  // Dummy B sits slightly elevated (y = 460, dist ~120px from Dummy A) so piercing rail shots
  // aimed horizontally at Dummy A NEVER directly hit Dummy B — only chain lightning reaches B!
  const dummyB = createRuntimeEntity({
    id: 'dummy_b',
    team: 'enemy',
    isPlayer: false,
    blueprint: dummyBp,
    x: 420,
    groundY: 604,
    facing: -1,
    reserveAmmo: 0,
    maxShieldCharges: 0,
  });
  dummyB.y = 460;
  dummyB.maxHp = 50000;
  dummyB.hp = 50000;
  dummyB.armor = 10;

  const { ctx } = makeCombatSandbox([shooter, dummyA, dummyB], null, opts.seed);
  const startHp = shooter.hp;

  for (let t = 0; t < opts.ticks; t++) {
    // Keep shooter pinned at x=200 and dummies pinned so knockback doesn't drift range!
    shooter.x = 200;
    shooter.vx = 0;
    shooter.vy = 0;
    shooter.reserveAmmo = 999;
    dummyA.x = 340;
    dummyA.vx = 0;
    dummyA.vy = 0;
    dummyB.x = 420;
    dummyB.y = 460;
    dummyB.vx = 0;
    dummyB.vy = 0;

    stepEntityTimers(ctx, shooter, FIXED_DT_MS);
    stepEntityTimers(ctx, dummyA, FIXED_DT_MS);
    stepEntityTimers(ctx, dummyB, FIXED_DT_MS);

    const aimY = dummyA.y + dummyA.height * 0.45;
    const muzzleY = shooter.y + shooter.height * 0.42;
    const input: InputState = {
      ...createNeutralInput(),
      aimX: dummyA.x,
      aimY,
      aimAngle: Math.atan2(aimY - muzzleY, dummyA.x - shooter.x),
      firePrimary: true,
    };
    tryFirePrimary(ctx, shooter, input);
    stepProjectiles(ctx, FIXED_DT_MS / 1000);
    if ((t & 63) === 63) ctx.events.drain();
  }
  ctx.events.drain();

  const dmgA = dummyAStartHp - dummyA.hp;
  const dmgB = 50000 - dummyB.hp;
  return {
    dmgA,
    dmgB,
    totalDmg: dmgA + dmgB,
    healed: Math.max(0, shooter.hp - startHp),
  };
}

function evaluateChipFairness(gates: GateCheck[]): ChipFairnessRow[] {
  const testWeapons: ReadonlyArray<{ id: PrimaryWeaponId; group: 'single' | 'multi' }> = [
    { id: 'primary_railgun', group: 'single' },
    { id: 'primary_howitzer', group: 'single' },
    { id: 'primary_shotgun', group: 'multi' },
    { id: 'primary_twin_mg', group: 'multi' },
  ];
  const ticks = 600; // 10s continuous sustained firing

  const evalRatioStatus = (r: number): GateStatus =>
    r <= 1.6 ? 'PASS' : r <= 1.9 ? 'WARN' : 'FAIL';

  // 1. chip_twin_salvo: relative DPS gain% (single vs multi)
  const buildDpsChipRow = (
    chipId: 'chip_twin_salvo' | 'chip_chain_volt' | 'chip_pyro_napalm',
    metric: string,
  ): ChipFairnessRow => {
    const samples: ChipWeaponSample[] = testWeapons.map(({ id, group }) => {
      const seed = hash32(`chip|${chipId}|${id}`);
      const base = measureWeaponChipWindow({ weaponId: id, chipIds: [], ticks, seed });
      const withChip = measureWeaponChipWindow({ weaponId: id, chipIds: [chipId], ticks, seed });
      const gainValue = withChip.totalDmg - base.totalDmg;
      const gainPct = base.totalDmg > 0 ? (gainValue / base.totalDmg) * 100 : 0;
      return {
        weaponId: id,
        group,
        baseValue: round1(base.totalDmg),
        chipValue: round1(withChip.totalDmg),
        gainValue: round1(gainValue),
        gainPct: round1(gainPct),
      };
    });
    const singleAvg = mean(samples.filter((s) => s.group === 'single').map((s) => s.gainPct));
    const multiAvg = mean(samples.filter((s) => s.group === 'multi').map((s) => s.gainPct));
    const hi = Math.max(singleAvg, multiAvg);
    const lo = Math.min(singleAvg, multiAvg);
    const ratio = lo > 0.01 ? hi / lo : hi <= 0.01 ? 1 : 99.99;
    return {
      chipId,
      metric,
      singleAvg: round1(singleAvg),
      multiAvg: round1(multiAvg),
      ratio: round2(ratio),
      status: evalRatioStatus(ratio),
      samples,
    };
  };

  // 4. chip_vamp_core: crit-heal volume over 10s in execute phase (<40% target HP with chip_crit_executioner)
  const vampSamples: ChipWeaponSample[] = testWeapons.map(({ id, group }) => {
    const seed = hash32(`chip|chip_vamp_core|${id}`);
    const base = measureWeaponChipWindow({
      weaponId: id,
      chipIds: ['chip_crit_executioner'],
      ticks,
      seed,
      lowShooterHp: true,
      executePhaseTarget: true,
    });
    const withVamp = measureWeaponChipWindow({
      weaponId: id,
      chipIds: ['chip_crit_executioner', 'chip_vamp_core'],
      ticks,
      seed,
      lowShooterHp: true,
      executePhaseTarget: true,
    });
    const gainValue = withVamp.healed - base.healed;
    return {
      weaponId: id,
      group,
      baseValue: round1(base.healed),
      chipValue: round1(withVamp.healed),
      gainValue: round1(gainValue),
      gainPct: round1(gainValue), // raw HP healed per 10s
    };
  });
  const vampSingleAvg = mean(vampSamples.filter((s) => s.group === 'single').map((s) => s.gainValue));
  const vampMultiAvg = mean(vampSamples.filter((s) => s.group === 'multi').map((s) => s.gainValue));
  const vampHi = Math.max(vampSingleAvg, vampMultiAvg);
  const vampLo = Math.min(vampSingleAvg, vampMultiAvg);
  const vampRatio = vampLo > 0.01 ? vampHi / vampLo : vampHi <= 0.01 ? 1 : 99.99;

  const rows: ChipFairnessRow[] = [
    buildDpsChipRow('chip_twin_salvo', 'DPS增益%'),
    buildDpsChipRow('chip_chain_volt', '连锁DPS增益%'),
    buildDpsChipRow('chip_pyro_napalm', '灼烧DPS增益%'),
    {
      chipId: 'chip_vamp_core',
      metric: '10s暴击回血HP',
      singleAvg: round1(vampSingleAvg),
      multiAvg: round1(vampMultiAvg),
      ratio: round2(vampRatio),
      status: evalRatioStatus(vampRatio),
      samples: vampSamples,
    },
  ];

  for (const r of rows) {
    gates.push({
      id: `L4_${r.chipId}`,
      layer: 4,
      label: `芯片公平性 ${r.chipId}`,
      status: r.status,
      value: `${r.ratio.toFixed(2)}x (单${r.singleAvg} vs 多${r.multiAvg})`,
      target: '<= 1.60x',
    });
  }

  return rows;
}

function verifyBossAntiSkip(stageId: PveStageId): boolean {
  const stage = getPveStage(stageId);
  const boss = createRuntimeBoss(stage.boss, 1280, stage.groundY, 1, 1);
  const player = createRuntimeEntity({
    id: 'p_nuke',
    team: 'player',
    isPlayer: true,
    blueprint: makeBlueprint({
      id: 'nuke',
      primaryId: 'primary_railgun',
      upgrades: { hull: 6, chassis: 6, primary: 6, secondary: 6 },
    }),
    x: 220,
    groundY: stage.groundY,
    facing: 1,
    reserveAmmo: 20,
    maxShieldCharges: 0,
  });
  const { ctx } = makeCombatSandbox([player], boss, 77);
  const visited: number[] = [boss.phase];
  for (const expectedThreshold of boss.phaseThresholds) {
    boss.invulnTimerMs = 0;
    const res = applyDamageToBoss(ctx, boss, 99999, player, boss.x, boss.y + 40, 0.9);
    if (!boss.alive || boss.hp !== expectedThreshold || res.killed) return false;
    stepBoss(ctx, boss, stage.boss, player, FIXED_DT_MS / 1000, {
      onSummonEnemy: () => {},
      onDeathSequenceComplete: () => {},
    });
    visited.push(boss.phase);
  }
  const expected = stage.boss.phases.map((p) => p.phase);
  return visited.length === expected.length && visited.every((v, idx) => v === expected[idx]);
}

function evaluateBossPacing(gates: GateCheck[]): BossPacingRow[] {
  const bp = makeBlueprint({
    id: 'boss_eval_lv3',
    upgrades: { hull: 3, chassis: 3, primary: 3, secondary: 3 },
  });

  const rows: BossPacingRow[] = PVE_STAGES.map((stage) => {
    const seed = findZone0SecretDoorSeed(stage.id);
    const session = createGameSession();
    const mem = createPveBotMemory();
    session.start({
      mode: 'pve',
      playerBlueprint: bp,
      pveStageId: stage.id,
      pveDifficulty: 'normal',
      enableChipDraft: false,
      seed,
    });
    session.triggerSecretDoor();

    let snap = session.getSnapshot();
    const phasesSeen: number[] = [];
    const maxTicks = 9600; // 160s cap

    for (let tick = 0; tick < maxTicks && !session.isFinished(); tick++) {
      if (snap.boss && snap.boss.alive) {
        if (phasesSeen.length === 0 || phasesSeen[phasesSeen.length - 1] !== snap.boss.phase) {
          phasesSeen.push(snap.boss.phase);
        }
      }
      const input = computePveBotInput(snap, tick, mem);
      snap = session.step(FIXED_DT_MS, input);
      if ((tick & 31) === 31) session.drainEvents();
    }
    session.drainEvents();

    const victory = snap.phase === 'victory';
    const durationSec = round1(snap.stats.durationSec);
    const expectedPhases = stage.boss.phases.map((p) => p.phase);
    const sequentialPhasesOk =
      phasesSeen.length === expectedPhases.length &&
      phasesSeen.every((p, idx) => p === expectedPhases[idx]);
    const antiSkipVerified = verifyBossAntiSkip(stage.id);

    let status: GateStatus = 'PASS';
    let note = '节奏与阶段门禁正常';
    if (!victory || !sequentialPhasesOk || !antiSkipVerified) {
      status = 'FAIL';
      note = !victory
        ? 'Lv.3 基准构筑未能击败 Boss'
        : '阶段触发不完整或跳过';
    } else if (durationSec < 22) {
      status = durationSec < 16 ? 'FAIL' : 'WARN';
      note = `全槽 Lv.3 压制早期/低血 Boss（${durationSec}s < 22s 推荐区间）`;
    } else if (durationSec > 65) {
      status = durationSec > 80 ? 'FAIL' : 'WARN';
      note = `单 Boss 耗时偏长（${durationSec}s > 65s 推荐区间）`;
    }

    return {
      stageId: stage.id,
      bossId: stage.boss.id,
      bossName: stage.boss.name,
      victory,
      durationSec,
      phasesSeen,
      expectedPhases,
      sequentialPhasesOk,
      antiSkipVerified,
      status,
      note,
    };
  });

  const allSeqOk = rows.every((r) => r.sequentialPhasesOk && r.antiSkipVerified && r.victory);
  const durations = rows.map((r) => r.durationSec);
  const minDur = Math.min(...durations);
  const maxDur = Math.max(...durations);

  gates.push(
    {
      id: 'L4_boss_phases',
      layer: 4,
      label: '5 Boss 100% 顺序触发阶段',
      status: allSeqOk ? 'PASS' : 'FAIL',
      value: `${rows.filter((r) => r.sequentialPhasesOk && r.antiSkipVerified).length}/5`,
      target: '5/5 顺序触发',
    },
    {
      id: 'L4_boss_pacing',
      layer: 4,
      label: '5 Boss 单场时长 (Lv.3)',
      status: worstStatus(rows.map((r) => r.status)),
      value: `${minDur.toFixed(1)}s–${maxDur.toFixed(1)}s`,
      target: '22–65s',
    },
  );

  return rows;
}

function runEndlessWave10(seed: number): EndlessEconomyRun {
  const bp = makeBlueprint({
    id: 'endless_eval_lv3',
    hullId: 'hull_bastion',
    chassisId: 'chassis_quad_leg',
    primaryId: 'primary_howitzer',
    secondaryId: 'secondary_chainsaw',
    pilotId: 'pilot_knox',
    upgrades: { hull: 3, chassis: 3, primary: 3, secondary: 3 },
  });
  const session = createGameSession();
  const mem = createPveBotMemory();
  let snap = session.start({
    mode: 'endless',
    playerBlueprint: bp,
    pveStageId: 'ruins',
    seed,
  });

  let highestWave = 1;
  let wave10Scrap = 0;
  let wave10Sec = 0;

  for (let tick = 0; tick < 28000 && !session.isFinished(); tick++) {
    const wNum = snap.waveNumber ?? 1;
    if (wNum > highestWave) {
      if (highestWave === 10) {
        wave10Scrap = snap.stats.scrapEarned;
        wave10Sec = snap.stats.durationSec;
      }
      highestWave = wNum;
      if (wNum >= 11) break;
    }
    if (snap.phase === 'chip_draft' && snap.chipDraft) {
      const pref =
        snap.chipDraft.choices.find(
          (c) =>
            c.id === 'chip_field_repair' ||
            c.id === 'chip_vamp_core' ||
            c.id === 'chip_ap_rounds' ||
            c.id === 'chip_reactive_plate',
        ) ?? snap.chipDraft.choices[0]!;
      session.selectChip?.(pref.id);
      snap = session.getSnapshot();
      continue;
    }
    const input = computePveBotInput(snap, tick, mem);
    snap = session.step(FIXED_DT_MS, input);
    if ((tick & 31) === 31) session.drainEvents();
  }
  session.drainEvents();

  if (wave10Scrap === 0 && highestWave >= 10) {
    wave10Scrap = snap.stats.scrapEarned;
    wave10Sec = snap.stats.durationSec;
  }

  return {
    seed,
    waveReached: highestWave,
    wave10Scrap,
    wave10Sec: round1(wave10Sec),
  };
}

function evaluateLayer4(mode: 'quick' | 'full', gates: GateCheck[]): Layer4Report {
  const chips = evaluateChipFairness(gates);
  const bosses = evaluateBossPacing(gates);

  const endlessSeeds = mode === 'quick' ? [11] : [11, 29];
  const endlessRuns = endlessSeeds.map((s) => runEndlessWave10(s));
  const avgWave10Scrap = Math.round(mean(endlessRuns.map((r) => r.wave10Scrap)));
  const minWave10Scrap = Math.min(...endlessRuns.map((r) => r.wave10Scrap));
  const maxWave10Scrap = Math.max(...endlessRuns.map((r) => r.wave10Scrap));
  const allClearedW10 = endlessRuns.every((r) => r.waveReached >= 11);

  let endlessStatus: GateStatus = 'PASS';
  if (!allClearedW10 || minWave10Scrap < 250 || maxWave10Scrap > 1050) {
    endlessStatus = 'FAIL';
  } else if (minWave10Scrap < 300 || maxWave10Scrap > 950) {
    endlessStatus = 'WARN';
  }

  gates.push({
    id: 'L4_endless_w10_scrap',
    layer: 4,
    label: '无尽模式 Wave 10 累计废料',
    status: endlessStatus,
    value: `${avgWave10Scrap}⚙ (${minWave10Scrap}–${maxWave10Scrap}⚙)`,
    target: '300–950⚙',
  });

  // Layer 4 Scoring (15 pts max): Chips 6 pts (1.5 each), Bosses 6 pts (3 phases + 3 pacing), Endless 3 pts.
  const chipScore = chips.reduce(
    (sum, c) => sum + linearDecayScore(c.ratio, 1.25, 1.6, 1.9, 3.5, 1.5),
    0,
  );
  const phaseScore =
    (bosses.filter((b) => b.sequentialPhasesOk && b.antiSkipVerified && b.victory).length /
      bosses.length) *
    3;
  const pacingScore = bosses.reduce((sum, b) => {
    if (!b.victory) return sum;
    if (b.durationSec >= 22 && b.durationSec <= 65) return sum + 0.6;
    const err = b.durationSec < 22 ? 22 - b.durationSec : b.durationSec - 65;
    return sum + 0.6 * clamp(1 - err / 20, 0, 0.8);
  }, 0);
  const endlessScore = !allClearedW10
    ? 0
    : avgWave10Scrap >= 300 && avgWave10Scrap <= 950
      ? 3
      : avgWave10Scrap >= 250 && avgWave10Scrap <= 1050
        ? 2.1
        : 0.8;

  const score = round1(chipScore + phaseScore + pacingScore + endlessScore);

  return {
    chips,
    bosses,
    endless: {
      runs: endlessRuns,
      avgWave10Scrap,
      minWave10Scrap,
      maxWave10Scrap,
      status: endlessStatus,
    },
    score,
    maxScore: 15,
    status: worstStatus([
      ...chips.map((c) => c.status),
      ...bosses.map((b) => b.status),
      endlessStatus,
    ]),
  };
}

// =============================================================================
// Top Imbalances Extractor & Markdown Renderer
// =============================================================================

function collectTopImbalances(
  layer1: Layer1Report,
  layer2: Layer2Report,
  layer3: Layer3Report,
  layer4: Layer4Report,
): ImbalanceHighlight[] {
  const items: Array<ImbalanceHighlight & { weight: number }> = [];

  if (layer1.honesty.shotgunLv0Firepower < 30) {
    items.push({
      severity: 'FAIL',
      layer: 1,
      area: '车库面板诚实度',
      summary: `primary_shotgun Lv.0 firepower=${layer1.honesty.shotgunLv0Firepower} (<30), Spearman Lv.0=${layer1.honesty.spearmanLv0.toFixed(3)}`,
      weight: 95,
    });
  } else if (layer1.honesty.spearmanLv0 < 0.75 || layer1.honesty.spearmanLv6 < 0.75) {
    items.push({
      severity: 'FAIL',
      layer: 1,
      area: '车库面板诚实度',
      summary: `Spearman Lv.0=${layer1.honesty.spearmanLv0.toFixed(3)}, Lv.6=${layer1.honesty.spearmanLv6.toFixed(3)} (<0.75)`,
      weight: 88,
    });
  }

  for (const b of layer2.brackets) {
    if (b.status === 'PASS') continue;
    const top = b.contestants[0]!;
    const bot = b.contestants[b.contestants.length - 1]!;
    const maxDev = Math.max(Math.abs(top.winRatePct - 50), Math.abs(bot.winRatePct - 50));
    items.push({
      severity: b.status,
      layer: 2,
      area: `PVP ${b.title}`,
      summary: `WR ${b.minWrPct.toFixed(1)}%–${b.maxWrPct.toFixed(1)}% (Elo Δ${b.eloSpread}) — 过强 ${top.id}(${top.winRatePct.toFixed(1)}%) / 过弱 ${bot.id}(${bot.winRatePct.toFixed(1)}%)`,
      weight: (b.status === 'FAIL' ? 80 : 40) + maxDev,
    });
  }

  const pvePri = layer3.slots.find((s) => s.slot === 'primary')!;
  if (pvePri.clearSecRatio > 1.6) {
    const sorted = [...pvePri.rows].sort((a, b) => a.clearSec - b.clearSec);
    items.push({
      severity: pvePri.clearSecRatio > 1.85 ? 'FAIL' : 'WARN',
      layer: 3,
      area: 'PVE 7 主武效率',
      summary: `ClearSec ${pvePri.clearSecRatio.toFixed(2)}x (>1.60x) — 最快 ${sorted[0]!.id}(${sorted[0]!.clearSec}s) / 最慢 ${sorted[sorted.length - 1]!.id}(${sorted[sorted.length - 1]!.clearSec}s)`,
      weight: 60 + pvePri.clearSecRatio * 15,
    });
  }
  if ((pvePri.maxComboRatio ?? 1) > 2.2) {
    const sorted = [...pvePri.rows].sort((a, b) => b.maxCombo - a.maxCombo);
    items.push({
      severity: (pvePri.maxComboRatio ?? 1) > 2.6 ? 'FAIL' : 'WARN',
      layer: 3,
      area: 'PVE 多弹丸连击',
      summary: `MaxCombo ${(pvePri.maxComboRatio ?? 1).toFixed(2)}x (>2.20x) — 最高 ${sorted[0]!.id}(${sorted[0]!.maxCombo}) / 最低 ${sorted[sorted.length - 1]!.id}(${sorted[sorted.length - 1]!.maxCombo})`,
      weight: 65 + (pvePri.maxComboRatio ?? 1) * 10,
    });
  }
  if ((pvePri.overdrivesRatio ?? 1) > 1.8) {
    const sorted = [...pvePri.rows].sort((a, b) => b.overdrivesUsed - a.overdrivesUsed);
    items.push({
      severity: (pvePri.overdrivesRatio ?? 1) > 2.15 ? 'FAIL' : 'WARN',
      layer: 3,
      area: 'PVE 过载充能',
      summary: `OverdrivesUsed ${(pvePri.overdrivesRatio ?? 1).toFixed(2)}x (>1.80x) — 最高 ${sorted[0]!.id}(${sorted[0]!.overdrivesUsed}) / 最低 ${sorted[sorted.length - 1]!.id}(${sorted[sorted.length - 1]!.overdrivesUsed})`,
      weight: 65 + (pvePri.overdrivesRatio ?? 1) * 12,
    });
  }
  const pveSec = layer3.slots.find((s) => s.slot === 'secondary')!;
  if (pveSec.clearSecRatio > 1.65) {
    const sorted = [...pveSec.rows].sort((a, b) => a.clearSec - b.clearSec);
    items.push({
      severity: pveSec.clearSecRatio > 1.9 ? 'FAIL' : 'WARN',
      layer: 3,
      area: 'PVE 7 副装效率',
      summary: `ClearSec ${pveSec.clearSecRatio.toFixed(2)}x (>1.65x) — 最快 ${sorted[0]!.id}(${sorted[0]!.clearSec}s) / 最慢 ${sorted[sorted.length - 1]!.id}(${sorted[sorted.length - 1]!.clearSec}s)`,
      weight: 55 + pveSec.clearSecRatio * 15,
    });
  }
  const pvePilot = layer3.slots.find((s) => s.slot === 'pilot')!;
  if (pvePilot.clearSecRatio > 1.35 || pvePilot.minEndHpPct < 35) {
    items.push({
      severity: pvePilot.status === 'FAIL' ? 'FAIL' : 'WARN',
      layer: 3,
      area: 'PVE 5 驾驶员',
      summary: `ClearSec ${pvePilot.clearSecRatio.toFixed(2)}x / minEndHP ${pvePilot.minEndHpPct.toFixed(1)}%`,
      weight: 60 + pvePilot.clearSecRatio * 15,
    });
  }

  for (const c of layer4.chips) {
    if (c.status === 'PASS') continue;
    items.push({
      severity: c.status,
      layer: 4,
      area: `芯片 ${c.chipId}`,
      summary: `单发(${c.singleAvg}) vs 多弹丸(${c.multiAvg}) 增益比 ${c.ratio.toFixed(2)}x (>1.60x)`,
      weight: (c.status === 'FAIL' ? 75 : 35) + c.ratio * 8,
    });
  }

  for (const b of layer4.bosses) {
    if (b.status === 'PASS') continue;
    items.push({
      severity: b.status,
      layer: 4,
      area: `Boss ${b.bossName}`,
      summary: `${b.durationSec}s (phases=${b.phasesSeen.join('->')}) — ${b.note}`,
      weight: b.status === 'FAIL' ? 70 : 30,
    });
  }

  if (layer4.endless.status !== 'PASS') {
    items.push({
      severity: layer4.endless.status,
      layer: 4,
      area: '无尽经济',
      summary: `Wave 10 累计废料 ${layer4.endless.avgWave10Scrap}⚙ (目标 300–950⚙)`,
      weight: layer4.endless.status === 'FAIL' ? 70 : 30,
    });
  }

  items.sort((a, b) => b.weight - a.weight);
  return items.slice(0, 10).map(({ weight: _w, ...rest }) => rest);
}

function statusBadge(status: GateStatus): string {
  return status === 'PASS' ? 'PASS' : status === 'WARN' ? 'WARN' : 'FAIL';
}

function formatMarkdownReport(report: BalanceEvalReport): string {
  const lines: string[] = [];
  lines.push(`# Battle Machine 1.2 装备数值平衡评测计分板 (${report.mode.toUpperCase()})`);
  lines.push('');
  lines.push(
    `- **综合平衡分**: **${report.compositeScore.toFixed(1)} / 100** (${statusBadge(report.overallStatus)} | 目标 >= 88.0 且 0 FAIL)`,
  );
  lines.push(
    `- **门禁汇总**: PASS ${report.gateCounts.pass} / WARN ${report.gateCounts.warn} / FAIL ${report.gateCounts.fail}`,
  );
  lines.push(
    `- **各层得分**: L1=${report.layer1.score}/${report.layer1.maxScore} (${report.layer1.status}) · L2=${report.layer2.score}/${report.layer2.maxScore} (${report.layer2.status}) · L3=${report.layer3.score}/${report.layer3.maxScore} (${report.layer3.status}) · L4=${report.layer4.score}/${report.layer4.maxScore} (${report.layer4.status})`,
  );
  lines.push(
    `- **耗时**: ${report.runtime.elapsedSec.toFixed(2)}s (L1 ${report.runtime.layerSec.l1.toFixed(2)}s / L2 ${report.runtime.layerSec.l2.toFixed(2)}s / L3 ${report.runtime.layerSec.l3.toFixed(2)}s / L4 ${report.runtime.layerSec.l4.toFixed(2)}s) · **确定性摘要**: \`${report.deterministicDigest.slice(0, 16)}\``,
  );
  lines.push('');

  // Gate Summary Table
  lines.push('## 门禁总览 (Gates)');
  lines.push('| Layer | 评测项 | 实测值 | 门禁目标 | 状态 | 备注 |');
  lines.push('| :---: | :--- | :--- | :--- | :---: | :--- |');
  for (const g of report.gates) {
    lines.push(
      `| L${g.layer} | ${g.label} | ${g.value} | ${g.target} | **${g.status}** | ${g.detail ?? ''} |`,
    );
  }
  lines.push('');

  if (report.topImbalances.length > 0) {
    lines.push('## 失衡 Top 项 (Actionable Priorities)');
    for (let i = 0; i < report.topImbalances.length; i++) {
      const item = report.topImbalances[i]!;
      lines.push(`${i + 1}. **[${item.severity}][L${item.layer}] ${item.area}**: ${item.summary}`);
    }
    lines.push('');
  }

  // Layer 1 Details
  lines.push('## Layer 1 — 静态数值预算 (EPI) 与车库面板诚实度');
  lines.push(
    `- Spearman 秩相关: **Lv.0 rho=${report.layer1.honesty.spearmanLv0.toFixed(3)}** / **Lv.6 rho=${report.layer1.honesty.spearmanLv6.toFixed(3)}** (目标 >= 0.75) · **primary_shotgun Lv.0 firepower=${report.layer1.honesty.shotgunLv0Firepower}** (目标 >= 30)`,
  );
  lines.push('');
  lines.push('| 槽位 | Lv.0 EPI 区间 (max/min) | Lv.3 EPI 区间 (max/min) | Lv.6 EPI 区间 (max/min) |');
  lines.push('| :--- | :---: | :---: | :---: |');
  for (const c of report.layer1.epiSummary) {
    lines.push(
      `| ${c.category} | ${c.lv0Range[0]}–${c.lv0Range[1]} (${c.lv0Ratio}x) | ${c.lv3Range[0]}–${c.lv3Range[1]} (${c.lv3Ratio}x) | ${c.lv6Range[0]}–${c.lv6Range[1]} (${c.lv6Ratio}x) |`,
    );
  }
  lines.push('');
  lines.push('### 7 主武器静态 DPS & 车库火力 (Lv.0 / Lv.6)');
  lines.push('| 主武器 | Lv.0 Burst | Lv.0 PVP Sust | Lv.0 PVE Sust | Lv.0 综合DPS | Lv.0 车库火力 | Lv.0 EPI | Lv.6 综合DPS | Lv.6 车库火力 | Lv.6 EPI |');
  lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const p of PRIMARY_CATALOG) {
    const r0 = report.layer1.primary.find((r) => r.id === p.id && r.level === 0)!;
    const r6 = report.layer1.primary.find((r) => r.id === p.id && r.level === 6)!;
    lines.push(
      `| ${p.id} | ${r0.burstDps} | ${r0.pvpSustainedDps} | ${r0.pveSustainedDps} | ${r0.compositeDps} | ${r0.garageFirepower} | ${r0.epi} | ${r6.compositeDps} | ${r6.garageFirepower} | ${r6.epi} |`,
    );
  }
  lines.push('');

  // Layer 2 Details
  lines.push(
    `## Layer 2 — 60Hz 多场地 PVP 循环赛 + Bradley-Terry Elo (${report.layer2.arenas.join(', ')}, 共 ${report.layer2.totalMatches} 场)`,
  );
  for (const b of report.layer2.brackets) {
    lines.push(
      `### ${b.title} — [${b.status}] WR ${b.minWrPct.toFixed(1)}%–${b.maxWrPct.toFixed(1)}% | EloSpread ${b.eloSpread} | AvgSec ${b.avgSec}s`,
    );
    lines.push('| 参赛项 | 胜-负-平 | WR% | AvgHpDiff% | BT Elo | AvgSec |');
    lines.push('| :--- | :---: | ---: | ---: | ---: | ---: |');
    for (const c of b.contestants) {
      lines.push(
        `| ${c.id} (${c.name}) | ${c.wins}-${c.losses}-${c.draws} | ${c.winRatePct.toFixed(1)}% | ${c.avgHpDiffPct >= 0 ? '+' : ''}${c.avgHpDiffPct.toFixed(1)}% | ${c.elo} | ${c.avgSec}s |`,
      );
    }
    lines.push('');
  }

  // Layer 3 Details
  lines.push(
    `## Layer 3 — PVE 跨槽位通关效率与多弹丸公平性 (${report.layer3.stages.join(', ')}, 去重实跑 ${report.layer3.uniqueRuns} 场)`,
  );
  for (const sl of report.layer3.slots) {
    const extra =
      sl.slot === 'primary'
        ? ` | MaxCombo ${sl.maxComboRatio}x | OD ${sl.overdrivesRatio}x`
        : '';
    lines.push(
      `### ${sl.title} — [${sl.status}] ClearSec ${sl.clearSecRatio}x | minEndHP ${sl.minEndHpPct}%${extra}`,
    );
    lines.push('| 部件/驾驶员 | 通关率 | ClearSec | EndHp% | DmgTaken | MaxCombo | Overdrives |');
    lines.push('| :--- | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const r of sl.rows) {
      lines.push(
        `| ${r.id} (${r.name}) | ${r.clearRatePct}% | ${r.clearSec}s | ${r.endHpPct}% | ${r.dmgTaken} | ${r.maxCombo} | ${r.overdrivesUsed} |`,
      );
    }
    lines.push('');
  }

  // Layer 4 Details
  lines.push('## Layer 4 — 芯片公平性、Boss 节奏与无尽经济');
  lines.push('### 4A. 芯片单发 vs 多弹丸公平性 (目标 <= 1.60x)');
  lines.push('| 芯片 | 指标 | 单发均值 (rail/how) | 多弹丸均值 (shot/mg) | 增益比 | 状态 | 明细 |');
  lines.push('| :--- | :--- | ---: | ---: | ---: | :---: | :--- |');
  for (const c of report.layer4.chips) {
    const detail = c.samples
      .map((s) => `${s.weaponId.replace('primary_', '')}:${s.gainPct}`)
      .join(', ');
    lines.push(
      `| ${c.chipId} | ${c.metric} | ${c.singleAvg} | ${c.multiAvg} | ${c.ratio.toFixed(2)}x | **${c.status}** | ${detail} |`,
    );
  }
  lines.push('');

  lines.push('### 4B. 5 Boss 顺序阶段门禁与单场时长 (Lv.3, 推荐 22–65s)');
  lines.push('| 关卡 | Boss | 击破 | 时长 | 阶段序列 | 防跳段 | 状态 | 说明 |');
  lines.push('| :--- | :--- | :---: | ---: | :---: | :---: | :---: | :--- |');
  for (const b of report.layer4.bosses) {
    lines.push(
      `| ${b.stageId} | ${b.bossName} | ${b.victory ? 'Y' : 'N'} | ${b.durationSec}s | ${b.phasesSeen.join('→')} | ${b.antiSkipVerified ? 'OK' : 'FAIL'} | **${b.status}** | ${b.note} |`,
    );
  }
  lines.push('');

  lines.push('### 4C. 无尽模式 Wave 10 累计废料 (目标 300–950⚙)');
  lines.push(
    `- **实测**: 均值 **${report.layer4.endless.avgWave10Scrap}⚙** (${report.layer4.endless.minWave10Scrap}–${report.layer4.endless.maxWave10Scrap}⚙) · 状态 **${report.layer4.endless.status}** · 分种子: ${report.layer4.endless.runs.map((r) => `seed=${r.seed}→W${r.waveReached}/${r.wave10Scrap}⚙/${r.wave10Sec}s`).join(', ')}`,
  );
  lines.push('');

  return lines.join('\n');
}

// =============================================================================
// Main Entrypoint
// =============================================================================

function main(): void {
  const opts = parseArgs(process.argv.slice(2));
  const tStart = performance.now();
  const gates: GateCheck[] = [];

  const t1 = performance.now();
  const layer1 = evaluateLayer1(gates);
  const s1 = (performance.now() - t1) / 1000;

  const t2 = performance.now();
  const layer2 = evaluateLayer2(opts.mode, gates);
  const s2 = (performance.now() - t2) / 1000;

  const t3 = performance.now();
  const layer3 = evaluateLayer3(opts.mode, gates);
  const s3 = (performance.now() - t3) / 1000;

  const t4 = performance.now();
  const layer4 = evaluateLayer4(opts.mode, gates);
  const s4 = (performance.now() - t4) / 1000;

  const totalSec = (performance.now() - tStart) / 1000;

  const gateCounts = {
    pass: gates.filter((g) => g.status === 'PASS').length,
    warn: gates.filter((g) => g.status === 'WARN').length,
    fail: gates.filter((g) => g.status === 'FAIL').length,
  };
  const compositeScore = round1(layer1.score + layer2.score + layer3.score + layer4.score);
  const overallStatus = worstStatus(gates.map((g) => g.status));
  const topImbalances = collectTopImbalances(layer1, layer2, layer3, layer4);

  const deterministicPayload = {
    version: '1.2.0',
    mode: opts.mode,
    compositeScore,
    overallStatus,
    gateCounts,
    gates,
    topImbalances,
    layer1,
    layer2,
    layer3,
    layer4,
  };
  const deterministicDigest = createHash('sha256')
    .update(JSON.stringify(deterministicPayload))
    .digest('hex');

  const report: BalanceEvalReport = {
    ...deterministicPayload,
    deterministicDigest,
    runtime: {
      elapsedSec: round2(totalSec),
      layerSec: {
        l1: round2(s1),
        l2: round2(s2),
        l3: round2(s3),
        l4: round2(s4),
      },
    },
  };

  if (opts.jsonPath) {
    const resolved = path.resolve(opts.jsonPath);
    mkdirSync(path.dirname(resolved), { recursive: true });
    writeFileSync(resolved, JSON.stringify(report, null, 2) + '\n', 'utf8');
  }

  console.log(formatMarkdownReport(report));
}

main();
