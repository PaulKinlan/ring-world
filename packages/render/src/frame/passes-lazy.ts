// Lazy pass discovery for the production Render Worker (#4765 Slice #1):
// Replaces eager `import.meta.glob("../*/pass.ts", { eager: true })` on the renderer boot
// path with lightweight static `id -> { flag, supersededBy }` metadata + non-eager dynamic
// `import()` loaders so dormant optional passes stay in split on-demand chunks off bare `/`.
//
// Parity with every `src/*/pass.ts` on disk is enforced statically by `passes-lazy.test.ts`.
import {
  CRAFT_FLAG,
  type CraftTelemetry,
  type FrameContext,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type {
  LifeDensityMode,
  MicroEcologyPassControl,
  VistaEcology,
} from './micro-ecology-director.ts';
import {
  enabledLazyPasses,
  MANAGED_MICRO_ECOLOGY_IDS as ids,
  isPassEnabled,
  type LazyPassEntry,
  type PassEntry,
  type PassMeta,
  type PassModule,
} from './pass-filter.ts';

export { enabledLazyPasses, isPassEnabled, type LazyPassEntry, type PassMeta };

export function lazySlot(e: LazyPassEntry) {
  return { id: e.id, meta: e.meta, module: null, load: e.load, loadPromise: null };
}

/** A per-renderer gate. Keep URL pins separate from admission, including on
 * device recovery. Standalone main-thread workbenches retain direct flags. */
export class LazyEcology {
  readonly flags: Set<string>;
  #director?: VistaEcology;
  #mode: LifeDensityMode = 'minimal';
  #loading = false;
  #destroyed = false;
  #craftPendingReconcile = false;
  readonly #requested: ReadonlySet<string>;

  constructor(
    requested: ReadonlySet<string>,
    listen = typeof document === 'undefined' && typeof globalThis.addEventListener === 'function',
    deferCraft = false,
  ) {
    this.#requested = requested;
    this.flags = new Set(requested);
    if (listen && deferCraft) this.flags.delete(CRAFT_FLAG);
    if (!listen) return;
    for (const id of ids) this.flags.delete(id);
    globalThis.addEventListener('message', this.#receive);
  }

  /** Restores `CRAFT_FLAG` on active craft telemetry so `CraftPass` stays off bare `/` until needed (#6321). */
  activateCraft(
    state: Pick<CraftTelemetry, 'tier' | 'mounted'>,
    canReconcileNow: boolean,
  ): boolean {
    if (state.tier === 'none' && !state.mounted) return false;
    if (!this.#requested.has(CRAFT_FLAG) || this.flags.has(CRAFT_FLAG)) return false;
    this.flags.add(CRAFT_FLAG);
    if (!canReconcileNow) {
      this.#craftPendingReconcile = true;
      return false;
    }
    return true;
  }

  /** Returns and clears whether craft activated mid-pass-init and still needs reconciliation. */
  consumeCraftPending(): boolean {
    const pending = this.#craftPendingReconcile;
    this.#craftPendingReconcile = false;
    return pending;
  }

  readonly #receive = (ev: MessageEvent): void => {
    const mode = ev.data?.__arcwardLifeDensity;
    if (mode === 'minimal' || mode === 'serene' || mode === 'rich') void this.setMode(mode);
  };

  async setMode(mode: LifeDensityMode): Promise<void> {
    this.#mode = mode;
    if (this.#director) {
      this.#director.mode = mode;
      return;
    }
    if (mode === 'minimal' || this.#loading || this.#destroyed) return;
    this.#loading = true;
    try {
      const { VistaEcology } = await import('./micro-ecology-director.ts');
      if (!this.#destroyed) this.#director = new VistaEcology(this.#mode, this.#requested);
    } catch (error) {
      obs.error(error, { kind: 'render.ecology.load' });
    } finally {
      this.#loading = false;
    }
  }

  frame<T extends { id: string }>(
    ctx: FrameContext & { dtS?: number },
    passes: readonly RenderPass[],
    slots: readonly T[],
  ): T[] | null {
    const mask = this.#director?.frame(ctx, passes);
    if (!mask) return null;
    const pending = [] as T[];
    for (let i = 0; i < ids.length; i++) {
      if (!(mask & (1 << i))) continue;
      const id = ids[i];
      if (!id) continue;
      const slot = slots.find((s) => s.id === id);
      if (slot) {
        this.flags.add(id);
        pending.push(slot);
      }
    }
    return pending.length ? pending : null;
  }

  allow(pass: RenderPass & MicroEcologyPassControl): boolean {
    if (!this.#director) return true;
    if (pass.name === 'horizon-cues') {
      const mode = this.#director.mode;
      if (mode === 'minimal') {
        pass.setSerenityGain?.(0, 0);
        return false;
      }
      pass.setSerenityGain?.(1, mode === 'rich' ? 1 : 0.75);
      return true;
    }
    return this.#director.allow(pass);
  }

  destroy(): void {
    this.#destroyed = true;
    globalThis.removeEventListener?.('message', this.#receive);
  }
}

/**
 * Static flag and supersession metadata for every `src/<id>/pass.ts` module in `@arcward/render`.
 * Kept in strict 1:1 parity with on-disk `pass.ts` exports by `passes-lazy.test.ts`.
 */
export const PASS_METADATA: Readonly<Record<string, PassMeta>> = {
  'airglow-limb': { flag: 'airglow-limb' },
  'alpine-spindrift': { flag: 'alpine-spindrift' },
  ambient: { flag: 'render-ambient' },
  'anticrepuscular-rays': { flag: 'anticrepuscular-rays' },
  'arch-earthshine': { flag: 'arch-earthshine' },
  'arch-optics': { flag: 'arch-optics' },
  'arch-sunbeams': { flag: 'arch-sunbeams' },
  'arch-telescope': { flag: 'arch-telescope' },
  artifacts: { flag: 'physical-artifacts' },
  'atmo-hifi-apply': { flag: 'atmo-hifi' },
  atmosphere: { flag: 'render-atmosphere', supersededBy: ['atmo-hifi'] },
  'atmosphere-hifi': { flag: 'atmo-hifi' },
  avatars: { flag: 'explorer-avatars' },
  'axial-beams': { flag: 'axial-beams' },
  'banner-clouds': { flag: 'banner-clouds' },
  'blossom-drift': { flag: 'blossom-drift' },
  'brash-ice': { flag: 'brash-ice' },
  'builders-gate': { flag: 'builders-gate' },
  building: { flag: 'building' },
  'caldera-glow': { flag: 'caldera-glow' },
  'canopy-mist': { flag: 'canopy-mist' },
  'canopy-spores': { flag: 'canopy-spores' },
  'canyon-shimmer': { flag: 'canyon-shimmer' },
  'canyon-swifts': { flag: 'canyon-swifts' },
  'caves-lighting': { flag: 'caves-lighting' },
  'chord-arc': { flag: 'chord-arc' },
  'circumzenithal-arc': { flag: 'circumzenithal-arc' },
  'cirrus-wisps': { flag: 'cirrus-wisps' },
  'cliff-spray': { flag: 'cliff-spray' },
  'cloud-glories': { flag: 'cloud-glories' },
  'cloud-glory': { flag: 'cloud-glory' },
  'cloud-lightning': { flag: 'cloud-lightning' },
  'cloud-virga': { flag: 'cloud-virga' },
  clouds: { flag: 'render-clouds' },
  'coastal-surf': { flag: 'coastal-surf' },
  'contact-shadows': { flag: 'render-shadows' },
  craft: { flag: 'craft' },
  'craft-boost-gates': { flag: 'craft-boost-gates' },
  'craft-ghost': { flag: 'craft-ghost' },
  'craft-slipstream': { flag: 'craft-slipstream' },
  'craft-sonic-cone': { flag: 'craft-sonic-cone' },
  'cylinder-cityglow': { flag: 'cylinder-cityglow' },
  debug: { flag: 'debug-grid' },
  'diamond-dust': { flag: 'diamond-dust' },
  digging: { flag: 'digging' },
  'dune-saltation': { flag: 'dune-saltation' },
  'echo-stones': { flag: 'echo-stones' },
  'eclipse-corona': { flag: 'eclipse-corona' },
  ecology: { flag: 'ecology' },
  'endcap-veil': { flag: 'endcap-veil' },
  fauna: { flag: 'fauna' },
  'fog-bow': { flag: 'fog-bow' },
  'galactic-band': { flag: 'galactic-band' },
  'galactic-rift': { flag: 'galactic-rift' },
  gegenschein: { flag: 'gegenschein' },
  'geothermal-plumes': { flag: 'geothermal-plumes' },
  'glacier-calving': { flag: 'glacier-calving' },
  'glass-hud': { flag: 'glass-hud' },
  'gorge-spraybows': { flag: 'gorge-spraybows' },
  'green-flash': { flag: 'green-flash' },
  groundcover: { flag: 'render-ground-cover' },
  'habitat-lights': { flag: 'habitat-lights' },
  'halo-sundogs': { flag: 'halo-sundogs' },
  'hero-landmarks': { flag: 'hero-landmarks' },
  'hifi-sky': { flag: 'atmo-hifi' },
  'horizon-cues': { flag: 'horizon-cues' },
  'horizon-skirt': { flag: 'overview-skirt' },
  hull: { flag: 'hull-walk' },
  'ice-halo': { flag: 'ice-halo' },
  'iceberg-drift': { flag: 'iceberg-drift' },
  inscriptions: { flag: 'lore-decoder' },
  'kelp-forest': { flag: 'kelp-forest' },
  'lagoon-shafts': { flag: 'lagoon-shafts' },
  'landing-beacons': { flag: 'landing-beacons' },
  'langmuir-foam': { flag: 'langmuir-foam' },
  'lenticular-caps': { flag: 'lenticular-caps' },
  'lunar-moonbow': { flag: 'lunar-moonbow' },
  'meadow-butterflies': { flag: 'meadow-butterflies' },
  'meadow-fireflies': { flag: 'meadow-fireflies' },
  'meteor-shower': { flag: 'meteor-shower' },
  'micro-life': { flag: 'micro-life' },
  'migration-flocks': { flag: 'migration-flocks' },
  models: { flag: 'models' },
  'nacreous-clouds': { flag: 'nacreous-clouds' },
  noctilucent: { flag: 'noctilucent' },
  'noctilucent-clouds': { flag: 'noctilucent-clouds' },
  'oneill-mirror-glint': { flag: 'oneill-mirror-glint' },
  'orbital-relays': { flag: 'orbital-relays' },
  'parhelic-circle': { flag: 'parhelic-circle' },
  post: { flag: 'render-post' },
  prepass: { flag: 'render-hifi' },
  'reef-shoals': { flag: 'reef-shoals' },
  reflections: { flag: 'render-reflections' },
  resolve: { flag: 'taa' },
  'rim-aurora': { flag: 'rim-aurora' },
  'rim-launch-plumes': { flag: 'rim-launch-plumes' },
  'rim-lightning': { flag: 'rim-lightning' },
  'rim-meteors': { flag: 'rim-meteors' },
  'rim-spires': { flag: 'rim-spires' },
  'rim-wall-plumes': { flag: 'rim-wall-plumes' },
  'river-dragonflies': { flag: 'river-dragonflies' },
  'river-rapids': { flag: 'river-rapids' },
  'salt-mirage': { flag: 'salt-mirage' },
  'sand-devils': { flag: 'sand-devils' },
  'scene-copy': { flag: 'render-hifi' },
  'sea-phosphor': { flag: 'sea-phosphor' },
  'sea-smoke': { flag: 'sea-smoke' },
  'sea-traffic': { flag: 'sea-traffic' },
  'shader-debug': { flag: 'shader-debug' },
  'shader-debug-depth': { flag: 'shader-debug-depth' },
  'shader-debug-distance': { flag: 'shader-debug-distance' },
  'shader-debug-normals': { flag: 'shader-debug-normals' },
  'shadow-squares': { flag: 'shadow-squares' },
  shadows: { flag: 'render-shadows' },
  'shelter-hearth': { flag: 'shelter-hearth' },
  'shore-glow': { flag: 'shore-glow' },
  sidekick: { flag: 'sidekick' },
  'signal-cairns': { flag: 'signal-cairns' },
  'signal-fires': { flag: 'signal-fires' },
  sky: { flag: 'render-sky', supersededBy: ['atmo-hifi'] },
  'sky-delighters': { flag: 'sky-delighters' },
  'sky-flocks': { flag: 'sky-flocks' },
  'sky-living-artefact': { flag: 'sky-living-artefact-signals' },
  'sky-rainbow': { flag: 'sky-rainbow' },
  'sky-riders': { flag: 'sky-riders' },
  'sky-trails': { flag: 'sky-trails' },
  'snow-squalls': { flag: 'snow-squalls' },
  'solar-corona': { flag: 'solar-corona' },
  'space-tethers': { flag: 'space-tethers' },
  'starship-docks': { flag: 'starship-docks' },
  'starwell-beams': { flag: 'starwell-beams' },
  'subsun-glint': { flag: 'subsun-glint' },
  'subsun-glitter': { flag: 'subsun-glitter' },
  'summit-alpenglow': { flag: 'summit-alpenglow' },
  'sun-glitter': { flag: 'sun-glitter' },
  'sun-pillars': { flag: 'sun-pillars' },
  'sun-shafts': { flag: 'sun-shafts' },
  surfaces: { flag: 'surfaces' },
  'survival-cues': { flag: 'survival' },
  'survey-lens': { flag: 'gear' },
  'system-space': { flag: 'system-space' },
  'tangent-halo': { flag: 'tangent-halo' },
  terrain: { flag: 'render-terrain' },
  'thermal-eagles': { flag: 'thermal-eagles' },
  'thermal-plumes': { flag: 'thermal-plumes' },
  'transit-ride': { flag: 'transit' },
  trees: { flag: 'render-trees' },
  'twilight-arch': { flag: 'twilight-arch' },
  'underground-caves': { flag: 'underground-caves' },
  'upper-sprites': { flag: 'upper-sprites' },
  'valley-inversion': { flag: 'valley-inversion' },
  'valley-mist': { flag: 'valley-mist' },
  'volcanic-embers': { flag: 'volcanic-embers' },
  'warp-streaks': { flag: 'warp-streaks' },
  water: { flag: 'render-water' },
  'water-caustics': { flag: 'water-caustics' },
  waterfalls: { flag: 'render-waterfalls' },
  weather: { flag: 'weather-precip' },
  'weather-terminator': { flag: 'terminator-weather' },
  'wind-ribbons': { flag: 'wind-ribbons' },
  'wingtip-trails': { flag: 'wingtip-trails' },
  'world-markings': { flag: 'world-markings' },
  'world-screens': { flag: 'world-screens' },
  'zodiacal-band': { flag: 'zodiacal-band' },
};

/**
 * Stage-1 Frame-1 core pass ids bundled into `./default-passes.ts` (`#6420`).
 */
export const STAGE1_DEFAULT_PASS_IDS: readonly string[] = [
  'atmo-hifi-apply',
  'atmosphere-hifi',
  'hifi-sky',
  'horizon-skirt',
  'post',
  'resolve',
  'terrain',
  'water',
];

/**
 * Stage-2 `m15-hifi` pass ids bundled into `./stage2-hifi-passes.ts` (`#6420`), loaded
 * asynchronously after Frame 1 across both desktop and low-start.
 */
export const STAGE2_HIFI_PASS_IDS: readonly string[] = [
  'ambient',
  'clouds',
  'contact-shadows',
  'groundcover',
  'micro-life',
  'prepass',
  'reflections',
  'scene-copy',
  'shadows',
  'sky-delighters',
  'surfaces',
  'trees',
  'waterfalls',
];

/**
 * Stage-2 world/living-ring/scenery/bare-launcher pass ids bundled into
 * `./stage2-world-passes.ts` (`#6420`), deferred after Frame 1 on desktop and never fetched on
 * mobile/low-start (`dropOnLowStart: true` or `bare-root-lazy`).
 */
export const STAGE2_WORLD_PASS_IDS: readonly string[] = [
  'arch-optics',
  'building',
  'caves-lighting',
  'digging',
  'echo-stones',
  'ecology',
  'fauna',
  'habitat-lights',
  'hero-landmarks',
  'models',
  'underground-caves',
  'weather',
  'world-markings',
  'world-screens',
];

/**
 * Default-on bare `/` pass ids split across Stage-1 (`./default-passes.ts`) and async Stage-2
 * (`./stage2-hifi-passes.ts`, `./stage2-world-passes.ts`) chunks so Frame-1 boot fetches only
 * Stage-1 passes instead of all 35 (`#5607`, `#6420`), while keeping all ~127 opt-in and
 * dormant/demoted passes (`craft`, scenery extras, etc.) split on demand (#6321).
 */
export const DEFAULT_BOOT_PASS_IDS: readonly string[] = [
  ...STAGE1_DEFAULT_PASS_IDS,
  ...STAGE2_HIFI_PASS_IDS,
  ...STAGE2_WORLD_PASS_IDS,
].sort();

let defaultPassesBundlePromise: Promise<typeof import('./default-passes.ts')> | null = null;
let stage2HifiPassesBundlePromise: Promise<typeof import('./stage2-hifi-passes.ts')> | null = null;
let stage2WorldPassesBundlePromise: Promise<typeof import('./stage2-world-passes.ts')> | null =
  null;

function loadDefaultPassesBundle(): Promise<typeof import('./default-passes.ts')> {
  defaultPassesBundlePromise ??= import('./default-passes.ts');
  return defaultPassesBundlePromise;
}

function loadStage2HifiPassesBundle(): Promise<typeof import('./stage2-hifi-passes.ts')> {
  stage2HifiPassesBundlePromise ??= import('./stage2-hifi-passes.ts');
  return stage2HifiPassesBundlePromise;
}

function loadStage2WorldPassesBundle(): Promise<typeof import('./stage2-world-passes.ts')> {
  stage2WorldPassesBundlePromise ??= import('./stage2-world-passes.ts');
  return stage2WorldPassesBundlePromise;
}

function makeBundledPassLoaders(
  ids: readonly string[],
  loadModules: () => Promise<Readonly<Record<string, PassModule>>>,
): Readonly<Record<string, () => Promise<PassModule>>> {
  return Object.fromEntries(
    ids.map((id) => [
      `../${id}/pass.ts`,
      async (): Promise<PassModule> => {
        const modules = await loadModules();
        const mod = modules[id];
        if (!mod) throw new Error(`missing default pass module "${id}"`);
        return mod;
      },
    ]),
  );
}

// Negative globs exclude the 35 bundled default-on passes so Vite emits zero
// `[INEFFECTIVE_DYNAMIC_IMPORT]` warnings and zero 100-byte facade chunks while still
// auto-discovering every opt-in, dormant, and future `src/*/pass.ts` folder.
const OPT_IN_PASS_LOADERS: Readonly<Record<string, () => Promise<PassModule>>> =
  import.meta.glob<PassModule>([
    '../*/pass.ts',
    '!../ambient/pass.ts',
    '!../arch-optics/pass.ts',
    '!../atmo-hifi-apply/pass.ts',
    '!../atmosphere-hifi/pass.ts',
    '!../building/pass.ts',
    '!../caves-lighting/pass.ts',
    '!../clouds/pass.ts',
    '!../contact-shadows/pass.ts',
    '!../digging/pass.ts',
    '!../echo-stones/pass.ts',
    '!../ecology/pass.ts',
    '!../fauna/pass.ts',
    '!../groundcover/pass.ts',
    '!../habitat-lights/pass.ts',
    '!../hero-landmarks/pass.ts',
    '!../hifi-sky/pass.ts',
    '!../horizon-skirt/pass.ts',
    '!../micro-life/pass.ts',
    '!../models/pass.ts',
    '!../post/pass.ts',
    '!../prepass/pass.ts',
    '!../reflections/pass.ts',
    '!../resolve/pass.ts',
    '!../scene-copy/pass.ts',
    '!../shadows/pass.ts',
    '!../sky-delighters/pass.ts',
    '!../surfaces/pass.ts',
    '!../terrain/pass.ts',
    '!../trees/pass.ts',
    '!../underground-caves/pass.ts',
    '!../water/pass.ts',
    '!../waterfalls/pass.ts',
    '!../weather/pass.ts',
    '!../world-markings/pass.ts',
    '!../world-screens/pass.ts',
  ]);

const PASS_LOADERS: Readonly<Record<string, () => Promise<PassModule>>> = {
  ...OPT_IN_PASS_LOADERS,
  ...makeBundledPassLoaders(
    STAGE1_DEFAULT_PASS_IDS,
    async () => (await loadDefaultPassesBundle()).DEFAULT_PASS_MODULES,
  ),
  ...makeBundledPassLoaders(
    STAGE2_HIFI_PASS_IDS,
    async () => (await loadStage2HifiPassesBundle()).STAGE2_HIFI_PASS_MODULES,
  ),
  ...makeBundledPassLoaders(
    STAGE2_WORLD_PASS_IDS,
    async () => (await loadStage2WorldPassesBundle()).STAGE2_WORLD_PASS_MODULES,
  ),
};

/**
 * Returns sorted lightweight pass descriptors for every `src/<id>/pass.ts` in this package
 * without eagerly importing any pass module or WGSL shader.
 */
export function discoverLazyPasses(
  loaders: Readonly<Record<string, () => Promise<PassModule>>> = PASS_LOADERS,
  metadata: Readonly<Record<string, PassMeta>> = PASS_METADATA,
): LazyPassEntry[] {
  if (!loaders || typeof loaders !== 'object' || Array.isArray(loaders)) return [];
  return Object.keys(loaders)
    .sort()
    .map((path) => {
      const id = path.split('/')[1] ?? path;
      const load = loaders[path] as () => Promise<PassModule>;
      const meta = Object.hasOwn(metadata, id) ? metadata[id] : undefined;
      return meta !== undefined ? { id, meta, load } : { id, load };
    });
}

/**
 * Dynamically imports only the passes enabled for `(flags, ring)` in parallel, then verifies
 * each loaded module against `isPassEnabled` (handling any unlisted fallback passes safely).
 */
export async function loadEnabledPasses(
  flags: ReadonlySet<string>,
  ring?: Pick<RingSpec, 'ends' | 'bands'> | null,
  entries: readonly LazyPassEntry[] = discoverLazyPasses(),
): Promise<PassEntry[]> {
  const candidates = enabledLazyPasses(entries, flags, ring);
  const loaded = await Promise.all(
    candidates.map(async (entry) => ({ id: entry.id, module: await entry.load() })),
  );
  return loaded.filter((e) => isPassEnabled(e.module, flags, ring));
}
