// Admin API session listing helper (moved out of admin-api.ts, a frozen legacy file).
// Discovers candidate sessions from small telemetry tables only so `/sessions` never scans
// the full-window `spans` table (~300k+ rows/call, #6167), then counts `spans` only for the
// returned page via `session IN (...)`.

import { playersAnd } from './admin-players.ts';

type Param = string | number;

export interface SessionQuery {
  db: 'prod' | 'preview';
  since?: number;
  before?: { t: number; key?: string };
  limit: number;
  players?: boolean;
}

interface Group {
  session: string;
  first_seen: number;
  last_seen: number;
  n: number;
  build: string | null;
  address: string | null;
}

type SessionRow = Record<string, unknown> & {
  session: string;
  first_seen: number;
  last_seen: number;
  records: number;
  spans: number;
  build: string | null;
  address: string | null;
};

const CANDIDATE_TABLES = [
  ['events', 'received_at'],
  ['hists', 'received_at'],
  ['counts', 'received_at'],
  ['reports', 'received_at'],
  ['errors', 'last_seen'],
] as const;

const SPAN_SESSION_CHUNK = 90;

function mergeGroup(
  s: SessionRow,
  table: string,
  g: Partial<Group> & { n: number; first_seen: number },
) {
  const n = Number.isFinite(g.n) ? g.n : 0;
  if (Number.isFinite(g.first_seen)) s.first_seen = Math.min(s.first_seen, g.first_seen);
  if (g.last_seen !== undefined && Number.isFinite(g.last_seen)) {
    s.last_seen = Math.max(s.last_seen, g.last_seen);
  }
  s.records += n;
  s[table] = n;
  s.build ??= g.build ?? null;
  s.address ??= g.address ?? null;
}

/** One row per browser session (visit) seen in the window, newest first. */
export async function listAdminSessions<Q extends SessionQuery>(
  db: D1Database,
  q: Q,
  now: number,
  deps: {
    defaultWindowMs: number;
    all: <T = Record<string, unknown>>(
      db: D1Database,
      sql: string,
      params: Param[],
    ) => Promise<T[]>;
    page: (
      q: Q,
      rows: Record<string, unknown>[],
      timeCol: string,
      keyCol?: string,
    ) => Record<string, unknown>;
  },
) {
  const since = Math.max(0, q.since ?? now - deps.defaultWindowMs);
  const before = q.before ?? { t: Number.MAX_SAFE_INTEGER };
  const players = playersAnd(q, since); // `players=1` (#5921)
  const groups = await Promise.all(
    CANDIDATE_TABLES.map(([t, time]) =>
      deps.all<Group>(
        db,
        `SELECT session, min(${time}) AS first_seen, max(${time}) AS last_seen, count(*) AS n,` +
          ` max(build) AS build, ${t === 'reports' ? 'NULL' : 'max(address)'} AS address` +
          ` FROM ${t} WHERE ${time} >= ? AND session IS NOT NULL${players.sql} GROUP BY session`,
        [since, ...players.params],
      ),
    ),
  );
  const bySession = new Map<string, SessionRow>();
  groups.forEach((rows, i) => {
    const table = CANDIDATE_TABLES[i]?.[0] as string;
    for (const g of rows) {
      let s = bySession.get(g.session);
      if (!s) {
        s = {
          session: g.session,
          first_seen: Number.POSITIVE_INFINITY,
          last_seen: 0,
          records: 0,
          events: 0,
          spans: 0,
          hists: 0,
          counts: 0,
          reports: 0,
          errors: 0,
          build: null,
          address: null,
        };
        bySession.set(g.session, s);
      }
      mergeGroup(s, table, g);
    }
  });
  for (const s of bySession.values()) {
    if (!Number.isFinite(s.first_seen)) s.first_seen = 0;
  }
  const rows = [...bySession.values()]
    .filter(
      (s) =>
        s.last_seen < before.t ||
        (s.last_seen === before.t && before.key !== undefined && s.session < before.key),
    )
    .sort(
      (a, b) =>
        b.last_seen - a.last_seen || (b.session < a.session ? -1 : b.session > a.session ? 1 : 0),
    )
    .slice(0, q.limit);

  // Count `spans` only for the returned page via `session IN (...)` (chunked under D1's 100-param limit).
  const byPage = new Map(rows.map((r) => [r.session, r]));
  for (let i = 0; i < rows.length; i += SPAN_SESSION_CHUNK) {
    const ids = rows.slice(i, i + SPAN_SESSION_CHUNK).map((r) => r.session);
    const spanRows = await deps.all<Omit<Group, 'last_seen'>>(
      db,
      `SELECT session, min(received_at) AS first_seen, count(*) AS n, max(build) AS build,` +
        ` max(address) AS address FROM spans WHERE session IN (${ids.map(() => '?').join(', ')})` +
        ' AND received_at >= ? GROUP BY session',
      [...ids, since],
    );
    for (const g of spanRows) {
      const s = byPage.get(g.session);
      if (s) mergeGroup(s, 'spans', g);
    }
  }
  return { ...deps.page(q, rows, 'last_seen', 'session'), since };
}
