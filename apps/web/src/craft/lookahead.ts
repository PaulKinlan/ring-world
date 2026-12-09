// Web/worker-side predictive focus & bounded prefetch coordinator for high-speed craft flight
// (issue #1101, Refs #331). Strictly inert when `?flags=craft` is off, unmounted, or below cruise speed.
import {
  type CraftTelemetry,
  floorMod,
  type GenJob,
  type GenResult,
  isMessage,
  type RingKey,
  type TileKey,
  tileKeyString,
} from '@arcward/core';

/** Horizontal speed (m/s) below which predictive focus shift stays exact 0. */
export const WEB_CRAFT_LOOKAHEAD_MIN_SPEED_MPS = 25;
/** Priority offset for craft forward-corridor prefetch jobs (below visible tiles, above inland water). */
export const CRAFT_PREFETCH_JOB_PRIORITY = 18_000;
/** Max concurrent forward-corridor prefetch jobs kept in flight at once. */
export const CRAFT_PREFETCH_MAX_IN_FLIGHT = 8;
/** Max new prefetch submissions dispatched in a single frame tick. */
export const CRAFT_PREFETCH_MAX_PER_TICK = 4;

export interface CraftPrefetchPool {
  submit(job: GenJob, priority: number): { id: number; result: Promise<GenResult> };
  cancel(id: number): void;
}

export interface CraftPrefetchRequest {
  readonly key: TileKey;
  readonly forwardM: number;
}

export interface CraftPrefetchStats {
  readonly submitted: number;
  readonly completed: number;
  readonly cancelled: number;
  readonly inFlight: number;
}

function isValidCraftTier(tier: unknown): tier is CraftTelemetry['tier'] {
  return tier === 'none' || tier === 'suit' || tier === 'flycycle' || tier === 'ship';
}

function isValidTileKey(key: unknown): key is TileKey {
  if (key === null || typeof key !== 'object') return false;
  const k = key as Partial<TileKey>;
  return (
    typeof k.level === 'number' &&
    Number.isFinite(k.level) &&
    k.level >= 0 &&
    typeof k.ts === 'number' &&
    Number.isFinite(k.ts) &&
    typeof k.tu === 'number' &&
    Number.isFinite(k.tu)
  );
}

/**
 * Computes a velocity-predicted spinward focus coordinate `s` in `[0, circumferenceM)` for
 * streaming nearby water/waterfall province networks ahead of high-speed craft flight.
 * Returns exact `currentS` when disabled, unmounted, idle, or given non-finite inputs.
 */
export function computePredictiveFocusS(
  currentS: number,
  telemetry: CraftTelemetry | null | undefined,
  circumferenceM: number,
  enabled: boolean,
): number {
  if (
    !enabled ||
    !telemetry ||
    typeof telemetry !== 'object' ||
    !isValidCraftTier(telemetry.tier) ||
    telemetry.tier === 'none' ||
    !Number.isFinite(currentS) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return currentS;
  }
  const velS = Number.isFinite(telemetry.velS) ? telemetry.velS : 0;
  const velU = Number.isFinite(telemetry.velU) ? telemetry.velU : 0;
  const speed = Math.hypot(velS, velU);
  if (!Number.isFinite(speed) || speed < WEB_CRAFT_LOOKAHEAD_MIN_SPEED_MPS) {
    return currentS;
  }

  const horizonS = telemetry.tier === 'ship' ? 6.0 : telemetry.tier === 'flycycle' ? 3.5 : 1.5;
  const maxLeadM = Math.min(24_000, circumferenceM * 0.25);
  const rawLead = velS * horizonS * (telemetry.boostActive ? 1.25 : 1.0);
  const clampedLead = Number.isFinite(rawLead)
    ? Math.max(-maxLeadM, Math.min(maxLeadM, rawLead))
    : velS >= 0
      ? maxLeadM
      : -maxLeadM;
  const baseS = floorMod(currentS, circumferenceM);
  const wrapped = floorMod(baseS + clampedLead, circumferenceM);
  return !Number.isFinite(wrapped) || wrapped < 0 || wrapped >= circumferenceM ? 0 : wrapped;
}

interface PendingPrefetch {
  readonly id: number;
  readonly ringKey: RingKey;
  cancelled: boolean;
}

/**
 * Bounded, deduplicated forward-corridor tile prefetch scheduler for `?flags=craft`.
 * Cancels stale in-flight prefetch jobs immediately on ring change, deactivation, or
 * heading reversal so workers never waste cycles behind the craft.
 */
export class CraftPrefetchController {
  readonly #inFlight = new Map<string, PendingPrefetch>();
  readonly #completed = new Set<string>();
  readonly #wantedScratch = new Set<string>();
  #ringKey: RingKey | null = null;
  #submitted = 0;
  #completedCount = 0;
  #cancelled = 0;

  get stats(): CraftPrefetchStats {
    return {
      submitted: this.#submitted,
      completed: this.#completedCount,
      cancelled: this.#cancelled,
      inFlight: this.#inFlight.size,
    };
  }

  /** Cancels all in-flight prefetch jobs and clears resident tracking (e.g. on ring change or disable). */
  reset(pool: CraftPrefetchPool | null): void {
    for (const req of this.#inFlight.values()) {
      req.cancelled = true;
      if (typeof pool?.cancel === 'function') {
        try {
          pool.cancel(req.id);
        } catch {
          // Isolate throwing cancel() implementations so all remaining jobs and maps still clear.
        }
      }
      this.#cancelled++;
    }
    this.#inFlight.clear();
    this.#completed.clear();
    this.#ringKey = null;
  }

  /** Marks a tile as already resident (e.g. uploaded by TerrainPass) so prefetch skips it. */
  markResident(ringKey: RingKey, key: TileKey): void {
    if (!ringKey || typeof ringKey !== 'string' || this.#ringKey !== ringKey) return;
    if (!isValidTileKey(key)) return;
    if (this.#completed.size >= 512) this.#completed.clear();
    this.#completed.add(tileKeyString(key));
  }

  /**
   * Synchronizes the desired forward-corridor tile list against `pool`, enforcing per-tick
   * submission and concurrency caps while cancelling stale out-of-corridor jobs.
   */
  sync(
    pool: CraftPrefetchPool | null,
    ringKey: RingKey,
    requests: readonly CraftPrefetchRequest[],
    enabled: boolean,
    onComplete?: (result: GenResult) => void,
  ): number {
    if (
      !enabled ||
      !pool ||
      typeof pool.submit !== 'function' ||
      !ringKey ||
      typeof ringKey !== 'string' ||
      !Array.isArray(requests)
    ) {
      if (this.#inFlight.size > 0 || this.#completed.size > 0 || this.#ringKey !== null) {
        this.reset(pool);
      }
      return 0;
    }
    if (requests.length === 0) {
      if (this.#inFlight.size > 0) this.reset(pool);
      return 0;
    }

    if (this.#ringKey !== ringKey) {
      this.reset(pool);
      this.#ringKey = ringKey;
    }

    this.#wantedScratch.clear();
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i];
      if (r && typeof r === 'object' && isValidTileKey(r.key)) {
        this.#wantedScratch.add(tileKeyString(r.key));
      }
    }

    // Cancel any in-flight prefetch that fell outside the current forward corridor.
    for (const [k, req] of this.#inFlight) {
      if (!this.#wantedScratch.has(k)) {
        req.cancelled = true;
        if (typeof pool.cancel === 'function') {
          try {
            pool.cancel(req.id);
          } catch {
            // Isolate throwing cancel() implementations so stale tracking still clears cleanly.
          }
        }
        this.#inFlight.delete(k);
        this.#cancelled++;
      }
    }

    let dispatched = 0;
    for (
      let i = 0;
      i < requests.length &&
      dispatched < CRAFT_PREFETCH_MAX_PER_TICK &&
      this.#inFlight.size < CRAFT_PREFETCH_MAX_IN_FLIGHT;
      i++
    ) {
      const req = requests[i];
      if (!req || typeof req !== 'object' || !isValidTileKey(req.key)) continue;
      const k = tileKeyString(req.key);
      if (this.#completed.has(k) || this.#inFlight.has(k)) continue;

      const fwd = Number.isFinite(req.forwardM) ? Math.max(0, req.forwardM) : 0;
      const priority = CRAFT_PREFETCH_JOB_PRIORITY + fwd * 0.01;
      let submitted: { id: number; result: Promise<GenResult> } | undefined;
      try {
        submitted = pool.submit({ kind: 'genTile', ringKey, key: req.key }, priority);
      } catch {
        continue;
      }
      if (
        !submitted ||
        typeof submitted !== 'object' ||
        !Number.isFinite(submitted.id) ||
        typeof submitted.result?.then !== 'function'
      ) {
        continue;
      }

      const entry: PendingPrefetch = { id: submitted.id, ringKey, cancelled: false };
      this.#inFlight.set(k, entry);
      this.#submitted++;
      dispatched++;

      void submitted.result.then(
        (res) => {
          if (entry.cancelled || this.#ringKey !== entry.ringKey) return;
          if (this.#inFlight.get(k) === entry) {
            this.#inFlight.delete(k);
          }
          if (this.#completed.size >= 512) this.#completed.clear();
          this.#completed.add(k);
          this.#completedCount++;
          if (typeof onComplete === 'function') {
            try {
              onComplete(res);
            } catch {
              // Isolate listener errors so prefetched tile completions never trigger unhandled rejections.
            }
          }
        },
        () => {
          if (this.#inFlight.get(k) === entry) {
            this.#inFlight.delete(k);
          }
        },
      );
    }

    return dispatched;
  }
}

export interface CraftLookaheadMessageScope {
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  removeEventListener?(type: 'message', listener: (ev: MessageEvent) => void): void;
}

export interface CraftLookaheadTelemetryTarget {
  setCraftLookaheadTelemetry(telemetry: CraftTelemetry | null): void;
}

/**
 * Listens on the render-worker `scope` for `setCraftState` / `setRing` protocol messages and
 * updates `worldgenHooks` velocity-predictive craft focus (`#1101`, `?flags=craft`).
 */
export function attachCraftLookaheadRenderBridge(
  scope: CraftLookaheadMessageScope,
  target: CraftLookaheadTelemetryTarget,
): () => void {
  if (
    !scope ||
    typeof scope.addEventListener !== 'function' ||
    !target ||
    typeof target.setCraftLookaheadTelemetry !== 'function'
  ) {
    return () => {};
  }
  let detached = false;
  const onMessage = (ev: MessageEvent): void => {
    if (detached || !ev || !isMessage(ev.data)) return;
    try {
      if (ev.data.type === 'setCraftState') {
        target.setCraftLookaheadTelemetry(ev.data);
      } else if (ev.data.type === 'setRing') {
        target.setCraftLookaheadTelemetry(null);
      }
    } catch {
      // Isolate consumer errors in render worker message handlers.
    }
  };
  scope.addEventListener('message', onMessage);
  return () => {
    if (detached) return;
    detached = true;
    try {
      scope.removeEventListener?.('message', onMessage);
    } catch {
      // Ignore detach failures on torn-down scopes.
    }
  };
}
