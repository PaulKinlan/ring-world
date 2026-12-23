// Opt-in runtime controller for `?flags=four-tier-quality` (Refs #4603):
// Watches `render.tier-heavy` signals on `app.hub` and steps down `ultra -> high -> medium -> low`
// with cooldown, plus optional async WebGPU adapter info refinement when no explicit `?q=` or
// saved preset was selected. Never runs on `?scale=fixed` or `?bench=`.
import type { ObsRecord } from '@arcward/core';
import { obs, type Sink } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  detectDefaultQualityPreset,
  loadSavedQualityPreset,
  parseQualityPresetParam,
  type QualityPreset,
  type QualityPresetStorageLike,
  readBrowserSmartQualityEnv,
  rememberAutomaticQuality,
  type WebGpuAdapterProbeInfo,
} from '../quality.ts';
import {
  parseTierHeavyRecord,
  probeWebGpuAdapterInfo,
  shouldStepDownPresetOnTierHeavy,
} from './runtime.ts';

export const AUTO_DOWNSHIFT_COOLDOWN_MS = 3_000;
export const AUTO_DOWNSHIFT_EVENT = 'quality.auto-downshift';

export interface FourTierQualityHandle {
  stop(): void;
}

export interface AttachFourTierQualityOptions {
  readonly search?: string;
  readonly nowMs?: () => number;
  readonly probeAdapter?: () => Promise<WebGpuAdapterProbeInfo | null>;
  readonly cooldownMs?: number;
  readonly storage?: QualityPresetStorageLike | null;
}

function isFixedOrBenchSearch(search: string): boolean {
  if (typeof search !== 'string' || search.length === 0) return false;
  try {
    const params = new URLSearchParams(search);
    return params.get('scale') === 'fixed' || params.has('bench');
  } catch {
    return false;
  }
}

export function attachFourTierQuality(
  app: Pick<
    App,
    'hub' | 'quality' | 'qualityPreset' | 'setQualityPreset' | 'onQualityChange' | 'learnedQuality'
  >,
  opts: AttachFourTierQualityOptions = {},
): FourTierQualityHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  let search = '';
  try {
    search =
      typeof safeOpts.search === 'string' ? safeOpts.search : (globalThis.location?.search ?? '');
  } catch {
    search = '';
  }

  let stopped = false;
  if (isFixedOrBenchSearch(search)) {
    return {
      stop() {
        stopped = true;
      },
    };
  }

  const nowMs =
    typeof safeOpts.nowMs === 'function'
      ? safeOpts.nowMs
      : () => (typeof performance !== 'undefined' ? performance.now() : 0);
  const cooldownMs =
    typeof safeOpts.cooldownMs === 'number' &&
    Number.isFinite(safeOpts.cooldownMs) &&
    safeOpts.cooldownMs >= 0
      ? safeOpts.cooldownMs
      : AUTO_DOWNSHIFT_COOLDOWN_MS;

  let lastDownshiftMs = Number.NEGATIVE_INFINITY;
  let userChanged = false;
  let downshifting = false;

  // Explicit `?q=` or a tier manually picked in Options (persisted in storage or changed live)
  // always wins over both async GPU-default refinement and automatic downshift (#4603).
  const hasExplicitUrl = parseQualityPresetParam(search) !== undefined;
  const hasSaved = loadSavedQualityPreset(safeOpts.storage) !== undefined;

  let observedPreset = app.qualityPreset;
  const offQuality =
    typeof app.onQualityChange === 'function'
      ? app.onQualityChange(() => {
          if (observedPreset === app.qualityPreset) return;
          observedPreset = app.qualityPreset;
          if (!downshifting && !stopped) {
            userChanged = true;
          }
        })
      : () => {};

  const sink: Sink = {
    name: 'four-tier-quality-downshift',
    write(records: readonly ObsRecord[]) {
      if (stopped || hasExplicitUrl || hasSaved || userChanged || !Array.isArray(records)) return;
      for (const rec of records) {
        if (stopped || userChanged) return;
        const heavy = parseTierHeavyRecord(rec);
        if (!heavy) continue;
        const currentPreset: QualityPreset =
          app.qualityPreset ?? (app.quality === 'low' ? 'low' : 'high');
        const next = shouldStepDownPresetOnTierHeavy(currentPreset, heavy);
        if (!next) continue;
        const now = nowMs();
        if (Number.isFinite(now) && now - lastDownshiftMs < cooldownMs) continue;
        lastDownshiftMs = Number.isFinite(now) ? now : 0;
        downshifting = true;
        try {
          // Never persist automatic downshifts into arcward.quality-preset.v1 so storage strictly
          // reflects explicit player Options choices.
          app.setQualityPreset?.(next, { persist: false });
          if (app.qualityPreset === next)
            rememberAutomaticQuality(next, undefined, safeOpts.storage);
        } finally {
          downshifting = false;
        }
        try {
          obs.event(AUTO_DOWNSHIFT_EVENT, {
            from: currentPreset,
            to: next,
            tier: heavy.tier,
            gpuMs: heavy.gpuMs,
            budgetMs: heavy.budgetMs,
          });
        } catch {
          // Isolate telemetry failures.
        }
      }
    },
  };

  app.hub.addSink(sink);

  // Refine ambiguous desktop smart-default once async WebGPU adapter metadata settles
  // (never overrides explicit `?q=`, saved preference, or manual user change).
  if (!hasExplicitUrl && !hasSaved && !app.learnedQuality) {
    const probe = safeOpts.probeAdapter ?? (() => probeWebGpuAdapterInfo());
    void Promise.resolve(probe()).then(
      (info) => {
        if (stopped || userChanged || Number.isFinite(lastDownshiftMs) || !info) return;
        const detected = detectDefaultQualityPreset(readBrowserSmartQualityEnv(info));
        const currentPreset: QualityPreset =
          app.qualityPreset ?? (app.quality === 'low' ? 'low' : 'high');
        if (detected.preset !== currentPreset) {
          downshifting = true;
          try {
            app.setQualityPreset?.(detected.preset, { persist: false });
          } finally {
            downshifting = false;
          }
        }
      },
      () => {
        // Ignore adapter probe failures; synchronous heuristic remains active.
      },
    );
  }

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        offQuality();
      } catch {
        // Isolate teardown errors.
      }
      try {
        app.hub.removeSink(sink);
      } catch {
        // Isolate teardown errors.
      }
    },
  };
}
