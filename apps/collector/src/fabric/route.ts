// The Fabric protocol (https://fabric.stevekrouse.com/protocol, docs/ops/fabric.md): how another
// site or an agent reads Arcward's source, copies it, suggests a change and asks a question.
//
// Source comes from the snapshot made at deploy time (source.ts), never from GitHub.
// Replies are JSON or plain text, never HTML, so text from strangers is not rendered as markup.
// Nothing sent here runs. Paul reads and answers it in /admin/fabric.
import { signReportNetwork } from '../day-atlas/identity.ts';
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
import { copyScript, forkText } from './fork.ts';
import { FABRIC_LINK, FABRIC_PREFIX, LLMS_TXT } from './path.ts';
import {
  checkFabricChanges,
  type FabricChange,
  fabricBundle,
  fabricFile,
  fabricManifest,
} from './source.ts';
import {
  addFabricReply,
  createFabricThread,
  FABRIC_PER_NETWORK_HOUR,
  FABRIC_RETENTION_DAYS,
  FABRIC_UNANSWERED_DAYS,
  type FabricKind,
  type FabricThreadWithMessages,
  fabricThreadByCode,
  fabricThreadById,
  publicSuggestions,
  reserveFabricAttempt,
} from './store.ts';

const FABRIC_PROTOCOL_URL = 'https://fabric.stevekrouse.com/protocol';
export const FABRIC_MAX_BODY_BYTES = 8 * 1024;
const MAX_CHANGES_BYTES = 64 * 1024;
const PER_IP_HOUR = FABRIC_PER_NETWORK_HOUR;
const CODE_RE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'ETag, Location, Retry-After',
};

interface FabricLimits {
  readonly ip: HourlyQuotaLimiter;
  readonly thread: HourlyQuotaLimiter;
  readonly reads: RateLimiter;
  readonly forks: RateLimiter;
}

export function makeFabricLimits(): FabricLimits {
  return {
    ip: new HourlyQuotaLimiter(PER_IP_HOUR, PER_IP_HOUR),
    thread: new HourlyQuotaLimiter(PER_IP_HOUR, PER_IP_HOUR),
    reads: new RateLimiter(60, 1),
    // One copy fetches instructions, script, manifest and 64 bundles.
    forks: new RateLimiter(80, 1),
  };
}

const defaultLimits = makeFabricLimits();

interface FabricOptions {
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

const wantsJson = (request: Request) =>
  /\bapplication\/json\b/i.test(request.headers.get('Accept') ?? '');
const titleOf = (body: string) => visibleText(body.trim().split('\n')[0] ?? '').slice(0, 120);
const iso = (ms: number) => new Date(ms).toISOString();

const sourceHelp = (base: string) => [
  'Read the code',
  `  GET ${base}/source/live lists every file with its SHA-256.`,
  `  GET ${base}/source/live/README.md returns one file as text. Start there, then AGENTS.md.`,
  '',
  'Run a copy',
  `  GET ${base}/fork`,
  '',
];

function describe(origin: string, version: string | null, hasSource: boolean) {
  const base = `${origin}${FABRIC_PREFIX}`;
  return {
    app: `${origin}/`,
    version,
    protocol: FABRIC_PROTOCOL_URL,
    source: hasSource ? `${FABRIC_PREFIX}/source/${version}` : null,
    data: null,
    pullRequests: `${FABRIC_PREFIX}/pull-requests`,
    inbox: `${FABRIC_PREFIX}/inbox`,
    fork: hasSource ? `${FABRIC_PREFIX}/fork` : null,
    help: [
      'Arcward is a browser game: explore ring-shaped worlds, alone or with others.',
      `Protocol: ${FABRIC_PROTOCOL_URL}`,
      '',
      ...(hasSource ? sourceHelp(base) : []),
      'Suggest a change (no account needed)',
      `  POST plain words or JSON to ${base}/pull-requests`,
      ...(hasSource
        ? [
            '  {"note": "what and why", "base": "live", "changes": [{"path": "README.md", "old": "text that is in the file exactly once", "new": "what replaces it"}]}',
            '  Leave out "old" to write the whole file. Set "new" to null to delete it.',
          ]
        : ['  JSON is {"note": "what and why"}.']),
      '  Nothing you send runs. The owner reads it first, and it is not listed publicly until then.',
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
      `Unanswered threads close after ${FABRIC_UNANSWERED_DAYS} days of inactivity.`,
      'We rate-limit separately using a daily keyed hash of your network, not your address.',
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
  const identity = code ? `fabric:thread:${code}` : `fabric:new:${ipKey}`;
  const outcome = await checkDualRateLimit({
    identityMemory: hourlyQuota(limits.thread, identity, 'human', now),
    ipMemory: hourlyQuota(limits.ip, ipKey, 'human', now),
    identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: identity },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `fabric:${ipKey}` },
  });
  if (!outcome.allowed) return true;
  const day = Math.floor(now / 86_400_000);
  const networkHash = (date: number) =>
    signReportNetwork(env, JSON.stringify(['fabric', date, ipKey]));
  const hash = await networkHash(day);
  const previous = now % 86_400_000 < 3_600_000 ? await networkHash(day - 1) : hash;
  if (!hash || !previous) return true;
  return !(await reserveFabricAttempt(worldDb(env), now, hash, previous));
}

async function readLimitReached(
  request: Request,
  env: Env,
  limits: FabricLimits,
  now: number,
  kind: 'read' | 'fork' = 'read',
) {
  const ipKey = clientIpRateKey(request);
  const outcome = await checkDualRateLimit({
    ipMemory: tokenBucketQuota(kind === 'fork' ? limits.forks : limits.reads, ipKey, now),
    ipBinding: { binding: env.RL_MCP_READ_IP, key: `fabric-${kind}:${ipKey}` },
  });
  return !outcome.allowed;
}

const tooManyReads = () =>
  fail(429, 'Too many requests. Try again later.', { 'Retry-After': '60' });
const tooMany = () => fail(429, 'Too many requests. Try again later.', { 'Retry-After': '3600' });

async function readWords(
  request: Request,
  kind: FabricKind,
): Promise<
  { ok: true; words: string; changes: unknown[]; base: unknown } | { ok: false; response: Response }
> {
  const bad = (status: number, error: string) => ({
    ok: false as const,
    response: fail(status, error),
  });
  const isJson = /^application\/json\b/i.test(request.headers.get('Content-Type') ?? '');
  const limit = kind === 'suggestion' && isJson ? MAX_CHANGES_BYTES : FABRIC_MAX_BODY_BYTES;
  let changes: unknown[] = [];
  let base: unknown;
  let raw: string;
  try {
    raw = await readLimited(request, limit);
  } catch (e) {
    if (e instanceof TooLarge) return bad(413, `Send at most ${limit} bytes`);
    throw e;
  }
  let words = raw;
  if (isJson) {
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
    if (kind === 'suggestion' && record.changes !== undefined) {
      if (!Array.isArray(record.changes)) return bad(400, '"changes" must be a list');
      changes = record.changes;
      base = record.base;
    }
    const field = kind === 'suggestion' ? record.note : (record.message ?? record.note);
    if (typeof field !== 'string') {
      return bad(400, `Send {"${kind === 'suggestion' ? 'note' : 'message'}": "your words"}`);
    }
    words = field;
  }
  words = words.replace(/\r\n?/g, '\n').trim();
  if (new TextEncoder().encode(words).byteLength > FABRIC_MAX_BODY_BYTES) {
    return bad(413, `Keep the words under ${FABRIC_MAX_BODY_BYTES} bytes`);
  }
  return words ? { ok: true, words, changes, base } : bad(400, 'The message is empty');
}

export const visibleChange = (change: FabricChange): FabricChange => ({
  path: change.path,
  ...(change.old === undefined ? {} : { old: visibleText(change.old) }),
  new: change.new === null ? null : visibleText(change.new),
});

/** Checks proposed edits against the deployed source, or returns the reply that refuses them. */
async function checkChanges(ctx: Context, base: unknown, raw: readonly unknown[]) {
  const { request, env } = ctx;
  const manifest = await fabricManifest(request, env);
  if (!manifest)
    return fail(422, 'This build has no source to change. Describe the change in "note".');
  if (base !== undefined && base !== 'live' && base !== manifest.version) {
    return fail(409, `The live version is ${manifest.version}. Check your changes against it.`);
  }
  const checked = await checkFabricChanges(
    raw,
    (path) => Object.hasOwn(manifest.files, path),
    (path) => fabricFile(request, env, manifest, path),
  );
  return checked.ok ? checked.changes : fail(checked.status, checked.error);
}

function suggestionView(origin: string, thread: FabricThreadWithMessages) {
  const [first, ...rest] = thread.messages;
  const answers = rest.filter((m) => m.role === 'owner').map((m) => visibleText(m.body));
  return {
    id: thread.id,
    title: titleOf(first?.body ?? ''),
    note: visibleText(first?.body ?? ''),
    // The protocol has no "declined": its word for a suggestion that was not taken is "closed".
    status: thread.status === 'declined' ? 'closed' : thread.status,
    answer: answers.at(-1) ?? null,
    url: `${origin}${FABRIC_PREFIX}/pull-requests/${thread.id}`,
    base: thread.version,
    createdAt: iso(thread.createdAt),
    changes: thread.changes.map(visibleChange),
    answers,
  };
}

/** The conversation as plain text, or as JSON when asked. The ETag changes with each message. */
function conversation(request: Request, thread: FabricThreadWithMessages): Response {
  const closed = thread.status !== 'open';
  const waiting = !closed && thread.messages.at(-1)?.role !== 'owner';
  const etag = `"${thread.messages.length}${closed ? '-closed' : ''}${wantsJson(request) ? '-json' : ''}"`;
  const headers = { ETag: etag, ...(waiting ? { 'Retry-After': '3600' } : {}) };
  if (request.headers.get('If-None-Match')?.replace(/^W\//, '') === etag) {
    return new Response(null, { status: 304, headers: { ...CORS, ...headers, Vary: 'Accept' } });
  }
  const messages = thread.messages.map((m) => ({
    from: m.role === 'owner' ? 'Arcward' : 'you',
    text: visibleText(m.body),
    at: iso(m.createdAt),
  }));
  const status = waiting ? 202 : 200;
  return wantsJson(request)
    ? reply(
        { status: closed ? 'closed' : waiting ? 'waiting' : 'answered', messages },
        status,
        headers,
      )
    : respond(
        `${messages.map((m) => `${m.from}, ${m.at}\n${m.text}`).join('\n\n')}\n${closed ? 'Conversation closed.\n' : ''}`,
        status,
        'text/plain',
        headers,
      );
}

function received(request: Request, url: string): Response {
  const headers = { Location: url };
  return wantsJson(request)
    ? reply({ status: 'waiting', url }, 202, headers)
    : respond(
        `Received. A person will answer, which can take days.\nRead the answer at ${url}\nKeep that address. Only you have it.\n`,
        202,
        'text/plain',
        headers,
      );
}

async function handleSuggestions(ctx: Context, rest: string[]): Promise<Response> {
  const { request, env, origin, db, limits, now } = ctx;
  if (rest.length === 0 && request.method === 'POST') {
    if (await limited(request, env, limits, null, now)) return tooMany();
    const words = await readWords(request, 'suggestion');
    if (!words.ok) return words.response;
    const changes = words.changes.length ? await checkChanges(ctx, words.base, words.changes) : [];
    if (changes instanceof Response) return changes;
    const { commit: version } = await resolveBuildMetadata(request, env);
    const made = await createFabricThread(db, {
      kind: 'suggestion',
      body: words.words,
      version,
      changes,
      now,
    });
    if (!made) return tooMany();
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
    const made = await createFabricThread(db, {
      kind: 'question',
      body: words.words,
      version: null,
      now,
    });
    if (!made) return tooMany();
    const url = `${origin}${FABRIC_PREFIX}/inbox/${made.code}`;
    return received(request, url);
  }
  if (rest.length > 1 || !CODE_RE.test(code)) return notFound();
  if (request.method === 'POST') {
    if (await limited(request, env, limits, code, now)) return tooMany();
    const words = await readWords(request, 'question');
    if (!words.ok) return words.response;
    const thread = await fabricThreadByCode(db, 'question', code);
    if (!thread) return notFound();
    if (thread.status !== 'open') return fail(409, 'This conversation is closed');
    if (!(await addFabricReply(db, thread.id, words.words, now))) return tooMany();
    return received(request, `${origin}${FABRIC_PREFIX}/inbox/${code}`);
  }
  if (await readLimitReached(request, env, limits, now)) return tooMany();
  const thread = await fabricThreadByCode(db, 'question', code);
  if (!thread) return notFound();
  return conversation(request, thread);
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

async function handleSource(ctx: Context, rest: string[]): Promise<Response> {
  const { request, env } = ctx;
  if (request.method === 'POST') return notAllowed('GET, HEAD, OPTIONS');
  if (await readLimitReached(request, env, ctx.limits, ctx.now)) return tooManyReads();
  const manifest = await fabricManifest(request, env);
  const [version, ...segments] = rest;
  if (!manifest || (version !== 'live' && version !== manifest.version)) return notFound();
  const headers = { 'Cache-Control': 'public, max-age=300', 'X-Fabric-Version': manifest.version };
  if (segments.length === 0) return reply(manifest.files, 200, headers);
  const text = await fabricFile(request, env, manifest, segments.map(decodeSegment).join('/'));
  return text === null ? notFound() : respond(text, 200, 'text/plain', headers);
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

async function handleFork(ctx: Context, rest: string[]): Promise<Response> {
  const { request, env, origin } = ctx;
  if (request.method === 'POST') return notAllowed('GET, HEAD, OPTIONS');
  if (await readLimitReached(request, env, ctx.limits, ctx.now, 'fork')) return tooManyReads();
  const manifest = await fabricManifest(request, env);
  if (!manifest) return notFound();
  const [name, index] = rest;
  if (name === undefined) return respond(forkText(origin), 200, 'text/plain');
  if (rest.length === 1 && name === 'copy.mjs') {
    return respond(copyScript(origin), 200, 'text/plain');
  }
  if (rest.length === 1 && name === 'manifest.json') return reply(manifest);
  if (rest.length !== 2 || name !== 'bundle' || !/^\d{1,3}$/.test(index ?? '')) return notFound();
  const packed = await fabricBundle(request, env, Number(index));
  if (!packed) return notFound();
  return new Response(packed, {
    headers: {
      ...CORS,
      'Content-Type': 'application/gzip',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

async function dispatch(ctx: Context, pathname: string): Promise<Response> {
  const { request, env, origin } = ctx;
  const [section = '', ...rest] = (pathname === LLMS_TXT ? FABRIC_PREFIX : pathname)
    .slice(FABRIC_PREFIX.length)
    .replace(/^\/|\/$/g, '')
    .split('/');
  if (section === 'pull-requests') return handleSuggestions(ctx, rest);
  if (section === 'inbox') return handleInbox(ctx, rest);
  if (section === 'source') return handleSource(ctx, rest);
  if (section === 'fork') return handleFork(ctx, rest);
  if (section !== '' || rest.length > 0) return notFound();
  if (request.method === 'POST') return notAllowed('GET, HEAD, OPTIONS');
  const manifest = await fabricManifest(request, env);
  const { commit } = await resolveBuildMetadata(request, env);
  const about = describe(origin, manifest?.version ?? commit, manifest !== null);
  // Linked from here too, for a tool that was given this address instead of a page.
  const link = { Link: FABRIC_LINK };
  return wantsJson(request)
    ? reply(about, 200, link)
    : respond(`${about.help}\n`, 200, 'text/plain', link);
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
        'Access-Control-Allow-Headers': 'Content-Type, If-None-Match',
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
