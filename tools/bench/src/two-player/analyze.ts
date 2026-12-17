// Pure network traffic and WebSocket frame analyzer for two-player smoke verification (#5904, Gap G7).
import type {
  CapturedHttpRequest,
  CapturedWsConnection,
  ExplorerLocalLeak,
  HealthProbeInfo,
  PlayerUiSnapshot,
  Probes,
  SharedRouteSample,
  TwoPlayerId,
  TwoPlayerReport,
  WritePhaseResult,
  WritePolicyDecision,
} from './types.ts';

export const POSE_PACKET_BYTES = 44;

/** Chromium puts the status in the message and the failed resource in its location. */
export function formatConsoleError(text: string, location: string): string {
  if (!text.startsWith('Failed to load resource:')) return text;
  const url = URL.parse(location);
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return text;
  return `${text} [${url.pathname}]`;
}

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Extracts `/_/w/:ringKey/<route>` metadata from an HTTP or WebSocket URL, ignoring `/_/w/directory`. */
export function extractSharedRouteInfo(
  rawUrl: string,
  player: TwoPlayerId,
  transport: 'http' | 'ws',
  method: string,
): SharedRouteSample | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  const prefix = '/_/w/';
  if (!parsed.pathname.startsWith(prefix)) return null;
  const segs = parsed.pathname
    .slice(prefix.length)
    .split('/')
    .filter((s) => s.length > 0);
  if (segs.length < 2) return null;

  const rawRingKey = segs[0] ?? '';
  const ringKey = safeDecodeSegment(rawRingKey);
  const sub = segs.slice(1);
  const routeKind =
    sub[0] === 'shard' && sub.length >= 4
      ? 'shard/ws'
      : sub[0] === 'presence' && sub[1]
        ? `presence/${sub[1]}`
        : (sub[0] ?? 'unknown');

  let shard: { readonly rs: number; readonly ru: number; readonly readOnly: boolean } | undefined;
  if (sub[0] === 'shard' && sub.length >= 4 && sub[3] === 'ws') {
    const rs = Number(sub[1]);
    const ru = Number(sub[2]);
    if (Number.isSafeInteger(rs) && Number.isSafeInteger(ru)) {
      shard = { rs, ru, readOnly: parsed.searchParams.get('ro') === '1' };
    }
  }

  return {
    player,
    transport,
    method,
    rawRingKey,
    ringKey,
    routeKind,
    url: rawUrl,
    ...(shard ? { shard } : {}),
  };
}

/** Parses `humanCount` from a RingPresenceDO `summary` JSON message, or returns `null`. */
export function parseSummaryHumanCount(text: string): number | null {
  if (text?.[0] !== '{') return null;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (rec.type !== 'summary') return null;
    const hc = rec.humanCount;
    return typeof hc === 'number' && Number.isSafeInteger(hc) && hc >= 0 ? hc : null;
  } catch {
    return null;
  }
}

function isPassivePresenceHeartbeatPath(rawUrl: string): boolean {
  try {
    return /^\/_\/w\/[^/]+\/presence\/heartbeat$/.test(new URL(rawUrl).pathname);
  } catch {
    return false;
  }
}

function findPrimaryShard(sockets: readonly CapturedWsConnection[], player: TwoPlayerId) {
  let shardKey: string | null = null;
  let ringKey: string | null = null;
  let sent = 0;
  let received = 0;
  let validPacketSizes = true;
  for (const sock of sockets) {
    if (sock.player !== player) continue;
    const info = extractSharedRouteInfo(sock.url, player, 'ws', 'WS');
    if (!info?.shard || info.shard.readOnly) continue;
    shardKey = `${info.shard.rs}/${info.shard.ru}`;
    ringKey = info.ringKey;
    sent += sock.sentBinaryLengths.length;
    received += sock.receivedBinaryLengths.length;
    for (const len of [...sock.sentBinaryLengths, ...sock.receivedBinaryLengths]) {
      if (len < POSE_PACKET_BYTES || len % POSE_PACKET_BYTES !== 0) validPacketSizes = false;
    }
  }
  return { shardKey, ringKey, sent, received, validPacketSizes };
}

/** Checkpoint the latest primary sockets only; old or border frames cannot prove recovery. */
export function freshExchange(before: readonly CapturedWsConnection[]) {
  const counts = new Map(
    before.map((s) => [
      s.socketId,
      { sent: s.sentBinaryLengths.length, received: s.receivedBinaryLengths.length },
    ]),
  );
  return (after: readonly CapturedWsConnection[], phase: 'sending' | 'exchange' = 'exchange') => {
    const latest = (player: TwoPlayerId) =>
      after.findLast((s) => {
        if (s.player !== player) return false;
        const shard = extractSharedRouteInfo(s.url, player, 'ws', 'WS')?.shard;
        return shard && !shard.readOnly;
      });
    const delta = (s: CapturedWsConnection) => ({
      ...s,
      sentBinaryLengths: s.sentBinaryLengths.slice(counts.get(s.socketId)?.sent ?? 0),
      receivedBinaryLengths: s.receivedBinaryLengths.slice(counts.get(s.socketId)?.received ?? 0),
    });
    const a = latest('a'),
      b = latest('b');
    if (!a || !b) return false;
    const sa = findPrimaryShard([delta(a)], 'a'),
      sb = findPrimaryShard([delta(b)], 'b');
    return (
      sa.shardKey === sb.shardKey &&
      sa.ringKey === sb.ringKey &&
      [sa, sb].every(
        (s) => s.validPacketSizes && s.sent > 0 && (phase === 'sending' || s.received > 0),
      )
    );
  };
}

function collectSummaryCounts(
  sockets: readonly CapturedWsConnection[],
  player: TwoPlayerId,
): readonly number[] {
  const counts: number[] = [];
  for (const sock of sockets) {
    if (sock.player !== player) continue;
    const info = extractSharedRouteInfo(sock.url, player, 'ws', 'WS');
    if (info?.routeKind !== 'presence/ws') continue;
    for (const msg of sock.receivedTexts) {
      const hc = parseSummaryHumanCount(msg);
      if (hc !== null) counts.push(hc);
    }
  }
  return counts;
}

function collectExplorerLocalLeaks(
  requests: readonly CapturedHttpRequest[],
  sockets: readonly CapturedWsConnection[],
): ExplorerLocalLeak[] {
  const leaks: ExplorerLocalLeak[] = [];
  const NEEDLE = 'explorer-local';
  for (const req of requests) {
    if (req.url.toLowerCase().includes(NEEDLE)) {
      leaks.push({
        player: req.player,
        source: 'http-url',
        url: req.url,
        detail: `${req.method} URL contains ${NEEDLE}`,
      });
    }
    if (req.postData?.toLowerCase().includes(NEEDLE)) {
      leaks.push({
        player: req.player,
        source: 'http-body',
        url: req.url,
        detail: `${req.method} request body contains ${NEEDLE}`,
      });
    }
  }
  for (const sock of sockets) {
    if (sock.url.toLowerCase().includes(NEEDLE)) {
      leaks.push({
        player: sock.player,
        source: 'ws-url',
        url: sock.url,
        detail: `WebSocket URL contains ${NEEDLE}`,
      });
    }
    if (sock.sentTexts.some((m) => m.toLowerCase().includes(NEEDLE))) {
      leaks.push({
        player: sock.player,
        source: 'ws-sent',
        url: sock.url,
        detail: `WebSocket sent frame contains ${NEEDLE}`,
      });
    }
  }
  return leaks;
}

/** Evaluates all shared-world smoke invariants across both players' captured traffic and actions. */
export function analyzeTwoPlayerTraffic(input: {
  readonly targetUrl: string;
  readonly policy: WritePolicyDecision;
  readonly health: HealthProbeInfo | null;
  readonly requests: readonly CapturedHttpRequest[];
  readonly sockets: readonly CapturedWsConnection[];
  readonly playerUi: {
    readonly a: PlayerUiSnapshot;
    readonly b: PlayerUiSnapshot;
  };
  readonly probes: Probes;
  readonly writeResult: WritePhaseResult;
  readonly elapsedMs: number;
  readonly fatalError?: string;
}): TwoPlayerReport {
  const parsed = new URL(input.targetUrl);
  const shardA = findPrimaryShard(input.sockets, 'a');
  const shardB = findPrimaryShard(input.sockets, 'b');

  const sameShardPassed =
    shardA.shardKey !== null &&
    shardB.shardKey !== null &&
    shardA.shardKey === shardB.shardKey &&
    shardA.ringKey !== null &&
    shardA.ringKey === shardB.ringKey;

  const countsA = collectSummaryCounts(input.sockets, 'a');
  const countsB = collectSummaryCounts(input.sockets, 'b');
  const maxA = countsA.length > 0 ? Math.max(...countsA) : 0;
  const maxB = countsB.length > 0 ? Math.max(...countsB) : 0;
  const summaryCount2Passed = maxA >= 2 && maxB >= 2;

  const poseValidSizes = shardA.validPacketSizes && shardB.validPacketSizes;
  const poseFramesPassed =
    shardA.sent > 0 &&
    shardA.received > 0 &&
    shardB.sent > 0 &&
    shardB.received > 0 &&
    poseValidSizes &&
    input.playerUi.a.visibilityAfter === 'public' &&
    input.playerUi.b.visibilityAfter === 'public';

  const sharedSamples: SharedRouteSample[] = [];
  for (const req of input.requests) {
    const info = extractSharedRouteInfo(req.url, req.player, 'http', req.method);
    if (info) sharedSamples.push(info);
  }
  for (const sock of input.sockets) {
    const info = extractSharedRouteInfo(sock.url, sock.player, 'ws', 'WS');
    if (info) sharedSamples.push(info);
  }

  const routesByKeyMap = new Map<string, Set<string>>();
  for (const sample of sharedSamples) {
    let set = routesByKeyMap.get(sample.ringKey);
    if (!set) {
      set = new Set<string>();
      routesByKeyMap.set(sample.ringKey, set);
    }
    set.add(`${sample.transport}:${sample.method} ${sample.routeKind}`);
  }
  const distinctRingKeys = [...routesByKeyMap.keys()];
  const routesByRingKey: Record<string, readonly string[]> = {};
  for (const [key, set] of routesByKeyMap.entries()) {
    routesByRingKey[key] = [...set].sort();
  }
  const sameRingKeyPassed = sharedSamples.length > 0 && distinctRingKeys.length === 1;

  const leaks = collectExplorerLocalLeaks(input.requests, input.sockets);
  const noExplorerLocalPassed = leaks.length === 0;

  const mutatingRequests: {
    readonly player: TwoPlayerId;
    readonly method: string;
    readonly url: string;
  }[] = [];
  if (input.policy.mode === 'read-only') {
    const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
    for (const req of input.requests) {
      if (!MUTATING.has(req.method.toUpperCase())) continue;
      try {
        if (!new URL(req.url).pathname.startsWith('/_/w/')) continue;
      } catch {
        continue;
      }
      if (!isPassivePresenceHeartbeatPath(req.url)) {
        mutatingRequests.push({ player: req.player, method: req.method, url: req.url });
      }
    }
  }
  const readOnlySafetyPassed = input.policy.mode === 'write' || mutatingRequests.length === 0;
  const writesPassed =
    input.policy.mode === 'read-only'
      ? input.writeResult.status !== 'failed'
      : input.writeResult.status === 'passed';

  const allOk =
    !input.fatalError &&
    sameShardPassed &&
    summaryCount2Passed &&
    poseFramesPassed &&
    sameRingKeyPassed &&
    noExplorerLocalPassed &&
    readOnlySafetyPassed &&
    writesPassed &&
    input.probes.reconnect.status === 'passed' &&
    input.probes.repairsSnapshot.status === 'passed' &&
    input.probes.spectatorDenied.status === (input.policy.mode === 'write' ? 'passed' : 'skipped');

  return {
    v: 1,
    ok: allOk,
    target: {
      url: input.targetUrl,
      origin: parsed.origin,
      pathname: parsed.pathname,
      env:
        input.health?.env ??
        (input.policy.isLocal ? 'dev' : input.policy.isProduction ? 'prod' : 'unknown'),
      isolation: input.health?.isolation ?? null,
      writeMode: input.policy.mode,
      writePolicyReason: input.policy.reason,
    },
    players: {
      a: {
        visibilityStart: input.playerUi.a.visibilityStart,
        visibilityAfter: input.playerUi.a.visibilityAfter,
        clickedGoPublic: input.playerUi.a.clickedGoPublic,
        shardKey: shardA.shardKey,
        summaryHumanCounts: countsA,
        binaryPoseSentFrames: shardA.sent,
        binaryPoseReceivedFrames: shardA.received,
        pageErrors: input.playerUi.a.pageErrors,
        consoleErrors: input.playerUi.a.consoleErrors,
      },
      b: {
        visibilityStart: input.playerUi.b.visibilityStart,
        visibilityAfter: input.playerUi.b.visibilityAfter,
        clickedGoPublic: input.playerUi.b.clickedGoPublic,
        shardKey: shardB.shardKey,
        summaryHumanCounts: countsB,
        binaryPoseSentFrames: shardB.sent,
        binaryPoseReceivedFrames: shardB.received,
        pageErrors: input.playerUi.b.pageErrors,
        consoleErrors: input.playerUi.b.consoleErrors,
      },
    },
    checks: {
      ...input.probes,
      sameShard: {
        passed: sameShardPassed,
        shardA: shardA.shardKey,
        shardB: shardB.shardKey,
        ringKeyA: shardA.ringKey,
        ringKeyB: shardB.ringKey,
      },
      summaryCount2: {
        passed: summaryCount2Passed,
        observedA: countsA,
        observedB: countsB,
        maxA,
        maxB,
      },
      poseFramesBothWays: {
        passed: poseFramesPassed,
        sentA: shardA.sent,
        receivedA: shardA.received,
        sentB: shardB.sent,
        receivedB: shardB.received,
        validPacketSizesOnly: poseValidSizes,
      },
      sameRingKey: {
        passed: sameRingKeyPassed,
        distinctRingKeys,
        routesByRingKey,
        sampleCount: sharedSamples.length,
      },
      noExplorerLocal: {
        passed: noExplorerLocalPassed,
        leaks,
      },
      readOnlySafety: {
        passed: readOnlySafetyPassed,
        mutatingRequests,
      },
      writes: input.writeResult,
    },
    elapsedMs: Math.round(input.elapsedMs),
    ...(input.fatalError ? { error: input.fatalError } : {}),
  };
}
