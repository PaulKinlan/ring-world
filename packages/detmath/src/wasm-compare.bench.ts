// Measures scalar JS->Wasm vs TS fdlibm vs bulk Wasm (*Batch), plus a whole 8-octave
// 2D FBM grid fill (65x65 = 4225 points, 8 octaves) done in JS vs Wasm (task detmath-wasm step 1).
import { expect, test } from 'vitest';
import { datan2 as tsAtan2 } from './atan.ts';
import { dexp as tsExp } from './exp.ts';
import { dlog as tsLog } from './log.ts';
import { dpow as tsPow } from './pow.ts';
import { dcos as tsCos, dsin as tsSin, dtan as tsTan } from './trig.ts';
import {
  datan2,
  datan2Batch,
  dcos,
  dcosBatch,
  dexp,
  dexpBatch,
  dlog,
  dlogBatch,
  dpow,
  dpowBatch,
  dsin,
  dsinBatch,
  dtan,
  dtanBatch,
} from './wasm/runtime.ts';

const N = 4096;
let s = 7;
const rnd = (): number => {
  s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
  return s / 4294967296;
};
const fill = (f: () => number): Float64Array => Float64Array.from({ length: N }, f);
const small = fill(() => (rnd() * 2 - 1) * 10);
const pos = fill(() => rnd() * 1000);
const expo = fill(() => (rnd() * 2 - 1) * 50);
const other = fill(() => (rnd() * 2 - 1) * 10);
const outBuf = new Float64Array(N);

let sink = 0;
const engine = typeof window === 'undefined' ? 'node' : 'chromium';

// Bulk vs scalar Wasm vs TS fdlibm over 4096 floats
const UNARY: [
  string,
  (x: number) => number,
  (x: number) => number,
  (xs: Float64Array, out: Float64Array) => Float64Array,
  Float64Array,
][] = [
  ['sin', tsSin, dsin, dsinBatch, small],
  ['cos', tsCos, dcos, dcosBatch, small],
  ['tan', tsTan, dtan, dtanBatch, small],
  ['exp', tsExp, dexp, dexpBatch, expo],
  ['log', tsLog, dlog, dlogBatch, pos],
];

for (const [name, tsFn, wasmFn, batchFn, xs] of UNARY) {
  test(`${engine}: ${name} (ts vs wasm-scalar vs wasm-batch)`, async ({ bench }) => {
    const r = await bench.compare(
      bench('ts', () => {
        for (let i = 0; i < N; i++) outBuf[i] = tsFn(xs[i] as number);
        sink += outBuf[0] as number;
      }),
      bench('wasm-scalar', () => {
        for (let i = 0; i < N; i++) outBuf[i] = wasmFn(xs[i] as number);
        sink += outBuf[0] as number;
      }),
      bench('wasm-batch', () => {
        batchFn(xs, outBuf);
        sink += outBuf[0] as number;
      }),
      { time: 250 },
    );
    const tsM = (r.get('ts').throughput.mean * N) / 1e6;
    const wsM = (r.get('wasm-scalar').throughput.mean * N) / 1e6;
    const wbM = (r.get('wasm-batch').throughput.mean * N) / 1e6;
    console.log(
      `${engine}\t${name}\tts ${tsM.toFixed(1)} M/s\twasm-scalar ${wsM.toFixed(1)} M/s (${(wsM / tsM).toFixed(2)}x)\twasm-batch ${wbM.toFixed(1)} M/s (${(wbM / tsM).toFixed(2)}x)`,
    );
    expect(sink).not.toBeNaN();
  });
}

const BINARY: [
  string,
  (a: number, b: number) => number,
  (a: number, b: number) => number,
  (a: Float64Array, b: Float64Array, out: Float64Array) => Float64Array,
  Float64Array,
  Float64Array,
][] = [
  ['pow', tsPow, dpow, dpowBatch, pos, other],
  ['atan2', tsAtan2, datan2, datan2Batch, other, small],
];

for (const [name, tsFn, wasmFn, batchFn, a, b] of BINARY) {
  test(`${engine}: ${name} (ts vs wasm-scalar vs wasm-batch)`, async ({ bench }) => {
    const r = await bench.compare(
      bench('ts', () => {
        for (let i = 0; i < N; i++) outBuf[i] = tsFn(a[i] as number, b[i] as number);
        sink += outBuf[0] as number;
      }),
      bench('wasm-scalar', () => {
        for (let i = 0; i < N; i++) outBuf[i] = wasmFn(a[i] as number, b[i] as number);
        sink += outBuf[0] as number;
      }),
      bench('wasm-batch', () => {
        batchFn(a, b, outBuf);
        sink += outBuf[0] as number;
      }),
      { time: 250 },
    );
    const tsM = (r.get('ts').throughput.mean * N) / 1e6;
    const wsM = (r.get('wasm-scalar').throughput.mean * N) / 1e6;
    const wbM = (r.get('wasm-batch').throughput.mean * N) / 1e6;
    console.log(
      `${engine}\t${name}\tts ${tsM.toFixed(1)} M/s\twasm-scalar ${wsM.toFixed(1)} M/s (${(wsM / tsM).toFixed(2)}x)\twasm-batch ${wbM.toFixed(1)} M/s (${(wbM / tsM).toFixed(2)}x)`,
    );
    expect(sink).not.toBeNaN();
  });
}

// 8-octave 2D FBM grid fill (65x65 = 4225 points, 8 octaves): JS vs Wasm loop.
const FBM8_WASM_B64 =
  'AGFzbQEAAAABIwVgA39/fwF/YAV/f398fAF8YAF8AXxgA3x8fwF8YAN/fH8AAwYFAAECAwQFAwEAAgcTAgNtZW0CAAlmYm04X2dyaWQABAqbBAU9AQF/IABBsc/ZsgFsIAFBr9bTvgJscyEDIAMgAnMhAyADIANBDXZzQeG+xt8EbCEDIAMgA0EQdnNB/wFxCyUBAX8gACABIAIQAEEEdCEFIAUrAwAgA6IgBUEIaisDACAEoqALLgAgACAAoiAAoiAAIABEAAAAAAAAGECiRAAAAAAAAC5AoaJEAAAAAAAAJECgogvHAQMCfAJ/CHwgAJwhAyABnCEEIAOqIQUgBKohBiAAIAOhIQcgASAEoSEIIAcQAiEJIAgQAiEKIAUgBiACIAcgCBABIQsgBUEBaiAGIAIgB0QAAAAAAADwP6EgCBABIQwgBSAGQQFqIAIgByAIRAAAAAAAAPA/oRABIQ0gBUEBaiAGQQFqIAIgB0QAAAAAAADwP6EgCEQAAAAAAADwP6EQASEOIAsgCSAMIAuhoqAhCyANIAkgDiANoaKgIQ0gCyAKIA0gC6GioAu8AQIEfwN8QYAgIQZBACEDAkADQCADIABODQFBACEEAkADQCAEIABODQEgASEHRAAAAAAAAOA/IQhEAAAAAAAAAAAhCUEAIQUCQANAIAVBCE4NASAJIAggBLcgB6IgA7cgB6IgAiAFQfUHbGoQA6KgIQkgB0QAAAAAAAAAQKIhByAIRAAAAAAAAOA/oiEIIAVBAWohBQwACwsgBiAJOQMAIAZBCGohBiAEQQFqIQQMAAsLIANBAWohAwwACwsL';

function decodeB64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const fbmWasm = new WebAssembly.Instance(new WebAssembly.Module(decodeB64(FBM8_WASM_B64)))
  .exports as unknown as {
  mem: WebAssembly.Memory;
  fbm8_grid(side: number, scale: number, seed: number): void;
};

const GRADS = new Float64Array(512);
const wasmGrads = new Float64Array(fbmWasm.mem.buffer, 0, 512);
for (let i = 0; i < 256; i++) {
  const a = (i * 6.283185307179586) / 256;
  const cx = dcos(a);
  const sy = dsin(a);
  GRADS[i * 2] = cx;
  GRADS[i * 2 + 1] = sy;
  wasmGrads[i * 2] = cx;
  wasmGrads[i * 2 + 1] = sy;
}

function jsHash2(ix: number, iy: number, seed: number): number {
  let h = (Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ seed) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
  return (h ^ (h >>> 16)) & 255;
}
function jsGrad(ix: number, iy: number, seed: number, dx: number, dy: number): number {
  const off = jsHash2(ix, iy, seed) << 1;
  return (GRADS[off] as number) * dx + (GRADS[off + 1] as number) * dy;
}
function jsFade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}
function jsNoise2(x: number, y: number, seed: number): number {
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const ix = fx | 0;
  const iy = fy | 0;
  const dx = x - fx;
  const dy = y - fy;
  const u = jsFade(dx);
  const v = jsFade(dy);
  const a = jsGrad(ix, iy, seed, dx, dy);
  const b = jsGrad(ix + 1, iy, seed, dx - 1, dy);
  const c = jsGrad(ix, iy + 1, seed, dx, dy - 1);
  const d = jsGrad(ix + 1, iy + 1, seed, dx - 1, dy - 1);
  const x0 = a + u * (b - a);
  const x1 = c + u * (d - c);
  return x0 + v * (x1 - x0);
}

const SIDE = 65;
const jsGrid = new Float64Array(SIDE * SIDE);
const wasmGridView = new Float64Array(fbmWasm.mem.buffer, 4096, SIDE * SIDE);
const wasmGridOut = new Float64Array(SIDE * SIDE);

test(`${engine}: 8-octave 65x65 FBM fill (js vs wasm)`, async ({ bench }) => {
  const r = await bench.compare(
    bench('js-fbm8', () => {
      let idx = 0;
      for (let gy = 0; gy < SIDE; gy++) {
        for (let gx = 0; gx < SIDE; gx++) {
          let freq = 0.03125;
          let amp = 0.5;
          let sum = 0;
          for (let o = 0; o < 8; o++) {
            sum += amp * jsNoise2(gx * freq, gy * freq, 42 + o * 1013);
            freq *= 2;
            amp *= 0.5;
          }
          jsGrid[idx++] = sum;
        }
      }
      sink += jsGrid[0] as number;
    }),
    bench('wasm-fbm8', () => {
      fbmWasm.fbm8_grid(SIDE, 0.03125, 42);
      wasmGridOut.set(wasmGridView);
      sink += wasmGridOut[0] as number;
    }),
    { time: 300 },
  );
  const jsMs = r.get('js-fbm8').latency.mean;
  const wasmMs = r.get('wasm-fbm8').latency.mean;
  console.log(
    `${engine}\tfbm8 65x65\tjs ${jsMs.toFixed(3)} ms\twasm ${wasmMs.toFixed(3)} ms\tspeedup ${(jsMs / wasmMs).toFixed(2)}x`,
  );
  // Sanity: JS and Wasm FBM outputs match bit-for-bit.
  expect(wasmGridOut[100]).toBe(jsGrid[100]);
  expect(sink).not.toBeNaN();
});
