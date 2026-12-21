import type { DensityChunkView } from '../digging/types.ts';

export function enabled(search: string) {
  const flags = new URLSearchParams(search).get('flags')?.split(',') ?? [];
  return flags.includes('density-patch') && !flags.includes('no-density-patch');
}

export function quantiles(samples: number[]) {
  if (!samples.length) return null;
  samples.sort((a, b) => a - b);
  return [0.5, 0.95].map((p) => samples[Math.ceil(samples.length * p) - 1]);
}

// Synthetic metre grid v1, centred on the orbital workbench origin. Two ghost samples
// each side let both extractors traverse the same half-open cells at either LOD.
export function field(cut: boolean, subsample: 1 | 2): DensityChunkView {
  const size = 36;
  const sdf = new Float32Array(size ** 3);
  for (let u = -2; u < 34; u++)
    for (let s = -2; s < 34; s++) {
      const ridge = Math.max(0, 1 - ((s - 16) / 6) ** 2);
      const height = 5.3 + ridge * (12 + 1.6 * Math.sin(u * 0.53)) + 0.32 * Math.cos(s + u * 0.4);
      const bore = u - 16; // horizontal distance to tunnel axis
      for (let h = -2; h < 34; h++) {
        const rib = Math.min(0.5 - Math.abs(u - 25), 4.5 - Math.abs(s - 16), 22.5 - h);
        const rock = Math.max(height - h, rib);
        sdf[((h + 2) * size + u + 2) * size + s + 2] = cut
          ? Math.min(rock, Math.hypot(bore, h - 9) - 3.6)
          : rock;
      }
    }
  return { size, pad: 2, subsample, sdf, material: new Uint8Array(sdf.length).fill(1) };
}

// Standalone crossing extractor: no adjacency table or triangles. The centroid of
// linear edge roots matches Surface Nets; orient the disc by the outward gradient.
export function splats(chunk: DensityChunkView) {
  const { size: n, sdf, pad = 1, subsample: d = 1 } = chunk;
  const end = n - pad;
  const offsets = [
    0,
    d,
    n * d,
    n * d + d,
    n * n * d,
    n * n * d + d,
    n * n * d + n * d,
    n * n * d + n * d + d,
  ];
  const points = new Float32Array(6 * ((end - pad) / d + 1) ** 3);
  let cursor = 0;
  const v = new Float32Array(8);
  for (let z = pad - d; z < end; z += d)
    for (let y = pad - d; y < end; y += d)
      for (let x = pad - d; x < end; x += d) {
        const base = (z * n + y) * n + x;
        let mask = 0;
        for (let k = 0; k < 8; k++) {
          const value = sdf[base + (offsets[k] ?? 0)] ?? 0;
          v[k] = value;
          if (value >= 0) mask |= 1 << k;
        }
        if (mask === 0 || mask === 255) continue;
        let a = 0,
          b = 0,
          c = 0,
          count = 0;
        for (let i = 0; i < 8; i++)
          for (let axis = 1; axis <= 4; axis *= 2) {
            if (i & axis) continue;
            const j = i | axis;
            if (!(((mask >> i) ^ (mask >> j)) & 1)) continue;
            const start = v[i] ?? 0;
            const t = start / (start - (v[j] ?? 0));
            a += (i & 1) + (axis === 1 ? t : 0);
            b += ((i >> 1) & 1) + (axis === 2 ? t : 0);
            c += (i >> 2) + (axis === 4 ? t : 0);
            count++;
          }
        a /= count;
        b /= count;
        c /= count;
        let nx = 0,
          ny = 0,
          nz = 0;
        for (const [k, value] of v.entries()) {
          const wx = k & 1 ? a : 1 - a,
            wy = k & 2 ? b : 1 - b,
            wz = k & 4 ? c : 1 - c;
          nx += value * (k & 1 ? -1 : 1) * wy * wz;
          ny += value * (k & 2 ? -1 : 1) * wx * wz;
          nz += value * (k & 4 ? -1 : 1) * wx * wy;
        }
        const len = Math.hypot(nx, ny, nz);
        points[cursor++] = x - pad + d * a;
        points[cursor++] = y - pad + d * b;
        points[cursor++] = z - pad + d * c;
        points[cursor++] = len ? nx / len : 0;
        points[cursor++] = len ? ny / len : 0;
        points[cursor++] = len ? nz / len : 1;
      }
  return points.subarray(0, cursor);
}
