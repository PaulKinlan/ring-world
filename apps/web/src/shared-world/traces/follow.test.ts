import { describe, expect, it } from 'vitest';
import { pickTraceCue, traceCueText } from './cue.ts';
import { memoryStorage } from './fixtures/fake-collector.ts';
import {
  activeFollow,
  advanceFollow,
  discoverTrace,
  dismissTrace,
  emptyFollowBook,
  followEntry,
  followTarget,
  followTrace,
  inspectTrace,
  isActiveFollow,
  loadFollowBook,
  reconcileFollow,
  saveFollowBook,
  stopFollowing,
  TRACE_FOLLOW_KEY,
  TRACE_FOLLOW_MAX_PER_RING,
} from './follow.ts';
import type { TraceRecord } from './model.ts';
import { describeFollowStep, describeTrace } from './panel.ts';

const C = 2048 * 500;
const RING = 'ring-v1:00000000000000aa:test';
const at = (s: number, u = 0) => ({ ts0: 0, s, u, h: 0 });

function trace(overrides: Partial<TraceRecord> = {}): TraceRecord {
  return {
    traceId: 'trace_follow1',
    ringKey: RING,
    rs: 0,
    ru: 0,
    authorKind: 'human',
    mine: false,
    createdAt: 0,
    expiresAt: 30 * 86_400_000,
    markers: [
      { entityId: 'm1', pos: at(100), cairnKind: 'trail' },
      { entityId: 'm2', pos: at(400), cairnKind: 'trail' },
      { entityId: 'm3', pos: at(700), cairnKind: 'beacon' },
    ],
    missingMarkers: 0,
    objective: { kind: 'overlook', pos: at(1_000) },
    lengthM: 900,
    ...overrides,
  };
}

describe('follow state machine', () => {
  it('walks discovered -> inspecting -> following -> objective -> complete', () => {
    const t = trace();
    let book = discoverTrace(emptyFollowBook(RING), t, 1);
    expect(followEntry(book, t.traceId)?.phase).toBe('discovered');
    book = inspectTrace(book, t, 2);
    expect(followEntry(book, t.traceId)?.phase).toBe('inspecting');
    book = followTrace(book, t, 3);
    const entry = activeFollow(book);
    expect(entry?.phase).toBe('following');
    expect(entry && followTarget(entry, t)).toMatchObject({ kind: 'marker', index: 0 });

    let r = advanceFollow(book, t, at(130), C, 4);
    expect(r.event).toBeNull();
    r = advanceFollow(r.book, t, at(120), C, 5);
    expect(r.event).toBe('marker');
    const e2 = activeFollow(r.book);
    expect(e2 && followTarget(e2, t)).toMatchObject({ kind: 'marker', index: 1 });
    r = advanceFollow(r.book, t, at(410), C, 6);
    r = advanceFollow(r.book, t, at(690), C, 7);
    expect(r.event).toBe('objective');
    expect(activeFollow(r.book)?.phase).toBe('objective');
    r = advanceFollow(r.book, t, at(990), C, 8);
    expect(r.event).toBe('complete');
    expect(followEntry(r.book, t.traceId)?.phase).toBe('complete');
    expect(activeFollow(r.book)).toBeUndefined();
    expect(advanceFollow(r.book, t, at(990), C, 9).event).toBeNull();
  });

  it('skips missing or bypassed markers and finishes from any step at the destination', () => {
    const t = trace();
    let book = followTrace(emptyFollowBook(RING), t, 1);
    let r = advanceFollow(book, t, at(705), C, 2);
    expect(r.event).toBe('objective');
    expect(followEntry(r.book, t.traceId)?.visited).toEqual(['m1', 'm2', 'm3']);

    book = followTrace(emptyFollowBook(RING), t, 1);
    r = advanceFollow(book, t, at(1_010), C, 2);
    expect(r.event).toBe('complete');

    const allGone = trace({ markers: [], missingMarkers: 3 });
    book = followTrace(emptyFollowBook(RING), allGone, 1);
    expect(activeFollow(book)?.phase).toBe('objective');
  });

  it('re-targets when a marker disappears from a fresh snapshot mid-follow', () => {
    const t = trace();
    let r = advanceFollow(followTrace(emptyFollowBook(RING), t, 1), t, at(100), C, 2);
    const shrunk = trace({
      markers: [t.markers[0], t.markers[2]] as TraceRecord['markers'],
      missingMarkers: 1,
    });
    const entry = activeFollow(r.book);
    expect(entry && followTarget(entry, shrunk)).toMatchObject({ kind: 'marker', index: 1 });
    r = advanceFollow(r.book, shrunk, at(700), C, 3);
    expect(r.event).toBe('objective');
  });

  it('ends a followed trace gracefully when its region snapshot no longer has it', () => {
    const t = trace();
    const other = trace({ traceId: 'trace_other1' });
    let book = followTrace(emptyFollowBook(RING), t, 1);
    book = discoverTrace(book, other, 1);
    const unrelated = reconcileFollow(
      book,
      { ringKey: RING, rs: 3, ru: 0, asOf: 2, traces: [] },
      2,
    );
    expect(unrelated.event).toBeNull();
    const r = reconcileFollow(book, { ringKey: RING, rs: 0, ru: 0, asOf: 2, traces: [] }, 2);
    expect(r.event).toBe('ended');
    expect(followEntry(r.book, t.traceId)?.phase).toBe('ended');
    expect(followEntry(r.book, other.traceId)).toBeUndefined();
    expect(activeFollow(r.book)).toBeUndefined();
    expect(advanceFollow(r.book, t, at(1_000), C, 3).event).toBeNull();
  });

  it('dismissal sticks: no cue and no re-discovery; stopping also dismisses', () => {
    const t = trace();
    let book = dismissTrace(emptyFollowBook(RING), t, 1);
    expect(discoverTrace(book, t, 2)).toBe(book);
    expect(pickTraceCue([t], book, at(100), C, 10)).toBeNull();
    book = stopFollowing(followTrace(emptyFollowBook(RING), t, 1), t, 2);
    expect(isActiveFollow(followEntry(book, t.traceId))).toBe(false);
  });

  it('follows only one trace at a time and ignores other rings', () => {
    const a = trace();
    const b = trace({ traceId: 'trace_second' });
    let book = followTrace(emptyFollowBook(RING), a, 1);
    book = followTrace(book, b, 2);
    expect(activeFollow(book)?.traceId).toBe('trace_second');
    expect(followEntry(book, a.traceId)?.phase).toBe('discovered');
    const foreign = trace({ ringKey: 'ring-v1:00000000000000bb:test' });
    expect(followTrace(book, foreign, 3)).toBe(book);
    expect(discoverTrace(book, foreign, 3)).toBe(book);
  });

  it('persists per ring with caps and survives corrupt storage', () => {
    const storage = memoryStorage();
    let book = emptyFollowBook(RING);
    for (let i = 0; i < TRACE_FOLLOW_MAX_PER_RING + 5; i++) {
      book = dismissTrace(book, trace({ traceId: `trace_cap_${String(i).padStart(3, '0')}` }), i);
    }
    expect(book.entries).toHaveLength(TRACE_FOLLOW_MAX_PER_RING);
    saveFollowBook(storage, book);
    for (let r = 0; r < 10; r++) saveFollowBook(storage, emptyFollowBook(`ring-${r}`));
    expect(loadFollowBook(storage, RING).entries).toHaveLength(0);
    saveFollowBook(storage, book);
    expect(loadFollowBook(storage, RING).entries).toHaveLength(TRACE_FOLLOW_MAX_PER_RING);
    expect(loadFollowBook(storage, 'ring-elsewhere').entries).toEqual([]);
    storage.setItem(TRACE_FOLLOW_KEY, '{not json');
    expect(loadFollowBook(storage, RING).entries).toEqual([]);
  });
});

describe('cue and panel text', () => {
  it('cues only nearby, unseen traces of others, without presence wording', () => {
    const t = trace({ createdAt: 0 });
    const book = emptyFollowBook(RING);
    const choice = pickTraceCue([t], book, at(140), C, 3 * 3_600_000);
    expect(choice?.text).toBe('Someone left a trace here · left 3 h ago');
    expect(choice?.text).not.toMatch(/online|nearby now|is here|playing/i);
    expect(pickTraceCue([t], book, at(200), C, 0)).toBeNull();
    expect(pickTraceCue([trace({ mine: true })], book, at(100), C, 0)).toBeNull();
    expect(pickTraceCue([t], inspectTrace(book, t, 1), at(100), C, 0)).toBeNull();
    expect(pickTraceCue([t], book, null, C, 0)).toBeNull();
    expect(traceCueText(trace({ authorKind: 'agent' }), 0)).toMatch(/^An AI explorer left/);
  });

  it('describes the trace and the next step in plain words', () => {
    const t = trace({ missingMarkers: 1, markers: trace().markers.slice(0, 2) });
    const lines = describeTrace(t, 86_400_000);
    expect(lines[0]).toBe('Leads to an overlook.');
    expect(lines.join(' ')).toContain('1 cairn is gone and will be skipped.');
    expect(lines.join(' ')).toContain('fades in 29 days');
    const step = describeFollowStep(t, { kind: 'marker', index: 1, pos: at(400) }, at(100), 0, C);
    expect(step).toBe('Cairn 2 of 2 · 300 m ahead');
    const behind = describeFollowStep(t, { kind: 'objective', pos: at(0) }, at(100), 0, C);
    expect(behind).toBe('Destination: an overlook · 100 m behind you');
    const right = describeFollowStep(t, { kind: 'objective', pos: at(100, 50) }, at(100), 0, C);
    expect(right).toContain('to your right');
  });
});
