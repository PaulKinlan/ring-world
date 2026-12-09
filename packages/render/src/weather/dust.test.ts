import { describe, expect, it } from 'vitest';
import { WEATHER_SHADER_WGSL } from './pass.ts';

// `weather.wgsl` skips both dust noise layers where their result is never visible: outside the
// low band (`lowBand == 0`, so grit is exactly 0) and within 3.5 m of solid ground (grit unused).
// These f32 mirrors check the first case: a zero band makes grit exactly +0, and adding +0 colour
// and taking `max(outAlpha, 0)` leave the outputs bit-identical, so skipping is exact.
const f = Math.fround;

function smoothstep(e0: number, e1: number, x: number): number {
  const t = f(Math.min(1, Math.max(0, f(f(x - e0) / f(e1 - e0)))));
  return f(f(t * t) * f(3 - f(2 * t)));
}

describe('weather.wgsl dust layer skip (Metal 3)', () => {
  it('evaluates the dust noise only inside the low band and beyond 3.5 m of solid ground', () => {
    const dustBranch = WEATHER_SHADER_WGSL.slice(
      WEATHER_SHADER_WGSL.indexOf('} else if (kind == 3u) {'),
    );
    const gate = dustBranch.indexOf('if (lowBand > 0.0 && (!hasSolid || dist > 3.5)) {');
    expect(gate).toBeGreaterThan(0);
    expect(gate).toBeLessThan(dustBranch.indexOf('let dA = dustLayer('));
    expect(gate).toBeLessThan(dustBranch.indexOf('let dB = dustLayer('));
  });

  it('makes grit exactly +0 whenever the low band is 0, so the skipped branch changes nothing', () => {
    let seed = 0x2468ace;
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    for (let i = 0; i < 20_000; i++) {
      const uvY = f(rnd() * 0.08); // top band: 1 - uv.y >= 0.92
      const lowBand = f(1 - smoothstep(f(0.35), f(0.92), f(1 - uvY)));
      expect(lowBand).toBe(0);
      const dA = f(rnd());
      const dB = f(rnd());
      const precipRate = f(rnd());
      const raw = f(f(f(f(f(0.55) * dA) + f(f(0.45) * dB)) * lowBand) * precipRate);
      const grit = Math.min(f(0.42), Math.max(0, f(raw * f(0.38))));
      expect(Object.is(grit, 0)).toBe(true);
      const outRgb = f(rnd());
      const outAlpha = f(rnd() * 0.45);
      expect(f(outRgb + f(f(rnd()) * grit))).toBe(outRgb);
      expect(Math.max(outAlpha, f(grit * f(0.78)))).toBe(outAlpha);
    }
  });
});
