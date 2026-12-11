// Remote MCP write tools need a token and have a per-IP limit (threat model 40, rules A5.1 and S2).
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { authorizeWriteBearer, handleMcp, MCP_WRITE_TOOL_NAMES } from './handler.ts';

function makeEnv(extra: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('ok') } as unknown as Fetcher,
    ISOLATION_MODE: 'enforce',
    ENV: 'prod',
    ...extra,
  } as Env;
}

function call(name: string, headers: Record<string, string> = {}, ip = '203.0.113.7'): Request {
  return new Request('https://arcward.app/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Arcward-Agent-Id': 'agent:test:scout-1',
      'CF-Connecting-IP': ip,
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name,
        arguments: {
          ringKey: 'amber-hollow',
          pos: { ts0: 0, s: 900, u: 0 },
          cairnKind: 'trail',
          phrase: 'x',
        },
      },
    }),
  });
}

async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json()) as { error?: { message?: string } };
  return body.error?.message ?? '';
}

describe('remote MCP write lock', () => {
  it('lists exactly the three shared-world write tools', () => {
    expect([...MCP_WRITE_TOOL_NAMES].sort()).toEqual([
      'place_cairn',
      'place_echo_stone',
      'submit_shared_edit',
    ]);
  });

  it('refuses every write tool outside dev when no write token is configured', async () => {
    for (const name of MCP_WRITE_TOOL_NAMES) {
      const res = await handleMcp(call(name), makeEnv());
      expect(res.status).toBe(401);
      expect(await errorMessage(res)).toContain('write token');
    }
  });

  it('refuses a wrong token and accepts a configured one', async () => {
    const env = makeEnv({ MCP_WRITE_TOKENS: 'w-tok-1, w-tok-2' });
    const bad = await handleMcp(call('place_cairn', { Authorization: 'Bearer nope' }), env);
    expect(bad.status).toBe(401);
    expect(
      authorizeWriteBearer(call('place_cairn', { Authorization: 'Bearer w-tok-2' }), env),
    ).toBe(true);
    const good = await handleMcp(call('place_cairn', { Authorization: 'Bearer w-tok-2' }), env, {
      writeIpLimiter: new RateLimiter(10, 10),
    });
    expect(await errorMessage(good)).not.toContain('write token');
  });

  it('accepts MCP_API_TOKENS for writes when those gate everything', () => {
    const env = makeEnv({ MCP_API_TOKENS: 'api-tok' });
    expect(
      authorizeWriteBearer(call('place_cairn', { Authorization: 'Bearer api-tok' }), env),
    ).toBe(true);
  });

  it('keeps local dev open without tokens', () => {
    expect(authorizeWriteBearer(call('place_cairn'), makeEnv({ ENV: 'dev' }))).toBe(true);
  });

  it('caps writes per IP even when the caller rotates agent ids', async () => {
    const env = makeEnv({ MCP_WRITE_TOKENS: 'w-tok' });
    const writeIpLimiter = new RateLimiter(2, 0);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await handleMcp(
        call('place_cairn', {
          Authorization: 'Bearer w-tok',
          'X-Arcward-Agent-Id': `agent:test:rotating-${i}`,
        }),
        env,
        { writeIpLimiter, now: () => 1_000 },
      );
      statuses.push(res.status);
    }
    expect(statuses.slice(2)).toEqual([429, 429]);
    expect(statuses.slice(0, 2)).not.toContain(429);
  });

  it('leaves read tools open without a token', async () => {
    const res = await handleMcp(
      new Request('https://arcward.app/mcp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Arcward-Agent-Id': 'agent:test:r' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'list_world_generators', arguments: {} },
        }),
      }),
      makeEnv(),
      { readLimiter: new RateLimiter(10, 10) },
    );
    expect(res.status).toBe(200);
  });
});
