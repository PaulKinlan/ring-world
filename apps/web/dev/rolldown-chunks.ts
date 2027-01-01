import type { BuildOptions } from 'vite';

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

/** Core bare `/` main-thread feature directories active on both desktop and low-start (`#5607`, `#6443`, `#6564`). */
export const DEFAULT_MAIN_BOOT_DIRS = [
  'atlas-store',
  'contextual-hud',
  'first-lap',
  'first-light',
  'tool-dock',
  'vista-hunts',
] as const;

/** Desktop-only `dropOnLowStart` feature directories never mounted on mobile / `?q=low` (`#6443`). */
export const DEFAULT_WORLD_BOOT_DIRS = [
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
  `apps[\\\\/]web[\\\\/]src[\\\\/](?:(?!vista-hunts[\\\\/]stamp\\.ts$)(?:${DEFAULT_MAIN_BOOT_DIRS.join('|')})[\\\\/](?!.*\\.worker\\.ts$).+\\.ts$|echo-stones[\\\\/](?:ancient-seed|ring-guards)\\.ts$|skeleton[\\\\/]bare-launchers\\.ts$|(?:controls-guide|flag-hub|photo-mode|live-presence)[\\\\/]stub\\.ts$|audio[\\\\/](?:a11y-bridge|moments|world-probe-math)\\.ts$|perf-offer[\\\\/](?:card|detector|offer)\\.ts$|pressure[\\\\/](?:record|watch)\\.ts$|ring-real-time[\\\\/]arrival\\.ts$|survival[\\\\/](?:ring-pos|surface-sampler)\\.ts$)`,
);

const DEFAULT_WORLD_BOOT_RE = new RegExp(
  `(?:apps[\\\\/]web[\\\\/]src[\\\\/](?:${DEFAULT_WORLD_BOOT_DIRS.join('|')})[\\\\/](?!.*\\.worker\\.ts$|(?:ancient-seed|ring-guards)\\.ts$|engines[\\\\/](?!loaders\\.ts$)).+\\.ts$|packages[\\\\/]ui[\\\\/]src[\\\\/]panels[\\\\/](?:caves-hud|echo-stones|fauna-guide)[\\\\/]panel\\.ts$)`,
);

/**
 * Modules already statically reachable from `index.html` (`main.ts` -> `app.ts` -> `wire.ts` ->
 * `flag-manifest.ts`). Consolidating them into one `boot-shell` chunk eliminates ~30 tiny
 * preloaded fragments without pulling any lazy flag or opt-in module onto the initial preload
 * graph (`#5607`, preserving `#5560` lazy flag splitting). Leave the daily address generator
 * and pool to the shared chunks used by Ring of the Day.
 */
const MAIN_BOOT_SHELL_RE =
  /(?:apps[\\/]web[\\/]src[\\/](?:skeleton[\\/](?:bare-launcher-flags|boot-gate|chunk-reload|default-flags|explicit-flag|flag-helpers|flag-manifest|frame-yield|lazy-detmath-seed|low-start|query-extras|scenery-defaults|trusted-types|wire|worldgen-pool-spawn)\.ts$|flags[\\/](?:(?:input-touch-and-drag-look|keyboard-look|lighter-graphics-offer|mobile-quality-tier|ui-onboarding-and-privacy|walking-skeleton)\.ts$|ui-onboarding-and-privacy[\\/](?:mount|navigation)\.ts$)|workers[\\/](?:render|sim|worldgen)\.ts\?|(?:app|base-path|world|quality|lazy-input|url-sync)\.ts$|ring-real-time[\\/]sim-ring\.ts$|gpu-help[\\/]classify\.ts$|mobile[\\/](?:coarse-pointer|quality[\\/](?:classify-fatal|configure))\.ts$|perf-offer[\\/](?:configure|memory)\.ts$)|packages[\\/](?:content[\\/]src[\\/](?:(?:folder|rings)\.ts$|(?:ring-classes|star-classes)[\\/].+\.json$)|core[\\/]src[\\/].+\.ts$|obs[\\/]src[\\/](?:batch|breadcrumbs|browser-sources|consent|hist|hub|recorder|resource-errors|scrub|sinks[\\/](?:console|network|user-timing))\.ts$|address[\\/]src[\\/](?:address|names|sector|syllables)\.ts$|ringspec[\\/]src[\\/](?:constants|cylinder|draw|generate|key|presets)\.ts$|rng[\\/]src[\\/](?:fingerprint|fnv|pcg32|seed)\.ts$|transport[\\/]src[\\/](?:channel|port|snapshot)\.ts$|input[\\/]src[\\/](?:bindings|gamepad)\.ts$|detmath[\\/]src[\\/](?:atan|basic|bits|exp|hypot|log|wasm[\\/](?:bytes-elem|common|elem))\.ts$|light[\\/]src[\\/](?:clock|constants|guard)\.ts$))/;

/** `main.ts` fetches this alone, before the game starts, for a player with something to come home to. */
const DAY_HOME_GROUP = {
  name: 'day-home',
  test: /apps[\\/]web[\\/]src[\\/]day-thread[\\/]home\.ts$/,
  minShareCount: 1,
  minSize: 0,
  priority: 50,
  includeDependenciesRecursively: false,
} as const;

/**
 * Saved accessibility settings: applied on phones too, and `input-boot` uses `keyboard.ts`, so
 * they stay out of the desktop-only world chunks (#7566).
 */
const A11Y_BOOT_GROUP = {
  name: 'a11y-boot',
  test: /(?:apps[\\/]web[\\/]src[\\/]a11y-settings[\\/](?:boot|keyboard)\.ts|packages[\\/]ui[\\/]src[\\/]panels[\\/]a11y-settings[\\/]panel\.ts)$/,
  minShareCount: 1,
  minSize: 0,
  priority: 50,
  includeDependenciesRecursively: false,
} as const;

const MAIN_BOOT_SHELL_GROUP = {
  name: 'boot-shell',
  test: new RegExp(
    `${MAIN_BOOT_SHELL_RE.source}|${/apps[\\/]web[\\/]src[\\/]four-tier-quality[\\/](?:storage|watch-size)\.ts$/.source}`,
  ),
  minShareCount: 1,
  minSize: 0,
  priority: 40,
  includeDependenciesRecursively: false,
} as const;

// These flags can mount before a successful first frame. Keep their helpers
// together and out of both boot-features and the generic shared chunks.
const EARLY_FLAG_GROUPS = [
  {
    name: 'compat-request',
    test: /apps[\\/]web[\\/]src[\\/]compat-request[\\/](?:level|probe|watch)\.ts$/,
  },
  {
    name: 'quality-runtime',
    test: /apps[\\/]web[\\/]src[\\/]four-tier-quality[\\/]runtime\.ts$/,
  },
  {
    name: 'mobile-quality',
    test: /apps[\\/]web[\\/]src[\\/]mobile[\\/]quality[\\/](?:apply-tier|governor)\.ts$/,
  },
  // Small helpers that default-on features load on every page, phones included. In `lazy-shared`
  // or `world-features` they brought the simulation, world generation and flight chunks with them.
  // None may import `@arcward/sim` or `@arcward/worldgen` (#7569).
  {
    name: 'default-shared',
    test: /apps[\\/]web[\\/]src[\\/](?:arch-telescope[\\/]local-time|craft[\\/]craft-models|day-thread[\\/]marks|expedition-journal[\\/]model|immersion[\\/]preferences|models[\\/](?:chase-driver|chase-flight|chase-reticle|craft-camera-view|mounted-view|packer|render-bridge)|options-drawer[\\/](?:life-density|living-ring-guidance|packs|preferences|storage)|quick-jump[\\/]geometry|ring-of-the-day[\\/]model|seed-carrying[\\/]keys|shared-directory[\\/](?:explorers|model)|signal-fires[\\/]keys)\.ts$/,
  },
  // Replay needs keyboard guards, not the rest of boot-shared.
  {
    name: 'keyboard-guards',
    test: /apps[\\/]web[\\/]src[\\/]keyboard-guards\.ts$/,
  },
  {
    name: 'crash-replay',
    test: /(?:apps[\\/]web[\\/]src[\\/]crash-replay[\\/](?:boot|playback)|packages[\\/]sim[\\/]src[\\/]replay[\\/](?:codec|types|wasm|wasm[\\/]bytes))\.ts$/,
  },
].map((group) => ({
  ...group,
  minShareCount: 1,
  minSize: 0,
  priority: 31,
  includeDependenciesRecursively: false,
}));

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
 * Small zero-worldgen cross-feature helpers statically imported by bare `/` boot chunks
 * (`#5751`, `#6695`). Keeping `@arcward/worldgen` / `@arcward/noise` out of `boot-shared` and
 * keeping `onboarding-boot` / `gpu-help` helpers out of `lazy-shared` / `boot-features` prevents
 * `onboarding-boot`, `boot-deferred`, and `gpu-help/panel` from pulling `lazy-shared`,
 * `boot-features`, `boot-worldgen`, `layers`, or `detmath-seed` onto frame 0.
 */
const MAIN_BOOT_SHARED_GROUP = {
  name: 'boot-shared',
  test: /(?:apps[\\/]web[\\/]src[\\/](?:audio[\\/](?:gesture-unlock|slab)\.ts$|models[\\/]site-worker\.ts\?worker&url$|build-info\.ts$|craft[\\/]bridge\.ts$|gpu-help[\\/]text\.ts$|hdr-sky[\\/]settings\.ts$|instant-class-switch[\\/]bridge\.ts$|oneill-cylinder[\\/]registry\.ts$|pressure-governor[\\/]configure\.ts$|ring-of-the-day[\\/]route\.ts$|shared[\\/]coalesced-gpu\.ts$|perf-profiler[\\/](?:device|diagnosis|model|toggle)\.ts$|photo-mode[\\/](?:events|state)\.ts$|shared-world[\\/](?:pathname|ring-spec-header)\.ts$|skeleton[\\/](?:digging-hotkey|spa-ring-nav|stale-chunk)\.ts$|waypoints[\\/]model\.ts$)|packages[\\/](?:rng|address|input)[\\/]src[\\/])/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 26,
  includeDependenciesRecursively: false,
} as const;

/**
 * Desktop-only `dropOnLowStart` helpers shared between `world-features` and opt-in lazy features
 * (`#6645`): keeps `boot-features` (mobile / `?q=low`) free of these helpers, keeps `world-features`
 * free of `lazy-shared`/`ui-shared`, and prevents `lazy-shared` from pulling `world-features` into
 * `onboarding-boot`.
 */
const MAIN_WORLD_SHARED_GROUP = {
  name: 'world-shared',
  test: /(?:apps[\\/]web[\\/]src[\\/](?:flight-deck[\\/]telemetry\.ts$|save-registry[\\/]persistence\.ts$|shared[\\/](?:generator-lineage|raf-loop)\.ts$)|packages[\\/]ui[\\/]src[\\/]world-screens[\\/])/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 25,
  includeDependenciesRecursively: false,
} as const;

/**
 * Active bare `/` UI primitives, onboarding-boot trigger styles/formatters, and panel types
 * (`#5751`, `#6645`, `#6695`), isolated from dormant opt-in panel types/styles (`survey-*`,
 * `building`, `artifacts`, `world-screens`, etc.) in `ui-shared`.
 */
const MAIN_BOOT_UI_GROUP = {
  name: 'boot-ui',
  test: /packages[\\/]ui[\\/]src[\\/](?:(?:dialog-motion|dom|format|key-labels|mobile-layout|radiogroup)\.ts$|i18n[\\/](?:en|index|runtime|types)\.ts$|panels[\\/](?:(?:a11y-settings|audio-captions|cairns|caves-hud|echo-stones|fauna-guide|field-journal|flag-hub|options|thermals|tool-dock|transit-ride|waypoints|weather-hud)[\\/](?!panel\.ts$)|atlas[\\/]helpers\.ts$|compass[\\/]format\.ts$|help[\\/](?:guards|trigger-style)\.ts$|mode[\\/]format\.ts$|ring-picker[\\/](?:tour|trigger-style)\.ts$|share[\\/]trigger-style\.ts$))/,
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
  test: /(?:apps[\\/]web[\\/]src[\\/]audio[\\/]stings-audio-shim\.ts$|packages[\\/]audio[\\/]src[\\/](?:(?:lifecycle|wind-params)\.ts$|worklet[\\/]protocol\.ts$|(?:ambience|bus|echo-stones|fauna|habitat-acoustics|music|stings|weather)[\\/](?!.*(?:worklet|panel|start)\.ts$)|soundscape[\\/](?:cues|dsp|params|protocol|shared)\.ts$|[^\\/]+[\\/]types\.ts$))/,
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
  test: /packages[\\/]worldgen[\\/]src[\\/](?:(?:caves|ecology|fauna|life[\\/]tree-of-life|lore|weather)[\\/]|volume[\\/](?:(?:column-cache|field(?:-[^\\/]+)?|ground|index|ray-intervals|raycast|store)\.ts$))/,
  minShareCount: 2,
  minSize: 0,
  maxSize: 1_200_000,
  priority: 14,
  includeDependenciesRecursively: false,
} as const;

/**
 * Core bare `/` `@arcward/worldgen` modules plus worldgen-backed boot helpers (`#5751`, `#6443`,
 * `#6695`), strictly excluding dormant generator WASM packages (`generators/*-wasm`), `overview`,
 * `life/shapes`, `life/placement`, `groves`, `hull`, `journeys`, `telescope`, `faults`, and
 * `worker` so `boot-features` never imports `worldgen-shared` and `boot-shared` stays worldgen-free.
 */
const MAIN_BOOT_WORLDGEN_GROUP = {
  name: 'boot-worldgen',
  test: /(?:apps[\\/]web[\\/]src[\\/](?:shared-ring-context\.ts$|transit[\\/](?:flavor|relay-bridge|station-name)\.ts$|worldgen-notable-features[\\/]layout\.ts$)|packages[\\/]noise[\\/]src[\\/]|packages[\\/]worldgen[\\/]src[\\/](?:(?:context|features|landmarks|models|terrain|transit|vista-hunts)[\\/]|volume[\\/](?:(?:foundation|profiles|types)\.ts$|wasm[\\/])|generators[\\/](?:dispatch|lazy|lineage|oneill-banded-math|store)\.ts$|generators[\\/](?:overview-wasm|wasm)[\\/]|overview[\\/](?:overview\.ts$|wasm[\\/])|water[\\/]water-at\.ts$))/,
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
  test: /(?:apps[\\/]web[\\/]src[\\/](?!(?:onboarding|workers|bench|benchmarks|flags|skeleton)[\\/]|audio-director[\\/]engines[\\/](?!loaders\.ts$)|four-tier-quality[\\/]boot\.ts$|integration[\\/](?:start-view|start-view-client|detmath-seed)\.ts$|mobile[\\/]shell\.ts$|world-lab[\\/]boot\.ts$|ring-minimap[\\/]boot\.ts$|.*\.worker\.ts$)|packages[\\/](?:detmath|rng|noise|ringspec|address|input|transport)[\\/]src[\\/])/,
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
 * Stage-0 `render-boot` core helpers (`#6633`): keeps `render-boot` decoupled from Stage-1
 * `render-shared` (`sky/*`, `terrain/*`, `atmosphere/*`, `atmosphere-hifi/*`, `shadows/*`,
 * `ambient/*`, `wgsl/*`) and Stage-2 `render-stage2-shared` so WebGPU device init and the
 * sky-first-frame bootstrap never download or parse Stage-1/Stage-2 pass code up front.
 */
const RENDER_CORE_SHARED_GROUP = {
  name: 'render-core-shared',
  test: /(?:packages[\\/]render[\\/]src[\\/](?:device[\\/]|frame[\\/](?:camera|view|targets|hifi-hooks|pass-filter|authored-visibility)\.ts$|hiz[\\/]cull-math\.ts$|resolve[\\/](?:dynres|reactive)\.ts$|post[\\/]rcas\.ts$|sky[\\/](?:cylinder-sources|light-compat)\.ts$|groves[\\/]store\.ts$|craft[\\/]telemetry\.ts$)|packages[\\/]obs[\\/]src[\\/]gpu\.ts$|packages[\\/]light[\\/]src[\\/](?:artificial[\\/]artificial-wgsl|shader[\\/](?:cylinder-sources-wgsl|light-wgsl))\.ts$)/,
  // Worker-only group: keep minShareCount=1 (and priority above core-shared) so Rolldown never
  // absorbs Stage-0 render helpers, gpu telemetry, or light WGSL into `render-boot` when
  // downstream worker modules are split (#6920).
  minShareCount: 1,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 26,
  includeDependenciesRecursively: false,
} as const;

/**
 * Stage-2 / opt-in `@arcward/render` subsystems (`#6420`, `#6633`): prevents Stage-2 and opt-in
 * shared modules (`reflections`, `craft` particles/wasm, `meadow-butterflies`, `artifacts`,
 * `signal-cairns`, `shelter-hearth`, `horizon-cues`, `terrain/synthetic*`, `models`,
 * `sky-delighters`, `micro-ecology`, `shader-debug`, non-Stage-1 `shadows/*`, Stage-2 pass dirs,
 * etc.) from pooling into `render-shared` while keeping `render-boot` and `default-passes`
 * completely free of `render-stage2-shared` imports.
 */
const RENDER_STAGE2_SHARED_GROUP = {
  name: 'render-stage2-shared',
  test: /packages[\\/]render[\\/]src[\\/](?:(?:arch-optics|artifacts|building|caves-lighting|clouds|contact-shadows|digging|echo-stones|ecology|fauna|groundcover|habitat-lights|hero-landmarks|horizon-cues|meadow-butterflies|micro-ecology|micro-life|models|prepass|scene-copy|shader-debug|shelter-hearth|signal-cairns|sky-delighters|surfaces|trees|underground-caves|waterfalls|weather|world-markings|world-screens)[\\/]|craft[\\/](?!(?:telemetry|lookahead)\.ts$)|frame[\\/]cell-cache\.ts$|reflections[\\/](?!reflection-sample\.wgsl)|shadows[\\/](?!(?:resources|layout|shadow-at)\.ts$|shadow-sample\.wgsl)|ambient[\\/](?!resources\.ts$|ambient-at\.wgsl)|terrain[\\/]synthetic(?:\.ts$|[\\/]|-wasm[\\/]))(?!(?:.*[\\/])?(?:pass|boot)\.ts$)/,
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
  test: /packages[\\/]sim[\\/]src[\\/](?:(?:agent-api|artifacts|atlas|autopilot|blueprints|cairns|coriolis-hops|cylinder-physics|digging|ecology|field-notes|gear|hull-walk|hydro-skimmer|inventory|journal|journeys|lap|maneuvers|presence|pump-basin|rim-ascender|ring-repairs|seeds|sidekick|sidekick-build|sidekick-refs|sidekick-terraform|signal-fires|soaring|survival|survival-camps|survival-death|survival-ladder|system-space|thermals|topopolis-sim|transit|vista-hunts|weather-terminator)[\\/]|craft[\\/]chord[\\/])(?!(?:.*[\\/])?(?:boot|ring-key|survey-hook|runtime-core|system-core|worker-port-lazy|excavation)\.ts$)/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 17,
  includeDependenciesRecursively: false,
} as const;

// Both landing and inscription searches read model sites and hero landmarks.
const WORKER_SITE_SEARCH_GROUP = {
  name: 'site-search-shared',
  test: /packages[\\/]worldgen[\\/]src[\\/](?:landmarks|models)[\\/]/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  priority: 10,
  includeDependenciesRecursively: false,
} as const;

/**
 * Core `@arcward/worldgen` modules shared across the ES worker graph (`#6545`).
 * The default ring generator is already a static dependency of the core chunk.
 * Keep opt-in generators, ecology, features, life, volume, transit and weather out of it.
 */
const WORKER_WORLDGEN_CORE_SHARED_GROUP = {
  name: 'worldgen-core-shared',
  // The arch flight's landing search uses these page helpers. Render and generation
  // workers share the inland overlap math and codec, not the render-side Wasm bytes.
  test: /(?:apps[\\/]web[\\/]src[\\/](?:quick-jump[\\/]geometry|world)\.ts$|packages[\\/]worldgen[\\/]src[\\/](?:(?:climate|context|terrain)[\\/]|water[\\/]water-at\.ts$|overview[\\/](?:(?:overview|overview-water-job|visit-water-overlaps|water-overlaps|preview[\\/]wasm[\\/]fallback-ts)\.ts$|wasm[\\/])|generators[\\/](?:(?:dispatch|lazy|lineage|oneill-banded-math|ring-v1|store)\.ts$|(?:overview-wasm|wasm)[\\/])))/,
  minShareCount: 2,
  minSize: MIN_SHARED_CHUNK_BYTES,
  maxSize: 1_200_000,
  priority: 10,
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
 * chunks (`boot-shell`, `boot-features`, `world-features`, `boot-shared`, `boot-sim`,
 * `boot-worldgen`, `world-worldgen`, `boot-ui`, `boot-audio`), and dormant shared fragments
 * while keeping opt-in feature/route/pass/generator/worklet boundaries intact and isolated
 * from bare `/` (`#5442`, `#5607`, `#5751`, `#6443`).
 */
export function createRolldownChunkConfig(
  target: 'main' | 'worker' = 'main',
): RolldownCodeSplittingConfig {
  const groups =
    target === 'worker'
      ? [
          WORKER_CORE_SHARED_GROUP,
          LAYERS_CHUNK_GROUP,
          RENDER_CORE_SHARED_GROUP,
          RENDER_STAGE2_SHARED_GROUP,
          RENDER_SHARED_GROUP,
          SIM_OPTIN_SHARED_GROUP,
          SIM_SHARED_GROUP,
          WORKER_SITE_SEARCH_GROUP,
          WORKER_WORLDGEN_CORE_SHARED_GROUP,
          WORKER_AUDIO_LIGHT_SHARED_GROUP,
        ]
      : [
          DAY_HOME_GROUP,
          A11Y_BOOT_GROUP,
          MAIN_BOOT_SHELL_GROUP,
          ...EARLY_FLAG_GROUPS,
          MAIN_BOOT_FEATURES_GROUP,
          MAIN_WORLD_BOOT_FEATURES_GROUP,
          MAIN_DETMATH_SEED_GROUP,
          MAIN_BOOT_SHARED_GROUP,
          MAIN_WORLD_SHARED_GROUP,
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
