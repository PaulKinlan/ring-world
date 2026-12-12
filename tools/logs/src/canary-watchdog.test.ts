import { describe, expect, it } from 'vitest';
import {
  type CanaryEvaluation,
  type CanaryThresholds,
  type CrashSnapshot,
  DEFAULT_CANARY_THRESHOLDS,
  type ErrorSnapshot,
  evaluateCanaryHealth,
  type MainRedIssuePayload,
  parseWatchdogArgs,
  runCanaryWatchdog,
  runCanaryWatchdogCli,
  WATCHDOG_USAGE,
  type WatchdogCliArgs,
} from './canary-watchdog.ts';
import type { EdgeSmokeResult, SmokeFetch } from './edge-smoke.ts';

function healthyEdgeSmoke(origin = 'https://arcward.app'): EdgeSmokeResult {
  return {
    ok: true,
    origin,
    checkedAt: '2026-12-12T21:00:00.000Z',
    assetUrl: `${origin}/assets/main-abc.js`,
    earlyHintsLinks: [`<${origin}/assets/main-abc.js>; rel=modulepreload`],
    checks: [
      { name: 'document', url: `${origin}/`, status: 200, ok: true, errors: [] },
      { name: 'health', url: `${origin}/_/health`, status: 200, ok: true, errors: [] },
    ],
  };
}

function brokenEdgeSmoke(origin = 'https://arcward.app'): EdgeSmokeResult {
  return {
    ...healthyEdgeSmoke(origin),
    ok: false,
    checks: [
      {
        name: 'document',
        url: `${origin}/`,
        status: 200,
        ok: false,
        errors: ['expected Cross-Origin-Opener-Policy "same-origin", got "unsafe-none"'],
      },
    ],
  };
}

describe('evaluateCanaryHealth (#5452)', () => {
  it('promotes a healthy canary within error multiplier and zero new crashes', () => {
    const res = evaluateCanaryHealth({
      canaryBuild: 'sha-canary',
      baselineBuild: 'sha-base',
      canaryErrors: [{ fingerprint: 'fp-minor', count: 4, message: 'minor timeout' }],
      baselineErrors: [{ fingerprint: 'fp-minor', count: 3, message: 'minor timeout' }],
      canaryCrashes: [{ id: 'c1', body: { crash_report_api: { reason: 'known-oom' } } }],
      baselineCrashes: [{ id: 'c0', body: { crash_report_api: { reason: 'known-oom' } } }],
      edgeSmoke: healthyEdgeSmoke(),
    });

    expect(res.verdict).toBe('promote');
    expect(res.edgeSmokeOk).toBe(true);
    expect(res.newCrashCount).toBe(0);
    expect(res.rollbackCommand).toBeUndefined();
    expect(res.mainRedIssuePayload).toBeUndefined();
  });

  it('holds on low-volume transient noise below minNewErrorCount when no crashes occur', () => {
    const res = evaluateCanaryHealth({
      canaryBuild: 'sha-canary',
      baselineBuild: 'sha-base',
      canaryErrors: [{ fingerprint: 'fp-blip', count: 1, message: 'one-off hiccup' }],
      baselineErrors: [],
      canaryCrashes: [],
      baselineCrashes: [],
      edgeSmoke: healthyEdgeSmoke(),
    });

    expect(res.verdict).toBe('hold');
    expect(res.newCrashCount).toBe(0);
    expect(res.reasons.some((r) => r.includes('below minNewErrorCount'))).toBe(true);
    expect(res.rollbackCommand).toBeUndefined();
  });

  it('triggers rollback on >2x error-rate spike with >= minNewErrorCount and populates main-red payload', () => {
    const res = evaluateCanaryHealth({
      canaryBuild: 'sha-canary-2',
      baselineBuild: 'sha-base-1',
      canaryErrors: [
        { fingerprint: 'fp-gpu-oom', count: 8, message: 'WebGPU device lost' },
        { fingerprint: 'fp-minor', count: 2, message: 'minor timeout' },
      ],
      baselineErrors: [{ fingerprint: 'fp-minor', count: 4, message: 'minor timeout' }],
      canaryCrashes: [],
      baselineCrashes: [],
      edgeSmoke: healthyEdgeSmoke(),
    });

    expect(res.verdict).toBe('rollback');
    expect(res.errorRateRatio).toBe(2.5);
    expect(res.newFingerprints).toEqual(['fp-gpu-oom']);
    expect(res.rollbackCommand).toBe('pnpm --filter @arcward/collector exec wrangler rollback');
    expect(res.mainRedIssuePayload?.labels).toContain('main-red');
    expect(res.mainRedIssuePayload?.body).toContain('sha-canary-2');
    expect(res.mainRedIssuePayload?.body).toContain('fp-gpu-oom');
  });

  it('triggers immediate rollback on brand-new crash fingerprint in canary', () => {
    const res = evaluateCanaryHealth({
      canaryBuild: 'sha-crash',
      baselineBuild: 'sha-base',
      canaryErrors: [],
      baselineErrors: [{ fingerprint: 'fp-minor', count: 10, message: 'ok' }],
      canaryCrashes: [{ id: 'r1', body: { crash_report_api: { reason: 'renderer-panic-v2' } } }],
      baselineCrashes: [{ id: 'r0', body: { crash_report_api: { reason: 'old-reason' } } }],
      edgeSmoke: healthyEdgeSmoke(),
    });

    expect(res.verdict).toBe('rollback');
    expect(res.newCrashCount).toBe(1);
    expect(res.newFingerprints).toContain('crash:renderer-panic-v2');
    expect(res.mainRedIssuePayload?.labels).toContain('main-red');
  });

  it('triggers immediate rollback when live edge smoke check fails', () => {
    const res = evaluateCanaryHealth({
      canaryBuild: 'sha-bad-edge',
      baselineBuild: 'sha-base',
      canaryErrors: [],
      baselineErrors: [],
      canaryCrashes: [],
      baselineCrashes: [],
      edgeSmoke: brokenEdgeSmoke(),
    });

    expect(res.verdict).toBe('rollback');
    expect(res.edgeSmokeOk).toBe(false);
    expect(res.reasons.some((r) => r.includes('Cross-Origin-Opener-Policy'))).toBe(true);
  });
});

describe('runCanaryWatchdog & CLI (#5452)', () => {
  const SECRET_ID = 'cf-access-id-super-secret-value';
  const SECRET_KEY = 'cf-access-secret-super-secret-value';

  function mockWatchdogFetch(opts: {
    readonly canaryErrors?: readonly unknown[];
    readonly baselineErrors?: readonly unknown[];
    readonly canaryCrashes?: readonly unknown[];
    readonly baselineCrashes?: readonly unknown[];
    readonly authStatus?: number;
    readonly echoSecretInError?: boolean;
  }): SmokeFetch {
    return async (url: string, init: RequestInit) => {
      const parsed = new URL(url);
      if (parsed.pathname === '/') {
        return new Response(
          '<!doctype html><html><head><link rel="modulepreload" crossorigin href="/assets/main-AbC123xy.js"></head></html>',
          {
            status: 200,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cross-Origin-Opener-Policy': 'same-origin; report-to="default"',
              'Cross-Origin-Embedder-Policy': 'require-corp; report-to="default"',
              'Permissions-Policy': 'compute-pressure=(self)',
              Link: '</assets/main-AbC123xy.js>; rel=modulepreload; as=script; crossorigin',
            },
          },
        );
      }
      if (parsed.pathname === '/assets/main-AbC123xy.js') {
        return new Response('export const boot = 1;\n', {
          status: 200,
          headers: {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'public, max-age=31536000, immutable',
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
            'X-Content-Type-Options': 'nosniff',
            'Use-As-Dictionary':
              'match="/assets/main-*.js", match-dest=("script" "worker"), id="main-js"',
          },
        });
      }
      if (parsed.pathname === '/og/home.jpg') {
        return new Response('jpg', {
          status: 200,
          headers: {
            'Content-Type': 'image/jpeg',
            'Cross-Origin-Resource-Policy': 'cross-origin',
            'Cache-Control': 'public, max-age=31536000, immutable',
          },
        });
      }
      if (parsed.pathname === '/sw.js') {
        return new Response('self.addEventListener("fetch", () => {});', {
          status: 200,
          headers: {
            'Content-Type': 'application/javascript; charset=utf-8',
            'Cache-Control': 'no-cache',
            'Cross-Origin-Embedder-Policy': 'require-corp',
            'Cross-Origin-Resource-Policy': 'same-origin',
          },
        });
      }
      if (parsed.pathname === '/_/health') {
        return new Response(JSON.stringify({ ok: true, env: 'prod' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' },
        });
      }
      if (parsed.pathname.startsWith('/admin/api/')) {
        const headers = init.headers as Record<string, string> | undefined;
        expect(headers?.['CF-Access-Client-Id']).toBe(SECRET_ID);
        expect(headers?.['CF-Access-Client-Secret']).toBe(SECRET_KEY);

        if (opts.authStatus) {
          return new Response(
            opts.echoSecretInError
              ? JSON.stringify({ error: `refused ${SECRET_ID} ${SECRET_KEY}` })
              : 'forbidden',
            { status: opts.authStatus },
          );
        }
        const build = parsed.searchParams.get('build');
        if (parsed.pathname === '/admin/api/errors') {
          const rows =
            build === 'sha-base' ? (opts.baselineErrors ?? []) : (opts.canaryErrors ?? []);
          return new Response(
            JSON.stringify({ db: 'prod', count: rows.length, rows, next: null }),
            {
              status: 200,
            },
          );
        }
        if (parsed.pathname === '/admin/api/reports') {
          const rows =
            build === 'sha-base' ? (opts.baselineCrashes ?? []) : (opts.canaryCrashes ?? []);
          return new Response(
            JSON.stringify({ db: 'prod', count: rows.length, rows, next: null }),
            {
              status: 200,
            },
          );
        }
      }
      return new Response('not found', { status: 404 });
    };
  }

  it('fetches authenticated telemetry + edge smoke and maps exit codes cleanly (0 promote, 2 hold, 1 rollback)', async () => {
    const env = {
      ARCWARD_ACCESS_CLIENT_ID: SECRET_ID,
      ARCWARD_ACCESS_CLIENT_SECRET: SECRET_KEY,
    };

    const logsPromote: string[] = [];
    const codePromote = await runCanaryWatchdogCli(
      [
        '--url',
        'https://arcward.app',
        '--canary-build',
        'sha-ok',
        '--baseline-build',
        'sha-base',
        '--json',
      ],
      env,
      {
        log: (l) => logsPromote.push(l),
        error: () => {},
        fetcher: mockWatchdogFetch({
          baselineErrors: [{ fingerprint: 'fp-1', count: 2, message: 'known' }],
          canaryErrors: [{ fingerprint: 'fp-1', count: 2, message: 'known' }],
        }),
      },
    );
    expect(codePromote).toBe(0);
    const parsedPromote = JSON.parse(logsPromote[0] ?? '{}') as CanaryEvaluation;
    expect(parsedPromote.verdict).toBe('promote');

    const codeHold = await runCanaryWatchdogCli(
      [
        '--url',
        'https://arcward.app',
        '--canary-build',
        'sha-hold',
        '--baseline-build',
        'sha-base',
      ],
      env,
      {
        log: () => {},
        error: () => {},
        fetcher: mockWatchdogFetch({
          baselineErrors: [],
          canaryErrors: [{ fingerprint: 'fp-blip', count: 1, message: 'blip' }],
        }),
      },
    );
    expect(codeHold).toBe(2);

    const logsRollback: string[] = [];
    const codeRollback = await runCanaryWatchdogCli(
      [
        '--url',
        'https://arcward.app',
        '--canary-build',
        'sha-bad',
        '--baseline-build',
        'sha-base',
        '--json',
      ],
      env,
      {
        log: (l) => logsRollback.push(l),
        error: () => {},
        fetcher: mockWatchdogFetch({
          baselineErrors: [],
          canaryErrors: [{ fingerprint: 'fp-boom', count: 5, message: `bad ${SECRET_KEY}` }],
        }),
      },
    );
    expect(codeRollback).toBe(1);
    const rawOut = logsRollback.join('\n');
    expect(rawOut).not.toContain(SECRET_ID);
    expect(rawOut).not.toContain(SECRET_KEY);
    const parsedRollback = JSON.parse(rawOut) as CanaryEvaluation;
    expect(parsedRollback.verdict).toBe('rollback');
    expect(parsedRollback.mainRedIssuePayload?.body).not.toContain(SECRET_KEY);
  });

  it('rejects Access auth errors without leaking service credentials', async () => {
    const env = {
      ARCWARD_ACCESS_CLIENT_ID: SECRET_ID,
      ARCWARD_ACCESS_CLIENT_SECRET: SECRET_KEY,
    };

    await expect(
      runCanaryWatchdog({
        url: 'https://arcward.app',
        canaryBuild: 'sha-auth',
        baselineBuild: 'sha-base',
        env,
        fetcher: mockWatchdogFetch({ authStatus: 403, echoSecretInError: true }),
      }),
    ).rejects.toThrow(/HTTP 403/);

    const errLogs: string[] = [];
    const code = await runCanaryWatchdogCli(
      ['--url', 'https://arcward.app', '--canary-build', 'sha-auth'],
      env,
      {
        log: () => {},
        error: (l) => errLogs.push(l),
        fetcher: mockWatchdogFetch({ authStatus: 401, echoSecretInError: true }),
      },
    );
    expect(code).toBe(1);
    expect(errLogs.join('\n')).not.toContain(SECRET_ID);
    expect(errLogs.join('\n')).not.toContain(SECRET_KEY);
  });

  it('parses CLI flags, prints --help, and exposes strict default thresholds', async () => {
    const parsed: WatchdogCliArgs = parseWatchdogArgs([
      '--since',
      '10m',
      '--baseline-sha',
      'abc1234',
      '--canary-build',
      'def5678',
      '--json',
    ]);
    expect(parsed.windowMs).toBe(10 * 60_000);
    expect(parsed.baselineBuild).toBe('abc1234');
    expect(parsed.canaryBuild).toBe('def5678');
    expect(parsed.json).toBe(true);

    const thresholds: CanaryThresholds = DEFAULT_CANARY_THRESHOLDS;
    expect(thresholds.errorRateMultiplier).toBe(2);
    expect(thresholds.minNewErrorCount).toBe(3);

    const err: ErrorSnapshot = { fingerprint: 'e1', count: 1 };
    const crash: CrashSnapshot = { id: 'c1', body: {} };
    const payload: MainRedIssuePayload = {
      title: 't',
      labels: ['main-red'],
      body: `${err.fingerprint} ${crash.id}`,
    };
    expect(payload.labels).toContain('main-red');

    const helpLogs: string[] = [];
    const helpCode = await runCanaryWatchdogCli(['--help'], {}, { log: (l) => helpLogs.push(l) });
    expect(helpCode).toBe(0);
    expect(helpLogs[0]).toBe(WATCHDOG_USAGE);
  });
});
