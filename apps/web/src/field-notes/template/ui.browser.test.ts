// The field note card and the postcard band in a real browser (#4916, #5061).
import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { FIELD_JOURNAL_ACTION_EVENT } from '@arcward/ui';
import { heightAt, ringContext } from '@arcward/worldgen';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../../app.ts';
import { attachPhotoMode, PHOTO_SAVED_EVENT } from '../../photo-mode/boot.ts';
import { drawNoteBand, fieldNotePostcardFilename } from './band.ts';
import { attachFieldNotes } from './boot.ts';
import { loadFieldNoteRecords } from './model.ts';
import { createFieldNoteCard, type FieldNoteCardHandle, type FieldNoteCardView } from './ui.ts';

const NOTE =
  'Taken on rolling, grassy ground in the Bloom downs province, sector basne-gen. ' +
  'In the frame: Maborpi Ridge (about 110 m off) and Garlal Lookout (about 370 m off). ' +
  'Broken cloud, a breeze blowing antispinward, 5 °C in autumn; it is dawn and the star is low.';

const VIEW: FieldNoteCardView = {
  visible: true,
  note: NOTE,
  status: '',
  busy: false,
  canPostcard: true,
};

let card: FieldNoteCardHandle | null = null;
const extras: Element[] = [];
afterEach(() => {
  card?.dispose();
  card = null;
  for (const e of extras.splice(0)) e.remove();
});

describe('the field note card', () => {
  it('is hidden until there is a note to show, then shows it as text', () => {
    card = createFieldNoteCard(document, { onCopy: vi.fn(), onPostcard: vi.fn() });
    expect(card.root.hidden).toBe(true);
    card.sync({ ...VIEW, note: '' });
    expect(card.root.hidden).toBe(true);
    card.sync({ ...VIEW, note: '<img src=x onerror=alert(1)> a note' });
    expect(card.root.hidden).toBe(false);
    expect(card.root.querySelector('img')).toBeNull();
    card.sync(VIEW);
    expect(card.root.querySelector('.aw-fn-note')?.textContent).toBe(NOTE);
    expect((card.root.querySelector('.aw-fn-badge') as HTMLElement | null)?.hidden).toBe(true);
    card.sync({ ...VIEW, deviceAuthored: true });
    const badge = card.root.querySelector('.aw-fn-badge') as HTMLElement | null;
    expect(badge?.hidden).toBe(false);
    expect(badge?.textContent).toBe('written on your device');
    card.sync({ ...VIEW, visible: false });
    expect(card.root.hidden).toBe(true);
  });

  it('calls back for copy and postcard, and holds the postcard button while busy', () => {
    const onCopy = vi.fn();
    const onPostcard = vi.fn();
    card = createFieldNoteCard(document, { onCopy, onPostcard });
    card.sync(VIEW);
    const [copy, postcard] = [...card.root.querySelectorAll<HTMLButtonElement>('button')];
    copy?.click();
    postcard?.click();
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(onPostcard).toHaveBeenCalledTimes(1);

    card.sync({ ...VIEW, busy: true, status: '' });
    expect(postcard?.disabled).toBe(true);
    expect(postcard?.textContent).toBe('Saving…');
    card.sync({ ...VIEW, canPostcard: false });
    expect(postcard?.disabled).toBe(true);
    card.sync({ ...VIEW, status: 'Note copied.' });
    expect(card.root.querySelector('[role="status"]')?.textContent).toBe('Note copied.');
  });

  it('sits at the end of the photo mode drawer when there is one, and floats when not', () => {
    card = createFieldNoteCard(document, { onCopy: vi.fn(), onPostcard: vi.fn() });
    card.sync(VIEW);
    expect(card.root.dataset.floating).toBe('true');
    expect(getComputedStyle(card.root).position).toBe('fixed');

    const drawer = document.createElement('section');
    drawer.dataset.panel = 'photo-mode';
    drawer.appendChild(document.createElement('p'));
    document.body.appendChild(drawer);
    extras.push(drawer);
    card.place(drawer);
    expect(drawer.lastElementChild).toBe(card.root);
    expect(card.root.dataset.floating).toBe('false');
    expect(getComputedStyle(card.root).position).not.toBe('fixed');
    // Buttons are big enough to press.
    for (const b of card.root.querySelectorAll('button')) {
      expect(b.getBoundingClientRect().height).toBeGreaterThanOrEqual(36);
    }
    card.dispose();
    expect(drawer.contains(card.root)).toBe(false);
    card = null;
  });
});

describe('the note on a postcard', () => {
  it('darkens the top of the picture and leaves the bottom alone', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    ctx.fillStyle = 'rgb(120, 160, 200)';
    ctx.fillRect(0, 0, 640, 360);
    drawNoteBand(ctx, 640, 360, NOTE);
    const top = ctx.getImageData(600, 6, 1, 1).data;
    const bottom = ctx.getImageData(320, 340, 1, 1).data;
    expect(top[0] as number).toBeLessThan(80);
    expect([bottom[0], bottom[1], bottom[2]]).toEqual([120, 160, 200]);
    // Some of the top is light: the words.
    const band = ctx.getImageData(0, 0, 640, 80).data;
    let light = 0;
    for (let i = 0; i < band.length; i += 4) if ((band[i] as number) > 200) light++;
    expect(light).toBeGreaterThan(200);
  });

  it('names the file after the ring and the photo', () => {
    expect(fieldNotePostcardFilename('Amber Hollow', 0xabc)).toBe(
      'arcward-field-note-amber-hollow-00000abc.png',
    );
    expect(fieldNotePostcardFilename('', -1)).toBe('arcward-field-note-ring-ffffffff.png');
  });

  it('composes a real PNG postcard with the note band when Photo Mode exports (#5061)', async () => {
    const { spec } = ringSpecFromName('tavu-mirel', presets.small as never) as { spec: RingSpec };
    const ctx = ringContext(spec);
    const h = Math.max(0, heightAt(ctx, 5000, 0, 0)) + 1.7;
    const pos = { ts0: 5000, s: 0, u: 0, h };

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = 640;
    srcCanvas.height = 360;
    const srcCtx = srcCanvas.getContext('2d') as CanvasRenderingContext2D;
    srcCtx.fillStyle = 'rgb(120, 160, 200)';
    srcCtx.fillRect(0, 0, 640, 240);
    srcCtx.fillStyle = 'rgb(70, 120, 60)';
    srcCtx.fillRect(0, 240, 640, 120);

    const storageMap = new Map<string, string>();
    const storage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storageMap.set(k, v),
    };
    const journalEvents: unknown[] = [];
    const onJournal = (ev: Event): void => {
      journalEvents.push((ev as CustomEvent).detail);
    };
    document.addEventListener(FIELD_JOURNAL_ACTION_EVENT, onJournal);

    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: ['photo-mode', 'field-notes'], t: 0.25 },
      flags: ['photo-mode', 'field-notes'],
      sim: { send: () => {}, on: () => () => {} },
      readLiveView: () => ({ tick: 1, pos, look: [0.3, 0] as const }),
      readCurrentView: () => ({
        pos,
        look: [0.3, 0] as const,
        timeS: 1000,
        mode: 'fly' as const,
      }),
      onRingChange: () => () => {},
    } as unknown as App;

    const capture = {
      requestRaw: async () => {
        throw new Error('unused');
      },
      provider: async () => ({
        source: srcCanvas,
        width: 640,
        height: 360,
        via: 'provider' as const,
        nativeScale: 1 as const,
        release() {},
      }),
      dispose() {},
    };

    const composedBlobs: Blob[] = [];
    const notes = attachFieldNotes(app, {
      doc: document,
      win: { ...window, localStorage: storage } as unknown as Window,
      mountCard: false,
    });
    const photo = attachPhotoMode(app, {
      doc: document,
      win: window,
      mountUi: false,
      capture,
      composePostcard: async (source, width, height, opts) => {
        const out = document.createElement('canvas');
        out.width = width;
        out.height = height + 40;
        const outCtx = out.getContext('2d') as CanvasRenderingContext2D;
        outCtx.drawImage(source, 0, 0, width, height);
        outCtx.fillStyle = '#0b0e14';
        outCtx.fillRect(0, height, width, 40);
        outCtx.fillStyle = '#f4eee2';
        outCtx.fillText(opts?.caption?.title ?? '', 16, height + 24);
        const blob = await new Promise<Blob>((resolve, reject) =>
          out.toBlob((b) => (b ? resolve(b) : reject(new Error('no blob'))), 'image/png'),
        );
        composedBlobs.push(blob);
        return { blob, width, height: height + 40 };
      },
    });

    try {
      let savedCount = 0;
      const onSaved = () => {
        savedCount++;
      };
      document.addEventListener(PHOTO_SAVED_EVENT, onSaved);
      try {
        expect(await photo.exportPostcard()).toBe(true);
      } finally {
        document.removeEventListener(PHOTO_SAVED_EVENT, onSaved);
      }
      expect(savedCount).toBe(1);
      expect(journalEvents).toHaveLength(1);
      expect(loadFieldNoteRecords(storage)).toHaveLength(1);
      expect(composedBlobs).toHaveLength(1);

      const bmp = await createImageBitmap(composedBlobs[0] as Blob);
      const checkCanvas = document.createElement('canvas');
      checkCanvas.width = bmp.width;
      checkCanvas.height = bmp.height;
      const checkCtx = checkCanvas.getContext('2d') as CanvasRenderingContext2D;
      checkCtx.drawImage(bmp, 0, 0);
      bmp.close();

      // Top darkened by drawNoteBand; middle preserves painted sky; footer appended below 360px.
      const top = checkCtx.getImageData(600, 6, 1, 1).data;
      const midSky = checkCtx.getImageData(320, 200, 1, 1).data;
      const footer = checkCtx.getImageData(320, 385, 1, 1).data;
      expect(top[0] as number).toBeLessThan(80);
      expect([midSky[0], midSky[1], midSky[2]]).toEqual([120, 160, 200]);
      expect(footer[2] as number).toBeLessThan(40);
      const band = checkCtx.getImageData(0, 0, 640, 80).data;
      let light = 0;
      for (let i = 0; i < band.length; i += 4) if ((band[i] as number) > 200) light++;
      expect(light).toBeGreaterThan(200);
    } finally {
      document.removeEventListener(FIELD_JOURNAL_ACTION_EVENT, onJournal);
      photo.stop();
      notes.stop();
    }
  });
});
