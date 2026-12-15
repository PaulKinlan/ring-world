// Runtime bridge for `?flags=ui-tool-dock`: populates the dormant `@arcward/ui` `tool-dock`
// panel with live status for every curated tool and routes 1-click activations either directly
// to active in-page tools or cleanly enables the tool's feature flag via navigation.
import { obs } from '@arcward/obs';
import {
  OPTIONS_OPEN_TOOL_EVENT,
  type OptionsOpenToolDetail,
  TOOL_DOCK_ACTION_EVENT,
  TOOL_DOCK_EVENT,
  TOOL_DOCK_READY_EVENT,
  type ToolDockActionDetail,
  type ToolDockDetail,
  type ToolDockItem,
} from '@arcward/ui';
import type { App } from '../app.ts';
import { navigateRingUrl } from '../skeleton/spa-ring-nav.ts';
import { isFlagOptedOut } from './discovery-catalog.ts';
import {
  attachDiscoveryGoals,
  buildFlagEnableUrl,
  DISCOVERY_TOOL_CATALOG_ENTRIES,
  type ToolDockCatalogEntry,
} from './discovery-goals.ts';
import {
  createFieldGuideLazyLauncher,
  createRingOfTheDayLazyLauncher,
  createSeedCarryingLazyLauncher,
} from './field-guide-launcher.ts';

export { buildFlagEnableUrl, type ToolDockCatalogEntry };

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
    openEvent: 'arcward:open-flight-autopilot',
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
    openEvent: 'arcward:open-echo-stones',
    selector: '[data-panel="echo-stones"] button',
  },
  {
    id: 'cairns',
    label: 'Signal Cairns',
    description: 'Place stacked stone trail markers along your route.',
    category: 'build',
    flag: 'signal-cairns',
    openEvent: 'arcward:open-cairns',
    selector: '[data-panel="cairns"] button',
  },
  {
    id: 'seed-carrying',
    label: 'Seeds & Groves',
    description: 'Gather tree seeds, carry a pouch & plant groves that grow over ring time.',
    category: 'build',
    flag: 'seed-carrying',
    openEvent: 'arcward:open-seed-carrying',
    selector: '.aw-seed-carrying summary',
  },
  {
    id: 'signal-fires',
    label: 'Signal Fires',
    description: 'Light & feed campfires visible as warm points along the sky arch.',
    category: 'build',
    flag: 'signal-fires',
    openEvent: 'arcward:open-signal-fires',
    selector: '.aw-signal-fires summary',
  },
  {
    id: 'flag-hub',
    label: 'Explore Modes (Flag Hub)',
    description: 'Browse curated presets and toggle optional milestone features.',
    category: 'settings',
    flag: 'flag-hub',
    openEvent: 'arcward:open-flag-hub',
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
    id: 'ring-minimap',
    label: 'Ring Minimap',
    description: 'Live overhead terrain, horizon seam & landmark minimap.',
    category: 'explore',
    shortcut: 'Alt+Shift+5',
    flag: 'ring-minimap',
    openEvent: 'arcward:open-ring-minimap',
    selector: '.aw-rm-trigger',
  },
  {
    id: 'ring-atlas',
    label: 'World Atlas & Orrery',
    description: 'Inspect ring geography, stations, bands & heliocentric orrery.',
    category: 'explore',
    shortcut: 'Alt+Shift+Z',
    flag: 'ring-atlas',
    openEvent: 'arcward:open-ring-atlas',
    selector: '.aw-atlas-trigger',
    dialogSelector: 'dialog.aw-atlas-dialog',
  },
  {
    id: 'ring-of-the-day',
    label: 'Ring of the Day',
    description: "Visit today's daily ring, shared gallery & past-days calendar.",
    category: 'explore',
    flag: 'ring-of-the-day',
    openEvent: 'arcward:open-ring-of-the-day',
    selector: '.aw-rotd-actions button',
  },
  {
    id: 'field-guide',
    label: 'Field Guide',
    description: 'Browse discovered flora, geology, ruins & sky phenomena.',
    category: 'explore',
    shortcut: 'Alt+Shift+3',
    flag: 'field-guide',
    openEvent: 'arcward:open-field-guide',
    selector: '.aw-fg-pill',
    dialogSelector: 'dialog.aw-fg-dialog',
  },
  {
    id: 'field-journal',
    label: 'Field Journal',
    description: 'Record field notes, telemetry snapshots & ring sketches.',
    category: 'explore',
    flag: 'field-journal',
    openEvent: 'arcward:open-field-journal',
    selector: '[data-panel="field-journal"] button',
    dialogSelector: 'dialog.aw-fj-dialog',
  },
  {
    id: 'expedition-journal',
    label: 'Expedition Journal',
    description: 'Track distance traveled, elevation & ring exploration milestones.',
    category: 'explore',
    shortcut: 'Alt+Shift+1',
    flag: 'expedition-journal',
    openEvent: 'arcward:open-expedition-journal',
    selector: '.aw-ej-pill',
    dialogSelector: 'dialog.aw-ej-dialog',
  },
  {
    id: 'fauna',
    label: 'Fauna Guide',
    description: 'Inspect spotted ring wildlife species, habitats & behaviors.',
    category: 'explore',
    flag: 'fauna',
    openEvent: 'arcward:open-fauna-guide',
    selector: '[data-panel="fauna-guide"] button',
    dialogSelector: 'dialog.aw-fauna-dialog',
  },
  {
    id: 'artifacts',
    label: 'Physical Artifacts',
    description: 'Survey & archive physical ring relics near your position.',
    category: 'build',
    flag: 'physical-artifacts',
    openEvent: 'arcward:open-artifacts',
    selector: '[data-panel="physical-artifacts"] button',
    dialogSelector: 'dialog.aw-artifacts-dialog',
  },
  {
    id: 'shared-edits',
    label: 'Shared Edits',
    description: 'Inspect & sync collaborative edits on shared worlds.',
    category: 'build',
    shortcut: 'Alt+Shift+X',
    flag: 'shared-edits',
    openEvent: 'arcward:open-shared-edits',
    selector: '.aw-se-pill',
  },
  {
    id: 'live-presence',
    label: 'Live Presence',
    description: 'View active explorers and shared-world presence roster.',
    category: 'settings',
    shortcut: 'Alt+Shift+P',
    flag: 'live-presence',
    openEvent: 'arcward:open-live-presence',
    selector: '.aw-live-presence__pill',
  },
  {
    id: 'sound-mixer',
    label: 'Sound Mixer',
    description: 'Tune music, ambience, SFX & voice volume sliders.',
    category: 'settings',
    shortcut: 'Alt+Shift+4',
    flag: 'sound-mixer',
    openEvent: 'arcward:open-sound-mixer',
    selector: '.aw-sm-pill',
  },
  {
    id: 'world-lab',
    label: 'World Lab',
    description: 'Switch ring seeds, climates, seasons & visual presets live.',
    category: 'settings',
    shortcut: 'Alt+Shift+0',
    flag: 'world-lab',
    openEvent: 'arcward:open-world-lab',
  },
  {
    id: 'controls-guide',
    label: 'Controls Guide',
    description: 'Browse full keyboard, mouse, flight & gamepad bindings.',
    category: 'settings',
    shortcut: '?',
    flag: 'controls-guide',
    openEvent: 'arcward:open-controls-guide',
    selector: '.aw-cg-trigger',
    dialogSelector: 'dialog.aw-cg-dialog',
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
  ...DISCOVERY_TOOL_CATALOG_ENTRIES,
];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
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
  /** Additional runtime-active flag names (e.g. defaultEnabled main-thread flags not on `app.flags`). */
  readonly activeFlagNames?: Iterable<string>;
}

/** Attaches the `?flags=ui-tool-dock` bridge once `app.started` resolves. */
export function attachToolDock(app: App, opts: AttachToolDockOptions = {}): () => void {
  const safeOpts: AttachToolDockOptions = isPlainRecord(opts) ? opts : {};
  const catalog = Array.isArray(safeOpts.catalog) ? safeOpts.catalog : DEFAULT_TOOL_DOCK_CATALOG;
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const baseLazyLaunchers = isPlainRecord(safeOpts.lazyLaunchers)
    ? (safeOpts.lazyLaunchers as Readonly<Record<string, () => Promise<boolean> | boolean>>)
    : undefined;
  const extraActiveFlags = new Set<string>();
  if (
    safeOpts.activeFlagNames &&
    typeof (safeOpts.activeFlagNames as Iterable<unknown>)[Symbol.iterator] === 'function'
  ) {
    for (const name of safeOpts.activeFlagNames) {
      if (typeof name === 'string' && name) extraActiveFlags.add(name);
    }
  }
  const resolvedFlags = (): readonly string[] => {
    const appFlags = Array.isArray(app?.flags) ? app.flags : [];
    const addrFlags = Array.isArray(app?.address?.flags) ? app.address.flags : [];
    if (extraActiveFlags.size === 0 && addrFlags.length === 0) return appFlags;
    return [...new Set([...appFlags, ...addrFlags, ...extraActiveFlags])];
  };
  const hasFlagName = (flag: string): boolean => {
    if (extraActiveFlags.has(flag)) return true;
    const appFlags = app?.flags;
    if (Array.isArray(appFlags) && appFlags.includes(flag)) return true;
    const addrFlags = app?.address?.flags;
    return Array.isArray(addrFlags) && addrFlags.includes(flag);
  };
  const discoveryGoals = attachDiscoveryGoals({ app, hasActiveFlag: hasFlagName });
  let disposed = false;
  const fieldGuideLauncher = createFieldGuideLazyLauncher(app, () => disposed);
  const seedCarryingLauncher = createSeedCarryingLazyLauncher(app, () => disposed);
  const ringOfTheDayLauncher = createRingOfTheDayLazyLauncher(app, () => disposed);
  const isLazyAllowed = (flag: string): boolean =>
    !hasFlagName(flag) &&
    !isFlagOptedOut(app?.address?.flags, flag) &&
    !isFlagOptedOut(app?.flags, flag) &&
    !baseLazyLaunchers?.[flag];
  const canLaunchWaypoints = Boolean(
    app?.spec && !hasFlagName('waypoints') && !baseLazyLaunchers?.waypoints,
  );
  const canLaunchFieldGuide = isLazyAllowed('field-guide');
  const canLaunchSeedCarrying = isLazyAllowed('seed-carrying');
  const canLaunchRingOfTheDay = isLazyAllowed('ring-of-the-day');
  const lazyLaunchers: Readonly<Record<string, () => Promise<boolean> | boolean>> | undefined =
    canLaunchWaypoints || canLaunchFieldGuide || canLaunchSeedCarrying || canLaunchRingOfTheDay
      ? {
          ...(baseLazyLaunchers ?? {}),
          ...(canLaunchWaypoints ? { waypoints: () => discoveryGoals.launchWaypoints() } : {}),
          ...(canLaunchFieldGuide ? { 'field-guide': () => fieldGuideLauncher.launch() } : {}),
          ...(canLaunchSeedCarrying
            ? { 'seed-carrying': () => seedCarryingLauncher.launch() }
            : {}),
          ...(canLaunchRingOfTheDay
            ? { 'ring-of-the-day': () => ringOfTheDayLauncher.launch() }
            : {}),
        }
      : baseLazyLaunchers;
  const lazyIds = lazyLaunchers ? new Set(Object.keys(lazyLaunchers)) : undefined;

  const collectLoadedIds = (): ReadonlySet<string> | undefined => {
    if (!lazyIds) return undefined;
    const set = new Set<string>();
    for (const id of lazyIds) {
      try {
        if (
          safeOpts.isLazyLoaded?.(id) ||
          (id === 'waypoints' && discoveryGoals.isWaypointsLoaded()) ||
          (id === 'field-guide' && fieldGuideLauncher.isLoaded()) ||
          (id === 'seed-carrying' && seedCarryingLauncher.isLoaded()) ||
          (id === 'ring-of-the-day' && ringOfTheDayLauncher.isLoaded())
        ) {
          set.add(id);
        }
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
      items: buildToolDockItems(resolvedFlags(), catalog, lazyIds, collectLoadedIds()),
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

  const dispatchOpenEvent = (entry: ToolDockCatalogEntry): boolean => {
    if (!entry.openEvent || typeof document.dispatchEvent !== 'function') return false;
    try {
      const openEv = new CustomEvent(entry.openEvent, {
        cancelable: true,
        detail: { open: true, id: entry.id, ...(entry.flag ? { flag: entry.flag } : {}) },
      });
      return !document.dispatchEvent(openEv);
    } catch {
      return false;
    }
  };

  const isEntryActive = (entry: ToolDockCatalogEntry): boolean => {
    if (entry.alwaysActive) return true;
    if (lazyIds?.has(entry.id)) return true;
    if (!entry.flag) return false;
    if (extraActiveFlags.has(entry.flag)) return true;
    const flags = app.flags;
    if (Array.isArray(flags) && flags.includes(entry.flag)) return true;
    const addrFlags = app.address?.flags;
    return Array.isArray(addrFlags) && addrFlags.includes(entry.flag);
  };

  const invokeEntry = (entry: ToolDockCatalogEntry, active: boolean): void => {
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

    if (active) {
      if (dispatchOpenEvent(entry)) {
        return;
      }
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
        navigateRingUrl(nextUrl, { app, win: window });
      }
    }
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
    invokeEntry(entry, active);
  };

  const onOpenTool = (ev: Event) => {
    if (disposed || typeof document === 'undefined') return;
    const rawDetail = (ev as CustomEvent<OptionsOpenToolDetail | undefined>).detail;
    if (!isPlainRecord(rawDetail)) return;
    const rawId = Object.hasOwn(rawDetail, 'id') ? rawDetail.id : undefined;
    const rawFlag = Object.hasOwn(rawDetail, 'flag') ? rawDetail.flag : undefined;
    let entry: ToolDockCatalogEntry | undefined;
    if (typeof rawId === 'string') {
      entry = byId.get(rawId);
    }
    if (!entry && typeof rawFlag === 'string') {
      for (const candidate of byId.values()) {
        if (candidate.flag === rawFlag || candidate.id === rawFlag) {
          entry = candidate;
          break;
        }
      }
    }
    if (!entry) return;
    if (!isEntryActive(entry)) return;
    ev.preventDefault();
    invokeEntry(entry, true);
  };

  void app.started.then(
    (ok) => {
      if (!ok || disposed || typeof document === 'undefined') return;
      try {
        document.addEventListener(TOOL_DOCK_READY_EVENT, onReady);
        document.addEventListener(TOOL_DOCK_ACTION_EVENT, onAction);
        document.addEventListener(OPTIONS_OPEN_TOOL_EVENT, onOpenTool);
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
    discoveryGoals.stop();
    fieldGuideLauncher.stop();
    seedCarryingLauncher.stop();
    ringOfTheDayLauncher.stop();
    if (typeof document !== 'undefined') {
      try {
        document.removeEventListener(TOOL_DOCK_READY_EVENT, onReady);
        document.removeEventListener(TOOL_DOCK_ACTION_EVENT, onAction);
        document.removeEventListener(OPTIONS_OPEN_TOOL_EVENT, onOpenTool);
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
