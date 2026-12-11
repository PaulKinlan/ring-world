// Remote Headless MCP v6 pure-CPU biome comparator (`compare_world_generators`) and
// 1-page LLM-ready expedition field briefing (`arcward://world/{ringKey}/expedition-brief`).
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
import type { Env } from '../env.ts';
import {
  classifyHabitatStrip,
  type HabitatStripStatus,
  resolveOptionBPairCount,
} from './habitat.ts';
import { aliasRingKey, isCuratedRingKey, MCP_UNTRUSTED_ID_NOTICE } from './id-alias.ts';
import { buildHabitatProfile } from './profile.ts';
import { queryWorldActivity, resolveOptionBSafePos } from './world-activity.ts';
import { createHeadlessMcpSession, resolveRingRuntime } from './world-session.ts';

export const MAX_COMPARE_GENERATORS = 6;
const SAMPLE_GRID_S = 8;
const SAMPLE_GRID_U = 8;
const LAUNCH_BASE_URL = 'https://arcward.app';

const DEFAULT_RIM_COMPARE_IDS = [
  'ring-v1',
  'alpine-fjord-v1',
  'desert-dunes-v1',
  'volcanic-caldera-v1',
] as const;

const DEFAULT_CAPS_COMPARE_IDS = [
  'oneill-banded-v1',
  'oneill-habitat-v1',
  'alpine-fjord-v1',
  'coral-atoll-v1',
] as const;

export interface CompareWorldGeneratorsInput {
  readonly generators?: readonly string[];
  readonly ringKey?: string;
  readonly ends?: RingEnds;
  readonly bands?: number;
}

export interface GeneratorComparisonItem {
  readonly id: string;
  readonly label: string;
  readonly summary: string;
  readonly ends: RingEnds;
  readonly bands: number;
  readonly supportsEnds: readonly RingEnds[];
  readonly sampleCount: number;
  readonly minH: number;
  readonly maxH: number;
  readonly meanH: number;
  readonly reliefM: number;
  readonly landFraction: number;
  readonly waterFraction: number;
  readonly safePos: RingPos;
  readonly stripStatus: HabitatStripStatus;
  readonly optionBSafe: boolean;
  readonly launchUrl: string;
}

export interface CompareWorldGeneratorsResult {
  readonly ringKey: string;
  readonly requestedEnds: RingEnds | null;
  readonly requestedBands: number | null;
  readonly count: number;
  readonly comparisons: readonly GeneratorComparisonItem[];
}

export type CompareWorldGeneratorsOutcome =
  | { readonly ok: true; readonly result: CompareWorldGeneratorsResult }
  | { readonly ok: false; readonly message: string };

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function round3(n: number): number {
  return Math.round(n * 1_000) / 1_000;
}

/**
 * Normalizes even (`6`), odd (`3`), and defaulted `oneill-banded-v1` (omitted `bands`) Option B
 * cylinder band counts to exact Land/Window pair count.
 */
export function normalizeOptionBBandPairs(spec: Readonly<RingSpec>): number {
  return resolveOptionBPairCount(spec);
}

/** Derives a human-readable habitat class label (`Open Ring` | `Island Three` | `Deep Cylinder`). */
export function classifyHabitatLabel(
  spec: Readonly<RingSpec>,
): 'Open Ring' | 'Island Three' | 'Deep Cylinder' {
  if ((spec.ends ?? DEFAULT_RING_ENDS) !== 'caps') return 'Open Ring';
  if (spec.radiusM >= 6_000 || spec.widthM >= 45_000) return 'Deep Cylinder';
  return 'Island Three';
}

function posFromAbsS(spec: Readonly<RingSpec>, absS: number, u: number, h: number): RingPos {
  const tilesPerRing = Math.max(1, Math.floor(spec.circumferenceM / TILE_BASE_M));
  const wrappedS = floorMod(absS, Math.max(TILE_BASE_M, spec.circumferenceM));
  const rawTile = Math.floor(wrappedS / TILE_BASE_M);
  const ts0 = floorMod(rawTile, tilesPerRing);
  const s = round1(wrappedS - rawTile * TILE_BASE_M);
  return { ts0, s, u: round1(u), h: round1(h) };
}

function buildLaunchUrl(ringKey: string, genId: string, ends: RingEnds, bands: number): string {
  const flags = ['living-explore', ...(ends === 'caps' ? ['oneill-cylinder'] : [])];
  const params = new URLSearchParams();
  if (ends === 'caps') {
    params.set('ends', 'caps');
    params.set('cylinder', bands >= 2 ? 'island-three-banded' : 'island-three');
    if (bands >= 2) params.set('bands', String(bands));
  }
  if (genId !== DEFAULT_WORLD_GENERATOR) params.set('gen', genId);
  params.set('flags', flags.join(','));
  return `${LAUNCH_BASE_URL}/r/${encodeURIComponent(ringKey)}?${params.toString()}`;
}

/**
 * Evaluates deterministic elevation range (`minH`, `maxH`, `reliefM`), land/water fraction,
 * and an Option B ground-safe starting coordinate (`safePos`) for up to 6 pluggable world
 * generators in a single compact structured response (`compare_world_generators`).
 */
export function compareWorldGenerators(
  input: Readonly<CompareWorldGeneratorsInput> = {},
): CompareWorldGeneratorsOutcome {
  const catalog = listWorldGenerators();
  const byId = new Map(catalog.map((g) => [g.id, g]));

  const requestedEnds = input.ends ?? null;
  const requestedBands =
    input.bands !== undefined ? Math.max(1, Math.min(12, Math.floor(input.bands))) : null;

  let targetIds: string[];
  if (input.generators !== undefined) {
    if (input.generators.length === 0 || input.generators.length > MAX_COMPARE_GENERATORS) {
      return {
        ok: false,
        message: `generators must contain between 1 and ${MAX_COMPARE_GENERATORS} generator IDs`,
      };
    }
    const seen = new Set<string>();
    targetIds = [];
    for (const rawId of input.generators) {
      const id = rawId.trim();
      if (!byId.has(id)) {
        const known = catalog.map((g) => g.id).join(', ');
        return {
          ok: false,
          message: `unknown world generator "${id}" (registered: ${known})`,
        };
      }
      if (!seen.has(id)) {
        seen.add(id);
        targetIds.push(id);
      }
    }
  } else {
    const preferred = requestedEnds === 'caps' ? DEFAULT_CAPS_COMPARE_IDS : DEFAULT_RIM_COMPARE_IDS;
    const picked = preferred.filter((id) => byId.has(id));
    targetIds =
      picked.length > 0
        ? [...picked]
        : catalog
            .filter((g) => !requestedEnds || g.supportsEnds.includes(requestedEnds))
            .slice(0, 4)
            .map((g) => g.id);
  }

  const ringKey =
    input.ringKey?.trim() || (requestedEnds === 'caps' ? 'island-three-banded' : 'amber-hollow');
  const presetRuntime = resolveRingRuntime(ringKey);

  const comparisons: GeneratorComparisonItem[] = [];

  for (const genId of targetIds) {
    const entry = byId.get(genId);
    if (!entry) continue;

    const effectiveEnds: RingEnds =
      requestedEnds ??
      (presetRuntime?.spec.ends && entry.supportsEnds.includes(presetRuntime.spec.ends)
        ? presetRuntime.spec.ends
        : (entry.supportsEnds[0] ?? DEFAULT_RING_ENDS));

    if (!entry.supportsEnds.includes(effectiveEnds)) {
      return {
        ok: false,
        message: `generator "${entry.id}" does not support ends="${effectiveEnds}" (supported: ${entry.supportsEnds.join(', ')})`,
      };
    }

    const isBandedGen = entry.id.includes('banded') || /band|window/i.test(entry.summary);
    const defaultBands =
      effectiveEnds === 'caps'
        ? (requestedBands ??
          (presetRuntime?.spec.ends === 'caps' && (presetRuntime.spec.bands ?? 1) >= 2
            ? (presetRuntime.spec.bands as number)
            : isBandedGen
              ? 6
              : DEFAULT_RING_BANDS))
        : DEFAULT_RING_BANDS;

    const overrides: RingOverrides =
      effectiveEnds === 'caps'
        ? {
            ...cylinderPresets.islandThree,
            ends: 'caps',
            bands: defaultBands,
            generator: entry.id as WorldGeneratorId,
          }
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
        const strip = classifyHabitatStrip(spec, candidate);
        if (strip.stripStatus !== 'window') {
          // Prefer dry gentle-to-scenic elevations (+5..+250 m) near axial centerline
          const score = (h > 0 ? 1_000 : -1_000) - Math.abs(h - 60) - Math.abs(u) * 0.01;
          if (score > bestLandScore) {
            bestLandScore = score;
            bestLandPos = candidate;
          }
        }
      }
    }

    const fallbackOrigin: RingPos = { ts0: 0, s: 16, u: 0, h: 0 };
    const resolved = resolveOptionBSafePos(spec, bestLandPos ?? fallbackOrigin);
    const safeTerrainH = heightAt(
      ctx,
      resolved.safePos.ts0,
      resolved.safePos.s,
      resolved.safePos.u,
    );
    const safePos: RingPos = {
      ts0: resolved.safePos.ts0,
      s: round1(resolved.safePos.s),
      u: round1(resolved.safePos.u),
      h: round1(Number.isFinite(safeTerrainH) ? Math.max(0, safeTerrainH) + 2 : 2),
    };
    const finalStrip = classifyHabitatStrip(spec, safePos);

    const safeMinH = sampleCount > 0 ? round1(minH) : 0;
    const safeMaxH = sampleCount > 0 ? round1(maxH) : 0;
    const waterFraction = sampleCount > 0 ? round3(waterCount / sampleCount) : 0;
    const landFraction = round3(Math.max(0, 1 - waterFraction));

    comparisons.push({
      id: entry.id,
      label: entry.label,
      summary: entry.summary,
      ends: effectiveEnds,
      bands: defaultBands,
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
      launchUrl: buildLaunchUrl(ringKey, entry.id, effectiveEnds, defaultBands),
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
 * Synthesizes a 1-page LLM-ready Markdown expedition field briefing for
 * `arcward://world/{ringKey}/expedition-brief` combining habitat class, active generator,
 * Option B Land Strip coordinates (normalizing even `6` & odd `3` bands), recent D1 activity
 * totals (graceful absent-D1 fallback), and recommended `observe_surroundings` / `plan_route` params.
 */
export async function buildWorldExpeditionBrief(ringKey: string, env: Env): Promise<string | null> {
  const session = await createHeadlessMcpSession({ ringKey, hydrateD1: false }, env);
  if (!session) return null;

  const { spec, ctx } = session.runtime;
  const profile = buildHabitatProfile(spec, session.footPos);
  const habitatClass = classifyHabitatLabel(spec);
  const catalog = listWorldGenerators();
  const genEntry = catalog.find((g) => g.id === profile.generator);
  const pairs = normalizeOptionBBandPairs(spec);
  const isOptionB = pairs > 0;

  const activity = await queryWorldActivity(env, {
    ringKey,
    limit: 10,
    authorType: 'all',
  });

  const landStripCoords: { readonly stripNumber: number; readonly pos: RingPos }[] = [];
  if (isOptionB) {
    const stripCount = pairs * 2;
    const stripWidthM = spec.circumferenceM / stripCount;
    for (let i = 0; i < pairs; i++) {
      // Even strip indices (0, 2, 4, ...) are Land Strips; odd indices are glass windows.
      const centerS = (i * 2 + 0.5) * stripWidthM;
      const rawPos = posFromAbsS(spec, centerS, 0, 0);
      const safe = resolveOptionBSafePos(spec, rawPos);
      const h = heightAt(ctx, safe.safePos.ts0, safe.safePos.s, safe.safePos.u);
      landStripCoords.push({
        stripNumber: i + 1,
        pos: {
          ts0: safe.safePos.ts0,
          s: round1(safe.safePos.s),
          u: round1(safe.safePos.u),
          h: round1(Number.isFinite(h) ? Math.max(0, h) + 2 : 2),
        },
      });
    }
  }

  const spawnResolved = resolveOptionBSafePos(spec, session.footPos);
  const spawnH = heightAt(
    ctx,
    spawnResolved.safePos.ts0,
    spawnResolved.safePos.s,
    spawnResolved.safePos.u,
  );
  const primaryStartPos: RingPos = landStripCoords[0]?.pos ?? {
    ts0: spawnResolved.safePos.ts0,
    s: round1(spawnResolved.safePos.s),
    u: round1(spawnResolved.safePos.u),
    h: round1(Number.isFinite(spawnH) ? Math.max(0, spawnH) + 2 : 2),
  };

  const displayRingKey = aliasRingKey(ringKey);
  const toolRingKey = isCuratedRingKey(ringKey) ? ringKey : displayRingKey;
  const lines: string[] = [
    `# Arcward Expedition Brief — \`${displayRingKey}\``,
    '',
    '## 1. Habitat Class & Astrophysics',
    `- **Habitat Class:** ${habitatClass} (\`ends: "${profile.ends}"\`, \`bands: ${profile.bands}\`, canonical key \`${session.canonicalRingKey}\`)`,
    `- **Geometry:** radius \`R = ${profile.radiusM} m\` (diameter \`${profile.interiorDiameterM} m\`), circumference \`C = ${profile.circumferenceM} m\`, width \`W = ${profile.widthM} m\``,
    `- **Spin & Gravity:** surface \`${profile.surfaceGravityG} g\` (\`${profile.surfaceGravityMps2} m/s²\`), rim speed \`${profile.rimSpeedMps} m/s\`, spin period \`${profile.spinPeriodS} s\`, daylight cycle \`${profile.dayLengthS} s\``,
    `- **Environment:** lighting \`${profile.lightKind}\`, atmosphere density \`${profile.atmosphereDensity}\`, haze \`${profile.atmosphereHaze}\``,
    '',
    '## 2. Active World Generator',
    `- **Generator:** \`${profile.generator}\`${genEntry ? ` — **${genEntry.label}**: ${genEntry.summary}` : ''}`,
    '',
    '## 3. Safe Navigation & Option B Strip Coordinates',
  ];

  if (isOptionB) {
    lines.push(
      `- **Option B Banded Cylinder:** \`${pairs}\` Land Strips + \`${pairs}\` Glass Solarium Window Strips (\`${round1(360 / (pairs * 2))}°\` / \`${round1(spec.circumferenceM / (pairs * 2))} m\` per strip).`,
      '- **Ground Safety Rule:** Always pass `avoidWindowStrips: true` to `plan_route` so ground waypoints stay off glass windows.',
    );
    for (const strip of landStripCoords) {
      const p = strip.pos;
      lines.push(
        `  - **Land Strip ${strip.stripNumber}/${pairs}:** \`{ "ts0": ${p.ts0}, "s": ${p.s}, "u": ${p.u}, "h": ${p.h} }\``,
      );
    }
  } else {
    const p = primaryStartPos;
    lines.push(
      `- **Surface Geometry:** Continuous 360° terrain (\`stripStatus: "continuous"\`). Maintain at least \`200 m\` clearance from \`|u| = ${round1(spec.widthM * 0.5)} m\`.`,
      `- **Safe Starting Coordinate:** \`{ "ts0": ${p.ts0}, "s": ${p.s}, "u": ${p.u}, "h": ${p.h} }\``,
    );
  }

  lines.push('', `## 4. Recent Shared-World Activity (\`/w/${displayRingKey}\`)`);
  lines.push(`- **Trust Note:** ${MCP_UNTRUSTED_ID_NOTICE}`);
  if (activity.stats.totalEntries > 0) {
    const s = activity.stats;
    lines.push(
      `- **Totals:** \`${s.totalEntries}\` recent ops (\`${s.humanEntries}\` human, \`${s.agentEntries}\` AI agent; \`${s.sharedEditsCount}\` shared edits, \`${s.worldOpsCount}\` world ops).`,
    );
    const newest = activity.entries[0];
    if (newest) {
      const np = newest.safePos;
      lines.push(
        `- **Latest Community Activity:** \`${newest.summary}\` by \`${newest.authorId}\` (${newest.authorType}) -> \`safePos: { "ts0": ${np.ts0}, "s": ${np.s}, "u": ${np.u}, "h": ${np.h} }\``,
      );
    }
  } else {
    lines.push(
      '- **Totals:** `0` recent shared-world ops recorded (quiet world or D1 activity store unavailable).',
    );
  }

  const observeParams = JSON.stringify({
    ringKey: toolRingKey,
    pos: primaryStartPos,
    ...(profile.ends === 'caps' ? { ends: profile.ends, bands: profile.bands } : {}),
  });
  const routeParams = JSON.stringify({
    ringKey: toolRingKey,
    pos: primaryStartPos,
    target: activity.entries[0]
      ? { kind: 'pos', pos: activity.entries[0].safePos }
      : { kind: 'bearing', bearingDeg: 45, distM: 600 },
    steps: 10,
    avoidWindowStrips: isOptionB,
    ...(profile.ends === 'caps' ? { ends: profile.ends, bands: profile.bands } : {}),
  });

  lines.push(
    '',
    '## 5. Recommended MCP Tool Calls',
    `- **Observe surroundings:** \`observe_surroundings(${observeParams})\``,
    `- **Plan route:** \`plan_route(${routeParams})\``,
    '',
  );

  return lines.join('\n');
}
