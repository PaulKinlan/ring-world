// Ephemeral Miniflare / Wrangler test entrypoint exercising SidekickDO with real DO storage + alarms
// without altering root apps/collector/wrangler.jsonc (test-only harness for #4878).
import type { Env } from '../env.ts';
import { issueAgentToken } from '../identity/agent.ts';
import { handleSidekickDoRequest, isSidekickDoPath } from './route.ts';
import { SidekickDO as BaseSidekickDO } from './sidekick-do.ts';
import type { SidekickDoStateLike } from './types.ts';

type HarnessEnv = Env & {
  readonly SIDEKICK_DO?: DurableObjectNamespace;
  readonly SIDEKICK_TEST_ALARM_INTERVAL_MS?: string;
};

/** Test-only subclass allowing worker tests to shorten alarm cadence without altering prod defaults. */
export class SidekickDO extends BaseSidekickDO {
  constructor(state: SidekickDoStateLike, env: HarnessEnv) {
    const raw = Number(env.SIDEKICK_TEST_ALARM_INTERVAL_MS);
    super(state, Number.isFinite(raw) && raw > 0 ? { env, alarmIntervalMs: raw } : env);
  }
}

const workerHandler = {
  async fetch(request: Request, env: HarnessEnv): Promise<Response> {
    const url = new URL(request.url);
    if (isSidekickDoPath(url.pathname)) {
      return handleSidekickDoRequest(request, env, { namespace: env.SIDEKICK_DO });
    }
    if (url.pathname === '/_/mcp/token') {
      return issueAgentToken(request, env);
    }
    return new Response('not found', { status: 404 });
  },
};

export default workerHandler;
