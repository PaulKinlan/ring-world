// A made-up patch for tests and the workbench: rolling hills, a lake, some cloud. Render
// may not import worldgen, so nothing here comes from the world function.
import { ARCH_TELESCOPE_PATCH_SIZE, type ArchTelescopePatchInput } from './types.ts';

const TILE_M = 64;

export interface TestPatchOptions {
  /** Metres round the ring of the patch's middle. */
  readonly centreAbsS: number;
  readonly centreU: number;
  readonly stepM: number;
  readonly circumferenceM: number;
  /** Linear albedo of the land, 0 to 1. Default green-brown country. */
  readonly land?: readonly [number, number, number];
  /** Cloud cover 0 to 1 over the whole patch. Default: a bank over one corner. */
  readonly cloud?: number;
  /** Half the ring's width; texels past it are off the ring. Default: none are. */
  readonly halfWidthM?: number;
  /** Texels each way. Default 128, as a worldgen `TelescopePatch`. */
  readonly size?: number;
}

export function makeTestPatch(opts: TestPatchOptions): ArchTelescopePatchInput {
  const N = opts.size ?? ARCH_TELESCOPE_PATCH_SIZE;
  const step = opts.stepM;
  const circ = opts.circumferenceM;
  const originAbs = (((opts.centreAbsS - (N / 2) * step) % circ) + circ) % circ;
  const ts0 = Math.floor(originAbs / TILE_M);
  const originU = opts.centreU - (N / 2) * step;
  const heights = new Float32Array(N * N);
  const albedo = new Uint8Array(N * N * 4);
  const cloud = new Uint8Array(N * N);
  const cover = new Uint8Array(N * N);
  const land = opts.land ?? [0.22, 0.3, 0.12];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const k = j * N + i;
      const x = i / N;
      const y = j / N;
      const hills =
        Math.sin(x * 9.1 + 0.3) * Math.cos(y * 7.3) * 0.5 + Math.sin((x + y) * 21) * 0.18 + 0.25;
      const lake = (x - 0.62) * (x - 0.62) + (y - 0.4) * (y - 0.4) < 0.018;
      const h = lake ? 0 : Math.max(0, hills) * 40 * step;
      heights[k] = h;
      const onRing =
        opts.halfWidthM === undefined || Math.abs(originU + j * step) <= opts.halfWidthM;
      cover[k] = onRing ? (lake ? 2 : 6) : 0;
      const o = k * 4;
      const rgb = lake ? [0.02, 0.05, 0.09] : land;
      albedo[o] = Math.round((rgb[0] as number) * 255);
      albedo[o + 1] = Math.round((rgb[1] as number) * 255);
      albedo[o + 2] = Math.round((rgb[2] as number) * 255);
      albedo[o + 3] = lake ? 255 : 0;
      const bank = Math.max(0, 1 - Math.hypot(x - 0.2, y - 0.8) * 3.2);
      cloud[k] = Math.round(255 * (opts.cloud ?? bank));
    }
  }
  return {
    tilesAround0: circ / TILE_M,
    stepM: step,
    ...(opts.size === undefined ? {} : { size: N }),
    origin: { ts0, s: originAbs - ts0 * TILE_M, u: originU },
    heights,
    albedo,
    cloud,
    cover,
  };
}
