// Pure IEEE-754 deterministic trig shared bit-for-bit with `packages/sim/src/fauna/wasm/fauna-kernel.wat`.
// Uses fixed-order Cody-Waite reduction and minimax polynomials so TS fallback and
// synchronous WAT/WASM achieve strict 0-ULP parity across V8, JavaScriptCore, and SpiderMonkey.

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;
const PIO2 = Math.PI * 0.5;
const PIO4 = Math.PI * 0.25;
const INV_PIO2 = 0.6366197723675814;
const PIO2_HI = 1.5707963267341256;
const PIO2_LO = 6.077100506506192e-11;
const TAN_PIO8 = 0.41421356237309503;

// fdlibm 4-term sin(r) polynomial on [-pi/4, pi/4] (|err| < 1.8e-9, >65x tighter than f32)
const S1 = -0.16666666666666632;
const S2 = 0.00833333333332249;
const S3 = -0.0001984126982985795;
const S4 = 0.0000027557313707070068;

// fdlibm 4-term cos(r) polynomial on [-pi/4, pi/4] (|err| < 1.2e-10, >1,000x tighter than f32)
const C1 = 0.0416666666666666;
const C2 = -0.001388888888887411;
const C3 = 0.00002480158728947673;
const C4 = -2.7557314351390663e-7;

// 6-term Chebyshev minimax atan(t) polynomial on |t| <= tan(pi/8) (|err| < 3.4e-11, >3,500x tighter than f32)
const AT0 = 0.3333333327925342;
const AT1 = -0.1999997725861585;
const AT2 = 0.14284151191922123;
const AT3 = -0.11071365001796206;
const AT4 = 0.08624676033106214;
const AT5 = -0.050481382770356374;

function floorModPositive(x: number, m: number): number {
  let r = x - Math.trunc(x / m) * m;
  if (r < 0) r += m;
  if (r >= m) r -= m;
  return r === 0 ? 0 : r;
}

function faunaTrig(xIn: number, isCos: boolean): number {
  if (!Number.isFinite(xIn)) return 0;
  let x = xIn;
  if (Math.abs(x) > 1e7) {
    x = floorModPositive(x, TWO_PI);
  }
  const q = Math.floor(x * INV_PIO2 + 0.5);
  const r = x - q * PIO2_HI - q * PIO2_LO;
  const quad = ((q | 0) + (isCos ? 1 : 0)) & 3;
  const z = r * r;
  let v: number;
  if ((quad & 1) === 0) {
    const p = S1 + z * (S2 + z * (S3 + z * S4));
    v = r + r * z * p;
  } else {
    const w = z * z;
    const p = C1 + z * (C2 + z * (C3 + z * C4));
    v = 1 - 0.5 * z + w * p;
  }
  return (quad & 2) !== 0 ? -v : v;
}

/** Deterministic sine matching `fauna-kernel.wat:$det_trig(x, 0)` bit-for-bit. */
export function faunaSin(x: number): number {
  return faunaTrig(x, false);
}

/** Deterministic cosine matching `fauna-kernel.wat:$det_trig(x, 1)` bit-for-bit. */
export function faunaCos(x: number): number {
  return faunaTrig(x, true);
}

/**
 * Computes `[faunaSin(xIn), faunaCos(xIn)]` into `out[0]` and `out[1]` sharing a single
 * Cody-Waite range reduction (`0-ULP` bit-identical to separate `faunaSin` / `faunaCos` calls).
 */
export function faunaSinCos(xIn: number, out: Float64Array): void {
  if (!Number.isFinite(xIn)) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  let x = xIn;
  if (Math.abs(x) > 1e7) {
    x = floorModPositive(x, TWO_PI);
  }
  const q = Math.floor(x * INV_PIO2 + 0.5);
  const r = x - q * PIO2_HI - q * PIO2_LO;
  const qi = q | 0;
  const quadSin = qi & 3;
  const quadCos = (qi + 1) & 3;
  const z = r * r;
  const sPoly = S1 + z * (S2 + z * (S3 + z * S4));
  const sVal = r + r * z * sPoly;
  const w = z * z;
  const cPoly = C1 + z * (C2 + z * (C3 + z * C4));
  const cVal = 1 - 0.5 * z + w * cPoly;
  const rawSin = (quadSin & 1) === 0 ? sVal : cVal;
  const rawCos = (quadCos & 1) === 0 ? sVal : cVal;
  out[0] = (quadSin & 2) !== 0 ? -rawSin : rawSin;
  out[1] = (quadCos & 2) !== 0 ? -rawCos : rawCos;
}

/** Deterministic `atan2(y, x)` matching `fauna-kernel.wat:$det_atan2(y, x)` bit-for-bit. */
export function faunaAtan2(y: number, x: number): number {
  if (!Number.isFinite(y) || !Number.isFinite(x)) return 0;
  const ax = Math.abs(x);
  const ay = Math.abs(y);
  if (ax + ay === 0) return 0;
  const swap = ay > ax;
  const u = swap ? ax / ay : ay / ax;
  let t: number;
  let base: number;
  if (u > TAN_PIO8) {
    t = (u - 1) / (u + 1);
    base = PIO4;
  } else {
    t = u;
    base = 0;
  }
  const z = t * t;
  const p = AT0 + z * (AT1 + z * (AT2 + z * (AT3 + z * (AT4 + z * AT5))));
  let a = base + (t - t * z * p);
  if (swap) a = PIO2 - a;
  if (x < 0) a = PI - a;
  if (y < 0) a = -a;
  return a === 0 ? 0 : a;
}

/** Deterministic 2D Euclidean norm matching `herd-kernel.wat:$det_hypot2(a, b)` bit-for-bit. */
export function faunaHypot2(a: number, b: number): number {
  const d2 = a * a + b * b;
  if (d2 === 0) return 0;
  if (Number.isFinite(d2) && d2 > 0) return Math.sqrt(d2);
  const ax = Math.abs(a);
  const ay = Math.abs(b);
  const m = Math.max(ax, ay);
  if (m === 0) return 0;
  const rx = ax / m;
  const ry = ay / m;
  return m * Math.sqrt(rx * rx + ry * ry);
}

/** Deterministic `[-PI, PI)` wrap matching `herd-kernel.wat:$wrap_pi(a)` bit-for-bit. */
export function faunaWrapAnglePi(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let d = a - Math.trunc(a / TWO_PI) * TWO_PI;
  if (d >= PI) d -= TWO_PI;
  if (d < -PI) d += TWO_PI;
  return Number.isFinite(d) ? d : 0;
}
