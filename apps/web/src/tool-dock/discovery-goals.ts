// Discovery & Goals section inside `Tools` (`tool-dock`), zero-reload Waypoints launcher,
// and quiet 1-line post-`first-light:next` continuation prompt (`#5375`, #5106-safe).
import type { RingSpec } from '@arcward/core';
import { estimateLapTimes } from '@arcward/sim';
import type { ToolDockCategory } from '@arcward/ui';
import type { App } from '../app.ts';

export interface ToolDockCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category: ToolDockCategory;
  readonly shortcut?: string;
  readonly flag?: string;
  readonly openEvent?: string;
  readonly alwaysActive?: boolean;
  readonly selector?: string;
  readonly dialogSelector?: string;
  readonly preferTriggerKey?: boolean;
  readonly triggerKey?: {
    readonly code: string;
    readonly key: string;
    readonly shiftKey?: boolean;
  };
}

const DISCOVERY_GOALS_STYLE_ID = 'aw-tool-dock-discovery-style';
const FIRST_LIGHT_NEXT_HOST_CLASS = 'aw-fl-next';
const FIRST_LIGHT_NEXT_EVENT = 'first-light:next';
const MAX_TOOL_DOCK_FLAG_CHARS = 64;
const NEXT_PROMPT_TIMEOUT_MS = 12_000;

const DISCOVERY_GOAL_TOOL_IDS: ReadonlySet<string> = new Set([
  'vista-hunts',
  'first-lap',
  'waypoints',
]);

export const DISCOVERY_TOOL_CATALOG_ENTRIES: readonly ToolDockCatalogEntry[] = [
  {
    id: 'vista-hunts',
    label: 'Today’s Vista Hunt',
    description: 'Frame today’s daily vista clue and stamp a celebratory postcard.',
    category: 'explore',
    flag: 'vista-hunts',
    openEvent: 'arcward:open-vista-hunts',
    selector: '.aw-vista-hunt',
  },
  {
    id: 'first-lap',
    label: 'First Lap of the Ring',
    description: 'Drop a lap cairn, circumnavigate a cylinder or small ring & record the lap.',
    category: 'explore',
    flag: 'first-lap',
    openEvent: 'arcward:open-first-lap',
    selector: '.aw-fl-host',
  },
  {
    id: 'waypoints',
    label: 'Landmarks & Waypoints',
    description: 'Curated ring landmarks, personal pins (Shift+M) & adaptive ETA.',
    category: 'explore',
    shortcut: 'Alt+Shift+,',
    flag: 'waypoints',
    selector: '.aw-wp-actions button[aria-expanded]',
  },
  {
    id: 'arch-telescope',
    label: 'Arch Telescope',
    description: 'Raise a 4x–200x telescope (.) to inspect distant places & pin waypoints.',
    category: 'explore',
    shortcut: '.',
    flag: 'arch-telescope',
    selector: '.aw-arch-telescope button',
    triggerKey: { code: 'Period', key: '.' },
  },
];

function hasControlChars(raw: string): boolean {
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if ((code >= 0 && code <= 0x1f) || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Pure helper: appends `flag` into a URL's `?flags=` query parameter without duplicates. */
export function buildFlagEnableUrl(href: string, flag: string): string {
  const safeHref = typeof href === 'string' && !hasControlChars(href) ? href : '/';
  const trimmed =
    typeof flag === 'string' &&
    !hasControlChars(flag) &&
    flag.trim().length <= MAX_TOOL_DOCK_FLAG_CHARS
      ? flag.trim()
      : '';
  if (!trimmed) return safeHref.startsWith('/') && !safeHref.startsWith('//') ? safeHref : '/';
  try {
    const url = new URL(safeHref, 'https://arcward.app');
    const safePath =
      url.pathname.startsWith('/') &&
      !url.pathname.startsWith('//') &&
      !url.pathname.startsWith('/\\')
        ? url.pathname
        : '/';
    const current = url.searchParams
      .getAll('flags')
      .flatMap((v) => v.split(','))
      .map((t) => t.trim())
      .filter((t) => t && t !== `no-${trimmed}` && t !== `-${trimmed}`);
    if (!current.includes(trimmed)) current.push(trimmed);
    url.searchParams.delete('flags');
    url.searchParams.set('flags', current.join(','));
    const safeHash = !hasControlChars(url.hash) ? url.hash : '';
    return `${safePath}${url.search}${safeHash}`;
  } catch {
    return '/';
  }
}

const DISCOVERY_GOALS_CSS = `
details.aw-tooldock-discovery {
  border: 1px solid rgba(147, 229, 255, 0.24);
  border-radius: 0.55em;
  background: #0f1625;
  padding: 0.3rem 0.45rem;
}
summary.aw-tooldock-discovery-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  min-height: 36px;
  padding: 0.2rem 0.35rem;
  font-size: 0.88em;
  font-weight: 600;
  color: #cfe8ff;
  cursor: pointer;
  list-style: none;
  border-radius: 0.4em;
}
summary.aw-tooldock-discovery-summary::-webkit-details-marker { display: none; }
summary.aw-tooldock-discovery-summary::after {
  content: '+';
  font-size: 1em;
  color: #93e5ff;
}
details.aw-tooldock-discovery[open] > summary.aw-tooldock-discovery-summary::after {
  content: '−';
}
summary.aw-tooldock-discovery-summary:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
.aw-tooldock-discovery-items {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
  margin-top: 0.35rem;
}
.${FIRST_LIGHT_NEXT_HOST_CLASS} {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  max-width: min(520px, calc(100dvw - 24px));
  padding: 7px 12px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.38);
  background: rgba(11, 15, 24, 0.88);
  color: #f1f5f9;
  backdrop-filter: blur(8px);
  font: 500 12.5px/1.35 system-ui, -apple-system, sans-serif;
  pointer-events: auto;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.38);
}
body:has(.aw-oneill-pill:not([hidden])) .${FIRST_LIGHT_NEXT_HOST_CLASS} { top: 108px; }
.${FIRST_LIGHT_NEXT_HOST_CLASS}[hidden],
html.aw-clean .${FIRST_LIGHT_NEXT_HOST_CLASS},
body.aw-clean .${FIRST_LIGHT_NEXT_HOST_CLASS},
.aw-clean .${FIRST_LIGHT_NEXT_HOST_CLASS},
body:has(.aw-ui.aw-clean) .${FIRST_LIGHT_NEXT_HOST_CLASS} {
  display: none;
}
.aw-fl-next-btn {
  appearance: none;
  min-height: 28px;
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.55);
  background: rgba(147, 229, 255, 0.16);
  color: #e6f6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-fl-next-btn:hover { background: rgba(147, 229, 255, 0.28); }
.aw-fl-next-btn:focus-visible { outline: 2px solid #9be6ff; outline-offset: 2px; }
.aw-fl-next-close {
  appearance: none;
  min-width: 28px;
  min-height: 28px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.36);
  background: transparent;
  color: #cbd5e1;
  font: inherit;
  cursor: pointer;
}
.aw-fl-next-close:focus-visible { outline: 2px solid #9be6ff; outline-offset: 2px; }
@media (pointer: coarse) {
  summary.aw-tooldock-discovery-summary { min-height: 44px; }
  .aw-fl-next-btn, .aw-fl-next-close { min-height: 36px; min-width: 36px; }
}
@media (prefers-reduced-motion: reduce) {
  .${FIRST_LIGHT_NEXT_HOST_CLASS},
  details.aw-tooldock-discovery {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  details.aw-tooldock-discovery,
  .${FIRST_LIGHT_NEXT_HOST_CLASS} {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  summary.aw-tooldock-discovery-summary,
  .aw-fl-next-btn,
  .aw-fl-next-btn:hover,
  .aw-fl-next-close,
  .aw-fl-next-close:hover {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  summary.aw-tooldock-discovery-summary:focus-visible,
  .aw-fl-next-btn:focus-visible,
  .aw-fl-next-close:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

const styleUsers = new WeakMap<Document, number>();

function acquireDiscoveryStyle(doc: Document): void {
  const count = styleUsers.get(doc) ?? 0;
  styleUsers.set(doc, count + 1);
  const host = doc.head ?? doc.documentElement;
  if (
    !host ||
    typeof doc.getElementById !== 'function' ||
    doc.getElementById(DISCOVERY_GOALS_STYLE_ID)
  ) {
    return;
  }
  const style = doc.createElement('style');
  style.id = DISCOVERY_GOALS_STYLE_ID;
  style.textContent = DISCOVERY_GOALS_CSS;
  host.append(style);
}

function releaseDiscoveryStyle(doc: Document): void {
  const count = styleUsers.get(doc) ?? 0;
  const next = Math.max(0, count - 1);
  if (next === 0) {
    styleUsers.delete(doc);
    if (typeof doc.getElementById === 'function') {
      doc.getElementById(DISCOVERY_GOALS_STYLE_ID)?.remove();
    }
    return;
  }
  styleUsers.set(doc, next);
}

function isCleanDoc(doc: Document): boolean {
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
    if (
      typeof doc.querySelector === 'function' &&
      doc.querySelector('.aw-ui.aw-clean, .aw-clean')
    ) {
      return true;
    }
  } catch {
    // Isolate synthetic Document accessors.
  }
  return false;
}

function isWaypointsOptedOut(app: App | undefined): boolean {
  const flags = app?.address?.flags;
  return Array.isArray(flags) && (flags.includes('no-waypoints') || flags.includes('-waypoints'));
}

/**
 * Matches `first-lap/model.ts`: a ring can only start a First Lap when it has a positive
 * finite circumference whose fastest craft estimate fits inside `LAP_FEW_SITTINGS_S`.
 */
export function isFirstLapEligible(
  spec: Pick<RingSpec, 'circumferenceM' | 'spinMps'> | undefined,
): boolean {
  const circumferenceM = spec?.circumferenceM;
  if (
    typeof circumferenceM !== 'number' ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return false;
  }
  const spinMps =
    typeof spec?.spinMps === 'number' && Number.isFinite(spec.spinMps) ? spec.spinMps : 0;
  return estimateLapTimes(circumferenceM, spinMps).offer !== null;
}

export interface NextDiscoveryGoalsInput {
  readonly spec: Pick<RingSpec, 'circumferenceM' | 'spinMps'> | undefined;
  readonly hasActiveFlag: (flag: string) => boolean;
  readonly canLaunchWaypoints?: boolean;
}

/**
 * Resolves achievable post-First-Light goal labels for the active ring, omitting `First Lap`
 * when a ring is too large (e.g. `great`) and falling back cleanly when `Vista Hunt` is off.
 */
export function resolveNextDiscoveryGoals(input: NextDiscoveryGoalsInput): readonly string[] {
  const goals: string[] = [];
  if (input.hasActiveFlag('vista-hunts')) goals.push('Vista Hunt');
  if (input.hasActiveFlag('first-lap') && isFirstLapEligible(input.spec)) {
    goals.push('First Lap');
  }
  if (goals.length > 0) return goals;

  if (input.hasActiveFlag('waypoints')) goals.push('Waypoints');
  else if (input.hasActiveFlag('lore-decoder')) goals.push('Lore Decoder');
  else if (input.hasActiveFlag('arch-telescope')) goals.push('Arch Telescope');
  else if (input.canLaunchWaypoints) goals.push('Waypoints');
  return goals;
}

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

/**
 * Mounts the collapsed-by-default Discovery & Goals accordion inside `Tools`, lazy in-page
 * Waypoints launching, and the quiet 1-line `first-light:next` continuation prompt.
 */
export function attachDiscoveryGoals(opts: DiscoveryGoalsOptions): DiscoveryGoalsHandle {
  let disposed = false;
  let syncingDom = false;
  let discoveryOpen = false;
  let waypointsHandle: { stop(): void; toggleDrawer?(open?: boolean): void } | null = null;
  let waypointsPromise: Promise<boolean> | null = null;
  let nextPill: HTMLElement | null = null;
  let nextTimer: ReturnType<typeof setTimeout> | null = null;
  let lastAppSpec: RingSpec | undefined = opts.app?.spec;
  let activeSpec: RingSpec | undefined = lastAppSpec;

  const readCurrentSpec = (): RingSpec | undefined => {
    const appSpec = opts.app?.spec;
    if (appSpec !== lastAppSpec) {
      lastAppSpec = appSpec;
      activeSpec = appSpec;
    }
    return activeSpec;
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
  };

  const syncDiscoveryGroup = (): void => {
    if (disposed || syncingDom || !hasRealDom || !doc) return;
    const dialog = doc.querySelector<HTMLDialogElement>('dialog.aw-tooldock-dialog');
    const list = dialog?.querySelector<HTMLElement>('.aw-tooldock-list');
    if (!dialog || !list) return;
    if (!dialog.open) {
      discoveryOpen = false;
    }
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

    const existing = exploreGroup.querySelector<HTMLDetailsElement>(
      'details.aw-tooldock-discovery',
    );
    if (existing && buttons.every((b) => existing.contains(b))) {
      existing.open = discoveryOpen;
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
        for (const btn of buttons) wrap.append(btn);
      }
    } finally {
      syncingDom = false;
    }
  };

  let observer: MutationObserver | null = null;
  if (hasRealDom && doc && typeof MutationObserver === 'function' && doc.body) {
    observer = new MutationObserver(() => syncDiscoveryGroup());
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

  const onFirstLightNext = (): void => {
    if (disposed || !hasRealDom || !doc || isCleanDoc(doc)) return;
    const spec = readCurrentSpec();
    const canLazyWaypoints =
      typeof opts.canLaunchWaypoints === 'function'
        ? opts.canLaunchWaypoints()
        : Boolean(spec && !isWaypointsOptedOut(opts.app));
    const parts = resolveNextDiscoveryGoals({
      spec,
      hasActiveFlag: opts.hasActiveFlag,
      canLaunchWaypoints: canLazyWaypoints,
    });
    if (parts.length === 0) return;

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
    openBtn.addEventListener('click', () => {
      openDiscoveryInTools();
    });

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-fl-next-close';
    closeBtn.textContent = '×';
    closeBtn.setAttribute('aria-label', 'Dismiss next goals prompt');
    closeBtn.addEventListener('click', () => removeNextPrompt());

    host.append(label, openBtn, closeBtn);
    doc.body.appendChild(host);
    nextPill = host;

    const timeoutMs = opts.promptTimeoutMs ?? NEXT_PROMPT_TIMEOUT_MS;
    if (timeoutMs > 0) {
      nextTimer = setTimeout(() => removeNextPrompt(), timeoutMs);
      (nextTimer as { unref?: () => void }).unref?.();
    }
  };

  let offRing: (() => void) | undefined;
  if (typeof opts.app?.onRingChange === 'function') {
    try {
      offRing = opts.app.onRingChange((next) => {
        if (disposed) return;
        lastAppSpec = opts.app?.spec;
        activeSpec = next && 'spec' in next ? next.spec : lastAppSpec;
        removeNextPrompt();
      });
    } catch {
      // Isolate synthetic listener registration failures.
    }
  }

  if (win && typeof win.addEventListener === 'function') {
    try {
      win.addEventListener(FIRST_LIGHT_NEXT_EVENT, onFirstLightNext);
    } catch {
      // Ignore synthetic listener failures.
    }
  }

  return {
    launchWaypoints(): Promise<boolean> {
      if (disposed || !readCurrentSpec()) return Promise.resolve(false);
      if (waypointsHandle) {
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
      return waypointsPromise;
    },
    isWaypointsLoaded(): boolean {
      return waypointsHandle !== null;
    },
    openDiscoveryInTools,
    stop() {
      if (disposed) return;
      disposed = true;
      removeNextPrompt();
      observer?.disconnect();
      observer = null;
      try {
        offRing?.();
      } catch {
        // Ignore teardown errors.
      }
      offRing = undefined;
      if (win && typeof win.removeEventListener === 'function') {
        try {
          win.removeEventListener(FIRST_LIGHT_NEXT_EVENT, onFirstLightNext);
        } catch {
          // Ignore teardown errors.
        }
      }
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
