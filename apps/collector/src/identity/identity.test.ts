import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { handleMcp } from '../mcp/handler.ts';
import { route } from '../router.ts';
import { handleWorld } from '../routes/world.ts';
import { issueAgentToken, verifyAgentToken } from './agent.ts';

const env = {
  ENV: 'prod',
  IDENTITY_SECRET: 'test-only-server-key-4859',
  MCP_WRITE_TOKENS: 'bootstrap',
} as Env;
function exchange(cookie = '', key = 'bootstrap') {
  return issueAgentToken(
    new Request('https://arcward.app/_/mcp/token', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
    }),
    env,
  );
}
function bearer(token: string) {
  return new Request('https://arcward.app/mcp', { headers: { Authorization: `Bearer ${token}` } });
}

describe('owner delegation', () => {
  it('sets a private cookie on first shared visit but never replaces one on cross-site navigation', async () => {
    const config = {
      ...env,
      ASSETS: {
        fetch: async () =>
          new Response('<html><head></head></html>', { headers: { 'Content-Type': 'text/html' } }),
      } as unknown as Fetcher,
    };
    const page = (headers: Record<string, string>) =>
      route(new Request('https://arcward.app/w/amber-hollow', { headers }), config);
    const first = await page({});
    const cookie = first.headers.get('Set-Cookie')?.split(';')[0] ?? '';
    expect(cookie).toMatch(/^arcward_id=p_/);
    expect(first.headers.get('Cache-Control')).toContain('no-store');
    expect((await page({ Cookie: cookie })).headers.has('Set-Cookie')).toBe(false);
    expect((await page({ 'Sec-Fetch-Site': 'cross-site' })).headers.has('Set-Cookie')).toBe(false);
  });
  it('requires bootstrap authorization, binds renewal to the cookie and refuses tampering, revocation and expiry', async () => {
    expect((await exchange('', 'bad')).status).toBe(401);
    const response = await exchange();
    expect(response.headers.get('cache-control')).toContain('no-store');
    const set = response.headers.get('set-cookie') ?? '';
    for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict']) expect(set).toContain(flag);
    const cookie = set.split(';')[0] ?? '';
    const { agentId, token } = (await response.json()) as { agentId: string; token: string };
    expect(agentId).toBe(`agent:${cookie.slice('arcward_id='.length).split('.')[0]}:1`);
    expect(await (await exchange(cookie)).json()).toMatchObject({ agentId });
    expect(await (await exchange()).json()).not.toMatchObject({ agentId });
    expect((await exchange(`${cookie}0`)).status).toBe(401);
    expect(await verifyAgentToken(bearer(token), env)).toBe(agentId);
    expect(await verifyAgentToken(bearer(`${token}0`), env)).toBeNull();
    const changedSignature = token.slice(0, -1) + (token.endsWith('0') ? '1' : '0');
    expect(await verifyAgentToken(bearer(changedSignature), env)).toBeNull();
    expect(
      await verifyAgentToken(
        new Request('https://other.example/mcp', { headers: bearer(token).headers }),
        env,
      ),
    ).toBeNull();
    expect(
      await verifyAgentToken(bearer(token), { ...env, MCP_REVOKED_AGENTS: agentId }),
    ).toBeNull();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 901000);
    try {
      expect(await verifyAgentToken(bearer(token), env)).toBeNull();
    } finally {
      clock.mockRestore();
    }
  });
  it('rejects bad cookies and missing production keys before dispatch', async () => {
    const post = () =>
      new Request('https://arcward.app/_/w/amber-hollow/ops', {
        method: 'POST',
        headers: { Cookie: 'arcward_id=fake', 'Content-Type': 'application/json' },
        body: '{}',
      });
    expect((await handleWorld(post(), env)).status).toBe(401);
    expect((await handleWorld(post(), { ...env, IDENTITY_SECRET: '' })).status).toBe(503);
  });
  it('never accepts bootstrap, API keys or uncredentialed dev callers as agents', async () => {
    for (const auth of ['bootstrap', 'api', '']) {
      const req = new Request('https://arcward.app/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Arcward-Agent-Id': 'agent:label:spoof',
          Authorization: `Bearer ${auth}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          method: 'tools/call',
          id: 1,
          params: { name: 'place_cairn' },
        }),
      });
      expect((await handleMcp(req, { ...env, ENV: 'dev', MCP_API_TOKENS: 'api' })).status).toBe(
        401,
      );
    }
  });
});
