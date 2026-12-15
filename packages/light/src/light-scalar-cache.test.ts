// Tests for Design 70 scalar WASM bypass (squares/orbital) and 1-slot `lightAtInto` cache (#6586).
import type { LightSample, RingFault, RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { artificialLightIntoTs } from './artificial/artificial.ts';
import { normS } from './clock.ts';
import { compileRingFaults } from './faults/index.ts';
import { createLightSample, lightAtInto } from './light.ts';
import { orbitalLightIntoTs } from './orbital.ts';
import { squaresLightIntoTs } from './squares.ts';
import { setForceLightTsFallback } from './wasm/runtime.ts';

function expectSampleBitEqual(actual: LightSample, expected: LightSample, label: string): void {
  expect(Object.is(actual.sunDirLocal[0], expected.sunDirLocal[0]), `${label}.dx`).toBe(true);
  expect(Object.is(actual.sunDirLocal[1], expected.sunDirLocal[1]), `${label}.dy`).toBe(true);
  expect(Object.is(actual.sunDirLocal[2], expected.sunDirLocal[2]), `${label}.dz`).toBe(true);
  expect(Object.is(actual.sunVisible, expected.sunVisible), `${label}.sunVisible`).toBe(true);
  expect(Object.is(actual.skyLight, expected.skyLight), `${label}.skyLight`).toBe(true);
}

function makeMutable<T>(spec: T): T {
  return structuredClone(spec);
}

describe('lightAtInto Design 70 scalar WASM bypass & 1-slot cache (#6586)', () => {
  afterEach(() => {
    setForceLightTsFallback(false);
    vi.restoreAllMocks();
  });

  it('does not compile or instantiate light-kernel.wasm on scalar squares/orbital calls (clean or faulted), while keeping artificial and batch lazy', async () => {
    const sqSpec = ringSpecFromName('lazy-sq', presets.great).spec;
    const orbSpec = ringSpecFromName('lazy-orb', presets.orbital).spec;
    const artSpec = ringSpecFromName('lazy-art', { ...presets.bishop, light: 'artificial' }).spec;
    const faults: RingFault[] = [
      {
        id: 'p0',
        kind: 'shadow-plate',
        span: { startNorm: 0.1, lengthNorm: 0.05, plateIndex: 0, plateState: 'permanent-night' },
        workNeeded: 10,
        site: { pos: { ts0: 10, s: 0, u: 0, h: 0 }, access: 'surface' },
      },
    ];

    vi.resetModules();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    const lightMod = await import('./light.ts');
    const frameMod = await import('./cylinder-sources/frame-light.ts');
    const faultsMod = await import('./faults/index.ts');
    const rtMod = await import('./wasm/runtime.ts');
    const bytesMod = await import('./wasm/bytes.ts');
    const lightKernelBytes = Uint8Array.from(atob(bytesMod.LIGHT_KERNEL_WASM_B64), (c) =>
      c.charCodeAt(0),
    );
    const countLightKernelCompiles = (): number =>
      modSpy.mock.calls.filter(([buf]) => {
        if (!(buf instanceof Uint8Array) || buf.byteLength !== lightKernelBytes.byteLength) {
          return false;
        }
        return Buffer.compare(buf, lightKernelBytes) === 0;
      }).length;
    const out = lightMod.createLightSample();
    const compiled = faultsMod.compileRingFaults(sqSpec, faults);

    expect(rtMod.isLightWasmInstantiatedForTest()).toBe(false);
    for (let i = 0; i < 16; i++) {
      lightMod.lightAtInto(sqSpec, i * 100_000, i * 50, 1234.5 + i, out);
      lightMod.lightAt(orbSpec, i * 10_000, -i * 25, 4321.5 + i, out);
      frameMod.frameLightAtInto(sqSpec, i * 100_000, 0, 1234.5, out, false);
      lightMod.lightAtInto(sqSpec, i * 100_000, 0, 1234.5, out, 0, compiled);
    }
    expect(rtMod.isLightWasmInstantiatedForTest()).toBe(false);
    expect(countLightKernelCompiles()).toBe(0);

    // Artificial lazily instantiates light-kernel.wasm on first call.
    lightMod.lightAtInto(artSpec, 500, 10, 99.5, out);
    expect(rtMod.isLightWasmInstantiatedForTest()).toBe(true);
    expect(countLightKernelCompiles()).toBe(1);

    // Second fresh graph: batch path on squares also lazily instantiates light-kernel.wasm.
    modSpy.mockClear();
    vi.resetModules();
    const batchMod = await import('./wasm/batch.ts');
    const rtMod2 = await import('./wasm/runtime.ts');
    expect(rtMod2.isLightWasmInstantiatedForTest()).toBe(false);
    const z = new Float64Array(4);
    batchMod.lightAtBatchInto(
      sqSpec,
      z,
      z,
      100,
      new Float64Array(4),
      new Float64Array(4),
      new Float64Array(4),
      new Float64Array(4),
      new Float64Array(4),
      4,
    );
    expect(rtMod2.isLightWasmInstantiatedForTest()).toBe(true);
    expect(countLightKernelCompiles()).toBe(1);
  });

  it('matches uncached TS bit-for-bit on cache hits and isolates caller mutations & invalid out', () => {
    const specs: RingSpec[] = [
      ringSpecFromName('cache-sq', presets.great).spec,
      ringSpecFromName('cache-orb', presets.orbital).spec,
      ringSpecFromName('cache-art', { ...presets.bishop, light: 'artificial' }).spec,
    ];
    for (const spec of specs) {
      const a = createLightSample();
      const b = createLightSample();
      const ref = createLightSample();
      const s = 123_456.75;
      const u = 420.5;
      const t = 9876.25;
      lightAtInto(spec, s, u, t, a, 0b101);
      const sNorm = normS(s, spec.circumferenceM);
      if (spec.light.kind === 'squares')
        squaresLightIntoTs(spec, spec.light.plates, sNorm, u, t, ref);
      else if (spec.light.kind === 'orbital')
        orbitalLightIntoTs(spec, spec.light.orbit, sNorm, t, ref);
      else artificialLightIntoTs(spec, spec.light.artificial, sNorm, u, t, ref, 0b101);
      expectSampleBitEqual(a, ref, `${spec.light.kind}-miss`);

      // Mutate caller buffer in place; next identical call must return pristine cached values.
      a.sunDirLocal[0] = 999;
      a.sunDirLocal[1] = -999;
      a.sunDirLocal[2] = 0.123;
      a.sunVisible = -5;
      a.skyLight = 42;

      lightAtInto(spec, s, u, t, b, 0b101);
      expectSampleBitEqual(b, ref, `${spec.light.kind}-hit-after-mutation`);

      // Invalid out still throws RangeError on a repeated key.
      expect(() => lightAtInto(spec, s, u, t, null as never, 0b101)).toThrow(RangeError);
    }
  });

  it('invalidates on -0/+0, NaN, repairedMask, setForceLightTsFallback, faults, and in-place RingSpec mutations', () => {
    const out = createLightSample();
    const ref = createLightSample();

    // Squares in-place mutations
    const sq = makeMutable(ringSpecFromName('mut-sq', presets.great).spec);
    if (sq.light.kind !== 'squares') throw new Error('expected squares');
    const checkSq = (s: number, u: number, t: number, label: string) => {
      lightAtInto(sq, s, u, t, out);
      squaresLightIntoTs(
        sq,
        sq.light.kind === 'squares' ? sq.light.plates : (null as never),
        normS(s, sq.circumferenceM),
        u,
        t,
        ref,
      );
      expectSampleBitEqual(out, ref, label);
    };
    const s0 = 500_000;
    const t0 = 10_000;
    checkSq(s0, 0, t0, 'sq-init');
    checkSq(s0, -0, t0, 'sq-neg-zero-u');
    checkSq(-0, 0, t0, 'sq-neg-zero-s');
    checkSq(Number.NaN, 0, t0, 'sq-nan-s');
    checkSq(0, Number.NaN, t0, 'sq-nan-u');
    checkSq(0, 0, Number.NaN, 'sq-nan-t');
    checkSq(s0, 100, t0, 'sq-base');
    sq.circumferenceM *= 1.1;
    checkSq(s0, 100, t0, 'sq-circ');
    sq.radiusM *= 1.2;
    checkSq(s0, 100, t0, 'sq-radius');
    if (sq.star) sq.star.angularRadiusRad *= 1.5;
    checkSq(s0, 100, t0, 'sq-alpha');
    sq.light.plates.plateRadiusM *= 1.05;
    checkSq(s0, 100, t0, 'sq-plateRadius');
    sq.light.plates.angularLength *= 1.3;
    checkSq(s0, 100, t0, 'sq-angLen');
    sq.light.plates.count += 2;
    checkSq(s0, 100, t0, 'sq-count');
    sq.light.plates.periodS *= 1.15;
    checkSq(s0, 100, t0, 'sq-period');
    sq.light.plates.phase += 0.25;
    checkSq(s0, 100, t0, 'sq-phase');

    // Faults bypass the unfaulted 1-slot cache (and do not pollute it).
    const compiled = compileRingFaults(sq, [
      {
        id: 'pn',
        kind: 'shadow-plate',
        span: { startNorm: 0, lengthNorm: 1, plateIndex: 0, plateState: 'permanent-night' },
        workNeeded: 10,
        site: { pos: { ts0: 0, s: 0, u: 0, h: 0 }, access: 'surface' },
      },
    ]);
    lightAtInto(sq, s0, 100, t0, out);
    const unfaultedVis = out.sunVisible;
    lightAtInto(sq, s0, 100, t0, out, 0, compiled);
    expect(out.sunVisible).toBe(0);
    lightAtInto(sq, s0, 100, t0, out);
    expect(Object.is(out.sunVisible, unfaultedVis)).toBe(true);

    // Orbital in-place mutations
    const orb = makeMutable(ringSpecFromName('mut-orb', presets.orbital).spec);
    if (orb.light.kind !== 'orbital') throw new Error('expected orbital');
    const checkOrb = (label: string) => {
      lightAtInto(orb, 1000, 0, 500, out);
      orbitalLightIntoTs(
        orb,
        orb.light.kind === 'orbital' ? orb.light.orbit : (null as never),
        normS(1000, orb.circumferenceM),
        500,
        ref,
      );
      expectSampleBitEqual(out, ref, label);
    };
    checkOrb('orb-init');
    orb.light.orbit.tiltRad += 0.3;
    checkOrb('orb-tilt');
    orb.light.orbit.dayLengthS *= 1.4;
    checkOrb('orb-dayLen');
    orb.light.orbit.phase += 0.4;
    checkOrb('orb-phase');

    // Artificial in-place mutations + repairedMask + setForceLightTsFallback
    const art = makeMutable(
      ringSpecFromName('mut-art', { ...presets.bishop, light: 'artificial' }).spec,
    );
    if (art.light.kind !== 'artificial') throw new Error('expected artificial');
    const checkArt = (mask: number, label: string) => {
      lightAtInto(art, 2000, 50, 750, out, mask);
      artificialLightIntoTs(
        art,
        art.light.kind === 'artificial' ? art.light.artificial : (null as never),
        normS(2000, art.circumferenceM),
        50,
        750,
        ref,
        mask,
      );
      expectSampleBitEqual(out, ref, label);
    };
    art.light.artificial.condition = 0.25;
    checkArt(0, 'art-init');
    checkArt(0xffffff, 'art-repaired');
    art.seed = art.seed + 1n;
    checkArt(0, 'art-seed');
    art.light.artificial.kind =
      art.light.artificial.kind === 'axis-line' ? 'track-sun' : 'axis-line';
    checkArt(0, 'art-kind');
    art.light.artificial.condition = 0.99;
    checkArt(0, 'art-cond');
    art.light.artificial.dayLengthS *= 1.25;
    checkArt(0, 'art-dayLen');
    art.light.artificial.phase += 0.3;
    checkArt(0, 'art-phase');
    setForceLightTsFallback(true);
    checkArt(0, 'art-force-ts');
    setForceLightTsFallback(false);
    checkArt(0, 'art-force-wasm');
  });
});
