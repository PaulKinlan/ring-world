// Runtime controller for `?flags=vista-hunts` (idea G7, design 57, task `web-vista-hunts`):
// works out the open hunts for the ring, keeps the card and its live hint up to date, and judges
// the hunt photo. On a solve it stamps and saves the postcard and writes a journal entry.
import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { checkVista, dailyVistaHunt, type VistaWorld, vistaWorldFor } from '@arcward/sim';
import { FIELD_JOURNAL_ACTION_EVENT, type FieldJournalActionDetail } from '@arcward/ui';
import type { RingContext, VistaHunt, VistaPose } from '@arcward/worldgen';
import type { App } from '../app.ts';
import {
  PHOTO_BEFORE_COMPOSE_EVENT,
  PHOTO_SAVED_EVENT,
  type PhotoBeforeComposeDetail,
  type PhotoPostcardDecorator,
} from '../photo-mode/events.ts';
import type { WorkerFrameCaptureHandle } from '../postcard/worker-capture.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import { scheduleIdleTask } from '../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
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
  vistaPostcardFilename,
} from './model.ts';
import {
  createVistaCard,
  VISTA_HUNTS_OPEN_EVENT,
  type VistaCardHandle,
  type VistaCardView,
} from './ui.ts';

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
  /**
   * When true, skips boot-time idle precomputation of open hunts until `activate()` or an
   * on-demand Photo Mode check runs (used while tucked on bare `/` to eliminate idle LoAFs, #6239).
   */
  readonly deferLoadUntilActive?: boolean;
}

export interface VistaPreparedPhoto {
  readonly hunt: VistaHunt;
  readonly attempt: VistaAttempt;
}

export interface VistaHuntsController {
  readonly view: VistaCardView;
  /** Starts loading open hunts when constructed with `deferLoadUntilActive: true`. */
  activate(): void;
  /** Feed each view reading (position, look, game time). */
  onView(view: VistaView): void;
  /** Photo mode opened or closed: its hint follows the camera while it is open. */
  setPhotoMode(active: boolean): void;
  select(date: string): void;
  takePhoto(): Promise<VistaAttempt | null>;
  /**
   * Judges an external photo (Photo Mode's `arcward:photo-before-compose` hook, #5019) against
   * the selected hunt without mutating the book yet. When solved, the solve is staged until
   * `commitPhoto()` runs on `arcward:photo-saved`.
   */
  preparePhoto(view: VistaView): VistaPreparedPhoto | null;
  /**
   * Commits a solve staged by `preparePhoto()` once the external photo has been saved
   * (`arcward:photo-saved`, #5019).
   */
  commitPhoto(): VistaAttempt | null;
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
  let pendingPhoto: VistaPreparedPhoto | null = null;
  let active = deps.deferLoadUntilActive !== true;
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
    cancelIdle = null;
    hunts = [];
    selected = '';
    today = vistaDayIndexOf(deps.now());
    if (!active) return;
    const days = openVistaDays(today);
    const step = (): void => {
      if (stopped || !active) return;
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

  const ensureTodayLoaded = (): void => {
    if (stopped || hunts.length > 0) return;
    today = vistaDayIndexOf(deps.now());
    try {
      const hunt = dailyVistaHunt(ring, today * DAY_MS);
      hunts.push(hunt);
      if (selected === '') selected = hunt.date;
    } catch (err) {
      obs.error(err, { source: 'vista-hunts.generate' });
    }
    publish();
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
    activate() {
      if (stopped || active) return;
      active = true;
      loadHunts();
    },
    onView(v) {
      if (stopped) return;
      guard.observe(v.timeS, deps.now());
      // A new UTC day while the page is open: deal the new day's hunt.
      if (vistaDayIndexOf(deps.now()) !== today) loadHunts();
      if (photoMode) liveHint(v);
    },
    setPhotoMode(activeMode) {
      photoMode = activeMode;
      if (activeMode && !active) {
        active = true;
        loadHunts();
      }
      const v = activeMode ? deps.readView() : null;
      if (v) liveHint(v);
    },
    select(date) {
      if (stopped || !hunts.some((h) => h.date === date)) return;
      pendingPhoto = null;
      selected = date;
      hint = '';
      publish();
    },
    async takePhoto() {
      pendingPhoto = null;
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
    preparePhoto(v) {
      pendingPhoto = null;
      ensureTodayLoaded();
      const hunt = current();
      if (stopped || busy || !hunt) return null;
      guard.observe(v.timeS, deps.now());
      const check = checkVista(hunt, v.pose, VISTA_CAMERA_FOV_DEG, v.timeS, world);
      const attempt = judgeVistaPhoto({
        hunt,
        book,
        check,
        clockMoved: guard.movedIntoWindow(hunt, v.timeS, check.facts.dayFraction),
        nowMs: deps.now(),
      });
      if (attempt.outcome === 'solved') {
        pendingPhoto = { hunt, attempt };
        return { hunt, attempt };
      }
      if (attempt.outcome !== 'already-solved') {
        hint = attempt.message;
        publish();
      }
      return { hunt, attempt };
    },
    commitPhoto() {
      if (stopped || !pendingPhoto) return null;
      const { hunt, attempt } = pendingPhoto;
      pendingPhoto = null;
      if (attempt.book.ringKey !== book.ringKey || Object.hasOwn(book.solved, hunt.date)) {
        return null;
      }
      book = attempt.book;
      saveVistaBook(deps.storage, book);
      hint = attempt.message;
      try {
        deps.writeJournal(hunt);
      } catch (err) {
        obs.error(err, { source: 'vista-hunts.journal' });
      }
      try {
        obs.event('vista-hunts.solved', {
          template: hunt.template,
          daysLate: book.solved[hunt.date]?.daysLate ?? 0,
          postcard: true,
        });
      } catch {
        // Telemetry never gets in the way of the hunt.
      }
      publish();
      return attempt;
    },
    setRing(next) {
      if (stopped) return;
      pendingPhoto = null;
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
      pendingPhoto = null;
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

function safeLazyImport<T>(loader: () => Promise<T>, source: string): Promise<T | null> {
  return loader().catch((err) => {
    reportLazyImportError(err, source);
    return null;
  });
}

function whenIdle(win: Window | undefined, work: () => void): () => void {
  return scheduleIdleTask(win, work, { minRemainingMs: 16 });
}

export interface AttachVistaHuntsOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly now?: () => number;
  readonly whenIdle?: (work: () => void) => () => void;
  readonly capture?: WorkerFrameCaptureHandle;
  readonly mountCard?: boolean;
  /** Initial card visibility (false tucks bare `/` until opened from Tools / post-first-light). */
  readonly initialVisible?: boolean;
}

/** Mounts vista hunts on the running page. */
export function attachVistaHunts(
  app: App,
  opts: AttachVistaHuntsOptions = {},
): { stop(): void; readonly controller: VistaHuntsController | null } {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  let spec: RingSpec | undefined = app?.spec;
  if (!doc || !spec) return { stop() {}, controller: null };

  let card: VistaCardHandle | null = null;
  let stopped = false;
  const ownsCapture = !opts.capture;
  let capture: WorkerFrameCaptureHandle | null = opts.capture ?? null;
  const canRenderCapture = Boolean(
    app.render && typeof app.render.on === 'function' && typeof app.render.send === 'function',
  );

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

  type StampModule = typeof import('./stamp.ts');
  let stampPromise: Promise<StampModule | null> | null = null;

  const loadStamp = (): Promise<StampModule | null> => {
    if (!stampPromise) {
      stampPromise = safeLazyImport(() => import('./stamp.ts'), 'vista-hunts-stamp').then((mod) => {
        if (!mod) stampPromise = null;
        return mod;
      });
    }
    return stampPromise;
  };

  const makeStampDecorator =
    (hunt: VistaHunt): PhotoPostcardDecorator =>
    async (ctx2d, width, height) => {
      const stamp = await loadStamp();
      stamp?.drawVistaStamp(ctx2d, width, height, {
        date: hunt.date,
        province: hunt.place.province,
      });
    };

  const savePostcard = async (hunt: VistaHunt, v: VistaView): Promise<boolean> => {
    if (stopped || !spec) return false;
    if (!capture) {
      if (!canRenderCapture || !app.render) return false;
      const captureMod = await safeLazyImport(
        () => import('../postcard/worker-capture.ts'),
        'vista-hunts-capture',
      );
      if (!captureMod || stopped) return false;
      capture = captureMod.createWorkerFrameCapture(app.render);
    }
    const postcardMod = await safeLazyImport(
      () => import('../photo-mode/postcard.ts'),
      'vista-hunts-postcard',
    );
    if (!postcardMod || stopped || !capture || !spec) return false;
    await postcardMod.exportPhotoPostcard({
      capture,
      doc,
      scale: 1,
      decorators: [makeStampDecorator(hunt)],
      filename: vistaPostcardFilename(spec.name, hunt.date),
      meta: {
        spec,
        baseAddress: app.address,
        pos: v.pose.pos,
        look: [v.pose.look.yaw, v.pose.look.pitch],
        timeS: v.timeS,
        origin: typeof win?.location?.origin === 'string' ? win.location.origin : '',
      },
    });
    return true;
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
    now: opts.now ?? (() => Date.now()),
    readView,
    savePostcard,
    writeJournal,
    whenIdle: opts.whenIdle ?? ((work) => whenIdle(win, work)),
    render: (view) => card?.sync(view),
    deferLoadUntilActive: opts.initialVisible === false,
  });
  if (opts.mountCard !== false) {
    const initialVisible = opts.initialVisible !== false;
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
      initialVisible,
      ...(initialVisible ? {} : { onClose: () => card?.setVisible(false) }),
    });
    card.sync(controller.view);
  }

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
    const activeMode =
      (ev as CustomEvent<{ active?: unknown } | undefined>).detail?.active === true;
    if (activeMode) void loadStamp();
    controller.setPhotoMode(activeMode);
  };
  const onPhotoBeforeCompose = (ev: Event): void => {
    if (ev.defaultPrevented) return;
    const detail = (ev as CustomEvent<PhotoBeforeComposeDetail | undefined>).detail;
    if (
      !detail ||
      typeof detail !== 'object' ||
      !detail.pos ||
      !Number.isFinite(detail.timeS) ||
      !Array.isArray(detail.decorators)
    ) {
      return;
    }
    const yaw = Array.isArray(detail.look) && Number.isFinite(detail.look[0]) ? detail.look[0] : 0;
    const pitch =
      Array.isArray(detail.look) && Number.isFinite(detail.look[1]) ? detail.look[1] : 0;
    const prep = controller.preparePhoto({
      pose: { pos: detail.pos, look: { yaw, pitch } },
      timeS: detail.timeS,
    });
    if (prep?.attempt.outcome !== 'solved') return;
    const { hunt } = prep;
    void loadStamp();
    detail.decorators.push(makeStampDecorator(hunt));
    const ringName = detail.spec?.name || spec?.name || '';
    if (!detail.filename && ringName) {
      detail.filename = vistaPostcardFilename(ringName, hunt.date);
    }
  };
  const onPhotoSaved = (): void => {
    controller.commitPhoto();
  };
  const onOpenCard = (ev: Event): void => {
    if (!card) return;
    ev.preventDefault();
    controller.activate();
    card.setVisible(true);
    card.setOpen(true);
  };
  doc.addEventListener(PHOTO_MODE_EVENT, onPhotoMode);
  doc.addEventListener(PHOTO_BEFORE_COMPOSE_EVENT, onPhotoBeforeCompose);
  doc.addEventListener(PHOTO_SAVED_EVENT, onPhotoSaved);
  doc.addEventListener(VISTA_HUNTS_OPEN_EVENT, onOpenCard);

  return {
    controller,
    stop() {
      stopped = true;
      controller.stop();
      doc.removeEventListener(PHOTO_MODE_EVENT, onPhotoMode);
      doc.removeEventListener(PHOTO_BEFORE_COMPOSE_EVENT, onPhotoBeforeCompose);
      doc.removeEventListener(PHOTO_SAVED_EVENT, onPhotoSaved);
      doc.removeEventListener(VISTA_HUNTS_OPEN_EVENT, onOpenCard);
      try {
        offView?.();
        offRing?.();
        if (ownsCapture) capture?.dispose();
      } catch {
        // Teardown never throws.
      }
      card?.dispose();
      card = null;
    },
  };
}
