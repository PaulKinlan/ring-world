import {
  emptyInputState,
  INPUT_BUTTONS,
  INPUT_SNAPSHOT_BYTES,
  readInput,
  type SnapshotViews,
  snapshotViews,
} from '@arcward/core';

function readButtons(views: SnapshotViews): number {
  const state = emptyInputState();
  readInput(views, state);
  return state.buttons;
}

import { describe, expect, it, vi } from 'vitest';
import {
  ACTIONS,
  type Bindings,
  defaultBindings,
  keyboardLookBindings,
  VIRTUAL_CODES,
} from './bindings.ts';
import { startInput } from './capture.ts';
import { PAD, padCode } from './gamepad.ts';
import {
  ACTION_BINDING_META,
  BINDINGS_SNAPSHOT_VERSION,
  classifyBindingDevice,
  clearActionBindings,
  cloneBindings,
  createBindingsController,
  exportBindingsJson,
  findBindingConflicts,
  formatBindingCode,
  importBindingsJson,
  isValidBindingCode,
  MAX_BINDINGS_JSON_BYTES,
  MAX_CODES_PER_ACTION,
  rebindAction,
  resetActionBindings,
  resetAllBindings,
} from './rebind.ts';

type Listener = (ev: unknown) => void;

function makeLiveEnv(initialPads: Array<Gamepad | null> = []) {
  const listeners = new Map<string, Set<Listener>>();
  let pads = initialPads;
  const win = {
    navigator: { getGamepads: () => pads },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    addEventListener(type: string, fn: Listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      listeners.get(type)?.delete(fn);
    },
    emitKey(type: 'keydown' | 'keyup', code: string) {
      const ev = { code, repeat: false, target: null, preventDefault() {} };
      for (const fn of [...(listeners.get(type) ?? [])]) fn(ev);
    },
  };
  const doc = {
    defaultView: win,
    visibilityState: 'visible',
    activeElement: null,
    pointerLockElement: null,
    addEventListener() {},
    removeEventListener() {},
    exitPointerLock() {},
    querySelector: () => null,
  };
  const target = {
    ownerDocument: doc,
    style: { touchAction: 'auto' },
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    contains: () => false,
    setPointerCapture() {},
    hasPointerCapture: () => false,
    releasePointerCapture() {},
  } as unknown as HTMLElement;
  return {
    win,
    target,
    setPads(next: Array<Gamepad | null>) {
      pads = next;
    },
  };
}

function makePad(pressedButtons: number[]): Gamepad {
  const buttons = Array.from({ length: 17 }, (_, idx) => ({
    pressed: pressedButtons.includes(idx),
    touched: pressedButtons.includes(idx),
    value: pressedButtons.includes(idx) ? 1 : 0,
  }));
  return {
    id: 'standard-test-pad',
    index: 0,
    connected: true,
    mapping: 'standard',
    axes: [0, 0, 0, 0],
    buttons,
    timestamp: 0,
  } as unknown as Gamepad;
}

describe('packages/input rebinding engine (Refs #4857)', () => {
  it('covers every Action in ACTION_BINDING_META and classifies/formats codes safely', () => {
    expect(ACTION_BINDING_META.map((m) => m.action)).toEqual([...ACTIONS]);

    expect(isValidBindingCode('KeyW')).toBe(true);
    expect(isValidBindingCode('Mouse0')).toBe(true);
    expect(isValidBindingCode('Pad12')).toBe(true);
    expect(isValidBindingCode('')).toBe(false);
    expect(isValidBindingCode('__proto__')).toBe(false);
    expect(isValidBindingCode('constructor')).toBe(false);
    expect(isValidBindingCode(VIRTUAL_CODES.jump)).toBe(false);
    expect(isValidBindingCode('Pad99')).toBe(false);
    expect(isValidBindingCode('Mouse99')).toBe(false);
    expect(isValidBindingCode('Key Space')).toBe(false);

    expect(classifyBindingDevice('KeyE')).toBe('keyboard');
    expect(classifyBindingDevice('Mouse2')).toBe('mouse');
    expect(classifyBindingDevice('Pad7')).toBe('gamepad');
    expect(classifyBindingDevice('VirtualJump')).toBe('unknown');

    expect(formatBindingCode('KeyW')).toBe('W');
    expect(formatBindingCode('Space')).toBe('Space');
    expect(formatBindingCode('Mouse0')).toBe('Left Click');
    expect(formatBindingCode('Pad0')).toBe('A / Cross');
    expect(formatBindingCode('Pad12')).toBe('D-Pad Up');
  });

  it('rebinds per device without clobbering gamepad or keyboard bindings and supports swap/steal/allow/reject', () => {
    // 1. Rebinding Jump keyboard key to KeyJ preserves Pad0 and swaps KeyJ? (no conflict -> clean replace-device).
    const res1 = rebindAction(defaultBindings, 'jump', 'KeyJ');
    expect(res1.ok).toBe(true);
    if (res1.ok) {
      expect(res1.bindings.jump).toEqual(['KeyJ', 'Pad0']);
      expect(res1.conflicts).toEqual([]);
      // Original defaultBindings untouched.
      expect(defaultBindings.jump).toEqual(['Space', 'Pad0']);
    }

    // 2. Swapping a key already bound to another action gives the displaced key back cleanly.
    const swap = rebindAction(defaultBindings, 'jump', 'KeyF', { conflictPolicy: 'swap' });
    expect(swap.ok).toBe(true);
    if (swap.ok) {
      expect(swap.bindings.jump).toEqual(['KeyF', 'Pad0']);
      expect(swap.bindings.flyToggle).toEqual(['Pad3', 'Space']);
      expect(swap.swapped).toEqual([
        { action: 'flyToggle', removedCode: 'KeyF', addedCode: 'Space' },
      ]);
      expect(findBindingConflicts(swap.bindings, 'jump', 'KeyF')).toEqual([]);
    }

    // 3. Rebinding Gamepad Survey to RB (Pad5) leaves keyboard KeyE intact!
    const padSwap = rebindAction(defaultBindings, 'survey', padCode(PAD.rb));
    expect(padSwap.ok).toBe(true);
    if (padSwap.ok) {
      expect(padSwap.bindings.survey).toEqual(['KeyE', 'Pad5']);
    }

    // 4. Steal, allow, and reject conflict policies.
    const stolen = rebindAction(defaultBindings, 'jump', 'KeyE', { conflictPolicy: 'steal' });
    expect(stolen.ok).toBe(true);
    if (stolen.ok) {
      expect(stolen.bindings.jump).toEqual(['KeyE', 'Pad0']);
      expect(stolen.bindings.survey).toEqual(['Pad2']);
    }

    const allowed = rebindAction(defaultBindings, 'jump', 'KeyE', { conflictPolicy: 'allow' });
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.bindings.jump).toEqual(['KeyE', 'Pad0']);
      expect(allowed.bindings.survey).toEqual(['KeyE', 'Pad2']);
    }

    const rejected = rebindAction(defaultBindings, 'jump', 'KeyE', { conflictPolicy: 'reject' });
    expect(rejected).toEqual({ ok: false, reason: 'conflict', conflicts: ['survey'] });

    // 5. Rejects invalid action or code.
    expect(rebindAction(defaultBindings, 'notAnAction' as never, 'KeyJ')).toEqual({
      ok: false,
      reason: 'invalid-action',
    });
    expect(rebindAction(defaultBindings, 'jump', 'VirtualJump')).toEqual({
      ok: false,
      reason: 'invalid-code',
    });
  });

  it('supports unbind, clearAction, resetAction, resetAll, and slot replacement', () => {
    const slot2 = rebindAction(defaultBindings, 'moveForward', 'KeyI', { slotIndex: 1 });
    expect(slot2.ok).toBe(true);
    if (slot2.ok) {
      expect(slot2.bindings.moveForward).toEqual(['KeyW', 'KeyI']);
      const clearedPad = clearActionBindings(slot2.bindings, 'run', 'gamepad');
      expect(clearedPad.run).toEqual(['ShiftLeft', 'ShiftRight']);
      const resetRun = resetActionBindings(clearedPad, 'run');
      expect(resetRun.run).toEqual(defaultBindings.run);
    }
    expect(resetAllBindings(keyboardLookBindings)).toEqual(cloneBindings(keyboardLookBindings));
  });

  it('round-trips strict versioned JSON payloads and rejects malformed, oversized, or polluted inputs', () => {
    const custom = rebindAction(defaultBindings, 'jump', 'KeyG');
    expect(custom.ok).toBe(true);
    if (!custom.ok) return;

    const json = exportBindingsJson(custom.bindings);
    const parsed = importBindingsJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bindings).toEqual(custom.bindings);
    }

    expect(importBindingsJson('')).toEqual({ ok: false, reason: 'invalid-json' });
    expect(importBindingsJson('{bad')).toEqual({ ok: false, reason: 'invalid-json' });
    expect(importBindingsJson('x'.repeat(MAX_BINDINGS_JSON_BYTES + 1))).toEqual({
      ok: false,
      reason: 'too-large',
    });
    expect(importBindingsJson(JSON.stringify({ version: 2, bindings: {} }))).toEqual({
      ok: false,
      reason: 'invalid-version',
    });
    expect(
      importBindingsJson(
        JSON.stringify({ version: BINDINGS_SNAPSHOT_VERSION, bindings: { nope: ['KeyW'] } }),
      ),
    ).toEqual({ ok: false, reason: 'invalid-bindings' });
    expect(
      importBindingsJson(
        JSON.stringify({
          version: BINDINGS_SNAPSHOT_VERSION,
          bindings: { jump: ['VirtualJump'] },
        }),
      ),
    ).toEqual({ ok: false, reason: 'invalid-bindings' });
    expect(
      importBindingsJson(
        JSON.stringify({
          version: BINDINGS_SNAPSHOT_VERSION,
          bindings: {
            jump: Array.from(
              { length: MAX_CODES_PER_ACTION + 1 },
              (_, i) => `Key${String.fromCharCode(65 + i)}`,
            ),
          },
        }),
      ),
    ).toEqual({ ok: false, reason: 'invalid-bindings' });

    const polluted = JSON.parse(
      `{"version":1,"bindings":{"__proto__":["KeyZ"],"jump":["KeyQ"]}}`,
    ) as unknown;
    expect(importBindingsJson(JSON.stringify(polluted))).toEqual({
      ok: false,
      reason: 'invalid-bindings',
    });
  });

  it('pushes rebinds live into a running InputHandle and reflects changes immediately on key & gamepad events', () => {
    const env = makeLiveEnv();
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const views = snapshotViews(buf);
    const onChange = vi.fn();

    const ctrl = createBindingsController({ onChange });
    const handle = startInput(env.target, buf, {
      bindings: ctrl.getBindings(),
      gamepad: { autoPoll: false },
      touch: false,
    });
    ctrl.attach(handle);

    // 1. Default Space jumps; KeyG does not.
    env.win.emitKey('keydown', 'Space');
    expect(readButtons(views) & INPUT_BUTTONS.jump).toBe(INPUT_BUTTONS.jump);
    env.win.emitKey('keyup', 'Space');
    expect(readButtons(views) & INPUT_BUTTONS.jump).toBe(0);

    // 2. Rebind jump -> KeyF (swapping Space -> flyToggle live while Space was unused).
    const res = ctrl.rebind('jump', 'KeyF');
    expect(res.ok).toBe(true);
    expect(onChange).toHaveBeenCalled();

    // KeyF now triggers jump; Space now triggers flyToggle!
    env.win.emitKey('keydown', 'KeyF');
    expect(readButtons(views) & INPUT_BUTTONS.jump).toBe(INPUT_BUTTONS.jump);
    expect(readButtons(views) & INPUT_BUTTONS.flyToggle).toBe(0);
    env.win.emitKey('keyup', 'KeyF');

    env.win.emitKey('keydown', 'Space');
    expect(readButtons(views) & INPUT_BUTTONS.flyToggle).toBe(INPUT_BUTTONS.flyToggle);
    env.win.emitKey('keyup', 'Space');

    // 3. Rebind survey gamepad button -> Pad5 (RB), keeping KeyE intact!
    const padRebind = ctrl.rebind('survey', padCode(PAD.rb));
    expect(padRebind.ok).toBe(true);
    env.setPads([makePad([PAD.rb])]);
    handle.pollGamepads(16);
    expect(readButtons(views) & INPUT_BUTTONS.survey).toBe(INPUT_BUTTONS.survey);
    env.setPads([makePad([])]);
    handle.pollGamepads(32);

    // 4. Invalid importJson rejects without clobbering current live bindings!
    const beforeInvalid = ctrl.getBindings();
    expect(ctrl.importJson('{"version":99}')).toEqual({
      ok: false,
      reason: 'invalid-version',
    });
    expect(ctrl.getBindings()).toEqual(beforeInvalid);

    // 5. resetAll restores defaultBindings live!
    ctrl.resetAll();
    expect(ctrl.getBindings()).toEqual(cloneBindings(defaultBindings));
    env.win.emitKey('keydown', 'Space');
    expect(readButtons(views) & INPUT_BUTTONS.jump).toBe(INPUT_BUTTONS.jump);
    env.win.emitKey('keyup', 'Space');

    // 6. unbind removes code and subscribe delivers changes cleanly.
    const seen: Bindings[] = [];
    const unsub = ctrl.subscribe((b) => seen.push(b));
    ctrl.unbind('jump', 'Space');
    expect(seen).toHaveLength(1);
    env.win.emitKey('keydown', 'Space');
    expect(readButtons(views) & INPUT_BUTTONS.jump).toBe(0);
    unsub();

    handle.stop();
  });
});
