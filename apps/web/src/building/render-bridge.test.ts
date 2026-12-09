import type { RenderPass, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  attachBuildingRenderBridge,
  type BuildingRenderBatchPayload,
  createBuildingRenderSender,
  isBuildingRenderPortMessage,
} from './render-bridge.ts';
import { type BuildingStateSnapshot, createBuildingInstanceBuffer } from './types.ts';

class FakeScope extends EventTarget {}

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
    sender.send(snap, true);
    await new Promise((r) => setTimeout(r, 20));

    hooks.onPasses?.([mockPass], specA);
    expect(reducedStates.at(-1)).toBe(true);
    expect(received.at(-1)?.count).toBe(3);
    expect(received.at(-1)?.s.length).toBe(3);
    expect(received.at(-1)?.s[2]).toBe(14);
    expect(received.at(-1)?.enclosed[0]).toBe(1);

    // Mismatched ring batch is ignored; clear zeros out pass state.
    sender.send(makeSnapshot(rkB, 2), false);
    await new Promise((r) => setTimeout(r, 20));
    expect(received.at(-1)?.ringKey).toBe(rkA);

    sender.clear(rkA);
    await new Promise((r) => setTimeout(r, 20));
    expect(received.at(-1)).toBeNull();

    // Switching ring clears any cached batch cleanly.
    sender.send(makeSnapshot(rkA, 2), false);
    await new Promise((r) => setTimeout(r, 20));
    hooks.onRing?.(specB);
    expect(received.at(-1)).toBeNull();

    sender.close();
    channel.port2.close();
  });

  it('keeps sender slice + postMessage serialization within Rule-9 CPU budget', async () => {
    const spec = ringSpecFromName('amber-reach').spec;
    const snap = makeSnapshot(ringKey(spec), 64);
    const channel = new MessageChannel();
    const sender = createBuildingRenderSender(channel.port1);

    // Real budget <= 0.15 ms/post; Rule-9 10x CI limit = 1.5 ms.
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 20; i++) sender.send(snap, false);
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );
    const perPostMs = m.normalisedMs / 20;
    console.info(
      `[web-building-render-bridge] send(64 parts): ${perPostMs.toFixed(4)} ms (raw=${(m.ms / 20).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(perPostMs).toBeLessThan(1.5);

    sender.close();
    channel.port2.close();
  });

  it('deduplicates re-bound ports, clamps short snapshot part slices, and guards nullish hooks/passes/ringKey', async () => {
    const channel = new MessageChannel();
    const sender = createBuildingRenderSender(channel.port1);
    const received: unknown[] = [];
    channel.port2.addEventListener('message', (ev) => {
      received.push(ev.data);
    });
    channel.port2.start();

    // Snapshot claiming count=5 with empty backing arrays clears instead of throwing RangeError.
    const emptyParts = {
      count: 5,
      ts0: new Int32Array(0),
      s: new Float64Array(0),
      u: new Float64Array(0),
      h: new Float32Array(0),
      yawRad: new Float32Array(0),
      partKindId: new Uint8Array(0),
      scaleX: new Float32Array(0),
      scaleY: new Float32Array(0),
      scaleZ: new Float32Array(0),
      enclosed: new Uint8Array(0),
      patina: new Float32Array(0),
      seed: new Uint32Array(0),
    };
    sender.send(
      {
        active: true,
        ringKey: 'rk-short',
        count: 5,
        parts: emptyParts,
        shelter: { sheltered: false, wallCount: 0, roofCount: 0, hasBeacon: false },
      } as unknown as Parameters<typeof sender.send>[0],
      false,
    );
    await new Promise((r) => setTimeout(r, 20));
    expect((received.at(-1) as { type?: string } | undefined)?.type).toBe('clear');

    // Re-binding the exact same port does not attach duplicate message listeners.
    let addCalls = 0;
    const fakePort = {
      addEventListener: () => {
        addCalls++;
      },
      removeEventListener: () => {},
      start: () => {},
      close: () => {},
    } as unknown as MessagePort;
    const scopeListeners: Array<(ev: MessageEvent) => void> = [];
    const hooks = attachBuildingRenderBridge(
      {
        addEventListener: ((_t: string, fn: (ev: MessageEvent) => void) => {
          scopeListeners.push(fn);
        }) as Parameters<typeof attachBuildingRenderBridge>[0]['addEventListener'],
      },
      null as unknown as Parameters<typeof attachBuildingRenderBridge>[1],
    );
    scopeListeners[0]?.({
      data: { __arcwardBuildingRenderPort: true, port: fakePort },
    } as MessageEvent);
    scopeListeners[0]?.({
      data: { __arcwardBuildingRenderPort: true, port: fakePort },
    } as MessageEvent);
    expect(addCalls).toBe(1);

    // Nullish spec/passes do not throw.
    expect(() => hooks.onRing?.(null as never)).not.toThrow();
    expect(() => hooks.onPasses?.(null as never, null as never)).not.toThrow();

    sender.close();
    channel.port2.close();
  });
});
