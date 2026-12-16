// Contract-parity tests for the merged `#6770` / `#6771` collector repair authority (`#6768`):
// ring-scoped grants (`403 read_only` for spectators and freshly minted identities), `401
// invalid_identity`, the edge request limiter (`429 rate_limited`, `Retry-After: 60`) versus the
// per-fault hourly cap, and the per-ring Durable Object SSE snapshot that folds in completions.
import { absS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { ringContext, ringFaults } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { sharedWorldRing } from '../shared-world/ring-spec-header.ts';
import { createSharedRepairBridge } from './shared-bridge.ts';

function sillWeirSpec(): RingSpec {
  const { spec } = ringSpecFromName(
    'sill-weir',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  );
  return { ...spec, condition: 'failing' };
}

function waterHouseDoorPos(spec: RingSpec): RingPos {
  const fault = ringFaults(ringContext(spec)).find((f) => f.id === 'ls-8');
  if (!fault) throw new Error('missing ls-8');
  const pos = fault.site.pos;
  return fromAbsS(
    floorMod(absS(pos) + 4.6, spec.circumferenceM),
    spec.circumferenceM,
    pos.u,
    pos.h,
  );
}

/** SSE body held open (like the Durable Object stream) until the bridge aborts it. */
function heldSse(frames: readonly string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        for (const f of frames) c.enqueue(encoder.encode(f));
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } },
  );
}

describe('shared-bridge #6771 repair authority contract (#6768)', () => {
  it('maps 401 invalid_identity without latching read-only, and 429 rate_limited apart from the hourly cap', async () => {
    const spec = sillWeirSpec();
    const expected = sharedWorldRing(spec);
    if (!expected) throw new Error('expected ring key');
    const doorPos = waterHouseDoorPos(spec);
    const replies: Array<() => Response> = [
      () =>
        Response.json(
          { ok: false, code: 'invalid_identity', error: 'identity cookie rejected' },
          { status: 401 },
        ),
      () =>
        Response.json(
          { ok: false, code: 'rate_limited', error: 'too many repair requests' },
          { status: 429, headers: { 'Retry-After': '60' } },
        ),
      () =>
        Response.json(
          { ok: false, code: 'work_cap_exceeded', faultId: 'ls-8', retryAfterS: 900 },
          { status: 429, headers: { 'Retry-After': '900' } },
        ),
    ];
    let posts = 0;
    const bridge = createSharedRepairBridge(spec, {
      origin: 'https://arcward.app',
      contextFor: ringContext,
      retryDelaysMs: [],
      fetchFn: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/repairs')) {
          return Response.json({
            version: 1,
            ring: { name: 'sill-weir', ringKey: expected.ringKey },
            repaired: [],
            faults: [{ id: 'ls-8', workNeeded: 15, workDone: 0, completed: false }],
            latestSeq: 0,
            notices: [],
          });
        }
        if (url.includes('/events')) return heldSse([]);
        if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
          const reply = replies[posts++];
          if (!reply) throw new Error('unexpected extra POST');
          return reply();
        }
        throw new Error(`unexpected ${url}`);
      },
    });

    expect(await bridge.connect()).toBe(true);

    const identity = await bridge.submitWorkStep('ls-8', doorPos);
    expect(identity.ok).toBe(false);
    expect(identity.status).toBe(401);
    expect(identity.code).toBe('identity_invalid');
    expect(identity.message).toContain('reload');
    expect(bridge.isReadOnly()).toBe(false);

    const limited = await bridge.submitWorkStep('ls-8', doorPos);
    expect(limited.code).toBe('rate_limited');
    expect(limited.retryAfterS).toBe(60);
    expect(limited.message).toBe('Too many shared repair requests — try again in 60 s.');

    const capped = await bridge.submitWorkStep('ls-8', doorPos);
    expect(capped.code).toBe('work_cap_exceeded');
    expect(capped.retryAfterS).toBe(900);
    expect(capped.message).toContain('Hourly shared repair limit');

    expect(posts).toBe(3);
    bridge.destroy();
  });

  it('latches spectators read-only on 403 and stops posting, while still following DO-folded completions', async () => {
    const spec = sillWeirSpec();
    const expected = sharedWorldRing(spec);
    if (!expected) throw new Error('expected ring key');
    const doorPos = waterHouseDoorPos(spec);
    let posts = 0;
    const bridge = createSharedRepairBridge(spec, {
      origin: 'https://arcward.app',
      contextFor: ringContext,
      fetchFn: async (input, init) => {
        const url = String(input);
        if (url.endsWith('/repairs')) {
          return Response.json({
            version: 1,
            ring: { name: 'sill-weir', ringKey: expected.ringKey },
            repaired: [],
            faults: [{ id: 'ls-8', workNeeded: 15, workDone: 4, completed: false }],
            latestSeq: 6,
            notices: [],
          });
        }
        if (url.includes('/events')) {
          // The per-ring DO folds a completion that raced the totals read into the snapshot,
          // then replays its notice with the merged `repaired` set.
          return heldSse([
            `id: 7\nevent: snapshot\ndata: ${JSON.stringify({
              ringKey: expected.ringKey,
              repaired: ['ls-8'],
              faults: [
                { id: 'ls-8', workNeeded: 15, workDone: 15, completed: true, completedAt: 9000 },
              ],
              latestSeq: 7,
            })}\n\n`,
            `id: 7\nevent: repairComplete\ndata: ${JSON.stringify({
              seq: 7,
              ringKey: expected.ringKey,
              faultId: 'ls-8',
              faultKind: 'light-segment',
              completedAt: 9000,
              repaired: ['ls-8'],
            })}\n\n`,
          ]);
        }
        if ((init?.method ?? 'GET').toUpperCase() === 'POST') {
          posts += 1;
          // Freshly minted anonymous identities never receive a grant (and never a cookie).
          return Response.json(
            { ok: false, code: 'read_only', error: 'repair membership required' },
            { status: 403 },
          );
        }
        throw new Error(`unexpected ${url}`);
      },
    });

    const completions: string[] = [];
    bridge.controller.onComplete((n) => completions.push(n.fault.id));
    expect(await bridge.connect()).toBe(true);
    expect(bridge.accessMode()).toBe('member');

    const first = await bridge.submitWorkStep('ls-8', doorPos);
    expect(first.code).toBe('read_only');
    expect(first.status).toBe(403);
    expect(bridge.isReadOnly()).toBe(true);
    expect(bridge.statusMessage()).toContain('Read-only shared visit');

    const second = await bridge.submitWorkStep('ls-8', doorPos);
    expect(second.code).toBe('read_only');
    expect(posts).toBe(1);

    for (let i = 0; i < 20 && completions.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(completions).toEqual(['ls-8']);
    expect(bridge.latestSeq()).toBe(7);
    expect(
      bridge.controller.snapshot(doorPos).rows.find((r) => r.fault.id === 'ls-8')?.completed,
    ).toBe(true);
    bridge.destroy();
  });
});
