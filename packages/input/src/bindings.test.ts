import { INPUT_BUTTONS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  ACTION_BUTTON_BITS,
  ACTIONS,
  compileBindings,
  defaultBindings,
  keyboardLookBindings,
  VIRTUAL_CODES,
} from './bindings.ts';

const LOOK_ACTIONS = new Set(['lookUp', 'lookDown', 'lookLeft', 'lookRight']);

describe('bindings', () => {
  it('binds every action by default except keyboard look', () => {
    for (const a of ACTIONS) {
      if (LOOK_ACTIONS.has(a)) expect(defaultBindings[a]).toEqual([]);
      else expect(defaultBindings[a].length).toBeGreaterThan(0);
    }
  });

  it('keeps the arrows on movement by default', () => {
    expect(defaultBindings.moveForward).toEqual(['KeyW', 'ArrowUp']);
    expect(defaultBindings.moveRight).toEqual(['KeyD', 'ArrowRight']);
  });

  it('keyboard-look preset moves on WASD and looks on the arrows', () => {
    const m = compileBindings(keyboardLookBindings);
    expect(m.get('KeyW')).toEqual([ACTIONS.indexOf('moveForward')]);
    expect(m.get('ArrowUp')).toEqual([ACTIONS.indexOf('lookUp')]);
    expect(m.get('ArrowLeft')).toEqual([ACTIONS.indexOf('lookLeft')]);
    expect(m.get('Space')).toEqual([ACTIONS.indexOf('jump')]);
  });

  it('always compiles the virtual codes for on-screen buttons', () => {
    const m = compileBindings({ ...defaultBindings, survey: [] });
    expect(m.get(VIRTUAL_CODES.survey)).toEqual([ACTIONS.indexOf('survey')]);
    expect(m.get(VIRTUAL_CODES.flyToggle)).toEqual([ACTIONS.indexOf('flyToggle')]);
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

  it('ignores empty or non-string binding codes (#1040)', () => {
    const m = compileBindings({
      ...defaultBindings,
      jump: ['', 'Space', undefined as unknown as string],
    });
    expect(m.has('')).toBe(false);
    expect(m.get('Space')).toEqual([ACTIONS.indexOf('jump')]);
  });

  it('guards nullish bindings, non-array iterable strings, and inherited prototype keys', () => {
    const nullMap = compileBindings(null as unknown as typeof defaultBindings);
    expect(nullMap.get(VIRTUAL_CODES.jump)).toEqual([ACTIONS.indexOf('jump')]);
    expect(nullMap.has('KeyW')).toBe(false);

    // Passing a string instead of a string[] must not iterate individual characters ('S','p','a','c','e').
    const strMap = compileBindings({
      ...defaultBindings,
      jump: 'Space' as unknown as readonly string[],
    });
    expect(strMap.has('S')).toBe(false);
    expect(strMap.has('Space')).toBe(false);
    expect(strMap.get(VIRTUAL_CODES.jump)).toEqual([ACTIONS.indexOf('jump')]);

    // Prototype-inherited binding properties are ignored.
    const proto = { jump: ['KeyZ'] };
    const inherited = Object.create(proto) as typeof defaultBindings;
    const inhMap = compileBindings(inherited);
    expect(inhMap.has('KeyZ')).toBe(false);
  });
});
