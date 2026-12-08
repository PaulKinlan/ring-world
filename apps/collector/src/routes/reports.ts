import type { Env } from '../env.ts';
import { hasOptedOut } from '../headers.ts';
import { json, noContent, readLimited, TooLarge } from '../lib/body.ts';
import { scrubFreeText, scrubPageUrl, userAgentClass } from '../lib/privacy.ts';
import { type BrowserReport, checkReports } from '../lib/validate.ts';

const MAX_BYTES = 65536;
const MAX_BODY_JSON = 16384;

/** Content types browsers use for Reporting API deliveries (and tools that post JSON). */
const ACCEPTED = ['application/reports+json', 'application/json'];

/**
 * `POST /_/reports`: deliveries from the browser's Reporting API to the endpoint in
 * `Reporting-Endpoints` (crash, deprecation, intervention, COOP and COEP violations).
 * The browser sends them without credentials only for cross-origin endpoints; ours is
 * same-origin, so the opt-out cookie arrives and such deliveries are dropped.
 */
export async function handleReports(request: Request, env: Env): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204 });
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (hasOptedOut(request)) return noContent();
  const type = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (!type || !ACCEPTED.includes(type)) return json({ error: 'unsupported content type' }, 415);
  let text: string;
  try {
    text = await readLimited(request, MAX_BYTES);
  } catch (e) {
    if (e instanceof TooLarge) return json({ error: 'delivery over 64 KB' }, 413);
    throw e;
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
  return {
    id: crypto.randomUUID(),
    received_at: now,
    type: r.type,
    url: await scrubPageUrl(r.url),
    user_agent_class: userAgentClass(r.user_agent ?? headerUa),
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
  const text = JSON.stringify(await scrubValue(body, '', 0));
  return text.length > MAX_BODY_JSON ? JSON.stringify({ truncated: true }) : text;
}

async function scrubValue(value: unknown, key: string, depth: number): Promise<unknown> {
  if (typeof value === 'string') {
    if (/url|sourceFile|referrer/i.test(key)) {
      const url = await scrubPageUrl(value);
      if (url) return url;
    }
    return scrubFreeText(value, 4096);
  }
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 8) return '<nested>';
  if (Array.isArray(value)) {
    return Promise.all(value.map((v) => scrubValue(v, key, depth + 1)));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = await scrubValue(v, k, depth + 1);
  return out;
}
