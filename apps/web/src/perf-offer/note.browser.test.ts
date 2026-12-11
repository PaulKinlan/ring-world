// The "where to change it" note after the lighter-graphics offer (#4829).
import { OPTIONS_OPEN_EVENT } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GRAPHICS_NOTE_ID,
  GRAPHICS_NOTE_MS,
  GRAPHICS_NOTE_STYLE_ID,
  graphicsNoteText,
  showGraphicsNote,
} from './note.ts';

const note = (): HTMLElement | null => document.getElementById(GRAPHICS_NOTE_ID);

afterEach(() => {
  vi.useRealTimers();
  note()?.remove();
  document.getElementById(GRAPHICS_NOTE_STYLE_ID)?.remove();
  document.body.replaceChildren();
});

describe('graphicsNoteText', () => {
  it('says what the graphics are now and where to change them, in the words Options uses', () => {
    expect(graphicsNoteText('lighter')).toBe(
      'Graphics quality is now Low (lighter). Change it any time in ⚙ Options, under Graphics quality.',
    );
    expect(graphicsNoteText('kept')).toBe(
      'Graphics quality stays on High. Change it any time in ⚙ Options, under Graphics quality.',
    );
  });
});

describe('showGraphicsNote', () => {
  it('shows the note with an Open Options button and goes away by itself', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    showGraphicsNote(document, 'lighter');
    expect(note()?.textContent).toContain(graphicsNoteText('lighter'));
    expect(note()?.getAttribute('role')).toBe('status');
    expect(note()?.querySelector('[data-action="open-options"]')?.textContent).toBe('Open Options');
    vi.advanceTimersByTime(GRAPHICS_NOTE_MS - 1);
    expect(note()).not.toBeNull();
    vi.advanceTimersByTime(2);
    expect(note()).toBeNull();
    expect(document.getElementById(GRAPHICS_NOTE_STYLE_ID)).toBeNull();
  });

  it('"Open Options" asks Options to open on the graphics quality row and removes the note', () => {
    const asked: unknown[] = [];
    const onOpen = (ev: Event): void => void asked.push((ev as CustomEvent).detail);
    document.addEventListener(OPTIONS_OPEN_EVENT, onOpen);
    try {
      showGraphicsNote(document, 'kept');
      note()?.querySelector<HTMLButtonElement>('[data-action="open-options"]')?.click();
      expect(asked).toEqual([{ open: true, focus: 'quality' }]);
      expect(note()).toBeNull();
    } finally {
      document.removeEventListener(OPTIONS_OPEN_EVENT, onOpen);
    }
  });

  it('draws the eye to the Options button while it shows, and stops when it is closed', () => {
    const options = document.createElement('section');
    options.dataset.panel = 'options';
    document.body.append(options);
    showGraphicsNote(document, 'lighter');
    expect(options.hasAttribute('data-aw-attention')).toBe(true);
    note()?.querySelector<HTMLButtonElement>('[data-action="close"]')?.click();
    expect(note()).toBeNull();
    expect(options.hasAttribute('data-aw-attention')).toBe(false);
  });

  it('keeps one note at a time and keeps its clicks away from the game', () => {
    let leaked = 0;
    const onClick = (): void => void leaked++;
    window.addEventListener('click', onClick);
    try {
      showGraphicsNote(document, 'lighter');
      const remove = showGraphicsNote(document, 'kept');
      expect(document.querySelectorAll(`#${GRAPHICS_NOTE_ID}`)).toHaveLength(1);
      expect(note()?.textContent).toContain(graphicsNoteText('kept'));
      note()?.click();
      expect(leaked).toBe(0);
      remove();
      remove();
      expect(note()).toBeNull();
    } finally {
      window.removeEventListener('click', onClick);
    }
  });
});
