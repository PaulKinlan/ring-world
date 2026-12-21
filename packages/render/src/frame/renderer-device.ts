// WebGPU device setup, loss detection/recovery retry loop, and synchronous/async teardown.
import { FRAME_UNIFORMS_BYTES } from '@arcward/core';
import { gpuErrorScope, obs } from '@arcward/obs';
import {
  createGpu,
  DEVICE_DESTROY_WAIT_MS,
  destroyDeviceAndAwaitLost,
  type Gpu,
  isDeviceLossError,
  NoWebGpuError,
} from '../device/device.ts';
import { GpuTimer } from '../device/gpu-timer.ts';
import { partitionBootSlots, preloadPassSlots } from './boot-stages.ts';
import { CanvasOutput, type Output, TextureOutput } from './output.ts';
import {
  candidateRendererSlots,
  guardRendererPass,
  startInitRendererPasses,
} from './renderer-passes.ts';
import {
  DEFAULT_RECOVERY_RETRY_DELAYS_MS,
  formatRecreateFailure,
  MAX_RECOVERIES,
  type RendererState,
} from './renderer-shared.ts';
import { ToneMap } from './tonemap.ts';

function trackDestroyGpuDevice(state: RendererState, device: GPUDevice | null | undefined): void {
  if (!device) return;
  state.pendingDeviceLost.push(destroyDeviceAndAwaitLost(device));
}

/** Destroys GPU targets, uniform buffer, output, passes, and resets frame context. */
function teardownRendererGpuState(state: RendererState): void {
  state.coalescer.abandon();
  state.coalesceTelemetry.reset(state.stats);
  state.nextGen.finishFrame(state.ctx);
  state.nextGen.teardown();
  state.ctx.sharedColorPass = undefined;
  state.ctx.encoder = undefined as unknown as GPUCommandEncoder;
  state.ctx.colorView = undefined as unknown as GPUTextureView;
  state.ctx.depthView = undefined as unknown as GPUTextureView;
  state.ctx.frameUniforms = undefined as unknown as GPUBuffer;
  state.ctx.device = undefined as unknown as GPUDevice;
  state.ctx.targets = undefined;
  state.ctx.outputView = undefined;
  state.ctx.outputTexture = undefined;
  state.ctx.postToneMapHooks = undefined;
  state.reconcileGen++;
  state.initPassesInFlight = false;
  state.initPassesPromise = null;
  state.bootStages.cancelPending();
  for (const p of state.passes) guardRendererPass(state, p, () => p.destroy(), 'destroy');
  state.passes = [];
  state.mountedSlots.clear();
  state.droppedSlots.clear();
  if (state.slots) {
    for (const s of state.slots) {
      if (s.module === null) s.loadPromise = null;
    }
  }
  state.ctx.passes = state.passes;
  state.stats.passes = [];
  state.passFrameHooks = null;
  state.hasResolvePass = false;
  state.postPassIndex = -1;
  state.frameGatePass = null;
  state.latestGpuTotalMs = -1;
  state.obsOutW = -1;
  state.obsOutH = -1;
  state.obsIntW = -1;
  state.obsIntH = -1;
  state.obsQuality = '';
  const timer = state.timer;
  state.timer = null;
  try {
    timer?.destroy();
  } catch {
    // Ignore timer cleanup errors during teardown.
  }
  try {
    state.hifiTargets.destroy();
  } catch {
    // Ignore hifi target cleanup errors during teardown.
  }
  try {
    state.targets.destroy();
  } catch {
    // Ignore scene target cleanup errors during teardown.
  }
  const uniformBuffer = state.uniformBuffer;
  state.uniformBuffer = null;
  try {
    uniformBuffer?.destroy();
  } catch {
    // Ignore uniform buffer cleanup errors during teardown.
  }
  state.toneMap = null;
  const out = state.out;
  state.out = null;
  try {
    out?.destroy();
  } catch {
    // Ignore output cleanup errors during teardown.
  }
  state.uniforms.resetHistory();
}

function sleepRecovery(state: RendererState, delayMs: number, token: number): Promise<boolean> {
  if (state.destroyed || state.recoveryToken !== token) return Promise.resolve(false);
  if (delayMs <= 0) {
    return Promise.resolve(!state.destroyed && state.recoveryToken === token);
  }
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (state.cancelRecoveryWait === cancel) state.cancelRecoveryWait = null;
      resolve(ok);
    };
    const cancel = (): void => finish(false);
    const timer = setTimeout(
      () => finish(!state.destroyed && state.recoveryToken === token),
      delayMs,
    );
    state.cancelRecoveryWait = cancel;
  });
}

async function onDeviceLost(
  state: RendererState,
  device: GPUDevice,
  info: GPUDeviceLostInfo,
): Promise<void> {
  if (state.destroyed || state.gpu?.device !== device) return;
  const token = ++state.recoveryToken;
  teardownRendererGpuState(state);
  state.gpu = null;
  // Chromium can report only 'destroyed' on replacement devices after an instance
  // loss. Keep the original detail local to onFatal, not in telemetry (#7407).
  const loss = `${info.reason} ${info.message}`.trimEnd();
  state.firstDeviceLoss ??= loss;
  if (state.stats.recoveries >= MAX_RECOVERIES) {
    const detail =
      state.firstDeviceLoss === loss
        ? `last: ${loss}`
        : `first: ${state.firstDeviceLoss} (last: ${loss})`;
    const reason = `GPU device lost ${state.stats.recoveries + 1} times; ${detail}`;
    obs.error('GPU device loss recovery limit reached', { kind: 'render.fatal' });
    state.opts.onFatal?.(reason);
    return;
  }
  state.stats.recoveries++;
  const t0 = performance.now();
  const retryDelays = state.opts.recoveryRetryDelaysMs ?? DEFAULT_RECOVERY_RETRY_DELAYS_MS;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    if (attempt > 0) {
      const ok = await sleepRecovery(state, retryDelays[attempt - 1] ?? 0, token);
      if (!ok) return;
    }
    if (state.destroyed || state.recoveryToken !== token) return;
    try {
      await setupRendererGpu(state);
      if (state.destroyed || state.recoveryToken !== token) return;
      obs.event('gpu.recovered', {
        attempt: state.stats.recoveries,
        retries: attempt,
        reason: info.reason,
        ms: Math.round(performance.now() - t0),
      });
      return;
    } catch (e) {
      lastError = e;
      if (state.destroyed || state.recoveryToken !== token) return;
      if (e instanceof NoWebGpuError && /WebGPU is not available/i.test(e.message)) {
        break;
      }
    }
  }
  if (state.destroyed || state.recoveryToken !== token) return;
  const reason = formatRecreateFailure(lastError, info);
  obs.error('GPU device recovery failed', { kind: 'render.fatal' });
  state.opts.onFatal?.(reason);
}

/** Latches device loss once and triggers bounded GPU recovery. */
export function markRendererDeviceLost(
  state: RendererState,
  device: GPUDevice,
  info: GPUDeviceLostInfo,
  source: string,
): void {
  if (state.lostDevice === device) return;
  state.lostDevice = device;
  if (source !== 'lost' && !state.destroyed && state.gpu?.device === device) {
    obs.event('render.device-loss-detected', { source });
  }
  void onDeviceLost(state, device, info);
}

async function runSetup(state: RendererState): Promise<Gpu> {
  const gen = ++state.setupGen;
  const { stage1 } = partitionBootSlots(
    candidateRendererSlots(state, state.ring),
    state.twoStageBoot,
  );
  preloadPassSlots(stage1.filter((s) => s.load !== null));
  let gpu: Gpu;
  try {
    gpu = await createGpu(state.opts.gpu ?? globalThis.navigator?.gpu, {
      featureLevel: state.opts.featureLevel ?? 'core',
    });
  } catch (e) {
    // Mark browser setup errors so the worker keeps their driver text local.
    if (e instanceof NoWebGpuError) throw e;
    throw new NoWebGpuError(e instanceof Error ? e.message : String(e));
  }
  if (state.destroyed) {
    trackDestroyGpuDevice(state, gpu.device);
    throw new Error('renderer destroyed during start');
  }
  const device = gpu.device;
  let out: Output | null = null;
  let uniformBuffer: GPUBuffer | null = null;
  let toneMap: ToneMap | null = null;
  let timer: GpuTimer | null = null;
  try {
    const navGpu = state.opts.gpu ?? globalThis.navigator?.gpu;
    const canvas = state.opts.canvas;
    if (canvas) {
      try {
        if (!navGpu) throw new Error('WebGPU is not available');
        out = new CanvasOutput(
          canvas,
          device,
          navGpu.getPreferredCanvasFormat(),
          !!state.opts.readable,
        );
      } catch (e) {
        throw new NoWebGpuError(e instanceof Error ? e.message : String(e));
      }
      if (state.width > 0 && state.height > 0) out.resize(state.width, state.height);
    } else {
      out = new TextureOutput(device, state.width, state.height);
    }
    const format = out.format;
    const bufUniform = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
    const bufCopyDst = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
    uniformBuffer = device.createBuffer({
      label: 'frame uniforms',
      size: FRAME_UNIFORMS_BYTES,
      usage: bufUniform | bufCopyDst,
    });
    toneMap = gpuErrorScope(
      device,
      'tonemap',
      () => new ToneMap(device, format, uniformBuffer as GPUBuffer),
    );
    timer = new GpuTimer(device, gpu.timestamps, (totalMs) => {
      state.latestGpuTotalMs = totalMs;
    });
    timer.setSegments(['tonemap']);
    state.format = format;
    state.uniformBuffer = uniformBuffer;
    state.toneMap = toneMap;
    state.timer = timer;
    state.latestGpuTotalMs = -1;
    state.out = out;
    state.gpu = gpu;
    device.lost.then((info) => markRendererDeviceLost(state, device, info, 'lost'));
    if (typeof device.addEventListener === 'function') {
      device.addEventListener('uncapturederror', (ev) => {
        const err = (ev as GPUUncapturedErrorEvent)?.error;
        if (!isDeviceLossError(err)) return;
        markRendererDeviceLost(
          state,
          device,
          { reason: 'unknown', message: String(err?.message ?? '') } as GPUDeviceLostInfo,
          'uncaptured',
        );
      });
    }
    state.uniforms.resetHistory();
    state.opts.onDevice?.(gpu);
    if (state.ring) {
      await startInitRendererPasses(state, gen, (d, info, src) =>
        markRendererDeviceLost(state, d, info, src),
      );
    }
    if (state.destroyed) {
      throw new Error('renderer destroyed during start');
    }
    if (state.setupGen !== gen && state.gpu) {
      return state.gpu;
    }
  } catch (e) {
    if (state.setupGen === gen) {
      const owned = !state.destroyed || state.gpu === gpu;
      if (state.gpu === gpu) state.gpu = null;
      if (owned) {
        const activeTimer = state.timer ?? timer;
        state.timer = null;
        try {
          activeTimer?.destroy();
        } catch {}
        const activeUniforms = state.uniformBuffer ?? uniformBuffer;
        state.uniformBuffer = null;
        try {
          activeUniforms?.destroy();
        } catch {}
        const activeOut = state.out ?? out;
        state.out = null;
        try {
          activeOut?.destroy();
        } catch {}
        try {
          teardownRendererGpuState(state);
        } catch {}
        trackDestroyGpuDevice(state, device);
      }
    } else if (state.gpu !== gpu) {
      trackDestroyGpuDevice(state, device);
    }
    throw e;
  }
  return gpu;
}

/** Creates and initializes the WebGPU device, output target, uniforms, and active passes. */
export function setupRendererGpu(state: RendererState): Promise<Gpu> {
  const p = runSetup(state).finally(() => {
    if (state.setupPromise === p) state.setupPromise = null;
  });
  state.setupPromise = p;
  return p;
}

/** Tears down renderer resources synchronously on `destroy()`. */
export function destroyRendererSync(state: RendererState): void {
  if (state.destroyed) return;
  state.destroyed = true;
  state.sidekick.clear();
  state.ecology.destroy();
  state.recoveryToken++;
  state.cancelRecoveryWait?.();
  const gpu = state.gpu;
  state.gpu = null;
  try {
    teardownRendererGpuState(state);
  } finally {
    trackDestroyGpuDevice(state, gpu?.device);
  }
}

/** Destroys the renderer and waits boundedly for in-flight setup and device loss promises. */
export async function destroyRendererAsync(state: RendererState): Promise<void> {
  destroyRendererSync(state);
  const setup = state.setupPromise;
  if (setup) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        setup.then(
          () => {},
          () => {},
        ),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, DEVICE_DESTROY_WAIT_MS);
          (timer as { unref?: () => void }).unref?.();
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  while (state.pendingDeviceLost.length > 0) {
    await Promise.all(state.pendingDeviceLost.splice(0));
  }
}
