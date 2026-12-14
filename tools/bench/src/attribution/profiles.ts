import type { AttributionFeatureProfile } from './types.ts';

/**
 * Curated default-on feature profiles derived from `apps/web/src/skeleton/default-flags.ts`
 * and `apps/web/src/flags/*.ts` (without crossing Layer-8 import boundaries).
 */
export const FEATURE_ATTRIBUTION_PROFILES: Readonly<Record<string, AttributionFeatureProfile>> = {
  'caves-lighting': {
    feature: 'caves-lighting',
    label: 'Caves Lighting',
    onFlags: ['caves-lighting'],
    offFlags: ['no-caves-lighting'],
    coupledDependencies: ['underground-caves'],
    coupledNotes:
      'Implies `underground-caves`; on High, draws starwell skylight shafts, SDF probing, and headlamp coalesced into terrain/lighting (`?q=low` drops it via dropOnLowStart).',
    activeSceneId: 'great-noon-walk',
    dormantSceneId: 'orbital-sunset-pan',
    tierSupport: { high: true, low: false },
    expectedPassMetrics: ['gpu.caves_lighting'],
    expectedCoalescedNames: ['caves_lighting', 'caves-lighting'],
    expectedCpuOrWorkerMetrics: ['render.caves_lighting'],
    evidenceNotes:
      '#5833 / #5957 (~0.493 ms coalesced, ~0.331 ms half-res on Apple Metal 3); feeds #5982 & #5991.',
  },
  weather: {
    feature: 'weather',
    label: 'Synoptic Weather & Precip',
    onFlags: ['weather'],
    offFlags: ['no-weather'],
    coupledDependencies: ['weather-precip', 'weather-coupled'],
    coupledNotes:
      'Bundles synoptic weather telemetry HUD, worker weather port, precipitation (`weather-precip`), and weather-coupled atmosphere modulation; skipped on Low starts.',
    activeSceneId: 'stormy-sea',
    dormantSceneId: 'orbital-sunset-pan',
    tierSupport: { high: true, low: false },
    expectedPassMetrics: ['gpu.weather', 'gpu.weather_precip'],
    expectedCoalescedNames: ['weather', 'weather_precip'],
    expectedCpuOrWorkerMetrics: ['render.weather', 'weather_terminator.web.phase'],
    evidenceNotes: 'M3 Living Ring graduation (#5833, #5982).',
  },
  fauna: {
    feature: 'fauna',
    label: 'Living Fauna',
    onFlags: ['fauna'],
    offFlags: ['no-fauna'],
    coupledDependencies: ['ecology'],
    coupledNotes:
      'Coupled with `ecology` habitat placement in sim & instanced wildlife rendering; off on Low quality starts.',
    activeSceneId: 'great-forest-walk',
    dormantSceneId: 'orbital-sunset-pan',
    tierSupport: { high: true, low: false },
    expectedPassMetrics: ['gpu.fauna', 'gpu.wildlife'],
    expectedCoalescedNames: ['fauna', 'wildlife'],
    expectedCpuOrWorkerMetrics: ['render.fauna', 'web.fauna.start'],
    evidenceNotes: 'M3 Living Ring fauna density attribution (#5581, #5582, #5982).',
  },
  'atmo-hifi': {
    feature: 'atmo-hifi',
    label: 'Hillaire High-Fi Atmosphere',
    onFlags: ['atmo-hifi'],
    offFlags: ['no-atmo-hifi'],
    coupledDependencies: ['render-sky', 'render-atmosphere'],
    coupledNotes:
      'Bundle swap: disabling `atmo-hifi` automatically restores legacy M1 `render-sky` + `render-atmosphere` fallback passes (`wire.ts`); delta reflects net replacement cost, not zero removal.',
    activeSceneId: 'great-dusk-climb',
    dormantSceneId: 'small-ring-arch',
    tierSupport: { high: true, low: true },
    expectedPassMetrics: ['gpu.atmo_hifi'],
    expectedCoalescedNames: ['atmo_hifi'],
    expectedCpuOrWorkerMetrics: ['render.atmo_hifi'],
    evidenceNotes: 'Active M1.5 atmosphere vs legacy M1 sky/atmosphere fallback.',
  },
  'render-shadows': {
    feature: 'render-shadows',
    label: 'Terrain & Feature Shadows',
    onFlags: ['render-shadows'],
    offFlags: ['no-render-shadows'],
    coupledDependencies: [],
    coupledNotes: 'Isolated render pass (shadows depth cascade & PCF sampling on terrain/models).',
    activeSceneId: 'great-noon-walk',
    dormantSceneId: 'orbital-sunset-pan',
    tierSupport: { high: true, low: true },
    expectedPassMetrics: ['gpu.shadows'],
    expectedCoalescedNames: ['shadows'],
    expectedCpuOrWorkerMetrics: ['render.shadows', 'render.encode'],
    evidenceNotes: 'Shadow cascade GPU + encode attribution (#5982).',
  },
  'render-water': {
    feature: 'render-water',
    label: 'Water Surface & Caustics',
    onFlags: ['render-water'],
    offFlags: ['no-render-water'],
    coupledDependencies: ['render-reflections', 'render-waterfalls'],
    coupledNotes:
      'River/sea water surface; `render-reflections` and `render-waterfalls` read or composite water height/surface buffers.',
    activeSceneId: 'river-noon',
    dormantSceneId: 'great-dusk-climb',
    tierSupport: { high: true, low: true },
    expectedPassMetrics: ['gpu.water'],
    expectedCoalescedNames: ['water'],
    expectedCpuOrWorkerMetrics: ['render.water', 'render.encode'],
    evidenceNotes: 'Water pass attribution on water-heavy scene vs dry climb.',
  },
  taa: {
    feature: 'taa',
    label: 'Temporal Anti-Aliasing (TAA)',
    onFlags: ['taa'],
    offFlags: ['no-taa'],
    coupledDependencies: ['render-post'],
    coupledNotes: 'Temporal resolve feeding `render-post` tone mapping.',
    activeSceneId: 'great-forest-walk',
    dormantSceneId: 'small-ring-arch',
    tierSupport: { high: true, low: true },
    expectedPassMetrics: ['gpu.taa'],
    expectedCoalescedNames: ['taa'],
    expectedCpuOrWorkerMetrics: ['render.taa', 'render.encode'],
    evidenceNotes: 'Temporal reprojection full-screen pass cost.',
  },
};

export const ATTRIBUTION_MATRICES: Readonly<Record<string, readonly string[]>> = {
  'living-ring': ['caves-lighting', 'weather', 'fauna'],
  graphics: [
    'caves-lighting',
    'weather',
    'fauna',
    'atmo-hifi',
    'render-shadows',
    'render-water',
    'taa',
  ],
};

const SAFE_FLAG_RE = /^[a-z0-9-]+$/;

export interface ResolveProfileOverrides {
  readonly activeSceneId?: string;
  readonly dormantSceneId?: string;
  readonly onFlags?: readonly string[];
  readonly offFlags?: readonly string[];
}

export function resolveFeatureProfile(
  feature: string,
  overrides: ResolveProfileOverrides = {},
): AttributionFeatureProfile {
  const key = feature.trim();
  if (!key || !SAFE_FLAG_RE.test(key)) {
    throw new Error(`Invalid feature flag name "${feature}": expected lowercase [a-z0-9-]`);
  }
  const base = Object.hasOwn(FEATURE_ATTRIBUTION_PROFILES, key)
    ? FEATURE_ATTRIBUTION_PROFILES[key]
    : undefined;
  if (base) {
    return {
      ...base,
      ...(overrides.activeSceneId ? { activeSceneId: overrides.activeSceneId } : {}),
      ...(overrides.dormantSceneId ? { dormantSceneId: overrides.dormantSceneId } : {}),
      ...(overrides.onFlags && overrides.onFlags.length > 0 ? { onFlags: overrides.onFlags } : {}),
      ...(overrides.offFlags && overrides.offFlags.length > 0
        ? { offFlags: overrides.offFlags }
        : {}),
    };
  }
  const slug = key.replace(/-/g, '_');
  return {
    feature: key,
    label: key,
    onFlags: overrides.onFlags && overrides.onFlags.length > 0 ? overrides.onFlags : [key],
    offFlags:
      overrides.offFlags && overrides.offFlags.length > 0 ? overrides.offFlags : [`no-${key}`],
    coupledDependencies: [],
    coupledNotes:
      'Custom feature flag profile; inspect observed flags and pass delta for coupled side-effects.',
    activeSceneId: overrides.activeSceneId ?? 'great-noon-walk',
    dormantSceneId: overrides.dormantSceneId ?? 'orbital-sunset-pan',
    tierSupport: { high: true, low: true },
    expectedPassMetrics: [`gpu.${slug}`, `gpu.${key}`],
    expectedCoalescedNames: [slug, key],
    expectedCpuOrWorkerMetrics: [`render.${slug}`, `render.${key}`, 'render.encode'],
    evidenceNotes: 'Custom attribution pair (#5993).',
  };
}

export function resolveFeatureMatrix(spec: string): string[] {
  const trimmed = spec.trim();
  if (!trimmed) {
    throw new Error('--matrix requires a preset name or comma-separated feature list');
  }
  if (Object.hasOwn(ATTRIBUTION_MATRICES, trimmed)) {
    return [...(ATTRIBUTION_MATRICES[trimmed] as readonly string[])];
  }
  const list = [
    ...new Set(
      trimmed
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (list.length === 0) {
    throw new Error(`--matrix "${spec}" produced an empty feature list`);
  }
  for (const f of list) {
    if (!SAFE_FLAG_RE.test(f)) {
      throw new Error(`Invalid feature name "${f}" in --matrix`);
    }
  }
  return list;
}

export function buildAttributionRerunCommand(opts: {
  readonly feature?: string;
  readonly matrix?: string | null;
  readonly sceneId?: string;
  readonly dormantSceneId?: string;
  readonly quality?: 'low' | 'high';
  readonly pairs?: number;
  readonly durationS?: number;
  readonly headless?: boolean;
}): string {
  const parts = ['pnpm --filter @arcward/tool-bench bench:attribution'];
  if (opts.matrix) parts.push(`--matrix ${opts.matrix}`);
  else if (opts.feature) parts.push(`--feature ${opts.feature}`);
  if (opts.sceneId) parts.push(`--scene ${opts.sceneId}`);
  if (opts.dormantSceneId) parts.push(`--dormant-scene ${opts.dormantSceneId}`);
  if (opts.quality) parts.push(`--quality ${opts.quality}`);
  if (opts.pairs !== undefined) parts.push(`--pairs ${opts.pairs}`);
  if (opts.durationS !== undefined) parts.push(`--duration ${opts.durationS}`);
  if (opts.headless === false) parts.push('--headed');
  return parts.join(' ');
}
