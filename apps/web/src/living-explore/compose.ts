// Curated `?flags=living-explore` umbrella preset composition (Concept Sweep Lens 1 #1, #2822).
// Pure, deterministic flag planner: composes the verified exploration core stack, strictly honors
// `no-<flag>` / `-<flag>` opt-outs, deduplicates against explicit & default flags, and safely skips
// any flag not yet registered on `main`.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { AppOptions } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling the curated Living Explore bundle (`?flags=living-explore`). */
export const LIVING_EXPLORE_FLAG = 'living-explore';

/** True when `requested` explicitly opts out of `flag` via `no-<flag>` or `-<flag>`. */
function isOptedOut(requested: ReadonlySet<string>, flag: string): boolean {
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
 * Curated 15-flag "Living Explore" core game bundle:
 * landmarks + atlas + survey callouts + adaptive contrast + photo mode + accessibility +
 * flag hub + living soundscape + ergonomic interaction/traversal + First Light + Tool Dock.
 */
export const LIVING_EXPLORE_FLAGS: readonly string[] = [
  'worldgen-notable-features',
  'app-atlas-store',
  'ui-atlas-and-waypoints',
  'ui-survey-callouts',
  'ui-adaptive-scrim',
  'photo-mode',
  'a11y-settings',
  'flag-hub',
  'audio-ambience',
  'audio-soundscape',
  'audio-stings',
  'interaction-v2',
  'traversal-feel',
  'first-light',
  'ui-tool-dock',
];

/**
 * Bundle flags that take effect directly in `@arcward/sim` / `@arcward/render` workers even when
 * no dedicated `apps/web/src/flags/<name>.ts` wrapper exists yet.
 */
export const LIVING_EXPLORE_WORKER_FLAGS: ReadonlySet<string> = new Set(['traversal-feel']);

export interface ExploreModePreset {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly flags: readonly string[];
}

/** Curated one-click presets exposed in the Living Explore Mode Drawer. */
export const EXPLORE_MODE_PRESETS: readonly ExploreModePreset[] = [
  {
    id: 'living-explore',
    label: 'Living Explore',
    summary: 'Landmarks, Atlas, Survey, Audio, Photo Mode, A11y & brisk traversal.',
    flags: [LIVING_EXPLORE_FLAG],
  },
  {
    id: 'flight-and-craft',
    label: 'Flight & Craft',
    summary: 'Living Explore + 3D Flycycle & Ship, Thermals, Chord Drive & Boost Gates.',
    flags: [
      LIVING_EXPLORE_FLAG,
      'models',
      'craft',
      'ring-thermals',
      'chord-drive',
      'craft-boost-gates',
    ],
  },
  {
    id: 'shared-traces',
    label: 'Shared Traces',
    summary: 'Living Explore + Signal Cairns, Echo-Stones, World Markings & Lore Decoder.',
    flags: [LIVING_EXPLORE_FLAG, 'signal-cairns', 'echo-stones', 'world-markings', 'lore-decoder'],
  },
  {
    id: 'bare-minimal',
    label: 'Bare Minimal',
    summary: 'Default M1.5 visual stack only — zero extra HUD panels or audio.',
    flags: [],
  },
];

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
  const byName = new Map<string, FeatureFlag>();
  for (const f of registeredFlags) {
    if (f && typeof f.name === 'string' && f.name !== LIVING_EXPLORE_FLAG) {
      byName.set(f.name, f);
    }
  }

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

    if (isOptedOut(requested, name)) {
      disabledNames.push(name);
      continue;
    }

    const webFlag = byName.get(name);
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
