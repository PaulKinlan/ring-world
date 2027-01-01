// Two-stage Renderer pass initialization helpers (#6353, #6555):
// Partitions active default passes into Frame-1 core (`<= 8` simultaneously active passes)
// and further splits Stage 1 into Stage-1A (terrain + sky + water + post, unblocking
// `TerrainPass.setJobPool` and `WaterTileTaker` registration with zero exposure pop) vs
// Stage-1B (`resolve`), while deferring secondary passes to Stage 2.
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { COMPAT_DEPTH_COPY_ID } from '../compat-level/index.ts';
import type { PassMeta, PassModule } from './pass-filter.ts';

/** Fallback delay before kicking the next deferred boot stage if no `frame()` arrives first (ms). */
const STAGE2_FALLBACK_DELAY_MS = 32;

/**
 * Pass IDs admitted to Stage-1 Frame-1 boot (`<= 8` active simultaneously on any ring:
 * atmo-hifi activates `atmosphere-hifi`, `hifi-sky`, `atmo-hifi-apply` and supersedes
 * `sky` + `atmosphere`; `debug` is opt-in `debug-grid`).
 */
export const STAGE1_BOOT_PASS_IDS: ReadonlySet<string> = new Set([
  'atmosphere-hifi',
  'sky',
  'hifi-sky',
  'atmo-hifi-apply',
  'atmosphere',
  'terrain',
  'horizon-skirt',
  'water',
  'resolve',
  'post',
  'debug',
]);

/**
 * Stage-1 pass IDs decoupled from blocking `TerrainPass` mount and `JobPool` handoff (#6555).
 * They remain bundled in `default-passes` (zero extra fetch) and mount in Stage-1B immediately
 * after Stage-1A. `water` stays in Stage-1A so `worldgen-link` collects `WaterTileTaker` on the
 * very first `onPasses` (no dropped near-spawn wet tiles), and `post` (7 async compute pipelines)
 * stays in Stage-1A so Frame 1 uses metered exposure + filmic grade with zero pop (#6591).
 */
export const STAGE1B_DEFERRED_PASS_IDS: ReadonlySet<string> = new Set(['resolve']);

/** Stage identifier recorded on `render.stage1_init` telemetry events. */
export type StageInitLabel = 'stage1' | 'stage1a' | 'stage1b' | 'stage2';

/** Emits a single per-stage `render.stage1_init` event with per-pass compile/init durations (ms). */
export function emitStageInitTelemetry(
  stage: StageInitLabel,
  totalMs: number,
  passes: Record<string, number>,
): void {
  if (Object.keys(passes).length === 0) return;
  obs.event('render.stage1_init', {
    stage,
    totalMs: Math.round(totalMs * 10) / 10,
    passes,
  });
}

export interface PassSlot {
  readonly id: string;
  meta: PassMeta | undefined;
  module: PassModule | null;
  readonly load: (() => Promise<PassModule>) | null;
  loadPromise: Promise<PassModule> | null;
}

/** Starts loading every unloaded `PassSlot` concurrently and attaches rejection suppression. */
export function preloadPassSlots(slots: readonly PassSlot[]): Map<PassSlot, Promise<PassModule>> {
  const pending = new Map<PassSlot, Promise<PassModule>>();
  for (const s of slots) {
    if (s.module !== null) continue;
    const p = loadPassSlot(s);
    p.catch(() => {});
    pending.set(s, p);
  }
  return pending;
}

/** Deduplicates dynamic `PassModule` loads for a lazy `PassSlot` across pre-warm and batch init. */
export function loadPassSlot(slot: PassSlot): Promise<PassModule> {
  if (slot.module !== null) return Promise.resolve(slot.module);
  if (slot.loadPromise !== null) return slot.loadPromise;
  const loader = slot.load;
  if (!loader) {
    return Promise.reject(new Error(`pass "${slot.id}" has no module or loader`));
  }
  const promise = Promise.resolve()
    .then(() => loader())
    .then((mod) => {
      slot.module = mod;
      slot.meta = mod;
      slot.loadPromise = null;
      return mod;
    });
  // Retain a rejected promise until teardown so pre-warm and init share one attempt without
  // causing `unhandledrejection`.
  promise.catch(() => {});
  slot.loadPromise = promise;
  return promise;
}

/** Start nearby scenery first, then the shared inputs for depth and lighting effects. */
function stage2Priority({ id }: PassSlot): number {
  if (id === 'trees' || id === 'groundcover') return 0;
  if (id === 'prepass' || id === COMPAT_DEPTH_COPY_ID) return 1;
  if (id === 'scene-copy' || id === 'shadows') return 2;
  return 3;
}

interface PendingStage2Boot {
  readonly slots: PassSlot[];
  readonly ring: RingSpec;
  readonly setupGen: number;
  readonly reconcileGen: number;
  readonly stageLabel: 'stage1b' | 'stage2';
  readonly onKick: (entry: PendingStage2Boot) => void;
}

/**
 * Splits active boot slots into Frame-1 core (`stage1`) and deferred secondary (`stage2`).
 * When two-stage boot is disabled or either side is empty (e.g., curated test pass arrays
 * without core IDs), returns all candidates in `stage1` so existing callers mount atomically.
 */
export function partitionBootSlots<T extends { readonly id: string }>(
  candidates: readonly T[],
  twoStageBoot: boolean,
): { stage1: T[]; stage2: T[] } {
  if (!twoStageBoot || candidates.length <= 1) {
    return { stage1: [...candidates], stage2: [] };
  }
  const stage1: T[] = [];
  const stage2: T[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const slot = candidates[i] as T;
    if (STAGE1_BOOT_PASS_IDS.has(slot.id)) stage1.push(slot);
    else stage2.push(slot);
  }
  if (stage1.length === 0 || stage2.length === 0) {
    return { stage1: [...candidates], stage2: [] };
  }
  return { stage1, stage2 };
}

/**
 * Splits Stage-1 slots into Stage-1A (terrain + sky + water + post, mounted first so `TerrainPass`
 * gets its job pool, `WaterPass` receives the initial `onPasses` tile-taker wiring, and `PostPass`
 * avoids a Frame-1 exposure/grade pop without waiting on `resolve`) and Stage-1B (`#6555`). When
 * two-stage boot is disabled or either side is empty, returns all slots in `stage1a` so nothing stalls.
 */
export function partitionStage1Slots<T extends { readonly id: string }>(
  stage1: readonly T[],
  twoStageBoot: boolean,
): { stage1a: T[]; stage1b: T[] } {
  if (!twoStageBoot || stage1.length <= 1) {
    return { stage1a: [...stage1], stage1b: [] };
  }
  const stage1a: T[] = [];
  const stage1b: T[] = [];
  for (let i = 0; i < stage1.length; i++) {
    const slot = stage1[i] as T;
    if (STAGE1B_DEFERRED_PASS_IDS.has(slot.id)) stage1b.push(slot);
    else stage1a.push(slot);
  }
  if (stage1a.length === 0 || stage1b.length === 0) {
    return { stage1a: [...stage1], stage1b: [] };
  }
  return { stage1a, stage1b };
}

/** Coordinates deferred Stage-1B / Stage-2 pass mounting and active mount tracking (#6353, #6555). */
export class Stage2BootScheduler {
  #queue: PendingStage2Boot[] = [];
  #timer: ReturnType<typeof setTimeout> | null = null;
  #scheduledImmediate = false;
  readonly #activeMounts = new Set<Promise<void>>();

  /** True when deferred passes remain queued or are currently mounting. */
  get hasPending(): boolean {
    return this.#queue.length > 0 || this.#activeMounts.size > 0;
  }

  /** Queues non-empty Stage-1B and Stage-2 batches in order with a bounded fallback timer. */
  queueDeferred(
    stage1b: PassSlot[],
    stage2: PassSlot[],
    ring: RingSpec,
    setupGen: number,
    reconcileGen: number,
    onKick: (entry: PendingStage2Boot) => void,
  ): void {
    this.cancelPending();
    if (stage1b.length > 0) {
      this.#queue.push({
        slots: stage1b,
        ring,
        setupGen,
        reconcileGen,
        stageLabel: 'stage1b',
        onKick,
      });
    }
    if (stage2.length > 0) {
      const slots = stage2.slice().sort((a, b) => stage2Priority(a) - stage2Priority(b));
      this.#queue.push({ slots, ring, setupGen, reconcileGen, stageLabel: 'stage2', onKick });
    }
    if (this.#queue.length === 0) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#scheduledImmediate = false;
      this.kick();
    }, STAGE2_FALLBACK_DELAY_MS);
  }

  /** Schedules the next queued deferred batch immediately after Frame 1 without blocking it. */
  scheduleAfterFrame1(): void {
    if (this.#queue.length === 0 || this.#scheduledImmediate || this.#activeMounts.size > 0) return;
    this.#scheduleSoon();
  }

  /** Synchronously starts the next queued deferred mount and clears pending timers. */
  kick(): void {
    this.#clearTimer();
    this.#scheduledImmediate = false;
    const entry = this.#queue.shift();
    if (!entry) return;
    entry.onKick(entry);
  }

  /** Tracks an in-flight `#mountAdditionalPasses` promise and advances the queue on settlement. */
  trackMount(promise: Promise<void>): void {
    this.#activeMounts.add(promise);
    void promise.finally(() => {
      this.#activeMounts.delete(promise);
      if (this.#queue.length > 0 && this.#activeMounts.size === 0 && !this.#scheduledImmediate) {
        this.#scheduleSoon();
      }
    });
  }

  /** Cancels unstarted deferred work and timers on teardown or ring reconciliation. */
  cancelPending(): void {
    this.#clearTimer();
    this.#queue.length = 0;
    this.#scheduledImmediate = false;
  }

  /** Kicks every queued deferred batch in order and waits until all active pass mounts settle. */
  async waitUntilSettled(getInFlightInit?: () => Promise<void> | null): Promise<void> {
    while (true) {
      const initPromise = getInFlightInit?.();
      if (initPromise) {
        await initPromise;
        continue;
      }
      if (this.#activeMounts.size > 0) {
        await Promise.all([...this.#activeMounts]);
        continue;
      }
      if (this.#queue.length === 0) break;
      this.kick();
      if (this.#activeMounts.size > 0) {
        await Promise.all([...this.#activeMounts]);
      }
    }
  }

  #scheduleSoon(): void {
    this.#clearTimer();
    this.#scheduledImmediate = true;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#scheduledImmediate = false;
      this.kick();
    }, 0);
  }

  #clearTimer(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}
