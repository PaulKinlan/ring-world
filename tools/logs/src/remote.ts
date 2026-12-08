// `pnpm logs --remote`: the same commands, read from the admin API of the deployed
// Worker (apps/collector/src/routes/admin-api.ts) instead of a local database. The API
// returns rows in the shapes of queries.ts, so the same formatters print them.
import { ArgError, type LogsArgs } from './args.ts';
import { formatErrors, formatEvents, formatFrames, formatReports, formatSlow } from './format.ts';
import {
  formatPhoneReport,
  PHONE_EVENT,
  PHONE_SEARCH_LIMIT,
  pickPhoneReport,
} from './phone-report.ts';
import type { ErrorRow, EventRow, HistSummary, ReportRow, SlowReport } from './queries.ts';

export class RemoteError extends Error {}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The API request for one command. */
export function remoteUrl(a: LogsArgs): string {
  if (!a.command) throw new ArgError('--remote needs a command');
  if (a.command === 'phone-report') {
    // The report is an obs event: read the recent ones and pick it out.
    const p = new URLSearchParams({ limit: String(PHONE_SEARCH_LIMIT) });
    if (a.preview) p.set('db', 'preview');
    if (a.since !== undefined) p.set('since', String(Math.floor(a.since)));
    if (a.session) p.set('session', a.session);
    p.set('name', PHONE_EVENT);
    return `${a.url}/admin/api/events?${p}`;
  }
  const p = new URLSearchParams({ limit: String(a.limit) });
  if (a.preview) p.set('db', 'preview');
  if (a.since !== undefined) p.set('since', String(Math.floor(a.since)));
  if (a.session) p.set('session', a.session);
  if (a.command === 'events' && a.name) p.set('name', a.name);
  if (a.command === 'reports' && a.type) p.set('type', a.type);
  if (a.command === 'slow' || a.command === 'frames') p.set('budget', String(a.budget));
  return `${a.url}/admin/api/${a.command}?${p}`;
}

/** Runs one command against the admin API and returns what to print. */
export async function runRemote(
  a: LogsArgs,
  env: Record<string, string | undefined>,
  fetchFn: Fetch = fetch,
): Promise<string> {
  const id = env.ARCWARD_ACCESS_CLIENT_ID;
  const secret = env.ARCWARD_ACCESS_CLIENT_SECRET;
  if (!id || !secret) {
    throw new ArgError(
      '--remote needs a Cloudflare Access service token in ARCWARD_ACCESS_CLIENT_ID and\n' +
        'ARCWARD_ACCESS_CLIENT_SECRET. Ask Paul for one; docs/ops/admin.md says how to make it.',
    );
  }
  const url = remoteUrl(a);
  const res = await fetchFn(url, {
    headers: { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret },
    redirect: 'manual',
  });
  if (res.status >= 300 && res.status < 400) {
    throw new RemoteError(
      `${url}: Cloudflare Access asked for a login, so the service token was not accepted ` +
        '(wrong id or secret, expired, or not in the "arcward agents" policy).',
    );
  }
  if (res.status === 401 || res.status === 403) {
    throw new RemoteError(`${url}: HTTP ${res.status}: the service token was refused by Access.`);
  }
  const text = await res.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new RemoteError(`${url}: HTTP ${res.status}, not JSON: ${text.slice(0, 200)}`);
  }
  if (!res.ok) throw new RemoteError(`${url}: HTTP ${res.status}: ${String(body.error ?? text)}`);

  switch (a.command) {
    case 'errors': {
      const rows = body.rows as ErrorRow[];
      return a.json ? JSON.stringify(rows) : formatErrors(rows, { rawStack: a.rawStack });
    }
    case 'reports': {
      const rows = body.rows as ReportRow[];
      return a.json ? JSON.stringify(rows) : formatReports(rows);
    }
    case 'events': {
      const rows = body.rows as EventRow[];
      return a.json ? JSON.stringify(rows) : formatEvents(rows);
    }
    case 'slow': {
      const r = { budget: body.budget, frames: body.frames, hists: body.hists } as SlowReport;
      return a.json ? JSON.stringify(r) : formatSlow(r);
    }
    case 'frames': {
      const rows = body.rows as HistSummary[];
      return a.json ? JSON.stringify(rows) : formatFrames(rows, a.budget);
    }
    case 'phone-report': {
      const row = pickPhoneReport(body.rows as EventRow[], a.run);
      return a.json ? JSON.stringify(row ?? null) : formatPhoneReport(row, a.run);
    }
    default:
      throw new ArgError('--remote needs a command');
  }
}
