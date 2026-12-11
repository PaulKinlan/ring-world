// Runtime bridge for `?flags=ui-tool-dock`: populates the dormant `@arcward/ui` `tool-dock`
// panel with live status for every curated tool and routes 1-click activations either directly
// to active in-page tools or cleanly enables the tool's feature flag via navigation.
import { obs } from '@arcward/obs';
import {
  TOOL_DOCK_ACTION_EVENT,
  TOOL_DOCK_EVENT,
  TOOL_DOCK_READY_EVENT,
  type ToolDockActionDetail,
  type ToolDockCategory,
  type ToolDockDetail,
  type ToolDockItem,
} from '@arcward/ui';
import type { App } from '../app.ts';

export interface ToolDockCatalogEntry {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category: ToolDockCategory;
  readonly shortcut?: string;
  readonly flag?: string;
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

export const DEFAULT_TOOL_DOCK_CATALOG: readonly ToolDockCatalogEntry[] = [
  {
    id: 'photo-mode',
    label: 'Photo Mode',
    description: 'Freeze sun, frame vistas, and capture clean screenshots.',
    category: 'craft',
    shortcut: 'P',
    flag: 'photo-mode',
    selector: '[data-flag="photo-mode"]',
    triggerKey: { code: 'KeyP', key: 'p' },
  },
  {
    id: 'ui-atlas-and-waypoints',
    label: 'Atlas & Waypoints',
    description: 'Browse discovered landmarks and manage active beacons.',
    category: 'explore',
    shortcut: 'J',
    flag: 'ui-atlas-and-waypoints',
    selector: '.aw-atlas-toggle',
    triggerKey: { code: 'KeyJ', key: 'j' },
  },
  {
    id: 'quick-jump',
    label: 'Quick-Jump Teleport',
    description: 'Point and click terrain or the sky arch to hop directly.',
    category: 'explore',
    shortcut: 'Y',
    flag: 'quick-jump',
    selector: 'button[data-flag="quick-jump"]',
    triggerKey: { code: 'KeyY', key: 'y' },
  },
  {
    id: 'next-overlook',
    label: 'Next Scenic Overlook',
    description: 'Jump to the next high-visibility scenic vista on this ring.',
    category: 'explore',
    shortcut: 'N',
    flag: 'next-overlook',
    selector: 'button[data-flag="next-overlook"]',
    triggerKey: { code: 'KeyN', key: 'n' },
  },
  {
    id: 'flight-autopilot',
    label: 'Flight Autopilot',
    description:
      'Hands-free Cruise, Tour, Terrain-Follow & Orbital Climb — press WASD anytime to take over.',
    category: 'explore',
    shortcut: 'Alt+Shift+=',
    flag: 'flight-autopilot',
    selector: '.aw-fa-pill',
  },
  {
    id: 'craft',
    label: 'Personal Craft Tier',
    description: 'Spawn Suit, Flycycle, or Ship — WASD steer, Space/C altitude, Shift boost.',
    category: 'craft',
    shortcut: 'G',
    flag: 'craft',
    selector: '[data-panel="craft"] button',
    triggerKey: { code: 'KeyG', key: 'g' },
  },
  {
    id: 'digging',
    label: 'Dig Terrain',
    description: 'Carve, fill, or smooth terrain — press Q to dig at gaze, Shift+Q for brush HUD.',
    category: 'build',
    shortcut: 'Q',
    flag: 'digging',
    selector: '.aw-digging-hud button',
    triggerKey: { code: 'KeyQ', key: 'Q' },
  },
  {
    id: 'world-markings',
    label: 'Draw Markings',
    description: 'Draw mineral pigment motifs on rock & sand — press X to pick motif and stamp.',
    category: 'build',
    shortcut: 'X',
    flag: 'world-markings',
    selector: '[data-panel="world-markings"] button',
    triggerKey: { code: 'KeyX', key: 'x' },
  },
  {
    id: 'building',
    label: 'Build Shelter',
    description:
      'Snap-grid walls, beams & shelters — press Shift+B for parts, click or B to place, R to rotate.',
    category: 'build',
    shortcut: 'Shift+B',
    flag: 'building',
    selector: '[data-panel="building"] button',
  },
  {
    id: 'echo-stones',
    label: 'Echo-Stones',
    description: 'Leave harmonic pentatonic resonance markers on the ring.',
    category: 'build',
    flag: 'echo-stones',
    selector: '[data-panel="echo-stones"] button',
  },
  {
    id: 'cairns',
    label: 'Signal Cairns',
    description: 'Place stacked stone trail markers along your route.',
    category: 'build',
    flag: 'cairns',
    selector: '[data-panel="cairns"] button',
  },
  {
    id: 'flag-hub',
    label: 'Explore Modes (Flag Hub)',
    description: 'Browse curated presets and toggle optional milestone features.',
    category: 'settings',
    flag: 'flag-hub',
    selector: '.aw-flaghub-open',
  },
  {
    id: 'a11y-settings',
    label: 'Accessibility Settings',
    description: 'Adjust UI scale, reduced motion, captions, and audio comfort.',
    category: 'settings',
    flag: 'a11y-settings',
    selector: '[data-panel="a11y-settings"] button',
    dialogSelector: 'dialog.aw-a11y-dialog',
  },
  {
    id: 'transit',
    label: 'Transit Network',
    description: 'Inspect unlocked tube & rim stations, repair broken hops & board rides.',
    category: 'explore',
    shortcut: 'Z',
    flag: 'transit',
    selector: '[data-panel="transit-ride"] button.aw-transit-open',
    dialogSelector: 'dialog.aw-transit-dialog',
    preferTriggerKey: true,
    triggerKey: { code: 'KeyZ', key: 'z' },
  },
  {
    id: 'lore-decoder',
    label: "Builders' Script Decoder",
    description: 'Decode glyph concepts, study local inscriptions & read ring history.',
    category: 'explore',
    shortcut: 'Shift+L',
    flag: 'lore-decoder',
    selector: '[data-panel="script-decoder"] button.aw-decoder-open',
    dialogSelector: 'dialog.aw-decoder-dialog',
    preferTriggerKey: true,
    triggerKey: { code: 'KeyL', key: 'L', shiftKey: true },
  },
  {
    id: 'gear',
    label: 'Field Gear & Survey Lenses',
    description: 'Equip survey lenses (Shift+V), pressurized suits & shelter beacons.',
    category: 'craft',
    shortcut: 'Shift+G',
    flag: 'gear',
    selector: '[data-panel="gear"] button.aw-gear-open',
    dialogSelector: 'dialog.aw-gear-dialog',
    preferTriggerKey: true,
    triggerKey: { code: 'KeyG', key: 'G', shiftKey: true },
  },
  {
    id: 'system-space',
    label: 'Universe Star Chart',
    description: 'Launch from rim-wall ports, inspect orbital view & jump star systems.',
    category: 'explore',
    shortcut: 'Shift+U',
    flag: 'system-space',
    selector: '[data-panel="universe-chart"] button.aw-uchart-open',
    dialogSelector: 'dialog.aw-uchart-dialog',
    preferTriggerKey: true,
    triggerKey: { code: 'KeyU', key: 'U', shiftKey: true },
  },
  {
    id: 'interaction-v2',
    label: 'Interaction v2 (Cruise & Drag-First)',
    description: 'Drag-first trackpad look, double-Space fly, and V cruise.',
    category: 'settings',
    shortcut: 'V',
    flag: 'interaction-v2',
    selector: '[data-flag="interaction-v2"] [data-action="cruise"]',
    triggerKey: { code: 'KeyV', key: 'v' },
  },
  {
    id: 'clean-view',
    label: 'Clean View (Toggle HUD)',
    description: 'Hide or restore the overlay for an unobstructed view.',
    category: 'settings',
    shortcut: 'H',
    alwaysActive: true,
    triggerKey: { code: 'KeyH', key: 'h' },
  },
];

const MAX_TOOL_DOCK_FLAG_CHARS = 64;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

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

/** Pure builder turning `DEFAULT_TOOL_DOCK_CATALOG` + active flags into `ToolDockItem[]`. */
export function buildToolDockItems(
  activeFlags: readonly string[],
  catalog: readonly ToolDockCatalogEntry[] = DEFAULT_TOOL_DOCK_CATALOG,
  lazyIds?: ReadonlySet<string>,
  loadedIds?: ReadonlySet<string>,
): ToolDockItem[] {
  const flagSet = new Set(Array.isArray(activeFlags) ? activeFlags : []);
  const safeCatalog = Array.isArray(catalog) ? catalog : DEFAULT_TOOL_DOCK_CATALOG;
  return safeCatalog.map((entry) => {
    const flagOn = entry.flag ? flagSet.has(entry.flag) : false;
    const isLazy = Boolean(lazyIds?.has(entry.id));
    const isLoaded = Boolean(loadedIds?.has(entry.id));
    const active = entry.alwaysActive === true || flagOn || isLoaded;
    const badge = entry.alwaysActive ? 'Toggle' : active ? 'Open' : isLazy ? 'Launch' : 'Enable';
    return {
      id: entry.id,
      label: entry.label,
      description: entry.description,
      category: entry.category,
      ...(entry.shortcut ? { shortcut: entry.shortcut } : {}),
      ...(entry.flag ? { flag: entry.flag } : {}),
      active,
      badge,
    };
  });
}

export interface AttachToolDockOptions {
  readonly navigate?: (path: string) => void;
  readonly catalog?: readonly ToolDockCatalogEntry[];
  /** Optional in-page lazy launchers keyed by catalog item id (zero page reload on bare `/`). */
  readonly lazyLaunchers?: Readonly<Record<string, () => Promise<boolean> | boolean>>;
  /** Optional probe reporting whether a lazy-launched tool id is already loaded in-page. */
  readonly isLazyLoaded?: (id: string) => boolean;
}

/** Attaches the `?flags=ui-tool-dock` bridge once `app.started` resolves. */
export function attachToolDock(app: App, opts: AttachToolDockOptions = {}): () => void {
  const safeOpts: AttachToolDockOptions = isPlainRecord(opts) ? opts : {};
  const catalog = Array.isArray(safeOpts.catalog) ? safeOpts.catalog : DEFAULT_TOOL_DOCK_CATALOG;
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const lazyLaunchers = isPlainRecord(safeOpts.lazyLaunchers)
    ? (safeOpts.lazyLaunchers as Readonly<Record<string, () => Promise<boolean> | boolean>>)
    : undefined;
  const lazyIds = lazyLaunchers ? new Set(Object.keys(lazyLaunchers)) : undefined;
  let disposed = false;

  const collectLoadedIds = (): ReadonlySet<string> | undefined => {
    if (!lazyIds || typeof safeOpts.isLazyLoaded !== 'function') return undefined;
    const set = new Set<string>();
    for (const id of lazyIds) {
      try {
        if (safeOpts.isLazyLoaded(id)) set.add(id);
      } catch {
        // Isolate caller-supplied isLazyLoaded errors.
      }
    }
    return set;
  };

  const publish = (open?: boolean) => {
    if (disposed || typeof document === 'undefined') return;
    const detail: ToolDockDetail = {
      active: true,
      ...(open !== undefined ? { open } : {}),
      items: buildToolDockItems(
        Array.isArray(app?.flags) ? app.flags : [],
        catalog,
        lazyIds,
        collectLoadedIds(),
      ),
    };
    try {
      document.dispatchEvent(new CustomEvent<ToolDockDetail>(TOOL_DOCK_EVENT, { detail }));
    } catch {
      // Isolate synthetic dispatch failures.
    }
  };

  const onReady = () => {
    if (!disposed) publish();
  };

  const onAction = (ev: Event) => {
    if (disposed || typeof document === 'undefined') return;
    const rawDetail = (ev as CustomEvent<ToolDockActionDetail | undefined>).detail;
    if (!isPlainRecord(rawDetail)) return;
    const rawId = Object.hasOwn(rawDetail, 'id') ? rawDetail.id : undefined;
    if (typeof rawId !== 'string') return;
    const entry = byId.get(rawId);
    if (!entry) return;
    const active = Object.hasOwn(rawDetail, 'active') ? Boolean(rawDetail.active) : false;
    try {
      obs.event('tool_dock.invoke', { id: entry.id, active });
    } catch {
      // Isolate telemetry failures.
    }

    const lazyFn =
      lazyLaunchers && Object.hasOwn(lazyLaunchers, entry.id) ? lazyLaunchers[entry.id] : undefined;
    if (typeof lazyFn === 'function') {
      const reportLazyErr = (err: unknown) => {
        try {
          obs.error(err, { kind: 'tool_dock.lazy_launch', id: entry.id });
        } catch {
          // Isolate error reporting failures.
        }
      };
      try {
        void Promise.resolve(lazyFn())
          .then(() => {
            if (!disposed) publish();
          })
          .catch(reportLazyErr);
      } catch (err: unknown) {
        reportLazyErr(err);
      }
      return;
    }

    const isDialogOpen = (dialogSelector: string | undefined): boolean => {
      if (!dialogSelector || typeof document.querySelector !== 'function') return false;
      try {
        return document.querySelector(`${dialogSelector}[open]`) !== null;
      } catch {
        return false;
      }
    };

    const dispatchTrigger = (trigger: NonNullable<ToolDockCatalogEntry['triggerKey']>): void => {
      if (typeof KeyboardEvent === 'undefined') return;
      try {
        const target = document.body ?? document;
        target.dispatchEvent(
          new KeyboardEvent('keydown', {
            code: trigger.code,
            key: trigger.key,
            shiftKey: Boolean(trigger.shiftKey),
            bubbles: true,
            cancelable: true,
          }),
        );
      } catch {
        // Isolate synthetic keyboard dispatch failures.
      }
    };

    const clickSelector = (selector: string | undefined): boolean => {
      if (!selector || typeof document.querySelector !== 'function') return false;
      try {
        const btn = document.querySelector<HTMLElement>(selector);
        if (btn && typeof btn.click === 'function') {
          btn.click();
          return true;
        }
      } catch {
        // Fall through to keyboard shortcut fallback.
      }
      return false;
    };

    if (active) {
      if (entry.preferTriggerKey && entry.triggerKey) {
        dispatchTrigger(entry.triggerKey);
        if (isDialogOpen(entry.dialogSelector)) return;
      }
      if (clickSelector(entry.selector)) {
        return;
      }
      if (!entry.preferTriggerKey && entry.triggerKey) {
        dispatchTrigger(entry.triggerKey);
      }
      return;
    }

    if (entry.flag && typeof window !== 'undefined') {
      let currentHref = '/';
      try {
        if (typeof window.location?.href === 'string') currentHref = window.location.href;
      } catch {
        currentHref = '/';
      }
      const nextUrl = buildFlagEnableUrl(currentHref, entry.flag);
      if (!nextUrl.startsWith('/') || nextUrl.startsWith('//') || nextUrl.startsWith('/\\')) return;
      if (typeof safeOpts.navigate === 'function') {
        try {
          safeOpts.navigate(nextUrl);
        } catch {
          // Isolate caller-supplied navigate hook throws.
        }
      } else {
        try {
          window.location.assign(nextUrl);
        } catch {
          // Ignore synthetic navigation throws.
        }
      }
    }
  };

  void app.started.then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined') return;
      try {
        document.addEventListener(TOOL_DOCK_READY_EVENT, onReady);
        document.addEventListener(TOOL_DOCK_ACTION_EVENT, onAction);
      } catch {
        // Ignore synthetic listener registration throws.
      }
      publish();
    },
    () => {
      // Optional UI flag; startup errors are handled by the shell.
    },
  );

  return () => {
    if (disposed) return;
    disposed = true;
    if (typeof document !== 'undefined') {
      try {
        document.removeEventListener(TOOL_DOCK_READY_EVENT, onReady);
        document.removeEventListener(TOOL_DOCK_ACTION_EVENT, onAction);
        document.dispatchEvent(
          new CustomEvent<ToolDockDetail>(TOOL_DOCK_EVENT, {
            detail: { active: false, items: [] },
          }),
        );
      } catch {
        // Ignore teardown errors.
      }
    }
  };
}
