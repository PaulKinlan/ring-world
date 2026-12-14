// Discovery & Goals section inside `Tools` (`tool-dock`), zero-reload Waypoints launcher,
// and quiet 1-line post-`first-light:next` continuation prompt (`#5375`, `#5979`, #5106-safe).
import type { RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import type { LoreJourneyClueEventDetail, LoreJourneyClueSummary } from '../lore-decoder/types.ts';
import { isFlagOptedOut, resolveNextDiscoveryGoals } from './discovery-catalog.ts';
import { buildClueNextPromptHost, saveClueCustomPin, syncClueRowDom } from './discovery-clue-ui.ts';
import {
  acquireDiscoveryStyle,
  attachBusListener,
  DISCOVERY_GOAL_TOOL_IDS,
  dispatchBusEvent,
  FIRST_LIGHT_NEXT_EVENT,
  FIRST_LIGHT_NEXT_HOST_CLASS,
  isCleanDoc,
  LORE_JOURNEY_CLUE_EVENT,
  LORE_OPEN_CLUE_EVENT,
  LORE_SET_WAYPOINT_EVENT,
  NEXT_PROMPT_TIMEOUT_MS,
  nodeContains,
  releaseDiscoveryStyle,
  safeRingKey,
} from './discovery-css.ts';

export type { NextDiscoveryGoalsInput, ToolDockCatalogEntry } from './discovery-catalog.ts';
export {
  buildFlagEnableUrl,
  DISCOVERY_TOOL_CATALOG_ENTRIES,
  isFirstLapEligible,
  resolveNextDiscoveryGoals,
} from './discovery-catalog.ts';

interface DiscoveryGoalsOptions {
  readonly app: App;
  readonly hasActiveFlag: (flag: string) => boolean;
  readonly canLaunchWaypoints?: () => boolean;
  readonly promptTimeoutMs?: number;
}

interface DiscoveryGoalsHandle {
  launchWaypoints(): Promise<boolean>;
  isWaypointsLoaded(): boolean;
  openDiscoveryInTools(): boolean;
  stop(): void;
}

interface WaypointsControllerHandle {
  stop(): void;
  toggleDrawer?(open?: boolean): void;
  selectTarget?(id: string): void;
}

/**
 * Mounts the collapsed-by-default Discovery & Goals accordion inside `Tools`, lazy in-page
 * Waypoints launching, and the quiet 1-line `first-light:next` continuation prompt.
 */
export function attachDiscoveryGoals(opts: DiscoveryGoalsOptions): DiscoveryGoalsHandle {
  let disposed = false;
  let syncingDom = false;
  let discoveryOpen = false;
  let waypointsHandle: WaypointsControllerHandle | null = null;
  let waypointsPromise: Promise<boolean> | null = null;
  let waypointQueue: Promise<boolean> = Promise.resolve(false);
  let nextPill: HTMLElement | null = null;
  let nextPillKey = '';
  let nextTimer: ReturnType<typeof setTimeout> | null = null;
  let lastAppSpec: RingSpec | undefined = opts.app?.spec;
  let activeSpec: RingSpec | undefined = lastAppSpec;
  let activeClue: LoreJourneyClueSummary | null = null;

  const readCurrentSpec = (): RingSpec | undefined => {
    const appSpec = opts.app?.spec;
    if (appSpec !== lastAppSpec) {
      lastAppSpec = appSpec;
      activeSpec = appSpec;
    }
    return activeSpec;
  };

  const canLaunchWaypointsNow = (): boolean => {
    const spec = readCurrentSpec();
    if (!spec) return false;
    if (typeof opts.canLaunchWaypoints === 'function') {
      return opts.canLaunchWaypoints();
    }
    return (
      !isFlagOptedOut(opts.app?.address?.flags, 'waypoints') &&
      !isFlagOptedOut(opts.app?.flags, 'waypoints')
    );
  };

  const readActiveClue = (): LoreJourneyClueSummary | null => {
    if (!activeClue || activeClue.status === 'discovered') return null;
    if (!opts.hasActiveFlag('lore-decoder')) return null;
    const currentKey = safeRingKey(readCurrentSpec());
    if (currentKey && activeClue.ringKey !== currentKey) return null;
    return activeClue;
  };

  const doc = typeof document !== 'undefined' ? document : undefined;
  const win = typeof window !== 'undefined' ? window : undefined;
  const hasRealDom = Boolean(
    doc &&
      typeof doc.createElement === 'function' &&
      typeof doc.querySelector === 'function' &&
      doc.body &&
      typeof doc.body.appendChild === 'function',
  );
  if (hasRealDom && doc) acquireDiscoveryStyle(doc);

  const removeNextPrompt = (): void => {
    if (nextTimer !== null) {
      clearTimeout(nextTimer);
      nextTimer = null;
    }
    nextPill?.remove();
    nextPill = null;
    nextPillKey = '';
  };

  const loadOrOpenWaypoints = (selectId?: string): Promise<boolean> => {
    if (disposed || !readCurrentSpec()) return Promise.resolve(false);
    if (waypointsHandle) {
      if (selectId) waypointsHandle.selectTarget?.(selectId);
      waypointsHandle.toggleDrawer?.(true);
      return Promise.resolve(true);
    }
    if (!waypointsPromise) {
      waypointsPromise = import('../waypoints/boot.ts')
        .then(({ attachWaypoints }) => {
          if (disposed) return false;
          waypointsHandle = attachWaypoints(opts.app, { initialOpen: true });
          return true;
        })
        .catch(() => {
          waypointsPromise = null;
          return false;
        });
    }
    return waypointsPromise.then((ok) => {
      if (!ok || disposed || !waypointsHandle) return false;
      if (selectId) waypointsHandle.selectTarget?.(selectId);
      waypointsHandle.toggleDrawer?.(true);
      return true;
    });
  };

  const setClueWaypoint = (clue: LoreJourneyClueSummary): Promise<boolean> => {
    const run = waypointQueue.then(async (): Promise<boolean> => {
      if (disposed || !canLaunchWaypointsNow()) return false;
      const spec = readCurrentSpec();
      if (!spec) return false;
      const currentKey = safeRingKey(spec);
      if (currentKey && clue.ringKey !== currentKey) return false;
      let targetPinId = `pin:clue:${clue.targetSiteId}`;
      try {
        const res = await saveClueCustomPin(spec, clue);
        if (disposed) return false;
        targetPinId = res.pinId;
        if (res.changed && waypointsHandle) {
          waypointsHandle.stop();
          waypointsHandle = null;
          waypointsPromise = null;
        }
      } catch {
        // Proceed with launcher fallback if storage cannot persist cleanly.
      }
      return loadOrOpenWaypoints(targetPinId);
    });
    waypointQueue = run.catch(() => false);
    return run;
  };

  let observer: MutationObserver | null = null;
  const finishDomSync = (): void => {
    observer?.takeRecords();
    syncingDom = false;
  };

  const syncDiscoveryGroup = (): void => {
    if (disposed || syncingDom || !hasRealDom || !doc) return;
    const dialog = doc.querySelector<HTMLDialogElement>('dialog.aw-tooldock-dialog');
    const list = dialog?.querySelector<HTMLElement>('.aw-tooldock-list');
    if (!dialog || !list) return;
    if (!dialog.open) discoveryOpen = false;

    const query =
      dialog.querySelector<HTMLInputElement>('.aw-tooldock-search')?.value?.trim() ?? '';
    if (query.length > 0) return;

    const exploreGroup = list.querySelector<HTMLElement>(
      '.aw-tooldock-group[aria-label="Explore"]',
    );
    if (!exploreGroup) return;
    const buttons = [...DISCOVERY_GOAL_TOOL_IDS]
      .map((id) => exploreGroup.querySelector<HTMLButtonElement>(`button[data-tool-id="${id}"]`))
      .filter((b): b is HTMLButtonElement => b !== null);
    if (buttons.length === 0) return;

    const clueHandlers = {
      win,
      doc,
      onSetWaypoint: (clue: LoreJourneyClueSummary) => {
        void setClueWaypoint(clue);
      },
    };

    const existing = exploreGroup.querySelector<HTMLDetailsElement>(
      'details.aw-tooldock-discovery',
    );
    if (existing && buttons.every((b) => nodeContains(existing, b))) {
      existing.open = discoveryOpen;
      const existingWrap = existing.querySelector<HTMLElement>('.aw-tooldock-discovery-items');
      if (existingWrap) {
        syncingDom = true;
        try {
          syncClueRowDom(existingWrap, readActiveClue(), canLaunchWaypointsNow(), clueHandlers);
        } finally {
          finishDomSync();
        }
      }
      return;
    }

    syncingDom = true;
    try {
      const details = existing ?? doc.createElement('details');
      details.className = 'aw-tooldock-discovery';
      details.open = discoveryOpen;
      if (!existing) {
        const summary = doc.createElement('summary');
        summary.className = 'aw-tooldock-discovery-summary';
        summary.textContent = `Discovery & Goals (${buttons.length})`;
        const wrap = doc.createElement('div');
        wrap.className = 'aw-tooldock-discovery-items';
        details.append(summary, wrap);
        details.addEventListener('toggle', () => {
          discoveryOpen = details.open;
        });
        const heading = exploreGroup.querySelector('.aw-tooldock-group-title');
        if (heading?.nextSibling) exploreGroup.insertBefore(details, heading.nextSibling);
        else exploreGroup.append(details);
      }
      const wrap = details.querySelector<HTMLElement>('.aw-tooldock-discovery-items');
      if (wrap) {
        syncClueRowDom(wrap, readActiveClue(), canLaunchWaypointsNow(), clueHandlers);
        for (const btn of buttons) wrap.append(btn);
      }
    } finally {
      finishDomSync();
    }
  };

  const watchSelector = 'dialog.aw-tooldock-dialog, .aw-tooldock-list';
  const isDiscoveryOwnedNode = (node: Node | null | undefined): boolean => {
    if (!node || typeof node !== 'object') return false;
    const el = node as Element;
    return typeof el.closest === 'function'
      ? el.closest('.aw-tooldock-discovery, .aw-fl-next') !== null
      : false;
  };
  const isInsideToolDock = (node: Node | null | undefined): boolean => {
    if (!node || typeof node !== 'object') return false;
    const el = node as Element;
    if (typeof el.matches === 'function' && el.matches(watchSelector)) return true;
    return typeof el.closest === 'function' ? el.closest(watchSelector) !== null : false;
  };
  const containsToolDock = (node: Node | null | undefined): boolean => {
    if (!node || typeof node !== 'object') return false;
    const el = node as Element;
    if (typeof el.matches === 'function' && el.matches(watchSelector)) return true;
    return typeof el.querySelector === 'function'
      ? el.querySelector(watchSelector) !== null
      : false;
  };
  const hasRelevantDiscoveryMutation = (records: readonly MutationRecord[]): boolean => {
    for (const rec of records) {
      if (rec.type === 'attributes') {
        if (!isDiscoveryOwnedNode(rec.target)) {
          const el = rec.target as Element | null;
          if (el && typeof el.matches === 'function' && el.matches(watchSelector)) {
            return true;
          }
        }
        continue;
      }
      if (rec.type === 'childList') {
        if (isDiscoveryOwnedNode(rec.target)) continue;
        if (isInsideToolDock(rec.target)) return true;
        for (const node of Array.from(rec.addedNodes ?? [])) {
          if (containsToolDock(node)) return true;
        }
        for (const node of Array.from(rec.removedNodes ?? [])) {
          if (containsToolDock(node)) return true;
        }
      }
    }
    return false;
  };

  if (hasRealDom && doc && typeof MutationObserver === 'function' && doc.body) {
    observer = new MutationObserver((records) => {
      if (hasRelevantDiscoveryMutation(records)) {
        syncDiscoveryGroup();
      }
    });
    observer.observe(doc.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    });
  }

  const openDiscoveryInTools = (): boolean => {
    if (disposed || !hasRealDom || !doc) return false;
    removeNextPrompt();
    discoveryOpen = true;
    const trigger = doc.querySelector<HTMLButtonElement>(
      '[data-panel="tool-dock"] .aw-tooldock-open',
    );
    if (!trigger) return false;
    trigger.click();
    syncDiscoveryGroup();
    const details = doc.querySelector<HTMLDetailsElement>(
      'dialog.aw-tooldock-dialog details.aw-tooldock-discovery',
    );
    if (details) {
      details.open = true;
      details.querySelector<HTMLButtonElement>('button[data-tool-id]')?.focus();
    }
    return true;
  };

  const armNextTimer = (): void => {
    const timeoutMs = opts.promptTimeoutMs ?? NEXT_PROMPT_TIMEOUT_MS;
    if (timeoutMs > 0) {
      nextTimer = setTimeout(() => removeNextPrompt(), timeoutMs);
      (nextTimer as { unref?: () => void }).unref?.();
    }
  };

  const renderNextPrompt = (forceShow: boolean): void => {
    if (disposed || !hasRealDom || !doc || isCleanDoc(doc)) return;
    const spec = readCurrentSpec();
    const canLazyWaypoints = canLaunchWaypointsNow();
    const clue = readActiveClue();

    if (clue) {
      const nextKey = `clue:${clue.ringKey}:${clue.clueId}:${canLazyWaypoints ? '1' : '0'}`;
      if (!forceShow && nextPill && nextPillKey === nextKey) return;
      removeNextPrompt();
      const host = buildClueNextPromptHost(doc, clue, canLazyWaypoints, {
        onOpenClue: () => {
          removeNextPrompt();
          dispatchBusEvent(win, doc, LORE_OPEN_CLUE_EVENT, {
            clueId: clue.clueId,
            ringKey: clue.ringKey,
          });
        },
        onSetWaypoint: () => {
          removeNextPrompt();
          void setClueWaypoint(clue);
        },
        onDismiss: () => removeNextPrompt(),
      });
      doc.body.appendChild(host);
      nextPill = host;
      nextPillKey = nextKey;
      armNextTimer();
      return;
    }

    const parts = resolveNextDiscoveryGoals({
      spec,
      hasActiveFlag: opts.hasActiveFlag,
      canLaunchWaypoints: canLazyWaypoints,
    });
    if (parts.length === 0) {
      if (!forceShow) removeNextPrompt();
      return;
    }

    const nextKey = `goals:${parts.join('|')}`;
    if (!forceShow && nextPill && nextPillKey === nextKey) return;

    removeNextPrompt();
    const host = doc.createElement('aside');
    host.className = FIRST_LIGHT_NEXT_HOST_CLASS;
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');

    const label = doc.createElement('span');
    label.textContent = `What’s next? ${parts.join(' · ')} in Tools (/)`;

    const openBtn = doc.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'aw-fl-next-btn';
    openBtn.textContent = 'Explore goals';
    openBtn.addEventListener('click', () => openDiscoveryInTools());

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-fl-next-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Dismiss next goals prompt');
    closeBtn.addEventListener('click', () => removeNextPrompt());

    host.append(label, openBtn, closeBtn);
    doc.body.appendChild(host);
    nextPill = host;
    nextPillKey = nextKey;
    armNextTimer();
  };

  const onFirstLightNext = (ev: Event): void => {
    if (disposed) return;
    const detail = (ev as CustomEvent<{ ringKey?: string } | undefined>).detail;
    const currentKey = safeRingKey(readCurrentSpec());
    if (detail?.ringKey && currentKey && detail.ringKey !== currentKey) return;
    renderNextPrompt(true);
  };

  const onJourneyClue = (ev: Event): void => {
    if (disposed) return;
    const detail = (ev as CustomEvent<LoreJourneyClueEventDetail | undefined>).detail;
    if (!detail || typeof detail.ringKey !== 'string') return;
    const currentKey = safeRingKey(readCurrentSpec());
    if (currentKey && detail.ringKey !== currentKey) return;

    activeClue =
      detail.active && detail.clue && detail.clue.status !== 'discovered' ? detail.clue : null;

    syncDiscoveryGroup();
    if (nextPill) {
      if (readActiveClue()) renderNextPrompt(false);
      else if (nextPillKey.startsWith('clue:')) removeNextPrompt();
    }
  };

  const onSetWaypoint = (ev: Event): void => {
    if (disposed) return;
    const detail = (
      ev as CustomEvent<{ ringKey?: string; clue?: LoreJourneyClueSummary } | undefined>
    ).detail;
    if (!detail?.clue) return;
    const currentKey = safeRingKey(readCurrentSpec());
    if (currentKey && detail.clue.ringKey !== currentKey) return;
    void setClueWaypoint(detail.clue);
  };

  let offRing: (() => void) | undefined;
  if (typeof opts.app?.onRingChange === 'function') {
    try {
      offRing = opts.app.onRingChange((next) => {
        if (disposed) return;
        lastAppSpec = opts.app?.spec;
        activeSpec = next && 'spec' in next ? next.spec : lastAppSpec;
        activeClue = null;
        removeNextPrompt();
        syncDiscoveryGroup();
      });
    } catch {
      // Isolate synthetic listener registration failures.
    }
  }

  const offFirstLightNext = attachBusListener(win, doc, FIRST_LIGHT_NEXT_EVENT, onFirstLightNext);
  const offJourneyClue = attachBusListener(win, doc, LORE_JOURNEY_CLUE_EVENT, onJourneyClue);
  const offSetWaypoint = attachBusListener(win, doc, LORE_SET_WAYPOINT_EVENT, onSetWaypoint);

  return {
    launchWaypoints(): Promise<boolean> {
      return loadOrOpenWaypoints();
    },
    isWaypointsLoaded(): boolean {
      return waypointsHandle !== null;
    },
    openDiscoveryInTools,
    stop() {
      if (disposed) return;
      disposed = true;
      activeClue = null;
      removeNextPrompt();
      observer?.disconnect();
      observer = null;
      try {
        offRing?.();
      } catch {
        // Ignore teardown errors.
      }
      offRing = undefined;
      offFirstLightNext();
      offJourneyClue();
      offSetWaypoint();
      try {
        waypointsHandle?.stop();
      } catch {
        // Ignore teardown errors.
      }
      waypointsHandle = null;
      if (hasRealDom && doc) releaseDiscoveryStyle(doc);
    },
  };
}
