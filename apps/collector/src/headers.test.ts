import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from './env.ts';
import {
  compressionDictionaryHeader,
  HELP_WEBGPU_COPY_SCRIPT,
  hasOptedOut,
  isPublicFeedPath,
  isPublicSameOriginJsonPath,
  isPublicSocialAssetPath,
  isStaticSubresourcePath,
  PERMISSIONS_POLICY,
  securityHeaders,
  staticAssetHeaders,
  TRUSTED_TYPES_DIRECTIVES,
  withHeaders,
} from './headers.ts';
import worker from './worker.ts';

const env = { ISOLATION_MODE: 'enforce', ENV: 'dev' } as Env;

describe('securityHeaders', () => {
  it('sends isolation and reporting headers', () => {
    const h = new Map(
      securityHeaders({ origin: 'https://a.test', mode: 'enforce', optedOut: false }),
    );
    expect(h.get('Cross-Origin-Opener-Policy')).toBe('same-origin; report-to="default"');
    expect(h.get('Cross-Origin-Embedder-Policy')).toBe('require-corp; report-to="default"');
    expect(h.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(h.get('Reporting-Endpoints')).toBe('default="https://a.test/_/reports"');
    expect(h.get('Document-Policy')).toBe('include-js-call-stacks-in-crash-reports');
    expect(h.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY);
  });

  it('uses the -Report-Only forms in report-only mode', () => {
    const h = new Map(
      securityHeaders({ origin: 'https://a.test', mode: 'report-only', optedOut: false }),
    );
    expect(h.has('Cross-Origin-Opener-Policy')).toBe(false);
    expect(h.get('Cross-Origin-Opener-Policy-Report-Only')).toContain('same-origin');
    expect(h.get('Cross-Origin-Embedder-Policy-Report-Only')).toContain('require-corp');
    expect(h.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY);
  });

  it('leaves out every reporting header when opted out, but keeps isolation', () => {
    const h = new Map(
      securityHeaders({ origin: 'https://a.test', mode: 'enforce', optedOut: true }),
    );
    expect(h.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(h.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(h.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY);
    expect(h.has('Reporting-Endpoints')).toBe(false);
    expect(h.has('Document-Policy')).toBe(false);
    for (const v of h.values()) expect(v).not.toContain('report-to');
  });
});

describe('document CSP', () => {
  function documentHeaders(mode: 'enforce' | 'report-only', headers = {}) {
    return withHeaders(
      new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
      new Request('https://a.test/', { headers }),
      { ...env, CSP_MODE: mode },
    ).headers;
  }

  it('protects the phone benchmark like the main document without a nonce', async () => {
    const res = await worker.fetch(new Request('https://a.test/bench/phone/'), {
      ...env,
      ENV: 'preview',
      ASSETS: {
        fetch: async () => new Response('phone', { headers: { 'Content-Type': 'text/html' } }),
      },
    } as Env);
    expect(await res.text()).toBe('phone');
    expect(res.headers.get('Content-Security-Policy')).toBe(
      documentHeaders('enforce').get('Content-Security-Policy'),
    );
    expect(res.headers.get('Cross-Origin-Embedder-Policy')).toContain('require-corp');
    expect(res.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it.each(['/admin', '/admin/perf', '/day/today'])(
    'authorizes the intended inline script on %s with a fresh nonce',
    async (path) => {
      const deployment = {
        ...env,
        CSP_MODE: 'enforce',
        ASSETS: {
          fetch: async () =>
            new Response('<head></head>', { headers: { 'Content-Type': 'text/html' } }),
        },
      } as Env;
      async function load() {
        const res = await worker.fetch(new Request(`https://a.test${path}`), deployment);
        const policy = res.headers.get('Content-Security-Policy');
        const nonce = (await res.text()).match(/<script[^>]* nonce="([\w-]+)"/u)?.[1];
        expect(nonce).toBeTruthy();
        expect(policy?.split('; ').find((d) => d.startsWith('script-src '))).toContain(
          `'nonce-${nonce}'`,
        );
        return nonce;
      }
      const [first, second] = await Promise.all([load(), load()]);
      expect(second).not.toBe(first);
    },
  );

  it.each(['prod', 'preview'] as const)(
    'enforces by default on %s without changing binary CSP',
    (ENV) => {
      const request = new Request('https://a.test/');
      const deployment = { ...env, ENV };
      const html = new Response('', { headers: { 'Content-Type': 'text/html' } });
      expect(
        withHeaders(html, request, deployment).headers.get('Content-Security-Policy'),
      ).toContain("script-src 'self'");
      const sandbox = "default-src 'none'; sandbox";
      const image = new Response('', {
        headers: { 'Content-Type': 'image/png', 'Content-Security-Policy': sandbox },
      });
      expect(withHeaders(image, request, deployment).headers.get('Content-Security-Policy')).toBe(
        sandbox,
      );
    },
  );

  it('limits scripts, workers and connections without allowing arbitrary inline JS or eval', () => {
    const h = documentHeaders('enforce');
    const directives = h.get('Content-Security-Policy')?.split('; ');
    expect(directives).toEqual(
      expect.arrayContaining([
        "default-src 'self'",
        expect.stringMatching(/^script-src 'self' 'wasm-unsafe-eval' 'sha256-[\w+/]{43}='$/),
        "worker-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
        "require-trusted-types-for 'script'",
        'trusted-types arcward',
        'report-to default',
      ]),
    );
    // Trusted Types is enforced in Content-Security-Policy; no redundant report-only header (#6628).
    expect(h.has('Content-Security-Policy-Report-Only')).toBe(false);
    expect(h.get('Reporting-Endpoints')).toBe('default="https://a.test/_/reports"');
  });

  it('can stage reporting without weakening isolation and respects telemetry opt-out', () => {
    const h = documentHeaders('report-only');
    expect(h.get('Content-Security-Policy-Report-Only')).toBe(
      documentHeaders('enforce').get('Content-Security-Policy'),
    );
    expect(h.has('Content-Security-Policy')).toBe(false);
    expect(h.get('Cross-Origin-Embedder-Policy')).toContain('require-corp');
    for (const optOut of [{ 'Sec-GPC': '1' }, { Cookie: 'arcward_telemetry=off' }]) {
      const optedOut = documentHeaders('enforce', optOut);
      expect(optedOut.get('Content-Security-Policy')).toContain("default-src 'self'");
      expect(optedOut.get('Content-Security-Policy')).toContain(TRUSTED_TYPES_DIRECTIVES);
      expect(optedOut.get('Content-Security-Policy')).not.toContain('report-to');
      expect(optedOut.has('Reporting-Endpoints')).toBe(false);
      expect(optedOut.has('Content-Security-Policy-Report-Only')).toBe(false);
    }
  });
});

describe('hasOptedOut', () => {
  const req = (headers: Record<string, string>) => new Request('https://a.test/', { headers });
  it('reads the cookie and Sec-GPC', () => {
    expect(hasOptedOut(req({}))).toBe(false);
    expect(hasOptedOut(req({ Cookie: 'a=1; arcward_telemetry=off' }))).toBe(true);
    expect(hasOptedOut(req({ Cookie: 'arcward_telemetry=on' }))).toBe(false);
    expect(hasOptedOut(req({ Cookie: 'xarcward_telemetry=off' }))).toBe(false);
    expect(hasOptedOut(req({ 'Sec-GPC': '1' }))).toBe(true);
    // Multiple cookies or uppercase OFF must fail closed (privacy-safe), and nullish requests must not throw.
    expect(hasOptedOut(req({ Cookie: 'arcward_telemetry=on; arcward_telemetry=off' }))).toBe(true);
    expect(hasOptedOut(req({ Cookie: 'arcward_telemetry=OFF' }))).toBe(true);
    expect(hasOptedOut(null as unknown as Request)).toBe(false);
  });

  it('sanitizes quotes and control characters out of Reporting-Endpoints origin', () => {
    const h = new Map(
      securityHeaders({
        origin: 'https://a.test"\r\nX-Injected: 1',
        mode: 'enforce',
        optedOut: false,
      }),
    );
    const rep = h.get('Reporting-Endpoints') ?? '';
    expect(rep).toBe('default="https://a.testX-Injected: 1/_/reports"');
    expect(rep).not.toContain('\r');
    expect(rep).not.toContain('\n');
  });
});

describe('withHeaders', () => {
  it('copies immutable responses and merges Vary', () => {
    const original = Response.redirect('https://a.test/x', 302);
    const out = withHeaders(original, new Request('https://a.test/'), env);
    expect(out.status).toBe(302);
    expect(out.headers.get('Cross-Origin-Embedder-Policy')).toContain('require-corp');
    const vary = withHeaders(
      new Response('x', { headers: { Vary: 'Accept-Encoding' } }),
      new Request('https://a.test/'),
      env,
    );
    expect(vary.headers.get('Vary')).toBe('Accept-Encoding, Cookie, Sec-GPC');
  });

  it('sets CORP: cross-origin and omits Vary strictly on /_/og/card.png, /og/*, and PNG icons (#175, #4823)', () => {
    expect(isPublicSocialAssetPath('/_/og/card.png')).toBe(true);
    expect(isPublicSocialAssetPath('/og/home.jpg')).toBe(true);
    expect(isPublicSocialAssetPath('/og/world-great.jpg')).toBe(true);
    expect(isPublicSocialAssetPath('/apple-touch-icon.png')).toBe(true);
    expect(isPublicSocialAssetPath('/icon-192.png')).toBe(true);
    expect(isPublicSocialAssetPath('/icon-512.png')).toBe(true);
    expect(isPublicSocialAssetPath('/favicon-32.png')).toBe(true);
    expect(isPublicSocialAssetPath('/og/../secret.jpg')).toBe(false);
    expect(isPublicSocialAssetPath('/icon.svg')).toBe(false);

    const imgRes = new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400, immutable' },
    });
    const out = withHeaders(imgRes, new Request('https://a.test/_/og/card.png?c=great'), env);
    expect(out.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
    expect(out.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(out.headers.get('Vary')).toBeNull();
    expect(out.headers.get('Cross-Origin-Opener-Policy')).toBeNull();

    for (const [path, ct] of [
      ['/og/home.jpg', 'image/jpeg'],
      ['/og/world-bishop.jpg', 'image/jpeg'],
      ['/apple-touch-icon.png', 'image/png'],
      ['/icon-192.png', 'image/png'],
      ['/icon-512.png', 'image/png'],
      ['/favicon-32.png', 'image/png'],
    ] as const) {
      const staticSocial = withHeaders(
        new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 200,
          headers: { 'Content-Type': ct },
        }),
        new Request(`https://a.test${path}`, {
          headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' },
        }),
        env,
      );
      expect(staticSocial.headers.get('Cross-Origin-Resource-Policy'), path).toBe('cross-origin');
      expect(staticSocial.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
      expect(staticSocial.headers.get('Cache-Control'), path).toBe(
        'public, max-age=31536000, immutable',
      );
      expect(staticSocial.headers.get('Vary'), path).toBeNull();
      expect(staticSocial.headers.get('Cross-Origin-Opener-Policy'), path).toBeNull();
      expect(staticSocial.headers.get('Reporting-Endpoints'), path).toBeNull();
    }

    // 404/HTML error responses on /og/* must never receive CORP: cross-origin or immutable cache headers.
    const notFound = withHeaders(
      new Response('{"error":"not found"}', {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
      new Request('https://a.test/og/missing.jpg'),
      env,
    );
    expect(notFound.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(notFound.headers.get('Cache-Control')).toBeNull();
  });

  it('omits Vary: Cookie, COOP, Reporting-Endpoints and Document-Policy on static subresources while keeping COEP/CORP', () => {
    expect(isStaticSubresourcePath('/assets/main-Ab12Cd34.js')).toBe(true);
    expect(isStaticSubresourcePath('/assets/models/ruin/plinth.deadbeef.glb')).toBe(true);
    expect(isStaticSubresourcePath('/assets/surfaces/1k/bc/rock.ktx2')).toBe(true);
    expect(isStaticSubresourcePath('/icon.svg')).toBe(true);
    expect(isStaticSubresourcePath('/manifest.webmanifest')).toBe(true);
    expect(isStaticSubresourcePath('/sw.js')).toBe(true);
    expect(isStaticSubresourcePath('/')).toBe(false);
    expect(isStaticSubresourcePath('/r/amber-hollow')).toBe(false);
    expect(isStaticSubresourcePath('/_/health')).toBe(false);

    const staticCases = [
      ['https://a.test/assets/main-Ab12Cd34.js', 'application/javascript; charset=utf-8'],
      ['https://a.test/assets/models/ruin/plinth.deadbeef.glb', 'model/gltf-binary'],
      ['https://a.test/assets/models/manifest.json', 'application/json; charset=utf-8'],
      ['https://a.test/assets/surfaces/1k/bc/rock.ktx2', 'image/ktx2'],
      ['https://a.test/icon.svg', 'image/svg+xml'],
      ['https://a.test/manifest.webmanifest', 'application/manifest+json'],
      ['https://a.test/sw.js', 'application/javascript; charset=utf-8'],
    ] as const;

    for (const [url, ct] of staticCases) {
      const out = withHeaders(
        new Response('ok', { status: 200, headers: { 'Content-Type': ct } }),
        new Request(url, { headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' } }),
        env,
      );
      expect(out.headers.get('Cross-Origin-Embedder-Policy'), url).toBe('require-corp');
      expect(out.headers.get('Cross-Origin-Resource-Policy'), url).toBe('same-origin');
      expect(out.headers.get('X-Content-Type-Options'), url).toBe('nosniff');
      expect(out.headers.get('Vary'), url).toBeNull();
      expect(out.headers.get('Cross-Origin-Opener-Policy'), url).toBeNull();
      expect(out.headers.get('Reporting-Endpoints'), url).toBeNull();
      expect(out.headers.get('Document-Policy'), url).toBeNull();
      expect(out.headers.get('Permissions-Policy'), url).toBeNull();
    }

    // Report-only isolation mode uses COEP-Report-Only for static subresources too.
    const reportOnly = new Map(staticAssetHeaders('report-only'));
    expect(reportOnly.get('Cross-Origin-Embedder-Policy-Report-Only')).toBe('require-corp');
    expect(reportOnly.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(reportOnly.has('Cross-Origin-Embedder-Policy')).toBe(false);
  });

  it('sets Cache-Control: no-cache on HTML document navigations unless already explicitly set', () => {
    const htmlOut = withHeaders(
      new Response('<!doctype html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
      new Request('https://a.test/r/amber-hollow'),
      env,
    );
    expect(htmlOut.headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(htmlOut.headers.get('Cross-Origin-Opener-Policy')).toBe(
      'same-origin; report-to="default"',
    );
    expect(htmlOut.headers.get('Vary')).toBe('Cookie, Sec-GPC');
    expect(htmlOut.headers.get('Permissions-Policy')).toBe(PERMISSIONS_POLICY);

    const merged = withHeaders(
      new Response('<!doctype html>', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Permissions-Policy': 'geolocation=()',
        },
      }),
      new Request('https://a.test/'),
      env,
    );
    expect(merged.headers.get('Permissions-Policy')).toBe(
      `geolocation=(), ${PERMISSIONS_POLICY.replace('geolocation=(), ', '')}`,
    );

    const preserved = withHeaders(
      new Response('<!doctype html>', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Permissions-Policy': 'compute-pressure=()',
        },
      }),
      new Request('https://a.test/'),
      env,
    );
    expect(preserved.headers.get('Permissions-Policy')).toBe(
      `compute-pressure=(), ${PERMISSIONS_POLICY.replace('compute-pressure=(self), ', '')}`,
    );

    const explicit = withHeaders(
      new Response('<!doctype html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      }),
      new Request('https://a.test/admin'),
      env,
    );
    expect(explicit.headers.get('Cache-Control')).toBe('no-store, no-transform');
  });

  it('prevents edge beacon injection even with telemetry off and never grants it CSP access', () => {
    const request = new Request('https://a.test/?telemetry=off', { headers: { 'Sec-GPC': '1' } });
    const page = new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } });
    const { headers } = withHeaders(page, request, { ...env, CSP_MODE: 'enforce' });
    expect(headers.get('Cache-Control')).toBe('no-cache, no-transform');
    expect(headers.get('Content-Security-Policy')).toContain("connect-src 'self';");
    expect(headers.get('Content-Security-Policy')).not.toContain('cloudflareinsights.com');
  });
});

describe('compressionDictionaryHeader & RFC 9842 Use-As-Dictionary (Refs #4797)', () => {
  it('derives RFC 9842 Use-As-Dictionary values for hashed Vite/Rolldown JS & WASM chunks', () => {
    expect(compressionDictionaryHeader('/assets/main-Ab12Cd34.js')).toBe(
      'match="/assets/main-*.js", match-dest=("script" "worker")',
    );
    // Base64url hashes containing `-` or `_` (real Vite/Rolldown dist filenames).
    expect(compressionDictionaryHeader('/assets/app-uXpUfIz-.js')).toBe(
      'match="/assets/app-*.js", match-dest=("script" "worker")',
    );
    expect(compressionDictionaryHeader('/assets/audio-B-uq2RO0.js')).toBe(
      'match="/assets/audio-*.js", match-dest=("script" "worker")',
    );
    expect(compressionDictionaryHeader('/assets/boot-_zRW02RH.js')).toBe(
      'match="/assets/boot-*.js", match-dest=("script" "worker")',
    );
    expect(compressionDictionaryHeader('/assets/ambience-boot-DHmDdw6l.js')).toBe(
      'match="/assets/ambience-boot-*.js", match-dest=("script" "worker")',
    );
    expect(compressionDictionaryHeader('/assets/artificial.wgsl-CA3LBlir.js')).toBe(
      'match="/assets/artificial.wgsl-*.js", match-dest=("script" "worker")',
    );
    // AudioWorklet scripts include `"audioworklet"` destination alongside script/worker.
    expect(compressionDictionaryHeader('/assets/worklet-Ab12Cd34.js')).toBe(
      'match="/assets/worklet-*.js", match-dest=("script" "worker" "audioworklet")',
    );
    expect(compressionDictionaryHeader('/assets/audio-worklet-Ab12Cd34.js')).toBe(
      'match="/assets/audio-worklet-*.js", match-dest=("script" "worker" "audioworklet")',
    );
    // WASM omits match-dest per RFC 9842 §2.1.2 so fetch() destination `""` matches.
    expect(compressionDictionaryHeader('/assets/capsule-kernel-Ab12Cd34.wasm')).toBe(
      'match="/assets/capsule-kernel-*.wasm"',
    );
    expect(compressionDictionaryHeader('/assets/terrain-0123456789abcdef.wasm')).toBe(
      'match="/assets/terrain-*.wasm"',
    );
  });

  it('rejects unhashed, nested, non-JS/WASM, traversal, and malformed paths', () => {
    const rejected = [
      '',
      '/',
      '/sw.js',
      '/icon.svg',
      '/assets/main.js',
      '/assets/main-short.js',
      '/assets/main-Ab12Cd34.js.map',
      '/assets/main-Ab12Cd34.css',
      '/assets/models/ruin/plinth.deadbeef.glb',
      '/assets/sub/chunk-Ab12Cd34.js',
      '/assets/..evil-Ab12Cd34.js',
      '/assets/a..b-Ab12Cd34.js',
      '/assets/trailing--Ab12Cd34.js',
      '/assets/trailing.-Ab12Cd34.js',
      '/assets/foo---------js',
      '/assets/foo-________.js',
      '/assets/foo"bar-Ab12Cd34.js',
      `/assets/${'a'.repeat(129)}-Ab12Cd34.js`,
    ];
    for (const pathname of rejected) {
      expect(compressionDictionaryHeader(pathname), pathname).toBeNull();
    }
  });

  it('emits valid URLPattern match strings when URLPattern is available', () => {
    const UrlPatternCtor = (globalThis as { URLPattern?: typeof URLPattern }).URLPattern;
    if (typeof UrlPatternCtor !== 'function') return;

    const header = compressionDictionaryHeader('/assets/app-uXpUfIz-.js');
    expect(header).not.toBeNull();
    const matchStr = /^match="([^"]+)"/.exec(header ?? '')?.[1] ?? '';
    const pat = new UrlPatternCtor(matchStr, 'https://a.test');
    expect(pat.test('https://a.test/assets/app-NextHash.js')).toBe(true);
    expect(pat.test('https://a.test/assets/app-B-uq2RO0.js')).toBe(true);
    expect(pat.test('https://a.test/assets/other-NextHash.js')).toBe(false);
    expect(pat.test('https://a.test/assets/app-NextHash.wasm')).toBe(false);
  });

  it('attaches Use-As-Dictionary on 200/304 hashed JS & WASM in withHeaders without fragmenting cache', () => {
    const jsOut = withHeaders(
      new Response('export const x = 1;', {
        status: 200,
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      }),
      new Request('https://a.test/assets/app-uXpUfIz-.js', {
        headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' },
      }),
      env,
    );
    expect(jsOut.headers.get('Use-As-Dictionary')).toBe(
      'match="/assets/app-*.js", match-dest=("script" "worker")',
    );
    expect(jsOut.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(jsOut.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(jsOut.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(jsOut.headers.get('Vary')).toBeNull();

    const wasmOut = withHeaders(
      new Response(new Uint8Array([0, 97, 115, 109]), {
        status: 200,
        headers: {
          'Content-Type': 'application/wasm',
          'Cache-Control': 'public, max-age=31536000, immutable',
        },
      }),
      new Request('https://a.test/assets/capsule-kernel-Ab12Cd34.wasm'),
      { ISOLATION_MODE: 'report-only', ENV: 'dev' } as Env,
    );
    expect(wasmOut.headers.get('Use-As-Dictionary')).toBe('match="/assets/capsule-kernel-*.wasm"');
    expect(wasmOut.headers.get('Cross-Origin-Embedder-Policy-Report-Only')).toBe('require-corp');
    expect(wasmOut.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(wasmOut.headers.get('Vary')).toBeNull();

    // 304 Not Modified responses often omit Content-Type and still carry Use-As-Dictionary.
    const notModified = withHeaders(
      new Response(null, { status: 304 }),
      new Request('https://a.test/assets/main-Ab12Cd34.js'),
      env,
    );
    expect(notModified.headers.get('Use-As-Dictionary')).toBe(
      'match="/assets/main-*.js", match-dest=("script" "worker")',
    );
  });

  it('omits Use-As-Dictionary on errors, partial responses, wrong MIME, no-store/private, non-hashed assets, and preserves explicit values', () => {
    // Non-JS/WASM static subresources and /sw.js never get Use-As-Dictionary.
    const swOut = withHeaders(
      new Response('self.onfetch = () => {};', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript' },
      }),
      new Request('https://a.test/sw.js'),
      env,
    );
    expect(swOut.headers.get('Use-As-Dictionary')).toBeNull();

    const modelOut = withHeaders(
      new Response('glb', { status: 200, headers: { 'Content-Type': 'model/gltf-binary' } }),
      new Request('https://a.test/assets/models/ruin/plinth.deadbeef.glb'),
      env,
    );
    expect(modelOut.headers.get('Use-As-Dictionary')).toBeNull();

    // Wrong Content-Type (e.g., error text served at a .js URL).
    const wrongMime = withHeaders(
      new Response('error', { status: 200, headers: { 'Content-Type': 'text/plain' } }),
      new Request('https://a.test/assets/main-Ab12Cd34.js'),
      env,
    );
    expect(wrongMime.headers.get('Use-As-Dictionary')).toBeNull();

    // Partial content (206) and error (404) never advertise as compression dictionaries.
    const partial = withHeaders(
      new Response('part', { status: 206, headers: { 'Content-Type': 'application/javascript' } }),
      new Request('https://a.test/assets/main-Ab12Cd34.js'),
      env,
    );
    expect(partial.headers.get('Use-As-Dictionary')).toBeNull();

    const notFound = withHeaders(
      new Response('missing', {
        status: 404,
        headers: { 'Content-Type': 'application/javascript' },
      }),
      new Request('https://a.test/assets/main-Ab12Cd34.js'),
      env,
    );
    expect(notFound.headers.get('Use-As-Dictionary')).toBeNull();

    // no-store and private Cache-Control suppress Use-As-Dictionary per RFC 9842 §2.1.
    for (const cc of ['no-store', 'private, max-age=3600', 'PUBLIC, NO-STORE']) {
      const noDict = withHeaders(
        new Response('js', {
          status: 200,
          headers: { 'Content-Type': 'application/javascript', 'Cache-Control': cc },
        }),
        new Request('https://a.test/assets/main-Ab12Cd34.js'),
        env,
      );
      expect(noDict.headers.get('Use-As-Dictionary'), cc).toBeNull();
    }

    // Explicit upstream Use-As-Dictionary header is preserved verbatim.
    const explicit = withHeaders(
      new Response('js', {
        status: 200,
        headers: {
          'Content-Type': 'application/javascript',
          'Use-As-Dictionary': 'match="/assets/custom-*.js"',
        },
      }),
      new Request('https://a.test/assets/main-Ab12Cd34.js'),
      env,
    );
    expect(explicit.headers.get('Use-As-Dictionary')).toBe('match="/assets/custom-*.js"');
  });
});

describe('public /changelog and /benchmarks headers (#5630)', () => {
  it('classifies public feeds and public same-origin JSON paths strictly', () => {
    expect(isPublicFeedPath('/changelog.xml')).toBe(true);
    expect(isPublicFeedPath('/changelog.json')).toBe(true);
    expect(isPublicFeedPath('/changelog')).toBe(false);
    expect(isPublicFeedPath('/benchmarks/data.json')).toBe(false);

    expect(isPublicSameOriginJsonPath('/benchmarks/data.json')).toBe(true);
    expect(isPublicSameOriginJsonPath('/_/benchmarks/summary')).toBe(true);
    expect(isPublicSameOriginJsonPath('/benchmarks')).toBe(false);
    expect(isPublicSameOriginJsonPath('/_/health')).toBe(false);
  });

  it('serves /changelog.xml and /changelog.json with CORP: cross-origin, nosniff, and no Vary', () => {
    for (const [path, ct] of [
      ['/changelog.xml', 'application/rss+xml; charset=utf-8'],
      ['/changelog.json', 'application/json; charset=utf-8'],
    ] as const) {
      const out = withHeaders(
        new Response('ok', { status: 200, headers: { 'Content-Type': ct } }),
        new Request(`https://a.test${path}`, {
          headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' },
        }),
        { ...env, ENV: 'prod' },
      );
      expect(out.headers.get('Cross-Origin-Resource-Policy'), path).toBe('cross-origin');
      expect(out.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
      expect(out.headers.get('Cache-Control'), path).toBe('public, max-age=300');
      expect(out.headers.get('Vary'), path).toBeNull();
      expect(out.headers.get('Cross-Origin-Opener-Policy'), path).toBeNull();
      expect(out.headers.get('Reporting-Endpoints'), path).toBeNull();

      // 404 or HTML fallback must never receive CORP: cross-origin.
      const errOut = withHeaders(
        new Response('{"error":"not found"}', {
          status: 404,
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        }),
        new Request(`https://a.test${path}`),
        { ...env, ENV: 'prod' },
      );
      expect(errOut.headers.get('Cross-Origin-Resource-Policy'), `${path} 404`).toBe('same-origin');
    }
  });

  it('serves /benchmarks/data.json and 200/304 /_/benchmarks/summary as cookie-independent same-origin JSON', () => {
    const snapshot = withHeaders(
      new Response('{"v":1}', {
        status: 200,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }),
      new Request('https://a.test/benchmarks/data.json', {
        headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' },
      }),
      { ...env, ENV: 'prod' },
    );
    expect(snapshot.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(snapshot.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(snapshot.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(snapshot.headers.get('Cache-Control')).toBe('public, max-age=300');
    expect(snapshot.headers.get('Vary')).toBeNull();

    const summary = withHeaders(
      new Response('{"v":1,"communityTiers":[]}', {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=300, stale-while-revalidate=60',
        },
      }),
      new Request('https://a.test/_/benchmarks/summary?window=30d', {
        headers: { Cookie: 'arcward_telemetry=off', 'Sec-GPC': '1' },
      }),
      { ...env, ENV: 'prod' },
    );
    expect(summary.headers.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(summary.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(summary.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(summary.headers.get('Cache-Control')).toBe(
      'public, max-age=300, stale-while-revalidate=60',
    );
    expect(summary.headers.get('Vary')).toBeNull();

    // 429 rate-limited errors preserve no-store and do not bypass standard headers.
    const limited = withHeaders(
      new Response('{"error":"rate limited"}', {
        status: 429,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      }),
      new Request('https://a.test/_/benchmarks/summary'),
      { ...env, ENV: 'prod' },
    );
    expect(limited.headers.get('Cache-Control')).toBe('no-store');
    expect(limited.headers.get('Vary')).toBe('Cookie, Sec-GPC');
  });

  it('applies full enforced documentPolicy CSP (no unsafe-inline JS) and no-cache to /changelog and /benchmarks HTML', () => {
    for (const path of ['/changelog', '/changelog/', '/benchmarks', '/benchmarks/']) {
      const out = withHeaders(
        new Response('<!doctype html><main>ok</main>', {
          status: 200,
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        }),
        new Request(`https://a.test${path}`),
        { ...env, ENV: 'prod' },
      );
      const csp = out.headers.get('Content-Security-Policy') ?? '';
      const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src ')) ?? '';
      expect(scriptSrc, path).toMatch(/^script-src 'self'(?:\s|$)/);
      expect(scriptSrc, path).not.toContain("'unsafe-inline'");
      expect(out.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
      expect(out.headers.get('Cross-Origin-Opener-Policy'), path).toContain('same-origin');
      expect(out.headers.get('Cross-Origin-Embedder-Policy'), path).toContain('require-corp');
      expect(out.headers.get('Cross-Origin-Resource-Policy'), path).toBe('same-origin');
      expect(out.headers.get('Cache-Control'), path).toBe('no-cache, no-transform');
      expect(out.headers.get('Vary'), path).toBe('Cookie, Sec-GPC');
    }
  });

  it('keeps HTML CSP, COOP/COEP, nosniff, and no-cache, no-transform on 304 Not Modified HTML omitting Content-Type (#6478)', () => {
    for (const path of [
      '/',
      '/r/kansu-fadar/ba-bil/-130.97,1.522',
      '/w/kestrel',
      '/day/today',
      '/changelog',
      '/benchmarks',
      '/legal/privacy',
      '/help/webgpu.html',
    ]) {
      const out = withHeaders(
        new Response(null, { status: 304 }),
        new Request(`https://a.test${path}`),
        { ...env, ENV: 'prod' },
      );
      expect(out.status, path).toBe(304);
      const csp = out.headers.get('Content-Security-Policy') ?? '';
      const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src ')) ?? '';
      expect(scriptSrc, path).toMatch(/^script-src 'self'(?:\s|$)/);
      expect(scriptSrc, path).not.toContain("'unsafe-inline'");
      expect(csp, path).toContain(TRUSTED_TYPES_DIRECTIVES);
      expect(out.headers.has('Content-Security-Policy-Report-Only'), path).toBe(false);
      expect(out.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
      expect(out.headers.get('Cross-Origin-Opener-Policy'), path).toContain('same-origin');
      expect(out.headers.get('Cross-Origin-Embedder-Policy'), path).toContain('require-corp');
      expect(out.headers.get('Cache-Control'), path).toBe('no-cache, no-transform');
    }

    // Preserves explicit no-store on 304 dynamic HTML while ensuring no-transform.
    const dynamic304 = withHeaders(
      new Response(null, { status: 304, headers: { 'Cache-Control': 'no-store' } }),
      new Request('https://a.test/day/today'),
      { ...env, ENV: 'prod' },
    );
    expect(dynamic304.headers.get('Cache-Control')).toBe('no-store, no-transform');

    // Non-HTML API/atlas/feed 304 responses omitting Content-Type must not receive HTML CSP or no-transform.
    for (const nonHtmlPath of [
      '/_/obs',
      '/_/health',
      '/day/2026-12-12/atlas',
      '/r/amber/fires',
      '/r/amber/repairs',
      '/benchmarks/data.json',
      '/changelog.xml',
      '/assets/main-Ab12Cd34.js',
    ]) {
      const out = withHeaders(
        new Response(null, { status: 304 }),
        new Request(`https://a.test${nonHtmlPath}`),
        { ...env, ENV: 'prod' },
      );
      expect(out.headers.get('Content-Security-Policy'), nonHtmlPath).toBeNull();
      expect(out.headers.get('Cache-Control') ?? '', nonHtmlPath).not.toContain('no-transform');
    }
  });

  it('serves /help/webgpu.html with full CSP authorizing only the verified copy-button script hash (#6478)', () => {
    const helpHtml = readFileSync(
      fileURLToPath(new URL('../../web/public/help/webgpu.html', import.meta.url)),
      'utf8',
    );
    const scripts = [...helpHtml.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
    expect(scripts).toHaveLength(1);
    const digest = createHash('sha256')
      .update(scripts[0]?.[1] ?? '')
      .digest('base64');
    expect(HELP_WEBGPU_COPY_SCRIPT).toBe(`'sha256-${digest}'`);

    const helpOut = withHeaders(
      new Response(helpHtml, {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
      new Request('https://a.test/help/webgpu.html'),
      { ...env, ENV: 'prod' },
    );
    const helpCsp = helpOut.headers.get('Content-Security-Policy') ?? '';
    const helpScriptSrc = helpCsp.split('; ').find((d) => d.startsWith('script-src ')) ?? '';
    expect(helpScriptSrc).toContain(HELP_WEBGPU_COPY_SCRIPT);
    expect(helpScriptSrc).not.toContain("'unsafe-inline'");
    expect(helpOut.headers.get('Cache-Control')).toBe('no-cache, no-transform');

    // Non-/help HTML pages must not inherit the /help script hash.
    const rootOut = withHeaders(
      new Response('<!doctype html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
      new Request('https://a.test/'),
      { ...env, ENV: 'prod' },
    );
    expect(rootOut.headers.get('Content-Security-Policy')).not.toContain(HELP_WEBGPU_COPY_SCRIPT);
  });
});
