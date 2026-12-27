// Opt-in runtime controller for `?flags=four-tier-quality` (Refs #4603):
// Watches `render.tier-heavy` signals on `app.hub` and steps down `ultra -> high -> medium -> low`
// one report at a time, plus optional async WebGPU adapter info refinement when no explicit `?q=` or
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
  type WebGpuAdapterProbeInfo,
} from '../quality.ts';
import {
  createQualityTrial,
  parseTierHeavyRecord,
  probeWebGpuAdapterInfo,
  shouldStepDownPresetOnTierHeavy,
} from './runtime.ts';

export const AUTO_DOWNSHIFT_EVENT = 'quality.auto-downshift';
export const AUTO_TRIAL_EVENT = 'quality.auto-trial';

export interface FourTierQualityHandle {
  stop(): void;
}

export interface AttachFourTierQualityOptions {
  readonly search?: string;
  readonly probeAdapter?: () => Promise<WebGpuAdapterProbeInfo | null>;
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
    | 'hub'
    | 'quality'
    | 'qualityPreset'
    | 'setQualityPreset'
    | 'onQualityChange'
    | 'learnedQuality'
    | 'rememberedLow'
    | 'playerPickedQuality'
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

  let downshifted = false;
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

  // A legacy Low may be an automatic downshift. Give it the normal held-window
  // recovery path, but never jump to a hardware default before measuring it.
  const recoveryTarget =
    app.rememberedLow === 'legacy' && !app.learnedQuality
      ? detectDefaultQualityPreset(readBrowserSmartQualityEnv()).preset
      : undefined;
  const trial = createQualityTrial(app, safeOpts.storage, recoveryTarget);
  // Automatic changes never reach arcward.quality-preset.v1, so storage strictly reflects
  // explicit player Options choices.
  const setAutomatically = (preset: QualityPreset): void => {
    downshifting = true;
    try {
      app.setQualityPreset?.(preset, { persist: false });
    } finally {
      downshifting = false;
    }
  };
  // Picking the current level emits no change, and storage may reject the write.
  const playerChose = (): boolean => {
    userChanged ||=
      app.playerPickedQuality === true || loadSavedQualityPreset(safeOpts.storage) !== undefined;
    return userChanged;
  };
  const sink: Sink = {
    name: 'four-tier-quality-downshift',
    write(records: readonly ObsRecord[]) {
      if (stopped || hasExplicitUrl || hasSaved || userChanged || !Array.isArray(records)) return;
      for (const rec of records) {
        if (stopped || userChanged) return;
        const currentPreset: QualityPreset =
          app.qualityPreset ?? (app.quality === 'low' ? 'low' : 'high');
        const heavy = parseTierHeavyRecord(rec);
        if (!heavy) {
          const up = trial.observe(rec, currentPreset);
          if (!up) continue;
          if (playerChose()) return;
          setAutomatically(up);
          try {
            obs.event(AUTO_TRIAL_EVENT, { from: currentPreset, to: up });
          } catch {
            // Isolate telemetry failures.
          }
          continue;
        }
        const lower = shouldStepDownPresetOnTierHeavy(currentPreset, heavy);
        if (!lower) continue;
        if (playerChose()) return;
        // Act on every report: each preset's controller reports an overload once, so a report
        // dropped here is lost. Reports left over from the previous preset fail the tier match.
        const next = trial.overloaded(currentPreset, lower);
        downshifted = true;
        setAutomatically(next);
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
  if (!hasExplicitUrl && !hasSaved && !app.learnedQuality && !app.rememberedLow) {
    const probe = safeOpts.probeAdapter ?? (() => probeWebGpuAdapterInfo());
    void Promise.resolve(probe()).then(
      (info) => {
        if (stopped || downshifted || !info || playerChose()) return;
        const detected = detectDefaultQualityPreset(readBrowserSmartQualityEnv(info));
        const currentPreset: QualityPreset =
          app.qualityPreset ?? (app.quality === 'low' ? 'low' : 'high');
        if (detected.preset !== currentPreset) setAutomatically(detected.preset);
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
