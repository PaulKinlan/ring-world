// Lightweight pre-boot composition core for `?flags=living-explore` (split from `compose.ts`
// so the ~1,260-line Explore Modes drawer catalog never enters the cold-boot entry chunk, Refs #4765).
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { AppOptions } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling the curated Living Explore bundle (`?flags=living-explore`). */
export const LIVING_EXPLORE_FLAG = 'living-explore';

/**
 * Debug cyan landmark banner flag — intentionally excluded from default `LIVING_EXPLORE_FLAGS`
 * (fixes `@visual-qa` `#3119` Catch #3 bottom-center collision with `Captions: On`) and exposed
 * strictly as an opt-in Debug toggle in the Explore Modes drawer.
 */
export const DEBUG_NOTABLE_FEATURES_FLAG = 'worldgen-notable-features';

/** True when `requested` explicitly opts out of `flag` via `no-<flag>` or `-<flag>`. */
export function isLivingExploreOptedOut(requested: ReadonlySet<string>, flag: string): boolean {
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/**
 * Eagerly discovers sibling `src/flags/*.ts` modules while strictly excluding `living-explore.ts`
 * itself so the module graph stays 100% acyclic with `skeleton/flags.ts`.
 */
const siblingFlagModules = import.meta.glob<FeatureFlag>(
  [
    '../flags/*.ts',
    '!../flags/*.test.ts',
    '!../flags/*.browser.test.ts',
    '!../flags/living-explore.ts',
  ],
  { eager: true, import: 'default' },
);

/** Returns all registered sibling web `FeatureFlag` modules (excluding `living-explore`). */
export function discoverSiblingFlags(): FeatureFlag[] {
  const out: FeatureFlag[] = [];
  for (const mod of Object.values(siblingFlagModules)) {
    if (mod && typeof mod === 'object' && typeof mod.name === 'string') {
      out.push(mod);
    }
  }
  return out;
}

/**
 * Safe runtime lookup for a sibling web flag by canonical name (`living-explore` itself is
 * excluded so callers never recurse). Returns `undefined` if the flag is not yet registered on
 * `main`, allowing Living Explore v3 to skip unmerged features without coupling.
 */
export function flagByName(
  name: string,
  registeredFlags: readonly FeatureFlag[] = discoverSiblingFlags(),
): FeatureFlag | undefined {
  if (!name || name === LIVING_EXPLORE_FLAG) return undefined;
  for (const f of registeredFlags) {
    if (f && typeof f.name === 'string' && f.name === name) {
      return f;
    }
  }
  return undefined;
}

/**
 * Lightweight, always-safe zero-HUD world-life & atmospheric spectacles included directly in
 * default `?flags=living-explore` (Living Explore v7 — 73 passes). Every flag maps to a live
 * auto-discovered `packages/render/src/<name>/pass.ts` pass activated directly via
 * `opts.workerFlags -> app.ts -> render.send({ type: 'init', flags }) -> enabledPasses()`
 * (zero extra HUD widgets, zero layout overlap, coalesced Metal 3 render passes with strict
 * 0-draw fast-skips outside their active time/biome/altitude).
 */
export const LIVING_EXPLORE_DEFAULT_SPECTACLES: readonly string[] = [
  // v5 core 30 zero-HUD spectacles
  'arch-optics',
  'sun-shafts',
  'shore-glow',
  'hero-landmarks',
  'sky-flocks',
  'sea-traffic',
  'coastal-surf',
  'habitat-lights',
  'geothermal-plumes',
  'valley-mist',
  'ice-halo',
  'galactic-band',
  'noctilucent',
  'cloud-glory',
  'sky-rainbow',
  'cloud-virga',
  'reef-shoals',
  'airglow-limb',
  'wingtip-trails',
  'water-caustics',
  'sand-devils',
  'nacreous-clouds',
  'iceberg-drift',
  'lenticular-caps',
  'cylinder-cityglow',
  'ocean-spouts',
  'kelp-forest',
  'sun-glitter',
  'fog-bow',
  'canopy-mist',
  // v6 Wave 600–700 verified zero-HUD spectacles (+29 -> 59 total)
  'diamond-dust',
  'anticrepuscular-rays',
  'volcanic-embers',
  'zodiacal-band',
  'blossom-drift',
  'sea-phosphor',
  'halo-sundogs',
  'circumzenithal-arc',
  'cliff-spray',
  'noctilucent-clouds',
  'cloud-lightning',
  'river-rapids',
  'dune-saltation',
  'oneill-mirror-glint',
  'solar-corona',
  'ocean-dolphins',
  'glacier-calving',
  'arch-earthshine',
  'endcap-veil',
  'subsun-glint',
  'green-flash',
  'lagoon-manta',
  'canyon-swifts',
  'alpine-spindrift',
  'axial-beams',
  'meadow-fireflies',
  'salt-mirage',
  'sun-pillars',
  'twilight-arch',
  // v7 Wave 700+ verified zero-HUD spectacles (+8 -> 67 total)
  'lagoon-shafts',
  'canopy-spores',
  'canyon-shimmer',
  'gegenschein',
  'eclipse-corona',
  'brash-ice',
  'reef-jellyfish',
  'lagoon-turtles',
  // v8 M3/M4/M6 freshly wired zero-HUD render spectacles (+6 -> 73 total)
  'builders-gate',
  'rim-launch-plumes',
  'orbital-relays',
  'migration-flocks',
  'rim-wall-plumes',
  'cloud-glories',
];

/**
 * Curated core game bundle for `?flags=living-explore`: ergonomic interaction, brisk traversal,
 * adaptive controls guide, contextual auto-HUD, accessibility settings, adaptive contrast scrim,
 * Tool Dock, Flag Hub, coupled living weather, adaptive Audio Director + soundscape/ambience/stings,
 * First Light, Photo Mode, Atlas & Survey, plus all verified zero-HUD spectacles live on `main`.
 */
export const LIVING_EXPLORE_FLAGS: readonly string[] = [
  'interaction-v2',
  'traversal-feel',
  'controls-guide',
  'contextual-hud',
  'a11y-settings',
  'ui-adaptive-scrim',
  'ui-tool-dock',
  'flag-hub',
  'weather-coupled',
  'audio-director',
  'audio-ambience',
  'audio-soundscape',
  'audio-stings',
  'first-light',
  'photo-mode',
  'app-atlas-store',
  'ui-atlas-and-waypoints',
  'ui-survey-callouts',
  ...LIVING_EXPLORE_DEFAULT_SPECTACLES,
];

/**
 * Confirmed merged flags that take effect directly in `@arcward/sim` / `@arcward/render` workers
 * via auto-discovered `packages/render/src/<name>/pass.ts` without requiring a dedicated
 * `apps/web/src/flags/<name>.ts` wrapper.
 */
export const LIVING_EXPLORE_WORKER_FLAGS: ReadonlySet<string> = new Set([
  'traversal-feel',
  ...LIVING_EXPLORE_DEFAULT_SPECTACLES,
]);

export interface LivingExplorePlan {
  /** Ordered, deduplicated member flags active for this session. */
  readonly activeNames: readonly string[];
  /** Member flags explicitly opted out via `no-<flag>` or `-<flag>`. */
  readonly disabledNames: readonly string[];
  /** Member flags not yet registered in `apps/web/src/flags/` (skipped cleanly). */
  readonly missingNames: readonly string[];
  /** Worker flags to append onto `opts.workerFlags` (deduplicated against existing). */
  readonly addedWorkerFlags: readonly string[];
  /**
   * Registered web `FeatureFlag` modules that `living-explore` should delegate `configure()`
   * and `apply()` to (excluding flags already explicitly listed in `requested` or skeleton
   * defaults so `startSkeleton` never double-runs them).
   */
  readonly delegatedWebFlags: readonly FeatureFlag[];
}

/**
 * Resolves the exact composed Living Explore plan for a given `?flags=` request set,
 * registered web flag catalog, and pre-existing `opts.workerFlags`.
 */
export function resolveLivingExplorePlan(
  requested: ReadonlySet<string>,
  registeredFlags: readonly FeatureFlag[],
  existingWorkerFlags: readonly string[] = [],
  defaultFlags: ReadonlySet<string> = new Set(),
): LivingExplorePlan {
  const workerSeen = new Set<string>();
  for (const w of existingWorkerFlags) workerSeen.add(w);
  for (const r of requested) workerSeen.add(r);

  const activeNames: string[] = [];
  const disabledNames: string[] = [];
  const missingNames: string[] = [];
  const addedWorkerFlags: string[] = [];
  const delegatedWebFlags: FeatureFlag[] = [];
  const seenBundle = new Set<string>();

  for (const name of LIVING_EXPLORE_FLAGS) {
    if (seenBundle.has(name)) continue;
    seenBundle.add(name);

    if (isLivingExploreOptedOut(requested, name)) {
      disabledNames.push(name);
      continue;
    }

    const webFlag = flagByName(name, registeredFlags);
    const isWorkerFlag = LIVING_EXPLORE_WORKER_FLAGS.has(name);
    if (!webFlag && !isWorkerFlag) {
      missingNames.push(name);
      continue;
    }

    activeNames.push(name);

    if (!workerSeen.has(name)) {
      workerSeen.add(name);
      addedWorkerFlags.push(name);
    }

    if (webFlag && !requested.has(name) && !defaultFlags.has(name)) {
      delegatedWebFlags.push(webFlag);
    }
  }

  return {
    activeNames,
    disabledNames,
    missingNames,
    addedWorkerFlags,
    delegatedWebFlags,
  };
}

/**
 * Runs `living-explore`'s pre-boot `configure(opts)` step: appends deduplicated worker flags
 * onto `opts.workerFlags` and delegates `configure(opts)` to every composed web flag not
 * already directly enabled by `startSkeleton`.
 */
export function applyLivingExploreConfigure(
  opts: AppOptions,
  registeredFlags: readonly FeatureFlag[] = discoverSiblingFlags(),
): () => void {
  const search = opts.location?.search ?? globalThis.location?.search ?? '';
  const requested = parseFlags(search);
  const existingWorkerFlags = Array.isArray(opts.workerFlags) ? opts.workerFlags : [];
  const defaultSet = new Set<string>(existingWorkerFlags);
  const plan = resolveLivingExplorePlan(
    requested,
    registeredFlags,
    existingWorkerFlags,
    defaultSet,
  );

  if (plan.addedWorkerFlags.length > 0) {
    opts.workerFlags = [...existingWorkerFlags, ...plan.addedWorkerFlags];
  }

  const stops: Array<() => void> = [];
  for (const child of plan.delegatedWebFlags) {
    try {
      const off = child.configure?.(opts);
      if (typeof off === 'function') stops.push(off);
    } catch (err) {
      obs.error(err, { kind: 'living-explore.configure', flag: child.name });
    }
  }

  try {
    obs.event('living-explore.configured', {
      active: plan.activeNames.length,
      disabled: plan.disabledNames.length,
      missing: plan.missingNames.length,
    });
  } catch {
    // Isolate telemetry failures from boot.
  }

  let tornDown = false;
  return () => {
    if (tornDown) return;
    tornDown = true;
    for (const stop of stops.splice(0).reverse()) {
      try {
        stop();
      } catch (err) {
        obs.error(err, { kind: 'living-explore.configure-stop' });
      }
    }
  };
}
