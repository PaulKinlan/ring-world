import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { verifyAgentToken } from './agent.ts';

export interface WorldActor {
  readonly authorId: string;
  readonly authorKind: 'human' | 'agent';
}

/** Replace, never merge from untrusted fields after this point. Leave malformed inputs for the validators. */
export function attributed(raw: unknown, actor: WorldActor): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  return { ...raw, ...actor };
}

export async function withWorldActor(
  request: Request,
  env: Env,
  dispatch: (actor: WorldActor) => Promise<Response>,
): Promise<Response> {
  const error = (status: number, code: string) =>
    Response.json(
      { ok: false, code, error: code },
      { status, headers: { 'Cache-Control': 'no-store' } },
    );
  if (env.ENV !== 'dev' && new URL(request.url).protocol !== 'https:')
    return error(403, 'https_required');
  if (request.headers.has('Authorization')) {
    const authorId = await verifyAgentToken(request, env);
    if (!authorId) return error(401, 'invalid_agent');
    return dispatch({ authorId, authorKind: 'agent' });
  }
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin) return error(403, 'forbidden_origin');
  const owner = await resolveServerIdentity(request, env);
  if (!owner.ok) return error(owner.status, owner.code);
  const res = await dispatch({ authorId: owner.playerId, authorKind: 'human' });
  if (owner.setCookie) res.headers.append('Set-Cookie', owner.setCookie);
  return res;
}

/** An anonymous read should neither mint a cookie nor accept a query string as the viewer. */
export async function viewer(request: Request, env: Env): Promise<string | null> {
  if (request.headers.has('Authorization')) return verifyAgentToken(request, env);
  if (!request.headers.has('Cookie')) return null;
  const owner = await resolveServerIdentity(request, env);
  return owner.ok && !owner.setCookie ? owner.playerId : null;
}
