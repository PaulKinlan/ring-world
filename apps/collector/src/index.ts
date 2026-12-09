// @arcward/collector: the Cloudflare Worker that serves the game with isolation and
// reporting headers on every response and stores telemetry (plan section 10).
// Public entry point. Other packages may import only from here. The Worker itself is
// src/worker.ts.
export type { Env } from './env.ts';
export { hasOptedOut, securityHeaders, TELEMETRY_COOKIE } from './headers.ts';
export { DEV_RECENT_ENDPOINT, HEALTH_ENDPOINT, route, WORLD_ENDPOINT_PREFIX } from './router.ts';
export { default as worker } from './worker.ts';
