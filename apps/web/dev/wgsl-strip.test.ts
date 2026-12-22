import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { RingSpec } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromSeed } from '@arcward/ringspec';
import { afterAll, describe, expect, it, vi } from 'vitest';
import viteConfig from '../vite.config.ts';
import {
  isRemovableWgslLine,
  isWgslRawId,
  keepsWgslCommentLine,
  shippedWgslSource,
  stripsWgslFile,
  stripWgslSource,
  UNSTRIPPED_WGSL_FILES,
  wgslModuleCode,
  wgslStrip,
} from './wgsl-strip.ts';

/**
 * Every render module, loaded lazily (and filtered by source text first) only by the
 * anchor-parity guard below to reach WGSL assembly that pass init alone never runs.
 */
const RENDER_MODULES = import.meta.glob<Record<string, unknown>>([
  '../../../packages/render/src/**/*.ts',
  '!../../../packages/render/src/**/*.test.ts',
  '!../../../packages/render/src/**/*.bench.ts',
  '!../../../packages/render/src/**/*workbench*.ts',
  '!../../../packages/render/src/**/*.worker.ts',
]);

const repo = resolve(import.meta.dirname, '../../..');
const RENDER_SRC = join(repo, 'packages/render/src');
const tmp = mkdtempSync(join(tmpdir(), 'arcward-wgsl-strip-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

/** The fake GPU device the anchor guard hands to passes (this file is not WebGPU-typed). */
type FakeDevice = Record<string, unknown>;
interface TextureDesc {
  readonly size:
    | readonly number[]
    | { width: number; height?: number; depthOrArrayLayers?: number };
  readonly format?: string;
  readonly usage?: number;
  readonly mipLevelCount?: number;
}

function listWgsl(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) listWgsl(p, out);
    else if (e.name.endsWith('.wgsl')) out.push(p);
  }
  return out.sort();
}

/** `[start, end)` character spans (each including its newline) of the lines stripping removes. */
function removedSpans(src: string): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = [];
  let start = 0;
  for (const line of src.split('\n')) {
    const end = start + line.length + 1;
    if (isRemovableWgslLine(line)) spans.push([start, end]);
    start = end;
  }
  return spans;
}

function pluginNames(plugins: unknown): string[] {
  return ([plugins] as unknown[])
    .flat(Number.POSITIVE_INFINITY)
    .map((p) => (p && typeof p === 'object' && 'name' in p ? String(p.name) : ''));
}

describe('stripWgslSource (#6534, #6871)', () => {
  it('drops blank lines, whole-line // comments, trailing inline // comments, and trailing spaces while keeping leading indent', () => {
    const src = [
      '// Header comment',
      '',
      'struct S {   ',
      '  // field doc',
      '  a: f32, // trailing comment removed',
      '  b: f32, // @keep-inline-marker',
      '',
      '};\t  ',
      '   \t',
      'fn f() -> f32 { return 1.0; }   // trailing space & comment',
      '',
    ].join('\n');
    expect(stripWgslSource(src)).toBe(
      [
        'struct S {',
        '  a: f32,',
        '  b: f32, // @keep-inline-marker',
        '};',
        'fn f() -> f32 { return 1.0; }',
        '',
      ].join('\n'),
    );
  });

  it('keeps // @ markers, block comments, and // inside nested /* ... */ blocks verbatim', () => {
    const src = [
      '// @rock-lit-begin',
      'fn lit() {}',
      '// @rock-lit-end',
      '/* block',
      '  kept // inside block comment',
      '// inside block, removable',
      '// closes */',
      'fn g() { let x = 1.0; /* inline */ } // trailing after inline block',
      'fn h() { let y = 2.0; } // mention /* in line comment does not open block',
      'fn k() { let z = 3.0; } // still outside block, stripped',
      '/* outer /* nested */ still // inside',
      '*/ fn m() {} // after block closes',
    ].join('\n');
    expect(stripWgslSource(src)).toBe(
      [
        '// @rock-lit-begin',
        'fn lit() {}',
        '// @rock-lit-end',
        '/* block',
        '  kept // inside block comment',
        '// closes */',
        'fn g() { let x = 1.0; /* inline */ }',
        'fn h() { let y = 2.0; }',
        'fn k() { let z = 3.0; }',
        '/* outer /* nested */ still // inside',
        '*/ fn m() {}',
      ].join('\n'),
    );
    expect(keepsWgslCommentLine('// @x')).toBe(true);
    expect(keepsWgslCommentLine('// plain')).toBe(false);
  });

  it('preserves the trailing newline state, CRLF code lines after inline comment trim, and empty input', () => {
    expect(stripWgslSource('fn a() {}')).toBe('fn a() {}');
    expect(stripWgslSource('fn a() {}\n')).toBe('fn a() {}\n');
    expect(stripWgslSource('// x\r\n  fn a() {} // comment \t\r\n')).toBe('  fn a() {}\r\n');
    expect(stripWgslSource('')).toBe('');
    expect(stripWgslSource('// only\n\n')).toBe('');
  });

  it('matches only *.wgsl?raw module ids and skips the unstripped sources', () => {
    expect(isWgslRawId('/r/packages/render/src/post/tonemap.wgsl?raw')).toBe(true);
    expect(isWgslRawId('/r/x.wgsl?import&raw')).toBe(true);
    expect(isWgslRawId('/r/x.wgsl')).toBe(false);
    expect(isWgslRawId('/r/x.wgsl?url')).toBe(false);
    expect(isWgslRawId('/r/x.ts?raw')).toBe(false);
    expect(isWgslRawId('/r/x.wgsl?rawish')).toBe(false);
    expect(stripsWgslFile('/r/packages/render/src/post/tonemap.wgsl')).toBe(true);
    for (const rel of UNSTRIPPED_WGSL_FILES) {
      expect(stripsWgslFile(`/r/${rel}`)).toBe(false);
      expect(stripsWgslFile(`C:\\r\\${rel.replaceAll('/', '\\')}`)).toBe(false);
    }
  });
});

describe('wgslStrip Vite plugin (#6534)', () => {
  it('loads *.wgsl?raw as a stripped, non-inlinable JS string module and ignores other ids', async () => {
    const file = join(tmp, 'demo.wgsl');
    writeFileSync(file, '// doc\n\nfn main() {}\n');
    const plugin = wgslStrip();
    expect(plugin.name).toBe('arcward-wgsl-strip');
    expect(plugin.apply).toBe('build');
    expect(plugin.enforce).toBe('pre');
    const watched: string[] = [];
    const ctx = { addWatchFile: (f: string) => watched.push(f) };
    const load = plugin.load as unknown as (this: typeof ctx, id: string) => Promise<unknown>;
    const out = (await load.call(ctx, `${file}?raw`)) as { code: string; moduleType: string };
    expect(out.moduleType).toBe('js');
    expect(out.code).toBe(`export default String(${JSON.stringify('fn main() {}\n')});`);
    expect(watched).toEqual([file]);
    expect(await load.call(ctx, file)).toBeNull();
    expect(await load.call(ctx, `${file}?url`)).toBeNull();
    // The module evaluates to exactly the stripped text.
    const evaluated = new Function(`${out.code.replace('export default', 'return')}`)();
    expect(evaluated).toBe('fn main() {}\n');
  });

  it('ships unstripped sources verbatim, still as non-inlinable strings', () => {
    for (const rel of UNSTRIPPED_WGSL_FILES) {
      const file = join(repo, rel);
      const src = readFileSync(file, 'utf8');
      expect(wgslModuleCode(file, src)).toBe(`export default String(${JSON.stringify(src)});`);
    }
    const file = join(RENDER_SRC, 'post/tonemap.wgsl');
    const src = readFileSync(file, 'utf8');
    expect(wgslModuleCode(file, src)).toBe(
      `export default String(${JSON.stringify(stripWgslSource(src))});`,
    );
  });

  it('runs in the production build and worker build only, never in dev serve', () => {
    const buildCfg =
      typeof viteConfig === 'function'
        ? viteConfig({ command: 'build', mode: 'production' })
        : viteConfig;
    const serveCfg =
      typeof viteConfig === 'function'
        ? viteConfig({ command: 'serve', mode: 'development' })
        : viteConfig;
    expect(pluginNames(buildCfg.plugins)).toContain('arcward-wgsl-strip');
    expect(pluginNames(serveCfg.plugins)).not.toContain('arcward-wgsl-strip');
    const buildWorker = buildCfg.worker?.plugins;
    const serveWorker = serveCfg.worker?.plugins;
    expect(typeof buildWorker).toBe('function');
    expect(pluginNames(typeof buildWorker === 'function' ? buildWorker() : [])).toEqual([
      'arcward-wgsl-strip',
    ]);
    expect(pluginNames(typeof serveWorker === 'function' ? serveWorker() : [])).toEqual([]);
  });
});

describe('render WGSL sources under stripping (#6534)', () => {
  const files = listWgsl(RENDER_SRC);
  const sources = files.map((f) => [f, readFileSync(f, 'utf8')] as const);

  it('removes only code indentation from the sky and water bodies after comment stripping', () => {
    for (const rel of ['sky/sky', 'atmosphere-hifi/hifi-sky', 'water/water']) {
      const file = join(RENDER_SRC, `${rel}.wgsl`);
      const src = readFileSync(file, 'utf8');
      const stripped = stripWgslSource(src);
      const compact = shippedWgslSource(file, src);
      expect(compact.length).toBeLessThan(stripped.length);
      expect(compact.split('\n'), rel).toEqual(
        stripped.split('\n').map((line) => (/^\s*[@/]/.test(line) ? line : line.trimStart())),
      );
    }
    const src = '  // @marker\r\n  fn f() {}\r\n';
    expect(wgslModuleCode('packages/render/src/water/water.wgsl', src)).toBe(
      `export default String(${JSON.stringify('  // @marker\r\nfn f() {}\r\n')});`,
    );
    expect(wgslModuleCode('other/water.wgsl', src)).toBe(
      `export default String(${JSON.stringify(src)});`,
    );
  });

  it('trims a meaningful share of shader text and keeps the // @ markers', () => {
    let before = 0;
    let after = 0;
    for (const [f, src] of sources) {
      before += src.length;
      after += shippedWgslSource(f, src).length;
    }
    expect(files.length).toBeGreaterThan(100);
    // ~17% of render WGSL source bytes on 2026-12-15; fail loudly if trimming silently stops.
    expect(1 - after / before).toBeGreaterThan(0.1);
    for (const rel of UNSTRIPPED_WGSL_FILES) {
      expect(files, `${rel} must exist (remove stale entries)`).toContain(join(repo, rel));
    }
    const expectMarkers = (suffix: string, markers: readonly string[]) => {
      const entry = sources.find(([f]) => f.endsWith(suffix));
      expect(entry, `${suffix} must exist`).toBeDefined();
      const stripped = shippedWgslSource(entry?.[0] ?? '', entry?.[1] ?? '');
      for (const m of markers) expect(stripped).toContain(m);
    };
    expectMarkers('groundcover/rock.wgsl', ['// @rock-lit-begin', '// @rock-lit-end']);
    expectMarkers('terrain/terrain.wgsl', [
      '// @terrain-tail-begin',
      '// @terrain-land-spec-begin',
      '// @terrain-land-spec-end',
    ]);
    expectMarkers('groundcover/scatter.wgsl', [
      '// @scatter-compact-begin',
      '// @scatter-compact-end',
    ]);
    expectMarkers('vegetation-look/foliage.wgsl', [
      '// @shade-foliage-begin',
      '// @shade-foliage-end',
    ]);
  });

  it('keeps every runtime shader anchor matching the same code after stripping', async () => {
    // Record every needle (string or RegExp) that render code searches a WGSL-sized string for
    // while modules compose their shaders, then prove the build's stripping changes none of the
    // matches in the shader sources those strings came from.
    interface Use {
      readonly needle: string | RegExp;
      global: boolean;
      readonly haystacks: Set<string>;
    }
    const uses = new Map<string, Use>();
    const proto = String.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;
    const methods = [
      'replace',
      'replaceAll',
      'indexOf',
      'lastIndexOf',
      'includes',
      'split',
      'startsWith',
      'endsWith',
      'match',
      'matchAll',
      'search',
    ] as const;
    const originals = new Map(methods.map((m) => [m, proto[m] as (...args: unknown[]) => unknown]));
    const origIncludes = String.prototype.includes;
    const looksLikeWgsl = (s: string): boolean =>
      s.length >= 64 && origIncludes.call(s, 'fn ') && origIncludes.call(s, '{');
    let recording = true;
    for (const m of methods) {
      const original = originals.get(m) as (...args: unknown[]) => unknown;
      proto[m] = function (this: unknown, needle: unknown, ...rest: unknown[]) {
        if (recording && typeof this === 'string' && looksLikeWgsl(this)) {
          const isRe = needle instanceof RegExp;
          if ((typeof needle === 'string' && needle.length >= 2) || isRe) {
            const key = isRe ? `re:${String(needle)}` : `s:${needle as string}`;
            let use = uses.get(key);
            if (!use) {
              use = { needle: needle as string | RegExp, global: false, haystacks: new Set() };
              uses.set(key, use);
            }
            // Global replacement or splitting only rewrites comment text when a match sits wholly
            // inside a removed comment line; first-match and presence lookups must not move.
            if (
              m === 'replaceAll' ||
              m === 'split' ||
              m === 'matchAll' ||
              (isRe && needle.global)
            ) {
              use.global = true;
            }
            if (use.haystacks.size < 32) use.haystacks.add(this);
          }
        }
        return original.call(this, needle, ...rest);
      };
    }

    vi.stubGlobal('GPUShaderStage', { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
    vi.stubGlobal('GPUBufferUsage', {
      MAP_READ: 1,
      MAP_WRITE: 2,
      COPY_SRC: 4,
      COPY_DST: 8,
      INDEX: 16,
      VERTEX: 32,
      UNIFORM: 64,
      STORAGE: 128,
      INDIRECT: 256,
      QUERY_RESOLVE: 512,
    });
    vi.stubGlobal('GPUTextureUsage', {
      COPY_SRC: 1,
      COPY_DST: 2,
      TEXTURE_BINDING: 4,
      STORAGE_BINDING: 8,
      RENDER_ATTACHMENT: 16,
    });
    vi.stubGlobal('GPUMapMode', { READ: 1, WRITE: 2 });
    vi.stubGlobal('GPUColorWrite', { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 });

    let shaderModules = 0;
    try {
      vi.resetModules();
      const anyHandler: ProxyHandler<object> = {
        get(target, prop) {
          if (prop === 'then') return undefined;
          if (prop === Symbol.toPrimitive) return () => 0;
          if (typeof prop === 'symbol') return undefined;
          if (prop in target) return (target as Record<string, unknown>)[prop];
          return any();
        },
        apply: () => any(),
        construct: () => any() as object,
      };
      const any = (): unknown => new Proxy(() => {}, anyHandler);
      const obj = <T extends object>(base: T): T => new Proxy(base, anyHandler) as T;
      const device = (features: readonly string[]): FakeDevice =>
        obj({
          features: new Set(features),
          limits: new Proxy({}, { get: (_t, p) => (p === 'then' ? undefined : 65536) }),
          lost: new Promise<never>(() => {}),
          queue: obj({
            writeBuffer() {},
            writeTexture() {},
            submit() {},
            onSubmittedWorkDone: () => Promise.resolve(),
          }),
          createShaderModule: () => {
            shaderModules++;
            return obj({ getCompilationInfo: () => Promise.resolve({ messages: [] }) });
          },
          createBuffer: (desc: { size?: number; usage?: number }) =>
            obj({
              size: desc.size,
              usage: desc.usage,
              mapState: 'unmapped',
              getMappedRange: () => new ArrayBuffer(Math.max(4, Number(desc.size) || 4)),
              unmap() {},
              destroy() {},
              mapAsync: () => Promise.resolve(),
            }),
          createTexture: (desc: TextureDesc) => {
            const size = desc.size;
            const dims: readonly number[] =
              'width' in size ? [size.width, size.height ?? 1, size.depthOrArrayLayers ?? 1] : size;
            return obj({
              width: dims[0] ?? 1,
              height: dims[1] ?? 1,
              depthOrArrayLayers: dims[2] ?? 1,
              format: desc.format,
              usage: desc.usage,
              mipLevelCount: desc.mipLevelCount ?? 1,
              createView: () => any(),
              destroy() {},
            });
          },
          createRenderPipelineAsync: () => Promise.resolve(any()),
          createComputePipelineAsync: () => Promise.resolve(any()),
          popErrorScope: () => Promise.resolve(null),
          pushErrorScope() {},
          addEventListener() {},
          removeEventListener() {},
          destroy() {},
        }) as unknown as FakeDevice;
      const settle = (p: unknown): Promise<unknown> =>
        Promise.race([Promise.resolve(p).catch(() => {}), new Promise((r) => setTimeout(r, 1500))]);

      // 1. Evaluate every WGSL-assembling module (module-scope compositions) and call each
      //    exported shader builder with common flag variants, reaching option-gated paths such
      //    as `buildTerrainClipmapShaderWgsl` that pass init alone never runs.
      const BUILDER_RE = /^(?:build|compose|create)\w*(?:Wgsl|WGSL|Shader|ShaderSource|Source)$/;
      const VARIANTS: readonly unknown[][] = [[], [false], [true], [true, true], [false, false]];
      for (const [rel, load] of Object.entries(RENDER_MODULES)) {
        const text = readFileSync(resolve(import.meta.dirname, rel), 'utf8');
        if (!/\.wgsl\?raw|Wgsl|WGSL/.test(text)) continue;
        let mod: Record<string, unknown>;
        try {
          mod = await load();
        } catch {
          continue;
        }
        for (const [name, value] of Object.entries(mod)) {
          if (typeof value !== 'function' || !BUILDER_RE.test(name)) continue;
          for (const args of VARIANTS) {
            try {
              await settle((value as (...a: unknown[]) => unknown)(...args));
            } catch {}
          }
        }
      }

      // 2. Initialise every pass on a fake device (open ring with shader-f16, closed cylinder
      //    without) so runtime shader assembly runs too.
      // Through the module glob, not `@arcward/render`, so this node-typed file never pulls the
      // WebGPU-typed render package into `tsconfig.node.json`.
      const lazy = (await RENDER_MODULES[
        '../../../packages/render/src/frame/passes-lazy.ts'
      ]?.()) as { discoverLazyPasses: () => Array<{ load: () => Promise<unknown> }> } | undefined;
      expect(lazy).toBeDefined();
      const rings: RingSpec[] = [
        ringSpecFromSeed(0x2026_6534n, 'great', presets.great).spec,
        ringSpecFromSeed(0x2026_6535n, 'orbital', cylinderPresets.islandThreeBanded).spec,
      ];
      for (const entry of lazy?.discoverLazyPasses() ?? []) {
        let mod: Record<string, unknown>;
        try {
          mod = (await entry.load()) as unknown as Record<string, unknown>;
        } catch {
          continue;
        }
        for (const [i, ring] of rings.entries()) {
          const features = i === 0 ? ['shader-f16', 'subgroups', 'timestamp-query'] : [];
          try {
            const factory = mod.default as () => {
              init: (d: FakeDevice, r: RingSpec) => unknown;
              destroy?: () => void;
            };
            const pass = factory();
            await settle(pass.init(device(features), ring));
            try {
              pass.destroy?.();
            } catch {}
          } catch {}
        }
      }
    } finally {
      recording = false;
      for (const m of methods) proto[m] = originals.get(m) as (...args: unknown[]) => unknown;
      vi.unstubAllGlobals();
      vi.resetModules();
    }

    // The harness must reach shader assembly, including the `// @rock-lit-*` slice.
    expect(shaderModules).toBeGreaterThan(100);
    expect(uses.has('s:// @rock-lit-begin')).toBe(true);

    const positions = (hay: string, needle: string | RegExp): Array<readonly [number, number]> => {
      if (typeof needle === 'string') {
        const at: Array<readonly [number, number]> = [];
        for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
          at.push([i, i + needle.length]);
        }
        return at;
      }
      const g = new RegExp(
        needle.source,
        needle.flags.includes('g') ? needle.flags : `${needle.flags}g`,
      );
      return [...hay.matchAll(g)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length] as const);
    };
    // Distinctive code lines of each source, to tell which sources a searched string contains.
    const codeLines = new Map(
      sources.map(([f, src]) => {
        const code = src.split('\n').filter((l) => !isRemovableWgslLine(l));
        const long = code.filter((l) => l.trim().length >= 32);
        return [f, long.length >= 3 ? long : code.filter((l) => l.trim().length >= 12)] as const;
      }),
    );
    const feeds = (file: string, hay: string): boolean => {
      const lines = codeLines.get(file) ?? [];
      // No distinctive line to test with: check conservatively.
      if (lines.length === 0) return true;
      const need = Math.min(3, lines.length);
      let found = 0;
      for (const l of lines) {
        if (hay.includes(l) && ++found >= need) return true;
      }
      return false;
    };

    /** Anchor matches that change when the sources `strips(file)` selects are stripped. */
    const violationsFor = (strips: (file: string) => boolean): string[] => {
      const violations: string[] = [];
      for (const [file, src] of sources) {
        if (!strips(file)) continue;
        const spans = removedSpans(src);
        const out = stripsWgslFile(file) ? shippedWgslSource(file, src) : stripWgslSource(src);
        if (out === src) continue;
        const touches = (a: number, b: number) => spans.some(([s, e]) => a < e && b > s);
        // Inside the removed text entirely (possibly across consecutive removed lines).
        const inside = (a: number, b: number) => {
          let at = a;
          for (const [s, e] of spans) {
            if (e <= at) continue;
            if (s > at) return false;
            at = e;
            if (at >= b) return true;
          }
          return false;
        };
        const rel = relative(repo, file);
        for (const use of uses.values()) {
          const before = positions(src, use.needle);
          const after = positions(out, use.needle);
          if (before.length === 0 && after.length === 0) continue;
          if (![...use.haystacks].some((h) => feeds(file, h))) continue;
          const removedWhole = before.filter(([a, b]) => inside(a, b)).length;
          const straddles = before.some(([a, b]) => touches(a, b) && !inside(a, b));
          const ok = use.global
            ? !straddles && after.length === before.length - removedWhole
            : !before.some(([a, b]) => touches(a, b)) && after.length === before.length;
          if (!ok) {
            const label =
              typeof use.needle === 'string' ? JSON.stringify(use.needle) : String(use.needle);
            violations.push(`${rel}: ${label.slice(0, 120)} (${before.length} -> ${after.length})`);
          }
        }
      }
      return violations;
    };

    expect(UNSTRIPPED_WGSL_FILES).toEqual([]);
    // What the build ships changes no anchor match, and stripping every source breaks none.
    expect(violationsFor(stripsWgslFile)).toEqual([]);
    expect(violationsFor(() => true)).toEqual([]);
  }, 120_000);
});
