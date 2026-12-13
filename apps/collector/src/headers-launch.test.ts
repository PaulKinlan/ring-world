// Launch security headers (task launch-security-headers, #5897): pins the full
// Permissions-Policy and the report-only Trusted Types policy. docs/ops/security-headers.md
// explains every entry; change both together.
import { describe, expect, it } from 'vitest';
import type { Env } from './env.ts';
import {
  DENIED_FEATURES,
  GRANTED_FEATURES,
  PERMISSIONS_POLICY,
  TRUSTED_TYPES_REPORT_ONLY,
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

describe('Trusted Types (report-only)', () => {
  it('requires Trusted Types for script sinks, allows the arcward and default policies, and reports', () => {
    expect(TRUSTED_TYPES_REPORT_ONLY).toBe(
      "require-trusted-types-for 'script'; trusted-types arcward default; report-to default",
    );
  });

  it('is report-only in production next to the enforced CSP, never enforced', () => {
    const h = documentHeaders(prod);
    expect(h.get('Content-Security-Policy-Report-Only')).toBe(TRUSTED_TYPES_REPORT_ONLY);
    const csp = h.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).not.toContain('trusted-types');
    expect(csp).not.toContain('require-trusted-types-for');
  });

  it('rides alongside the report-only document CSP in dev as a separate policy', () => {
    const h = documentHeaders(dev);
    expect(h.has('Content-Security-Policy')).toBe(false);
    const policies = (h.get('Content-Security-Policy-Report-Only') ?? '').split(', ');
    expect(policies).toHaveLength(2);
    expect(policies[0]).toContain("default-src 'self'");
    expect(policies[1]).toBe(TRUSTED_TYPES_REPORT_ONLY);
  });

  it('is left out when telemetry is off, since it would only add console noise', () => {
    const optOuts: Record<string, string>[] = [
      { 'Sec-GPC': '1' },
      { Cookie: 'arcward_telemetry=off' },
    ];
    for (const optOut of optOuts) {
      const h = documentHeaders(prod, optOut);
      expect(h.has('Content-Security-Policy-Report-Only')).toBe(false);
      expect(h.get('Content-Security-Policy')).toContain("default-src 'self'");
    }
  });

  it('is not sent on static subresources or JSON', () => {
    const asset = withHeaders(
      new Response('x', { headers: { 'Content-Type': 'text/javascript' } }),
      new Request('https://arcward.test/assets/main-abcdef123.js'),
      prod,
    ).headers;
    expect(asset.has('Content-Security-Policy-Report-Only')).toBe(false);
    expect(asset.has('Permissions-Policy')).toBe(false);
    const api = withHeaders(
      new Response('{}', { headers: { 'Content-Type': 'application/json' } }),
      new Request('https://arcward.test/_/health'),
      prod,
    ).headers;
    expect(api.has('Content-Security-Policy-Report-Only')).toBe(false);
  });
});
