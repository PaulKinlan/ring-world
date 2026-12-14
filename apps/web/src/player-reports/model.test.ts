// Player reports web model and the moderated-removal sync (task launch-player-reports, #5898).
import { describe, expect, it } from 'vitest';
import { createSharedEditsClient } from '../shared-edits/client.ts';
import { MODERATION_AUTHOR_ID } from '../shared-edits/moderation.ts';
import {
  isValidTarget,
  MAX_BUILD_CANDIDATES,
  REPORT_DUPLICATE_MESSAGE,
  REPORT_SENT_MESSAGE,
  ReportCandidates,
  ringKeyFromPathname,
  sendReport,
} from './model.ts';

const place = (entityId: string, authorId = 'p_other', extra: Record<string, unknown> = {}) => ({
  reason: 'remote',
  ringKey: 'Amber-Hollow',
  op: {
    kind: 'build',
    action: 'place',
    entityId,
    authorId,
    authorKind: 'human',
    payload: { partKind: 'wall', material: 'stone' },
    ...extra,
  },
});

describe('ringKeyFromPathname', () => {
  it('reads the ring from /w/ links only', () => {
    expect(ringKeyFromPathname('/w/Amber-Hollow')).toBe('amber-hollow');
    expect(ringKeyFromPathname('/w/amber-hollow/extra')).toBe('amber-hollow');
    expect(ringKeyFromPathname('/r/amber-hollow')).toBeNull();
    expect(ringKeyFromPathname('/w/%E0%A4%A')).toBeNull();
    expect(ringKeyFromPathname('/w/has space')).toBeNull();
  });
});

describe('ReportCandidates', () => {
  it("offers other players' builds, newest first, not my own, and forgets removed ones", () => {
    const c = new ReportCandidates();
    c.setSelfAuthorId('p_me');
    c.onSharedEditDelta(place('wall-1'));
    c.onSharedEditDelta(place('wall-mine', 'p_me'));
    c.onSharedEditDelta(place('pillar-2', 'agent:x', { authorKind: 'agent' }));
    c.onSharedEditDelta({
      reason: 'confirmed',
      ringKey: 'amber-hollow',
      op: { kind: 'build', action: 'place', entityId: 'wall-ack' },
    });
    c.onSharedEditDelta({
      reason: 'remote',
      ringKey: 'amber-hollow',
      op: { kind: 'dig', action: 'carve', entityId: 'd1' },
    });
    expect(c.list('amber-hollow')).toEqual([
      {
        kind: 'build',
        ringKey: 'amber-hollow',
        targetId: 'pillar-2',
        label: 'A stone wall placed by an AI agent',
      },
      {
        kind: 'build',
        ringKey: 'amber-hollow',
        targetId: 'wall-1',
        label: 'A stone wall placed by another explorer',
      },
      {
        kind: 'name',
        ringKey: 'amber-hollow',
        targetId: 'amber-hollow',
        label: 'This world\'s name, "amber-hollow"',
      },
    ]);
    c.onSharedEditDelta({
      reason: 'rollback',
      ringKey: 'amber-hollow',
      op: { kind: 'build', action: 'place', entityId: 'wall-1' },
    });
    expect(c.list(null).map((t) => t.targetId)).toEqual(['pillar-2']);
    for (let i = 0; i < MAX_BUILD_CANDIDATES + 5; i++) c.onSharedEditDelta(place(`w-${i}`));
    expect(c.list(null)).toHaveLength(MAX_BUILD_CANDIDATES);
  });

  it('offers the nearest player echo stone, never an ancient one', () => {
    const c = new ReportCandidates();
    c.onEchoStones({ nearest: { id: 'stone-9', label: 'Welcome' } }, 'amber-hollow');
    expect(c.list(null)).toEqual([
      {
        kind: 'echo-stone',
        ringKey: 'amber-hollow',
        targetId: 'stone-9',
        label: 'The nearest echo stone ("Welcome")',
      },
    ]);
    c.onEchoStones({ nearest: { id: 'ancient:3', label: 'Old' } }, 'amber-hollow');
    expect(c.list(null)).toEqual([]);
    c.onEchoStones({ nearest: { id: 'stone-9' } }, 'amber-hollow');
    c.onEchoStones({ nearest: null }, 'amber-hollow');
    expect(c.list(null)).toEqual([]);
  });

  it('validates targets from other panels', () => {
    expect(isValidTarget({ kind: 'build', ringKey: 'a', targetId: 'w-1', label: 'x' })).toBe(true);
    expect(isValidTarget({ kind: 'build', ringKey: 'A', targetId: 'w-1', label: 'x' })).toBe(false);
    expect(isValidTarget({ kind: 'chat', ringKey: 'a', targetId: 'w-1', label: 'x' })).toBe(false);
    expect(isValidTarget({ kind: 'name', ringKey: 'a', targetId: 'Bad Name', label: 'x' })).toBe(
      false,
    );
  });
});

describe('sendReport', () => {
  const target = {
    kind: 'build',
    ringKey: 'amber-hollow',
    targetId: 'wall-1',
    label: 'A wall',
  } as const;

  it('posts only kind, ring, id, reason and a trimmed note, and says what happens next', async () => {
    let sent: { url: string; init: RequestInit } | undefined;
    const fetchFn = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return Response.json({ ok: true, duplicate: false }, { status: 201 });
    }) as unknown as typeof fetch;
    const out = await sendReport(target, 'offensive', '  rude\n word  ', fetchFn);
    expect(out).toEqual({ ok: true, duplicate: false, message: REPORT_SENT_MESSAGE });
    expect(sent?.url).toBe('/_/report');
    expect(sent?.init.credentials).toBe('same-origin');
    expect(JSON.parse(String(sent?.init.body))).toEqual({
      kind: 'build',
      ringKey: 'amber-hollow',
      targetId: 'wall-1',
      reason: 'offensive',
      note: 'rude word',
    });
  });

  it('explains duplicates, limits, missing things and network failures', async () => {
    const reply = (status: number, body: unknown) =>
      (async () => Response.json(body, { status })) as unknown as typeof fetch;
    expect(
      await sendReport(target, 'spam', '', reply(200, { ok: true, duplicate: true })),
    ).toMatchObject({ ok: true, message: REPORT_DUPLICATE_MESSAGE });
    expect((await sendReport(target, 'spam', '', reply(429, {}))).message).toMatch(/later/);
    expect((await sendReport(target, 'spam', '', reply(404, {}))).message).toMatch(/gone/);
    const offline = (async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    expect(await sendReport(target, 'spam', '', offline)).toMatchObject({ ok: false });
  });
});

describe('shared-edits client applies a moderator removal on delta sync', () => {
  it("drops the removed build and keeps everyone else's", async () => {
    const pos = { ts0: 0, s: 120, u: 20, h: 5 };
    const op = (seq: number, entityId: string, authorId: string, action = 'place') => ({
      seq,
      kind: 'build',
      action,
      entityId,
      clientOpId: `c-${seq}`,
      authorId,
      payload: action === 'place' ? { pos, partKind: 'wall', material: 'stone', yawDeg: 0 } : {},
    });
    const pages = [
      [op(1, 'a-rude', 'p_a'), op(2, 'a-fine', 'p_a'), op(3, 'b-wall', 'p_b')],
      [op(4, 'a-rude', MODERATION_AUTHOR_ID, 'remove')],
    ];
    const reasons: string[] = [];
    const client = createSharedEditsClient({
      origin: 'https://arcward.app',
      ringKey: 'amber-hollow',
      circumferenceM: 262_144,
      authorId: 'p_b',
      sharedMode: true,
      pollIntervalMs: 0,
      onDelta: (d) => reasons.push(`${d.reason}:${d.op?.entityId}:${d.code ?? ''}`),
      fetchFn: async () => {
        const ops = pages.shift() ?? [];
        return Response.json({ snapshot: null, ops, nextSeq: ops.at(-1)?.seq ?? 4 });
      },
    });
    client.setPosition(pos);
    const chunk = { chunkX: 3, chunkY: 0, chunkZ: 0 };
    await client.pullChunk(chunk);
    expect(
      client
        .activeOps()
        .map((o) => o.entityId)
        .sort(),
    ).toEqual(['a-fine', 'a-rude', 'b-wall']);
    await client.pullChunk(chunk);
    expect(
      client
        .activeOps()
        .map((o) => o.entityId)
        .sort(),
    ).toEqual(['a-fine', 'b-wall']);
    expect(reasons).toContain('rollback:a-rude:moderated');
    client.stop();
  });
});
