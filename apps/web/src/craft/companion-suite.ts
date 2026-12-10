// Seamless lazy integration for Craft + Flight Deck + Slipstream + Boost Gates
// (`Refs #331, #2277, #2329`): activates companions together on craft/flight entry,
// supports one-click toggle + `?flags=no-...` opt-outs, and adds zero eager cost on foot.
import { type CraftTelemetry, type CraftTier, parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { UiCraftState } from '@arcward/ui';
import type { App } from '../app.ts';
import type { CraftBoostGatesController } from '../craft-boost-gates/boot.ts';
import type { CraftSlipstreamController } from '../craft-slipstream/boot.ts';
import type { FlightDeckHandle } from '../flight-deck/boot.ts';

export const CRAFT_COMPANIONS_FLAG = 'craft-companions';
export const CRAFT_COMPANIONS_STORAGE_KEY = 'arcward:craft-companions:v1';
export const CRAFT_COMPANIONS_TOGGLE_EVENT = 'arcward:craft-companions-toggle';
export const CRAFT_TOGGLE_EVENT = 'arcward:craft-toggle';

export type CompanionName = 'flight-deck' | 'craft-slipstream' | 'craft-boost-gates';

type CraftLike = Pick<CraftTelemetry | UiCraftState, 'tier' | 'mounted'> | null | undefined;
type ViewModeLike = 'walk' | 'fly' | undefined;

const activeMounts = new WeakMap<App, Set<CompanionName>>();
const pendingRenderPorts = new WeakMap<App, Map<CompanionName, MessagePort>>();

function isObjectRef(value: unknown): value is object {
  return value !== null && typeof value === 'object';
}

function readWindowSearch(win?: Pick<Window, 'location'> | null): string {
  try {
    return (win ?? globalThis.window)?.location?.search ?? '';
  } catch {
    return '';
  }
}

function collectRequestedTokens(app: App, search = readWindowSearch()): Set<string> {
  const tokens = new Set<string>();
  const addFrom = (list: readonly string[] | undefined): void => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (typeof item === 'string' && item.length > 0) tokens.add(item);
    }
  };
  addFrom((app as Partial<App>).flags);
  addFrom((app as { address?: { flags?: readonly string[] } }).address?.flags);
  if (search) {
    for (const item of parseFlags(search)) {
      tokens.add(item);
    }
  }
  return tokens;
}

/** True when `?flags=no-<name>` / `-<name>` or `no-craft-companions` opts out of `name`. */
export function isCompanionFlagDisabled(
  app: App,
  flagName: string,
  search = readWindowSearch(),
): boolean {
  const tokens = collectRequestedTokens(app, search);
  if (tokens.has(`no-${flagName}`) || tokens.has(`-${flagName}`)) return true;
  if (tokens.has(`no-${CRAFT_COMPANIONS_FLAG}`) || tokens.has(`-${CRAFT_COMPANIONS_FLAG}`)) {
    return true;
  }
  return false;
}

/** True when the player is flying or has an active craft tier/mount equipped. */
export function isCraftOrFlightActive(mode: ViewModeLike, craft: CraftLike): boolean {
  if (mode === 'fly') return true;
  if (!craft) return false;
  if (craft.mounted) return true;
  return craft.tier !== undefined && craft.tier !== 'none';
}

/**
 * True when `app` explicitly indicates walking on foot without an active craft.
 * Minimal test doubles that omit `readCurrentView` or `mode` activate immediately.
 */
export function shouldStandbyOnFoot(app: App, craft?: CraftLike): boolean {
  if (isCraftOrFlightActive(undefined, craft)) return false;
  let mode: unknown;
  try {
    mode = typeof app?.readCurrentView === 'function' ? app.readCurrentView()?.mode : undefined;
  } catch {
    mode = undefined;
  }
  return mode === 'walk';
}

export function claimCompanionMount(app: App, name: CompanionName): boolean {
  if (!isObjectRef(app)) return true;
  let set = activeMounts.get(app);
  if (!set) {
    set = new Set();
    activeMounts.set(app, set);
  }
  if (set.has(name)) return false;
  set.add(name);
  return true;
}

export function releaseCompanionMount(app: App, name: CompanionName): void {
  if (!isObjectRef(app)) return;
  const set = activeMounts.get(app);
  if (!set) return;
  set.delete(name);
  if (set.size === 0) activeMounts.delete(app);
}

export function isCompanionMounted(app: App, name: CompanionName): boolean {
  return isObjectRef(app) ? Boolean(activeMounts.get(app)?.has(name)) : false;
}

export function readPersistedCompanionsEnabled(
  storage: Pick<Storage, 'getItem'> | null | undefined = safeLocalStorage(),
): boolean {
  try {
    const raw = storage?.getItem(CRAFT_COMPANIONS_STORAGE_KEY);
    return raw !== '0' && raw !== 'false';
  } catch {
    return true;
  }
}

export function writePersistedCompanionsEnabled(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | null | undefined = safeLocalStorage(),
): void {
  try {
    storage?.setItem(CRAFT_COMPANIONS_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore restricted/private-browsing storage errors.
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function closePortQuietly(port: MessagePort | null | undefined): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

export function registerCompanionRenderPort(
  app: App,
  name: CompanionName,
  port: MessagePort | null | undefined,
): void {
  if (!isObjectRef(app) || !port) return;
  let map = pendingRenderPorts.get(app);
  if (!map) {
    map = new Map();
    pendingRenderPorts.set(app, map);
  }
  const prev = map.get(name);
  if (prev && prev !== port) closePortQuietly(prev);
  map.set(name, port);
}

export function consumeCompanionRenderPort(app: App, name: CompanionName): MessagePort | null {
  if (!isObjectRef(app)) return null;
  const map = pendingRenderPorts.get(app);
  if (!map) return null;
  const port = map.get(name) ?? null;
  map.delete(name);
  if (map.size === 0) pendingRenderPorts.delete(app);
  return port;
}

export interface StandbyFlagHandle {
  setVisible(visible: boolean): void;
  stop(): void;
}

export interface StandbyFlagContext {
  readonly doc?: Document;
  readonly win?: Window;
  readonly isStopped: () => boolean;
}

export interface StandbyFlagOptions {
  readonly loadAndAttach: (ctx: StandbyFlagContext) => Promise<StandbyFlagHandle | null>;
  readonly fallbackPort?: MessagePort | null;
  readonly initialCraft?: CraftLike;
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem'> | null;
}

/**
 * Defers dynamic flag imports cleanly while the player walks on foot, loading and
 * activating on first entry into craft or flight mode (`mode === 'fly'` or `mounted`),
 * and pausing/hiding cleanly when returning to foot or toggled off.
 */
export function standbyFlagUntilCraftOrFlight(
  app: App,
  name: CompanionName,
  opts: StandbyFlagOptions,
): () => void {
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  let stopped = false;
  let lastMode: ViewModeLike =
    typeof app?.readCurrentView === 'function' ? app.readCurrentView()?.mode : undefined;
  let lastCraft: CraftLike = opts.initialCraft;
  let userEnabled = readPersistedCompanionsEnabled(opts.storage);
  let optedOut = isCompanionFlagDisabled(app, name, readWindowSearch(win));
  let loading: Promise<void> | null = null;
  let handle: StandbyFlagHandle | null = null;
  let claimed = false;

  const isDesiredActive = (): boolean => {
    if (stopped || optedOut || !userEnabled) return false;
    if (!shouldStandbyOnFoot(app, lastCraft) && lastMode === undefined) return true;
    return isCraftOrFlightActive(lastMode, lastCraft);
  };

  const sync = (): void => {
    if (stopped) return;
    const active = isDesiredActive();
    if (!handle) {
      if (!active || loading || !doc) return;
      if (!claimCompanionMount(app, name)) return;
      claimed = true;
      loading = opts
        .loadAndAttach({
          ...(doc ? { doc } : {}),
          ...(win ? { win } : {}),
          isStopped: () => stopped,
        })
        .then((mounted) => {
          if (stopped || !mounted) {
            mounted?.stop();
            if (claimed) {
              claimed = false;
              releaseCompanionMount(app, name);
            }
            return;
          }
          handle = mounted;
          handle.setVisible(isDesiredActive());
        })
        .catch((err: unknown) => {
          obs.error(err, { source: `standby-flag.${name}` });
          if (claimed) {
            claimed = false;
            releaseCompanionMount(app, name);
          }
        })
        .finally(() => {
          loading = null;
        });
      return;
    }
    handle.setVisible(active);
  };

  const unsubs: Array<() => void> = [];
  if (typeof app?.sim?.on === 'function') {
    unsubs.push(
      app.sim.on('view', (m) => {
        if (stopped || !isObjectRef(m)) return;
        if (m.mode === 'walk' || m.mode === 'fly') {
          lastMode = m.mode;
          sync();
        }
      }),
    );
    unsubs.push(
      app.sim.on('craft', (m) => {
        if (stopped || !isObjectRef(m)) return;
        lastCraft = {
          tier: m.tier as CraftTier,
          mounted: Boolean(m.mounted),
        };
        sync();
      }),
    );
  }

  const onToggleEv = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<{ enabled?: boolean }> | null)?.detail;
    if (detail && typeof detail.enabled === 'boolean') {
      userEnabled = detail.enabled;
    } else {
      userEnabled = readPersistedCompanionsEnabled(opts.storage);
    }
    optedOut = isCompanionFlagDisabled(app, name, readWindowSearch(win));
    sync();
  };
  win?.addEventListener?.(CRAFT_COMPANIONS_TOGGLE_EVENT, onToggleEv);
  doc?.addEventListener?.(CRAFT_COMPANIONS_TOGGLE_EVENT, onToggleEv);

  sync();

  return () => {
    if (stopped) return;
    stopped = true;
    win?.removeEventListener?.(CRAFT_COMPANIONS_TOGGLE_EVENT, onToggleEv);
    doc?.removeEventListener?.(CRAFT_COMPANIONS_TOGGLE_EVENT, onToggleEv);
    for (const fn of unsubs.splice(0)) {
      try {
        fn();
      } catch {
        // Ignore teardown disposer errors.
      }
    }
    handle?.stop();
    handle = null;
    if (claimed) {
      claimed = false;
      releaseCompanionMount(app, name);
    }
    closePortQuietly(opts.fallbackPort);
  };
}

export interface CraftCompanionSuite {
  onViewMode(mode: 'walk' | 'fly'): void;
  onCraft(craft: CraftLike): void;
  onCraftTierRequested(tier: CraftTier): void;
  setEnabled(enabled: boolean): void;
  isEnabled(): boolean;
  isActive(): boolean;
  /** Awaits any in-flight lazy companion imports (useful in tests and teardown verification). */
  waitForPending(): Promise<void>;
  stop(): void;
}

export interface CraftCompanionSuiteOptions {
  readonly initialCraft?: CraftLike;
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly search?: string;
  readonly loadFlightDeck?: () => Promise<
    Pick<typeof import('../flight-deck/boot.ts'), 'attachFlightDeck'>
  >;
  readonly loadSlipstream?: () => Promise<
    Pick<typeof import('../craft-slipstream/boot.ts'), 'attachCraftSlipstream'>
  >;
  readonly loadBoostGates?: () => Promise<
    Pick<typeof import('../craft-boost-gates/boot.ts'), 'attachCraftBoostGates'>
  >;
}

/**
 * Coordinates Flight Deck, Craft Slipstream, and Boost Gates seamlessly alongside Craft/Flight:
 * - Zero eager imports, DOM, or rAF ticks while walking on foot (`tier === 'none'`, `mode === 'walk'`).
 * - Activates enabled companions together when entering craft or flight mode.
 * - Honors `?flags=no-<name>` / `-<name>`, persisted one-click toggle, and standalone flag ownership.
 */
export function createCraftCompanionSuite(
  app: App,
  opts: CraftCompanionSuiteOptions = {},
): CraftCompanionSuite {
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const storage = opts.storage === undefined ? safeLocalStorage() : opts.storage;
  const search = opts.search ?? readWindowSearch(win);

  const loadFlightDeck = opts.loadFlightDeck ?? (() => import('../flight-deck/boot.ts'));
  const loadSlipstream = opts.loadSlipstream ?? (() => import('../craft-slipstream/boot.ts'));
  const loadBoostGates = opts.loadBoostGates ?? (() => import('../craft-boost-gates/boot.ts'));

  let stopped = false;
  let enabled =
    !isCompanionFlagDisabled(app, CRAFT_COMPANIONS_FLAG, search) &&
    readPersistedCompanionsEnabled(storage);
  let lastMode: ViewModeLike =
    typeof app?.readCurrentView === 'function' ? app.readCurrentView()?.mode : undefined;
  let lastCraft: CraftLike = opts.initialCraft;
  let requestedActive = false;

  let flightDeck: FlightDeckHandle | null = null;
  let slipstream: CraftSlipstreamController | null = null;
  let boostGates: CraftBoostGatesController | null = null;

  let flightDeckClaimed = false;
  let slipstreamClaimed = false;
  let boostGatesClaimed = false;
  const pendingLoads = new Set<Promise<void>>();

  const shouldBeActive = (): boolean => {
    if (stopped || !enabled) return false;
    return requestedActive || isCraftOrFlightActive(lastMode, lastCraft);
  };

  const trackLoad = (p: Promise<void>): void => {
    pendingLoads.add(p);
    void p.finally(() => {
      pendingLoads.delete(p);
    });
  };

  const broadcastToggle = (nextEnabled: boolean): void => {
    if (typeof CustomEvent !== 'function') return;
    const ev = new CustomEvent(CRAFT_COMPANIONS_TOGGLE_EVENT, {
      detail: { enabled: nextEnabled },
    });
    try {
      win?.dispatchEvent?.(ev);
      doc?.dispatchEvent?.(ev);
    } catch {
      // Ignore synthetic DOM event errors.
    }
  };

  const ensureLoaded = (): void => {
    if (stopped || !shouldBeActive()) return;

    if (
      !flightDeck &&
      !flightDeckClaimed &&
      (doc !== undefined || opts.loadFlightDeck !== undefined) &&
      !isCompanionFlagDisabled(app, 'flight-deck', search)
    ) {
      if (claimCompanionMount(app, 'flight-deck')) {
        flightDeckClaimed = true;
        trackLoad(
          loadFlightDeck()
            .then(({ attachFlightDeck }) => {
              if (stopped) {
                flightDeckClaimed = false;
                releaseCompanionMount(app, 'flight-deck');
                return;
              }
              const handle = attachFlightDeck(app, {
                ...(doc ? { doc } : {}),
                ...(win ? { win } : {}),
                initialVisible: shouldBeActive(),
                initialCompanionsEnabled: enabled,
                onToggleCompanions(next) {
                  setEnabled(next);
                },
              });
              flightDeck = handle;
              handle.setCompanionsEnabled?.(enabled);
              handle.toggle(shouldBeActive());
            })
            .catch((err: unknown) => {
              obs.error(err, { source: 'craft-companion.flight-deck' });
              flightDeckClaimed = false;
              releaseCompanionMount(app, 'flight-deck');
            }),
        );
      }
    }

    if (
      !slipstream &&
      !slipstreamClaimed &&
      (doc !== undefined || opts.loadSlipstream !== undefined) &&
      !isCompanionFlagDisabled(app, 'craft-slipstream', search)
    ) {
      if (claimCompanionMount(app, 'craft-slipstream')) {
        slipstreamClaimed = true;
        const port = consumeCompanionRenderPort(app, 'craft-slipstream');
        trackLoad(
          loadSlipstream()
            .then(({ attachCraftSlipstream }) => {
              if (stopped) {
                closePortQuietly(port);
                slipstreamClaimed = false;
                releaseCompanionMount(app, 'craft-slipstream');
                return;
              }
              const ctrl = attachCraftSlipstream(app, {
                ...(doc ? { doc } : {}),
                ...(win ? { win } : {}),
                ...(port ? { renderPort: port } : {}),
                initialVisible: shouldBeActive(),
              });
              slipstream = ctrl;
              ctrl.setVisible(shouldBeActive());
            })
            .catch((err: unknown) => {
              obs.error(err, { source: 'craft-companion.craft-slipstream' });
              closePortQuietly(port);
              slipstreamClaimed = false;
              releaseCompanionMount(app, 'craft-slipstream');
            }),
        );
      }
    }

    if (
      !boostGates &&
      !boostGatesClaimed &&
      (doc !== undefined || opts.loadBoostGates !== undefined) &&
      !isCompanionFlagDisabled(app, 'craft-boost-gates', search)
    ) {
      if (claimCompanionMount(app, 'craft-boost-gates')) {
        boostGatesClaimed = true;
        const port = consumeCompanionRenderPort(app, 'craft-boost-gates');
        trackLoad(
          loadBoostGates()
            .then(({ attachCraftBoostGates }) => {
              if (stopped) {
                closePortQuietly(port);
                boostGatesClaimed = false;
                releaseCompanionMount(app, 'craft-boost-gates');
                return;
              }
              const ctrl = attachCraftBoostGates(app, {
                ...(doc ? { doc } : {}),
                ...(win ? { win } : {}),
                ...(port ? { renderPort: port } : {}),
                initialActive: shouldBeActive(),
              });
              boostGates = ctrl;
              ctrl.setActive(shouldBeActive());
            })
            .catch((err: unknown) => {
              obs.error(err, { source: 'craft-companion.craft-boost-gates' });
              closePortQuietly(port);
              boostGatesClaimed = false;
              releaseCompanionMount(app, 'craft-boost-gates');
            }),
        );
      }
    }
  };

  const sync = (): void => {
    if (stopped) return;
    const active = shouldBeActive();
    if (active) ensureLoaded();
    flightDeck?.setCompanionsEnabled?.(enabled);
    if (flightDeck && flightDeck.ui.isVisible() !== active) {
      flightDeck.toggle(active);
    }
    slipstream?.setVisible(active);
    boostGates?.setActive(active);
  };

  const setEnabled = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next) && !isCompanionFlagDisabled(app, CRAFT_COMPANIONS_FLAG, search);
    if (enabled === clean) {
      flightDeck?.setCompanionsEnabled?.(enabled);
      return;
    }
    enabled = clean;
    writePersistedCompanionsEnabled(enabled, storage);
    obs.event('craft.companions.toggle', { enabled });
    broadcastToggle(enabled);
    sync();
  };

  // Sync only if already in flight/craft; stays strictly dormant when walking on foot.
  if (shouldBeActive()) {
    sync();
  }

  return {
    onViewMode(mode) {
      if (stopped) return;
      lastMode = mode;
      if (mode === 'walk' && (!lastCraft || (!lastCraft.mounted && lastCraft.tier === 'none'))) {
        requestedActive = false;
      }
      sync();
    },
    onCraft(craft) {
      if (stopped) return;
      lastCraft = craft;
      if (isCraftOrFlightActive(undefined, craft)) {
        requestedActive = false;
      } else if (lastMode !== 'fly') {
        requestedActive = false;
      }
      sync();
    },
    onCraftTierRequested(tier) {
      if (stopped) return;
      requestedActive = tier !== 'none';
      if (!requestedActive && lastCraft) {
        lastCraft = { tier: 'none', mounted: false };
      }
      sync();
    },
    setEnabled,
    isEnabled() {
      return enabled;
    },
    isActive() {
      return shouldBeActive();
    },
    async waitForPending() {
      while (pendingLoads.size > 0) {
        await Promise.all([...pendingLoads]);
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      flightDeck?.stop();
      slipstream?.stop();
      boostGates?.stop();
      flightDeck = null;
      slipstream = null;
      boostGates = null;
      if (flightDeckClaimed) {
        flightDeckClaimed = false;
        releaseCompanionMount(app, 'flight-deck');
      }
      if (slipstreamClaimed) {
        slipstreamClaimed = false;
        releaseCompanionMount(app, 'craft-slipstream');
      }
      if (boostGatesClaimed) {
        boostGatesClaimed = false;
        releaseCompanionMount(app, 'craft-boost-gates');
      }
    },
  };
}
