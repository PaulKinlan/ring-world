// Node unit & contract tests for `?flags=eclipse-corona`
// (Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim, unused order 331 = PASS_ORDER.clouds + 21).
import type { RingSpec, ViewState } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { discoverPasses, enabledPasses } from '../frame/passes.ts';
import {
  createEclipseCoronaScratch,
  eclipseCoronaWindowMask,
  isEclipseCoronaInFrustum,
  packEclipseCoronaInto,
} from './model.ts';
import {
  createEclipseCoronaPass,
  ECLIPSE_CORONA_SHADER_F16_WGSL,
  ECLIPSE_CORONA_SHADER_WGSL,
  flag,
} from './pass.ts';
import {
  ECLIPSE_CORONA_FLAG,
  ECLIPSE_CORONA_MAX_HDR,
  ECLIPSE_CORONA_MAX_SUN_VISIBLE,
  ECLIPSE_CORONA_MIN_SUN_ELEV_RAD,
  ECLIPSE_CORONA_MIN_SUN_VISIBLE,
  ECLIPSE_CORONA_PASS_ORDER,
  ECLIPSE_CORONA_UNIFORM_BYTES,
  ECLIPSE_CORONA_UNIFORM_FLOATS,
} from './types.ts';

function openRingSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  const base = debugRing();
  return {
    ...base,
    seed: 20261209n,
    atmosphere: { ...base.atmosphere, density: 1.0 },
    ...overrides,
  };
}

function optionBRingSpec(bands: number): RingSpec {
  const base = debugRing();
  const radiusM = 3_200;
  return {
    ...base,
    seed: 20261209n,
    ends: 'caps',
    bands,
    circumferenceM: Math.round(2 * Math.PI * radiusM),
    widthM: 32_000,
    atmosphere: { ...base.atmosphere, density: 1.0 },
  };
}

function optionARingSpec(): RingSpec {
  return optionBRingSpec(1);
}

function eclipseView(overrides: Partial<ViewState> = {}): ViewState {
  return {
    ts0: 0,
    s: 0,
    u: 0,
    h: 60,
    yaw: 0,
    pitch: 0.35,
    fovRad: 0.65,
    timeS: 100,
    ...overrides,
  } as ViewState;
}

function stripLineComments(wgsl: string): string {
  return wgsl.replace(/\/\/[^\n]*/g, '');
}

describe('EclipseCoronaPass (Node contract, ?flags=eclipse-corona)', () => {
  it('auto-discovers behind ?flags=eclipse-corona at unused order 331 and stays off by default', () => {
    const discovered = discoverPasses();
    const entry = discovered.find((p) => p.id === 'eclipse-corona');
    expect(entry).toBeDefined();
    expect(flag).toBe(ECLIPSE_CORONA_FLAG);
    expect(entry?.module.flag).toBe('eclipse-corona');

    const pass = createEclipseCoronaPass();
    expect(pass.name).toBe('eclipse-corona');
    expect(pass.order).toBe(ECLIPSE_CORONA_PASS_ORDER);
    expect(pass.order).toBe(331);

    const defaultIds = enabledPasses(discovered, new Set()).map((p) => p.id);
    expect(defaultIds).not.toContain('eclipse-corona');

    const flaggedIds = enabledPasses(discovered, new Set(['eclipse-corona'])).map((p) => p.id);
    expect(flaggedIds).toContain('eclipse-corona');

    const allWithFlag = enabledPasses(discovered, new Set(['eclipse-corona']));
    const sameOrder = allWithFlag.filter(
      (p) => p.module.default().order === ECLIPSE_CORONA_PASS_ORDER,
    );
    expect(sameOrder.map((p) => p.id)).toEqual(['eclipse-corona']);
  });

  it('activates across partial/near-total occultation [0.01, 0.45] on both airless & atmospheric worlds and enforces all strict 0-draw skips', () => {
    const scratch = createEclipseCoronaScratch();
    const out = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const view = eclipseView({ yaw: 0, pitch: 0.35 });
    const sunAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    // 1. Active grazing Diamond-Ring eclipse on atmospheric open-ring
    const active = packEclipseCoronaInto(
      openRingSpec(),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
      scratch,
      out,
    );
    expect(active.active).toBe(true);
    expect(active.reason).toBe('active');
    expect(active.mode).toBe('open-ring');
    expect(active.diamondWeight).toBeGreaterThan(0.8);
    expect(out[23]).toBeCloseTo(ECLIPSE_CORONA_MAX_HDR, 5);
    expect(ECLIPSE_CORONA_MAX_HDR).toBeLessThanOrEqual(0.36);
    expect(ECLIPSE_CORONA_UNIFORM_BYTES).toBe(144);

    // 2. Works equally crisply on airless/vacuum rings (`density = 0`)
    const airless = packEclipseCoronaInto(
      openRingSpec({ atmosphere: { ...openRingSpec().atmosphere, density: 0 } }),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
      scratch,
      out,
    );
    expect(airless.active).toBe(true);
    expect(airless.strength).toBeGreaterThanOrEqual(active.strength);

    // 3. All strict 0-draw skips
    expect(
      packEclipseCoronaInto(null, view, 100, 1920, 1080, false, null, scratch, out).reason,
    ).toBe('uninitialized');
    expect(
      packEclipseCoronaInto(
        optionARingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('option-a');
    expect(
      packEclipseCoronaInto(
        { ...openRingSpec(), condition: 'wrecked' } as RingSpec,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('wrecked');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: ECLIPSE_CORONA_MAX_SUN_VISIBLE + 0.05, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('full-sun');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: ECLIPSE_CORONA_MIN_SUN_ELEV_RAD - 0.01, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('total-night');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: ECLIPSE_CORONA_MIN_SUN_VISIBLE - 0.005, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('total-night');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        eclipseView({ yaw: Math.PI, pitch: 0.35 }),
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('away');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim, strength: 0 },
        scratch,
        out,
      ).reason,
    ).toBe('disabled');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        view,
        100,
        0,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('zero-viewport');
    expect(
      packEclipseCoronaInto(
        openRingSpec(),
        eclipseView({ yaw: Number.NaN }),
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      ).reason,
    ).toBe('invalid-view');

    expect(isEclipseCoronaInFrustum(1, 0, 0, 0.5, 0.35, -1, 0, 0)).toBe(false);
    expect(isEclipseCoronaInFrustum(1, 0, 0, 0.5, 0.35, 0.96, 0.28, 0)).toBe(true);
  });

  it('normalizes O’Neill Option B even 6 and odd 3 bands and returns exact 0 on Land Strips & end-caps', () => {
    const scratch = createEclipseCoronaScratch();
    const out6 = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const out3 = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const view = eclipseView({ yaw: 0, pitch: 0.45 });
    const sunAim: readonly [number, number, number] = [Math.cos(0.45), 0, Math.sin(0.45)];

    const r6 = packEclipseCoronaInto(
      optionBRingSpec(6),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.45, sunVisible: 0.08, sunDir: sunAim },
      scratch,
      out6,
    );
    const r3 = packEclipseCoronaInto(
      optionBRingSpec(3),
      view,
      100,
      1920,
      1080,
      false,
      { sunElevRad: 0.45, sunVisible: 0.08, sunDir: sunAim },
      scratch,
      out3,
    );
    expect(r6.active).toBe(true);
    expect(r6.mode).toBe('oneill-option-b');
    expect(r6.bandPairs).toBe(3);
    expect(r3.active).toBe(true);
    expect(r3.bandPairs).toBe(3);

    expect(eclipseCoronaWindowMask(0, 0, 1, 0, 0.98, 5.0, 1 / 12, 3)).toBeGreaterThan(0.99);
    expect(eclipseCoronaWindowMask(0, 0, -1, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
    expect(eclipseCoronaWindowMask(0, 1, 0, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
    expect(eclipseCoronaWindowMask(0, 0.99, 0.14, 0, 0.98, 5.0, 1 / 12, 3)).toBe(0);
  });

  it('produces exact 0-byte uniform stability under reducedMotion across arbitrary time advances', () => {
    const scratch = createEclipseCoronaScratch();
    const u1 = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const u2 = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const ring = openRingSpec();
    const view = eclipseView();
    const sunAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    packEclipseCoronaInto(
      ring,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim, timeS: 10 },
      scratch,
      u1,
    );
    packEclipseCoronaInto(
      ring,
      view,
      100,
      1920,
      1080,
      true,
      { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim, timeS: 987.65 },
      scratch,
      u2,
    );

    expect(u1[19]).toBe(0); // animPhase locked to 0
    expect(Array.from(u1)).toEqual(Array.from(u2));
  });

  it('keeps WGSL free of pow(), screen-space derivatives, inverted smoothstep(), and enforces fast early-outs before textureLoad', () => {
    for (const src of [ECLIPSE_CORONA_SHADER_WGSL, ECLIPSE_CORONA_SHADER_F16_WGSL]) {
      const code = stripLineComments(src);
      expect(code).not.toMatch(/\bpow\s*\(/);
      expect(code).not.toMatch(/\b(dpdx|dpdy|fwidth)\w*\s*\(/);

      const ssMatches = code.matchAll(/smoothstep\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/g);
      for (const m of ssMatches) {
        expect(Number(m[1])).toBeLessThan(Number(m[2]));
      }

      const depthIdx = code.indexOf('textureLoad(depthTex');
      const coneIdx = code.indexOf('cosSun < 0.94');
      const winMaskIdx = code.indexOf('ec_oneill_window_mask(ray)');
      const horizIdx = code.indexOf('ray.z < 0.005');
      expect(depthIdx).toBeGreaterThan(0);
      expect(coneIdx).toBeGreaterThan(0);
      expect(winMaskIdx).toBeGreaterThan(0);
      expect(horizIdx).toBeGreaterThan(0);
      expect(coneIdx).toBeLessThan(depthIdx);
      expect(winMaskIdx).toBeLessThan(depthIdx);
      expect(horizIdx).toBeLessThan(depthIdx);
    }
    expect(ECLIPSE_CORONA_SHADER_F16_WGSL).toContain('enable f16;');
  });

  it('meets the CPU uniform packing budget (<= 0.05 ms real, 10x CI cap 0.50 ms)', async () => {
    const scratch = createEclipseCoronaScratch();
    const out = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
    const ring = optionBRingSpec(6);
    const view = eclipseView();
    const sunAim: readonly [number, number, number] = [Math.cos(0.35), 0, Math.sin(0.35)];

    const m = await measureBudget(() => {
      packEclipseCoronaInto(
        ring,
        view,
        100,
        1920,
        1080,
        false,
        { sunElevRad: 0.35, sunVisible: 0.08, sunDir: sunAim },
        scratch,
        out,
      );
    });
    // Real budget: <= 0.05 ms; CI 10x cap: 0.50 ms.
    console.info(`packEclipseCoronaInto normalised = ${m.normalisedMs.toFixed(5)} ms/frame`);
    expect(m.normalisedMs).toBeLessThan(0.5);
  });
});
