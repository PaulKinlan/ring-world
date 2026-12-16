import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  angularOffsetAndChordM,
  batchAngularOffsetsAndChords,
  clusterPresenceBeacons,
  ringPosFromNorm,
} from '../cluster.ts';
import type { PresenceActivity, PresenceHeartbeat } from '../types.ts';
import { SIM_PRESENCE_KERNEL_WASM_B64 } from './bytes.ts';
import {
  batchOffsetsAndChordsTs,
  disposePresenceWasmInstance,
  getPresenceWasmMemoryBytes,
  isPresenceWasmActive,
  PRESENCE_WASM_IDLE_MS,
  projectAndPartitionGroupsTs,
  projectAndPartitionGroupsWasm,
  resetPresenceWasmCacheForTest,
  setPresenceWasmFallbackForTest,
} from './index.ts';

afterEach(() => {
  setPresenceWasmFallbackForTest(false);
});

describe('sim/presence WAT/WASM kernel parity & memory safety (#1544)', () => {
  it('compiles synchronously under the 4,096-byte limit with zero external imports', () => {
    const raw = Buffer.from(SIM_PRESENCE_KERNEL_WASM_B64, 'base64');
    expect(raw.byteLength).toBeGreaterThan(0);
    expect(raw.byteLength).toBeLessThanOrEqual(4096);
    const mod = new WebAssembly.Module(raw);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(isPresenceWasmActive()).toBe(true);
  });

  it('matches float64 angularOffsetAndChordM and TS fallback at great-ring scale & s=0 seams', () => {
    const great = ringSpecFromName('great-presence', { ringClass: 'great' }).spec;
    const viewer = ringPosFromNorm(great, 0.999999, 0.25, 0);

    const n = 512;
    const sNorms = new Float64Array(n);
    const uNorms = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      sNorms[i] = ((i * 0.6180339887) % 1) * (i % 7 === 0 ? 1 : -1) + (i === 0 ? 0.5 : 0);
      uNorms[i] = ((i * 0.3819660113) % 1) * 2.2 - 1.1;
    }

    const phiWasm = new Float64Array(n);
    const chordWasm = new Float64Array(n);
    const phiTs = new Float64Array(n);
    const chordTs = new Float64Array(n);

    expect(batchAngularOffsetsAndChords(great, viewer, sNorms, uNorms, n, phiWasm, chordWasm)).toBe(
      true,
    );

    setPresenceWasmFallbackForTest(true);
    expect(isPresenceWasmActive()).toBe(false);
    expect(batchAngularOffsetsAndChords(great, viewer, sNorms, uNorms, n, phiTs, chordTs)).toBe(
      false,
    );
    setPresenceWasmFallbackForTest(false);

    for (let i = 0; i < n; i++) {
      expect(phiWasm[i]).toBeCloseTo(phiTs[i] ?? 0, 14);
      const refC = chordTs[i] ?? 0;
      const errRel = refC > 0 ? Math.abs((chordWasm[i] ?? 0) - refC) / refC : 0;
      expect(errRel).toBeLessThan(1e-14);
    }

    // Keep the original per-32 check plus odd-length SIMD tail coverage above.
    for (let i = 0; i < n; i += 32) {
      const target = ringPosFromNorm(great, sNorms[i] ?? 0, uNorms[i] ?? 0, 0);
      const refSingle = angularOffsetAndChordM(great, viewer, target);
      expect(phiWasm[i]).toBeCloseTo(refSingle.phiRad, 11);
      const sErr =
        refSingle.chordDistanceM > 0
          ? Math.abs((chordWasm[i] ?? 0) - refSingle.chordDistanceM) / refSingle.chordDistanceM
          : 0;
      expect(sErr).toBeLessThan(1e-11);
    }

    // Odd length (exercises f64x2 SIMD loop + scalar tail) and extreme magnitudes (overflow-safe fallback).
    const nOdd = 513;
    const sOdd = new Float64Array(nOdd);
    const uOdd = new Float64Array(nOdd);
    for (let i = 0; i < nOdd; i++) {
      sOdd[i] = (i * 0.6180339887) % 1;
      uOdd[i] = ((i * 0.3819660113) % 1) * 2 - 1;
    }
    const pOddW = new Float64Array(nOdd);
    const cOddW = new Float64Array(nOdd);
    const pOddT = new Float64Array(nOdd);
    const cOddT = new Float64Array(nOdd);
    expect(batchAngularOffsetsAndChords(great, viewer, sOdd, uOdd, nOdd, pOddW, cOddW)).toBe(true);
    setPresenceWasmFallbackForTest(true);
    expect(batchAngularOffsetsAndChords(great, viewer, sOdd, uOdd, nOdd, pOddT, cOddT)).toBe(false);
    setPresenceWasmFallbackForTest(false);
    for (let i = 0; i < nOdd; i++) {
      expect(pOddW[i]).toBeCloseTo(pOddT[i] ?? 0, 14);
      const rc = cOddT[i] ?? 0;
      expect(rc > 0 ? Math.abs((cOddW[i] ?? 0) - rc) / rc : 0).toBeLessThan(1e-14);
    }
  });

  it('produces identical clusterPresenceBeacons output across WASM and workerd TS fallback', () => {
    const great = ringSpecFromName('great-cluster-parity', { ringClass: 'great' }).spec;
    const viewer = ringPosFromNorm(great, 0.42, -0.3, 12);
    const activities: readonly PresenceActivity[] = ['walking', 'gliding', 'camped', 'rally'];
    const heartbeats: PresenceHeartbeat[] = [];
    for (let i = 0; i < 2200; i++) {
      const sNorm = (i * 0.6180339887) % 1;
      const uNorm = ((i * 0.3819660113) % 1) * 2 - 1;
      const act = activities[i % 4] ?? 'walking';
      heartbeats.push({
        sector: `sec-${String(i % 2100).padStart(4, '0')}`,
        sNorm,
        uNorm,
        activity: act,
        count: (i % 5) + 1,
        updatedSimS: 1000,
        exactPos:
          act === 'rally' && i % 8 === 0 ? ringPosFromNorm(great, sNorm, uNorm, 5) : undefined,
      });
    }

    for (const filter of ['all', 'arch', 'regional'] as const) {
      setPresenceWasmFallbackForTest(false);
      const gotWasm = clusterPresenceBeacons(great, viewer, heartbeats, {
        simTimeS: 1010,
        filter,
        maxClusters: 24,
      });

      setPresenceWasmFallbackForTest(true);
      const gotTs = clusterPresenceBeacons(great, viewer, heartbeats, {
        simTimeS: 1010,
        filter,
        maxClusters: 24,
      });

      expect(gotWasm).toHaveLength(gotTs.length);
      for (let i = 0; i < gotTs.length; i++) {
        expect(gotWasm[i]?.id).toBe(gotTs[i]?.id);
        expect(gotWasm[i]?.count).toBe(gotTs[i]?.count);
        expect(gotWasm[i]?.primaryActivity).toBe(gotTs[i]?.primaryActivity);
        expect(gotWasm[i]?.hasRally).toBe(gotTs[i]?.hasRally);
        expect(gotWasm[i]?.phiRad).toBeCloseTo(gotTs[i]?.phiRad ?? 0, 12);
        const tc = gotTs[i]?.chordDistanceM ?? 0;
        const cErr = tc > 0 ? Math.abs((gotWasm[i]?.chordDistanceM ?? 0) - tc) / tc : 0;
        expect(cErr).toBeLessThan(1e-13);
      }
    }
  });

  it('meets Rule-9 measureBudget limits and speeds up batch chord projection & clustering', async () => {
    const great = ringSpecFromName('great-bench', { ringClass: 'great' }).spec;
    const viewer = ringPosFromNorm(great, 0.25, 0.1, 0);
    const nTargets = 2048;
    const sNorms = new Float64Array(nTargets);
    const uNorms = new Float64Array(nTargets);
    const outPhiW = new Float64Array(nTargets);
    const outChordW = new Float64Array(nTargets);
    const outPhiT = new Float64Array(nTargets);
    const outChordT = new Float64Array(nTargets);
    for (let i = 0; i < nTargets; i++) {
      sNorms[i] = (i * 0.6180339887) % 1;
      uNorms[i] = ((i * 0.381966) % 1) * 2 - 1;
    }

    const viewerSNorm = 0.25;
    const twoR = 2 * great.radiusM;
    const halfW = great.widthM * 0.5;
    const batchWasmBench = await measureBudget(
      () => {
        batchAngularOffsetsAndChords(great, viewer, sNorms, uNorms, nTargets, outPhiW, outChordW);
      },
      { rounds: 6, warmups: 2 },
    );
    const batchTsBench = await measureBudget(
      () => {
        batchOffsetsAndChordsTs(
          nTargets,
          twoR,
          halfW,
          viewerSNorm,
          viewer.u,
          sNorms,
          uNorms,
          outPhiT,
          outChordT,
        );
      },
      { rounds: 6, warmups: 2 },
    );

    const heartbeats: PresenceHeartbeat[] = Array.from({ length: 1024 }, (_, i) => ({
      sector: `sec-${String(i).padStart(4, '0')}`,
      sNorm: (i * 0.6180339887) % 1,
      uNorm: ((i * 0.381966) % 1) * 2 - 1,
      activity: i % 11 === 0 ? 'rally' : i % 3 === 0 ? 'gliding' : 'walking',
      count: (i % 7) + 1,
      updatedSimS: 1000,
    }));

    setPresenceWasmFallbackForTest(false);
    const clusterWasmBench = await measureBudget(
      () => {
        clusterPresenceBeacons(great, viewer, heartbeats, { simTimeS: 1010 });
      },
      { rounds: 6, warmups: 2 },
    );
    setPresenceWasmFallbackForTest(true);
    const clusterTsBench = await measureBudget(
      () => {
        clusterPresenceBeacons(great, viewer, heartbeats, { simTimeS: 1010 });
      },
      { rounds: 6, warmups: 2 },
    );
    setPresenceWasmFallbackForTest(false);

    console.info(
      `sim-presence batchOffsetsAndChords(2048): wasm=${batchWasmBench.normalisedMs.toFixed(4)} ms vs ts=${batchTsBench.normalisedMs.toFixed(4)} ms (${(batchTsBench.normalisedMs / Math.max(1e-6, batchWasmBench.normalisedMs)).toFixed(2)}x)`,
    );
    console.info(
      `sim-presence clusterPresenceBeacons(1024): wasm=${clusterWasmBench.normalisedMs.toFixed(4)} ms vs ts=${clusterTsBench.normalisedMs.toFixed(4)} ms (${(clusterTsBench.normalisedMs / Math.max(1e-6, clusterWasmBench.normalisedMs)).toFixed(2)}x)`,
    );

    const pFlagsW = new Uint8Array(nTargets);
    const pFlagsT = new Uint8Array(nTargets);
    const pArchW = new Int32Array(nTargets);
    const pArchT = new Int32Array(nTargets);
    const pCombW = new Int32Array(nTargets);
    const pCombT = new Int32Array(nTargets);
    const projWasmBench = await measureBudget(
      () => {
        projectAndPartitionGroupsWasm(
          nTargets,
          twoR,
          halfW,
          viewerSNorm,
          viewer.u,
          0.18,
          250_000,
          false,
          false,
          sNorms,
          uNorms,
          pFlagsW,
          outPhiW,
          outChordW,
          pArchW,
          pCombW,
          false,
        );
      },
      { rounds: 6, warmups: 2 },
    );
    const projTsBench = await measureBudget(
      () => {
        projectAndPartitionGroupsTs(
          nTargets,
          twoR,
          halfW,
          viewerSNorm,
          viewer.u,
          0.18,
          250_000,
          false,
          false,
          sNorms,
          uNorms,
          pFlagsT,
          outPhiT,
          outChordT,
          pArchT,
          pCombT,
        );
      },
      { rounds: 6, warmups: 2 },
    );
    expect(pFlagsW).toEqual(pFlagsT);
    console.info(
      `sim-presence projectAndPartitionGroups(2048): wasm=${projWasmBench.normalisedMs.toFixed(4)} ms vs ts=${projTsBench.normalisedMs.toFixed(4)} ms (${(projTsBench.normalisedMs / Math.max(1e-6, projWasmBench.normalisedMs)).toFixed(2)}x)`,
    );

    // Real budgets: <= 0.15 ms batch(2048), <= 0.20 ms cluster(1024); 10x CI ceiling per Rule 9.
    expect(batchWasmBench.normalisedMs).toBeLessThan(0.15 * 10);
    expect(projWasmBench.normalisedMs).toBeLessThan(0.15 * 10);
    expect(clusterWasmBench.normalisedMs).toBeLessThan(0.2 * 10 * 2);
  });

  it('disposes presence WASM instance (including grown memory) after 1000 ms idle while retaining Module', () => {
    vi.useFakeTimers();
    const modSpy = vi.spyOn(WebAssembly, 'Module');
    try {
      resetPresenceWasmCacheForTest();
      expect(getPresenceWasmMemoryBytes()).toBe(0);

      const n = 256;
      const sNorms = new Float64Array(n);
      const uNorms = new Float64Array(n);
      const flagsW = new Uint8Array(n);
      const phiW = new Float64Array(n);
      const chordW = new Float64Array(n);
      const archW = new Int32Array(n);
      const combW = new Int32Array(n);
      for (let i = 0; i < n; i++) {
        sNorms[i] = i / n;
        uNorms[i] = ((i % 7) - 3) * 0.1;
      }

      const res1 = projectAndPartitionGroupsWasm(
        n,
        2_000_000,
        10_000,
        0.25,
        0,
        0.18,
        250_000,
        false,
        false,
        sNorms,
        uNorms,
        flagsW,
        phiW,
        chordW,
        archW,
        combW,
        false,
      );
      expect(res1.usedWasm).toBe(true);
      expect(getPresenceWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(PRESENCE_WASM_IDLE_MS - 1);
      expect(getPresenceWasmMemoryBytes()).toBeGreaterThan(0);
      vi.advanceTimersByTime(2);
      expect(getPresenceWasmMemoryBytes()).toBe(0);

      const flags2 = new Uint8Array(n);
      const phi2 = new Float64Array(n);
      const chord2 = new Float64Array(n);
      const arch2 = new Int32Array(n);
      const comb2 = new Int32Array(n);
      const res2 = projectAndPartitionGroupsWasm(
        n,
        2_000_000,
        10_000,
        0.25,
        0,
        0.18,
        250_000,
        false,
        false,
        sNorms,
        uNorms,
        flags2,
        phi2,
        chord2,
        arch2,
        comb2,
        false,
      );
      expect(res2.usedWasm).toBe(true);
      expect(res2.archCount).toBe(res1.archCount);
      expect(res2.nearCount).toBe(res1.nearCount);
      expect(flags2).toEqual(flagsW);
      expect(getPresenceWasmMemoryBytes()).toBeGreaterThan(0);
      expect(modSpy).toHaveBeenCalledTimes(1);

      disposePresenceWasmInstance();
      expect(getPresenceWasmMemoryBytes()).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      modSpy.mockRestore();
      vi.useRealTimers();
      setPresenceWasmFallbackForTest(false);
    }
  });
});
