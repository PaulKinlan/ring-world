// The field notes controller with stand-ins for the page (#4916): the note follows the view in
// photo mode, a saved photo saves its note, and copy and postcard report what happened.
import type { RingSpec, SimToMain } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { FIELD_JOURNAL_ACTION_EVENT } from '@arcward/ui';
import { createWater, heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../../app.ts';
import {
  attachPhotoMode,
  PHOTO_BEFORE_COMPOSE_EVENT,
  PHOTO_SAVED_EVENT,
  type PhotoSavedDetail,
} from '../../photo-mode/boot.ts';
import { wrapNote } from './band.ts';
import { attachFieldNotes, createFieldNotes, type FieldNotesDeps } from './boot.ts';
import { type FieldNoteView, loadFieldNoteRecords, noteForPhoto } from './model.ts';
import type { FieldNoteCardView } from './ui.ts';

const { spec } = ringSpecFromName('tavu-mirel', presets.small as never) as { spec: RingSpec };
const ctx = ringContext(spec);

function viewAt(ts0: number, yaw: number, timeS: number): FieldNoteView {
  const h = Math.max(0, heightAt(ctx, ts0, 0, 0)) + 1.7;
  return { pose: { pos: { ts0, s: 0, u: 0, h }, look: { yaw, pitch: 0 } }, timeS };
}

function harness(over: Partial<FieldNotesDeps> = {}) {
  const data = new Map<string, string>();
  const idle: (() => void)[] = [];
  const state = {
    view: viewAt(5000, 0, 1000) as FieldNoteView | null,
    renders: [] as FieldNoteCardView[],
    journal: 0,
    copied: [] as string[],
    postcards: [] as string[],
    postcardWorks: true,
  };
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
  const deps: FieldNotesDeps = {
    storage,
    readView: () => state.view,
    waterFor: () => null,
    savePostcard: async (photo) => {
      state.postcards.push(photo.note);
      return state.postcardWorks;
    },
    writeJournal: () => {
      state.journal++;
    },
    copyText: async (text) => {
      state.copied.push(text);
    },
    whenIdle: (work) => {
      idle.push(work);
      return () => {};
    },
    render: (view) => state.renders.push(view),
    ...over,
  };
  return { state, storage, idle, controller: createFieldNotes(ctx, deps) };
}

describe('field notes on the page', () => {
  it('shows nothing until photo mode opens, then the note for the view', () => {
    const { state, controller, idle } = harness();
    expect(controller.view.visible).toBe(false);
    controller.refresh();
    expect(state.renders.length).toBe(0);

    controller.setPhotoMode(true);
    expect(controller.view.visible).toBe(true);
    expect(controller.view.note).toBe(noteForPhoto(ctx, state.view as FieldNoteView).note);
    expect(controller.view.note.length).toBeGreaterThan(40);
    // The slow parts are warmed when the page is idle, not in the click.
    expect(idle.length).toBe(1);
    for (const work of idle) work();

    controller.setPhotoMode(false);
    expect(controller.view.visible).toBe(false);
  });

  it('follows the view: a new note when the photo would differ, no redraw when it would not', () => {
    const { state, controller } = harness();
    controller.setPhotoMode(true);
    const before = state.renders.length;
    controller.refresh();
    expect(state.renders.length).toBe(before);
    state.view = viewAt(5000, 2, 1000);
    controller.refresh();
    expect(state.renders.length).toBe(before + 1);
    expect(controller.photo?.seed).toBe(noteForPhoto(ctx, state.view).seed);
  });

  it('saves the note with a photo: a record of the photo and a journal entry', () => {
    const { state, storage, controller } = harness();
    controller.setPhotoMode(true);
    expect(controller.photoTaken()).toBe(true);
    expect(controller.view.status).toBe('Note saved with this photo.');
    expect(state.journal).toBe(1);
    const records = loadFieldNoteRecords(storage);
    expect(records.length).toBe(1);
    expect(records[0]?.ring).toBe('tavu-mirel');
    expect(records[0]?.timeS).toBe(1000);
    // Moving on clears the "saved" line.
    state.view = viewAt(5000, 1, 1000);
    controller.refresh();
    expect(controller.view.status).toBe('');
  });

  it('says so when the note cannot be saved', () => {
    const { controller, state } = harness({ storage: null });
    controller.setPhotoMode(true);
    expect(controller.photoTaken()).toBe(false);
    expect(controller.view.status).toBe('This note could not be saved.');
    expect(state.journal).toBe(1);
  });

  it('copies the note, and says when it could not', async () => {
    const ok = harness();
    ok.controller.setPhotoMode(true);
    expect(await ok.controller.copy()).toBe(true);
    expect(ok.state.copied).toEqual([ok.controller.view.note]);
    expect(ok.controller.view.status).toBe('Note copied.');

    const refused = harness({ copyText: () => Promise.reject(new Error('denied')) });
    refused.controller.setPhotoMode(true);
    expect(await refused.controller.copy()).toBe(false);
    expect(refused.controller.view.status).toBe('The note could not be copied.');
  });

  it('makes a postcard with the note on it, once at a time, and saves the note with it', async () => {
    const { state, storage, controller } = harness();
    controller.setPhotoMode(true);
    const first = controller.savePostcard();
    expect(controller.view.busy).toBe(true);
    expect(await controller.savePostcard()).toBe(false);
    expect(await first).toBe(true);
    expect(controller.view.busy).toBe(false);
    expect(state.postcards).toEqual([controller.view.note]);
    expect(controller.view.status).toBe('Postcard saved, with its note.');
    expect(loadFieldNoteRecords(storage).length).toBe(1);

    state.postcardWorks = false;
    expect(await controller.savePostcard()).toBe(false);
    expect(controller.view.status).toBe('The postcard could not be made.');
  });

  it('offers no postcard without a renderer, and writes a new note on a new ring', () => {
    const { controller, state } = harness({ savePostcard: null });
    controller.setPhotoMode(true);
    expect(controller.view.canPostcard).toBe(false);
    const other = ringContext(
      (ringSpecFromName('amber-hollow', presets.small as never) as { spec: RingSpec }).spec,
    );
    const before = controller.view.note;
    controller.setRing(other);
    expect(controller.view.note).toBe(noteForPhoto(other, state.view as FieldNoteView).note);
    expect(controller.view.note).not.toBe(before);
  });

  it('does nothing after stop, and before the first frame', async () => {
    const early = harness();
    early.state.view = null;
    early.controller.setPhotoMode(true);
    expect(early.controller.view.note).toBe('');
    expect(early.controller.photoTaken()).toBe(false);
    expect(await early.controller.savePostcard()).toBe(false);

    const { controller, state } = harness();
    controller.setPhotoMode(true);
    controller.stop();
    const renders = state.renders.length;
    controller.refresh();
    expect(controller.photoTaken()).toBe(false);
    expect(await controller.copy()).toBe(false);
    expect(state.renders.length).toBe(renders);
  });

  it('shows deviceAuthored badge note when phraseModelNote succeeds, falls back on undefined, and aborts on view/stop changes', async () => {
    const templateFirst = harness({
      phraseModelNote: async () => 'Model phrased note.',
    });
    templateFirst.controller.setPhotoMode(true);
    expect(templateFirst.controller.view.deviceAuthored).toBe(false);
    await vi.waitFor(() => {
      expect(templateFirst.controller.view.note).toBe('Model phrased note.');
    });
    expect(templateFirst.controller.view.deviceAuthored).toBe(true);

    const phraseFallbackSpy = vi.fn(async () => undefined);
    const fallback = harness({
      phraseModelNote: phraseFallbackSpy,
    });
    fallback.controller.setPhotoMode(true);
    await vi.waitFor(() => {
      expect(phraseFallbackSpy).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    fallback.controller.refresh();
    fallback.controller.refresh();
    fallback.controller.refresh();
    expect(phraseFallbackSpy).toHaveBeenCalledTimes(1);
    expect(fallback.controller.view.deviceAuthored).toBe(false);
    expect(fallback.controller.view.note).toBe(
      noteForPhoto(ctx, fallback.state.view as FieldNoteView).note,
    );

    let aborted = false;
    const cancelCheck = harness({
      phraseModelNote: async (_facts, { signal }) => {
        signal.addEventListener('abort', () => {
          aborted = true;
        });
        return undefined;
      },
    });
    cancelCheck.controller.setPhotoMode(true);
    cancelCheck.controller.stop();
    expect(aborted).toBe(true);
  });

  it('resolves pose notes for postcard decorators without clobbering active view (#5061)', async () => {
    const other = viewAt(12000, 1.4, 2400);
    const { state, controller } = harness({
      phraseModelNote: async () => 'Model phrased active note.',
    });
    controller.setPhotoMode(true);
    await vi.waitFor(() => {
      expect(controller.view.note).toBe('Model phrased active note.');
    });
    expect(controller.noteTextFor(state.view as FieldNoteView)).toBe('Model phrased active note.');
    expect(controller.noteTextFor(other)).toBe(noteForPhoto(ctx, other).note);
    controller.stop();
    expect(controller.noteTextFor(other)).toBeUndefined();
  });
});

describe('Photo Mode postcard decorator (#5061)', () => {
  it('draws the field note across Photo Mode own Save Postcard PNG and logs on PHOTO_SAVED_EVENT', async () => {
    const initial = viewAt(5000, 0.2, 1000);
    const storageMap = new Map<string, string>();
    const drawnText: string[] = [];
    const journalDetails: unknown[] = [];
    const savedDetails: PhotoSavedDetail[] = [];

    class HookDoc extends EventTarget {
      readonly head = { appendChild: () => {} };
      readonly documentElement = {
        classList: { add: () => {}, remove: () => {}, contains: () => false },
      };
      readonly body = {
        appendChild: () => {},
        classList: { add: () => {}, remove: () => {}, contains: () => false },
      };
      querySelector() {
        return null;
      }
      querySelectorAll() {
        return [];
      }
      getElementById() {
        return null;
      }
      createElement(tag: string) {
        if (tag === 'canvas') {
          return {
            width: 0,
            height: 0,
            getContext(kind: string) {
              if (kind !== '2d') return null;
              return {
                imageSmoothingEnabled: false,
                imageSmoothingQuality: 'low',
                shadowColor: '',
                shadowBlur: 0,
                fillStyle: '',
                textAlign: 'left',
                textBaseline: 'alphabetic',
                font: '',
                drawImage: () => {},
                save: () => {},
                restore: () => {},
                createLinearGradient: () => ({ addColorStop: () => {} }),
                fillRect: () => {},
                measureText: (line: string) => ({ width: line.length * 8 }),
                fillText: (line: string) => {
                  drawnText.push(line);
                },
              };
            },
          };
        }
        return {
          href: '',
          download: '',
          rel: '',
          style: {},
          click: () => {},
          remove: () => {},
        };
      }
    }

    const doc = new HookDoc();
    doc.addEventListener(FIELD_JOURNAL_ACTION_EVENT, (ev) => {
      journalDetails.push((ev as CustomEvent).detail);
    });
    doc.addEventListener(PHOTO_SAVED_EVENT, (ev) => {
      savedDetails.push((ev as CustomEvent<PhotoSavedDetail>).detail);
    });

    const storage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storageMap.set(k, v),
    };
    const win = Object.assign(new EventTarget(), {
      location: { origin: 'https://arcward.app' },
      localStorage: storage,
    });
    const simListeners = new Set<(m: SimToMain) => void>();
    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: ['photo-mode', 'field-notes'], t: 0.25 },
      flags: ['photo-mode', 'field-notes'],
      sim: {
        send: () => {},
        on: (kind: string, cb: (m: SimToMain) => void) => {
          if (kind === 'view') {
            simListeners.add(cb);
            return () => simListeners.delete(cb);
          }
          return () => {};
        },
      },
      readLiveView: () => ({
        tick: 1,
        pos: initial.pose.pos,
        look: [initial.pose.look.yaw, initial.pose.look.pitch] as const,
      }),
      readCurrentView: () => ({
        pos: initial.pose.pos,
        look: [initial.pose.look.yaw, initial.pose.look.pitch] as const,
        timeS: initial.timeS,
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const capture = {
      requestRaw: async () => {
        throw new Error('unused');
      },
      provider: async () => ({
        source: {} as CanvasImageSource,
        width: 640,
        height: 360,
        via: 'provider' as const,
        nativeScale: 1 as const,
        release() {},
      }),
      dispose() {},
    };

    const notes = attachFieldNotes(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      mountCard: false,
    });
    const photo = attachPhotoMode(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      mountUi: false,
      capture,
      composePostcard: async (_source, width, height) => ({
        blob: new Blob(['png-bytes'], { type: 'image/png' }),
        width,
        height,
      }),
    });

    try {
      // Cancelled compose does not store a field note or write a journal entry.
      const cancelOnce = (ev: Event) => ev.preventDefault();
      doc.addEventListener(PHOTO_BEFORE_COMPOSE_EVENT, cancelOnce);
      expect(await photo.exportPostcard()).toBe(false);
      doc.removeEventListener(PHOTO_BEFORE_COMPOSE_EVENT, cancelOnce);
      expect(drawnText).toHaveLength(0);
      expect(loadFieldNoteRecords(storage)).toHaveLength(0);
      expect(journalDetails).toHaveLength(0);

      // Exporting via Photo Mode draws the note band via PHOTO_BEFORE_COMPOSE_EVENT and saves record + journal.
      const expected = noteForPhoto(ctx, initial, { water: createWater(ctx) }).note;
      expect(await photo.exportPostcard()).toBe(true);
      expect(savedDetails).toHaveLength(1);
      const rendered = drawnText.join(' ').replace(/…$/, '');
      expect(rendered.length).toBeGreaterThan(20);
      expect(expected.startsWith(rendered)).toBe(true);
      expect(loadFieldNoteRecords(storage)).toHaveLength(1);
      expect(journalDetails).toMatchObject([{ action: 'log-entry', kind: 'postcard', tags: [] }]);

      // Detaching stops further decoration or saving.
      notes.stop();
      const linesBefore = drawnText.length;
      expect(await photo.exportPostcard()).toBe(true);
      expect(drawnText).toHaveLength(linesBefore);
      expect(loadFieldNoteRecords(storage)).toHaveLength(1);
      expect(journalDetails).toHaveLength(1);
    } finally {
      photo.stop();
      notes.stop();
    }
  });

  it('regenerates non-persisted field notes for postcard entries via FIELD_JOURNAL_ENTRY_NOTE_EVENT (#5061)', async () => {
    const doc = Object.assign(new EventTarget(), { querySelector: () => null });
    const data = new Map<string, string>();
    const storage = {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
    };
    const { spec: ringSpec } = ringSpecFromName('amber-hollow', presets.small as never);
    const localCtx = ringContext(ringSpec);
    const view: FieldNoteView = {
      pose: { pos: { ts0: 0, s: 250, u: 12, h: 15 }, look: { yaw: 0.5, pitch: 0.1 } },
      timeS: 600,
    };
    const app = {
      spec: ringSpec,
      address: { ring: ringSpec.name, overrides: {}, flags: ['field-notes', 'field-journal'] },
      readCurrentView: () => ({
        pos: view.pose.pos,
        look: [view.pose.look.yaw, view.pose.look.pitch] as const,
        timeS: view.timeS,
      }),
      readLiveView: () => ({
        tick: 1,
        pos: view.pose.pos,
        look: [view.pose.look.yaw, view.pose.look.pitch] as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const { FIELD_JOURNAL_ENTRY_NOTE_EVENT } = await import('../../journal/note-event.ts');
    const win = Object.assign(new EventTarget(), {
      location: { origin: 'https://arcward.app' },
      localStorage: storage,
    });
    const notes = attachFieldNotes(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      mountCard: false,
    });
    try {
      const expected = noteForPhoto(localCtx, view, { water: createWater(localCtx) }).note;
      const postcardDetail = {
        entry: {
          id: 'p-1',
          kind: 'postcard' as const,
          spec: ringSpec,
          pos: view.pose.pos,
          look: [view.pose.look.yaw, view.pose.look.pitch] as const,
          simTimeS: view.timeS,
          provinceId: 0,
          sectorCode: '000',
          elevationM: 15,
        },
        text: '',
      };
      doc.dispatchEvent(
        new CustomEvent(FIELD_JOURNAL_ENTRY_NOTE_EVENT, { detail: postcardDetail }),
      );
      expect(postcardDetail.text).toBe(expected);

      // Non-postcard entries receive no field note.
      const surveyDetail = {
        entry: { ...postcardDetail.entry, id: 's-1', kind: 'survey' as const },
        text: '',
      };
      doc.dispatchEvent(new CustomEvent(FIELD_JOURNAL_ENTRY_NOTE_EVENT, { detail: surveyDetail }));
      expect(surveyDetail.text).toBe('');

      notes.stop();
      const afterStop = { entry: postcardDetail.entry, text: '' };
      doc.dispatchEvent(new CustomEvent(FIELD_JOURNAL_ENTRY_NOTE_EVENT, { detail: afterStop }));
      expect(afterStop.text).toBe('');
    } finally {
      notes.stop();
    }
  });
});

describe('wrapNote', () => {
  const measure = (line: string): number => line.length * 10;
  it('breaks on spaces within the width', () => {
    const lines = wrapNote('one two three four five six seven', 100, 5, measure);
    expect(lines).toEqual(['one two', 'three four', 'five six', 'seven']);
    for (const line of lines) expect(measure(line)).toBeLessThanOrEqual(100);
  });
  it('cuts with an ellipsis when the lines run out', () => {
    const lines = wrapNote('one two three four five six seven eight nine', 100, 2, measure);
    expect(lines.length).toBe(2);
    expect(lines[1]?.endsWith('…')).toBe(true);
    expect(measure(lines[1] as string)).toBeLessThanOrEqual(100);
  });
  it('keeps a single over-long word rather than looping', () => {
    expect(wrapNote('antidisestablishmentarianism', 50, 3, measure)).toEqual([
      'antidisestablishmentarianism',
    ]);
    expect(wrapNote('', 50, 3, measure)).toEqual([]);
  });
});
