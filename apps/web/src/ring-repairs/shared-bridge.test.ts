import { absS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { ringContext, ringFaults } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { sharedWorldRing } from '../shared-world/ring-spec-header.ts';
import { createSharedRepairBridge } from './shared-bridge.ts';
import { isWaterHouseEligibleEnv } from './water-house.ts';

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

function sseStreamResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      // Hold open slightly on an inert controller until abort/cancel closes it cleanly.
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

describe('shared-bridge authoritative /w/ protocol (#6768)', () => {
  it('sends x-arcward-ring-spec, uses strictly 4-key work bodies + idempotent retries, and fires completion once', async () => {
    const spec = sillWeirSpec();
    const expected = sharedWorldRing(spec);
    expect(expected).not.toBeNull();
    if (!expected) return;

    const doorPos = waterHouseDoorPos(spec);
    const seenRequests: Array<{
      url: string;
      method: string;
      header: string | null;
      body?: Record<string, unknown>;
    }> = [];

    let serverWorkDone = 0;
    let serverCompleted = false;
    let serverSeq = 0;
    const appliedOps = new Set<string>();
    let failFirstPostResponseAfterCommit = true;

    const fetchFn: typeof fetch = async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      const hdrs = new Headers(init?.headers);
      const specHdr = hdrs.get('x-arcward-ring-spec');

      if (url.endsWith('/repairs')) {
        seenRequests.push({ url, method, header: specHdr });
        return Response.json({
          version: 1,
          ring: {
            name: 'sill-weir',
            ringKey: expected.ringKey,
            condition: 'failing',
            light: 'artificial',
          },
          repaired: serverCompleted ? ['ls-8'] : [],
          faults: [
            {
              id: 'ls-8',
              kind: 'light-segment',
              workNeeded: 15,
              workDone: serverWorkDone,
              completed: serverCompleted,
              completedAt: serverCompleted ? 1000 : null,
            },
          ],
          latestSeq: serverSeq,
          notices: [],
        });
      }

      if (url.includes('/repairs/events')) {
        seenRequests.push({ url, method, header: specHdr });
        return sseStreamResponse([
          `id: ${serverSeq}\nevent: snapshot\ndata: ${JSON.stringify({
            ringKey: expected.ringKey,
            repaired: serverCompleted ? ['ls-8'] : [],
            faults: [
              {
                id: 'ls-8',
                kind: 'light-segment',
                workNeeded: 15,
                workDone: serverWorkDone,
                completed: serverCompleted,
              },
            ],
            latestSeq: serverSeq,
          })}\n\n`,
        ]);
      }

      if (url.endsWith('/repairs/ls-8/work') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        seenRequests.push({ url, method, header: specHdr, body });

        const clientOpId = String(body.clientOpId ?? '');
        const amount = Number(body.amount ?? 0);
        const stepIndex = Number(body.stepIndex ?? -1);
        expect(Object.keys(body).sort()).toEqual([
          'amount',
          'clientOpId',
          'playerPos',
          'stepIndex',
        ]);
        expect(Object.keys(body.playerPos as object).sort()).toEqual(['h', 's', 'ts0', 'u']);

        if (appliedOps.has(clientOpId)) {
          return Response.json(
            {
              ok: true,
              faultId: 'ls-8',
              workAdded: 0,
              workDone: serverWorkDone,
              workNeeded: 15,
              completed: serverCompleted,
              justCompleted: false,
              repaired: serverCompleted ? ['ls-8'] : [],
              notice: null,
            },
            { status: 200 },
          );
        }

        if (stepIndex * 4 !== serverWorkDone) {
          return Response.json(
            { ok: false, code: 'step_conflict', error: 'stale step', faultId: 'ls-8' },
            { status: 409 },
          );
        }

        const added = Math.min(amount, 15 - serverWorkDone);
        serverWorkDone += added;
        appliedOps.add(clientOpId);
        if (serverWorkDone >= 15) {
          serverCompleted = true;
          serverSeq = 1;
        }

        // Simulate 503 after commit on the very first op to prove same-clientOpId 200 replay!
        if (failFirstPostResponseAfterCommit) {
          failFirstPostResponseAfterCommit = false;
          return new Response('transient edge failure', { status: 503 });
        }

        const notice = serverCompleted
          ? {
              seq: serverSeq,
              ringKey: expected.ringKey,
              faultId: 'ls-8',
              faultKind: 'light-segment',
              completedAt: 2000,
              repaired: ['ls-8'],
            }
          : null;

        return Response.json(
          {
            ok: true,
            faultId: 'ls-8',
            workAdded: added,
            workDone: serverWorkDone,
            workNeeded: 15,
            completed: serverCompleted,
            justCompleted: serverCompleted,
            repaired: serverCompleted ? ['ls-8'] : [],
            notice,
          },
          { status: 201 },
        );
      }

      throw new Error(`unexpected fetch ${method} ${url}`);
    };

    const bridge = createSharedRepairBridge(spec, {
      origin: 'https://arcward.app',
      fetchFn,
      contextFor: ringContext,
      retryDelaysMs: [0],
      reconnectDelayMs: 50,
    });
    const completions: string[] = [];
    bridge.controller.onComplete((n) => completions.push(n.fault.id));

    expect(await bridge.connect()).toBe(true);
    expect(bridge.isConnected()).toBe(true);
    expect(seenRequests.every((r) => r.header === expected.specHeader)).toBe(true);

    // Extra property on caller playerPos must be stripped to exact 4 keys.
    const noisyPos = { ...doorPos, extraField: 99 } as RingPos;
    const s1 = await bridge.submitWorkStep('ls-8', noisyPos);
    expect(s1.ok).toBe(true);
    expect(s1.replayed).toBe(true);
    expect(s1.workDone).toBe(4);
    expect(
      bridge.controller.snapshot(doorPos).rows.find((r) => r.fault.id === 'ls-8')?.workDone,
    ).toBe(4);

    // Two POSTs for step 0 share the exact same clientOpId.
    const workPosts = seenRequests.filter((r) => r.method === 'POST');
    expect(workPosts).toHaveLength(2);
    expect(workPosts[0]?.body?.clientOpId).toBe(workPosts[1]?.body?.clientOpId);

    // Finish steps 1, 2, 3 -> completion fires strictly once.
    const s2 = await bridge.submitWorkStep('ls-8', doorPos);
    const s3 = await bridge.submitWorkStep('ls-8', doorPos);
    const s4 = await bridge.submitWorkStep('ls-8', doorPos);
    expect([s2.workDone, s3.workDone, s4.workDone]).toEqual([8, 12, 15]);
    expect(s4.completed).toBe(true);
    expect(completions).toEqual(['ls-8']);
    expect(bridge.controller.artificialMask()).not.toBe(0);

    bridge.destroy();
  });

  it('latches 403 read-only spectator mode, refreshes on 409 step_conflict, and fails closed offline', async () => {
    const spec = sillWeirSpec();
    const expected = sharedWorldRing(spec);
    expect(expected).not.toBeNull();
    if (!expected) return;
    const doorPos = waterHouseDoorPos(spec);

    // Offline bridge fails closed and refuses work.
    const offline = createSharedRepairBridge(spec, {
      origin: 'https://arcward.app',
      fetchFn: async () => new Response('down', { status: 503 }),
      contextFor: ringContext,
    });
    expect(await offline.connect()).toBe(false);
    expect(offline.isConnected()).toBe(false);
    const blocked = await offline.submitWorkStep('ls-8', doorPos);
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe('not_connected');
    offline.destroy();

    // 409 step_conflict automatically pulls refreshed server snapshot; 403 latches read-only.
    let mode: 'conflict' | 'readonly' = 'conflict';
    const bridge = createSharedRepairBridge(spec, {
      origin: 'https://arcward.app',
      contextFor: ringContext,
      fetchFn: async (input, init) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith('/repairs')) {
          return Response.json({
            version: 1,
            ring: { name: 'sill-weir', ringKey: expected.ringKey },
            repaired: [],
            faults: [
              {
                id: 'ls-8',
                workNeeded: 15,
                workDone: mode === 'conflict' ? 0 : 8,
                completed: false,
              },
            ],
            latestSeq: 0,
          });
        }
        if (url.includes('/events')) {
          return sseStreamResponse([
            `id: 0\nevent: snapshot\ndata: ${JSON.stringify({ ringKey: expected.ringKey, repaired: [], faults: [], latestSeq: 0 })}\n\n`,
          ]);
        }
        if (method === 'POST') {
          if (mode === 'conflict') {
            mode = 'readonly';
            return Response.json(
              { ok: false, code: 'step_conflict', error: 'refresh repair progress' },
              { status: 409 },
            );
          }
          return Response.json(
            { ok: false, code: 'read_only', error: 'repair membership required' },
            { status: 403 },
          );
        }
        throw new Error(`unexpected ${url}`);
      },
    });

    expect(await bridge.connect()).toBe(true);
    const conflictOutcome = await bridge.submitWorkStep('ls-8', doorPos);
    expect(conflictOutcome.ok).toBe(false);
    expect(conflictOutcome.code).toBe('step_conflict');
    expect(
      bridge.controller.snapshot(doorPos).rows.find((r) => r.fault.id === 'ls-8')?.workDone,
    ).toBe(8);

    const readOnlyOutcome = await bridge.submitWorkStep('ls-8', doorPos);
    expect(readOnlyOutcome.ok).toBe(false);
    expect(readOnlyOutcome.code).toBe('read_only');
    expect(bridge.isReadOnly()).toBe(true);
    bridge.destroy();
  });

  it('handles SSE reconnect replay, cross-region progress/completion events, and 422/429 rejections', async () => {
    const spec = sillWeirSpec();
    const expected = sharedWorldRing(spec);
    if (!expected) throw new Error('expected ring key');
    const doorPos = waterHouseDoorPos(spec);
    const sseSinceUrls: string[] = [];
    let eventStreamAttempt = 0;

    let controllerStream!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();

    const bridge = createSharedRepairBridge(spec, {
      origin: 'https://arcward.app',
      contextFor: ringContext,
      reconnectDelayMs: 25,
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/repairs')) {
          return Response.json({
            version: 1,
            ring: { name: 'sill-weir', ringKey: expected.ringKey },
            repaired: [],
            faults: [{ id: 'ls-8', workNeeded: 15, workDone: 0, completed: false }],
            latestSeq: 2,
          });
        }
        if (url.includes('/events')) {
          sseSinceUrls.push(url);
          eventStreamAttempt += 1;
          if (eventStreamAttempt === 1) {
            return new Response(
              new ReadableStream<Uint8Array>({
                start(c) {
                  c.enqueue(
                    encoder.encode(
                      `event: repairProgress\ndata: ${JSON.stringify({
                        ringKey: expected.ringKey,
                        faultId: 'ls-8',
                        workDone: 8,
                        workNeeded: 15,
                      })}\n\n`,
                    ),
                  );
                  // Stale lower progress must be ignored monotonically.
                  c.enqueue(
                    encoder.encode(
                      `event: repairProgress\ndata: ${JSON.stringify({
                        ringKey: expected.ringKey,
                        faultId: 'ls-8',
                        workDone: 4,
                        workNeeded: 15,
                      })}\n\n`,
                    ),
                  );
                  c.close();
                },
              }),
              { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
            );
          }
          return new Response(
            new ReadableStream<Uint8Array>({
              start(c) {
                controllerStream = c;
                c.enqueue(
                  encoder.encode(
                    `id: 3\nevent: repairComplete\ndata: ${JSON.stringify({
                      seq: 3,
                      ringKey: expected.ringKey,
                      faultId: 'ls-8',
                      faultKind: 'light-segment',
                      completedAt: 5000,
                      repaired: ['ls-8'],
                    })}\n\n`,
                  ),
                );
              },
            }),
            { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
          );
        }
        if (url.endsWith('/work')) {
          return Response.json(
            { ok: false, code: 'work_cap_exceeded', retryAfterS: 42 },
            { status: 429, headers: { 'Retry-After': '42' } },
          );
        }
        throw new Error(`unexpected ${url}`);
      },
    });

    const completions: string[] = [];
    bridge.controller.onComplete((n) => completions.push(n.fault.id));
    expect(await bridge.connect()).toBe(true);

    const cap = await bridge.submitWorkStep('ls-8', doorPos);
    expect(cap.ok).toBe(false);
    expect(cap.code).toBe('work_cap_exceeded');
    expect(cap.retryAfterS).toBe(42);

    // Wait briefly for reconnect loop to pick up attempt 2 and fire completion once.
    for (let i = 0; i < 20 && completions.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 15));
    }

    expect(sseSinceUrls.length).toBeGreaterThanOrEqual(2);
    expect(sseSinceUrls[0]).toContain('sinceSeq=2');
    expect(completions).toEqual(['ls-8']);
    expect(bridge.latestSeq()).toBe(3);
    expect(
      bridge.controller.snapshot(doorPos).rows.find((r) => r.fault.id === 'ls-8')?.completed,
    ).toBe(true);

    controllerStream?.close();
    bridge.destroy();
  });

  it('rejects mismatched ringKey snapshots, handles 422 outside_site, and gates /w/ water house strictly on authoritativeShared', async () => {
    const spec = sillWeirSpec();
    const expected = sharedWorldRing(spec);
    if (!expected) throw new Error('expected ring key');
    const doorPos = waterHouseDoorPos(spec);

    expect(
      isWaterHouseEligibleEnv({
        flags: ['hero-landmarks', 'ring-repairs'],
        pathname: '/w/sill-weir',
      }),
    ).toBe(false);
    expect(
      isWaterHouseEligibleEnv({
        flags: ['hero-landmarks', 'ring-repairs'],
        pathname: '/w/sill-weir',
        authoritativeShared: true,
      }),
    ).toBe(true);

    const mismatched = createSharedRepairBridge(spec, {
      origin: 'https://arcward.app',
      contextFor: ringContext,
      fetchFn: async () =>
        Response.json({
          version: 1,
          ring: { name: 'sill-weir', ringKey: '1-dev:0000000000000000:0000000000000000' },
          repaired: [],
          faults: [],
          latestSeq: 0,
        }),
    });
    expect(await mismatched.connect()).toBe(false);
    expect(mismatched.isConnected()).toBe(false);
    mismatched.destroy();

    const outsideBridge = createSharedRepairBridge(spec, {
      origin: 'https://arcward.app',
      contextFor: ringContext,
      fetchFn: async (input) => {
        const url = String(input);
        if (url.endsWith('/repairs')) {
          return Response.json({
            version: 1,
            ring: { name: 'sill-weir', ringKey: expected.ringKey },
            repaired: [],
            faults: [{ id: 'ls-8', workNeeded: 15, workDone: 0, completed: false }],
            latestSeq: 0,
          });
        }
        if (url.includes('/events')) {
          return sseStreamResponse([
            `id: 0\nevent: snapshot\ndata: ${JSON.stringify({ ringKey: expected.ringKey, repaired: [], faults: [], latestSeq: 0 })}\n\n`,
          ]);
        }
        return Response.json(
          { ok: false, code: 'outside_site', error: 'position outside repair threshold' },
          { status: 422 },
        );
      },
    });
    expect(await outsideBridge.connect()).toBe(true);
    const outside = await outsideBridge.submitWorkStep('ls-8', doorPos);
    expect(outside.ok).toBe(false);
    expect(outside.code).toBe('outside_site');
    expect(outside.workDone).toBe(0);
    outsideBridge.destroy();
  });
});
