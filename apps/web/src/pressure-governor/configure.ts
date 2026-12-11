// Lightweight pre-boot configuration for `?flags=pressure-governor` (#4903).
// Kept separate from `boot.ts` so `src/flags/web-pressure-governor.ts` pulls zero heavy modules
// onto cold boot while capturing pre-boot overrides cleanly.
import type { AppOptions } from '../app.ts';
import { loadOfferMemory } from '../perf-offer/memory.ts';
import { parseQualityParam, parseQualityPresetParam } from '../quality.ts';

export interface PressureGovernorConfig {
  /** True when `?scale=fixed` or `?bench=` is present (benchmarks keep fixed quality). */
  readonly disabled: boolean;
  /** True when the player explicitly picked quality (`?q=`, `?quality=`, opts, or offer card). */
  readonly manual: boolean;
  readonly search: string;
}

export interface PressureConfigureEnv {
  readonly search?: string;
  readonly storage?: Pick<Storage, 'getItem'> | null;
  readonly nowMs?: () => number;
}

function readSearch(opts: Partial<AppOptions>, env?: PressureConfigureEnv): string {
  if (typeof env?.search === 'string') return env.search;
  try {
    return (opts.location ?? globalThis.location)?.search ?? '';
  } catch {
    return '';
  }
}

function readStorage(env?: PressureConfigureEnv): Pick<Storage, 'getItem'> | null {
  if (env && 'storage' in env) return env.storage ?? null;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function hasExplicitUrlQuality(search: string): boolean {
  if (!search) return false;
  if (parseQualityPresetParam(search) !== undefined || parseQualityParam(search) !== undefined) {
    return true;
  }
  try {
    const legacyParam = new URLSearchParams(search).get('quality')?.trim().toLowerCase();
    return legacyParam === 'low' || legacyParam === 'high';
  } catch {
    return false;
  }
}

/** Captures whether the session starts in automatic mode eligible for pressure regulation. */
export function configurePressureGovernor(
  opts: Partial<AppOptions>,
  env?: PressureConfigureEnv,
): PressureGovernorConfig {
  const safeOpts: Partial<AppOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const search = readSearch(safeOpts, env);
  let disabled = false;
  try {
    const params = new URLSearchParams(search);
    disabled = params.get('scale') === 'fixed' || params.has('bench');
  } catch {
    disabled = false;
  }

  const now = typeof env?.nowMs === 'function' ? env.nowMs() : Date.now();
  const offerMemory = loadOfferMemory(readStorage(env), now);
  const manual =
    hasExplicitUrlQuality(search) ||
    safeOpts.quality !== undefined ||
    safeOpts.preset !== undefined ||
    offerMemory !== undefined;

  return { disabled, manual, search };
}
