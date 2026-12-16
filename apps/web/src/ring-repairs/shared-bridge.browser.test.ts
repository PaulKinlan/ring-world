import { absS, floorMod, fromAbsS, type RingPos, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { ringContext, ringFaults } from '@arcward/worldgen';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { AUDIO_CAPTIONS_CUE_EVENT } from '../audio/a11y-bridge.ts';
import { sharedWorldRing } from '../shared-world/ring-spec-header.ts';
import { attachRingRepairs } from './boot.ts';
import type { RingRepairStorage } from './model.ts';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  document.body.innerHTML = '';
});

function sillWeirSpec(): RingSpec {
  const { spec } = ringSpecFromName(
    'sill-weir',
    { ringClass: 'small' },
    { terrainVersion: 2, classAtmosphere: true },
  );
  return { ...spec, condition: 'failing' };
}

function siteDoorPos(spec: RingSpec, extraS = 4.6): RingPos {
  const fault = ringFaults(ringContext(spec)).find((f) => f.id === 'ls-8');
  if (!fault) throw new Error('missing ls-8');
  const pos = fault.site.pos;
  return fromAbsS(
    floorMod(absS(pos) + extraS, spec.circumferenceM),
    spec.circumferenceM,
    pos.u,
    pos.h,
  );
}

function makeHarness(spec: RingSpec, shared = true) {
  let viewListener: ((m: { pos: RingPos; look: [number, number]; timeS: number }) => void) | null =
    null;
  const renderSent: Array<Record<string, unknown>> = [];
  const simSent: Array<Record<string, unknown>> = [];
  const mem = new Map<string, string>();
  const storage: RingRepairStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v),
    removeItem: (k) => mem.delete(k),
  };
  let curPos = siteDoorPos(spec, 4.6);

  const app = {
    spec,
    flags: ['hero-landmarks', 'ring-repairs'],
    address: { ring: 'sill-weir', shared },
    ringRealTime: false,
    render: {
      send(msg: Record<string, unknown>) {
        renderSent.push(msg);
      },
    },
    sim: {
      send(msg: Record<string, unknown>) {
        simSent.push(msg);
      },
      on(type: string, fn: (m: { pos: RingPos; look: [number, number]; timeS: number }) => void) {
        if (type === 'view') viewListener = fn;
        return () => {
          if (type === 'view') viewListener = null;
        };
      },
    },
    readCurrentView() {
      return { pos: curPos, look: [Math.PI, -0.02] as [number, number], timeS: 10 };
    },
    readLiveView() {
      return { pos: curPos, look: [Math.PI, -0.02] as [number, number] };
    },
  } as unknown as App;

  return {
    app,
    storage,
    storageMap: mem,
    renderSent,
    simSent,
    moveTo(pos: RingPos) {
      curPos = pos;
      viewListener?.({ pos, look: [Math.PI, -0.02], timeS: 12 });
    },
  };
}

class MockSharedServer {
  readonly spec: RingSpec;
  readonly ringKey: string;
  readonly specHeader: string;
  workDone = 0;
  completed = false;
  seq = 0;
  readonly appliedOps = new Set<string>();
  readonly streams = new Set<ReadableStreamDefaultController<Uint8Array>>();
  readonly enc = new TextEncoder();

  constructor(spec: RingSpec) {
    this.spec = spec;
    const info = sharedWorldRing(spec);
    if (!info) throw new Error('expected ring header');
    this.ringKey = info.ringKey;
    this.specHeader = info.specHeader;
  }

  pushEvent(event: string, data: unknown, id?: number): void {
    const raw = `${id !== undefined ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const bytes = this.enc.encode(raw);
    for (const c of this.streams) {
      try {
        c.enqueue(bytes);
      } catch {
        this.streams.delete(c);
      }
    }
  }

  applyWork(opId: string, stepIndex: number, amount: number): { status: number; body: unknown } {
    if (this.appliedOps.has(opId)) {
      return {
        status: 200,
        body: {
          ok: true,
          faultId: 'ls-8',
          workAdded: 0,
          workDone: this.workDone,
          workNeeded: 15,
          completed: this.completed,
          justCompleted: false,
          repaired: this.completed ? ['ls-8'] : [],
          notice: null,
        },
      };
    }
    if (this.completed) {
      return { status: 409, body: { ok: false, code: 'already_repaired', faultId: 'ls-8' } };
    }
    if (stepIndex * 4 !== this.workDone) {
      return { status: 409, body: { ok: false, code: 'step_conflict', faultId: 'ls-8' } };
    }
    const added = Math.min(amount, 15 - this.workDone);
    this.workDone += added;
    this.appliedOps.add(opId);
    let notice: Record<string, unknown> | null = null;
    if (this.workDone >= 15) {
      this.completed = true;
      this.seq += 1;
      notice = {
        seq: this.seq,
        ringKey: this.ringKey,
        faultId: 'ls-8',
        faultKind: 'light-segment',
        completedAt: Date.now(),
        repaired: ['ls-8'],
      };
      this.pushEvent('repairComplete', notice, this.seq);
    } else {
      this.pushEvent('repairProgress', {
        ringKey: this.ringKey,
        faultId: 'ls-8',
        workDone: this.workDone,
        workNeeded: 15,
      });
    }
    return {
      status: 201,
      body: {
        ok: true,
        faultId: 'ls-8',
        workAdded: added,
        workDone: this.workDone,
        workNeeded: 15,
        completed: this.completed,
        justCompleted: this.completed,
        repaired: this.completed ? ['ls-8'] : [],
        notice,
      },
    };
  }

  createFetch(role: 'member' | 'spectator'): typeof fetch {
    return async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      const hdrs = new Headers(init?.headers);
      expect(hdrs.get('x-arcward-ring-spec')).toBe(this.specHeader);

      if (url.endsWith('/repairs')) {
        return Response.json({
          version: 1,
          ring: { name: 'sill-weir', ringKey: this.ringKey },
          repaired: this.completed ? ['ls-8'] : [],
          faults: [
            { id: 'ls-8', workNeeded: 15, workDone: this.workDone, completed: this.completed },
          ],
          latestSeq: this.seq,
        });
      }
      if (url.includes('/events')) {
        let streamCtrl!: ReadableStreamDefaultController<Uint8Array>;
        const stream = new ReadableStream<Uint8Array>({
          start: (c) => {
            streamCtrl = c;
            this.streams.add(c);
            c.enqueue(
              this.enc.encode(
                `id: ${this.seq}\nevent: snapshot\ndata: ${JSON.stringify({
                  ringKey: this.ringKey,
                  repaired: this.completed ? ['ls-8'] : [],
                  faults: [
                    {
                      id: 'ls-8',
                      workNeeded: 15,
                      workDone: this.workDone,
                      completed: this.completed,
                    },
                  ],
                  latestSeq: this.seq,
                })}\n\n`,
              ),
            );
          },
          cancel: () => {
            this.streams.delete(streamCtrl);
          },
        });
        init?.signal?.addEventListener('abort', () => {
          this.streams.delete(streamCtrl);
        });
        return new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      if (url.endsWith('/work') && method === 'POST') {
        if (role === 'spectator') {
          return Response.json(
            { ok: false, code: 'read_only', error: 'membership required' },
            { status: 403 },
          );
        }
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          clientOpId: string;
          stepIndex: number;
          amount: number;
        };
        const reply = this.applyWork(body.clientOpId, body.stepIndex, body.amount);
        return Response.json(reply.body, { status: reply.status });
      }
      throw new Error(`unexpected ${url}`);
    };
  }

  closeAll(): void {
    for (const c of this.streams) {
      try {
        c.close();
      } catch {
        // Ignore already closed streams.
      }
    }
    this.streams.clear();
  }
}

async function waitFor(check: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('timed out waiting for shared condition');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('water-house shared /w/ bridge browser proof (#6768)', () => {
  it('syncs two-player progression, lights sky/shutter across regions via SSE, supports read-only 403 spectator, and persists across reload without localStorage', async () => {
    const spec = sillWeirSpec();
    const server = new MockSharedServer(spec);
    cleanups.push(() => server.closeAll());

    const cuesB: unknown[] = [];
    const onCue = (ev: Event) => cuesB.push((ev as CustomEvent).detail);
    document.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, onCue);
    cleanups.push(() => document.removeEventListener(AUDIO_CAPTIONS_CUE_EVENT, onCue));

    // Client B starts across the ring (> 2 km away, another region) as a read-only spectator.
    const hB = makeHarness(spec, true);
    hB.moveTo(siteDoorPos(spec, 4_000));
    const ctrlB = attachRingRepairs(hB.app, {
      storage: hB.storage,
      contextFor: ringContext,
      sharedBridgeOptions: { fetchFn: server.createFetch('spectator') },
    });
    cleanups.push(() => ctrlB.stop());

    // Wait for B's authoritative bridge connect; B is 4 km away so card stays hidden, zero localStorage written.
    await waitFor(() => hB.renderSent.some((m) => m.type === 'setWaterHouseSite'));
    expect(hB.storageMap.size).toBe(0);

    // Move Client B into doorway to verify read-only 403 handling on work attempt.
    hB.moveTo(siteDoorPos(spec, 4.6));
    const card = () => document.querySelector<HTMLElement>('.aw-water-house');
    await waitFor(() => card()?.hidden === false);
    expect(card()?.dataset.shared).toBe('true');

    const workBtn = card()?.querySelector<HTMLButtonElement>('button[data-action="wh-work"]');
    expect(workBtn?.hidden).toBe(false);
    workBtn?.click();
    await waitFor(() => card()?.dataset.readOnly === 'true');
    expect(workBtn?.textContent).toBe('Read-only spectator');
    expect(workBtn?.getAttribute('aria-disabled')).toBe('true');
    expect(server.workDone).toBe(0);

    // Move B out to another region (> 2 km away) while external member A advances steps 0..3 cleanly.
    hB.moveTo(siteDoorPos(spec, 6_000));
    expect(server.applyWork('member-a-0', 0, 4).status).toBe(201);
    expect(server.applyWork('member-a-1', 1, 4).status).toBe(201);
    expect(server.applyWork('member-a-2', 2, 4).status).toBe(201);
    expect(server.applyWork('member-a-3', 3, 3).status).toBe(201);

    // Client B receives cross-region completion SSE -> opens shutter, lights sky segment #9, fires cue ONCE.
    await waitFor(() =>
      hB.renderSent.some(
        (m) =>
          m.type === 'setWaterHouseSite' &&
          Boolean((m.site as { completed?: boolean } | null)?.completed),
      ),
    );
    expect(
      hB.simSent.some((m) => m.type === 'repairArtificialSegment' && m.segmentIndex === 8),
    ).toBe(true);
    expect(
      hB.renderSent.some(
        (m) => m.type === 'setArtificialRepairs' && (m.repairedMask as number) !== 0,
      ),
    ).toBe(true);
    expect(cuesB).toHaveLength(1);
    ctrlB.stop();

    // Fresh Client A reload hydrates completed shutter + sky immediately with ZERO spurious completion cue!
    const hReload = makeHarness(spec, true);
    hReload.moveTo(siteDoorPos(spec, 4.6));
    const cuesReload: unknown[] = [];
    const onReloadCue = (ev: Event) => cuesReload.push((ev as CustomEvent).detail);
    document.removeEventListener(AUDIO_CAPTIONS_CUE_EVENT, onCue);
    document.addEventListener(AUDIO_CAPTIONS_CUE_EVENT, onReloadCue);
    cleanups.push(() => document.removeEventListener(AUDIO_CAPTIONS_CUE_EVENT, onReloadCue));

    const ctrlReload = attachRingRepairs(hReload.app, {
      storage: hReload.storage,
      contextFor: ringContext,
      sharedBridgeOptions: { fetchFn: server.createFetch('member') },
    });
    cleanups.push(() => ctrlReload.stop());

    await waitFor(() =>
      hReload.renderSent.some(
        (m) =>
          m.type === 'setWaterHouseSite' &&
          Boolean((m.site as { completed?: boolean } | null)?.completed),
      ),
    );
    expect(card()?.dataset.phase).toBe('revisiting');
    expect(cuesReload).toHaveLength(0);
    expect(hReload.storageMap.size).toBe(0);
  });
});
