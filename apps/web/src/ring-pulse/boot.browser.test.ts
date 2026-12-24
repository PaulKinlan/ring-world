// The page side of the ring pulse in real Chromium: one key, one trip, three captions.
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachRingPulse, RING_PULSE_OPEN_EVENT, RING_PULSE_SENT_KEY } from './boot.ts';

const press = (target: EventTarget = document.body): void => {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { code: 'KeyO', shiftKey: true, bubbles: true, cancelable: true }),
  );
};

function setup() {
  let pitch = 0;
  const spec = ringSpecFromName('amber-reach').spec;
  let ringChanged: ((next: { spec: typeof spec }) => void) | undefined;
  const app = {
    spec,
    readLiveView: () => ({ pos: { ts0: 0, s: 120, u: 0, h: 2 }, look: [0, pitch] }),
    readCurrentView: () => null,
    onRingChange: (fn: (next: { spec: typeof spec }) => void) => {
      ringChanged = fn;
      return () => {};
    },
  } as unknown as App;
  const port = { postMessage: vi.fn(), close: vi.fn() };
  const stopSound = vi.fn();
  const playSound = vi.fn(() => stopSound);
  const pulse = attachRingPulse(app, { port: port as unknown as MessagePort, playSound });
  const look = (up: number): void => {
    pitch = up;
    vi.advanceTimersByTime(500);
  };
  return { pulse, port, playSound, stopSound, look, changeRing: () => ringChanged?.({ spec }) };
}

const caption = () => document.querySelector<HTMLElement>('.aw-ring-pulse p');
const shown = () => (caption()?.hasAttribute('data-on') ? caption()?.textContent : null);
const offer = () => document.querySelector<HTMLButtonElement>('.aw-ring-pulse button');

describe('ring pulse on the page', () => {
  let live: ReturnType<typeof setup>;
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.removeItem(RING_PULSE_SENT_KEY);
    live = setup();
  });
  afterEach(() => {
    live.pulse.stop();
    vi.useRealTimers();
    localStorage.removeItem(RING_PULSE_SENT_KEY);
  });

  it('sends one pulse on Shift+O and none while it is out', () => {
    press();
    press();
    expect(live.port.postMessage).toHaveBeenCalledTimes(1);
    expect(live.port.postMessage.mock.calls[0]?.[0].pulse.originS).toBe(120);
    expect(live.playSound).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(61_000);
    press();
    expect(live.port.postMessage).toHaveBeenCalledTimes(2);
  });

  it('tells the trip in three captions and then goes quiet', () => {
    press();
    const seen = new Set<string>();
    for (let s = 0; s < 70; s++) {
      vi.advanceTimersByTime(1000);
      const text = shown();
      if (text) seen.add(text);
    }
    expect(seen.size).toBe(3);
    expect([...seen][2]).toBe('And home.');
    expect(shown()).toBeNull();
  });

  it('offers a button only while the player looks up at the arch', () => {
    expect(offer()?.hidden).toBe(true);
    live.look(0);
    expect(offer()?.hidden).toBe(true);
    live.look(0.8);
    expect(offer()?.hidden).toBe(false);
    live.look(0);
    expect(offer()?.hidden).toBe(true);
  });

  it('holds the button back while the ring says its name and in clean view', () => {
    for (const held of ['aw-arriving', 'aw-clean']) {
      document.documentElement.classList.add(held);
      live.look(0.8);
      expect(offer()?.hidden, held).toBe(true);
      document.documentElement.classList.remove(held);
    }
    live.look(0.8);
    expect(offer()?.hidden).toBe(false);
  });

  it('keeps the button while it has the keyboard focus', () => {
    live.look(0.8);
    offer()?.focus();
    live.look(0);
    expect(offer()?.hidden).toBe(false);
    offer()?.blur();
    live.look(0);
    expect(offer()?.hidden).toBe(true);
  });

  it('never offers again once the light has been sent, also on the next visit', () => {
    live.look(0.8);
    offer()?.click();
    expect(live.port.postMessage).toHaveBeenCalledTimes(1);
    live.look(0.8);
    expect(offer()?.hidden).toBe(true);
    live.pulse.stop();
    live = setup();
    live.look(0.8);
    expect(offer()?.hidden).toBe(true);
    press();
    expect(live.port.postMessage).toHaveBeenCalledTimes(1);
  });

  it('answers the Tools dock', () => {
    const open = new CustomEvent(RING_PULSE_OPEN_EVENT, { cancelable: true });
    document.dispatchEvent(open);
    expect(open.defaultPrevented).toBe(true);
    expect(live.port.postMessage).toHaveBeenCalledTimes(1);
  });

  it('leaves typing alone', () => {
    const input = document.createElement('input');
    document.body.append(input);
    press(input);
    input.remove();
    expect(live.port.postMessage).not.toHaveBeenCalled();
  });

  it('drops the trip when the ring changes', () => {
    press();
    vi.advanceTimersByTime(1000);
    live.changeRing();
    expect(shown()).toBeNull();
    expect(live.stopSound).toHaveBeenCalled();
    press();
    expect(live.port.postMessage).toHaveBeenCalledTimes(2);
  });

  it('leaves nothing behind', () => {
    live.pulse.stop();
    expect(document.querySelector('.aw-ring-pulse, #aw-ring-pulse-style')).toBeNull();
    press();
    expect(live.port.postMessage).toHaveBeenCalledTimes(1);
    expect(live.port.postMessage.mock.calls[0]?.[0].pulse).toBeNull();
  });
});
