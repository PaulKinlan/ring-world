// Procedural meshes: a dome-crowned giant tree (Redwold) at two levels of detail, and a rock.
// Vertex layout: position xyz, normal xyz, attr (material, ambient occlusion). 8 floats.

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function icosphere(sub) {
  const t = (1 + Math.sqrt(5)) / 2;
  let v = [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]]
    .map(p => { const l = Math.hypot(...p); return p.map(x => x / l); });
  let f = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  for (let s = 0; s < sub; s++) {
    const cache = new Map();
    const mid = (a, b) => {
      const k = a < b ? a + ',' + b : b + ',' + a;
      if (cache.has(k)) return cache.get(k);
      const p = v[a].map((x, i) => (x + v[b][i]) / 2);
      const l = Math.hypot(...p);
      v.push(p.map(x => x / l));
      cache.set(k, v.length - 1);
      return v.length - 1;
    };
    const nf = [];
    for (const [a, b, c] of f) {
      const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a);
      nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]);
    }
    f = nf;
  }
  return { v, f };
}

// smooth 3D value noise for lumpy shapes
function noise3(x, y, z, seed) {
  const h = (i, j, k) => {
    let n = (i * 374761393 + j * 668265263 + k * 2147483647 + seed * 974711) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  };
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const s = t => t * t * (3 - 2 * t);
  const u = s(xf), v = s(yf), w = s(zf);
  const l = (a, b, t) => a + (b - a) * t;
  return l(
    l(l(h(xi, yi, zi), h(xi + 1, yi, zi), u), l(h(xi, yi + 1, zi), h(xi + 1, yi + 1, zi), u), v),
    l(l(h(xi, yi, zi + 1), h(xi + 1, yi, zi + 1), u), l(h(xi, yi + 1, zi + 1), h(xi + 1, yi + 1, zi + 1), u), v), w);
}

class Builder {
  constructor() { this.v = []; this.i = []; }
  vert(p, n, mat, ao) { this.v.push(p[0], p[1], p[2], n[0], n[1], n[2], mat, ao); return this.v.length / 8 - 1; }
  tri(a, b, c) { this.i.push(a, b, c); }
  build() { return { vertices: new Float32Array(this.v), indices: new Uint32Array(this.i) }; }
}

function addBlob(B, cx, cy, cz, rx, ry, rz, sub, seed, domeC, aoFn) {
  const { v, f } = icosphere(sub);
  const base = B.v.length / 8;
  const pos = v.map(([x, y, z]) => {
    const n = noise3(x * 2.2 + cx, y * 2.2 + cy, z * 2.2 + cz, seed);
    const r = 0.8 + 0.4 * n;
    return [cx + x * rx * r, cy + y * ry * r, cz + z * rz * r];
  });
  // face normals accumulated, then blended with the canopy's overall dome normal
  const nrm = pos.map(() => [0, 0, 0]);
  for (const [a, b, c] of f) {
    const e1 = pos[b].map((x, i) => x - pos[a][i]);
    const e2 = pos[c].map((x, i) => x - pos[a][i]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const k of [a, b, c]) for (let i = 0; i < 3; i++) nrm[k][i] += n[i];
  }
  pos.forEach((p, k) => {
    const n = nrm[k]; const l = Math.hypot(...n);
    const nx = l > 1e-8 ? n[0] / l : 0;
    const ny = l > 1e-8 ? n[1] / l : 1;
    const nz = l > 1e-8 ? n[2] / l : 0;
    const d = [p[0] - domeC[0], (p[1] - domeC[1]) * 1.6, p[2] - domeC[2]];
    const dl = Math.hypot(...d);
    const dx = dl > 1e-8 ? d[0] / dl : 0;
    const dy = dl > 1e-8 ? d[1] / dl : 1;
    const dz = dl > 1e-8 ? d[2] / dl : 0;
    const nn = [nx * 0.45 + dx * 0.55, ny * 0.45 + dy * 0.55, nz * 0.45 + dz * 0.55];
    const nl = Math.hypot(...nn);
    B.vert(p, nl > 1e-8 ? nn.map(x => x / nl) : [0, 1, 0], 1, aoFn(p));
  });
  for (const [a, b, c] of f) B.tri(base + a, base + b, base + c);
}

export function makeTree(lod, seed = 7) {
  const safeSeed = Number.isFinite(seed) ? Math.trunc(seed) : 7;
  const B = new Builder();
  const rnd = mulberry(safeSeed);
  const H = 21;                               // trunk height (m) at scale 1
  const sides = lod === 0 ? 14 : 7;
  const rings = lod === 0 ? 14 : 6;
  const lean = [0.6, 0, -0.3];
  const trunkAt = t => {
    const bend = Math.sin(t * 2.4) * 0.5;
    return [lean[0] * t * t + bend * 0.3, t * H, lean[2] * t * t + bend * 0.2];
  };
  // trunk with flared roots
  const ringStart = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const c = trunkAt(t);
    const rad = 0.55 * (1 - t * 0.55) + 1.4 * Math.exp(-t * 14);
    ringStart.push(B.v.length / 8);
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const flare = 1 + 0.5 * Math.exp(-t * 10) * Math.max(0, Math.sin(a * 5 + safeSeed));
      const x = Math.cos(a), z = Math.sin(a);
      const rr = rad * flare;
      const nl = Math.hypot(x, 0.15, z);
      B.vert([c[0] + x * rr, c[1] - (t === 0 ? 1.0 : 0), c[2] + z * rr], [x / nl, 0.15 / nl, z / nl], 0, 0.35 + 0.65 * t);
    }
  }
  for (let r = 0; r < rings; r++) {
    for (let s = 0; s < sides; s++) {
      const a = ringStart[r] + s, b = ringStart[r] + s + 1, c = ringStart[r + 1] + s, d = ringStart[r + 1] + s + 1;
      B.tri(a, c, b); B.tri(b, c, d);
    }
  }
  // a few limbs that hold the dome up
  const top = trunkAt(1);
  const limbs = lod === 0 ? 6 : 4;
  const limbTips = [];
  for (let k = 0; k < limbs; k++) {
    const a = (k / limbs) * Math.PI * 2 + rnd() * 0.6;
    const from = trunkAt(0.72 + rnd() * 0.15);
    const len = 4 + rnd() * 3;
    const to = [from[0] + Math.cos(a) * len, from[1] + 3 + rnd() * 2.5, from[2] + Math.sin(a) * len];
    limbTips.push(to);
    const ls = lod === 0 ? 6 : 4;
    const base = B.v.length / 8;
    for (let e = 0; e < 2; e++) {
      const c = e === 0 ? from : to;
      const rad = e === 0 ? 0.32 : 0.12;
      for (let s = 0; s <= ls; s++) {
        const aa = (s / ls) * Math.PI * 2;
        const dir = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
        const dl = Math.hypot(...dir);
        const d = dl > 1e-8 ? dir.map(x => x / dl) : [0, 1, 0];
        const up = Math.abs(d[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0];
        const u = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]];
        const ul = Math.hypot(...u);
        if (ul > 1e-8) { u[0] /= ul; u[1] /= ul; u[2] /= ul; } else { u[0] = 1; u[1] = 0; u[2] = 0; }
        const w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
        const n = u.map((x, i) => x * Math.cos(aa) + w[i] * Math.sin(aa));
        B.vert(c.map((x, i) => x + n[i] * rad), n, 0, 0.6);
      }
    }
    for (let s = 0; s < ls; s++) {
      const a0 = base + s, a1 = base + s + 1, b0 = base + ls + 1 + s, b1 = base + ls + 2 + s;
      B.tri(a0, b0, a1); B.tri(a1, b0, b1);
    }
  }
  // the dome: overlapping lumpy blobs
  const domeC = [top[0], top[1] + 3.5, top[2]];
  const ao = p => {
    const dy = (p[1] - (domeC[1] - 3)) / 7;
    const dr = Math.hypot(p[0] - domeC[0], p[2] - domeC[2]) / 9;
    return Math.min(1, Math.max(0.2, 0.25 + dy * 0.55 + dr * 0.35));
  };
  const sub = lod === 0 ? 2 : 1;
  addBlob(B, domeC[0], domeC[1] + 1.5, domeC[2], 7.5, 3.6, 7.5, sub + (lod === 0 ? 1 : 0), safeSeed, domeC, ao);
  const blobs = lod === 0 ? 11 : 6;
  for (let k = 0; k < blobs; k++) {
    const a = (k / blobs) * Math.PI * 2 + rnd() * 0.5;
    const r = 5 + rnd() * 3;
    const tip = limbTips[k % limbTips.length];
    const c = [domeC[0] + Math.cos(a) * r * 0.9, domeC[1] - 0.5 + rnd() * 2.5, domeC[2] + Math.sin(a) * r * 0.9];
    c[1] = Math.max(c[1], tip[1] - 0.5);
    const s = 2.6 + rnd() * 1.8;
    addBlob(B, c[0], c[1], c[2], s * 1.2, s * 0.75, s * 1.2, sub, safeSeed + k + 1, domeC, ao);
  }
  return B.build();
}

export function makeRock(seed = 3) {
  const safeSeed = Number.isFinite(seed) ? Math.trunc(seed) : 3;
  const B = new Builder();
  const { v, f } = icosphere(2);
  const pos = v.map(([x, y, z]) => {
    let n = 0;
    n += noise3(x * 1.5 + 9, y * 1.5, z * 1.5, safeSeed) * 0.6;
    n += noise3(x * 4, y * 4, z * 4 + 3, safeSeed) * 0.25;
    const r = 0.7 + n;
    // flatten into a slab with sharp-ish planes
    return [x * r * 1.2, Math.max(y * r * 0.65, -0.3), z * r];
  });
  const nrm = pos.map(() => [0, 0, 0]);
  for (const [a, b, c] of f) {
    const e1 = pos[b].map((x, i) => x - pos[a][i]);
    const e2 = pos[c].map((x, i) => x - pos[a][i]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const k of [a, b, c]) for (let i = 0; i < 3; i++) nrm[k][i] += n[i];
  }
  pos.forEach((p, k) => {
    const n = nrm[k]; const l = Math.hypot(...n);
    B.vert(p, l > 1e-8 ? n.map(x => x / l) : [0, 1, 0], 2, Math.min(1, 0.45 + (p[1] + 0.3) * 0.8));
  });
  for (const [a, b, c] of f) B.tri(a, b, c);
  return B.build();
}
