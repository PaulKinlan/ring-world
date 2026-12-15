// The game page's Vite config. `pnpm dev` serves it over plain HTTP with `collectorProxy`
// applying production-parity COOP/COEP/CORP/Reporting-Endpoints/CSP-Report-Only headers and
// proxying collector routes (`/_/*`, `/admin/*`, `/mcp`, `/api/*`, `/r/*/fires`, `/r/*/repairs`,
// `/day/*/atlas`) to the local collector Worker (`apps/collector`, `#5695`).
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  type BuildOptions,
  defineConfig,
  type InlineConfig,
  type Plugin,
  build as viteBuild,
} from 'vite';
import { benchmarksDataPlugin } from './dev/benchmarks.ts';
import { changelogPlugin } from './dev/changelog.ts';
import { collectorProxy } from './dev/collector-proxy.ts';
import { defaultBootBarrelPlugin } from './dev/default-boot-barrel.ts';
import { flagManifest } from './dev/flag-manifest.ts';
import { models } from './dev/models.ts';
import { sculptModelsMiddleware } from './dev/sculpt-models-middleware.ts';
import { sculptNanoBananaMiddleware } from './dev/sculpt-nano-banana-middleware.ts';
import { surfaces } from './dev/surfaces.ts';
import { workbenches } from './dev/workbenches.ts';

const repo = resolve(import.meta.dirname, '../..');
/** Shared with `pnpm --filter @arcward/collector dev:fixture` and `pnpm logs`. */
export const COLLECTOR_STATE = resolve(repo, 'apps/collector/.wrangler/state');
export const COLLECTOR_CONFIG = resolve(repo, 'apps/collector/wrangler.jsonc');

/**
 * Shared dev collector proxy options. Under Vitest (`VITEST` set), uses ephemeral Worker state
 * and disables the fixed `9229` inspector port so concurrent worktrees and parallel test runners
 * never contend on `SQLITE_BUSY` or `EADDRINUSE 127.0.0.1:9229` (#5200, #5695).
 */
export function collectorProxyOptions(isVitest = Boolean(process.env.VITEST)): {
  readonly persistState: false | { readonly path: string };
  readonly inspectorPort?: false;
} {
  if (isVitest) {
    return { persistState: false, inspectorPort: false };
  }
  return { persistState: { path: COLLECTOR_STATE } };
}

/**
 * The build id every telemetry record carries (08): the commit Workers Builds is building,
 * else the local checkout's commit, else `dev`. A local build with uncommitted changes
 * gets `-dirty`.
 */
function buildId(command: string): string {
  if (command === 'serve') return 'dev';
  const ci = process.env.WORKERS_CI_COMMIT_SHA ?? process.env.GITHUB_SHA;
  if (ci) return ci.slice(0, 12);
  try {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    const sha = git('rev-parse', '--short=12', 'HEAD');
    return git('status', '--porcelain').length > 0 ? `${sha}-dirty` : sha;
  } catch {
    return 'unknown';
  }
}

const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;

function buildCommitSha(): string {
  const ci =
    process.env.WORKERS_CI_COMMIT_SHA ?? process.env.CF_PAGES_COMMIT_SHA ?? process.env.GITHUB_SHA;
  if (ci && COMMIT_SHA_RE.test(ci.trim())) return ci.trim().toLowerCase();
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8',
    }).trim();
    return COMMIT_SHA_RE.test(sha) ? sha.toLowerCase() : '';
  } catch {
    return '';
  }
}

type RolldownOutputConfig = Exclude<
  NonNullable<NonNullable<BuildOptions['rolldownOptions']>['output']>,
  readonly unknown[]
>;
export type RolldownCodeSplittingConfig = Exclude<
  NonNullable<RolldownOutputConfig['codeSplitting']>,
  boolean
>;

/** Minimum target byte size for grouped shared chunks (`#5442`). */
export const MIN_SHARED_CHUNK_BYTES = 4096;

/** Core bare `/` main-thread feature directories active on both desktop and low-start (`#5607`, `#6443`). */
export const DEFAULT_MAIN_BOOT_DIRS = [
  'atlas-store',
  'audio-director',
  'contextual-hud',
  'crash-replay',
  'first-lap',
  'first-light',
  'flag-hub',
  'four-tier-quality',
  'tool-dock',
  'vista-hunts',
] as const;

/** Desktop-only `dropOnLowStart` feature directories never mounted on mobile / `?q=low` (`#6443`). */
export const DEFAULT_WORLD_BOOT_DIRS = [
  'a11y-settings',
  'caves-lighting',
  'echo-stones',
  'ecology',
  'fauna',
  'models',
  'season-look',
  'underground-caves',
  'weather',
  'weather-coupled',
  'world-screens',
] as const;

const DEFAULT_MAIN_BOOT_RE = new RegExp(
  `(?:apps[\\\\/]web[\\\\/]src[\\\\/](?:(?:${DEFAULT_MAIN_BOOT_DIRS.join('|')})[\\\\/](?!.*\\.worker\\.ts$|engines[\\\\/](?!loaders\\.ts$)).+\\.ts$|echo-stones[\\\\/](?:ancient-seed|ring-guards)\\.ts$|skeleton[\\\\/](?:bare-launchers|spa-ring-nav)\\.ts$|(?:controls-guide|photo-mode|live-presence)[\\\\/]stub\\.ts$|audio[\\\\/](?:a11y-bridge|ambience-boot|moments|soundscape-boot|stings-boot|world-probe)\\.ts$|mobile[\\\\/]quality[\\\\/](?:apply-tier|governor)\\.ts$|options-drawer[\\\\/]bindings-editor\\.ts$|perf-offer[\\\\/](?:card|detector|offer)\\.ts$|perf-profiler[\\\\/](?:model|toggle)\\.ts$|glass-hud[\\\\/]options-toggle\\.ts$|save-registry[\\\\/](?:persistence|persistence-ui)\\.ts$|pressure[\\\\/](?:record|watch)\\.ts$|compat-request[\\\\/](?:probe|watch)\\.ts$|postcard[\\\\/](?:png-meta|compose|worker-capture)\\.ts$|gpu-help[\\\\/]text\\.ts$|instant-class-switch[\\\\/]transform\\.ts$|flight-deck[\\\\/]telemetry\\.ts$|ring-real-time[\\\\/]arrival\\.ts$|shared[\\\\/](?:generator-lineage|raf-loop)\\.ts$|integration[\\\\/]arrival-sightline\\.ts$)|packages[\\\\/]ui[\\\\/]src[\\\\/]panels[\\\\/]flag-hub[\\\\/]panel\\.ts$)`,
);

const DEFAULT_WORLD_BOOT_RE = new RegExp(
  `(?:apps[\\\\/]web[\\\\/]src[\\\\/](?:${DEFAULT_WORLD_BOOT_DIRS.join('|')})[\\\\/](?!.*\\.worker\\.ts$|(?:ancient-seed|ring-guards)\\.ts$|engines[\\\\/](?!loaders\\.ts$)).+\\.ts$|packages[\\\\/]ui[\\\\/]src[\\\\/]panels[\\\\/](?:a11y-settings|caves-hud|echo-stones|fauna-guide)[\\\\/]panel\\.ts$)`,
);

/**
 * Modules already statically reachable from `index.html` (`main.ts` -> `app.ts` -> `wire.ts` ->
 * `flag-manifest.ts`). Consolidating them into one `boot-shell` chunk eliminates ~30 tiny
 * preloaded fragments without pulling any lazy flag or opt-in module onto the initial preload
 * graph (`#5607`, preserving `#5560` lazy flag splitting).
 */
const MAIN_BOOT_SHELL_RE =
  /(?:apps[\\/]web[\\/]src[\\/](?:skeleton[\\/](?:bare-launcher-flags|chunk-reload|default-flags|explicit-flag|flag-helpers|flag-manifest|frame-yield|lazy-detmath-seed|low-start|query-extras|scenery-defaults|trusted-types|wire|worldgen-pool-spawn)\.ts$|flags[\\/](?:(?:input-touch-and-drag-look|keyboard-look|lighter-graphics-offer|mobile-quality-tier|ui-onboarding-and-privacy|walking-skeleton)\.ts$|ui-onboarding-and-privacy[\\/](?:mount|navigation)\.ts$)|workers[\\/](?:render|sim|worldgen)\.ts\?|(?:app|base-path|world|quality|lazy-input|url-sync)\.ts$|gpu-help[\\/]classify\.ts$|mobile[\\/](?:coarse-pointer|quality[\\/](?:configure|unsupported))\.ts$|perf-offer[\\/](?:configure|memory)\.ts$)|packages[\\/](?:content[\\/](?:src[\\/](?:folder|rings)\.ts$|(?:ring-classes|star-classes)[\\/].+\.json$)|core[\\/]src[\\/].+\.ts$|obs[\\/]src[\\/](?:batch|breadcrumbs|browser-sources|consent|hist|hub|recorder|resource-errors|scrub|sinks[\\/](?:console|network|user-timing))\.ts$|address[\\/]src[\\/](?:address|daily[\\/](?:daily|pool)|names|sector|syllables)\.ts$|ringspec[\\/]src[\\/](?:constants|cylinder|draw|generate|key|presets)\.ts$|rng[\\/]src[\\/](?:fingerprint|fnv|pcg32|seed)\.ts$|transport[\\/]src[\\/](?:channel|port|snapshot)\.ts$|input[\\/]src[\\/](?:bindings|gamepad)\.ts$|detmath[\\/]src[\\/](?:atan|basic|bits|exp|hypot|log|wasm[\\/](?:bytes-elem|common|elem))\.ts$|light[\\/]src[\\/](?:clock|constants|guard)\.ts$))/;

const MAIN_BOOT_SHELL_GROUP = {
  name: 'boot-shell',
  test: MAIN_BOOT_SHELL_RE,
  minShareCount: 1,
  minSize: 0,
  priority: 40,
  includeDependenciesRecursively: false,
} as const;

const MAIN_BOOT_FEATURES_GROUP = {
  name: 'boot-features',
  test: DEFAULT_MAIN_BOOT_RE,
  minShareCount: 1,
  minSize: 0,
  priority: 30,
  includeDependenciesRecursively: false,
} as const;

const MAIN_WORLD_BOOT_FEATURES_GROUP = {
  name: 'world-features',
  test: DEFAULT_WORLD_BOOT_RE,
  minShareCount: 1,
  minSize: 0,
  priority: 29,
  includeDependenciesRecursively: false,
} as const;

/**
 * Isolated `detmath-seed` + remaining `@arcward/detmath/wasm` seeding helpers (`#6371`).
 * Keeping this out of `boot-features` and `boot-shared` lets `lazy-detmath-seed` preload
 * pre-compiled detmath modules during cold boot without dragging the 684 KiB gz
 * `boot-features` waterfall ahead of first frame or `start-view`, while `priority: 28`
 * preserves `boot-shell`'s `priority: 40` subset so bare `/` preloads grow by 0 B.
 */
const MAIN_DETMATH_SEED_GROUP = {
  name: 'detmath-seed',
  test: /(?:apps[\\/]web[\\/]src[\\/]integration[\\/]detmath-seed\.ts$|packages[\\/]detmath[\\/]src[\\/])/,
  minShareCount: 1,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 28,
  includeDependenciesRecursively: false,
} as const;

/**
 * Small cross-feature helpers statically imported by bare `/` default-on features (`#5751`).
 * Keeping them in `boot-shared` prevents `boot-features` from pulling `lazy-shared` (and with
 * it dormant opt-in flight-bundle chunks and all 128 opt-in flag modules).
 */
const MAIN_BOOT_SHARED_GROUP = {
  name: 'boot-shared',
  test: /(?:apps[\\/]web[\\/]src[\\/](?:audio[\\/](?:gesture-unlock|slab)\.ts$|(?:build-info|keyboard-guards)\.ts$|craft[\\/]bridge\.ts$|hdr-sky[\\/]settings\.ts$|instant-class-switch[\\/]bridge\.ts$|pressure-governor[\\/]configure\.ts$|ring-of-the-day[\\/]route\.ts$|worldgen-notable-features[\\/]layout\.ts$|shared-ring-context\.ts$|shared[\\/]coalesced-gpu\.ts$|perf-profiler[\\/](?:device|diagnosis)\.ts$|photo-mode[\\/](?:postcard|state)\.ts$|shared-world[\\/](?:pathname|ring-spec-header)\.ts$|skeleton[\\/](?:digging-hotkey|stale-chunk)\.ts$|transit[\\/](?:flavor|relay-bridge|station-name)\.ts$|waypoints[\\/]model\.ts$)|packages[\\/](?:rng|noise|address|input)[\\/]src[\\/])/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 26,
  includeDependenciesRecursively: false,
} as const;

/**
 * Active bare `/` UI primitives and panel types (`#5751`), isolated from dormant opt-in panel
 * types/styles (`ring-picker/tour`, `survey-*`, `building`, `artifacts`, etc.) in `ui-shared`.
 */
const MAIN_BOOT_UI_GROUP = {
  name: 'boot-ui',
  test: /packages[\\/]ui[\\/]src[\\/](?:(?:dialog-motion|dom|format|key-labels|mobile-layout|radiogroup)\.ts$|i18n[\\/](?:en|index|runtime|types)\.ts$|world-screens[\\/]|panels[\\/](?:a11y-settings|audio-captions|cairns|caves-hud|echo-stones|fauna-guide|field-journal|flag-hub|options|thermals|tool-dock|transit-ride|waypoints|weather-hud)[\\/](?!panel\.ts$))/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 24,
  includeDependenciesRecursively: false,
} as const;

/**
 * Active bare `/` audio helpers and biome parameter tables (`#5751`), isolated from dormant
 * audio engines (`craft`, `hydro-skimmer`, etc.) in `audio-shared`.
 */
const MAIN_BOOT_AUDIO_GROUP = {
  name: 'boot-audio',
  test: /packages[\\/]audio[\\/]src[\\/](?:(?:lifecycle|wind-params)\.ts$|worklet[\\/]protocol\.ts$|(?:ambience|bus|echo-stones|fauna|habitat-acoustics|music|stings|weather)[\\/](?!.*(?:worklet|panel|start)\.ts$)|soundscape[\\/](?:cues|dsp|params|protocol|shared)\.ts$|[^\\/]+[\\/]types\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 24,
  includeDependenciesRecursively: false,
} as const;

/**
 * Active bare `/` `@arcward/sim` modules (`#5751`), strictly excluding dormant simulation kernels
 * (`craft`, `craft/chord/wasm`, `thermals/wasm`, `artifacts/wasm`, `building/wasm`, `survival`,
 * `inventory`, `player/capsule`, `player/wasm`, `water/wasm`, `weather-terminator/wasm`,
 * `transit/wasm`, `atlas/wasm`, `echo-stones/state`, etc.) so `boot-features` never imports
 * `sim-shared`.
 */
const MAIN_BOOT_SIM_GROUP = {
  name: 'boot-sim',
  test: /packages[\\/]sim[\\/]src[\\/](?:cairns[\\/]phrases\.ts$|clock[\\/]|core[\\/](?:look|pos|tick-hz|types|world|wasm[\\/](?:bytes|runtime))\.ts$|craft[\\/]tuning\.ts$|cylinder-physics[\\/]|echo-stones[\\/](?!state\.ts$)|ecology[\\/]|fauna[\\/]|lap[\\/]|player[\\/](?:geom|ring-ground)\.ts$|replay[\\/](?:codec|types|wasm|wasm[\\/]bytes)\.ts$|soaring[\\/]|survey[\\/](?:artificial-state|option-b)\.ts$|transit[\\/](?:physics|types)\.ts$|vista-hunts[\\/]|water[\\/]state\.ts$|weather-terminator[\\/](?:store|types)\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 18,
  includeDependenciesRecursively: false,
} as const;

/**
 * Desktop-only `dropOnLowStart` `@arcward/worldgen` modules (`caves`, `ecology`, `fauna`,
 * `life/tree-of-life`, `lore`, `volume` heavy column/ray modules, `weather`) isolated from
 * `boot-features` and `boot-worldgen` so mobile / `?q=low` never downloads or parses them (`#6443`).
 */
const MAIN_WORLD_BOOT_WORLDGEN_GROUP = {
  name: 'world-worldgen',
  test: /packages[\\/]worldgen[\\/]src[\\/](?:(?:caves|ecology|fauna|life[\\/]tree-of-life|lore|weather)[\\/]|volume[\\/](?:(?:column-cache|field|ground|index|ray-intervals|raycast|store)\.ts$))/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 14,
  includeDependenciesRecursively: false,
} as const;

/**
 * Core bare `/` `@arcward/worldgen` modules (`#5751`, `#6443`), strictly excluding dormant
 * generator WASM packages (`generators/*-wasm`), `overview`, `life/shapes`, `life/placement`,
 * `groves`, `hull`, `journeys`, `telescope`, `faults`, and `worker` so `boot-features` never
 * imports `worldgen-shared`.
 */
const MAIN_BOOT_WORLDGEN_GROUP = {
  name: 'boot-worldgen',
  test: /packages[\\/]worldgen[\\/]src[\\/](?:(?:context|features|landmarks|models|terrain|transit|vista-hunts)[\\/]|volume[\\/](?:(?:foundation|profiles|types)\.ts$|wasm[\\/])|generators[\\/](?:dispatch|lazy|lineage|oneill-banded-math|store)\.ts$|generators[\\/](?:overview-wasm|wasm)[\\/]|overview[\\/](?:overview\.ts$|wasm[\\/])|water[\\/]water-at\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 12,
  includeDependenciesRecursively: false,
} as const;

const MAIN_UI_SHARED_GROUP = {
  name: 'ui-shared',
  test: /packages[\\/]ui[\\/]src[\\/](?!i18n[\\/]locales[\\/]|panels[\\/][^\\/]+[\\/]panel\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 22,
  includeDependenciesRecursively: false,
} as const;

const MAIN_AUDIO_SHARED_GROUP = {
  name: 'audio-shared',
  test: /packages[\\/]audio[\\/]src[\\/](?!(?:.*[\\/])?(?:worklet(?:[\\/]wind)?|panel|start)\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 22,
  includeDependenciesRecursively: false,
} as const;

const MAIN_LIGHT_LAZY_SHARED_GROUP = {
  name: 'light-shared',
  test: /packages[\\/]light[\\/]src[\\/](?!(?:clock|constants|guard)\.ts$)/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 22,
  includeDependenciesRecursively: false,
} as const;

const MAIN_LAZY_SHARED_GROUP = {
  name: 'lazy-shared',
  test: /(?:apps[\\/]web[\\/]src[\\/](?!(?:onboarding|workers|bench|benchmarks|flags|skeleton)[\\/]|audio-director[\\/]engines[\\/](?!loaders\.ts$)|integration[\\/](?:start-view|start-view-client|detmath-seed)\.ts$|world-lab[\\/]boot\.ts$|ring-minimap[\\/]boot\.ts$|.*\.worker\.ts$)|packages[\\/](?:detmath|rng|noise|ringspec|address|input|transport)[\\/]src[\\/])/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 10,
  includeDependenciesRecursively: false,
} as const;

const LAYERS_CHUNK_GROUP = {
  name: 'layers',
  test: /packages[\\/]worldgen[\\/]src[\\/](?:terrain[\\/](?:layers|wasm[\\/])|water[\\/](?:carve|fine|network|wasm)|climate[\\/]|generators[\\/]dispatch\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  priority: 20,
  includeDependenciesRecursively: false,
} as const;

/**
 * Stage-2 / opt-in `@arcward/render` subsystems (`#6420`): prevents Stage-2 and opt-in
 * shared modules (`models`, `sky-delighters`, `micro-ecology`, `shader-debug`, non-Stage-1
 * `shadows/*`, Stage-2 pass dirs, etc.) from pooling into `render-shared` while keeping
 * `render-boot` and `default-passes` completely free of `render-stage2-shared` imports.
 */
const RENDER_STAGE2_SHARED_GROUP = {
  name: 'render-stage2-shared',
  test: /packages[\\/]render[\\/]src[\\/](?:(?:arch-optics|building|caves-lighting|clouds|contact-shadows|digging|echo-stones|ecology|fauna|groundcover|habitat-lights|hero-landmarks|micro-ecology|micro-life|models|prepass|scene-copy|shader-debug|sky-delighters|surfaces|trees|underground-caves|waterfalls|weather|world-markings|world-screens)[\\/]|shadows[\\/](?!(?:resources|layout|shadow-at)\.ts$|shadow-sample\.wgsl)|ambient[\\/](?!resources\.ts$|ambient-at\.wgsl)|terrain[\\/]synthetic[\\/])(?!(?:.*[\\/])?(?:pass|boot)\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 17,
  includeDependenciesRecursively: false,
} as const;

const RENDER_SHARED_GROUP = {
  name: 'render-shared',
  test: /packages[\\/]render[\\/]src[\\/](?!(?:.*[\\/])?(?:pass|boot)\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 15,
  includeDependenciesRecursively: false,
} as const;

/**
 * Dormant / opt-in `@arcward/sim` subsystems (`#6309`): keeps lazy system chunks,
 * `sidekick-worker`, `hull-walk`, `webmcp`, and flag-gated tools from pooling shared helpers
 * (`transit`, `survival`, `inventory`, `pump-basin`, `thermals`, `weather-terminator`,
 * `agent-api`, `sidekick-terraform`, etc.) into `sim-shared` (`sim-boot` cold-boot closure).
 * Priority 17 sits strictly below `boot-sim` (18) and above `sim-shared` (15).
 */
const SIM_OPTIN_SHARED_GROUP = {
  name: 'sim-optin-shared',
  test: /packages[\\/]sim[\\/]src[\\/](?:(?:agent-api|artifacts|atlas|autopilot|cairns|coriolis-hops|cylinder-physics|digging|ecology|field-notes|gear|hull-walk|hydro-skimmer|inventory|journal|journeys|lap|maneuvers|presence|pump-basin|rim-ascender|ring-repairs|seeds|sidekick|sidekick-refs|sidekick-terraform|signal-fires|soaring|survival|survival-camps|survival-death|survival-ladder|system-space|thermals|topopolis-sim|transit|vista-hunts|weather-terminator)[\\/]|craft[\\/]chord[\\/])(?!(?:.*[\\/])?(?:boot|ring-key|survey-hook|runtime-core|system-core|worker-port-lazy|excavation)\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 17,
  includeDependenciesRecursively: false,
} as const;

const WORLDGEN_OPTIN_SHARED_GROUP = {
  name: 'worldgen-optin-shared',
  test: /packages[\\/]worldgen[\\/]src[\\/](?:ecology|features|life[\\/](?:placement|shapes|tree-of-life|wasm)|volume|transit|faults|groves|hull|journeys|telescope|weather)[\\/]/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 8,
  includeDependenciesRecursively: false,
} as const;

const SIM_SHARED_GROUP = {
  name: 'sim-shared',
  test: /packages[\\/]sim[\\/]src[\\/](?!(?:.*[\\/])?boot\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 15,
  includeDependenciesRecursively: false,
} as const;

const WORLDGEN_SHARED_GROUP = {
  name: 'worldgen-shared',
  test: /packages[\\/]worldgen[\\/]src[\\/](?!generators[\\/][^\\/]+-v\d+\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 5,
  includeDependenciesRecursively: false,
} as const;

const WORKER_CORE_SHARED_GROUP = {
  name: 'core-shared',
  test: /packages[\\/](?:core|detmath|rng|noise|ringspec|address|content|obs|transport)[\\/]src[\\/]/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 25,
  includeDependenciesRecursively: false,
} as const;

const WORKER_AUDIO_LIGHT_SHARED_GROUP = {
  name: 'audio-light-shared',
  test: /packages[\\/](?:audio|light)[\\/]src[\\/](?!(?:.*[\\/])?(?:worklet(?:[\\/]wind)?|panel|start|player)\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 15,
  includeDependenciesRecursively: false,
} as const;

/**
 * Rolldown `codeSplitting` configuration consolidating shared `layers`, default-on main boot
 * chunks (`boot-shell`, `boot-features`, `boot-shared`, `boot-sim`, `boot-worldgen`, `boot-ui`,
 * `boot-audio`), and dormant shared fragments while keeping opt-in feature/route/pass/generator/
 * worklet boundaries intact and isolated from bare `/` (`#5442`, `#5607`, `#5751`). Worker builds
 * also consolidate core/audio/light helpers without bloating the main page's cold-boot preload graph.
 */
export function createRolldownChunkConfig(
  target: 'main' | 'worker' = 'main',
): RolldownCodeSplittingConfig {
  const groups =
    target === 'worker'
      ? [
          WORKER_CORE_SHARED_GROUP,
          LAYERS_CHUNK_GROUP,
          RENDER_STAGE2_SHARED_GROUP,
          RENDER_SHARED_GROUP,
          SIM_OPTIN_SHARED_GROUP,
          SIM_SHARED_GROUP,
          WORLDGEN_OPTIN_SHARED_GROUP,
          WORLDGEN_SHARED_GROUP,
          WORKER_AUDIO_LIGHT_SHARED_GROUP,
        ]
      : [
          MAIN_BOOT_SHELL_GROUP,
          MAIN_BOOT_FEATURES_GROUP,
          MAIN_WORLD_BOOT_FEATURES_GROUP,
          MAIN_DETMATH_SEED_GROUP,
          MAIN_BOOT_SHARED_GROUP,
          MAIN_BOOT_UI_GROUP,
          MAIN_BOOT_AUDIO_GROUP,
          MAIN_UI_SHARED_GROUP,
          MAIN_AUDIO_SHARED_GROUP,
          MAIN_LIGHT_LAZY_SHARED_GROUP,
          LAYERS_CHUNK_GROUP,
          MAIN_BOOT_SIM_GROUP,
          RENDER_STAGE2_SHARED_GROUP,
          RENDER_SHARED_GROUP,
          SIM_SHARED_GROUP,
          MAIN_WORLD_BOOT_WORLDGEN_GROUP,
          MAIN_BOOT_WORLDGEN_GROUP,
          MAIN_LAZY_SHARED_GROUP,
          WORLDGEN_SHARED_GROUP,
        ];
  return {
    minSize: MIN_SHARED_CHUNK_BYTES,
    groups,
  };
}

/** Builds the standalone Service Worker bundle config with hidden sourcemaps (`#5442`). */
export function createServiceWorkerBuildConfig(outDir: string, buildIdValue: string): InlineConfig {
  const swEntry = resolve(import.meta.dirname, 'src/sw.ts');
  return {
    configFile: false,
    logLevel: 'silent',
    define: {
      'import.meta.env.ARCWARD_BUILD': JSON.stringify(buildIdValue),
    },
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: 'hidden',
      target: 'es2023',
      lib: {
        entry: swEntry,
        name: 'ArcwardServiceWorker',
        formats: ['iife'],
        fileName: () => 'sw.js',
      },
    },
  };
}

/**
 * Emits the standalone, zero-import COOP/COEP-safe Service Worker at `/sw.js` (`dist/sw.js`)
 * with `import.meta.env.ARCWARD_BUILD` baked into the script so every deploy triggers a
 * clean byte-diff update, and serves `/sw.js` in `vite dev` when `?sw=1` is tested locally.
 */
function serviceWorker(buildIdValue: string): Plugin {
  let outDir = resolve(import.meta.dirname, 'dist');
  let emitted = false;

  return {
    name: 'arcward-service-worker',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use('/sw.js', async (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }
        try {
          const transformed = await server.transformRequest('/src/sw.ts');
          if (!transformed) {
            next();
            return;
          }
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
          res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
          res.end(req.method === 'HEAD' ? '' : transformed.code);
        } catch (err) {
          next(err);
        }
      });
    },
    async closeBundle() {
      if (emitted) return;
      emitted = true;
      await viteBuild(createServiceWorkerBuildConfig(outDir, buildIdValue));
    },
  };
}

export default defineConfig(({ command }) => {
  const currentBuildId = buildId(command);
  const publicPagesPlugins: Plugin[] = [changelogPlugin(repo), benchmarksDataPlugin(repo)];
  return {
    define: {
      'import.meta.env.ARCWARD_BUILD': JSON.stringify(currentBuildId),
      // `off` in static copy builds (`apps/web/dev/build-pages.ts`): there is no collector to send to.
      'import.meta.env.ARCWARD_TELEMETRY': JSON.stringify(process.env.ARCWARD_TELEMETRY ?? 'on'),
      'import.meta.env.ARCWARD_BUILD_COMMIT': JSON.stringify(buildCommitSha()),
      'import.meta.env.ARCWARD_BUILD_TIME': JSON.stringify(new Date().toISOString()),
    },
    // Workers are ES modules in development and in the build.
    worker: {
      format: 'es',
      rolldownOptions: {
        output: {
          // Shared worker chunks can import each other. Preserve module order so
          // top-level initializers never read uninitialized bindings (#5565).
          strictExecutionOrder: true,
          codeSplitting: createRolldownChunkConfig('worker'),
        },
      },
    },
    build: {
      target: 'es2023',
      sourcemap: 'hidden',
      // The game, phone report (/bench/phone/), and standalone /benchmarks page (#5630).
      rolldownOptions: {
        input: {
          main: resolve(import.meta.dirname, 'index.html'),
          phone: resolve(import.meta.dirname, 'bench/phone/index.html'),
          benchmarks: resolve(import.meta.dirname, 'benchmarks/index.html'),
        },
        output: {
          // Shared client chunks can import each other (e.g. ecology grid and
          // worldgen-shared). Preserve module order so top-level initializers
          // never read uninitialized bindings (#5587).
          strictExecutionOrder: true,
          codeSplitting: createRolldownChunkConfig('main'),
        },
      },
    },
    server: {
      // Workbenches live in packages/*/workbench.
      fs: { allow: [repo] },
    },
    // The build is plain static files in dist/; the collector Worker serves them in
    // production (apps/collector/wrangler.jsonc, task deploy-pipeline).
    plugins:
      command === 'serve'
        ? [
            sculptNanoBananaMiddleware(repo),
            sculptModelsMiddleware(repo),
            collectorProxy({
              configPath: COLLECTOR_CONFIG,
              ...collectorProxyOptions(),
            }),
            surfaces(repo),
            models(repo),
            flagManifest(repo),
            ...publicPagesPlugins,
            serviceWorker(currentBuildId),
            workbenches(repo, resolve(import.meta.dirname, 'node_modules/.cache/arcward-wb')),
          ]
        : [
            surfaces(repo),
            models(repo),
            flagManifest(repo),
            ...publicPagesPlugins,
            defaultBootBarrelPlugin(import.meta.dirname),
            serviceWorker(currentBuildId),
          ],
  };
});
