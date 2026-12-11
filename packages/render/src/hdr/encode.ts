// CPU reference for encode.wgsl, and the WGSL text for shaders that draw to the extended
// canvas (docs/design/42-hdr-sky.md). The two are kept in step by encode.test.ts (the
// numbers in the WGSL are read back out of the text) and encode.browser.test.ts (the
// shader is run and compared with these functions).
import encodeWgsl from './encode.wgsl?raw';

/** `hdrLinearSrgbToDisplayP3`, `hdrEncodeExtended` and `hdrEncodeCanvas`, ready to prepend. */
export const HDR_ENCODE_WGSL: string = encodeWgsl;

type Rgb = readonly [number, number, number];

/** Linear sRGB to linear Display P3, row-major: `out[i] = sum(M[i][j] * in[j])`. */
export const SRGB_TO_P3: readonly [Rgb, Rgb, Rgb] = [
  [0.8224621, 0.177538, 0.0],
  [0.0331941, 0.9668058, 0.0],
  [0.0170827, 0.0723974, 0.9105199],
];

export function linearSrgbToDisplayP3(c: Rgb): [number, number, number] {
  const m = SRGB_TO_P3;
  return [
    m[0][0] * c[0] + m[0][1] * c[1] + m[0][2] * c[2],
    m[1][0] * c[0] + m[1][1] * c[1] + m[1][2] * c[2],
    m[2][0] * c[0] + m[2][1] * c[1] + m[2][2] * c[2],
  ];
}

/** The sRGB transfer curve, continued above 1 and mirrored below 0. */
export function encodeExtended(x: number): number {
  const a = Math.abs(x);
  const v = a <= 0.0031308 ? a * 12.92 : 1.055 * a ** (1 / 2.4) - 0.055;
  return x < 0 ? -v : v;
}

/** The inverse of `encodeExtended`: a canvas value back to linear light. */
export function decodeExtended(v: number): number {
  const a = Math.abs(v);
  const x = a <= 0.04045 ? a / 12.92 : ((a + 0.055) / 1.055) ** 2.4;
  return v < 0 ? -x : x;
}

/** Linear sRGB (1 is standard white) to the value written to the extended canvas. */
export function encodeCanvas(c: Rgb): [number, number, number] {
  const p3 = linearSrgbToDisplayP3(c);
  return [encodeExtended(p3[0]), encodeExtended(p3[1]), encodeExtended(p3[2])];
}
