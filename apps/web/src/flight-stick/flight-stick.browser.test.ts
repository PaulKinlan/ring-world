import { emptyInputState, INPUT_SNAPSHOT_BYTES, readInput, snapshotViews } from '@arcward/core';
import { defaultBindings, type InputHandle, type StickSnapshot, startInput } from '@arcward/input';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachFlightStick, type FlightStickController } from './boot.ts';
import { FLIGHT_STICK_STORAGE_KEY, loadStickOverrides, saveStickOverrides } from './store.ts';
import { FLIGHT_STICK_STYLE_ID } from './style.ts';

const HAT_CENTRE = 9 / 7;
const buttons = (n: number, ...down: number[]) =>
  Array.from({ length: n }, (_, i) => ({
    pressed: down.includes(i),
    value: down.includes(i) ? 1 : 0,
  }));

/** A twist stick with a throttle slider, in the shape Chrome reports one. */
function stick(axes: Partial<Record<number, number>> = {}, down: number[] = []): StickSnapshot {
  const a = [0, 0, 0, 0, 0, 0, 1, 0, 0, HAT_CENTRE]; // lever fully back
  for (const [i, v] of Object.entries(axes)) a[Number(i)] = v as number;
  return {
    id: 'Logitech Extreme 3D (Vendor: 046d Product: c215)',
    mapping: '',
    connected: true,
    axes: a,
    buttons: buttons(12, ...down),
  };
}
const XBOX: StickSnapshot = {
  id: 'Xbox 360 Controller (XInput STANDARD GAMEPAD)',
  mapping: 'standard',
  connected: true,
  axes: [1, 1, 1, 1],
  buttons: buttons(17, 0, 1, 2),
};

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

function spyInput() {
  return {
    setExternalMove: vi.fn(),
    addLook: vi.fn(),
    setVirtualAction: vi.fn(),
  };
}

let ctrl: FlightStickController | undefined;
let dialog: HTMLDialogElement | undefined;
let canvas: HTMLElement | undefined;
let real: InputHandle | undefined;

afterEach(() => {
  ctrl?.stop();
  ctrl = undefined;
  dialog?.remove();
  dialog = undefined;
  real?.stop();
  real = undefined;
  canvas?.remove();
  canvas = undefined;
});

function mountGuide(open = false): HTMLDialogElement {
  dialog = document.createElement('dialog');
  dialog.className = 'aw-cg-dialog';
  document.body.append(dialog);
  if (open) dialog.show();
  return dialog;
}

describe('attachFlightStick', () => {
  it('changes nothing with no stick, and leaves a standard gamepad alone', () => {
    const input = spyInput();
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    ctrl = attachFlightStick(
      { input: input as unknown as InputHandle },
      { getGamepads: () => [null, XBOX], storage: null, isFlying: () => true },
    );
    ctrl.poll(1000);
    ctrl.poll(1016);
    expect(ctrl.devices).toEqual([]);
    expect(ctrl.flying).toBe(false);
    expect(input.addLook).not.toHaveBeenCalled();
    expect(input.setVirtualAction).not.toHaveBeenCalled();
    // The only call allowed is "let go" (0, 0), which the capture ignores when nothing is held.
    for (const call of input.setExternalMove.mock.calls) expect(call.slice(0, 2)).toEqual([0, 0]);
    // And no per-frame loop was started.
    expect(raf).not.toHaveBeenCalled();
    raf.mockRestore();
  });

  it('flies the craft from the stick: throttle forward, twist turns, stick back raises the nose', () => {
    const input = spyInput();
    let pad = stick();
    ctrl = attachFlightStick(
      { input: input as unknown as InputHandle },
      { getGamepads: () => [pad], storage: null, isFlying: () => true, autoPoll: false },
    );
    expect(ctrl.devices.map((d) => [d.name, d.known])).toEqual([['Logitech Extreme 3D Pro', true]]);
    ctrl.poll(1000);
    pad = stick({ 6: -1, 5: 1, 1: 1 }, [0]);
    ctrl.poll(1100);
    expect(ctrl.flying).toBe(true);
    expect(input.setExternalMove).toHaveBeenLastCalledWith(0, 1, 1100);
    const [dx, dy] = input.addLook.mock.lastCall as [number, number, number];
    expect(dx).toBeCloseTo(60, 6); // 600 px/s for 0.1 s, to the right
    expect(dy).toBeCloseTo(-40, 6); // nose up
    expect(input.setVirtualAction).toHaveBeenCalledWith('run', true, 1100);

    // Buttons are sent on change only, and released when the trigger is.
    ctrl.poll(1116);
    expect(input.setVirtualAction).toHaveBeenCalledTimes(1);
    pad = stick({ 6: -1 });
    ctrl.poll(1132);
    expect(input.setVirtualAction).toHaveBeenLastCalledWith('run', false, 1132);
  });

  it('does not move the player on foot, and lets go when the craft is left or a dialog opens', () => {
    const input = spyInput();
    let flyingNow = false;
    ctrl = attachFlightStick(
      { input: input as unknown as InputHandle },
      {
        getGamepads: () => [stick({ 6: -1, 5: 1 }, [0])],
        storage: null,
        isFlying: () => flyingNow,
        autoPoll: false,
      },
    );
    ctrl.poll(1000);
    ctrl.poll(1016);
    expect(ctrl.flying).toBe(false);
    expect(input.addLook).not.toHaveBeenCalled();
    expect(input.setVirtualAction).not.toHaveBeenCalled();

    flyingNow = true;
    ctrl.poll(1032);
    expect(ctrl.flying).toBe(true);
    flyingNow = false;
    ctrl.poll(1048);
    expect(ctrl.flying).toBe(false);
    expect(input.setExternalMove).toHaveBeenLastCalledWith(0, 0, 1048);
    expect(input.setVirtualAction).toHaveBeenLastCalledWith('run', false, 1048);

    flyingNow = true;
    ctrl.poll(1064);
    const looks = input.addLook.mock.calls.length;
    mountGuide(true);
    ctrl.poll(1080);
    expect(ctrl.flying).toBe(false);
    expect(input.addLook.mock.calls.length).toBe(looks);
  });

  it('combines with the keyboard without doubling', () => {
    canvas = document.createElement('div');
    document.body.append(canvas);
    const buf = new ArrayBuffer(INPUT_SNAPSHOT_BYTES);
    real = startInput(canvas, buf, { bindings: defaultBindings, gamepad: false });
    const views = snapshotViews(buf);
    const read = () => {
      const out = emptyInputState();
      readInput(views, out);
      return out;
    };
    const key = (type: 'keydown' | 'keyup', code: string): void => {
      window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true }));
    };
    let pad = stick({ 6: -1 }); // lever fully forward
    ctrl = attachFlightStick(
      { input: real },
      { getGamepads: () => [pad], storage: null, isFlying: () => true, autoPoll: false },
    );
    ctrl.poll(1000);
    expect(read().moveY).toBe(1);
    key('keydown', 'KeyW');
    expect(read().moveY).toBe(1); // W and full throttle together: still 1, not 2
    key('keyup', 'KeyW');
    expect(read().moveY).toBe(1);

    pad = stick({ 6: 0 }); // half throttle
    ctrl.poll(1016);
    expect(read().moveY).toBeCloseTo(0.5, 5);
    key('keydown', 'KeyW');
    expect(read().moveY).toBe(1);
    key('keyup', 'KeyW');
    key('keydown', 'KeyD');
    expect(read().moveX).toBe(1);
    key('keyup', 'KeyD');

    // Unplugged: the keyboard is all that is left.
    pad = { ...pad, connected: false };
    ctrl.poll(1032);
    expect(read()).toMatchObject({ moveX: 0, moveY: 0 });
    expect(ctrl.devices).toEqual([]);
  });

  it('shows the stick in the controls guide with live bars', () => {
    const dlg = mountGuide(true);
    let pad = stick();
    ctrl = attachFlightStick(
      { input: spyInput() as unknown as InputHandle },
      { getGamepads: () => [pad], storage: null, isFlying: () => false, autoPoll: false },
    );
    expect(ctrl.section.parentElement).toBe(dlg);
    expect(ctrl.section.querySelector('h3')?.textContent).toBe('Flight stick');
    expect(ctrl.section.querySelector('.aw-fs-name')?.textContent).toBe('Logitech Extreme 3D Pro');
    expect(ctrl.section.querySelectorAll('.aw-fs-row').length).toBe(4);
    pad = stick({ 0: 1, 6: -1 });
    ctrl.poll(1000);
    const value = (role: string): string =>
      ctrl?.section.querySelector(`[data-role="${role}"] .aw-fs-value`)?.textContent ?? '';
    expect(value('roll')).toBe('1.00');
    expect(value('throttle')).toBe('100%');
    const fill = ctrl.section.querySelector<HTMLElement>('[data-role="roll"] .aw-fs-bar i');
    expect(fill?.style.width).toBe('50%');
  });

  it('joins the guide when it is opened later, and says when no stick is found', () => {
    ctrl = attachFlightStick(
      { input: spyInput() as unknown as InputHandle },
      { getGamepads: () => [], storage: null, autoPoll: false },
    );
    expect(ctrl.section.isConnected).toBe(false);
    const dlg = mountGuide();
    return vi.waitFor(() => {
      expect(ctrl?.section.parentElement).toBe(dlg);
      expect(ctrl?.section.querySelector('.aw-fs-status')?.textContent).toMatch(
        /No flight stick found/,
      );
    });
  });

  it('inverts and re-maps an axis from the guide, and remembers it for that stick', () => {
    mountGuide(true);
    const storage = memoryStorage();
    const pad = stick({ 1: 1, 2: 1 });
    const opts = { getGamepads: () => [pad], storage, isFlying: () => false, autoPoll: false };
    ctrl = attachFlightStick({ input: spyInput() as unknown as InputHandle }, opts);
    const q = <T extends Element>(sel: string): T => ctrl?.section.querySelector(sel) as T;

    const invert = q<HTMLInputElement>('[data-role="pitch"] input[type="checkbox"]');
    expect(invert.checked).toBe(false);
    invert.click();
    const twist = q<HTMLSelectElement>('[data-role="yaw"] select');
    expect(twist.value).toBe('5');
    twist.value = '2';
    twist.dispatchEvent(new Event('change'));
    ctrl.poll(1000);
    expect(q('[data-role="pitch"] .aw-fs-value').textContent).toBe('-1.00');
    expect(q('[data-role="yaw"] .aw-fs-value').textContent).toBe('1.00');
    expect(JSON.parse(storage.map.get(FLIGHT_STICK_STORAGE_KEY) ?? '{}')).toEqual({
      v: 1,
      devices: { '046d:c215': { pitch: { axis: 1, invert: true }, yaw: { axis: 2 } } },
    });
    expect(q<HTMLButtonElement>('.aw-fs-reset').hidden).toBe(false);

    // A new visit starts from what was stored.
    ctrl.stop();
    ctrl = attachFlightStick({ input: spyInput() as unknown as InputHandle }, opts);
    expect(ctrl.devices[0]?.profile.pitch?.invert).toBe(true);
    expect(ctrl.devices[0]?.profile.yaw?.axis).toBe(2);
    expect(q<HTMLInputElement>('[data-role="pitch"] input[type="checkbox"]').checked).toBe(true);

    // "None" removes the twist; Reset brings the detected layout back and clears storage.
    const twist2 = q<HTMLSelectElement>('[data-role="yaw"] select');
    twist2.value = '';
    twist2.dispatchEvent(new Event('change'));
    expect(ctrl.devices[0]?.profile.yaw).toBeNull();
    q<HTMLButtonElement>('.aw-fs-reset').click();
    expect(ctrl.devices[0]?.profile.yaw?.axis).toBe(5);
    expect(ctrl.devices[0]?.profile.pitch?.invert).toBe(false);
    expect(storage.map.has(FLIGHT_STICK_STORAGE_KEY)).toBe(false);
  });

  it('cleans up on stop', () => {
    mountGuide();
    const input = spyInput();
    ctrl = attachFlightStick(
      { input: input as unknown as InputHandle },
      {
        getGamepads: () => [stick({ 6: -1 }, [0])],
        storage: null,
        isFlying: () => true,
        autoPoll: false,
      },
    );
    ctrl.poll(1000);
    ctrl.stop();
    expect(input.setExternalMove.mock.lastCall?.slice(0, 2)).toEqual([0, 0]);
    expect(input.setVirtualAction.mock.lastCall?.slice(0, 2)).toEqual(['run', false]);
    expect(ctrl.section.isConnected).toBe(false);
    expect(document.getElementById(FLIGHT_STICK_STYLE_ID)).toBeNull();
    ctrl.poll(2000);
    expect(ctrl.devices).toEqual([]);
    ctrl = undefined;
  });
});

describe('stick override store', () => {
  it('round-trips and drops anything malformed', () => {
    const storage = memoryStorage();
    saveStickOverrides({ 'a:b': { roll: { invert: true } }, empty: {} }, storage);
    expect(loadStickOverrides(storage)).toEqual({ 'a:b': { roll: { invert: true } } });
    saveStickOverrides({}, storage);
    expect(storage.map.size).toBe(0);
    for (const bad of [
      '{',
      '[]',
      '{"devices":[]}',
      '{"devices":{"x":{"roll":{"axis":-4}}}}',
      'x'.repeat(20_000),
    ]) {
      expect(loadStickOverrides(memoryStorage({ [FLIGHT_STICK_STORAGE_KEY]: bad }))).toEqual({});
    }
    expect(loadStickOverrides(null)).toEqual({});
    const throwing = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('full');
      },
      removeItem: () => {},
    };
    expect(loadStickOverrides(throwing)).toEqual({});
    expect(() => saveStickOverrides({ k: { yaw: null } }, throwing)).not.toThrow();
  });
});
