import type { RingSpec, SidekickSnapshot, SidekickTask } from '@arcward/core';
import { ringSpecFromSeed } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import { createSidekickHandoffController } from './controller.ts';
import { createHttpHandoffTransport } from './transport.ts';
import { packAreaEditsBinary } from './wire.ts';

function makeSpec(): RingSpec {
  return ringSpecFromSeed(99n, 'handoff-browser-test').spec;
}

function makeSnapshot(): SidekickSnapshot {
  const task: SidekickTask = {
    ownerId: 'p_abcd',
    sidekick: 'p_abcd:1',
    id: 'task-1',
    commandId: 'cmd-1',
    behaviour: { kind: 'terraform', area: '@target', radiusM: 6, shape: 'flatten' },
  };
  return {
    spec: makeSpec(),
    state: {
      ownerId: 'p_abcd',
      sidekick: 'p_abcd:1',
      pose: { pos: { ts0: 0, s: 10, u: 0, h: 2 }, look: { yaw: 0, pitch: 0 } },
      mode: 'walk',
      queue: [task],
      status: 'running',
    },
    areaEdits: packAreaEditsBinary([]),
  };
}

describe('sidekick handoff browser transport & visibility/pagehide events (#4879)', () => {
  it('dispatches application/json Blob via sendBeacon on pagehide and reconciles on pageshow', async () => {
    const beaconCalls: { url: string; blobType: string; size: number }[] = [];
    const fetchCalls: { url: string; method: string }[] = [];

    let serverActive = false;
    const transport = createHttpHandoffTransport({
      sendBeaconImpl: (url, data) => {
        const blob = data as Blob;
        beaconCalls.push({ url, blobType: blob.type, size: blob.size });
        serverActive = true;
        return true;
      },
      fetchImpl: async (url, init) => {
        const method = init?.method ?? 'GET';
        fetchCalls.push({ url, method });
        if (url.endsWith('/status')) {
          return new Response(
            JSON.stringify({
              ok: true,
              empty: !serverActive,
              active: serverActive,
              lease: serverActive
                ? { holder: 'server', version: 1, ownerId: 'p_abcd', updatedAtMs: 5000 }
                : undefined,
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        if (url.endsWith('/take-back')) {
          serverActive = false;
          return new Response(
            JSON.stringify({
              ok: true,
              lease: { holder: 'client', version: 2, ownerId: 'p_abcd', updatedAtMs: 6000 },
              stopReason: 'completed',
              specSeed: '99',
              state: { ...makeSnapshot().state, queue: [], status: 'idle' },
              ops: [],
              events: [
                {
                  ownerId: 'p_abcd',
                  sidekick: 'p_abcd:1',
                  taskId: 'task-1',
                  commandId: 'cmd-1',
                  event: 'done',
                  reason: 'completed',
                },
              ],
              finalAreaEditsBase64: '',
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ ok: true, purged: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    const winTarget = new EventTarget();
    const docTarget = new EventTarget();
    const paused = vi.fn();
    const resumed = vi.fn();
    const reports: string[] = [];

    const ctrl = createSidekickHandoffController({
      worldScope: 'private',
      optInEnabled: true,
      ownerAuth: { authenticated: true, ownerId: 'p_abcd' },
      sidekick: { ownerId: 'p_abcd', sidekick: 'p_abcd:1' },
      snapshotProvider: async () => ({ ...makeSnapshot(), resolvedRefs: {} }),
      simBridge: { pauseClientRunner: paused, resumeClientRunner: resumed },
      transport,
      leaseStorage: null,
      onReport: (r) => reports.push(r.summaryLine),
    });

    ctrl.attach(winTarget, docTarget);
    expect(await ctrl.stageSnapshot()).toBe(true);

    winTarget.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    await expect.poll(() => beaconCalls.length).toBe(1);
    expect(beaconCalls[0]?.url).toBe('/_/sidekick/p_abcd%3A1/handoff');
    expect(beaconCalls[0]?.blobType).toBe('application/json');
    expect(paused).toHaveBeenCalledTimes(1);
    expect(ctrl.mode).toBe('server');

    winTarget.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    await expect.poll(() => resumed.mock.calls.length).toBe(1);
    expect(ctrl.mode).toBe('client');
    expect(fetchCalls.some((c) => c.url.endsWith('/take-back'))).toBe(true);
    expect(fetchCalls.some((c) => c.url.endsWith('/ack'))).toBe(true);
    expect(reports[0]).toContain('Finished 1 of 1 job');

    ctrl.dispose();
  });
});
