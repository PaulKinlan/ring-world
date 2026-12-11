// The field notes controller with stand-ins for the page (#4916): the note follows the view in
// photo mode, a saved photo saves its note, and copy and postcard report what happened.
import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, ringContext } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import { wrapNote } from './band.ts';
import { createFieldNotes, type FieldNotesDeps } from './boot.ts';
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
