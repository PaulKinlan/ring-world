// Launch security headers (task launch-security-headers, #5897, #6628): pins the full
// Permissions-Policy and enforced Trusted Types directives. docs/ops/security-headers.md
// explains every entry; change both together.
import { describe, expect, it } from 'vitest';
import type { Env } from './env.ts';
import {
  DENIED_FEATURES,
  GRANTED_FEATURES,
  PERMISSIONS_POLICY,
  TRUSTED_TYPES_DIRECTIVES,
  withHeaders,
} from './headers.ts';

const prod = { ISOLATION_MODE: 'enforce', ENV: 'prod' } as Env;
const dev = { ISOLATION_MODE: 'enforce', ENV: 'dev' } as Env;

function documentHeaders(env: Env, headers: Record<string, string> = {}): Headers {
  return withHeaders(
    new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
    new Request('https://arcward.test/r/amber-hollow', { headers }),
    env,
  ).headers;
}

describe('Strict-Transport-Security', () => {
  const header = 'Strict-Transport-Security';
  const policy = 'max-age=31536000; includeSubDomains';

  it.each([
    ['/', 'text/html'],
    ['/_/health', 'application/json'],
    ['/_/benchmarks/summary', 'application/json'],
  ])('sets the production policy on %s', (path, type) => {
    const response = new Response(null, { headers: { 'Content-Type': type } });
    const request = new Request(`https://arcward.app${path}`);
    expect(withHeaders(response, request, prod).headers.get(header)).toBe(policy);
  });

  it.each([
    ['preview', 'https://arcward.app/'],
    ['dev', 'https://arcward.app/'],
    ['prod', 'https://arcward.example.workers.dev/'],
    ['prod', 'http://arcward.app/'],
  ] as const)('omits HSTS for %s HTML at %s', (ENV, url) => {
    const response = new Response(null, { headers: { 'Content-Type': 'text/html' } });
    const result = withHeaders(response, new Request(url), { ...prod, ENV });
    expect(result.headers.has(header)).toBe(false);
  });
});

// Every feature name Chromium 158 recognizes that this policy uses. A name Chromium does
// not know (for example `web-share`, `bluetooth`, `ambient-light-sensor`) logs
// "Unrecognized feature" on every navigation, and an origin-trial one (`writer`,
// `rewriter`) logs "Origin trial controlled feature not enabled". Measured with
// `document.featurePolicy.features()`; see the log for 2026-12-13.
const CHROMIUM_RECOGNIZED = new Set([
  'accelerometer',
  'autoplay',
  'browsing-topics',
  'camera',
  'captured-surface-control',
  'clipboard-read',
  'clipboard-write',
  'compute-pressure',
  'cross-origin-isolated',
  'digital-credentials-create',
  'digital-credentials-get',
  'display-capture',
  'encrypted-media',
  'fullscreen',
  'gamepad',
  'geolocation',
  'gyroscope',
  'hid',
  'identity-credentials-get',
  'idle-detection',
  'interest-cohort',
  'keyboard-map',
  'language-detector',
  'language-model',
  'local-fonts',
  'local-network-access',
  'magnetometer',
  'microphone',
  'midi',
  'on-device-speech-recognition',
  'otp-credentials',
  'payment',
  'picture-in-picture',
  'private-state-token-issuance',
  'private-state-token-redemption',
  'publickey-credentials-create',
  'publickey-credentials-get',
  'screen-wake-lock',
  'serial',
  'speaker-selection',
  'storage-access',
  'summarizer',
  'translator',
  'usb',
  'window-management',
  'xr-spatial-tracking',
]);

describe('Permissions-Policy (launch)', () => {
  it('pins the exact header value', () => {
    expect(PERMISSIONS_POLICY).toBe(
      'accelerometer=(self), autoplay=(self), clipboard-write=(self), compute-pressure=(self), ' +
        'cross-origin-isolated=(self), fullscreen=(self), gamepad=(self), gyroscope=(self), ' +
        'keyboard-map=(self), language-detector=(self), language-model=(self), ' +
        'microphone=(self), midi=(self), on-device-speech-recognition=(self), ' +
        'picture-in-picture=(self), screen-wake-lock=(self), speaker-selection=(self), ' +
        'summarizer=(self), translator=(self), ' +
        'browsing-topics=(), camera=(), captured-surface-control=(), clipboard-read=(), ' +
        'digital-credentials-create=(), digital-credentials-get=(), display-capture=(), ' +
        'encrypted-media=(), geolocation=(), hid=(), identity-credentials-get=(), ' +
        'idle-detection=(), interest-cohort=(), local-fonts=(), local-network-access=(), ' +
        'magnetometer=(), otp-credentials=(), payment=(), private-state-token-issuance=(), ' +
        'private-state-token-redemption=(), publickey-credentials-create=(), ' +
        'publickey-credentials-get=(), serial=(), storage-access=(), usb=(), ' +
        'window-management=(), xr-spatial-tracking=()',
    );
  });

  it('never grants and denies the same feature, and lists each once', () => {
    const all = [...GRANTED_FEATURES, ...DENIED_FEATURES];
    expect(new Set(all).size).toBe(all.length);
  });

  it('denies the features the launch checklist names as unused', () => {
    for (const f of [
      'camera',
      'geolocation',
      'payment',
      'usb',
      'serial',
      'display-capture',
      'browsing-topics',
    ]) {
      expect(DENIED_FEATURES, f).toContain(f);
    }
  });

  it('uses only feature names Chromium recognizes, so navigations log no policy warnings', () => {
    for (const f of [...GRANTED_FEATURES, ...DENIED_FEATURES]) {
      expect(CHROMIUM_RECOGNIZED.has(f), f).toBe(true);
    }
  });

  it('is sent on documents in production and in dev, opted out or not', () => {
    for (const env of [prod, dev]) {
      expect(documentHeaders(env).get('Permissions-Policy')).toBe(PERMISSIONS_POLICY);
      expect(documentHeaders(env, { 'Sec-GPC': '1' }).get('Permissions-Policy')).toBe(
        PERMISSIONS_POLICY,
      );
    }
  });
});

describe('Trusted Types (enforced in prod/preview, report-only in dev)', () => {
  it('requires Trusted Types for script sinks and allows only the arcward policy', () => {
    expect(TRUSTED_TYPES_DIRECTIVES).toBe(
      "require-trusted-types-for 'script'; trusted-types arcward",
    );
  });

  it('is enforced directly inside Content-Security-Policy in prod and preview without a report-only copy', () => {
    for (const env of [prod, { ISOLATION_MODE: 'enforce', ENV: 'preview' } as Env]) {
      const h = documentHeaders(env);
      const directives = (h.get('Content-Security-Policy') ?? '').split('; ');
      expect(directives).toContain("default-src 'self'");
      expect(directives).toContain("require-trusted-types-for 'script'");
      expect(directives).toContain('trusted-types arcward');
      expect(directives).not.toContain('trusted-types arcward default');
      expect(directives).toContain('report-to default');
      expect(h.has('Content-Security-Policy-Report-Only')).toBe(false);
    }
  });

  it('stays report-only inside the dev document CSP so Vite HMR and workbenches keep working', () => {
    const h = documentHeaders(dev);
    expect(h.has('Content-Security-Policy')).toBe(false);
    const cspRo = h.get('Content-Security-Policy-Report-Only') ?? '';
    expect(cspRo).toContain("default-src 'self'");
    expect(cspRo).toContain(TRUSTED_TYPES_DIRECTIVES);
    expect(cspRo).toContain('report-to default');
  });

  it('remains enforced in production when telemetry is opted out, omitting only report-to', () => {
    const optOuts: Record<string, string>[] = [
      { 'Sec-GPC': '1' },
      { Cookie: 'arcward_telemetry=off' },
    ];
    for (const optOut of optOuts) {
      const h = documentHeaders(prod, optOut);
      const csp = h.get('Content-Security-Policy') ?? '';
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain(TRUSTED_TYPES_DIRECTIVES);
      expect(csp).not.toContain('report-to');
      expect(h.has('Content-Security-Policy-Report-Only')).toBe(false);
    }
  });

  it('is not sent on static subresources or JSON', () => {
    const asset = withHeaders(
      new Response('x', { headers: { 'Content-Type': 'text/javascript' } }),
      new Request('https://arcward.test/assets/main-abcdef123.js'),
      prod,
    ).headers;
    expect(asset.has('Content-Security-Policy')).toBe(false);
    expect(asset.has('Content-Security-Policy-Report-Only')).toBe(false);
    expect(asset.has('Permissions-Policy')).toBe(false);
    const api = withHeaders(
      new Response('{}', { headers: { 'Content-Type': 'application/json' } }),
      new Request('https://arcward.test/_/health'),
      prod,
    ).headers;
    expect(api.has('Content-Security-Policy')).toBe(false);
    expect(api.has('Content-Security-Policy-Report-Only')).toBe(false);
  });
});
