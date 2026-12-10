// Lazy runtime boot for `?flags=ringworld-flight`: dynamically resolves live flag modules via
// `allFlags()`, delegates non-default web child flags via staggered animation slices, coordinates
// zero-overlap flight HUD layout + collapsed `Flight Tools` dock (#3050), emits showcase status
// telemetry + `arcward:ringworld-flight`, and cleanly tears down on `stop()`.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { allFlags, applyFlagsStaggered, type FeatureFlag } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags } from '../skeleton/wire.ts';
import {
  RINGWORLD_FLIGHT_EVENT,
  type RingworldFlightPlan,
  resolveRingworldFlightPlan,
} from './compose.ts';
import { mountRingworldFlightHud, type RingworldFlightHudHandle } from './tools-dock.ts';

export interface RingworldFlightBootOptions {
  /** Override search string (defaults to `globalThis.location?.search`). */
  readonly search?: string;
  /** Override pathname string for Flight Tools toggle URLs (defaults to `location.pathname`). */
  readonly pathname?: string;
  /** Override discovered `FeatureFlag` modules (defaults to dynamic `allFlags()`). */
  readonly registeredFlags?: readonly FeatureFlag[];
  /** Override frame yield hook for deterministic Node tests. */
  readonly yieldFrame?: () => Promise<void>;
  /** Override document/window for browser tests. */
  readonly doc?: Document;
  readonly win?: Window;
  /** Set `false` to skip mounting the HUD style & collapsed `Flight Tools` dock in headless tests. */
  readonly mountHud?: boolean;
}

export interface RingworldFlightEventDetail {
  readonly activeNames: readonly string[];
  readonly disabledNames: readonly string[];
  readonly missingNames: readonly string[];
  readonly addedWorkerFlags: readonly string[];
  readonly delegatedFlagNames: readonly string[];
}

export interface RingworldFlightController {
  readonly plan: RingworldFlightPlan;
  readonly applied: Promise<boolean>;
  readonly hud?: RingworldFlightHudHandle;
  stop(): void;
}

function collectRequestedFlags(app: App, searchOverride?: string): Set<string> {
  const search =
    searchOverride ??
    (typeof globalThis.location?.search === 'string' ? globalThis.location.search : '');
  const requested = new Set<string>(parseFlags(search));
  if (Array.isArray(app?.address?.flags)) {
    for (const f of app.address.flags) requested.add(f);
  }
  return requested;
}

function dispatchShowcaseEvent(detail: RingworldFlightEventDetail): void {
  const target = (globalThis as { window?: EventTarget }).window ?? globalThis;
  if (
    typeof CustomEvent !== 'function' ||
    typeof (target as Partial<EventTarget>)?.dispatchEvent !== 'function'
  ) {
    return;
  }
  try {
    (target as EventTarget).dispatchEvent(new CustomEvent(RINGWORLD_FLIGHT_EVENT, { detail }));
  } catch {
    // Isolate non-browser or sandboxed EventTarget dispatch errors.
  }
}

/**
 * Attaches `?flags=ringworld-flight` dynamically against `allFlags()` so new showcase flags
 * (`sky-riders`, `craft-sonic-cone`, `warp-streaks`, `rim-spires`, `space-tethers`,
 * `shadow-squares`, `starship-docks`, `boost-overdrive`, etc.) wire automatically as they land,
 * while mounting zero-overlap HUD layout rules & the collapsed `Flight Tools` dock (#3050).
 */
export function attachRingworldFlight(
  app: App,
  opts: RingworldFlightBootOptions = {},
): RingworldFlightController {
  let stopped = false;
  const stops: Array<() => void> = [];

  const currentSearch =
    opts.search ??
    (typeof globalThis.location?.search === 'string' ? globalThis.location.search : '');
  const requested = collectRequestedFlags(app, currentSearch);
  const defaultFlags = new Set<string>(resolveSkeletonDefaultFlags(requested));
  const registeredFlags = opts.registeredFlags ?? allFlags();
  const plan = resolveRingworldFlightPlan(requested, registeredFlags, [], defaultFlags);

  let hud: RingworldFlightHudHandle | undefined;
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (opts.mountHud !== false && doc?.body) {
    try {
      hud = mountRingworldFlightHud({
        doc,
        ...(opts.win ? { win: opts.win } : {}),
        ...(app?.spec ? { spec: app.spec } : {}),
        activeCoreCount: plan.activeNames.length,
        requestedFlags: requested,
        currentSearch,
        ...(opts.pathname ? { currentPathname: opts.pathname } : {}),
      });
      const mountedHud = hud;
      const unsubRing = app.onRingChange?.((update) => {
        if (!stopped) mountedHud.setRingSpec(update.spec);
      });
      if (typeof unsubRing === 'function') stops.push(unsubRing);
      stops.push(() => mountedHud.stop());
    } catch (err) {
      obs.error(err, { kind: 'ringworld-flight.hud' });
    }
  }

  const staggerResult = applyFlagsStaggered(plan.delegatedWebFlags, app, {
    maxSyncOptIn: 2,
    sliceSize: 2,
    isStopped: () => stopped,
    onStop: (off) => stops.push(off),
    onError: (err, child) => obs.error(err, { kind: 'ringworld-flight.apply', flag: child.name }),
    ...(opts.yieldFrame ? { yieldFrame: opts.yieldFrame } : {}),
  });

  const applied = Promise.resolve(staggerResult).then((ok) => {
    if (!ok || stopped) return false;
    try {
      obs.event('ringworld-flight.applied', {
        active: plan.activeNames.length,
        delegated: plan.delegatedWebFlags.length,
        disabled: plan.disabledNames.length,
        missing: plan.missingNames.length,
      });
    } catch {
      // Isolate telemetry failures.
    }
    dispatchShowcaseEvent({
      activeNames: plan.activeNames,
      disabledNames: plan.disabledNames,
      missingNames: plan.missingNames,
      addedWorkerFlags: plan.addedWorkerFlags,
      delegatedFlagNames: plan.delegatedWebFlags.map((f) => f.name),
    });
    return true;
  });

  return {
    plan,
    applied,
    ...(hud ? { hud } : {}),
    stop() {
      if (stopped) return;
      stopped = true;
      for (const off of stops.splice(0).reverse()) {
        try {
          off();
        } catch (err) {
          obs.error(err, { kind: 'ringworld-flight.stop' });
        }
      }
    },
  };
}
