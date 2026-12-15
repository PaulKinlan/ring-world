// Two-stage Renderer pass initialization helpers (#6353):
// Partitions active default passes into Frame-1 core (`<= 8` simultaneously active passes)
// so sky + terrain + water + resolve draw Frame 1 and wire `TerrainPass.setJobPool` immediately,
// while deferring secondary passes asynchronously to Stage 2.
import type { RingSpec } from '@arcward/core';
import type { PassMeta, PassModule } from './pass-filter.ts';

/** Fallback delay before kicking Stage 2 if no `frame()` call arrives first (ms). */
export const STAGE2_FALLBACK_DELAY_MS = 32;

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
  'debug',
]);

export interface PassSlot {
  readonly id: string;
  meta: PassMeta | undefined;
  module: PassModule | null;
  readonly load: (() => Promise<PassModule>) | null;
  loadPromise: Promise<PassModule> | null;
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

export interface PendingStage2Boot {
  readonly slots: PassSlot[];
  readonly ring: RingSpec;
  readonly setupGen: number;
  readonly reconcileGen: number;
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

/** Coordinates deferred Stage-2 secondary pass mounting and active mount tracking (#6353). */
export class Stage2BootScheduler {
  #pending: PendingStage2Boot | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #scheduledAfterFrame = false;
  readonly #activeMounts = new Set<Promise<void>>();

  /** True when Stage-2 passes remain queued or are currently mounting. */
  get hasPending(): boolean {
    return this.#pending !== null || this.#activeMounts.size > 0;
  }

  /** Queues Stage-2 passes with a bounded fallback timer in case no `frame()` loop runs. */
  queue(entry: PendingStage2Boot): void {
    this.cancelPending();
    this.#pending = entry;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.kick();
    }, STAGE2_FALLBACK_DELAY_MS);
  }

  /** Schedules any queued Stage-2 batch immediately after Frame 1 finishes without blocking it. */
  scheduleAfterFrame1(): void {
    if (!this.#pending || this.#scheduledAfterFrame) return;
    this.#scheduledAfterFrame = true;
    this.#clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.kick();
    }, 0);
  }

  /** Synchronously starts any pending Stage-2 mount and clears pending timers. */
  kick(): void {
    this.#clearTimer();
    const entry = this.#pending;
    if (!entry) return;
    this.#pending = null;
    this.#scheduledAfterFrame = false;
    entry.onKick(entry);
  }

  /** Tracks an in-flight `#mountAdditionalPasses` promise until settlement. */
  trackMount(promise: Promise<void>): void {
    this.#activeMounts.add(promise);
    void promise.finally(() => {
      this.#activeMounts.delete(promise);
    });
  }

  /** Cancels unstarted Stage-2 work and timers on teardown or ring reconciliation. */
  cancelPending(): void {
    this.#clearTimer();
    this.#pending = null;
    this.#scheduledAfterFrame = false;
  }

  /** Kicks any queued Stage-2 passes and waits until all active pass mounts settle. */
  async waitUntilSettled(getInFlightInit?: () => Promise<void> | null): Promise<void> {
    while (true) {
      const initPromise = getInFlightInit?.();
      if (initPromise) {
        await initPromise;
        continue;
      }
      if (this.#pending) {
        this.kick();
      }
      if (this.#activeMounts.size === 0) break;
      await Promise.all([...this.#activeMounts]);
    }
  }

  #clearTimer(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}
