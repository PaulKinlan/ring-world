// Live presence pill and roster (Alt+Shift+P). Remember /w/ visibility; keep /r/ silent.
import type { MountedCraftTier, RingSpec } from '@arcward/core';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog } from '../keyboard-guards.ts';
import { isSharedWorldPathname } from '../shared-world/types.ts';
import {
  BUILDING_ENCLOSURE_EVENT,
  COEXPLORER_ACTIVITY_EVENTS,
  type CoExplorerActivityBadge,
  type CoExplorerActivityKind,
  type CoExplorerActivityState,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  createCoExplorerActivityTracker,
  DIG_SALVAGE_YIELD_EVENT,
  FAUNA_CALL_EVENT,
  SYSTEM_SPACE_RENDER_EVENT,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_RIDE_EVENT,
} from './activity.ts';
import { avatarItemsFromActors } from './avatar-items.ts';
import { createLivePresenceDom } from './boot/dom.ts';
import {
  type AttachLivePresenceOptions,
  isCleanViewActive,
  type LivePresenceController,
  readAppSample,
  resolveHash,
  resolveOrigin,
  resolvePathname,
  resolveSearch,
  safeCall,
  safeRingKey,
  shouldToggleLivePresencePill,
} from './boot/helpers.ts';
import {
  copyTextWithFallback,
  EXPLORER_AVATARS_EVENT,
  LIVE_PRESENCE_CSS,
  LIVE_PRESENCE_EVENT,
  LIVE_PRESENCE_HOTKEY_CODE,
  LIVE_PRESENCE_STYLE_ID,
  TICK_INTERVAL_MS,
} from './boot/styles.ts';
import {
  createLivePresenceClient,
  type ExplorerAvatarsPayload,
  type LivePresenceStatus,
  type LocalExplorerSample,
} from './client.ts';
import {
  buildAgentCliJoinCommand,
  buildSharedWorldInviteUrl,
  buildWorldModeToggleUrl,
  type CoExplorerRosterEntry,
  classifyPresenceOneillStrip,
  formatCoExplorerRoster,
  isSafeRelativeWorldUrl,
  isStrictCliRingKey,
  type PresenceStripClassification,
  type PresenceStripSurface,
  resolvePresenceOptionBPairCount,
  resolveStrictCliRingKey,
} from './coexplore.ts';
import {
  formatLivePresenceHealth,
  type LivePresenceHealthDisplay,
  type LivePresenceHealthTone,
} from './health.ts';
import { LocalPose } from './local-pose.ts';

export {
  type AttachLivePresenceOptions,
  BUILDING_ENCLOSURE_EVENT,
  buildAgentCliJoinCommand,
  buildSharedWorldInviteUrl,
  buildWorldModeToggleUrl,
  COEXPLORER_ACTIVITY_EVENTS,
  type CoExplorerActivityBadge,
  type CoExplorerActivityKind,
  type CoExplorerActivityState,
  type CoExplorerRosterEntry,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  classifyPresenceOneillStrip,
  DIG_SALVAGE_YIELD_EVENT,
  EXPLORER_AVATARS_EVENT,
  FAUNA_CALL_EVENT,
  formatCoExplorerRoster,
  formatLivePresenceHealth,
  isSafeRelativeWorldUrl,
  isStrictCliRingKey,
  LIVE_PRESENCE_CSS,
  LIVE_PRESENCE_EVENT,
  LIVE_PRESENCE_HOTKEY_CODE,
  LIVE_PRESENCE_STYLE_ID,
  type LivePresenceController,
  type LivePresenceHealthDisplay,
  type LivePresenceHealthTone,
  type PresenceStripClassification,
  type PresenceStripSurface,
  resolvePresenceOptionBPairCount,
  resolveStrictCliRingKey,
  SYSTEM_SPACE_RENDER_EVENT,
  shouldToggleLivePresencePill,
  TRANSIT_RELAY_REPAIRED_EVENT,
  TRANSIT_RIDE_EVENT,
};

/** Mounts the live-presence privacy/sovereignty controller, pill UI, and event bindings. */
export function attachLivePresence(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> &
    Partial<Pick<App, 'sim'>>,
  opts: AttachLivePresenceOptions = {},
): LivePresenceController {
  const safeOpts: AttachLivePresenceOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const pathname = resolvePathname(safeOpts.pathname);
  const sharedMode = isSharedWorldPathname(pathname);
  const doc = safeOpts.doc !== undefined ? safeOpts.doc : (globalThis.document ?? null);
  const win = safeOpts.win !== undefined ? safeOpts.win : (globalThis.window ?? null);
  const rawNowFn = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  const nowFn = (): number => {
    try {
      const t = rawNowFn();
      return typeof t === 'number' && Number.isFinite(t) ? t : Date.now();
    } catch {
      return Date.now();
    }
  };
  let mounted: MountedCraftTier | null = null;
  const unsubCraft = safeOpts.readSample
    ? undefined
    : app?.sim?.on('craft', (m) => {
        mounted = m.mounted && (m.tier === 'flycycle' || m.tier === 'ship') ? m.tier : null;
      });
  const localPose = new LocalPose();
  const readSampleFn = (): LocalExplorerSample | null => {
    if (typeof safeOpts.readSample === 'function') return safeOpts.readSample() ?? null;
    const view = readAppSample(app, mounted);
    return view && localPose.sample(view, nowFn(), currentCircumferenceM);
  };

  let pillVisible = sharedMode || Boolean(safeOpts.startVisible);
  let rosterOpen = false;
  let temporaryHide = false;
  let currentSpec: RingSpec | null | undefined = app?.spec;
  let currentCircumferenceM = app?.spec?.circumferenceM ?? 0;
  let currentRingSlug = safeRingKey(app?.spec);
  let stopped = false;

  const activityTracker = createCoExplorerActivityTracker();
  const seenActivityEvents = new WeakSet<Event>();

  const dispatchCustom = (name: string, detail: unknown): void => {
    if (!doc || typeof CustomEvent !== 'function') return;
    try {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } catch {
      // Isolate headless/stub document errors.
    }
  };

  const getModeToggleUrl = (): string | null =>
    buildWorldModeToggleUrl({
      pathname,
      search: resolveSearch(safeOpts.search, win),
      hash: resolveHash(safeOpts.hash, win),
      ringKey: currentRingSlug || app?.spec?.name || null,
      targetMode: sharedMode ? 'solo' : 'shared',
    });

  const getInviteUrl = (): string | null =>
    buildSharedWorldInviteUrl({
      origin: resolveOrigin(safeOpts.origin, win),
      // The address bar follows the player: a friend opens the link and lands beside them.
      pathname: resolvePathname(safeOpts.pathname),
      search: resolveSearch(safeOpts.search, win),
      hash: resolveHash(safeOpts.hash, win),
      ringKey: currentRingSlug || app?.spec?.name || null,
    });

  const getAgentCliJoinCommand = (): string | null =>
    buildAgentCliJoinCommand({
      origin: resolveOrigin(safeOpts.origin, win),
      pathname,
      search: resolveSearch(safeOpts.search, win),
      ringName: currentSpec?.name ?? app?.spec?.name ?? null,
      ends: currentSpec?.ends ?? null,
      bands: currentSpec?.bands ?? null,
      generator: currentSpec?.generator ?? null,
    });

  const getActivity = (): CoExplorerActivityState => activityTracker.snapshot();

  const getStripClassification = (): PresenceStripClassification =>
    classifyPresenceOneillStrip(readSampleFn()?.pos ?? null, {
      ends: currentSpec?.ends,
      bands: currentSpec?.bands,
      generator: currentSpec?.generator,
      circumferenceM: currentCircumferenceM,
    });

  const getRoster = (): readonly CoExplorerRosterEntry[] => {
    const sample = readSampleFn();
    return formatCoExplorerRoster(
      client.actors(),
      sample?.pos ?? null,
      currentCircumferenceM,
      nowFn(),
      {
        ends: currentSpec?.ends,
        bands: currentSpec?.bands,
        generator: currentSpec?.generator,
        circumferenceM: currentCircumferenceM,
      },
    );
  };

  const toggleRoster = (): boolean => {
    if (stopped) return false;
    rosterOpen = !rosterOpen;
    dom.renderDrawer(client.status());
    return rosterOpen;
  };

  const onCopyInviteClick = async (): Promise<void> => {
    if (stopped) return;
    const inviteUrl = getInviteUrl();
    if (!inviteUrl) return;
    let ok = false;
    try {
      ok = Boolean(
        safeOpts.copyText
          ? await Promise.resolve(safeOpts.copyText(inviteUrl))
          : await copyTextWithFallback(win, doc, inviteUrl),
      );
    } catch {
      ok = false;
    }
    dom.setCopyStatus(
      ok
        ? 'Copied Shared /w/ invite URL to clipboard.'
        : `Clipboard unavailable — share ${inviteUrl}`,
    );
  };

  const onCopyCliJoinClick = async (): Promise<void> => {
    if (stopped) return;
    const cmd = getAgentCliJoinCommand();
    if (!cmd) return;
    let ok = false;
    try {
      ok = Boolean(
        safeOpts.copyText
          ? await Promise.resolve(safeOpts.copyText(cmd))
          : await copyTextWithFallback(win, doc, cmd),
      );
    } catch {
      ok = false;
    }
    dom.setCopyStatus(
      ok ? 'Copied AI Agent CLI join command to clipboard.' : `Clipboard unavailable — run ${cmd}`,
    );
  };

  const visibilityKey = 'arcward.live-visibility.v1';
  let initialVisibility = safeOpts.initialVisibility ?? 'stealth';
  if (sharedMode && safeOpts.initialVisibility === undefined) {
    safeCall(() => {
      const saved = win?.localStorage?.getItem(visibilityKey);
      if (saved === null || saved === 'public') initialVisibility = 'public';
    });
  }

  let dom!: ReturnType<typeof createLivePresenceDom>;

  const client = createLivePresenceClient({
    ...safeOpts,
    ringKey: currentRingSlug,
    circumferenceM: currentCircumferenceM,
    sharedMode,
    initialVisibility,
    readSample: readSampleFn,
    onAvatarsChange: (payload: ExplorerAvatarsPayload) => {
      safeCall(() => safeOpts.onAvatarsChange?.(payload));
      // When the dedicated `net` Web Worker already fed poses directly to `ExplorerAvatarsPass`,
      // skip the redundant main-thread DOM CustomEvent + object-mapping hop.
      if (!payload.fedDirectToRender) {
        const avatars = avatarItemsFromActors(payload.actors);
        dispatchCustom(EXPLORER_AVATARS_EVENT, {
          ringKey: payload.ringKey,
          hideAgents: payload.hideAgents,
          clear: avatars.length === 0,
          avatars,
          actors: payload.actors,
        });
      }
      if (rosterOpen) dom?.renderDrawer(client.status());
    },
    onStatusChange: (status: LivePresenceStatus) => {
      dom?.renderPill(status);
      safeCall(() => safeOpts.onStatusChange?.(status));
      dispatchCustom(LIVE_PRESENCE_EVENT, status);
    },
  });

  dom = createLivePresenceDom({
    doc,
    isStopped: () => stopped,
    isPillVisible: () => pillVisible,
    isRosterOpen: () => rosterOpen,
    isTemporaryHide: () => temporaryHide,
    getModeToggleUrl,
    getAgentCliJoinCommand,
    getActivity,
    getStripClassification,
    getRoster,
    onVisClick: () => {
      if (stopped || !sharedMode) return;
      const next = client.status().visibility === 'public' ? 'stealth' : 'public';
      client.setVisibility(next);
      temporaryHide = next === 'stealth';
      if (win)
        safeCall(() => {
          win.localStorage.setItem(visibilityKey, next);
          temporaryHide = false;
        });
      dom.renderPill(client.status());
    },
    onAgentsClick: () => {
      if (stopped) return;
      client.setHideAgents(!client.status().hideAgents);
    },
    onModeToggleClick: () => {
      if (stopped) return;
      const url = getModeToggleUrl();
      if (!url || !isSafeRelativeWorldUrl(url)) return;
      if (safeOpts.navigate) {
        safeCall(() => safeOpts.navigate?.(url));
        return;
      }
      try {
        win?.location?.assign(url);
      } catch {
        // Ignore navigation errors in headless tests.
      }
    },
    onRosterClick: () => {
      toggleRoster();
    },
    onCopyInviteClick: () => {
      void onCopyInviteClick();
    },
    onCopyCliJoinClick: () => {
      void onCopyCliJoinClick();
    },
  });
  dom.renderPill(client.status());

  const onActivityEvent = (ev: Event): void => {
    if (stopped || !ev || seenActivityEvents.has(ev)) return;
    seenActivityEvents.add(ev);
    const detail = (ev as CustomEvent<unknown>).detail;
    if (activityTracker.applyEvent(ev.type, detail, nowFn())) {
      if (rosterOpen) dom.renderDrawer(client.status());
    }
  };

  const onCaptureKeyDown = (ev: Event): void => {
    if (stopped || !rosterOpen) return;
    const ke = ev as KeyboardEvent;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      ke.altKey ||
      ke.shiftKey ||
      ke.ctrlKey ||
      ke.metaKey
    ) {
      return;
    }
    if (ke.code !== 'Escape' && ke.key !== 'Escape') return;
    if (hasOpenModalDialog(doc)) return;
    try {
      if (doc?.querySelector?.('dialog[open], [aria-modal="true"]:not([hidden])') != null) {
        return;
      }
    } catch {
      // Ignore stub doc errors.
    }
    ke.preventDefault?.();
    ke.stopPropagation?.();
    rosterOpen = false;
    dom.renderDrawer(client.status());
    if (!isCleanViewActive(doc)) {
      dom.focusRosterButton();
    }
  };

  const onKeyDown = (ev: Event): void => {
    if (stopped) return;
    if (!shouldToggleLivePresencePill(ev as KeyboardEvent, doc)) return;
    (ev as KeyboardEvent).preventDefault?.();
    pillVisible = !pillVisible;
    if (!pillVisible) rosterOpen = false;
    dom.renderPill(client.status());
  };

  const seenLifecycleEvents = new WeakSet<Event>();
  const dedupeLifecycle = (ev?: Event): boolean => {
    if (!ev || typeof ev !== 'object') return false;
    if (seenLifecycleEvents.has(ev)) return true;
    seenLifecycleEvents.add(ev);
    return false;
  };

  const onVisibilityChange = (ev?: Event): void => {
    if (stopped || dedupeLifecycle(ev)) return;
    if (doc?.visibilityState === 'visible') {
      client.handleWakeup();
    }
  };

  const onOnline = (ev?: Event): void => {
    if (stopped || dedupeLifecycle(ev)) return;
    client.handleWakeup();
  };

  const onOffline = (ev?: Event): void => {
    if (stopped || dedupeLifecycle(ev)) return;
    client.handleOffline();
  };

  const onOpenPresence = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    if (!pillVisible) {
      pillVisible = true;
      rosterOpen = true;
    } else {
      rosterOpen = !rosterOpen;
    }
    const status = client.status();
    dom.renderPill(status);
    dom.renderDrawer(status);
  };

  safeCall(() => win?.addEventListener?.('keydown', onCaptureKeyDown, true));
  safeCall(() => win?.addEventListener?.('keydown', onKeyDown));
  safeCall(() => doc?.addEventListener?.('arcward:open-live-presence', onOpenPresence));
  safeCall(() => win?.addEventListener?.('online', onOnline, { passive: true }));
  safeCall(() => win?.addEventListener?.('offline', onOffline, { passive: true }));
  safeCall(() =>
    doc?.addEventListener?.('visibilitychange', onVisibilityChange, { passive: true }),
  );
  for (const eventName of COEXPLORER_ACTIVITY_EVENTS) {
    safeCall(() => doc?.addEventListener?.(eventName, onActivityEvent, { passive: true }));
    safeCall(() => win?.addEventListener?.(eventName, onActivityEvent, { passive: true }));
  }

  let unsubRing: (() => void) | null = null;
  if (typeof app?.onRingChange === 'function') {
    try {
      unsubRing = app.onRingChange((update: AppRingUpdate) => {
        if (stopped) return;
        mounted = null;
        currentSpec = update?.spec;
        currentRingSlug = safeRingKey(update?.spec);
        currentCircumferenceM = update?.spec?.circumferenceM ?? 0;
        activityTracker.reset();
        client.setRing(currentRingSlug, currentCircumferenceM);
        dom.renderPill(client.status());
      });
    } catch {
      unsubRing = null;
    }
  }

  let timerId: ReturnType<typeof setInterval> | null = null;
  if (!safeOpts.manualTickOnly && sharedMode) {
    client.tick();
    timerId = setInterval(() => {
      if (stopped || doc?.visibilityState === 'hidden') return;
      client.tick();
    }, TICK_INTERVAL_MS);
  }

  return {
    client,
    status: () => client.status(),
    setVisibility: (v) => client.setVisibility(v),
    setHideAgents: (h) => client.setHideAgents(h),
    setEmote: (emote, durationMs) => localPose.setEmote(emote, nowFn() + durationMs),
    isRosterOpen: () => rosterOpen,
    toggleRoster,
    getModeToggleUrl,
    getInviteUrl,
    getAgentCliJoinCommand,
    getActivity,
    getStripClassification,
    getRoster,
    handleWakeup: () => client.handleWakeup(),
    tickNow: () => client.tick(),
    stop(): void {
      if (stopped) return;
      stopped = true;
      safeCall(unsubCraft);
      activityTracker.reset();
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
      if (unsubRing) {
        try {
          unsubRing();
        } catch {
          // Ignore teardown errors.
        }
        unsubRing = null;
      }
      safeCall(() => win?.removeEventListener?.('keydown', onCaptureKeyDown, true));
      safeCall(() => win?.removeEventListener?.('keydown', onKeyDown));
      safeCall(() => doc?.removeEventListener?.('arcward:open-live-presence', onOpenPresence));
      safeCall(() => win?.removeEventListener?.('online', onOnline));
      safeCall(() => win?.removeEventListener?.('offline', onOffline));
      safeCall(() => doc?.removeEventListener?.('visibilitychange', onVisibilityChange));
      for (const eventName of COEXPLORER_ACTIVITY_EVENTS) {
        safeCall(() => doc?.removeEventListener?.(eventName, onActivityEvent));
        safeCall(() => win?.removeEventListener?.(eventName, onActivityEvent));
      }
      dom.destroy();
      client.stop();
    },
  };
}
