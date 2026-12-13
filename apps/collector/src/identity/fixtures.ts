// Test clients exercise the real cookie / credential exchange, never inject identities.
import type { Env } from '../env.ts';
import type { TestWorker } from '../test/worker.ts';
import { issueAgentToken } from './agent.ts';

export function cookieFrom(res: Response): string {
  const pair = res.headers.get('Set-Cookie')?.split(';')[0];
  if (!pair?.startsWith('arcward_id=')) throw new Error('expected signed player cookie');
  return pair;
}

// Vitest reuses the isolate: independent fixtures must not share a single issuance IP bucket.
let nextHost = 1;
export async function testSession(env: Env | Pick<TestWorker, 'fetch'>) {
  const path = '/_/mcp/token';
  const init = {
    method: 'POST',
    headers: {
      'CF-Connecting-IP': `192.0.2.${nextHost++}`,
      'Content-Type': 'application/json',
      ...('MCP_WRITE_TOKENS' in env && env.MCP_WRITE_TOKENS
        ? { Authorization: `Bearer ${env.MCP_WRITE_TOKENS.split(',')[0]}` }
        : {}),
    },
  };
  const res =
    'fetch' in env
      ? await env.fetch(path, init)
      : await issueAgentToken(new Request(`https://arcward.app${path}`, init), env);
  if (!res.ok) throw new Error(`token exchange failed: ${res.status}`);
  const { agentId, token } = (await res.json()) as { agentId: string; token: string };
  const cookie = cookieFrom(res);
  return {
    agentId,
    playerId: cookie.slice('arcward_id='.length).split('.')[0] ?? '',
    human: { Cookie: cookie },
    agent: { Authorization: `Bearer ${token}` },
  };
}
