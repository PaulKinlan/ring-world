// The spin-gravity page flag: the sim's live spin reaches the ring picker, and its choice the sim.
import { ringSpecFromName } from '@arcward/ringspec';
import { hydrateSpinUi } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import flag, { SPIN_GRAVITY_FLAG } from './spin-gravity.ts';

const { spec } = ringSpecFromName('spin-gravity-flag');

function fakeApp() {
  const sent: unknown[] = [];
  let onView: ((m: unknown) => void) | undefined;
  const app = {
    spec,
    sim: {
      send: (m: unknown) => sent.push(m),
      on(_type: string, fn: (m: unknown) => void) {
        onView = fn;
        return () => {
          onView = undefined;
        };
      },
    },
  } as unknown as App;
  return { app, sent, view: (m: unknown) => onView?.(m), listening: () => onView !== undefined };
}

describe('spin-gravity flag', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is registered and off unless the link asks for it', () => {
    const all = allFlags();
    expect(flagsOn([], all).some((f) => f.name === SPIN_GRAVITY_FLAG)).toBe(false);
    expect(flagsOn([SPIN_GRAVITY_FLAG], all).some((f) => f.name === SPIN_GRAVITY_FLAG)).toBe(true);
  });

  it('reports the live spin, sends the choice, and puts the spin back when switched off', () => {
    const doc = new EventTarget();
    vi.stubGlobal('document', doc);
    const reports: unknown[] = [];
    doc.addEventListener('arcward:spin-state', (ev) => reports.push((ev as CustomEvent).detail));
    const { app, sent, view, listening } = fakeApp();
    const stop = flag.apply?.(app);
    // Nothing is sent before the player chooses, so the world keeps its own spin.
    expect(sent).toEqual([]);

    view({ type: 'view', spinMps: 12, effectiveG: 0.4 });
    expect(reports).toEqual([
      {
        radiusM: spec.radiusM,
        circumferenceM: spec.circumferenceM,
        nominalSpinMps: spec.spinMps,
        spinMps: 12,
        effectiveG: 0.4,
        hydrate: hydrateSpinUi,
      },
    ]);
    doc.dispatchEvent(new CustomEvent('arcward:set-spin', { detail: { spinMps: 30 } }));
    expect(sent).toEqual([{ v: 1, type: 'setSpin', spinMps: 30 }]);

    if (typeof stop === 'function') stop();
    expect(sent.at(-1)).toEqual({ v: 1, type: 'setSpin', spinMps: spec.spinMps });
    expect(reports.at(-1)).toBeNull();
    expect(listening()).toBe(false);
    doc.dispatchEvent(new CustomEvent('arcward:set-spin', { detail: { spinMps: 30 } }));
    expect(sent).toHaveLength(2);
  });
});
