export interface Pass2NoiseDualKernel {
  readonly inX: Float64Array;
  readonly inY: Float64Array;
  readonly inBuilder: Float64Array;
  readonly ptTer: Uint8Array;
  readonly inBands: Float64Array;
  readonly inRim: Float64Array;
  readonly inAmp: Float64Array;
  readonly inRidgeW: Float64Array;
  readonly outBaseH: Float64Array;
  readonly inTerDelta: Float64Array;
  readonly setSeeds: (sFbm: number, sRidged: number) => void;
  readonly beginTile: (x0: number, y0: number) => void;
  readonly evalAndCombine: (
    n: number,
    pxLocal: number,
    builderSeaOffset: number,
    anyTerrace: number,
    noWrap: number,
  ) => void;
  readonly finishTerrace: (n: number) => void;
  seedsReady: boolean;
  fbmSeed: number;
  ridgedSeed: number;
}

export interface Pass2NoiseV2Kernel {
  readonly inX: Float64Array;
  readonly inY: Float64Array;
  readonly inBuilder: Float64Array;
  readonly inBands: Float64Array;
  readonly inRim: Float64Array;
  readonly inAmp: Float64Array;
  readonly inRidgeW: Float64Array;
  readonly outBaseH: Float64Array;
  readonly setSeeds: (sFbm: number, sRidged: number) => void;
  readonly beginTile: (x0: number, y0: number) => void;
  readonly evalPreTerrace: (
    n: number,
    pxLocal: number,
    builderSeaOffset: number,
    noWrap: number,
  ) => void;
  readonly evalFineAndFinish: (n: number, pxLocal: number, noWrap: number) => void;
  seedsReady: boolean;
  fbmSeed: number;
  ridgedSeed: number;
}

// Shared kernel interface and lazy pure-TS base64 decoder for Pass-2 batch WAT/WASM placement.
export interface Pass2BatchKernel {
  readonly prepF64: Float64Array;
  readonly prepF32: Float32Array;
  readonly prepI32: Int32Array;
  readonly prepU16: Uint16Array;
  readonly prepU8: Uint8Array;
  readonly prepCandDs: Float32Array;
  readonly prepCandDu: Float32Array;
  readonly prepCandCell: Uint16Array;
  readonly prepSpatialOrd: Int32Array;
  readonly prepSurvIn: Int32Array;
  readonly prepSRowBands: Float64Array;
  readonly prepSUAbs: Float64Array;
  readonly prepPtXL: Float64Array;
  readonly prepPtYL: Float64Array;
  readonly prepPtXB: Float64Array;
  readonly prepPtYB: Float64Array;
  readonly prepPtPhase: Float64Array;
  readonly prepPtBands: Float64Array;
  readonly prepPtRim: Float64Array;
  readonly prepPtAmp: Float64Array;
  readonly prepPtRidgeW: Float64Array;
  readonly prepPtSAbs: Float64Array;
  readonly prepPtU: Float64Array;
  readonly prepPtTerFlag: Uint8Array;
  readonly prepPtTerCount: Uint8Array;
  readonly prepPtRidgedIdx: Int32Array;
  readonly prepPtTerW: Float64Array;
  readonly prepPtTerStep: Float64Array;
  readonly prepareCenter: (n: number) => void;
  readonly prepareDx: (s1: number) => void;
  readonly prepareDy: (s2: number) => void;

  readonly singleF64: Float64Array;
  readonly singleInX: Float64Array;
  readonly singleInY: Float64Array;
  readonly singleInXB: Float64Array;
  readonly singleInYB: Float64Array;
  readonly singleOutBuilder: Float64Array;
  readonly singlePtTer: Uint8Array;
  readonly singleRidgedIdx: Int32Array;
  readonly singleInBands: Float64Array;
  readonly singleInRim: Float64Array;
  readonly singleInAmp: Float64Array;
  readonly singleInRidgeW: Float64Array;
  readonly singleOutBaseH: Float64Array;
  readonly singleInTerDelta: Float64Array;
  readonly singleSetSeeds: (sBuilder: number, sFbm: number, sRidged: number) => void;
  readonly singleBeginTile: (x0: number, y0: number) => void;
  readonly evalBuilder: (n: number, pxBuilder: number, noWrap: number) => void;
  readonly singleEvalAndCombine: (
    n: number,
    pxLocal: number,
    pxBuilder: number,
    builderSeaOffset: number,
    nRidged: number,
    anyTerrace: number,
    noWrap: number,
  ) => void;
  readonly singleFinishTerrace: (n: number) => void;

  dual: Pass2NoiseDualKernel | null;
  v2: Pass2NoiseV2Kernel | null;

  readonly gullyF64: Float64Array;
  readonly gullyI32: Int32Array;
  readonly gullyInBaseH: Float64Array;
  readonly gullyInSAbs: Float64Array;
  readonly gullyInU: Float64Array;
  readonly gullyOutSurfM: Float64Array;
  readonly gullySurvIn: Int32Array;
  readonly applyCarveCenter: (n: number) => void;
  readonly applyCarvePairs: (sCount: number) => void;

  readonly filtF64: Float64Array;
  readonly filtF32: Float32Array;
  readonly filtI32: Int32Array;
  readonly filtU32: Uint32Array;
  readonly filtU16: Uint16Array;
  readonly filtCandDs: Float32Array;
  readonly filtCandDu: Float32Array;
  readonly filtCandUAccept: Float64Array;
  readonly filtCandPreW: Float64Array;
  readonly filtCandPreCov: Float64Array;
  readonly filtCandSp: Int32Array;
  readonly filtCandRank: Uint32Array;
  readonly filtCandCell: Uint16Array;
  readonly filtCandCellLo: Int32Array;
  readonly filtSpatialOrd: Int32Array;
  readonly filtSUAbs: Float64Array;
  readonly filtSSurfM: Float64Array;
  readonly filtSurv1: Int32Array;
  readonly filtSurv2: Int32Array;
  readonly filtPtH: Float64Array;
  readonly filtCellHead: Int32Array;
  readonly filtOutInstances: Float32Array;
  readonly filterCenter: (n: number) => number;
  readonly filterDx: (s1: number) => number;
  readonly filterDyAndEmit: (s2: number, cap: number) => number;

  ringKey: string;
  builderSeed: number;
  fbmSeed: number;
  ridgedSeed: number;
}

export interface Pass2BatchModules {
  readonly prep: WebAssembly.Module;
  readonly single: WebAssembly.Module;
  readonly gully: WebAssembly.Module;
  readonly filt: WebAssembly.Module;
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
let b64Lut: Int16Array | null = null;

function getB64Lut(): Int16Array {
  if (b64Lut) return b64Lut;
  const lut = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_CHARS.length; i++) lut[B64_CHARS.charCodeAt(i)] = i;
  b64Lut = lut;
  return lut;
}

/** Pure-TS base64 decoder (`atob`/`Buffer`-free for browser, worker, and Node portability). */
export function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const lut = getB64Lut();
  const len = b64.length;
  let pad = 0;
  if (len > 0 && b64.charCodeAt(len - 1) === 61) pad++;
  if (len > 1 && b64.charCodeAt(len - 2) === 61) pad++;
  const out = new Uint8Array(new ArrayBuffer(((len * 3) >> 2) - pad));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = lut[b64.charCodeAt(i)] as number;
    const b = lut[b64.charCodeAt(i + 1)] as number;
    const c =
      i + 2 < len && b64.charCodeAt(i + 2) !== 61 ? (lut[b64.charCodeAt(i + 2)] as number) : 0;
    const d =
      i + 3 < len && b64.charCodeAt(i + 3) !== 61 ? (lut[b64.charCodeAt(i + 3)] as number) : 0;
    const bits = (a << 18) | (b << 12) | (c << 6) | d;
    if (o < out.length) out[o++] = (bits >> 16) & 0xff;
    if (o < out.length) out[o++] = (bits >> 8) & 0xff;
    if (o < out.length) out[o++] = bits & 0xff;
  }
  return out;
}
