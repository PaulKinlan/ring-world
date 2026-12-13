// Client-side SK5 hand-off & take-back lifecycle controller (#4879, Design 39 §7).
import { dedupeAndOrderReplayOps, formatSidekickHandoffReport } from './report.ts';
import type {
  HandoffControllerConfig,
  HandoffOutcome,
  HandoffTriggerReason,
  LeaseStorageLike,
  SidekickHandoffReport,
  SidekickLease,
  SidekickOwnerAuth,
  SidekickResolvedSnapshot,
  SidekickRunnerMode,
  SidekickSnapshot,
  SidekickWorldScope,
  TakeBackOutcome,
} from './types.ts';

interface PersistedLeaseRecord {
  readonly mode: SidekickRunnerMode;
  readonly lease: SidekickLease | null;
  readonly leaseVersion: number;
  readonly uncertainDelivery: boolean;
  readonly lastAppliedSeq: number;
  readonly stagedTaskCount: number;
  readonly activeTabId: string | null;
  readonly updatedAtMs: number;
}

export interface HandoffEventTarget {
  addEventListener(type: string, fn: (ev?: unknown) => void): void;
  removeEventListener(type: string, fn: (ev?: unknown) => void): void;
}

export interface HandoffDocumentTarget extends HandoffEventTarget {
  readonly visibilityState?: string;
  readonly hidden?: boolean;
}

export interface SidekickHandoffController {
  readonly mode: SidekickRunnerMode;
  readonly lease: SidekickLease | null;
  setOptInEnabled(enabled: boolean): void;
  setOwnerAuth(auth: SidekickOwnerAuth): void;
  setWorldScope(scope: SidekickWorldScope): void;
  stageSnapshot(): Promise<boolean>;
  handOffNow(reason?: HandoffTriggerReason): Promise<HandoffOutcome>;
  takeBackIfNeeded(opts?: { readonly probeServer?: boolean }): Promise<TakeBackOutcome>;
  handleVisibilityChange(hidden: boolean): void;
  handlePageHide(): Promise<void>;
  handlePageShow(persisted?: boolean): Promise<void>;
  onRingChange(): void;
  attach(win?: HandoffEventTarget, doc?: HandoffDocumentTarget): void;
  dispose(): void;
}

const DEFAULT_LONG_HIDE_MS = 60_000;
let tabCounter = 0;

function nextTabId(): string {
  tabCounter += 1;
  return `tab-${tabCounter}`;
}

function readLeaseRecord(
  storage: LeaseStorageLike | null,
  key: string,
): PersistedLeaseRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const r = parsed as Record<string, unknown>;
    const mode = r.mode;
    if (
      mode !== 'client' &&
      mode !== 'handing-off' &&
      mode !== 'server' &&
      mode !== 'taking-back'
    ) {
      return null;
    }
    return {
      mode,
      lease: (r.lease as SidekickLease | null) ?? null,
      leaseVersion:
        typeof r.leaseVersion === 'number' && Number.isSafeInteger(r.leaseVersion)
          ? r.leaseVersion
          : 0,
      uncertainDelivery: Boolean(r.uncertainDelivery),
      lastAppliedSeq:
        typeof r.lastAppliedSeq === 'number' && Number.isSafeInteger(r.lastAppliedSeq)
          ? r.lastAppliedSeq
          : 0,
      stagedTaskCount: typeof r.stagedTaskCount === 'number' ? r.stagedTaskCount : 0,
      activeTabId: typeof r.activeTabId === 'string' ? r.activeTabId : null,
      updatedAtMs: typeof r.updatedAtMs === 'number' ? r.updatedAtMs : 0,
    };
  } catch {
    return null;
  }
}

export function createSidekickHandoffController(
  config: HandoffControllerConfig,
): SidekickHandoffController {
  const storage = config.leaseStorage ?? null;
  const storageKey = `sidekick-handoff-v1:${config.sidekick.sidekick}`;
  const tabId = config.tabId ?? nextTabId();
  const longHideMs = Math.max(100, config.longHideMs ?? DEFAULT_LONG_HIDE_MS);
  const now = config.now ?? (() => Date.now());
  const setTimer = config.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer =
    config.clearTimer ?? ((h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>));

  let worldScope = config.worldScope;
  let optInEnabled = config.optInEnabled;
  let ownerAuth = config.ownerAuth;
  let mode: SidekickRunnerMode = 'client';
  let lease: SidekickLease | null = null;
  let leaseVersion = 0;
  let uncertainDelivery = false;
  let lastAppliedSeq = 0;
  let stagedTaskCount = 0;
  let stagedSnapshot: SidekickResolvedSnapshot | null = null;
  let hideTimer: unknown = null;
  let disposed = false;
  let inFlightHandoff: Promise<HandoffOutcome> | null = null;
  let inFlightTakeBack: Promise<TakeBackOutcome> | null = null;
  let detachListeners: (() => void) | null = null;

  const existing = readLeaseRecord(storage, storageKey);
  if (existing) {
    mode =
      existing.mode === 'handing-off' || existing.mode === 'taking-back' ? 'server' : existing.mode;
    lease = existing.lease;
    leaseVersion = existing.leaseVersion;
    uncertainDelivery = existing.uncertainDelivery;
    lastAppliedSeq = existing.lastAppliedSeq;
    stagedTaskCount = existing.stagedTaskCount;
  }

  function persistState(): void {
    if (!storage) return;
    const rec: PersistedLeaseRecord = {
      mode,
      lease,
      leaseVersion,
      uncertainDelivery,
      lastAppliedSeq,
      stagedTaskCount,
      activeTabId: mode === 'client' ? tabId : null,
      updatedAtMs: now(),
    };
    try {
      storage.setItem(storageKey, JSON.stringify(rec));
    } catch {
      // Best-effort lease persistence only.
    }
  }

  function setMode(nextMode: SidekickRunnerMode, nextLease: SidekickLease | null = lease): void {
    mode = nextMode;
    lease = nextLease;
    if (nextLease && nextLease.version > leaseVersion) {
      leaseVersion = nextLease.version;
    }
    persistState();
    config.onStateChange?.(mode, lease);
  }

  function cancelHideTimer(): void {
    if (hideTimer !== null) {
      clearTimer(hideTimer);
      hideTimer = null;
    }
  }

  function checkEligibility():
    | { readonly ok: true; readonly ownerId: string; readonly bearerToken?: string | null }
    | {
        readonly ok: false;
        readonly reason: 'opt_in_required' | 'owner_auth_required' | 'shared_world_unsupported';
      } {
    if (worldScope !== 'private') return { ok: false, reason: 'shared_world_unsupported' };
    if (!optInEnabled) return { ok: false, reason: 'opt_in_required' };
    if (
      !ownerAuth.authenticated ||
      !ownerAuth.ownerId ||
      ownerAuth.ownerId !== config.sidekick.ownerId ||
      !config.sidekick.sidekick.startsWith(`${ownerAuth.ownerId}:`)
    ) {
      return { ok: false, reason: 'owner_auth_required' };
    }
    return { ok: true, ownerId: ownerAuth.ownerId, bearerToken: ownerAuth.bearerToken };
  }

  async function stageSnapshot(): Promise<boolean> {
    if (disposed || mode !== 'client') return false;
    const gate = checkEligibility();
    if (!gate.ok) return false;
    try {
      const snap = await config.snapshotProvider();
      if (disposed || mode !== 'client') return false;
      if (snap.state.ownerId !== gate.ownerId || snap.state.sidekick !== config.sidekick.sidekick) {
        return false;
      }
      stagedSnapshot = snap;
      return snap.state.queue.length > 0;
    } catch {
      return false;
    }
  }

  async function executeHandoff(
    resolved: SidekickResolvedSnapshot,
    useBeacon: boolean,
    keepalive: boolean,
    bearerToken?: string | null,
  ): Promise<HandoffOutcome> {
    if (resolved.state.queue.length === 0) {
      setMode('client', lease);
      return { ok: false, reason: 'empty_queue' };
    }
    // Pause local client runner BEFORE network transfer so two runners never tick concurrently.
    config.simBridge.pauseClientRunner();
    stagedTaskCount = resolved.state.queue.length;
    uncertainDelivery = true;
    setMode('handing-off', lease);

    const res = await config.transport.handoff(
      config.sidekick.sidekick,
      {
        worldScope: 'private',
        leaseVersion,
        snapshot: {
          spec: resolved.spec,
          state: resolved.state,
          areaEdits: resolved.areaEdits,
        },
        resolvedRefs: resolved.resolvedRefs,
      },
      { useBeacon, keepalive, bearerToken },
    );

    if (!res.ok) {
      if (res.lease) lease = res.lease;
      // If server already holds an active lease conflict, keep client paused in 'server' mode.
      if (res.status === 409) {
        uncertainDelivery = false;
        setMode('server', res.lease ?? lease);
      } else {
        uncertainDelivery = false;
        setMode('client', lease);
        await config.simBridge.resumeClientRunner(null, []);
      }
      return { ok: false, reason: 'rejected' };
    }

    uncertainDelivery = Boolean(res.queuedViaBeacon);
    const nextLease = res.lease ?? lease;
    stagedSnapshot = null;
    setMode('server', nextLease);
    return { ok: true, lease: nextLease, queuedViaBeacon: Boolean(res.queuedViaBeacon) };
  }

  async function handOffNow(reason: HandoffTriggerReason = 'manual'): Promise<HandoffOutcome> {
    if (disposed) return { ok: false, reason: 'disposed' };
    cancelHideTimer();
    if (inFlightHandoff) return inFlightHandoff;
    if (mode !== 'client') return { ok: false, reason: 'busy' };

    const gate = checkEligibility();
    if (!gate.ok) return { ok: false, reason: gate.reason };

    const p = (async (): Promise<HandoffOutcome> => {
      const resolved =
        reason === 'pagehide' && stagedSnapshot ? stagedSnapshot : await config.snapshotProvider();
      if (disposed) return { ok: false, reason: 'disposed' };
      if (
        resolved.state.ownerId !== gate.ownerId ||
        resolved.state.sidekick !== config.sidekick.sidekick
      ) {
        return { ok: false, reason: 'owner_auth_required' };
      }
      return executeHandoff(
        resolved,
        reason === 'pagehide',
        reason === 'pagehide' || reason === 'visibility_timeout',
        gate.bearerToken,
      );
    })();

    inFlightHandoff = p;
    try {
      return await p;
    } finally {
      if (inFlightHandoff === p) inFlightHandoff = null;
    }
  }

  async function takeBackIfNeeded(opts?: {
    readonly probeServer?: boolean;
  }): Promise<TakeBackOutcome> {
    if (disposed) return { ok: false, reason: 'disposed' };
    if (inFlightTakeBack) return inFlightTakeBack;
    if (inFlightHandoff) await inFlightHandoff.catch(() => {});

    const stored = readLeaseRecord(storage, storageKey);
    if (stored) {
      if (stored.leaseVersion > leaseVersion) leaseVersion = stored.leaseVersion;
      if (stored.lastAppliedSeq > lastAppliedSeq) lastAppliedSeq = stored.lastAppliedSeq;
      if (stored.uncertainDelivery) uncertainDelivery = true;
      if (stored.mode === 'server') mode = 'server';
      if (stored.lease) lease = stored.lease;
    }

    const shouldProbe =
      Boolean(opts?.probeServer) &&
      checkEligibility().ok &&
      mode === 'client' &&
      !uncertainDelivery;
    if (mode === 'client' && !uncertainDelivery && lease?.holder !== 'server' && !shouldProbe) {
      return { ok: true, restored: false, report: null, opsApplied: 0 };
    }

    const p = (async (): Promise<TakeBackOutcome> => {
      const bearerToken = ownerAuth.bearerToken;
      let expectedVersion = leaseVersion;

      if (uncertainDelivery || mode === 'server' || shouldProbe) {
        const st = await config.transport.status(config.sidekick.sidekick, { bearerToken });
        if (st.ok) {
          const serverNeedsTakeBack =
            st.lease?.holder === 'server' || st.active || (st.completedOps ?? 0) > 0;
          if (st.empty || !serverNeedsTakeBack) {
            const wasUncertain = uncertainDelivery || mode === 'server';
            uncertainDelivery = false;
            if (wasUncertain) {
              setMode('client', st.lease ?? lease);
              await config.simBridge.resumeClientRunner(null, []);
            }
            return { ok: true, restored: false, report: null, opsApplied: 0 };
          }
          if (st.lease) {
            lease = st.lease;
            expectedVersion = st.lease.version;
            leaseVersion = st.lease.version;
          }
        } else if (shouldProbe) {
          return { ok: true, restored: false, report: null, opsApplied: 0 };
        }
      }

      setMode('taking-back', lease);
      let tb = await config.transport.takeBack(config.sidekick.sidekick, expectedVersion, {
        bearerToken,
      });

      if (!tb.ok && tb.status === 409 && tb.lease && tb.lease.holder === 'server') {
        tb = await config.transport.takeBack(config.sidekick.sidekick, tb.lease.version, {
          bearerToken,
        });
      }

      if (!tb.ok) {
        if (tb.status === 404) {
          uncertainDelivery = false;
          setMode('client', null);
          await config.simBridge.resumeClientRunner(null, []);
          return { ok: true, restored: false, report: null, opsApplied: 0 };
        }
        setMode('server', tb.lease ?? lease);
        return { ok: false, reason: tb.code };
      }

      const { unseen, nextCursorSeq } = dedupeAndOrderReplayOps(tb.ops, lastAppliedSeq);
      const restoredSnapshot: SidekickSnapshot | null = tb.state
        ? {
            spec: stagedSnapshot?.spec ?? (await config.snapshotProvider()).spec,
            state: tb.state,
            areaEdits: tb.finalAreaEdits,
          }
        : null;

      await config.simBridge.resumeClientRunner(restoredSnapshot, unseen);
      lastAppliedSeq = nextCursorSeq;
      uncertainDelivery = false;
      const report: SidekickHandoffReport = formatSidekickHandoffReport(
        tb.state,
        unseen,
        tb.events,
        tb.stopReason,
        stagedTaskCount,
      );
      stagedTaskCount = 0;

      // Acknowledge take-back so SidekickDO purges private /r/ snapshot state.
      await config.transport.ack(config.sidekick.sidekick, tb.lease.version, {
        bearerToken,
        keepalive: true,
      });

      setMode('client', tb.lease);
      config.onReport?.(report);
      return { ok: true, restored: true, report, opsApplied: unseen.length };
    })();

    inFlightTakeBack = p;
    try {
      return await p;
    } finally {
      if (inFlightTakeBack === p) inFlightTakeBack = null;
    }
  }

  function handleVisibilityChange(hidden: boolean): void {
    if (disposed) return;
    if (!hidden) {
      cancelHideTimer();
      if (mode === 'server' || uncertainDelivery) {
        void takeBackIfNeeded();
      }
      return;
    }
    if (mode !== 'client') return;
    const gate = checkEligibility();
    if (!gate.ok) return;
    void stageSnapshot();
    cancelHideTimer();
    hideTimer = setTimer(() => {
      hideTimer = null;
      void handOffNow('visibility_timeout');
    }, longHideMs);
  }

  async function handlePageHide(): Promise<void> {
    if (disposed) return;
    cancelHideTimer();
    if (mode !== 'client') return;
    const gate = checkEligibility();
    if (!gate.ok) return;

    if (stagedSnapshot) {
      await executeHandoff(stagedSnapshot, true, true, gate.bearerToken);
      return;
    }
    await handOffNow('pagehide');
  }

  async function handlePageShow(persisted = true): Promise<void> {
    if (disposed) return;
    cancelHideTimer();
    if (persisted || mode === 'server' || uncertainDelivery) {
      await takeBackIfNeeded();
    }
  }

  function onRingChange(): void {
    cancelHideTimer();
    stagedSnapshot = null;
    stagedTaskCount = 0;
  }

  function attach(
    win: HandoffEventTarget | undefined = typeof window !== 'undefined' ? window : undefined,
    doc: HandoffDocumentTarget | undefined = typeof document !== 'undefined' ? document : undefined,
  ): void {
    detachListeners?.();
    const onVis = () => {
      const hidden = doc?.hidden ?? doc?.visibilityState === 'hidden';
      handleVisibilityChange(Boolean(hidden));
    };
    const onHide = () => {
      void handlePageHide();
    };
    const onShow = (ev?: unknown) => {
      const persisted =
        ev && typeof ev === 'object' && 'persisted' in ev
          ? Boolean((ev as { persisted: unknown }).persisted)
          : true;
      void handlePageShow(persisted);
    };

    doc?.addEventListener('visibilitychange', onVis);
    win?.addEventListener('pagehide', onHide);
    win?.addEventListener('pageshow', onShow);
    detachListeners = () => {
      doc?.removeEventListener('visibilitychange', onVis);
      win?.removeEventListener('pagehide', onHide);
      win?.removeEventListener('pageshow', onShow);
    };
  }

  function dispose(): void {
    disposed = true;
    cancelHideTimer();
    stagedSnapshot = null;
    detachListeners?.();
    detachListeners = null;
  }

  return {
    get mode() {
      return mode;
    },
    get lease() {
      return lease;
    },
    setOptInEnabled(enabled: boolean) {
      optInEnabled = Boolean(enabled);
      if (!optInEnabled) cancelHideTimer();
    },
    setOwnerAuth(auth: SidekickOwnerAuth) {
      ownerAuth = auth;
      if (!auth.authenticated) cancelHideTimer();
    },
    setWorldScope(scope: SidekickWorldScope) {
      worldScope = scope;
      if (scope !== 'private') cancelHideTimer();
    },
    stageSnapshot,
    handOffNow,
    takeBackIfNeeded,
    handleVisibilityChange,
    handlePageHide,
    handlePageShow,
    onRingChange,
    attach,
    dispose,
  };
}
