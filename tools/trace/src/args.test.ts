import { describe, expect, it } from 'vitest';
import { ArgError, DEFAULT_OUT, parseArgs, slugFor, targetUrl } from './args.ts';
import { launchOptions, traceFileName, tracingParams } from './record.ts';

describe('targets', () => {
  const base = 'http://localhost:5173';
  it('turns addresses, ring names, URLs and scenes into URLs', () => {
    expect(targetUrl('/r/amber-hollow/tavu/1,2', base)).toBe(
      'http://localhost:5173/r/amber-hollow/tavu/1,2',
    );
    expect(targetUrl('r/amber-hollow', base)).toBe('http://localhost:5173/r/amber-hollow');
    expect(targetUrl('amber-hollow', base)).toBe('http://localhost:5173/r/amber-hollow');
    expect(targetUrl('https://x.test/w/a', base)).toBe('https://x.test/w/a');
    expect(parseArgs(['--scene', 'arch-flyover'], {}).url).toBe(
      'http://localhost:5173/?bench=arch-flyover',
    );
  });
  it('strips multiple trailing slashes from --base for targets and scenes (#522)', () => {
    expect(targetUrl('amber-hollow', 'http://localhost:5173///')).toBe(
      'http://localhost:5173/r/amber-hollow',
    );
    expect(targetUrl('/r/amber-hollow', 'http://localhost:5173//')).toBe(
      'http://localhost:5173/r/amber-hollow',
    );
    expect(parseArgs(['--base', 'http://localhost:5173//', '--scene', 'arch'], {}).url).toBe(
      'http://localhost:5173/?bench=arch',
    );
  });
  it('makes file-safe slugs', () => {
    expect(slugFor('http://h/r/amber-hollow/tavu/4821.3,-112.8')).toBe(
      'r-amber-hollow-tavu-4821.3-112.8',
    );
    expect(slugFor('http://h/?bench=arch')).toBe('bench-arch');
  });
});

describe('arguments', () => {
  it('defaults: all, 10 s, headed, json, .logs/traces', () => {
    const a = parseArgs(['amber'], {});
    expect(a).toMatchObject({
      preset: 'all',
      seconds: 10,
      headless: false,
      format: 'json',
      out: DEFAULT_OUT,
    });
  });
  it('reads options and the environment', () => {
    const a = parseArgs(
      [
        '--preset',
        'gpu',
        '--seconds',
        '3',
        '--headless',
        '/r/x',
        '--chrome-arg',
        '--foo',
        '--out',
        'tr',
      ],
      { ARCWARD_CHROMIUM: '/c/chrome', ARCWARD_BASE: 'https://b.test', INIT_CWD: '/home/p' },
    );
    expect(a).toMatchObject({
      url: 'https://b.test/r/x',
      preset: 'gpu',
      seconds: 3,
      headless: true,
      chrome: '/c/chrome',
      chromeArgs: ['--foo'],
      out: '/home/p/tr',
    });
  });
  it('rejects bad input', () => {
    expect(() => parseArgs([], {})).toThrow(ArgError);
    expect(() => parseArgs(['--preset', 'nope', 'x'], {})).toThrow(/unknown preset/);
    expect(() => parseArgs(['a', 'b'], {})).toThrow(ArgError);
    expect(() => parseArgs(['--seconds', '0', 'a'], {})).toThrow(ArgError);
    expect(() => parseArgs(['--seconds', 'Infinity', 'a'], {})).toThrow(ArgError);
    expect(() => parseArgs(['--seconds', 'NaN', 'a'], {})).toThrow(ArgError);
    expect(() => parseArgs(['--seconds', '-2', 'a'], {})).toThrow(ArgError);
    expect(() => parseArgs(['-x'], {})).toThrow(/unknown option -x/);
    expect(() => parseArgs(['-x', 'amber-hollow'], {})).toThrow(/unknown option -x/);
    expect(() => parseArgs(['--unknown', 'amber-hollow'], {})).toThrow(/unknown option --unknown/);
  });
  it('still allows single-dash negative category filters (#522)', () => {
    const a = parseArgs(['--categories', '-gpu', 'amber-hollow'], {});
    expect(a.categories).toBe('-gpu');
    expect(a.url).toBe('http://localhost:5173/r/amber-hollow');
  });
});

describe('launch and tracing parameters', () => {
  it('headless uses SwiftShader WebGPU and full Chromium; a channel name picks installed Chrome', () => {
    const h = launchOptions(parseArgs(['--headless', 'a'], {}));
    expect(h.args).toContain('--use-webgpu-adapter=swiftshader');
    expect(h.channel).toBe('chromium');
    const c = launchOptions(parseArgs(['--chrome', 'chrome-canary', 'a'], {}));
    expect(c).toMatchObject({ channel: 'chrome-canary', headless: false });
    expect(c.args).not.toContain('--use-webgpu-adapter=swiftshader');
    expect(launchOptions(parseArgs(['--chrome', '/bin/c', 'a'], {})).executablePath).toBe('/bin/c');
  });
  it('streams the chosen format with memory dumps where the preset asks', () => {
    const p = tracingParams(parseArgs(['--format', 'proto', 'a'], {})) as {
      streamFormat: string;
      transferMode: string;
      traceConfig: { memoryDumpConfig?: unknown; includedCategories: string[] };
    };
    expect(p.streamFormat).toBe('proto');
    expect(p.transferMode).toBe('ReturnAsStream');
    expect(p.traceConfig.memoryDumpConfig).toBeDefined();
    expect(p.traceConfig.includedCategories.length).toBeGreaterThan(40);
  });
});

describe('file names', () => {
  it('differ for runs in the same second and include the host', () => {
    const a = parseArgs(['https://preview.test/r/x'], {});
    const now = new Date('2026-12-08T01:00:00Z');
    const n1 = traceFileName(a, 'json.gz', now);
    const n2 = traceFileName(a, 'json.gz', now);
    expect(n1).not.toBe(n2);
    expect(n1).toMatch(/^2026-12-08T010000-preview\.test-r-x-all-[0-9a-f]{6}\.json\.gz$/);
  });

  it('guards blank env base, huge --seconds, invalid Date, prototype preset & path traversal tokens', () => {
    const parsed = parseArgs(['amber-hollow'], { ARCWARD_BASE: '   ', ARCWARD_CHROMIUM: '' });
    expect(parsed.url).toBe('http://localhost:5173/r/amber-hollow');
    expect(parsed.chrome).toBeUndefined();
    expect(() => parseArgs(['amber-hollow', '--seconds', '1e308'], {})).toThrow();
    expect(() => parseArgs(['amber-hollow', '--base', '   '], {})).toThrow();
    expect(() => parseArgs(null as never, null as never)).toThrow();

    const params = tracingParams({
      ...parsed,
      preset: 'toString' as unknown as typeof parsed.preset,
    }) as { traceConfig: { includedCategories: string[] } };
    expect(params.traceConfig.includedCategories.length).toBeGreaterThan(40);

    const safeName = traceFileName(
      { ...parsed, slug: '../../etc/passwd', preset: 'constructor' as never },
      '../pftrace',
      new Date('invalid'),
    );
    expect(safeName).not.toContain('..');
    expect(safeName).not.toContain('/');
    expect(safeName).toMatch(/^\d{4}-\d{2}-\d{2}T\d{6}-/);

    // Whitespace-only --scene / --out / --chrome values are rejected cleanly.
    expect(() => parseArgs(['--scene', '   '], {})).toThrow();
    expect(() => parseArgs(['amber-hollow', '--out', '   '], {})).toThrow();
  });
});
