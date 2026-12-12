// render-hdr-tonemap (#4893): the CPU side of the HDR highlight gain
// (docs/design/42-hdr-sky.md, "The highlight gain" and "Comfort and the flashing limit").
import { describe, expect, it } from 'vitest';
import {
  areaLimitFor,
  boostedFraction,
  createHdrGainState,
  HDR_AREA_FREE,
  HDR_AREA_FULL,
  HDR_FLASH_HOLD_S,
  HDR_GAIN_STOPS_FULL,
  HDR_GAIN_STOPS_START,
  type HdrHistogram,
  hdrGain,
  hdrGainState,
} from './hdr-gain.ts';

const BINS = 64;
/** A histogram over log2 luminance -8..8 with `fractionBright` of the pixels at `brightLog2`. */
function hist(fractionBright: number, brightLog2 = 6, exposure = 1): HdrHistogram {
  const bins = new Uint32Array(BINS);
  const total = 100_000;
  const at = (log2: number) => Math.min(BINS - 1, Math.floor(((log2 + 8) / 16) * BINS));
  bins[at(brightLog2)] = Math.round(total * fractionBright);
  bins[at(-2)] = total - Math.round(total * fractionBright);
  return { bins, minLog2Lum: -8, maxLog2Lum: 8, exposure };
}

function run(
  state: ReturnType<typeof createHdrGainState>,
  h: HdrHistogram | null,
  flash: boolean,
  seconds: number,
  opts?: { softenFlashes?: boolean },
): number[] {
  const seen: number[] = [];
  const dt = 1 / 60;
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    hdrGainState(state, h, flash, dt, opts);
    seen.push(state.limit);
  }
  return seen;
}

describe('hdrGain (the shader formula)', () => {
  it('is exactly 1 up to one stop over white, whatever the headroom', () => {
    for (const L of [0, 0.01, 0.18, 1, 1.5, 2]) {
      for (const H of [1, 2.5, 4]) expect(hdrGain(L, H, 1)).toBe(1);
    }
    expect(HDR_GAIN_STOPS_START).toBe(1);
    expect(HDR_GAIN_STOPS_FULL).toBe(4);
  });

  it('is exactly 1 at any luminance when the headroom is 1, 0 or missing', () => {
    for (const L of [0.5, 4, 16, 1000, 65504]) {
      expect(hdrGain(L, 1, 1)).toBe(1);
      expect(hdrGain(L, 0, 1)).toBe(1);
      expect(hdrGain(L, Number.NaN, 1)).toBe(1);
    }
  });

  it('rises smoothly to the headroom at four stops over white and never passes it', () => {
    expect(hdrGain(16, 2.5, 1)).toBeCloseTo(2.5, 12);
    expect(hdrGain(1e6, 2.5, 1)).toBeCloseTo(2.5, 12);
    expect(hdrGain(16, 4, 1)).toBeCloseTo(4, 12);
    expect(hdrGain(16, 99, 1)).toBeCloseTo(4, 12); // the dial is clamped to 4
    let last = 1;
    for (let stops = 1; stops <= 5; stops += 0.05) {
      const g = hdrGain(2 ** stops, 2.5, 1);
      expect(g).toBeGreaterThanOrEqual(last);
      expect(g).toBeLessThanOrEqual(2.5 + 1e-12);
      last = g;
    }
    // Half way in stops (2.5 stops over white) the smoothstep is at one half.
    expect(hdrGain(2 ** 2.5, 3, 1)).toBeCloseTo(2, 12);
  });

  it('scales with the limit and is 1 when the limit is 0', () => {
    expect(hdrGain(16, 2.5, 0)).toBe(1);
    expect(hdrGain(16, 2.5, 0.5)).toBeCloseTo(1.75, 12);
    expect(hdrGain(16, 2.5, 7)).toBeCloseTo(2.5, 12);
    expect(hdrGain(16, 2.5, -1)).toBe(1);
  });
});

describe('area limit', () => {
  it('counts the share of pixels more than one stop over white after exposure', () => {
    expect(boostedFraction(hist(0.2))).toBeCloseTo(0.2, 3);
    expect(boostedFraction(hist(0))).toBe(0);
    // The same scene exposed down by 8 stops has nothing over white.
    expect(boostedFraction(hist(0.2, 6, 2 ** -8))).toBe(0);
    // Exposed up, the dim pixels (log2 -2) cross the line too.
    expect(boostedFraction(hist(0.2, 6, 2 ** 6))).toBeCloseTo(1, 3);
    expect(boostedFraction(null)).toBe(0);
    expect(
      boostedFraction({ bins: new Uint32Array(64), minLog2Lum: -8, maxLog2Lum: 8, exposure: 1 }),
    ).toBe(0);
  });

  it('is free for small highlights and reaches 0 when a tenth of the frame is boosted', () => {
    expect(HDR_AREA_FULL).toBe(0.1);
    expect(areaLimitFor(0)).toBe(1);
    expect(areaLimitFor(HDR_AREA_FREE)).toBe(1);
    expect(areaLimitFor(0.1)).toBe(0);
    expect(areaLimitFor(0.5)).toBe(0);
    const mid = areaLimitFor((HDR_AREA_FREE + HDR_AREA_FULL) / 2);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(1);
  });

  it('eases the gain down to 1 over half a second when the star fills the view', () => {
    const s = createHdrGainState();
    run(s, hist(0.01), false, 3);
    expect(s.limit).toBe(1);
    const seen = run(s, hist(0.3), false, 0.5);
    expect(seen.at(-1)).toBeCloseTo(0, 6);
    // Eased, not snapped: a third of the way through it is still partly on.
    expect(seen[Math.floor(seen.length / 3)]).toBeGreaterThan(0.3);
  });
});

describe('flash limit', () => {
  it('forces the gain to 1 on the very frame the flash limiter is holding', () => {
    const s = createHdrGainState();
    run(s, hist(0.01), false, 3);
    expect(s.limit).toBe(1);
    hdrGainState(s, hist(0.01), true, 1 / 60);
    expect(s.limit).toBe(0);
    expect(hdrGain(16, 2.5, s.limit)).toBe(1);
  });

  it('comes back gradually after the flash, never in one step', () => {
    const s = createHdrGainState();
    run(s, hist(0.01), false, 3);
    hdrGainState(s, hist(0.01), true, 1 / 60);
    const seen = run(s, hist(0.01), false, 2);
    expect(seen[0]).toBeLessThan(0.05);
    expect(seen.at(-1)).toBe(1);
  });

  it('stays at 1 for two seconds after a flash when soften flashes is on', () => {
    expect(HDR_FLASH_HOLD_S).toBe(2);
    const s = createHdrGainState();
    run(s, hist(0.01), false, 3, { softenFlashes: true });
    hdrGainState(s, hist(0.01), true, 1 / 60, { softenFlashes: true });
    const held = run(s, hist(0.01), false, 1.9, { softenFlashes: true });
    expect(Math.max(...held)).toBe(0);
    const after = run(s, hist(0.01), false, 2, { softenFlashes: true });
    expect(after.at(-1)).toBe(1);
  });
});

describe('rate limit', () => {
  it('never changes by more than the per-second rates between frames', () => {
    const s = createHdrGainState();
    let prev = s.limit;
    const dt = 1 / 60;
    const scenes = [hist(0.01), hist(0.3), hist(0.01), hist(0.08), hist(0.0)];
    for (let i = 0; i < 600; i++) {
      hdrGainState(s, scenes[Math.floor(i / 120)] ?? null, false, dt);
      expect(s.limit - prev).toBeLessThanOrEqual(1 * dt + 1e-9); // up: at most 1 per second
      expect(prev - s.limit).toBeLessThanOrEqual(2 * dt + 1e-9); // down: at most 2 per second
      expect(s.limit).toBeGreaterThanOrEqual(0);
      expect(s.limit).toBeLessThanOrEqual(1);
      prev = s.limit;
    }
  });

  it('starts at 0 and fades in, so switching HDR on never pops', () => {
    const s = createHdrGainState();
    expect(s.limit).toBe(0);
    hdrGainState(s, hist(0.01), false, 1 / 60);
    expect(s.limit).toBeGreaterThan(0);
    expect(s.limit).toBeLessThan(0.05);
  });

  it('survives bad frame times and a missing histogram', () => {
    const s = createHdrGainState();
    for (const dt of [Number.NaN, -1, 0, 1e9, Number.POSITIVE_INFINITY]) {
      hdrGainState(s, null, false, dt);
      expect(Number.isFinite(s.limit)).toBe(true);
      expect(s.limit).toBeGreaterThanOrEqual(0);
      expect(s.limit).toBeLessThanOrEqual(1);
    }
    // No histogram yet: the area limit holds its last value and nothing breaks.
    run(s, null, false, 2);
    expect(s.limit).toBe(1);
  });

  it('allocates nothing: it writes into the state it is given', () => {
    const s = createHdrGainState();
    expect(hdrGainState(s, hist(0.01), false, 1 / 60)).toBe(s);
  });
});
