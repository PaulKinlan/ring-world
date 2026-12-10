import { describe, expect, it } from 'vitest';
import type { Env } from './env.ts';
import { hasOptedOut, securityHeaders, withHeaders } from './headers.ts';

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
  });

  it('uses the -Report-Only forms in report-only mode', () => {
    const h = new Map(
      securityHeaders({ origin: 'https://a.test', mode: 'report-only', optedOut: false }),
    );
    expect(h.has('Cross-Origin-Opener-Policy')).toBe(false);
    expect(h.get('Cross-Origin-Opener-Policy-Report-Only')).toContain('same-origin');
    expect(h.get('Cross-Origin-Embedder-Policy-Report-Only')).toContain('require-corp');
  });

  it('leaves out every reporting header when opted out, but keeps isolation', () => {
    const h = new Map(
      securityHeaders({ origin: 'https://a.test', mode: 'enforce', optedOut: true }),
    );
    expect(h.get('Cross-Origin-Opener-Policy')).toBe('same-origin');
    expect(h.get('Cross-Origin-Embedder-Policy')).toBe('require-corp');
    expect(h.has('Reporting-Endpoints')).toBe(false);
    expect(h.has('Document-Policy')).toBe(false);
    for (const v of h.values()) expect(v).not.toContain('report-to');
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

  it('sets CORP: cross-origin and omits Vary strictly on /_/og/card.png (#175)', () => {
    const imgRes = new Response(new Uint8Array([137, 80, 78, 71]), {
      status: 200,
      headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400, immutable' },
    });
    const out = withHeaders(imgRes, new Request('https://a.test/_/og/card.png?c=great'), env);
    expect(out.headers.get('Cross-Origin-Resource-Policy')).toBe('cross-origin');
    expect(out.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(out.headers.get('Vary')).toBeNull();
    expect(out.headers.get('Cross-Origin-Opener-Policy')).toBeNull();
  });
});
