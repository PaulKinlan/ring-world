// `?flags=signal-fires` on the page (tasks web-signal-fires #4926 & collector-signal-fires #4927,
// design 52): light a fire where you stand, feed it, see local and shared fires in a short list
// and on the arch. On bare `/` and untouched `/r/<ring>`, runs purely locally with zero network
// traffic; on shared worlds (`/w/<ring>` or `app.route.kind === 'shared'`), syncs via `/r/:ring/fires`.
import { deltaPosS, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { FireOutcome, FireRejectReason } from '@arcward/sim';
import { heightAt } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { announceFire } from '../day-thread/marks.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { type FireStorage, fireReasonText, formatTimeLeft, SignalFiresModel } from './model.ts';
import { mountSignalFiresPanel, type SignalFiresPanel } from './panel.ts';
import {
  createSharedSignalFiresClient,
  detectSharedSignalFiresWorld,
  type FetchLike,
  type SharedSignalFiresClient,
} from './remote.ts';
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
  /** Shared world overrides (defaults to detecting `/w/` or `app.route.kind === 'shared'`). */
  readonly sharedMode?: boolean;
  readonly sharedClient?: SharedSignalFiresClient;
  readonly fetchImpl?: FetchLike | null;
  readonly collectorOrigin?: string;
  readonly pollIntervalMs?: number;
  /** Opens the panel disclosure immediately on attach. */
  readonly startOpen?: boolean;
  /** Draws saved fires without showing the panel until something opens it. */
  readonly startHidden?: boolean;
  /** Asked once, when there is first a fire to draw and no `renderPort` was given. */
  readonly openRenderPort?: () => MessagePort | null;
}

export interface SignalFiresController {
  /** Runs the once-a-second update now. */
  refresh(): void;
  setOpen(open?: boolean): void;
  /** Solo only: lights a fire on the ground at a place. */
  lightAt(pos: RingPos): FireOutcome;
  /** Solo only: feeds a fire by id. */
  feed(id: string): FireOutcome;
  /** Polls shared fires from the collector immediately when on a shared world. */
  pollShared(): Promise<boolean>;
  stop(): void;
}

function localStorageOrNull(): FireStorage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function rejectMessage(code: string): string {
  if (code === 'rate_limited') {
    return 'Too many fires lit or fed recently. Wait a moment and try again.';
  }
  return fireReasonText(code as FireRejectReason);
}

export function attachSignalFires(
  app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> & {
    readonly route?: { readonly kind?: string } | null;
  },
  opts: AttachSignalFiresOptions = {},
): SignalFiresController {
  const doc = opts.doc ?? globalThis.document;
  const now = opts.now ?? (() => Date.now() / 1000);
  const storage = opts.storage === undefined ? localStorageOrNull() : opts.storage;
  let portAsked = false;
  let sender: SignalFiresSender | null =
    opts.renderSender ?? (opts.renderPort ? createSignalFiresSender(opts.renderPort) : null);

  let stopped = false;
  let spec: RingSpec | undefined;
  let model: SignalFiresModel | null = null;
  let syncedVersion = -1;
  let syncedAtS = Number.NEGATIVE_INFINITY;
  let syncedPos: RingPos | null = null;
  let lighting = false;
  let feeding = false;

  const isShared =
    opts.sharedMode ?? detectSharedSignalFiresWorld(app, doc.defaultView?.location?.pathname);

  let refreshNow: () => void = () => {};
  const shared: SharedSignalFiresClient =
    opts.sharedClient ??
    createSharedSignalFiresClient({
      isShared,
      ...(opts.fetchImpl !== undefined ? { fetchImpl: opts.fetchImpl } : {}),
      ...(opts.collectorOrigin !== undefined ? { origin: opts.collectorOrigin } : {}),
      ...(opts.pollIntervalMs !== undefined ? { pollIntervalMs: opts.pollIntervalMs } : {}),
      onFires(targetKey, fires) {
        if (stopped || !model || model.ringKey !== targetKey) return;
        if (model.setSharedFires(fires, now())) refreshNow();
      },
      onError(err) {
        obs.error(err, { kind: 'signal-fires.shared' });
      },
    });

  const useRing = (next: RingSpec | undefined): void => {
    spec = next;
    model = null;
    syncedVersion = -1;
    lighting = false;
    feeding = false;
    if (!next) {
      shared.setRing(null);
      return;
    }
    try {
      model = new SignalFiresModel(ringKey(next), next, storage);
      model.load(now());
    } catch (err) {
      obs.error(err, { kind: 'signal-fires.ring' });
    }
    shared.setRing(model?.ringKey ?? null);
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

    if (!sender && !portAsked && rows.length > 0 && opts.openRenderPort) {
      portAsked = true;
      const port = opts.openRenderPort();
      if (port) sender = createSignalFiresSender(port);
    }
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
  refreshNow = refresh;

  const refuse = (reason: FireRejectReason): FireOutcome => ({ ok: false, reason, fire: null });
  const lightAt = (pos: RingPos): FireOutcome => {
    if (stopped || !model || shared.isShared) return refuse('invalid-pos');
    const out = model.light(groundAt(pos), now());
    if (out.ok) announceFire(model.ringKey, out.fire);
    refresh();
    return out;
  };
  const feed = (id: string): FireOutcome => {
    if (stopped || !model || shared.isShared) return refuse('unknown-fire');
    const out = model.feed(id, now());
    if (out.ok) announceFire(model.ringKey, out.fire);
    refresh();
    return out;
  };

  const panel: SignalFiresPanel = mountSignalFiresPanel(doc, {
    onLight() {
      const at = pose();
      if (!model || !at) return;
      const targetModel = model;
      const here = groundAt(at);
      if (!shared.isShared) {
        const out = lightAt(at);
        panel.say(out.ok ? 'Fire lit. It burns for 12 hours.' : fireReasonText(out.reason));
        obs.event('signal-fires.light', { ok: out.ok, reason: out.reason ?? 'none' });
        return;
      }
      if (lighting) return;
      lighting = true;
      void shared
        .light(targetModel.ringKey, here)
        .then((res) => {
          if (stopped || model !== targetModel) return;
          if (res.ok) {
            targetModel.upsertSharedFire(res.fire, now());
            panel.say('Fire lit. It burns for 12 hours.');
            obs.event('signal-fires.light', { ok: true, shared: true, reason: 'none' });
            refresh();
            return;
          }
          if (res.kind === 'rejected') {
            panel.say(rejectMessage(res.code));
            obs.event('signal-fires.light', { ok: false, shared: true, reason: res.code });
            if (res.code === 'too-close' || res.code === 'ring-full') {
              void shared.pollNow();
            }
            return;
          }
          const out = targetModel.light(here, now());
          panel.say(
            out.ok ? 'Fire lit locally (shared server unreachable).' : fireReasonText(out.reason),
          );
          obs.event('signal-fires.light', {
            ok: out.ok,
            shared: true,
            fallback: true,
            reason: out.reason ?? 'none',
          });
          refresh();
        })
        .finally(() => {
          lighting = false;
        });
    },
    onFeed() {
      const at = pose();
      if (!model || !at) return;
      const targetModel = model;
      const t = now();
      const fire = targetModel.fireInReach(groundAt(at), t);
      if (!fire) {
        panel.say(fireReasonText('unknown-fire'));
        obs.event('signal-fires.feed', { ok: false });
        refresh();
        return;
      }
      if (!shared.isShared || !targetModel.isSharedFire(fire.id)) {
        const out = targetModel.feed(fire.id, t);
        if (out.ok && !shared.isShared) announceFire(targetModel.ringKey, out.fire);
        panel.say(
          out.ok && out.fire
            ? `Fed. ${formatTimeLeft(out.fire.burnsOutAtS - t)}.`
            : fireReasonText(out.reason ?? 'unknown-fire'),
        );
        obs.event('signal-fires.feed', { ok: out.ok === true });
        refresh();
        return;
      }
      if (feeding) return;
      feeding = true;
      void shared
        .feed(targetModel.ringKey, fire.id)
        .then((res) => {
          if (stopped || model !== targetModel) return;
          if (res.ok) {
            const feedTime = now();
            targetModel.upsertSharedFire(res.fire, feedTime);
            panel.say(`Fed. ${formatTimeLeft(res.fire.burnsOutAtS - feedTime)}.`);
            obs.event('signal-fires.feed', { ok: true, shared: true });
            refresh();
            return;
          }
          if (res.kind === 'rejected') {
            if (res.status === 404 || res.code === 'burnt-out' || res.code === 'unknown-fire') {
              targetModel.removeSharedFire(fire.id);
              refresh();
            }
            panel.say(rejectMessage(res.code));
            obs.event('signal-fires.feed', { ok: false, shared: true, reason: res.code });
            return;
          }
          panel.say('Shared server unreachable. Try feeding again shortly.');
          obs.event('signal-fires.feed', { ok: false, shared: true, reason: 'unavailable' });
        })
        .finally(() => {
          feeding = false;
        });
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
  if (opts.startHidden) panel.root.hidden = true;
  const setOpen = (open = true): void => {
    if (stopped) return;
    if (open) panel.root.hidden = false;
    panel.setOpen(open);
  };
  if (opts.startOpen) setOpen(true);
  const onOpenTool = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault();
    setOpen(true);
  };
  doc.addEventListener?.('arcward:open-signal-fires', onOpenTool);
  const timer = setInterval(refresh, TICK_MS);
  const offRing = app.onRingChange?.((next) => {
    sender?.clear();
    useRing(next.spec);
    refresh();
  });

  return {
    refresh,
    setOpen,
    lightAt,
    feed,
    pollShared() {
      return shared.pollNow();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      doc.removeEventListener?.('arcward:open-signal-fires', onOpenTool);
      offRing?.();
      shared.stop();
      panel.remove();
      if (opts.renderSender) sender?.clear();
      else sender?.close();
    },
  };
}
