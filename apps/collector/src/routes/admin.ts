// `/admin` and `/admin/api/*` (task admin-dashboard). Cloudflare Access stands in front
// of arcward.app/admin; this checks its token again so the same paths on hostnames
// Access does not cover answer 404. Local dev (ENV=dev) is open.
import type { Env } from '../env.ts';
import {
  ACCESS_JWT_HEADER,
  AccessDenied,
  type AccessIdentity,
  verifyAccessJwt,
} from '../lib/access.ts';
import { json, methodNotAllowed } from '../lib/body.ts';
import { handleAdminActivity } from './admin-activity.ts';
import { API_PREFIX, handleAdminApi } from './admin-api.ts';
import { adminPage } from './admin-page.ts';
import { handleAdminWorldSummary } from './shared-directory.ts';
import { handleAdminSharedEditsRollback } from './shared-edits.ts';
import { handleAdminWorldRollback } from './world.ts';

export const ADMIN_PREFIX = '/admin';

export function isAdminPath(pathname: string): boolean {
  return (
    typeof pathname === 'string' &&
    (pathname === ADMIN_PREFIX || pathname.startsWith(`${ADMIN_PREFIX}/`))
  );
}

/** Who is asking, or undefined when the admin must look absent. */
export async function adminIdentity(
  request: Request,
  env: Env,
  verify: typeof verifyAccessJwt = verifyAccessJwt,
): Promise<AccessIdentity | undefined> {
  if (!request || !env) return undefined;
  if (env.ENV === 'dev') return { email: 'local dev', serviceToken: '', sub: 'dev' };
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return undefined;
  const token = request.headers.get(ACCESS_JWT_HEADER);
  if (!token) return undefined;
  try {
    return await verify(token, { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD });
  } catch (e) {
    if (e instanceof AccessDenied) {
      console.warn(JSON.stringify({ arcward: 'admin-denied', reason: e.message }));
      return undefined;
    }
    throw e;
  }
}

export async function handleAdmin(request: Request, env: Env): Promise<Response> {
  const who = await adminIdentity(request, env);
  if (!who) return json({ error: 'not found' }, 404);
  const { pathname } = new URL(request.url);
  let res: Response;
  if (pathname === `${API_PREFIX}/world/rollback`) {
    try {
      res = await handleAdminWorldRollback(request, env);
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === `${API_PREFIX}/world/rollback-edits`) {
    try {
      res = await handleAdminSharedEditsRollback(request, env);
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === `${API_PREFIX}/world/summary`) {
    try {
      res = await handleAdminWorldSummary(request, env);
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === `${API_PREFIX}/activity`) {
    try {
      res = await handleAdminActivity(request, env);
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`)) {
    try {
      res = await handleAdminApi(request, env);
    } catch (e) {
      // Agents get the database's message: the caller is already trusted.
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === ADMIN_PREFIX || pathname === `${ADMIN_PREFIX}/`) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      res = methodNotAllowed();
    } else if (request.method === 'HEAD') {
      res = new Response(null, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } else {
      res = new Response(adminPage(who.email || who.serviceToken, env.ENV), {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }
  } else {
    res = json({ error: 'not found', see: API_PREFIX }, 404);
  }
  res.headers.set('X-Robots-Tag', 'noindex');
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Content-Type-Options', 'nosniff');
  return res;
}
