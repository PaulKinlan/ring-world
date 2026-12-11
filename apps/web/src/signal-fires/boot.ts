// `?flags=signal-fires` on the page (task web-signal-fires, #4926, design 52): light a fire
// where you stand, feed it, see your fires in a short list and on the arch.
// Single-player: fires live in this browser's local storage, one save per ring. Nothing is
// sent to a server or to other players (the shared version waits for identity, #4859).
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import { heightAt } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { type FireStorage, fireReasonText, formatTimeLeft, SignalFiresModel } from './model.ts';
import { mountSignalFiresPanel, type SignalFiresPanel } from './panel.ts';
import { createSignalFiresSender, type SignalFiresSender } from './render-bridge.ts';

export { SIGNAL_FIRES_STYLE_ID } from './panel.ts';

/** Eye height of the walking player; the fallback when the ground cannot be sampled. */
const EYE_HEIGHT_M = 1.65;
const TICK_MS = 1000;
/** The renderer is told again when you have walked this far, or after this long. */
const RESYNC_MOVE_M = 25;
const RESYNC_S = 30;

export interface AttachSignalFiresOptions {
  readonly doc?: Document;
  readonly storage?: FireStorage | null;
  /** Real seconds since 1970. */
  readonly now?: () => number;
  readonly renderPort?: MessagePort | null;
  readonly renderSender?: SignalFiresSender;
  readonly getGroundHeightM?: (spec: RingSpec, pos: RingPos) => number;
}

export interface SignalFiresController {
  /** Runs the once-a-second update now. */
  refresh(): void;
  stop(): void;
}

function localStorageOrNull(): FireStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function attachSignalFires(
  app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachSignalFiresOptions = {},
): SignalFiresController {
  const doc = opts.doc ?? globalThis.document;
  const now = opts.now ?? (() => Date.now() / 1000);
  const storage = opts.storage === undefined ? localStorageOrNull() : opts.storage;
  const sender: SignalFiresSender | null =
    opts.renderSender ?? (opts.renderPort ? createSignalFiresSender(opts.renderPort) : null);

  let stopped = false;
  let spec: RingSpec | undefined;
  let model: SignalFiresModel | null = null;
  let syncedVersion = -1;
  let syncedAtS = Number.NEGATIVE_INFINITY;
  let syncedPos: RingPos | null = null;

  const useRing = (next: RingSpec | undefined): void => {
    spec = next;
    model = null;
    syncedVersion = -1;
    if (!next) return;
    try {
      model = new SignalFiresModel(ringKey(next), next, storage);
      model.load(now());
    } catch (err) {
      obs.error(err, { kind: 'signal-fires.ring' });
    }
  };

  const pose = (): RingPos | null =>
    app.readLiveView()?.pos ?? app.readCurrentView?.()?.pos ?? null;

  const groundAt = (pos: RingPos): RingPos => {
    let h = Number.NaN;
    try {
      if (spec) {
        h = opts.getGroundHeightM
          ? opts.getGroundHeightM(spec, pos)
          : heightAt(sharedMainRingContext(spec), pos.ts0, pos.s, pos.u);
      }
    } catch {
      h = Number.NaN;
    }
    return { ts0: pos.ts0, s: pos.s, u: pos.u, h: Number.isFinite(h) ? h : pos.h - EYE_HEIGHT_M };
  };

  const reducedMotion = (): boolean => {
    try {
      return Boolean(doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  };

  const refresh = (): void => {
    if (stopped || !model || !spec) return;
    const at = pose();
    if (!at) return;
    const here = groundAt(at);
    const t = now();
    const rows = model.rows(here, t);
    panel.update({ atFire: rows[0]?.canFeed === true, rows });

    if (!sender) return;
    const moved =
      syncedPos === null ||
      Math.hypot(deltaPosS(syncedPos, here, spec.circumferenceM), here.u - syncedPos.u) >
        RESYNC_MOVE_M;
    if (model.version !== syncedVersion || moved || t - syncedAtS >= RESYNC_S) {
      const { near, far } = model.renderLists(here, t);
      sender.send(model.ringKey, near, far, reducedMotion());
      syncedVersion = model.version;
      syncedAtS = t;
      syncedPos = here;
    }
  };

  const panel: SignalFiresPanel = mountSignalFiresPanel(doc, {
    onLight() {
      const at = pose();
      if (!model || !at) return;
      const out = model.light(groundAt(at), now());
      panel.say(out.ok ? 'Fire lit. It burns for 12 hours.' : fireReasonText(out.reason));
      obs.event('signal-fires.light', { ok: out.ok, reason: out.reason ?? 'none' });
      refresh();
    },
    onFeed() {
      const at = pose();
      if (!model || !at) return;
      const t = now();
      const fire = model.fireInReach(groundAt(at), t);
      const out = fire ? model.feed(fire.id, t) : null;
      panel.say(
        out?.ok && out.fire
          ? `Fed. ${formatTimeLeft(out.fire.burnsOutAtS - t)}.`
          : fireReasonText(out?.reason ?? 'unknown-fire'),
      );
      obs.event('signal-fires.feed', { ok: out?.ok === true });
      refresh();
    },
    onWay(id) {
      const at = pose();
      const row = model && at ? model.rows(groundAt(at), now()).find((r) => r.id === id) : null;
      if (!row) return;
      app.sim?.send({ v: 1, type: 'setWaypoint', pos: row.pos, label: 'Signal fire' });
      panel.say('Waypoint set on that fire.');
    },
  });

  useRing(app.spec);
  refresh();
  const timer = setInterval(refresh, TICK_MS);
  const offRing = app.onRingChange?.((next) => {
    sender?.clear();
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
      if (opts.renderSender) sender?.clear();
      else sender?.close();
    },
  };
}
