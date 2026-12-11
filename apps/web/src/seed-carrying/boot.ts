// `?flags=seed-carrying` on the page (task web-seed-carrying, #4942, design 56): gather
// seeds from a full-grown tree you stand by, carry them, plant them somewhere else, and see
// how each of your groves is doing.
// Single-player: the pouch and plantings live in this browser's local storage, one save per
// ring. Nothing is sent to a server or to other players (shared plantings wait for identity,
// #4859, design 40).
// Time: a grove's age is ring time (`ringTimeS`, design 61), which is real time. It never
// follows the previewed clock, so scrubbing the Time panel does not age a grove. The panel's
// own "Show groves as they will be" looks ahead instead, and changes nothing.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringTimeS } from '@arcward/sim';
import type { RingContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { plantName, SeedCarryingModel, type SeedStorage, seedReasonText } from './model.ts';
import { mountSeedCarryingPanel, type SeedCarryingPanel } from './panel.ts';

export { SEED_CARRYING_STYLE_ID } from './panel.ts';

const TICK_MS = 1000;
const DAY_S = 86_400;

export interface AttachSeedCarryingOptions {
  readonly doc?: Document;
  readonly storage?: SeedStorage | null;
  /** Real milliseconds since 1970. */
  readonly nowMs?: () => number;
  /** Test seam: the ring context for a spec (default: the page's shared one). */
  readonly contextFor?: (spec: RingSpec) => RingContext;
}

export interface SeedCarryingController {
  /** Runs the once-a-second update now. */
  refresh(): void;
  stop(): void;
}

function localStorageOrNull(): SeedStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function attachSeedCarrying(
  app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachSeedCarryingOptions = {},
): SeedCarryingController {
  const doc = opts.doc ?? globalThis.document;
  const nowMs = opts.nowMs ?? (() => Date.now());
  const storage = opts.storage === undefined ? localStorageOrNull() : opts.storage;
  const contextFor = opts.contextFor ?? sharedMainRingContext;

  let stopped = false;
  let spec: RingSpec | undefined;
  let model: SeedCarryingModel | null = null;
  let lookAheadDays = 0;

  const useRing = (next: RingSpec | undefined): void => {
    spec = next;
    model = null;
    if (!next) return;
    try {
      model = new SeedCarryingModel(contextFor(next), storage);
      model.load();
    } catch (err) {
      obs.error(err, { kind: 'seed-carrying.ring' });
    }
  };

  const pose = (): RingPos | null =>
    app.readLiveView()?.pos ?? app.readCurrentView?.()?.pos ?? null;
  /** Ring time now: real time, whatever the Time panel is previewing. */
  const now = (): number => ringTimeS(spec, nowMs());

  const refresh = (): void => {
    if (stopped || !model || !spec) return;
    const at = pose();
    if (!at) return;
    const t = now();
    try {
      panel.update({
        prompts: model.prompts(at, t),
        pouch: model.pouch(),
        groves: model.groves(at, t + lookAheadDays * DAY_S, spec.circumferenceM),
        lookAheadDays,
      });
    } catch (err) {
      obs.error(err, { kind: 'seed-carrying.refresh' });
    }
  };

  const panel: SeedCarryingPanel = mountSeedCarryingPanel(doc, {
    onGather() {
      const at = pose();
      if (!model || !at) return;
      const out = model.gather(at, now());
      panel.say(
        out.ok && out.source
          ? `Gathered ${out.gathered} ${plantName(out.source.speciesId)} ${out.gathered === 1 ? 'seed' : 'seeds'}.`
          : seedReasonText(out.reason),
      );
      obs.event('seed-carrying.gather', { ok: out.ok, reason: out.reason ?? 'none' });
      refresh();
    },
    onPlant(speciesIndex) {
      const at = pose();
      if (!model || !at) return;
      const out = model.plant(speciesIndex, at, now());
      panel.say(
        out.ok && out.planting
          ? `Planted ${plantName(out.planting.speciesId)}. Come back in a week for saplings.`
          : seedReasonText(out.reason),
      );
      obs.event('seed-carrying.plant', { ok: out.ok, reason: out.reason ?? 'none' });
      refresh();
    },
    onWay(id) {
      const at = pose();
      const row =
        model && at && spec
          ? model.groves(at, now(), spec.circumferenceM).find((r) => r.id === id)
          : null;
      if (!row || !at) return;
      app.sim?.send({
        v: 1,
        type: 'setWaypoint',
        pos: { ts0: row.pos.ts0, s: row.pos.s, u: row.pos.u, h: at.h },
        label: `${row.name} grove`,
      });
      panel.say('Waypoint set on that grove.');
    },
    onRemove(id) {
      if (!model) return;
      const out = model.remove(id);
      panel.say(out.ok ? 'Planting removed.' : seedReasonText(out.reason));
      obs.event('seed-carrying.remove', { ok: out.ok });
      refresh();
    },
    onLookAhead(days) {
      lookAheadDays = Number.isFinite(days) && days > 0 ? days : 0;
      refresh();
    },
  });

  useRing(app.spec);
  refresh();
  const timer = setInterval(refresh, TICK_MS);
  const offRing = app.onRingChange?.((next) => {
    useRing(next.spec);
    refresh();
  });

  return {
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      offRing?.();
      panel.remove();
    },
  };
}
