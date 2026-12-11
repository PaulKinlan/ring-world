// The hunt card and the postcard stamp in a real browser (#4945).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { drawVistaStamp, vistaPostcardFilename } from './stamp.ts';
import { createVistaCard, type VistaCardHandle, type VistaCardView } from './ui.ts';

const VIEW: VistaCardView = {
  date: '2026-12-11',
  today: true,
  clue: 'The arch burns over a peak somewhere in Blue shelf country, in the dead of night.',
  plainClue: 'Look for a peak about 200 km antispinward of the landing ground.',
  solved: false,
  hint: 'Right place, wrong time.',
  busy: false,
  rows: [
    { date: '2026-12-11', dayIndex: 20798, clue: 'Today’s clue', today: true, solved: false },
    { date: '2026-12-10', dayIndex: 20797, clue: 'Yesterday’s clue', today: false, solved: true },
  ],
};

let card: VistaCardHandle | null = null;
afterEach(() => {
  card?.dispose();
  card = null;
});

describe('the vista hunt card', () => {
  it('shows the clue and the hint, and the plainer clue only when asked', () => {
    const onPlainClue = vi.fn();
    card = createVistaCard(document, { onTakePhoto: vi.fn(), onSelect: vi.fn(), onPlainClue });
    card.sync(VIEW);
    const root = card.root;
    expect(root.querySelector('.aw-vh-clue')?.textContent).toBe(VIEW.clue);
    expect(root.querySelector('[role="status"]')?.textContent).toBe('Right place, wrong time.');
    const plain = root.querySelector<HTMLElement>('.aw-vh-plain');
    expect(plain?.hidden).toBe(true);
    expect(root.textContent).not.toContain('antispinward');

    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.aw-vh-row button')];
    const plainBtn = buttons.find((b) => b.textContent === 'Plainer clue');
    plainBtn?.click();
    expect(plain?.hidden).toBe(false);
    expect(plain?.textContent).toBe(VIEW.plainClue);
    expect(onPlainClue).toHaveBeenCalledTimes(1);
    expect(plainBtn?.getAttribute('aria-pressed')).toBe('true');
    // Another day's plainer clue stays hidden until it is asked for too.
    card.sync({ ...VIEW, date: '2026-12-10', today: false, plainClue: 'Another plain clue' });
    expect(plain?.hidden).toBe(true);
  });

  it('takes the photo, lists the week and collapses', () => {
    const onTakePhoto = vi.fn();
    const onSelect = vi.fn();
    card = createVistaCard(document, { onTakePhoto, onSelect });
    card.sync(VIEW);
    const root = card.root;
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('.aw-vh-row button')];
    buttons.find((b) => b.textContent === 'Take the hunt photo')?.click();
    expect(onTakePhoto).toHaveBeenCalledTimes(1);

    const week = root.querySelector<HTMLElement>('.aw-vh-week');
    expect(week?.hidden).toBe(true);
    buttons.find((b) => b.textContent === 'Last week')?.click();
    expect(week?.hidden).toBe(false);
    const days = [...root.querySelectorAll<HTMLButtonElement>('.aw-vh-day')];
    expect(days.map((d) => d.textContent)).toEqual([
      'Today · openToday’s clue',
      '2026-12-10 · solvedYesterday’s clue',
    ]);
    expect(days[0]?.getAttribute('aria-current')).toBe('true');
    days[1]?.click();
    expect(onSelect).toHaveBeenCalledWith('2026-12-10');

    card.sync({ ...VIEW, solved: true });
    const photo = root.querySelector<HTMLButtonElement>('.aw-vh-row button');
    expect(photo?.disabled).toBe(true);
    expect(photo?.textContent).toBe('Solved');

    card.setOpen(true);
    root.querySelector<HTMLButtonElement>('.aw-vh-head button')?.click();
    expect(root.dataset.open).toBe('false');
    expect(getComputedStyle(root.querySelector('.aw-vh-body') as Element).display).toBe('none');

    // Clean view (photo mode's "hide HUD") hides the card.
    document.documentElement.classList.add('aw-clean');
    expect(getComputedStyle(root).display).toBe('none');
    document.documentElement.classList.remove('aw-clean');
    card.dispose();
    card = null;
    expect(document.querySelector('.aw-vista-hunt')).toBeNull();
    expect(document.getElementById('aw-vista-hunts-style')).toBeNull();
  });
});

describe('the postcard stamp', () => {
  it('draws in the top right corner and nowhere else', () => {
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    ctx.fillStyle = '#204060';
    ctx.fillRect(0, 0, 640, 360);
    drawVistaStamp(ctx, 640, 360, { date: '2026-12-11', province: 'Blue shelf' });
    const changed = (x: number, y: number, w: number, h: number): number => {
      const px = ctx.getImageData(x, y, w, h).data;
      let n = 0;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i] !== 0x20 || px[i + 1] !== 0x40 || px[i + 2] !== 0x60) n++;
      }
      return n;
    };
    expect(changed(520, 0, 120, 110)).toBeGreaterThan(1500);
    expect(changed(0, 0, 400, 360)).toBe(0);
    expect(changed(0, 200, 640, 160)).toBe(0);
    expect(vistaPostcardFilename('Tavu Mirel', '2026-12-11')).toBe(
      'arcward-vista-tavu-mirel-2026-12-11.png',
    );
    expect(vistaPostcardFilename('', '2026-12-11')).toBe('arcward-vista-ring-2026-12-11.png');
  });
});
