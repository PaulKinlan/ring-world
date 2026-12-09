// Lazy synchronous WebAssembly runtime for plant placement noise (`#1087`, `Refs #1039`).
// Module is strictly <= 4,096 bytes so `new WebAssembly.Module` compiles synchronously on
// browser main threads, Web Workers, and Node; gracefully returns `null` (falling back to TS)
// in environments such as Cloudflare `workerd` that disallow dynamic `WebAssembly.Module`.
import { dcos, dsin } from '@arcward/detmath';
import { PLACEMENT_NOISE_WASM_B64 } from './bytes.ts';

interface PlacementNoiseExports {
  readonly mem: WebAssembly.Memory;
  set_ring_seeds(builder: number, fbm: number, ridged: number, cover: number): void;
  set_clump_seed(clump: number): void;
  eval_cover(x: number, y: number, px: number): number;
  eval_clump(x: number, y: number, px: number): number;
  eval_center(
    xL: number,
    yL: number,
    xB: number,
    yB: number,
    localPx: number,
    builderPx: number,
    doRidged: number,
    terrace: number,
  ): void;
  eval_dx_pair(
    xLP: number,
    xLM: number,
    xBP: number,
    xBM: number,
    localPx: number,
    builderPx: number,
    doRidged: number,
    terrace: number,
  ): void;
  eval_dy_pair(
    yLP: number,
    yLM: number,
    yBP: number,
    yBM: number,
    doRidged: number,
    terrace: number,
  ): void;
}

export interface PlacementNoiseKernel {
  readonly out: Float64Array;
  ensureRingSeeds(builder: number, fbm: number, ridged: number, cover: number): void;
  ensureClumpSeed(clump: number): void;
  evalCover(x: number, y: number, px: number): number;
  evalClump(x: number, y: number, px: number): number;
  evalCenter(
    xL: number,
    yL: number,
    xB: number,
    yB: number,
    localPx: number,
    builderPx: number,
    doRidged: number,
    terrace: number,
  ): void;
  evalDxPair(
    xLP: number,
    xLM: number,
    xBP: number,
    xBM: number,
    localPx: number,
    builderPx: number,
    doRidged: number,
    terrace: number,
  ): void;
  evalDyPair(
    yLP: number,
    yLM: number,
    yBP: number,
    yBM: number,
    doRidged: number,
    terrace: number,
  ): void;
}

const GRADIENTS = 256;
const GRAD_LENGTH = Math.SQRT2;
const OUT_OFFSET_BYTES = 4352;

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

let cached: PlacementNoiseKernel | null | undefined;

/** Returns the compiled WASM placement noise kernel, or `null` if unavailable (TS fallback). */
export function getPlacementNoiseKernel(): PlacementNoiseKernel | null {
  if (cached !== undefined) return cached;
  try {
    const bytes = decodeBase64(PLACEMENT_NOISE_WASM_B64);
    const mod = new WebAssembly.Module(bytes);
    const inst = new WebAssembly.Instance(mod);
    const exp = inst.exports as unknown as PlacementNoiseExports;

    // Populate GX[0..255] and GY[0..255] identically to `@arcward/noise` `lattice.ts`.
    const gx = new Float64Array(exp.mem.buffer, 0, GRADIENTS);
    const gy = new Float64Array(exp.mem.buffer, 2048, GRADIENTS);
    for (let i = 0; i < GRADIENTS; i++) {
      const a = (i * 2 * Math.PI) / GRADIENTS;
      gx[i] = dcos(a) * GRAD_LENGTH;
      gy[i] = dsin(a) * GRAD_LENGTH;
    }

    const out = new Float64Array(exp.mem.buffer, OUT_OFFSET_BYTES, 16);
    let ringReady = false;
    let lastBuilder = 0;
    let lastFbm = 0;
    let lastRidged = 0;
    let lastCover = 0;
    let clumpReady = false;
    let lastClump = 0;

    cached = {
      out,
      ensureRingSeeds(builder, fbm, ridged, cover) {
        const b = builder | 0;
        const f = fbm | 0;
        const r = ridged | 0;
        const c = cover | 0;
        if (
          ringReady &&
          b === lastBuilder &&
          f === lastFbm &&
          r === lastRidged &&
          c === lastCover
        ) {
          return;
        }
        exp.set_ring_seeds(b, f, r, c);
        lastBuilder = b;
        lastFbm = f;
        lastRidged = r;
        lastCover = c;
        ringReady = true;
      },
      ensureClumpSeed(clump) {
        const c = clump | 0;
        if (clumpReady && c === lastClump) return;
        exp.set_clump_seed(c);
        lastClump = c;
        clumpReady = true;
      },
      evalCover: exp.eval_cover,
      evalClump: exp.eval_clump,
      evalCenter: exp.eval_center,
      evalDxPair: exp.eval_dx_pair,
      evalDyPair: exp.eval_dy_pair,
    };
  } catch {
    cached = null;
  }
  return cached;
}
