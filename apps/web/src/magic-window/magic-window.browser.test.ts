// Real Chromium: the "Look around" button with a stand-in for the running page and
// orientation readings dispatched by hand (no GPU and no sensor needed).
import { LOOK_RAD_PER_PX, parseFlags } from '@arcward/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions } from '../app.ts';
import flag from '../flags/web-magic-window.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { attachMagicWindow, MAGIC_WINDOW_TEXT, type MagicWindowController } from './boot.ts';
import { arrivedWithWindowLook, MAGIC_WINDOW_FLAG } from './link.ts';
import { MAGIC_WINDOW_STYLE_ID } from './style.ts';

const DEG = Math.PI / 180;

interface FakeApp {
  app: App;
  /** The camera, as the sim would hold it after every look so far. */
  readonly yaw: number;
  readonly pitch: number;
  readonly looks: number;
  drag(dx: number, dy: number): void;
}

function fakeApp(startYaw = 0.5, startPitch = 0): FakeApp {
  const cam = { yaw: startYaw, pitch: startPitch, looks: 0 };
  const add = (dx: number, dy: number): void => {
    cam.yaw += dx * LOOK_RAD_PER_PX;
    cam.pitch -= dy * LOOK_RAD_PER_PX;
  };
  const app = {
    input: {
      addLook: (dx: number, dy: number) => {
        cam.looks++;
        add(dx, dy);
      },
    },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      look: [cam.yaw, cam.pitch],
    }),
  } as unknown as App;
  return {
    app,
    get yaw() {
      return cam.yaw;
    },
    get pitch() {
      return cam.pitch;
    },
    get looks() {
      return cam.looks;
    },
    drag: add,
  };
}

let clockMs = 1000;

async function advanceClock(ms: number): Promise<void> {
  clockMs += ms;
  await vi.advanceTimersByTimeAsync(ms);
}

function reading(alpha: number | null, beta: number | null, gamma: number | null): void {
  const ev = new DeviceOrientationEvent('deviceorientation', { alpha, beta, gamma });
  // Ensure deterministic smoothing dt in createOrientationLook under fake timers.
  Object.defineProperty(ev, 'timeStamp', { value: clockMs, configurable: true });
  window.dispatchEvent(ev);
}

/** Holds the phone at one attitude for a few readings, so the smoothing settles on it. */
async function hold(alpha: number, beta: number, gamma: number, count = 14): Promise<void> {
  for (let i = 0; i < count; i++) {
    reading(alpha, beta, gamma);
    await advanceClock(18);
  }
}

const granted = () => Promise.resolve('granted');
const button = (c: MagicWindowController) =>
  c.element.querySelector<HTMLButtonElement>('.aw-mw-toggle') as HTMLButtonElement;
const recentreButton = (c: MagicWindowController) =>
  c.element.querySelector<HTMLButtonElement>('.aw-mw-recentre') as HTMLButtonElement;
const noteText = (c: MagicWindowController) =>
  c.element.querySelector('.aw-mw-note')?.textContent ?? '';
const shown = (el: HTMLElement) => el.getClientRects().length > 0;

let ctrl: MagicWindowController | undefined;

beforeEach(() => {
  clockMs = 1000;
  vi.useFakeTimers();
  vi.setSystemTime(clockMs);
});

afterEach(() => {
  ctrl?.stop();
  ctrl = undefined;
  document.documentElement.removeAttribute('data-aw-reduced-motion');
  vi.useRealTimers();
});

describe('the Look around button', () => {
  it('is absent on desktop: no readings, or only the event of nulls', async () => {
    const fake = fakeApp();
    ctrl = attachMagicWindow(fake.app, { requestPermission: null });
    reading(null, null, null);
    await advanceClock(30);
    expect(ctrl.state).toBe('absent');
    expect(shown(ctrl.element)).toBe(false);
    expect(shown(button(ctrl))).toBe(false);
    // And a browser with a permission call but no touch screen does not show it either.
    ctrl.stop();
    ctrl = attachMagicWindow(fake.app, { requestPermission: granted });
    expect(ctrl.state).toBe('absent');
    await ctrl.toggle();
    expect(ctrl.state).toBe('absent');
    expect(fake.looks).toBe(0);
  });

  it('appears when orientation readings arrive, and does nothing until tapped', async () => {
    const fake = fakeApp();
    ctrl = attachMagicWindow(fake.app, { requestPermission: null });
    await hold(10, 90, 0, 3);
    expect(ctrl.state).toBe('off');
    expect(shown(button(ctrl))).toBe(true);
    expect(button(ctrl).textContent).toBe(MAGIC_WINDOW_TEXT.button);
    expect(button(ctrl).getAttribute('aria-pressed')).toBe('false');
    expect(shown(recentreButton(ctrl))).toBe(false);
    await hold(300, 60, 0, 4);
    expect(fake.looks).toBe(0);
  });

  it('one tap makes the view follow the phone with no jump; a second gives it back', async () => {
    const fake = fakeApp(0.5, 0);
    ctrl = attachMagicWindow(fake.app, { requestPermission: null });
    await hold(10, 90, 0, 3);
    button(ctrl).click();
    await advanceClock(0);
    expect(ctrl.state).toBe('on');
    expect(button(ctrl).getAttribute('aria-pressed')).toBe('true');
    expect(noteText(ctrl)).toBe(MAGIC_WINDOW_TEXT.on);
    await hold(10, 90, 0, 4);
    // Phone has not moved: neither has the view.
    expect(fake.yaw).toBeCloseTo(0.5, 6);
    expect(fake.pitch).toBeCloseTo(0, 6);
    // Turn 30 degrees to the right (alpha falls) and tilt 20 degrees up.
    await hold(340, 110, 0, 30);
    expect(fake.yaw).toBeCloseTo(0.5 + 30 * DEG, 2);
    expect(fake.pitch).toBeCloseTo(20 * DEG, 2);

    button(ctrl).click();
    await advanceClock(0);
    expect(ctrl.state).toBe('off');
    expect(button(ctrl).getAttribute('aria-pressed')).toBe('false');
    const { yaw, looks } = fake;
    await hold(200, 40, 0, 4);
    expect(fake.looks).toBe(looks);
    expect(fake.yaw).toBe(yaw);
  });

  it('a drag adds to the turn, and Recentre takes it back out', async () => {
    const fake = fakeApp(0.5, 0);
    ctrl = attachMagicWindow(fake.app, { requestPermission: null });
    await hold(0, 90, 0, 3);
    await ctrl.toggle();
    await hold(0, 90, 0, 3);
    expect(shown(recentreButton(ctrl))).toBe(true);
    expect(recentreButton(ctrl).getAttribute('aria-label')).toBe(MAGIC_WINDOW_TEXT.recentre);
    expect(recentreButton(ctrl).getBoundingClientRect().width).toBeGreaterThanOrEqual(48);
    // The thumb drags the view 40 degrees to the right: the source cannot see that.
    fake.drag((40 * DEG) / LOOK_RAD_PER_PX, 0);
    await hold(350, 90, 0, 30);
    expect(fake.yaw).toBeCloseTo(0.5 + 50 * DEG, 2);
    recentreButton(ctrl).click();
    // The way the phone points now is the starting heading again.
    expect(fake.yaw).toBeCloseTo(0.5, 2);
    await hold(340, 90, 0, 30);
    expect(fake.yaw).toBeCloseTo(0.5 + 10 * DEG, 2);
  });

  it('?look=window makes the button prominent and does not start anything by itself', async () => {
    const fake = fakeApp();
    ctrl = attachMagicWindow(fake.app, { requestPermission: null, prominent: true });
    await hold(10, 90, 0, 3);
    expect(ctrl.state).toBe('off');
    expect(ctrl.element.hasAttribute('data-prominent')).toBe(true);
    expect(noteText(ctrl)).toBe(MAGIC_WINDOW_TEXT.invite);
    const quiet = attachMagicWindow(fakeApp().app, { requestPermission: null });
    try {
      await hold(10, 90, 0, 2);
      expect(button(ctrl).getBoundingClientRect().height).toBeGreaterThan(
        button(quiet).getBoundingClientRect().height,
      );
    } finally {
      quiet.stop();
    }
    await hold(200, 50, 0, 6);
    expect(fake.looks).toBe(0);
    expect(button(ctrl).getAttribute('aria-pressed')).toBe('false');
    // The tap ends the invitation.
    await ctrl.toggle();
    expect(ctrl.state).toBe('on');
    expect(ctrl.element.hasAttribute('data-prominent')).toBe(false);
    await ctrl.toggle();
    expect(ctrl.element.hasAttribute('data-prominent')).toBe(false);
    expect(noteText(ctrl)).toBe('');
  });

  it('reduced motion keeps it off until asked: no invitation, but a tap still works', async () => {
    document.documentElement.setAttribute('data-aw-reduced-motion', 'true');
    const fake = fakeApp();
    ctrl = attachMagicWindow(fake.app, { requestPermission: null, prominent: true });
    await hold(10, 90, 0, 3);
    expect(ctrl.state).toBe('off');
    expect(ctrl.element.hasAttribute('data-prominent')).toBe(false);
    expect(noteText(ctrl)).toBe('');
    await hold(200, 50, 0, 4);
    expect(fake.looks).toBe(0);
    button(ctrl).click();
    await advanceClock(0);
    expect(ctrl.state).toBe('on');
  });

  it('says it is on for a moment, then clears the line', async () => {
    ctrl = attachMagicWindow(fakeApp().app, { requestPermission: null, onNoteMs: 60 });
    await hold(10, 90, 0, 3);
    await ctrl.toggle();
    expect(noteText(ctrl)).toBe(MAGIC_WINDOW_TEXT.on);
    await advanceClock(120);
    expect(noteText(ctrl)).toBe('');
    expect(ctrl.state).toBe('on');
  });

  it('sits clear of both thumb zones and is big enough to tap', async () => {
    ctrl = attachMagicWindow(fakeApp().app, { requestPermission: null });
    await hold(10, 90, 0, 3);
    expect(ctrl.element.getBoundingClientRect().width).toBeLessThanOrEqual(200);
    const box = button(ctrl).getBoundingClientRect();
    expect(box.width).toBeGreaterThanOrEqual(48);
    expect(box.height).toBeGreaterThanOrEqual(48);
    // Thumb zones are the lower 60% of the left and right thirds (packages/ui).
    expect(box.bottom).toBeLessThanOrEqual(Math.max(64, window.innerHeight * 0.4));
    expect(box.left).toBeGreaterThanOrEqual(0);
  });
});

describe('permission and sensors', () => {
  it('asks the browser on the tap; a refusal leaves the view with the thumb and says why', async () => {
    const fake = fakeApp();
    let asked = 0;
    ctrl = attachMagicWindow(fake.app, {
      requestPermission: () => {
        asked++;
        return Promise.resolve('denied');
      },
    });
    await hold(10, 90, 0, 3);
    expect(asked).toBe(0);
    await ctrl.toggle();
    expect(asked).toBe(1);
    expect(ctrl.state).toBe('blocked');
    expect(noteText(ctrl)).toBe(MAGIC_WINDOW_TEXT.denied);
    expect(button(ctrl).getAttribute('aria-pressed')).toBe('false');
    await hold(200, 50, 0, 4);
    expect(fake.looks).toBe(0);
  });

  it('an undecided answer (Chrome) still starts when readings arrive', async () => {
    const fake = fakeApp();
    ctrl = attachMagicWindow(fake.app, { requestPermission: () => Promise.resolve('prompt') });
    await hold(10, 90, 0, 3);
    await ctrl.toggle();
    expect(ctrl.state).toBe('on');
    await hold(10, 90, 0, 3);
    await hold(350, 90, 0, 30);
    expect(fake.yaw).toBeCloseTo(0.5 + 20 * DEG, 2);
  });

  it('a permission call that throws does not stop it', async () => {
    ctrl = attachMagicWindow(fakeApp().app, {
      requestPermission: () => Promise.reject(new Error('not allowed here')),
    });
    await hold(10, 90, 0, 3);
    await ctrl.toggle();
    expect(ctrl.state).toBe('on');
  });

  it('no readings after the tap: gives up, says so, and can be tried again', async () => {
    const fake = fakeApp();
    // A phone whose browser hides the sensor until asked is shown the button up front;
    // stand in for it by starting from a reading-less page and forcing the state.
    ctrl = attachMagicWindow(fake.app, { requestPermission: granted, sensorWaitMs: 60 });
    expect(ctrl.state).toBe('absent');
    // First reading only after the permission is granted (Safari).
    ctrl.stop();
    const touchWin = new Proxy(window, {
      get(t, k) {
        if (k === 'navigator') return { maxTouchPoints: 5 };
        if (k === 'matchMedia') return (q: string) => ({ matches: q.includes('coarse') });
        const v = Reflect.get(t, k);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    ctrl = attachMagicWindow(fake.app, {
      win: touchWin,
      requestPermission: granted,
      sensorWaitMs: 60,
    });
    expect(ctrl.state).toBe('off');
    await ctrl.toggle();
    expect(ctrl.state).toBe('starting');
    await advanceClock(120);
    expect(ctrl.state).toBe('blocked');
    expect(noteText(ctrl)).toBe(MAGIC_WINDOW_TEXT.noSensor);
    expect(button(ctrl).disabled).toBe(false);
    // Second try: this time the readings come.
    await ctrl.toggle();
    expect(ctrl.state).toBe('starting');
    await hold(10, 90, 0, 3);
    expect(ctrl.state).toBe('on');
    await hold(0, 90, 0, 30);
    expect(fake.yaw).toBeCloseTo(0.5 + 10 * DEG, 2);
  });

  it('stop() removes the button, its style and its listeners', async () => {
    const fake = fakeApp();
    ctrl = attachMagicWindow(fake.app, { requestPermission: null });
    await hold(10, 90, 0, 3);
    await ctrl.toggle();
    expect(document.getElementById(MAGIC_WINDOW_STYLE_ID)).not.toBeNull();
    ctrl.stop();
    expect(document.querySelector('.aw-mw')).toBeNull();
    expect(document.getElementById(MAGIC_WINDOW_STYLE_ID)).toBeNull();
    const { looks } = fake;
    await hold(200, 50, 0, 4);
    expect(fake.looks).toBe(looks);
    await ctrl.toggle();
    expect(ctrl.state).not.toBe('on');
  });
});

describe('the magic-window flag', () => {
  it('is registered, off by default, and on with ?flags=magic-window', () => {
    const all = allFlags();
    expect(all.some((f) => f.name === MAGIC_WINDOW_FLAG)).toBe(true);
    expect(flag.defaultEnabled).not.toBe(true);
    expect(flagsOn(parseFlags(''), all).some((f) => f.name === MAGIC_WINDOW_FLAG)).toBe(false);
    expect(
      flagsOn(parseFlags('?flags=magic-window'), all).some((f) => f.name === MAGIC_WINDOW_FLAG),
    ).toBe(true);
  });

  it('notes before boot whether the link asked for the window', () => {
    const at = (search: string) =>
      ({ location: { pathname: '/r/amber-hollow', search, hash: '' } }) as unknown as AppOptions;
    const off = flag.configure?.(at('?flags=magic-window&look=window'));
    expect(arrivedWithWindowLook()).toBe(true);
    off?.();
    expect(arrivedWithWindowLook()).toBe(false);
    flag.configure?.(at('?flags=magic-window&look=120.0,5.0'))?.();
    expect(arrivedWithWindowLook()).toBe(false);
  });

  it('apply() mounts nothing visible on desktop and cleans up', async () => {
    vi.useRealTimers();
    const off = flag.apply?.(fakeApp().app);
    await expect.poll(() => document.querySelector('.aw-mw')).not.toBeNull();
    expect(shown(document.querySelector('.aw-mw') as HTMLElement)).toBe(false);
    off?.();
    expect(document.querySelector('.aw-mw')).toBeNull();
  });
});
