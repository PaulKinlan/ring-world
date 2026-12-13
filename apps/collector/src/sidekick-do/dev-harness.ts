// Ephemeral Miniflare / Wrangler test entrypoint exercising SidekickDO with real DO storage + alarms
// without altering root apps/collector/wrangler.jsonc (test-only harness for #4878).
import type { Env } from '../env.ts';
import { issueAgentToken } from '../identity/agent.ts';
import { handleSidekickDoRequest, isSidekickDoPath } from './route.ts';
import { SidekickDO } from './sidekick-do.ts';

export { SidekickDO };

type HarnessEnv = Env & { readonly SIDEKICK_DO?: DurableObjectNamespace };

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
