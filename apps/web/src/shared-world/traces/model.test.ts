import { describe, expect, it } from 'vitest';
import {
  buildTraceDraft,
  checkTraceBounds,
  formatTraceAge,
  newTraceId,
  ownTraceCairns,
  previewTrace,
  sanitizeRegionSnapshot,
  sanitizeTraceRecord,
  TRACE_ID_RE,
  type TraceCairnCandidate,
  type TraceDraft,
  toPublishBody,
  traceLengthM,
  traceRegionForDraft,
} from './model.ts';

const C = 2048 * 500;
const SMALL_C = 2048 * 100;
const RING = 'ring-v1:00000000000000aa:test';
const at = (s: number, u = 0) => ({ ts0: 0, s, u, h: 0 });
const mineFn = (a: string) => a === 'local';

const cairns: TraceCairnCandidate[] = [
  { id: 'c1', kind: 'trail', pos: at(100), author: 'local' },
  { id: 'c2', kind: 'trail', pos: at(400), author: 'local' },
  { id: 'c3', kind: 'beacon', pos: at(900, 300), author: 'local' },
  { id: 'far', kind: 'trail', pos: at(9_000), author: 'local' },
  { id: 'theirs', kind: 'trail', pos: at(200), author: 'someone-else' },
];

function draft(markerIds: string[], objectiveS = 1_200): ReturnType<typeof buildTraceDraft> {
  return buildTraceDraft({
    ringKey: RING,
    ringName: 'amber-reach',
    circumferenceM: C,
    cairns,
    isMine: mineFn,
    markerIds,
    objective: { kind: 'overlook', pos: at(objectiveS) },
  });
}

function record(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    traceId: 'trace_0001',
    ringKey: RING,
    rs: 0,
    ru: 0,
    authorKind: 'human',
    mine: false,
    createdAt: 1_000,
    expiresAt: 10_000,
    markers: [
      { entityId: 'c1', pos: at(100), cairnKind: 'trail' },
      { entityId: 'c2', pos: at(400), cairnKind: 'trail' },
    ],
    missingMarkers: 0,
    objective: { kind: 'water', pos: at(600) },
    lengthM: 500,
    ...overrides,
  };
}

describe('trace draft and bounds', () => {
  it('builds a draft only from the player own cairns, in order', () => {
    const r = draft(['c2', 'c1', 'c3']);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft.markers.map((m) => m.entityId)).toEqual(['c2', 'c1', 'c3']);
    expect(ownTraceCairns(cairns, mineFn).map((c) => c.id)).not.toContain('theirs');
    expect(draft(['c1', 'theirs'])).toEqual({ ok: false, issues: ['not-own-cairn'] });
  });

  it('mirrors the collector bounds', () => {
    expect(draft(['c1'])).toMatchObject({ ok: false, issues: ['too-few-markers'] });
    expect(draft(['c1', 'c2', 'far'], 9_100)).toMatchObject({
      ok: false,
      issues: ['leg-too-long'],
    });
    expect(draft(['c1', 'c2'], 400 + 2_600)).toMatchObject({
      ok: false,
      issues: ['objective-too-far'],
    });
    expect(draft(['c1', 'c1'])).toMatchObject({ ok: false, issues: ['duplicate-marker'] });
    const ok = draft(['c1', 'c2']);
    if (!ok.ok) throw new Error('expected ok');
    const tooMany: TraceDraft = {
      ...ok.draft,
      markers: Array.from({ length: 7 }, (_, i) => ({
        entityId: `m${i}`,
        pos: at(100 + i * 10),
        cairnKind: 'trail' as const,
      })),
    };
    expect(checkTraceBounds(tooMany)).toContain('too-many-markers');
    expect(checkTraceBounds({ ...ok.draft, ringKey: '' })).toContain('no-ring');
  });

  it('wraps distances across the ring seam', () => {
    const r = buildTraceDraft({
      ringKey: RING,
      ringName: 'amber-reach',
      circumferenceM: SMALL_C,
      cairns: [
        { id: 'a', kind: 'trail', pos: at(SMALL_C - 100), author: 'local' },
        { id: 'b', kind: 'trail', pos: at(150), author: 'local' },
      ],
      isMine: mineFn,
      markerIds: ['a', 'b'],
      objective: { kind: 'shelter', pos: at(300) },
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(traceLengthM(r.draft.markers, r.draft.objective, SMALL_C)).toBeCloseTo(400, 6);
  });
});

describe('previewTrace', () => {
  it('shows the world, destination, marker count, length and 30 days, and nothing private', () => {
    const r = draft(['c1', 'c2']);
    if (!r.ok) throw new Error('expected ok');
    const p = previewTrace(r.draft);
    expect(p.world).toBe('/w/amber-reach');
    expect(p.destination).toBe('overlook');
    expect(p.markerCount).toBe(2);
    expect(p.lengthM).toBeCloseTo(1_100, 6);
    expect(p.lastsDays).toBe(30);
    expect(p.lines.join('\n')).toContain('/w/amber-reach');
    expect(p.lines.join('\n')).toContain('1.1 km');
    const body = toPublishBody(r.draft, 'trace_abcdefgh');
    expect(Object.keys(body).sort()).toEqual(['markers', 'objective', 'traceId']);
    expect(body.markers).toEqual(['c1', 'c2']);
    expect(JSON.stringify(body)).not.toMatch(/local|note|bookmark|history|amber/);
    expect(traceRegionForDraft(r.draft)).toEqual({ rs: 0, ru: 0 });
  });

  it('makes valid idempotency keys and readable ages', () => {
    expect(newTraceId()).toMatch(TRACE_ID_RE);
    let n = 0;
    expect(newTraceId(() => (n++ % 10) / 10)).toMatch(TRACE_ID_RE);
    expect(formatTraceAge(0, 3 * 3_600_000 + 5)).toBe('3 h ago');
    expect(formatTraceAge(0, 5 * 86_400_000)).toBe('5 days ago');
  });
});

describe('sanitizers', () => {
  it('accepts a well-formed record and rejects other rings, expired or malformed ones', () => {
    expect(sanitizeTraceRecord(record(), RING, 5_000)?.traceId).toBe('trace_0001');
    expect(sanitizeTraceRecord(record(), 'other-ring', 5_000)).toBeNull();
    expect(sanitizeTraceRecord(record(), RING, 10_000)).toBeNull();
    expect(sanitizeTraceRecord(record({ traceId: 'bad id' }), RING, 5_000)).toBeNull();
    expect(sanitizeTraceRecord(record({ missingMarkers: 5 }), RING, 5_000)).toBeNull();
    expect(
      sanitizeTraceRecord(record({ objective: { kind: 'lava', pos: at(1) } }), RING, 5_000),
    ).toBeNull();
    expect(
      sanitizeTraceRecord(
        record({ createdAt: '2026-12-14T00:00:00Z', expiresAt: 4e12 }),
        RING,
        5_000,
      )?.createdAt,
    ).toBe(Date.parse('2026-12-14T00:00:00Z'));
  });

  it('keeps only the requested region snapshot and drops bad traces inside it', () => {
    const raw = { ringKey: RING, rs: 0, ru: 0, asOf: 4_000, traces: [record(), { nope: 1 }] };
    const snap = sanitizeRegionSnapshot(raw, { ringKey: RING, rs: 0, ru: 0 }, 5_000);
    expect(snap?.traces).toHaveLength(1);
    expect(sanitizeRegionSnapshot(raw, { ringKey: RING, rs: 1, ru: 0 }, 5_000)).toBeNull();
    expect(sanitizeRegionSnapshot(raw, { ringKey: 'x', rs: 0, ru: 0 }, 5_000)).toBeNull();
  });
});
