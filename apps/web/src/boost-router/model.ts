import type { CraftTelemetry } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';

export type BoostCraftClass = 'flycycle' | 'shuttle' | 'skiff';

export type BoostProfileId = 'balanced' | 'pursuit' | 'eco-cruise' | 'thermal-dump' | 'custom';

export type PipChannel = 'thrust' | 'boost' | 'cooling';

export type BoostThermalRegime = 'NOMINAL' | 'HOT' | 'OVERHEAT_RISK';

export interface PipAllocation {
  readonly thrust: number;
  readonly boost: number;
  readonly cooling: number;
}

export interface BoostRouterInput {
  readonly craftClass: BoostCraftClass;
  readonly pips: PipAllocation;
  readonly craft?: CraftTelemetry | null;
}

export interface BoostRouterSample {
  readonly craftClass: BoostCraftClass;
  readonly craftLabel: string;
  readonly profileId: BoostProfileId;
  readonly pips: PipAllocation;
  readonly totalPips: number;
  readonly peakSpeedMps: number;
  readonly peakMach: number;
  readonly boostBurnS: number;
  readonly rechargeRatePctPerS: number;
  readonly thermalCeilingPct: number;
  readonly effectiveIspS: number;
  readonly regime: BoostThermalRegime;
}

export interface BoostRouterPrefs {
  readonly craftClass: BoostCraftClass;
  readonly pips: PipAllocation;
}

export const BOOST_ROUTER_STORAGE_KEY = 'arcward.boost-router.v1';
export const MAX_BOOST_ROUTER_PREFS_BYTES = 4096;
export const TOTAL_PIPS = 12;
export const MAX_CHANNEL_PIPS = 8;
const SOUND_SPEED_SL_MPS = 340.29;

export const BOOST_PROFILES: Record<Exclude<BoostProfileId, 'custom'>, PipAllocation> = {
  balanced: { thrust: 4, boost: 4, cooling: 4 },
  pursuit: { thrust: 5, boost: 6, cooling: 1 },
  'eco-cruise': { thrust: 7, boost: 2, cooling: 3 },
  'thermal-dump': { thrust: 2, boost: 2, cooling: 8 },
};

interface CraftBaseline {
  readonly label: string;
  readonly baseCruiseMps: number;
  readonly maxBoostMult: number;
  readonly baseBurnS: number;
  readonly baseRechargePctS: number;
  readonly baseIspS: number;
  readonly heatLoadFactor: number;
}

const CRAFT_BASELINES: Record<BoostCraftClass, CraftBaseline> = {
  flycycle: {
    label: 'Arcward Flycycle',
    baseCruiseMps: 90,
    maxBoostMult: 2.8,
    baseBurnS: 8.5,
    baseRechargePctS: 14,
    baseIspS: 520,
    heatLoadFactor: 1.0,
  },
  shuttle: {
    label: 'Personal Shuttle',
    baseCruiseMps: 420,
    maxBoostMult: 3.1,
    baseBurnS: 12,
    baseRechargePctS: 11,
    baseIspS: 2150,
    heatLoadFactor: 1.15,
  },
  skiff: {
    label: 'Orbital Skiff',
    baseCruiseMps: 980,
    maxBoostMult: 3.6,
    baseBurnS: 16,
    baseRechargePctS: 9.5,
    baseIspS: 7400,
    heatLoadFactor: 1.3,
  },
};

export function normZero(v: number): number {
  return !Number.isFinite(v) || v === 0 ? 0 : v;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

export function sanitizePips(raw?: Partial<PipAllocation> | null): PipAllocation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...BOOST_PROFILES.balanced };
  const rec = raw as Record<string, unknown>;
  const rawT = Object.hasOwn(rec, 'thrust') ? (rec.thrust as number | undefined) : undefined;
  const rawB = Object.hasOwn(rec, 'boost') ? (rec.boost as number | undefined) : undefined;
  const rawC = Object.hasOwn(rec, 'cooling') ? (rec.cooling as number | undefined) : undefined;
  const t = Math.trunc(clamp(finiteOr(rawT, 4), 0, MAX_CHANNEL_PIPS));
  const b = Math.trunc(clamp(finiteOr(rawB, 4), 0, MAX_CHANNEL_PIPS));
  const c = Math.trunc(clamp(finiteOr(rawC, 4), 0, MAX_CHANNEL_PIPS));
  let sum = t + b + c;
  let thrust = t;
  let boost = b;
  let cooling = c;

  // Deterministic rebalance to strictly hit TOTAL_PIPS = 12
  const order: PipChannel[] = ['cooling', 'boost', 'thrust'];
  let guard = 0;
  while (sum !== TOTAL_PIPS && guard < 36) {
    guard += 1;
    const ch = order[guard % 3] ?? 'cooling';
    const cur = ch === 'thrust' ? thrust : ch === 'boost' ? boost : cooling;
    if (sum < TOTAL_PIPS && cur < MAX_CHANNEL_PIPS) {
      if (ch === 'thrust') thrust += 1;
      else if (ch === 'boost') boost += 1;
      else cooling += 1;
      sum += 1;
    } else if (sum > TOTAL_PIPS && cur > 0) {
      if (ch === 'thrust') thrust -= 1;
      else if (ch === 'boost') boost -= 1;
      else cooling -= 1;
      sum -= 1;
    }
  }
  return {
    thrust: normZero(thrust),
    boost: normZero(boost),
    cooling: normZero(cooling),
  };
}

export function adjustPip(
  current: PipAllocation,
  channel: PipChannel,
  delta: 1 | -1,
): PipAllocation {
  const safe = sanitizePips(current);
  if (channel !== 'thrust' && channel !== 'boost' && channel !== 'cooling') return safe;
  const step = delta === 1 || delta === -1 ? delta : 0;
  if (step === 0) return safe;
  const val = safe[channel];
  const nextVal = clamp(val + step, 0, MAX_CHANNEL_PIPS);
  if (nextVal === val) return safe;

  const others: PipChannel[] =
    channel === 'thrust'
      ? ['cooling', 'boost']
      : channel === 'boost'
        ? ['cooling', 'thrust']
        : ['boost', 'thrust'];

  const mutable: Record<PipChannel, number> = { ...safe, [channel]: nextVal };
  let remaining = val - nextVal; // -1 if adding to channel, +1 if removing from channel

  for (const other of others) {
    if (remaining === 0) break;
    if (remaining < 0 && mutable[other] > 0) {
      mutable[other] -= 1;
      remaining += 1;
    } else if (remaining > 0 && mutable[other] < MAX_CHANNEL_PIPS) {
      mutable[other] += 1;
      remaining -= 1;
    }
  }

  return sanitizePips(mutable);
}

export function detectProfileId(pips: PipAllocation): BoostProfileId {
  const safe = sanitizePips(pips);
  for (const [id, p] of Object.entries(BOOST_PROFILES) as Array<
    [Exclude<BoostProfileId, 'custom'>, PipAllocation]
  >) {
    if (p.thrust === safe.thrust && p.boost === safe.boost && p.cooling === safe.cooling) {
      return id;
    }
  }
  return 'custom';
}

/**
 * Evaluates peak Mach, boost burn time, capacitor recharge rate, thermal ceiling
 * margin, and specific impulse for a 12-pip Flycycle / Shuttle / Skiff power allocation.
 */
export function evaluateBoostRouter(input: BoostRouterInput): BoostRouterSample {
  const safeInput = input && typeof input === 'object' && !Array.isArray(input) ? input : undefined;
  const craftClass: BoostCraftClass = isValidCraftClass(safeInput?.craftClass)
    ? safeInput.craftClass
    : 'flycycle';
  const spec = CRAFT_BASELINES[craftClass];
  const pips = sanitizePips(safeInput?.pips);
  const profileId = detectProfileId(pips);

  const thrustFrac = pips.thrust / MAX_CHANNEL_PIPS;
  const boostFrac = pips.boost / MAX_CHANNEL_PIPS;
  const coolFrac = pips.cooling / MAX_CHANNEL_PIPS;

  const cruiseSpeed = spec.baseCruiseMps * (0.55 + 0.9 * thrustFrac);
  const boostMult = 1 + (spec.maxBoostMult - 1) * (0.25 + 0.75 * boostFrac);
  const peakSpeedMps = normZero(cruiseSpeed * boostMult);

  const safeCraft =
    safeInput?.craft && typeof safeInput.craft === 'object' && !Array.isArray(safeInput.craft)
      ? safeInput.craft
      : null;
  const relAir = safeCraft ? clamp(finiteOr(safeCraft.airDensity, 1), 0.05, 2) : 1;
  const localSoundMps = SOUND_SPEED_SL_MPS * dsqrt(clamp(0.75 + 0.25 * relAir, 0.7, 1.2));
  const peakMach = normZero(peakSpeedMps / localSoundMps);

  const boostBurnS = normZero(spec.baseBurnS * (0.35 + 1.15 * boostFrac) * (0.75 + 0.4 * coolFrac));
  const rechargeRatePctPerS = normZero(
    spec.baseRechargePctS * (0.4 + 1.1 * coolFrac + 0.35 * boostFrac),
  );

  const heatGen = (0.35 + 0.75 * boostFrac + 0.3 * thrustFrac) * spec.heatLoadFactor;
  const heatSink = 0.25 + 1.15 * coolFrac;
  const thermalCeilingPct = normZero(clamp(((heatSink - heatGen * 0.45) / heatSink) * 100, 0, 100));

  const effectiveIspS = normZero(spec.baseIspS * (0.82 + 0.22 * thrustFrac + 0.14 * coolFrac));

  let regime: BoostThermalRegime = 'NOMINAL';
  if (thermalCeilingPct < 30 || pips.cooling === 0) {
    regime = 'OVERHEAT_RISK';
  } else if (thermalCeilingPct < 52) {
    regime = 'HOT';
  }

  return {
    craftClass,
    craftLabel: spec.label,
    profileId,
    pips,
    totalPips: pips.thrust + pips.boost + pips.cooling,
    peakSpeedMps,
    peakMach,
    boostBurnS,
    rechargeRatePctPerS,
    thermalCeilingPct,
    effectiveIspS,
    regime,
  };
}

export function isValidBoostCraftClass(v: unknown): v is BoostCraftClass {
  return v === 'flycycle' || v === 'shuttle' || v === 'skiff';
}

export function isValidBoostProfileId(v: unknown): v is Exclude<BoostProfileId, 'custom'> {
  return typeof v === 'string' && Object.hasOwn(BOOST_PROFILES, v);
}

function isValidCraftClass(v: unknown): v is BoostCraftClass {
  return isValidBoostCraftClass(v);
}

export function loadBoostRouterPrefs(storage?: Pick<Storage, 'getItem'> | null): BoostRouterPrefs {
  const defaults: BoostRouterPrefs = {
    craftClass: 'flycycle',
    pips: { ...BOOST_PROFILES.balanced },
  };
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(BOOST_ROUTER_STORAGE_KEY);
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_BOOST_ROUTER_PREFS_BYTES) {
      return defaults;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return defaults;
    const rec = parsed as Record<string, unknown>;
    const craftClass =
      Object.hasOwn(rec, 'craftClass') && isValidCraftClass(rec.craftClass)
        ? rec.craftClass
        : defaults.craftClass;
    const pipsRaw =
      Object.hasOwn(rec, 'pips') &&
      rec.pips &&
      typeof rec.pips === 'object' &&
      !Array.isArray(rec.pips)
        ? (rec.pips as Partial<PipAllocation>)
        : null;
    return { craftClass, pips: sanitizePips(pipsRaw) };
  } catch {
    return defaults;
  }
}

export function saveBoostRouterPrefs(
  prefs: BoostRouterPrefs,
  storage?: Pick<Storage, 'setItem'> | null,
): void {
  try {
    const safePrefs =
      prefs && typeof prefs === 'object' && !Array.isArray(prefs) ? prefs : undefined;
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(
      BOOST_ROUTER_STORAGE_KEY,
      JSON.stringify({
        craftClass: isValidCraftClass(safePrefs?.craftClass) ? safePrefs.craftClass : 'flycycle',
        pips: sanitizePips(safePrefs?.pips),
      }),
    );
  } catch {
    // Non-fatal in private browsing or quota-restricted environments.
  }
}
