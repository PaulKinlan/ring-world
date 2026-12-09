// One phone run against a live App: the scripted walk (runBench), the `render.interval`
// windows it produced, and the `bench.phone` event (task bench-phone-report, issue #380).
import { FRAME_INTERVAL_METRIC, type ObsContext, type ObsRecord } from '@arcward/core';
import { nowEpoch, obs, type Sink } from '@arcward/obs';
import type { App } from '../../app.ts';
import { scaledCanvasSize } from '../../quality.ts';
import { type RunBenchOptions, runBench } from '../harness.ts';
import type { BenchHandle } from '../types.ts';
import {
  buildPhoneReport,
  type Grant,
  type IntervalWindow,
  newRunId,
  PHONE_EVENT,
  type PhoneAdapter,
  type PhoneCanvas,
  type PhoneReport,
  phoneScene,
  windowsInRun,
} from './summary.ts';

export interface PhoneProbe {
  /** Runs the walk once and resolves with the report, already sent as an obs event. */
  run(opts: PhoneRunOptions): Promise<PhoneReport>;
  stop(): void;
}

export interface PhoneRunOptions {
  address: string;
  grants: { fullscreen: Grant; wakeLock: Grant; orientationLock: Grant };
  /** Default 30 s (`?benchDuration=` shortens it, for tests and quick looks). */
  durationS?: number;
  bench?: RunBenchOptions;
  run?: string;
}

/**
 * Attach as soon as the app exists, before the render worker says it is ready: the adapter
 * and its features come with `ready`, once.
 */
export function attachPhoneProbe(app: App, canvas: HTMLCanvasElement): PhoneProbe {
  let adapter: PhoneAdapter = { vendor: '', architecture: '', description: '' };
  let features: string[] = [];
  const errors: string[] = [];
  let windows: IntervalWindow[] | null = null;
  let activeBench: BenchHandle | null = null;
  let cancelFirstFrame: (() => void) | null = null;
  let stopped = false;
  /** The last flush time of `render.interval` per thread: where the next window begins. */
  const lastFlush = new Map<string, number>();

  const sink: Sink = {
    name: 'phone-report',
    write(records: ObsRecord[], _ctx: ObsContext) {
      for (const r of records) {
        if (r.k === 'hist' && r.n === FRAME_INTERVAL_METRIC) {
          const t0 = lastFlush.get(r.th);
          lastFlush.set(r.th, r.t);
          if (windows && t0 !== undefined) {
            windows.push({
              t: r.t,
              t0,
              count: r.count,
              p50: r.p50,
              p95: r.p95,
              p99: r.p99,
              max: r.max,
            });
          }
        } else if (r.k === 'error' && windows) {
          errors.push(`[${r.th}] ${r.msg}`);
        }
      }
    },
  };
  app.hub.addSink(sink);
  const offs: Array<() => void> = [];
  if (app.render) {
    offs.push(
      app.render.on('ready', (m) => {
        adapter = {
          vendor: m.adapter.vendor ?? '',
          architecture: m.adapter.architecture ?? '',
          description: m.adapter.description ?? '',
          ...(m.adapter.device ? { device: m.adapter.device } : {}),
        };
        features = [...m.features];
      }),
    );
  }

  return {
    async run(o) {
      if (stopped) throw new Error('phone probe stopped');
      errors.length = 0;
      const collected: IntervalWindow[] = [];
      // Windows that began before this are left out (windowsInRun). Flushing now starts
      // a fresh window on this thread; the workers' open windows are dropped.
      const startEpoch = nowEpoch();
      windows = collected;
      app.hub.flush();
      const scene = phoneScene(o.address, app.quality, o.durationS);
      let firstFrameMs: number | null = null;
      try {
        firstFrameMs = await new Promise<number | null>((resolve) => {
          let settled = false;
          const finish = (v: number | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            cancelFirstFrame = null;
            resolve(v);
          };
          const timer = setTimeout(() => finish(null), 15_000);
          cancelFirstFrame = () => finish(null);
          app.firstFrame.then(
            (ms) => finish(ms),
            () => finish(null),
          );
        });
        if (stopped) throw new Error('phone probe stopped');
        const handle = runBench(app, scene, o.bench);
        activeBench = handle;
        const result = await handle.promise;
        errors.push(...result.errors);
      } finally {
        cancelFirstFrame?.();
        cancelFirstFrame = null;
        activeBench = null;
        windows = null;
      }
      const inRun = windowsInRun(collected, startEpoch);
      const report = buildPhoneReport({
        run: o.run ?? newRunId(),
        scene,
        windows: inRun.windows,
        measuredS: inRun.measuredS,
        firstFrameMs,
        canvas: canvasNow(canvas, app),
        adapter,
        features,
        grants: o.grants,
        errors,
      });
      obs.event(PHONE_EVENT, report as unknown as Record<string, unknown>);
      app.hub.flush();
      return report;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      cancelFirstFrame?.();
      cancelFirstFrame = null;
      activeBench?.stop();
      activeBench = null;
      windows = null;
      app.hub.removeSink(sink);
      for (const off of offs.splice(0)) off();
    },
  };
}

/** The size the renderer draws at, worked out the way the app's resize does. */
export function canvasNow(canvas: HTMLCanvasElement, app: Pick<App, 'quality'>): PhoneCanvas {
  const rect =
    canvas && typeof canvas.getBoundingClientRect === 'function'
      ? canvas.getBoundingClientRect()
      : { width: 0, height: 0 };
  const rawW = Number.isFinite(rect.width) && rect.width > 0 ? rect.width : 0;
  const rawH = Number.isFinite(rect.height) && rect.height > 0 ? rect.height : 0;
  const dprRaw = globalThis.devicePixelRatio;
  const rawDpr = typeof dprRaw === 'number' && Number.isFinite(dprRaw) && dprRaw > 0 ? dprRaw : 1;
  const s = scaledCanvasSize(rawW, rawH, rawDpr, app.quality);
  return {
    width: Math.round(s.width * s.dpr),
    height: Math.round(s.height * s.dpr),
    cssWidth: Math.round(rawW),
    cssHeight: Math.round(rawH),
    dpr: s.dpr,
    rawDpr,
  };
}
