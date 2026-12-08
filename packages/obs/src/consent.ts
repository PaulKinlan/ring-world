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

function browserEnv(): ConsentEnv {
  const g = globalThis as {
    location?: { search: string };
    document?: { cookie: string };
    navigator?: { globalPrivacyControl?: boolean };
  };
  return {
    search: g.location?.search ?? '',
    cookie: g.document?.cookie ?? '',
    gpc: g.navigator?.globalPrivacyControl === true,
  };
}

function cookieValue(cookie: string): string | undefined {
  for (const part of cookie.split(';')) {
    const [k, v] = part.trim().split('=');
    if (k === TELEMETRY_COOKIE) return v;
  }
  return undefined;
}

/** Whether telemetry may leave this browser. `?telemetry=on|off` wins, then the setting, then GPC. */
export function telemetryEnabled(env: ConsentEnv = browserEnv()): boolean {
  const q = new URLSearchParams(env.search).get('telemetry');
  if (q === 'off') return false;
  if (q === 'on') return true;
  if (cookieValue(env.cookie) === 'off') return false;
  return !env.gpc;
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
  if (g.document) g.document.cookie = telemetryCookie(on, g.location?.protocol === 'https:');
  return true;
}

/** Applies `?telemetry=off|on` to the stored setting, so the choice outlives the link. */
export function applyTelemetryQuery(search: string = browserEnv().search): void {
  const q = new URLSearchParams(search).get('telemetry');
  if (q === 'off') setTelemetry(false);
  else if (q === 'on') setTelemetry(true);
}

/**
 * The privacy-safe world address for telemetry (docs/design/32 P1): the ring seed, never
 * the name a player typed, plus sector and position rounded to 10 m.
 */
export function seedAddress(a: { seed: bigint; sector?: string; x?: number; y?: number }): string {
  let s = `seed:${a.seed.toString(16).padStart(16, '0')}`;
  if (a.sector) s += `/${a.sector}`;
  if (a.x !== undefined && a.y !== undefined) {
    s += `/${Math.round(a.x / 10) * 10},${Math.round(a.y / 10) * 10}`;
  }
  return s;
}
