// Branchless octahedral unit-normal encoding/decoding (Meyer et al. 2010 / Cigolle et al. 2014)
// for M1.5 G-buffer targets (`normalRoughness` rgba8unorm, `waterSurface` rgba8unorm).
// Maps unit normals in S^2 to [0, 1]^2 (ready for unorm packing) and back to unit normals.

export const OCTAHEDRAL_WGSL = /* wgsl */ `
fn octSignNotZero(v: vec2<f32>) -> vec2<f32> {
  return vec2<f32>(select(-1.0, 1.0, v.x >= 0.0), select(-1.0, 1.0, v.y >= 0.0));
}

// Encodes a unit normal into [0, 1]^2 suitable for rgba8unorm / rgba16float storage.
fn octEncode(n: vec3<f32>) -> vec2<f32> {
  let l1 = abs(n.x) + abs(n.y) + abs(n.z);
  if (!(l1 > 1e-12) || !(l1 <= 1e30)) {
    return vec2<f32>(0.5, 0.5);
  }
  let invL1 = 1.0 / l1;
  var p = n.xy * invL1;
  if (n.z < 0.0) {
    p = (vec2<f32>(1.0) - abs(p.yx)) * octSignNotZero(p);
  }
  return clamp(p * 0.5 + 0.5, vec2<f32>(0.0), vec2<f32>(1.0));
}

// Decodes an encoded [0, 1]^2 normal back to a unit vector in S^2.
fn octDecode(e: vec2<f32>) -> vec3<f32> {
  let f = e * 2.0 - 1.0;
  var n = vec3<f32>(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  let t = max(-n.z, 0.0);
  n.x += select(t, -t, n.x >= 0.0);
  n.y += select(t, -t, n.y >= 0.0);
  let len2 = dot(n, n);
  return select(
    vec3<f32>(0.0, 0.0, 1.0),
    n * inverseSqrt(max(len2, 1e-8)),
    (len2 > 1e-8) && (len2 <= 1e30),
  );
}
`;

function signNotZero(v: number): number {
  return v >= 0 ? 1 : -1;
}

/** Pure TypeScript mirror of `octEncode` in `OCTAHEDRAL_WGSL`. Returns `[ex, ey]` in `[0, 1]^2`. */
export function octEncode(nx: number, ny: number, nz: number): [number, number] {
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) return [0.5, 0.5];
  const l1 = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
  if (!Number.isFinite(l1) || !(l1 > 1e-12)) return [0.5, 0.5];
  const invL1 = 1 / l1;
  let px = nx * invL1;
  let py = ny * invL1;
  if (nz < 0) {
    const ox = (1 - Math.abs(py)) * signNotZero(px);
    const oy = (1 - Math.abs(px)) * signNotZero(py);
    px = ox;
    py = oy;
  }
  return [Math.max(0, Math.min(1, px * 0.5 + 0.5)), Math.max(0, Math.min(1, py * 0.5 + 0.5))];
}

/** Pure TypeScript mirror of `octDecode` in `OCTAHEDRAL_WGSL`. Returns a unit normal `[x, y, z]`. */
export function octDecode(ex: number, ey: number): [number, number, number] {
  if (!Number.isFinite(ex) || !Number.isFinite(ey)) return [0, 0, 1];
  const fx = ex * 2 - 1;
  const fy = ey * 2 - 1;
  let nx = fx;
  let ny = fy;
  const nz = 1 - Math.abs(fx) - Math.abs(fy);
  const t = Math.max(-nz, 0);
  nx += nx >= 0 ? -t : t;
  ny += ny >= 0 ? -t : t;
  const len = Math.hypot(nx, ny, nz);
  if (!Number.isFinite(len) || !(len > 1e-4)) return [0, 0, 1];
  const invLen = 1 / len;
  return [nx * invLen, ny * invLen, nz * invLen];
}
