import { describe, expect, it, vi } from 'vitest';
import { registerServiceWorker, SW_SCOPE, SW_SCRIPT_URL } from '../sw-register.ts';
import { buildSpeculationRulesJson, injectSpeculationRules } from './speculation-rules.ts';
import { toTrustedScriptUrl, toTrustedSpeculationScript } from './trusted-types.ts';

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

describe('Arcward Trusted Types policy (#5918)', () => {
  it('creates policy "arcward" once per factory and wraps /assets/ and /sw.js as TrustedScriptURL', () => {
    const fake = makeFakeTrustedTypesFactory();
    const opts = { trustedTypes: fake.factory, origin: 'https://arcward.app', isDev: false };

    const sw = toTrustedScriptUrl('/sw.js', opts);
    const assetRel = toTrustedScriptUrl('/assets/render-B78SDage.js', opts);
    const assetAbs = toTrustedScriptUrl('https://arcward.app/assets/sim-C0A9vTPH.js', opts);

    expect(fake.factory.createPolicy).toHaveBeenCalledTimes(1);
    expect(fake.getCapturedName()).toBe('arcward');
    expect(sw).toMatchObject({ brand: 'TrustedScriptURL' });
    expect(String(sw)).toBe('/sw.js');
    expect(String(assetRel)).toBe('/assets/render-B78SDage.js');
    expect(String(assetAbs)).toBe('https://arcward.app/assets/sim-C0A9vTPH.js');
  });

  it('rejects external origins, protocol-relative URLs, javascript:, data:, blob:, credentials, and non-/assets/ paths', () => {
    const fake = makeFakeTrustedTypesFactory();
    const opts = { trustedTypes: fake.factory, origin: 'https://arcward.app', isDev: false };

    const badUrls = [
      '',
      '   ',
      'https://evil.example/assets/render.js',
      'http://arcward.app/assets/render.js',
      '//evil.example/assets/render.js',
      'javascript:alert(1)',
      'data:text/javascript,alert(1)',
      'blob:https://arcward.app/1234',
      'file:///Users/paul/app.js',
      'https://user:pass@arcward.app/assets/render.js',
      '/assets/',
      '/assets/../evil.js',
      '/assets/%2e%2e/evil.js',
      '/assets/render.js?foo=1',
      '/assets/render.js#hash',
      '/sw.js?v=1',
      '/src/workers/render.ts',
      '/@fs/packages/audio/src/worklet/wind.ts',
      '/admin/boot.js',
      '/_/reports',
      '/assets/bad\n.js',
      'https:\\\\evil.example/assets/a.js',
    ];

    // Initialize policy once via an allowed URL, then verify both entrypoints & raw callbacks.
    expect(String(toTrustedScriptUrl('/sw.js', opts))).toBe('/sw.js');

    for (const url of badUrls) {
      expect(() => toTrustedScriptUrl(url, opts)).toThrow(TypeError);
    }

    const rules = fake.getCapturedRules();
    expect(rules).not.toBeNull();
    expect(() => rules?.createScriptURL?.('https://evil.example/assets/x.js')).toThrow(TypeError);
    expect(() => rules?.createScriptURL?.('/src/workers/render.ts')).toThrow(TypeError);
  });

  it('allows Vite /src/ worker URLs only when isDev is true and falls back cleanly without trustedTypes', () => {
    const fake = makeFakeTrustedTypesFactory();
    const devOpts = { trustedTypes: fake.factory, origin: 'http://localhost:5173', isDev: true };

    const devWorker = toTrustedScriptUrl('/src/workers/render.ts?worker_file&type=module', devOpts);
    expect(String(devWorker)).toBe('/src/workers/render.ts?worker_file&type=module');
    const devFsWorklet = toTrustedScriptUrl(
      '/@fs/packages/audio/src/worklet/wind.ts?worker_file&type=module',
      devOpts,
    );
    expect(String(devFsWorklet)).toBe(
      '/@fs/packages/audio/src/worklet/wind.ts?worker_file&type=module',
    );

    // No trustedTypes (Node / unsupported browsers): validates and returns raw string cleanly.
    const fallbackSw = toTrustedScriptUrl('/sw.js', { trustedTypes: null, isDev: false });
    expect(fallbackSw).toBe('/sw.js');
    expect(() =>
      toTrustedScriptUrl('https://evil.example/assets/x.js', { trustedTypes: null, isDev: false }),
    ).toThrow(TypeError);
  });

  it('validates speculation rules JSON strictly via TrustedScript and rejects arbitrary JS or HTML', () => {
    const fake = makeFakeTrustedTypesFactory();
    const opts = { trustedTypes: fake.factory };

    const validJson = buildSpeculationRulesJson();
    const trusted = toTrustedSpeculationScript(validJson, opts);
    expect(trusted).toMatchObject({ brand: 'TrustedScript' });
    expect(String(trusted)).toBe(validJson);

    const invalidScripts = [
      '',
      'alert(1)',
      '{"prefetch":[]}</script><script>alert(1)',
      '[]',
      '{}',
      '{"onclick":"alert(1)"}',
      '{"prefetch":"not-an-array"}',
      '{"prefetch":[null]}',
    ];
    for (const bad of invalidScripts) {
      expect(() => toTrustedSpeculationScript(bad, opts)).toThrow(TypeError);
    }
  });

  it('wires registerServiceWorker and injectSpeculationRules through global trustedTypes when present', async () => {
    const fake = makeFakeTrustedTypesFactory();
    const g = globalThis as { trustedTypes?: unknown };
    const prev = g.trustedTypes;
    g.trustedTypes = fake.factory;

    try {
      const register = vi.fn(
        async (
          _scriptURL: string,
          _options?: {
            readonly scope?: string;
            readonly updateViaCache?: 'imports' | 'all' | 'none';
          },
        ) => ({ scope: '/' }) as ServiceWorkerRegistration,
      );
      await registerServiceWorker({
        navigator: { serviceWorker: { register } },
        window: {
          isSecureContext: true,
          location: { hostname: 'arcward.app', pathname: '/', search: '' },
        },
        document: { readyState: 'complete' },
        buildId: '86e0f826d',
      });
      expect(register).toHaveBeenCalledTimes(1);
      const firstCall = register.mock.calls[0];
      expect(firstCall?.[0]).toMatchObject({ brand: 'TrustedScriptURL' });
      expect(String(firstCall?.[0])).toBe(SW_SCRIPT_URL);
      expect(firstCall?.[1]).toEqual({ scope: SW_SCOPE, updateViaCache: 'none' });

      const seenWorkerArgs: unknown[] = [];
      const prevWorker = (globalThis as { Worker?: unknown }).Worker;
      (globalThis as { Worker?: unknown }).Worker = class {
        constructor(url: unknown) {
          seenWorkerArgs.push(url);
        }
        postMessage() {}
        addEventListener() {}
        removeEventListener() {}
        terminate() {}
      };
      try {
        const { defaultWorkers } = await import('../app.ts');
        defaultWorkers('render', 0);
        defaultWorkers('sim', 0);
        defaultWorkers('worldgen', 0);
        expect(seenWorkerArgs).toHaveLength(3);
        for (const arg of seenWorkerArgs) {
          expect(arg).toMatchObject({ brand: 'TrustedScriptURL' });
        }
      } finally {
        if (prevWorker === undefined) {
          delete (globalThis as { Worker?: unknown }).Worker;
        } else {
          (globalThis as { Worker?: unknown }).Worker = prevWorker;
        }
      }

      const appended: Array<{ type: string; textContent: unknown }> = [];
      const ok = injectSpeculationRules({
        document: {
          head: {
            appendChild(node: unknown) {
              appended.push(node as { type: string; textContent: unknown });
              return node;
            },
          },
          querySelector: () => null,
          createElement: () => ({ type: '', textContent: null, setAttribute() {} }),
        },
        location: { pathname: '/r/amber-hollow', search: '' },
        navigator: { connection: { saveData: false } },
        scriptSupports: (t: string) => t === 'speculationrules',
      });
      expect(ok).toBe(true);
      expect(appended[0]?.textContent).toMatchObject({ brand: 'TrustedScript' });
      expect(String(appended[0]?.textContent)).toBe(buildSpeculationRulesJson());
    } finally {
      if (prev === undefined) {
        delete g.trustedTypes;
      } else {
        g.trustedTypes = prev;
      }
    }
  });
});
