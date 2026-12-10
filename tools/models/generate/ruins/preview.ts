// Preview images of the ruin kit, drawn on the CPU so they need no GPU, browser or engine:
// a z-buffer rasteriser with a sun shadow map, sky light and haze. The colours here are for
// previews only; in the game a model has no colour and takes its look from the material id and
// the province palette. Run: node tools/models/generate/ruins/preview.ts [outDir]
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { SourceMesh } from '@arcward/core';

type V3 = [number, number, number];

export interface Placed {
  mesh: SourceMesh;
  x: number;
  z: number;
  yaw: number;
}

export interface ViewOptions {
  width: number;
  height: number;
  /** Camera direction from the target, as azimuth and elevation in radians. */
  azimuth: number;
  elevation: number;
  /** Extra framing distance; 1 fits the bounds. */
  zoom?: number;
  supersample?: number;
}

// Preview palette: a pale weathered stone culture with dark panels and a teal-bronze inlay.
// Indexed by material slot id (RUIN_MATERIAL).
const ALBEDO: Readonly<Record<number, V3>> = {
  5: [0.42, 0.37, 0.31], // structure (stone)
  1: [0.2, 0.2, 0.21], // panel (secondary)
  6: [0.08, 0.36, 0.34], // inlay (marking)
  2: [0.6, 0.53, 0.44], // broken core (accent)
};
const GROUND: V3 = [0.2, 0.22, 0.14];
const SUN_DIR = norm([-0.55, 0.62, 0.56]);
const SUN: V3 = [1.5, 1.36, 1.12];
const SKY_TOP: V3 = [0.32, 0.45, 0.68];
const SKY_HORIZON: V3 = [0.78, 0.8, 0.82];

const DEFAULT_ALBEDO: V3 = [0.42, 0.37, 0.31];

function norm(v: V3, fallback: V3 = [0, 1, 0]): V3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 0 && Number.isFinite(l) ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
}
function crossV(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function dotV(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

interface Tri {
  p: [V3, V3, V3];
  n: [V3, V3, V3];
  mat: number;
}

function gather(scene: readonly Placed[], groundHalf: number): Tri[] {
  const tris: Tri[] = [];
  for (const { mesh, x, z, yaw } of scene) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const P = (i: number): V3 => {
      const px = mesh.positions[i * 3] as number;
      const pz = mesh.positions[i * 3 + 2] as number;
      return [px * c + pz * s + x, mesh.positions[i * 3 + 1] as number, -px * s + pz * c + z];
    };
    const N = (i: number): V3 => {
      const nx = mesh.normals[i * 3] as number;
      const nz = mesh.normals[i * 3 + 2] as number;
      return [nx * c + nz * s, mesh.normals[i * 3 + 1] as number, -nx * s + nz * c];
    };
    for (let t = 0; t < mesh.indices.length; t += 3) {
      const a = mesh.indices[t] as number;
      const b = mesh.indices[t + 1] as number;
      const d = mesh.indices[t + 2] as number;
      tris.push({
        p: [P(a), P(b), P(d)],
        n: [N(a), N(b), N(d)],
        mat: mesh.materialIds[a] as number,
      });
    }
  }
  // Ground in small cells, so cells behind the camera can be dropped without clipping.
  const up: V3 = [0, 1, 0];
  const cell = 2;
  const n = Math.ceil(groundHalf / cell);
  for (let i = -n; i < n; i++) {
    for (let j = -n; j < n; j++) {
      const x0 = i * cell;
      const z0 = j * cell;
      const x1 = x0 + cell;
      const z1 = z0 + cell;
      tris.push({
        p: [
          [x0, 0, z0],
          [x0, 0, z1],
          [x1, 0, z1],
        ],
        n: [up, up, up],
        mat: -1,
      });
      tris.push({
        p: [
          [x0, 0, z0],
          [x1, 0, z1],
          [x1, 0, z0],
        ],
        n: [up, up, up],
        mat: -1,
      });
    }
  }
  return tris;
}

interface Camera {
  eye: V3;
  right: V3;
  up: V3;
  fwd: V3;
  focal: number;
}

/** Projects to pixel x, y and view depth. */
function project(cam: Camera, p: V3, w: number, h: number): V3 {
  const d: V3 = [p[0] - cam.eye[0], p[1] - cam.eye[1], p[2] - cam.eye[2]];
  const z = dotV(d, cam.fwd);
  const x = dotV(d, cam.right);
  const y = dotV(d, cam.up);
  return [w / 2 + (x / z) * cam.focal, h / 2 - (y / z) * cam.focal, z];
}

/** Rasterises triangles, calling `shade` per covered pixel with barycentrics (perspective-correct). */
function raster(
  w: number,
  h: number,
  tris: readonly Tri[],
  proj: (p: V3) => V3,
  depth: Float32Array,
  perspective: boolean,
  shade?: (tri: Tri, b0: number, b1: number, b2: number, idx: number) => void,
): void {
  for (const tri of tris) {
    const a = proj(tri.p[0]);
    const b = proj(tri.p[1]);
    const c = proj(tri.p[2]);
    if (a[2] <= 0.05 || b[2] <= 0.05 || c[2] <= 0.05) continue;
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    if (Math.abs(area) < 1e-12) continue;
    const minX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
    const maxX = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const minY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
    const maxY = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    const ia = perspective ? 1 / a[2] : 1;
    const ib = perspective ? 1 / b[2] : 1;
    const ic = perspective ? 1 / c[2] : 1;
    for (let y = minY; y <= maxY; y++) {
      const py = y + 0.5;
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5;
        let w0 = ((b[0] - px) * (c[1] - py) - (b[1] - py) * (c[0] - px)) / area;
        let w1 = ((c[0] - px) * (a[1] - py) - (c[1] - py) * (a[0] - px)) / area;
        let w2 = 1 - w0 - w1;
        if (w0 < 0 || w1 < 0 || w2 < 0) continue;
        // Depth: view z for perspective (interpolate 1/z), plain z for orthographic.
        let z: number;
        if (perspective) {
          const iz = w0 * ia + w1 * ib + w2 * ic;
          z = 1 / iz;
          w0 = (w0 * ia) / iz;
          w1 = (w1 * ib) / iz;
          w2 = (w2 * ic) / iz;
        } else z = w0 * a[2] + w1 * b[2] + w2 * c[2];
        const idx = y * w + x;
        if (z >= (depth[idx] as number)) continue;
        depth[idx] = z;
        shade?.(tri, w0, w1, w2, idx);
      }
    }
  }
}

function boundsOf(scene: readonly Placed[]): { min: V3; max: V3 } {
  const min: V3 = [Infinity, Infinity, Infinity];
  const max: V3 = [-Infinity, -Infinity, -Infinity];
  for (const { mesh, x, z, yaw } of scene) {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const px = mesh.positions[i] as number;
      const pz = mesh.positions[i + 2] as number;
      const p: V3 = [px * c + pz * s + x, mesh.positions[i + 1] as number, -px * s + pz * c + z];
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k] as number, p[k] as number);
        max[k] = Math.max(max[k] as number, p[k] as number);
      }
    }
  }
  min[1] = Math.max(0, min[1]);
  return { min, max };
}

/** Renders a scene to RGBA bytes. */
export function render(scene: readonly Placed[], opt: ViewOptions): Uint8Array {
  if (!Array.isArray(scene)) throw new RangeError('render: scene must be an array');
  if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
    throw new RangeError('render: options must be an object');
  }
  if (
    !Number.isInteger(opt.width) ||
    opt.width <= 0 ||
    !Number.isInteger(opt.height) ||
    opt.height <= 0
  ) {
    throw new RangeError(`render: invalid image dimensions ${opt.width}x${opt.height}`);
  }
  const ss = opt.supersample ?? 3;
  if (!Number.isInteger(ss) || ss <= 0 || ss > 8) {
    throw new RangeError(`render: supersample must be an integer in 1..8, got ${ss}`);
  }
  const W = opt.width * ss;
  const H = opt.height * ss;
  const { min, max } = boundsOf(scene);
  const hasGeometry =
    Number.isFinite(min[0]) &&
    Number.isFinite(max[0]) &&
    Number.isFinite(min[1]) &&
    Number.isFinite(max[1]) &&
    Number.isFinite(min[2]) &&
    Number.isFinite(max[2]);
  const centre: V3 = hasGeometry
    ? [(min[0] + max[0]) / 2, (min[1] + max[1]) * 0.45, (min[2] + max[2]) / 2]
    : [0, 0, 0];
  const rawRadius = hasGeometry
    ? Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2
    : 4;
  const radius = rawRadius > 1e-3 && Number.isFinite(rawRadius) ? rawRadius : 4;
  const fov = (32 * Math.PI) / 180;
  const zoom =
    typeof opt.zoom === 'number' && Number.isFinite(opt.zoom) && opt.zoom > 0 ? opt.zoom : 0.95;
  const dist = (radius / Math.sin(fov / 2)) * zoom;
  const az = Number.isFinite(opt.azimuth) ? opt.azimuth : 0;
  const el = Number.isFinite(opt.elevation)
    ? Math.max(-Math.PI * 0.495, Math.min(Math.PI * 0.495, opt.elevation))
    : 0.3;
  const dir: V3 = [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
  const eye: V3 = [centre[0] + dir[0] * dist, centre[1] + dir[1] * dist, centre[2] + dir[2] * dist];
  const fwd = norm([-dir[0], -dir[1], -dir[2]], [0, 0, -1]);
  const right = norm(crossV(fwd, [0, 1, 0]), [1, 0, 0]);
  const up = crossV(right, fwd);
  const cam: Camera = { eye, right, up, fwd, focal: H / 2 / Math.tan(fov / 2) };
  const tris = gather(scene, Math.max(radius * 4, 30));

  // Shadow map: orthographic from the sun over the scene bounds.
  const S = 2048;
  const sRight = norm(crossV(SUN_DIR, [0, 1, 0]));
  const sUp = crossV(sRight, SUN_DIR);
  const sExtent = radius * 1.6 + 2;
  const sProj = (p: V3): V3 => {
    const d: V3 = [p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]];
    return [
      S / 2 + (dotV(d, sRight) / sExtent) * (S / 2),
      S / 2 - (dotV(d, sUp) / sExtent) * (S / 2),
      100 - dotV(d, SUN_DIR),
    ];
  };
  const sDepth = new Float32Array(S * S).fill(Infinity);
  raster(S, S, tris, sProj, sDepth, false);
  const shadowAt = (p: V3, n: V3): number => {
    const biased: V3 = [p[0] + n[0] * 0.03, p[1] + n[1] * 0.03, p[2] + n[2] * 0.03];
    const [sx, sy, sz] = sProj(biased);
    let lit = 0;
    for (let oy = -1; oy <= 1; oy++) {
      for (let ox = -1; ox <= 1; ox++) {
        const x = Math.floor(sx) + ox;
        const y = Math.floor(sy) + oy;
        if (x < 0 || y < 0 || x >= S || y >= S) {
          lit++;
          continue;
        }
        if (sz <= (sDepth[y * S + x] as number) + 0.02) lit++;
      }
    }
    return lit / 9;
  };

  const depth = new Float32Array(W * H).fill(Infinity);
  const color = new Float32Array(W * H * 3);
  const viewDist = dist;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // Sky: gradient from the horizon up.
      const dy = (H / 2 - y) / cam.focal;
      const t = Math.max(0, Math.min(1, dy * 1.6 + 0.35));
      const i = (y * W + x) * 3;
      for (let k = 0; k < 3; k++) {
        color[i + k] = (SKY_HORIZON[k] as number) * (1 - t) + (SKY_TOP[k] as number) * t;
      }
    }
  }
  raster(
    W,
    H,
    tris,
    (p) => project(cam, p, W, H),
    depth,
    true,
    (tri, b0, b1, b2, idx) => {
      const mix = (v: [V3, V3, V3]): V3 => [
        v[0][0] * b0 + v[1][0] * b1 + v[2][0] * b2,
        v[0][1] * b0 + v[1][1] * b1 + v[2][1] * b2,
        v[0][2] * b0 + v[1][2] * b1 + v[2][2] * b2,
      ];
      const p = mix(tri.p);
      const n = norm(mix(tri.n));
      let albedo =
        tri.mat < 0
          ? GROUND
          : Object.hasOwn(ALBEDO, tri.mat)
            ? (ALBEDO[tri.mat] as V3)
            : DEFAULT_ALBEDO;
      if (tri.mat < 0) {
        // A little ground variation so the floor is not flat colour.
        const v = 0.9 + 0.1 * Math.sin(p[0] * 1.7) * Math.sin(p[2] * 1.3);
        albedo = [albedo[0] * v, albedo[1] * v, albedo[2] * v];
      }
      const ndl = Math.max(0, dotV(n, SUN_DIR));
      const sh = ndl > 0 ? shadowAt(p, n) : 0;
      const skyW = 0.5 + 0.5 * n[1];
      // Cheap occlusion near the ground, where pieces meet the earth.
      const ao = tri.mat < 0 ? 1 : 0.6 + 0.4 * Math.min(1, Math.max(0, p[1]) / 1.2);
      const spec =
        tri.mat === 6
          ? Math.max(
              0,
              dotV(
                n,
                norm([SUN_DIR[0] - cam.fwd[0], SUN_DIR[1] - cam.fwd[1], SUN_DIR[2] - cam.fwd[2]]),
              ),
            ) **
              40 *
            1.5 *
            sh
          : 0;
      const fogT =
        1 -
        Math.exp(
          -Math.max(0, Math.hypot(p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]) - viewDist) * 0.006,
        );
      const i = idx * 3;
      for (let k = 0; k < 3; k++) {
        const sky = (SKY_TOP[k] as number) * skyW + (GROUND[k] as number) * 0.4 * (1 - skyW);
        const lit =
          (albedo[k] as number) * ((SUN[k] as number) * ndl * sh + sky * 0.55 * ao) + spec;
        color[i + k] = lit * (1 - fogT) + (SKY_HORIZON[k] as number) * fogT;
      }
    },
  );

  // Downsample, tone map (ACES fit) and encode to sRGB.
  const out = new Uint8Array(opt.width * opt.height * 4);
  for (let y = 0; y < opt.height; y++) {
    for (let x = 0; x < opt.width; x++) {
      const acc: V3 = [0, 0, 0];
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const i = ((y * ss + sy) * W + (x * ss + sx)) * 3;
          acc[0] += color[i] as number;
          acc[1] += color[i + 1] as number;
          acc[2] += color[i + 2] as number;
        }
      }
      const o = (y * opt.width + x) * 4;
      for (let k = 0; k < 3; k++) {
        const v = (acc[k] as number) / (ss * ss);
        const tm = (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14);
        const s = Math.max(0, Math.min(1, tm)) ** (1 / 2.2);
        out[o + k] = Math.round(s * 255);
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Places images side by side with a gap. */
export function sheet(images: readonly Uint8Array[], w: number, h: number, cols: number, gap = 6) {
  if (!Array.isArray(images) || images.length === 0) {
    throw new RangeError('sheet: images must be a non-empty array');
  }
  if (!Number.isInteger(w) || w <= 0 || !Number.isInteger(h) || h <= 0) {
    throw new RangeError(`sheet: invalid cell dimensions ${w}x${h}`);
  }
  if (!Number.isInteger(cols) || cols <= 0) {
    throw new RangeError(`sheet: cols must be a positive integer, got ${cols}`);
  }
  if (!Number.isInteger(gap) || gap < 0) {
    throw new RangeError(`sheet: gap must be a non-negative integer, got ${gap}`);
  }
  const expectedBytes = w * h * 4;
  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    if (!(img instanceof Uint8Array) || img.length < expectedBytes) {
      throw new RangeError(`sheet: image ${i} is shorter than ${expectedBytes} RGBA bytes`);
    }
  }
  const rows = Math.ceil(images.length / cols);
  const W = cols * w + (cols + 1) * gap;
  const H = rows * h + (rows + 1) * gap;
  const out = new Uint8Array(W * H * 4).fill(24);
  images.forEach((img, n) => {
    const ox = gap + (n % cols) * (w + gap);
    const oy = gap + Math.floor(n / cols) * (h + gap);
    for (let y = 0; y < h; y++) {
      out.set(img.subarray(y * w * 4, (y + 1) * w * 4), ((oy + y) * W + ox) * 4);
    }
  });
  return { rgba: out, width: W, height: H };
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Encodes RGBA bytes as a PNG (RGB, 8 bit). */
export function encodePng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  if (!(rgba instanceof Uint8Array)) {
    throw new RangeError('encodePng: rgba must be a Uint8Array');
  }
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(`encodePng: invalid PNG dimensions ${width}x${height}`);
  }
  const expected = width * height * 4;
  if (rgba.length < expected) {
    throw new RangeError(`encodePng: expected at least ${expected} RGBA bytes, got ${rgba.length}`);
  }
  const raw = new Uint8Array((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 3 + 1)] = 0;
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4;
      const d = y * (width * 3 + 1) + 1 + x * 3;
      raw[d] = rgba[s] as number;
      raw[d + 1] = rgba[s + 1] as number;
      raw[d + 2] = rgba[s + 2] as number;
    }
  }
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
    return out;
  };
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw, { level: 9 }))),
    chunk('IEND', new Uint8Array(0)),
  ];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const png = new Uint8Array(total);
  let o = 0;
  for (const p of parts) {
    png.set(p, o);
    o += p.length;
  }
  return png;
}

export function writePng(path: string, rgba: Uint8Array, width: number, height: number): void {
  writeFileSync(path, encodePng(rgba, width, height));
}

export function joinPath(...p: string[]): string {
  return join(...p);
}
