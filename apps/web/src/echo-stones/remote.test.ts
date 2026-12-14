import type { RingPos } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  createSharedEchoStonesClient,
  detectSharedEchoWorld,
  ECHO_STONE_MAX_AUDIO_BYTES,
  ECHO_STONE_REGION_EDGE_M,
  isSharedWorldPathname,
  isValidEchoAudioKey,
  parseRegionEchoStonesResponse,
  parseRemoteEchoStoneRecord,
  type RemoteEchoStoneRecord,
  regionForEchoPos,
  regionsNearEchoPos,
  validateClientEchoAudio,
} from './remote.ts';

const VALID_RING_KEY = '1:0123456789abcdef:fedcba9876543210';
const VALID_AUDIO_KEY = 'a'.repeat(64);
const VALID_OGG_BYTES = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00]);
const VALID_WEBM_BYTES = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function makeServerStone(overrides: Partial<RemoteEchoStoneRecord> = {}): RemoteEchoStoneRecord {
  return {
    seq: 1,
    ringKey: VALID_RING_KEY,
    objectId: 'es-remote-1',
    rs: 0,
    ru: 0,
    authorId: 'explorer-aurora',
    authorKind: 'human',
    timbre: 'crystal',
    cadence: 'beacon',
    pos: { ts0: 0, s: 120, u: 10, h: 1.5 },
    normal: [0, 0, 1],
    audioKey: null,
    transcript: 'Near overlook ahead',
    createdSimS: 42,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe('apps/web/src/echo-stones/remote M4 shared-world sync client', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(() => {
    try {
      globalThis.localStorage?.removeItem?.('arcward.report-hidden.v1');
    } catch {
      // Node workers lack localStorage unless stubbed or configured.
    }
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('enforces strict /w/ vs /r/ route detection and ZERO network calls on untouched worlds', async () => {
    expect(isSharedWorldPathname('/w/amber-reach')).toBe(true);
    expect(isSharedWorldPathname('/w')).toBe(true);
    expect(isSharedWorldPathname('/r/amber-reach')).toBe(false);
    expect(isSharedWorldPathname('/')).toBe(false);
    expect(isSharedWorldPathname('/world/amber-reach')).toBe(false);
    expect(isSharedWorldPathname(undefined)).toBe(false);

    expect(detectSharedEchoWorld({ route: { kind: 'shared' } }, '/r/amber-reach')).toBe(true);
    expect(detectSharedEchoWorld({ route: { kind: 'untouched' } }, '/w/amber-reach')).toBe(false);
    expect(detectSharedEchoWorld({}, '/w/amber-reach')).toBe(true);
    expect(detectSharedEchoWorld({}, '/r/amber-reach')).toBe(false);
    expect(detectSharedEchoWorld(undefined, '/')).toBe(false);

    const fetchSpy = vi.fn<typeof fetch>();
    const client = createSharedEchoStonesClient({
      origin: 'https://arcward.app',
      ringKey: VALID_RING_KEY,
      circumferenceM: 262_144,
      sharedMode: false,
      pollIntervalMs: 100,
      fetchFn: fetchSpy,
      doc: null,
      win: null,
    });

    client.start();
    client.setPosition({ ts0: 0, s: 100, u: 0, h: 0 });
    const pollRes = await client.pollRegion(0, 0);
    expect(pollRes.ok).toBe(false);
    if (!pollRes.ok) expect(pollRes.code).toBe('disabled_untouched_world');

    const pollAll = await client.pollNow();
    expect(pollAll).toEqual([]);

    const uploadRes = await client.uploadAudio(VALID_OGG_BYTES, 'audio/ogg');
    expect(uploadRes.ok).toBe(false);
    if (!uploadRes.ok) expect(uploadRes.code).toBe('disabled_untouched_world');

    const audioRes = await client.fetchAudio(VALID_AUDIO_KEY);
    expect(audioRes.ok).toBe(false);
    if (!audioRes.ok) expect(audioRes.code).toBe('disabled_untouched_world');

    const placeRes = await client.placeStone({
      objectId: 'es-local-1',
      timbre: 'crystal',
      cadence: 'beacon',
      pos: { ts0: 0, s: 100, u: 0, h: 0 },
      transcript: 'Untouched world test',
    });
    expect(placeRes.ok).toBe(false);
    if (!placeRes.ok) expect(placeRes.code).toBe('disabled_untouched_world');

    // Reporting on /r/ hides locally without any network call.
    const reportRes = await client.reportStone('es-local-1', 'spam');
    expect(reportRes.ok).toBe(true);
    if (reportRes.ok) {
      expect(reportRes.localOnly).toBe(true);
      expect(reportRes.hiddenForReporter).toBe(true);
    }
    expect(client.isStoneReported('es-local-1')).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    client.stop();
  });

  it('computes exact Level-5 2,048 m wrap-safe regions and border-adjacent seam regions', () => {
    const circ = 262_144; // 128 regions around
    expect(ECHO_STONE_REGION_EDGE_M).toBe(2048);

    expect(regionForEchoPos({ ts0: 0, s: 500, u: 0, h: 0 }, circ)).toEqual({ rs: 0, ru: 0 });
    expect(regionForEchoPos({ ts0: 0, s: 2048, u: -1, h: 0 }, circ)).toEqual({ rs: 1, ru: -1 });
    // Negative s wraps cleanly to final region 127
    expect(regionForEchoPos({ ts0: 0, s: -10, u: 0, h: 0 }, circ)).toEqual({ rs: 127, ru: 0 });
    // Multi-tile wrap near s = C (262_144 / 64 = 4096 tiles around)
    expect(regionForEchoPos({ ts0: 4096, s: 50, u: 4096, h: 0 }, circ)).toEqual({
      rs: 0,
      ru: 2,
    });

    // Interior position -> 1 region only
    expect(regionsNearEchoPos({ ts0: 0, s: 1000, u: 1000, h: 0 }, circ, 64)).toEqual([
      { rs: 0, ru: 0 },
    ]);

    // Near s = 0 seam wraps into rs = 127
    const seamRegions = regionsNearEchoPos({ ts0: 0, s: 10, u: 1000, h: 0 }, circ, 64);
    expect(seamRegions).toEqual([
      { rs: 0, ru: 0 },
      { rs: 127, ru: 0 },
    ]);
  });

  it('guards audio uploads/downloads client-side (OggS/EBML magic, 128 KiB cap, 64-hex audioKey) before fetch', async () => {
    expect(isValidEchoAudioKey(VALID_AUDIO_KEY)).toBe(true);
    expect(isValidEchoAudioKey('A'.repeat(64))).toBe(false);
    expect(isValidEchoAudioKey('../etc/passwd')).toBe(false);
    expect(isValidEchoAudioKey('a'.repeat(63))).toBe(false);

    expect(validateClientEchoAudio(VALID_OGG_BYTES, 'audio/ogg').ok).toBe(true);
    expect(validateClientEchoAudio(VALID_WEBM_BYTES, 'audio/webm; codecs=opus').ok).toBe(true);
    expect(validateClientEchoAudio(new Uint8Array([0, 1, 2, 3]), 'audio/ogg').ok).toBe(false);
    expect(validateClientEchoAudio(new Uint8Array([0x4f, 0x67]), 'audio/ogg').ok).toBe(false);
    expect(
      validateClientEchoAudio(new Uint8Array(ECHO_STONE_MAX_AUDIO_BYTES + 1), 'audio/ogg').ok,
    ).toBe(false);

    const fetchSpy = vi.fn<typeof fetch>(async (url, init) => {
      const u = String(url);
      if (init?.method === 'PUT' && u.endsWith('/echo-stones/audio')) {
        return jsonRes(
          {
            ok: true,
            audioKey: VALID_AUDIO_KEY,
            byteLength: VALID_OGG_BYTES.byteLength,
            contentType: 'audio/ogg',
            storage: 'd1',
            duplicate: false,
          },
          201,
        );
      }
      if (init?.method === 'GET' && u.endsWith(`/echo-stones/audio/${VALID_AUDIO_KEY}`)) {
        return new Response(VALID_OGG_BYTES, {
          status: 200,
          headers: { 'Content-Type': 'audio/ogg' },
        });
      }
      return jsonRes({ ok: false, code: 'not_found', error: 'not found' }, 404);
    });

    const client = createSharedEchoStonesClient({
      origin: 'https://arcward.app',
      ringKey: VALID_RING_KEY,
      authorId: 'explorer-42',
      sharedMode: true,
      pollIntervalMs: 0,
      fetchFn: fetchSpy,
      doc: null,
      win: null,
    });

    // Malformed audioKey MUST be rejected before touching fetch.
    const badFetch = await client.fetchAudio('../escape');
    expect(badFetch.ok).toBe(false);
    if (!badFetch.ok) expect(badFetch.status).toBe(400);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Invalid magic bytes rejected before touching fetch.
    const badUpload = await client.uploadAudio(new Uint8Array([1, 2, 3, 4]), 'audio/ogg');
    expect(badUpload.ok).toBe(false);
    if (!badUpload.ok) expect(badUpload.status).toBe(415);
    expect(fetchSpy).toHaveBeenCalledTimes(0);

    // Valid PUT upload succeeds without any client-chosen author headers (#5902).
    const uploaded = await client.uploadAudio(VALID_OGG_BYTES, 'audio/ogg');
    expect(uploaded.ok).toBe(true);
    if (uploaded.ok) {
      expect(uploaded.audioKey).toBe(VALID_AUDIO_KEY);
      expect(uploaded.storage).toBe('d1');
      expect(uploaded.byteLength).toBe(VALID_OGG_BYTES.byteLength);
    }
    const [putUrl, putInit] = fetchSpy.mock.calls[0] ?? [];
    expect(String(putUrl)).toBe(
      `https://arcward.app/_/w/${encodeURIComponent(VALID_RING_KEY)}/echo-stones/audio`,
    );
    expect(putInit?.method).toBe('PUT');
    const putHeaders = (putInit?.headers ?? {}) as Record<string, string>;
    expect(putHeaders['X-Arcward-Author-Id']).toBeUndefined();
    expect(putHeaders['X-Arcward-Author-Kind']).toBeUndefined();
    expect(JSON.stringify(putHeaders)).not.toContain('explorer-42');

    // Valid GET audio succeeds.
    const fetched = await client.fetchAudio(VALID_AUDIO_KEY);
    expect(fetched.ok).toBe(true);
    if (fetched.ok) {
      expect(fetched.contentType).toBe('audio/ogg');
      expect(Array.from(fetched.bytes)).toEqual(Array.from(VALID_OGG_BYTES));
    }
  });

  it('places stones matching collector schema and handles 201, 200 replay, 403 protected_zone, 409, and 429 without throwing', async () => {
    const queue: Response[] = [
      jsonRes({ ok: true, duplicate: false, seq: 7, stone: makeServerStone({ seq: 7 }) }, 201),
      jsonRes({ ok: true, duplicate: true, seq: 7, stone: makeServerStone({ seq: 7 }) }, 200),
      jsonRes({ ok: false, code: 'protected_zone', error: 'within 35 m spawn zone' }, 403),
      jsonRes({ ok: false, code: 'conflict', error: 'objectId conflict' }, 409),
      jsonRes({ ok: false, code: 'rate_limited', error: '12/hr limit reached' }, 429),
    ];
    const bodies: Record<string, unknown>[] = [];
    const fetchSpy = vi.fn<typeof fetch>(async (_url, init) => {
      if (typeof init?.body === 'string') {
        bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      }
      return queue.shift() ?? jsonRes({ ok: false, code: 'error', error: 'exhausted' }, 500);
    });

    const client = createSharedEchoStonesClient({
      origin: 'https://arcward.app',
      ringKey: VALID_RING_KEY,
      authorId: 'explorer-nova',
      sharedMode: true,
      pollIntervalMs: 0,
      fetchFn: fetchSpy,
      doc: null,
      win: null,
    });

    const baseInput = {
      objectId: 'es-remote-1',
      timbre: 'crystal' as const,
      cadence: 'beacon' as const,
      pos: { ts0: 0, s: 120, u: 10, h: 1.5 },
      normal: [0, 0, 2] as const,
      audioKey: VALID_AUDIO_KEY,
      transcript: 'Near overlook ahead',
      createdSimS: 42,
    };

    const r1 = await client.placeStone(baseInput);
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.status).toBe(201);
      expect(r1.duplicate).toBe(false);
      expect(r1.seq).toBe(7);
      expect(r1.stone?.objectId).toBe('es-remote-1');
    }
    expect(bodies[0]).toMatchObject({
      objectId: 'es-remote-1',
      timbre: 'crystal',
      cadence: 'beacon',
      normal: [0, 0, 1],
      audioKey: VALID_AUDIO_KEY,
      transcript: 'Near overlook ahead',
      createdSimS: 42,
    });
    // The collector attributes the author from the verified identity (#5902).
    expect(bodies[0]).not.toHaveProperty('authorId');
    expect(bodies[0]).not.toHaveProperty('authorKind');

    const r2 = await client.placeStone(baseInput);
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.duplicate).toBe(true);

    const r403 = await client.placeStone(baseInput);
    expect(r403.ok).toBe(false);
    if (!r403.ok) {
      expect(r403.status).toBe(403);
      expect(r403.code).toBe('protected_zone');
    }

    const r409 = await client.placeStone(baseInput);
    expect(r409.ok).toBe(false);
    if (!r409.ok) {
      expect(r409.status).toBe(409);
      expect(r409.code).toBe('conflict');
    }

    const r429 = await client.placeStone(baseInput);
    expect(r429.ok).toBe(false);
    if (!r429.ok) {
      expect(r429.status).toBe(429);
      expect(r429.code).toBe('rate_limited');
    }
  });

  it('evicts a moderated stone and notifies even on an otherwise empty delta', async () => {
    const changed = vi.fn();
    const urls: string[] = [];
    const client = createSharedEchoStonesClient({
      ringKey: VALID_RING_KEY,
      sharedMode: true,
      circumferenceM: 262144,
      pollIntervalMs: 0,
      onStonesChange: changed,
      fetchFn: async (url) => {
        urls.push(String(url));
        const initial = urls.length === 1;
        return jsonRes({
          ringKey: VALID_RING_KEY,
          rs: 0,
          ru: 0,
          since: initial ? 0 : 2,
          nextSeq: 2,
          stones: initial ? [makeServerStone(), makeServerStone({ seq: 2, objectId: 'keep' })] : [],
          removedIds: urls.length === 2 ? ['es-remote-1'] : [],
          nextRemovedSeq: initial ? 0 : 7,
        });
      },
    });
    await client.pollRegion(0, 0);
    expect(client.getStone('es-remote-1')).not.toBeNull();
    await client.pollRegion(0, 0);
    expect(client.getStone('es-remote-1')).toBeNull();
    expect(client.getStone('keep')).not.toBeNull();
    await client.pollRegion(0, 0);
    expect(urls[2]).toContain('removedSince=7');
    expect(changed).toHaveBeenCalledTimes(2);
    client.stop();
  });

  it('polls regions with cursor tracking, no viewerId, hideAgents=1, prototype-safe parsing, muteAuthor, and immediate reportStone', async () => {
    const requestedUrls: string[] = [];
    const humanStone = makeServerStone({
      seq: 3,
      objectId: 'es-human-3',
      authorId: 'explorer-lyra',
      authorKind: 'human',
    });
    const agentStone = makeServerStone({
      seq: 5,
      objectId: 'es-agent-5',
      authorId: 'agent:claude:scout',
      authorKind: 'agent',
      transcript: 'Agent ridge marker',
    });

    const fetchSpy = vi.fn<typeof fetch>(async (url, init) => {
      const u = String(url);
      requestedUrls.push(u);
      if (init?.method === 'POST' && u.endsWith('/report')) {
        return jsonRes({
          ok: true,
          reported: true,
          duplicate: false,
          reportCount: 1,
          hiddenForReporter: true,
          hiddenGlobally: false,
        });
      }
      const parsed = new URL(u);
      const since = Number(parsed.searchParams.get('since') ?? '0');
      const hideAgents = parsed.searchParams.get('hideAgents') === '1';
      if (since === 0) {
        const list = hideAgents ? [humanStone] : [humanStone, agentStone];
        return jsonRes({
          ringKey: VALID_RING_KEY,
          rs: 0,
          ru: 0,
          since: 0,
          nextSeq: hideAgents ? 3 : 5,
          stones: [
            ...list,
            // Malformed/poisoned record must be ignored without throwing.
            JSON.parse('{"__proto__":{"polluted":true},"seq":"bad","objectId":"__proto__"}'),
          ],
        });
      }
      return jsonRes({
        ringKey: VALID_RING_KEY,
        rs: 0,
        ru: 0,
        since,
        nextSeq: since,
        stones: [],
      });
    });

    let changes = 0;
    const client = createSharedEchoStonesClient({
      origin: 'https://arcward.app',
      ringKey: VALID_RING_KEY,
      authorId: 'viewer-7',
      sharedMode: true,
      hideAgents: true,
      pollIntervalMs: 0,
      fetchFn: fetchSpy,
      doc: null,
      win: null,
      onStonesChange: () => {
        changes += 1;
      },
    });

    // First poll with hideAgents=1 and no client-chosen viewer id (#5902)
    const p1 = await client.pollRegion(0, 0);
    expect(p1.ok).toBe(true);
    expect(requestedUrls[0]).toContain('since=0');
    expect(requestedUrls[0]).not.toContain('viewerId');
    expect(requestedUrls[0]).not.toContain('viewer-7');
    expect(requestedUrls[0]).toContain('hideAgents=1');
    expect(client.getVisibleStones().map((s) => s.objectId)).toEqual(['es-human-3']);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    // Second poll advances since=3
    await client.pollRegion(0, 0);
    expect(requestedUrls[1]).toContain('since=3');

    // Disabling hideAgents resets cursor so agent stone is fetched cleanly
    client.setHideAgents(false);
    await client.pollRegion(0, 0);
    expect(requestedUrls[2]).toContain('since=0');
    expect(requestedUrls[2]).not.toContain('hideAgents=1');
    expect(client.getVisibleStones().map((s) => s.objectId)).toEqual(['es-human-3', 'es-agent-5']);

    // Per-author mute immediately hides stones from that author
    expect(client.muteAuthor('agent:claude:scout')).toBe(true);
    expect(client.isAuthorMuted('agent:claude:scout')).toBe(true);
    expect(client.getVisibleStones().map((s) => s.objectId)).toEqual(['es-human-3']);
    expect(client.getStone('es-agent-5')).toBeNull();
    expect(client.unmuteAuthor('agent:claude:scout')).toBe(true);
    expect(client.getVisibleStones().map((s) => s.objectId)).toEqual(['es-human-3', 'es-agent-5']);

    // One-click reportStone hides immediately before network response resolves
    const reportPromise = client.reportStone('es-human-3', 'loud spam');
    expect(client.getStone('es-human-3')).toBeNull();
    expect(client.getVisibleStones().map((s) => s.objectId)).toEqual(['es-agent-5']);
    const reportRes = await reportPromise;
    expect(reportRes.ok).toBe(true);
    if (reportRes.ok) {
      expect(reportRes.hiddenForReporter).toBe(true);
      expect(reportRes.reportCount).toBe(1);
    }
    expect(changes).toBeGreaterThanOrEqual(4);

    // The general report dialog must also invalidate cached stones, without another POST.
    const { hideReported } = await import('./report-visibility.ts');
    client.start();
    const before = changes;
    hideReported({ kind: 'echo-stone', ringKey: VALID_RING_KEY, targetId: 'es-agent-5' });
    expect(changes).toBeGreaterThan(before);
    expect(client.getStone('es-agent-5')).toBeNull();
    expect(client.getVisibleStones()).toEqual([]);
    client.stop();
  });

  it('cancels polling timers and aborts all in-flight AbortController requests cleanly on stop()', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];

    const fetchSpy = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const sig = init?.signal;
          if (sig) {
            signals.push(sig);
            sig.addEventListener('abort', () => {
              const err = new Error('aborted');
              err.name = 'AbortError';
              reject(err);
            });
          }
        }),
    );

    const client = createSharedEchoStonesClient({
      origin: 'https://arcward.app',
      ringKey: VALID_RING_KEY,
      sharedMode: true,
      pollIntervalMs: 1_000,
      fetchFn: fetchSpy,
      doc: null,
      win: null,
    });

    client.setPosition({ ts0: 0, s: 500, u: 500, h: 0 });
    client.start();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(signals.length).toBe(1);
    expect(signals[0]?.aborted).toBe(false);
    expect(client.status().inFlightCount).toBe(1);

    const pendingPlace = client.placeStone({
      objectId: 'es-inflight-1',
      timbre: 'brass',
      cadence: 'wonder',
      pos: { ts0: 0, s: 500, u: 500, h: 0 },
      transcript: 'Cancels on stop',
    });
    expect(signals.length).toBe(2);

    client.stop();
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(true);

    const placeOutcome = await pendingPlace;
    expect(placeOutcome.ok).toBe(false);
    if (!placeOutcome.ok) expect(placeOutcome.code).toBe('aborted');
    expect(client.status().inFlightCount).toBe(0);

    // No further polling after stop()
    const callsAfterStop = fetchSpy.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchSpy.mock.calls.length).toBe(callsAfterStop);
  });

  it('stays well inside budget for region lookup and prototype-safe page parsing', async () => {
    const pos: RingPos = { ts0: 12, s: 1024, u: 500, h: 2 };
    const pagePayload = {
      ringKey: VALID_RING_KEY,
      rs: 0,
      ru: 0,
      since: 0,
      nextSeq: 8,
      stones: Array.from({ length: 8 }, (_, i) =>
        makeServerStone({ seq: i + 1, objectId: `es-bench-${i}` }),
      ),
    };

    const measured = await measureBudget(
      () => {
        const reg = regionForEchoPos(pos, 262_144);
        const page = parseRegionEchoStonesResponse(pagePayload);
        const single = parseRemoteEchoStoneRecord(pagePayload.stones[0]);
        if (!page || !single || reg.rs < 0) {
          throw new Error('unexpected invalid parse');
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    expect(measured.normalisedMs).toBeLessThan(2.0);
  });

  it('never sends explorer-local or any client-chosen author/viewer/reporter id on any shared request (#5902)', async () => {
    const sent: string[] = [];
    const fetchSpy = vi.fn<typeof fetch>(async (url, init) => {
      const headers = init?.headers ? JSON.stringify(init.headers) : '';
      const body =
        typeof init?.body === 'string'
          ? init.body
          : init?.body instanceof Uint8Array
            ? '<bytes>'
            : '';
      sent.push(`${init?.method ?? 'GET'} ${String(url)} ${headers} ${body}`);
      const u = String(url);
      if (init?.method === 'PUT') {
        return jsonRes(
          {
            ok: true,
            audioKey: VALID_AUDIO_KEY,
            byteLength: VALID_OGG_BYTES.byteLength,
            contentType: 'audio/ogg',
            storage: 'd1',
            duplicate: false,
          },
          201,
        );
      }
      if (init?.method === 'POST' && u.endsWith('/report')) {
        return jsonRes({ ok: true, hidden: true, reportCount: 1 });
      }
      if (init?.method === 'POST') {
        return jsonRes({ ok: true, duplicate: false, seq: 1, stone: makeServerStone() }, 201);
      }
      return jsonRes({ ringKey: VALID_RING_KEY, rs: 0, ru: 0, since: 0, nextSeq: 0, stones: [] });
    });

    // No authorId supplied: the client falls back to the local placeholder `explorer-local`.
    const client = createSharedEchoStonesClient({
      origin: 'https://arcward.app',
      ringKey: VALID_RING_KEY,
      sharedMode: true,
      pollIntervalMs: 0,
      fetchFn: fetchSpy,
      doc: null,
      win: null,
    });
    expect(client.authorId).toBe('explorer-local');

    await client.pollRegion(0, 0);
    await client.uploadAudio(VALID_OGG_BYTES, 'audio/ogg');
    await client.placeStone({
      objectId: 'es-local-placeholder-1',
      timbre: 'crystal',
      cadence: 'beacon',
      pos: { ts0: 0, s: 120, u: 10, h: 1.5 },
      normal: [0, 0, 1],
      transcript: 'hello',
      createdSimS: 1,
    });
    await client.reportStone('es-remote-1', 'spam');
    client.stop();

    const methods = sent.map((line) => line.split(' ')[0]);
    expect(methods).toEqual(['GET', 'PUT', 'POST', 'POST']);
    for (const line of sent) {
      expect(line).not.toContain('explorer-local');
      expect(line).not.toMatch(/viewerId|reporterId|authorId|authorKind|X-Arcward-Author/);
    }
  });
});
