import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { scanWasmSimdOpcodes } from './wasm-budget.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

/** All 8 shipped Fixed-Width 128-bit `v128` SIMD kernels across the repository. */
const SHIPPED_SIMD_KERNELS = [
  'packages/noise/wasm/noise-tile.wasm',
  'packages/noise/wasm/noise-warp.wasm',
  'packages/worldgen/src/life/placement/wasm/pass2-batch/pass2-noise-single.wasm',
  'packages/worldgen/src/life/placement/wasm/pass2-batch/pass2-noise-dual.wasm',
  'packages/render/src/atmosphere-hifi/wasm/luts-kernel.wasm',
  'packages/render/src/shadows/wasm/cascades-kernel.wasm',
  'packages/sim/src/fauna/wasm/fauna-kernel.wasm',
  'packages/sim/src/presence/wasm/presence-kernel.wasm',
] as const;

const SCALAR_CONTROL_KERNELS = [
  'packages/noise/wasm/noise-fractal.wasm',
  'packages/worldgen/src/life/placement/wasm/pass2-batch/pass2-prep-prov.wasm',
] as const;

function uleb(n: number): number[] {
  const out: number[] = [];
  let v = n >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v !== 0) b |= 0x80;
    out.push(b);
  } while (v !== 0);
  return out;
}

function sleb(n: number): number[] {
  const out: number[] = [];
  let v = n | 0;
  for (;;) {
    const b = v & 0x7f;
    v >>= 7;
    const done = (v === 0 && (b & 0x40) === 0) || (v === -1 && (b & 0x40) !== 0);
    out.push(done ? b : b | 0x80);
    if (done) return out;
  }
}

const hex = (s: string): number[] =>
  s
    .trim()
    .split(/\s+/)
    .map((t) => Number.parseInt(t, 16));
const sec = (id: number, body: readonly number[]): number[] => [id, ...uleb(body.length), ...body];
const name = (s: string): number[] => {
  const b = [...new TextEncoder().encode(s)];
  return [...uleb(b.length), ...b];
};
const ld = (addr: number): number[] => [0x41, ...sleb(addr), 0xfd, 0x00, 0x02, 0x00];
const st = (addr: number, expr: readonly number[]): number[] => [
  0x41,
  ...sleb(addr),
  ...expr,
  0xfd,
  0x0b,
  0x02,
  0x00,
];
const emitOps = (spec: string): number[] => [
  0,
  ...spec
    .trim()
    .split(/\s+/)
    .flatMap((entry) => {
      const [outStr = '0', opStr = '0'] = entry.split(':');
      const unary = opStr.endsWith('u');
      const op = Number.parseInt(unary ? opStr.slice(0, -1) : opStr, 16);
      return st(Number(outStr), [...ld(0), ...(unary ? [] : ld(16)), 0xfd, ...uleb(op)]);
    }),
  0x0b,
];

/**
 * Self-contained Fixed-Width `v128` SIMD test module (1 linear page, 0 imports).
 * Memory: input A at [0..15], input B at [16..31], outputs at 16-byte slots >= 32.
 */
function buildEdgeCaseSimdWasm(): Uint8Array {
  // f64x2: add(32) mul(48) neg(64) abs(80) min(96) max(112) pmin(128) pmax(144) eq(160) ne(176) lt(192) sqrt(208)
  const f64Body = emitOps(
    '32:f0 48:f2 64:edu 80:ecu 96:f4 112:f5 128:f6 144:f7 160:47 176:48 192:49 208:efu',
  );
  // f32x4: add(32) mul(48) min(64) max(80) pmin(96) pmax(112) trunc_sat_f32x4_s(128)
  const f32Body = emitOps('32:e4 48:e6 64:e8 80:e9 96:ea 112:eb 128:f8u');
  // i32x4: add(32) sub(48) mul(64) shl(80) shr_u(96)
  const i32Body = [
    ...emitOps('32:ae 48:b1 64:b5').slice(0, -1),
    ...st(80, [...ld(0), 0x20, 0, 0xfd, ...uleb(0xab)]),
    ...st(96, [...ld(0), 0x20, 1, 0xfd, ...uleb(0xad)]),
    0x0b,
  ];
  // Sequential left-to-right f32 reduction: (((l0 + l1) + l2) + l3)
  const reduceSeqBody = [
    ...hex('01 01 7b'),
    ...ld(0),
    ...hex('22 00 fd 1f 00 20 00 fd 1f 01 92 20 00 fd 1f 02 92 20 00 fd 1f 03 92 0b'),
  ];
  // Pairwise tree f32 reduction via i8x16.shuffle + f32x4.add: (l0 + l1) + (l2 + l3)
  const reduceTreeBody = [
    ...hex('01 01 7b'),
    ...ld(0),
    ...hex('22 00 20 00 20 00 fd 0d 04 05 06 07 00 01 02 03 0c 0d 0e 0f 08 09 0a 0b'),
    ...hex('fd e4 01 22 00 20 00 20 00 fd 0d 08 09 0a 0b 0c 0d 0e 0f 00 01 02 03 04 05 06 07'),
    ...hex('fd e4 01 fd 1f 00 0b'),
  ];

  const types = sec(1, hex('03 60 00 00 60 02 7f 7f 00 60 00 01 7d'));
  const funcs = sec(3, hex('05 00 00 01 02 02'));
  const mem = sec(5, hex('01 00 01'));
  const expNames = ['mem', 'f64_ops', 'f32_ops', 'i32_ops', 'reduce_seq', 'reduce_tree'];
  const exports = sec(7, [
    expNames.length,
    ...expNames.flatMap((k, idx) => [...name(k), idx === 0 ? 2 : 0, idx === 0 ? 0 : idx - 1]),
  ]);
  const bodies = [f64Body, f32Body, i32Body, reduceSeqBody, reduceTreeBody];
  const code = sec(10, [
    ...uleb(bodies.length),
    ...bodies.flatMap((b) => [...uleb(b.length), ...b]),
  ]);
  return Uint8Array.from([
    ...hex('00 61 73 6d 01 00 00 00'),
    ...types,
    ...funcs,
    ...mem,
    ...exports,
    ...code,
  ]);
}

const CHILD_PROBE_SCRIPT = `
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [mode, root, budgetUrl, simdJson, scalarJson] = process.argv.slice(1);
const { scanWasmSimdOpcodes } = await import(budgetUrl);
if (mode === 'no-simd-shim') {
  const OrigModule = WebAssembly.Module;
  const origValidate = WebAssembly.validate.bind(WebAssembly);
  const hasSimd = (src) => {
    const u8 = ArrayBuffer.isView(src) ? new Uint8Array(src.buffer, src.byteOffset, src.byteLength) : new Uint8Array(src);
    const res = scanWasmSimdOpcodes(u8);
    return typeof res !== 'string' && (res.hasFixedWidthSimd || res.relaxedSimdOpcodes.length > 0);
  };
  WebAssembly.validate = (src) => (hasSimd(src) ? false : origValidate(src));
  const PatchedModule = function Module(src) {
    if (hasSimd(src)) throw new WebAssembly.CompileError('SIMD instructions are not enabled');
    return new OrigModule(src);
  };
  Object.setPrototypeOf(PatchedModule, OrigModule);
  PatchedModule.prototype = OrigModule.prototype;
  WebAssembly.Module = PatchedModule;
}
const validateSimd = JSON.parse(simdJson).map((rel) => {
  const bytes = readFileSync(resolve(root, rel));
  let compileThrew = false;
  try { new WebAssembly.Module(bytes); } catch (err) { compileThrew = err instanceof WebAssembly.CompileError; }
  return { rel, valid: WebAssembly.validate(bytes), compileThrew };
});
const validateScalar = JSON.parse(scalarJson).map((rel) => ({
  rel, valid: WebAssembly.validate(readFileSync(resolve(root, rel))),
}));
const imp = (rel) => import(pathToFileURL(resolve(root, rel)).href);
const [noise, atmos, shadows, fauna, presence] = await Promise.all([
  imp('packages/noise/src/wasm/runtime.ts'),
  imp('packages/render/src/atmosphere-hifi/wasm/index.ts'),
  imp('packages/render/src/shadows/wasm/runtime.ts'),
  imp('packages/sim/src/fauna/wasm/index.ts'),
  imp('packages/sim/src/presence/wasm/index.ts'),
]);
const tile = Array.from(noise.fbm2Tile(42, 0.25, -0.5, 0.125, 0.125, 4, 4, {
  octaves: 3, lacunarity: 2, gain: 0.5, firstPeriodX: 16, firstPeriodY: 16,
}));
const sN = new Float64Array([0, 0.25, 0.5, 0.875]), uN = new Float64Array([-1, -0.25, 0.25, 1]);
const phi = new Float64Array(4), chord = new Float64Array(4);
const usedPresenceWasm = presence.batchOffsetsAndChordsWasm(4, 2e6, 1e5, 0.125, 1000, sN, uN, phi, chord);
if (!usedPresenceWasm) presence.batchOffsetsAndChordsTs(4, 2e6, 1e5, 0.125, 1000, sN, uN, phi, chord);
console.log(JSON.stringify({
  validateSimd, validateScalar,
  noiseWasmActive: noise.isNoiseWasmAvailable(), noiseModulesNull: noise.getNoiseWasmModules() === null,
  atmosWasmActive: atmos.hasAtmosHifiLutsWasmRuntime(), shadowsWasmActive: shadows.hasShadowCascadesWasmRuntime(),
  faunaKernelNull: fauna.getFaunaSteeringWasmKernel() === null, presenceWasmActive: presence.isPresenceWasmActive(),
  usedPresenceWasm, tile, phi: Array.from(phi), chord: Array.from(chord),
}));
`;

function runChildProbe(mode: 'with-simd' | 'no-simd'): Record<string, unknown> {
  const nativeFlagSupported =
    mode === 'no-simd' &&
    spawnSync(process.execPath, ['--no-experimental-wasm-simd', '-e', ''], { encoding: 'utf8' })
      .status === 0;
  const nodeArgs = nativeFlagSupported
    ? ['--no-experimental-wasm-simd', '--input-type=module', '-e', CHILD_PROBE_SCRIPT]
    : ['--input-type=module', '-e', CHILD_PROBE_SCRIPT];
  const childMode =
    mode === 'with-simd' ? 'with-simd' : nativeFlagSupported ? 'no-simd-native' : 'no-simd-shim';
  const budgetUrl = pathToFileURL(resolve(import.meta.dirname, 'wasm-budget.ts')).href;
  const res = spawnSync(
    process.execPath,
    [
      ...nodeArgs,
      childMode,
      REPO_ROOT,
      budgetUrl,
      JSON.stringify(SHIPPED_SIMD_KERNELS),
      JSON.stringify(SCALAR_CONTROL_KERNELS),
    ],
    { encoding: 'utf8', timeout: 30_000 },
  );
  if (res.status !== 0) {
    throw new Error(`Child probe (${childMode}) failed (status=${res.status}):\n${res.stderr}`);
  }
  return JSON.parse(res.stdout.trim()) as Record<string, unknown>;
}

describe('WASM SIMD fallback and Fixed-Width v128 edge-case parity', () => {
  it('verifies all 8 shipped SIMD kernels degrade cleanly to pure-TS fallback without crashing when SIMD is rejected', () => {
    for (const rel of SHIPPED_SIMD_KERNELS) {
      expect(scanWasmSimdOpcodes(readFileSync(resolve(REPO_ROOT, rel)))).toEqual({
        hasFixedWidthSimd: true,
        relaxedSimdOpcodes: [],
        relaxedSimdMnemonics: [],
      });
    }

    const noSimd = runChildProbe('no-simd');
    const withSimd = runChildProbe('with-simd');

    const simdChecks = noSimd.validateSimd as readonly {
      rel: string;
      valid: boolean;
      compileThrew: boolean;
    }[];
    expect(simdChecks).toHaveLength(SHIPPED_SIMD_KERNELS.length);
    for (const entry of simdChecks) {
      expect(entry.valid, `${entry.rel} must fail WebAssembly.validate without SIMD`).toBe(false);
      expect(entry.compileThrew, `${entry.rel} must throw CompileError without SIMD`).toBe(true);
    }
    for (const entry of noSimd.validateScalar as readonly { rel: string; valid: boolean }[]) {
      expect(entry.valid, `scalar ${entry.rel} must remain valid without SIMD`).toBe(true);
    }

    expect([
      noSimd.noiseWasmActive,
      noSimd.noiseModulesNull,
      noSimd.atmosWasmActive,
      noSimd.shadowsWasmActive,
      noSimd.faunaKernelNull,
      noSimd.presenceWasmActive,
      noSimd.usedPresenceWasm,
    ]).toEqual([false, true, false, false, true, false, false]);

    // pass2-batch/runtime.ts (Vite-glob consumer) guards module compilation inside try/catch -> null.
    const pass2Src = readFileSync(
      resolve(REPO_ROOT, 'packages/worldgen/src/life/placement/wasm/pass2-batch/runtime.ts'),
      'utf8',
    );
    expect(pass2Src).toMatch(/try\s*\{[\s\S]*new WebAssembly\.Module[\s\S]*\}\s*catch/);

    // Bit-exact parity between live Fixed-Width v128 SIMD kernels and no-SIMD pure-TS fallbacks.
    expect(withSimd.noiseWasmActive).toBe(true);
    expect(withSimd.presenceWasmActive).toBe(true);
    expect(withSimd.usedPresenceWasm).toBe(true);
    expect(noSimd.tile).toEqual(withSimd.tile);
    expect(noSimd.phi).toEqual(withSimd.phi);
    expect(noSimd.chord).toEqual(withSimd.chord);
  });

  it('matches IEEE-754 and JS reference bit-for-bit on -0.0, NaN, subnormals, i32 wraparound, min/max vs pmin/pmax, and reduction order', () => {
    const bytes = buildEdgeCaseSimdWasm();
    expect(scanWasmSimdOpcodes(bytes)).toEqual({
      hasFixedWidthSimd: true,
      relaxedSimdOpcodes: [],
      relaxedSimdMnemonics: [],
    });
    const Wasm = (
      globalThis as unknown as {
        WebAssembly: {
          Module: new (b: Uint8Array) => object;
          Instance: new (m: object) => { exports: unknown };
        };
      }
    ).WebAssembly;
    const exp = new Wasm.Instance(new Wasm.Module(bytes)).exports as {
      mem: { buffer: ArrayBuffer };
      f64_ops: () => void;
      f32_ops: () => void;
      i32_ops: (shl: number, shrU: number) => void;
      reduce_seq: () => number;
      reduce_tree: () => number;
    };
    const buf = exp.mem.buffer;
    const [f64, u64, f32, i32, u32] = [
      new Float64Array(buf),
      new BigUint64Array(buf),
      new Float32Array(buf),
      new Int32Array(buf),
      new Uint32Array(buf),
    ] as const;
    const expectSame = (actual: number | undefined, expected: number): void => {
      expect(Object.is(actual, expected)).toBe(true);
    };

    // 1. f64x2: -0.0 preservation & subnormal preservation (no FTZ/DAZ)
    const minSub64 = Number.MIN_VALUE;
    const minNorm64 = 2.2250738585072014e-308;
    f64.set([-0.0, minSub64, -0.0, minSub64], 0);
    exp.f64_ops();
    expectSame(f64[4], -0.0); // -0.0 + -0.0 = -0.0
    expectSame(f64[5], minSub64 + minSub64);
    expect(u64[5]).toBe(2n);
    expectSame(f64[8], +0.0); // neg(-0.0) = +0.0
    expectSame(f64[10], +0.0); // abs(-0.0) = +0.0

    f64.set([-0.0, minNorm64, +0.0, 0.5], 0);
    exp.f64_ops();
    const checkSlots = (slots: readonly number[], vals: readonly number[]): void => {
      slots.forEach((slot, k) => {
        expectSame(f64[slot], vals[k] as number);
      });
    };
    checkSlots([4, 6, 7, 12, 14, 16, 18], [+0.0, -0.0, minNorm64 * 0.5, -0.0, +0.0, -0.0, -0.0]);

    // 2. f64x2: asymmetric pmin/pmax vs symmetric min/max on +0.0/-0.0 and NaN, plus NaN compares & sqrt
    f64.set([+0.0, Number.NaN, -0.0, 5.0], 0);
    exp.f64_ops();
    checkSlots([12, 14, 16, 18], [-0.0, +0.0, +0.0, +0.0]);
    expect([Number.isNaN(f64[13]), Number.isNaN(f64[17])]).toEqual([true, true]);
    expect([u64[21], u64[23], u64[25]]).toEqual([0n, 0xffff_ffff_ffff_ffffn, 0n]);

    f64.set([5.0, -1.0, Number.NaN, Number.NaN], 0);
    exp.f64_ops();
    expect([Number.isNaN(f64[12]), Number.isNaN(f64[14]), Number.isNaN(f64[27])]).toEqual([
      true,
      true,
      true,
    ]);
    checkSlots([16, 18], [5.0, 5.0]); // pmin(5, NaN)=5 (b<a?b:a), pmax(5, NaN)=5 (a<b?b:a)

    // 3. f32x4: subnormals, -0.0, pmin/pmax vs min/max, and deterministic trunc_sat_f32x4_s
    const minSub32 = 2 ** -149;
    f32.set([minSub32, -0.0, 5.0, Number.NaN, minSub32, +0.0, Number.NaN, 5.0], 0);
    exp.f32_ops();
    expect(u32[8]).toBe(2);
    expectSame(f32[9], +0.0);
    expectSame(f32[17], -0.0);
    expectSame(f32[26], 5.0);
    expect([Number.isNaN(f32[18]), Number.isNaN(f32[27])]).toEqual([true, true]);

    f32.set([Number.NaN, -Infinity, Infinity, -2147483904.0], 0);
    exp.f32_ops();
    expect(Array.from(i32.subarray(32, 36))).toEqual([0, -2147483648, 2147483647, -2147483648]);

    // 4. i32x4: two's-complement wraparound & mod-32 shift masking
    const a = [0x7fff_ffff, -0x8000_0000, 0x1234_5678, -1] as const;
    const b = [1, 1, 0x9abc_def0 | 0, -1] as const;
    i32.set([...a, ...b], 0);
    exp.i32_ops(33, 1);
    expect(Array.from(i32.subarray(8, 12))).toEqual(a.map((x, k) => (x + (b[k] ?? 0)) | 0));
    expect(Array.from(i32.subarray(12, 16))).toEqual(a.map((x, k) => (x - (b[k] ?? 0)) | 0));
    expect(Array.from(i32.subarray(16, 20))).toEqual(a.map((x, k) => Math.imul(x, b[k] ?? 0)));
    expect(i32[20]).toBe((a[0] << (33 & 31)) | 0);
    expect(i32[27]).toBe((a[3] >>> 1) | 0);

    // 5. Horizontal lane reduction order: sequential (((l0+l1)+l2)+l3) vs pairwise (l0+l1)+(l2+l3)
    const lanes = [1.0, 33554432.0, -33554432.0, 1.0] as const; // 2^25 -> f32 ULP = 2.0
    f32.set(lanes, 0);
    const jsSeq = Math.fround(Math.fround(Math.fround(lanes[0] + lanes[1]) + lanes[2]) + lanes[3]);
    const jsTree = Math.fround(Math.fround(lanes[0] + lanes[1]) + Math.fround(lanes[2] + lanes[3]));
    const wasmSeq = exp.reduce_seq();
    const wasmTree = exp.reduce_tree();
    expectSame(wasmSeq, jsSeq); // 1.0 === 1.0
    expectSame(wasmTree, jsTree); // 0.0 === 0.0
    expect(wasmSeq).not.toBe(wasmTree);
  });
});
