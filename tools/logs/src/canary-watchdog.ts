// Post-deploy /admin/api telemetry watchdog & rollback recommender (`pnpm logs watchdog`, #5452).
import { ArgError } from './args.ts';
import {
  DEFAULT_EDGE_ORIGIN,
  type EdgeSmokeResult,
  type SmokeFetch,
  validateEdgeOrigin,
  verifyEdgeHeaders,
} from './edge-smoke.ts';
import { MAX_REMOTE_RESPONSE_BYTES, REMOTE_TIMEOUT_MS, RemoteError } from './remote.ts';
import { telemetryPrinter, terminalText } from './telemetry-output.ts';

export interface CanaryThresholds {
  readonly errorRateMultiplier: number;
  readonly minNewErrorCount: number;
  readonly failOnNewCrashFingerprint: boolean;
  readonly windowMs: number;
}

export const DEFAULT_CANARY_THRESHOLDS: CanaryThresholds = {
  errorRateMultiplier: 2,
  minNewErrorCount: 3,
  failOnNewCrashFingerprint: true,
  windowMs: 15 * 60_000,
};

export interface ErrorSnapshot {
  readonly fingerprint: string;
  readonly count: number;
  readonly message?: string;
}

export interface CrashSnapshot {
  readonly id?: string;
  readonly type?: string;
  readonly body?: unknown;
}

export interface MainRedIssuePayload {
  readonly title: string;
  readonly labels: readonly string[];
  readonly body: string;
}

export interface CanaryEvaluation {
  readonly verdict: 'promote' | 'hold' | 'rollback';
  readonly canaryBuild: string;
  readonly baselineBuild: string | null;
  readonly edgeSmokeOk: boolean;
  readonly errorRateRatio: number;
  readonly newFingerprints: readonly string[];
  readonly newCrashCount: number;
  readonly reasons: readonly string[];
  readonly mainRedIssuePayload?: MainRedIssuePayload;
  readonly rollbackCommand?: string;
}

export const WATCHDOG_USAGE = `usage: pnpm logs watchdog [--url <origin>] --canary-build <sha> [--baseline-build <sha>] [--since <dur>] [--json]

Verifies live edge smoke checks and compares canary vs baseline /admin/api errors & crashes.

options
  --url u               origin to check (default ${DEFAULT_EDGE_ORIGIN})
  --canary-build sha    deployed canary build SHA (or ARCWARD_CANARY_BUILD)
  --baseline-build sha  optional baseline build SHA (alias: --baseline-sha)
  --since dur           lookback window e.g. 10m, 15m, 1h (default 15m)
  --min-errors n        minimum excess error count before rollback (default 3)
  --multiplier x        canary/baseline error ratio threshold (default 2)
  --preview             query preview D1 database instead of prod
  --json                print JSON CanaryEvaluation
  -h, --help            this text`;

const DURATION_UNITS: Readonly<Record<string, number>> = {
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

const ROLLBACK_COMMAND = 'pnpm --filter @arcward/collector exec wrangler rollback';

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@');
  for (const s of secrets) {
    if (s.length >= 6) out = out.replaceAll(s, '[REDACTED]');
  }
  return out;
}

function crashFingerprint(crash: CrashSnapshot): string {
  const body =
    typeof crash.body === 'object' && crash.body !== null && !Array.isArray(crash.body)
      ? (crash.body as Record<string, unknown>)
      : null;
  const api =
    body && typeof body.crash_report_api === 'object' && body.crash_report_api !== null
      ? (body.crash_report_api as Record<string, unknown>)
      : null;
  const alt =
    body && typeof body.crash_report === 'object' && body.crash_report !== null
      ? (body.crash_report as Record<string, unknown>)
      : null;
  const rawReason =
    (typeof api?.reason === 'string' && api.reason) ||
    (typeof alt?.reason === 'string' && alt.reason) ||
    (typeof body?.reason === 'string' && body.reason) ||
    (typeof crash.type === 'string' && crash.type) ||
    (typeof crash.id === 'string' && crash.id) ||
    'unknown';
  return `crash:${rawReason}`;
}

function sumCounts(rows: readonly ErrorSnapshot[]): number {
  let total = 0;
  for (const r of rows) {
    if (Number.isFinite(r.count) && r.count > 0) total += r.count;
  }
  return total;
}

/** Pure deterministic canary evaluator returning `promote`, `hold`, or `rollback`. */
export function evaluateCanaryHealth(input: {
  readonly canaryBuild: string;
  readonly baselineBuild?: string | null;
  readonly canaryErrors: readonly ErrorSnapshot[];
  readonly baselineErrors: readonly ErrorSnapshot[];
  readonly canaryCrashes: readonly CrashSnapshot[];
  readonly baselineCrashes: readonly CrashSnapshot[];
  readonly edgeSmoke: EdgeSmokeResult;
  readonly thresholds?: Partial<CanaryThresholds>;
}): CanaryEvaluation {
  const t: CanaryThresholds = { ...DEFAULT_CANARY_THRESHOLDS, ...input.thresholds };
  const baselineBuild = input.baselineBuild ?? null;
  const reasons: string[] = [];

  if (!input.edgeSmoke.ok) {
    for (const check of input.edgeSmoke.checks) {
      if (!check.ok) {
        reasons.push(`edge smoke [${check.name}] failed: ${check.errors.join('; ')}`);
      }
    }
    if (reasons.length === 0) reasons.push('edge smoke check failed');
  }

  const baseCrashFps = new Set(input.baselineCrashes.map(crashFingerprint));
  const newCrashFps = [
    ...new Set(input.canaryCrashes.map(crashFingerprint).filter((fp) => !baseCrashFps.has(fp))),
  ].sort();

  const baseErrFps = new Set(input.baselineErrors.map((e) => e.fingerprint));
  const newErrFps = [
    ...new Set(
      input.canaryErrors
        .map((e) => e.fingerprint)
        .filter((fp) => fp.length > 0 && !baseErrFps.has(fp)),
    ),
  ].sort();

  const canaryTotal = sumCounts(input.canaryErrors);
  const baselineTotal = sumCounts(input.baselineErrors);
  const excessErrors = Math.max(0, canaryTotal - baselineTotal);
  const errorRateRatio =
    baselineTotal > 0
      ? Number((canaryTotal / baselineTotal).toFixed(2))
      : canaryTotal === 0
        ? 0
        : canaryTotal;

  const isSpike = canaryTotal > baselineTotal * t.errorRateMultiplier && excessErrors > 0;
  const spikeTriggered = isSpike && excessErrors >= t.minNewErrorCount;

  if (t.failOnNewCrashFingerprint && newCrashFps.length > 0) {
    reasons.push(
      `detected ${newCrashFps.length} new crash fingerprint(s): ${newCrashFps.join(', ')}`,
    );
  }
  if (spikeTriggered) {
    reasons.push(
      `error spike ${errorRateRatio}x baseline (${canaryTotal} vs ${baselineTotal}, +${excessErrors} >= ${t.minNewErrorCount})`,
    );
  } else if (isSpike) {
    reasons.push(
      `elevated canary error ratio (${canaryTotal} vs ${baselineTotal}) below minNewErrorCount=${t.minNewErrorCount}`,
    );
  }

  const shouldRollback =
    !input.edgeSmoke.ok ||
    (t.failOnNewCrashFingerprint && newCrashFps.length > 0) ||
    spikeTriggered;

  const newFingerprints = [...newCrashFps, ...newErrFps];
  if (!shouldRollback) {
    if (isSpike) {
      return {
        verdict: 'hold',
        canaryBuild: input.canaryBuild,
        baselineBuild,
        edgeSmokeOk: input.edgeSmoke.ok,
        errorRateRatio,
        newFingerprints,
        newCrashCount: newCrashFps.length,
        reasons,
      };
    }
    if (reasons.length === 0) reasons.push('edge smoke and telemetry within thresholds');
    return {
      verdict: 'promote',
      canaryBuild: input.canaryBuild,
      baselineBuild,
      edgeSmokeOk: input.edgeSmoke.ok,
      errorRateRatio,
      newFingerprints,
      newCrashCount: newCrashFps.length,
      reasons,
    };
  }

  const topErrors = [...input.canaryErrors]
    .sort((a, b) => b.count - a.count)
    .slice(0, 5)
    .map((e) => `- \`${e.fingerprint}\` (count=${e.count})${e.message ? `: ${e.message}` : ''}`);

  const bodyLines = [
    `Post-deploy canary watchdog triggered **rollback** for build \`${input.canaryBuild}\` (baseline: \`${baselineBuild ?? 'none'}\`).`,
    '',
    '## Reasons',
    ...reasons.map((r) => `- ${r}`),
    ...(topErrors.length > 0 ? ['', '## Top Canary Errors', ...topErrors] : []),
    '',
    '## Immediate Mitigation',
    `\`\`\`bash\n${ROLLBACK_COMMAND}\n\`\`\``,
  ];

  return {
    verdict: 'rollback',
    canaryBuild: input.canaryBuild,
    baselineBuild,
    edgeSmokeOk: input.edgeSmoke.ok,
    errorRateRatio,
    newFingerprints,
    newCrashCount: newCrashFps.length,
    reasons,
    rollbackCommand: ROLLBACK_COMMAND,
    mainRedIssuePayload: {
      title: `main-red: canary ${input.canaryBuild} failed post-deploy watchdog`,
      labels: ['main-red', 'bug', 'found'],
      body: bodyLines.join('\n'),
    },
  };
}

async function readBoundedText(res: Response, safeUrl: string): Promise<string> {
  const declared = Number(res.headers?.get('Content-Length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > MAX_REMOTE_RESPONSE_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw new RemoteError(`${safeUrl}: response exceeds ${MAX_REMOTE_RESPONSE_BYTES} bytes`);
  }
  const text = await res.text();
  if (new TextEncoder().encode(text).byteLength > MAX_REMOTE_RESPONSE_BYTES) {
    throw new RemoteError(`${safeUrl}: response exceeds ${MAX_REMOTE_RESPONSE_BYTES} bytes`);
  }
  return text;
}

async function fetchAdminRows<T>(
  url: string,
  auth: { readonly id: string; readonly secret: string },
  secrets: readonly string[],
  fetcher: SmokeFetch,
): Promise<T[]> {
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(new DOMException(`Timed out after ${REMOTE_TIMEOUT_MS} ms`, 'TimeoutError')),
    REMOTE_TIMEOUT_MS,
  );
  try {
    const res = await fetcher(url, {
      headers: { 'CF-Access-Client-Id': auth.id, 'CF-Access-Client-Secret': auth.secret },
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new RemoteError(`${url}: Access redirected; token was not accepted`);
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      throw new RemoteError(`${url}: HTTP ${res.status}: Access refused service token`);
    }
    const text = await readBoundedText(res, url);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new RemoteError(
        `${url}: HTTP ${res.status}, invalid JSON: ${redactSecrets(text, secrets).slice(0, 160)}`,
      );
    }
    if (!res.ok) {
      throw new RemoteError(
        `${url}: HTTP ${res.status}: ${redactSecrets(text, secrets).slice(0, 160)}`,
      );
    }
    const obj =
      typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    if (!obj || !Array.isArray(obj.rows)) {
      throw new RemoteError(`${url}: expected JSON object with rows array`);
    }
    return obj.rows as T[];
  } catch (err) {
    if (err instanceof RemoteError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new RemoteError(`${url}: request failed: ${redactSecrets(msg, secrets)}`);
  } finally {
    clearTimeout(timer);
  }
}

function redactEvaluation(evalRes: CanaryEvaluation, secrets: readonly string[]): CanaryEvaluation {
  return {
    ...evalRes,
    newFingerprints: evalRes.newFingerprints.map((s) => redactSecrets(s, secrets)),
    reasons: evalRes.reasons.map((r) => redactSecrets(r, secrets)),
    ...(evalRes.mainRedIssuePayload
      ? {
          mainRedIssuePayload: {
            ...evalRes.mainRedIssuePayload,
            title: redactSecrets(evalRes.mainRedIssuePayload.title, secrets),
            body: redactSecrets(evalRes.mainRedIssuePayload.body, secrets),
          },
        }
      : {}),
  };
}

/** Runs live edge smoke checks + authenticated `/admin/api` baseline vs canary comparison. */
export async function runCanaryWatchdog(opts: {
  readonly url: string;
  readonly canaryBuild: string;
  readonly baselineBuild?: string;
  readonly preview?: boolean;
  readonly env: Record<string, string | undefined>;
  readonly fetcher?: SmokeFetch;
  readonly thresholds?: Partial<CanaryThresholds>;
  readonly now?: () => number;
}): Promise<CanaryEvaluation> {
  const origin = validateEdgeOrigin(opts.url, '--url');
  const safeEnv = opts.env && typeof opts.env === 'object' ? opts.env : {};
  const id = String(safeEnv.ARCWARD_ACCESS_CLIENT_ID ?? '').trim();
  const secret = String(safeEnv.ARCWARD_ACCESS_CLIENT_SECRET ?? '').trim();
  if (!id || !secret) {
    throw new ArgError(
      'watchdog requires ARCWARD_ACCESS_CLIENT_ID and ARCWARD_ACCESS_CLIENT_SECRET',
    );
  }
  if (hasControlChars(id) || hasControlChars(secret)) {
    throw new ArgError(
      'ARCWARD_ACCESS_CLIENT_ID and ARCWARD_ACCESS_CLIENT_SECRET must not contain control characters',
    );
  }
  const secrets = [id, secret].sort((a, b) => b.length - a.length);
  const fetcher = opts.fetcher ?? (fetch as unknown as SmokeFetch);
  const t: CanaryThresholds = { ...DEFAULT_CANARY_THRESHOLDS, ...opts.thresholds };
  const sinceMs = Math.max(0, Math.floor((opts.now ?? Date.now)() - t.windowMs));
  const dbQuery = opts.preview ? '&db=preview' : '';

  const q = (path: string, build: string) =>
    `${origin}${path}${path.includes('?') ? '&' : '?'}since=${sinceMs}&limit=1000&build=${encodeURIComponent(build)}${dbQuery}`;

  const edgeSmoke = await verifyEdgeHeaders(origin, { fetchFn: fetcher });
  const auth = { id, secret };

  const [canaryErrors, canaryCrashes, baselineErrors, baselineCrashes] = await Promise.all([
    fetchAdminRows<ErrorSnapshot>(q('/admin/api/errors', opts.canaryBuild), auth, secrets, fetcher),
    fetchAdminRows<CrashSnapshot>(
      q('/admin/api/reports?type=crash', opts.canaryBuild),
      auth,
      secrets,
      fetcher,
    ),
    opts.baselineBuild
      ? fetchAdminRows<ErrorSnapshot>(
          q('/admin/api/errors', opts.baselineBuild),
          auth,
          secrets,
          fetcher,
        )
      : Promise.resolve([] as ErrorSnapshot[]),
    opts.baselineBuild
      ? fetchAdminRows<CrashSnapshot>(
          q('/admin/api/reports?type=crash', opts.baselineBuild),
          auth,
          secrets,
          fetcher,
        )
      : Promise.resolve([] as CrashSnapshot[]),
  ]);

  const rawEval = evaluateCanaryHealth({
    canaryBuild: opts.canaryBuild,
    baselineBuild: opts.baselineBuild ?? null,
    canaryErrors,
    baselineErrors,
    canaryCrashes,
    baselineCrashes,
    edgeSmoke,
    thresholds: t,
  });
  return redactEvaluation(rawEval, secrets);
}

export interface WatchdogCliArgs {
  readonly help: boolean;
  readonly json: boolean;
  readonly preview: boolean;
  readonly url: string;
  readonly canaryBuild: string;
  readonly baselineBuild?: string;
  readonly windowMs: number;
  readonly minNewErrorCount: number;
  readonly errorRateMultiplier: number;
}

function parseDurationMs(raw: string): number {
  const m = /^(\d+(?:\.\d+)?)(s|m|h|d)$/.exec(raw.trim());
  if (!m) throw new ArgError(`--since: expected duration like 10m or 1h, got "${raw}"`);
  const unit = DURATION_UNITS[m[2] ?? ''] ?? 0;
  const ms = Number(m[1]) * unit;
  if (!Number.isFinite(ms) || ms <= 0) throw new ArgError(`--since: invalid duration "${raw}"`);
  return Math.floor(ms);
}

export function parseWatchdogArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = {},
): WatchdogCliArgs {
  let url = env.ARCWARD_EDGE_URL?.trim()
    ? validateEdgeOrigin(env.ARCWARD_EDGE_URL, 'ARCWARD_EDGE_URL')
    : DEFAULT_EDGE_ORIGIN;
  let canaryBuild = env.ARCWARD_CANARY_BUILD?.trim() || 'canary';
  let baselineBuild: string | undefined;
  let windowMs = DEFAULT_CANARY_THRESHOLDS.windowMs;
  let minNewErrorCount = DEFAULT_CANARY_THRESHOLDS.minNewErrorCount;
  let errorRateMultiplier = DEFAULT_CANARY_THRESHOLDS.errorRateMultiplier;
  let json = false;
  let preview = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const next = () => {
      if (i + 1 >= argv.length) throw new ArgError(`${arg}: missing value`);
      i++;
      return argv[i] ?? '';
    };
    if (arg === '-h' || arg === '--help') help = true;
    else if (arg === '--json') json = true;
    else if (arg === '--preview') preview = true;
    else if (arg === '--url') url = validateEdgeOrigin(next(), '--url');
    else if (arg === '--canary-build' || arg === '--canary-sha') canaryBuild = next().trim();
    else if (arg === '--baseline-build' || arg === '--baseline-sha') baselineBuild = next().trim();
    else if (arg === '--since') windowMs = parseDurationMs(next());
    else if (arg === '--min-errors') minNewErrorCount = Math.max(1, Number(next()));
    else if (arg === '--multiplier') errorRateMultiplier = Math.max(1, Number(next()));
    else throw new ArgError(`unknown option "${arg}"`);
  }

  return {
    help,
    json,
    preview,
    url,
    canaryBuild: canaryBuild || 'canary',
    baselineBuild: baselineBuild || undefined,
    windowMs,
    minNewErrorCount: Number.isFinite(minNewErrorCount)
      ? minNewErrorCount
      : DEFAULT_CANARY_THRESHOLDS.minNewErrorCount,
    errorRateMultiplier: Number.isFinite(errorRateMultiplier)
      ? errorRateMultiplier
      : DEFAULT_CANARY_THRESHOLDS.errorRateMultiplier,
  };
}

/** CLI runner returning `0` on promote, `2` on hold / bad args, `1` on rollback / remote error. */
export async function runCanaryWatchdogCli(
  argv: readonly string[],
  env: Record<string, string | undefined> = {},
  io: {
    readonly log?: (line: string) => void;
    readonly error?: (line: string) => void;
    readonly fetcher?: SmokeFetch;
  } = {},
): Promise<number> {
  const errLog = (line: string) => (io.error ?? console.error)(terminalText(line));
  let parsed: WatchdogCliArgs;
  try {
    parsed = parseWatchdogArgs(argv, env);
  } catch (err) {
    if (err instanceof ArgError) {
      errLog(err.message);
      return 2;
    }
    throw err;
  }
  if (parsed.help) {
    (io.log ?? console.log)(WATCHDOG_USAGE);
    return 0;
  }
  const log = telemetryPrinter(parsed.json, io.log, errLog);
  try {
    const res = await runCanaryWatchdog({
      url: parsed.url,
      canaryBuild: parsed.canaryBuild,
      baselineBuild: parsed.baselineBuild,
      preview: parsed.preview,
      env,
      fetcher: io.fetcher,
      thresholds: {
        windowMs: parsed.windowMs,
        minNewErrorCount: parsed.minNewErrorCount,
        errorRateMultiplier: parsed.errorRateMultiplier,
      },
    });
    if (parsed.json) {
      log(JSON.stringify(res));
    } else {
      log(
        `watchdog ${res.verdict.toUpperCase()}: canary=${res.canaryBuild} baseline=${res.baselineBuild ?? 'none'} ratio=${res.errorRateRatio}x crashes=${res.newCrashCount} smoke=${res.edgeSmokeOk ? 'PASS' : 'FAIL'}`,
      );
      for (const reason of res.reasons) log(`  - ${reason}`);
      if (res.rollbackCommand) log(`  rollback: ${res.rollbackCommand}`);
    }
    return res.verdict === 'promote' ? 0 : res.verdict === 'hold' ? 2 : 1;
  } catch (err) {
    if (err instanceof ArgError) {
      errLog(err.message);
      return 2;
    }
    errLog(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

if (import.meta.main) {
  process.exit(await runCanaryWatchdogCli(process.argv.slice(2), process.env));
}
