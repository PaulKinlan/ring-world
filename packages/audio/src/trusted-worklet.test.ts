import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  addTrustedAudioWorkletModule,
  toTrustedAudioWorkletUrl,
  validateAudioWorkletUrl,
} from './trusted-worklet.ts';

const GLOBAL_POLICY_SYM = Symbol.for('__arcwardTrustedTypesPolicy');

function makeFakeTrustedTypesFactory() {
  let capturedName: string | null = null;
  let capturedRules: {
    createScriptURL?: (input: string) => string;
    createScript?: (input: string) => string;
  } | null = null;

  const createPolicy = vi.fn(
    (
      name: string,
      rules: {
        createScriptURL?: (input: string) => string;
        createScript?: (input: string) => string;
      },
    ) => {
      capturedName = name;
      capturedRules = rules;
      return {
        name,
        createScriptURL: (input: string) => {
          const out = rules.createScriptURL ? rules.createScriptURL(input) : input;
          return {
            brand: 'TrustedScriptURL',
            toString: () => out,
          };
        },
        createScript: (input: string) => {
          const out = rules.createScript ? rules.createScript(input) : input;
          return {
            brand: 'TrustedScript',
            toString: () => out,
          };
        },
      };
    },
  );

  return {
    factory: { createPolicy },
    getCapturedName: () => capturedName,
    getCapturedRules: () => capturedRules,
  };
}

function listNonTestTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listNonTestTs(full));
    } else if (
      entry.isFile() &&
      entry.name.endsWith('.ts') &&
      !entry.name.endsWith('.test.ts') &&
      !entry.name.endsWith('.bench.ts') &&
      !entry.name.endsWith('.d.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

describe('AudioWorklet Trusted Types guard (#6608)', () => {
  it('wraps valid same-origin /assets/ URLs with policy "arcward" once per factory', () => {
    const fake = makeFakeTrustedTypesFactory();
    const opts = { trustedTypes: fake.factory, origin: 'https://arcward.app', isDev: false };

    const rel = toTrustedAudioWorkletUrl('/assets/wind-AbC12345.js', opts);
    const abs = toTrustedAudioWorkletUrl('https://arcward.app/assets/music-XyZ98765.js', opts);
    const asUrl = toTrustedAudioWorkletUrl(
      new URL('https://arcward.app/assets/soundscape-1111aaaa.js'),
      opts,
    );

    expect(fake.factory.createPolicy).toHaveBeenCalledTimes(1);
    expect(fake.getCapturedName()).toBe('arcward');
    expect(rel).toMatchObject({ brand: 'TrustedScriptURL' });
    expect(String(rel)).toBe('/assets/wind-AbC12345.js');
    expect(String(abs)).toBe('https://arcward.app/assets/music-XyZ98765.js');
    expect(String(asUrl)).toBe('https://arcward.app/assets/soundscape-1111aaaa.js');

    // Standalone policy also preserves compatibility with apps/web's /sw.js and speculation rules.
    const rules = fake.getCapturedRules();
    expect(rules?.createScriptURL?.('/sw.js')).toBe('/sw.js');
    expect(rules?.createScript?.('{"prefetch":[{"where":{"href_matches":"/r/*"}}]}')).toBe(
      '{"prefetch":[{"where":{"href_matches":"/r/*"}}]}',
    );
    expect(() => rules?.createScript?.('alert(1)')).toThrow(TypeError);
  });

  it('rejects cross-origin, dangerous schemes, traversal, /sw.js, and dev paths in production', () => {
    const fake = makeFakeTrustedTypesFactory();
    const opts = { trustedTypes: fake.factory, origin: 'https://arcward.app', isDev: false };

    const badUrls = [
      '',
      '   ',
      'https://evil.example/assets/wind.js',
      'http://arcward.app/assets/wind.js',
      '//evil.example/assets/wind.js',
      'javascript:alert(1)',
      'data:text/javascript,alert(1)',
      'blob:https://arcward.app/1234',
      'file:///opt/app/worklet.js',
      'https://user:pass@arcward.app/assets/wind.js',
      '/assets/',
      '/assets/../evil.js',
      '/assets/%2e%2e/evil.js',
      '/assets/%2f/evil.js',
      '/assets/%5c/evil.js',
      '/assets/wind.js?foo=1',
      '/assets/wind.js#hash',
      '/sw.js',
      '/src/worklet/wind.ts',
      '/@fs/packages/audio/src/worklet/wind.ts',
      '/admin/boot.js',
      '/assets/bad\n.js',
      'https:\\\\evil.example/assets/a.js',
    ];

    for (const url of badUrls) {
      expect(() => validateAudioWorkletUrl(url, opts), url).toThrow(TypeError);
      expect(() => toTrustedAudioWorkletUrl(url, opts), url).toThrow(TypeError);
    }
  });

  it('allows Vite /src/ and /@fs/ URLs only when isDev is true', () => {
    const fake = makeFakeTrustedTypesFactory();
    const devOpts = { trustedTypes: fake.factory, origin: 'http://localhost:5173', isDev: true };

    const devSrc = toTrustedAudioWorkletUrl(
      '/src/worklet/wind.ts?worker_file&type=module',
      devOpts,
    );
    const devFs = toTrustedAudioWorkletUrl(
      '/@fs/packages/audio/src/worklet/wind.ts?worker_file&type=module',
      devOpts,
    );
    expect(devSrc).toMatchObject({ brand: 'TrustedScriptURL' });
    expect(String(devSrc)).toBe('/src/worklet/wind.ts?worker_file&type=module');
    expect(devFs).toMatchObject({ brand: 'TrustedScriptURL' });
    expect(String(devFs)).toBe('/@fs/packages/audio/src/worklet/wind.ts?worker_file&type=module');

    expect(() => toTrustedAudioWorkletUrl('/src/', devOpts)).toThrow(TypeError);
    expect(() => toTrustedAudioWorkletUrl('/@fs/', devOpts)).toThrow(TypeError);
    expect(() => toTrustedAudioWorkletUrl('/@fs/../../etc/passwd', devOpts)).toThrow(TypeError);
  });

  it('reuses a pre-existing globalThis[__arcwardTrustedTypesPolicy] without creating a duplicate policy', () => {
    const g = globalThis as Record<symbol, unknown> & { trustedTypes?: unknown };
    const prevTt = g.trustedTypes;
    const prevPolicy = g[GLOBAL_POLICY_SYM];
    const fake = makeFakeTrustedTypesFactory();
    const sharedCreateScriptURL = vi.fn((input: string) => ({
      brand: 'SharedAppTrustedScriptURL',
      toString: () => input,
    }));
    g.trustedTypes = fake.factory;
    g[GLOBAL_POLICY_SYM] = {
      name: 'arcward',
      createScriptURL: sharedCreateScriptURL,
    };

    try {
      const wrapped = toTrustedAudioWorkletUrl('/assets/ambience-1234abcd.js');
      expect(fake.factory.createPolicy).not.toHaveBeenCalled();
      expect(sharedCreateScriptURL).toHaveBeenCalledWith('/assets/ambience-1234abcd.js');
      expect(wrapped).toMatchObject({ brand: 'SharedAppTrustedScriptURL' });
      // Worklet validator still rejects /sw.js even if shared policy permits it.
      expect(() => toTrustedAudioWorkletUrl('/sw.js')).toThrow(TypeError);
    } finally {
      if (prevTt === undefined) delete g.trustedTypes;
      else g.trustedTypes = prevTt;
      if (prevPolicy === undefined) delete g[GLOBAL_POLICY_SYM];
      else g[GLOBAL_POLICY_SYM] = prevPolicy;
    }
  });

  it('passes strings through cleanly when trustedTypes is absent while still blocking javascript:/data:', async () => {
    const addModule = vi.fn(async (_url: unknown) => {});
    const ctx = { audioWorklet: { addModule } } as unknown as BaseAudioContext;

    await addTrustedAudioWorkletModule(ctx, 'mock://water-acoustics.js', { trustedTypes: null });
    expect(addModule).toHaveBeenCalledWith('mock://water-acoustics.js');

    await addTrustedAudioWorkletModule(ctx, 'blob:obsidian-steppe-test', { trustedTypes: null });
    expect(addModule).toHaveBeenLastCalledWith('blob:obsidian-steppe-test');

    await expect(
      addTrustedAudioWorkletModule(ctx, 'javascript:alert(1)', { trustedTypes: null }),
    ).rejects.toThrow(TypeError);
    await expect(
      addTrustedAudioWorkletModule(ctx, 'data:text/javascript,alert(1)', { trustedTypes: null }),
    ).rejects.toThrow(TypeError);
    await expect(addTrustedAudioWorkletModule(ctx, '', { trustedTypes: null })).rejects.toThrow(
      TypeError,
    );
  });

  it('routes addTrustedAudioWorkletModule through trustedTypes and rejects untrusted URLs before calling addModule', async () => {
    const fake = makeFakeTrustedTypesFactory();
    const opts = { trustedTypes: fake.factory, origin: 'https://arcward.app', isDev: false };
    const addModule = vi.fn(async (_url: unknown) => {});
    const ctx = { audioWorklet: { addModule } } as unknown as BaseAudioContext;

    await addTrustedAudioWorkletModule(ctx, '/assets/weather-99aa11bb.js', opts);
    expect(addModule).toHaveBeenCalledTimes(1);
    const passed = addModule.mock.calls[0]?.[0];
    expect(passed).toMatchObject({ brand: 'TrustedScriptURL' });
    expect(String(passed)).toBe('/assets/weather-99aa11bb.js');

    await expect(
      addTrustedAudioWorkletModule(ctx, 'https://evil.example/assets/weather.js', opts),
    ).rejects.toThrow(TypeError);
    expect(addModule).toHaveBeenCalledTimes(1);

    // Sync-throwing addModule returns a rejected Promise rather than throwing synchronously.
    const syncThrowCtx = {
      audioWorklet: {
        addModule: () => {
          throw new Error('sync boom');
        },
      },
    } as unknown as BaseAudioContext;
    await expect(
      addTrustedAudioWorkletModule(syncThrowCtx, '/assets/weather-99aa11bb.js', opts),
    ).rejects.toThrow('sync boom');
  });

  it('enforces zero raw audioWorklet.addModule() sinks outside trusted-worklet.ts across packages/audio/src', () => {
    const srcRoot = import.meta.dirname;
    const files = listNonTestTs(srcRoot);
    const rawViolations: string[] = [];
    let helperCallSites = 0;

    for (const file of files) {
      const rel = relative(srcRoot, file).split(sep).join('/');
      const text = readFileSync(file, 'utf8');
      if (rel === 'trusted-worklet.ts') continue;
      if (/\baudioWorklet\.addModule\s*\(/.test(text)) {
        rawViolations.push(rel);
      }
      const matches = text.match(/\baddTrustedAudioWorkletModule\s*\(/g);
      if (matches) helperCallSites += matches.length;
    }

    expect(rawViolations).toEqual([]);
    expect(helperCallSites).toBe(36);
  });
});
