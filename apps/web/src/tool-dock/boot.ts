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
  readonly triggerKey?: { readonly code: string; readonly key: string };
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

/** Pure helper: appends `flag` into a URL's `?flags=` query parameter without duplicates. */
export function buildFlagEnableUrl(href: string, flag: string): string {
  const trimmed = flag.trim();
  if (!trimmed) return href;
  try {
    const url = new URL(href, 'https://arcward.app');
    const current = url.searchParams
      .getAll('flags')
      .flatMap((v) => v.split(','))
      .map((t) => t.trim())
      .filter((t) => t && t !== `no-${trimmed}` && t !== `-${trimmed}`);
    if (!current.includes(trimmed)) current.push(trimmed);
    url.searchParams.delete('flags');
    url.searchParams.set('flags', current.join(','));
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return href;
  }
}

/** Pure builder turning `DEFAULT_TOOL_DOCK_CATALOG` + active flags into `ToolDockItem[]`. */
export function buildToolDockItems(
  activeFlags: readonly string[],
  catalog: readonly ToolDockCatalogEntry[] = DEFAULT_TOOL_DOCK_CATALOG,
  lazyIds?: ReadonlySet<string>,
  loadedIds?: ReadonlySet<string>,
): ToolDockItem[] {
  const flagSet = new Set(activeFlags);
  return catalog.map((entry) => {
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
  const catalog = opts.catalog ?? DEFAULT_TOOL_DOCK_CATALOG;
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const lazyLaunchers = opts.lazyLaunchers;
  const lazyIds = lazyLaunchers ? new Set(Object.keys(lazyLaunchers)) : undefined;
  let disposed = false;

  const collectLoadedIds = (): ReadonlySet<string> | undefined => {
    if (!lazyIds || !opts.isLazyLoaded) return undefined;
    const set = new Set<string>();
    for (const id of lazyIds) {
      if (opts.isLazyLoaded(id)) set.add(id);
    }
    return set;
  };

  const publish = (open?: boolean) => {
    if (disposed || typeof document === 'undefined') return;
    const detail: ToolDockDetail = {
      active: true,
      ...(open !== undefined ? { open } : {}),
      items: buildToolDockItems(app.flags, catalog, lazyIds, collectLoadedIds()),
    };
    document.dispatchEvent(new CustomEvent<ToolDockDetail>(TOOL_DOCK_EVENT, { detail }));
  };

  const onReady = () => {
    if (!disposed) publish();
  };

  const onAction = (ev: Event) => {
    if (disposed || typeof document === 'undefined') return;
    const detail = (ev as CustomEvent<ToolDockActionDetail | undefined>).detail;
    if (!detail || typeof detail.id !== 'string') return;
    const entry = byId.get(detail.id);
    if (!entry) return;
    obs.event('tool_dock.invoke', { id: entry.id, active: detail.active });

    const lazyFn = lazyLaunchers?.[entry.id];
    if (lazyFn) {
      void Promise.resolve(lazyFn())
        .then(() => {
          if (!disposed) publish();
        })
        .catch((err: unknown) => {
          obs.error(err, { kind: 'tool_dock.lazy_launch', id: entry.id });
        });
      return;
    }

    if (detail.active) {
      if (entry.selector && typeof document.querySelector === 'function') {
        const btn = document.querySelector<HTMLElement>(entry.selector);
        if (btn && typeof btn.click === 'function') {
          btn.click();
          return;
        }
      }
      if (entry.triggerKey && typeof KeyboardEvent !== 'undefined') {
        const target = document.body ?? document;
        target.dispatchEvent(
          new KeyboardEvent('keydown', {
            code: entry.triggerKey.code,
            key: entry.triggerKey.key,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
      return;
    }

    if (entry.flag && typeof window !== 'undefined') {
      const nextUrl = buildFlagEnableUrl(window.location.href, entry.flag);
      if (opts.navigate) opts.navigate(nextUrl);
      else window.location.assign(nextUrl);
    }
  };

  void app.started.then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined') return;
      document.addEventListener(TOOL_DOCK_READY_EVENT, onReady);
      document.addEventListener(TOOL_DOCK_ACTION_EVENT, onAction);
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
