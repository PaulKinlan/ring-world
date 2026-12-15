// The render worker's message handling (plan section 6, docs/design/14). The page's worker
// entry file is one line: `startRenderWorker(self as unknown as WorkerScope)`.
//
//   main -> render: init, resize, setRing, setQuality, snapshot (input copies)
//   render -> main: ready, firstFrame, fatal
import {
  clampHdrHeadroom,
  FRAME_BUDGET_MS,
  type HullWalkRenderView,
  INPUT_SNAPSHOT_BYTES,
  isMessage,
  isQualityPreset,
  type MainToRender,
  PROTOCOL_VERSION,
  type Quality,
  type QualityPreset,
  type RenderInit,
  type RenderPass,
  type RenderToMain,
  type RingSpec,
  type TransferItem,
  VIEW_SNAPSHOT_BYTES,
  type ViewState,
  type WorkerScope,
} from '@arcward/core';
import { flushObs, initObs, installWorkerErrorHooks, obs } from '@arcward/obs';
import { SnapshotReader } from '@arcward/transport';
import { safeDestroyRenderer, safeDestroyRendererAsync } from './device/device.ts';
import { FRAME_INTERVAL_METRIC, FrameIntervalMeter } from './frame/interval.ts';
import { nextGenOptionsFromFlags } from './frame/nextgen-hooks.ts';
import {
  type FramePacingChange,
  FramePacingController,
  PACING_METRIC_EVENT,
} from './frame/pacing.ts';
import {
  createWaterHouseBridge,
  createWorkerSidekickCaptureDispatch,
  dispatchWorkerSidekickState,
  enqueueRenderWorkerEarly,
} from './frame/pass-targets.ts';
import { Renderer } from './frame/renderer.ts';
import { renderGroves } from './groves/index.ts';
import { outputRangeFor } from './hdr/range.ts';
import type { SeasonLookTarget } from './season-preview/channel.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from './sky/cylinder-sources.ts';
import { cylinderSourcesLightFill, skyLightFill } from './sky/light-compat.ts';

export interface RenderWorker {
  /** Set once `init` has been handled. */
  readonly renderer: Renderer | null;
  stop(): void;
  /** Stops drawing and waits boundedly for GPU device teardown (`device.lost`) before closing (#5942). */
  stopAsync?(): Promise<void>;
}

/** Hooks for the page's render worker entry, to wire in what the render package may not import. */
export interface RenderWorkerHooks {
  /** Called with `init` before the renderer is created, e.g. to make a job pool of `worldgen`. */
  onInit?: (init: RenderInit) => void;
  /** Called on every `setRing` from main, before the renderer sees it. */
  onRing?: (spec: RingSpec) => void;
  /** See `RendererOptions.onPasses`. */
  onPasses?: (passes: readonly RenderPass[], ring: RingSpec) => void;
  /**
   * Called once the renderer exists, with the setter that writes the season look into the
   * frame uniforms (62). The web bridge for `?flags=season-look` and the year dial use it.
   */
  onSeasonLook?: (target: SeasonLookTarget) => void;
  /** Called after `frame()` when a newer view snapshot tick (`tick > 0`) arrives (#6558). */
  onView?: (view: ViewState) => void;
  /** Called once when the render worker stops and releases its resources (#6558). */
  onStop?: () => void;
}

const MAX_EARLY_MESSAGES = 64;

/**
 * Connects `HeroLandmarksPass` to `TerrainPass.sampleResidentHeight` when both are mounted in
 * the same renderer pass list, preserving `syntheticHeightAt` for isolated unit/workbench runs
 * that lack a `TerrainPass` (#3153).
 */
export function wireTerrainGroundSamplers(passes: readonly RenderPass[]): boolean {
  if (!Array.isArray(passes)) return false;
  let terrain: {
    sampleResidentHeight(ts0: number, sOffsetM: number, uM: number): number | null;
  } | null = null;
  let heroLandmarks: {
    setGroundSampler(
      sampler:
        | ((ring: RingSpec, ts0: number, sOffsetM: number, uM: number) => number | null)
        | null,
    ): void;
  } | null = null;

  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    if (!pass) continue;
    if (
      pass.name === 'terrain' &&
      typeof (pass as { sampleResidentHeight?: unknown }).sampleResidentHeight === 'function'
    ) {
      terrain = pass as unknown as {
        sampleResidentHeight(ts0: number, sOffsetM: number, uM: number): number | null;
      };
    } else if (
      pass.name === 'hero-landmarks' &&
      typeof (pass as { setGroundSampler?: unknown }).setGroundSampler === 'function'
    ) {
      heroLandmarks = pass as unknown as {
        setGroundSampler(
          sampler:
            | ((ring: RingSpec, ts0: number, sOffsetM: number, uM: number) => number | null)
            | null,
        ): void;
      };
    }
  }

  if (terrain && heroLandmarks) {
    const source = terrain;
    try {
      heroLandmarks.setGroundSampler((_ring, ts0, sOffsetM, uM) => {
        const height = source.sampleResidentHeight(ts0, sOffsetM, uM);
        return Number.isFinite(height) ? height : null;
      });
      return true;
    } catch {
      // Ignore faulty pass hooks during pass wiring.
    }
  }
  return false;
}

/**
 * Connects `ResolvePass.setOnTierHeavy` so persistent floor overload (`render.tier-heavy`)
 * flushes telemetry over the worker's `obs` port immediately instead of waiting up to 1 s (#4573).
 */
export function wireResolveTierTelemetry(passes: readonly RenderPass[], onHeavy: () => void): void {
  if (!Array.isArray(passes) || typeof onHeavy !== 'function') return;
  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    if (pass?.name !== 'resolve') continue;
    const target = pass as { setOnTierHeavy?: unknown };
    if (typeof target.setOnTierHeavy !== 'function') continue;
    try {
      (target as { setOnTierHeavy(cb: (() => void) | null): void }).setOnTierHeavy(() => {
        try {
          onHeavy();
        } catch {
          // Isolate telemetry flush failures from the frame loop.
        }
      });
    } catch {
      // Ignore faulty pass hooks during pass wiring.
    }
  }
}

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
    // Telemetry failures must never interrupt worker execution or frame pacing.
  }
}

/** Base 60 fps GPU budget for the given quality setting (`12 ms` hero/high/ultra, `10 ms` medium, `8 ms` low). */
export function baseGpuBudgetForQuality(quality: Quality, preset?: QualityPreset): number {
  if (preset === 'low') return FRAME_BUDGET_MS.gpu;
  if (preset === 'medium') return (FRAME_BUDGET_MS.gpu + FRAME_BUDGET_MS.gpuHero) * 0.5;
  if (preset === 'high' || preset === 'ultra') return FRAME_BUDGET_MS.gpuHero;
  return quality === 'high' ? FRAME_BUDGET_MS.gpuHero : FRAME_BUDGET_MS.gpu;
}

export interface ResolvePacingTarget {
  setGpuBudgetMs(budgetMs: number | null): void;
  setOnGpuSample(cb: ((gpuMs: number) => void) | null): void;
}

/**
 * Connects `ResolvePass` GPU timestamp samples and dynamic-resolution budget updates to the
 * worker's `FramePacingController` (#4574).
 */
export function wireResolvePacing(
  passes: readonly RenderPass[],
  pacing: FramePacingController,
): ResolvePacingTarget | null {
  if (!Array.isArray(passes) || !pacing) return null;
  let wired: ResolvePacingTarget | null = null;
  for (let i = 0; i < passes.length; i++) {
    const pass = passes[i];
    if (pass?.name !== 'resolve') continue;
    const candidate = pass as Partial<ResolvePacingTarget>;
    if (
      typeof candidate.setOnGpuSample !== 'function' ||
      typeof candidate.setGpuBudgetMs !== 'function'
    ) {
      continue;
    }
    try {
      candidate.setOnGpuSample((gpuMs) => {
        pacing.recordGpuSample(gpuMs);
      });
      candidate.setGpuBudgetMs(pacing.gpuBudgetMs());
      wired = candidate as ResolvePacingTarget;
    } catch {
      // Ignore faulty pass hooks during pass wiring.
    }
  }
  return wired;
}

function ownHook<K extends keyof RenderWorkerHooks>(hooks: unknown, key: K): RenderWorkerHooks[K] {
  if (!hooks || typeof hooks !== 'object' || Array.isArray(hooks)) return undefined;
  if (!Object.hasOwn(hooks, key)) return undefined;
  const candidate = (hooks as Record<string, unknown>)[key];
  return typeof candidate === 'function' ? (candidate as RenderWorkerHooks[K]) : undefined;
}

/** Wires a worker scope to a Renderer. Call once, in the render worker's entry file. */
export function startRenderWorker(scope: WorkerScope, hooks: RenderWorkerHooks = {}): RenderWorker {
  const onInitHook = ownHook(hooks, 'onInit');
  const onRingHook = ownHook(hooks, 'onRing');
  const onPassesHook = ownHook(hooks, 'onPasses');
  const onSeasonLookHook = ownHook(hooks, 'onSeasonLook');
  const onViewHook = ownHook(hooks, 'onView');
  const onStopHook = ownHook(hooks, 'onStop');

  let renderer: Renderer | null = null;
  let pendingRenderer: Renderer | null = null;
  let stopPromise: Promise<void> | null = null;
  let input: SnapshotReader | null = null;
  let stopViewListen: (() => void) | null = null;
  type HullViewSink = { setHullView(view: HullWalkRenderView | null): void };
  let activeHullPass: HullViewSink | null = null;
  let pendingHullView: HullWalkRenderView | null = null;
  let snapshotPort: MessagePort | null = null;
  let initializing = false;
  let running = false;
  let firstSent = false;
  let stopped = false;
  let failed = false;
  let pendingFrameId: number | null = null;
  let pendingUsedTimeout = false;
  let lastViewTick = -1;
  // Messages that arrive while the device is still being created are applied after it.
  const waterHouse = createWaterHouseBridge();
  const early: MainToRender[] = [];

  const enqueueEarly = (msg: MainToRender): void => {
    enqueueRenderWorkerEarly(early, msg, MAX_EARLY_MESSAGES);
  };
  const callHook = (fn: (() => void) | undefined, kind: string): void => {
    try {
      fn?.();
    } catch (e) {
      safeObsError(e, { kind });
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
    waterHouse.reset();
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

  const post = (m: RenderToMain, transfer?: TransferItem[]): void => {
    if (stopped) return;
    try {
      if (transfer) scope.postMessage(m, transfer);
      else scope.postMessage(m);
    } catch {
      // Scope may already be closing or detached.
    }
  };
  const postCapturedFrameError = (id: number, err: unknown): void => {
    const error = err instanceof Error ? err.message : String(err);
    post({
      v: PROTOCOL_VERSION,
      type: 'capturedFrame',
      id,
      width: 0,
      height: 0,
      rgba: null,
      error,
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
    const handle: unknown = setTimeout(() => cb(performance.now()), 16);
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

  // The time between frames: the frame rate itself, which `render.frame` (CPU time) and
  // the `gpu.*` passes cannot show (#267). Created lazily, after `initObs`.
  let interval: FrameIntervalMeter | null = null;
  let obsReady = false;
  let activeFlags: ReadonlySet<string> = new Set();
  let activeQuality: Quality = 'high';
  let activePreset: QualityPreset | undefined;
  let activeResolve: ResolvePacingTarget | null = null;
  const sidekickCapture = createWorkerSidekickCaptureDispatch({
    getRenderer: () => renderer,
    getFlags: () => activeFlags,
    getQuality: () => activeQuality,
    getPreset: () => activePreset,
    isStopped: () => stopped,
    post: (msg, transfer) => post(msg, transfer),
    onError: (err) => safeObsError(err, { kind: 'render.message', type: 'captureForSidekick' }),
  });
  let lastResizeW = Number.NaN;
  let lastResizeH = Number.NaN;
  let lastResizeDpr = Number.NaN;

  const emitPacingChange = (change: FramePacingChange): void => {
    activeResolve?.setGpuBudgetMs(change.gpuBudgetMs);
    if (!obsReady || stopped) return;
    safeObsEvent(PACING_METRIC_EVENT, {
      mode: change.mode,
      divider: change.divider,
      refreshMs: Math.round(change.refreshMs * 100) / 100,
      targetFps: change.targetFps,
      gpuBudgetMs: Math.round(change.gpuBudgetMs * 100) / 100,
      frameTimeMs: Math.round(change.frameTimeMs * 100) / 100,
      reason: change.reason,
    });
  };

  const pacing = new FramePacingController({
    tierGpuBudgetMs: baseGpuBudgetForQuality(activeQuality, activePreset),
    onRateChange: emitPacingChange,
  });

  const syncPacingBudget = (): void => {
    activeResolve?.setGpuBudgetMs(
      pacing.gpuBudgetMs(baseGpuBudgetForQuality(activeQuality, activePreset)),
    );
  };

  const tick = (t: number): void => {
    pendingFrameId = null;
    const r = renderer;
    if (stopped || !r) return;
    const now = Number.isFinite(t) ? t : performance.now();
    const pacingStep = pacing.beginRaf(now);
    if (!pacingStep.draw) {
      if (!stopped) scheduleFrame(tick);
      return;
    }
    interval ??= new FrameIntervalMeter(obs.hist(FRAME_INTERVAL_METRIC));
    interval.frame(now);
    try {
      r.frame(now);
    } catch (e) {
      safeObsError(e, { kind: 'render.frame' });
    }
    if (stopped || renderer !== r) return;
    if (onViewHook && r.view.tick > 0 && r.view.tick !== lastViewTick) {
      lastViewTick = r.view.tick;
      try {
        onViewHook(r.view);
      } catch (e) {
        safeObsError(e, { kind: 'render.onView' });
      }
      if (stopped || renderer !== r) return;
    }
    pacing.recordCpuSample(r.stats.lastCpuMs, now);
    if (!firstSent && Number.isFinite(r.firstFrameMs) && r.firstFrameMs >= 0) {
      firstSent = true;
      post({ v: PROTOCOL_VERSION, type: 'firstFrame', ms: Math.round(r.firstFrameMs) });
    }
    if (!stopped) scheduleFrame(tick);
  };

  const apply = (m: MainToRender): void => {
    const r = renderer;
    if (stopped || !r) return;
    try {
      switch (m.type) {
        case 'resize': {
          r.resize(m.width, m.height, m.dpr);
          const validResize =
            Number.isFinite(m.width) &&
            Number.isFinite(m.height) &&
            Number.isFinite(m.dpr) &&
            m.width > 0 &&
            m.height > 0 &&
            m.dpr > 0;
          if (
            validResize &&
            (m.width !== lastResizeW || m.height !== lastResizeH || m.dpr !== lastResizeDpr)
          ) {
            const hadResize = !Number.isNaN(lastResizeW);
            lastResizeW = m.width;
            lastResizeH = m.height;
            lastResizeDpr = m.dpr;
            if (hadResize) pacing.onResize();
          }
          break;
        }
        case 'setRing':
          waterHouse.setRing(m.spec, activeFlags);
          r.uniforms.artificialRepairs = 0;
          pendingHullView = null;
          activeHullPass?.setHullView(null);
          r.setRing(m.spec);
          break;
        case 'setWaterHouseSite':
          waterHouse.apply(m);
          break;
        case 'setArtificialRepairs':
          r.uniforms.artificialRepairs = m.repairedMask >>> 0;
          break;
        case 'setQuality': {
          const nextPreset = isQualityPreset(m.preset) ? m.preset : undefined;
          if (nextPreset !== undefined) {
            r.setQuality(m.quality, nextPreset);
          } else {
            r.setQuality(m.quality);
          }
          // The settings message also says what the screen can show (42-hdr-sky).
          r.setOutputRange(outputRangeFor(m.outputRange, m.quality, nextPreset));
          r.uniforms.hdrHeadroom = clampHdrHeadroom(m.hdrHeadroom);
          activeQuality = m.quality;
          activePreset = nextPreset;
          pacing.setTierGpuBudgetMs(baseGpuBudgetForQuality(m.quality, nextPreset));
          syncPacingBudget();
          interval = null;
          break;
        }
        case 'captureFrame':
          void Promise.resolve(
            r.captureOneShot({
              ...(typeof m.scale === 'number' && Number.isFinite(m.scale) && m.scale > 0
                ? { scale: m.scale }
                : {}),
              ...(typeof m.maxDim === 'number' && Number.isFinite(m.maxDim) && m.maxDim > 0
                ? { maxDim: m.maxDim }
                : {}),
            }),
          ).then(
            ({ width, height, rgba }) => {
              if (stopped) return;
              const buf =
                rgba.byteOffset === 0 && rgba.byteLength === rgba.buffer.byteLength
                  ? rgba.buffer
                  : rgba.slice().buffer;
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
            },
            (err: unknown) => {
              if (!stopped) postCapturedFrameError(m.id, err);
            },
          );
          break;
        case 'setShaderDebug':
          r.setShaderDebug(m.mode, m.splitX);
          break;
        case 'setCraftState':
          r.setCraftState(m);
          break;
        case 'setSidekickState':
          dispatchWorkerSidekickState(r, m);
          break;
        case 'captureForSidekick':
          sidekickCapture.handle(m);
          break;
        case 'setPlantings':
          renderGroves.set(m);
          break;
        case 'setHullView':
          pendingHullView = m.view;
          activeHullPass?.setHullView(m.view);
          break;
        case 'probeShaderDebug':
          void Promise.resolve(r.probeShaderDebug(m.normX, m.normY)).then(
            (probe) => {
              if (!probe || stopped) return;
              post({ v: PROTOCOL_VERSION, type: 'shaderDebugProbe', ...probe });
            },
            () => {
              // Ignore probe readback errors on lost/destroyed devices.
            },
          );
          break;
        case 'snapshot':
          if (m.name === 'input') input?.receive(m);
          break;
        case 'init':
          break;
      }
    } catch (e) {
      safeObsError(e, { kind: 'render.message', type: m.type });
      if (m.type === 'captureFrame' && !stopped) postCapturedFrameError(m.id, e);
    }
  };

  const init = async (m: RenderInit): Promise<void> => {
    let r: Renderer | null = null;
    try {
      snapshotPort = m.snapshotPort ?? null;
      initObs({ thread: 'render', port: m.obs, dev: import.meta.env.DEV });
      obsReady = true;
      const initPreset = isQualityPreset(m.preset) ? m.preset : undefined;
      activeQuality = m.quality;
      activePreset = initPreset;
      pacing.setTierGpuBudgetMs(baseGpuBudgetForQuality(m.quality, initPreset));
      installWorkerErrorHooks(scope);
      callHook(() => onInitHook?.(m), 'render.onInit');
      if (stopped) {
        releaseInitResources();
        return;
      }
      const flags = new Set(
        Array.isArray(m.flags) ? m.flags.filter((f): f is string => typeof f === 'string') : [],
      );
      activeFlags = flags;
      const view = new SnapshotReader(asShared(m.snapshots?.view ?? null), {
        name: 'view',
        bytes: VIEW_SNAPSHOT_BYTES,
      });
      stopViewListen = view.listen(m.snapshotPort);
      input = new SnapshotReader(asShared(m.snapshots?.input ?? null), {
        name: 'input',
        bytes: INPUT_SNAPSHOT_BYTES,
      });
      r = new Renderer({
        canvas: m.canvas,
        flags,
        ...nextGenOptionsFromFlags(flags),
        quality: m.quality,
        ...(initPreset ? { preset: initPreset } : {}),
        outputRange: outputRangeFor(m.outputRange, m.quality, initPreset),
        view,
        input,
        onFatal: (reason) => post({ v: PROTOCOL_VERSION, type: 'fatal', reason }),
        onPasses: (passes, ring) => {
          const grounded = wireTerrainGroundSamplers(passes);
          // Never attach the verified site to a workbench/synthetic sampler.
          if (flags.has('ring-repairs') && flags.has('hero-landmarks')) {
            waterHouse.mount(passes, ring, grounded);
          }
          wireResolveTierTelemetry(passes, () => flushObs());
          activeResolve = wireResolvePacing(passes, pacing);
          activeHullPass = null;
          for (const p of passes) {
            if (
              p.name === 'hull' &&
              typeof (p as Partial<HullViewSink>).setHullView === 'function'
            ) {
              activeHullPass = p as unknown as HullViewSink;
              activeHullPass.setHullView(pendingHullView);
              break;
            }
          }
          callHook(() => onPassesHook?.(passes, ring), 'render.onPasses');
        },
      });
      // Use @arcward/light skyLightFill for non-cylinder rings; ?flags=cylinder-light-sources uses local emitters.
      r.uniforms.lightFill = flags.has(CYLINDER_LIGHT_SOURCES_FLAG)
        ? cylinderSourcesLightFill
        : skyLightFill;
      r.uniforms.hdrHeadroom = clampHdrHeadroom(m.hdrHeadroom);
      if (onSeasonLookHook) {
        const target = r;
        try {
          onSeasonLookHook({ setSeasonLook: (look) => target.setSeasonLook(look) });
        } catch (e) {
          safeObsError(e, { kind: 'render.onSeasonLook' });
        }
      }
      pendingRenderer = r;
      const gpu = await r.start();
      pendingRenderer = null;
      if (stopped) {
        safeDestroyRenderer(r);
        releaseInitResources();
        return;
      }
      renderer = r;
      const isFallbackAdapter = Boolean(
        (gpu.adapter as { isFallbackAdapter?: boolean } | undefined)?.isFallbackAdapter ??
          (gpu.adapter?.info as { isFallbackAdapter?: boolean } | undefined)?.isFallbackAdapter,
      );
      safeObsEvent('render.adapter', {
        isFallbackAdapter,
        hasShaderF16: gpu.features.includes('shader-f16'),
        hasTimestampQuery: gpu.timestamps,
      });
      post({ v: PROTOCOL_VERSION, type: 'ready', adapter: gpu.info, features: gpu.features });
    } catch (e) {
      pendingRenderer = null;
      safeDestroyRenderer(r);
      if (stopped) {
        releaseInitResources();
        return;
      }
      failed = true;
      detachMessageListener();
      const reason = e instanceof Error ? e.message : String(e);
      const pendingCaptures = early.filter(
        (msg): msg is Extract<MainToRender, { type: 'captureFrame' }> =>
          msg.type === 'captureFrame',
      );
      releaseInitResources();
      safeObsError(e, { kind: 'render.fatal' });
      for (const cap of pendingCaptures) postCapturedFrameError(cap.id, reason);
      post({ v: PROTOCOL_VERSION, type: 'fatal', reason });
      return;
    }
    for (const e of early.splice(0)) {
      if (stopped) break;
      apply(e);
    }
    if (!stopped && !running) {
      running = true;
      scheduleFrame(tick);
    }
  };

  const onMessage = (ev: MessageEvent): void => {
    if (stopped || failed) return;
    const m = ev?.data as unknown;
    if (!isMessage(m)) return;
    const msg = m as MainToRender;
    if (msg.type === 'setRing') {
      callHook(() => onRingHook?.(msg.spec), 'render.onRing');
      if (stopped || failed) return;
    }
    if (msg.type === 'init') {
      if (initializing || renderer || running) return;
      initializing = true;
      void init(msg);
    } else if (renderer) apply(msg);
    else if (msg.type === 'snapshot') input?.receive(msg);
    else enqueueEarly(msg);
  };
  scope.addEventListener('message', onMessage);

  const stopResources = (): Renderer | null => {
    if (stopped) return null;
    stopped = true;
    lastViewTick = -1;
    const target = renderer ?? pendingRenderer;
    renderer = null;
    pendingRenderer = null;
    callHook(onStopHook, 'render.onStop');
    const resolveTarget = activeResolve;
    activeResolve = null;
    try {
      resolveTarget?.setOnGpuSample(null);
    } catch {
      // Ignore pass hook teardown errors.
    }
    cancelScheduledFrame();
    detachMessageListener();
    releaseInitResources();
    sidekickCapture.reset();
    return target;
  };
  return {
    get renderer() {
      return renderer;
    },
    /** Stops drawing and releases the GPU, also if called while the device is being created. */
    stop() {
      safeDestroyRenderer(stopResources());
    },
    stopAsync() {
      stopPromise ??= safeDestroyRendererAsync(stopResources());
      return stopPromise;
    },
  };
}

function asShared(b: SharedArrayBuffer | null): SharedArrayBuffer | null {
  if (!b || typeof SharedArrayBuffer !== 'function') return null;
  return b instanceof SharedArrayBuffer ||
    Object.prototype.toString.call(b) === '[object SharedArrayBuffer]'
    ? b
    : null;
}
