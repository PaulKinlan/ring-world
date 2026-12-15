// Lazy, flag-gated render-bridge loader for `apps/web/src/workers/render.ts` (`m2-world` Rank #7):
// Replaces eager `import.meta.glob('../*/render-bridge.ts', { eager: true })` on the Render Worker
// entry path so bare `/` imports ZERO opt-in feature bridges (saving ~163 KB on Render Worker cold
// startup) and registers ONE single scope message listener instead of 44.
//
// When any `?flags=<feature>` posts its private `{ __arcward<Feature>Port: true, port }` handoff
// message to the Render Worker, only that single bridge module is dynamically imported, attached to
// an isolated sub-scope, replayed with the latest `(onInit, onRing, onPasses)` lifecycle state, and
// handed the queued handoff event(s) so `MessagePort` delivery is lossless.
import type { RenderPass, RingSpec, ViewState, WorkerScope } from '@arcward/core';
import type { RenderWorkerHooks } from '@arcward/render';

export type RenderWorkerBridgeAttach = (
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks?: RenderWorkerHooks,
) => RenderWorkerHooks;

export type RenderWorkerBridgeLoader = () => Promise<Readonly<Record<string, unknown>>>;

const ATTACH_EXPORT_RE = /^attach[A-Za-z0-9]*RenderBridge$/;
const PORT_FLAG_RE = /^__arcward([A-Za-z0-9_]+)Port$/;

/**
 * Default-on bare `/` Render Worker bridge paths bundled into `./default-render-bridges.ts`
 * so the first default port handoff loads all 10 in one chunk instead of 10 staggered fetches
 * while keeping all ~35 opt-in bridges split on demand (`#5607`).
 */
export const DEFAULT_BOOT_BRIDGE_PATHS: readonly string[] = [
  '../caves-lighting/render-bridge.ts',
  '../echo-stones/render-bridge.ts',
  '../ecology/render-bridge.ts',
  '../experiences/render-bridge.ts',
  '../fauna/render-bridge.ts',
  '../models/render-bridge.ts',
  '../season-look/render-bridge.ts',
  '../underground-caves/render-bridge.ts',
  '../weather/render-bridge.ts',
  '../weather-coupled/render-bridge.ts',
  '../world-screens/render-bridge.ts',
];

let defaultBridgesPromise: Promise<typeof import('./default-render-bridges.ts')> | null = null;

function loadDefaultBridgesBundle(): Promise<typeof import('./default-render-bridges.ts')> {
  defaultBridgesPromise ??= import('./default-render-bridges.ts');
  return defaultBridgesPromise;
}

const OPT_IN_BRIDGE_LOADERS: Readonly<Record<string, RenderWorkerBridgeLoader>> = import.meta.glob<
  Readonly<Record<string, unknown>>
>([
  '../*/render-bridge.ts',
  '!../caves-lighting/render-bridge.ts',
  '!../echo-stones/render-bridge.ts',
  '!../ecology/render-bridge.ts',
  '!../experiences/render-bridge.ts',
  '!../fauna/render-bridge.ts',
  '!../models/render-bridge.ts',
  '!../season-look/render-bridge.ts',
  '!../underground-caves/render-bridge.ts',
  '!../weather/render-bridge.ts',
  '!../weather-coupled/render-bridge.ts',
  '!../world-screens/render-bridge.ts',
]);

const DISCOVERED_BRIDGE_LOADERS: Readonly<Record<string, RenderWorkerBridgeLoader>> = {
  ...OPT_IN_BRIDGE_LOADERS,
  ...Object.fromEntries(
    DEFAULT_BOOT_BRIDGE_PATHS.map((path) => [
      path,
      async (): Promise<Readonly<Record<string, unknown>>> => {
        const { DEFAULT_RENDER_BRIDGE_MODULES } = await loadDefaultBridgesBundle();
        const mod = DEFAULT_RENDER_BRIDGE_MODULES[path];
        if (!mod) throw new Error(`missing default render-bridge module "${path}"`);
        return mod;
      },
    ]),
  ),
};

/**
 * Direct O(1) mapping from each feature's private port-handoff flag to its lazy bridge chunk path.
 * Future kebab-named bridges (`__arcwardFooBarPort` -> `../foo-bar/render-bridge.ts`) also resolve
 * automatically without touching this map; any remaining non-kebab bridge falls back to lazy probe.
 */
export const PORT_FLAG_TO_BRIDGE_PATH: Readonly<Record<string, string>> = {
  __arcwardArchSunbeamsPort: '../arch-sunbeams/render-bridge.ts',
  __arcwardBuildersGatePort: '../builders-gate/render-bridge.ts',
  __arcwardBuildingRenderPort: '../building/render-bridge.ts',
  __arcwardCavesLightingPort: '../caves-lighting/render-bridge.ts',
  __arcwardChordArcPort: '../chord-arc/render-bridge.ts',
  __arcwardCloudGloriesPort: '../cloud-glories/render-bridge.ts',
  __arcwardCraftBoostGatesPort: '../craft-boost-gates/render-bridge.ts',
  __arcwardCraftGhostPort: '../craft-ghost/render-bridge.ts',
  __arcwardCraftSlipstreamPort: '../craft-slipstream/render-bridge.ts',
  __arcwardCraftSonicConePort: '../craft-sonic-cone/render-bridge.ts',
  __arcwardDiggingRenderPort: '../digging/render-bridge.ts',
  __arcwardEchoStonesPort: '../echo-stones/render-bridge.ts',
  __arcwardEcologyPort: '../ecology/render-bridge.ts',
  __arcwardExplorerAvatarsPort: '../avatars/render-bridge.ts',
  __arcwardFaunaPort: '../fauna/render-bridge.ts',
  __arcwardGearPort: '../gear/render-bridge.ts',
  __arcwardGlassHudPort: '../glass-hud/render-bridge.ts',
  __arcwardHorizonCuesPort: '../experiences/render-bridge.ts',
  __arcwardLandingBeaconsPort: '../landing-beacons/render-bridge.ts',
  __arcwardLoreInscriptionsPort: '../lore-decoder/render-bridge.ts',
  __arcwardMeteorShowerPort: '../meteor-shower/render-bridge.ts',
  __arcwardMigrationFlocksPort: '../migration-flocks/render-bridge.ts',
  __arcwardModelsPort: '../models/render-bridge.ts',
  __arcwardOrbitalRelaysPort: '../orbital-relays/render-bridge.ts',
  __arcwardPhysicalArtifactsPort: '../artifacts/render-bridge.ts',
  __arcwardRimAuroraPort: '../rim-aurora/render-bridge.ts',
  __arcwardRimLaunchPlumesPort: '../rim-launch-plumes/render-bridge.ts',
  __arcwardRimSpiresPort: '../rim-spires/render-bridge.ts',
  __arcwardRimWallPlumesPort: '../rim-wall-plumes/render-bridge.ts',
  __arcwardShelterHearthPort: '../shelter-hearth/render-bridge.ts',
  __arcwardSignalCairnsPort: '../cairns/render-bridge.ts',
  __arcwardSkyRidersPort: '../sky-riders/render-bridge.ts',
  __arcwardSkyTrailsPort: '../sky-trails/render-bridge.ts',
  __arcwardSpaceTethersPort: '../space-tethers/render-bridge.ts',
  __arcwardStarshipDocksPort: '../starship-docks/render-bridge.ts',
  __arcwardStarwellBeamsPort: '../starwell-beams/render-bridge.ts',
  __arcwardSubsunGlitterPort: '../subsun-glitter/render-bridge.ts',
  __arcwardSystemSpacePort: '../system-space/render-bridge.ts',
  __arcwardTerminatorWeatherPort: '../weather-terminator/render-bridge.ts',
  __arcwardThermalPlumesPort: '../thermal-plumes/render-bridge.ts',
  __arcwardTransitRidePort: '../transit/render-bridge.ts',
  __arcwardUndergroundCavesPort: '../underground-caves/render-bridge.ts',
  __arcwardWarpStreaksPort: '../warp-streaks/render-bridge.ts',
  __arcwardWeatherCoupledPort: '../weather-coupled/render-bridge.ts',
  __arcwardWeatherPort: '../weather/render-bridge.ts',
  __arcwardWorldMarkingsPort: '../world-markings/render-bridge.ts',
};

function pascalToKebab(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/_/g, '-')
    .toLowerCase();
}

/** Extracts `attachRenderBridge` or sorted `attach*RenderBridge` exports from a single module. */
export function extractRenderWorkerBridgeAttachers(
  path: string,
  mod: Readonly<Record<string, unknown>> | null | undefined,
): RenderWorkerBridgeAttach[] {
  if (!mod || typeof mod !== 'object' || Array.isArray(mod)) return [];
  if (Object.hasOwn(mod, 'attachRenderBridge') && typeof mod.attachRenderBridge === 'function') {
    return [mod.attachRenderBridge as RenderWorkerBridgeAttach];
  }
  const matchingKeys = Object.keys(mod)
    .filter(
      (key) =>
        Object.hasOwn(mod, key) && ATTACH_EXPORT_RE.test(key) && typeof mod[key] === 'function',
    )
    .sort();
  if (matchingKeys.length === 0) {
    throw new Error(
      `render-bridge module "${path}" must export attachRenderBridge or attach*RenderBridge`,
    );
  }
  return matchingKeys.map((key) => mod[key] as RenderWorkerBridgeAttach);
}

/** Returns deterministic sorted `(path, loader)` entries for all discovered lazy bridge chunks. */
export function collectRenderWorkerBridgeLoaders(
  loaders: Readonly<Record<string, RenderWorkerBridgeLoader>> = DISCOVERED_BRIDGE_LOADERS,
): Array<readonly [string, RenderWorkerBridgeLoader]> {
  if (!loaders || typeof loaders !== 'object' || Array.isArray(loaders)) return [];
  const out: Array<readonly [string, RenderWorkerBridgeLoader]> = [];
  for (const path of Object.keys(loaders).sort()) {
    const loader = loaders[path];
    if (typeof loader === 'function') {
      out.push([path, loader] as const);
    }
  }
  return out;
}

/**
 * Inspects an incoming Render Worker message and returns the matching lazy bridge path if it
 * carries a valid `{ __arcward*Port: true, port }` handoff payload, or `null` otherwise.
 */
export function resolveBridgePathForPortMessage(
  data: unknown,
  loaders: Readonly<Record<string, RenderWorkerBridgeLoader>> = DISCOVERED_BRIDGE_LOADERS,
): string | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (!loaders || typeof loaders !== 'object' || Array.isArray(loaders)) return null;
  const rec = data as Record<string, unknown>;
  const port = Object.hasOwn(rec, 'port') ? rec.port : undefined;
  if (
    !port ||
    typeof port !== 'object' ||
    Array.isArray(port) ||
    typeof (port as Partial<MessagePort>).addEventListener !== 'function'
  ) {
    return null;
  }
  for (const key of Object.keys(rec)) {
    if (rec[key] !== true) continue;
    if (Object.hasOwn(PORT_FLAG_TO_BRIDGE_PATH, key)) {
      const mapped = PORT_FLAG_TO_BRIDGE_PATH[key];
      if (mapped && Object.hasOwn(loaders, mapped)) return mapped;
    }
    const match = PORT_FLAG_RE.exec(key);
    if (match?.[1]) {
      const slug = pascalToKebab(match[1]);
      const directPath = `../${slug}/render-bridge.ts`;
      if (Object.hasOwn(loaders, directPath)) return directPath;
      // Strip trailing "-render" suffix (e.g. __arcwardFooRenderPort -> ../foo/render-bridge.ts).
      if (slug.endsWith('-render')) {
        const trimmedPath = `../${slug.slice(0, -'-render'.length)}/render-bridge.ts`;
        if (Object.hasOwn(loaders, trimmedPath)) return trimmedPath;
      }
    }
  }
  return null;
}

interface ActivatedBridge {
  readonly listeners: Array<(ev: MessageEvent) => void>;
  readonly hooks: RenderWorkerHooks;
}

/**
 * Composes all `../*\/render-bridge.ts` adapters LAZILY atop `baseHooks`:
 * - Bare `/` loads ZERO bridge modules and installs ONE lightweight `message` dispatcher.
 * - First port handoff for any flag dynamically imports ONLY that bridge's chunk, replays
 *   the latest `(onInit, onRing, onPasses)` state, and delivers the queued handoff event(s).
 */
export function composeLazyRenderWorkerBridges(
  scope: Pick<WorkerScope, 'addEventListener'>,
  baseHooks: RenderWorkerHooks = {},
  loaders: Readonly<Record<string, RenderWorkerBridgeLoader>> = DISCOVERED_BRIDGE_LOADERS,
): RenderWorkerHooks {
  const safeBase: RenderWorkerHooks =
    baseHooks && typeof baseHooks === 'object' && !Array.isArray(baseHooks) ? baseHooks : {};
  const safeLoaders: Readonly<Record<string, RenderWorkerBridgeLoader>> =
    loaders && typeof loaders === 'object' && !Array.isArray(loaders) ? loaders : {};

  let hasInit = false;
  let lastInitDevice: Parameters<NonNullable<RenderWorkerHooks['onInit']>>[0] | undefined;
  let hasRing = false;
  let lastRingSpec: RingSpec | undefined;
  let hasPasses = false;
  let lastPasses: readonly RenderPass[] = [];
  let lastPassesSpec: RingSpec | undefined;
  let hasSeasonLook = false;
  let lastSeasonLookTarget:
    | Parameters<NonNullable<RenderWorkerHooks['onSeasonLook']>>[0]
    | undefined;

  const activated = new Map<string, ActivatedBridge>();
  const pending = new Map<string, MessageEvent[]>();

  const deliverToActivated = (entry: ActivatedBridge, ev: MessageEvent): void => {
    for (let i = 0; i < entry.listeners.length; i++) {
      const fn = entry.listeners[i];
      if (!fn) continue;
      try {
        fn(ev);
      } catch {
        // Isolate bridge message listener errors.
      }
    }
  };

  const replayLifecycle = (hooks: RenderWorkerHooks): void => {
    if (hasInit && lastInitDevice !== undefined && typeof hooks.onInit === 'function') {
      try {
        hooks.onInit(lastInitDevice);
      } catch {
        // Isolate bridge onInit failures.
      }
    }
    if (hasRing && lastRingSpec !== undefined && typeof hooks.onRing === 'function') {
      try {
        hooks.onRing(lastRingSpec);
      } catch {
        // Isolate bridge onRing failures.
      }
    }
    if (hasPasses && lastPassesSpec !== undefined && typeof hooks.onPasses === 'function') {
      try {
        hooks.onPasses(lastPasses, lastPassesSpec);
      } catch {
        // Isolate bridge onPasses failures.
      }
    }
    if (
      hasSeasonLook &&
      lastSeasonLookTarget !== undefined &&
      typeof hooks.onSeasonLook === 'function'
    ) {
      try {
        hooks.onSeasonLook(lastSeasonLookTarget);
      } catch {
        // Isolate bridge onSeasonLook failures.
      }
    }
  };

  const activateBridge = (path: string, ev: MessageEvent): void => {
    const ready = activated.get(path);
    if (ready) {
      deliverToActivated(ready, ev);
      return;
    }
    const existingQueue = pending.get(path);
    if (existingQueue) {
      existingQueue.push(ev);
      return;
    }
    const loader = Object.hasOwn(safeLoaders, path) ? safeLoaders[path] : undefined;
    if (typeof loader !== 'function') return;

    const queue: MessageEvent[] = [ev];
    pending.set(path, queue);

    void Promise.resolve()
      .then(() => loader())
      .then((mod) => {
        pending.delete(path);
        const attachers = extractRenderWorkerBridgeAttachers(path, mod);
        const listeners: Array<(ev: MessageEvent) => void> = [];
        const subScope = {
          addEventListener(type: string, fn: unknown) {
            if (type !== 'message') return;
            if (typeof fn === 'function') {
              listeners.push(fn as (ev: MessageEvent) => void);
            } else if (
              fn &&
              typeof fn === 'object' &&
              typeof (fn as { handleEvent?: unknown }).handleEvent === 'function'
            ) {
              listeners.push((event) =>
                (fn as { handleEvent: (ev: MessageEvent) => void }).handleEvent(event),
              );
            }
          },
        } as unknown as Pick<WorkerScope, 'addEventListener'>;
        let bridgeHooks: RenderWorkerHooks = {};
        for (let i = 0; i < attachers.length; i++) {
          const attach = attachers[i];
          if (!attach) continue;
          try {
            const next = attach(subScope, bridgeHooks);
            if (next && typeof next === 'object' && !Array.isArray(next)) {
              bridgeHooks = next;
            }
          } catch {
            // Isolate failing opt-in bridge so render worker continues cleanly.
          }
        }
        const entry: ActivatedBridge = { listeners, hooks: bridgeHooks };
        activated.set(path, entry);
        replayLifecycle(bridgeHooks);
        for (let i = 0; i < queue.length; i++) {
          const queuedEv = queue[i];
          if (queuedEv) deliverToActivated(entry, queuedEv);
        }
      })
      .catch(() => {
        pending.delete(path);
      });
  };

  try {
    scope?.addEventListener?.('message', (ev: MessageEvent) => {
      const data = ev?.data;
      const path = resolveBridgePathForPortMessage(data, safeLoaders);
      if (path) {
        activateBridge(path, ev);
      }
    });
  } catch {
    // Isolate worker-scope registration errors.
  }

  return {
    onInit(device) {
      hasInit = true;
      lastInitDevice = device;
      try {
        safeBase.onInit?.(device);
      } catch {
        // Isolate base hook errors.
      }
      for (const entry of activated.values()) {
        try {
          entry.hooks.onInit?.(device);
        } catch {
          // Isolate bridge onInit errors.
        }
      }
    },
    onRing(spec: RingSpec) {
      hasRing = true;
      lastRingSpec = spec;
      try {
        safeBase.onRing?.(spec);
      } catch {
        // Isolate base hook errors.
      }
      for (const entry of activated.values()) {
        try {
          entry.hooks.onRing?.(spec);
        } catch {
          // Isolate bridge onRing errors.
        }
      }
    },
    onPasses(passes: readonly RenderPass[], spec: RingSpec) {
      hasPasses = true;
      lastPasses = Array.isArray(passes) ? passes : [];
      lastPassesSpec = spec;
      try {
        safeBase.onPasses?.(passes, spec);
      } catch {
        // Isolate base hook errors.
      }
      for (const entry of activated.values()) {
        try {
          entry.hooks.onPasses?.(passes, spec);
        } catch {
          // Isolate bridge onPasses errors.
        }
      }
    },
    onSeasonLook(target) {
      hasSeasonLook = true;
      lastSeasonLookTarget = target;
      try {
        safeBase.onSeasonLook?.(target);
      } catch {
        // Isolate base hook errors.
      }
      for (const entry of activated.values()) {
        try {
          entry.hooks.onSeasonLook?.(target);
        } catch {
          // Isolate bridge onSeasonLook errors.
        }
      }
    },
    onView(view: ViewState) {
      try {
        safeBase.onView?.(view);
      } catch {
        // Isolate base hook errors.
      }
      if (activated.size === 0) return;
      for (const entry of activated.values()) {
        try {
          entry.hooks.onView?.(view);
        } catch {
          // Isolate bridge onView errors.
        }
      }
    },
    onStop() {
      try {
        safeBase.onStop?.();
      } catch {
        // Isolate base hook errors.
      }
      for (const entry of activated.values()) {
        try {
          entry.hooks.onStop?.();
        } catch {
          // Isolate bridge onStop errors.
        }
      }
    },
  };
}
