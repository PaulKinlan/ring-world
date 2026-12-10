import { defaultBindings, keyboardLookBindings } from '@arcward/input';
import { describe, expect, it } from 'vitest';
import type { AppOptions } from '../app.ts';
import flag from './input-touch-and-drag-look.ts';

const opts = (search: string): AppOptions =>
  ({
    canvas: {} as HTMLCanvasElement,
    message: {} as HTMLElement,
    location: { pathname: '/', search, hash: '' },
  }) as AppOptions;

describe('input-touch-and-drag-look flag', () => {
  it('turns on touch, drag-to-look, and default traversal-feel with the default bindings', () => {
    const o = opts('?flags=input-touch-and-drag-look');
    flag.configure?.(o);
    expect(o.inputOptions?.touch).toEqual({});
    expect(o.inputOptions?.dragLook).toEqual({});
    expect(o.inputOptions?.bindings).toBe(defaultBindings);
    expect(o.workerFlags).toContain('traversal-feel');
  });

  it('honours no-traversal-feel and -traversal-feel opt-outs', () => {
    for (const optOut of ['no-traversal-feel', '-traversal-feel']) {
      const o = opts(`?flags=input-touch-and-drag-look,${optOut}`);
      flag.configure?.(o);
      expect(o.workerFlags ?? []).not.toContain('traversal-feel');
    }
  });

  it('selects keyboard look with keyboard-look in the flags', () => {
    const o = opts('?flags=input-touch-and-drag-look,keyboard-look');
    flag.configure?.(o);
    expect(o.inputOptions?.bindings).toBe(keyboardLookBindings);
  });
});
