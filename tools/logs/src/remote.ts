// `pnpm logs --remote`: the same commands, read from the admin API of the deployed
// Worker (apps/collector/src/routes/admin-api.ts) instead of a local database. The API
// returns rows in the shapes of queries.ts, so the same formatters print them.
import { filterActivityReport, formatActivityReport, parseActivityReport } from './activity.ts';
import { formatActivityMarkdown } from './activity-digest.ts';
import { ArgError, type LogsArgs } from './args.ts';
import { formatErrors, formatEvents, formatFrames, formatReports, formatSlow } from './format.ts';
import {
  formatPhoneReport,
  PHONE_EVENT,
  PHONE_SEARCH_LIMIT,
  pickPhoneReport,
} from './phone-report.ts';
import type {
  ErrorRow,
  EventRow,
  HistSummary,
  ReportRow,
  SlowFrame,
  SlowHist,
  SlowReport,
} from './queries.ts';
import { formatWorldSummary, parseWorldSummary } from './worlds.ts';

export class RemoteError extends Error {}

export const REMOTE_TIMEOUT_MS = 15_000;
export const MAX_REMOTE_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_REMOTE_TIMEOUT_MS = 2_147_483_647;

async function readRemoteBodyBounded(
  res: Response,
  maxBytes: number,
  safeUrl: string,
): Promise<string> {
  const declared = Number(res.headers?.get('Content-Length') ?? 'NaN');
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new RemoteError(`${safeUrl}: response exceeds ${maxBytes} bytes`);
  }
  if (!res.body) {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new RemoteError(`${safeUrl}: response exceeds ${maxBytes} bytes`);
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let completed = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new RemoteError(`${safeUrl}: response exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(out);
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function sanitizeUrlForError(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      parsed.username = '[REDACTED]';
      parsed.password = '[REDACTED]';
    }
    return parsed.toString();
  } catch {
    return '[invalid-url]';
  }
}

function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text.replace(/(https?:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@');
  for (const s of secrets) {
    if (s.length >= 6) {
      out = out.replaceAll(s, '[REDACTED]');
    }
  }
  return out;
}

function requireArray<T>(obj: Record<string, unknown>, key: string, safeUrl: string): T[] {
  const value = Object.hasOwn(obj, key) ? obj[key] : undefined;
  if (!Array.isArray(value)) {
    throw new RemoteError(`${safeUrl}: expected "${key}" array in response`);
  }
  return value as T[];
}

/** The API request for one command. */
export function remoteUrl(a: LogsArgs): string {
  if (!a.command) throw new ArgError('--remote needs a command');
  if (!Number.isSafeInteger(a.limit) || a.limit < 1) {
    throw new ArgError('--limit: expected a positive integer');
  }
  if (!Number.isFinite(a.budget) || a.budget <= 0) {
    throw new ArgError('--budget: expected a positive number');
  }
  const base = a.url.replace(/\/+$/, '');
  if (a.command === 'phone-report') {
    // The report is an obs event: read the recent ones and pick it out.
    const p = new URLSearchParams({ limit: String(PHONE_SEARCH_LIMIT) });
    if (a.preview) p.set('db', 'preview');
    if (a.since !== undefined && Number.isFinite(a.since)) {
      p.set('since', String(Math.floor(a.since)));
    }
    if (a.session) p.set('session', a.session);
    p.set('name', PHONE_EVENT);
    return `${base}/admin/api/events?${p}`;
  }
  if (a.command === 'worlds') {
    const p = new URLSearchParams();
    if (a.preview) p.set('db', 'preview');
    const qs = p.toString();
    return `${base}/admin/api/world/summary${qs ? `?${qs}` : ''}`;
  }
  if (a.command === 'activity') {
    const p = new URLSearchParams({ limit: String(a.limit) });
    if (a.preview) p.set('db', 'preview');
    if (a.ring) p.set('ring', a.ring);
    if (a.author) p.set('author', a.author);
    return `${base}/admin/api/activity?${p}`;
  }
  const p = new URLSearchParams({ limit: String(a.limit) });
  if (a.preview) p.set('db', 'preview');
  if (a.since !== undefined && Number.isFinite(a.since)) {
    p.set('since', String(Math.floor(a.since)));
  }
  if (a.session) p.set('session', a.session);
  if (a.command === 'events' && a.name) p.set('name', a.name);
  if (a.command === 'reports' && a.type) p.set('type', a.type);
  if (a.command === 'slow' || a.command === 'frames') p.set('budget', String(a.budget));
  if (a.command === 'frames') {
    if (a.lowBudget !== undefined) p.set('lowBudget', String(a.lowBudget));
    if (a.highBudget !== undefined) p.set('highBudget', String(a.highBudget));
  }
  if (['errors', 'events', 'slow'].includes(a.command) && (a.automation || !a.preview))
    p.set('automation', a.automation ?? 'human');
  return `${base}/admin/api/${a.command}?${p}`;
}

/** Runs one command against the admin API and returns what to print. */
export async function runRemote(
  a: LogsArgs,
  env: Record<string, string | undefined>,
  fetchFn: Fetch = fetch,
  timeoutMs = REMOTE_TIMEOUT_MS,
): Promise<string> {
  const safeEnv = env && typeof env === 'object' && !Array.isArray(env) ? env : {};
  const rawId = Object.hasOwn(safeEnv, 'ARCWARD_ACCESS_CLIENT_ID')
    ? safeEnv.ARCWARD_ACCESS_CLIENT_ID
    : undefined;
  const rawSecret = Object.hasOwn(safeEnv, 'ARCWARD_ACCESS_CLIENT_SECRET')
    ? safeEnv.ARCWARD_ACCESS_CLIENT_SECRET
    : undefined;
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  const secret = typeof rawSecret === 'string' ? rawSecret.trim() : '';
  if (!id || !secret) {
    throw new ArgError(
      '--remote needs a Cloudflare Access service token in ARCWARD_ACCESS_CLIENT_ID and\n' +
        'ARCWARD_ACCESS_CLIENT_SECRET. Ask Paul for one; docs/ops/admin.md says how to make it.',
    );
  }
  if (hasControlChars(id) || hasControlChars(secret)) {
    throw new ArgError(
      'ARCWARD_ACCESS_CLIENT_ID and ARCWARD_ACCESS_CLIENT_SECRET must not contain control characters.',
    );
  }
  // Longest first, so a token that contains the other is replaced whole, not around it.
  const secrets = [id, secret].sort((x, y) => y.length - x.length);
  const url = remoteUrl(a);
  const safeUrl = sanitizeUrlForError(url);
  const resolvedTimeoutMs =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? Math.min(MAX_REMOTE_TIMEOUT_MS, Math.max(1, Math.floor(timeoutMs)))
      : REMOTE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException(`Request timed out after ${resolvedTimeoutMs} ms`, 'TimeoutError'),
      ),
    resolvedTimeoutMs,
  );
  let res: Response;
  let text: string;
  try {
    res = await fetchFn(url, {
      headers: { 'CF-Access-Client-Id': id, 'CF-Access-Client-Secret': secret },
      redirect: 'manual',
      signal: controller.signal,
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => {});
      throw new RemoteError(
        `${safeUrl}: Cloudflare Access asked for a login, so the service token was not accepted ` +
          '(wrong id or secret, expired, or not in the "arcward agents" policy).',
      );
    }
    if (res.status === 401 || res.status === 403) {
      await res.body?.cancel().catch(() => {});
      throw new RemoteError(
        `${safeUrl}: HTTP ${res.status}: the service token was refused by Access.`,
      );
    }
    text = await readRemoteBodyBounded(res, MAX_REMOTE_RESPONSE_BYTES, safeUrl);
  } catch (err) {
    if (err instanceof RemoteError) throw err;
    if (controller.signal.aborted || (err instanceof Error && err.name === 'TimeoutError')) {
      throw new RemoteError(`${safeUrl}: request timed out after ${resolvedTimeoutMs} ms`);
    }
    const rawMsg = err instanceof Error ? err.message : String(err);
    throw new RemoteError(`${safeUrl}: request failed: ${redactSecrets(rawMsg, secrets)}`);
  } finally {
    clearTimeout(timer);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Redact before truncating: a secret straddling the cut would otherwise leave its prefix.
    throw new RemoteError(
      `${safeUrl}: HTTP ${res.status}, not JSON: ${redactSecrets(text, secrets).slice(0, 200)}`,
    );
  }
  const body =
    typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  if (!res.ok) {
    const rawErr = body && Object.hasOwn(body, 'error') ? body.error : undefined;
    const detail =
      rawErr === undefined
        ? redactSecrets(text, secrets).slice(0, 200)
        : redactSecrets(typeof rawErr === 'string' ? rawErr : JSON.stringify(rawErr), secrets);
    throw new RemoteError(`${safeUrl}: HTTP ${res.status}: ${detail}`);
  }
  if (!body) {
    throw new RemoteError(`${safeUrl}: expected a JSON object response`);
  }

  switch (a.command) {
    case 'errors': {
      const rows = requireArray<ErrorRow>(body, 'rows', safeUrl);
      return a.json ? JSON.stringify(rows) : formatErrors(rows, { rawStack: a.rawStack });
    }
    case 'reports': {
      const rows = requireArray<ReportRow>(body, 'rows', safeUrl);
      return a.json ? JSON.stringify(rows) : formatReports(rows);
    }
    case 'events': {
      const rows = requireArray<EventRow>(body, 'rows', safeUrl);
      return a.json ? JSON.stringify(rows) : formatEvents(rows);
    }
    case 'slow': {
      const rawBudget = Object.hasOwn(body, 'budget') ? body.budget : undefined;
      if (typeof rawBudget !== 'number' || !Number.isFinite(rawBudget)) {
        throw new RemoteError(`${safeUrl}: expected numeric "budget" in slow response`);
      }
      const r: SlowReport = {
        budget: rawBudget,
        frames: requireArray<SlowFrame>(body, 'frames', safeUrl),
        hists: requireArray<SlowHist>(body, 'hists', safeUrl),
      };
      return a.json ? JSON.stringify(r) : formatSlow(r);
    }
    case 'frames': {
      const rows = requireArray<HistSummary>(body, 'rows', safeUrl);
      return a.json ? JSON.stringify(rows) : formatFrames(rows, a.budget);
    }
    case 'phone-report': {
      const row = pickPhoneReport(requireArray<EventRow>(body, 'rows', safeUrl), a.run);
      return a.json ? JSON.stringify(row ?? null) : formatPhoneReport(row, a.run);
    }
    case 'worlds': {
      const summary = parseWorldSummary(body);
      if (!summary) {
        throw new RemoteError(`${safeUrl}: unexpected world summary payload`);
      }
      return a.json ? JSON.stringify(summary) : formatWorldSummary(summary);
    }
    case 'activity': {
      const parsed = parseActivityReport(body);
      if (!parsed) {
        throw new RemoteError(`${safeUrl}: unexpected activity payload`);
      }
      const report = filterActivityReport(parsed, {
        generator: a.generator,
        habitat: a.habitat,
        since: a.since,
      });
      if (a.json) return JSON.stringify(report);
      if (a.markdown) return formatActivityMarkdown(report, { joinCmd: a.joinCmd, origin: a.url });
      return formatActivityReport(report, { joinCmd: a.joinCmd, origin: a.url });
    }
    default:
      throw new ArgError('--remote needs a command');
  }
}
