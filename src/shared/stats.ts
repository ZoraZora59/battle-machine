import {
  getChassisById,
  getHullById,
  getPilotById,
  getPrimaryById,
  getSecondaryById,
} from './partsCatalog';
import {
  UPGRADABLE_SLOTS,
  getBlueprintPartIdForSlot,
  getUpgradeTrack,
  sanitizeUpgradeLevels,
  sumUpgradePoints,
} from './upgrades';
import type {
  CombatStats,
  NormalizedStats,
  PartStatModifiers,
  StatBarKey,
  VehicleBlueprint,
  VehicleUpgradeLevels,
} from './types';

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

type ModKey = keyof PartStatModifiers;

/**
 * Pure deterministic derivation of combat statistics from a vehicle blueprint.
 * All part weights and modifiers flow directly from partsCatalog; optional
 * upgrade levels (Lv.0..6 per combat slot) add deterministic growth without
 * altering base values when upgrades are absent or all zero.
 */
export function computeCombatStats(
  blueprint: VehicleBlueprint,
  upgradesOverride?: VehicleUpgradeLevels,
): CombatStats {
  const hull = getHullById(blueprint.hullId);
  const chassis = getChassisById(blueprint.chassisId);
  const primary = getPrimaryById(blueprint.primaryId);
  const secondary = getSecondaryById(blueprint.secondaryId);
  const pilot = getPilotById(blueprint.pilotId);

  const levels = sanitizeUpgradeLevels(upgradesOverride ?? blueprint.upgrades);
  const hasUpgrades = sumUpgradePoints(levels) > 0;

  const upg: Required<Record<ModKey, number>> = {
    hp: 0,
    armor: 0,
    weight: 0,
    moveSpeed: 0,
    jumpPower: 0,
    primaryDamage: 0,
    fireRate: 0,
    projectileSpeed: 0,
    recoil: 0,
    magSize: 0,
    ammoRegenMs: 0,
    meleeDamage: 0,
    meleeRange: 0,
    knockback: 0,
    flipForce: 0,
    sawDps: 0,
    blastRadius: 0,
    meleeCooldownMs: 0,
    spreadDeg: 0,
    contactSawDps: 0,
    burnDps: 0,
    burstCount: 0,
    airJumps: 0,
  };

  if (hasUpgrades) {
    for (const slot of UPGRADABLE_SLOTS) {
      const lv = levels[slot];
      if (lv <= 0) continue;
      const track = getUpgradeTrack(getBlueprintPartIdForSlot(blueprint, slot));
      for (const [k, v] of Object.entries(track.perLevel) as Array<[ModKey, number | undefined]>) {
        if (v !== undefined) upg[k] += v * lv;
      }
      if (track.atLevels) {
        for (let step = 1; step <= lv; step++) {
          const stepMods = track.atLevels[step];
          if (!stepMods) continue;
          for (const [k, v] of Object.entries(stepMods) as Array<[ModKey, number | undefined]>) {
            if (v !== undefined) upg[k] += v;
          }
        }
      }
    }
  }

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

  const hp = Math.round(clamp(sum('hp') + upg.hp, 150, hasUpgrades ? 740 : 520));
  const armor = Math.round(clamp(sum('armor') + upg.armor, 0, hasUpgrades ? 80 : 55));
  const moveSpeed = round1(
    clamp(sum('moveSpeed') - weightOffset * 1.15 + upg.moveSpeed, 165, hasUpgrades ? 450 : 390),
  );
  const jumpPower = round1(
    clamp(sum('jumpPower') - weightOffset * 0.85 + upg.jumpPower, 570, hasUpgrades ? 830 : 760),
  );

  const primaryDamage = round1(
    clamp(primary.profile.damage + upg.primaryDamage, 8, hasUpgrades ? 180 : 120),
  );
  const fireRate = round1(
    clamp(
      primary.profile.fireRate +
        (hull.statMods.fireRate ?? 0) +
        (chassis.statMods.fireRate ?? 0) +
        (pilot.statMods.fireRate ?? 0) +
        upg.fireRate,
      0.4,
      hasUpgrades ? 14 : 12,
    ),
  );
  const projectileSpeed = round1(
    clamp(primary.profile.projectileSpeed + upg.projectileSpeed, 300, hasUpgrades ? 1900 : 1600),
  );
  const recoil = round1(
    clamp(
      (primary.profile.recoil +
        (hull.statMods.recoil ?? 0) +
        (chassis.statMods.recoil ?? 0) +
        upg.recoil) *
        (1.05 - Math.min(0.45, weightOffset * 0.004)),
      2,
      48,
    ),
  );
  const magSize = Math.round(
    clamp(primary.profile.magSize + (hull.statMods.magSize ?? 0) + upg.magSize, 2, hasUpgrades ? 42 : 30),
  );
  const ammoRegenMs = Math.round(
    clamp(
      primary.profile.ammoRegenMs +
        (hull.statMods.ammoRegenMs ?? 0) +
        (chassis.statMods.ammoRegenMs ?? 0) +
        (pilot.statMods.ammoRegenMs ?? 0) +
        upg.ammoRegenMs,
      hasUpgrades ? 240 : 350,
      2600,
    ),
  );

  const meleeDamage = round1(
    clamp(
      secondary.profile.damage +
        (hull.statMods.meleeDamage ?? 0) +
        (chassis.statMods.meleeDamage ?? 0) +
        (pilot.statMods.meleeDamage ?? 0) +
        upg.meleeDamage,
      8,
      hasUpgrades ? 130 : 80,
    ),
  );
  const meleeRange = round1(clamp(secondary.profile.range + upg.meleeRange, 50, hasUpgrades ? 420 : 340));
  const knockback = round1(
    clamp(
      secondary.profile.knockback +
        (hull.statMods.knockback ?? 0) +
        (chassis.statMods.knockback ?? 0) +
        upg.knockback,
      30,
      hasUpgrades ? 680 : 520,
    ),
  );
  const flipForce = round1(clamp(secondary.profile.flipForce + upg.flipForce, 0, hasUpgrades ? 920 : 760));
  const sawDps = round1(clamp(secondary.profile.sawDps + upg.sawDps, 0, hasUpgrades ? 250 : 160));
  const contactSawDps = round1(
    clamp(chassis.profile.contactSawDps + upg.contactSawDps, 0, hasUpgrades ? 160 : 100),
  );
  const burnDps = round1(clamp(secondary.profile.burnDps + upg.burnDps, 0, hasUpgrades ? 140 : 100));
  const blastRadius = round1(
    clamp(primary.profile.blastRadius + upg.blastRadius, 0, hasUpgrades ? 175 : 130),
  );
  const meleeCooldownMs = Math.round(
    clamp(secondary.profile.cooldownMs + upg.meleeCooldownMs, hasUpgrades ? 150 : 200, 1800),
  );
  const burstCount = hasUpgrades
    ? Math.max(1, Math.round(primary.profile.burstCount + upg.burstCount))
    : primary.profile.burstCount;
  const spreadDeg = hasUpgrades
    ? round1(clamp(primary.profile.spreadDeg + upg.spreadDeg, 0.1, 15))
    : primary.profile.spreadDeg;
  const airJumps = hasUpgrades
    ? Math.round(clamp(chassis.profile.airJumps + upg.airJumps, 0, 3))
    : chassis.profile.airJumps;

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
    burstCount,
    spreadDeg,
    airJumps,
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
  const regenRate = 1000 / Math.max(240, stats.ammoRegenMs);
  const perShotDamage = stats.primaryDamage * stats.burstCount;
  const effectiveBurstDps = perShotDamage * stats.fireRate;
  const sustainedDps = perShotDamage * regenRate;
  const effectiveFirepower =
    effectiveBurstDps * 0.52 +
    sustainedDps * 0.48 +
    perShotDamage * 0.12 +
    stats.blastRadius * 0.16 +
    stats.magSize * 1.3;
  const effectiveFireRate =
    stats.fireRate * Math.max(1, stats.burstCount * 0.65) +
    regenRate * 4.5 +
    stats.magSize * 0.18;
  const meleeCycleRate = 1000 / Math.max(150, stats.meleeCooldownMs);
  const effectiveMeleePower =
    stats.meleeDamage * (0.9 + meleeCycleRate * 0.45) +
    stats.sawDps * 0.65 +
    stats.contactSawDps * 0.45 +
    stats.burnDps * 2.5 +
    stats.flipForce * 0.12 +
    stats.knockback * 0.12;

  return {
    armor: norm(effectiveToughness, 160, 620),
    mobility: norm(effectiveMobility, 285, 620),
    firepower: norm(effectiveFirepower, 15, 228),
    fireRate: norm(effectiveFireRate, 3.5, 25.0),
    melee: norm(effectiveMeleePower, 25, 310),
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
