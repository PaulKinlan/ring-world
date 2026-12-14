// Stateless deterministic Open Ring + Sim session builder for Remote Headless MCP tools.
// Resolves `@arcward/ringspec` + `@arcward/worldgen` + `@arcward/sim`, hydrates D1 `world_ops`
// into the world's `RingCairnLog`/`RingEchoStoneLog`, and provides a zero-`import.meta.glob`
// headless physics system for `runAutopilotSimulation`.
import {
  DEFAULT_RING_BANDS,
  DEFAULT_RING_ENDS,
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type Ground,
  INPUT_BUTTONS,
  type RingEnds,
  type RingOverrides,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldGeneratorId,
} from '@arcward/core';
import {
  cylinderPresets,
  presets,
  type RingSpecOptions,
  ringKey as ringKeyForSpec,
  ringSpecFromName,
  ringSpecFromSeed,
} from '@arcward/ringspec';
import {
  type CairnKind,
  createWorld,
  ECHO_STONES_FLAG,
  EYE_HEIGHT_M,
  getWorldCairnLog,
  getWorldEchoStoneLog,
  isValidCairnPhrase,
  isValidEchoCadence,
  isValidEchoTimbre,
  RUN_SPEED_MPS,
  SIGNAL_CAIRNS_FLAG,
  type System,
  setPlayerGround,
  setRing,
  WALK_SPEED_MPS,
  type World,
} from '@arcward/sim';
import {
  groundFor,
  heightAt,
  type RingContext,
  registerAllWorldGenerators,
  ringContext,
} from '@arcward/worldgen';
import type { Env } from '../env.ts';
import { isCanonicalRingKey } from '../lib/ring-circumference.ts';
import { parseRingKey, WORLD_REGION_EDGE_M } from '../routes/world-validate.ts';
import { aliasAuthorId, aliasEntityId } from './id-alias.ts';

const MAX_CACHED_RINGS = 4;
const DEG_TO_RAD = Math.PI / 180;
const WALKABLE_MAX_SLOPE_TAN = Math.tan((42 * Math.PI) / 180);
const RIM_MARGIN_M = 200;

/**
 * Default RingSpec options matching `/w/` web players (`class-atmosphere` core flag is on by default),
 * so MCP agents and web players resolve the exact same canonical `ringKey(spec)` (#5937).
 */
export const SHARED_WORLD_RING_OPTIONS: Readonly<RingSpecOptions> = Object.freeze({
  classAtmosphere: true,
});

export interface CachedRingRuntime {
  readonly ringKey: string;
  readonly canonicalRingKey: string;
  readonly spec: RingSpec;
  readonly ctx: RingContext;
  readonly ground: Ground;
}

const ringCache = new Map<string, CachedRingRuntime>();

export interface RingHabitatOverrides {
  readonly ends?: RingEnds;
  readonly bands?: number;
  readonly generator?: WorldGeneratorId;
}

const LAUNCH_BASE_URL = 'https://arcward.app';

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

function resolvePresetOverrides(key: string): RingOverrides | undefined {
  if (Object.hasOwn(presets, key)) return presets[key];
  if (Object.hasOwn(CYLINDER_KEY_PRESETS, key)) return CYLINDER_KEY_PRESETS[key];
  return undefined;
}

interface CuratedPresetSpecSource {
  readonly name: string;
  readonly overrides: RingOverrides | undefined;
  readonly options: RingSpecOptions | undefined;
}

let curatedCanonicalMap: Map<string, CuratedPresetSpecSource> | null = null;

function getCuratedCanonicalMap(): Map<string, CuratedPresetSpecSource> {
  if (curatedCanonicalMap) return curatedCanonicalMap;
  const map = new Map<string, CuratedPresetSpecSource>();
  const sources: Array<[string, RingOverrides | undefined]> = [
    ['amber-hollow', undefined],
    ...Object.entries(CYLINDER_KEY_PRESETS),
    ...Object.entries(presets),
  ];
  for (const [name, overrides] of sources) {
    for (const options of [SHARED_WORLD_RING_OPTIONS, undefined] as const) {
      const { spec } = ringSpecFromName(name, overrides, options);
      const ck = ringKeyForSpec(spec);
      if (!map.has(ck)) map.set(ck, { name, overrides, options });
    }
  }
  curatedCanonicalMap = map;
  return map;
}

/**
 * Validates a ring name slug or canonical `gen:seed16:hash16` ring key for MCP tools.
 * Rejects malformed strings containing `:` that do not match the canonical key grammar.
 */
export function parseMcpRingKey(raw: unknown): string | null {
  const key = parseRingKey(raw);
  if (!key) return null;
  if (key.includes(':') && !isCanonicalRingKey(key)) return null;
  return key;
}

const CANONICAL_SEED_OPTIONS_CANDIDATES: readonly (RingSpecOptions | undefined)[] = [
  SHARED_WORLD_RING_OPTIONS,
  undefined,
  { classAtmosphere: true, terrainVersion: 2 },
  { terrainVersion: 2 },
];

function resolveSpecForCanonicalKey(
  canonicalKey: string,
  overrides: RingOverrides | undefined,
): RingSpec {
  if (!overrides) {
    const curated = getCuratedCanonicalMap().get(canonicalKey);
    if (curated) {
      return ringSpecFromName(curated.name, curated.overrides, curated.options).spec;
    }
  }
  const seedHex = canonicalKey.split(':')[1] ?? '';
  const seed = BigInt(`0x${seedHex}`);
  for (const candidateOpts of CANONICAL_SEED_OPTIONS_CANDIDATES) {
    const { spec } = ringSpecFromSeed(seed, canonicalKey, overrides, candidateOpts);
    if (ringKeyForSpec(spec) === canonicalKey) return spec;
  }
  return ringSpecFromSeed(seed, canonicalKey, overrides, SHARED_WORLD_RING_OPTIONS).spec;
}

/**
 * Derives the canonical `?cylinder=` preset query identifier from a resolved cylinder `RingSpec`
 * (`topopolis`, `deep-cylinder`, `banded-cylinder`, or `closed-cylinder`).
 */
export function resolveCylinderPresetIdForSpec(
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

/**
 * Derives `RingOverrides` for `ends: 'caps'` comparisons/circuits from an existing
 * `CachedRingRuntime` so requested cylinder presets keep their resolved radius, length, gravity,
 * light, and ocean properties instead of reverting to Island Three defaults.
 */
export function buildCylinderOverridesFromRuntime(
  presetRuntime: CachedRingRuntime | null | undefined,
  generatorId: WorldGeneratorId,
  bands: number,
): RingOverrides {
  const base: RingOverrides =
    presetRuntime?.spec.ends === 'caps'
      ? {
          ringClass: presetRuntime.spec.ringClass,
          radiusM: presetRuntime.spec.radiusM,
          widthM: presetRuntime.spec.widthM,
          gravityG: presetRuntime.spec.gravityG,
          light: presetRuntime.spec.light.kind,
          oceanFraction: presetRuntime.spec.oceanFraction,
        }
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

/**
 * Builds an Arcward `/r/<ringKey>` launch/share URL whose `?cylinder=` parameter derives from
 * the resolved `RingSpec` rather than hardcoding Island Three.
 */
export function buildLivingExploreLaunchUrl(
  ringKey: string,
  spec: Pick<RingSpec, 'ends' | 'bands' | 'radiusM' | 'widthM' | 'generator'>,
  bandsOverride?: number,
): string {
  const ends: RingEnds = spec.ends ?? DEFAULT_RING_ENDS;
  const genId = spec.generator ?? DEFAULT_WORLD_GENERATOR;
  const bands =
    bandsOverride !== undefined && Number.isFinite(bandsOverride)
      ? Math.floor(bandsOverride)
      : typeof spec.bands === 'number' && Number.isFinite(spec.bands)
        ? Math.floor(spec.bands)
        : DEFAULT_RING_BANDS;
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

/** Resolves a ring key / preset (incl. O'Neill cylinder presets & canonical keys) deterministically with bounded LRU cache. */
export function resolveRingRuntime(
  rawKey: string,
  overrides?: RingHabitatOverrides,
): CachedRingRuntime | null {
  const key = parseMcpRingKey(rawKey);
  if (!key) return null;
  registerAllWorldGenerators();
  const cacheKey = overrides
    ? `${key}|${overrides.ends ?? ''}|${overrides.bands ?? ''}|${overrides.generator ?? ''}`
    : key;
  const cached = ringCache.get(cacheKey);
  if (cached) {
    // Refresh LRU position.
    ringCache.delete(cacheKey);
    ringCache.set(cacheKey, cached);
    return cached;
  }
  const isCanonical = isCanonicalRingKey(key);
  const basePreset = isCanonical ? undefined : resolvePresetOverrides(key);
  const mergedOverrides: RingOverrides | undefined =
    basePreset || overrides
      ? {
          ...basePreset,
          ...(overrides?.ends ? { ends: overrides.ends } : {}),
          ...(overrides?.bands !== undefined ? { bands: overrides.bands } : {}),
          ...(overrides?.generator ? { generator: overrides.generator } : {}),
        }
      : undefined;
  const spec = isCanonical
    ? resolveSpecForCanonicalKey(key, mergedOverrides)
    : ringSpecFromName(key, mergedOverrides, SHARED_WORLD_RING_OPTIONS).spec;
  const canonicalRingKey = isCanonical ? key : ringKeyForSpec(spec);
  const ctx = ringContext(spec);
  const ground = groundFor(ctx);
  const entry: CachedRingRuntime = {
    ringKey: key,
    canonicalRingKey,
    spec,
    ctx,
    ground,
  };
  if (ringCache.size >= MAX_CACHED_RINGS) {
    const oldest = ringCache.keys().next().value;
    if (oldest !== undefined) ringCache.delete(oldest);
  }
  ringCache.set(cacheKey, entry);
  return entry;
}

/** Computes exact Level-5 (`2,048 m`) `(rs, ru)` region coordinates wrapped modulo `circumferenceM`. */
export function regionCoordForPos(
  pos: Readonly<RingPos>,
  circumferenceM: number,
): { rs: number; ru: number } {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const rawS = wrappedTs0 * TILE_BASE_M + pos.s;
  const absS =
    Number.isFinite(rawS) && Number.isFinite(circumferenceM) && circumferenceM > 0
      ? floorMod(rawS, circumferenceM)
      : 0;
  const regionsAround = Math.max(1, Math.round(circumferenceM / WORLD_REGION_EDGE_M));
  const rs = floorMod(Math.floor(absS / WORLD_REGION_EDGE_M), regionsAround);
  const ru = Number.isFinite(pos.u) ? Math.floor(pos.u / WORLD_REGION_EDGE_M) : 0;
  return { rs, ru };
}

/** Returns the active `(rs, ru)` region plus up to 3 border neighbors within `borderM` metres. */
export function neighborRegionCoords(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  borderM = 256,
): { rs: number; ru: number }[] {
  const base = regionCoordForPos(pos, circumferenceM);
  const regionsAround = Math.max(1, Math.round(circumferenceM / WORLD_REGION_EDGE_M));
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(pos.ts0, tilesPerRing) : 0;
  const rawS = wrappedTs0 * TILE_BASE_M + pos.s;
  const absS =
    Number.isFinite(rawS) && Number.isFinite(circumferenceM) && circumferenceM > 0
      ? floorMod(rawS, circumferenceM)
      : 0;
  const inS = floorMod(absS, WORLD_REGION_EDGE_M);
  const inU = floorMod(Number.isFinite(pos.u) ? pos.u : 0, WORLD_REGION_EDGE_M);

  const sChoices = [base.rs];
  if (inS < borderM) sChoices.push(floorMod(base.rs - 1, regionsAround));
  else if (inS > WORLD_REGION_EDGE_M - borderM) sChoices.push(floorMod(base.rs + 1, regionsAround));

  const uChoices = [base.ru];
  if (inU < borderM) uChoices.push(base.ru - 1);
  else if (inU > WORLD_REGION_EDGE_M - borderM) uChoices.push(base.ru + 1);

  const out: { rs: number; ru: number }[] = [];
  const seen = new Set<string>();
  for (const rs of sChoices) {
    for (const ru of uChoices) {
      const k = `${rs}:${ru}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ rs, ru });
    }
  }
  return out;
}

function wrapPosInPlace(pos: RingPos, circumferenceM: number): void {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesPerRing) || tilesPerRing <= 0) return;
  const dTiles = Math.floor(pos.s / TILE_BASE_M);
  pos.ts0 = floorMod(pos.ts0 + dTiles, tilesPerRing);
  pos.s -= dTiles * TILE_BASE_M;
}

function defaultSpawnFootPos(rt: CachedRingRuntime): RingPos {
  let groundH = 0;
  try {
    const h = heightAt(rt.ctx, 0, 0, 0);
    if (Number.isFinite(h)) groundH = h;
  } catch {
    groundH = 0;
  }
  return { ts0: 0, s: 0, u: 0, h: Math.max(0, groundH) };
}

interface HydrateRow {
  kind: string;
  action: string;
  entity_id: string;
  author_id: string;
  sim_time_s: number;
  payload_json: string;
}

function isValidPosObj(raw: unknown): raw is RingPos {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  const p = raw as Record<string, unknown>;
  return (
    typeof p.ts0 === 'number' &&
    Number.isSafeInteger(p.ts0) &&
    typeof p.s === 'number' &&
    Number.isFinite(p.s) &&
    typeof p.u === 'number' &&
    Number.isFinite(p.u) &&
    typeof p.h === 'number' &&
    Number.isFinite(p.h)
  );
}

/**
 * Hydrates non-hidden D1 `world_ops` in the agent's current Level-5 (`2,048 m`) `(rs, ru)` region
 * into `world`'s real `RingCairnLog` and `RingEchoStoneLog` so `observe_surroundings` sees live
 * shared-world cairns and echo-stones placed by both humans and AI agents.
 */
async function hydrateRegionOpsFromD1(
  world: World,
  rt: CachedRingRuntime,
  footPos: RingPos,
  env: Env,
): Promise<void> {
  const db = env.WORLD_DB ?? env.OBS_DB;
  if (!db) return;
  const coords = neighborRegionCoords(footPos, rt.spec.circumferenceM, 256);
  const hasLegacyNameKey = rt.canonicalRingKey !== rt.ringKey;
  const rows: HydrateRow[] = [];
  try {
    for (const coord of coords) {
      const stmt = hasLegacyNameKey
        ? db
            .prepare(
              `SELECT kind, action, entity_id, author_id, sim_time_s, payload_json
               FROM world_ops
               WHERE ring_key IN (?1, ?2) AND rs = ?3 AND ru = ?4 AND hidden = 0
                 AND kind IN ('cairn', 'echo-stone')
               ORDER BY seq DESC
               LIMIT 200`,
            )
            .bind(rt.canonicalRingKey, rt.ringKey, coord.rs, coord.ru)
        : db
            .prepare(
              `SELECT kind, action, entity_id, author_id, sim_time_s, payload_json
               FROM world_ops
               WHERE ring_key = ?1 AND rs = ?2 AND ru = ?3 AND hidden = 0
                 AND kind IN ('cairn', 'echo-stone')
               ORDER BY seq DESC
               LIMIT 200`,
            )
            .bind(rt.canonicalRingKey, coord.rs, coord.ru);
      const res = await stmt.all<HydrateRow>();
      if (res.results) rows.push(...[...res.results].reverse());
    }
  } catch {
    // Gracefully skip if world_ops migration has not been applied yet on a minimal fixture.
    return;
  }

  const cairnLog = getWorldCairnLog(world);
  const echoLog = getWorldEchoStoneLog(world);
  const C = rt.spec.circumferenceM;

  for (const row of rows) {
    let payload: Record<string, unknown> = {};
    try {
      const parsed: unknown = JSON.parse(row.payload_json);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch {
      continue;
    }

    const aliasedEntityId = aliasEntityId(row.entity_id);
    const aliasedAuthorId = aliasAuthorId(row.author_id);
    if (row.kind === 'cairn' && cairnLog) {
      if (row.action === 'place') {
        const cairnKind = payload.cairnKind;
        if (
          (cairnKind === 'trail' || cairnKind === 'beacon') &&
          isValidPosObj(payload.pos) &&
          isValidCairnPhrase(payload.phrase)
        ) {
          cairnLog.applyPlace(
            payload.pos,
            cairnKind as CairnKind,
            payload.phrase,
            row.sim_time_s,
            C,
            aliasedAuthorId,
            aliasedEntityId,
            undefined,
            false,
          );
        }
      } else if (row.action === 'remove') {
        cairnLog.applyRemove(aliasedEntityId, row.sim_time_s, aliasedAuthorId, undefined, false);
      } else if (row.action === 'recharge') {
        cairnLog.applyRecharge(aliasedEntityId, row.sim_time_s, aliasedAuthorId, undefined, false);
      }
    } else if (row.kind === 'echo-stone' && echoLog) {
      if (row.action === 'place') {
        if (
          isValidPosObj(payload.pos) &&
          isValidEchoTimbre(payload.timbre) &&
          isValidEchoCadence(payload.cadence) &&
          isValidCairnPhrase(payload.phrase)
        ) {
          echoLog.applyPlace(
            payload.pos,
            payload.timbre,
            payload.cadence,
            payload.phrase,
            row.sim_time_s,
            C,
            aliasedAuthorId,
            aliasedEntityId,
            undefined,
            false,
          );
        }
      } else if (row.action === 'remove') {
        echoLog.applyRemove(aliasedEntityId, row.sim_time_s, aliasedAuthorId, undefined, false);
      }
    }
  }
}

export interface HeadlessMcpSessionOptions {
  readonly ringKey: string;
  readonly habitat?: RingHabitatOverrides;
  readonly pos?: RingPos;
  readonly yawDeg?: number;
  readonly pitchDeg?: number;
  readonly simTimeS?: number;
  readonly hydrateD1?: boolean;
}

export interface HeadlessMcpSession {
  readonly runtime: CachedRingRuntime;
  readonly world: World;
  readonly canonicalRingKey: string;
  readonly footPos: RingPos;
}

/**
 * Builds a deterministic headless `@arcward/sim` `World` at the requested ring & pose,
 * optionally hydrating nearby shared-world cairns and echo-stones from D1.
 */
export async function createHeadlessMcpSession(
  opts: HeadlessMcpSessionOptions,
  env: Env,
): Promise<HeadlessMcpSession | null> {
  const runtime = resolveRingRuntime(opts.ringKey, opts.habitat);
  if (!runtime) return null;

  const world = createWorld([SIGNAL_CAIRNS_FLAG, ECHO_STONES_FLAG, 'no-sim-water']);
  setPlayerGround(world, runtime.ground);

  const footPos: RingPos = opts.pos ? { ...opts.pos } : defaultSpawnFootPos(runtime);
  wrapPosInPlace(footPos, runtime.spec.circumferenceM);
  // Snap ground height when caller omitted/zeroed `h` on default spawn.
  if (!opts.pos) {
    const groundH = runtime.ground.heightAt(footPos.ts0, footPos.s, footPos.u);
    if (Number.isFinite(groundH)) footPos.h = groundH;
  }

  const eyePos: RingPos = {
    ts0: footPos.ts0,
    s: footPos.s,
    u: footPos.u,
    h: footPos.h + EYE_HEIGHT_M,
  };
  const yawRad =
    typeof opts.yawDeg === 'number' && Number.isFinite(opts.yawDeg) ? opts.yawDeg * DEG_TO_RAD : 0;
  const pitchRad =
    typeof opts.pitchDeg === 'number' && Number.isFinite(opts.pitchDeg)
      ? Math.max(-1.45, Math.min(1.45, opts.pitchDeg * DEG_TO_RAD))
      : 0;

  setRing(world, runtime.spec, eyePos, [yawRad, pitchRad]);
  if (typeof opts.simTimeS === 'number' && Number.isFinite(opts.simTimeS) && opts.simTimeS >= 0) {
    world.clock.timeS = opts.simTimeS;
  } else {
    world.clock.timeS = 14_400; // bright mid-morning default
  }

  if (opts.hydrateD1 !== false) {
    await hydrateRegionOpsFromD1(world, runtime, footPos, env);
  }

  return {
    runtime,
    world,
    canonicalRingKey: runtime.canonicalRingKey,
    footPos,
  };
}

/**
 * Pure-CPU headless navigation physics system compatible with Cloudflare `workerd`
 * (zero `import.meta.glob`, enforces real ground height, 42° walkable slope ceiling, and rim bounds).
 */
export function createHeadlessWalkSystem(ground: Ground): System {
  return {
    name: 'mcp-headless-walk',
    order: 20,
    tick(world: World, dtS: number): void {
      if (!world.ring || !(dtS > 0)) return;
      const C = world.ring.circumferenceM;
      const maxU = Math.max(0, world.ring.widthM * 0.5 - RIM_MARGIN_M);
      const inp = world.input.cur;
      const forward = Number.isFinite(inp.moveY) ? Math.max(-1, Math.min(1, inp.moveY)) : 0;
      const strafe = Number.isFinite(inp.moveX) ? Math.max(-1, Math.min(1, inp.moveX)) : 0;
      const mag = Math.hypot(forward, strafe);
      if (mag <= 1e-4) {
        world.clock.timeS += dtS;
        return;
      }
      const scale = mag > 1 ? 1 / mag : 1;
      const f = forward * scale;
      const r = strafe * scale;
      const speed = (inp.buttons & INPUT_BUTTONS.run) !== 0 ? RUN_SPEED_MPS : WALK_SPEED_MPS;
      const yaw = world.view.yaw;
      const cosY = Math.cos(yaw);
      const sinY = Math.sin(yaw);
      // Forward is (cosY, sinY); right-hand strafe is (-sinY, cosY).
      const stepM = speed * dtS;
      const ds = (f * cosY - r * sinY) * stepM;
      const du = (f * sinY + r * cosY) * stepM;

      const cur = world.view.pos;
      const curFootH = ground.heightAt(cur.ts0, cur.s, cur.u);
      const nextPos: RingPos = {
        ts0: cur.ts0,
        s: cur.s + ds,
        u: Math.max(-maxU, Math.min(maxU, cur.u + du)),
        h: cur.h,
      };
      wrapPosInPlace(nextPos, C);
      const nextFootH = ground.heightAt(nextPos.ts0, nextPos.s, nextPos.u);
      const horiz = Math.hypot(ds, nextPos.u - cur.u);
      const slopeTan =
        horiz > 1e-4 && Number.isFinite(curFootH) && Number.isFinite(nextFootH)
          ? Math.abs(nextFootH - curFootH) / horiz
          : 0;
      if (slopeTan <= WALKABLE_MAX_SLOPE_TAN) {
        cur.ts0 = nextPos.ts0;
        cur.s = nextPos.s;
        cur.u = nextPos.u;
        cur.h = (Number.isFinite(nextFootH) ? nextFootH : 0) + EYE_HEIGHT_M;
      }
      world.clock.timeS += dtS;
    },
  };
}

/** Appends canonical `ends=caps`, `cylinder=...`, and Option B `bands=...` query params for MCP share URLs (#5370). */
export function appendCylinderShareParams(
  params: URLSearchParams,
  spec: Pick<RingSpec, 'ends' | 'bands' | 'radiusM' | 'widthM' | 'generator'>,
  ends: 'rim' | 'caps',
  bands: number,
  bandPairs: number,
): void {
  if (ends !== 'caps') return;
  params.set('ends', 'caps');
  params.set('cylinder', resolveCylinderPresetIdForSpec(spec, bandPairs > 0 ? bands : 1));
  if (bandPairs > 0) params.set('bands', String(bands));
}
