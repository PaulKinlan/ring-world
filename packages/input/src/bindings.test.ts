import { INPUT_BUTTONS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  ACTION_BUTTON_BITS,
  ACTIONS,
  compileBindings,
  defaultBindings,
  keyboardLookBindings,
  mouseCode,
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
    const m = compileBindings({ ...defaultBindings, survey: [], run: [] });
    expect(m.get(VIRTUAL_CODES.survey)).toEqual([ACTIONS.indexOf('survey')]);
    expect(m.get(VIRTUAL_CODES.flyToggle)).toEqual([ACTIONS.indexOf('flyToggle')]);
    expect(m.get(VIRTUAL_CODES.run)).toEqual([ACTIONS.indexOf('run')]);
  });

  it('binds gamepad triggers R2/L2 to run/crouch alongside L3 and B', () => {
    expect(defaultBindings.run).toEqual(expect.arrayContaining(['Pad10', 'Pad7']));
    expect(defaultBindings.crouch).toEqual(expect.arrayContaining(['Pad1', 'Pad6']));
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

  it('guards invalid mouseCode buttons and malformed bindings objects', () => {
    expect(mouseCode(0)).toBe('Mouse0');
    expect(mouseCode(-1)).toBe('');
    expect(mouseCode(1.5)).toBe('');
    expect(mouseCode(Number.NaN)).toBe('');

    const fromNull = compileBindings(null as unknown as typeof defaultBindings);
    expect(fromNull.get(VIRTUAL_CODES.jump)).toEqual([ACTIONS.indexOf('jump')]);

    const fromBadAction = compileBindings({
      ...defaultBindings,
      jump: 'Space' as unknown as string[],
    });
    expect(fromBadAction.get(VIRTUAL_CODES.jump)).toEqual([ACTIONS.indexOf('jump')]);

    // Inherited prototype arrays must not leak into compiled bindings.
    const proto = { jump: ['KeyZ'] };
    const inherited = Object.create(proto) as typeof defaultBindings;
    const fromInherited = compileBindings(inherited);
    expect(fromInherited.has('KeyZ')).toBe(false);
    expect(fromInherited.get(VIRTUAL_CODES.jump)).toEqual([ACTIONS.indexOf('jump')]);
  });
});
