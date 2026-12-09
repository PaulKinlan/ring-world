import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deltaPosS, emptyInputState, INPUT_BUTTONS, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlyState, TickInput, View } from '../../core/types.ts';
import {
  type FlyDampedVelocity,
  type FlyTrajectoryBatchInput,
  type FlyTrajectoryBatchOutput,
  flySpeed,
  flySpeedTs,
  flyStep,
  flyStepSmooth,
  flyStepSmoothTrajectoryBatch,
  flyStepSmoothTrajectoryBatchTs,
  flyStepSmoothTs,
  flyStepTrajectoryBatch,
  flyStepTrajectoryBatchTs,
  flyStepTs,
} from '../fly.ts';
import { FLY_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeFlyKernelBase64,
  FLY_WASM_MAX_BATCH,
  getFlyWasmRuntime,
  isFlyWasmActive,
  setForceFlyTsFallback,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const ALL_CIRCUMFERENCES_M = [
  ...Object.entries(presets).map(
    ([name, ov]) => ringSpecFromSeed(1n, name, ov).spec.circumferenceM,
  ),
  ...Object.entries(cylinderPresets).map(
    ([name, ov]) => ringSpecFromSeed(1n, name, ov).spec.circumferenceM,
  ),
  1000, // non-64-multiple circumference
  100.5, // fractional tilesAround edge case
];

function makeView(pos: RingPos, yaw: number, pitch: number): View {
  return {
    pos: { ...pos },
    prev: { ...pos },
    yaw,
    pitch,
    fovRad: 1.2,
    mode: 'fly',
  };
}

function makeInput(moveX: number, moveY: number, buttons: number): TickInput {
  const cur = {
    ...emptyInputState(),
    seq: 1,
    moveX,
    moveY,
    buttons,
  };
  return { cur, prev: cur, primed: true };
}

function makeBatchBuffers(ticks: number): {
  inputs: FlyTrajectoryBatchInput;
  outWasm: FlyTrajectoryBatchOutput & { speedMps: Float64Array };
  outTs: FlyTrajectoryBatchOutput & { speedMps: Float64Array };
} {
  const yaw = new Float64Array(ticks);
  const pitch = new Float64Array(ticks);
  const moveX = new Float64Array(ticks);
  const moveY = new Float64Array(ticks);
  const buttons = new Int32Array(ticks);
  const btnCycle = [
    0,
    INPUT_BUTTONS.run,
    INPUT_BUTTONS.jump,
    INPUT_BUTTONS.crouch,
    INPUT_BUTTONS.run | INPUT_BUTTONS.jump,
    INPUT_BUTTONS.run | INPUT_BUTTONS.crouch,
    INPUT_BUTTONS.jump | INPUT_BUTTONS.crouch,
  ];
  for (let i = 0; i < ticks; i++) {
    yaw[i] = Math.sin(i * 0.13) * 4.2;
    pitch[i] = Math.cos(i * 0.09) * 1.35;
    // Periodically release all inputs so smooth damping exercises decay + stopEps snap.
    const idleWindow = i % 96 >= 72;
    moveX[i] = idleWindow ? 0 : Math.cos(i * 0.21);
    moveY[i] = idleWindow ? 0 : Math.sin(i * 0.17);
    buttons[i] = idleWindow ? 0 : (btnCycle[i % btnCycle.length] as number);
  }
  return {
    inputs: { yaw, pitch, moveX, moveY, buttons },
    outWasm: {
      ts0: new Float64Array(ticks),
      s: new Float64Array(ticks),
      u: new Float64Array(ticks),
      h: new Float64Array(ticks),
      speedMps: new Float64Array(ticks),
    },
    outTs: {
      ts0: new Float64Array(ticks),
      s: new Float64Array(ticks),
      u: new Float64Array(ticks),
      h: new Float64Array(ticks),
      speedMps: new Float64Array(ticks),
    },
  };
}

function assertPosClose(actual: RingPos, expected: RingPos, circumferenceM: number, tol = 1e-11) {
  expect(Number.isNaN(actual.ts0)).toBe(Number.isNaN(expected.ts0));
  expect(Number.isNaN(actual.s)).toBe(Number.isNaN(expected.s));
  expect(Number.isNaN(actual.u)).toBe(Number.isNaN(expected.u));
  expect(Number.isNaN(actual.h)).toBe(Number.isNaN(expected.h));
  if (Number.isFinite(expected.ts0) && Number.isFinite(expected.s)) {
    const scaleS = Math.max(1, Math.abs(expected.s), Math.abs(actual.s));
    const ds = Math.abs(deltaPosS(actual, expected, circumferenceM));
    expect(ds).toBeLessThanOrEqual(tol * scaleS);
  }
  if (Number.isFinite(expected.u)) {
    const scaleU = Math.max(1, Math.abs(expected.u));
    expect(Math.abs(actual.u - expected.u)).toBeLessThanOrEqual(tol * scaleU);
  }
  if (Number.isFinite(expected.h)) {
    const scaleH = Math.max(1, Math.abs(expected.h));
    expect(Math.abs(actual.h - expected.h)).toBeLessThanOrEqual(tol * scaleH);
  }
}

function ulpDistance(a: number, b: number): number {
  if (Object.is(a, b)) return 0;
  if (Number.isNaN(a) && Number.isNaN(b)) return 0;
  const buf = new ArrayBuffer(16);
  const f64 = new Float64Array(buf);
  const i64 = new BigInt64Array(buf);
  f64[0] = a;
  f64[1] = b;
  const ia = i64[0] as bigint;
  const ib = i64[1] as bigint;
  const oa = ia < 0n ? (1n << 63n) - 1n - ia : ia + (1n << 63n);
  const ob = ib < 0n ? (1n << 63n) - 1n - ib : ib + (1n << 63n);
  return Number(oa >= ob ? oa - ob : ob - oa);
}

afterEach(() => {
  setForceFlyTsFallback(false);
});

describe('sim/fly WASM kernel binary & runtime', () => {
  it('satisfies <= 4,096 B, 0 imports, static 1-page memory, and matches committed .wasm', () => {
    const committed = new Uint8Array(readFileSync(join(wasmDir, 'fly-kernel.wasm')));
    const decoded = decodeFlyKernelBase64(FLY_KERNEL_WASM_B64);
    expect(decoded.byteLength).toBe(committed.byteLength);
    expect(decoded.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(committed, decoded)).toBe(0);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isFlyWasmActive()).toBe(true);
    const rt = getFlyWasmRuntime();
    expect(rt).not.toBeNull();
    expect(rt?.exports.mem.buffer.byteLength).toBe(65_536);

    // Hardcoded bitmask constants in fly-kernel.wat must match @arcward/core INPUT_BUTTONS.
    expect(INPUT_BUTTONS.run).toBe(1);
    expect(INPUT_BUTTONS.jump).toBe(2);
    expect(INPUT_BUTTONS.crouch).toBe(16);
  });

  it('decodes base64 cleanly without globalThis.atob', () => {
    const origAtob = globalThis.atob;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const decoded = decodeFlyKernelBase64(FLY_KERNEL_WASM_B64);
      const committed = new Uint8Array(readFileSync(join(wasmDir, 'fly-kernel.wasm')));
      expect(Buffer.compare(decoded, committed)).toBe(0);
    } finally {
      globalThis.atob = origAtob;
    }
  });

  it('falls back transparently via setForceFlyTsFallback and when WebAssembly is undefined', async () => {
    setForceFlyTsFallback(true);
    expect(isFlyWasmActive()).toBe(false);
    expect(flySpeed({ speedLog10: 3 })).toBe(1000);

    const v = makeView({ ts0: 10, s: 5, u: 0, h: 10 }, 0.3, -0.2);
    const vRef = makeView({ ts0: 10, s: 5, u: 0, h: 10 }, 0.3, -0.2);
    const fly: FlyState = { speedLog10: 2.5 };
    const inp = makeInput(0.5, 1, INPUT_BUTTONS.run | INPUT_BUTTONS.jump);
    flyStep(v, fly, inp, 640_000, 1 / 60);
    flyStepTs(vRef, fly, inp, 640_000, 1 / 60);
    expect(v.pos).toEqual(vRef.pos);
    setForceFlyTsFallback(false);

    // Cold module load with WebAssembly undefined must fall back cleanly to pure TS.
    const origWasm = globalThis.WebAssembly;
    try {
      vi.resetModules();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      const coldRuntime = await import('./runtime.ts');
      const coldFly = await import('../fly.ts');
      expect(coldRuntime.isFlyWasmActive()).toBe(false);
      expect(coldFly.flySpeed({ speedLog10: 4 })).toBe(10_000);
      const coldPos: RingPos = { ts0: 0, s: 63.5, u: 1, h: 2 };
      const coldVel: FlyDampedVelocity = { velS: 10, velU: -3, velH: 2 };
      const coldView = makeView(coldPos, 0.5, 0.25);
      const spd = coldFly.flyStepSmooth(
        coldView,
        { speedLog10: 2 },
        makeInput(0.4, 0.8, INPUT_BUTTONS.jump),
        640_000,
        1 / 60,
        coldVel,
        8.5,
      );
      expect(Number.isFinite(spd)).toBe(true);
      expect(spd).toBeGreaterThan(0);
    } finally {
      (globalThis as { WebAssembly?: unknown }).WebAssembly = origWasm;
      vi.resetModules();
    }
  });
});

describe('sim/fly WASM vs pure-TS parity', () => {
  it('matches flySpeedTs exactly on integers & guards, and within <= 16 ULP on fractionals', () => {
    expect(isFlyWasmActive()).toBe(true);
    const exactCases = [
      -100,
      -1,
      -0,
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      1e9,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];
    for (const speedLog10 of exactCases) {
      expect(flySpeed({ speedLog10 })).toBe(flySpeedTs({ speedLog10 }));
    }
    const fracCases = [Math.log10(25), Math.log10(50), Math.log10(250)];
    for (let x = 0; x <= 6; x += 0.0625) fracCases.push(x);
    for (const speedLog10 of fracCases) {
      const w = flySpeed({ speedLog10 });
      const t = flySpeedTs({ speedLog10 });
      expect(ulpDistance(w, t)).toBeLessThanOrEqual(16);
    }
  });

  it('matches flyStepTs and flyStepSmoothTs across all ring/cylinder presets and wrap seams', () => {
    expect(isFlyWasmActive()).toBe(true);
    const dtS = 1 / 60;
    const speeds = [0, 1.5, 3, 4.75, 6];
    const dirs = [
      { moveX: 0, moveY: 1, buttons: 0 },
      { moveX: 0, moveY: -1, buttons: INPUT_BUTTONS.run },
      { moveX: 1, moveY: 1, buttons: INPUT_BUTTONS.jump },
      { moveX: -0.6, moveY: 0.8, buttons: INPUT_BUTTONS.crouch | INPUT_BUTTONS.run },
      { moveX: 0.25, moveY: -0.5, buttons: INPUT_BUTTONS.jump | INPUT_BUTTONS.crouch },
      { moveX: 0, moveY: 0, buttons: 0 },
    ];

    for (const C of ALL_CIRCUMFERENCES_M) {
      const lastTile = Math.max(0, Math.floor(C / 64) - 1);
      const startPositions: RingPos[] = [
        { ts0: 0, s: 0.25, u: -12.5, h: 4 },
        { ts0: lastTile, s: 63.75, u: 8.25, h: 120 },
      ];
      for (const basePos of startPositions) {
        for (const speedLog10 of speeds) {
          const fly: FlyState = { speedLog10 };
          const vStepW = makeView(basePos, 0.73, -0.41);
          const vStepT = makeView(basePos, 0.73, -0.41);
          const vSmW = makeView(basePos, -1.92, 0.55);
          const vSmT = makeView(basePos, -1.92, 0.55);
          const velW: FlyDampedVelocity = { velS: 0, velU: 0, velH: 0 };
          const velT: FlyDampedVelocity = { velS: 0, velU: 0, velH: 0 };

          for (const d of dirs) {
            const inp = makeInput(d.moveX, d.moveY, d.buttons);
            flyStep(vStepW, fly, inp, C, dtS);
            flyStepTs(vStepT, fly, inp, C, dtS);
            assertPosClose(vStepW.pos, vStepT.pos, C, 1e-10);

            const spW = flyStepSmooth(vSmW, fly, inp, C, dtS, velW, 8.5);
            const spT = flyStepSmoothTs(vSmT, fly, inp, C, dtS, velT, 8.5);
            expect(Math.abs(spW - spT)).toBeLessThanOrEqual(1e-10 * Math.max(1, spT));
            assertPosClose(vSmW.pos, vSmT.pos, C, 1e-10);
            expect(Math.abs(velW.velS - velT.velS)).toBeLessThanOrEqual(
              1e-10 * Math.max(1, Math.abs(velT.velS)),
            );
            expect(Math.abs(velW.velU - velT.velU)).toBeLessThanOrEqual(
              1e-10 * Math.max(1, Math.abs(velT.velU)),
            );
            expect(Math.abs(velW.velH - velT.velH)).toBeLessThanOrEqual(
              1e-10 * Math.max(1, Math.abs(velT.velH)),
            );
          }
        }
      }
    }
  });

  it('matches pure TS on -0, NaN/Infinity, extreme overflow, stopEps snap, and angle/C fallbacks', () => {
    expect(isFlyWasmActive()).toBe(true);
    const C = 640_000;
    const cases: Array<{
      pos: RingPos;
      vel: FlyDampedVelocity;
      yaw: number;
      pitch: number;
      fly: FlyState;
      moveX: number;
      moveY: number;
      buttons: number;
      C: number;
      dtS: number;
      damp: number;
    }> = [
      // -0 inputs & positions
      {
        pos: { ts0: -0, s: -0, u: -0, h: -0 },
        vel: { velS: -0, velU: -0, velH: -0 },
        yaw: -0,
        pitch: -0,
        fly: { speedLog10: -0 },
        moveX: -0,
        moveY: -0,
        buttons: 0,
        C,
        dtS: 1 / 60,
        damp: 8.5,
      },
      // Non-finite axes, yaw, pitch, dtS, C, vel, pos.ts0
      {
        pos: { ts0: 5, s: 10, u: 2, h: 3 },
        vel: { velS: Number.NaN, velU: Number.POSITIVE_INFINITY, velH: Number.NEGATIVE_INFINITY },
        yaw: 0.4,
        pitch: -0.3,
        fly: { speedLog10: Number.NaN },
        moveX: Number.NaN,
        moveY: Number.POSITIVE_INFINITY,
        buttons: 0,
        C,
        dtS: 1 / 60,
        damp: Number.NaN,
      },
      {
        pos: { ts0: Number.NaN, s: 10, u: 2, h: 3 },
        vel: { velS: 5, velU: 2, velH: -1 },
        yaw: 0.2,
        pitch: 0.1,
        fly: { speedLog10: 1 },
        moveX: 0,
        moveY: 1,
        buttons: 0,
        C,
        dtS: 1 / 60,
        damp: -5,
      },
      {
        pos: { ts0: 10, s: 5, u: 0, h: 10 },
        vel: { velS: Number.NaN, velU: 1, velH: 2 },
        yaw: Number.NaN,
        pitch: 0,
        fly: { speedLog10: 2 },
        moveX: 1,
        moveY: 1,
        buttons: 0,
        C,
        dtS: 1 / 60,
        damp: 8.5,
      },
      {
        pos: { ts0: 10, s: 5, u: 0, h: 10 },
        vel: { velS: Number.NaN, velU: 1, velH: 2 },
        yaw: 0,
        pitch: 0,
        fly: { speedLog10: 2 },
        moveX: 1,
        moveY: 1,
        buttons: 0,
        C,
        dtS: -0.01,
        damp: 8.5,
      },
      // Extreme axes (> 1e100 rescaling)
      {
        pos: { ts0: 10, s: 5, u: 0, h: 10 },
        vel: { velS: 0, velU: 0, velH: 0 },
        yaw: 0.5,
        pitch: 0.25,
        fly: { speedLog10: 3 },
        moveX: 1e308,
        moveY: -1e308,
        buttons: INPUT_BUTTONS.run,
        C,
        dtS: 1 / 60,
        damp: 8.5,
      },
      // pos sum overflow & dtS overflow (incl. exp(-Infinity) === 0 and small moveY * huge dtS)
      {
        pos: { ts0: 10, s: 5, u: 0, h: 1e308 },
        vel: { velS: 0, velU: 0, velH: 10 },
        yaw: 0,
        pitch: 0,
        fly: { speedLog10: 6 },
        moveX: 0,
        moveY: 0,
        buttons: INPUT_BUTTONS.jump,
        C,
        dtS: 1e304,
        damp: 8.5,
      },
      {
        pos: { ts0: 10, s: 5, u: 0, h: 0 },
        vel: { velS: 1, velU: 0, velH: 0 },
        yaw: 0,
        pitch: 0,
        fly: { speedLog10: 6 },
        moveX: 0,
        moveY: 0.001,
        buttons: 0,
        C,
        dtS: 1e303,
        damp: 8.5,
      },
      {
        pos: { ts0: 10, s: 5, u: 0, h: 0 },
        vel: { velS: 10, velU: -5, velH: 2 },
        yaw: 0.3,
        pitch: -0.2,
        fly: { speedLog10: 2 },
        moveX: 0,
        moveY: 0,
        buttons: 0,
        C,
        dtS: 1e308,
        damp: 8.5,
      },
      // Huge finite trig angles (> 1e9 Cody-Waite guard -> TS fallback)
      {
        pos: { ts0: 10, s: 5, u: 0, h: 10 },
        vel: { velS: 1, velU: 2, velH: 3 },
        yaw: 1e12,
        pitch: -2e9,
        fly: { speedLog10: 2 },
        moveX: 0.5,
        moveY: 0.75,
        buttons: INPUT_BUTTONS.run,
        C,
        dtS: 1 / 60,
        damp: 8.5,
      },
      // Tiny subnormal circumference (falls back cleanly to TS)
      {
        pos: { ts0: 0, s: 0, u: 0, h: 0 },
        vel: { velS: 0, velU: 0, velH: 0 },
        yaw: 0.1,
        pitch: 0.2,
        fly: { speedLog10: 1 },
        moveX: 0.5,
        moveY: 0.5,
        buttons: 0,
        C: 1e-310,
        dtS: 1 / 60,
        damp: 8.5,
      },
      // Negative / fractional initial ts0
      {
        pos: { ts0: -3.25, s: -70.5, u: 1, h: -2 },
        vel: { velS: 0.0005, velU: 0, velH: 0 },
        yaw: 1.1,
        pitch: -0.4,
        fly: { speedLog10: 1 },
        moveX: 0,
        moveY: 0,
        buttons: 0,
        C: 1000,
        dtS: 1 / 60,
        damp: 8.5,
      },
    ];

    for (const c of cases) {
      const inp = makeInput(c.moveX, c.moveY, c.buttons);
      const vw = makeView(c.pos, c.yaw, c.pitch);
      const vt = makeView(c.pos, c.yaw, c.pitch);
      flyStep(vw, c.fly, inp, c.C, c.dtS);
      flyStepTs(vt, c.fly, inp, c.C, c.dtS);
      assertPosClose(vw.pos, vt.pos, c.C, 1e-11);

      const smW = makeView(c.pos, c.yaw, c.pitch);
      const smT = makeView(c.pos, c.yaw, c.pitch);
      const velW = { ...c.vel };
      const velT = { ...c.vel };
      const spW = flyStepSmooth(smW, c.fly, inp, c.C, c.dtS, velW, c.damp);
      const spT = flyStepSmoothTs(smT, c.fly, inp, c.C, c.dtS, velT, c.damp);
      expect(Number.isNaN(spW)).toBe(Number.isNaN(spT));
      if (Number.isFinite(spT)) {
        expect(Math.abs(spW - spT)).toBeLessThanOrEqual(1e-11 * Math.max(1, spT));
      }
      assertPosClose(smW.pos, smT.pos, c.C, 1e-11);
      for (const k of ['velS', 'velU', 'velH'] as const) {
        expect(Number.isNaN(velW[k])).toBe(Number.isNaN(velT[k]));
        if (Number.isFinite(velT[k])) {
          expect(Math.abs(velW[k] - velT[k])).toBeLessThanOrEqual(
            1e-11 * Math.max(1, Math.abs(velT[k])),
          );
        }
      }
    }
  });

  it('matches batch trajectory steppers across multi-chunk 640-tick runs and mixed angle fallback', () => {
    expect(isFlyWasmActive()).toBe(true);
    const ticks = 640; // spans > 512 FLY_WASM_MAX_BATCH chunk boundary
    const C = 6400; // tight circumference so wrap seams trigger frequently
    const dtS = 1 / 60;
    const fly: FlyState = { speedLog10: 3.25 };
    const { inputs, outWasm, outTs } = makeBatchBuffers(ticks);
    // Inject a huge finite angle inside chunk 2 to exercise per-chunk TS fallback + state carryover.
    inputs.yaw[550] = 1e12;

    const posW: RingPos = { ts0: 99, s: 60, u: -5, h: 12 };
    const posT: RingPos = { ...posW };
    const countW = flyStepTrajectoryBatch(posW, fly, ticks, inputs, C, dtS, outWasm);
    const countT = flyStepTrajectoryBatchTs(posT, fly, ticks, inputs, C, dtS, outTs);
    expect(countW).toBe(ticks);
    expect(countT).toBe(ticks);
    assertPosClose(posW, posT, C, 1e-9);
    for (let i = 0; i < ticks; i++) {
      assertPosClose(
        {
          ts0: outWasm.ts0[i] as number,
          s: outWasm.s[i] as number,
          u: outWasm.u[i] as number,
          h: outWasm.h[i] as number,
        },
        {
          ts0: outTs.ts0[i] as number,
          s: outTs.s[i] as number,
          u: outTs.u[i] as number,
          h: outTs.h[i] as number,
        },
        C,
        1e-9,
      );
    }

    const smPosW: RingPos = { ts0: 0, s: 1.5, u: 4, h: 8 };
    const smPosT: RingPos = { ...smPosW };
    const velW: FlyDampedVelocity = { velS: 0, velU: 0, velH: 0 };
    const velT: FlyDampedVelocity = { velS: 0, velU: 0, velH: 0 };
    const smCountW = flyStepSmoothTrajectoryBatch(
      smPosW,
      velW,
      fly,
      ticks,
      inputs,
      C,
      dtS,
      8.5,
      outWasm,
    );
    const smCountT = flyStepSmoothTrajectoryBatchTs(
      smPosT,
      velT,
      fly,
      ticks,
      inputs,
      C,
      dtS,
      8.5,
      outTs,
    );
    expect(smCountW).toBe(ticks);
    expect(smCountT).toBe(ticks);
    assertPosClose(smPosW, smPosT, C, 1e-8);
    expect(Math.abs(velW.velS - velT.velS)).toBeLessThanOrEqual(
      1e-8 * Math.max(1, Math.abs(velT.velS)),
    );
    expect(Math.abs(velW.velU - velT.velU)).toBeLessThanOrEqual(
      1e-8 * Math.max(1, Math.abs(velT.velU)),
    );
    expect(Math.abs(velW.velH - velT.velH)).toBeLessThanOrEqual(
      1e-8 * Math.max(1, Math.abs(velT.velH)),
    );
    for (let i = 0; i < ticks; i++) {
      expect(
        Math.abs((outWasm.speedMps[i] as number) - (outTs.speedMps[i] as number)),
      ).toBeLessThan(1e-8 * Math.max(1, outTs.speedMps[i] as number));
    }

    // Static linear memory must remain strictly 1 page (0 memory.grow).
    expect(getFlyWasmRuntime()?.exports.mem.buffer.byteLength).toBe(65_536);

    // Zero/negative ticks guard.
    expect(flyStepTrajectoryBatch(posW, fly, 0, inputs, C, dtS, outWasm)).toBe(0);
    expect(flyStepSmoothTrajectoryBatch(smPosW, velW, fly, -5, inputs, C, dtS, 8.5, outWasm)).toBe(
      0,
    );
  });
});

describe('sim/fly WASM performance budgets', () => {
  it('meets Rule-9 10x wall-clock budgets for 512-tick fly trajectory batches', async () => {
    expect(isFlyWasmActive()).toBe(true);
    const ticks = FLY_WASM_MAX_BATCH;
    const iters = 200;
    const C = 640_000;
    const dtS = 1 / 60;
    const fly: FlyState = { speedLog10: 3.5 };
    const { inputs, outWasm, outTs } = makeBatchBuffers(ticks);
    const pos: RingPos = { ts0: 0, s: 10, u: 0, h: 10 };
    const vel: FlyDampedVelocity = { velS: 0, velU: 0, velH: 0 };

    const stepWasm = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          pos.ts0 = 0;
          pos.s = 10;
          pos.u = 0;
          pos.h = 10;
          flyStepTrajectoryBatch(pos, fly, ticks, inputs, C, dtS, outWasm);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );
    const stepTs = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          pos.ts0 = 0;
          pos.s = 10;
          pos.u = 0;
          pos.h = 10;
          flyStepTrajectoryBatchTs(pos, fly, ticks, inputs, C, dtS, outTs);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );

    const smoothWasm = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          pos.ts0 = 0;
          pos.s = 10;
          pos.u = 0;
          pos.h = 10;
          vel.velS = 0;
          vel.velU = 0;
          vel.velH = 0;
          flyStepSmoothTrajectoryBatch(pos, vel, fly, ticks, inputs, C, dtS, 8.5, outWasm);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );
    const smoothTs = await measureBudget(
      () => {
        for (let k = 0; k < iters; k++) {
          pos.ts0 = 0;
          pos.s = 10;
          pos.u = 0;
          pos.h = 10;
          vel.velS = 0;
          vel.velU = 0;
          vel.velH = 0;
          flyStepSmoothTrajectoryBatchTs(pos, vel, fly, ticks, inputs, C, dtS, 8.5, outTs);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 0 },
    );

    const stepSpeedup = stepTs.ms / Math.max(1e-6, stepWasm.ms);
    const smoothSpeedup = smoothTs.ms / Math.max(1e-6, smoothWasm.ms);
    console.info(
      `[sim/fly wasm bench] ${iters}x${ticks} ticks | flyStepTrajectoryBatch: wasm=${stepWasm.ms.toFixed(2)}ms (norm=${stepWasm.normalisedMs.toFixed(2)}ms) vs ts=${stepTs.ms.toFixed(2)}ms (${stepSpeedup.toFixed(2)}x) | flyStepSmoothTrajectoryBatch: wasm=${smoothWasm.ms.toFixed(2)}ms (norm=${smoothWasm.normalisedMs.toFixed(2)}ms) vs ts=${smoothTs.ms.toFixed(2)}ms (${smoothSpeedup.toFixed(2)}x) [runnerFactor=${stepWasm.runnerFactor.toFixed(2)}]`,
    );

    // Real budget: 200 x 512 = 102,400 flyStep ticks <= 15 ms; Rule-9 10x CI cap = 150 ms.
    expect(stepWasm.normalisedMs).toBeLessThan(150);
    // Real budget: 200 x 512 = 102,400 flyStepSmooth ticks <= 20 ms; Rule-9 10x CI cap = 200 ms.
    expect(smoothWasm.normalisedMs).toBeLessThan(200);
  });
});
