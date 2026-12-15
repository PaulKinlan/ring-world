import { absS, type MainToSim, PROTOCOL_VERSION } from '@arcward/core';
import { CYLINDER_LIGHT_SOURCES_FLAG, frameDayFractionAt } from '@arcward/light';
import { buildOneillCylinderRingSpec } from '@arcward/render';
import { describe, expect, it } from 'vitest';
import { DEFAULT_START_DAY_FRACTION } from '../app.ts';
import { buildRing, timeForT } from '../world.ts';
import { freezeBenchShotClock, resolveBenchShotTargetTimeS } from './shot-clock.ts';

describe('bench shot clock freeze (#5410)', () => {
  const { spec } = buildRing('amber-hollow', { ringClass: 'tuned' });
  const spawnPos = { ts0: 12, s: 45, u: 0, h: 10 };

  it('sends setTimeScale: 0 before pinning setTime to the exact requested ?t= timestamp', () => {
    const sent: MainToSim[] = [];
    const expectedTimeS = timeForT(spec, spawnPos, 0.52);

    // Even if sim already ticked forward +3.4 s before app.started resolved,
    // freezeBenchShotClock resets timeS to the exact target ?t= timestamp.
    const res = freezeBenchShotClock(
      {
        sim: { send: (m) => sent.push(m) },
        spec,
        address: { t: 0.5209 },
        readCurrentView: () => ({ pos: spawnPos, timeS: expectedTimeS + 3.4 }),
      },
      { initialDayFraction: 0.52 },
    );

    expect(res).toEqual({ frozen: true, timeS: expectedTimeS });
    expect(sent).toEqual([
      { v: PROTOCOL_VERSION, type: 'setTimeScale', x: 0 },
      { v: PROTOCOL_VERSION, type: 'setTime', timeS: expectedTimeS },
    ]);
  });

  it.each([true, false])('pins glasshouse noon with source lighting %s', (sources) => {
    const cylinder = buildOneillCylinderRingSpec(
      buildRing('glasshouse', {}).spec,
      'banded-cylinder',
    );
    const sent: MainToSim[] = [];
    freezeBenchShotClock(
      {
        sim: { send: (m) => sent.push(m) },
        spec: cylinder,
        flags: sources ? [CYLINDER_LIGHT_SOURCES_FLAG] : [],
        readCurrentView: () => ({ pos: spawnPos, timeS: 123 }),
      },
      { initialDayFraction: 0.5 },
    );

    const pin = sent.find((m) => m.type === 'setTime');
    if (!pin) throw new Error('Expected the shot clock to send setTime');
    expect(frameDayFractionAt(cylinder, absS(spawnPos), pin.timeS, sources)).toBeCloseTo(0.5, 10);
  });

  it('falls back to DEFAULT_START_DAY_FRACTION when ?t= is omitted or non-finite', () => {
    const sent: MainToSim[] = [];
    const expectedTimeS = timeForT(spec, spawnPos, DEFAULT_START_DAY_FRACTION);

    const res = freezeBenchShotClock({
      sim: { send: (m) => sent.push(m) },
      spec,
      address: { t: Number.NaN },
      readLiveView: () => ({ pos: spawnPos }),
    });

    expect(res).toEqual({ frozen: true, timeS: expectedTimeS });
    expect(sent).toEqual([
      { v: PROTOCOL_VERSION, type: 'setTimeScale', x: 0 },
      { v: PROTOCOL_VERSION, type: 'setTime', timeS: expectedTimeS },
    ]);
  });

  it('falls back to view.timeS when spec is unavailable and still freezes timeScale when timeS is absent', () => {
    const sentWithView: MainToSim[] = [];
    expect(
      freezeBenchShotClock({
        sim: { send: (m) => sentWithView.push(m) },
        readCurrentView: () => ({ pos: spawnPos, timeS: 1234.5 }),
      }),
    ).toEqual({ frozen: true, timeS: 1234.5 });
    expect(sentWithView).toEqual([
      { v: PROTOCOL_VERSION, type: 'setTimeScale', x: 0 },
      { v: PROTOCOL_VERSION, type: 'setTime', timeS: 1234.5 },
    ]);

    const sentBare: MainToSim[] = [];
    expect(freezeBenchShotClock({ sim: { send: (m) => sentBare.push(m) } })).toEqual({
      frozen: true,
      timeS: undefined,
    });
    expect(sentBare).toEqual([{ v: PROTOCOL_VERSION, type: 'setTimeScale', x: 0 }]);
  });

  it('returns frozen: false safely when app or sim channel is missing', () => {
    expect(freezeBenchShotClock(null)).toEqual({ frozen: false, timeS: undefined });
    expect(freezeBenchShotClock(undefined)).toEqual({ frozen: false, timeS: undefined });
    expect(freezeBenchShotClock({})).toEqual({ frozen: false, timeS: undefined });
    expect(resolveBenchShotTargetTimeS(null)).toBeUndefined();
  });
});
