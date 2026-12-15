// Unit and repository integration tests for amortized WASM/JS lifecycle profiling,
// binary section inspection, multi-thread residency scanning, and WAT-vs-TS decision rules (#5376).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseBenchArgs } from '../args.ts';
import { walkRepoFiles } from './import-graph.ts';
import {
  computeWasmBreakEven,
  formatRepoWasmLifecycleMarkdown,
  inspectWasmBinary,
  profileJsModuleLifecycle,
  profileWasmColdCost,
  scanRepoWasmLifecycle,
  WASM_PAGE_BYTES,
  WORLDGEN_WORKER_POOL_SIZE,
} from './lifecycle.ts';
import {
  buildWatVsTsReport,
  classifyWatVsTsCandidate,
  formatWatVsTsMarkdown,
  scanRepoWasmKernels,
} from './wat-vs-ts.ts';

function buildMinimalWasmBinary(exportByte = 0x66): Uint8Array {
  // Valid v1 WASM module:
  // - Type (1): () -> i32
  // - Function (3): 1 func (type 0)
  // - Memory (5): initial=2, max=4
  // - Export (7): 1-char func 0 + "mem" -> mem 0
  // - Code (10): i32.const 42; end
  // - Data (11): active mem0 offset 0: 5 bytes "hello"
  const sections: number[] = [
    0x00,
    0x61,
    0x73,
    0x6d,
    0x01,
    0x00,
    0x00,
    0x00,
    // Type section (id=1, len=5): 1 type: 0x60 0x00 0x01 0x7f
    0x01,
    0x05,
    0x01,
    0x60,
    0x00,
    0x01,
    0x7f,
    // Function section (id=3, len=2): 1 func -> type 0
    0x03,
    0x02,
    0x01,
    0x00,
    // Memory section (id=5, len=4): 1 mem -> flags=1, initial=2, max=4
    0x05,
    0x04,
    0x01,
    0x01,
    0x02,
    0x04,
    // Export section (id=7, len=11): 2 exports (<exportByte> func 0, "mem" mem 0)
    0x07,
    0x0b,
    0x02,
    0x01,
    exportByte,
    0x00,
    0x00,
    0x03,
    0x6d,
    0x65,
    0x6d,
    0x02,
    0x00,
    // Code section (id=10, len=6): 1 body len 4: 0 locals, i32.const 42, end
    0x0a,
    0x06,
    0x01,
    0x04,
    0x00,
    0x41,
    0x2a,
    0x0b,
    // Data section (id=11, len=11): 1 seg mode 0, i32.const 0, end, len 5, "hello"
    0x0b,
    0x0b,
    0x01,
    0x00,
    0x41,
    0x00,
    0x0b,
    0x05,
    0x68,
    0x65,
    0x6c,
    0x6c,
    0x6f,
  ];
  return new Uint8Array(sections);
}

describe('WASM binary section inspector & cold-cost profiler (#5376)', () => {
  it('inspects valid and invalid WebAssembly sections accurately', () => {
    const invalid = inspectWasmBinary(new Uint8Array([1, 2, 3, 4]));
    expect(invalid.valid).toBe(false);
    expect(invalid.memory.hasMemory).toBe(false);

    const wasm = buildMinimalWasmBinary();
    const info = inspectWasmBinary(wasm);
    expect(info.valid).toBe(true);
    expect(info.byteLength).toBe(wasm.byteLength);
    expect(info.gzipBytes).toBeGreaterThan(0);
    expect(info.gzipBytes).toBeLessThanOrEqual(info.byteLength + 32);
    expect(info.importsCount).toBe(0);
    expect(info.exportsCount).toBe(2);
    expect(info.functionCount).toBe(1);
    expect(info.dataSegmentCount).toBe(1);
    expect(info.dataSegmentBytes).toBe(5);
    expect(info.codeSectionBytes).toBe(6);
    expect(info.memory).toEqual({
      hasMemory: true,
      imported: false,
      initialPages: 2,
      maxPages: 4,
      initialBytes: 2 * WASM_PAGE_BYTES,
    });
  });

  it('inspects real repository imported-memory and large-page WASM binaries', () => {
    const carveBytes = new Uint8Array(
      readFileSync(
        join(process.cwd(), '../../packages/worldgen/src/water/carve/wasm/carve-kernel.wasm'),
      ),
    );
    const carve = inspectWasmBinary(carveBytes);
    expect(carve.valid).toBe(true);
    expect(carve.memory.hasMemory).toBe(true);
    expect(carve.memory.initialPages).toBe(96);
    expect(carve.memory.initialBytes).toBe(96 * WASM_PAGE_BYTES);

    const trigBytes = new Uint8Array(
      readFileSync(join(process.cwd(), '../../packages/detmath/wasm/detmath-trig.wasm')),
    );
    const trig = inspectWasmBinary(trigBytes);
    expect(trig.valid).toBe(true);
    expect(trig.importsCount).toBe(2);
    expect(trig.memory.hasMemory).toBe(true);
    expect(trig.memory.imported).toBe(true);
    expect(trig.memory.initialPages).toBe(2);
  });

  it('measures real V8 WASM decode/compile/instantiate and JS vm.Script parse timings', () => {
    const wasm = buildMinimalWasmBinary();
    const wasmProf = profileWasmColdCost(wasm, { samples: 3 });
    expect(wasmProf.base64Bytes).toBeGreaterThan(wasm.byteLength);
    expect(wasmProf.decodeMs).toBeGreaterThanOrEqual(0);
    expect(wasmProf.compileMs).toBeGreaterThanOrEqual(0);
    expect(wasmProf.instantiateMs).not.toBeNull();
    expect(wasmProf.totalMs).toBeCloseTo(
      wasmProf.decodeMs + wasmProf.compileMs + (wasmProf.instantiateMs ?? 0),
      9,
    );

    const jsProf = profileJsModuleLifecycle({
      code: `export function add(a: number, b: number): number { return a + b; }\nexport const B64 = '${'A'.repeat(256)}';`,
      filename: 'sample.ts',
      samples: 3,
    });
    expect(jsProf.compileOk).toBe(true);
    expect(jsProf.rawBytes).toBeGreaterThan(256);
    expect(jsProf.gzipBytes).toBeGreaterThan(0);
    expect(jsProf.jsParseMs).toBeGreaterThanOrEqual(0);
  });

  it('computes amortized break-even calls and per-worker cold overhead accurately', () => {
    const single = computeWasmBreakEven({
      decodeMs: 0.05,
      compileMs: 0.15,
      instantiateMs: 0.05,
      jsColdOffsetMs: 0.05,
      savedMsPerCall: 0.1,
      sessionCalls: 10,
      threadFanOut: 4,
      compiledPerWorker: true,
    });
    expect(single.coldOverheadMs).toBeCloseTo(0.8, 9);
    expect(single.breakEvenCalls).toBe(8);
    expect(single.amortizedNetMs).toBeCloseTo(0.2, 9);

    const unshared = computeWasmBreakEven({
      decodeMs: 0.05,
      compileMs: 0.15,
      instantiateMs: 0.05,
      jsColdOffsetMs: 0,
      savedMsPerCall: 0,
      threadFanOut: 4,
      compiledPerWorker: false,
    });
    expect(unshared.coldOverheadMs).toBeCloseTo(0.25, 9);
    expect(unshared.breakEvenCalls).toBe(Number.POSITIVE_INFINITY);
    expect(unshared.amortizedNetMs).toBeNull();
  });
});

describe('Static importer, thread-realm & residency scanner (#5376)', () => {
  it('classifies eager-boot-resident, lazy-resident, ephemeral, and demo-only modules in a synthetic repo', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-lifecycle-'));
    try {
      const write = (rel: string, content: string | Uint8Array): void => {
        const abs = join(tmp, rel);
        mkdirSync(join(abs, '..'), { recursive: true });
        writeFileSync(abs, content);
      };

      write(
        'packages/core/package.json',
        JSON.stringify({ name: '@arcward/core', exports: { '.': './src/index.ts' } }),
      );
      write(
        'packages/core/src/index.ts',
        "export * from './eager/bytes.ts';\nexport * from './lazy/bytes.ts';\nexport * from './eph/bytes.ts';\nexport * from './demo/bytes.ts';\n",
      );

      const entries: [string, number][] = [
        ['eager', 0x65],
        ['lazy', 0x6c],
        ['eph', 0x70],
        ['demo', 0x64],
      ];
      for (const [dir, exportByte] of entries) {
        const distinctWasm = buildMinimalWasmBinary(exportByte);
        const b64 = Buffer.from(distinctWasm).toString('base64');
        write(`packages/core/src/${dir}/kernel.wasm`, distinctWasm);
        write(
          `packages/core/src/${dir}/bytes.ts`,
          `export const ${dir.toUpperCase()}_B64 = '${b64}';\n`,
        );
      }

      write(
        'apps/web/src/workers/worldgen-boot.ts',
        "import { EAGER_B64 } from '@arcward/core';\nexport const x = EAGER_B64;\n",
      );
      write(
        'apps/web/src/flags/lazy-mod.ts',
        "import { LAZY_B64 } from '@arcward/core';\nexport const y = LAZY_B64;\n",
      );
      write(
        'apps/web/src/integration/start-view-worker.ts',
        "import { EPH_B64 } from '@arcward/core';\nexport const z = EPH_B64;\n",
      );
      write('apps/collector/src/index.ts', 'export const ok = true;\n');

      const report = scanRepoWasmLifecycle({
        repoRoot: tmp,
        samples: 1,
        timestamp: '2026-12-13T00:00:00Z',
      });
      expect(report.totalWasmModules).toBe(4);
      const byName = new Map(report.modules.map((m) => [m.wasmPath, m]));

      const eager = byName.get('packages/core/src/eager/kernel.wasm');
      expect(eager?.residencyClass).toBe('eager-boot-resident');
      expect(eager?.threadRealms).toEqual(['worldgen']);
      expect(eager?.threadFanOut).toBe(WORLDGEN_WORKER_POOL_SIZE);
      expect(eager?.estimatedResidentRamBytes).toBe(
        2 * WASM_PAGE_BYTES * WORLDGEN_WORKER_POOL_SIZE,
      );

      expect(byName.get('packages/core/src/lazy/kernel.wasm')?.residencyClass).toBe(
        'lazy-resident',
      );
      expect(byName.get('packages/core/src/eph/kernel.wasm')?.residencyClass).toBe('ephemeral');
      expect(byName.get('packages/core/src/demo/kernel.wasm')?.residencyClass).toBe('demo-only');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('matches 96-column wrapped bytes.ts payloads whose tail spans a line join and contains base64 + (#6688)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-lifecycle-wrap-'));
    try {
      const write = (rel: string, content: string | Uint8Array): void => {
        const abs = join(tmp, rel);
        mkdirSync(join(abs, '..'), { recursive: true });
        writeFileSync(abs, content);
      };

      // Append a valid WASM custom section (id=0) containing 0xfb,0xef,0xbe (-> "++++" in base64)
      // sized so the final 96-col wrapped line has exactly 4 base64 chars (< 24-char sigTail).
      const base = buildMinimalWasmBinary(0x77);
      // Target total byte length = 75 B => base64 length = 100 chars => 96 + 4 tail.
      const padPayloadLen = 75 - base.length - 4;
      expect(padPayloadLen).toBeGreaterThanOrEqual(3);
      const customPayload = new Uint8Array(padPayloadLen);
      for (let i = 0; i < padPayloadLen; i += 3) {
        customPayload[i] = 0xfb;
        if (i + 1 < padPayloadLen) customPayload[i + 1] = 0xef;
        if (i + 2 < padPayloadLen) customPayload[i + 2] = 0xbe;
      }
      const wasm = new Uint8Array(base.length + 4 + padPayloadLen);
      wasm.set(base, 0);
      wasm[base.length] = 0x00; // custom section id
      wasm[base.length + 1] = 2 + padPayloadLen; // section byte length (< 128)
      wasm[base.length + 2] = 0x01; // name length = 1
      wasm[base.length + 3] = 0x78; // name = 'x'
      wasm.set(customPayload, base.length + 4);

      const b64 = Buffer.from(wasm).toString('base64');
      expect(b64.length % 96).toBe(4);
      expect(b64.slice(-24)).toContain('+');
      const wrappedLines: string[] = [];
      for (let i = 0; i < b64.length; i += 96) {
        wrappedLines.push(`  '${b64.slice(i, i + 96)}'`);
      }

      write(
        'packages/core/package.json',
        JSON.stringify({ name: '@arcward/core', exports: { '.': './src/index.ts' } }),
      );
      write('packages/core/src/index.ts', "export * from './wrapped/bytes.ts';\n");
      write('packages/core/src/wrapped/kernel.wasm', wasm);
      write(
        'packages/core/src/wrapped/bytes.ts',
        `export const WRAPPED_B64 =\n${wrappedLines.join(' +\n')};\n`,
      );
      write('apps/web/src/index.ts', 'export const ok = true;\n');
      write('apps/collector/src/index.ts', 'export const ok = true;\n');

      const report = scanRepoWasmLifecycle({
        repoRoot: tmp,
        samples: 1,
        timestamp: '2026-12-15T00:00:00Z',
      });
      expect(report.totalWasmModules).toBe(1);
      expect(report.modules[0]?.binary.valid).toBe(true);
      expect(report.modules[0]?.bytesTsPath).toBe('packages/core/src/wrapped/bytes.ts');
      expect(report.modules[0]?.jsPairedCost?.compileOk).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('scans the full live repository (>= 100 WASMs) cleanly and formats Markdown', () => {
    const lifecycle = scanRepoWasmLifecycle({ samples: 1 });
    expect(lifecycle.totalWasmModules).toBeGreaterThanOrEqual(100);
    expect(lifecycle.modules.every((m) => m.binary.valid)).toBe(true);
    expect(lifecycle.modules.every((m) => m.bytesTsPath !== null)).toBe(true);
    expect(lifecycle.modules.every((m) => m.jsPairedCost?.compileOk)).toBe(true);
    expect(lifecycle.totalEstimatedResidentRamBytes).toBeGreaterThan(0);
    expect(lifecycle.totalEstimatedMobileResidentRamBytes).toBeGreaterThan(0);
    expect(lifecycle.relaxedSimdViolationCount).toBe(0);
    expect(lifecycle.modules.every((m) => m.binary.sha256.length === 64)).toBe(true);
    expect(lifecycle.modules.every((m) => m.ramToCodeRatio >= 0)).toBe(true);
    expect(
      lifecycle.modules.some((m) => m.residencyClass !== 'demo-only' && m.ramToCodeRatio > 0),
    ).toBe(true);
    expect(lifecycle.byRealm.worldgen).toBeGreaterThan(0);
    expect(lifecycle.byRealm.render).toBeGreaterThan(0);
    expect(lifecycle.byRealm['audio-worklet']).toBeGreaterThan(0);

    const md = formatRepoWasmLifecycleMarkdown(lifecycle);
    expect(md).toContain('WASM/JS Lifecycle & Thread Residency Audit');
    expect(md).toContain('carve-kernel.wasm');

    const report = buildWatVsTsReport({ lifecycleReport: lifecycle });
    const watMd = formatWatVsTsMarkdown(report);
    expect(watMd).toContain('`WAT_RECOMMENDED`');
    expect(watMd).toContain('`WAT_CONSOLIDATE_SHARED_MODULE`');
    expect(watMd).toContain('`ALGO_TS_FIRST`');
    expect(watMd).toContain('`SKIP`');
  });
});

describe('Amortized WAT-vs-TS decision engine & CLI flags (#5376)', () => {
  it('emits WAT_CONSOLIDATE_SHARED_MODULE when cold/worker overhead outweighs session savings, and preserves 0-ulp validity', () => {
    const consolidate = classifyWatVsTsCandidate({
      name: 'rare-worker-kernel',
      packageName: '@arcward/worldgen',
      domain: 'worldgen',
      pureTsMs: 0.4,
      wasmMs: 0.1,
      estimatedWasmBytes: 1800,
      decodeMs: 0.05,
      compileMs: 0.12,
      instantiateMs: 0.03,
      sessionCalls: 2,
      threadFanOut: 4,
      initialMemoryPages: 4,
      callsHostCallbacks: false,
      hasHeapAllocations: false,
      parityMode: '0-ulp',
    });
    expect(consolidate.verdict).toBe('WAT_CONSOLIDATE_SHARED_MODULE');
    expect(consolidate.coldOverheadMs).toBeCloseTo(0.8, 9);
    expect(consolidate.breakEvenCalls).toBe(3);
    expect(consolidate.amortizedNetMs).toBeLessThan(0);
    expect(consolidate.estimatedResidentRamBytes).toBe(4 * WASM_PAGE_BYTES * 4);

    const amortizedWin = classifyWatVsTsCandidate({
      name: 'hot-worker-kernel',
      packageName: '@arcward/worldgen',
      domain: 'worldgen',
      pureTsMs: 0.4,
      wasmMs: 0.1,
      estimatedWasmBytes: 1800,
      decodeMs: 0.05,
      compileMs: 0.12,
      instantiateMs: 0.03,
      sessionCalls: 500,
      threadFanOut: 4,
      initialMemoryPages: 4,
      callsHostCallbacks: false,
      hasHeapAllocations: false,
      parityMode: '0-ulp',
    });
    expect(amortizedWin.verdict).toBe('WAT_RECOMMENDED');
    expect(amortizedWin.amortizedNetMs).toBeGreaterThan(0);

    const zeroUlpMandate = classifyWatVsTsCandidate({
      name: 'deterministic-trig-subms',
      packageName: '@arcward/sim',
      domain: 'sim',
      pureTsMs: 0.02,
      wasmMs: 0.01,
      estimatedWasmBytes: 1500,
      requiresDeterministicZeroUlp: true,
      callsHostCallbacks: false,
      hasHeapAllocations: false,
      parityMode: '0-ulp',
    });
    expect(zeroUlpMandate.verdict).toBe('WAT_RECOMMENDED');
    expect(zeroUlpMandate.reasons.some((r) => r.includes('0-ULP'))).toBe(true);
  });

  it('parses --lifecycle and rejects conflicting CLI mode combinations', () => {
    const parsed = parseBenchArgs([
      '--',
      '--lifecycle',
      '--dist',
      'apps/web/dist',
      '--cold-runs',
      '3',
      '--json',
      '--out',
      '.logs/lifecycle.json',
    ]);
    expect(parsed.lifecycle).toBe(true);
    expect(parsed.distDir).toBe('apps/web/dist');
    expect(parsed.coldRuns).toBe(3);
    expect(parsed.json).toBe(true);
    expect(parsed.out).toBe('.logs/lifecycle.json');
    // Unset when not requested so existing default-args expectations remain untouched.
    const emptyParsed = parseBenchArgs([]);
    expect('lifecycle' in emptyParsed).toBe(false);
    expect('distDir' in emptyParsed).toBe(false);
    expect('coldRuns' in emptyParsed).toBe(false);
    expect(() => parseBenchArgs(['--cold-runs', '0'])).toThrow(/between 1 and 100/);

    expect(() => parseBenchArgs(['--lifecycle', '--gpu-check', 'render-sky'])).toThrow(
      /cannot be combined/,
    );
    expect(() => parseBenchArgs(['--lifecycle', '--flash-check'])).toThrow(/cannot be combined/);
    expect(() => parseBenchArgs(['--visual', '--lifecycle'])).toThrow(/cannot be combined/);
  });

  it('ignores ephemeral dot-directories such as .wrangler/tmp and missing dirs (#6109)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'arcward-6109-'));
    try {
      const write = (rel: string, content: string | Uint8Array): void => {
        const abs = join(tmp, rel);
        mkdirSync(join(abs, '..'), { recursive: true });
        writeFileSync(abs, content);
      };
      const wasm = buildMinimalWasmBinary(0x61);
      const b64 = Buffer.from(wasm).toString('base64');
      write('packages/core/package.json', JSON.stringify({ name: '@arcward/core' }));
      write('packages/core/src/kernel.wasm', wasm);
      write('packages/core/src/bytes.ts', `export const B64 = '${b64}';\n`);
      write(
        'packages/core/src/index.ts',
        "import { B64 } from './bytes.ts'; export const x = B64;\n",
      );
      // Ephemeral Wrangler tmp bundle files (broken/unreadable syntax or missing mid-walk) must be ignored.
      write(
        'apps/collector/.wrangler/tmp/bundle-X5Ox9J/middleware-loader.entry.ts',
        'import "broken\n',
      );
      write(
        'apps/collector/.wrangler/tmp/bundle-X5Ox9J/transient.wasm',
        new Uint8Array([0, 1, 2, 3]),
      );
      write('apps/collector/src/index.ts', 'export const ok = true;\n');

      const report = scanRepoWasmLifecycle({
        repoRoot: tmp,
        samples: 1,
        timestamp: '2026-12-14T00:00:00Z',
      });
      expect(report.totalWasmModules).toBe(1);
      expect(report.modules[0]?.wasmPath).toBe('packages/core/src/kernel.wasm');

      const kernels = scanRepoWasmKernels(tmp);
      expect(kernels.map((k) => k.wasmPath)).toEqual(['packages/core/src/kernel.wasm']);

      const walked: string[] = [];
      walkRepoFiles(join(tmp, 'does-not-exist'), () => true, walked);
      expect(walked).toEqual([]);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
