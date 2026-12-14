// Curated `?flags=ringworld-flight` showcase composite preset (Paul Requests #1 & #17, Fixes #3050).
// Strictly opt-in and zero-cost on bare `/`: composes live Great Ring & Pulse-Boost Ship
// zero-HUD aerial render passes, flight physics/craft tiers, spatial flight audio, and only
// clean, non-overlapping collapsed flight HUD pills (`flight-autopilot`, `soaring-hud`), while
// keeping competing optional flight overlays 1 click away via the collapsed `Flight Tools` dock.
import { parseFlags } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { AppOptions } from '../app.ts';
import { configureDeclarativeBoot } from '../skeleton/flag-helpers.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling the curated Great Ring & Pulse-Boost flight showcase. */
export const RINGWORLD_FLIGHT_FLAG = 'ringworld-flight';

/** Window CustomEvent dispatched when the `ringworld-flight` bundle finishes applying. */
export const RINGWORLD_FLIGHT_EVENT = 'arcward:ringworld-flight';

/**
 * Confirmed render-worker (`packages/render/src/<name>/pass.ts`) and sim-worker flags on
 * `origin/main` activated via `opts.workerFlags` even before a dedicated `src/flags/<name>.ts`
 * wrapper merges; whenever a web flag file also exists in `allFlags()`, both `configure()` and
 * `apply()` delegate cleanly without duplicate work.
 */
export const RINGWORLD_FLIGHT_WORKER_FLAGS: ReadonlySet<string> = new Set([
  'traversal-feel',
  'sky-riders',
  'craft-sonic-cone',
  'warp-streaks',
  'rim-spires',
  'space-tethers',
  'shadow-squares',
  'starship-docks',
  'wingtip-trails',
  'wind-ribbons',
  'rim-meteors',
  'sky-flocks',
  'sky-delighters',
]);

/**
 * Curated ordered showcase bundle enabled by `?flags=ringworld-flight` (24 zero-overlap flags).
 * Combines 22 zero-HUD / dormant-slot flight physics, 3D craft models, Great Ring &
 * Pulse-Boost aerial spectacles, and spatial audio with only 2 clean, collapsed, non-overlapping
 * flight HUD pills (`flight-autopilot` on the left rail and `soaring-hud` bottom-center).
 */
export const RINGWORLD_FLIGHT_FLAGS: readonly string[] = [
  // Craft, flight mechanics & dormant/built-in HUD slots (zero competing floating overlays)
  'models',
  'craft',
  'traversal-feel',
  'ring-thermals',
  'chord-arc',
  'chord-drive',
  'boost-overdrive',
  'sky-arch-beacons',
  // Clean collapsed non-overlapping flight HUD pills
  'flight-autopilot',
  'soaring-hud',
  // Zero-HUD Great Ring & Pulse-Boost aerial render passes & spatial soundscape
  'sky-riders',
  'craft-sonic-cone',
  'warp-streaks',
  'rim-spires',
  'space-tethers',
  'shadow-squares',
  'starship-docks',
  'wingtip-trails',
  'wind-ribbons',
  'rim-meteors',
  'sky-flocks',
  'sky-delighters',
  'audio-soundscape',
  'audio-stings',
];

/**
 * Optional HUD-bearing flight overlays intentionally excluded from default `?flags=ringworld-flight`
 * boot to prevent 6-way HUD pile-ups (#3050). Every tool stays 1 click away via the collapsed
 * `Flight Tools` dock or explicit `?flags=ringworld-flight,<flag>`.
 */
export const RINGWORLD_FLIGHT_OPTIONAL_OVERLAY_FLAG_NAMES: readonly string[] = [
  'flight-deck',
  'rim-scanner',
  'boost-router',
  'sky-patrol',
  'flight-trials',
  'craft-boost-gates',
  'craft-slipstream',
  'craft-ghost',
  'sky-trails',
  'landing-beacons',
  'thermal-plumes',
  'rim-aurora',
  'starwell-beams',
];

const SELF_AND_UMBRELLA_EXCLUSIONS: ReadonlySet<string> = new Set([
  RINGWORLD_FLIGHT_FLAG,
  'living-explore',
]);

/** True when `requested` explicitly disables `flag` via `no-<flag>` or `-<flag>`. */
export function isFlightFlagOptedOut(requested: ReadonlySet<string>, flag: string): boolean {
  return requested.has(`no-${flag}`) || requested.has(`-${flag}`);
}

/**
 * Eagerly discovers sibling `src/flags/*.ts` modules while excluding `ringworld-flight.ts` and
 * `living-explore.ts` so `configure()` stays 100% acyclic with `skeleton/flags.ts` and sibling
 * composite presets.
 */
const siblingFlagModules = import.meta.glob<FeatureFlag>(
  [
    '../flags/*.ts',
    '!../flags/*.test.ts',
    '!../flags/*.browser.test.ts',
    '!../flags/ringworld-flight.ts',
    '!../flags/living-explore.ts',
  ],
  { eager: true, import: 'default' },
);

/** Returns all discovered sibling web `FeatureFlag` modules (excluding composite bundles). */
export function discoverFlightSiblingFlags(): FeatureFlag[] {
  const out: FeatureFlag[] = [];
  for (const mod of Object.values(siblingFlagModules)) {
    if (
      mod &&
      typeof mod === 'object' &&
      typeof mod.name === 'string' &&
      !SELF_AND_UMBRELLA_EXCLUSIONS.has(mod.name)
    ) {
      out.push(mod);
    }
  }
  return out;
}

/**
 * Looks up a child web `FeatureFlag` by canonical name while refusing composite self-recursion.
 */
export function flightFlagByName(
  name: string,
  registeredFlags: readonly FeatureFlag[],
): FeatureFlag | undefined {
  if (!name || SELF_AND_UMBRELLA_EXCLUSIONS.has(name) || !Array.isArray(registeredFlags)) {
    return undefined;
  }
  for (const f of registeredFlags) {
    if (f && typeof f === 'object' && typeof f.name === 'string' && f.name === name) {
      return f;
    }
  }
  return undefined;
}

export interface RingworldFlightPlan {
  /** Ordered, deduplicated member flags active for this showcase session. */
  readonly activeNames: readonly string[];
  /** Member flags explicitly opted out via `no-<flag>` or `-<flag>`. */
  readonly disabledNames: readonly string[];
  /** Unmerged member flags not yet present in `registeredFlags` or `RINGWORLD_FLIGHT_WORKER_FLAGS`. */
  readonly missingNames: readonly string[];
  /** Worker flags appended onto `opts.workerFlags` (deduplicated against existing + URL flags). */
  readonly addedWorkerFlags: readonly string[];
  /**
   * Registered web `FeatureFlag` modules delegated by `ringworld-flight` (excluding flags already
   * requested directly in the URL or enabled as skeleton defaults so nothing double-runs).
   */
  readonly delegatedWebFlags: readonly FeatureFlag[];
}

/**
 * Resolves the exact deterministic composition plan for `?flags=ringworld-flight` against the
 * active query flags, discovered `FeatureFlag` modules, and pre-existing worker flags.
 */
export function resolveRingworldFlightPlan(
  requested: ReadonlySet<string>,
  registeredFlags: readonly FeatureFlag[],
  existingWorkerFlags: readonly string[] = [],
  defaultFlags: ReadonlySet<string> = new Set(),
): RingworldFlightPlan {
  const workerSeen = new Set<string>();
  for (const w of existingWorkerFlags) workerSeen.add(w);
  for (const r of requested) workerSeen.add(r);

  const activeNames: string[] = [];
  const disabledNames: string[] = [];
  const missingNames: string[] = [];
  const addedWorkerFlags: string[] = [];
  const delegatedWebFlags: FeatureFlag[] = [];
  const seenMember = new Set<string>();

  for (const name of RINGWORLD_FLIGHT_FLAGS) {
    if (seenMember.has(name) || SELF_AND_UMBRELLA_EXCLUSIONS.has(name)) continue;
    seenMember.add(name);

    if (isFlightFlagOptedOut(requested, name)) {
      disabledNames.push(name);
      continue;
    }

    const webFlag = flightFlagByName(name, registeredFlags);
    const isWorkerFlag = RINGWORLD_FLIGHT_WORKER_FLAGS.has(name);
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
 * Runs pre-boot `configure(opts)` for `?flags=ringworld-flight`: appends deduplicated worker flags
 * onto `opts.workerFlags` and delegates `configure(opts)` to composed web flags (such as render
 * `MessageChannel` bridges) not already requested explicitly.
 */
export function applyRingworldFlightConfigure(
  opts: AppOptions,
  registeredFlags: readonly FeatureFlag[] = discoverFlightSiblingFlags(),
): () => void {
  const search = opts.location?.search ?? globalThis.location?.search ?? '';
  const requested = parseFlags(search);
  const existingWorkerFlags = Array.isArray(opts.workerFlags) ? opts.workerFlags : [];
  const defaultSet = new Set<string>(existingWorkerFlags);
  const plan = resolveRingworldFlightPlan(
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
      const off = child.configure ? child.configure(opts) : configureDeclarativeBoot(child, opts);
      if (typeof off === 'function') stops.push(off);
    } catch (err) {
      obs.error(err, { kind: 'ringworld-flight.configure', flag: child.name });
    }
  }

  try {
    obs.event('ringworld-flight.configured', {
      active: plan.activeNames.length,
      disabled: plan.disabledNames.length,
      missing: plan.missingNames.length,
    });
  } catch {
    // Isolate telemetry failures from page boot.
  }

  let tornDown = false;
  return () => {
    if (tornDown) return;
    tornDown = true;
    for (const stop of stops.splice(0).reverse()) {
      try {
        stop();
      } catch (err) {
        obs.error(err, { kind: 'ringworld-flight.configure-stop' });
      }
    }
  };
}
