// Terrain heights from a function, laid out the way the terrain pass lays out its tiles,
// for the shadow workbench and tests: they need ground of a known shape (a ridge whose
// shadow can be worked out exactly) without running world generation.
import { floorMod, TILE_BASE_M, TILE_HEIGHT_SAMPLES, TILE_QUADS } from '@arcward/core';
import type { ShadowTerrainSource } from './heightfield.ts';

/** Ground height in metres at an absolute distance along the ring and a distance across it. */
export type GroundFn = (absS: number, u: number) => number;

export class FunctionTerrainSource implements ShadowTerrainSource {
  readonly heightView: GPUTextureView;
  readonly generation = 1;
  readonly #device: GPUDevice;
  readonly #texture: GPUTexture;
  readonly #ground: GroundFn;
  readonly #circumferenceM: number;
  readonly #capacity: number;
  readonly #layers = new Map<string, number>();
  readonly #scratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);

  constructor(device: GPUDevice, ground: GroundFn, circumferenceM: number, capacity = 192) {
    this.#device = device;
    this.#ground = ground;
    this.#circumferenceM = circumferenceM;
    this.#capacity = capacity;
    this.#texture = device.createTexture({
      label: 'function terrain heights',
      size: {
        width: TILE_HEIGHT_SAMPLES,
        height: TILE_HEIGHT_SAMPLES,
        depthOrArrayLayers: capacity,
      },
      format: 'r32float',
      usage:
        typeof GPUTextureUsage !== 'undefined'
          ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
          : 0x04 | 0x02,
    });
    this.heightView = this.#texture.createView({ dimension: '2d-array' });
  }

  /** How many tiles are resident. */
  get size(): number {
    return this.#layers.size;
  }

  readonly layerOf = (level: number, ts: number, tu: number): number =>
    this.#layers.get(`${level}/${ts}/${tu}`) ?? -1;

  /** Makes one tile resident. `ts` may be outside the ring: it is wrapped. */
  add(level: number, ts: number, tu: number): number {
    const edge = TILE_BASE_M * 2 ** level;
    const around = this.#circumferenceM / edge;
    const wrapped = floorMod(ts, around);
    const key = `${level}/${wrapped}/${tu}`;
    const have = this.#layers.get(key);
    if (have !== undefined) return have;
    const layer = this.#layers.size;
    if (layer >= this.#capacity)
      throw new Error(`FunctionTerrainSource is full (${this.#capacity})`);
    const step = edge / TILE_QUADS;
    const h = this.#scratch;
    // Sample (1, 1) is the tile corner; x runs along s, y across u.
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      const u = tu * edge + (gy - 1) * step;
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        h[gy * TILE_HEIGHT_SAMPLES + gx] = this.#ground(wrapped * edge + (gx - 1) * step, u);
      }
    }
    this.#device.queue.writeTexture(
      { texture: this.#texture, origin: { x: 0, y: 0, z: layer } },
      h.buffer,
      {
        offset: h.byteOffset,
        bytesPerRow: TILE_HEIGHT_SAMPLES * 4,
        rowsPerImage: TILE_HEIGHT_SAMPLES,
      },
      { width: TILE_HEIGHT_SAMPLES, height: TILE_HEIGHT_SAMPLES, depthOrArrayLayers: 1 },
    );
    this.#layers.set(key, layer);
    return layer;
  }

  /** Makes every tile of a level that touches a square resident. Positions are absolute metres. */
  addSquare(level: number, centreS: number, centreU: number, halfM: number): void {
    const edge = TILE_BASE_M * 2 ** level;
    for (let tu = Math.floor((centreU - halfM) / edge); tu * edge < centreU + halfM; tu++) {
      for (let ts = Math.floor((centreS - halfM) / edge); ts * edge < centreS + halfM; ts++) {
        this.add(level, ts, tu);
      }
    }
  }

  destroy(): void {
    this.#texture.destroy();
  }
}
