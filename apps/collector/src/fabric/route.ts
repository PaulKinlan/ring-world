// The Fabric protocol (https://fabric.stevekrouse.com/protocol, docs/ops/fabric.md): how another
// site or an agent finds out what Arcward is, suggests a change in words and asks a question.
//
// The repository is private, so `source` and `fork` are null and nothing here reads a file from it.
// Replies are JSON or plain text, never HTML, so text from strangers is not rendered as markup.
// Nothing sent here runs. Paul reads and answers it in /admin/fabric.
import type { Env } from '../env.ts';
import { methodNotAllowed, readLimited, TooLarge } from '../lib/body.ts';
import { worldDb } from '../lib/d1.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  HourlyQuotaLimiter,
  hourlyQuota,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { resolveBuildMetadata } from '../routes/health.ts';
import { FABRIC_PREFIX } from './path.ts';
import {
  addFabricMessage,
  createFabricThread,
  FABRIC_MAX_THREAD_MESSAGES,
  FABRIC_RETENTION_DAYS,
  type FabricKind,
  type FabricThreadWithMessages,
  fabricIsFull,
  fabricThreadByCode,
  fabricThreadById,
  publicSuggestions,
} from './store.ts';

export const FABRIC_PROTOCOL_URL = 'https://fabric.stevekrouse.com/protocol';
export const FABRIC_MAX_BODY_BYTES = 8 * 1024;
const PER_IP_HOUR = 20;
const NEW_THREADS_PER_HOUR = 200;
const CODE_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'Location, Retry-After',
};

interface FabricLimits {
  readonly ip: HourlyQuotaLimiter;
  readonly thread: HourlyQuotaLimiter;
  readonly newThreads: HourlyQuotaLimiter;
  readonly reads: RateLimiter;
}

export function makeFabricLimits(): FabricLimits {
  return {
    ip: new HourlyQuotaLimiter(PER_IP_HOUR, PER_IP_HOUR),
    thread: new HourlyQuotaLimiter(PER_IP_HOUR, PER_IP_HOUR),
    newThreads: new HourlyQuotaLimiter(NEW_THREADS_PER_HOUR, NEW_THREADS_PER_HOUR),
    reads: new RateLimiter(60, 1),
  };
}

const defaultLimits = makeFabricLimits();

export interface FabricOptions {
  readonly limits?: FabricLimits;
  readonly now?: () => number;
}

function respond(body: string, status: number, type: string, extra: HeadersInit = {}): Response {
  const headers = new Headers({
    ...CORS,
    'Content-Type': `${type}; charset=utf-8`,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex',
    Vary: 'Accept',
  });
  for (const [name, value] of new Headers(extra)) headers.set(name, value);
  return new Response(body, { status, headers });
}

const reply = (value: unknown, status = 200, extra: HeadersInit = {}) =>
  respond(`${JSON.stringify(value, null, 2)}\n`, status, 'application/json', extra);
const fail = (status: number, error: string, extra: HeadersInit = {}) =>
  reply({ error }, status, extra);

/** Shows invisible and text-direction characters as escapes, so text cannot hide them. */
export function visibleText(text: string): string {
  return text.replace(/[\p{Cf}\p{Cc}]/gu, (ch) =>
    ch === '\n' || ch === '\t' ? ch : `\\u{${(ch.codePointAt(0) ?? 0).toString(16)}}`,
  );
}

const titleOf = (body: string) => visibleText(body.trim().split('\n')[0] ?? '').slice(0, 120);
const iso = (ms: number) => new Date(ms).toISOString();

function describe(origin: string, version: string | null) {
  const base = `${origin}${FABRIC_PREFIX}`;
  return {
    app: 'Arcward',
    version,
    protocol: FABRIC_PROTOCOL_URL,
    source: null,
    data: null,
    pullRequests: `${base}/pull-requests`,
    inbox: `${base}/inbox`,
    fork: null,
    help: [
      'Arcward is a browser game: explore ring-shaped worlds, alone or with others.',
      `It speaks the Fabric protocol: ${FABRIC_PROTOCOL_URL}`,
      '',
      'Suggest a change (no account needed)',
      `  POST plain words, or JSON {"note": "what and why"}, to ${base}/pull-requests`,
      '  The source code is not published here, so describe the change rather than sending a patch.',
      '  Keep the statusUrl you get back. Only you have it.',
      `  GET ${base}/pull-requests lists the suggestions the owner has published.`,
      '',
      'Ask a question, or report a security problem privately',
      `  POST plain text to ${base}/inbox, then GET the address in the Location header.`,
      '  POST to that same address to add to the conversation.',
      '  A person answers, so it can take days. Reply-To addresses are not supported: please poll.',
      '',
      'Use Arcward from an agent',
      `  ${origin}/mcp is a public MCP server for exploring the worlds.`,
      `  ${origin}/changelog.json lists what changed.`,
      '',
      `Suggestions and questions are deleted ${FABRIC_RETENTION_DAYS} days after their last activity.`,
      'Your network address is not stored with them.',
    ].join('\n'),
  };
}

async function limited(
  request: Request,
  env: Env,
  limits: FabricLimits,
  code: string | null,
  now: number,
): Promise<boolean> {
  const ipKey = clientIpRateKey(request);
  const identity = code ? `fabric:thread:${code}` : 'fabric:new';
  const outcome = await checkDualRateLimit({
    identityMemory: hourlyQuota(code ? limits.thread : limits.newThreads, identity, 'human', now),
    ipMemory: hourlyQuota(limits.ip, ipKey, 'human', now),
    identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: identity },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `fabric:${ipKey}` },
  });
  return !outcome.allowed;
}

async function readLimitReached(request: Request, env: Env, limits: FabricLimits, now: number) {
  const ipKey = clientIpRateKey(request);
  const outcome = await checkDualRateLimit({
    ipMemory: tokenBucketQuota(limits.reads, ipKey, now),
    ipBinding: { binding: env.RL_MCP_READ_IP, key: `fabric-read:${ipKey}` },
  });
  return !outcome.allowed;
}

const tooMany = () => fail(429, 'Too many requests. Try again later.', { 'Retry-After': '3600' });

async function readWords(
  request: Request,
  kind: FabricKind,
): Promise<{ ok: true; words: string } | { ok: false; response: Response }> {
  const bad = (status: number, error: string) => ({
    ok: false as const,
    response: fail(status, error),
  });
  let raw: string;
  try {
    raw = await readLimited(request, FABRIC_MAX_BODY_BYTES);
  } catch (e) {
    if (e instanceof TooLarge) return bad(413, `Send at most ${FABRIC_MAX_BODY_BYTES} bytes`);
    throw e;
  }
  let words = raw;
  if (/^application\/json\b/i.test(request.headers.get('Content-Type') ?? '')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return bad(400, 'The body is not JSON');
    }
    const record =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    if (kind === 'suggestion' && Array.isArray(record.changes) && record.changes.length > 0) {
      return bad(422, 'The source code is not published here. Describe the change in "note".');
    }
    const field = kind === 'suggestion' ? record.note : (record.message ?? record.note);
    if (typeof field !== 'string') {
      return bad(400, `Send {"${kind === 'suggestion' ? 'note' : 'message'}": "your words"}`);
    }
    words = field;
  }
  words = words.replace(/\r\n?/g, '\n').trim();
  return words ? { ok: true, words } : bad(400, 'The message is empty');
}

function suggestionView(origin: string, thread: FabricThreadWithMessages) {
  const [first, ...rest] = thread.messages;
  return {
    id: thread.id,
    title: titleOf(first?.body ?? ''),
    note: visibleText(first?.body ?? ''),
    status: thread.status,
    url: `${origin}${FABRIC_PREFIX}/pull-requests/${thread.id}`,
    base: thread.version,
    createdAt: iso(thread.createdAt),
    answers: rest.filter((m) => m.role === 'owner').map((m) => visibleText(m.body)),
  };
}

function conversationView(thread: FabricThreadWithMessages) {
  return {
    status: thread.messages.at(-1)?.role === 'owner' ? 'answered' : 'waiting',
    messages: thread.messages.map((m) => ({
      from: m.role === 'owner' ? 'Arcward' : 'you',
      text: visibleText(m.body),
      at: iso(m.createdAt),
    })),
  };
}

async function handleSuggestions(ctx: Context, rest: string[]): Promise<Response> {
  const { request, env, origin, db, limits, now } = ctx;
  if (rest.length === 0 && request.method === 'POST') {
    if (await limited(request, env, limits, null, now)) return tooMany();
    const words = await readWords(request, 'suggestion');
    if (!words.ok) return words.response;
    if (await fabricIsFull(db, now, true)) return tooMany();
    const { commit: version } = await resolveBuildMetadata(request, env);
    const made = await createFabricThread(db, {
      kind: 'suggestion',
      body: words.words,
      version,
      now,
    });
    const url = `${origin}${FABRIC_PREFIX}/pull-requests/${made.id}`;
    const statusUrl = `${origin}${FABRIC_PREFIX}/pull-requests/status/${made.code}`;
    return reply({ id: made.id, status: made.status, url, statusUrl }, 201, {
      Location: statusUrl,
    });
  }
  if (request.method === 'POST') return notAllowed('GET, HEAD, OPTIONS');
  if (await readLimitReached(request, env, limits, now)) return tooMany();
  if (rest.length === 0) {
    const listed = await publicSuggestions(db);
    return reply({ pullRequests: listed.map((t) => suggestionView(origin, t)) });
  }
  const [first = '', second = ''] = rest;
  if (rest.length === 2 && first === 'status' && CODE_RE.test(second)) {
    const mine = await fabricThreadByCode(db, 'suggestion', second);
    return mine ? reply(suggestionView(origin, mine)) : notFound();
  }
  if (rest.length === 1 && /^[1-9]\d{0,9}$/.test(first)) {
    const found = await fabricThreadById(db, Number(first));
    return found?.isPublic && found.kind === 'suggestion'
      ? reply(suggestionView(origin, found))
      : notFound();
  }
  return notFound();
}

async function handleInbox(ctx: Context, rest: string[]): Promise<Response> {
  const { request, env, origin, db, limits, now } = ctx;
  const [code] = rest;
  if (code === undefined) {
    if (request.method !== 'POST') return notAllowed('POST, OPTIONS');
    if (await limited(request, env, limits, null, now)) return tooMany();
    const words = await readWords(request, 'question');
    if (!words.ok) return words.response;
    if (await fabricIsFull(db, now, true)) return tooMany();
    const made = await createFabricThread(db, {
      kind: 'question',
      body: words.words,
      version: null,
      now,
    });
    const url = `${origin}${FABRIC_PREFIX}/inbox/${made.code}`;
    return reply({ status: 'waiting', url }, 202, { Location: url });
  }
  if (rest.length > 1 || !CODE_RE.test(code)) return notFound();
  if (request.method === 'POST') {
    if (await limited(request, env, limits, code, now)) return tooMany();
    const words = await readWords(request, 'question');
    if (!words.ok) return words.response;
    const thread = await fabricThreadByCode(db, 'question', code);
    if (!thread) return notFound();
    if (thread.status !== 'open') return fail(409, 'This conversation is closed');
    if (
      thread.messages.length >= FABRIC_MAX_THREAD_MESSAGES ||
      (await fabricIsFull(db, now, false))
    )
      return tooMany();
    await addFabricMessage(db, thread.id, 'sender', words.words, now);
    return reply({ status: 'waiting', url: `${origin}${FABRIC_PREFIX}/inbox/${code}` }, 202);
  }
  if (await readLimitReached(request, env, limits, now)) return tooMany();
  const thread = await fabricThreadByCode(db, 'question', code);
  if (!thread) return notFound();
  const view = conversationView(thread);
  return view.status === 'waiting' ? reply(view, 202, { 'Retry-After': '3600' }) : reply(view);
}

const notFound = () => fail(404, 'Not found');

function notAllowed(allow: string): Response {
  const res = methodNotAllowed(allow);
  for (const [name, value] of Object.entries(CORS)) res.headers.set(name, value);
  return res;
}

interface Context {
  readonly request: Request;
  readonly env: Env;
  readonly origin: string;
  readonly db: D1Database;
  readonly limits: FabricLimits;
  readonly now: number;
}

async function dispatch(ctx: Context, pathname: string): Promise<Response> {
  const { request, env, origin } = ctx;
  const [section = '', ...rest] = pathname
    .slice(FABRIC_PREFIX.length)
    .replace(/^\/|\/$/g, '')
    .split('/');
  if (section === 'pull-requests') return handleSuggestions(ctx, rest);
  if (section === 'inbox') return handleInbox(ctx, rest);
  if (section !== '' || rest.length > 0) return notFound();
  if (request.method === 'POST') return notAllowed('GET, HEAD, OPTIONS');
  const { commit } = await resolveBuildMetadata(request, env);
  const about = describe(origin, commit);
  return /\bapplication\/json\b/i.test(request.headers.get('Accept') ?? '')
    ? reply(about)
    : respond(`${about.help}\n`, 200, 'text/plain');
}

export async function handleFabric(
  request: Request,
  env: Env,
  opts: FabricOptions = {},
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...CORS,
        'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
    });
  }
  if (!['GET', 'HEAD', 'POST'].includes(request.method)) {
    return notAllowed('GET, HEAD, POST, OPTIONS');
  }
  const { origin, pathname } = new URL(request.url);
  const ctx: Context = {
    request,
    env,
    origin,
    db: worldDb(env),
    limits: opts.limits ?? defaultLimits,
    now: (opts.now ?? Date.now)(),
  };
  const res = await dispatch(ctx, pathname);
  return request.method === 'HEAD' ? new Response(null, res) : res;
}
