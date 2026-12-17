// Playwright two-player shared-world smoke runner (#5904, Gap G7).
// Spawns two isolated headless Chromium contexts on a `/w/<ring>` URL, verifies shard join,
// presence summary (`humanCount >= 2`), Go Public + bidirectional 44-byte binary pose frames,
// single canonical ringKey across all `/_/w/` routes, zero `explorer-local`, and safe writes on
// local `pnpm dev` or explicitly opted-in non-production previews.
import {
  type Browser,
  type BrowserContext,
  chromium,
  type Page,
  type WebSocket as PwWebSocket,
} from 'playwright';
import { browserLaunchOptions } from '../runner.ts';
import {
  analyzeTwoPlayerTraffic,
  extractSharedRouteInfo,
  formatConsoleError,
  freshExchange,
  parseSummaryHumanCount,
} from './analyze.ts';
import { evaluateWritePolicy, mergeQueryFlags } from './args.ts';
import { smokeDisplay } from './display.ts';
import { readRepairs, spectatorProbe, timedProbe } from './probes.ts';
import type {
  CapturedHttpRequest,
  CapturedWsConnection,
  HealthProbeInfo,
  PlayerUiSnapshot,
  Probes,
  TwoPlayerCliOptions,
  TwoPlayerId,
  TwoPlayerReport,
  WritePhaseResult,
} from './types.ts';
import {
  ensurePublicVisibilityState,
  parseVisibilityButtonState,
  type VisibilityButtonSnapshot,
  waitForReloadStealth,
} from './visibility.ts';
import { runWriteRoundTrip } from './writes.ts';

interface MutableWsConnection {
  readonly player: TwoPlayerId;
  readonly socketId: string;
  readonly url: string;
  readonly sentTexts: string[];
  readonly receivedTexts: string[];
  readonly sentBinaryLengths: number[];
  readonly receivedBinaryLengths: number[];
}

interface PlayerSession {
  readonly id: TwoPlayerId;
  readonly context: BrowserContext;
  readonly page: Page;
  readonly pageErrors: string[];
  readonly consoleErrors: string[];
  visibilityStart: string | null;
  visibilityAfter: string | null;
  clickedGoPublic: boolean;
}

const HEALTH_PROBE_TIMEOUT_MS = 5_000;
const VISIBILITY_BTN_SELECTOR =
  '[data-panel="live-presence"] button[data-role="visibility-toggle"]';

async function probeHealth(origin: string): Promise<HealthProbeInfo | null> {
  try {
    const res = await fetch(`${origin}/_/health`, {
      signal: AbortSignal.timeout(HEALTH_PROBE_TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    const raw: unknown = await res.json();
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const rec = raw as Record<string, unknown>;
    return {
      ok: typeof rec.ok === 'boolean' ? rec.ok : undefined,
      env: typeof rec.env === 'string' ? rec.env : undefined,
      isolation: typeof rec.isolation === 'string' ? rec.isolation : undefined,
      db: typeof rec.db === 'string' ? rec.db : undefined,
    };
  } catch {
    return null;
  }
}

function attachNetworkCollectors(
  player: TwoPlayerId,
  page: Page,
  requests: CapturedHttpRequest[],
  sockets: MutableWsConnection[],
  pageErrors: string[],
  consoleErrors: string[],
  proofs: Map<string, string>,
): void {
  let wsSeq = 0;
  page.on('request', (req) => {
    if (req.method() === 'GET' && req.url().endsWith('/repairs')) {
      const proof = req.headers()['x-arcward-ring-spec'];
      if (proof) proofs.set(req.url(), proof);
    }
    requests.push({
      player,
      method: req.method(),
      url: req.url(),
      resourceType: req.resourceType(),
      postData: req.postData(),
    });
  });

  page.on('websocket', (ws: PwWebSocket) => {
    wsSeq += 1;
    const entry: MutableWsConnection = {
      player,
      socketId: `${player}-ws-${wsSeq}`,
      url: ws.url(),
      sentTexts: [],
      receivedTexts: [],
      sentBinaryLengths: [],
      receivedBinaryLengths: [],
    };
    sockets.push(entry);

    ws.on('framesent', ({ payload }) => {
      if (typeof payload === 'string') entry.sentTexts.push(payload);
      else entry.sentBinaryLengths.push(payload.byteLength);
    });
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') entry.receivedTexts.push(payload);
      else entry.receivedBinaryLengths.push(payload.byteLength);
    });
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err instanceof Error ? err.message : String(err));
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(formatConsoleError(msg.text(), msg.location().url));
    }
  });
}

async function pollUntil(
  deadlineMs: number,
  intervalMs: number,
  predicate: () => boolean | Promise<boolean>,
): Promise<boolean> {
  while (Date.now() < deadlineMs) {
    if (await predicate()) return true;
    const remaining = deadlineMs - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(intervalMs, remaining)));
  }
  return Boolean(await predicate());
}

function primaryShardFor(sockets: readonly CapturedWsConnection[], player: TwoPlayerId) {
  let found: {
    readonly ringKey: string;
    readonly rs: number;
    readonly ru: number;
    sent: number;
    received: number;
  } | null = null;
  for (const s of sockets) {
    if (s.player !== player) continue;
    const info = extractSharedRouteInfo(s.url, player, 'ws', 'WS');
    if (!info?.shard || info.shard.readOnly) continue;
    if (!found) {
      found = {
        ringKey: info.ringKey,
        rs: info.shard.rs,
        ru: info.shard.ru,
        sent: s.sentBinaryLengths.length,
        received: s.receivedBinaryLengths.length,
      };
    } else {
      found.sent += s.sentBinaryLengths.length;
      found.received += s.receivedBinaryLengths.length;
    }
  }
  return found;
}

function playerObservedSummaryTwo(
  sockets: readonly CapturedWsConnection[],
  player: TwoPlayerId,
): boolean {
  for (const s of sockets) {
    if (s.player !== player) continue;
    const info = extractSharedRouteInfo(s.url, player, 'ws', 'WS');
    if (info?.routeKind !== 'presence/ws') continue;
    for (const txt of s.receivedTexts) {
      const hc = parseSummaryHumanCount(txt);
      if (hc !== null && hc >= 2) return true;
    }
  }
  return false;
}

async function readVisibilityState(page: Page): Promise<VisibilityButtonSnapshot | null> {
  try {
    const raw = await page.evaluate((sel) => {
      const btn = document.querySelector<HTMLButtonElement>(sel);
      if (!btn) return null;
      return {
        text: btn.textContent ?? '',
        disabled: btn.disabled,
      };
    }, VISIBILITY_BTN_SELECTOR);
    if (!raw) return null;
    return parseVisibilityButtonState(raw.text, raw.disabled);
  } catch {
    return null;
  }
}

async function ensurePublicVisibility(player: PlayerSession, deadlineMs: number): Promise<void> {
  const res = await ensurePublicVisibilityState(
    {
      readState: () => readVisibilityState(player.page),
      clickToggle: async () => {
        await player.page.locator(VISIBILITY_BTN_SELECTOR).click();
      },
    },
    { deadlineMs },
  );
  player.visibilityStart = res.visibilityStart;
  player.visibilityAfter = res.visibilityAfter;
  player.clickedGoPublic = res.clickedGoPublic;
}

async function driveMovementPulse(page: Page, holdMs: number): Promise<void> {
  try {
    await page.evaluate(() => {
      if (!document.querySelector('dialog[open]')) {
        document.querySelector<HTMLCanvasElement>('canvas')?.focus?.();
      }
    });
    await page.keyboard.down('KeyW');
    await new Promise((r) => setTimeout(r, Math.max(250, Math.floor(holdMs / 2))));
    await page.keyboard.down('KeyD');
    await new Promise((r) => setTimeout(r, Math.max(250, Math.floor(holdMs / 2))));
    await page.keyboard.up('KeyD');
    await page.keyboard.up('KeyW');
  } catch {
    // Ignore transient keyboard focus errors during teardown.
  }
}

async function reconnect(
  pageA: Page,
  pageB: Page,
  sockets: MutableWsConnection[],
  opts: TwoPlayerCliOptions,
) {
  // Recovery must not turn a failed initial join into a passing aggregate report.
  if (
    !freshExchange([])(sockets) ||
    !playerObservedSummaryTwo(sockets, 'a') ||
    !playerObservedSummaryTwo(sockets, 'b')
  ) {
    throw new Error('Missing initial two-player summary or bidirectional poses');
  }
  // Public is the default. Only a non-default choice can prove persistence.
  const toggle = pageB.locator(VISIBILITY_BTN_SELECTOR);
  const visible = async (expected: string) =>
    pollUntil(Date.now() + opts.timeoutMs, 150, async () => {
      const button = await readVisibilityState(pageB);
      return button?.state === expected && !button.disabled;
    });
  if (!(await visible('public'))) throw new Error('B not public before reload');
  await toggle.click({ timeout: opts.timeoutMs });
  if (!(await visible('stealth'))) throw new Error('B could not hide');
  const start = sockets.length;
  const previousTexts = new Map(sockets.map((s) => [s.socketId, s.receivedTexts.length]));
  await pageB.reload({ waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
  await waitForReloadStealth(() => readVisibilityState(pageB), {
    deadlineMs: Date.now() + opts.timeoutMs,
  });
  await toggle.click({ timeout: opts.timeoutMs });
  if (!(await visible('public'))) throw new Error('B could not go public again');
  const joined = await pollUntil(Date.now() + opts.timeoutMs, 150, () => {
    const next = sockets.slice(start);
    const fresh = sockets.map((s) => ({
      ...s,
      receivedTexts: s.receivedTexts.slice(previousTexts.get(s.socketId) ?? 0),
    }));
    return (
      !!primaryShardFor(next, 'b') &&
      playerObservedSummaryTwo(next, 'b') &&
      playerObservedSummaryTwo(fresh, 'a')
    );
  });
  if (!joined) throw new Error('Missing new B primary shard or fresh two-human summaries');
  const exchanged = freshExchange(sockets);
  const deadline = Date.now() + opts.poseWaitMs;
  do {
    await Promise.all([driveMovementPulse(pageA, 800), driveMovementPulse(pageB, 800)]);
    if (exchanged(sockets)) return;
  } while (Date.now() < deadline);
  throw new Error('No fresh bidirectional poses on the same primary shard');
}

/** Runs the full Playwright two-player shared-world smoke verification against `opts.url`. */
export async function runTwoPlayerSmoke(opts: TwoPlayerCliOptions): Promise<TwoPlayerReport> {
  const startedAt = Date.now();
  const parsed = new URL(opts.url);
  const health = await probeHealth(parsed.origin);
  const policy = evaluateWritePolicy({
    url: opts.url,
    health,
    requestedWriteMode: opts.requestedWriteMode,
  });

  const emptyUi = (): PlayerUiSnapshot => ({
    visibilityStart: null,
    visibilityAfter: null,
    clickedGoPublic: false,
    pageErrors: [],
    consoleErrors: [],
  });

  const skipped = { status: 'skipped', elapsedMs: 0, reason: 'not reached' } as const;
  const probes: Probes = {
    reconnect: skipped,
    repairsSnapshot: skipped,
    spectatorDenied: {
      ...skipped,
      reason: policy.mode === 'read-only' ? policy.reason : 'not reached',
    },
  };
  if (!policy.ok) {
    return analyzeTwoPlayerTraffic({
      targetUrl: opts.url,
      policy,
      health,
      probes,
      requests: [],
      sockets: [],
      playerUi: { a: emptyUi(), b: emptyUi() },
      writeResult: { status: 'skipped', reason: policy.reason },
      elapsedMs: Date.now() - startedAt,
      fatalError: policy.error,
    });
  }

  const requests: CapturedHttpRequest[] = [];
  const sockets: MutableWsConnection[] = [];
  let browser: Browser | undefined;
  let playerA: PlayerSession | undefined;
  let playerB: PlayerSession | undefined;
  let writeResult: WritePhaseResult =
    policy.mode === 'read-only'
      ? { status: 'skipped', reason: policy.reason }
      : { status: 'failed', reason: 'write phase did not execute' };
  let fatalError: string | undefined;

  try {
    const launch = browserLaunchOptions(
      opts.headless,
      opts.chromeArgs,
      process.env.ARCWARD_CHROMIUM,
      process.platform,
      opts.channel,
    );
    browser = await chromium.launch(launch);
    const display = smokeDisplay(parsed, launch);
    const contextA = await browser.newContext(display);
    const contextB = await browser.newContext(display);
    const pageA = await contextA.newPage();
    const pageB = await contextB.newPage();

    playerA = {
      id: 'a',
      context: contextA,
      page: pageA,
      pageErrors: [],
      consoleErrors: [],
      visibilityStart: null,
      visibilityAfter: null,
      clickedGoPublic: false,
    };
    playerB = {
      id: 'b',
      context: contextB,
      page: pageB,
      pageErrors: [],
      consoleErrors: [],
      visibilityStart: null,
      visibilityAfter: null,
      clickedGoPublic: false,
    };

    // Use each browser's proof only for the exact same-origin snapshot URL.
    const proofsA = new Map<string, string>();
    const proofsB = new Map<string, string>();
    attachNetworkCollectors(
      'a',
      pageA,
      requests,
      sockets,
      playerA.pageErrors,
      playerA.consoleErrors,
      proofsA,
    );
    attachNetworkCollectors(
      'b',
      pageB,
      requests,
      sockets,
      playerB.pageErrors,
      playerB.consoleErrors,
      proofsB,
    );

    mergeQueryFlags(parsed, 'ring-repairs');
    await Promise.all([
      pageA.goto(parsed.href, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs }),
      pageB.goto(parsed.href, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs }),
    ]);

    const bootDeadline = Date.now() + opts.timeoutMs;
    await pollUntil(bootDeadline, 150, () => {
      const sA = primaryShardFor(sockets, 'a');
      const sB = primaryShardFor(sockets, 'b');
      return (
        sA !== null &&
        sB !== null &&
        playerObservedSummaryTwo(sockets, 'a') &&
        playerObservedSummaryTwo(sockets, 'b')
      );
    });

    await Promise.all([
      ensurePublicVisibility(playerA, Math.max(Date.now() + 2_000, bootDeadline)),
      ensurePublicVisibility(playerB, Math.max(Date.now() + 2_000, bootDeadline)),
    ]);

    const poseDeadline = Date.now() + opts.poseWaitMs;
    while (Date.now() < poseDeadline) {
      const pA = primaryShardFor(sockets, 'a');
      const pB = primaryShardFor(sockets, 'b');
      if (pA && pB && pA.sent > 0 && pA.received > 0 && pB.sent > 0 && pB.received > 0) {
        break;
      }
      await Promise.all([driveMovementPulse(pageA, 800), driveMovementPulse(pageB, 800)]);
      await new Promise((r) => setTimeout(r, 250));
    }

    const sA = primaryShardFor(sockets, 'a');
    probes.repairsSnapshot = await timedProbe(async () => {
      if (!sA) throw new Error('No primary shard for repairs');
      const snapshot = `${parsed.origin}/_/w/${encodeURIComponent(sA.ringKey)}/repairs`;
      await pollUntil(
        Date.now() + opts.timeoutMs,
        150,
        () => proofsA.has(snapshot) && proofsB.has(snapshot),
      );
      await readRepairs(
        parsed.origin,
        sA.ringKey,
        contextA.request,
        contextB.request,
        { a: proofsA.get(snapshot), b: proofsB.get(snapshot) },
        opts.pollTimeoutMs,
      );
    });
    probes.spectatorDenied = await spectatorProbe(policy, parsed.origin, opts.pollTimeoutMs);
    if (policy.mode === 'write') {
      if (!sA) {
        writeResult = { status: 'failed', reason: 'Player A never joined a primary shard WS' };
      } else {
        const snapshot = `${parsed.origin}/_/w/${encodeURIComponent(sA.ringKey)}/repairs`;
        const specHeader = proofsA.get(snapshot);
        writeResult = specHeader
          ? await runWriteRoundTrip({
              pageA,
              pageB,
              ringKey: sA.ringKey,
              specHeader,
              rs: sA.rs,
              ru: sA.ru,
              pollTimeoutMs: opts.pollTimeoutMs,
              keepWrites: opts.keepWrites,
            })
          : { status: 'failed', reason: 'Missing ring spec on Player A repairs snapshot' };
      }
    }

    probes.reconnect = await timedProbe(() => reconnect(pageA, pageB, sockets, opts));
  } catch (err) {
    fatalError = err instanceof Error ? err.message : String(err);
  } finally {
    await Promise.all([
      playerA?.context.close().catch(() => {}),
      playerB?.context.close().catch(() => {}),
    ]);
    await browser?.close().catch(() => {});
  }

  return analyzeTwoPlayerTraffic({
    targetUrl: opts.url,
    policy,
    health,
    probes,
    requests,
    sockets,
    playerUi: {
      a: playerA
        ? {
            visibilityStart: playerA.visibilityStart,
            visibilityAfter: playerA.visibilityAfter,
            clickedGoPublic: playerA.clickedGoPublic,
            pageErrors: playerA.pageErrors,
            consoleErrors: playerA.consoleErrors,
          }
        : emptyUi(),
      b: playerB
        ? {
            visibilityStart: playerB.visibilityStart,
            visibilityAfter: playerB.visibilityAfter,
            clickedGoPublic: playerB.clickedGoPublic,
            pageErrors: playerB.pageErrors,
            consoleErrors: playerB.consoleErrors,
          }
        : emptyUi(),
    },
    writeResult,
    elapsedMs: Date.now() - startedAt,
    ...(fatalError ? { fatalError } : {}),
  });
}
