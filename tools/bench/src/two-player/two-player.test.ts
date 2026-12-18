// Pure offline unit tests for `@arcward/tool-bench two-player` (#5904, Gap G7).
// Zero Chromium / zero network calls: tests CLI parsing, fail-closed production safety,
// and all shared-world traffic check verdicts.
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import {
  analyzeTwoPlayerTraffic,
  extractSharedRouteInfo,
  formatConsoleError,
  freshExchange,
  POSE_PACKET_BYTES,
  parseSummaryHumanCount,
} from './analyze.ts';
import { evaluateWritePolicy, isLocalHost, isProductionHost, parseTwoPlayerArgs } from './args.ts';
import {
  checkRepairs,
  checkSpectator,
  spectatorProbe,
  timedProbe,
  waitForPoseExchange,
} from './probes.ts';
import type {
  CapturedHttpRequest,
  CapturedWsConnection,
  PlayerUiSnapshot,
  WritePhaseResult,
  WritePolicyDecision,
} from './types.ts';
import {
  ensurePublicVisibilityState,
  parseVisibilityActionText,
  parseVisibilityButtonState,
  type VisibilityButtonSnapshot,
  waitForReloadStealth,
} from './visibility.ts';

import { runWriteRoundTrip } from './writes.ts';

describe('two-player resource diagnostics', () => {
  const error = 'Failed to load resource: the server responded with a status of 429';

  it('identifies the failing endpoint without credentials, origin, query or fragment', () => {
    const url = 'https://user:pass@preview.test/_/w/key/repairs?token=private#secret';
    expect(formatConsoleError(error, url)).toBe(`${error} [/_/w/key/repairs]`);
  });

  it('leaves unrelated errors and unavailable or non-HTTP locations alone', () => {
    expect(formatConsoleError('app error', 'http://localhost/app.js')).toBe('app error');
    for (const url of ['', 'not a URL', 'data:text/plain,private', 'file:///private']) {
      expect(formatConsoleError(error, url)).toBe(error);
    }
  });
});

const passed = { status: 'passed', elapsedMs: 10 } as const;
const probes = {
  reconnect: passed,
  repairsSnapshot: passed,
  spectatorDenied: { status: 'skipped', elapsedMs: 0 },
} as const;

const CANONICAL_KEY = '1-dev:06f9abcd:aeac1234';
const ENCODED_KEY = encodeURIComponent(CANONICAL_KEY);

it('sends the open ring proof on the dig POST (#7092)', async () => {
  const page = {
    evaluate: (fn: (args: unknown) => unknown, args: unknown) => fn(args),
  } as Page;
  const post = vi.fn(async (_url: string, _init: RequestInit) => new Response('', { status: 400 }));
  vi.stubGlobal('fetch', post);
  try {
    await runWriteRoundTrip({
      pageA: page,
      pageB: page,
      ringKey: CANONICAL_KEY,
      specHeader: 'open-ring-proof',
      rs: 254,
      ru: 0,
      pollTimeoutMs: 0,
      keepWrites: false,
    });
    expect(post).toHaveBeenCalledWith(
      `/_/w/${ENCODED_KEY}/edits`,
      expect.objectContaining({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-arcward-ring-spec': 'open-ring-proof' },
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

function baseUi(overrides: Partial<PlayerUiSnapshot> = {}): PlayerUiSnapshot {
  return {
    visibilityStart: 'stealth',
    visibilityAfter: 'public',
    clickedGoPublic: true,
    pageErrors: [],
    consoleErrors: [],
    ...overrides,
  };
}

function greenPolicy(mode: 'read-only' | 'write' = 'read-only'): WritePolicyDecision {
  return {
    ok: true,
    isProduction: mode === 'read-only',
    isLocal: mode === 'write',
    mode,
    reason: mode === 'read-only' ? 'production read-only' : 'local dev write',
  };
}

function greenRequests(ringKeyEncoded = ENCODED_KEY): CapturedHttpRequest[] {
  return [
    {
      player: 'a',
      method: 'GET',
      url: `https://arcward.app/_/w/${ringKeyEncoded}/region/254/0?since=0&limit=100`,
    },
    {
      player: 'b',
      method: 'GET',
      url: `https://arcward.app/_/w/${ringKeyEncoded}/echo-stones/254/0?since=0&limit=100`,
    },
    {
      player: 'a',
      method: 'GET',
      url: 'https://arcward.app/_/w/directory?limit=20',
    },
  ];
}

function greenSockets(ringKeyEncoded = ENCODED_KEY): CapturedWsConnection[] {
  return [
    {
      player: 'a',
      socketId: 'a-pres',
      url: `wss://arcward.app/_/w/${ringKeyEncoded}/presence/ws`,
      sentTexts: [JSON.stringify({ type: 'heartbeat', visibility: 'public' })],
      receivedTexts: [
        JSON.stringify({ type: 'summary', humanCount: 1, agentCount: 0 }),
        JSON.stringify({ type: 'summary', humanCount: 2, agentCount: 0 }),
      ],
      sentBinaryLengths: [],
      receivedBinaryLengths: [],
    },
    {
      player: 'b',
      socketId: 'b-pres',
      url: `wss://arcward.app/_/w/${ringKeyEncoded}/presence/ws`,
      sentTexts: [JSON.stringify({ type: 'heartbeat', visibility: 'public' })],
      receivedTexts: [JSON.stringify({ type: 'summary', humanCount: 2, agentCount: 0 })],
      sentBinaryLengths: [],
      receivedBinaryLengths: [],
    },
    {
      player: 'a',
      socketId: 'a-shard',
      url: `wss://arcward.app/_/w/${ringKeyEncoded}/shard/254/0/ws`,
      sentTexts: [],
      receivedTexts: [],
      sentBinaryLengths: [POSE_PACKET_BYTES, POSE_PACKET_BYTES],
      receivedBinaryLengths: [POSE_PACKET_BYTES],
    },
    {
      player: 'b',
      socketId: 'b-shard',
      url: `wss://arcward.app/_/w/${ringKeyEncoded}/shard/254/0/ws`,
      sentTexts: [],
      receivedTexts: [],
      sentBinaryLengths: [POSE_PACKET_BYTES],
      receivedBinaryLengths: [POSE_PACKET_BYTES, POSE_PACKET_BYTES],
    },
    // Border read-only neighbor socket must not pollute primary shard match.
    {
      player: 'a',
      socketId: 'a-border',
      url: `wss://arcward.app/_/w/${ringKeyEncoded}/shard/255/0/ws?ro=1`,
      sentTexts: [],
      receivedTexts: [],
      sentBinaryLengths: [],
      receivedBinaryLengths: [],
    },
  ];
}

describe('post-boot probes', () => {
  it('never attempts a spectator POST in read-only mode, even on local targets', async () => {
    let attempts = 0;
    const request: typeof fetch = async (url, init) => {
      attempts++;
      expect(String(url)).toMatch(/^http:\/\/localhost\/_\/w\/.+\/repairs\/ls-8\/work$/);
      expect(init?.method).toBe('POST');
      expect(init?.redirect).toBe('error');
      expect(new Headers(init?.headers).has('cookie')).toBe(false);
      return Response.json({ code: 'read_only' }, { status: 403 });
    };
    for (const origin of ['https://arcward.app', 'http://localhost']) {
      const policy = evaluateWritePolicy({
        url: origin,
        health: null,
        requestedWriteMode: 'read-only',
      });
      expect((await spectatorProbe(policy, origin, 5000, request)).status).toBe('skipped');
    }
    expect(attempts).toBe(0);
    expect(
      (await spectatorProbe(greenPolicy('write'), 'http://localhost', 5000, request)).status,
    ).toBe('passed');
    expect(attempts).toBe(1);
  });
  it('gives a cold sender the full exchange window but never resets it for missing inbound frames', async () => {
    for (const inbound of [true, false]) {
      const sockets = greenSockets().map((s) => ({
        ...s,
        sentBinaryLengths: s.socketId === 'b-shard' ? [] : [44],
        receivedBinaryLengths: s.socketId === 'b-shard' ? [] : [44],
      }));
      const b = sockets.find((s) => s.socketId === 'b-shard');
      if (!b) throw new Error('Missing B fixture');
      let now = 0;
      const result = await waitForPoseExchange(
        sockets,
        freshExchange([]),
        { timeoutMs: 30000, poseWaitMs: 8000 },
        async () => {
          now += 1000;
          if (now >= 10000) b.sentBinaryLengths.push(44);
          if (inbound && now === 17000) b.receivedBinaryLengths.push(44);
          if (now > 18000) throw new Error('unbounded pose wait');
        },
        () => now,
      );
      expect(result).toBe(inbound);
      expect(now).toBe(inbound ? 17000 : 18000);
    }
  });
  it('bounds warmup when a reloaded player never sends a new pose', async () => {
    const sockets = greenSockets();
    let now = 0;
    expect(
      await waitForPoseExchange(
        sockets,
        freshExchange(sockets),
        { timeoutMs: 3000, poseWaitMs: 8000 },
        async () => {
          now += 1000;
          if (now > 3000) throw new Error('unbounded warmup');
        },
        () => now,
      ),
    ).toBe(false);
    expect(now).toBe(3000);
  });
  it('requires new poses on both primary sockets after the reconnect checkpoint', () => {
    const before = greenSockets();
    const fresh = freshExchange(before);
    expect(fresh(before)).toBe(false);
    const after = before.map((s) => ({
      ...s,
      sentBinaryLengths: [...s.sentBinaryLengths, 44],
      receivedBinaryLengths: [...s.receivedBinaryLengths, 44],
    }));
    expect(fresh(after)).toBe(true);
    expect(
      fresh(
        after.map((s) =>
          s.player === 'a' ? s : (before.find((b) => b.socketId === s.socketId) ?? s),
        ),
      ),
    ).toBe(false);
    expect(
      fresh(after.map((s) => (s.player === 'a' ? s : { ...s, url: s.url.replace('254', '255') }))),
    ).toBe(false);
  });
  it('compares both documents and the first SSE snapshot, rejecting wrong rings and stale totals', () => {
    const faults = [{ id: 'ls-8', workDone: 4, workNeeded: 15 }];
    const doc = { ring: { ringKey: CANONICAL_KEY }, faults };
    const event = `id: 1\nevent: snapshot\ndata: ${JSON.stringify({ ringKey: CANONICAL_KEY, faults })}\n\n`;
    expect(() => checkRepairs(CANONICAL_KEY, doc, doc, event)).not.toThrow();
    expect(() => checkRepairs(CANONICAL_KEY, doc, { ...doc, faults: [] }, event)).toThrow();
    expect(() =>
      checkRepairs(CANONICAL_KEY, doc, doc, event.replace('snapshot', 'repairProgress') + event),
    ).toThrow();
    expect(() =>
      checkRepairs(CANONICAL_KEY, doc, doc, event.replace(CANONICAL_KEY, 'other')),
    ).toThrow();
    expect(() =>
      checkRepairs(CANONICAL_KEY, doc, doc, event.replace('Done":4', 'Done":8')),
    ).toThrow();
  });
  it('requires a cookie-free read_only rejection and records probe failures', async () => {
    expect(() => checkSpectator(403, { code: 'read_only' }, false)).not.toThrow();
    expect(() => checkSpectator(403, { code: 'read_only' }, true)).toThrow();
    expect(() => checkSpectator(403, { code: 'other' }, false)).toThrow();
    const result = await timedProbe(async () => checkSpectator(201, { code: 'read_only' }, false));
    expect(result.status).toBe('failed');
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0);
    const input = {
      targetUrl: 'https://arcward.app/w/a',
      policy: greenPolicy(),
      health: null,
      requests: greenRequests(),
      sockets: greenSockets(),
      playerUi: { a: baseUi(), b: baseUi() },
      writeResult: { status: 'skipped' as const, reason: 'read-only' },
      elapsedMs: 12,
    };
    expect(analyzeTwoPlayerTraffic({ ...input, probes: { ...probes, reconnect: result } }).ok).toBe(
      false,
    );
    expect(
      analyzeTwoPlayerTraffic({ ...input, probes: { ...probes, repairsSnapshot: result } }).ok,
    ).toBe(false);
  });
});

describe('two-player smoke CLI parsing & write safety policy (#5904)', () => {
  it('passes repeated Chromium flags verbatim and still parses subsequent options', () => {
    const parsed = parseTwoPlayerArgs([
      'http://localhost:5173/w/delvor-furraszen',
      '--chrome-arg',
      '--force-device-scale-factor=0.5',
      '--chrome-arg',
      '--disable-gpu',
      '--chrome-arg=--headless=new',
      '--read-only',
    ]);
    expect(parsed.ok).toBe(true);
    expect(parsed.chromeArgs).toEqual([
      '--force-device-scale-factor=0.5',
      '--disable-gpu',
      '--headless=new',
    ]);
    expect(parsed.requestedWriteMode).toBe('read-only');
  });

  it('never consumes two-player options as separate Chromium arguments', () => {
    for (const option of ['--read-only', '--allow-writes', '-h', '--chrome-arg', '--out=x']) {
      const parsed = parseTwoPlayerArgs(['http://localhost/w/a', '--chrome-arg', option]);
      expect(parsed.error).toBe('Missing value for --chrome-arg');
    }
  });

  it('parses valid /w/ URL, merges --flags cleanly, and rejects non-/w/ or conflicting flags', () => {
    const parsed = parseTwoPlayerArgs([
      'https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1?flags=shared-edits',
      '--flags=shared-world-sync,shared-edits',
      '--read-only',
      '--timeout-ms',
      '45000',
    ]);
    expect(parsed.ok).toBe(true);
    expect(parsed.requestedWriteMode).toBe('read-only');
    expect(parsed.timeoutMs).toBe(45_000);
    expect(new URL(parsed.url).searchParams.get('flags')).toBe(
      'shared-edits,shared-world-sync,ring-repairs',
    );

    expect(parseTwoPlayerArgs([]).ok).toBe(false);
    expect(parseTwoPlayerArgs(['https://arcward.app/r/amber-hollow']).ok).toBe(false);
    expect(parseTwoPlayerArgs(['https://arcward.app/w']).ok).toBe(false);
    expect(parseTwoPlayerArgs(['https://arcward.app/w/']).ok).toBe(false);
    expect(parseTwoPlayerArgs(['ftp://arcward.app/w/amber-hollow']).ok).toBe(false);
    expect(parseTwoPlayerArgs(['https://arcward.app/w/a', '--write', '--read-only']).ok).toBe(
      false,
    );
  });

  it('refuses --write on production hostnames or /_/health env=prod, and enables local dev writes', () => {
    expect(isProductionHost('arcward.app')).toBe(true);
    expect(isProductionHost('www.arcward.app')).toBe(true);
    expect(isProductionHost('arcward.kinlan-test.workers.dev')).toBe(true);
    expect(isProductionHost('branch-1-arcward.kinlan-test.workers.dev')).toBe(false);
    expect(isLocalHost('127.0.0.1')).toBe(true);
    expect(isLocalHost('localhost')).toBe(true);

    const refusedHost = evaluateWritePolicy({
      url: 'https://arcward.app/w/delvor-furraszen',
      health: null,
      requestedWriteMode: 'write',
    });
    expect(refusedHost.ok).toBe(false);
    expect(refusedHost.error).toContain('Refusing --write');

    const refusedEnv = evaluateWritePolicy({
      url: 'https://custom-alias.example.com/w/delvor-furraszen',
      health: { env: 'prod' },
      requestedWriteMode: 'write',
    });
    expect(refusedEnv.ok).toBe(false);

    const prodAuto = evaluateWritePolicy({
      url: 'https://arcward.app/w/delvor-furraszen',
      health: { env: 'prod' },
      requestedWriteMode: 'auto',
    });
    expect(prodAuto).toMatchObject({ ok: true, mode: 'read-only', isProduction: true });

    const localAuto = evaluateWritePolicy({
      url: 'http://127.0.0.1:5173/w/delvor-furraszen',
      health: { env: 'dev' },
      requestedWriteMode: 'auto',
    });
    expect(localAuto).toMatchObject({ ok: true, mode: 'write', isLocal: true });

    const previewAuto = evaluateWritePolicy({
      url: 'https://feat-5904-arcward.kinlan-test.workers.dev/w/delvor-furraszen',
      health: { env: 'preview' },
      requestedWriteMode: 'auto',
    });
    expect(previewAuto).toMatchObject({ ok: true, mode: 'read-only' });

    const previewWrite = evaluateWritePolicy({
      url: 'https://feat-5904-arcward.kinlan-test.workers.dev/w/delvor-furraszen',
      health: { env: 'preview' },
      requestedWriteMode: 'write',
    });
    expect(previewWrite).toMatchObject({ ok: true, mode: 'write' });
  });
});

describe('two-player network traffic & invariant analyzer (#5904)', () => {
  it('passes read-only report when shard, summary=2, pose frames, ringKey, and no explorer-local hold', () => {
    const report = analyzeTwoPlayerTraffic({
      targetUrl: 'https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1',
      policy: greenPolicy('read-only'),
      health: { env: 'prod', isolation: 'enforce' },
      probes,
      requests: greenRequests(),
      sockets: greenSockets(),
      playerUi: { a: baseUi(), b: baseUi() },
      writeResult: {
        status: 'skipped',
        reason: 'production target forces strictly read-only mode',
      },
      elapsedMs: 4200,
    });

    expect(report.ok).toBe(true);
    expect(report.checks.sameShard.passed).toBe(true);
    expect(report.checks.sameShard.shardA).toBe('254/0');
    expect(report.checks.summaryCount2.passed).toBe(true);
    expect(report.checks.poseFramesBothWays.passed).toBe(true);
    expect(report.checks.sameRingKey.passed).toBe(true);
    expect(report.checks.sameRingKey.distinctRingKeys).toEqual([CANONICAL_KEY]);
    expect(report.checks.noExplorerLocal.passed).toBe(true);
    expect(report.checks.readOnlySafety.passed).toBe(true);
  });

  it('catches split ring key (#5901), viewerId=explorer-local (#5902), one-way poses, and wrong shard', () => {
    const splitReq: CapturedHttpRequest = {
      player: 'a',
      method: 'GET',
      url: 'https://arcward.app/_/w/delvor-furraszen/edits/2/0/0?since=0',
    };
    const leakReq: CapturedHttpRequest = {
      player: 'b',
      method: 'GET',
      url: `https://arcward.app/_/w/${ENCODED_KEY}/echo-stones/254/0?viewerId=explorer-local`,
    };
    const brokenSockets = greenSockets().map((s) =>
      s.socketId === 'b-shard'
        ? {
            ...s,
            url: `wss://arcward.app/_/w/${ENCODED_KEY}/shard/253/0/ws`,
            receivedBinaryLengths: [],
          }
        : s,
    );

    const report = analyzeTwoPlayerTraffic({
      targetUrl: 'https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1',
      policy: greenPolicy('read-only'),
      health: { env: 'prod' },
      requests: [...greenRequests(), splitReq, leakReq],
      probes,
      sockets: brokenSockets,
      playerUi: { a: baseUi(), b: baseUi() },
      writeResult: { status: 'skipped', reason: 'read-only' },
      elapsedMs: 5000,
    });

    expect(report.ok).toBe(false);
    expect(report.checks.sameShard.passed).toBe(false);
    expect(report.checks.poseFramesBothWays.passed).toBe(false);
    expect(report.checks.sameRingKey.passed).toBe(false);
    expect(report.checks.sameRingKey.distinctRingKeys).toEqual([CANONICAL_KEY, 'delvor-furraszen']);
    expect(report.checks.noExplorerLocal.passed).toBe(false);
    expect(report.checks.noExplorerLocal.leaks).toHaveLength(1);
    expect(report.checks.noExplorerLocal.leaks[0]?.source).toBe('http-url');
  });

  it('flags unexpected mutating requests in read-only mode while allowing passive heartbeat cleanup', () => {
    const passiveHeartbeat: CapturedHttpRequest = {
      player: 'a',
      method: 'DELETE',
      url: `https://arcward.app/_/w/${ENCODED_KEY}/presence/heartbeat`,
    };
    const passiveOk = analyzeTwoPlayerTraffic({
      probes,
      targetUrl: 'https://arcward.app/w/delvor-furraszen',
      policy: greenPolicy('read-only'),
      health: null,
      requests: [...greenRequests(), passiveHeartbeat],
      sockets: greenSockets(),
      playerUi: { a: baseUi(), b: baseUi() },
      writeResult: { status: 'skipped', reason: 'read-only' },
      elapsedMs: 1000,
    });
    expect(passiveOk.checks.readOnlySafety.passed).toBe(true);

    const forbiddenPost: CapturedHttpRequest = {
      player: 'a',
      method: 'POST',
      url: `https://arcward.app/_/w/${ENCODED_KEY}/ops`,
      postData: JSON.stringify({ authorId: 'explorer-local' }),
    };
    const mutated = analyzeTwoPlayerTraffic({
      probes,
      targetUrl: 'https://arcward.app/w/delvor-furraszen',
      policy: greenPolicy('read-only'),
      health: null,
      requests: [...greenRequests(), forbiddenPost],
      sockets: greenSockets(),
      playerUi: { a: baseUi(), b: baseUi() },
      writeResult: { status: 'skipped', reason: 'read-only' },
      elapsedMs: 1000,
    });
    expect(mutated.ok).toBe(false);
    expect(mutated.checks.readOnlySafety.passed).toBe(false);
    expect(mutated.checks.noExplorerLocal.passed).toBe(false);
  });

  it('requires passing write round-trip in write mode and fails cleanly when summary or write fails', () => {
    const writePass: WritePhaseResult = {
      status: 'passed',
      reason: 'ok',
      cairn: {
        clientOpId: 'op-1',
        entityId: 'ent-1',
        authorIdA: 'guest:a',
        visibleOnB: true,
        cleanedUp: true,
      },
      dig: {
        clientOpId: 'op-2',
        entityId: 'ent-2',
        chunk: { chunkX: 4, chunkY: 0, chunkZ: 4 },
        authorIdA: 'guest:a',
        visibleOnB: true,
      },
    };
    const okWrite = analyzeTwoPlayerTraffic({
      targetUrl: 'http://127.0.0.1:5173/w/delvor-furraszen',
      policy: greenPolicy('write'),
      health: { env: 'dev' },
      requests: greenRequests(),
      sockets: greenSockets(),
      playerUi: { a: baseUi(), b: baseUi() },
      probes: { ...probes, spectatorDenied: passed },
      writeResult: writePass,
      elapsedMs: 2500,
    });
    expect(okWrite.ok).toBe(true);

    const lowSummarySockets = greenSockets().map((s) =>
      s.socketId === 'a-pres'
        ? { ...s, receivedTexts: [JSON.stringify({ type: 'summary', humanCount: 1 })] }
        : s,
    );
    const failedSummary = analyzeTwoPlayerTraffic({
      targetUrl: 'http://127.0.0.1:5173/w/delvor-furraszen',
      policy: greenPolicy('write'),
      health: { env: 'dev' },
      requests: greenRequests(),
      sockets: lowSummarySockets,
      playerUi: { a: baseUi(), b: baseUi() },
      probes: { ...probes, spectatorDenied: passed },
      writeResult: { ...writePass, status: 'failed' },
      elapsedMs: 2500,
    });
    expect(failedSummary.ok).toBe(false);
    expect(failedSummary.checks.summaryCount2.passed).toBe(false);
    expect(
      extractSharedRouteInfo('https://arcward.app/_/w/directory', 'a', 'http', 'GET'),
    ).toBeNull();
    expect(parseSummaryHumanCount('{"type":"summary","humanCount":2}')).toBe(2);
    expect(parseSummaryHumanCount('not-json')).toBeNull();
  });

  it('distinguishes reload UI timeouts from an enabled public toggle (#7130)', async () => {
    const check = (snapshot: VisibilityButtonSnapshot | null) =>
      waitForReloadStealth(async () => snapshot, { deadlineMs: 0 });
    await expect(check(null)).rejects.toThrow('UI timeout on reload: toggle missing');
    await expect(check(parseVisibilityButtonState('Hide me', true))).rejects.toThrow(
      'UI timeout on reload: toggle disabled',
    );
    await expect(check(parseVisibilityButtonState('Connecting', false))).rejects.toThrow(
      'UI timeout on reload: unknown toggle label',
    );
    await expect(check(parseVisibilityButtonState('Hide me', false))).rejects.toThrow(
      'B lost stealth preference on reload',
    );
  });

  it('allows a late stealth label to settle before the reload verdict', async () => {
    let now = 0;
    await waitForReloadStealth(
      async () => parseVisibilityButtonState(now ? 'Go Public' : 'Hide me', false),
      {
        deadlineMs: 100,
        now: () => now,
        sleep: async (ms) => {
          now += ms;
        },
      },
    );
    expect(now).toBe(100);
  });

  it('interprets visibility toggle action labels without clicking Hide me or unknown states (#6198)', async () => {
    expect(parseVisibilityActionText('Hide me')).toBe('public');
    expect(parseVisibilityActionText('  hide  me ')).toBe('public');
    expect(parseVisibilityActionText('Go Public')).toBe('stealth');
    expect(parseVisibilityActionText(' go   public ')).toBe('stealth');
    expect(parseVisibilityActionText('')).toBeNull();
    expect(parseVisibilityActionText('AI Visible')).toBeNull();
    expect(parseVisibilityActionText(null)).toBeNull();
    expect(parseVisibilityButtonState('Hide me', false)).toEqual({
      state: 'public',
      disabled: false,
    });

    // Fresh public player (`Hide me`): stays public with zero clicks.
    let publicClicks = 0;
    const freshPublic = await ensurePublicVisibilityState(
      {
        readState: async () => parseVisibilityButtonState('Hide me', false),
        clickToggle: async () => {
          publicClicks += 1;
        },
      },
      { deadlineMs: 1_000, now: () => 0, sleep: async () => {} },
    );
    expect(publicClicks).toBe(0);
    expect(freshPublic).toEqual({
      visibilityStart: 'public',
      visibilityAfter: 'public',
      clickedGoPublic: false,
    });

    // Stealth player (`Go Public`): clicks once and waits for `Hide me`.
    let stealthNow = 0;
    let stealthClicks = 0;
    let stealthLabel = 'Go Public';
    const promotedStealth = await ensurePublicVisibilityState(
      {
        readState: async () => parseVisibilityButtonState(stealthLabel, false),
        clickToggle: async () => {
          stealthClicks += 1;
          stealthLabel = 'Hide me';
        },
      },
      {
        deadlineMs: 1_000,
        now: () => stealthNow,
        sleep: async (ms) => {
          stealthNow += ms;
        },
      },
    );
    expect(stealthClicks).toBe(1);
    expect(promotedStealth).toEqual({
      visibilityStart: 'stealth',
      visibilityAfter: 'public',
      clickedGoPublic: true,
    });

    // Unknown button text: never clicks into stealth or toggles blindly.
    let unknownNow = 0;
    let unknownClicks = 0;
    const unknownRes = await ensurePublicVisibilityState(
      {
        readState: async () => parseVisibilityButtonState('Connecting...', false),
        clickToggle: async () => {
          unknownClicks += 1;
        },
      },
      {
        deadlineMs: 500,
        pollIntervalMs: 250,
        now: () => unknownNow,
        sleep: async (ms) => {
          unknownNow += ms;
        },
      },
    );
    expect(unknownClicks).toBe(0);
    expect(unknownRes).toEqual({
      visibilityStart: null,
      visibilityAfter: null,
      clickedGoPublic: false,
    });

    // Disabled `Go Public` button: does not click.
    let disabledNow = 0;
    let disabledClicks = 0;
    const disabledRes = await ensurePublicVisibilityState(
      {
        readState: async () => parseVisibilityButtonState('Go Public', true),
        clickToggle: async () => {
          disabledClicks += 1;
        },
      },
      {
        deadlineMs: 500,
        pollIntervalMs: 250,
        now: () => disabledNow,
        sleep: async (ms) => {
          disabledNow += ms;
        },
      },
    );
    expect(disabledClicks).toBe(0);
    expect(disabledRes).toEqual({
      visibilityStart: 'stealth',
      visibilityAfter: 'stealth',
      clickedGoPublic: false,
    });

    // Transient unhydrated text before `Hide me` waits and keeps zero clicks.
    let hydratePoll = 0;
    let hydrateNow = 0;
    let hydrateClicks = 0;
    const hydrated: VisibilityButtonSnapshot[] = [
      parseVisibilityButtonState('', false),
      parseVisibilityButtonState('Hide me', false),
    ];
    const hydratedRes = await ensurePublicVisibilityState(
      {
        readState: async () => hydrated[Math.min(hydratePoll++, hydrated.length - 1)] ?? null,
        clickToggle: async () => {
          hydrateClicks += 1;
        },
      },
      {
        deadlineMs: 1_000,
        pollIntervalMs: 100,
        now: () => hydrateNow,
        sleep: async (ms) => {
          hydrateNow += ms;
        },
      },
    );
    expect(hydrateClicks).toBe(0);
    expect(hydratedRes).toEqual({
      visibilityStart: 'public',
      visibilityAfter: 'public',
      clickedGoPublic: false,
    });

    // Fresh read-only traffic check passes when both players start public with zero clicks.
    const freshReadOnlyReport = analyzeTwoPlayerTraffic({
      probes,
      targetUrl: 'https://arcward.app/w/delvor-furraszen/ba-bil/-2.5,1',
      policy: greenPolicy('read-only'),
      health: { env: 'prod', isolation: 'enforce' },
      requests: greenRequests(),
      sockets: greenSockets(),
      playerUi: {
        a: baseUi({ visibilityStart: 'public', visibilityAfter: 'public', clickedGoPublic: false }),
        b: baseUi({ visibilityStart: 'public', visibilityAfter: 'public', clickedGoPublic: false }),
      },
      writeResult: {
        status: 'skipped',
        reason: 'production target forces strictly read-only mode',
      },
      elapsedMs: 3_100,
    });
    expect(freshReadOnlyReport.ok).toBe(true);
    expect(freshReadOnlyReport.checks.poseFramesBothWays.passed).toBe(true);
    expect(freshReadOnlyReport.players.a.clickedGoPublic).toBe(false);
    expect(freshReadOnlyReport.players.b.clickedGoPublic).toBe(false);
  });
});
