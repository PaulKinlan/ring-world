import type { Env } from '../env.ts';
import { json } from '../lib/body.ts';

/** `GET /_/health`: cheap liveness; `?db=1` also checks that D1 answers. */
export async function handleHealth(request: Request, env: Env): Promise<Response> {
  const body: Record<string, unknown> = { ok: true, env: env.ENV, isolation: env.ISOLATION_MODE };
  if (new URL(request.url).searchParams.get('db') === '1') {
    try {
      await env.OBS_DB.prepare('SELECT 1').first();
      body.db = 'ok';
    } catch (e) {
      body.ok = false;
      body.db = String(e);
    }
  }
  return json(body, body.ok ? 200 : 503);
}
