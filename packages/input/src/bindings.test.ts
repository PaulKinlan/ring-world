import { INPUT_BUTTONS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { ACTION_BUTTON_BITS, ACTIONS, compileBindings, defaultBindings } from './bindings.ts';

describe('bindings', () => {
  it('binds every action by default', () => {
    for (const a of ACTIONS) expect(defaultBindings[a].length).toBeGreaterThan(0);
  });

  it('compiles codes to action indexes, allowing shared codes', () => {
    const m = compileBindings({ ...defaultBindings, jump: ['Space', 'KeyW'] });
    expect(m.get('KeyW')).toEqual([ACTIONS.indexOf('moveForward'), ACTIONS.indexOf('jump')]);
    expect(m.get('Escape')).toEqual([ACTIONS.indexOf('releasePointer')]);
  });

  it('maps button actions onto distinct snapshot bits', () => {
    const bits = Object.values(ACTION_BUTTON_BITS).filter((b) => b !== 0);
    expect(new Set(bits).size).toBe(bits.length);
    expect(bits).not.toContain(INPUT_BUTTONS.pointerLocked);
  });

  it('includes keyboard defaults for fly speed and pointer-lock cursor release', () => {
    expect(defaultBindings.speedUp).toEqual(expect.arrayContaining(['BracketRight', 'Equal']));
    expect(defaultBindings.speedDown).toEqual(expect.arrayContaining(['BracketLeft', 'Minus']));
    expect(defaultBindings.togglePointerLock).toContain('Tab');
    expect(defaultBindings.holdReleasePointer).toEqual(
      expect.arrayContaining(['AltLeft', 'AltRight']),
    );
  });
});
