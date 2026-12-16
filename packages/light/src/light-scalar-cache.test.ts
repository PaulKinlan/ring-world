// Tests for Design 70 scalar WASM bypass (squares/orbital/artificial), 1-slot `lightAtInto` cache (#6586),
// and artificial mask/flicker/frame-invariant caches (#6704).
import type { LightSample, RingFault, RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  artificialFlickerInto,
  artificialLightInto,
  artificialLightIntoTs,
  artificialSegmentMasksInto,
} from './artificial/artificial.ts';
import {
  computeArtificialFlicker,
  computeArtificialMasks,
  seedHash32,
  specSeedHash32,
} from './artificial/state.ts';
import { normS } from './clock.ts';
import { compileRingFaults } from './faults/index.ts';
import { createLightSample, lightAtInto } from './light.ts';
import { orbitalLightIntoTs } from './orbital.ts';
import { squaresLightIntoTs } from './squares.ts';
import { evalArtificialLightWasmInto, setForceLightTsFallback } from './wasm/runtime.ts';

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

  it('does not compile or instantiate light-kernel.wasm on scalar calls across squares/orbital/artificial (clean or faulted), while keeping batch lazy', async () => {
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
    const artMod = await import('./artificial/artificial.ts');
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
    const uniformBuf = new Float32Array(16);
    const maskOut = { deadMask: 0, dimMask: 0 };
    const flickOut = { globalFlicker: 1, dimGain: 1 };
    const compiled = faultsMod.compileRingFaults(sqSpec, faults);

    expect(rtMod.isLightWasmInstantiatedForTest()).toBe(false);
    for (let i = 0; i < 16; i++) {
      lightMod.lightAtInto(sqSpec, i * 100_000, i * 50, 1234.5 + i, out);
      lightMod.lightAt(orbSpec, i * 10_000, -i * 25, 4321.5 + i, out);
      lightMod.lightAtInto(artSpec, 500 + i * 100, 10 - i, 99.5 + i * 0.25, out, i & 3);
      lightMod.lightUniforms(artSpec, 99.5 + i, uniformBuf, i & 3);
      artMod.artificialSegmentMasksInto(artSpec.seed, 0.45, maskOut, i & 3);
      artMod.artificialFlickerInto(artSpec.seed, 99.5 + i, 0.45, flickOut, i & 3);
      frameMod.frameLightAtInto(sqSpec, i * 100_000, 0, 1234.5, out, false);
      lightMod.lightAtInto(sqSpec, i * 100_000, 0, 1234.5, out, 0, compiled);
    }
    expect(rtMod.isLightWasmInstantiatedForTest()).toBe(false);
    expect(countLightKernelCompiles()).toBe(0);

    // Batch path lazily instantiates light-kernel.wasm on first call.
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

  it('matches WASM and uncached state 0-ULP across same-time, moving-time, and edge invalidations on artificial caches (#6704)', () => {
    const out = createLightSample();
    const wasmOut = createLightSample();
    const base = makeMutable(
      ringSpecFromName('art-cache-6704', { ...presets.bishop, light: 'artificial' }).spec,
    );
    if (base.light.kind !== 'artificial') throw new Error('expected artificial');

    const verifyAgainstWasm = (
      spec: RingSpec,
      sNorm: number,
      u: number,
      timeS: number,
      mask: number,
      label: string,
    ) => {
      if (spec.light.kind !== 'artificial') throw new Error('expected artificial');
      artificialLightInto(spec, spec.light.artificial, sNorm, u, timeS, out, mask);
      const ok = evalArtificialLightWasmInto(
        specSeedHash32(spec),
        spec,
        sNorm,
        u,
        timeS,
        mask,
        wasmOut.sunDirLocal,
        wasmOut,
      );
      expect(ok, `${label}.wasmOk`).toBe(true);
      expectSampleBitEqual(out, wasmOut, label);
    };

    // Sweep both kinds across same-time varying (s, u) AND moving-time varying (s, u, t).
    for (const kind of ['axis-line', 'track-sun'] as const) {
      for (const cond of [0, 0.35, 0.72, 0.98]) {
        base.light.artificial.kind = kind;
        base.light.artificial.condition = cond;
        for (let i = 0; i < 32; i++) {
          const sNorm = (i * 0.03125 + 0.007) % 1;
          const u = (i - 16) * 4_500;
          verifyAgainstWasm(base, sNorm, u, 14_321.5, i & 7, `${kind}-c${cond}-same-${i}`);
        }
        for (let i = 0; i < 32; i++) {
          const sNorm = (i * 0.03125 + 0.013) % 1;
          const u = (16 - i) * 3_200;
          verifyAgainstWasm(
            base,
            sNorm,
            u,
            14_321.5 + i * 0.37,
            i % 3 === 0 ? 0b10101 : 0,
            `${kind}-c${cond}-move-${i}`,
          );
        }
      }
    }

    // Edge invalidations: -0/+0 timeS, NaN inputs, in-place field mutations, and standalone masks/flicker caches.
    base.light.artificial.kind = 'track-sun';
    base.light.artificial.condition = 0.42;
    verifyAgainstWasm(base, 0.25, 100, 0, 0, 'edge-pos-zero');
    verifyAgainstWasm(base, 0.25, 100, -0, 0, 'edge-neg-zero');
    verifyAgainstWasm(base, 0.25, 100, Number.NaN, 0, 'edge-nan-time');
    base.radiusM *= 1.3;
    verifyAgainstWasm(base, 0.25, 100, 500, 0, 'edge-radius');
    base.light.artificial.dayLengthS *= 0.8;
    verifyAgainstWasm(base, 0.25, 100, 500, 0, 'edge-dayLen');
    base.light.artificial.phase += 0.7;
    verifyAgainstWasm(base, 0.25, 100, 500, 0, 'edge-phase');
    base.seed = base.seed + 7n;
    verifyAgainstWasm(base, 0.25, 100, 500, 0, 'edge-seed');

    // Huge |timeS| (> 1e9) bypasses WASM runtime; verify pure-TS frame/flicker cache stays deterministic & finite.
    artificialLightInto(base, base.light.artificial, 0.33, 50, 2e9, out, 0);
    const snapHuge = structuredClone(out);
    artificialLightInto(base, base.light.artificial, 0.33, 50, 2e9, out, 0);
    expectSampleBitEqual(out, snapHuge, 'huge-timeS-deterministic');
    expect(Number.isFinite(out.sunVisible) && Number.isFinite(out.skyLight)).toBe(true);

    // Standalone masks & flicker cached calls match uncached computeArtificial* bit-for-bit.
    const mOut = { deadMask: 0, dimMask: 0 };
    const mRef = { deadMask: 0, dimMask: 0 };
    const fOut = { globalFlicker: 1, dimGain: 1 };
    const fRef = { globalFlicker: 1, dimGain: 1 };
    const seeds = [1n, 2n, 0xfeed_face_1234_5678n, 1n] as const;
    for (const seed of seeds) {
      const s32 = seedHash32(seed);
      for (const cond of [0, 0.2, 0.6, 0.96, 1]) {
        for (const mask of [0, 0b101010, 0xffffff]) {
          artificialSegmentMasksInto(seed, cond, mOut, mask);
          computeArtificialMasks(s32, cond, mask, mRef);
          expect(mOut).toEqual(mRef);
          for (const t of [0, -0, 12.34, 12.34, 99.9]) {
            artificialFlickerInto(seed, t, cond, fOut, mask);
            computeArtificialFlicker(s32, t, cond, mask, fRef);
            expect(Object.is(fOut.globalFlicker, fRef.globalFlicker)).toBe(true);
            expect(Object.is(fOut.dimGain, fRef.dimGain)).toBe(true);
          }
        }
      }
    }
  });
});
