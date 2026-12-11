// The field note card and the postcard band in a real browser (#4916).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawNoteBand, fieldNotePostcardFilename } from './band.ts';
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
});
