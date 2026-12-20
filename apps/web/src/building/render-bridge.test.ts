import type { RenderPass, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  attachBuildingRenderBridge,
  type BuildingRenderBatchPayload,
  createBuildingRenderSender,
  isBuildingRenderPortMessage,
} from './render-bridge.ts';
import { type BuildingStateSnapshot, createBuildingInstanceBuffer } from './types.ts';

class FakeScope extends EventTarget {}

async function sendAndWaitPortMessage(port: MessagePort, emit: () => void): Promise<void> {
  let delivered = false;
  const onMessage = (): void => {
    delivered = true;
  };
  port.addEventListener('message', onMessage, { once: true });
  try {
    emit();
    await vi.waitFor(() => expect(delivered).toBe(true), { interval: 1, timeout: 5_000 });
  } finally {
    port.removeEventListener('message', onMessage);
  }
}

function makeSnapshot(rk: string, count: number): BuildingStateSnapshot {
  const parts = createBuildingInstanceBuffer(Math.max(4, count));
  parts.count = count;
  for (let i = 0; i < count; i++) {
    parts.ts0[i] = 0;
    parts.s[i] = 10 + i * 2;
    parts.u[i] = i;
    parts.h[i] = 10;
    parts.yawRad[i] = 0.5;
    parts.partKindId[i] = i % 5;
    parts.scaleX[i] = 1;
    parts.scaleY[i] = 1;
    parts.scaleZ[i] = 1;
    parts.enclosed[i] = 1;
    parts.patina[i] = 0.25;
    parts.seed[i] = 100 + i;
  }
  return {
    active: true,
    ringKey: rk,
    count,
    enclosedShelter: {
      sheltered: count >= 4,
      shelterCenter: count >= 4 ? { ts0: 0, s: 12, u: 0, h: 10 } : null,
      radiusM: 4,
      wallCount: count,
      roofCount: count >= 4 ? 1 : 0,
    },
    parts,
  };
}

describe('building render-bridge (#1717)', () => {
  it('transfers compact SoA shelter slices over MessagePort, replays onPasses, and clears on empty/ring swap', async () => {
    const specA = ringSpecFromName('amber-reach').spec;
    const specB = ringSpecFromName('pale-ash').spec;
    const rkA = ringKey(specA);
    const rkB = ringKey(specB);

    const channel = new MessageChannel();
    expect(
      isBuildingRenderPortMessage({ __arcwardBuildingRenderPort: true, port: channel.port2 }),
    ).toBe(true);
    expect(isBuildingRenderPortMessage({ __arcwardBuildingRenderPort: false })).toBe(false);

    const scope = new FakeScope();
    const hooks = attachBuildingRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardBuildingRenderPort: true, port: channel.port2 },
      }),
    );

    const received: Array<BuildingRenderBatchPayload | null> = [];
    const reducedStates: boolean[] = [];
    const mockPass = {
      name: 'building',
      order: 212,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      setBuildingBatch(b: BuildingRenderBatchPayload | null) {
        received.push(b);
      },
      setReducedMotion(r: boolean) {
        reducedStates.push(r);
      },
    } as unknown as RenderPass;

    // Buffer batch sent BEFORE onPasses arrives, then replay on registration.
    const sender = createBuildingRenderSender(channel.port1);
    const snap = makeSnapshot(rkA, 3);
    snap.parts.mat?.set([1, 2, 0]);
    const ownership = new Uint8Array([1, 0, 1, 1]);
    await sendAndWaitPortMessage(channel.port2, () => {
      sender.send(snap, true, ownership);
      ownership.fill(0);
      snap.parts.mat?.fill(0);
    });

    hooks.onPasses?.([mockPass], specA);
    expect(reducedStates.at(-1)).toBe(true);
    expect(received.at(-1)?.count).toBe(3);
    expect(received.at(-1)?.ownedByLocal).toEqual(new Uint8Array([1, 0, 1]));
    expect(received.at(-1)?.mat).toEqual(new Uint8Array([1, 2, 0]));
    expect(received.at(-1)?.s.length).toBe(3);
    expect(received.at(-1)?.s[2]).toBe(14);
    expect(received.at(-1)?.enclosed[0]).toBe(1);

    // Mismatched ring batch is ignored; clear zeros out pass state.
    await sendAndWaitPortMessage(channel.port2, () => {
      sender.send(makeSnapshot(rkB, 2), false);
    });
    expect(received.at(-1)?.ringKey).toBe(rkA);

    sender.clear(rkA);
    await vi.waitFor(() => expect(received.at(-1)).toBeNull(), { interval: 1 });

    // Switching ring clears any cached batch cleanly.
    sender.send(makeSnapshot(rkA, 2), false);
    await vi.waitFor(() => expect(received.at(-1)?.count).toBe(2), { interval: 1 });
    hooks.onRing?.(specB);
    expect(received.at(-1)).toBeNull();

    // Carries per-instance preview buffer when present on snapshot.parts (#4839).
    const previewSnap = makeSnapshot(rkB, 3);
    const previewArr = new Uint8Array([0, 1, 2]);
    await sendAndWaitPortMessage(channel.port2, () => {
      sender.send(
        {
          ...previewSnap,
          parts: { ...previewSnap.parts, preview: previewArr } as typeof previewSnap.parts,
        },
        false,
      );
    });
    expect(Array.from(received.at(-1)?.preview ?? [])).toEqual([0, 1, 2]);

    sender.close();
    channel.port2.close();
  });

  it('keeps sender slice + postMessage serialization within Rule-9 CPU budget', async () => {
    const spec = ringSpecFromName('amber-reach').spec;
    const snap = makeSnapshot(ringKey(spec), 64);
    const ownership = new Uint8Array(64).fill(1);
    const channel = new MessageChannel();
    const sender = createBuildingRenderSender(channel.port1);

    // Real budget <= 0.15 ms/post; Rule-9 10x CI limit = 1.5 ms.
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 20; i++) sender.send(snap, false, ownership);
      },
      { rounds: 4, warmups: 1, pauseMs: 5 },
    );
    const perPostMs = m.normalisedMs / 20;
    console.info(
      `[web-building-render-bridge] send(64 parts): ${perPostMs.toFixed(4)} ms (raw=${(m.ms / 20).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(perPostMs).toBeLessThan(1.5);

    sender.close();
    channel.port2.close();
  });

  it('deduplicates port re-binds, rejects malformed batches, and replays state across device recovery', async () => {
    const specA = ringSpecFromName('amber-reach').spec;
    const rkA = ringKey(specA);
    const scope = new FakeScope();
    const hooks = attachBuildingRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );

    let addListenerCalls = 0;
    const messageHandlers: Array<(ev: MessageEvent) => void> = [];
    const fakePort = {
      addEventListener(_t: string, fn: (ev: MessageEvent) => void) {
        addListenerCalls++;
        messageHandlers.push(fn);
      },
      removeEventListener() {},
      start() {},
      close() {},
    } as unknown as MessagePort;

    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardBuildingRenderPort: true, port: fakePort },
      }),
    );
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardBuildingRenderPort: true, port: fakePort },
      }),
    );
    expect(addListenerCalls).toBe(1);

    const received: Array<BuildingRenderBatchPayload | null> = [];
    const mockPass = {
      name: 'building',
      order: 212,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      setBuildingBatch(b: BuildingRenderBatchPayload | null) {
        received.push(b);
      },
    } as unknown as RenderPass;

    hooks.onPasses?.([mockPass], specA);

    // Corrupted setBatch (length mismatch / NaN count) must be ignored cleanly.
    for (const h of messageHandlers) {
      h({
        data: {
          type: 'setBatch',
          ringKey: rkA,
          reducedMotion: false,
          batch: { count: 4, ts0: new Int32Array(1) },
        },
      } as MessageEvent);
    }
    expect(received.at(-1)).toBeNull();

    // Valid batch survives worker device recovery (second onPasses invocation).
    const snap = makeSnapshot(rkA, 2);
    for (const h of messageHandlers) {
      h({
        data: {
          type: 'setBatch',
          ringKey: rkA,
          reducedMotion: true,
          batch: { ...snap.parts, count: 2, ringKey: rkA },
        },
      } as MessageEvent);
    }
    expect(received.at(-1)?.count).toBe(2);

    received.length = 0;
    hooks.onPasses?.([mockPass], specA);
    expect(received.at(-1)?.count).toBe(2);

    // Reject spoofed non-TypedArray batch objects, prototype-inherited port handoffs, and malformed RingSpec hooks.
    expect(
      isBuildingRenderPortMessage(
        Object.create({ __arcwardBuildingRenderPort: true, port: fakePort }),
      ),
    ).toBe(false);
    expect(isBuildingRenderPortMessage([])).toBe(false);

    const spoofVec = { length: 10 };
    received.length = 0;
    for (const h of messageHandlers) {
      h({
        data: {
          type: 'setBatch',
          ringKey: rkA,
          reducedMotion: false,
          batch: {
            count: 2,
            ts0: spoofVec,
            s: spoofVec,
            u: spoofVec,
            h: spoofVec,
            yawRad: spoofVec,
            partKindId: spoofVec,
            scaleX: spoofVec,
            scaleY: spoofVec,
            scaleZ: spoofVec,
            enclosed: spoofVec,
            patina: spoofVec,
            seed: spoofVec,
          },
        },
      } as MessageEvent);
    }
    expect(received).toEqual([]);
    // Corrupted short or non-TypedArray preview arrays must also be rejected.
    for (const badPreview of [new Uint8Array(1), { length: 10 }]) {
      for (const h of messageHandlers) {
        h({
          data: {
            type: 'setBatch',
            ringKey: rkA,
            reducedMotion: false,
            batch: { ...snap.parts, count: 2, ringKey: rkA, preview: badPreview },
          },
        } as MessageEvent);
      }
    }
    expect(received).toEqual([]);
    expect(() => hooks.onRing?.(null as unknown as typeof specA)).not.toThrow();
    expect(() =>
      hooks.onPasses?.(null as unknown as RenderPass[], null as unknown as typeof specA),
    ).not.toThrow();
    expect(() => hooks.onPasses?.([null as unknown as RenderPass, mockPass], specA)).not.toThrow();

    // Nullish port and malformed snapshot.parts degrade cleanly without throwing.
    const noopSender = createBuildingRenderSender(null as unknown as MessagePort);
    expect(() => noopSender.send(snap)).not.toThrow();
    expect(() => noopSender.clear()).not.toThrow();
    expect(() => noopSender.close()).not.toThrow();

    const posted: unknown[] = [];
    const safeSender = createBuildingRenderSender({
      postMessage(msg: unknown) {
        posted.push(msg);
      },
      close() {},
    } as unknown as MessagePort);
    expect(() =>
      safeSender.send({
        ...snap,
        parts: null as unknown as BuildingStateSnapshot['parts'],
      }),
    ).not.toThrow();
    expect(posted.at(-1)).toEqual({ type: 'clear', ringKey: rkA });
  });
});
