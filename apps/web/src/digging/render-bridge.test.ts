// Deterministic unit and measureBudget tests for `apps/web/src/digging/render-bridge.ts`.
import type { RenderPass, WorkerScope } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  attachDiggingRenderBridge,
  createDiggingRenderSender,
  DIGGING_BRIDGE_MAX_CACHED_CHUNKS,
  type DiggingDensityChunkPayload,
  type DiggingDensityViewLike,
  isDiggingRenderPortMessage,
  type TerrainDigCutoutRect,
} from './render-bridge.ts';

class FakeScope extends EventTarget {}

async function sendAndWaitPortMessages(
  port: MessagePort,
  expectedCount: number,
  emit: () => void,
): Promise<void> {
  let delivered = 0;
  const onMessage = (): void => {
    delivered++;
  };
  port.addEventListener('message', onMessage);
  try {
    emit();
    await vi.waitFor(() => expect(delivered).toBeGreaterThanOrEqual(expectedCount), {
      interval: 1,
      timeout: 5_000,
    });
  } finally {
    port.removeEventListener('message', onMessage);
  }
}

function makeChunkPayload(
  key = '0:0:0',
  cs = 0,
  cu = 0,
  ch = 0,
  size = 4,
): DiggingDensityChunkPayload {
  const len = size * size * size;
  const sdf = new Int8Array(len);
  const material = new Uint8Array(len);
  sdf[0] = -42;
  sdf[len - 1] = 42;
  material.fill(3);
  return {
    key,
    origin: { ts0: 0, s: cs * 16, u: cu * 16, h: ch * 16 },
    size,
    pad: 1,
    voxelSizeM: 1,
    positiveIsSolid: true,
    foundationMaterialId: 5,
    sdf,
    material,
  };
}

describe('digging render-bridge (#516)', () => {
  it('validates port handoff messages, syncs density chunks & removals, replays onPasses, and clears on ring swap', async () => {
    const specA = ringSpecFromName('amber-reach').spec;
    const specB = ringSpecFromName('pale-ash').spec;
    const rkA = ringKey(specA);
    const rkB = ringKey(specB);

    const channel = new MessageChannel();
    expect(
      isDiggingRenderPortMessage({ __arcwardDiggingRenderPort: true, port: channel.port2 }),
    ).toBe(true);
    expect(isDiggingRenderPortMessage({ __arcwardDiggingRenderPort: false })).toBe(false);
    expect(isDiggingRenderPortMessage(null)).toBe(false);

    const scope = new FakeScope();
    const hooks = attachDiggingRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardDiggingRenderPort: true, port: channel.port2 },
      }),
    );

    const enqueued: Array<{ key: string; chunk: DiggingDensityViewLike }> = [];
    const removed: string[] = [];
    const seamStates: boolean[] = [];
    let clears = 0;

    const mockPass = {
      name: 'digging',
      order: 205,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      enqueueDensityChunk(key: string, _origin: unknown, chunk: DiggingDensityViewLike) {
        enqueued.push({ key, chunk });
      },
      removeChunk(key: string) {
        removed.push(key);
        return true;
      },
      setDebugSeamOverlay(enabled: boolean) {
        seamStates.push(enabled);
      },
      clearChunks() {
        clears++;
      },
    } as unknown as RenderPass;

    // Queue edits & seam overlay BEFORE onPasses arrives; replay must preserve them.
    const sender = createDiggingRenderSender(channel.port1);
    const localChunk = makeChunkPayload('0:0:0', 0, 0, 0, 4);
    await sendAndWaitPortMessages(channel.port2, 2, () => {
      sender.setDebugSeamOverlay(true, rkA);
      sender.syncChunks(rkA, [localChunk], []);
    });
    // Slicing ensures sender does not neuter the caller's input buffers on transfer.
    expect(localChunk.sdf.length).toBe(64);

    hooks.onPasses?.([mockPass], specA);
    expect(seamStates.at(-1)).toBe(true);
    expect(enqueued.length).toBe(1);
    expect(enqueued[0]?.key).toBe('0:0:0');
    expect(enqueued[0]?.chunk.sdf[0]).toBe(-42);
    expect(enqueued[0]?.chunk.foundationMaterialId).toBe(5);

    // Removals remove cached chunks and forward to DiggingPass.removeChunk.
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.syncChunks(rkA, [], ['0:0:0']);
    });
    expect(removed).toContain('0:0:0');

    // Device recovery re-calling onPasses must not replay removed chunks.
    const countBeforeRecovery = enqueued.length;
    hooks.onPasses?.([mockPass], specA);
    expect(enqueued.length).toBe(countBeforeRecovery);

    // Mismatched ring batch is ignored safely while specA is active.
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.syncChunks(rkB, [makeChunkPayload('9:0:0', 9, 0, 0, 4)], []);
    });
    expect(enqueued.some((e) => e.key === '9:0:0')).toBe(false);

    // Switching ring clears cached & pass state cleanly.
    const clearsBeforeSwap = clears;
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.syncChunks(rkA, [makeChunkPayload('1:0:0', 1, 0, 0, 4)], []);
    });
    hooks.onRing?.(specB);
    expect(clears).toBeGreaterThan(clearsBeforeSwap);

    // Subsequent onPasses on specB has nothing cached from specA.
    const beforeSpecB = enqueued.length;
    hooks.onPasses?.([mockPass], specB);
    expect(enqueued.length).toBe(beforeSpecB);

    sender.close();
    channel.port2.close();
  });

  it('filters malformed payloads, enforces cache bound, and supports queueVolumeChunk passes', async () => {
    const spec = ringSpecFromName('amber-reach').spec;
    const rk = ringKey(spec);
    const channel = new MessageChannel();
    const scope = new FakeScope();
    const hooks = attachDiggingRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardDiggingRenderPort: true, port: channel.port2 },
      }),
    );

    const calls: string[] = [];
    const altPass = {
      name: 'digging',
      order: 205,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      queueVolumeChunk(key: string) {
        calls.push(key);
      },
      removeChunk() {
        return false;
      },
      setDebugSeamOverlay() {},
    } as unknown as RenderPass;

    hooks.onPasses?.([altPass], spec);

    // Post malformed chunk directly on channel.port1 — must be dropped without throwing.
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      channel.port1.postMessage({
        type: 'syncChunks',
        ringKey: rk,
        upserts: [
          { key: '', origin: { ts0: 0, s: 0, u: 0, h: 0 }, size: 4, pad: 1, voxelSizeM: 1 },
          {
            key: 'nan-origin',
            origin: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
            size: 4,
            pad: 1,
            voxelSizeM: 1,
            positiveIsSolid: true,
            sdf: new Int8Array(64),
            material: new Uint8Array(64),
          },
          {
            key: 'short-buf',
            origin: { ts0: 0, s: 0, u: 0, h: 0 },
            size: 18,
            pad: 1,
            voxelSizeM: 1,
            positiveIsSolid: true,
            sdf: new Int8Array(4),
            material: new Uint8Array(4),
          },
        ],
        removals: [],
      });
    });
    expect(calls.length).toBe(0);

    // Push slightly over cache capacity; replay keeps most recent bounded count.
    const batch: DiggingDensityChunkPayload[] = [];
    for (let i = 0; i < DIGGING_BRIDGE_MAX_CACHED_CHUNKS + 4; i++) {
      batch.push(makeChunkPayload(`0:0:${i}`, 0, 0, i, 3));
    }
    const sender = createDiggingRenderSender(channel.port1);
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.syncChunks(rk, batch, []);
    });

    calls.length = 0;
    hooks.onPasses?.([altPass], spec);
    expect(calls.length).toBe(DIGGING_BRIDGE_MAX_CACHED_CHUNKS);
    expect(calls[0]).toBe('0:0:4');

    sender.close();
    channel.port2.close();
  });

  it('keeps chunk slice + postMessage serialization within Rule-9 CPU budget', async () => {
    const spec = ringSpecFromName('amber-reach').spec;
    const rk = ringKey(spec);
    const channel = new MessageChannel();
    const sender = createDiggingRenderSender(channel.port1);
    const payload = makeChunkPayload('0:0:0', 0, 0, 0, 18);

    // Real budget <= 0.25 ms per 4-chunk batch; Rule-9 10x CI limit = 2.5 ms.
    const m = await measureBudget(
      () => {
        for (let i = 0; i < 10; i++) {
          sender.syncChunks(rk, [payload, payload, payload, payload], []);
        }
      },
      { rounds: 4, warmups: 1, pauseMs: 10 },
    );
    const perBatchMs = m.normalisedMs / 10;
    console.info(
      `[web-digging-render-bridge] syncChunks(4x 18^3): ${perBatchMs.toFixed(4)} ms (raw=${(m.ms / 10).toFixed(4)} ms, factor=${m.runnerFactor.toFixed(2)})`,
    );
    expect(perBatchMs).toBeLessThan(2.5);

    sender.close();
    channel.port2.close();
  });

  it('rejects null/non-array passes, prototype-inherited port messages, malformed specs, and nullish sender ports', () => {
    const scope = new EventTarget();
    const hooks = attachDiggingRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      {
        onInit() {
          throw new Error('init boom');
        },
        onRing() {
          throw new Error('ring boom');
        },
        onPasses() {
          throw new Error('passes boom');
        },
      },
    );
    const channel = new MessageChannel();

    expect(
      isDiggingRenderPortMessage(
        Object.create({ __arcwardDiggingRenderPort: true, port: channel.port2 }),
      ),
    ).toBe(false);
    expect(isDiggingRenderPortMessage([])).toBe(false);

    const spec = ringSpecFromName('amber-reach').spec;
    expect(() => hooks.onInit?.({} as never)).not.toThrow();
    expect(() => hooks.onRing?.(null as unknown as typeof spec)).not.toThrow();
    expect(() =>
      hooks.onPasses?.([null as unknown as RenderPass], null as unknown as typeof spec),
    ).not.toThrow();
    expect(() => hooks.onPasses?.('not-an-array' as unknown as RenderPass[], spec)).not.toThrow();

    const noopSender = createDiggingRenderSender(null as unknown as MessagePort);
    expect(() =>
      noopSender.syncChunks(
        ringKey(spec),
        null as unknown as DiggingDensityChunkPayload[],
        null as unknown as string[],
      ),
    ).not.toThrow();
    expect(() => noopSender.setDebugSeamOverlay(true)).not.toThrow();
    expect(() => noopSender.clear()).not.toThrow();
    expect(() => noopSender.close()).not.toThrow();

    channel.port1.close();
    channel.port2.close();
  });

  it('forwards active chunk footprints to TerrainPass.setDigCutouts, preserves early chunks across initial onRing, deduplicates stacked columns, and clears on removal/clear/ring swap', async () => {
    const specA = ringSpecFromName('amber-reach').spec;
    const specB = ringSpecFromName('pale-ash').spec;
    const rkA = ringKey(specA);

    const channel = new MessageChannel();
    const scope = new FakeScope();
    const hooks = attachDiggingRenderBridge(
      scope as unknown as Pick<WorkerScope, 'addEventListener'>,
    );
    scope.dispatchEvent(
      Object.assign(new Event('message'), {
        data: { __arcwardDiggingRenderPort: true, port: channel.port2 },
      }),
    );

    const enqueuedKeys: string[] = [];
    const cutoutSnapshots: Array<readonly TerrainDigCutoutRect[]> = [];

    const mockDigPass = {
      name: 'digging',
      order: 205,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      enqueueDensityChunk(key: string) {
        enqueuedKeys.push(key);
      },
      removeChunk() {
        return true;
      },
      setDebugSeamOverlay() {},
      clearChunks() {},
    } as unknown as RenderPass;

    const mockTerrainPass = {
      name: 'terrain',
      order: 200,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      setDigCutouts(rects: readonly TerrainDigCutoutRect[]) {
        cutoutSnapshots.push(rects.slice());
      },
    } as unknown as RenderPass;

    const sender = createDiggingRenderSender(channel.port1);

    // Send a chunk BEFORE initial onRing(specA) and onPasses — must NOT be wiped on first ring init!
    const earlyChunk = makeChunkPayload('2:3:0', 2, 3, 0, 18);
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.syncChunks(rkA, [earlyChunk], []);
    });

    hooks.onRing?.(specA);
    hooks.onPasses?.([mockTerrainPass, mockDigPass], specA);

    expect(enqueuedKeys).toEqual(['2:3:0']);
    expect(cutoutSnapshots.at(-1)).toEqual([
      {
        key: '2:3:0',
        origin: { ts0: 0, s: 32, u: 48, h: 0 },
        spanM: 16,
      },
    ]);

    // Vertically stacked chunk in the same (cs=2, cu=3) column preserves its 3D (s, u, h) cutout
    // slice; horizontally adjacent chunk (cs=3, cu=3) adds a third rect; all-solid / all-air
    // 0-crossing ghost chunks must NEVER punch empty cutouts in TerrainPass (#5781).
    const stackedChunk = makeChunkPayload('2:3:-1', 2, 3, -1, 18);
    const neighborChunk = makeChunkPayload('3:3:0', 3, 3, 0, 18);
    const allSolidGhost = makeChunkPayload('4:3:0', 4, 3, 0, 18);
    allSolidGhost.sdf.fill(64);
    const allAirGhost = makeChunkPayload('5:3:0', 5, 3, 0, 18);
    allAirGhost.sdf.fill(-64);
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.syncChunks(rkA, [stackedChunk, neighborChunk, allSolidGhost, allAirGhost], []);
    });
    expect(cutoutSnapshots.at(-1)).toHaveLength(3);
    expect(cutoutSnapshots.at(-1)?.map((r) => r.key)).toEqual(['2:3:0', '2:3:-1', '3:3:0']);
    expect(cutoutSnapshots.at(-1)?.map((r) => r.spanM)).toEqual([16, 16, 16]);

    // Removing the neighbor leaves the two stacked (2, 3) 3D vertical slices.
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.syncChunks(rkA, [], ['3:3:0']);
    });
    expect(cutoutSnapshots.at(-1)).toHaveLength(2);
    expect(cutoutSnapshots.at(-1)?.[0]?.origin.s).toBe(32);
    expect(cutoutSnapshots.at(-1)?.map((r) => r.origin.h)).toEqual([0, -16]);

    // Clear resets TerrainPass cutouts to [].
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.clear(rkA);
    });
    expect(cutoutSnapshots.at(-1)).toEqual([]);

    // Re-add then switch ring -> onRing(specB) clears TerrainPass cutouts to [].
    await sendAndWaitPortMessages(channel.port2, 1, () => {
      sender.syncChunks(rkA, [earlyChunk], []);
    });
    expect(cutoutSnapshots.at(-1)).toHaveLength(1);
    hooks.onRing?.(specB);
    expect(cutoutSnapshots.at(-1)).toEqual([]);

    sender.close();
    channel.port2.close();
  });
});
