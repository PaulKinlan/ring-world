// Octahedral unit-normal encoding, as `MODEL_VERTEX_LAYOUT.normalOct` stores it (snorm16x2).
// The +z hemisphere maps to the inner diamond, -z folds over to the corners. A shader decodes
// it the same way as `octDecode`:
//   let n = vec3f(e.xy, 1.0 - abs(e.x) - abs(e.y));
//   let t = max(-n.z, 0.0);
//   n.x += select(t, -t, n.x >= 0.0); n.y += select(t, -t, n.y >= 0.0);
//   return normalize(n);

const SNORM16_MAX = 32767;

function signNotZero(v: number): number {
  return v >= 0 ? 1 : -1;
}

function toSnorm16(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.round(Math.max(-1, Math.min(1, v)) * SNORM16_MAX);
}

/** Writes the octahedral encoding of unit vector (x, y, z) to `out[offset]`, `out[offset + 1]`. */
export function octEncode(x: number, y: number, z: number, out: Int16Array, offset: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    out[offset] = 0;
    out[offset + 1] = 0;
    return;
  }
  const l1 = Math.abs(x) + Math.abs(y) + Math.abs(z);
  let u = l1 > 0 && Number.isFinite(l1) ? x / l1 : 0;
  let v = l1 > 0 && Number.isFinite(l1) ? y / l1 : 0;
  if (z < 0) {
    const fu = (1 - Math.abs(v)) * signNotZero(u);
    const fv = (1 - Math.abs(u)) * signNotZero(v);
    u = fu;
    v = fv;
  }
  out[offset] = toSnorm16(u);
  out[offset + 1] = toSnorm16(v);
}

/** Decodes an snorm16x2 octahedral normal to a unit vector at `out[offset..offset + 2]`. */
export function octDecode(ex: number, ey: number, out: Float32Array, offset: number): void {
  let x = Number.isFinite(ex) ? Math.max(-1, Math.min(1, ex / SNORM16_MAX)) : 0;
  let y = Number.isFinite(ey) ? Math.max(-1, Math.min(1, ey / SNORM16_MAX)) : 0;
  const z = 1 - Math.abs(x) - Math.abs(y);
  const t = Math.max(-z, 0);
  x += x >= 0 ? -t : t;
  y += y >= 0 ? -t : t;
  const len = Math.hypot(x, y, z) || 1;
  out[offset] = x / len;
  out[offset + 1] = y / len;
  out[offset + 2] = z / len;
}
