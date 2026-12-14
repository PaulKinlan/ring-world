// In-memory stand-in for the collector's `/_/w/:ringKey/traces` routes (#5986), used only by
// tests. It follows the HTTP contract: authorship of cairns, bounds, idempotent `traceId`,
// region snapshots filtered for moderation and for the viewer's own reports.
import type { RingPos } from '@arcward/core';
import { regionCoordForPos } from '../../types.ts';
import { TRACE_MAX_LEG_M, TRACE_RETENTION_MS, traceDistanceM } from '../model.ts';

interface FakeCairn {
  readonly entityId: string;
  readonly author: string;
  readonly pos: RingPos;
  readonly cairnKind: 'trail' | 'beacon';
  live: boolean;
}

interface FakeTrace {
  readonly traceId: string;
  readonly ringKey: string;
  readonly author: string;
  readonly markers: readonly string[];
  readonly objective: { readonly kind: string; readonly pos: RingPos };
  readonly createdAt: number;
  readonly rs: number;
  readonly ru: number;
  removed: boolean;
  hiddenGlobally: boolean;
  readonly reporters: Set<string>;
}

export interface FakeCollectorProfile {
  /** When true every request throws, like a dropped connection. */
  offline: boolean;
  /** Commits the next publish, then throws before the response arrives. */
  dropNextResponse: boolean;
  readonly fetch: typeof fetch;
  requests: number;
}

export interface FakeCollector {
  addCairn(ringKey: string, cairn: Omit<FakeCairn, 'live'>): void;
  removeCairn(ringKey: string, entityId: string): void;
  hideTrace(traceId: string): void;
  traceCount(): number;
  profile(authorId: string | null): FakeCollectorProfile;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export function createFakeCollector(circumferenceM: number, now: () => number): FakeCollector {
  const cairns = new Map<string, Map<string, FakeCairn>>();
  const traces = new Map<string, FakeTrace>();

  const ringCairns = (ringKey: string): Map<string, FakeCairn> => {
    let m = cairns.get(ringKey);
    if (!m) {
      m = new Map();
      cairns.set(ringKey, m);
    }
    return m;
  };

  const record = (t: FakeTrace, viewer: string | null) => {
    const ring = ringCairns(t.ringKey);
    const live = t.markers
      .map((id) => ring.get(id))
      .filter((c): c is FakeCairn => c !== undefined && c.live);
    const points = [...live.map((c) => c.pos), t.objective.pos];
    let lengthM = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      if (a && b) lengthM += traceDistanceM(a, b, circumferenceM);
    }
    return {
      traceId: t.traceId,
      ringKey: t.ringKey,
      rs: t.rs,
      ru: t.ru,
      authorKind: 'human',
      mine: viewer !== null && viewer === t.author,
      createdAt: t.createdAt,
      expiresAt: t.createdAt + TRACE_RETENTION_MS,
      markers: live.map((c) => ({ entityId: c.entityId, pos: c.pos, cairnKind: c.cairnKind })),
      missingMarkers: t.markers.length - live.length,
      objective: t.objective,
      lengthM,
    };
  };

  const publish = (ringKey: string, author: string | null, body: Record<string, unknown>) => {
    if (!author) return json(403, { ok: false, code: 'not_author', error: 'sign in' });
    const traceId = body.traceId as string;
    const markers = body.markers as string[];
    const objective = body.objective as { kind: string; pos: RingPos };
    const existing = traces.get(traceId);
    if (existing) {
      if (existing.author !== author) return json(409, { ok: false, code: 'conflict', error: '' });
      return json(200, { ok: true, duplicate: true, trace: record(existing, author) });
    }
    if (!Array.isArray(markers) || markers.length < 2 || markers.length > 6) {
      return json(400, { ok: false, code: 'invalid_input', error: 'markers' });
    }
    const ring = ringCairns(ringKey);
    const found: FakeCairn[] = [];
    for (const id of markers) {
      const c = ring.get(id);
      if (!c?.live) return json(404, { ok: false, code: 'marker_missing', error: id });
      if (c.author !== author) return json(403, { ok: false, code: 'not_author', error: id });
      found.push(c);
    }
    for (let i = 1; i < found.length; i++) {
      const a = found[i - 1];
      const b = found[i];
      if (a && b && traceDistanceM(a.pos, b.pos, circumferenceM) > TRACE_MAX_LEG_M) {
        return json(400, { ok: false, code: 'invalid_input', error: 'leg' });
      }
    }
    const first = found[0] as FakeCairn;
    const { rs, ru } = regionCoordForPos(first.pos, circumferenceM);
    const t: FakeTrace = {
      traceId,
      ringKey,
      author,
      markers,
      objective,
      createdAt: now(),
      rs,
      ru,
      removed: false,
      hiddenGlobally: false,
      reporters: new Set(),
    };
    traces.set(traceId, t);
    return json(201, { ok: true, duplicate: false, trace: record(t, author) });
  };

  const handle = async (
    profile: FakeCollectorProfile,
    author: string | null,
    url: string,
    init: RequestInit | undefined,
  ): Promise<Response> => {
    profile.requests++;
    if (profile.offline) throw new TypeError('Failed to fetch');
    const m = /^\/_\/w\/([^/]+)\/traces(?:\/([^/]+))?(?:\/([^/]+))?$/.exec(url);
    if (!m) return json(404, { ok: false, code: 'not_found', error: url });
    const ringKey = decodeURIComponent(m[1] ?? '');
    const method = init?.method ?? 'GET';
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    if (method === 'POST' && !m[2]) {
      const res = publish(ringKey, author, body);
      if (profile.dropNextResponse) {
        profile.dropNextResponse = false;
        throw new TypeError('connection reset');
      }
      return res;
    }
    if (method === 'GET' && m[2] && m[3]) {
      const rs = Number(m[2]);
      const ru = Number(m[3]);
      const list = [...traces.values()]
        .filter((t) => t.ringKey === ringKey && t.rs === rs && t.ru === ru)
        .filter((t) => !t.removed && !t.hiddenGlobally)
        .filter((t) => !(author && t.reporters.has(author)))
        .filter((t) => t.createdAt + TRACE_RETENTION_MS > now())
        .map((t) => record(t, author))
        .filter((r) => r.markers.length > 0);
      return json(200, { ringKey, rs, ru, asOf: now(), traces: list });
    }
    const traceId = decodeURIComponent(m[2] ?? '');
    const t = traces.get(traceId);
    if (method === 'DELETE' && !m[3]) {
      if (!t || t.removed || t.ringKey !== ringKey) {
        return json(404, { ok: false, code: 'not_found', error: '' });
      }
      if (t.author !== author) return json(403, { ok: false, code: 'not_author', error: '' });
      t.removed = true;
      return json(200, { ok: true, removed: true });
    }
    if (method === 'POST' && m[3] === 'report') {
      if (!t || !author) return json(404, { ok: false, code: 'not_found', error: '' });
      const duplicate = t.reporters.has(author);
      t.reporters.add(author);
      return json(200, {
        ok: true,
        reported: !duplicate,
        duplicate,
        hiddenForReporter: true,
        hiddenGlobally: t.hiddenGlobally,
      });
    }
    return json(404, { ok: false, code: 'not_found', error: '' });
  };

  return {
    addCairn(ringKey, cairn) {
      ringCairns(ringKey).set(cairn.entityId, { ...cairn, live: true });
    },
    removeCairn(ringKey, entityId) {
      const c = ringCairns(ringKey).get(entityId);
      if (c) c.live = false;
    },
    hideTrace(traceId) {
      const t = traces.get(traceId);
      if (t) t.hiddenGlobally = true;
    },
    traceCount: () => [...traces.values()].filter((t) => !t.removed).length,
    profile(authorId) {
      const profile: FakeCollectorProfile = {
        offline: false,
        dropNextResponse: false,
        requests: 0,
        fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
          handle(profile, authorId, String(input), init)) as typeof fetch,
      };
      return profile;
    },
  };
}

/** A `localStorage`-shaped map for one test profile. */
export function memoryStorage(): { getItem(k: string): string | null; setItem(k: string, v: string): void; size(): number } {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => {
      m.set(k, v);
    },
    size: () => m.size,
  };
}
