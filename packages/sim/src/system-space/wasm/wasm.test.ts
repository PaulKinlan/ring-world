import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deltaPosS, emptyInputState, fromAbsS, type RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { system as clockSystem } from '../../clock/system.ts';
import { stepWorld } from '../../core/sim.ts';
import { createWorld, setRing } from '../../core/world.ts';
import {
  createRingStarFrame,
  ringPosToStarPosVelInto,
  starPosToRingPosInto,
  updateRingStarFrame,
} from '../orbit.ts';
import { nearestRimPortInto, rimPortsForRing } from '../ports.ts';
import {
  beginReturnEntry,
  beginRimLaunch,
  getSystemSpaceState,
  setOrbitalControls,
} from '../state.ts';
import { system as systemSpaceSystem } from '../system.ts';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_LAUNCH_DURATION_S,
  SYSTEM_SPACE_RETURN_DURATION_S,
} from '../types.ts';
import {
  disposeSystemSpaceWasmInstance,
  ensureRingStarFrameInWasm,
  getSystemSpaceWasmKernel,
  getSystemSpaceWasmMemoryBytes,
  isSystemSpaceWasmActive,
  resetSystemSpaceWasmCacheForTest,
  SYSTEM_SPACE_WASM_IDLE_MS,
  setSystemSpaceWasmDisabledForTest,
} from './index.ts';

function stepTicks(world: ReturnType<typeof createWorld>, ticks: number, dtS = 1 / 60): void {
  const systems = [clockSystem, systemSpaceSystem];
  const consumed = { x: 0, y: 0 };
  const input = emptyInputState();
  for (let i = 0; i < ticks; i++) {
    stepWorld(world, systems, input, consumed, dtS);
  }
}

describe('sim/system-space WAT/WASM kernel (#1556)', () => {
  afterEach(() => {
    setSystemSpaceWasmDisabledForTest(false);
  });

  it('compiles synchronously under <= 4,096 B with zero host imports and clean fallback toggle', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'space-kernel.wasm')));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isSystemSpaceWasmActive()).toBe(true);
    const kernel = getSystemSpaceWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.byteLength).toBe(wasmBytes.byteLength);

    setSystemSpaceWasmDisabledForTest(true);
    expect(isSystemSpaceWasmActive()).toBe(false);
    expect(getSystemSpaceWasmKernel()).toBeNull();
  });

  it('matches pure-TS frame, transforms & nearestPort across all 5 ring classes and seams', () => {
    const classes = ['bishop', 'small', 'tuned', 'orbital', 'great'] as const;
    const kernel = getSystemSpaceWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    const tsFrame = createRingStarFrame();
    const tsPos = { x: 0, y: 0, z: 0 };
    const tsVel = { x: 0, y: 0, z: 0 };
    const tsRingOut: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    const nearestOut = {
      port: null as ReturnType<typeof rimPortsForRing>[number] | null,
      distM: 0,
    };
    const clocks = [0, 4_320, 86_400 * 17 + 123.5];

    for (const id of classes) {
      const { spec } = ringSpecFromName(`space-wasm-${id}`, { ringClass: id });
      const ports = rimPortsForRing(spec);

      for (const clockS of clocks) {
        updateRingStarFrame(spec, clockS, tsFrame);
        ensureRingStarFrameInWasm(kernel, spec, clockS, ports);
        const f = kernel.memF64;

        expect(Math.abs((f[64] as number) - tsFrame.center.x)).toBeLessThan(1e-2);
        expect(Math.abs((f[66] as number) - tsFrame.center.z)).toBeLessThan(1e-2);
        expect(Math.abs((f[70] as number) - tsFrame.axisDir.y)).toBeLessThan(1e-13);
        expect(Math.abs((f[71] as number) - tsFrame.axisDir.z)).toBeLessThan(1e-13);
        expect(Math.abs((f[74] as number) - tsFrame.ringPhaseRad)).toBeLessThan(1e-13);
        expect(Math.abs((f[76] as number) - tsFrame.starRadiusM)).toBeLessThan(1e-2);

        const samplePts = [
          fromAbsS(spec.circumferenceM - 250, spec.circumferenceM, -1_200, 150),
          fromAbsS(spec.circumferenceM * 0.37, spec.circumferenceM, 4_500, -12_000),
        ];
        for (const p of samplePts) {
          ringPosToStarPosVelInto(spec, tsFrame, p, tsPos, tsVel);
          f[320] = p.ts0;
          f[321] = p.s;
          f[322] = p.u;
          f[323] = p.h;
          kernel.ringToStarStandalone();

          expect(Math.abs((f[324] as number) - tsPos.x)).toBeLessThan(1e-2);
          expect(Math.abs((f[325] as number) - tsPos.y)).toBeLessThan(1e-2);
          expect(Math.abs((f[326] as number) - tsPos.z)).toBeLessThan(1e-2);
          expect(Math.abs((f[327] as number) - tsVel.x)).toBeLessThan(1e-6);
          expect(Math.abs((f[328] as number) - tsVel.y)).toBeLessThan(1e-6);
          expect(Math.abs((f[329] as number) - tsVel.z)).toBeLessThan(1e-6);

          starPosToRingPosInto(spec, tsFrame, tsPos, tsRingOut);
          f[320] = f[324] as number;
          f[321] = f[325] as number;
          f[322] = f[326] as number;
          kernel.starToRingStandalone();
          const wasmRing: RingPos = {
            ts0: f[324] as number,
            s: f[325] as number,
            u: f[326] as number,
            h: f[327] as number,
          };
          expect(Math.abs(deltaPosS(wasmRing, tsRingOut, spec.circumferenceM))).toBeLessThan(5e-2);
          expect(Math.abs(wasmRing.u - tsRingOut.u)).toBeLessThan(1e-2);
          expect(Math.abs(wasmRing.h - tsRingOut.h)).toBeLessThan(1e-2);

          nearestRimPortInto(spec, p, nearestOut);
          f[320] = p.ts0;
          f[321] = p.s;
          f[322] = p.u;
          f[323] = p.h;
          const idx = kernel.nearestPortStandalone();
          expect(idx).toBe(nearestOut.port?.index ?? -1);
          expect(Math.abs((f[324] as number) - nearestOut.distM)).toBeLessThan(1e-4);
        }
      }
    }
  });

  it('matches pure-TS full system lifecycle across launch, orbital controls, spin-match & return docking', () => {
    for (const id of ['bishop', 'great'] as const) {
      const { spec } = ringSpecFromName(`space-life-${id}`, { ringClass: id });
      const ports = rimPortsForRing(spec);
      const startPort = ports[0];
      if (!startPort) throw new Error('expected rim port');

      const runScenario = (disableWasm: boolean) => {
        setSystemSpaceWasmDisabledForTest(disableWasm);
        const w = createWorld([SYSTEM_SPACE_FLAG]);
        setRing(w, spec, startPort.pos, [0, 0]);
        stepTicks(w, 2);
        beginRimLaunch(w);
        stepTicks(w, Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S * 60) + 2);
        setOrbitalControls(w, { forward: 0.7, strafe: 0.5, up: -0.25, boost: true });
        stepTicks(w, 20);
        setOrbitalControls(w, { forward: 0, strafe: 0, up: 0, boost: false, brake: true });
        stepTicks(w, 15);
        setOrbitalControls(w, { brake: false, matchRingSpin: true });
        stepTicks(w, 30);
        const midSnap = getSystemSpaceState(w);
        const snapPos = midSnap
          ? {
              x: midSnap.shipStarPos.x,
              y: midSnap.shipStarPos.y,
              z: midSnap.shipStarPos.z,
              dist: midSnap.guidance.distanceM,
              relV: midSnap.guidance.relativeSpeedMps,
              trajCount: midSnap.trajectoryCount,
              trajLastX: midSnap.trajectoryPreview[15]?.x ?? 0,
            }
          : null;
        beginReturnEntry(w, startPort.id);
        stepTicks(w, Math.ceil(SYSTEM_SPACE_RETURN_DURATION_S * 60) + 2);
        return {
          mid: snapPos,
          endPhase: getSystemSpaceState(w)?.phase,
          endDist: getSystemSpaceState(w)?.guidance.distanceM ?? 0,
          endRelV: getSystemSpaceState(w)?.guidance.relativeSpeedMps ?? 0,
          viewTs0: w.view.pos.ts0,
        };
      };

      const wasmRes = runScenario(false);
      const tsRes = runScenario(true);
      expect(wasmRes.mid).not.toBeNull();
      expect(tsRes.mid).not.toBeNull();
      if (!wasmRes.mid || !tsRes.mid) return;

      const scaleTol = id === 'great' ? 1e-1 : 1e-3;
      expect(Math.abs(wasmRes.mid.x - tsRes.mid.x)).toBeLessThan(scaleTol);
      expect(Math.abs(wasmRes.mid.y - tsRes.mid.y)).toBeLessThan(scaleTol);
      expect(Math.abs(wasmRes.mid.z - tsRes.mid.z)).toBeLessThan(scaleTol);
      expect(Math.abs(wasmRes.mid.dist - tsRes.mid.dist)).toBeLessThan(scaleTol);
      expect(Math.abs(wasmRes.mid.relV - tsRes.mid.relV)).toBeLessThan(1e-4);
      expect(wasmRes.mid.trajCount).toBe(tsRes.mid.trajCount);
      expect(Math.abs(wasmRes.mid.trajLastX - tsRes.mid.trajLastX)).toBeLessThan(scaleTol);
      expect(wasmRes.endPhase).toBe(tsRes.endPhase);
      expect(Math.abs(wasmRes.endRelV - tsRes.endRelV)).toBeLessThan(1e-6);
      expect(wasmRes.endRelV).toBeLessThan(2.0);
      expect(wasmRes.viewTs0).toBe(tsRes.viewTs0);
    }
  });

  it('accelerates active Great-ring orbital tick within Rule-9 10x constant ceiling via measureBudget', async () => {
    const { spec } = ringSpecFromName('pale-span-wasm-bench', { ringClass: 'great' });
    const world = createWorld([SYSTEM_SPACE_FLAG]);
    setRing(world, spec, { ts0: 0, s: 10, u: 0, h: 10 }, [0, 0]);
    beginRimLaunch(world, { fastEngage: true });
    stepTicks(world, Math.ceil(SYSTEM_SPACE_LAUNCH_DURATION_S * 60) + 5);

    const n = 2_000;
    setSystemSpaceWasmDisabledForTest(false);
    const mWasm = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          systemSpaceSystem.tick(world, 1 / 60);
        }
      },
      { warmups: 2, rounds: 8 },
    );

    setSystemSpaceWasmDisabledForTest(true);
    const mTs = await measureBudget(
      () => {
        for (let i = 0; i < n; i++) {
          systemSpaceSystem.tick(world, 1 / 60);
        }
      },
      { warmups: 2, rounds: 8 },
    );
    setSystemSpaceWasmDisabledForTest(false);

    const usW = (mWasm.normalisedMs * 1000) / n;
    const usT = (mTs.normalisedMs * 1000) / n;
    console.info(
      `[sim/system-space-wasm] great orbital tick: WASM=${usW.toFixed(3)} us vs TS=${usT.toFixed(3)} us (${(usT / usW).toFixed(2)}x)`,
    );
    // Real WASM orbital tick budget: < 1.5 us/tick (full system budget 150 us); 10x CI cap 15.0 us (AGENTS.md Rule 9)
    expect(usW).toBeLessThan(15.0);
  });

  it('uses fixed-width v128 SIMD with zero Relaxed SIMD and releases 64 KiB via 1,000 ms .unref() idle disposal (#6808)', () => {
    const wasmDir = dirname(fileURLToPath(import.meta.url));
    const watCode = readFileSync(join(wasmDir, 'space-kernel.wat'), 'utf8')
      .split('\n')
      .map((line) => line.replace(/;;.*$/, ''))
      .join('\n');
    const simdOps = watCode.match(/\b(?:v128|f64x2|f32x4|i32x4)\.[a-z0-9_]+\b/g) ?? [];
    expect(simdOps.length).toBeGreaterThan(0);
    expect(watCode).not.toMatch(/\brelaxed\b/i);

    const wasmBytes = new Uint8Array(readFileSync(join(wasmDir, 'space-kernel.wasm')));
    expect(wasmBytes.includes(0xfd)).toBe(true);

    const indexSrc = readFileSync(join(wasmDir, 'index.ts'), 'utf8');
    expect(indexSrc).not.toContain('Date.now');
    expect(indexSrc).toContain('disposeSystemSpaceWasmInstance');

    const { spec } = ringSpecFromName('space-idle-disposal', { ringClass: 'orbital' });
    const ports = rimPortsForRing(spec);

    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetSystemSpaceWasmCacheForTest();
      const k1 = getSystemSpaceWasmKernel();
      expect(k1).not.toBeNull();
      if (!k1) return;
      ensureRingStarFrameInWasm(k1, spec, 42, ports);
      expect(modSpy).toHaveBeenCalledTimes(1);
      expect(getSystemSpaceWasmMemoryBytes()).toBe(65_536);

      vi.advanceTimersByTime(SYSTEM_SPACE_WASM_IDLE_MS - 1);
      expect(getSystemSpaceWasmMemoryBytes()).toBe(65_536);

      vi.advanceTimersByTime(1);
      expect(getSystemSpaceWasmMemoryBytes()).toBe(0);

      // Re-instantiation after idle disposal reuses cached WebAssembly.Module and re-uploads spec/ports cleanly.
      const k2 = getSystemSpaceWasmKernel();
      expect(k2).not.toBeNull();
      if (!k2) return;
      expect(modSpy).toHaveBeenCalledTimes(1);
      ensureRingStarFrameInWasm(k2, spec, 42, ports);
      expect(k2.memF64[0]).toBe(spec.radiusM);
      expect(k2.memF64[14]).toBe(ports.length);
      expect(getSystemSpaceWasmMemoryBytes()).toBe(65_536);

      // Manual disposal clears its pending idle timer.
      const clearsBefore = clearSpy.mock.calls.length;
      disposeSystemSpaceWasmInstance();
      expect(clearSpy.mock.calls.length).toBeGreaterThan(clearsBefore);
      expect(getSystemSpaceWasmMemoryBytes()).toBe(0);
    } finally {
      modSpy.mockRestore();
      clearSpy.mockRestore();
      resetSystemSpaceWasmCacheForTest();
      vi.useRealTimers();
    }
  });
});
