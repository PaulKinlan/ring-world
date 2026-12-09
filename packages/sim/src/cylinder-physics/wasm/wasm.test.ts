// Differential bit-exact parity, zero-import budget checks, and @arcward/perfkit timing
// checks for `cylinder-kernel.wasm` (Refs #736).
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import {
  axialMicrogravityState,
  type CylinderPhysicsSpec,
  coriolisAcceleration,
  cylinderAngularVelocityRadS,
  cylinderRimSpeedMps,
  effectiveGravityAt,
} from '../physics.ts';
import { CYLINDER_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeBase64NoAtob,
  evalCoriolisBatchWasm,
  evalEffectiveGravityBatchWasm,
  evalMicrogravityBatchWasm,
  getCylinderKernelWasmBytes,
  getCylinderKernelWasmModule,
  isCylinderPhysicsWasmAvailable,
  seedCylinderKernelWasmModule,
  setForceCylinderPhysicsTsFallback,
} from './runtime.ts';

function assertBitIdenticalNumber(actual: number, expected: number, label: string): void {
  expect(Object.is(actual, expected), `${label}: wasm=${actual} vs ts=${expected}`).toBe(true);
}

describe('cylinder-kernel.wasm (O’Neill cylinder interior physics)', () => {
  afterEach(() => {
    setForceCylinderPhysicsTsFallback(false);
  });

  it('ships <= 4,096 B, zero WASM imports, and decodes identically without atob', () => {
    const bytes = getCylinderKernelWasmBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getCylinderKernelWasmModule();
    expect(mod).toBeInstanceOf(WebAssembly.Module);
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toEqual([]);
      seedCylinderKernelWasmModule(mod);
    }
    expect(isCylinderPhysicsWasmAvailable()).toBe(true);

    const expected = new Uint8Array(Buffer.from(CYLINDER_KERNEL_WASM_B64, 'base64'));
    const origAtob = Object.getOwnPropertyDescriptor(globalThis, 'atob');
    try {
      Object.defineProperty(globalThis, 'atob', {
        configurable: true,
        writable: true,
        value: undefined,
      });
      const decoded = decodeBase64NoAtob(CYLINDER_KERNEL_WASM_B64);
      expect(Buffer.compare(Buffer.from(decoded), Buffer.from(expected))).toBe(0);
    } finally {
      if (origAtob) Object.defineProperty(globalThis, 'atob', origAtob);
    }
  });

  it('matches pure-TS scalar functions bit-for-bit across presets, O’Neill cylinders, -0, and NaN/Infinity', () => {
    const specs: ReadonlyArray<readonly [string, CylinderPhysicsSpec | null | undefined]> = [
      ['open-small', ringSpecFromName('cyl-small', presets.small).spec],
      ['open-great', ringSpecFromName('cyl-great', presets.great).spec],
      ['islandThree', ringSpecFromName('cyl-o1', cylinderPresets.islandThree).spec],
      ['islandThreeBanded', ringSpecFromName('cyl-o1b', cylinderPresets.islandThreeBanded).spec],
      ['rama', ringSpecFromName('cyl-rama', cylinderPresets.rama).spec],
      ['explicit-spin', { ends: 'caps', radiusM: 3260, gravityG: 1, spinMps: 185 }],
      ['zero-g', { ends: 'caps', radiusM: 3260, gravityG: 0 }],
      ['bad-radius', { ends: 'caps', radiusM: Number.NaN, gravityG: 1 }],
      ['null-spec', null],
    ];

    const alts = [
      -25,
      -0,
      0,
      200,
      1000,
      2500,
      3260,
      7822.78,
      12_000,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    const vsList = [-250, -25, -0, 0, 25, 250, Number.NaN, Number.POSITIVE_INFINITY];
    const vhList = [-15, -0, 0, 15, Number.NaN, Number.NEGATIVE_INFINITY];
    const scales = [-1, -0, 0, 0.35, 1, 2, Number.NaN, Number.POSITIVE_INFINITY];

    for (const [label, spec] of specs) {
      setForceCylinderPhysicsTsFallback(false);
      const rimW = cylinderRimSpeedMps(spec);
      const omgW = cylinderAngularVelocityRadS(spec);
      setForceCylinderPhysicsTsFallback(true);
      const rimT = cylinderRimSpeedMps(spec);
      const omgT = cylinderAngularVelocityRadS(spec);
      assertBitIdenticalNumber(rimW, rimT, `${label} rim`);
      assertBitIdenticalNumber(omgW, omgT, `${label} omega`);

      for (const h of alts) {
        for (const vs of vsList) {
          setForceCylinderPhysicsTsFallback(false);
          const gW = effectiveGravityAt(spec, h, vs);
          setForceCylinderPhysicsTsFallback(true);
          const gT = effectiveGravityAt(spec, h, vs);
          assertBitIdenticalNumber(gW, gT, `${label} g(${h},${vs})`);
        }

        for (const sc of scales) {
          setForceCylinderPhysicsTsFallback(false);
          const mW = axialMicrogravityState(spec, h, { comfortScale: sc });
          setForceCylinderPhysicsTsFallback(true);
          const mT = axialMicrogravityState(spec, h, { comfortScale: sc });
          expect(mW, `${label} micro(${h},${sc})`).toEqual(mT);
        }
      }

      for (const vs of vsList) {
        for (const vh of vhList) {
          for (const sc of scales) {
            setForceCylinderPhysicsTsFallback(false);
            const cW = coriolisAcceleration(spec, { vs, vu: 12, vh }, { comfortScale: sc });
            setForceCylinderPhysicsTsFallback(true);
            const cT = coriolisAcceleration(spec, { vs, vu: 12, vh }, { comfortScale: sc });
            assertBitIdenticalNumber(cW.as, cT.as, `${label} cor.as(${vs},${vh},${sc})`);
            assertBitIdenticalNumber(cW.au, cT.au, `${label} cor.au`);
            assertBitIdenticalNumber(cW.ah, cT.ah, `${label} cor.ah(${vs},${vh},${sc})`);
          }
        }
      }
    }
  });

  it('evaluates batched gravity, Coriolis, and microgravity (> 512 elements) matching scalar TS bit-for-bit', () => {
    const island = ringSpecFromName('cyl-batch', cylinderPresets.islandThree).spec;
    const N = 1280; // Spans 3 batches (512 + 512 + 256)
    const alts = new Float64Array(N);
    const vsArr = new Float64Array(N);
    const vhArr = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      alts[i] = ((i * 73) % Math.ceil(island.radiusM * 1.1)) - 20;
      vsArr[i] = ((i % 100) - 50) * 3.5;
      vhArr[i] = ((i % 40) - 20) * 0.9;
    }

    const gOut = new Float64Array(N);
    const asOut = new Float64Array(N);
    const ahOut = new Float64Array(N);
    const effGOut = new Float64Array(N);
    const zeroGOut = new Float64Array(N);
    const spinOut = new Float64Array(N);

    const g0 = island.gravityG * 9.80665;
    expect(evalEffectiveGravityBatchWasm(true, island.radiusM, g0, 0, alts, vsArr, gOut)).toBe(
      true,
    );
    expect(
      evalCoriolisBatchWasm(true, island.radiusM, g0, 0, 0.35, vsArr, vhArr, asOut, ahOut),
    ).toBe(true);
    expect(
      evalMicrogravityBatchWasm(true, island.radiusM, g0, 0, alts, effGOut, zeroGOut, spinOut),
    ).toBe(true);

    setForceCylinderPhysicsTsFallback(true);
    for (let i = 0; i < N; i++) {
      const h = alts[i] as number;
      const vs = vsArr[i] as number;
      const vh = vhArr[i] as number;
      assertBitIdenticalNumber(
        gOut[i] as number,
        effectiveGravityAt(island, h, vs),
        `batch g[${i}]`,
      );
      const cT = coriolisAcceleration(island, { vs, vu: 0, vh });
      assertBitIdenticalNumber(asOut[i] as number, cT.as, `batch as[${i}]`);
      assertBitIdenticalNumber(ahOut[i] as number, cT.ah, `batch ah[${i}]`);
      const mT = axialMicrogravityState(island, h);
      assertBitIdenticalNumber(effGOut[i] as number, mT.effectiveGravityMps2, `batch effG[${i}]`);
      assertBitIdenticalNumber(zeroGOut[i] as number, mT.zeroGFactor, `batch zeroG[${i}]`);
      assertBitIdenticalNumber(spinOut[i] as number, mT.localSpinSpeedMps, `batch spin[${i}]`);
    }
  });

  it('meets Rule-9 10x CI budget for 1,280-body batch and hot-tick scalar evaluation', async () => {
    const island = ringSpecFromName('cyl-perf', cylinderPresets.islandThree).spec;
    const N = 1280;
    const alts = new Float64Array(N);
    const vsArr = new Float64Array(N);
    const gOutW = new Float64Array(N);
    const gOutT = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      alts[i] = (i * 19) % Math.floor(island.radiusM);
      vsArr[i] = (i % 60) - 30;
    }
    const g0 = island.gravityG * 9.80665;

    // Real budget for 1,280-body cylinder gravity batch: <= 0.5 ms (Rule-9 10x CI cap = 5.0 ms).
    setForceCylinderPhysicsTsFallback(false);
    const wasmM = await measureBudget(
      () => {
        evalEffectiveGravityBatchWasm(true, island.radiusM, g0, 0, alts, vsArr, gOutW);
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );

    setForceCylinderPhysicsTsFallback(true);
    const tsM = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          gOutT[i] = effectiveGravityAt(island, alts[i] as number, vsArr[i] as number);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 0 },
    );
    expect(gOutW).toEqual(gOutT);

    const speedup = tsM.normalisedMs / Math.max(0.0001, wasmM.normalisedMs);
    console.info(
      `[sim/cylinder-physics] batch(1280): WASM=${wasmM.normalisedMs.toFixed(4)}ms vs TS=${tsM.normalisedMs.toFixed(4)}ms (${speedup.toFixed(2)}x, factor=${wasmM.runnerFactor.toFixed(2)}) [budget <= 0.5 ms, 10x CI cap = 5.0 ms]`,
    );
    expect(wasmM.normalisedMs).toBeLessThan(5.0);
  });
});
