// Steady-state zero-allocation per-frame execution: snapshots, uniforms, coalesced encode, and submit.
import {
  FRAME_UNIFORMS_BYTES,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  QUALITY_PRESET_SETTINGS,
  type RenderPass,
  readInput,
  readView,
  SIM_TICK_MS,
} from '@arcward/core';
import { nowEpoch, obs } from '@arcward/obs';
import {
  beginPostPassContext,
  clearPostOverlayContext,
  encodeFallbackToneMap,
  endPostPassContext,
  type FrameHookPass,
  finishPostOverlayFrame,
  hasPostOverlayPass,
  prepassCanEncode,
  resolveInternalSize,
  syncPostOverlayContextForPass,
} from './hifi-hooks.ts';
import type { MicroEcologyPassControl } from './micro-ecology-director.ts';
import { CanvasOutput } from './output.ts';
import { publishSceneWorkloadGauges } from './pass-targets.ts';
import {
  dropRendererPass,
  ensureRendererSlots,
  mountAdditionalRendererPassesTracked,
  notifyPassesResetHistory,
} from './renderer-passes.ts';
import {
  DEFAULT_FRAME_MS,
  type FramePassGate,
  MAX_FRAME_DELTA_MS,
  OPAQUE_SKY_COALESCE_START_ORDER,
  type RendererState,
} from './renderer-shared.ts';
import { interpolateView, tickAlpha, updateOrigin } from './view.ts';

/** Executes one complete rendered frame with zero steady-state CPU heap allocations. */
export function executeRendererFrame(
  state: RendererState,
  nowMs: number,
  markDeviceLost: (device: GPUDevice, info: GPUDeviceLostInfo, source: string) => void,
): void {
  const gpu = state.gpu;
  const out = state.out;
  const uniforms = state.uniformBuffer;
  const toneMap = state.toneMap;
  const timer = state.timer;
  if (state.destroyed || !gpu || !out || !uniforms || !toneMap || !timer || state.encoding) {
    return;
  }
  if (state.lostDevice === gpu.device) return;
  if (out instanceof CanvasOutput) {
    const range =
      state.wantedRange === 'extended' && state.postPassIndex >= 0 ? 'extended' : 'standard';
    if (out.requestedRange !== range) out.setOutputRange(range);
  }
  const frameTexture =
    typeof out.acquireCurrent === 'function' ? out.acquireCurrent() : out.current();
  if (!frameTexture) return;
  const device = gpu.device;
  const h = state.hist;
  obs.frame();
  const t0 = performance.now();
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : t0;

  const rawDeltaMs = Number.isFinite(state.lastFrameNowMs)
    ? safeNowMs - state.lastFrameNowMs
    : DEFAULT_FRAME_MS;
  const rafDeltaMs =
    rawDeltaMs > 0 && rawDeltaMs <= MAX_FRAME_DELTA_MS ? rawDeltaMs : DEFAULT_FRAME_MS;
  state.lastFrameNowMs = safeNowMs;

  // 1. Snapshots.
  const view = state.opts.view;
  if (view?.read(readView, state.stage)) {
    const s = state.snap;
    state.snap = state.stage;
    state.stage = s;
    if (state.snap.tick !== state.lastTick) {
      state.lastTick = state.snap.tick;
      state.tickArrivalMs = safeNowMs;
    }
  }
  const input = state.opts.input;
  const haveInput = !!input && input.sequence() !== 0 && input.read(readInput, state.input);
  const t1 = performance.now();

  // 2. Dynamic resolution, jitter, camera, origin, uniforms.
  const ring = state.ring;
  const qualityLevel = QUALITY_LEVEL_OF[state.quality];
  const activePreset = state.preset;
  const tierSettings = QUALITY_PRESET_SETTINGS[activePreset];
  const activeHooks = state.explicitFrameHooks ?? state.passFrameHooks;
  activeHooks?.setQualityPreset?.(activePreset);
  const gpuMs = state.latestGpuTotalMs;
  if (gpuMs >= 0) {
    state.latestGpuTotalMs = -1;
    activeHooks?.gpuSample?.(gpuMs);
  }

  const outputWidth = Number.isFinite(out.width) && out.width >= 1 ? Math.floor(out.width) : 1;
  const outputHeight = Number.isFinite(out.height) && out.height >= 1 ? Math.floor(out.height) : 1;
  const maxDim = device.limits.maxTextureDimension2D;
  resolveInternalSize(
    outputWidth,
    outputHeight,
    qualityLevel,
    ring ? activeHooks : null,
    rafDeltaMs,
    maxDim,
    state.internalSize,
    state.capInternalPixels,
    tierSettings,
  );
  const width = state.internalSize[0] as number;
  const height = state.internalSize[1] as number;
  if (
    outputWidth !== state.obsOutW ||
    outputHeight !== state.obsOutH ||
    width !== state.obsIntW ||
    height !== state.obsIntH ||
    qualityLevel !== state.obsQuality ||
    state.capInternalPixels !== state.obsCap
  ) {
    state.obsOutW = outputWidth;
    state.obsOutH = outputHeight;
    state.obsIntW = width;
    state.obsIntH = height;
    state.obsQuality = qualityLevel;
    state.obsCap = state.capInternalPixels;
    obs.event('render.size', {
      ow: outputWidth,
      oh: outputHeight,
      iw: width,
      ih: height,
      quality: qualityLevel,
      cap: state.capInternalPixels,
    });
  }

  let jitterX = 0;
  let jitterY = 0;
  if (ring && activeHooks?.jitter && tierSettings.taa) {
    state.jitterScratch[0] = 0;
    state.jitterScratch[1] = 0;
    activeHooks.jitter(state.stats.frames, width, height, qualityLevel, state.jitterScratch);
    const rawJx = state.jitterScratch[0] as number;
    const rawJy = state.jitterScratch[1] as number;
    jitterX = Number.isFinite(rawJx) ? rawJx : 0;
    jitterY = Number.isFinite(rawJy) ? rawJy : 0;
  }

  if (ring) {
    const epoch = nowEpoch();
    const stamped = Math.abs(epoch - state.snap.tickTimeMs) < 1000;
    const alpha = stamped
      ? tickAlpha(epoch, state.snap.tickTimeMs, SIM_TICK_MS)
      : tickAlpha(safeNowMs, state.tickArrivalMs, SIM_TICK_MS);
    interpolateView(state.snap, state.input, haveInput, alpha, ring.circumferenceM, state.view);
    if (updateOrigin(state.origin, state.view, ring.circumferenceM, state.toCamera)) {
      state.stats.rebases++;
      obs.count('render.rebase', 1);
    }
  } else {
    interpolateView(state.snap, state.input, haveInput, 1, 1 << 30, state.view);
    state.toCamera.fill(0);
  }

  const ui = state.uniformInputs;
  ui.ring = ring;
  ui.width = width;
  ui.height = height;
  ui.outputWidth = outputWidth;
  ui.outputHeight = outputHeight;
  ui.jitterX = jitterX;
  ui.jitterY = jitterY;
  ui.frameIndex = state.stats.frames;
  ui.cloudShadow = undefined;
  ui.artDials = state.artDials;
  ui.season = state.seasonLook;
  ui.resetHistory = state.pendingHistoryReset;
  // Subtle banking-coupled chase-camera roll (~17% of full vehicle bank, 0 under reducedMotion/dismount).
  let targetCamRoll = 0;
  if (
    ring &&
    !state.pendingHistoryReset &&
    state.hasCraftState &&
    state.craftState.mounted &&
    !state.craftState.reducedMotion &&
    (state.craftState.tier === 'flycycle' || state.craftState.tier === 'ship')
  ) {
    const rawRoll = Number.isFinite(state.craftState.rollRad) ? state.craftState.rollRad : 0;
    const rollScale = state.craftState.tier === 'ship' ? 0.78 : 0.56;
    targetCamRoll = Math.max(-0.2, Math.min(0.2, rawRoll * rollScale));
  }
  if (state.pendingHistoryReset || !ring) {
    state.cameraRollRad = 0;
  } else {
    const rollAlpha = 1 - Math.exp(-7.5 * (rafDeltaMs * 0.001));
    state.cameraRollRad += (targetCamRoll - state.cameraRollRad) * rollAlpha;
    if (Math.abs(state.cameraRollRad) < 1e-4 && Math.abs(targetCamRoll) < 1e-4) {
      state.cameraRollRad = 0;
    }
  }
  ui.rollRad = state.cameraRollRad;
  let sideChanged = false;
  let activeGate: FramePassGate | null = null;
  const gatePass = state.frameGatePass;
  if (ring && gatePass) {
    try {
      sideChanged = gatePass.gate.setOutside(gatePass.outside, state.passes);
      if (sideChanged) {
        state.uniforms.resetHistory();
        ui.resetHistory = true;
      }
      if (gatePass.gate.outside) activeGate = gatePass.gate;
    } catch (e) {
      dropRendererPass(state, gatePass, e, 'frameGate');
    }
  }
  if (ring) {
    const passes = state.passes;
    for (let i = 0; i < passes.length; i++) {
      const p = passes[i] as FrameHookPass;
      if (!p.prepareFrameUniforms) continue;
      if (activeGate && !activeGate.shouldEncode(p)) continue;
      try {
        p.prepareFrameUniforms(ring, state.view, state.view.timeS, state.quality, ui);
      } catch (e) {
        dropRendererPass(state, p, e, 'prepareFrameUniforms');
        activeGate = state.frameGatePass?.gate.outside ? state.frameGatePass.gate : null;
        i--;
      }
    }
  }
  const data = state.uniforms.write(ui);
  const shouldResetHistory = state.pendingHistoryReset || state.uniforms.teleported;
  state.pendingHistoryReset = false;
  if (shouldResetHistory && !sideChanged) {
    notifyPassesResetHistory(state);
  }
  device.queue.writeBuffer(uniforms, 0, data.buffer, data.byteOffset, FRAME_UNIFORMS_BYTES);
  const t2 = performance.now();

  // 3. Encode.
  state.targets.ensure(device, width, height);
  const targets = state.targets;
  const ctx = state.ctx;
  ctx.device = device;
  ctx.colorView = targets.colorView as GPUTextureView;
  ctx.depthView = targets.depthView as GPUTextureView;
  ctx.frameUniforms = uniforms;
  ctx.origin.absS = state.origin.ts0 * 64 + state.origin.s;
  ctx.origin.u = state.origin.u;
  ctx.origin.h = state.origin.h;
  ctx.timeS = state.view.timeS;
  ctx.quality = state.quality;
  ctx.width = width;
  ctx.height = height;
  ctx.passes = state.passes;
  ctx.prepassRan = false;
  ctx.frameSeq = ++state.frameSeq;
  ctx.resolvedHistory = false;
  ctx.dtS = rafDeltaMs / 1000;
  ctx.outputView = undefined;
  ctx.outputTexture = undefined;
  ctx.outputFormat = out.format;
  ctx.outputRange = out.effectiveRange;
  ctx.postToneMapHooks = undefined;
  ctx.postToneMapHooksRan = false;
  ctx.artDials = state.uniforms.artDials;
  ctx.preset = activePreset;
  ctx.tierSettings = tierSettings;

  if (state.hifiActive) {
    state.hifiTargets.ensure(device, qualityLevel, width, height, outputWidth, outputHeight);
    state.hifiTargets.frame.sceneColorTexture = targets.color ?? undefined;
    state.hifiTargets.frame.sceneDepthTexture = targets.depth ?? undefined;
    ctx.targets = state.hifiTargets.frame;
  } else {
    ctx.targets = undefined;
  }

  state.encoding = true;
  let encoder: GPUCommandEncoder;
  let postEncoded = false;
  let timerResolved = false;
  try {
    encoder = device.createCommandEncoder();
    const passEncoder = timer.begin(encoder);
    const coalescer = state.coalescer;
    ctx.encoder = coalescer.begin(passEncoder, ctx.colorView, ctx.depthView);
    ctx.sharedColorPass = undefined;
    encoder.beginRenderPass(targets.clear).end();
    const runFallback = (runHooks: boolean): void => {
      encodeFallbackToneMap(
        toneMap,
        passEncoder,
        ctx,
        frameTexture,
        out.format === state.format,
        state.hooks,
        runHooks,
      );
      postEncoded = true;
    };
    if (ring) {
      ctx.ring = ring;
      const passes = state.passes;
      if (state.firstFrameMs >= 0 && !state.initPassesInFlight) {
        const pending = state.ecology.frame(ctx, passes, ensureRendererSlots(state));
        if (pending) {
          mountAdditionalRendererPassesTracked(
            state,
            pending,
            ring,
            state.setupGen,
            state.reconcileGen,
            markDeviceLost,
          );
        }
      }
      if (shouldResetHistory || sideChanged) state.nextGen.resetHiZ(passes);
      state.nextGen.prepareFrame(device, passEncoder, ctx, width, height, passes);
      for (let i = 0; i < passes.length; i++) {
        const p = passes[i] as FrameHookPass;
        if (!p.prepareShadows) continue;
        if (activeGate && !activeGate.shouldEncode(p)) continue;
        timer.beginSegment(i);
        try {
          p.prepareShadows(ctx);
        } catch (e) {
          coalescer.abandon();
          timer.abort();
          dropRendererPass(state, p, e, 'prepareShadows');
          return;
        }
      }
      state.nextGen.afterPrepareShadows(ctx, passes);
      const postIdx = state.postPassIndex;
      const hasPostOverlay = hasPostOverlayPass(passes);
      let hidUnpopulatedMotion = false;
      let ranPreComposite = false;
      for (let i = 0; i < passes.length; i++) {
        const p = passes[i] as RenderPass;
        if (activeGate && !activeGate.shouldEncode(p)) continue;
        if (!ranPreComposite && p.order >= PASS_ORDER.water) {
          ranPreComposite = true;
          coalescer.flush();
          coalescer.setEligible(false);
          ctx.sharedColorPass = undefined;
          for (let j = i; j < passes.length; j++) {
            const cp = passes[j] as FrameHookPass;
            if (!cp.preparePreComposite) continue;
            if (activeGate && !activeGate.shouldEncode(cp)) continue;
            timer.beginSegment(j);
            try {
              cp.preparePreComposite(ctx);
            } catch (e) {
              coalescer.abandon();
              timer.abort();
              dropRendererPass(state, cp, e, 'preparePreComposite');
              return;
            }
          }
        }
        if (
          !hidUnpopulatedMotion &&
          state.hifiActive &&
          !ctx.prepassRan &&
          ctx.targets &&
          p.order > PASS_ORDER.prepass
        ) {
          ctx.targets.views.motion = undefined;
          hidUnpopulatedMotion = true;
        }
        const coalesceHere =
          (p.order >= OPAQUE_SKY_COALESCE_START_ORDER && p.order < PASS_ORDER.sceneCopy) ||
          (p.order >= PASS_ORDER.water && p.order < PASS_ORDER.resolve);
        if (!coalesceHere) state.nextGen.flushColor(coalescer, ctx, passes, p.order);
        coalescer.setEligible(coalesceHere);
        ctx.sharedColorPass = coalesceHere ? coalescer.currentSharedPass() : undefined;
        if (i === postIdx) {
          beginPostPassContext(ctx, frameTexture, hasPostOverlay, state.hooks);
        } else {
          if (!postEncoded && postIdx < 0 && p.order > PASS_ORDER.post) {
            timer.beginSegment(passes.length);
            runFallback(p.order >= PASS_ORDER.debug);
          }
          syncPostOverlayContextForPass(ctx, p.order, postEncoded, state.hooks, passEncoder);
        }
        if (p.order === PASS_ORDER.prepass && prepassCanEncode(ctx)) {
          for (let j = 0; j < passes.length; j++) {
            const pp = passes[j] as FrameHookPass & MicroEcologyPassControl;
            const ecologyDepth = pp.prepass && pp.setSerenityGain;
            if (pp === p || (!pp.preparePrepass && !ecologyDepth)) continue;
            if (activeGate && !activeGate.shouldEncode(pp)) continue;
            timer.beginSegment(j);
            try {
              if (ecologyDepth) state.ecology.allow(pp);
              pp.preparePrepass?.(ctx);
            } catch (e) {
              coalescer.abandon();
              timer.abort();
              dropRendererPass(state, pp, e, 'preparePrepass');
              return;
            }
          }
          ctx.prepassPreparedSeq = ctx.frameSeq;
        }
        timer.beginSegment(i);
        coalescer.setActivePassName(p.name);
        try {
          if (state.ecology.allow(p)) p.encode(ctx);
        } catch (e) {
          coalescer.abandon();
          timer.abort();
          dropRendererPass(state, p, e, 'encode');
          return;
        }
        if (p.order === PASS_ORDER.resolve && state.hifiActive) {
          ctx.resolvedHistory = true;
        }
        state.nextGen.afterPass(device, passEncoder, p, ctx, coalescer, passes);
        if (i === postIdx && ctx.outputTexture && ctx.outputView) {
          coalescer.flush();
          endPostPassContext(ctx, hasPostOverlay, state.hooks, passEncoder);
          postEncoded = true;
        }
      }
      finishPostOverlayFrame(state.hooks, ctx, passEncoder, postEncoded);
      coalescer.setActivePassName('');
      coalescer.flush();
      state.coalesceTelemetry.update(coalescer, state.stats.frames, state.stats);
      coalescer.setEligible(false);
      ctx.sharedColorPass = undefined;
      if (!postEncoded) timer.beginSegment(passes.length);
    } else {
      timer.beginSegment(0);
    }
    if (!postEncoded) runFallback(true);
    timer.endSegment();
    timer.resolve(encoder);
    timerResolved = true;
  } finally {
    if (!timerResolved) timer.abort();
    state.coalescer.abandon();
    ctx.sharedColorPass = undefined;
    clearPostOverlayContext(ctx);
    state.nextGen.finishFrame(ctx);
    ctx.postToneMapHooks = undefined;
    state.encoding = false;
  }
  const t3 = performance.now();

  // 4. Submit.
  try {
    state.commands[0] = encoder.finish();
    device.queue.submit(state.commands);
    out.endFrameGuard?.();
  } catch (e) {
    timer.abort();
    throw e;
  }
  timer.afterSubmit();
  if (ctx.resolvedHistory && state.hifiActive) {
    state.hifiTargets.swapHistory();
  }
  const t4 = performance.now();

  h.read.add(t1 - t0);
  h.uniforms.add(t2 - t1);
  h.encode.add(t3 - t2);
  h.submit.add(t4 - t3);
  h.frame.add(t4 - t0);
  state.stats.lastCpuMs = t4 - t0;
  state.stats.internalWidth = width;
  state.stats.internalHeight = height;
  state.stats.outputWidth = outputWidth;
  state.stats.outputHeight = outputHeight;
  state.stats.frames++;
  if (state.stats.frames === 1 || state.stats.frames % 60 === 0) {
    publishSceneWorkloadGauges(state.passes);
  }
  if (state.firstFrameMs < 0) state.firstFrameMs = t4 - state.startMs;
  if (ring) state.bootStages.scheduleAfterFrame1();
}
