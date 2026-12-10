// WebMCP v10 capabilities & live session introspection (`arcward_get_session_capabilities`).
// Covers 100% (26/26) curated WASM worldgen generator discovery + deterministic 27+ fallback,
// O'Neill Option B 3L+3W safe-strip status, hosted `GET /health` commit metadata helper, and
// safe read-only introspection of bare-`/` traversal/craft/autopilot/share state.
import {
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  type RingEnds,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { listWorldGenerators } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { classifyWebMcpHabitatStrip, resolveWebMcpOptionBBands } from './habitat.ts';
import { normalizeOptionBStrips, resolveWebMcpHabitatClass } from './navigation-v4.ts';
import type {
  WebMcpGeneratorCapabilityProfile,
  WebMcpHostedHealthMetadata,
  WebMcpHostedHealthResult,
  WebMcpLauncherState,
  WebMcpLiveActivitySnapshot,
  WebMcpSessionCapabilitiesResponse,
} from './types.ts';

export const WEBMCP_HEALTH_TIMEOUT_MS = 2_500;
const MAX_HEALTH_TIMEOUT_MS = 5_000;
const COMMIT_SHA_RE = /^[a-f0-9]{7,40}$/i;
const SAFE_GITHUB_COMMIT_URL_RE =
  /^https:\/\/github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/commit\/[a-f0-9]{7,40}$/i;

export const BARE_ROOT_LAUNCHER_FLAGS = [
  'flight-autopilot',
  'craft',
  'digging',
  'world-markings',
  'building',
] as const;

/**
 * Curated capability profiles for all 26 built-in `@arcward/worldgen` generators
 * (every built-in generator ships with a deterministic WASM kernel + curated render flags).
 */
export const CURATED_WEBMCP_GENERATOR_PROFILES: Readonly<
  Record<string, Omit<WebMcpGeneratorCapabilityProfile, 'curated'>>
> = {
  'ring-v1': {
    id: 'ring-v1',
    archetype: 'classic-ringworld',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'arch-earthshine'],
    highlight: 'Classic sunlit ringworld continents, inland seas, and alpine belts.',
  },
  'oneill-habitat-v1': {
    id: 'oneill-habitat-v1',
    archetype: 'oneill-continuous',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'oneill-cylinder', 'endcap-veil'],
    highlight: 'Continuous 360° O’Neill cylinder interior with sunlit endcap bowls.',
  },
  'topopolis-v1': {
    id: 'topopolis-v1',
    archetype: 'oneill-continuous',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'oneill-cylinder', 'endcap-veil'],
    highlight: 'Continuous 360° O’Neill cylinder interior with sunlit endcap bowls.',
  },
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    archetype: 'oneill-option-b',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'oneill-cylinder', 'oneill-mirror-glint'],
    highlight: 'Classic O’Neill Option B 3L+3W alternating land valleys and glass star-windows.',
  },
  'archipelago-v1': {
    id: 'archipelago-v1',
    archetype: 'oceanic-islands',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'ocean-dolphins', 'lagoon-manta'],
    highlight: 'Volcanic island chains, turquoise shelves, and long coastal surf runs.',
  },
  'canyon-rift-v1': {
    id: 'canyon-rift-v1',
    archetype: 'arid-canyon',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canyon-swifts'],
    highlight: 'Deep tectonic trenches, layered mesas, and thermal soaring corridors.',
  },
  'alpine-fjord-v1': {
    id: 'alpine-fjord-v1',
    archetype: 'alpine-glacial',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'glacier-calving', 'diamond-dust'],
    highlight: 'Steep drowned glacial troughs, snow-crowned spires, and alpine lakes.',
  },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    archetype: 'cultivated-terraces',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'blossom-drift'],
    highlight: 'Stepped agricultural amphitheatres, irrigation basins, and blossom valleys.',
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    archetype: 'volcanic-basalt',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'volcanic-embers'],
    highlight: 'Collapsed magma bowls, crater lakes, and glowing cinder ridges.',
  },
  'coral-atoll-v1': {
    id: 'coral-atoll-v1',
    archetype: 'tropical-atoll',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'ocean-dolphins', 'lagoon-manta'],
    highlight: 'Ring-shaped reef lagoons, sand cays, and clear shallow reef shelves.',
  },
  'desert-dunes-v1': {
    id: 'desert-dunes-v1',
    archetype: 'erg-desert',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'salt-mirage'],
    highlight: 'Sweeping wind-sculpted star dunes, dry wadis, and oasis depressions.',
  },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    archetype: 'polar-icecap',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'glacier-calving', 'diamond-dust'],
    highlight: 'Vast ice domes, blue crevasse fields, and exposed nunatak peaks.',
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    archetype: 'impact-megastructure',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'arch-earthshine', 'canyon-swifts'],
    highlight: 'Towering impact-punch mountain ring rising high into thin air.',
  },
  'karst-towers-v1': {
    id: 'karst-towers-v1',
    archetype: 'karst-spires',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist', 'blossom-drift'],
    highlight: 'Vertical limestone pillars, mist-filled river valleys, and hidden sinkholes.',
  },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    archetype: 'alluvial-delta',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'coastal-surf'],
    highlight: 'Interlacing glacial-fed river channels, silt bars, and tidal floodplains.',
  },
  'mesa-buttes-v1': {
    id: 'mesa-buttes-v1',
    archetype: 'tableland-buttes',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canyon-swifts'],
    highlight: 'Flat-topped red-rock monoliths, stepped talus aprons, and wide desert flats.',
  },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    archetype: 'columnar-basalt',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'volcanic-embers', 'coastal-surf'],
    highlight: 'Hexagonal volcanic sea cliffs, terraced lava benches, and surf stacks.',
  },
  'salt-flats-v1': {
    id: 'salt-flats-v1',
    archetype: 'evaporite-playa',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'salt-mirage'],
    highlight: 'Mirror-flat hexagonal salt crusts, shallow brine pools, and distant rim haze.',
  },
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    archetype: 'montane-rainforest',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist', 'blossom-drift'],
    highlight: 'Moss-draped high ridges, cascading cloud waterfalls, and dense canopies.',
  },
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    archetype: 'eroded-badlands',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canyon-swifts'],
    highlight: 'Striped clay labyrinths, sculpted hoodoo spires, and sun-baked gullies.',
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    archetype: 'proglacial-lagoons',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'glacier-calving', 'diamond-dust'],
    highlight: 'Outwash sand plains, drifting icebergs, and turquoise meltwater basins.',
  },
  'sea-stacks-v1': {
    id: 'sea-stacks-v1',
    archetype: 'coastal-stacks',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'coastal-surf', 'kelp-forest'],
    highlight: 'Wave-carved coastal arches, sheer headlands, and offshore basalt pillars.',
  },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    archetype: 'subterranean-cenotes',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist'],
    highlight: 'Collapsed jungle sinkholes opening onto sunlit emerald underground pools.',
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    archetype: 'tidal-mangroves',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist', 'coastal-surf'],
    highlight: 'Tidal estuary labyrinths, root-bound islets, and misty coastal channels.',
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    archetype: 'volcanic-steppe',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'volcanic-embers'],
    highlight: 'Wind-scoured black glass plateaus, geothermal vents, and sweeping volcanic plains.',
  },
  'bioluminescent-fjords-v1': {
    id: 'bioluminescent-fjords-v1',
    archetype: 'bioluminescent-fjord',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'coastal-surf', 'kelp-forest'],
    highlight: 'Glowing nocturnal fjord coves, steep mossy walls, and luminous tidal shallows.',
  },
  'redwood-calderas-v1': {
    id: 'redwood-calderas-v1',
    archetype: 'giant-redwood-caldera',
    wasmAccelerated: true,
    recommendedRenderFlags: ['living-explore', 'canopy-mist', 'blossom-drift'],
    highlight: 'Ancient giant-redwood groves filling misty volcanic caldera bowls.',
  },
};

/** Prototype-safe check for whether `id` has a curated built-in generator capability profile. */
export function hasCuratedWebMcpGeneratorProfile(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const key = id.trim().toLowerCase();
  return key.length > 0 && Object.hasOwn(CURATED_WEBMCP_GENERATOR_PROFILES, key);
}

/**
 * Resolves a generator's curated capability profile (`26/26` built-ins) or returns a
 * deterministic neutral fallback for custom `27+` runtime-registered generators.
 */
export function resolveWebMcpGeneratorProfile(
  id: string | null | undefined,
): WebMcpGeneratorCapabilityProfile {
  const key = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (key.length > 0 && Object.hasOwn(CURATED_WEBMCP_GENERATOR_PROFILES, key)) {
    const curated = CURATED_WEBMCP_GENERATOR_PROFILES[key];
    if (curated) {
      return { ...curated, curated: true };
    }
  }
  const safeId = key || DEFAULT_WORLD_GENERATOR;
  return {
    id: safeId,
    archetype: 'custom-worldgen',
    wasmAccelerated: false,
    curated: false,
    recommendedRenderFlags: ['living-explore'],
    highlight: `Custom world generator (${safeId}) using deterministic fallback profile.`,
  };
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function safeStr(v: unknown, maxLen = 128): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strip C0/DEL control bytes from hosted health metadata.
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

/**
 * Strictly validates a hosted `GET /health` JSON payload (matching PR `#3699`
 * `apps/collector/src/routes/health.ts`). Returns `null` on malformed inputs.
 */
export function parseHostedHealthResponse(payload: unknown): WebMcpHostedHealthMetadata | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const rec = payload as Record<string, unknown>;
  const rawOk = own(rec, 'ok');
  if (typeof rawOk !== 'boolean') return null;
  const status = safeStr(own(rec, 'status'), 32);
  if (status !== 'ok' && status !== 'degraded') return null;
  const rawCommit = safeStr(own(rec, 'commit'), 64);
  const commit = rawCommit && COMMIT_SHA_RE.test(rawCommit) ? rawCommit.toLowerCase() : null;
  const rawShort = safeStr(own(rec, 'shortCommit'), 16);
  const shortCommit =
    rawShort && COMMIT_SHA_RE.test(rawShort)
      ? rawShort.toLowerCase()
      : commit
        ? commit.slice(0, 8)
        : null;
  const rawUrl = safeStr(own(rec, 'commitUrl'), 200);
  const commitUrl = rawUrl && SAFE_GITHUB_COMMIT_URL_RE.test(rawUrl) ? rawUrl : null;
  return {
    ok: rawOk,
    status,
    env: safeStr(own(rec, 'env'), 32),
    isolation: safeStr(own(rec, 'isolation'), 32),
    commit,
    shortCommit,
    commitUrl,
    branch: safeStr(own(rec, 'branch'), 96),
    builtAt: safeStr(own(rec, 'builtAt'), 64),
  };
}

export interface FetchHostedHealthOptions {
  readonly origin?: string | null;
  readonly fetchFn?: typeof fetch | null;
  readonly timeoutMs?: number;
}

/**
 * Fetches same-origin `GET /health` build & commit metadata safely (never throws, bounded timeout).
 */
export async function fetchHostedHealth(
  opts: FetchHostedHealthOptions = {},
): Promise<WebMcpHostedHealthResult> {
  const fetchFn =
    opts.fetchFn !== undefined
      ? opts.fetchFn
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : null;
  if (!fetchFn) {
    return { available: false, health: null, reason: 'fetch-unavailable' };
  }

  let url = '/health';
  if (typeof opts.origin === 'string' && opts.origin.trim().length > 0) {
    try {
      const parsed = new URL(opts.origin.trim());
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return { available: false, health: null, reason: 'invalid-origin' };
      }
      url = `${parsed.origin}/health`;
    } catch {
      return { available: false, health: null, reason: 'invalid-origin' };
    }
  }

  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs)
      ? Math.max(50, Math.min(MAX_HEALTH_TIMEOUT_MS, Math.floor(opts.timeoutMs)))
      : WEBMCP_HEALTH_TIMEOUT_MS;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    const res = await fetchFn(url, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) {
      return { available: false, health: null, reason: `http-${res.status}` };
    }
    const json: unknown = await res.json();
    const health = parseHostedHealthResponse(json);
    if (!health) {
      return { available: false, health: null, reason: 'invalid-payload' };
    }
    return { available: true, health, reason: null };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return { available: false, health: null, reason: isAbort ? 'timeout' : 'network-error' };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function parseFlagsFromSearch(search: string | null | undefined): readonly string[] {
  if (typeof search !== 'string' || search.length === 0) return [];
  try {
    const params = new URLSearchParams(search);
    const values = params.getAll('flags');
    if (values.length === 0) return [];
    const seen = new Set<string>();
    for (const raw of values) {
      for (const part of raw.split(',')) {
        const flag = part.trim().toLowerCase();
        if (flag.length > 0 && flag.length <= 48) seen.add(flag);
      }
    }
    return [...seen].sort();
  } catch {
    return [];
  }
}

function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  if (doc.body?.classList?.contains?.('aw-clean')) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      return doc.querySelector('.aw-ui.aw-clean') != null;
    } catch {
      return false;
    }
  }
  return false;
}

function readBareRootLaunchers(doc: Document | null | undefined): readonly WebMcpLauncherState[] {
  const canQuery = Boolean(doc && typeof doc.querySelector === 'function');
  return BARE_ROOT_LAUNCHER_FLAGS.map((flag) => {
    if (!canQuery || !doc) {
      return { flag, mounted: false, active: false };
    }
    try {
      const el = doc.querySelector(`[data-aw-launcher="${flag}"]`) as HTMLElement | null;
      if (!el) return { flag, mounted: false, active: false };
      const active =
        el.getAttribute?.('aria-pressed') === 'true' || el.getAttribute?.('data-active') === 'true';
      return { flag, mounted: true, active };
    } catch {
      return { flag, mounted: false, active: false };
    }
  });
}

function readShareCapabilities(
  doc: Document | null | undefined,
  win: Window | null | undefined,
  pathname: string,
): WebMcpSessionCapabilitiesResponse['share'] {
  const sharedWorldMode = /^\/w\/[^/?#]+/i.test(pathname);
  let barMounted = false;
  let screenshotControlMounted = false;
  let liveLocationControlMounted = false;
  let liveActive = false;

  if (doc && typeof doc.querySelector === 'function') {
    try {
      barMounted = doc.querySelector('.aw-p-share, .aw-share-bar, [data-aw-share-bar]') != null;
      const photoEl = doc.querySelector(
        '.aw-share-photo, [data-role="share-screenshot"], [data-aw-share-action="screenshot"]',
      );
      screenshotControlMounted = photoEl != null;
      const liveEl = doc.querySelector(
        '.aw-share-live, [data-role="share-live"], [data-aw-share-action="live"]',
      ) as HTMLElement | null;
      liveLocationControlMounted = liveEl != null;
      liveActive =
        liveEl?.getAttribute?.('aria-pressed') === 'true' ||
        liveEl?.getAttribute?.('data-live') === 'true';
    } catch {
      // Ignore minimal stub document errors.
    }
  }

  const nav =
    (win as unknown as { navigator?: { share?: unknown } } | undefined)?.navigator ??
    (typeof navigator !== 'undefined' ? (navigator as unknown as { share?: unknown }) : undefined);

  return {
    sharedWorldMode,
    barMounted,
    screenshotControlMounted,
    liveLocationControlMounted,
    liveActive,
    canNativeShare: typeof nav?.share === 'function',
  };
}

export interface InspectWebMcpCapabilitiesOptions {
  readonly app: Pick<App, 'spec' | 'address' | 'readLiveView' | 'readCurrentView'>;
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly liveActivity?: WebMcpLiveActivitySnapshot | null;
  readonly includeHealth?: boolean;
  readonly fetchFn?: typeof fetch | null;
}

/**
 * Pure, read-only session capability inspector for WebMCP v10 (`arcward_get_session_capabilities`).
 */
export async function inspectWebMcpSessionCapabilities(
  opts: InspectWebMcpCapabilitiesOptions,
): Promise<WebMcpSessionCapabilitiesResponse> {
  const spec: RingSpec | null = opts.app?.spec ?? null;
  let view: { readonly pos?: RingPos } | null = null;
  try {
    view = opts.app?.readLiveView?.() ?? null;
  } catch {
    view = null;
  }
  if (!view) {
    try {
      view = opts.app?.readCurrentView?.() ?? null;
    } catch {
      view = null;
    }
  }
  const pos: RingPos = view?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };

  const registered = listWorldGenerators();
  const curatedProfileCount = Object.keys(CURATED_WEBMCP_GENERATOR_PROFILES).length;
  const allRegisteredCurated = registered.every((g) => hasCuratedWebMcpGeneratorProfile(g.id));
  const wasmAcceleratedCount = registered.filter(
    (g) => resolveWebMcpGeneratorProfile(g.id).wasmAccelerated,
  ).length;

  const activeGenId = spec?.generator ?? DEFAULT_WORLD_GENERATOR;
  const activeGenerator = resolveWebMcpGeneratorProfile(activeGenId);
  const ends: RingEnds = spec?.ends ?? DEFAULT_RING_ENDS;
  const effectiveBands = spec ? resolveWebMcpOptionBBands(spec) : 1;
  const strips = spec
    ? normalizeOptionBStrips(spec)
    : { stripCount: 1, landStripCount: 1, windowStripCount: 0 };
  const stripClass = spec
    ? classifyWebMcpHabitatStrip(spec, pos)
    : { stripStatus: 'continuous' as const, stripIndex: 0, windowPairCount: 0 };
  const isOptionB = ends === 'caps' && strips.windowStripCount > 0;

  const loc = opts.win?.location ?? (typeof location !== 'undefined' ? location : undefined);
  const pathname = typeof loc?.pathname === 'string' ? loc.pathname : '';
  const search = typeof loc?.search === 'string' ? loc.search : '';
  const origin = typeof loc?.origin === 'string' ? loc.origin : '';
  const activeFlags = parseFlagsFromSearch(search);

  const hostedHealth: WebMcpHostedHealthResult = opts.includeHealth
    ? await fetchHostedHealth({
        origin: origin && origin !== 'null' ? origin : undefined,
        ...(opts.fetchFn !== undefined ? { fetchFn: opts.fetchFn } : {}),
      })
    : { available: false, health: null, reason: 'not-requested' };

  const launchers = readBareRootLaunchers(opts.doc);
  const share = readShareCapabilities(opts.doc, opts.win, pathname);

  return {
    ringKey: opts.app?.address?.ring ?? '',
    pathname,
    activeFlags,
    cleanView: isCleanViewActive(opts.doc),
    worldgen: {
      registeredGeneratorsCount: registered.length,
      curatedProfileCount,
      allRegisteredCurated,
      wasmAcceleratedCount,
      activeGenerator,
    },
    optionB: {
      habitatClass: spec ? resolveWebMcpHabitatClass(spec) : 'Ringworld',
      ends,
      bands: effectiveBands,
      isOptionB,
      stripStatus: stripClass.stripStatus,
      stripIndex: stripClass.stripIndex,
      landStripCount: strips.landStripCount,
      windowStripCount: strips.windowStripCount,
      avoidWindowStripsRecommended: isOptionB,
    },
    traversal: {
      altitudeM: Math.round((Number.isFinite(pos.h) ? pos.h : 0) * 10) / 10,
      flightRegime: opts.liveActivity?.flight?.regime ?? null,
      transitPhase: opts.liveActivity?.transit?.phase ?? null,
      autopilotActive: launchers.some((l) => l.flag === 'flight-autopilot' && l.active),
      craftActive:
        launchers.some((l) => l.flag === 'craft' && l.active) || opts.liveActivity?.flight != null,
    },
    launchers,
    share,
    hostedHealth,
  };
}
