// Wires the follow-the-migration model, card and markers into the running page
// (`?flags=follow-migration`, #4948). It talks to the journal and postcard features only
// through the document events and keys they already answer, so it works whether or not each
// of them is on. Finding the herds costs 100 to 600 ms, so it happens only when the player
// asks, in idle time; a journey already joined is read back from storage and costs nothing.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  type JourneyEvent,
  journeysOnOffer,
  realTimeMsOfRingTime,
  type StageWitnessedEvent,
} from '@arcward/sim';
import { FIELD_JOURNAL_ACTION_EVENT } from '@arcward/ui';
import type { Journey } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { stageLabel } from './format.ts';
import { createFollowMigrationModel, type FollowMigrationModel } from './model.ts';
import { type FollowMigrationUi, mountFollowMigrationUi } from './ui.ts';

export interface FollowMigrationController {
  readonly model: FollowMigrationModel;
  readonly ui: FollowMigrationUi;
  stop(): void;
}

export interface AttachFollowMigrationOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** The herds near a place at a ring time. The world generator's, unless a test gives its own. */
  readonly findJourneys?: (spec: RingSpec, nowS: number, near: RingPos | null) => Journey[];
  readonly whenIdle?: (work: () => void) => () => void;
}

type FollowMigrationApp = Pick<
  App,
  'spec' | 'sim' | 'readCurrentView' | 'readLiveView' | 'onRingChange' | 'fovDeg'
>;

function stageTags(
  event: StageWitnessedEvent,
): ('water-source' | 'high-ridge' | 'flora-cluster')[] {
  const { kind, crossesWater } = event.stage;
  if (kind === 'crossing' || crossesWater) return ['water-source'];
  if (kind === 'pass') return ['high-ridge'];
  if (kind === 'summer-grounds' || kind === 'gathering') return ['flora-cluster'];
  return [];
}

/** The game's field of view setting is horizontal, for a 16:9 frame. */
const DEFAULT_FOV_DEG = 80;
function verticalFovRad(fovDeg: number | undefined): number {
  const deg = typeof fovDeg === 'number' && Number.isFinite(fovDeg) ? fovDeg : DEFAULT_FOV_DEG;
  return 2 * Math.atan(Math.tan((Math.min(110, Math.max(50, deg)) * Math.PI) / 360) * (9 / 16));
}

function safeStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function defaultWhenIdle(win: Window | undefined, work: () => void): () => void {
  if (win && typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(() => work(), { timeout: 2000 });
    return () => win.cancelIdleCallback?.(id);
  }
  const id = setTimeout(work, 50);
  return () => clearTimeout(id);
}

function defaultFindJourneys(spec: RingSpec, nowS: number, near: RingPos | null): Journey[] {
  return journeysOnOffer(sharedMainRingContext(spec), nowS, near ?? undefined);
}

export function attachFollowMigration(
  app: FollowMigrationApp,
  opts: AttachFollowMigrationOptions = {},
): FollowMigrationController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const storage = opts.storage === undefined ? safeStorage() : opts.storage;
  const findJourneys = opts.findJourneys ?? defaultFindJourneys;
  const whenIdle = opts.whenIdle ?? ((work: () => void) => defaultWhenIdle(win, work));
  let spec = app.spec;
  let stopped = false;
  let cancelFind: (() => void) | undefined;
  let frame = 0;
  let lastLook: readonly [number, number] = [0, 0];

  const onEvent = (event: JourneyEvent): void => {
    if (event.type === 'journeyFinished') {
      obs.event('follow-migration.finished', {
        witnessed: event.witnessedCount,
        stages: event.stageCount,
        completed: event.completed,
      });
      return;
    }
    obs.event('follow-migration.stage', {
      kind: event.stage.kind,
      index: event.stage.index,
      witnessed: event.witnessedCount,
      stages: event.stageCount,
    });
    // The journal writes the page where the player stands, which is with the herd.
    try {
      doc.dispatchEvent(
        new CustomEvent(FIELD_JOURNAL_ACTION_EVENT, {
          detail: {
            action: 'log-entry',
            kind: 'landmark',
            tags: stageTags(event),
            pinned: true,
          },
        }),
      );
    } catch {
      // The journal is optional.
    }
    const label = stageLabel(event.stage);
    ui.announce(
      `You were there for ${label.charAt(0).toLowerCase()}${label.slice(1)}. It is in your journal.`,
    );
  };

  const find = (): void => {
    cancelFind?.();
    cancelFind = whenIdle(() => {
      cancelFind = undefined;
      if (stopped || !spec) return;
      let journeys: Journey[] = [];
      try {
        journeys = findJourneys(spec, model.nowS, model.pos);
      } catch (err) {
        obs.event('follow-migration.offer-failed', {
          message: err instanceof Error ? err.message.slice(0, 120) : 'unknown',
        });
      }
      obs.event('follow-migration.offer', { journeys: journeys.length });
      model.setOffer(journeys);
    });
  };

  const ui = mountFollowMigrationUi(doc, {
    onAsk: () => {
      if (model.requestOffer()) find();
    },
    onJoin: (id) => {
      if (model.join(id)) obs.event('follow-migration.join', {});
    },
    onLeave: () => {
      const phase = model.state.phase;
      if (model.leave() && phase === 'following') obs.event('follow-migration.leave', {});
    },
    get onPostcard() {
      if (!doc.querySelector('.aw-postcard-host')) return undefined;
      return () => {
        model.leave();
        // The postcard feature's own shortcut; it frames and saves the picture.
        doc.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyP', key: 'p', bubbles: true }));
      };
    },
    ringTimeToMs: (ringS) => realTimeMsOfRingTime(spec, ringS),
    readView: () => (model.pos ? { pos: model.pos, look: lastLook } : null),
  });

  // The markers follow the camera every frame, but only while a herd is being followed.
  const drawMarkers = (): void => {
    frame = 0;
    if (stopped || !spec) return;
    if (model.state.phase !== 'following' || doc.visibilityState === 'hidden') {
      ui.placeMarkers(null, 1, 1, 1);
      return;
    }
    const pose = app.readLiveView?.() ?? null;
    const w = win?.innerWidth ?? 0;
    const h = win?.innerHeight ?? 0;
    ui.placeMarkers(
      pose && w > 0 && h > 0 ? pose : null,
      spec.circumferenceM / (2 * Math.PI),
      w,
      h,
      verticalFovRad(app.fovDeg),
    );
    frame = win?.requestAnimationFrame(drawMarkers) ?? 0;
  };
  const syncMarkers = (following: boolean): void => {
    if (following && frame === 0 && win) frame = win.requestAnimationFrame(drawMarkers);
    else if (!following) ui.placeMarkers(null, 1, 1, 1);
  };

  const model = createFollowMigrationModel({
    storage,
    onChange: (state) => {
      if (stopped) return;
      ui.render(state);
      syncMarkers(state.phase === 'following');
    },
    onEvent,
  });
  model.setRing(spec);

  const initial = app.readCurrentView?.();
  if (initial) {
    lastLook = initial.look;
    // Without a view message there is no ring time yet; the clock's own time stands in.
    model.onView(initial.pos as RingPos, initial.timeS);
  }

  const offView = app.sim?.on('view', (m) => {
    if (stopped || !m?.pos) return;
    if (m.look) lastLook = m.look;
    model.onView(m.pos, m.timeS, m.ringNowS);
  });
  const offRing = app.onRingChange?.((next) => {
    if (stopped) return;
    cancelFind?.();
    cancelFind = undefined;
    model.flush();
    spec = next.spec;
    model.setRing(spec);
  });

  const onVisible = (): void => {
    if (doc.visibilityState === 'hidden') model.flush();
    else syncMarkers(model.state.phase === 'following');
  };
  const onHide = (): void => model.flush();
  doc.addEventListener('visibilitychange', onVisible);
  globalThis.addEventListener?.('pagehide', onHide);

  return {
    model,
    ui,
    stop() {
      if (stopped) return;
      stopped = true;
      model.flush();
      cancelFind?.();
      if (frame !== 0) win?.cancelAnimationFrame(frame);
      offView?.();
      offRing?.();
      doc.removeEventListener('visibilitychange', onVisible);
      globalThis.removeEventListener?.('pagehide', onHide);
      ui.remove();
    },
  };
}
