import type { Sink } from '@arcward/obs';
import type { UiApi } from '@arcward/ui';
import type { App } from '../../app.ts';
import { buildPerfDeviceInfo } from '../../perf-profiler/device.ts';
import { FrameProfilerRing, formatPerfSnapshotJson } from '../../perf-profiler/model.ts';
import {
  attachPerfProfilerColdHotkey,
  disposePerfProfiler,
  setPerfProfilerSource,
} from '../../perf-profiler/toggle.ts';

export function mountPerformance(
  app: App,
  isStopped: () => boolean,
  cleanups: Array<() => void>,
): Pick<UiApi, 'getPerformanceReport' | 'setPerfHud'> {
  const perfRing = new FrameProfilerRing();
  const perfSink: Sink = {
    name: 'ui-perf-report',
    write(records) {
      if (isStopped() || !Array.isArray(records)) return;
      for (const rec of records) perfRing.recordObsRecord(rec);
    },
  };
  app.hub.addSink(perfSink);
  cleanups.push(() => app.hub.removeSink(perfSink));
  let lastPerfFrameMs = typeof performance !== 'undefined' ? performance.now() : 0;
  let perfRafId = 0;
  const schedulePerfRaf = () => {
    if (isStopped() || typeof requestAnimationFrame !== 'function') return;
    perfRafId = requestAnimationFrame((now) => {
      if (isStopped()) return;
      const dt = now - lastPerfFrameMs;
      lastPerfFrameMs = now;
      if (!document.hidden && Number.isFinite(dt) && dt > 0 && dt < 2_000) {
        perfRing.pushFrame(dt);
      }
      schedulePerfRaf();
    });
  };
  const onPerfVisibility = () => {
    lastPerfFrameMs = typeof performance !== 'undefined' ? performance.now() : 0;
  };
  document.addEventListener?.('visibilitychange', onPerfVisibility);
  cleanups.push(() => document.removeEventListener?.('visibilitychange', onPerfVisibility));
  schedulePerfRaf();
  cleanups.push(() => {
    if (perfRafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(perfRafId);
    }
  });
  cleanups.push(attachPerfProfilerColdHotkey(app));
  cleanups.push(() => disposePerfProfiler(app));
  return {
    getPerformanceReport() {
      return formatPerfSnapshotJson(
        perfRing.snapshot({
          ring: app.address.ring,
          device: buildPerfDeviceInfo(app, perfRing.deviceOverrides()),
        }),
      );
    },
    setPerfHud(enabled) {
      if (!isStopped()) setPerfProfilerSource(app, 'option', enabled);
    },
  };
}
