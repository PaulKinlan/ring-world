// WebGL2 render worker entry implementing `@arcward/render`'s `WorkerScope` protocol
// with 30 fps mobile frame pacing and privacy-safe `render.backend` telemetry
// (design `78-non-webgpu-mobile-fallback.md` §3.3, §3.6, §3.7).
import {
  FRAME_INTERVAL_METRIC,
  INPUT_SNAPSHOT_BYTES,
  isMessage,
  type MainToRender,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderToMain,
  type RingSpec,
  type TransferItem,
  VIEW_SNAPSHOT_BYTES,
  type ViewState,
  type WorkerScope,
} from '@arcward/core';
import { flushObs, initObs, installWorkerErrorHooks, obs } from '@arcward/obs';
import { SnapshotReader } from '@arcward/transport';
import {
  RENDER_BACKEND_EVENT,
  type RenderFallbackReason,
  WebGl2Budgets,
  type WebGl2RenderInit,
  type WebGl2RenderReadyMessage,
} from './context/contract-mirror.ts';
import { NoWebGl2Error } from './context/webgl2-context.ts';
import type { WebGl2Pass } from './frame/pass.ts';
import { WebGl2Renderer } from './frame/renderer.ts';

export interface WebGl2RenderWorker {
  readonly renderer: WebGl2Renderer | null;
  stop(): void;
  stopAsync(): Promise<void>;
}

export interface WebGl2WorkerHooks {
  /** Called with `init` before the renderer is created (e.g. to wire worldgen job pool). */
  onInit?: (init: RenderInit) => void;
  /** Optional pass factory invoked once when creating `WebGl2Renderer` (Waves 63–64). */
  createPasses?: (init: RenderInit) => readonly WebGl2Pass[];
  /** Called on every `setRing` from main, before the renderer sees it. */
  onRing?: (spec: RingSpec) => void;
  /** Called after passes receive `setRing`, allowing `linkWorldgen` / bridges to attach. */
  onPasses?: (passes: readonly WebGl2Pass[], ring: RingSpec) => void;
  /** Called after `frame()` when a newer view snapshot tick (`tick > 0`) arrives. */
  onView?: (view: ViewState) => void;
  /** Called once when the worker stops and releases its resources. */
  onStop?: () => void;
  /** Fallback reason supplied by `render.ts` when WebGPU failed before WebGL2 booted. */
  fallbackReason?: RenderFallbackReason;
}

const MAX_EARLY_MESSAGES = 64;
const MIN_FRAME_INTERVAL_MS = 1000 / WebGl2Budgets.targetFps;

function safeObsError(err: unknown, meta: Record<string, string>): void {
  try {
    obs.error(err, meta);
  } catch {
    // Telemetry failures must never interrupt worker execution or teardown.
  }
}

function safeObsEvent(name: string, fields: Record<string, unknown>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Telemetry failures must never interrupt worker execution or teardown.
  }
}

function safeObsHistRecord(name: string, value: number): void {
  try {
    obs.hist(name).add(value);
  } catch {
    // Telemetry failures must never interrupt frame pacing.
  }
}

/** Wires a `WorkerScope` to `WebGl2Renderer` using the exact `MainToRender` / `RenderToMain` protocol. */
export function startWebGl2RenderWorker(
  scope: WorkerScope,
  hooks: WebGl2WorkerHooks = {},
): WebGl2RenderWorker {
  let renderer: WebGl2Renderer | null = null;
  let stopPromise: Promise<void> | null = null;
  let input: SnapshotReader | null = null;
  let stopViewListen: (() => void) | null = null;
  let snapshotPort: MessagePort | null = null;
  let initialized = false;
  let stopped = false;
  let failed = false;
  let firstSent = false;
  let pendingFrameId: number | null = null;
  let pendingUsedTimeout = false;
  let lastDrawMs = Number.NEGATIVE_INFINITY;
  let lastViewTick = -1;
  let obsReady = false;
  const early: MainToRender[] = [];

  const post = (msg: RenderToMain | WebGl2RenderReadyMessage, transfer?: TransferItem[]): void => {
    if (stopped) return;
    try {
      if (transfer) scope.postMessage(msg, transfer);
      else scope.postMessage(msg);
    } catch {
      // Scope may already be closing or detached.
    }
  };

  const postCapturedFrameError = (id: number, err: unknown): void => {
    post({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id,
      width: 0,
      height: 0,
      rgba: null,
      error: err instanceof Error ? err.message : String(err),
    });
  };

  const scheduleFrame = (cb: (t: number) => void): void => {
    if (stopped) return;
    if (typeof scope.requestAnimationFrame === 'function') {
      try {
        pendingUsedTimeout = false;
        pendingFrameId = scope.requestAnimationFrame(cb);
        return;
      } catch {
        // Fall through to timer scheduling if worker rAF throws.
      }
    }
    pendingUsedTimeout = true;
    const handle: unknown = setTimeout(
      () => cb(performance.now()),
      Math.round(MIN_FRAME_INTERVAL_MS),
    );
    if (
      handle !== null &&
      typeof handle === 'object' &&
      typeof (handle as { unref?: () => void }).unref === 'function'
    ) {
      (handle as { unref: () => void }).unref();
    }
    pendingFrameId = handle as number;
  };

  const cancelScheduledFrame = (): void => {
    if (pendingFrameId === null) return;
    const id = pendingFrameId;
    pendingFrameId = null;
    try {
      if (pendingUsedTimeout) {
        clearTimeout(id);
      } else {
        const cancellable = scope as WorkerScope & { cancelAnimationFrame?: (h: number) => void };
        cancellable.cancelAnimationFrame?.(id);
      }
    } catch {
      // Ignore timer/RAF cancellation errors during teardown.
    }
  };

  const detachMessageListener = (): void => {
    const removable = scope as WorkerScope & {
      removeEventListener?: WorkerScope['addEventListener'];
    };
    try {
      removable.removeEventListener?.('message', onMessage);
    } catch {
      // Scope may already be closing.
    }
  };

  const releaseInitResources = (): void => {
    early.length = 0;
    const stopListen = stopViewListen;
    stopViewListen = null;
    if (stopListen) {
      try {
        stopListen();
      } catch {
        // Ignore teardown errors on detached ports.
      }
    }
    input = null;
    const port = snapshotPort;
    snapshotPort = null;
    if (port) {
      try {
        port.close();
      } catch {
        // Ignore close errors on stubbed or already-closed ports.
      }
    }
  };

  const tick = (t: number): void => {
    pendingFrameId = null;
    const r = renderer;
    if (stopped || !r) return;
    const now = Number.isFinite(t) ? t : performance.now();
    // Cap draw cadence to mobile-tier 30 fps (`<= 33.3 ms` target interval).
    if (now - lastDrawMs < MIN_FRAME_INTERVAL_MS * 0.92) {
      if (!stopped) scheduleFrame(tick);
      return;
    }
    if (Number.isFinite(lastDrawMs)) {
      safeObsHistRecord(FRAME_INTERVAL_METRIC, Math.max(0, now - lastDrawMs));
    }
    lastDrawMs = now;

    if (!r.context.lost) {
      try {
        r.frame(now);
      } catch (e) {
        safeObsError(e, { kind: 'render.webgl2.frame' });
      }
      if (stopped || renderer !== r) return;
      safeObsHistRecord('render.frame', r.stats.lastCpuMs);
      if (hooks.onView && r.view.tick > 0 && r.view.tick !== lastViewTick) {
        lastViewTick = r.view.tick;
        try {
          hooks.onView(r.view);
        } catch (e) {
          safeObsError(e, { kind: 'render.webgl2.onView' });
        }
        if (stopped || renderer !== r) return;
      }
      if (!firstSent && r.firstFrameMs >= 0) {
        firstSent = true;
        post({ v: PROTOCOL_VERSION, type: 'firstFrame', ms: Math.round(r.firstFrameMs) });
      }
    }

    if (!stopped) scheduleFrame(tick);
  };

  const apply = (m: MainToRender): void => {
    const r = renderer;
    if (stopped || !r) return;
    try {
      switch (m.type) {
        case 'resize':
          r.resize(m.width, m.height, m.dpr);
          break;
        case 'setRing':
          hooks.onRing?.(m.spec);
          r.setRing(m.spec);
          break;
        case 'setQuality':
          r.setQuality(m.quality, m.preset);
          break;
        case 'setArtificialRepairs':
          r.setArtificialRepairs(m.repairedMask);
          break;
        case 'captureFrame': {
          const { width, height, rgba } = r.captureOneShot();
          if (stopped) return;
          const buf = rgba.buffer;
          post(
            {
              v: PROTOCOL_VERSION,
              type: 'capturedFrame',
              id: m.id,
              width,
              height,
              rgba: buf,
            },
            [buf],
          );
          break;
        }
        case 'probeShaderDebug':
          // Unsupported in WebGL2 v1 (design 78 §3.5); returns null silently like WebGPU without pass.
          r.probeShaderDebug(m.normX, m.normY);
          break;
        case 'captureForSidekick': {
          // Unsupported in WebGL2 v1 (design 78 §3.5): reply with empty payload so callers do not hang.
          r.captureForSidekick();
          const empty = new ArrayBuffer(0);
          post(
            {
              v: PROTOCOL_VERSION,
              type: 'sidekickCapture',
              id: m.id,
              webp: empty,
            },
            [empty],
          );
          break;
        }
        case 'captureSidekickBuild':
          // Unsupported in WebGL2 v1 (design 78 §3.5): return null cleanly.
          r.captureSidekickBuild();
          post({
            v: PROTOCOL_VERSION,
            type: 'sidekickBuildCapture',
            id: m.id,
            webps: null,
          });
          break;
        case 'snapshot':
          if (m.name === 'input') input?.receive(m);
          break;
        case 'init':
        case 'setShaderDebug':
        case 'setWaterHouseSite':
        case 'setSpin':
        case 'setSidekickState':
        case 'setCraftState':
        case 'setPlantings':
        case 'setHullView':
          break;
      }
    } catch (e) {
      safeObsError(e, { kind: 'render.webgl2.message', type: m.type });
      if (m.type === 'captureFrame' && !stopped) postCapturedFrameError(m.id, e);
    }
  };

  const handleInit = (m: WebGl2RenderInit): void => {
    try {
      snapshotPort = m.snapshotPort ?? null;
      if (m.obs) {
        initObs({ thread: 'render', port: m.obs, dev: import.meta.env.DEV });
        installWorkerErrorHooks(scope as unknown as typeof globalThis);
        obsReady = true;
      }

      const viewReader = new SnapshotReader(m.snapshots.view, {
        name: 'view',
        bytes: VIEW_SNAPSHOT_BYTES,
      });
      input = new SnapshotReader(m.snapshots.input, {
        name: 'input',
        bytes: INPUT_SNAPSHOT_BYTES,
      });
      if (snapshotPort) {
        stopViewListen = viewReader.listen(snapshotPort);
      }

      hooks.onInit?.(m);
      const passes = hooks.createPasses ? hooks.createPasses(m) : [];
      const r = new WebGl2Renderer({
        canvas: m.canvas,
        passes,
        viewSource: viewReader,
        cssWidth: m.canvas.width || 300,
        cssHeight: m.canvas.height || 150,
        dpr: m.dpr,
        onPasses: hooks.onPasses,
        onContextLost: () => {
          cancelScheduledFrame();
        },
        onContextRestored: () => {
          if (!stopped && pendingFrameId === null) {
            scheduleFrame(tick);
          }
        },
      });

      if (stopped) {
        r.destroy();
        releaseInitResources();
        return;
      }

      renderer = r;
      const trigger: RenderFallbackReason =
        hooks.fallbackReason ?? (m.backend === 'webgl2' ? 'forced' : 'no-webgpu');

      // Privacy hard rule (32-telemetry-privacy.md, 78 §3.6): coarse vendorGroup only, never raw GL strings.
      safeObsEvent(RENDER_BACKEND_EVENT, {
        backend: 'webgl2',
        trigger,
        glVendorGroup: r.context.vendorGroup,
        maxTextureSize: r.context.maxTextureSize,
        dpr: r.stats.effectiveDpr,
        internalW: r.stats.internalWidth,
        internalH: r.stats.internalHeight,
      });

      post({
        v: PROTOCOL_VERSION,
        type: 'ready',
        adapter: {
          backend: 'webgl2',
          vendorGroup: r.context.vendorGroup,
        },
        features: [],
        backend: 'webgl2',
        fallbackReason: trigger,
      });

      for (let i = 0; i < early.length; i++) {
        const queued = early[i];
        if (queued) apply(queued);
      }
      early.length = 0;

      if (!stopped) {
        scheduleFrame(tick);
      }
    } catch (e) {
      failed = true;
      const reason =
        e instanceof NoWebGl2Error ? e.reason : e instanceof Error ? e.message : String(e);
      if (obsReady) {
        safeObsEvent(RENDER_BACKEND_EVENT, {
          backend: 'none',
          trigger: e instanceof NoWebGl2Error ? 'webgl2-unavailable' : 'canvas-context',
        });
        safeObsError(e, { kind: 'render.webgl2.init' });
        flushObs();
      }
      releaseInitResources();
      post({ v: PROTOCOL_VERSION, type: 'fatal', reason });
    }
  };

  const onMessage = (ev: MessageEvent): void => {
    if (stopped || failed) return;
    const msg = ev.data;
    if (!isMessage(msg)) return;
    const m = msg as MainToRender;
    if (m.type === 'init') {
      if (initialized) return;
      initialized = true;
      handleInit(m as WebGl2RenderInit);
      return;
    }
    if (!renderer) {
      if (early.length < MAX_EARLY_MESSAGES) early.push(m);
      return;
    }
    apply(m);
  };

  scope.addEventListener('message', onMessage);

  const stopSync = (): void => {
    if (stopped) return;
    stopped = true;
    cancelScheduledFrame();
    detachMessageListener();
    const r = renderer;
    renderer = null;
    r?.destroy();
    releaseInitResources();
    try {
      hooks.onStop?.();
    } catch (e) {
      safeObsError(e, { kind: 'render.webgl2.onStop' });
    }
    if (obsReady) {
      try {
        flushObs();
      } catch {
        // Ignore obs flush errors on closing worker.
      }
    }
  };

  return {
    get renderer() {
      return renderer;
    },
    stop: stopSync,
    stopAsync(): Promise<void> {
      if (!stopPromise) {
        stopSync();
        stopPromise = Promise.resolve();
      }
      return stopPromise;
    },
  };
}
