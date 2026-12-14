import { expect, it, vi } from 'vitest';
import { RegionShardDO } from '../presence-do/region-shard-do.ts';
import type { DoWebSocketLike } from '../presence-do/types.ts';
import { REGION_CHANGE_PATH, type RegionStore } from './region-notify.ts';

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
