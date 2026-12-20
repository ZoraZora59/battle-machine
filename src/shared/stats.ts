import {
  getChassisById,
  getHullById,
  getPilotById,
  getPrimaryById,
  getSecondaryById,
} from './partsCatalog';
import type {
  CombatStats,
  NormalizedStats,
  StatBarKey,
  VehicleBlueprint,
} from './types';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Pure deterministic derivation of combat statistics from a vehicle blueprint.
 * All part weights and modifiers flow directly from partsCatalog.
 */
export function computeCombatStats(blueprint: VehicleBlueprint): CombatStats {
  const hull = getHullById(blueprint.hullId);
  const chassis = getChassisById(blueprint.chassisId);
  const primary = getPrimaryById(blueprint.primaryId);
  const secondary = getSecondaryById(blueprint.secondaryId);
  const pilot = getPilotById(blueprint.pilotId);

  const mods = [hull.statMods, chassis.statMods, primary.statMods, secondary.statMods, pilot.statMods];
  const sum = (key: keyof (typeof hull)['statMods']): number =>
    mods.reduce((acc, item) => acc + (item[key] ?? 0), 0);

  const weight = clamp(
    hull.weight + chassis.weight + primary.weight + secondary.weight,
    35,
    120,
  );
  // Extra mass gently trims speed and jump while adding slight stability against recoil.
  const weightOffset = weight - 70;

  const hp = Math.round(clamp(sum('hp'), 150, 520));
  const armor = Math.round(clamp(sum('armor'), 0, 55));
  const moveSpeed = round1(clamp(sum('moveSpeed') - weightOffset * 1.15, 165, 390));
  const jumpPower = round1(clamp(sum('jumpPower') - weightOffset * 0.85, 570, 760));

  const primaryDamage = round1(clamp(primary.profile.damage, 8, 120));
  const fireRate = round1(clamp(primary.profile.fireRate, 0.4, 12));
  const projectileSpeed = round1(clamp(primary.profile.projectileSpeed, 300, 1600));
  const recoil = round1(
    clamp(
      (primary.profile.recoil + (hull.statMods.recoil ?? 0) + (chassis.statMods.recoil ?? 0)) *
        (1.05 - Math.min(0.45, weightOffset * 0.004)),
      2,
      48,
    ),
  );
  const magSize = Math.round(clamp(primary.profile.magSize + (hull.statMods.magSize ?? 0), 2, 30));
  const ammoRegenMs = Math.round(
    clamp(
      primary.profile.ammoRegenMs +
        (hull.statMods.ammoRegenMs ?? 0) +
        (chassis.statMods.ammoRegenMs ?? 0) +
        (pilot.statMods.ammoRegenMs ?? 0),
      350,
      2600,
    ),
  );

  const meleeDamage = round1(
    clamp(
      secondary.profile.damage + (hull.statMods.meleeDamage ?? 0) + (chassis.statMods.meleeDamage ?? 0) + (pilot.statMods.meleeDamage ?? 0),
      8,
      80,
    ),
  );
  const meleeRange = round1(clamp(secondary.profile.range, 50, 340));
  const knockback = round1(
    clamp(secondary.profile.knockback + (hull.statMods.knockback ?? 0) + (chassis.statMods.knockback ?? 0), 30, 520),
  );
  const flipForce = round1(clamp(secondary.profile.flipForce, 0, 760));
  const sawDps = round1(clamp(secondary.profile.sawDps, 0, 160));
  const contactSawDps = round1(clamp(chassis.profile.contactSawDps, 0, 100));
  const burnDps = round1(clamp(secondary.profile.burnDps, 0, 100));
  const blastRadius = round1(clamp(primary.profile.blastRadius, 0, 130));
  const meleeCooldownMs = Math.round(clamp(secondary.profile.cooldownMs, 200, 1800));

  return {
    hp,
    armor,
    weight,
    moveSpeed,
    jumpPower,
    primaryDamage,
    fireRate,
    projectileSpeed,
    recoil,
    magSize,
    ammoRegenMs,
    meleeDamage,
    meleeRange,
    knockback,
    flipForce,
    sawDps,
    contactSawDps,
    burnDps,
    blastRadius,
    meleeCooldownMs,
    burstCount: primary.profile.burstCount,
    spreadDeg: primary.profile.spreadDeg,
    airJumps: chassis.profile.airJumps,
  };
}

function norm(value: number, min: number, max: number): number {
  if (max <= min) return 0;
  return Math.round(clamp(((value - min) / (max - min)) * 100, 0, 100));
}

/**
 * Normalizes CombatStats into 0..100 percentages for garage comparison bars.
 */
export function normalizeCombatStats(stats: CombatStats): NormalizedStats {
  const effectiveToughness = stats.hp * 0.72 + stats.armor * 4.8;
  const effectiveMobility = stats.moveSpeed * 0.8 + stats.jumpPower * 0.25 + stats.airJumps * 45;
  const regenRate = 1000 / Math.max(350, stats.ammoRegenMs);
  const effectiveBurstDps = stats.primaryDamage * stats.burstCount * stats.fireRate;
  const sustainedDps = stats.primaryDamage * stats.burstCount * regenRate;
  const effectiveFirepower =
    effectiveBurstDps * 0.35 +
    sustainedDps * 0.65 +
    stats.primaryDamage * 1.15 +
    stats.blastRadius * 0.55 +
    stats.magSize * 1.8;
  const effectiveFireRate =
    stats.fireRate * Math.max(1, stats.burstCount * 0.65) +
    regenRate * 4.5 +
    stats.magSize * 0.18;
  const meleeCycleRate = 1000 / Math.max(200, stats.meleeCooldownMs);
  const effectiveMeleePower =
    stats.meleeDamage * (0.9 + meleeCycleRate * 0.45) +
    stats.sawDps * 0.65 +
    stats.contactSawDps * 0.45 +
    stats.burnDps * 2.5 +
    stats.flipForce * 0.12 +
    stats.knockback * 0.12;

  return {
    armor: norm(effectiveToughness, 160, 460),
    mobility: norm(effectiveMobility, 285, 540),
    firepower: norm(effectiveFirepower, 60, 215),
    fireRate: norm(effectiveFireRate, 3.5, 19.0),
    melee: norm(effectiveMeleePower, 25, 210),
    weight: norm(stats.weight, 45, 105),
  };
}

export function compareCombatStats(
  current: CombatStats,
  candidate: CombatStats,
): Record<StatBarKey, number> {
  const a = normalizeCombatStats(current);
  const b = normalizeCombatStats(candidate);
  return {
    armor: b.armor - a.armor,
    mobility: b.mobility - a.mobility,
    firepower: b.firepower - a.firepower,
    fireRate: b.fireRate - a.fireRate,
    melee: b.melee - a.melee,
    weight: b.weight - a.weight,
  };
}

export interface StatMeta {
  key: StatBarKey;
  label: string;
  higherIsBetter: boolean;
}

export const STAT_BAR_META: readonly StatMeta[] = [
  { key: 'armor', label: '装甲', higherIsBetter: true },
  { key: 'mobility', label: '机动', higherIsBetter: true },
  { key: 'firepower', label: '火力', higherIsBetter: true },
  { key: 'fireRate', label: '射速', higherIsBetter: true },
  { key: 'melee', label: '近战', higherIsBetter: true },
  { key: 'weight', label: '重量', higherIsBetter: false },
] as const;

export function estimatePrimaryDps(stats: CombatStats): number {
  return round1(stats.primaryDamage * stats.burstCount * stats.fireRate);
}

export function getDamageMitigationFactor(armor: number): number {
  // Smooth diminishing-returns curve: 0 armor => 1.0x dmg, 50 armor => ~0.60x dmg.
  return clamp(100 / (100 + Math.max(0, armor) * 1.33), 0.45, 1);
}
