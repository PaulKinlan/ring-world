// TypeScript fallback for fine sub-lattice 1-cell halo CSR segment buckets and 2x2 lakeNear mask.
export const FINE_BUCKET_PAD = 1;
const EMPTY_I32 = new Int32Array(0);

export function buildFineBucketsAndLakeNearFallback(
  nx: number,
  ny: number,
  count: number,
  cellM: number,
  ax: Float64Array,
  ay: Float64Array,
  bx: Float64Array,
  by: Float64Array,
  reach: Float64Array,
  lakeIndex: Uint16Array,
): { bucketStart: Int32Array; bucketItems: Int32Array; lakeNear: Uint8Array } {
  const bnx = nx + 2 * FINE_BUCKET_PAD;
  const bny = ny + 2 * FINE_BUCKET_PAD;
  const bn = bnx * bny;
  let bucketStart: Int32Array;
  let bucketItems: Int32Array;

  if (count === 0) {
    bucketStart = new Int32Array(bn + 1);
    bucketItems = EMPTY_I32;
  } else {
    const counts = new Int32Array(bn + 1);
    const rg = [0, 0, 0, 0];
    const cellRange = (i: number): void => {
      const r = reach[i] as number;
      const x0 = Math.min(ax[i] as number, bx[i] as number) - r;
      const x1 = Math.max(ax[i] as number, bx[i] as number) + r;
      const y0 = Math.min(ay[i] as number, by[i] as number) - r;
      const y1 = Math.max(ay[i] as number, by[i] as number) + r;
      if (
        !Number.isFinite(x0) ||
        !Number.isFinite(x1) ||
        !Number.isFinite(y0) ||
        !Number.isFinite(y1)
      ) {
        rg[0] = 1;
        rg[1] = 0;
        rg[2] = 1;
        rg[3] = 0;
        return;
      }
      rg[0] = Math.max(-FINE_BUCKET_PAD, Math.floor(x0 / cellM));
      rg[1] = Math.min(nx - 1 + FINE_BUCKET_PAD, Math.floor(x1 / cellM));
      rg[2] = Math.max(-FINE_BUCKET_PAD, Math.floor(y0 / cellM));
      rg[3] = Math.min(ny - 1 + FINE_BUCKET_PAD, Math.floor(y1 / cellM));
    };
    for (let i = 0; i < count; i++) {
      cellRange(i);
      for (let j = rg[2] as number; j <= (rg[3] as number); j++) {
        for (let k = rg[0] as number; k <= (rg[1] as number); k++) {
          const at = (j + FINE_BUCKET_PAD) * bnx + (k + FINE_BUCKET_PAD) + 1;
          counts[at] = (counts[at] as number) + 1;
        }
      }
    }
    for (let k = 0; k < bn; k++) {
      counts[k + 1] = (counts[k + 1] as number) + (counts[k] as number);
    }
    bucketStart = counts.slice();
    const fill = counts.slice();
    bucketItems = new Int32Array(counts[bn] as number);
    for (let i = 0; i < count; i++) {
      cellRange(i);
      for (let j = rg[2] as number; j <= (rg[3] as number); j++) {
        for (let k = rg[0] as number; k <= (rg[1] as number); k++) {
          const cell = (j + FINE_BUCKET_PAD) * bnx + (k + FINE_BUCKET_PAD);
          bucketItems[fill[cell] as number] = i;
          fill[cell] = (fill[cell] as number) + 1;
        }
      }
    }
  }

  const lakeNear = new Uint8Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let any = false;
      for (let dj = 0; dj <= 1 && !any; dj++) {
        for (let di = 0; di <= 1; di++) {
          const ii = i + di;
          const jj = j + dj;
          if (ii < nx && jj < ny && lakeIndex[jj * nx + ii] !== 0xffff) {
            any = true;
            break;
          }
        }
      }
      lakeNear[j * nx + i] = any ? 1 : 0;
    }
  }
  return { bucketStart, bucketItems, lakeNear };
}
