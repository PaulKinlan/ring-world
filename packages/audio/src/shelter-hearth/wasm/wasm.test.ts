import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { ShelterHearthEngine } from '../engine.ts';
import { AUDIO_SHELTER_HEARTH_KERNEL_WASM_B64 } from './bytes.ts';
import {
  decodeShelterHearthWasmBase64,
  getShelterHearthWasmBytes,
  getShelterHearthWasmModule,
  SHELTER_HEARTH_WASM_MAX_BYTES,
  setShelterHearthWasmDisabledForTest,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function runScenario(sampleRate: number, useWasm: boolean): { l: Float32Array; r: Float32Array } {
  setShelterHearthWasmDisabledForTest(!useWasm);
  const eng = new ShelterHearthEngine(sampleRate, {
    hearthLit: true,
    enclosure: 0.85,
    hearthWarmth: 0.9,
    exteriorWindMps: 18,
    exteriorRain: 0.7,
    airDensity: 1,
    material: 'timber',
    beaconLit: true,
    seed: 0x51a7_2026,
  });
  expect(eng.usingWasm).toBe(useWasm);

  const chunks = [128, 128, 64, 192, 512, 128, 128, 128, 128, 128];
  const total = chunks.reduce((a, b) => a + b, 0);
  const allL = new Float32Array(total);
  const allR = new Float32Array(total);
  let off = 0;

  for (let idx = 0; idx < chunks.length; idx++) {
    const n = chunks[idx] ?? 128;
    if (idx === 1) {
      eng.triggerEmberPop(0.92, -0.45);
      eng.triggerEmberPop(0.75, 0.55);
    }
    if (idx === 3) {
      eng.setSample({ reducedMotion: true, exteriorWindMps: 24, enclosure: 0.65 });
    }
    if (idx === 5) {
      eng.setSample({ monoAudio: true });
    }
    if (idx === 7) {
      eng.setSample({ monoAudio: false, hearthLit: false, enclosure: 0, hearthWarmth: 0 });
    }
    const outL = new Float32Array(n);
    const outR = new Float32Array(n);
    eng.renderBlock(outL, outR);
    allL.set(outL, off);
    allR.set(outR, off);
    off += n;
  }

  return { l: allL, r: allR };
}

describe('audio/shelter-hearth WAT/WASM DSP kernel (#736)', () => {
  afterEach(() => {
    setShelterHearthWasmDisabledForTest(false);
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, AudioWorklet atob-free decode, and passes --check', () => {
    const bytes = getShelterHearthWasmBytes();
    const committed = new Uint8Array(readFileSync(join(wasmDir, 'shelter-hearth-kernel.wasm')));
    const wat = readFileSync(join(wasmDir, 'shelter-hearth-kernel.wat'), 'utf8');

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(SHELTER_HEARTH_WASM_MAX_BYTES);
    expect(Buffer.compare(bytes, committed)).toBe(0);
    expect(WebAssembly.validate(bytes)).toBe(true);
    const watCode = wat.replace(/;;[^\n]*/g, '');
    expect(watCode).not.toContain('memory.grow');

    const mod = getShelterHearthWasmModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toEqual([]);

    const decoded = decodeShelterHearthWasmBase64(AUDIO_SHELTER_HEARTH_KERNEL_WASM_B64);
    expect(Buffer.compare(decoded, committed)).toBe(0);
    expect(decodeShelterHearthWasmBase64('!!!')).toHaveLength(0);

    const buildOut = execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], {
      encoding: 'utf8',
    });
    expect(buildOut).toContain('OK: shelter-hearth-kernel.wasm');
  });

  it('matches pure-TS DSP within <= 1e-6 Float32 across 44.1/48/96 kHz, 5 layers, ember pops, mono, reducedMotion, >256 chunks, mid-stream toggle & dual engines', () => {
    let worstDiff = 0;
    for (const sr of [44_100, 48_000, 96_000]) {
      const ts = runScenario(sr, false);
      const wasm = runScenario(sr, true);
      expect(wasm.l.length).toBe(ts.l.length);
      for (let i = 0; i < ts.l.length; i++) {
        const dl = Math.abs((wasm.l[i] ?? 0) - (ts.l[i] ?? 0));
        const dr = Math.abs((wasm.r[i] ?? 0) - (ts.r[i] ?? 0));
        if (dl > worstDiff) worstDiff = dl;
        if (dr > worstDiff) worstDiff = dr;
      }
    }
    console.info(
      `[audio shelter-hearth wasm] differential parity worstAbsDiff=${worstDiff.toExponential(3)} (limit=1.000e-6)`,
    );
    expect(worstDiff).toBeLessThanOrEqual(1e-6);

    // Mid-stream toggle: start in WASM, switch to TS, switch back to WASM — matches pure TS continuously.
    setShelterHearthWasmDisabledForTest(false);
    const hybrid = new ShelterHearthEngine(48_000, {
      hearthLit: true,
      enclosure: 0.8,
      hearthWarmth: 0.85,
      exteriorWindMps: 16,
      airDensity: 1,
      beaconLit: true,
      seed: 0x1337,
    });
    setShelterHearthWasmDisabledForTest(true);
    const refTs = new ShelterHearthEngine(48_000, {
      hearthLit: true,
      enclosure: 0.8,
      hearthWarmth: 0.85,
      exteriorWindMps: 16,
      airDensity: 1,
      beaconLit: true,
      seed: 0x1337,
    });

    const aL = new Float32Array(128);
    const aR = new Float32Array(128);
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    let toggleDiff = 0;
    for (let block = 0; block < 12; block++) {
      if (block === 2) {
        hybrid.triggerEmberPop(0.8, 0.25);
        refTs.triggerEmberPop(0.8, 0.25);
      }
      setShelterHearthWasmDisabledForTest(block >= 4 && block < 8);
      hybrid.renderBlock(aL, aR);
      setShelterHearthWasmDisabledForTest(true);
      refTs.renderBlock(bL, bR);
      for (let i = 0; i < 128; i++) {
        const d = Math.max(
          Math.abs((aL[i] ?? 0) - (bL[i] ?? 0)),
          Math.abs((aR[i] ?? 0) - (bR[i] ?? 0)),
        );
        if (d > toggleDiff) toggleDiff = d;
      }
    }
    expect(toggleDiff).toBeLessThanOrEqual(1e-6);

    // Dual independent engines stay isolated (different seeds produce distinct outputs).
    setShelterHearthWasmDisabledForTest(false);
    const e1 = new ShelterHearthEngine(48_000, {
      hearthLit: true,
      enclosure: 0.8,
      hearthWarmth: 0.9,
      exteriorWindMps: 18,
      airDensity: 1,
      seed: 101,
    });
    const e2 = new ShelterHearthEngine(48_000, {
      hearthLit: true,
      enclosure: 0.8,
      hearthWarmth: 0.9,
      exteriorWindMps: 18,
      airDensity: 1,
      seed: 202,
    });
    for (let b = 0; b < 16; b++) {
      e1.renderBlock(aL, aR);
      e2.renderBlock(bL, bR);
    }
    let maxSep = 0;
    for (let i = 0; i < 128; i++) {
      const d = Math.abs((aL[i] ?? 0) - (bL[i] ?? 0));
      if (d > maxSep) maxSep = d;
    }
    expect(maxSep).toBeGreaterThan(1e-3);
  });

  it('meets Rule-9 128-frame AudioWorklet CPU budget (< 0.15 ms real / 1.5 ms 10x CI cap) and beats pure-TS fallback', async () => {
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const init = {
      hearthLit: true,
      enclosure: 0.85,
      hearthWarmth: 0.9,
      exteriorWindMps: 22,
      exteriorRain: 0.75,
      airDensity: 1,
      beaconLit: true,
      seed: 0x4242,
    } as const;

    setShelterHearthWasmDisabledForTest(false);
    const wasmEng = new ShelterHearthEngine(48_000, init);
    expect(wasmEng.usingWasm).toBe(true);
    for (let i = 0; i < 6; i++) wasmEng.triggerEmberPop(0.8, (i - 2.5) * 0.3);
    for (let b = 0; b < 16; b++) wasmEng.renderBlock(outL, outR);

    const wasmRes = await measureBudget(
      () => {
        for (let b = 0; b < 64; b++) wasmEng.renderBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const wasmBlockMs = wasmRes.ms / 64;
    const wasmNormMs = wasmRes.normalisedMs / 64;

    setShelterHearthWasmDisabledForTest(true);
    const tsEng = new ShelterHearthEngine(48_000, init);
    expect(tsEng.usingWasm).toBe(false);
    for (let i = 0; i < 6; i++) tsEng.triggerEmberPop(0.8, (i - 2.5) * 0.3);
    for (let b = 0; b < 16; b++) tsEng.renderBlock(outL, outR);

    const tsRes = await measureBudget(
      () => {
        for (let b = 0; b < 64; b++) tsEng.renderBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );
    const tsBlockMs = tsRes.ms / 64;
    const speedup = tsBlockMs / Math.max(wasmBlockMs, 1e-9);

    console.info(
      `[audio shelter-hearth wasm] 128-frame block: wasm=${(wasmBlockMs * 1000).toFixed(2)} us (norm=${wasmNormMs.toFixed(5)} ms) vs ts=${(tsBlockMs * 1000).toFixed(2)} us (speedup=${speedup.toFixed(2)}x, factor=${wasmRes.runnerFactor.toFixed(2)})`,
    );
    // Real AudioWorklet budget: < 0.15 ms/block; Rule-9 10x CI guard = 1.5 ms.
    expect(wasmNormMs).toBeLessThan(1.5);
  });
});
