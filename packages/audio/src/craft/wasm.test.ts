// Bit-tight parity, AudioWorklet atob-free loading, workerd fallback, chunking, dual-voice isolation,
// and @arcward/perfkit budget tests for the craft-kernel.wat WASM DSP kernel (`Refs #736`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { type CraftAudioParams, emptyCraftAudioFrame } from './types.ts';
import { CraftAudioVoice } from './voice.ts';
import {
  decodeCraftWasmBase64,
  getCraftAudioWasmBytes,
  isCraftAudioWasmAvailable,
  resetCraftAudioWasmForTests,
  setForceCraftTsFallback,
} from './wasm/index.ts';

const craftDir = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(craftDir, 'wasm');
const buildScriptPath = join(wasmDir, 'build.ts');
const committedWasmPath = join(wasmDir, 'craft-kernel.wasm');

const SR = 48_000;
const BLOCK = 128;

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

function renderSequence(
  useWasm: boolean,
  sr: number,
  blockSize: number,
  steps: Array<Readonly<Partial<CraftAudioParams>>>,
  withRight = true,
): {
  left: Float32Array;
  right: Float32Array | null;
  frames: ReturnType<typeof emptyCraftAudioFrame>[];
} {
  setForceCraftTsFallback(!useWasm);
  const voice = new CraftAudioVoice(sr, steps[0]);
  const total = steps.length * blockSize;
  const left = new Float32Array(total);
  const right = withRight ? new Float32Array(total) : null;
  const bL = new Float32Array(blockSize);
  const bR = withRight ? new Float32Array(blockSize) : null;
  const frames: ReturnType<typeof emptyCraftAudioFrame>[] = [];

  for (let i = 0; i < steps.length; i++) {
    const outFrame = emptyCraftAudioFrame();
    voice.render(bL, bR, blockSize, steps[i] ?? {}, outFrame);
    left.set(bL, i * blockSize);
    if (right && bR) right.set(bR, i * blockSize);
    frames.push(outFrame);
  }
  return { left, right, frames };
}

function assertArraysClose(
  actual: Float32Array,
  expected: Float32Array,
  tol: number,
  label: string,
): number {
  expect(actual.length, `${label}: length`).toBe(expected.length);
  let maxDiff = 0;
  for (let i = 0; i < actual.length; i++) {
    const a = actual[i] ?? 0;
    const e = expected[i] ?? 0;
    expect(Number.isFinite(a), `${label}[${i}] finite`).toBe(true);
    const d = Math.abs(a - e);
    if (d > maxDiff) maxDiff = d;
    if (d > tol) {
      throw new Error(`${label}[${i}] diff ${d} > tol ${tol} (actual=${a}, expected=${e})`);
    }
  }
  return maxDiff;
}

describe('audio/craft WAT/WASM DSP kernel (#736)', () => {
  afterEach(() => {
    resetCraftAudioWasmForTests();
  });

  it('ships a <= 4,096 B zero-import synchronous WebAssembly module matching craft-kernel.wat', () => {
    const raw = new Uint8Array(readFileSync(committedWasmPath));
    const decoded = getCraftAudioWasmBytes();
    expect(decoded.byteLength).toBe(raw.byteLength);
    expect(decoded.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(raw))).toBe(0);
    expect(WebAssembly.validate(decoded)).toBe(true);

    const mod = new WebAssembly.Module(decoded);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
    expect(exportNames).toContain('mem');
    expect(exportNames).toContain('renderBlock');

    if (resolveWat2Wasm()) {
      const out = execFileSync(process.execPath, [buildScriptPath, '--check'], {
        encoding: 'utf8',
      });
      expect(out).toContain('wasm check passed');
    }
  });

  it('decodes base64 without atob (AudioWorkletGlobalScope safe) and falls back cleanly when WebAssembly is missing', () => {
    const g = globalThis as { atob?: unknown; WebAssembly?: unknown };
    const origAtob = g.atob;
    const origWasm = g.WebAssembly;

    try {
      g.atob = undefined;
      resetCraftAudioWasmForTests();
      expect(decodeCraftWasmBase64().byteLength).toBeLessThanOrEqual(4096);
      expect(isCraftAudioWasmAvailable()).toBe(true);

      g.WebAssembly = undefined;
      resetCraftAudioWasmForTests();
      expect(isCraftAudioWasmAvailable()).toBe(false);

      const v = new CraftAudioVoice(SR, {
        tier: 'flycycle',
        mounted: true,
        speedMps: 50,
        airDensity: 1,
        boostActive: true,
        gain: 1,
      });
      const L = new Float32Array(BLOCK);
      const R = new Float32Array(BLOCK);
      const f = v.render(L, R, BLOCK, {
        tier: 'flycycle',
        mounted: true,
        speedMps: 50,
        airDensity: 1,
        boostActive: true,
        gain: 1,
      });
      expect(f.outputLevel).toBeGreaterThan(0);
      expect(L.every((s) => Number.isFinite(s))).toBe(true);
    } finally {
      g.atob = origAtob;
      g.WebAssembly = origWasm;
      resetCraftAudioWasmForTests();
    }
  });

  it('matches pure TypeScript within <= 1e-6 Float32 parity across 500 blocks covering all tiers, vacuum, and decay', () => {
    const steps: Array<Readonly<Partial<CraftAudioParams>>> = [];
    for (let i = 0; i < 500; i++) {
      if (i < 125) {
        steps.push({
          tier: 'flycycle',
          mounted: true,
          speedMps: 20 + i * 0.5,
          altAglM: 1.5,
          overWater: true,
          airDensity: 1,
          boostActive: i >= 60,
          energy: 0.85,
          rollRad: 0.22,
          gain: 1,
        });
      } else if (i < 250) {
        steps.push({
          tier: 'ship',
          mounted: true,
          speedMps: 300 + (i - 125) * 4,
          altAglM: 2_000,
          airDensity: i < 190 ? 0.8 : 0,
          boostActive: i % 40 < 25,
          energy: 0.7,
          rollRad: -0.3,
          gain: 1,
        });
      } else if (i < 375) {
        steps.push({
          tier: 'suit',
          mounted: false,
          speedMps: 22,
          airDensity: 1,
          boostActive: true,
          energy: 0.5,
          gain: 0.9,
        });
      } else {
        steps.push({
          tier: 'none',
          mounted: false,
          speedMps: 0,
          airDensity: 1,
          boostActive: false,
          gain: 1,
        });
      }
    }

    const wasm = renderSequence(true, SR, BLOCK, steps, true);
    const ts = renderSequence(false, SR, BLOCK, steps, true);

    const diffL = assertArraysClose(wasm.left, ts.left, 1e-6, '500blk left');
    const diffR = assertArraysClose(
      wasm.right as Float32Array,
      ts.right as Float32Array,
      1e-6,
      '500blk right',
    );
    expect(Math.max(diffL, diffR)).toBeLessThanOrEqual(1e-6);

    for (let i = 0; i < steps.length; i++) {
      const wf = wasm.frames[i];
      const tf = ts.frames[i];
      if (!wf || !tf) throw new Error(`missing CraftAudioFrame at ${i}`);
      expect(Math.abs(wf.engineLevel - tf.engineLevel)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wf.slipstreamLevel - tf.slipstreamLevel)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wf.boostLevel - tf.boostLevel)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wf.outputLevel - tf.outputLevel)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('handles 5,000-frame chunks (> 4,096), odd sample rates, right === null mono, dual voices, and mid-stream fallback toggle', () => {
    // 1. 5,000-frame multi-chunk render + odd block at 480 Hz and 96 kHz.
    const bigSteps: Partial<CraftAudioParams>[] = [
      {
        tier: 'ship',
        mounted: true,
        speedMps: 850,
        airDensity: 1.2,
        boostActive: true,
        rollRad: 0.18,
        gain: 1,
      },
      {
        tier: 'flycycle',
        mounted: true,
        speedMps: 75,
        altAglM: 2,
        overWater: true,
        airDensity: 0.9,
        boostActive: true,
        mono: true,
        gain: 0.85,
      },
    ];
    for (const sr of [480, 96_000]) {
      const w = renderSequence(true, sr, 5_000, bigSteps, true);
      const t = renderSequence(false, sr, 5_000, bigSteps, true);
      assertArraysClose(w.left, t.left, 1e-6, `5000@${sr} L`);
      assertArraysClose(w.right as Float32Array, t.right as Float32Array, 1e-6, `5000@${sr} R`);
    }

    // Mono (right === null) odd length 193 samples.
    const wMono = renderSequence(true, 44_100, 193, bigSteps, false);
    const tMono = renderSequence(false, 44_100, 193, bigSteps, false);
    assertArraysClose(wMono.left, tMono.left, 1e-6, 'mono193');

    // 2. Interleaved dual voices stay completely isolated from each other across shared WASM memory.
    setForceCraftTsFallback(false);
    const vWasmA = new CraftAudioVoice(SR);
    const vWasmB = new CraftAudioVoice(SR);
    setForceCraftTsFallback(true);
    const vTsA = new CraftAudioVoice(SR);
    const vTsB = new CraftAudioVoice(SR);

    const pA: Partial<CraftAudioParams> = {
      tier: 'flycycle',
      mounted: true,
      speedMps: 68,
      overWater: true,
      airDensity: 1,
      boostActive: true,
      gain: 1,
    };
    const pB: Partial<CraftAudioParams> = {
      tier: 'ship',
      mounted: true,
      speedMps: 700,
      airDensity: 0.5,
      boostActive: true,
      rollRad: -0.25,
      gain: 0.8,
    };
    const lA = new Float32Array(BLOCK);
    const rA = new Float32Array(BLOCK);
    const lB = new Float32Array(BLOCK);
    const rB = new Float32Array(BLOCK);
    const tLA = new Float32Array(BLOCK);
    const tRA = new Float32Array(BLOCK);
    const tLB = new Float32Array(BLOCK);
    const tRB = new Float32Array(BLOCK);

    for (let k = 0; k < 20; k++) {
      setForceCraftTsFallback(false);
      vWasmA.render(lA, rA, BLOCK, pA);
      vWasmB.render(lB, rB, BLOCK, pB);
      setForceCraftTsFallback(true);
      vTsA.render(tLA, tRA, BLOCK, pA);
      vTsB.render(tLB, tRB, BLOCK, pB);
      assertArraysClose(lA, tLA, 1e-6, `dualA[${k}]`);
      assertArraysClose(rB, tRB, 1e-6, `dualB[${k}]`);
    }

    // 3. Seamless mid-stream TS toggle on an active voice.
    setForceCraftTsFallback(false);
    const hybrid = new CraftAudioVoice(SR);
    const refTs = new CraftAudioVoice(SR);
    const hL = new Float32Array(BLOCK);
    const hR = new Float32Array(BLOCK);
    const rL = new Float32Array(BLOCK);
    const rR = new Float32Array(BLOCK);
    for (let k = 0; k < 24; k++) {
      const useTsMid = k >= 8 && k < 16;
      setForceCraftTsFallback(useTsMid);
      hybrid.render(hL, hR, BLOCK, pA);
      setForceCraftTsFallback(true);
      refTs.render(rL, rR, BLOCK, pA);
      assertArraysClose(hL, rL, 1e-6, `midStreamL[${k}]`);
      assertArraysClose(hR, rR, 1e-6, `midStreamR[${k}]`);
    }
  });

  it('meets < 10 us per 128-frame block budget with WASM active (Rule-9 10x ceiling = 0.10 ms)', async () => {
    setForceCraftTsFallback(false);
    expect(isCraftAudioWasmAvailable()).toBe(true);
    const voice = new CraftAudioVoice(SR);
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const frame = emptyCraftAudioFrame();
    const params: Partial<CraftAudioParams> = {
      tier: 'flycycle',
      mounted: true,
      speedMps: 72,
      altAglM: 1.4,
      energy: 0.65,
      boostActive: true,
      overWater: true,
      airDensity: 1,
      rollRad: 0.16,
      mono: false,
      gain: 1,
    };

    const m = await measureBudget(
      () => {
        for (let i = 0; i < 200; i++) {
          voice.render(left, right, BLOCK, params, frame);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perBlockNormalisedMs = m.normalisedMs / 200;
    console.info(
      `[audio/craft-wasm] block(128) normalised=${(perBlockNormalisedMs * 1000).toFixed(2)} us (factor=${m.runnerFactor.toFixed(2)}x, real budget 10 us)`,
    );
    // Real budget: < 0.010 ms (10 us) per 128-frame block; 10x CI guard (0.10 ms) per AGENTS.md Rule 9.
    expect(perBlockNormalisedMs).toBeLessThan(0.1);
  });
});
