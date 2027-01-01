import {
  emptyInputState,
  INPUT_BUTTONS,
  INPUT_SNAPSHOT_BYTES,
  readInput,
  snapshotViews,
} from '@arcward/core';
import { A11Y_SETTINGS_CHANGE_EVENT, A11Y_SETTINGS_STORAGE_KEY } from '@arcward/ui';
import { expect, it } from 'vitest';
import type { App } from '../app.ts';
import { defaultBindings, startInput } from '../input-boot.ts';
import { attachPhotoModeStub } from '../photo-mode/stub.ts';
import { attachA11ySettings } from './boot.ts';

it('routes saved and live one-handed keys to snapshots before competing shortcuts', async () => {
  const canvas = document.createElement('canvas');
  const buffer = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
  const read = () => {
    const state = emptyInputState();
    expect(readInput(snapshotViews(buffer), state)).toBe(true);
    return state;
  };
  const key = (code: string, init: KeyboardEventInit = {}, target: HTMLElement = canvas) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { code, bubbles: true, cancelable: true, ...init }),
    );
  const shortcuts: string[] = [];
  const onShortcut = (e: KeyboardEvent) => shortcuts.push(e.code);
  document.body.append(canvas);
  document.addEventListener('keydown', onShortcut, true);
  const prefs = attachA11ySettings({} as App, {
    storage: { getItem: () => JSON.stringify({ oneHandedPreset: 'right-hand' }) },
  });
  const input = startInput(canvas, buffer, { bindings: defaultBindings, gamepad: false });
  try {
    key('KeyW');
    expect(read().moveY).toBe(0);
    key('ArrowUp');
    key('ShiftRight', { shiftKey: true });
    expect(read().moveY).toBe(1);
    expect(read().buttons & INPUT_BUTTONS.run).not.toBe(0);
    input.releaseAll();
    shortcuts.length = 0;
    for (const [code, x, y] of [
      ['KeyI', 0, 1],
      ['KeyJ', -1, 0],
      ['KeyK', 0, -1],
      ['KeyL', 1, 0],
    ] as const) {
      key(code, { shiftKey: code === 'KeyL' });
      expect(read()).toMatchObject({ moveX: x, moveY: y });
      canvas.dispatchEvent(new KeyboardEvent('keyup', { code, bubbles: true }));
      expect(read()).toMatchObject({ moveX: 0, moveY: 0 });
    }
    key('KeyP');
    key('KeyH');
    await expect.poll(() => read().lookAccumY).toBeLessThan(0);
    expect(read().surveyPresses).toBe(1);
    expect(shortcuts).toEqual([]);
    key('KeyJ', { ctrlKey: true });
    key('KeyI', { isComposing: true });
    const field = document.createElement('input');
    document.body.append(field);
    key('KeyK', {}, field);
    field.remove();
    expect(shortcuts).toEqual(['KeyJ', 'KeyI', 'KeyK']);
    expect(read()).toMatchObject({ moveX: 0, moveY: 0 });

    input.setBindings({ ...defaultBindings, jump: ['KeyJ', 'KeyG'], moveForward: ['KeyZ'] });
    key('KeyJ');
    expect(read()).toMatchObject({ moveX: -1, jumpPresses: 0 });
    document.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: { oneHandedPreset: 'left-hand' } }),
    );
    expect(read().moveX).toBe(0);
    key('KeyW');
    key('KeyE');
    key('KeyF');
    key('KeyG');
    expect(read()).toMatchObject({
      moveY: 1,
      surveyPresses: 2,
      flyTogglePresses: 0,
      jumpPresses: 0,
    });
    expect(shortcuts).toEqual(['KeyJ', 'KeyI', 'KeyK']);
    window.dispatchEvent(
      new StorageEvent('storage', { key: A11Y_SETTINGS_STORAGE_KEY, newValue: null }),
    );
    key('KeyZ');
    key('KeyG');
    expect(read()).toMatchObject({ moveY: 1, jumpPresses: 1 });
    expect(shortcuts.slice(-2)).toEqual(['KeyZ', 'KeyG']);
    document.dispatchEvent(
      new CustomEvent(A11Y_SETTINGS_CHANGE_EVENT, { detail: { oneHandedPreset: 'right-hand' } }),
    );
    key('KeyI');
    expect(read().moveY).toBe(1);
    prefs.stop();
    expect(read().moveY).toBe(0);
    key('KeyJ');
    expect(read().jumpPresses).toBe(2);
  } finally {
    input.stop();
    prefs.stop();
    document.removeEventListener('keydown', onShortcut, true);
    canvas.remove();
  }
});

it.each([
  { oneHandedPreset: 'right-hand', run: 'ShiftRight', survey: 'KeyP' },
  { oneHandedPreset: 'left-hand', run: 'ShiftLeft', survey: 'KeyG' },
])(
  'surveys while running in the $oneHandedPreset layout and opens nothing (#7565)',
  ({ oneHandedPreset, run, survey }) => {
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    const buffer = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    const surveys = () => {
      const state = emptyInputState();
      expect(readInput(snapshotViews(buffer), state)).toBe(true);
      return state.surveyPresses;
    };
    const send = (type: 'keydown' | 'keyup', code: string, shiftKey: boolean) => {
      const e = new KeyboardEvent(type, { code, shiftKey, bubbles: true, cancelable: true });
      canvas.dispatchEvent(e);
      return e;
    };
    const opened: string[] = [];
    const onShortcut = (e: KeyboardEvent) => opened.push(e.code);
    // The game attaches photo mode before the input code has loaded.
    const stopPhoto = attachPhotoModeStub({} as App);
    window.addEventListener('keydown', onShortcut);
    const prefs = attachA11ySettings({} as App, {
      storage: { getItem: () => JSON.stringify({ oneHandedPreset }) },
    });
    const input = startInput(canvas, buffer, { bindings: defaultBindings, gamepad: false });
    try {
      send('keydown', run, true);
      opened.length = 0;
      expect(send('keydown', survey, true).defaultPrevented).toBe(true);
      expect(surveys()).toBe(1);
      expect(opened).toEqual([]);
      send('keyup', survey, true);
      send('keyup', run, false);

      // A Shift that is not the run key still makes a shortcut.
      if (oneHandedPreset === 'right-hand') {
        stopPhoto();
        send('keydown', 'ShiftLeft', true);
        opened.length = 0;
        send('keydown', survey, true);
        expect(surveys()).toBe(1);
        expect(opened).toEqual([survey]);
      }
    } finally {
      input.stop();
      prefs.stop();
      stopPhoto();
      window.removeEventListener('keydown', onShortcut);
      canvas.remove();
    }
  },
);
