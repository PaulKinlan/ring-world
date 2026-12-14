import { expect, it, vi } from 'vitest';
import { RegionShardDO } from '../presence-do/region-shard-do.ts';
import type { DoWebSocketLike } from '../presence-do/types.ts';
import {
  MAX_REGION_NOTICE_CHUNKS,
  REGION_CHANGE_PATH,
  type RegionChunkCoord,
  type RegionStore,
} from './region-notify.ts';

it('limits each shard to four flushes per second and filters mixed batches before encoding', async () => {
  vi.useFakeTimers();
  try {
    const sockets: DoWebSocketLike[] = [];
    const shard = new RegionShardDO({
      acceptWebSocket: (ws) => sockets.push(ws),
      getWebSockets: () => sockets,
    });
    function viewer(hideAgents: boolean) {
      const messages: unknown[] = [];
      let attachment: unknown;
      shard.attachSocket(
        {
          serializeAttachment(value) {
            attachment = value;
          },
          deserializeAttachment: () => attachment,
          close() {},
          send(data) {
            messages.push(JSON.parse(String(data)));
          },
        },
        { authorId: `viewer-${sockets.length}`, actorKind: 'human', hideAgents },
      );
      messages.length = 0;
      return messages;
    }
    const all = viewer(false);
    const humans = viewer(true);
    const region = { rs: 17, ru: -2 };
    const change = (store: RegionStore, seq: number, agent = false) =>
      shard.fetch(
        new Request(`https://shard${REGION_CHANGE_PATH}`, {
          method: 'POST',
          body: JSON.stringify({ ...region, store, seq, agent }),
        }),
      );
    await change('ops', 1);
    for (let i = 1; i <= 4; i++) {
      const batch = [change('edits', i + 1), change('echo', i + 100, true), change('edits', i)];
      await vi.advanceTimersByTimeAsync(249);
      expect(all).toHaveLength(i);
      expect(humans).toHaveLength(i);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all(batch);
      expect(all[i]).toEqual({
        ...region,
        type: 'region_changed',
        stores: ['edits', 'echo'],
        seq: i + 100,
      });
      expect(humans[i]).toEqual({
        ...region,
        type: 'region_changed',
        stores: ['edits'],
        seq: i + 1,
      });
    }
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('coalesces validated edits chunks, enforces hideAgents filtering, bounds bursts, and rejects malformed chunks (#6138)', async () => {
  vi.useFakeTimers();
  try {
    const sockets: DoWebSocketLike[] = [];
    const shard = new RegionShardDO({
      acceptWebSocket: (ws) => sockets.push(ws),
      getWebSockets: () => sockets,
    });
    function viewer(hideAgents: boolean) {
      const messages: unknown[] = [];
      let attachment: unknown;
      shard.attachSocket(
        {
          serializeAttachment(value) {
            attachment = value;
          },
          deserializeAttachment: () => attachment,
          close() {},
          send(data) {
            messages.push(JSON.parse(String(data)));
          },
        },
        { authorId: `viewer-${sockets.length}`, actorKind: 'human', hideAgents },
      );
      messages.length = 0;
      return messages;
    }
    const all = viewer(false);
    const humans = viewer(true);
    const region = { rs: 5, ru: -3 };
    const postRaw = (body: unknown) =>
      shard.fetch(
        new Request(`https://shard${REGION_CHANGE_PATH}`, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      );
    const postEdit = (seq: number, chunk: RegionChunkCoord, agent = false) =>
      postRaw({ ...region, store: 'edits', seq, agent, chunk });

    // Strict input validation: bad chunk fields or non-edits chunk -> 400
    for (const badBody of [
      { ...region, store: 'ops', seq: 1, agent: false, chunk: { chunkX: 1, chunkY: 0, chunkZ: 0 } },
      {
        ...region,
        store: 'edits',
        seq: 1,
        agent: false,
        chunk: { chunkX: 1.5, chunkY: 0, chunkZ: 0 },
      },
      { ...region, store: 'edits', seq: 1, agent: false, chunk: { chunkX: 1, chunkY: 0 } },
      { ...region, store: 'edits', seq: 1, agent: false, chunk: [1, 0, 0] },
      {
        ...region,
        store: 'edits',
        seq: 1,
        agent: false,
        chunk: { chunkX: 1e12, chunkY: 0, chunkZ: 0 },
      },
    ]) {
      expect((await postRaw(badBody)).status).toBe(400);
    }

    // Leading-edge flush consumes the immediate window cleanly before testing trailing batching.
    expect((await postEdit(1, { chunkX: 3, chunkY: 0, chunkZ: -4 })).status).toBe(204);
    expect(all).toEqual([
      {
        ...region,
        type: 'region_changed',
        stores: ['edits'],
        seq: 1,
        chunks: [{ chunkX: 3, chunkY: 0, chunkZ: -4 }],
      },
    ]);
    expect(humans).toEqual(all);

    // Trailing batch deduplicates human adjacent chunks and keeps agent-only chunk hidden from humans.
    const batch = [
      postEdit(2, { chunkX: 3, chunkY: 0, chunkZ: -4 }, false),
      postEdit(3, { chunkX: 4, chunkY: 0, chunkZ: -4 }, false),
      postEdit(4, { chunkX: 3, chunkY: 0, chunkZ: -4 }, false),
      postEdit(5, { chunkX: 5, chunkY: 0, chunkZ: -4 }, true),
    ];
    await vi.advanceTimersByTimeAsync(250);
    await Promise.all(batch);
    expect(all[1]).toEqual({
      ...region,
      type: 'region_changed',
      stores: ['edits'],
      seq: 5,
      chunks: [
        { chunkX: 3, chunkY: 0, chunkZ: -4 },
        { chunkX: 4, chunkY: 0, chunkZ: -4 },
        { chunkX: 5, chunkY: 0, chunkZ: -4 },
      ],
    });
    expect(humans[1]).toEqual({
      ...region,
      type: 'region_changed',
      stores: ['edits'],
      seq: 4,
      chunks: [
        { chunkX: 3, chunkY: 0, chunkZ: -4 },
        { chunkX: 4, chunkY: 0, chunkZ: -4 },
      ],
    });

    // Agent-only edit burst delivers zero notices to hideAgents viewers.
    await vi.advanceTimersByTimeAsync(250);
    expect((await postEdit(6, { chunkX: 6, chunkY: 0, chunkZ: -4 }, true)).status).toBe(204);
    expect(all).toHaveLength(3);
    expect(humans).toHaveLength(2);

    // Overflowing burst (> MAX_REGION_NOTICE_CHUNKS) caps chunks array and marks chunksTruncated.
    const overflowReqs: Promise<Response>[] = [];
    for (let i = 0; i < MAX_REGION_NOTICE_CHUNKS + 2; i++) {
      overflowReqs.push(postEdit(10 + i, { chunkX: i, chunkY: 0, chunkZ: -4 }, false));
    }
    await vi.advanceTimersByTimeAsync(250);
    await Promise.all(overflowReqs);
    const overflowMsg = all[3] as { chunks: RegionChunkCoord[]; chunksTruncated?: boolean };
    expect(overflowMsg.chunks).toHaveLength(MAX_REGION_NOTICE_CHUNKS);
    expect(overflowMsg.chunksTruncated).toBe(true);

    // Subsequent window resets chunksTruncated cleanly.
    await vi.advanceTimersByTimeAsync(250);
    expect((await postEdit(100, { chunkX: 9, chunkY: 0, chunkZ: -4 }, false)).status).toBe(204);
    expect(all[4]).toEqual({
      ...region,
      type: 'region_changed',
      stores: ['edits'],
      seq: 100,
      chunks: [{ chunkX: 9, chunkY: 0, chunkZ: -4 }],
    });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
