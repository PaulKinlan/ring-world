// `/admin` and `/admin/api/*` (task admin-dashboard). Cloudflare Access stands in front
// of arcward.app/admin; this checks its token again so the same paths on hostnames
// Access does not cover answer 404. Local dev (ENV=dev) is open.
import type { Env } from '../env.ts';
import { scriptNonce } from '../headers.ts';
import {
  ACCESS_JWT_HEADER,
  AccessDenied,
  type AccessIdentity,
  verifyAccessJwt,
} from '../lib/access.ts';
import { json, methodNotAllowed, parseRequestUrl } from '../lib/body.ts';
import { handleAdminActivity } from './admin-activity.ts';
import { API_PREFIX, handleAdminApi } from './admin-api.ts';
import {
  ADMIN_EMAIL_API_PATH,
  ADMIN_EMAIL_PATH,
  handleAdminEmailApi,
  renderAdminEmailPage,
} from './admin-email.ts';
import {
  ADMIN_FABRIC_API_PATH,
  ADMIN_FABRIC_PATH,
  handleAdminFabricApi,
  renderAdminFabricPage,
} from './admin-fabric.ts';
import { adminPage } from './admin-page.ts';
import {
  ADMIN_PERF_CENTER_API_PATH,
  ADMIN_PERF_PATH,
  handleAdminPerfApi,
  renderAdminPerfPage,
} from './admin-perf.ts';
import { handleAdminReports, isAdminReportsPath } from './admin-reports.ts';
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
  const teamDomain =
    typeof env.ACCESS_TEAM_DOMAIN === 'string' ? env.ACCESS_TEAM_DOMAIN.trim() : '';
  const aud = typeof env.ACCESS_AUD === 'string' ? env.ACCESS_AUD.trim() : '';
  if (!teamDomain || !aud) return undefined;
  const token = request.headers.get(ACCESS_JWT_HEADER)?.trim() ?? '';
  if (!token) return undefined;
  try {
    return await verify(token, { teamDomain, aud });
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
  if (!who) {
    const missing = json({ error: 'not found' }, 404);
    missing.headers.set('X-Robots-Tag', 'noindex');
    return missing;
  }
  const parsedUrl = parseRequestUrl(request);
  if (!parsedUrl) {
    const bad = json({ error: 'invalid url' }, 400);
    bad.headers.set('X-Robots-Tag', 'noindex');
    return bad;
  }
  const { pathname } = parsedUrl;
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
  } else if (pathname === ADMIN_PERF_CENTER_API_PATH) {
    try {
      res = await handleAdminPerfApi(request, env);
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (isAdminReportsPath(pathname)) {
    try {
      res = await handleAdminReports(
        request,
        env,
        who.email || who.serviceToken,
        env.ENV,
        scriptNonce(request),
      );
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === `${API_PREFIX}/activity`) {
    try {
      res = await handleAdminActivity(request, env);
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === ADMIN_EMAIL_API_PATH) {
    try {
      res = await handleAdminEmailApi(request, env, who.email || who.serviceToken);
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === ADMIN_FABRIC_API_PATH) {
    try {
      res = await handleAdminFabricApi(request, env, who);
    } catch (e) {
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === ADMIN_FABRIC_PATH || pathname === `${ADMIN_FABRIC_PATH}/`) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      res = methodNotAllowed();
    } else {
      res = new Response(
        request.method === 'HEAD'
          ? null
          : renderAdminFabricPage(who.email || who.serviceToken, env.ENV, scriptNonce(request)),
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } },
      );
    }
  } else if (pathname === ADMIN_EMAIL_PATH || pathname === `${ADMIN_EMAIL_PATH}/`) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      res = methodNotAllowed();
    } else {
      res = new Response(
        request.method === 'HEAD'
          ? null
          : renderAdminEmailPage(who.email || who.serviceToken, env.ENV, scriptNonce(request)),
        {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      );
    }
  } else if (pathname === API_PREFIX || pathname.startsWith(`${API_PREFIX}/`)) {
    try {
      res = await handleAdminApi(request, env);
    } catch (e) {
      // Agents get the database's message: the caller is already trusted.
      res = json({ error: String(e) }, 500);
    }
  } else if (pathname === ADMIN_PERF_PATH || pathname === `${ADMIN_PERF_PATH}/`) {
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
      res = new Response(
        renderAdminPerfPage(who.email || who.serviceToken, env.ENV, scriptNonce(request)),
        {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      );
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
      res = new Response(adminPage(who.email || who.serviceToken, env.ENV, scriptNonce(request)), {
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
