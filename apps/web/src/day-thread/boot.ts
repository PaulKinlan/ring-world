// The day thread on the page (task web-day-thread, design 81): draws the fires and groves this player left on the ring, greets them with what changed since last time, and offers a fire to leave burning. Solo rings only; everything stays in this browser.
import { dayOf, ringOfTheDay } from '@arcward/address';
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { App } from '../app.ts';
import { withBase } from '../base-path.ts';
import { ringTitle } from '../first-light/ring-title.ts';
import { hasOpenModalDialog, isCleanViewActive } from '../keyboard-guards.ts';
import { dayHref } from '../ring-of-the-day/route.ts';
import type { SeedCarryingController } from '../seed-carrying/boot.ts';
import { storageKeyFor as seedsKeyFor } from '../seed-carrying/keys.ts';
import type { SignalFiresController } from '../signal-fires/boot.ts';
import { storageKeyFor as firesKeyFor } from '../signal-fires/keys.ts';
import { navigateRingUrl } from '../skeleton/spa-ring-nav.ts';
import { isFlagDisabled } from '../skeleton/wire.ts';
import { createSurvivalSurfaceSampler } from '../survival/surface-sampler.ts';
import { createDayCard } from './card.ts';
import { withPageSwitches } from './home.ts';
import { DAY_MARK_EVENT, type DayMark } from './marks.ts';
import { buildReturnNote, formatMoment, type NoteAction } from './note.ts';
import { OfferTiming } from './offer.ts';
import { distanceM, FIRE_AHEAD_M, homePath, pointAlong } from './place.ts';
import {
  browserStorage,
  type DayThreadRecord,
  loadRecord,
  type RecordStorage,
  saveRecord,
} from './record.ts';

const TICK_MS = 1000;
const SAVE_SEEN_MS = 60_000;
/** Walking this far from where the card appeared closes it. */
const CARD_REACH_M = 100;
const AT_FIRE_M = 8;
const AT_GROVE_M = 40;
/** Prompts of other features that a fire offer waits for. */
const OTHER_PROMPTS = '.aw-first-light:not([hidden]), .aw-fl-next:not([hidden])';

type CardAction = NoteAction | { readonly kind: 'light'; readonly label: string };

interface AttachDayThreadOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: RecordStorage | null;
  readonly now?: () => number;
  /** Opens the render worker's fires port (`mount.ts`). */
  readonly openFiresPort?: () => MessagePort | null;
}

export interface DayThreadController {
  /** Runs the once-a-second update now. */
  tick(): void;
  openFires(): Promise<void>;
  openSeeds(): Promise<void>;
  stop(): void;
}

export function attachDayThread(app: App, opts: AttachDayThreadOptions = {}): DayThreadController {
  const doc = opts.doc ?? document;
  const win = opts.win ?? window;
  const now = opts.now ?? Date.now;
  const storage = opts.storage === undefined ? browserStorage() : opts.storage;
  const timing = new OfferTiming();
  const surfaceAt = createSurvivalSurfaceSampler();
  /** `?flags=no-signal-fires` in the link: draw, mention and offer no fire. */
  const firesOff = isFlagDisabled(new Set(app.address?.flags), 'signal-fires');

  let stopped = false;
  let fires: Promise<SignalFiresController | null> | null = null;
  let seeds: Promise<SeedCarryingController | null> | null = null;
  let last: RingPos | null = null;
  let cardAt: RingPos | null = null;
  let noteDue = true;
  let seenSavedMs = 0;
  /** The record as the previous visit left it. */
  const saved = loadRecord(storage);
  const before: DayThreadRecord = firesOff ? { ...saved, fire: undefined } : saved;

  const update = (change: (r: DayThreadRecord) => DayThreadRecord): void =>
    saveRecord(change(loadRecord(storage)), storage);
  const markSeen = (): void => {
    if (doc.visibilityState === 'hidden') return;
    seenSavedMs = now();
    update((r) => ({ ...r, lastSeenMs: seenSavedMs }));
  };

  const keyOf = (spec: RingSpec | undefined): string => {
    try {
      return spec ? ringKey(spec) : '';
    } catch {
      return '';
    }
  };
  const view = () => app.readCurrentView?.() ?? null;
  const hrefFor = (path: string): string => withBase(withPageSwitches(path, win.location.search));

  /** Null when another part of the page already runs signal fires. */
  const useFires = (): Promise<SignalFiresController | null> => {
    if (firesOff) return Promise.resolve(null);
    fires ??= doc.querySelector('.aw-signal-fires')
      ? Promise.resolve(null)
      : import('../signal-fires/boot.ts').then(
          ({ attachSignalFires }) =>
            stopped
              ? null
              : attachSignalFires(app, {
                  startHidden: true,
                  ...(opts.openFiresPort ? { openRenderPort: opts.openFiresPort } : {}),
                }),
          (err: unknown) => {
            fires = null;
            obs.error(err, { kind: 'day-thread.fires' });
            return null;
          },
        );
    return fires;
  };
  const useSeeds = (): Promise<SeedCarryingController | null> => {
    seeds ??= doc.querySelector('.aw-seed-carrying')
      ? Promise.resolve(null)
      : import('../seed-carrying/boot.ts').then(
          ({ attachSeedCarrying }) =>
            stopped ? null : attachSeedCarrying(app, { startHidden: true }),
          (err: unknown) => {
            seeds = null;
            obs.error(err, { kind: 'day-thread.seeds' });
            return null;
          },
        );
    return seeds;
  };

  /** Draws what was left on this ring; a ring with nothing saved loads nothing. */
  const drawSaved = (): void => {
    const key = keyOf(app.spec);
    if (!key) return;
    try {
      if (storage?.getItem(firesKeyFor(key))) void useFires();
      if (storage?.getItem(seedsKeyFor(key))) void useSeeds();
    } catch {
      // Blocked storage: there is nothing saved to draw.
    }
  };

  const showCard = (
    title: string,
    rows: { text: string; action?: CardAction }[],
    enterKey = false,
  ) => {
    cardAt = view()?.pos ?? null;
    card.show({ title, rows, enterKey });
  };
  const say = (title: string, text: string, action?: CardAction): void =>
    showCard(title, [{ text, ...(action ? { action } : {}) }], action !== undefined);
  const moment = (ms: number): string => formatMoment(ms, now());

  const afterFire = (
    out: { ok: boolean; reason?: string | null; fire?: { burnsOutAtS: number } | null },
    fed: boolean,
  ): void => {
    if (!out.ok || !out.fire) {
      say(
        'No fire here',
        'The fire could not be lit or fed here. Move a little and try again from Tools.',
      );
      return;
    }
    const until = moment(out.fire.burnsOutAtS * 1000);
    if (fed)
      say(
        'Your fire',
        `It will burn until ${until.replace(/^at /, '')}. This is where you will come back to.`,
      );
    else {
      say(
        'Your fire',
        `It will burn until ${until.replace(/^at /, '')}. Add wood and it lasts a whole day.`,
        {
          kind: 'feed',
          label: 'Add wood',
        },
      );
    }
  };

  const act = async (action: CardAction): Promise<void> => {
    obs.event('day-thread.action', { kind: action.kind });
    if (action.kind === 'go') {
      navigateRingUrl(action.href, { app, win });
      card.hide();
      return;
    }
    if (action.kind === 'seeds') {
      card.hide();
      await openSeeds();
      return;
    }
    const mark = loadRecord(storage)[action.kind === 'way' ? action.mark : 'fire'];
    if (action.kind === 'way') {
      if (!mark) return;
      const label = action.mark === 'fire' ? 'Your fire' : 'Your grove';
      app.sim?.send({ v: 1, type: 'setWaypoint', pos: { ...mark.pos }, label });
      card.hide();
      return;
    }
    const at = view();
    const ctrl = await useFires();
    if (stopped) return;
    if (!ctrl) {
      card.hide();
      await openFires();
      return;
    }
    if (action.kind === 'light') {
      if (at && app.spec) afterFire(ctrl.lightAt(fireSpot(at, app.spec)), false);
    } else if (mark) {
      if (action.kind === 'feed') afterFire(ctrl.feed(mark.id), true);
      else afterFire(ctrl.lightAt({ ...mark.pos }), false);
    }
  };

  const card = createDayCard<CardAction>(
    doc,
    (action) => {
      void act(action).catch((err: unknown) => obs.error(err, { kind: 'day-thread.action' }));
    },
    () => obs.event('day-thread.closed'),
  );

  const fireSpot = (at: { pos: RingPos; look: readonly [number, number] }, spec: RingSpec) =>
    pointAlong(at.pos, at.look[0], FIRE_AHEAD_M, spec);

  const showNote = (pos: RingPos, spec: RingSpec): void => {
    const key = keyOf(spec);
    const today = ringOfTheDay(dayOf(now()));
    const near = (mark: { ringKey: string; pos: RingPos } | undefined, reach: number): boolean =>
      mark?.ringKey === key && distanceM(pos, mark.pos, spec) <= reach;
    const note = buildReturnNote({
      record: before,
      nowMs: now(),
      ringKey: key,
      ringTitle: ringTitle(app.address?.ring ?? ''),
      atFire: near(before.fire, AT_FIRE_M),
      atGrove: near(before.grove, AT_GROVE_M),
      ...(app.address?.ring === today.ring
        ? {}
        : {
            today: {
              title: ringTitle(today.ring),
              href: withBase(dayHref(today.date, win.location.search)),
            },
          }),
      canPlant: true,
      hrefFor,
    });
    if (!note) return;
    showCard(note.title, [...note.lines]);
    obs.event('day-thread.note', { lines: note.lines.map((l) => l.id).join(',') });
  };

  const tick = (): void => {
    if (stopped) return;
    const at = view();
    const { spec } = app;
    if (!at || !spec) return;
    const t = now();
    const movedM = last ? distanceM(last, at.pos, spec) : 0;
    last = at.pos;
    if (noteDue) {
      noteDue = false;
      showNote(at.pos, spec);
    }
    if (card.shown && cardAt && distanceM(cardAt, at.pos, spec) > CARD_REACH_M) card.hide();
    if (t - seenSavedMs >= SAVE_SEEN_MS) markSeen();
    if (firesOff) return;

    const busy =
      card.shown ||
      hasOpenModalDialog(doc) ||
      isCleanViewActive(doc) ||
      doc.querySelector(OTHER_PROMPTS) !== null ||
      doc.querySelector('.aw-signal-fires:not([hidden])') !== null;
    const { lastOfferMs } = loadRecord(storage);
    if (!timing.sample({ nowMs: t, movedM, walking: at.mode === 'walk', busy }, lastOfferMs))
      return;
    if (surfaceAt(spec, fireSpot(at, spec))?.waterKind !== 'none') {
      timing.retry();
      return;
    }
    update((r) => ({ ...r, lastOfferMs: t }));
    say(
      'Light a fire here?',
      'It keeps burning while you are away, and this is where you will come back to.',
      {
        kind: 'light',
        label: 'Light it',
      },
    );
    obs.event('day-thread.offer');
  };

  const onMark = (ev: Event): void => {
    const mark = (ev as CustomEvent<DayMark>).detail;
    if (mark.kind === 'grove-removed') {
      update((r) => {
        if (r.grove?.id !== mark.id || r.grove.ringKey !== mark.ringKey) return r;
        const { grove: _gone, ...rest } = r;
        return rest;
      });
      return;
    }
    const path = homePath(app, mark, win.location.search);
    if (!path) return;
    const { kind, ...rest } = mark;
    update((r) => ({ ...r, [kind]: { ...rest, path, markedMs: now() } }));
  };

  const openFires = async (): Promise<void> => (await useFires())?.setOpen(true);
  const openSeeds = async (): Promise<void> => (await useSeeds())?.setOpen(true);

  win.addEventListener(DAY_MARK_EVENT, onMark);
  win.addEventListener('pagehide', markSeen);
  const offRing = app.onRingChange?.(() => {
    last = null;
    card.hide();
    drawSaved();
  });
  drawSaved();
  markSeen();
  const timer = setInterval(tick, TICK_MS);

  return {
    tick,
    openFires,
    openSeeds,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      win.removeEventListener(DAY_MARK_EVENT, onMark);
      win.removeEventListener('pagehide', markSeen);
      offRing?.();
      card.remove();
      void fires?.then((c) => c?.stop());
      void seeds?.then((c) => c?.stop());
    },
  };
}
