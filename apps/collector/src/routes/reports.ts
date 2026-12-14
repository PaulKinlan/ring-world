import type { Env } from '../env.ts';
import { hasOptedOut } from '../headers.ts';
import { json, methodNotAllowed, noContent, readLimited, TooLarge } from '../lib/body.ts';
import { scrubCrashReportBody } from '../lib/crash-loaf.ts';
import { telemetryDb } from '../lib/d1.ts';
import { scrubPageUrl, userAgentClass } from '../lib/privacy.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  sanitizeRateLimitKey,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { type BrowserReport, checkReports } from '../lib/validate.ts';

/** Per-client Reporting API throttle: 30 bursts (up to 3k reports), then 1 delivery per 2 s (#1167). */
const defaultIpLimiter = new RateLimiter(30, 0.5);
const defaultIdLimiter = new RateLimiter(30, 0.5);

export interface ReportsHandlerOptions {
  readonly idLimiter?: RateLimiter;
  readonly ipLimiter?: RateLimiter;
  readonly now?: () => number;
}

const MAX_BYTES = 65536;
const MAX_BODY_JSON = 16384;

/** Content types browsers use for Reporting API deliveries (and tools that post JSON). */
const ACCEPTED = ['application/reports+json', 'application/json'];

function resolveReportIdentityKey(
  request: Request,
  ipKey: string,
  reports: readonly BrowserReport[],
): string {
  const headerId =
    request.headers.get('X-Arcward-Session-Id') ?? request.headers.get('X-Arcward-Author-Id');
  if (typeof headerId === 'string' && headerId.trim().length > 0) {
    return sanitizeRateLimitKey(`id:${headerId}`);
  }
  // Browser Reporting API sends no auth session until section 6 cookies exist; scope anonymous
  // identity by (ipKey, report.type) so one caller cannot throttle crash reports for another IP.
  const primaryType = sanitizeRateLimitKey(reports[0]?.type ?? 'report', 'report').slice(0, 32);
  return `${ipKey}:type:${primaryType}`;
}

/**
 * `POST /_/reports`: deliveries from the browser's Reporting API to the endpoint in
 * `Reporting-Endpoints` (crash, deprecation, intervention, COOP and COEP violations).
 * The browser sends them without credentials only for cross-origin endpoints; ours is
 * same-origin, so the opt-out cookie arrives and such deliveries are dropped.
 */
export async function handleReports(
  request: Request,
  env: Env,
  rateLimiterOrOpts: RateLimiter | ReportsHandlerOptions = {},
): Promise<Response> {
  if (request.method === 'OPTIONS') return noContent();
  if (request.method !== 'POST') return methodNotAllowed('POST, OPTIONS');
  if (hasOptedOut(request)) return noContent();
  const type = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (!type || !ACCEPTED.includes(type)) return json({ error: 'unsupported content type' }, 415);
  let text: string;
  try {
    text = await readLimited(request, MAX_BYTES);
  } catch (e) {
    if (e instanceof TooLarge) return json({ error: 'delivery over 64 KB' }, 413);
    return json({ error: 'invalid body' }, 400);
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return json({ error: 'body is not JSON' }, 400);
  }
  const check = checkReports(data);
  if (!check.ok) return json({ error: check.error }, 400);
  if (check.value.length === 0) return noContent();

  const opts: ReportsHandlerOptions =
    rateLimiterOrOpts instanceof RateLimiter ? { ipLimiter: rateLimiterOrOpts } : rateLimiterOrOpts;
  const now = (opts.now ?? Date.now)();
  const ipKey = clientIpRateKey(request);
  const identityKey = resolveReportIdentityKey(request, ipKey, check.value);
  const idLim = opts.idLimiter ?? defaultIdLimiter;
  const ipLim = opts.ipLimiter ?? defaultIpLimiter;
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(idLim, identityKey, now),
    ipMemory: tokenBucketQuota(ipLim, ipKey, now),
    identityBinding: { binding: env.RL_TELEMETRY_ID, key: `reports:id:${identityKey}` },
    ipBinding: { binding: env.RL_TELEMETRY_IP, key: `reports:ip:${ipKey}` },
  });
  if (!rl.allowed) return json({ error: 'rate limited' }, 429);
  const headerUa = request.headers.get('User-Agent');
  const rows = await Promise.all(check.value.map((r) => reportRow(r, now, headerUa)));
  const db = telemetryDb(env);
  await db.batch(
    rows.map((r) =>
      db
        .prepare(
          'INSERT INTO reports (id, received_at, type, url, user_agent_class, body_json, build, session)' +
            ' VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(r.id, r.received_at, r.type, r.url, r.user_agent_class, r.body_json, null, null),
    ),
  );
  if (env.ENV === 'dev') {
    for (const r of rows) console.log(JSON.stringify({ arcward: 'reports', ...r }));
  }
  return noContent();
}

async function reportRow(r: BrowserReport, now: number, headerUa: string | null) {
  const ua = typeof r.user_agent === 'string' && r.user_agent.trim() ? r.user_agent : headerUa;
  return {
    id: crypto.randomUUID(),
    received_at: now,
    type: r.type.trim(),
    url: await scrubPageUrl(r.url),
    user_agent_class: userAgentClass(ua),
    body_json: await scrubCrashReportBody(r.body, MAX_BODY_JSON),
  };
}
