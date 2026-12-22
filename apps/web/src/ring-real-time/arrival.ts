// Whether this browser has opened a ring before (task web-ring-real-time, #5070, design 61).
// In ring time only the first arrival keeps its box-art moment (a preview of first light);
// every later visit opens at now. One small record in localStorage, registered in
// `save-registry/stores.ts` as `arrived`. Kept free of imports so first light can ask cheaply.

export const ARRIVED_STORAGE_KEY = 'arcward.arrived.v1';

export interface ArrivalStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): ArrivalStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** What storage said the first time this page load asked: before anything marked arrival. */
let beforeThisLoad: boolean | undefined;

/**
 * True when this browser had opened a ring before this page load. The answer is read once
 * and kept, so everything that asks during one load agrees, even after `markArrived`.
 * Blocked or broken storage reads as "been here before": a ring that opens at now is the rule.
 */
export function arrivedBeforeThisLoad(storage: ArrivalStorage | null = defaultStorage()): boolean {
  if (beforeThisLoad !== undefined) return beforeThisLoad;
  let seen = true;
  if (storage) {
    try {
      seen = storage.getItem(ARRIVED_STORAGE_KEY) !== null;
    } catch {
      seen = true;
    }
  }
  beforeThisLoad = seen;
  return seen;
}

/** Remember the arrival. Returns false if the browser would not save it. */
export function markArrived(
  nowMs: number,
  storage: ArrivalStorage | null = defaultStorage(),
): boolean {
  // Whoever marks has, by definition, been asked now.
  arrivedBeforeThisLoad(storage);
  if (!storage) return false;
  try {
    if (storage.getItem(ARRIVED_STORAGE_KEY) !== null) return true;
    storage.setItem(
      ARRIVED_STORAGE_KEY,
      JSON.stringify({ v: 1, firstMs: Number.isFinite(nowMs) ? Math.round(nowMs) : 0 }),
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * For first light: true when the arrival time (a jump to the nearest spectacle) should be
 * skipped, because the ring keeps real time and this is not the first arrival. In a shared
 * world it always is: other people are under the same sky.
 */
export function skipArrivalTime(
  app:
    | { readonly ringRealTime?: boolean; readonly address?: { readonly shared?: boolean } }
    | null
    | undefined,
  storage: ArrivalStorage | null = defaultStorage(),
): boolean {
  if (app?.ringRealTime !== true) return false;
  return app.address?.shared === true || arrivedBeforeThisLoad(storage);
}

/** Tests only: forget what this page load read. */
export function resetArrivalForTests(): void {
  beforeThisLoad = undefined;
}
