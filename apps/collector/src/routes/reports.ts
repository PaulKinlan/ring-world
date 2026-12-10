import type { Env } from '../env.ts';
import { hasOptedOut } from '../headers.ts';
import { json, methodNotAllowed, noContent, readLimited, TooLarge } from '../lib/body.ts';
import { scrubJsonValue, scrubPageUrl, stripControlChars, userAgentClass } from '../lib/privacy.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { type BrowserReport, checkReports } from '../lib/validate.ts';

/** Per-client Reporting API throttle: 30 bursts (up to 3k reports), then 1 delivery per 2 s (#1167). */
const limiter = new RateLimiter(30, 0.5);

const MAX_BYTES = 65536;
const MAX_BODY_JSON = 16384;
const UTF8_ENCODER = new TextEncoder();

/** Content types browsers use for Reporting API deliveries (and tools that post JSON). */
const ACCEPTED = ['application/reports+json', 'application/json'];

/**
 * `POST /_/reports`: deliveries from the browser's Reporting API to the endpoint in
 * `Reporting-Endpoints` (crash, deprecation, intervention, COOP and COEP violations).
 * The browser sends them without credentials only for cross-origin endpoints; ours is
 * same-origin, so the opt-out cookie arrives and such deliveries are dropped.
 */
export async function handleReports(
  request: Request,
  env: Env,
  rateLimiter: RateLimiter = limiter,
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

  const now = Date.now();
  const rawIp = stripControlChars(request.headers.get('CF-Connecting-IP') ?? '').trim();
  const clientKey = rawIp.slice(0, 64) || 'default';
  if (!rateLimiter.take(clientKey, now)) return json({ error: 'rate limited' }, 429);
  const headerUa = request.headers.get('User-Agent');
  const rows = await Promise.all(check.value.map((r) => reportRow(r, now, headerUa)));
  await env.OBS_DB.batch(
    rows.map((r) =>
      env.OBS_DB.prepare(
        'INSERT INTO reports (id, received_at, type, url, user_agent_class, body_json, build, session)' +
          ' VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(r.id, r.received_at, r.type, r.url, r.user_agent_class, r.body_json, null, null),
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
    body_json: await scrubBody(r.body),
  };
}

/**
 * Report bodies carry URLs (sourceFile, blockedURL...), messages and stacks, sometimes
 * nested: scrub every string leaf. Fields named like URLs that do not parse as URLs are
 * scrubbed as text.
 */
async function scrubBody(body: BrowserReport['body']): Promise<string> {
  if (!body) return '{}';
  let text: string | undefined;
  try {
    text = JSON.stringify(await scrubJsonValue(body));
  } catch {
    return JSON.stringify({ truncated: true });
  }
  if (text === undefined) return '{}';
  return UTF8_ENCODER.encode(text).byteLength > MAX_BODY_JSON
    ? JSON.stringify({ truncated: true })
    : text;
}
