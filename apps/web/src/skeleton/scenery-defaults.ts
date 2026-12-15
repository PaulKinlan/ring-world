// High-only default scenery pass list and zero-allocation runtime Low-quality gate (#4984, #5008).
// Kept free of runtime workspace imports so both main-thread `skeleton/wire.ts` and the Render
// Worker (`integration/worldgen-link.ts`) can share it without bloating worker bundles.
import type { FrameContext, RenderInit, RenderPass } from '@arcward/core';

/**
 * Default High-only scenery pass list kept on bare `/` under the Deep Sweep Serene Core
 * baseline (`2026-12-12-deep-sweep-serene-core-and-pruning`, `#5374`). `arch-optics` stays ON
 * by default for the overhead orbital ring arch silhouette; the remaining 50 spectacle passes sit in
 * `SCENERY_EXTRAS_FLAGS` and are reachable via `?flags=<name>` or `?flags=scenery`.
 *
 * Left out on a low-quality start (never phones or Low), gated off at runtime whenever
 * `app.setQuality('low')` / `preset === 'low'` is active unless explicitly requested via
 * `?flags=<name>`, and all go at once with `?flags=no-scenery` or with the M1.5 stack;
 * `?flags=no-<name>` switches one off.
 */
export const SCENERY_DEFAULT_FLAGS: readonly string[] = ['arch-optics'];

/**
 * The 50 High-only scenery spectacle passes demoted off bare `/` defaults to opt-in (`#5374`).
 * Request any pass individually with `?flags=<name>` or enable the full set with `?flags=scenery`.
 */
export const SCENERY_EXTRAS_FLAGS: readonly string[] = [
  'airglow-limb',
  'alpine-spindrift',
  'anticrepuscular-rays',
  'arch-earthshine',
  'axial-beams',
  'banner-clouds',
  'blossom-drift',
  'brash-ice',
  'caldera-glow',
  'canopy-mist',
  'canyon-shimmer',
  'cirrus-wisps',
  'cliff-spray',
  'cloud-glories',
  'coastal-surf',
  'diamond-dust',
  'dune-saltation',
  'endcap-veil',
  'fog-bow',
  'galactic-band',
  'gegenschein',
  'geothermal-plumes',
  'glacier-calving',
  'gorge-spraybows',
  'green-flash',
  'halo-sundogs',
  'iceberg-drift',
  'lagoon-shafts',
  'langmuir-foam',
  'lenticular-caps',
  'lunar-moonbow',
  'nacreous-clouds',
  'noctilucent-clouds',
  'oneill-mirror-glint',
  'parhelic-circle',
  'river-rapids',
  'salt-mirage',
  'sand-devils',
  'sea-phosphor',
  'sea-smoke',
  'sky-rainbow',
  'summit-alpenglow',
  'sun-glitter',
  'sun-pillars',
  'tangent-halo',
  'twilight-arch',
  'upper-sprites',
  'valley-mist',
  'volcanic-embers',
  'water-caustics',
];

const SCENERY_DEFAULT_FLAG_SET: ReadonlySet<string> = new Set(SCENERY_DEFAULT_FLAGS);

/**
 * Worker-only sentinel flag passed by `startSkeleton` when default High-only scenery passes are
 * mounted, instructing the render worker to skip non-explicit scenery passes if quality switches
 * to `'low'` at runtime via `app.setQuality('low')` / `app.setQualityPreset('low')` (#5008).
 */
export const SCENERY_HIGH_ONLY_FLAG = 'scenery-high-only';

/**
 * Worker-only prefix marking scenery passes explicitly requested by the user in `?flags=` so they
 * remain active even if quality is lowered at runtime (#5008).
 */
export const SCENERY_EXPLICIT_FLAG_PREFIX = 'scenery-explicit:';

/**
 * Computes worker-only sentinel flags that let the render worker distinguish default-mounted
 * High-only scenery passes from user-requested `?flags=<scenery>` overrides without mutating
 * the page URL (`address.flags`).
 */
export function resolveSceneryLowQualityGateFlags(
  requested: ReadonlySet<string>,
  defaults: readonly string[],
): string[] {
  const safeReq: ReadonlySet<string> =
    requested && typeof requested.has === 'function' ? requested : new Set<string>();
  let hasDefaultScenery = false;
  for (let i = 0; i < defaults.length; i++) {
    const f = defaults[i];
    if (f !== undefined && SCENERY_DEFAULT_FLAG_SET.has(f)) {
      hasDefaultScenery = true;
      break;
    }
  }
  if (!hasDefaultScenery) return [];
  const out: string[] = [SCENERY_HIGH_ONLY_FLAG];
  for (const f of SCENERY_DEFAULT_FLAGS) {
    if (safeReq.has(f)) {
      out.push(`${SCENERY_EXPLICIT_FLAG_PREFIX}${f}`);
    }
  }
  return out;
}

type PresetAwareFrameContext = FrameContext & { readonly preset?: string };

/** True when `ctx` is encoding a Low-quality frame (`preset === 'low'`, or `quality === 'low'` when no preset is attached). */
export function isLowQualitySceneryFrame(ctx: FrameContext): boolean {
  const preset = (ctx as PresetAwareFrameContext).preset;
  return preset !== undefined ? preset === 'low' : ctx.quality === 'low';
}

export interface LowQualitySceneryGate {
  onInit(init: Pick<RenderInit, 'flags'>): void;
  onPasses(passes: readonly RenderPass[]): void;
}

/**
 * Render-worker hook that gates default-mounted `SCENERY_DEFAULT_FLAGS` passes off on Low-quality
 * frames (`app.setQuality('low')` / `preset === 'low'`), while leaving explicitly requested
 * `?flags=<scenery>` passes, non-scenery passes, and High/Medium/Ultra frames untouched (#5008).
 */
export function createLowQualitySceneryGate(): LowQualitySceneryGate {
  let gateEnabled = false;
  let explicitScenery = new Set<string>();
  const wrappedPasses = new WeakSet<RenderPass>();

  return {
    onInit(init: Pick<RenderInit, 'flags'>): void {
      const flags = Array.isArray(init?.flags) ? init.flags : [];
      gateEnabled = flags.includes(SCENERY_HIGH_ONLY_FLAG);
      const nextExplicit = new Set<string>();
      if (gateEnabled) {
        for (let i = 0; i < flags.length; i++) {
          const f = flags[i];
          if (typeof f === 'string' && f.startsWith(SCENERY_EXPLICIT_FLAG_PREFIX)) {
            const name = f.slice(SCENERY_EXPLICIT_FLAG_PREFIX.length);
            if (name.length > 0) nextExplicit.add(name);
          }
        }
      }
      explicitScenery = nextExplicit;
    },
    onPasses(passes: readonly RenderPass[]): void {
      if (!gateEnabled || !Array.isArray(passes)) return;
      for (let i = 0; i < passes.length; i++) {
        const pass = passes[i];
        if (!pass || wrappedPasses.has(pass)) continue;
        if (!SCENERY_DEFAULT_FLAG_SET.has(pass.name)) continue;
        if (explicitScenery.has(pass.name)) continue;
        const origEncode = pass.encode;
        if (typeof origEncode !== 'function') continue;
        const passName = pass.name;
        pass.encode = function lowQualityGatedSceneryEncode(this: RenderPass, ctx: FrameContext) {
          if (gateEnabled && !explicitScenery.has(passName) && isLowQualitySceneryFrame(ctx)) {
            return;
          }
          return origEncode.call(this, ctx);
        };
        wrappedPasses.add(pass);
      }
    },
  };
}
