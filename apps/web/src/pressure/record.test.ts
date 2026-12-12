import { describe, expect, it } from 'vitest';
import {
  PRESSURE_STATE_METRIC,
  PRESSURE_TRANSITIONS_METRIC,
  PRESSURE_UNAVAILABLE_EVENT,
  recordPressure,
} from './record.ts';
import type { PressureSample } from './watch.ts';

function harness(hidden = false) {
  const gauges: [string, number][] = [];
  const counts: [string, number][] = [];
  const events: [string, unknown][] = [];
  let emit: (s: PressureSample) => void = () => {};
  let tick: () => void = () => {};
  let watching = false;
  let ticking = false;
  const doc = { hidden };
  const stop = recordPressure({
    obs: {
      gauge: (n, v) => gauges.push([n, v]),
      count: (n, v) => counts.push([n, v]),
      event: (n, d) => events.push([n, d]),
    },
    watch: (cb) => {
      emit = cb;
      watching = true;
      return () => {
        watching = false;
      };
    },
    every: (fn, ms) => {
      expect(ms).toBe(1000);
      tick = fn;
      ticking = true;
      return () => {
        ticking = false;
      };
    },
    doc,
  });
  return {
    gauges,
    counts,
    events,
    doc,
    stop,
    emit: (s: PressureSample) => emit(s),
    tick: () => tick(),
    get watching() {
      return watching;
    },
    get ticking() {
      return ticking;
    },
  };
}

const sample = (state: PressureSample['state'], at = 0): PressureSample => ({
  state,
  source: 'cpu',
  at,
});

describe('recordPressure', () => {
  it('records nothing before the first reading', () => {
    const h = harness();
    h.tick();
    expect(h.gauges).toEqual([]);
  });

  it('samples the latest state as 0 to 3 on every tick', () => {
    const h = harness();
    h.emit(sample('fair'));
    h.tick();
    h.tick();
    h.emit(sample('critical'));
    h.tick();
    expect(h.gauges).toEqual([
      [PRESSURE_STATE_METRIC, 1],
      [PRESSURE_STATE_METRIC, 1],
      [PRESSURE_STATE_METRIC, 3],
    ]);
  });

  it('counts a transition and says what changed, but not for the first reading', () => {
    const h = harness();
    h.emit(sample('nominal', 5));
    expect(h.counts).toEqual([]);
    h.emit(sample('serious', 9));
    h.emit(sample('serious', 12));
    expect(h.counts).toEqual([[PRESSURE_TRANSITIONS_METRIC, 1]]);
    expect(h.events).toEqual([
      ['web.pressure.start', { state: 'nominal', level: 0, source: 'cpu' }],
      ['web.pressure.change', { from: 'nominal', to: 'serious', level: 2, source: 'cpu' }],
    ]);
  });

  it('does not sample while the page is hidden, and forgets the stale state', () => {
    const h = harness();
    h.emit(sample('serious'));
    h.doc.hidden = true;
    h.tick();
    h.doc.hidden = false;
    h.tick();
    expect(h.gauges).toEqual([]);
    h.emit(sample('fair'));
    h.tick();
    expect(h.gauges).toEqual([[PRESSURE_STATE_METRIC, 1]]);
    // Coming back in another state is not a transition anyone watched happen.
    expect(h.counts).toEqual([]);
  });

  it('stop ends the watch and the timer', () => {
    const h = harness();
    expect(h.watching && h.ticking).toBe(true);
    h.stop();
    expect(h.watching || h.ticking).toBe(false);
    h.emit(sample('fair'));
    h.tick();
    expect(h.gauges).toEqual([]);
    expect(h.events).toEqual([]);
  });

  it('records a single pressure.unavailable event when policy blocks Compute Pressure, and stays silent when missing', () => {
    class FakeObserver {
      static knownSources = ['cpu'];
      observe() {}
      disconnect() {}
    }

    const blockedEvents: [string, unknown][] = [];
    const stopBlocked = recordPressure({
      obs: {
        gauge: () => {},
        count: () => {},
        event: (n, d) => blockedEvents.push([n, d]),
      },
      env: {
        PressureObserver: FakeObserver,
        doc: { permissionsPolicy: { allowsFeature: () => false } },
      },
      every: () => () => {},
      doc: { hidden: false },
    });
    stopBlocked();
    expect(blockedEvents).toEqual([[PRESSURE_UNAVAILABLE_EVENT, { reason: 'policy' }]]);

    const missingEvents: [string, unknown][] = [];
    const stopMissing = recordPressure({
      obs: {
        gauge: () => {},
        count: () => {},
        event: (n, d) => missingEvents.push([n, d]),
      },
      env: {},
      every: () => () => {},
      doc: { hidden: false },
    });
    stopMissing();
    expect(missingEvents).toEqual([]);
  });
});
