// Low-cardinality world/device diagnostic tags for Chrome's `window.crashReport` API (#4796).
// Keeps tags strictly bounded (`ringClass`, `habitat`, `qualityTier`, `mode`, `gpuVendor`,
// `gpuArch`, `activeFlagCount`), honors `app.hub.telemetry` / `Sec-GPC: 1`, and degrades
// cleanly to a no-op on browsers without `window.crashReport`.
import type { RingSpec } from '@arcward/core';
import { initCrashReport, setCrashReportTag } from '@arcward/obs';
import type { App } from '../app.ts';
import { getRecordedAppDeviceState } from '../perf-profiler/device.ts';

/** Derives a bounded, low-cardinality habitat geometry tag from `RingSpec`. */
export function crashReportHabitatForSpec(spec: RingSpec | undefined): string {
  if (!spec || typeof spec !== 'object') return 'unknown';
  if (spec.generator === 'topopolis-v1') return 'topopolis';
  if (spec.ends === 'caps') {
    const bands = typeof spec.bands === 'number' && Number.isFinite(spec.bands) ? spec.bands : 1;
    return bands >= 2 ? 'cylinder-banded' : 'cylinder';
  }
  return 'open-ring';
}

/**
 * Attaches bounded diagnostic crash-report tags to a running `App` and updates them whenever
 * ring class, habitat, quality tier, locomotion mode, or WebGPU adapter info changes.
 */
export function attachSkeletonCrashReportTags(app: App, activeFlagCount: number): () => void {
  if (!app || typeof app !== 'object') return () => {};
  const telemetry = typeof app.hub?.telemetry === 'boolean' ? app.hub.telemetry : undefined;
  const tagOpts = telemetry === undefined ? undefined : { telemetry };
  if (telemetry === false) return () => {};

  const initialTags: Record<string, string> = {
    ringClass: app.spec?.ringClass ?? 'unknown',
    habitat: crashReportHabitatForSpec(app.spec),
    qualityTier: app.qualityPreset ?? app.quality ?? 'unknown',
    mode: app.readCurrentView?.()?.mode ?? 'walk',
    activeFlagCount: String(
      Number.isFinite(activeFlagCount) ? Math.max(0, Math.round(activeFlagCount)) : 0,
    ),
  };

  const recordedAdapter = getRecordedAppDeviceState(app)?.adapter;
  if (recordedAdapter?.vendor) initialTags.gpuVendor = recordedAdapter.vendor;
  if (recordedAdapter?.architecture) initialTags.gpuArch = recordedAdapter.architecture;

  void initCrashReport(initialTags, tagOpts);

  const stops: Array<() => void> = [];
  let stopped = false;

  if (typeof app.onQualityChange === 'function') {
    stops.push(
      app.onQualityChange(() => {
        if (stopped) return;
        setCrashReportTag('qualityTier', app.qualityPreset ?? app.quality ?? 'unknown', tagOpts);
      }),
    );
  }

  if (typeof app.onRingChange === 'function') {
    stops.push(
      app.onRingChange((next) => {
        if (stopped || !next?.spec) return;
        setCrashReportTag('ringClass', next.spec.ringClass, tagOpts);
        setCrashReportTag('habitat', crashReportHabitatForSpec(next.spec), tagOpts);
        if (next.mode === 'walk' || next.mode === 'fly') {
          setCrashReportTag('mode', next.mode, tagOpts);
        }
      }),
    );
  }

  if (app.sim && typeof app.sim.on === 'function') {
    stops.push(
      app.sim.on('view', (m) => {
        if (stopped || !m) return;
        if (m.mode === 'walk' || m.mode === 'fly') {
          setCrashReportTag('mode', m.mode, tagOpts);
        }
      }),
    );
  }

  if (app.render && typeof app.render.on === 'function') {
    stops.push(
      app.render.on('ready', (m) => {
        if (stopped || !m?.adapter) return;
        if (typeof m.adapter.vendor === 'string' && m.adapter.vendor.length > 0) {
          setCrashReportTag('gpuVendor', m.adapter.vendor, tagOpts);
        }
        if (typeof m.adapter.architecture === 'string' && m.adapter.architecture.length > 0) {
          setCrashReportTag('gpuArch', m.adapter.architecture, tagOpts);
        }
      }),
    );
  }

  return () => {
    stopped = true;
    for (const off of stops.splice(0).reverse()) {
      try {
        off();
      } catch {
        // Isolate teardown errors so sibling listeners still detach.
      }
    }
  };
}
