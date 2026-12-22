// The page side of the ring pulse in real Chromium: one key, one trip, three captions.
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachRingPulse, RING_PULSE_OPEN_EVENT } from './boot.ts';

const press = (target: EventTarget = document.body): void => {
  target.dispatchEvent(
    new KeyboardEvent('keydown', { code: 'KeyO', shiftKey: true, bubbles: true, cancelable: true }),
  );
};

function setup() {
  const spec = ringSpecFromName('amber-reach').spec;
  let ringChanged: ((next: { spec: typeof spec }) => void) | undefined;
  const app = {
    spec,
    readLiveView: () => ({ pos: { ts0: 0, s: 120, u: 0, h: 2 } }),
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
  return { pulse, port, playSound, stopSound, changeRing: () => ringChanged?.({ spec }) };
}

const caption = () => document.querySelector<HTMLElement>('.aw-ring-pulse p');
const shown = () => (caption()?.hasAttribute('data-on') ? caption()?.textContent : null);
const offer = () => document.querySelector<HTMLButtonElement>('.aw-ring-pulse button');

describe('ring pulse on the page', () => {
  let live: ReturnType<typeof setup>;
  beforeEach(() => {
    vi.useFakeTimers();
    live = setup();
  });
  afterEach(() => {
    live.pulse.stop();
    vi.useRealTimers();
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

  it('offers a button until the first pulse', () => {
    expect(offer()?.hidden).toBe(false);
    offer()?.click();
    expect(live.port.postMessage).toHaveBeenCalledTimes(1);
    expect(offer()?.hidden).toBe(true);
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
