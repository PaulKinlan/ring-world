import { describe, expect, it } from 'vitest';
import { FRAME_INTERVAL_MAX_MS, FRAME_INTERVAL_METRIC, FrameIntervalMeter } from './interval.ts';

function meter(): { m: FrameIntervalMeter; samples: number[] } {
  const samples: number[] = [];
  return { m: new FrameIntervalMeter({ add: (ms) => samples.push(ms) }), samples };
}

describe('FrameIntervalMeter', () => {
  it('records the time between frames, not the first frame', () => {
    const { m, samples } = meter();
    m.frame(1000);
    m.frame(1016.7);
    m.frame(1033.4);
    m.frame(1066.8); // one missed refresh
    expect(samples.map((s) => Math.round(s * 10) / 10)).toEqual([16.7, 16.7, 33.4]);
  });

  it('drops pauses longer than the cap but keeps long frames', () => {
    const { m, samples } = meter();
    m.frame(0);
    m.frame(FRAME_INTERVAL_MAX_MS - 1);
    m.frame(FRAME_INTERVAL_MAX_MS - 1 + 5000); // hidden tab
    m.frame(FRAME_INTERVAL_MAX_MS - 1 + 5016);
    expect(samples).toEqual([FRAME_INTERVAL_MAX_MS - 1, 16]);
  });

  it('ignores repeated or backwards timestamps', () => {
    const { m, samples } = meter();
    m.frame(100);
    m.frame(100);
    m.frame(90);
    m.frame(106);
    expect(samples).toEqual([16]);
  });

  it('does not record across a reset', () => {
    const { m, samples } = meter();
    m.frame(0);
    m.frame(16);
    m.reset();
    m.frame(500);
    m.frame(516);
    expect(samples).toEqual([16, 16]);
  });

  it('uses a render.* name that is not reserved', () => {
    expect(FRAME_INTERVAL_METRIC).toBe('render.interval');
  });
});
