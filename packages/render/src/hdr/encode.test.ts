import { describe, expect, it } from 'vitest';
import {
  decodeExtended,
  encodeCanvas,
  encodeExtended,
  HDR_ENCODE_WGSL,
  linearSrgbToDisplayP3,
  SRGB_TO_P3,
} from './encode.ts';

type V3 = [number, number, number];
type M3 = [V3, V3, V3];
const IDX = [0, 1, 2] as const;
const mulV = (a: M3, v: V3): V3 =>
  IDX.map((r) => a[r][0] * v[0] + a[r][1] * v[1] + a[r][2] * v[2]) as V3;
const col = (m: M3, c: 0 | 1 | 2): V3 => [m[0][c], m[1][c], m[2][c]];
function mul(a: M3, b: M3): M3 {
  const cols = IDX.map((c) => mulV(a, col(b, c)));
  return IDX.map((r) => IDX.map((c) => (cols[c] as V3)[r]) as V3) as M3;
}
function inv(m: M3): M3 {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [
    [A / det, -(b * i - c * h) / det, (b * f - c * e) / det],
    [B / det, (a * i - c * g) / det, -(a * f - c * d) / det],
    [C / det, -(a * h - b * g) / det, (a * e - b * d) / det],
  ];
}
/** RGB to XYZ for a set of primaries and a white point, from chromaticities. */
function rgbToXyz(
  prim: [[number, number], [number, number], [number, number]],
  white: [number, number],
): M3 {
  const xyz = (x: number, y: number): V3 => [x / y, 1, (1 - x - y) / y];
  const cols = prim.map(([x, y]) => xyz(x, y)) as [V3, V3, V3];
  const P = IDX.map((r) => IDX.map((c) => cols[c][r]) as V3) as M3;
  const s = mulV(inv(P), xyz(white[0], white[1]));
  return IDX.map((r) => IDX.map((c) => P[r][c] * s[c]) as V3) as M3;
}

describe('extended canvas encoding', () => {
  it('uses the linear sRGB to Display P3 matrix that the chromaticities give', () => {
    const D65: [number, number] = [0.3127, 0.329];
    const srgb = rgbToXyz(
      [
        [0.64, 0.33],
        [0.3, 0.6],
        [0.15, 0.06],
      ],
      D65,
    );
    const p3 = rgbToXyz(
      [
        [0.68, 0.32],
        [0.265, 0.69],
        [0.15, 0.06],
      ],
      D65,
    );
    const want = mul(inv(p3), srgb);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        expect(SRGB_TO_P3[r]?.[c], `m[${r}][${c}]`).toBeCloseTo((want[r] as V3)[c] as number, 5);
      }
    }
  });

  it('keeps white white and grey grey, at any brightness', () => {
    for (const v of [0, 0.18, 1, 2.5, 4]) {
      const [r, g, b] = linearSrgbToDisplayP3([v, v, v]);
      expect(r).toBeCloseTo(v, 5);
      expect(g).toBeCloseTo(v, 5);
      expect(b).toBeCloseTo(v, 5);
    }
  });

  it('matches the sRGB curve up to white', () => {
    expect(encodeExtended(0)).toBe(0);
    expect(encodeExtended(1)).toBeCloseTo(1, 12);
    expect(encodeExtended(0.5)).toBeCloseTo(0.7353569831, 9);
    expect(encodeExtended(0.18)).toBeCloseTo(0.4613561295, 9);
    expect(encodeExtended(0.002)).toBeCloseTo(0.02584, 12);
    // The two pieces meet.
    expect(encodeExtended(0.0031308)).toBeCloseTo(encodeExtended(0.0031308 + 1e-9), 6);
  });

  it('continues the same curve above white and mirrors it below zero', () => {
    expect(encodeExtended(2)).toBeCloseTo(1.055 * 2 ** (1 / 2.4) - 0.055, 12);
    expect(encodeExtended(2)).toBeCloseTo(1.3532560461, 9);
    expect(encodeExtended(2.5)).toBeCloseTo(1.4904707738, 9);
    expect(encodeExtended(4)).toBeCloseTo(1.8247962953, 9);
    expect(encodeExtended(-0.5)).toBeCloseTo(-0.7353569831, 9);
    // Monotonic through white: no kink that would band a highlight.
    let last = -1;
    for (let x = 0; x <= 4.0001; x += 0.01) {
      const v = encodeExtended(x);
      expect(v).toBeGreaterThan(last);
      last = v;
    }
    for (const x of [-1, 0, 0.001, 0.2, 1, 1.7, 4]) {
      expect(decodeExtended(encodeExtended(x))).toBeCloseTo(x, 9);
    }
  });

  it('encodes sRGB red inside the P3 container, not at its edge', () => {
    const [r, g, b] = encodeCanvas([1, 0, 0]);
    expect(r).toBeCloseTo(encodeExtended(0.8224621), 9);
    expect(g).toBeCloseTo(encodeExtended(0.0331941), 9);
    expect(b).toBeCloseTo(encodeExtended(0.0170827), 9);
    expect(r).toBeLessThan(1);
    expect(encodeCanvas([1, 1, 1]).map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1, 1, 1]);
  });

  it('has the same numbers in the WGSL as in the reference', () => {
    const body = HDR_ENCODE_WGSL.slice(HDR_ENCODE_WGSL.indexOf('const HDR_SRGB_TO_P3'));
    const cols = [...body.slice(0, body.indexOf(');\n')).matchAll(/vec3<f32>\(([^)]+)\)/g)]
      .slice(0, 3)
      .map((m) => (m[1] as string).split(',').map(Number));
    expect(cols).toHaveLength(3);
    // WGSL matrices are column-major: column c holds SRGB_TO_P3[row][c].
    for (let c = 0; c < 3; c++) {
      for (let r = 0; r < 3; r++) {
        expect(cols[c]?.[r], `col ${c} row ${r}`).toBeCloseTo(SRGB_TO_P3[r]?.[c] as number, 7);
      }
    }
    for (const n of ['12.92', '1.055', '0.055', '0.0031308', '1.0 / 2.4']) {
      expect(HDR_ENCODE_WGSL).toContain(n);
    }
    for (const fn of ['hdrLinearSrgbToDisplayP3', 'hdrEncodeExtended', 'hdrEncodeCanvas']) {
      expect(HDR_ENCODE_WGSL).toContain(`fn ${fn}(`);
    }
  });
});
