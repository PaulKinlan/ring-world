// Runtime controller for `?flags=vista-hunts` (idea G7, design 57, task `web-vista-hunts`):
// works out the open hunts for the ring, keeps the card and its live hint up to date, and judges
// the hunt photo. On a solve it stamps and saves the postcard and writes a journal entry.
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { checkVista, dailyVistaHunt, type VistaWorld, vistaWorldFor } from '@arcward/sim';
import { FIELD_JOURNAL_ACTION_EVENT, type FieldJournalActionDetail } from '@arcward/ui';
import type { RingContext, VistaHunt, VistaPose } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { buildPhotoPostcardCaption } from '../photo-mode/postcard.ts';
import { composePostcardBlob } from '../postcard/compose.ts';
import { createWorkerFrameCapture } from '../postcard/worker-capture.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  judgeVistaPhoto,
  loadVistaBook,
  openVistaDays,
  saveVistaBook,
  type VistaAttempt,
  type VistaBook,
  VistaClockGuard,
  type VistaStorage,
  vistaDayIndexOf,
  vistaHint,
  vistaListRows,
} from './model.ts';
import { drawVistaStamp, vistaPostcardFilename } from './stamp.ts';
import { createVistaCard, type VistaCardHandle, type VistaCardView } from './ui.ts';

const DAY_MS = 86_400_000;
/** The game camera's vertical field of view (`scale-guide/math.ts` `DEFAULT_FOV_Y_RAD`). */
export const VISTA_CAMERA_FOV_DEG = 60;
/** Photo mode announces its state on the document under this name (`photo-mode/boot.ts`). */
const PHOTO_MODE_EVENT = 'arcward:photo-mode';

export interface VistaView {
  readonly pose: VistaPose;
  readonly timeS: number;
}

/** Everything the controller needs from the page, so tests can stand in for each part. */
export interface VistaHuntsDeps {
  readonly storage: VistaStorage | null;
  now(): number;
  /** The camera right now, or null before the first view arrives. */
  readView(): VistaView | null;
  /** Saves the stamped postcard of a solved hunt. Resolves false when no picture could be taken. */
  savePostcard(hunt: VistaHunt, view: VistaView): Promise<boolean>;
  /** Writes the journal entry for a solved hunt. */
  writeJournal(hunt: VistaHunt): void;
  /** Runs `work` when the page is idle; returns a canceller. */
  whenIdle(work: () => void): () => void;
  /** Called whenever what the card shows has changed. */
  render(view: VistaCardView): void;
}

export interface VistaHuntsController {
  readonly view: VistaCardView;
  /** Feed each view reading (position, look, game time). */
  onView(view: VistaView): void;
  /** Photo mode opened or closed: its hint follows the camera while it is open. */
  setPhotoMode(active: boolean): void;
  select(date: string): void;
  takePhoto(): Promise<VistaAttempt | null>;
  setRing(ctx: RingContext): void;
  stop(): void;
}

/** The hunts controller, free of DOM and workers. */
export function createVistaHunts(ctx: RingContext, deps: VistaHuntsDeps): VistaHuntsController {
  let ring = ctx;
  let world: VistaWorld = vistaWorldFor(ctx);
  let book: VistaBook = loadVistaBook(deps.storage, ctx.ringKey);
  let hunts: VistaHunt[] = [];
  let selected = '';
  let hint = '';
  let busy = false;
  let stopped = false;
  let photoMode = false;
  let today = vistaDayIndexOf(deps.now());
  let cancelIdle: (() => void) | null = null;
  const guard = new VistaClockGuard();

  const current = (): VistaHunt | undefined => hunts.find((h) => h.date === selected);

  const snapshot = (): VistaCardView => {
    const hunt = current();
    return {
      date: hunt?.date ?? '',
      today: hunt?.dayIndex === today,
      clue: hunt?.clue ?? '',
      plainClue: hunt?.plainClue ?? '',
      solved: hunt ? Object.hasOwn(book.solved, hunt.date) : false,
      hint,
      busy,
      rows: vistaListRows(hunts, book, today),
    };
  };
  let view = snapshot();
  const publish = (): void => {
    if (stopped) return;
    view = snapshot();
    deps.render(view);
  };

  /** Works out the open hunts one at a time, today's first, so no frame waits on all seven. */
  const loadHunts = (): void => {
    cancelIdle?.();
    hunts = [];
    selected = '';
    today = vistaDayIndexOf(deps.now());
    const days = openVistaDays(today);
    const step = (): void => {
      if (stopped) return;
      const day = days.shift();
      if (day === undefined) return;
      try {
        const hunt = dailyVistaHunt(ring, day * DAY_MS);
        hunts.push(hunt);
        if (selected === '') selected = hunt.date;
      } catch (err) {
        obs.error(err, { source: 'vista-hunts.generate' });
      }
      publish();
      if (days.length > 0) cancelIdle = deps.whenIdle(step);
    };
    cancelIdle = deps.whenIdle(step);
  };

  const liveHint = (v: VistaView): void => {
    const hunt = current();
    if (!hunt || busy) return;
    const next = Object.hasOwn(book.solved, hunt.date)
      ? 'Solved. The stamp is on your postcard.'
      : vistaHint(hunt, checkVista(hunt, v.pose, VISTA_CAMERA_FOV_DEG, v.timeS, world));
    if (next !== hint) {
      hint = next;
      publish();
    }
  };

  loadHunts();
  publish();

  return {
    get view() {
      return view;
    },
    onView(v) {
      if (stopped) return;
      guard.observe(v.timeS, deps.now());
      // A new UTC day while the page is open: deal the new day's hunt.
      if (vistaDayIndexOf(deps.now()) !== today) loadHunts();
      if (photoMode) liveHint(v);
    },
    setPhotoMode(active) {
      photoMode = active;
      const v = active ? deps.readView() : null;
      if (v) liveHint(v);
    },
    select(date) {
      if (stopped || !hunts.some((h) => h.date === date)) return;
      selected = date;
      hint = '';
      publish();
    },
    async takePhoto() {
      const hunt = current();
      const v = deps.readView();
      if (stopped || busy || !hunt) return null;
      if (!v) {
        hint = 'Waiting for the camera.';
        publish();
        return null;
      }
      const check = checkVista(hunt, v.pose, VISTA_CAMERA_FOV_DEG, v.timeS, world);
      const attempt = judgeVistaPhoto({
        hunt,
        book,
        check,
        clockMoved: guard.movedIntoWindow(hunt, v.timeS, check.facts.dayFraction),
        nowMs: deps.now(),
      });
      hint = attempt.message;
      if (attempt.outcome !== 'solved') {
        publish();
        return attempt;
      }
      // Solved: the book first, so nothing that fails afterwards can make it solvable twice.
      book = attempt.book;
      saveVistaBook(deps.storage, book);
      busy = true;
      publish();
      let saved = false;
      try {
        saved = await deps.savePostcard(hunt, v);
      } catch (err) {
        obs.error(err, { source: 'vista-hunts.postcard' });
      }
      try {
        deps.writeJournal(hunt);
      } catch (err) {
        obs.error(err, { source: 'vista-hunts.journal' });
      }
      try {
        obs.event('vista-hunts.solved', {
          template: hunt.template,
          daysLate: book.solved[hunt.date]?.daysLate ?? 0,
          postcard: saved,
        });
      } catch {
        // Telemetry never gets in the way of the hunt.
      }
      busy = false;
      if (!saved) hint = 'That is the one. Solved, though no picture could be saved here.';
      publish();
      return attempt;
    },
    setRing(next) {
      if (stopped) return;
      ring = next;
      world = vistaWorldFor(next);
      book = loadVistaBook(deps.storage, next.ringKey);
      hint = '';
      guard.reset();
      loadHunts();
      publish();
    },
    stop() {
      stopped = true;
      cancelIdle?.();
      cancelIdle = null;
    },
  };
}

function safeStorage(win: Window | undefined): VistaStorage | null {
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

function whenIdle(win: Window | undefined, work: () => void): () => void {
  if (win && typeof win.requestIdleCallback === 'function') {
    const id = win.requestIdleCallback(() => work(), { timeout: 2000 });
    return () => win.cancelIdleCallback?.(id);
  }
  const id = setTimeout(work, 50);
  return () => clearTimeout(id);
}

/** Mounts vista hunts on the running page. */
export function attachVistaHunts(
  app: App,
  opts: { doc?: Document; win?: Window } = {},
): { stop(): void; readonly controller: VistaHuntsController | null } {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let spec: RingSpec | undefined = app?.spec;
  if (!doc || !spec) return { stop() {}, controller: null };

  let card: VistaCardHandle | null = null;
  const capture =
    app.render && typeof app.render.on === 'function' && typeof app.render.send === 'function'
      ? createWorkerFrameCapture(app.render)
      : null;

  const readView = (): VistaView | null => {
    try {
      const v = app.readCurrentView?.();
      if (!v?.pos) return null;
      return {
        pose: { pos: v.pos, look: { yaw: v.look?.[0] ?? 0, pitch: v.look?.[1] ?? 0 } },
        timeS: Number.isFinite(v.timeS) ? v.timeS : 0,
      };
    } catch {
      return null;
    }
  };

  const savePostcard = async (hunt: VistaHunt, v: VistaView): Promise<boolean> => {
    if (!capture || !spec) return false;
    const frame = await capture.provider({ scale: 1 });
    try {
      const canvas = doc.createElement('canvas');
      canvas.width = frame.width;
      canvas.height = frame.height;
      try {
        const ctx2d = canvas.getContext('2d');
        if (!ctx2d) return false;
        ctx2d.drawImage(frame.source, 0, 0, frame.width, frame.height);
        drawVistaStamp(ctx2d, frame.width, frame.height, {
          date: hunt.date,
          province: hunt.place.province,
        });
        const caption = buildPhotoPostcardCaption({
          spec,
          baseAddress: app.address,
          pos: v.pose.pos,
          look: [v.pose.look.yaw, v.pose.look.pitch],
          timeS: v.timeS,
          origin: typeof win?.location?.origin === 'string' ? win.location.origin : '',
        });
        const composed = await composePostcardBlob(canvas, frame.width, frame.height, {
          scale: 1,
          caption,
          embedUrl: caption.fullUrl,
        });
        const url = URL.createObjectURL(composed.blob);
        const link = doc.createElement('a');
        link.href = url;
        link.download = vistaPostcardFilename(spec.name, hunt.date);
        link.rel = 'noopener';
        link.style.display = 'none';
        doc.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    } finally {
      frame.release?.();
    }
  };

  const writeJournal = (): void => {
    // The journal has no hunt entry kind; a solved hunt is a pinned photo entry tagged `vista`,
    // logged where the camera stands. Nothing listens unless the field journal is on.
    const detail: FieldJournalActionDetail = {
      action: 'log-entry',
      kind: 'postcard',
      tags: ['vista'],
      glyph: null,
      pinned: true,
    };
    doc.dispatchEvent(new CustomEvent(FIELD_JOURNAL_ACTION_EVENT, { detail }));
  };

  const controller = createVistaHunts(sharedMainRingContext(spec), {
    storage: safeStorage(win),
    now: () => Date.now(),
    readView,
    savePostcard,
    writeJournal,
    whenIdle: (work) => whenIdle(win, work),
    render: (view) => card?.sync(view),
  });
  card = createVistaCard(doc, {
    onTakePhoto: () => void controller.takePhoto(),
    onSelect: (date) => controller.select(date),
    onPlainClue: () => {
      try {
        obs.event('vista-hunts.plain-clue', {});
      } catch {
        // Telemetry never gets in the way of the hunt.
      }
    },
  });
  card.sync(controller.view);

  const offView = app.sim?.on?.('view', (m) => {
    if (!m?.pos || !Number.isFinite(m.timeS)) return;
    controller.onView({
      pose: { pos: m.pos, look: { yaw: m.look?.[0] ?? 0, pitch: m.look?.[1] ?? 0 } },
      timeS: m.timeS,
    });
  });
  const offRing = app.onRingChange?.((next) => {
    if (!next?.spec) return;
    spec = next.spec;
    controller.setRing(sharedMainRingContext(next.spec));
  });
  const onPhotoMode = (ev: Event): void => {
    const detail = (ev as CustomEvent<{ active?: unknown } | undefined>).detail;
    controller.setPhotoMode(detail?.active === true);
  };
  doc.addEventListener(PHOTO_MODE_EVENT, onPhotoMode);

  return {
    controller,
    stop() {
      controller.stop();
      doc.removeEventListener(PHOTO_MODE_EVENT, onPhotoMode);
      try {
        offView?.();
        offRing?.();
        capture?.dispose();
      } catch {
        // Teardown never throws.
      }
      card?.dispose();
      card = null;
    },
  };
}
