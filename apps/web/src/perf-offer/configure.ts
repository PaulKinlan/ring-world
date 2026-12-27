// Pre-boot configuration for `lighter-graphics-offer` (split out of `offer.ts` so `card.ts`,
// `detector.ts`, and `applyOffer` stay off the cold-boot static entry bundle, Refs #4765).
import { obs } from '@arcward/obs';
import type { AppOptions } from '../app.ts';
import { loadSavedQualityPreset } from '../four-tier-quality/storage.ts';
import { loadOfferMemory, type OfferMemory, rememberedStartQuality } from './memory.ts';

export interface OfferEnv {
  readonly search: string;
  readonly doc: Document;
  readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** Epoch ms. */
  now(): number;
  /** Runs `fn` after the current task (default queueMicrotask): obs is live by then. */
  later?(fn: () => void): void;
  /** requestAnimationFrame, for the refresh probe; leave out to assume 60 Hz. */
  readonly raf?: (cb: (t: number) => void) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface OfferState {
  readonly env: OfferEnv;
  memory: OfferMemory | undefined;
  /** False when the link rules the offer out (`?q=`, `?scale=fixed`, `?bench=`). */
  readonly mayOffer: boolean;
  /** True when this visit started at `low` because of a remembered answer. */
  readonly startedLow: boolean;
}

export function offerObsEvent(name: string, fields: Record<string, unknown>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Telemetry must never break the page.
  }
}

/** Reads the environment from the browser. */
export function browserOfferEnv(search: string): OfferEnv {
  let storage: Storage | null = null;
  try {
    storage = globalThis.localStorage ?? null;
  } catch {
    storage = null;
  }
  const raf = globalThis.requestAnimationFrame;
  const cancelRaf = globalThis.cancelAnimationFrame;
  return {
    search: typeof search === 'string' ? search : '',
    doc: document,
    storage,
    now: () => Date.now(),
    ...(typeof raf === 'function' ? { raf: (cb) => raf(cb) } : {}),
    ...(typeof cancelRaf === 'function' ? { cancelRaf: (id) => cancelRaf(id) } : {}),
  };
}

/** Before boot: applies a remembered "use lighter graphics" to the start quality. */
export function configureOffer(boot: AppOptions, env: OfferEnv): OfferState {
  const params = new URLSearchParams(env.search);
  const mayOffer = !params.has('q') && params.get('scale') !== 'fixed' && !params.has('bench');
  const memory = loadOfferMemory(env.storage, env.now());
  // Accepting the offer via setQuality also saves the Low preset.
  const saved = memory?.choice === 'low' ? loadSavedQualityPreset(env.storage) : undefined;
  let startedLow = false;
  if (
    boot.quality === undefined &&
    boot.preset === undefined &&
    memory &&
    rememberedStartQuality(memory, env.search) === 'low' &&
    (saved === undefined || saved === 'low')
  ) {
    boot.quality = 'low';
    // Until #7541 automatic downshifts also wrote this key.
    boot.rememberedLow =
      saved === undefined && memory.at < Date.UTC(2026, 11, 24, 0, 56, 39) ? 'legacy' : 'choice';
    startedLow = true;
    (env.later ?? queueMicrotask)(() => offerObsEvent('quality.offer', { action: 'remembered' }));
  }
  return { env, memory, mayOffer, startedLow };
}
