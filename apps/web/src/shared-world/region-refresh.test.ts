import { afterEach, expect, it, vi } from 'vitest';
import { createSharedEchoStonesClient } from '../echo-stones/remote.ts';
import { createLivePresenceClient } from '../live-presence/client.ts';
import { createPortNetWorkerHost } from '../live-presence/net-worker-host.ts';
import { startNetWorker } from '../live-presence/net-worker-runtime.ts';
import { createSharedEditsClient } from '../shared-edits/client.ts';
import { createSharedWorldSyncClient } from './client.ts';
import { regionRefresh } from './region-refresh.ts';

const shared = {
  ringKey: 'amber',
  circumferenceM: 262144,
  sharedMode: true,
  origin: 'https://arcward.app',
};
const pos = { ts0: 0, s: 512, u: 512, h: 64 };
const region = { ringKey: shared.ringKey, rs: 0, ru: 0 };
const notice = {
  ...region,
  type: 'region_changed',
  stores: ['ops', 'edits', 'echo'],
  seq: 99,
} as const;

function setup(sharedMode = true) {
  vi.useFakeTimers();
  const urls: URL[] = [];
  const fetchFn: typeof fetch = async (input) => {
    urls.push(new URL(String(input)));
    return Response.json({ ...region, since: 0, nextSeq: 7, ops: [], stones: [], hasMore: false });
  };
  const opts = { ...shared, sharedMode, fetchFn, useWorker: false };
  const ops = createSharedWorldSyncClient(opts);
  const edits = createSharedEditsClient(opts);
  const echo = createSharedEchoStonesClient(opts);
  for (const client of [ops, edits, echo]) {
    client.setPosition(pos);
    client.start();
  }
  return {
    urls,
    ops,
    stop() {
      ops.stop();
      edits.stop();
      echo.stop();
    },
  };
}

afterEach(() => vi.useRealTimers());

it('coalesces named stores for 250 ms and uses the read cursor, never the push seq', async () => {
  const { urls, stop } = setup();
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(urls.splice(0)).toHaveLength(3);
    regionRefresh.receive({ ...notice, stores: ['ops', 'echo'] });
    await vi.advanceTimersByTimeAsync(200);
    regionRefresh.receive(notice);
    regionRefresh.receive({ ...notice, rs: 2 });
    regionRefresh.receive({ ...notice, ringKey: 'other' });
    await vi.advanceTimersByTimeAsync(49);
    expect(urls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(urls.map((u) => u.pathname.split('/')[4]).sort()).toEqual([
      'echo-stones',
      'edits',
      'region',
    ]);
    for (const url of urls) {
      // Initial edits snapshot is chunk-local, so it cannot advance the region cursor.
      expect(url.searchParams.get('since')).toBe(url.pathname.includes('/edits/') ? '0' : '7');
    }
    await vi.advanceTimersByTimeAsync(300);
    expect(urls).toHaveLength(3);
  } finally {
    stop();
  }
});

it('does not poll a connected shard; falls back 60 s after disconnect and cancels pending work', async () => {
  const { urls, stop } = setup();
  try {
    regionRefresh.receive({ ...region, type: 'link', open: true });
    await vi.advanceTimersByTimeAsync(1000);
    urls.length = 0;
    await vi.advanceTimersByTimeAsync(60000);
    expect(urls).toHaveLength(0);
    regionRefresh.receive({ ...region, type: 'link', open: false });
    await vi.advanceTimersByTimeAsync(59999);
    expect(urls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(urls).toHaveLength(3);
    regionRefresh.receive(notice);
  } finally {
    stop();
  }
  await vi.advanceTimersByTimeAsync(61000);
  expect(urls).toHaveLength(3);
});

it('targets only the named store on a wrapped diagonal neighbour and drops retired targets', async () => {
  const { urls, ops, stop } = setup();
  try {
    ops.setPosition({ ...pos, s: 5, u: 5 });
    await vi.advanceTimersByTimeAsync(0);
    urls.length = 0;
    const diagonal = { ...notice, rs: 127, ru: -1, stores: ['ops'] } as const;
    regionRefresh.receive(diagonal);
    await vi.advanceTimersByTimeAsync(250);
    expect(urls.map((u) => u.pathname)).toEqual(['/_/w/amber/region/127/-1']);
    regionRefresh.receive(diagonal);
    ops.setPosition(pos);
    await vi.advanceTimersByTimeAsync(250);
    expect(urls).toHaveLength(1);
  } finally {
    stop();
  }
});

it('serializes a burst during a slow fetch into one trailing read', async () => {
  vi.useFakeTimers();
  const pull = vi.fn(
    () => new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 700)),
  );
  const off = regionRefresh.register({
    store: 'ops',
    interval: 60000,
    ring: () => shared.ringKey,
    targets: () => [region],
    pull,
  });
  try {
    for (let i = 0; i < 3; i++) {
      regionRefresh.receive(notice);
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(pull).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(50);
    expect(pull).toHaveBeenCalledTimes(2);
  } finally {
    off();
  }
});

it('keeps /r/ silent even on a matching notice', async () => {
  const { urls, stop } = setup(false);
  try {
    regionRefresh.receive(notice);
    await vi.advanceTimersByTimeAsync(120000);
    expect(urls).toHaveLength(0);
  } finally {
    stop();
  }
});

it('limits sustained edit bursts to one read per 250 ms even when reads finish immediately', async () => {
  const { urls, stop } = setup();
  const changed = { ...notice, stores: ['edits'] } as const;
  try {
    await vi.advanceTimersByTimeAsync(0);
    urls.length = 0;
    regionRefresh.receive(changed);
    for (let count = 1; count <= 3; count++) {
      regionRefresh.receive(changed);
      await vi.advanceTimersByTimeAsync(249);
      expect(urls).toHaveLength(count);
      regionRefresh.receive(changed);
      await vi.advanceTimersByTimeAsync(1);
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(urls).toHaveLength(4);
    expect(urls.every((url) => url.pathname.endsWith('/edits/region/0/0'))).toBe(true);
  } finally {
    stop();
  }
});

it('starts a lone neighbour edit immediately and coalesces later commits behind that read', async () => {
  vi.useFakeTimers();
  const calls: URL[] = [];
  let finish!: (response: Response) => void;
  const first = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const edits = createSharedEditsClient({
    ...shared,
    fetchFn: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.includes('/region/')) {
        calls.push(url);
        if (calls.length === 1) return first;
      }
      return Response.json({ ops: [], nextSeq: 12 });
    },
  });
  const changed = { ...notice, ru: -1, stores: ['edits'] } as const;
  try {
    edits.setPosition({ ...pos, u: 12 });
    edits.start();
    regionRefresh.receive(changed);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    regionRefresh.receive(changed);
    await vi.advanceTimersByTimeAsync(249);
    regionRefresh.receive(changed);
    await vi.advanceTimersByTimeAsync(51);
    expect(calls).toHaveLength(1);
    finish(Response.json({ ops: [], nextSeq: 7 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((u) => u.searchParams.get('since'))).toEqual(['0', '7']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
  } finally {
    edits.stop();
  }
});

it('reads neighbour edit deltas by region and drains a bounded page before going idle', async () => {
  vi.useFakeTimers();
  const calls: URL[] = [];
  const edits = createSharedEditsClient({
    ...shared,
    hideAgents: true,
    fetchFn: async (input) => {
      const url = new URL(String(input));
      calls.push(url);
      return Response.json({
        ops: [],
        nextSeq: 17,
        hasMore: url.searchParams.get('since') === '0',
      });
    },
  });
  try {
    edits.setPosition({ ...pos, u: 12 });
    edits.start();
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;
    regionRefresh.receive({ ...notice, ru: -1, stores: ['edits'] });
    await vi.advanceTimersByTimeAsync(250);
    expect(calls.map((u) => u.pathname)).toEqual([
      '/_/w/amber/edits/region/0/-1',
      '/_/w/amber/edits/region/0/-1',
    ]);
    expect(calls.map((u) => u.searchParams.get('since'))).toEqual(['0', '17']);
    expect(calls.every((u) => u.searchParams.get('hideAgents') === '1')).toBe(true);
  } finally {
    edits.stop();
  }
});

it('keeps independent worker cursors for the startup chunk and regional edits', async () => {
  const urls: URL[] = [];
  const channel = new MessageChannel();
  const dispose = startNetWorker(channel.port2, {
    fetchFn: async (input) => {
      urls.push(new URL(String(input)));
      return Response.json({ ops: [], nextSeq: 12 });
    },
  });
  const host = createPortNetWorkerHost(channel.port1);
  const edits = createSharedEditsClient({ ...shared, netHost: host });
  try {
    edits.setPosition(pos);
    edits.start();
    await vi.waitFor(() => expect(urls).toHaveLength(1));
    regionRefresh.receive({ ...notice, stores: ['edits'] });
    await vi.waitFor(() => expect(urls).toHaveLength(2));
    regionRefresh.receive({ ...notice, stores: ['edits'] });
    await vi.waitFor(() => expect(urls).toHaveLength(3));
    await edits.pullChunk({ chunkX: 16, chunkY: 2, chunkZ: 16 });
    expect(urls.map((u) => u.pathname)).toEqual([
      '/_/w/amber/edits/16/2/16',
      '/_/w/amber/edits/region/0/0',
      '/_/w/amber/edits/region/0/0',
      '/_/w/amber/edits/16/2/16',
    ]);
    expect(urls.map((u) => u.searchParams.get('since'))).toEqual(['0', '0', '12', '12']);
  } finally {
    edits.stop();
    host.release();
    dispose();
    channel.port2.close();
  }
});

it.each(['ops', 'edits', 'echo'] as const)(
  'retries the last %s notice after Retry-After on an open socket',
  async (store) => {
    vi.useFakeTimers();
    let fail = false;
    const urls: URL[] = [];
    const opts = {
      ...shared,
      useWorker: false,
      fetchFn: async (input: RequestInfo | URL) => {
        urls.push(new URL(String(input)));
        if (fail) {
          fail = false;
          return new Response(null, { status: 503, headers: { 'Retry-After': '4' } });
        }
        return Response.json({ ...region, ops: [], stones: [], since: 0, nextSeq: 5 });
      },
    };
    const client =
      store === 'ops'
        ? createSharedWorldSyncClient(opts)
        : store === 'edits'
          ? createSharedEditsClient(opts)
          : createSharedEchoStonesClient(opts);
    client.setPosition(pos);
    client.start();
    try {
      await vi.advanceTimersByTimeAsync(0);
      regionRefresh.receive({ ...region, type: 'link', open: true });
      await vi.advanceTimersByTimeAsync(500);
      urls.length = 0;
      fail = true;
      regionRefresh.receive({ ...notice, stores: [store] });
      const batchMs = store === 'edits' ? 0 : 250;
      await vi.advanceTimersByTimeAsync(batchMs + 3999);
      expect(urls).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(urls.map((url) => url.searchParams.get('since'))).toEqual(['5', '5']);
      await vi.advanceTimersByTimeAsync(125000);
      expect(urls).toHaveLength(2);
      fail = true;
      regionRefresh.receive({ ...notice, stores: [store] });
      await vi.advanceTimersByTimeAsync(250);
      client.stop();
      await vi.advanceTimersByTimeAsync(60000);
      expect(urls).toHaveLength(3);
    } finally {
      client.stop();
      regionRefresh.receive({ ...region, type: 'link', open: false });
    }
  },
);

it('yields after ten pages then drains the eleventh without a new edit', async () => {
  vi.useFakeTimers();
  const cursors: number[] = [];
  const edits = createSharedEditsClient({
    ...shared,
    fetchFn: async (input) => {
      const url = new URL(String(input));
      if (!url.pathname.includes('/region/')) return Response.json({ ops: [], nextSeq: 0 });
      const since = Number(url.searchParams.get('since'));
      cursors.push(since);
      return Response.json({ ops: [], nextSeq: since + 1, hasMore: since < 10 });
    },
  });
  edits.setPosition(pos);
  edits.start();
  try {
    regionRefresh.receive({ ...region, type: 'link', open: true });
    await vi.advanceTimersByTimeAsync(250);
    expect(cursors).toHaveLength(10);
    await vi.advanceTimersByTimeAsync(250);
    expect(cursors).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await vi.advanceTimersByTimeAsync(60000);
    expect(cursors).toHaveLength(11);
  } finally {
    edits.stop();
    regionRefresh.receive({ ...region, type: 'link', open: false });
  }
});

it('passes Retry-After, remaining backoff and page continuation through worker replies', async () => {
  let now = 1_000;
  let calls = 0;
  const channel = new MessageChannel();
  const dispose = startNetWorker(channel.port2, {
    nowMs: () => now,
    fetchFn: async () => {
      if (++calls === 1)
        return new Response(null, { status: 503, headers: { 'Retry-After': '90' } });
      return Response.json({ ops: [], nextSeq: calls, hasMore: calls === 2 });
    },
  });
  const host = createPortNetWorkerHost(channel.port1);
  const ops = createSharedWorldSyncClient({ ...shared, netHost: host, maxPagesPerPull: 1 });
  try {
    expect(await ops.pullRegion(0, 0)).toMatchObject({ retryAfterMs: 90_000 });
    now += 80_000;
    expect(await ops.pullRegion(0, 0)).toMatchObject({ retryAfterMs: 10_000 });
    expect(calls).toBe(1);
    now += 10_000;
    expect(await ops.pullRegion(0, 0)).toMatchObject({ nextSeq: 2, hasMore: true });
    expect(await ops.pullRegion(0, 0)).toEqual({ applied: 0, nextSeq: 3 });
  } finally {
    ops.stop();
    host.release();
    dispose();
    channel.port2.close();
  }
});

class Socket extends EventTarget {
  readyState = 0;
  binaryType = 'arraybuffer';
  send() {}
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}

it.each([false, true])(
  'routes only the subscribed shard to the page (worker=%s)',
  async (worker) => {
    const sockets: Socket[] = [];
    const createSocket = (url: string) => {
      const socket = new Socket();
      if (url.includes('/shard/')) sockets.push(socket);
      return socket;
    };
    const channel = new MessageChannel();
    const dispose = startNetWorker(channel.port2, { createSocket });
    const host = createPortNetWorkerHost(channel.port1);
    const presence = createLivePresenceClient({
      ...shared,
      ...(worker ? { netHost: host } : { createSocket }),
    });
    const events = vi.spyOn(regionRefresh, 'receive');
    try {
      presence.tick({ pos, yaw: 0, pitch: 0 });
      await vi.waitFor(() => expect(sockets).toHaveLength(1));
      const socket = sockets[0];
      if (!socket) throw new Error('missing shard socket');
      socket.readyState = 1;
      socket.dispatchEvent(new Event('open'));
      for (const data of [{ ...notice, ru: -1 }, { ...notice, stores: ['bad'] }, notice]) {
        socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }));
      }
      socket.close();
      await vi.waitFor(() =>
        expect(events.mock.calls.map(([e]) => e)).toEqual([
          { ...region, type: 'link', open: true },
          notice,
          { ...region, type: 'link', open: false },
        ]),
      );
    } finally {
      presence.stop();
      host.release();
      dispose();
      channel.port2.close();
      events.mockRestore();
    }
  },
);
