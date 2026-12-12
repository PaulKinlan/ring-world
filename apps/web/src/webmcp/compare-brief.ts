// WebMCP v5 pure helpers for the 14th (`arcward_compare_generators`) and 15th
// (`arcward_get_expedition_brief`) in-browser agent tools (`?flags=webmcp`).
// Zero DOM / WebGPU dependencies; full parity with Remote MCP v6 (`compare_world_generators`
// and `arcward://world/{ringKey}/expedition-brief`).
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingEnds,
  type RingOverrides,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldGeneratorId,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt, listWorldGenerators, ringContext } from '@arcward/worldgen';
import type { App } from '../app.ts';
import { classifyWebMcpHabitatStrip, safeWebMcpAbsS } from './habitat.ts';
import { normalizeOptionBStrips, resolveWebMcpHabitatClass } from './navigation-v4.ts';
import type {
  WebMcpCompareGeneratorsItem,
  WebMcpCompareGeneratorsResponse,
  WebMcpExpeditionBriefLandStrip,
  WebMcpExpeditionBriefResponse,
} from './types.ts';

export const WEBMCP_MAX_COMPARE_GENERATORS = 6;
const SAMPLE_GRID_S = 8;
const SAMPLE_GRID_U = 8;
const LAUNCH_BASE_URL = 'https://arcward.app';

const DEFAULT_RIM_IDS = [
  'ring-v1',
  'alpine-fjord-v1',
  'desert-dunes-v1',
  'volcanic-caldera-v1',
] as const;

const DEFAULT_CAPS_IDS = [
  'oneill-banded-v1',
  'oneill-habitat-v1',
  'alpine-fjord-v1',
  'coral-atoll-v1',
] as const;

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function round3(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 1_000) / 1_000 : 0;
}

function posFromAbsS(spec: Readonly<RingSpec>, absS: number, u: number, h: number): RingPos {
  const safeC = Math.max(TILE_BASE_M, spec.circumferenceM);
  const tilesPerRing = Math.max(1, Math.floor(safeC / TILE_BASE_M));
  const wrapped = floorMod(absS, safeC);
  const rawTile = Math.floor(wrapped / TILE_BASE_M);
  const ts0 = floorMod(rawTile, tilesPerRing);
  const s = round1(wrapped - rawTile * TILE_BASE_M);
  return { ts0, s, u: round1(u), h: round1(h) };
}

function snapOffOptionBWindow(spec: Readonly<RingSpec>, pos: Readonly<RingPos>): RingPos {
  const classified = classifyWebMcpHabitatStrip(spec, pos);
  if (classified.stripStatus !== 'window') {
    return { ts0: pos.ts0, s: round1(pos.s), u: round1(pos.u), h: round1(pos.h) };
  }
  const strips = normalizeOptionBStrips(spec);
  const stripWidthM = spec.circumferenceM / Math.max(1, strips.stripCount);
  const absS = safeWebMcpAbsS(pos, spec.circumferenceM);
  const rawIndex = Math.floor(absS / stripWidthM);
  // Window strips have odd indices; snap to the center of the nearest even Land Strip.
  const targetLandIndex = floorMod(rawIndex - 1, strips.stripCount);
  const safeAbsS = (targetLandIndex + 0.5) * stripWidthM;
  return posFromAbsS(spec, safeAbsS, pos.u, pos.h);
}

const CYLINDER_KEY_PRESETS: Readonly<Record<string, RingOverrides>> = {
  'closed-cylinder': cylinderPresets.closedCylinder,
  'island-three': cylinderPresets.islandThree,
  islandthree: cylinderPresets.islandThree,
  'banded-cylinder': cylinderPresets.bandedCylinder,
  'island-three-banded': cylinderPresets.islandThreeBanded,
  'islandthree-banded': cylinderPresets.islandThreeBanded,
  'deep-cylinder': cylinderPresets.deepCylinder,
  rama: cylinderPresets.rama,
  topopolis: cylinderPresets.topopolis,
  'heavens-river': cylinderPresets.heavensRiver,
  heavensriver: cylinderPresets.heavensRiver,
};

function resolveCylinderPresetOverridesForKey(rawKey: string): RingOverrides | undefined {
  const key = rawKey.trim().toLowerCase();
  if (Object.hasOwn(CYLINDER_KEY_PRESETS, key)) return CYLINDER_KEY_PRESETS[key];
  return undefined;
}

function resolveCylinderPresetIdForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'radiusM' | 'widthM' | 'generator'>,
  bandsOverride?: number,
): string {
  const bands =
    bandsOverride !== undefined && Number.isFinite(bandsOverride)
      ? Math.floor(bandsOverride)
      : typeof spec.bands === 'number' && Number.isFinite(spec.bands)
        ? Math.floor(spec.bands)
        : DEFAULT_RING_BANDS;
  const genLower = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (
    spec.radiusM >= 50_000 ||
    spec.widthM >= 200_000 ||
    (genLower === 'topopolis-v1' && spec.radiusM >= 6_000)
  ) {
    return 'topopolis';
  }
  if (spec.radiusM >= 6_000 || spec.widthM >= 45_000) {
    return 'deep-cylinder';
  }
  if (bands >= 2 || genLower === 'oneill-banded-v1') {
    return 'banded-cylinder';
  }
  return 'closed-cylinder';
}

function buildCylinderOverridesForWebMcp(
  keyPreset: RingOverrides | undefined,
  matchingActiveSpec: Readonly<RingSpec> | undefined,
  generatorId: WorldGeneratorId,
  bands: number,
): RingOverrides {
  const base: RingOverrides =
    matchingActiveSpec?.ends === 'caps'
      ? {
          ringClass: matchingActiveSpec.ringClass,
          radiusM: matchingActiveSpec.radiusM,
          widthM: matchingActiveSpec.widthM,
          gravityG: matchingActiveSpec.gravityG,
          light: matchingActiveSpec.light.kind,
          oceanFraction: matchingActiveSpec.oceanFraction,
        }
      : keyPreset?.ends === 'caps'
        ? keyPreset
        : generatorId === 'topopolis-v1'
          ? cylinderPresets.topopolis
          : cylinderPresets.closedCylinder;
  return {
    ...base,
    ends: 'caps',
    bands,
    generator: generatorId,
  };
}

function buildLaunchUrl(
  ringKey: string,
  spec: Pick<RingSpec, 'ends' | 'bands' | 'radiusM' | 'widthM' | 'generator'>,
  bands: number,
): string {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const flags = ['living-explore', ...(ends === 'caps' ? ['oneill-cylinder'] : [])];
  const params = new URLSearchParams();
  if (ends === 'caps') {
    params.set('ends', 'caps');
    params.set('cylinder', resolveCylinderPresetIdForSpec(spec, bands));
    if (bands >= 2) params.set('bands', String(bands));
  }
  if (genId !== DEFAULT_WORLD_GENERATOR) params.set('gen', genId);
  params.set('flags', flags.join(','));
  return `${LAUNCH_BASE_URL}/r/${encodeURIComponent(ringKey)}?${params.toString()}`;
}

export interface WebMcpCompareGeneratorsInput {
  readonly generators?: readonly string[];
  readonly ringKey?: string;
  readonly ends?: RingEnds;
  readonly bands?: number;
}

export type WebMcpCompareGeneratorsOutcome =
  | { readonly ok: true; readonly result: WebMcpCompareGeneratorsResponse }
  | { readonly ok: false; readonly error: string };

/**
 * Pure helper for the 14th WebMCP tool (`arcward_compare_generators`): compares up to 6
 * live `@arcward/worldgen` generators side-by-side (`minH`, `maxH`, `meanH`, `reliefM`,
 * `landFraction`/`waterFraction`, Option B ground-safe `safePos`, and `launchUrl`).
 */
export function compareWebMcpGenerators(
  input: Readonly<WebMcpCompareGeneratorsInput> = {},
  activeSpec?: Readonly<RingSpec> | null,
  activeRingKey?: string,
): WebMcpCompareGeneratorsOutcome {
  const catalog = listWorldGenerators();
  const byId = new Map(catalog.map((g) => [g.id, g]));

  const requestedEnds = input.ends ?? null;
  const requestedBands =
    input.bands !== undefined ? Math.max(1, Math.min(12, Math.floor(input.bands))) : null;

  const explicitRingKey = input.ringKey?.trim() || undefined;
  const isSingleTopopolis =
    input.generators?.length === 1 && input.generators[0]?.trim() === 'topopolis-v1';
  const fallbackRing =
    activeRingKey?.trim() ||
    (isSingleTopopolis
      ? 'topopolis'
      : requestedEnds === 'caps' || activeSpec?.ends === 'caps'
        ? 'island-three-banded'
        : 'amber-hollow');
  const ringKey = explicitRingKey ?? fallbackRing;
  const keyPreset = resolveCylinderPresetOverridesForKey(ringKey);
  const matchingActiveSpec =
    activeSpec &&
    (!explicitRingKey || explicitRingKey.toLowerCase() === activeRingKey?.trim().toLowerCase())
      ? activeSpec
      : undefined;

  let targetIds: string[];
  if (input.generators !== undefined) {
    if (input.generators.length === 0 || input.generators.length > WEBMCP_MAX_COMPARE_GENERATORS) {
      return {
        ok: false,
        error: `generators must contain between 1 and ${WEBMCP_MAX_COMPARE_GENERATORS} generator IDs.`,
      };
    }
    const seen = new Set<string>();
    targetIds = [];
    for (const rawId of input.generators) {
      const id = rawId.trim();
      if (!byId.has(id)) {
        return {
          ok: false,
          error: `Unknown world generator "${id}" (registered: ${catalog.map((g) => g.id).join(', ')}).`,
        };
      }
      if (!seen.has(id)) {
        seen.add(id);
        targetIds.push(id);
      }
    }
  } else {
    const defaultEnds =
      requestedEnds ?? matchingActiveSpec?.ends ?? keyPreset?.ends ?? DEFAULT_RING_ENDS;
    const preferred = defaultEnds === 'caps' ? DEFAULT_CAPS_IDS : DEFAULT_RIM_IDS;
    const picked = preferred.filter((id) => byId.has(id));
    targetIds =
      picked.length > 0
        ? [...picked]
        : catalog
            .filter((g) => !requestedEnds || g.supportsEnds.includes(requestedEnds))
            .slice(0, 4)
            .map((g) => g.id);
  }

  const comparisons: WebMcpCompareGeneratorsItem[] = [];

  for (const genId of targetIds) {
    const entry = byId.get(genId);
    if (!entry) continue;

    const presetEnds = matchingActiveSpec?.ends ?? keyPreset?.ends;
    const effectiveEnds: RingEnds =
      requestedEnds ??
      (presetEnds && entry.supportsEnds.includes(presetEnds)
        ? presetEnds
        : (entry.supportsEnds[0] ?? DEFAULT_RING_ENDS));

    if (!entry.supportsEnds.includes(effectiveEnds)) {
      return {
        ok: false,
        error: `Generator "${entry.id}" does not support ends="${effectiveEnds}" (supported: ${entry.supportsEnds.join(', ')}).`,
      };
    }

    const isBandedGen = entry.id.includes('banded') || /band|window/i.test(entry.summary);
    const presetBands =
      matchingActiveSpec?.ends === 'caps' && (matchingActiveSpec.bands ?? 1) >= 2
        ? Math.floor(matchingActiveSpec.bands as number)
        : !matchingActiveSpec && keyPreset?.ends === 'caps' && (keyPreset.bands ?? 1) >= 2
          ? Math.floor(keyPreset.bands as number)
          : undefined;
    const bands =
      effectiveEnds === 'caps'
        ? (requestedBands ?? presetBands ?? (isBandedGen ? 6 : DEFAULT_RING_BANDS))
        : DEFAULT_RING_BANDS;

    const overrides: RingOverrides =
      effectiveEnds === 'caps'
        ? buildCylinderOverridesForWebMcp(
            keyPreset,
            matchingActiveSpec,
            entry.id as WorldGeneratorId,
            bands,
          )
        : {
            ends: 'rim',
            bands: DEFAULT_RING_BANDS,
            generator: entry.id as WorldGeneratorId,
          };

    const { spec } = ringSpecFromName(ringKey, overrides);
    const ctx = ringContext(spec);
    const tilesPerRing = Math.max(1, Math.floor(spec.circumferenceM / TILE_BASE_M));
    const halfSampleW = spec.widthM * 0.35;

    let minH = Number.POSITIVE_INFINITY;
    let maxH = Number.NEGATIVE_INFINITY;
    let sumH = 0;
    let waterCount = 0;
    let sampleCount = 0;
    let bestLandPos: RingPos | null = null;
    let bestLandScore = Number.NEGATIVE_INFINITY;

    for (let si = 0; si < SAMPLE_GRID_S; si++) {
      const absS = ((si + 0.5) / SAMPLE_GRID_S) * spec.circumferenceM;
      const rawTile = Math.floor(absS / TILE_BASE_M);
      const ts0 = floorMod(rawTile, tilesPerRing);
      const s = absS - rawTile * TILE_BASE_M;
      for (let ui = 0; ui < SAMPLE_GRID_U; ui++) {
        const fracU = (ui + 0.5) / SAMPLE_GRID_U;
        const u = (fracU * 2 - 1) * halfSampleW;
        const h = heightAt(ctx, ts0, s, u);
        if (!Number.isFinite(h)) continue;
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        sumH += h;
        if (h <= 0) waterCount += 1;
        sampleCount += 1;

        const candidate: RingPos = { ts0, s: round1(s), u: round1(u), h: round1(Math.max(0, h)) };
        const strip = classifyWebMcpHabitatStrip(spec, candidate);
        if (strip.stripStatus !== 'window') {
          const score = (h > 0 ? 1_000 : -1_000) - Math.abs(h - 60) - Math.abs(u) * 0.01;
          if (score > bestLandScore) {
            bestLandScore = score;
            bestLandPos = candidate;
          }
        }
      }
    }

    const snapped = snapOffOptionBWindow(spec, bestLandPos ?? { ts0: 0, s: 16, u: 0, h: 0 });
    const safeTerrainH = heightAt(ctx, snapped.ts0, snapped.s, snapped.u);
    const safePos: RingPos = {
      ts0: snapped.ts0,
      s: round1(snapped.s),
      u: round1(snapped.u),
      h: round1(Number.isFinite(safeTerrainH) ? Math.max(0, safeTerrainH) + 2 : 2),
    };
    const finalStrip = classifyWebMcpHabitatStrip(spec, safePos);
    const safeMinH = sampleCount > 0 ? round1(minH) : 0;
    const safeMaxH = sampleCount > 0 ? round1(maxH) : 0;
    const waterFraction = sampleCount > 0 ? round3(waterCount / sampleCount) : 0;
    const landFraction = round3(Math.max(0, 1 - waterFraction));

    comparisons.push({
      id: entry.id,
      label: entry.label,
      summary: entry.summary,
      ends: effectiveEnds,
      bands,
      supportsEnds: [...entry.supportsEnds],
      sampleCount,
      minH: safeMinH,
      maxH: safeMaxH,
      meanH: sampleCount > 0 ? round1(sumH / sampleCount) : 0,
      reliefM: round1(Math.max(0, safeMaxH - safeMinH)),
      landFraction,
      waterFraction,
      safePos,
      stripStatus: finalStrip.stripStatus,
      optionBSafe: finalStrip.stripStatus !== 'window',
      launchUrl: buildLaunchUrl(ringKey, spec, bands),
    });
  }

  return {
    ok: true,
    result: {
      ringKey,
      requestedEnds,
      requestedBands,
      count: comparisons.length,
      comparisons,
    },
  };
}

/**
 * Pure helper for the 15th WebMCP tool (`arcward_get_expedition_brief`): synthesizes a concise
 * structured JSON + 1-page Markdown field briefing of the live active world in-browser.
 */
export function buildWebMcpExpeditionBrief(
  spec: Readonly<RingSpec>,
  app: Pick<App, 'address' | 'readLiveView' | 'readCurrentView'>,
  sampleGroundH?: (ts0: number, s: number, u: number) => number,
): WebMcpExpeditionBriefResponse {
  const ring = app.address?.ring ?? spec.name;
  const live = app.readLiveView?.() ?? app.readCurrentView?.() ?? null;
  const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const bands =
    typeof spec.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 1
      ? Math.floor(spec.bands)
      : DEFAULT_RING_BANDS;
  const generatorId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const genEntry = listWorldGenerators().find((g) => g.id === generatorId);
  const habitatClass = resolveWebMcpHabitatClass(spec);
  const strips = normalizeOptionBStrips(spec);
  const isOptionB = ends === 'caps' && strips.windowStripCount > 0;
  const currentStrip = classifyWebMcpHabitatStrip(spec, pos);

  const landStrips: WebMcpExpeditionBriefLandStrip[] = [];
  if (isOptionB) {
    const stripWidthM = spec.circumferenceM / strips.stripCount;
    for (let i = 0; i < strips.landStripCount; i++) {
      const centerS = (i * 2 + 0.5) * stripWidthM;
      const basePos = posFromAbsS(spec, centerS, 0, 0);
      const sampled = sampleGroundH?.(basePos.ts0, basePos.s, basePos.u);
      const h =
        sampled !== undefined && Number.isFinite(sampled) ? round1(Math.max(0, sampled) + 2) : 2;
      landStrips.push({
        stripNumber: i + 1,
        landStripIndex: i,
        pos: { ts0: basePos.ts0, s: basePos.s, u: basePos.u, h },
      });
    }
  }

  const suggestedCalls = [
    {
      tool: 'arcward_observe_surroundings',
      args: { radiusM: 500 },
    },
    {
      tool: 'arcward_plan_route',
      args: {
        bearingDeg: 45,
        distM: 600,
        steps: 10,
        avoidWindowStrips: isOptionB,
      },
    },
    ...(isOptionB
      ? [
          {
            tool: 'arcward_navigate_habitat',
            args: { landStripIndex: 0, mode: 'walk', avoidWindowStrips: true },
          },
        ]
      : []),
  ];

  const absS = round1(safeWebMcpAbsS(pos, spec.circumferenceM));
  const lines: string[] = [
    `# Arcward In-Browser Expedition Brief — \`${ring}\``,
    '',
    `- **Habitat Class:** ${habitatClass} (\`ends: "${ends}"\`, \`bands: ${bands}\`, normalized \`${strips.landStripCount}L+${strips.windowStripCount}W\`)`,
    `- **Geometry:** \`R = ${round1(spec.radiusM)} m\`, \`W = ${round1(spec.widthM)} m\`, \`C = ${round1(spec.circumferenceM)} m\`, surface \`${round3(spec.gravityG)} g\``,
    `- **Generator:** \`${generatorId}\`${genEntry ? ` — **${genEntry.label}**: ${genEntry.summary}` : ''}`,
    `- **Current Pose:** \`s = ${absS} m\` (\`ts0=${pos.ts0}, s=${round1(pos.s)}\`), \`u = ${round1(pos.u)} m\`, \`h = ${round1(pos.h)} m\` (\`stripStatus: "${currentStrip.stripStatus}"\`)`,
  ];

  if (isOptionB) {
    lines.push(
      '',
      '## Option B Land Strips (pass `avoidWindowStrips: true` on ground routes)',
      ...landStrips.map(
        (ls) =>
          `- **Land Strip ${ls.stripNumber}/${strips.landStripCount}** (\`landStripIndex: ${ls.landStripIndex}\`): \`{ "ts0": ${ls.pos.ts0}, "s": ${ls.pos.s}, "u": ${ls.pos.u}, "h": ${ls.pos.h} }\``,
      ),
    );
  }

  lines.push(
    '',
    '## Suggested Next WebMCP Calls',
    ...suggestedCalls.map((c) => `- \`${c.tool}(${JSON.stringify(c.args)})\``),
  );

  return {
    ring,
    habitatClass,
    ends,
    bands,
    normalizedStripCount: strips.stripCount,
    landStripCount: strips.landStripCount,
    windowStripCount: strips.windowStripCount,
    generator: {
      id: generatorId,
      label: genEntry?.label ?? generatorId,
      summary: genEntry?.summary ?? '',
    },
    currentPos: {
      ts0: pos.ts0,
      s: round1(pos.s),
      u: round1(pos.u),
      h: round1(pos.h),
    },
    currentAbsSM: absS,
    currentStripStatus: currentStrip.stripStatus,
    currentStripIndex: currentStrip.stripIndex,
    avoidWindowStripsRecommended: isOptionB,
    landStrips,
    suggestedCalls,
    briefMarkdown: lines.join('\n'),
  };
}
