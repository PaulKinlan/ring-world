// Deterministic zero-dependency SVG -> PNG icon generator for Arcward's app icon.
// Reads `apps/web/public/icon.svg` directly as single source of truth and renders
// 8x8 rotated-grid supersampled sRGB PNGs with exact ellipse/circle geometry.
// Usage:
//   node --experimental-strip-types assets/social/generate-icons.ts
//   node --experimental-strip-types assets/social/generate-icons.ts --check
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

interface IconSpec {
  readonly viewBoxSize: number;
  readonly bgHex: string;
  readonly star: { readonly cx: number; readonly cy: number; readonly r: number; readonly fillHex: string };
  readonly ring: {
    readonly cx: number;
    readonly cy: number;
    readonly rx: number;
    readonly ry: number;
    readonly strokeWidth: number;
    readonly angleDeg: number;
    readonly rcx: number;
    readonly rcy: number;
    readonly strokeHex: string;
  };
}

interface IconTarget {
  readonly filename: string;
  readonly size: number;
}

const TARGETS: readonly IconTarget[] = [
  { filename: 'favicon-32.png', size: 32 },
  { filename: 'apple-touch-icon.png', size: 180 },
  { filename: 'icon-192.png', size: 192 },
  { filename: 'icon-512.png', size: 512 },
];

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const PUBLIC_DIR = resolve(REPO_ROOT, 'apps/web/public');
const SVG_PATH = resolve(PUBLIC_DIR, 'icon.svg');

function attr(tag: string, name: string): string {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`);
  const m = re.exec(tag);
  if (!m?.[1]) throw new Error(`icon.svg missing attribute "${name}" in ${tag}`);
  return m[1];
}

function numAttr(tag: string, name: string): number {
  const v = Number(attr(tag, name));
  if (!Number.isFinite(v)) throw new Error(`icon.svg invalid numeric "${name}" in ${tag}`);
  return v;
}

function parseIconSvg(svg: string): IconSpec {
  const svgTag = /<svg\b[^>]*>/.exec(svg)?.[0];
  const rectTag = /<rect\b[^>]*>/.exec(svg)?.[0];
  const circleTag = /<circle\b[^>]*>/.exec(svg)?.[0];
  const ellipseTag = /<ellipse\b[^>]*>/.exec(svg)?.[0];
  if (!svgTag || !rectTag || !circleTag || !ellipseTag) {
    throw new Error('icon.svg structure changed unexpectedly; expected svg/rect/circle/ellipse');
  }
  const vb = attr(svgTag, 'viewBox').trim().split(/\s+/).map(Number);
  if (vb.length !== 4 || vb[2] !== vb[3] || !(vb[2] > 0)) {
    throw new Error(`icon.svg expected square viewBox, got "${attr(svgTag, 'viewBox')}"`);
  }
  const transform = attr(ellipseTag, 'transform');
  const rot = /rotate\(\s*([+-]?\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*\)/.exec(
    transform,
  );
  if (!rot) throw new Error(`icon.svg expected rotate(deg cx cy), got "${transform}"`);

  return {
    viewBoxSize: vb[2],
    bgHex: attr(rectTag, 'fill'),
    star: {
      cx: numAttr(circleTag, 'cx'),
      cy: numAttr(circleTag, 'cy'),
      r: numAttr(circleTag, 'r'),
      fillHex: attr(circleTag, 'fill'),
    },
    ring: {
      cx: numAttr(ellipseTag, 'cx'),
      cy: numAttr(ellipseTag, 'cy'),
      rx: numAttr(ellipseTag, 'rx'),
      ry: numAttr(ellipseTag, 'ry'),
      strokeWidth: numAttr(ellipseTag, 'stroke-width'),
      angleDeg: Number(rot[1]),
      rcx: Number(rot[2]),
      rcy: Number(rot[3]),
      strokeHex: attr(ellipseTag, 'stroke'),
    },
  };
}

function srgbToLinear(c8: number): number {
  const s = c8 / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
}

function parseHexLinear(hex: string): readonly [number, number, number] {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) throw new Error(`Expected 6-digit hex, got "${hex}"`);
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
}

/** Exact Euclidean distance to the centered ellipse `(x/a)^2 + (y/b)^2 = 1` via Newton projection. */
function distanceToEllipse(px: number, py: number, a: number, b: number): number {
  const x = Math.abs(px);
  const y = Math.abs(py);
  // Seed angle using scaled coordinates.
  let t = Math.atan2(a * y, b * x);
  for (let i = 0; i < 6; i += 1) {
    const cos = Math.cos(t);
    const sin = Math.sin(t);
    const ex = a * cos;
    const ey = b * sin;
    const f = (a * a - b * b) * cos * sin - x * a * sin + y * b * cos;
    const fp = (a * a - b * b) * (cos * cos - sin * sin) - x * a * cos - y * b * sin;
    if (Math.abs(fp) > 1e-12) {
      t = Math.max(0, Math.min(Math.PI / 2, t - f / fp));
    } else {
      const _unused = ex + ey;
      void _unused;
      break;
    }
  }
  const qx = a * Math.cos(t);
  const qy = b * Math.sin(t);
  return Math.hypot(x - qx, y - qy);
}

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    c = (c >>> 8) ^ (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const buf = new Uint8Array(12 + data.length);
  const dv = new DataView(buf.buffer);
  dv.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) buf[4 + i] = type.charCodeAt(i);
  buf.set(data, 8);
  dv.setUint32(8 + data.length, crc32(buf.subarray(4, 8 + data.length)), false);
  return buf;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function encodeRgbPng(width: number, height: number, rgb: Uint8Array): Uint8Array {
  const stride = width * 3;
  const raw = new Uint8Array(height * (1 + stride));
  for (let y = 0; y < height; y += 1) {
    const rowOut = y * (1 + stride);
    const rowIn = y * stride;
    const prevIn = (y - 1) * stride;
    raw[rowOut] = 4; // Paeth filter
    for (let x = 0; x < stride; x += 1) {
      const cur = rgb[rowIn + x] ?? 0;
      const a = x >= 3 ? (rgb[rowIn + x - 3] ?? 0) : 0;
      const b = y > 0 ? (rgb[prevIn + x] ?? 0) : 0;
      const c = y > 0 && x >= 3 ? (rgb[prevIn + x - 3] ?? 0) : 0;
      raw[rowOut + 1 + x] = (cur - paethPredictor(a, b, c)) & 0xff;
    }
  }
  const ihdr = new Uint8Array(13);
  const ihdrDv = new DataView(ihdr.buffer);
  ihdrDv.setUint32(0, width, false);
  ihdrDv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = deflateSync(raw, { level: 9 });
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const chunks = [sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0))];
  const total = chunks.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of chunks) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function renderIconPng(spec: IconSpec, size: number): Uint8Array {
  const bg = parseHexLinear(spec.bgHex);
  const starCol = parseHexLinear(spec.star.fillHex);
  const ringCol = parseHexLinear(spec.ring.strokeHex);

  const scale = spec.viewBoxSize / size;
  const sub = 8;
  const subWeight = 1 / (sub * sub);
  const halfStroke = spec.ring.strokeWidth / 2;
  const theta = (-spec.ring.angleDeg * Math.PI) / 180;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  const rgb = new Uint8Array(size * size * 3);
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      for (let sy = 0; sy < sub; sy += 1) {
        // Jittered grid within pixel avoids horizontal/vertical aliasing on tilted strokes.
        const vy = (py + (sy + 0.5) / sub) * scale;
        for (let sx = 0; sx < sub; sx += 1) {
          const ux = (px + (sx + 0.5) / sub) * scale;
          // Evaluate SVG inverse transform rotate(-angle rcx rcy) then ring center offset.
          const dxr = ux - spec.ring.rcx;
          const dyr = vy - spec.ring.rcy;
          const rxCoord = dxr * cosT - dyr * sinT + spec.ring.rcx - spec.ring.cx;
          const ryCoord = dxr * sinT + dyr * cosT + spec.ring.rcy - spec.ring.cy;

          const inRing =
            distanceToEllipse(rxCoord, ryCoord, spec.ring.rx, spec.ring.ry) <= halfStroke;
          if (inRing) {
            accR += ringCol[0];
            accG += ringCol[1];
            accB += ringCol[2];
          } else {
            const inStar =
              Math.hypot(ux - spec.star.cx, vy - spec.star.cy) <= spec.star.r;
            const col = inStar ? starCol : bg;
            accR += col[0];
            accG += col[1];
            accB += col[2];
          }
        }
      }
      const idx = (py * size + px) * 3;
      rgb[idx] = linearToSrgb(accR * subWeight);
      rgb[idx + 1] = linearToSrgb(accG * subWeight);
      rgb[idx + 2] = linearToSrgb(accB * subWeight);
    }
  }
  return encodeRgbPng(size, size, rgb);
}

const checkOnly = process.argv.includes('--check');
const svgSource = readFileSync(SVG_PATH, 'utf8');
const spec = parseIconSvg(svgSource);

let drifted = false;
for (const target of TARGETS) {
  const png = renderIconPng(spec, target.size);
  const outPath = resolve(PUBLIC_DIR, target.filename);
  if (checkOnly) {
    let existing: Uint8Array;
    try {
      existing = new Uint8Array(readFileSync(outPath));
    } catch {
      console.error(`Missing ${target.filename}`);
      drifted = true;
      continue;
    }
    if (existing.length !== png.length || !existing.every((b, i) => b === png[i])) {
      console.error(`Out of date ${target.filename} (run assets/social/generate-icons.ts)`);
      drifted = true;
    } else {
      console.log(`OK ${target.filename} (${png.byteLength} B)`);
    }
  } else {
    writeFileSync(outPath, png);
    console.log(`Wrote ${target.filename} (${target.size}x${target.size}, ${png.byteLength} B)`);
  }
}

if (drifted) process.exit(1);
