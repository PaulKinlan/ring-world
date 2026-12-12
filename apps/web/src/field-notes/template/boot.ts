// Field notes on the page (idea W9, design 49, task `web-field-note-template`, #4916), behind
// `?flags=field-notes`. While photo mode is open, the note for the current view sits under its
// controls. Saving a photo saves the note with it: a record of the photo in this feature's own
// store, and a photo entry in the field journal. The note can be copied, and "Save postcard
// with note" writes it across the top of a postcard.
//
// `createFieldNotes` is the logic with the page passed in as plain functions, so it runs in a
// Node test; `attachFieldNotes` wires it to the document.
import type { RingSpec, Water } from '@arcward/core';
import { obs } from '@arcward/obs';
import { type FieldNoteFacts, prepareFieldNoteFacts } from '@arcward/sim';
import { FIELD_JOURNAL_ACTION_EVENT, type FieldJournalActionDetail } from '@arcward/ui';
import { createWater, type RingContext } from '@arcward/worldgen';
import type { App } from '../../app.ts';
import {
  FIELD_JOURNAL_ENTRY_NOTE_EVENT,
  type FieldJournalEntryNoteDetail,
} from '../../journal/note-event.ts';
import {
  buildPhotoPostcardCaption,
  PHOTO_BEFORE_COMPOSE_EVENT,
  PHOTO_SAVED_EVENT,
  type PhotoBeforeComposeDetail,
  type PhotoSavedDetail,
} from '../../photo-mode/postcard.ts';
import { composePostcardBlob } from '../../postcard/compose.ts';
import { createWorkerFrameCapture } from '../../postcard/worker-capture.ts';
import { sharedMainRingContext } from '../../shared-ring-context.ts';
import { drawNoteBand, fieldNotePostcardFilename } from './band.ts';
import {
  type FieldNoteStorage,
  type FieldNoteView,
  noteForPhoto,
  type PhotoNote,
  recordOf,
  saveFieldNoteRecord,
} from './model.ts';
import { createFieldNoteCard, type FieldNoteCardHandle, type FieldNoteCardView } from './ui.ts';

/** `PHOTO_MODE_EVENT` of `photo-mode/boot.ts`, repeated so this file does not load photo mode. */
const PHOTO_MODE_EVENT = 'arcward:photo-mode';
const PHOTO_DRAWER_SELECTOR = '[data-panel="photo-mode"]';
/** How often the note follows the view while photo mode is open. */
const REFRESH_MS = 750;

export interface FieldNotesDeps {
  readonly storage: FieldNoteStorage | null;
  /** The camera now, or null before the first frame. */
  readView(): FieldNoteView | null;
  /** Surface water for a ring, or null when it cannot be made. */
  waterFor(ctx: RingContext): Water | null;
  /** Makes and downloads a postcard that carries `note`. Resolves false when it could not. */
  savePostcard: ((photo: PhotoNote, view: FieldNoteView) => Promise<boolean>) | null;
  /** Adds a photo entry to the field journal, where the camera stands. */
  writeJournal(): void;
  /** Copies text. Called inside the click, so the browser allows it. */
  copyText(text: string): Promise<void>;
  /** Runs work when the page is idle; returns a cancel. */
  whenIdle(work: () => void): () => void;
  /** Optional on-device LanguageModel phrasing hook (#4917). */
  phraseModelNote?: (
    facts: FieldNoteFacts,
    opts: { readonly ctx: RingContext; readonly signal: AbortSignal },
  ) => Promise<string | undefined>;
  render(view: FieldNoteCardView): void;
}

export interface FieldNotesController {
  readonly view: FieldNoteCardView;
  /** The note now on the card, with its facts. */
  readonly photo: PhotoNote | null;
  setRing(ctx: RingContext): void;
  setPhotoMode(active: boolean): void;
  /** The view moved or the time changed: write the note again if the photo would differ. */
  refresh(): void;
  /** A photo was saved by photo mode: save its note with it. */
  photoTaken(overrideView?: FieldNoteView): boolean;
  /** Returns the verified (or cached/active on-device phrased) note text for a photo pose (#5061). */
  noteTextFor(targetView: FieldNoteView, targetCtx?: RingContext): string | undefined;
  copy(): Promise<boolean>;
  savePostcard(): Promise<boolean>;
  stop(): void;
}

const MAX_MODEL_NOTE_CACHE = 24;

export function createFieldNotes(ring: RingContext, deps: FieldNotesDeps): FieldNotesController {
  let ctx = ring;
  let active = false;
  let stopped = false;
  let busy = false;
  let deviceAuthored = false;
  let status = '';
  let photo: PhotoNote | null = null;
  let photoView: FieldNoteView | null = null;
  let cancelIdle: (() => void) | null = null;
  let modelAbort: AbortController | null = null;
  const modelCache = new Map<number, string | null>();
  let view: FieldNoteCardView = {
    visible: false,
    note: '',
    deviceAuthored: false,
    status: '',
    busy: false,
    canPostcard: deps.savePostcard !== null,
  };

  const cancelModel = (): void => {
    modelAbort?.abort();
    modelAbort = null;
  };

  const cacheModelNote = (seed: number, note: string | null): void => {
    if (modelCache.size >= MAX_MODEL_NOTE_CACHE && !modelCache.has(seed)) {
      const oldest = modelCache.keys().next().value;
      if (oldest !== undefined) modelCache.delete(oldest);
    }
    modelCache.set(seed, note);
  };

  const publish = (): void => {
    view = {
      visible: active,
      note: photo?.note ?? '',
      deviceAuthored,
      status,
      busy,
      canPostcard: deps.savePostcard !== null,
    };
    deps.render(view);
  };

  const maybePhraseWithModel = (next: PhotoNote): void => {
    if (!active || stopped || !deps.phraseModelNote) return;
    if (modelCache.has(next.seed)) return;
    cancelModel();
    const ac = new AbortController();
    modelAbort = ac;
    const requestSeed = next.seed;
    void deps
      .phraseModelNote(next.facts, { ctx, signal: ac.signal })
      .then((phrased) => {
        if (modelAbort === ac) modelAbort = null;
        if (stopped || ac.signal.aborted) return;
        cacheModelNote(requestSeed, phrased ?? null);
        if (!active || !phrased) return;
        if (photo?.seed !== requestSeed || !photo) return;
        if (photo.note === phrased && deviceAuthored) return;
        photo = { ...photo, note: phrased };
        deviceAuthored = true;
        publish();
      })
      .catch(() => {
        if (modelAbort === ac) modelAbort = null;
        if (!stopped && !ac.signal.aborted) cacheModelNote(requestSeed, null);
      });
  };

  /** Writes the note for `overrideView` or the current view. True when its words changed. */
  const write = (overrideView?: FieldNoteView): boolean => {
    const now = overrideView ?? deps.readView();
    if (!now) return false;
    try {
      const base = noteForPhoto(ctx, now, { water: deps.waterFor(ctx) });
      const cached = modelCache.get(base.seed);
      const cachedText = typeof cached === 'string' ? cached : null;
      const next = cachedText !== null ? { ...base, note: cachedText } : base;
      const nextDeviceAuthored = cachedText !== null;
      const seedChanged = next.seed !== photo?.seed;
      const changed = next.note !== photo?.note || nextDeviceAuthored !== deviceAuthored;
      if (seedChanged) cancelModel();
      photo = next;
      photoView = now;
      deviceAuthored = nextDeviceAuthored;
      if (active && !modelCache.has(next.seed) && (seedChanged || changed || modelAbort === null)) {
        maybePhraseWithModel(next);
      }
      return changed;
    } catch (err) {
      obs.error(err, { kind: 'field-notes.note' });
      return false;
    }
  };

  const save = (): boolean => {
    if (!photo || !photoView) return false;
    const saved = saveFieldNoteRecord(deps.storage, recordOf(ctx.spec.name, photoView));
    try {
      deps.writeJournal();
    } catch {
      // The journal is optional.
    }
    try {
      obs.event('field-notes.saved', { stored: saved });
    } catch {
      // Telemetry never gets in the way.
    }
    return saved;
  };

  return {
    get view() {
      return view;
    },
    get photo() {
      return photo;
    },
    setRing(next) {
      cancelModel();
      ctx = next;
      photo = null;
      photoView = null;
      deviceAuthored = false;
      status = '';
      if (active) write();
      publish();
    },
    setPhotoMode(next) {
      if (stopped || next === active) return;
      active = next;
      status = '';
      cancelIdle?.();
      cancelIdle = null;
      if (!active) {
        cancelModel();
      } else {
        write();
        // The slow, cached parts (tree of life, feature cells) for the next photos here.
        cancelIdle = deps.whenIdle(() => {
          cancelIdle = null;
          const at = deps.readView();
          if (!stopped && active) prepareFieldNoteFacts(ctx, at?.pose.pos ?? null);
        });
      }
      publish();
    },
    refresh() {
      if (stopped || !active || busy) return;
      if (write()) {
        status = '';
        publish();
      }
    },
    photoTaken(overrideView) {
      if (stopped) return false;
      write(overrideView);
      if (!photo || !photoView) return false;
      const saved = save();
      status = saved ? 'Note saved with this photo.' : 'This note could not be saved.';
      publish();
      return saved;
    },
    noteTextFor(targetView, targetCtx = ctx) {
      if (stopped) return undefined;
      try {
        const computed = noteForPhoto(targetCtx, targetView, {
          water: deps.waterFor(targetCtx),
        });
        if (photo && photo.seed === computed.seed && photo.note.length > 0) {
          return photo.note;
        }
        const cached = modelCache.get(computed.seed);
        if (typeof cached === 'string' && cached.length > 0) return cached;
        return computed.note;
      } catch (err) {
        obs.error(err, { kind: 'field-notes.note' });
        return undefined;
      }
    },
    async copy() {
      if (stopped || !photo) return false;
      try {
        await deps.copyText(photo.note);
        status = 'Note copied.';
      } catch {
        status = 'The note could not be copied.';
        publish();
        return false;
      }
      publish();
      return true;
    },
    async savePostcard() {
      if (stopped || busy || !deps.savePostcard) return false;
      write();
      if (!photo || !photoView) return false;
      busy = true;
      status = '';
      publish();
      let ok = false;
      try {
        ok = await deps.savePostcard(photo, photoView);
      } catch (err) {
        obs.error(err, { kind: 'field-notes.postcard' });
      }
      busy = false;
      if (stopped) return ok;
      if (ok) save();
      status = ok ? 'Postcard saved, with its note.' : 'The postcard could not be made.';
      publish();
      return ok;
    },
    stop() {
      stopped = true;
      cancelModel();
      cancelIdle?.();
      cancelIdle = null;
    },
  };
}

function safeStorage(win: Window | undefined): FieldNoteStorage | null {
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

function viewFromPhotoEventDetail(
  detail: { pos?: unknown; look?: unknown; timeS?: unknown } | undefined,
): FieldNoteView | null {
  if (!detail || typeof detail !== 'object') return null;
  const pos = detail.pos as Record<string, unknown> | undefined;
  if (
    !pos ||
    typeof pos !== 'object' ||
    typeof pos.ts0 !== 'number' ||
    !Number.isFinite(pos.ts0) ||
    typeof pos.s !== 'number' ||
    !Number.isFinite(pos.s) ||
    typeof pos.u !== 'number' ||
    !Number.isFinite(pos.u) ||
    typeof pos.h !== 'number' ||
    !Number.isFinite(pos.h)
  ) {
    return null;
  }
  if (typeof detail.timeS !== 'number' || !Number.isFinite(detail.timeS)) return null;
  const look = Array.isArray(detail.look) ? detail.look : [];
  const yaw = typeof look[0] === 'number' && Number.isFinite(look[0]) ? look[0] : 0;
  const pitch = typeof look[1] === 'number' && Number.isFinite(look[1]) ? look[1] : 0;
  return {
    pose: {
      pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h },
      look: { yaw, pitch },
    },
    timeS: detail.timeS,
  };
}

/** Mounts field notes on the running page. */
export function attachFieldNotes(
  app: App,
  opts: { doc?: Document; win?: Window; mountCard?: boolean } = {},
): { stop(): void; readonly controller: FieldNotesController | null } {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const mountCard = opts.mountCard !== false;
  let spec: RingSpec | undefined = app?.spec;
  if (!doc || !spec) return { stop() {}, controller: null };

  let card: FieldNoteCardHandle | null = null;
  const capture =
    app.render && typeof app.render.on === 'function' && typeof app.render.send === 'function'
      ? createWorkerFrameCapture(app.render)
      : null;
  const waters = new WeakMap<RingContext, Water | null>();

  const readView = (): FieldNoteView | null => {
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

  const savePostcard = async (photo: PhotoNote, v: FieldNoteView): Promise<boolean> => {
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
        drawNoteBand(ctx2d, frame.width, frame.height, photo.note);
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
        link.download = fieldNotePostcardFilename(spec.name, photo.seed);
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
    // A photo entry where the camera stands. The journal keeps the pose and the time, which is
    // all a note is written from. Nothing listens unless the field journal is on.
    const detail: FieldJournalActionDetail = {
      action: 'log-entry',
      kind: 'postcard',
      tags: [],
      glyph: null,
      pinned: false,
    };
    doc.dispatchEvent(new CustomEvent(FIELD_JOURNAL_ACTION_EVENT, { detail }));
  };

  const controller = createFieldNotes(sharedMainRingContext(spec), {
    storage: safeStorage(win),
    readView,
    waterFor(ctx) {
      let water = waters.get(ctx);
      if (water === undefined) {
        try {
          water = createWater(ctx);
        } catch {
          water = null;
        }
        waters.set(ctx, water);
      }
      return water;
    },
    savePostcard: capture ? savePostcard : null,
    writeJournal,
    copyText: (text) =>
      win?.navigator?.clipboard?.writeText
        ? win.navigator.clipboard.writeText(text)
        : Promise.reject(new Error('no clipboard')),
    whenIdle: (work) => whenIdle(win, work),
    phraseModelNote: async (facts, { ctx: ringCtx, signal }) => {
      const host = (win ?? globalThis) as {
        LanguageModel?: unknown;
        ai?: { languageModel?: unknown };
      };
      if (!host?.LanguageModel && !host?.ai?.languageModel) return undefined;
      const { hasAvailableLanguageModel, modelNote } = await import('../model/note.ts');
      if (signal.aborted) return undefined;
      // Check availability before grabbing a GPU frame capture so `'downloadable'`/`'unavailable'` skips readback.
      const ready = await hasAvailableLanguageModel(Boolean(capture), { signal });
      if (!ready || signal.aborted) return undefined;
      let frame: Awaited<ReturnType<NonNullable<typeof capture>['provider']>> | undefined;
      try {
        if (capture) {
          frame = await capture.provider({ scale: 1 });
        }
        if (signal.aborted) return undefined;
        return await modelNote(facts, frame?.source, { ctx: ringCtx, signal });
      } catch {
        return undefined;
      } finally {
        frame?.release?.();
      }
    },
    render: (view) => {
      if (view.visible) card?.place(doc.querySelector(PHOTO_DRAWER_SELECTOR));
      card?.sync(view);
    },
  });
  if (mountCard) {
    card = createFieldNoteCard(doc, {
      onCopy: () => void controller.copy(),
      onPostcard: () => void controller.savePostcard(),
    });
    card.sync(controller.view);
  }

  let timer: ReturnType<typeof setInterval> | null = null;
  const onPhotoMode = (ev: Event): void => {
    const detail = (ev as CustomEvent<{ active?: unknown } | undefined>).detail;
    const active = detail?.active === true;
    controller.setPhotoMode(active);
    // Photo mode also sends this event when its own settings change (the time of day).
    if (active) controller.refresh();
    if (active && timer === null) timer = setInterval(() => controller.refresh(), REFRESH_MS);
    if (!active && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
  // Photo Mode's own "Save Postcard PNG": paint the note band across the top before captioning
  // (#5061), then save the record and journal entry once export succeeds.
  const onPhotoBeforeCompose = (ev: Event): void => {
    if (ev.defaultPrevented) return;
    const detail = (ev as CustomEvent<PhotoBeforeComposeDetail | undefined>).detail;
    if (!detail || !Array.isArray(detail.decorators)) return;
    const targetView = viewFromPhotoEventDetail(detail);
    if (!targetView) return;
    const targetCtx = detail.spec ? sharedMainRingContext(detail.spec) : undefined;
    const noteText = controller.noteTextFor(targetView, targetCtx);
    if (!noteText) return;
    detail.decorators.push((ctx2d, width, height) => {
      drawNoteBand(ctx2d, width, height, noteText);
    });
  };
  const onPhotoSaved = (ev: Event): void => {
    const detail = (ev as CustomEvent<PhotoSavedDetail | undefined>).detail;
    const savedView = viewFromPhotoEventDetail(detail);
    if (
      detail?.spec &&
      (!spec || detail.spec.name !== spec.name || detail.spec.seed !== spec.seed)
    ) {
      spec = detail.spec;
      controller.setRing(sharedMainRingContext(detail.spec));
    }
    controller.photoTaken(savedView ?? undefined);
  };
  let stopped = false;
  const onJournalEntryNote = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<FieldJournalEntryNoteDetail | undefined>).detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const entry = detail.entry;
    if (entry?.kind !== 'postcard') return;
    const targetCtx =
      entry.spec && (!spec || entry.spec.name !== spec.name || entry.spec.seed !== spec.seed)
        ? sharedMainRingContext(entry.spec)
        : undefined;
    const text = controller.noteTextFor(
      {
        pose: {
          pos: entry.pos,
          look: { yaw: entry.look[0], pitch: entry.look[1] },
        },
        timeS: entry.simTimeS,
      },
      targetCtx,
    );
    if (text) detail.text = text;
  };
  doc.addEventListener(PHOTO_MODE_EVENT, onPhotoMode);
  doc.addEventListener(PHOTO_BEFORE_COMPOSE_EVENT, onPhotoBeforeCompose);
  doc.addEventListener(PHOTO_SAVED_EVENT, onPhotoSaved);
  doc.addEventListener(FIELD_JOURNAL_ENTRY_NOTE_EVENT, onJournalEntryNote);
  // Photo mode may have been opened before this module arrived.
  const drawer = doc.querySelector<HTMLElement>(PHOTO_DRAWER_SELECTOR);
  if (drawer && !drawer.hidden) {
    onPhotoMode(new CustomEvent(PHOTO_MODE_EVENT, { detail: { active: true } }));
  }
  const offRing = app.onRingChange?.((next) => {
    if (!next?.spec) return;
    spec = next.spec;
    controller.setRing(sharedMainRingContext(next.spec));
  });

  return {
    controller,
    stop() {
      stopped = true;
      controller.stop();
      if (timer !== null) clearInterval(timer);
      timer = null;
      doc.removeEventListener(PHOTO_MODE_EVENT, onPhotoMode);
      doc.removeEventListener(PHOTO_BEFORE_COMPOSE_EVENT, onPhotoBeforeCompose);
      doc.removeEventListener(PHOTO_SAVED_EVENT, onPhotoSaved);
      doc.removeEventListener(FIELD_JOURNAL_ENTRY_NOTE_EVENT, onJournalEntryNote);
      try {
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
