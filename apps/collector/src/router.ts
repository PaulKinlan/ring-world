// Request routing for the collector Worker (plan section 10).
import { OBS_ENDPOINT, REPORTS_ENDPOINT } from '@arcward/core';
import type { Env } from './env.ts';
import { json } from './lib/body.ts';
import { handleAdmin, isAdminPath } from './routes/admin.ts';
import { handleDevRecent } from './routes/dev-recent.ts';
import { handleHealth } from './routes/health.ts';
import { handleObs } from './routes/obs.ts';
import { handleReports } from './routes/reports.ts';
import { isBlockedSourceMapPath } from './sourcemaps/index.ts';

export const HEALTH_ENDPOINT = '/_/health';
export const DEV_RECENT_ENDPOINT = '/_/dev/recent';

/** Routes a request; the caller adds the headers. */
export async function route(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  // Source maps and the private /__sourcemaps__ asset prefix are never served publicly (#37).
  if (isBlockedSourceMapPath(pathname)) {
    return json({ error: 'not found' }, 404);
  }
  if (pathname.startsWith('/_/')) {
    switch (pathname) {
      case OBS_ENDPOINT:
        return handleObs(request, env);
      case REPORTS_ENDPOINT:
        return handleReports(request, env);
      case HEALTH_ENDPOINT:
        return handleHealth(request, env);
      case DEV_RECENT_ENDPOINT:
        if (env.ENV === 'dev') return handleDevRecent(env);
        break;
    }
    return json({ error: 'not found' }, 404);
  }
  // The admin dashboard and its JSON API (task admin-dashboard, docs/ops/admin.md).
  if (isAdminPath(pathname)) return handleAdmin(request, env);
  // World links (/r/<address>, /w/<ring>) fetch the SPA entry directly so the
  // static-assets layer never redirects characters like commas (1,2 -> 1%2C2).
  if (pathname.startsWith('/r/') || pathname.startsWith('/w/')) {
    return env.ASSETS.fetch(new Request(new URL('/', request.url), request));
  }
  // Everything else is the game: files from the Vite build, and index.html for
  // / and other SPA fallbacks (not_found_handling: single-page-application).
  return env.ASSETS.fetch(request);
}
