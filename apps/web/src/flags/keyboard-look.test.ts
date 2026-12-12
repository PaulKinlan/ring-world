import { defaultBindings, keyboardLookBindings } from '@arcward/input';
import { describe, expect, it } from 'vitest';
import type { AppOptions } from '../app.ts';
import touch from './input-touch-and-drag-look.ts';
import keyboardLook from './keyboard-look.ts';

const opts = (search: string): AppOptions =>
  ({
    canvas: {} as HTMLCanvasElement,
    message: {} as HTMLElement,
    location: { pathname: '/', search, hash: '' },
  }) as AppOptions;

describe('keyboard-look flag', () => {
  it('selects the arrow-key look bindings on its own, with the touch flag off', () => {
    // `?flags=no-input-touch-and-drag-look,keyboard-look`: only keyboard-look's configure runs.
    const o = opts('?flags=no-input-touch-and-drag-look,keyboard-look');
    keyboardLook.configure?.(o);
    expect(o.inputOptions?.bindings).toBe(keyboardLookBindings);
    expect(o.inputOptions?.touch).toBeUndefined();
  });

  it('agrees with the touch flag when both are on, in either order', () => {
    for (const order of [
      [keyboardLook, touch],
      [touch, keyboardLook],
    ]) {
      const o = opts('?flags=input-touch-and-drag-look,keyboard-look');
      for (const f of order) f.configure?.(o);
      expect(o.inputOptions?.bindings).toBe(keyboardLookBindings);
      expect(o.inputOptions?.touch).toEqual({});
    }
  });

  it('leaves the default bindings alone when it is off', () => {
    const o = opts('?flags=input-touch-and-drag-look');
    touch.configure?.(o);
    expect(o.inputOptions?.bindings).toBe(defaultBindings);
  });
});
