// Shared static SoA interfaces & spatial buffer allocator for `artifacts/wasm`.

/** Maximum artifacts processed per single WASM kernel invocation (fits in static 1-page memory). */
export const ARTIFACT_KERNEL_MAX_BATCH = 256;

export interface ArtifactsKernelExports {
  readonly memory: WebAssembly.Memory;
  advect_uniform_batch(
    count: number,
    circumferenceM: number,
    halfW: number,
    hDt: number,
    substeps: number,
    flowS: number,
    flowU: number,
    surfaceM: number,
    isSurface: number,
    isSea: number,
    depthM: number,
  ): number;
  scan_visible(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    circumferenceM: number,
    simTimeS: number,
    bottleRangeM: number,
    chimeRangeM: number,
    weatheringWindowS: number,
  ): number;
  scan_audible_chimes(
    count: number,
    origTs0: number,
    origS: number,
    origU: number,
    origH: number,
    circumferenceM: number,
    rx: number,
    ry: number,
    audibleRangeM: number,
  ): number;
}

export interface ArtifactsWasmInstance {
  readonly exports: ArtifactsKernelExports;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly auxA: Float64Array;
  readonly lastSimS: Float64Array;
  readonly auxI: Int32Array;
  readonly state: Int32Array;
  readonly outIndex: Int32Array;
  readonly outDistM: Float64Array;
  readonly outPatina: Float64Array;
  readonly outGain: Float64Array;
  readonly outPan: Float64Array;
}

/** Dense SoA spatial buffer owned by `RingArtifactLog` for zero-copy cached scans. */
export interface ArtifactSpatialBuffer {
  count: number;
  version: number;
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly createdSimS: Float64Array;
  readonly kind: Int32Array;
}

export interface ArtifactVisibleScanResult {
  readonly count: number;
  readonly indices: Int32Array;
  readonly distancesM: Float64Array;
  readonly patinas: Float64Array;
}

export interface AudibleChimeScanResult {
  readonly count: number;
  readonly indices: Int32Array;
  readonly distancesM: Float64Array;
  readonly gains: Float64Array;
  readonly pans: Float64Array;
}

/** Allocates a dense SoA spatial buffer with capacity `cap` (clamped to `ARTIFACT_KERNEL_MAX_BATCH`). */
export function createArtifactSpatialBuffer(
  cap = ARTIFACT_KERNEL_MAX_BATCH,
): ArtifactSpatialBuffer {
  const n = Math.max(1, Math.min(ARTIFACT_KERNEL_MAX_BATCH, Math.floor(cap)));
  return {
    count: 0,
    version: 0,
    ts0: new Float64Array(n),
    s: new Float64Array(n),
    u: new Float64Array(n),
    h: new Float64Array(n),
    createdSimS: new Float64Array(n),
    kind: new Int32Array(n),
  };
}
