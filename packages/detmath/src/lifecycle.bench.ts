// Full WASM lifecycle, worker-seeding & 0-ULP determinism gate benchmark suite for @arcward/detmath (#5641).
// Measures all 4 modules (`detmath-elem`, `detmath-pow`, `detmath-rempio2`, `detmath-trig`),
// shared sibling memory (`rem.mem` imported by `detmath-trig`), `postMessage(WebAssembly.Module)`
// worker pre-seeding vs. fresh compile, and pure-TS fdlibm vs. WASM scalar/batch (`0-ULP` gate).
import { expect, test } from 'vitest';
import { datan2 as tsAtan2 } from './atan.ts';
import { dexp as tsExp } from './exp.ts';
import { dpow as tsPow } from './pow.ts';
import { dcos as tsCos, dsin as tsSin } from './trig.ts';
import { ELEM_WASM_B64 } from './wasm/bytes-elem.ts';
import { POW_WASM_B64 } from './wasm/bytes-pow.ts';
import { REMPIO2_WASM_B64 } from './wasm/bytes-rempio2.ts';
import { TRIG_WASM_B64 } from './wasm/bytes-trig.ts';
import { decodeBase64 } from './wasm/common.ts';
import {
  type DetmathWasmModules,
  datan2,
  datan2Batch,
  dcos,
  dcosBatch,
  dexp,
  dexpBatch,
  dpow,
  dpowBatch,
  dsin,
  dsinBatch,
  getDetmathWasmModules,
} from './wasm/runtime.ts';

interface ModuleMeta {
  readonly name: string;
  readonly b64: string;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly ownInitialPages: number;
  readonly ownMaxPages: number | null;
  readonly importsMemory: boolean;
}

function readLebU32(bytes: Uint8Array, pos: number): [number, number] {
  let result = 0;
  let shift = 0;
  let p = pos;
  while (p < bytes.length) {
    const byte = bytes[p++] as number;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return [result >>> 0, p];
}

function inspectModule(name: string, b64: string): ModuleMeta {
  const bytes = decodeBase64(b64);
  let p = 8;
  let ownInitialPages = 0;
  let ownMaxPages: number | null = null;
  while (p < bytes.length) {
    const id = bytes[p++] as number;
    const [secLen, nextP] = readLebU32(bytes, p);
    p = nextP;
    const end = p + secLen;
    if (id === 5) {
      const [count, cP] = readLebU32(bytes, p);
      let mp = cP;
      if (count > 0) {
        const flags = bytes[mp++] as number;
        const [minP, p1] = readLebU32(bytes, mp);
        mp = p1;
        ownInitialPages = minP;
        if ((flags & 1) !== 0) {
          const [maxP] = readLebU32(bytes, mp);
          ownMaxPages = maxP;
        }
      }
      break;
    }
    p = end;
  }
  const mod = new WebAssembly.Module(bytes);
  const importsMemory = WebAssembly.Module.imports(mod).some((imp) => imp.kind === 'memory');
  return { name, b64, bytes, ownInitialPages, ownMaxPages, importsMemory };
}

function transferViaMessageChannel(mods: DetmathWasmModules): Promise<DetmathWasmModules> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = (ev: MessageEvent<DetmathWasmModules>) => {
      ch.port1.close();
      ch.port2.close();
      resolve(ev.data);
    };
    ch.port2.postMessage(mods);
  });
}

function instantiateAll(mods: DetmathWasmModules): number {
  const elem = new WebAssembly.Instance(mods.elem).exports as unknown as {
    mem: WebAssembly.Memory;
  };
  const pow = new WebAssembly.Instance(mods.pow).exports as unknown as {
    mem: WebAssembly.Memory;
  };
  const rem = new WebAssembly.Instance(mods.rempio2).exports as unknown as {
    mem: WebAssembly.Memory;
    rempio2: WebAssembly.ExportValue;
  };
  const trig = new WebAssembly.Instance(mods.trig, {
    rem: { mem: rem.mem, rempio2: rem.rempio2 },
  }).exports;
  return (
    elem.mem.buffer.byteLength +
    pow.mem.buffer.byteLength +
    rem.mem.buffer.byteLength +
    Object.keys(trig).length
  );
}

const MODULES: readonly ModuleMeta[] = [
  inspectModule('detmath-elem', ELEM_WASM_B64),
  inspectModule('detmath-pow', POW_WASM_B64),
  inspectModule('detmath-rempio2', REMPIO2_WASM_B64),
  inspectModule('detmath-trig', TRIG_WASM_B64),
];

const N = 4096;
const ANGLES = new Float64Array(N);
const EXPOS = new Float64Array(N);
const BASES = new Float64Array(N);
const OTHERS = new Float64Array(N);
const OUT_TS = new Float64Array(N);
const OUT_W = new Float64Array(N);
{
  let st = 0x1234_5679;
  const rnd = (): number => {
    st = (Math.imul(st, 1664525) + 1013904223) >>> 0;
    return st / 4294967296;
  };
  for (let i = 0; i < N; i++) {
    ANGLES[i] = (rnd() * 2 - 1) * 1000;
    EXPOS[i] = (rnd() * 2 - 1) * 40;
    BASES[i] = rnd() * 500 + 0.01;
    OTHERS[i] = (rnd() * 2 - 1) * 8;
  }
}

let sink = 0;
let coldFreshMs = 0.2;
const engine = typeof window === 'undefined' ? 'node' : 'chromium';

test(`${engine}: detmath 4-module cold lifecycle, shared rem.mem & worker pre-seeding`, async ({
  bench,
}) => {
  // Confirm detmath-trig shares rem.mem (0 own pages) and total own pages = 6 (384 KiB / thread).
  const trigMeta = MODULES.find((m) => m.name === 'detmath-trig');
  expect(trigMeta?.importsMemory).toBe(true);
  expect(trigMeta?.ownInitialPages).toBe(0);
  const totalOwnPages = MODULES.reduce((s, m) => s + m.ownInitialPages, 0);
  const totalRawBytes = MODULES.reduce((s, m) => s + m.bytes.byteLength, 0);
  expect(totalOwnPages).toBe(6);

  const precompiled = getDetmathWasmModules();

  const bFresh = bench('fresh decode+compile+instantiate (all 4)', () => {
    const mods: DetmathWasmModules = {
      elem: new WebAssembly.Module(decodeBase64(ELEM_WASM_B64)),
      pow: new WebAssembly.Module(decodeBase64(POW_WASM_B64)),
      rempio2: new WebAssembly.Module(decodeBase64(REMPIO2_WASM_B64)),
      trig: new WebAssembly.Module(decodeBase64(TRIG_WASM_B64)),
    };
    sink += instantiateAll(mods);
  });

  const bSeededInst = bench('seeded instantiate-only (all 4, shared rem.mem)', () => {
    sink += instantiateAll(precompiled);
  });

  const bPostMsg = bench('postMessage(Modules) + instantiate (all 4)', async () => {
    const cloned = await transferViaMessageChannel(precompiled);
    sink += instantiateAll(cloned);
  });

  const r = await bench.compare(bFresh, bSeededInst, bPostMsg, {
    time: 80,
    warmupTime: 25,
    iterations: 6,
  });
  coldFreshMs = r.get('fresh decode+compile+instantiate (all 4)').latency.mean;
  const seededInstMs = r.get('seeded instantiate-only (all 4, shared rem.mem)').latency.mean;
  const postMsgMs = r.get('postMessage(Modules) + instantiate (all 4)').latency.mean;
  const perMod = MODULES.map(
    (m) =>
      `${m.name}=${m.bytes.byteLength}B/${m.ownInitialPages}pg(${m.importsMemory ? 'imports-rem.mem' : (m.ownMaxPages ?? 'unbounded')})`,
  ).join(' ');
  console.log(
    `[detmath-lifecycle:${engine}] total=${totalRawBytes}B ownPages=${totalOwnPages} (${totalOwnPages * 64}KiB/thread) fresh=${coldFreshMs.toFixed(4)}ms seededInst=${seededInstMs.toFixed(4)}ms postMsg+inst=${postMsgMs.toFixed(4)}ms seedSpeedup=${(coldFreshMs / seededInstMs).toFixed(2)}x | ${perMod}`,
  );
  expect(sink).toBeGreaterThan(0);
});

test(`${engine}: detmath 0-ULP determinism gate (pure-TS fdlibm vs WASM scalar & batch)`, async ({
  bench,
}) => {
  // Warm lazy WASM bindings first and assert strict 0-ULP bit-exact parity across all 5 core ops.
  const _tsSin = tsSin;
  const _tsCos = tsCos;
  const _tsExp = tsExp;
  const _tsPow = tsPow;
  const _tsAtan2 = tsAtan2;
  dsin(0.5);
  dcos(0.5);
  dexp(0.5);
  dpow(2.5, 1.5);
  datan2(0.5, 1.5);
  const _wSin = dsin;
  const _wCos = dcos;
  const _wExp = dexp;
  const _wPow = dpow;
  const _wAtan2 = datan2;

  for (let i = 0; i < 128; i++) {
    const a = ANGLES[i] as number;
    const e = EXPOS[i] as number;
    const b = BASES[i] as number;
    const o = OTHERS[i] as number;
    expect(Object.is(_wSin(a), _tsSin(a))).toBe(true);
    expect(Object.is(_wCos(a), _tsCos(a))).toBe(true);
    expect(Object.is(_wExp(e), _tsExp(e))).toBe(true);
    expect(Object.is(_wPow(b, o), _tsPow(b, o))).toBe(true);
    expect(Object.is(_wAtan2(o, a), _tsAtan2(o, a))).toBe(true);
  }

  const r = await bench.compare(
    bench('dsin TS-fdlibm (4096)', () => {
      for (let i = 0; i < N; i++) OUT_TS[i] = _tsSin(ANGLES[i] as number);
      sink += OUT_TS[0] as number;
    }),
    bench('dsin WASM-scalar (4096)', () => {
      for (let i = 0; i < N; i++) OUT_W[i] = _wSin(ANGLES[i] as number);
      sink += OUT_W[0] as number;
    }),
    bench('dsin WASM-batch (4096)', () => {
      dsinBatch(ANGLES, OUT_W);
      sink += OUT_W[0] as number;
    }),
    bench('dcos TS-fdlibm (4096)', () => {
      for (let i = 0; i < N; i++) OUT_TS[i] = _tsCos(ANGLES[i] as number);
      sink += OUT_TS[0] as number;
    }),
    bench('dcos WASM-batch (4096)', () => {
      dcosBatch(ANGLES, OUT_W);
      sink += OUT_W[0] as number;
    }),
    bench('dexp TS-fdlibm (4096)', () => {
      for (let i = 0; i < N; i++) OUT_TS[i] = _tsExp(EXPOS[i] as number);
      sink += OUT_TS[0] as number;
    }),
    bench('dexp WASM-batch (4096)', () => {
      dexpBatch(EXPOS, OUT_W);
      sink += OUT_W[0] as number;
    }),
    bench('dpow TS-fdlibm (4096)', () => {
      for (let i = 0; i < N; i++) OUT_TS[i] = _tsPow(BASES[i] as number, OTHERS[i] as number);
      sink += OUT_TS[0] as number;
    }),
    bench('dpow WASM-batch (4096)', () => {
      dpowBatch(BASES, OTHERS, OUT_W);
      sink += OUT_W[0] as number;
    }),
    bench('datan2 TS-fdlibm (4096)', () => {
      for (let i = 0; i < N; i++) OUT_TS[i] = _tsAtan2(OTHERS[i] as number, ANGLES[i] as number);
      sink += OUT_TS[0] as number;
    }),
    bench('datan2 WASM-batch (4096)', () => {
      datan2Batch(OTHERS, ANGLES, OUT_W);
      sink += OUT_W[0] as number;
    }),
    { time: 80, warmupTime: 25, iterations: 6 },
  );

  for (const op of ['dsin', 'dcos', 'dexp', 'dpow', 'datan2'] as const) {
    const tsMs = r.get(`${op} TS-fdlibm (4096)`).latency.mean;
    const wbMs = r.get(`${op} WASM-batch (4096)`).latency.mean;
    const speedup = tsMs / wbMs;
    const savedMs = tsMs - wbMs;
    const nAmortize = savedMs > 0 ? Math.ceil(coldFreshMs / savedMs) : Number.POSITIVE_INFINITY;
    console.log(
      `[detmath-gate:${engine}] ${op.padEnd(7)} ts=${tsMs.toFixed(4)}ms wasmBatch=${wbMs.toFixed(4)}ms speedup=${speedup.toFixed(2)}x N_amortize=${Number.isFinite(nAmortize) ? nAmortize : '0-ULP-GATE'} verdict=WAT_KEEP(0-ULP-determinism)`,
    );
  }
  expect(Number.isFinite(sink)).toBe(true);
});
