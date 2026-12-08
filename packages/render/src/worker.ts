// The render worker's message handling (plan section 6, docs/design/14). The page's worker
// entry file is one line: `startRenderWorker(self as unknown as WorkerScope)`.
//
//   main -> render: init, resize, setRing, setQuality, snapshot (input copies)
//   render -> main: ready, firstFrame, fatal
import {
  INPUT_SNAPSHOT_BYTES,
  isMessage,
  type MainToRender,
  PROTOCOL_VERSION,
  type RenderInit,
  type RenderPass,
  type RenderToMain,
  type RingSpec,
  type TransferItem,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { initObs, installWorkerErrorHooks, obs } from '@arcward/obs';
import { SnapshotReader } from '@arcward/transport';
import { FRAME_INTERVAL_METRIC, FrameIntervalMeter } from './frame/interval.ts';
import { Renderer } from './frame/renderer.ts';
import { skyLightFill } from './sky/light-compat.ts';

export interface RenderWorker {
  /** Set once `init` has been handled. */
  readonly renderer: Renderer | null;
  stop(): void;
}

/** Hooks for the page's render worker entry, to wire in what the render package may not import. */
export interface RenderWorkerHooks {
  /** Called with `init` before the renderer is created, e.g. to make a job pool of `worldgen`. */
  onInit?: (init: RenderInit) => void;
  /** Called on every `setRing` from main, before the renderer sees it. */
  onRing?: (spec: RingSpec) => void;
  /** See `RendererOptions.onPasses`. */
  onPasses?: (passes: readonly RenderPass[], ring: RingSpec) => void;
}

/** Wires a worker scope to a Renderer. Call once, in the render worker's entry file. */
export function startRenderWorker(scope: WorkerScope, hooks: RenderWorkerHooks = {}): RenderWorker {
  let renderer: Renderer | null = null;
  let input: SnapshotReader | null = null;
  let running = false;
  let firstSent = false;
  let stopped = false;
  // Messages that arrive while the device is still being created are applied after it.
  const early: MainToRender[] = [];

  const post = (m: RenderToMain, transfer?: TransferItem[]): void => {
    if (transfer) scope.postMessage(m, transfer);
    else scope.postMessage(m);
  };
  const raf =
    scope.requestAnimationFrame?.bind(scope) ??
    ((cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number);

  // The time between frames: the frame rate itself, which `render.frame` (CPU time) and
  // the `gpu.*` passes cannot show (#267). Created lazily, after `initObs`.
  let interval: FrameIntervalMeter | null = null;

  const tick = (t: number): void => {
    if (stopped || !renderer) return;
    interval ??= new FrameIntervalMeter(obs.hist(FRAME_INTERVAL_METRIC));
    interval.frame(t);
    try {
      renderer.frame(t);
    } catch (e) {
      obs.error(e, { kind: 'render.frame' });
    }
    if (!firstSent && renderer.firstFrameMs >= 0) {
      firstSent = true;
      post({ v: PROTOCOL_VERSION, type: 'firstFrame', ms: Math.round(renderer.firstFrameMs) });
    }
    raf(tick);
  };

  const apply = (m: MainToRender): void => {
    const r = renderer;
    if (!r) return;
    switch (m.type) {
      case 'resize':
        r.resize(m.width, m.height, m.dpr);
        break;
      case 'setRing':
        r.uniforms.artificialRepairs = 0;
        r.setRing(m.spec);
        break;
      case 'setArtificialRepairs':
        r.uniforms.artificialRepairs = m.repairedMask >>> 0;
        break;
      case 'setQuality':
        r.setQuality(m.quality);
        break;
      case 'captureFrame':
        void r
          .captureOneShot({
            ...(m.scale !== undefined ? { scale: m.scale } : {}),
            ...(m.maxDim !== undefined ? { maxDim: m.maxDim } : {}),
          })
          .then(
            ({ width, height, rgba }) => {
              if (stopped) return;
              const buf = rgba.buffer;
              post(
                { v: PROTOCOL_VERSION, type: 'capturedFrame', id: m.id, width, height, rgba: buf },
                [buf],
              );
            },
            (err: unknown) => {
              if (stopped) return;
              const error = err instanceof Error ? err.message : String(err);
              post({
                v: PROTOCOL_VERSION,
                type: 'capturedFrame',
                id: m.id,
                width: 0,
                height: 0,
                rgba: null,
                error,
              });
            },
          );
        break;
      case 'setShaderDebug':
        r.setShaderDebug(m.mode, m.splitX);
        break;
      case 'probeShaderDebug':
        void r.probeShaderDebug(m.normX, m.normY).then((probe) => {
          if (!probe || stopped) return;
          post({ v: PROTOCOL_VERSION, type: 'shaderDebugProbe', ...probe });
        });
        break;
      case 'snapshot':
        if (m.name === 'input') input?.receive(m);
        break;
      case 'init':
        break;
    }
  };

  const init = async (m: RenderInit): Promise<void> => {
    initObs({ thread: 'render', port: m.obs, dev: import.meta.env.DEV });
    installWorkerErrorHooks(scope);
    try {
      hooks.onInit?.(m);
    } catch (e) {
      obs.error(e, { kind: 'render.onInit' });
    }
    const flags = new Set(m.flags);
    const view = new SnapshotReader(asShared(m.snapshots.view), {
      name: 'view',
      bytes: VIEW_SNAPSHOT_BYTES,
    });
    view.listen(m.snapshotPort);
    input = new SnapshotReader(asShared(m.snapshots.input), {
      name: 'input',
      bytes: INPUT_SNAPSHOT_BYTES,
    });
    const r = new Renderer({
      canvas: m.canvas,
      flags,
      quality: m.quality,
      view,
      input,
      onFatal: (reason) => post({ v: PROTOCOL_VERSION, type: 'fatal', reason }),
      ...(hooks.onPasses ? { onPasses: hooks.onPasses } : {}),
    });
    // The game's light: star, shadow squares, orbit or artificial light from @arcward/light,
    // as in the sky and atmosphere workbenches. Without it every pass saw a fixed overhead
    // star, so terrain stayed in full daylight at night.
    r.uniforms.lightFill = skyLightFill;
    try {
      const gpu = await r.start();
      if (stopped) {
        r.destroy();
        return;
      }
      renderer = r;
      post({ v: PROTOCOL_VERSION, type: 'ready', adapter: gpu.info, features: gpu.features });
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      obs.error(e, { kind: 'render.fatal' });
      post({ v: PROTOCOL_VERSION, type: 'fatal', reason });
      return;
    }
    for (const e of early.splice(0)) apply(e);
    if (!running) {
      running = true;
      raf(tick);
    }
  };

  scope.addEventListener('message', (ev: MessageEvent) => {
    const m = ev.data as unknown;
    if (!isMessage(m)) return;
    const msg = m as MainToRender;
    if (msg.type === 'setRing') {
      try {
        hooks.onRing?.(msg.spec);
      } catch (e) {
        obs.error(e, { kind: 'render.onRing' });
      }
    }
    if (msg.type === 'init') {
      if (renderer || running) return;
      void init(msg);
    } else if (renderer) apply(msg);
    else if (msg.type === 'snapshot') input?.receive(msg);
    else early.push(msg);
  });

  return {
    get renderer() {
      return renderer;
    },
    /** Stops drawing and releases the GPU, also if called while the device is being created. */
    stop() {
      stopped = true;
      renderer?.destroy();
      renderer = null;
    },
  };
}

function asShared(b: SharedArrayBuffer | null): SharedArrayBuffer | null {
  return b && typeof SharedArrayBuffer === 'function' && b instanceof SharedArrayBuffer ? b : null;
}
