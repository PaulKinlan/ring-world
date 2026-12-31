// Pass slot discovery, two-stage concurrent init, ring reconciliation, flag/state sync, and fault guards.
import { PASS_ORDER, type RenderPass, type RingSpec } from '@arcward/core';
import { gpuClass, gpuErrorScope, obs } from '@arcward/obs';
import { compatDepthCopyEntry, selectCompatSlots } from '../compat-level/index.ts';
import { isDeviceLossError } from '../device/device.ts';
import { MAX_SEGMENTS } from '../device/gpu-timer.ts';
import {
  emitStageInitTelemetry,
  loadPassSlot,
  type PassSlot,
  partitionBootSlots,
  partitionStage1Slots,
  preloadPassSlots,
  type StageInitLabel,
} from './boot-stages.ts';
import {
  type FrameHookPass,
  findFrameHooks,
  needsHifiTargets,
  sortPassesInOrder,
} from './hifi-hooks.ts';
import { isPassEnabled, type PassModule } from './pass-filter.ts';
import {
  applyCraftStateToPasses,
  applyRenderFlagsToPasses,
  applyShaderDebugToPasses,
} from './pass-targets.ts';
import { discoverLazyPasses, lazySlot } from './passes-lazy.ts';
import { isFrameGatePass, PASS_INIT_CONCURRENCY, type RendererState } from './renderer-shared.ts';

/** Ensures lazy pass slot list has been discovered/populated once. */
export function ensureRendererSlots(state: RendererState): readonly PassSlot[] {
  if (!state.slots) {
    const slots: PassSlot[] = discoverLazyPasses().map(lazySlot);
    // A compatibility device copies scene depth for the passes that read it (#7358, #7359).
    if (state.opts.featureLevel === 'compatibility') slots.push(lazySlot(compatDepthCopyEntry()));
    state.slots = slots;
  }
  return state.slots;
}

/** Filters registered pass slots active for the current flags and ring spec. */
export function candidateRendererSlots(state: RendererState, ring: RingSpec | null): PassSlot[] {
  const all = ensureRendererSlots(state);
  const flags = state.ecology.flags;
  // Only a renderer asked for the compatibility level selects its list; a device is a
  // compatibility device only when that level was asked for, except in the audit harness
  // (`device/compat-audit.ts`), which runs other passes on one on purpose.
  if (state.opts.featureLevel === 'compatibility') {
    return selectCompatSlots(all, flags, ring, state.gpu?.device.limits);
  }
  return all.filter((s) => s.meta === undefined || isPassEnabled(s.meta, flags, ring));
}

/** Synchronizes GPU timer segments, hi-fi target activation, and pass hook indices. */
function syncRendererSegments(state: RendererState): void {
  const passes = state.passes;
  const names = passes.map((p) => p.name);
  state.stats.passes = names;
  state.hifiActive = needsHifiTargets(state.opts.flags, passes);
  if (!state.hifiActive) {
    state.hifiTargets.destroy();
  }
  state.hasResolvePass = false;
  state.postPassIndex = -1;
  state.frameGatePass = null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as RenderPass;
    if (p.order === PASS_ORDER.resolve) state.hasResolvePass = true;
    if (p.order === PASS_ORDER.post) state.postPassIndex = i;
    if (isFrameGatePass(p)) state.frameGatePass = p;
  }
  state.passFrameHooks = state.hasResolvePass ? findFrameHooks(passes) : null;
  const segments = state.postPassIndex >= 0 ? names : [...names, 'tonemap'];
  if (segments.length > MAX_SEGMENTS) obs.event('render.too-many-passes', { n: names.length });
  state.timer?.setSegments(segments);
  state.latestGpuTotalMs = -1;
}

/** Synchronizes renderer flags and next-gen plumbing onto mounted passes. */
function applyRendererFlags(state: RendererState): void {
  applyRenderFlagsToPasses(state.passes, state.opts.flags);
  state.nextGen.applyToPasses(state.passes);
}

/** Pushes cached shader-debug mode and split coordinate onto mounted passes. */
export function applyRendererShaderDebug(state: RendererState): void {
  applyShaderDebugToPasses(state.passes, state.shaderDebugMode, state.shaderDebugSplitX);
}

/** Pushes cached craft telemetry onto mounted passes. */
export function applyRendererCraftState(state: RendererState): void {
  applyCraftStateToPasses(state.passes, state.craftState, state.opts.flags);
}

function notifyOnPasses(state: RendererState, ring: RingSpec): void {
  try {
    state.opts.onPasses?.(state.passes.slice(), ring);
  } catch (e) {
    obs.error(e, { kind: 'render.onPasses' });
  }
}

/** Requests a clean temporal history reset across renderer uniforms and active passes. */
export function resetRendererHistory(state: RendererState): void {
  state.pendingHistoryReset = true;
  state.uniforms.resetHistory();
}

/** Drops a faulted pass safely without breaking the remaining active pass pipeline. */
export function dropRendererPass(
  state: RendererState,
  p: RenderPass,
  err: unknown,
  phase: string,
): void {
  const droppedActiveGate =
    state.frameGatePass !== null && p === state.frameGatePass && state.frameGatePass.gate.outside;
  obs.error(err, { kind: 'render.pass', phase, pass: p.name });
  const slot = state.mountedSlots.get(p);
  if (slot) state.droppedSlots.add(slot);
  const i = state.passes.indexOf(p);
  if (i >= 0) state.passes.splice(i, 1);
  state.mountedSlots.delete(p);
  guardRendererPass(state, p, () => p.destroy(), 'destroy');
  syncRendererSegments(state);
  if (droppedActiveGate) resetRendererHistory(state);
}

/** Executes a pass lifecycle callback under fault isolation. */
export function guardRendererPass(
  state: RendererState,
  p: RenderPass,
  fn: () => void,
  phase: string,
): void {
  try {
    fn();
  } catch (e) {
    if (phase === 'destroy') obs.error(e, { kind: 'render.pass', phase, pass: p.name });
    else dropRendererPass(state, p, e, phase);
  }
}

/** Notifies mounted passes supporting `resetHistory()` in ascending pass order. */
export function notifyPassesResetHistory(state: RendererState): void {
  const passes = state.passes;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i] as FrameHookPass | undefined;
    if (p?.resetHistory) {
      guardRendererPass(state, p, () => p.resetHistory?.(), 'resetHistory');
    }
  }
}

async function initSinglePass(
  state: RendererState,
  slot: PassSlot,
  device: GPUDevice,
  ring: RingSpec,
  markDeviceLost: (device: GPUDevice, info: GPUDeviceLostInfo, source: string) => void,
  preloaded?: Promise<PassModule>,
  isStale?: () => boolean,
): Promise<RenderPass | null> {
  let p: RenderPass | undefined;
  try {
    const mod = slot.module ?? (await (preloaded ?? loadPassSlot(slot)));
    if (state.destroyed || isStale?.() || state.lostDevice === device) return null;
    if (!isPassEnabled(mod, state.ecology.flags, ring)) return null;
    p = mod.default();
    const pass = p;
    await gpuErrorScope(device, `pass.init.${pass.name}`, () => pass.init(device, ring));
    return pass;
  } catch (err) {
    if (state.lostDevice === device || isDeviceLossError(err)) {
      markDeviceLost(
        device,
        {
          reason: 'unknown',
          message: err instanceof Error ? err.message : String(err),
        } as GPUDeviceLostInfo,
        'init',
      );
      try {
        p?.destroy();
      } catch {
        // The device is gone; nothing more to report.
      }
      return null;
    }
    if (!state.destroyed) state.droppedSlots.add(slot);
    obs.error(err, { kind: 'render.pass', phase: 'init', pass: p?.name ?? slot.id });
    try {
      p?.destroy();
    } catch {
      // already reported the init failure
    }
    return null;
  }
}

// One pass can submit several pipelines at once. Leave room for presentation after Frame 1.
const DEFERRED_INIT_CONCURRENCY = 2;
// Publish the first pair immediately, then amortize onPasses bridge work across larger groups.
const STAGE2_MOUNT_GROUP_SIZE = 8;
const SOFTWARE_TAIL_CONCURRENCY = 4;

type InitializedPass = { slot: PassSlot; pass: RenderPass };

async function initPassBatch(
  state: RendererState,
  slots: readonly PassSlot[],
  device: GPUDevice,
  ring: RingSpec,
  markDeviceLost: (device: GPUDevice, info: GPUDeviceLostInfo, source: string) => void,
  isStaleBase: () => boolean,
  timings?: Record<string, number>,
  options?: { concurrency: number; loads: ReadonlyMap<PassSlot, Promise<PassModule>> },
): Promise<InitializedPass[]> {
  const isStale = (): boolean => isStaleBase() || state.lostDevice === device;
  if (slots.length === 0 || state.destroyed || isStale()) return [];
  const pendingLoads = options?.loads ?? preloadPassSlots(slots);
  const results: Array<InitializedPass | null> = new Array(slots.length).fill(null);
  let nextIdx = 0;
  const workerCount = Math.min(options?.concurrency ?? PASS_INIT_CONCURRENCY, slots.length);
  const runWorker = async (): Promise<void> => {
    while (true) {
      if (state.destroyed || isStale()) return;
      const idx = nextIdx++;
      if (idx >= slots.length) return;
      const slot = slots[idx] as PassSlot;
      const tPass = timings ? performance.now() : 0;
      const pass = await initSinglePass(
        state,
        slot,
        device,
        ring,
        markDeviceLost,
        pendingLoads.get(slot),
        isStale,
      );
      if (timings) timings[slot.id] = Math.round((performance.now() - tPass) * 10) / 10;
      if (!pass) continue;
      if (state.destroyed || isStale()) {
        guardRendererPass(state, pass, () => pass.destroy(), 'destroy');
        return;
      }
      results[idx] = { slot, pass };
    }
  };
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  const made: InitializedPass[] = [];
  for (let i = 0; i < results.length; i++) {
    const item = results[i];
    if (item) made.push(item);
  }
  if (state.destroyed || isStale()) {
    for (const item of made)
      guardRendererPass(state, item.pass, () => item.pass.destroy(), 'destroy');
    return [];
  }
  return made;
}

async function mountAdditionalPasses(
  state: RendererState,
  slots: readonly PassSlot[],
  ring: RingSpec,
  setupGen: number,
  reconcileGen: number,
  markDeviceLost: (device: GPUDevice, info: GPUDeviceLostInfo, source: string) => void,
  stageLabel?: StageInitLabel,
): Promise<void> {
  const gpu = state.gpu;
  const isStale = (): boolean =>
    setupGen !== state.setupGen ||
    reconcileGen !== state.reconcileGen ||
    state.destroyed ||
    state.lostDevice === gpu?.device;
  if (!gpu || isStale()) return;
  const t0 = stageLabel ? performance.now() : 0;
  const timings: Record<string, number> | undefined = stageLabel ? {} : undefined;
  // On software rasterizers, drawing each newly installed effect competes with
  // compilation for the same CPU. Keep the first pair, then publish a long tail
  // together so expensive intermediate frames don't stall the remaining passes.
  const softwareTail =
    stageLabel === 'stage2' &&
    slots.length > DEFERRED_INIT_CONCURRENCY + STAGE2_MOUNT_GROUP_SIZE &&
    gpuClass(gpu.adapter.info) === 'software';
  const tailSize = softwareTail ? slots.length : STAGE2_MOUNT_GROUP_SIZE;
  // Preload the entire stage in parallel. Ring reconciliation keeps the default
  // worker count and publishes its complete update atomically.
  const deferred = stageLabel
    ? {
        concurrency: softwareTail ? SOFTWARE_TAIL_CONCURRENCY : DEFERRED_INIT_CONCURRENCY,
        loads: preloadPassSlots(slots),
      }
    : undefined;
  let start = 0;
  while (start < slots.length) {
    const size = start === 0 ? DEFERRED_INIT_CONCURRENCY : tailSize;
    const group = stageLabel === 'stage2' ? slots.slice(start, start + size) : slots;
    start += group.length;
    const made = await initPassBatch(
      state,
      group,
      gpu.device,
      ring,
      markDeviceLost,
      isStale,
      timings,
      deferred,
    );
    if (isStale() || !state.ring) {
      for (const item of made)
        guardRendererPass(state, item.pass, () => item.pass.destroy(), 'destroy');
      return;
    }
    // Keep the Stage-1b series comparable: it ends before synchronous bridge callbacks.
    if (stageLabel === 'stage1b' && timings) {
      emitStageInitTelemetry(stageLabel, performance.now() - t0, timings);
    }
    if (made.length) mountPassGroup(state, made, ring, state.ring);
    // onPasses can replace the ring or tear down this renderer.
    if (isStale()) return;
  }
  if (stageLabel === 'stage2' && timings) {
    emitStageInitTelemetry(stageLabel, performance.now() - t0, timings);
  }
}

function mountPassGroup(
  state: RendererState,
  made: readonly InitializedPass[],
  ring: RingSpec,
  activeRing: RingSpec,
): void {
  const activeSet = new Set(candidateRendererSlots(state, activeRing));
  const alreadyMounted = new Set(state.mountedSlots.values());
  let added = false;
  for (const { slot, pass } of made) {
    if (
      !activeSet.has(slot) ||
      (slot.module !== null && !isPassEnabled(slot.module, state.ecology.flags, activeRing)) ||
      alreadyMounted.has(slot) ||
      state.droppedSlots.has(slot)
    ) {
      guardRendererPass(state, pass, () => pass.destroy(), 'destroy');
      continue;
    }
    state.passes.push(pass);
    state.mountedSlots.set(pass, slot);
    alreadyMounted.add(slot);
    if (activeRing !== ring) {
      guardRendererPass(state, pass, () => pass.setRing(activeRing), 'setRing');
    }
    if (state.mountedSlots.has(pass)) added = true;
  }
  if (!added) return;
  sortPassesInOrder(state.passes);
  applyRendererFlags(state);
  applyRendererShaderDebug(state);
  if (state.hasCraftState) applyRendererCraftState(state);
  state.sidekick.syncPasses(state.passes);
  syncRendererSegments(state);
  notifyOnPasses(state, activeRing);
}

/** Tracks an asynchronous additional pass batch mount on the boot scheduler. */
export function mountAdditionalRendererPassesTracked(
  state: RendererState,
  slots: readonly PassSlot[],
  ring: RingSpec,
  setupGen: number,
  reconcileGen: number,
  markDeviceLost: (device: GPUDevice, info: GPUDeviceLostInfo, source: string) => void,
  stageLabel?: StageInitLabel,
): void {
  state.bootStages.trackMount(
    mountAdditionalPasses(state, slots, ring, setupGen, reconcileGen, markDeviceLost, stageLabel),
  );
}

/** Reconciles mounted passes when the ring spec or ecology activation state changes. */
export function reconcileRendererPassesForRing(
  state: RendererState,
  ring: RingSpec,
  forceSync: boolean,
  markDeviceLost: (device: GPUDevice, info: GPUDeviceLostInfo, source: string) => void,
): void {
  state.bootStages.cancelPending();
  const nextSlots = candidateRendererSlots(state, ring);
  const nextSet = new Set(nextSlots);
  let changed = false;
  for (const p of state.passes.slice()) {
    const slot = state.mountedSlots.get(p);
    if (slot && !nextSet.has(slot)) {
      const idx = state.passes.indexOf(p);
      if (idx >= 0) state.passes.splice(idx, 1);
      state.mountedSlots.delete(p);
      guardRendererPass(state, p, () => p.destroy(), 'destroy');
      changed = true;
      continue;
    }
    const beforeDrop = state.passes.length;
    guardRendererPass(state, p, () => p.setRing(ring), 'setRing');
    if (state.passes.length !== beforeDrop) changed = true;
  }
  const alreadyMounted = new Set(state.mountedSlots.values());
  const missing = nextSlots.filter((s) => !alreadyMounted.has(s) && !state.droppedSlots.has(s));
  const reconcileGen = ++state.reconcileGen;
  if (changed || forceSync) {
    syncRendererSegments(state);
    notifyOnPasses(state, ring);
  }
  if (missing.length > 0) {
    mountAdditionalRendererPassesTracked(
      state,
      missing,
      ring,
      state.setupGen,
      reconcileGen,
      markDeviceLost,
    );
  }
}

/** Starts Stage-1 pass initialization and schedules deferred Stage-1b/Stage-2 batches. */
export function startInitRendererPasses(
  state: RendererState,
  gen: number,
  markDeviceLost: (device: GPUDevice, info: GPUDeviceLostInfo, source: string) => void,
): Promise<void> {
  const run = async (): Promise<void> => {
    const gpu = state.gpu;
    const ring = state.ring;
    if (!gpu || !ring) return;
    state.initPassesInFlight = true;
    let made: InitializedPass[] = [];
    let stage1b: PassSlot[] = [];
    let stage2: PassSlot[] = [];
    const t0 = performance.now();
    const timings: Record<string, number> = {};
    const isStale = (): boolean =>
      gen !== state.setupGen || state.destroyed || state.passes.length > 0;
    try {
      const partitioned = partitionBootSlots(
        candidateRendererSlots(state, ring),
        state.twoStageBoot,
      );
      const split = partitionStage1Slots(partitioned.stage1, state.twoStageBoot);
      stage1b = split.stage1b;
      stage2 = partitioned.stage2;
      made = await initPassBatch(
        state,
        split.stage1a,
        gpu.device,
        ring,
        markDeviceLost,
        isStale,
        timings,
      );
    } finally {
      if (gen === state.setupGen) state.initPassesInFlight = false;
    }
    if (isStale()) {
      for (const item of made)
        guardRendererPass(state, item.pass, () => item.pass.destroy(), 'destroy');
      return;
    }
    emitStageInitTelemetry(
      stage1b.length > 0 ? 'stage1a' : 'stage1',
      performance.now() - t0,
      timings,
    );
    state.passes.length = 0;
    state.mountedSlots.clear();
    for (const { slot, pass } of made) {
      state.passes.push(pass);
      state.mountedSlots.set(pass, slot);
    }
    sortPassesInOrder(state.passes);
    applyRendererFlags(state);
    applyRendererShaderDebug(state);
    if (state.hasCraftState) applyRendererCraftState(state);
    state.sidekick.syncPasses(state.passes);
    const activeRing = state.ring;
    const craftPending = state.ecology.consumeCraftPending();
    if (activeRing && (activeRing !== ring || craftPending)) {
      reconcileRendererPassesForRing(state, activeRing, activeRing !== ring, markDeviceLost);
      if (activeRing !== ring || craftPending) return;
    }
    syncRendererSegments(state);
    notifyOnPasses(state, ring);
    if (!state.destroyed && gen === state.setupGen && state.lostDevice !== gpu.device) {
      state.bootStages.queueDeferred(stage1b, stage2, ring, gen, state.reconcileGen, (e) =>
        mountAdditionalRendererPassesTracked(
          state,
          e.slots,
          e.ring,
          e.setupGen,
          e.reconcileGen,
          markDeviceLost,
          e.stageLabel,
        ),
      );
    }
  };
  const p = run().finally(() => {
    if (state.initPassesPromise === p) state.initPassesPromise = null;
  });
  state.initPassesPromise = p;
  return p;
}
