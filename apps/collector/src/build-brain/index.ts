import type { BuildStep } from '@arcward/core';
import type { Env } from '../env.ts';
import { viewer, withWorldActor } from '../identity/world.ts';
import { json, methodNotAllowed, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { reserve } from './budget.ts';
import { parsePlan } from './input.ts';
import { completion, consume } from './provider.ts';

const warmCompletion = completion(null);
const path = '/_/sidekick/build';
const identities = new RateLimiter(10, 1);
const ips = new RateLimiter(30, 2);
const encoder = new TextEncoder();

function soloPage(request: Request, origin: string) {
  const ref = request.headers.get('Referer');
  if (!ref || !URL.canParse(ref)) return false;
  const page = new URL(ref);
  return page.origin === origin && page.pathname.startsWith('/r/');
}

async function buildLimit(request: Request, env: Env, owner: string) {
  const now = Date.now();
  const ip = clientIpRateKey(request);
  return checkDualRateLimit({
    identityMemory: tokenBucketQuota(identities, owner, now),
    ipMemory: tokenBucketQuota(ips, ip, now),
    identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: `build:${owner}` },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `build:${ip}` },
  });
}

export async function handleBuildBrain(
  request: Request,
  env: Env & { BUILD_BRAIN_API_KEY?: string },
): Promise<Response> {
  const url = new URL(request.url);
  const warm = url.pathname === `${path}/warm`;
  const bootstrap = url.pathname === `${path}/viewer`;
  if (
    (!bootstrap && !warm && url.pathname !== path) ||
    !url.searchParams.get('flags')?.split(',').includes('sidekick-build')
  )
    return json({ error: 'not_found' }, 404);
  if (request.method !== 'POST') return methodNotAllowed('POST');
  if (
    (env.ENV !== 'dev' && url.protocol !== 'https:') ||
    request.headers.get('Origin') !== url.origin ||
    request.headers.has('Authorization')
  )
    return json({ error: 'forbidden' }, 403);
  if (
    request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
  )
    return json({ error: 'json_required' }, 415);
  // Only bootstrap may mint an identity. Warm and plan require the cookie on the request.
  if (bootstrap) {
    return withWorldActor(request, env, async ({ authorId }) => {
      const limit = await buildLimit(request, env, authorId);
      return limit.allowed ? json({ ownerId: authorId }) : json({ error: 'rate_limit' }, 429);
    });
  }
  const owner = await viewer(request, env);
  if (!owner) return json({ error: 'owner_required' }, 401);
  if (!env.BUILD_BRAIN_API_KEY) return json({ error: 'unavailable' }, 503);
  const limit = await buildLimit(request, env, owner);
  if (!limit.allowed) return json({ error: 'rate_limit' }, 429);
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(await readLimited(request, warm ? 512 : 540 * 1024));
  } catch (error) {
    return json({ error: 'invalid_body' }, error instanceof TooLarge ? 413 : 400);
  }
  if (!raw || raw.ownerId !== owner || raw.sidekick !== `${owner}:1`)
    return json({ error: 'wrong_owner' }, 403);
  const plan = warm ? null : parsePlan(raw, soloPage(request, url.origin));
  if (warm ? Object.keys(raw).length !== 2 : !plan) return json({ error: 'invalid_input' }, 400);
  const { maximum, body } = plan ? completion(plan) : warmCompletion;
  const settle = await reserve(env, request, owner, maximum, warmCompletion.maximum).catch(
    () => undefined,
  );
  if (settle === undefined) return json({ error: 'unavailable' }, 503);
  if (!settle)
    return json(
      { error: 'daily_cap', message: 'Sidekick building is resting until tomorrow.' },
      429,
    );

  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 90_000);
  const failure = { kind: 'error', error: 'provider_error' };
  try {
    const upstream = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      redirect: 'error',
      signal: abort.signal,
      headers: {
        Authorization: `Bearer ${env.BUILD_BRAIN_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body,
    });
    if (!upstream.ok || !upstream.body) {
      abort.abort();
      clearTimeout(timer);
      return json(failure, 502);
    }
    const stream = upstream.body;
    const finish = async (emit: (step: BuildStep) => void) => {
      try {
        const { usage, skipped } = await consume(stream, plan, emit);
        abort.signal.throwIfAborted();
        return await settle(usage, skipped);
      } finally {
        clearTimeout(timer);
      }
    };
    if (warm) return json(await finish(() => {}));
    let cancelled = false;
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          const send = (value: unknown) =>
            controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`));
          // Don't return the pending provider promise from start: cancellation
          // must be able to abort the fetch before the final usage frame.
          void finish(send)
            .catch(() => failure)
            .then((result) => {
              if (cancelled) return;
              send(result);
              controller.close();
            });
        },
        cancel() {
          cancelled = true;
          abort.abort();
        },
      }),
      {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      },
    );
  } catch {
    clearTimeout(timer);
    return json(failure, 502);
  }
}
