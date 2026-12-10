// The telemetry switch (docs/design/32, decision 2026-12-08-telemetry-on-by-default).
// On by default; off by `?telemetry=off`, by the in-game setting, or by Global Privacy
// Control. The setting is a first-party cookie so the collector Worker can also leave
// out the Reporting-Endpoints header, which stops the browser's own crash reports.

export const TELEMETRY_COOKIE = 'arcward_telemetry';
const YEAR_S = 365 * 24 * 3600;

export interface ConsentEnv {
  search: string;
  cookie: string;
  /** `navigator.globalPrivacyControl`. */
  gpc: boolean;
}

function readDocumentCookie(doc?: { cookie: string }): string {
  if (!doc) return '';
  try {
    return doc.cookie ?? '';
  } catch {
    return '';
  }
}

function browserEnv(): ConsentEnv {
  const g = globalThis as {
    location?: { search: string };
    document?: { cookie: string };
    navigator?: { globalPrivacyControl?: boolean };
  };
  return {
    search: g.location?.search ?? '',
    cookie: readDocumentCookie(g.document),
    gpc: g.navigator?.globalPrivacyControl === true,
  };
}

function cookieValue(cookie: string): string | undefined {
  if (typeof cookie !== 'string' || cookie.length === 0) return undefined;
  for (const part of cookie.split(';')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    if (k === TELEMETRY_COOKIE) return trimmed.slice(eq + 1).trim();
  }
  return undefined;
}

/**
 * Whether telemetry may leave this browser. Global Privacy Control always wins (a shared
 * link cannot override it); then `?telemetry=on|off`; then the stored setting.
 */
export function telemetryEnabled(env: ConsentEnv = browserEnv()): boolean {
  if (!env || typeof env !== 'object') return true;
  if (env.gpc) return false;
  const search = typeof env.search === 'string' ? env.search : '';
  const q = new URLSearchParams(search).get('telemetry');
  if (q === 'off') return false;
  if (q === 'on') return true;
  return cookieValue(env.cookie) !== 'off';
}

/** The cookie string that records the setting. */
export function telemetryCookie(on: boolean, secure = true): string {
  const attrs = `; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`;
  return on
    ? `${TELEMETRY_COOKIE}=; Max-Age=0${attrs}`
    : `${TELEMETRY_COOKIE}=off; Max-Age=${YEAR_S}${attrs}`;
}

/**
 * Stores the setting. Returns true: the page must reload, because the browser fixes its
 * reporting configuration per document (plan section 10). The caller says so and reloads.
 */
export function setTelemetry(on: boolean): boolean {
  const g = globalThis as { document?: { cookie: string }; location?: { protocol: string } };
  if (g.document) {
    try {
      g.document.cookie = telemetryCookie(on, g.location?.protocol === 'https:');
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Applies `?telemetry=off|on` to the stored setting, so the choice outlives the link,
 * then removes the parameter from the address bar. Otherwise a later change in the
 * settings would be undone by the same URL on the reload that applies it. Call it before
 * `startHub`. Returns the URL search string without the parameter.
 */
export function applyTelemetryQuery(search: string = browserEnv().search): string {
  if (typeof search !== 'string') return '';
  const params = new URLSearchParams(search);
  const q = params.get('telemetry');
  if (q !== 'off' && q !== 'on') return search;
  setTelemetry(q === 'on');
  // Keep the parameter unless the setting really was stored (cookies can be blocked);
  // otherwise removing it would silently undo an opt-out.
  const doc = (globalThis as { document?: { cookie: string } }).document;
  const stored = cookieValue(readDocumentCookie(doc)) === 'off';
  if (stored !== (q === 'off')) return search;
  params.delete('telemetry');
  const rest = params.toString();
  const next = rest ? `?${rest}` : '';
  const g = globalThis as {
    location?: { pathname: string; hash: string; search: string };
    history?: { replaceState(data: unknown, unused: string, url: string): void; state: unknown };
  };
  if (
    g.history &&
    typeof g.history.replaceState === 'function' &&
    g.location &&
    g.location.search === search
  ) {
    try {
      const rawPath = typeof g.location.pathname === 'string' ? g.location.pathname : '/';
      const safePath = rawPath.startsWith('//') ? `/${rawPath.replace(/^\/+/, '')}` : rawPath;
      const hash = typeof g.location.hash === 'string' ? g.location.hash : '';
      g.history.replaceState(g.history.state, '', `${safePath}${next}${hash}`);
    } catch {
      // Sandboxed or opaque-origin frames disallow replaceState; return the cleaned search anyway.
    }
  }
  return next;
}

/**
 * Legacy seed-and-10 m address helper from before decision
 * `2026-12-08-obs-record-semantics` (point 5). Kept only as an unused helper while
 * callers migrate to canonical `formatAddress` links.
 * @deprecated Send canonical `formatAddress` world links in `ObsContext.address`.
 */
export function seedAddress(a: { seed: bigint; sector?: string; x?: number; y?: number }): string {
  if (!a || typeof a !== 'object' || typeof a.seed !== 'bigint') return 'seed:0000000000000000';
  let s = `seed:${a.seed.toString(16).padStart(16, '0')}`;
  if (typeof a.sector === 'string' && a.sector.length > 0) s += `/${a.sector}`;
  if (
    typeof a.x === 'number' &&
    Number.isFinite(a.x) &&
    typeof a.y === 'number' &&
    Number.isFinite(a.y)
  ) {
    s += `/${Math.round(a.x / 10) * 10},${Math.round(a.y / 10) * 10}`;
  }
  return s;
}
