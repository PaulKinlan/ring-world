import {
  deltaPosS,
  type Feature,
  featureRefKey,
  type MainToSim,
  normalisePos,
  parseFeatureRefKey,
  type ResolvedSidekickRef,
  type RingPos,
  type RingSpec,
  type SidekickAddress,
  type SidekickRef,
  type SimToMain,
} from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { featuresNear, materialAt, sectorFeatures, vistaOffsetPos } from '@arcward/worldgen';
import { isFeatureKind, isValidPos } from '../atlas/atlas.ts';
import { type FeatureSource, featureRefFor } from '../atlas/state.ts';
import { getBuildingPartSpec } from '../building/catalog.ts';
import { buildingEnabled, getBuildingLog } from '../building/system.ts';
import type { BuildingPartRecord } from '../building/types.ts';
import type { View, World } from '../core/types.ts';
import { getActiveDigVolume } from '../digging/state.ts';
import { getPlayerGround, isFullRingSpec } from '../player/system.ts';
import { viewDirection } from '../survey/arch.ts';
import { getArtificialRepairedMask } from '../survey/artificial-state.ts';
import { groundSurveyRangeM, surveyViewWithHit } from '../survey/survey.ts';
import { activeWater, sharedRingContext, waterEnabled } from '../water/state.ts';
import { Places, position } from './places.ts';

type Request = Extract<MainToSim, { type: 'resolveRefs' }>;
type Reply = Extract<SimToMain, { type: 'refsResolved' }>;
const DEFAULT_RADIUS_M = 6;
const SEARCH_M = 600;
const SIDEKICK_BUILD_FLAG = 'sidekick-build';
const terrain: FeatureSource = {
  featuresNear: (spec, pos, radius) => featuresNear(sharedRingContext(spec), pos, radius),
};

export type SelectedBuildPart = Pick<
  BuildingPartRecord,
  'kind' | 'pos' | 'yawRad' | 'scaleX' | 'scaleY' | 'scaleZ'
>;
export type SelectedBuildMap = ReadonlyMap<number, readonly SelectedBuildPart[]>;

export interface BuildSelectionBinding {
  readonly ref: '@selected';
  readonly instanceId: number;
  readonly pos: RingPos;
  readonly bounds: { readonly sizeS: number; readonly sizeU: number; readonly heightM: number };
  readonly partCount: number;
}

export interface BuildSelectionLike {
  select(world: World, id: number | null): void;
  resolve(
    world: World,
    builds: SelectedBuildMap,
    visibleM: number,
  ): BuildSelectionBinding | undefined;
}

export interface RefResolverOptions {
  /** Optional session-local BuildSelection instance (defaults to local mirror until #7213 merges). */
  readonly selection?: BuildSelectionLike;
  /** Optional live builds provider for the active ring (defaults to the world building log). */
  readonly builds?: (world: World) => SelectedBuildMap;
}

const EMPTY_BUILDS: SelectedBuildMap = new Map();

function liveBuildsForWorld(world: World): SelectedBuildMap {
  if (!buildingEnabled(world) || !world.ring) return EMPTY_BUILDS;
  const parts = getBuildingLog(world).parts;
  if (parts.length === 0) return EMPTY_BUILDS;
  const builds = new Map<number, readonly SelectedBuildPart[]>();
  for (const part of parts) {
    if (!Number.isSafeInteger(part.id)) continue;
    builds.set(part.id, [
      {
        kind: part.kind,
        pos: part.pos,
        yawRad: part.yawRad,
        scaleX: part.scaleX,
        scaleY: part.scaleY,
        scaleZ: part.scaleZ,
      },
    ]);
  }
  return builds;
}

// Temporary local mirror matching `BuildSelection` in PR #7213 (#7191).
// Swap to `import { BuildSelection } from './selected.ts'` once #7213 merges.
function partBox(part: SelectedBuildPart) {
  const spec = getBuildingPartSpec(part.kind);
  return {
    c: Math.cos(part.yawRad),
    s: Math.sin(part.yawRad),
    x: (spec.sizeS * part.scaleX) / 2,
    y: (spec.sizeU * part.scaleY) / 2,
    height: spec.heightM * part.scaleZ,
  };
}

function buildUnderReticle(
  view: View,
  circumferenceM: number,
  builds: SelectedBuildMap,
  limitM: number,
): number | undefined {
  const [ds, du, dh] = viewDirection(view.yaw, view.pitch);
  let closest: number | undefined;
  let bestLimit = limitM;
  for (const [id, parts] of builds) {
    if (!Number.isSafeInteger(id)) continue;
    for (const part of parts) {
      const { c, s, x, y, height } = partBox(part);
      const along = deltaPosS(part.pos, view.pos, circumferenceM);
      const across = view.pos.u - part.pos.u;
      let near = 0;
      let far = bestLimit;
      const clip = (origin: number, direction: number, half: number): boolean => {
        if (direction === 0) return Math.abs(origin) <= half;
        const a = (-half - origin) / direction;
        const b = (half - origin) / direction;
        near = Math.max(near, Math.min(a, b));
        far = Math.min(far, Math.max(a, b));
        return near <= far;
      };
      if (
        clip(along * c + across * s, ds * c + du * s, x) &&
        clip(across * c - along * s, du * c - ds * s, y) &&
        clip(view.pos.h - part.pos.h - height / 2, dh, height / 2) &&
        (near < bestLimit || closest === undefined || id < closest)
      ) {
        closest = id;
        bestLimit = near;
      }
    }
  }
  return closest;
}

function makeSelectionBinding(
  instanceId: number,
  parts: readonly SelectedBuildPart[] | undefined,
  circumferenceM: number,
): BuildSelectionBinding | undefined {
  if (!parts) return undefined;
  const anchor = parts[0]?.pos;
  if (!anchor) return undefined;
  let minS = Infinity;
  let minU = Infinity;
  let minH = Infinity;
  let maxS = -Infinity;
  let maxU = -Infinity;
  let maxH = -Infinity;
  for (const part of parts) {
    const { c, s, x, y, height } = partBox(part);
    const halfS = Math.abs(c) * x + Math.abs(s) * y;
    const halfU = Math.abs(s) * x + Math.abs(c) * y;
    const along = deltaPosS(anchor, part.pos, circumferenceM);
    minS = Math.min(minS, along - halfS);
    maxS = Math.max(maxS, along + halfS);
    minU = Math.min(minU, part.pos.u - halfU);
    maxU = Math.max(maxU, part.pos.u + halfU);
    minH = Math.min(minH, part.pos.h);
    maxH = Math.max(maxH, part.pos.h + height);
  }
  const pos = normalisePos(
    {
      ts0: anchor.ts0,
      s: anchor.s + (minS + maxS) / 2,
      u: (minU + maxU) / 2,
      h: (minH + maxH) / 2,
    },
    circumferenceM,
  );
  return {
    ref: '@selected',
    instanceId,
    pos,
    bounds: { sizeS: maxS - minS, sizeU: maxU - minU, heightM: maxH - minH },
    partCount: parts.length,
  };
}

function createLocalBuildSelectionMirror(): BuildSelectionLike {
  let last: { ring: RingSpec; id: number } | undefined;
  const isEnabled = (world: World) =>
    world.flags.has('sidekick') && world.flags.has(SIDEKICK_BUILD_FLAG);
  return {
    select(world, id) {
      last =
        isEnabled(world) && world.ring && id !== null && Number.isSafeInteger(id)
          ? { ring: world.ring, id }
          : undefined;
    },
    resolve(world, builds, visibleM) {
      const { ring, view } = world;
      if (!isEnabled(world) || !ring) return undefined;
      if (last?.ring === ring) {
        const parts = builds.get(last.id);
        if (parts?.length) return makeSelectionBinding(last.id, parts, ring.circumferenceM);
      }
      last = undefined;
      if (!Number.isFinite(view.yaw) || !Number.isFinite(view.pitch) || !(visibleM > 0)) {
        return undefined;
      }
      const id = buildUnderReticle(view, ring.circumferenceM, builds, visibleM);
      return id !== undefined
        ? makeSelectionBinding(id, builds.get(id), ring.circumferenceM)
        : undefined;
    },
  };
}

function extractSelectedSummary(
  binding: BuildSelectionBinding | undefined,
): { pos: RingPos; selected: NonNullable<ResolvedSidekickRef['selected']> } | undefined {
  if (binding?.ref !== '@selected') return undefined;
  const { pos, bounds, partCount } = binding;
  if (
    !isValidPos(pos) ||
    !bounds ||
    !Number.isFinite(bounds.sizeS) ||
    !(bounds.sizeS > 0) ||
    !Number.isFinite(bounds.sizeU) ||
    !(bounds.sizeU > 0) ||
    !Number.isFinite(bounds.heightM) ||
    !(bounds.heightM > 0) ||
    !Number.isSafeInteger(partCount) ||
    partCount < 1
  ) {
    return undefined;
  }
  return {
    pos: position(pos),
    selected: {
      bounds: {
        sizeS: bounds.sizeS,
        sizeU: bounds.sizeU,
        heightM: bounds.heightM,
      },
      partCount,
    },
  };
}

function usable(f: Feature): boolean {
  return (
    Number.isSafeInteger(f.id) &&
    isValidPos(f.pos) &&
    typeof f.kind === 'string' &&
    isFeatureKind(f.kind) &&
    Number.isFinite(f.sizeM) &&
    f.sizeM > 0
  );
}

/** Nearest in a 30-degree half cone, not the closest to the centreline. */
function nearest(spec: RingSpec, view: View, features: readonly Feature[]) {
  const [s, u, h] = viewDirection(view.yaw, view.pitch);
  let best: Feature | undefined;
  let bestDistance = Infinity;
  for (const f of features) {
    if (!usable(f)) continue;
    const ds = deltaPosS(view.pos, f.pos, spec.circumferenceM);
    const du = f.pos.u - view.pos.u;
    const dh = f.pos.h - view.pos.h;
    const distance = ds * ds + du * du + dh * dh;
    const dot = ds * s + du * u + dh * h;
    if (dot <= 0 || dot * dot < 0.75 * distance || distance > bestDistance) continue;
    if (
      best &&
      distance === bestDistance &&
      featureRefKey(featureRefFor(spec, best)) <= featureRefKey(featureRefFor(spec, f))
    )
      continue;
    best = f;
    bestDistance = distance;
  }
  return best;
}

/** Explicit handles use the atlas i/j/id key. Walking-scale landmarks are local;
 * sector landmarks can also be bound outside the current search radius. */
function landmark(key: string, spec: RingSpec, view: View, nearby: () => readonly Feature[]) {
  if (key === 'nearest') return nearest(spec, view, nearby());
  const ref = parseFeatureRefKey(key);
  if (!ref) return;
  try {
    const sector = sectorFeatures(sharedRingContext(spec), ref.i, ref.j).features.find(
      (f) => f.id === ref.id && usable(f),
    );
    if (sector) return sector;
  } catch (error) {
    // A syntactically valid sector may be beyond this ring's rim.
    if (!(error instanceof RangeError)) throw error;
    return undefined;
  }
  return nearby().find(
    (f) => usable(f) && f.id === ref.id && featureRefKey(featureRefFor(spec, f)) === key,
  );
}

function slope(world: World, spec: RingSpec, pos: RingPos) {
  const ground = getPlayerGround(world, spec);
  const height = (s: number, u: number) => {
    const p = vistaOffsetPos(spec, pos, s, u);
    return ground.heightAt(p.ts0, p.s, p.u);
  };
  const ds = (height(1, 0) - height(-1, 0)) / 2;
  const lo = Math.max(-1, -spec.widthM / 2 - pos.u);
  const hi = Math.min(1, spec.widthM / 2 - pos.u);
  const du = (height(0, hi) - height(0, lo)) / (hi - lo);
  return Math.round((Math.atan(Math.hypot(ds, du)) * 180) / Math.PI);
}

/** Construct once per trusted local sidekick, never from the incoming address.
 * The worker owns session lifetime; no global place registry or tick work. */
export function createRefResolver(
  { ownerId, sidekick }: SidekickAddress,
  source = terrain,
  options: RefResolverOptions = {},
) {
  const places = new Places();
  const selection = options.selection ?? createLocalBuildSelectionMirror();
  const getBuilds = options.builds ?? liveBuildsForWorld;

  function handle(world: World, message: Request): Reply | null {
    const { ring, view } = world;
    // Match the context card's six slots and bound geometry work before any queries.
    if (
      !world.flags.has('sidekick') ||
      !ring ||
      !isFullRingSpec(ring) ||
      !isValidPos(view.pos) ||
      !Number.isFinite(view.yaw) ||
      !Number.isFinite(view.pitch) ||
      !ownerId ||
      !sidekick ||
      message?.v !== 1 ||
      message.type !== 'resolveRefs' ||
      message.ownerId !== ownerId ||
      message.sidekick !== sidekick ||
      !Number.isSafeInteger(message.id) ||
      !Array.isArray(message.refs) ||
      message.refs.length > 6
    )
      return null;

    const ctx = sharedRingContext(ring);
    let candidates: readonly Feature[] | undefined;
    const nearby = () => (candidates ??= source.featuresNear(ring, view.pos, SEARCH_M));
    let surveyHit: ReturnType<typeof surveyViewWithHit> | undefined;
    const survey = () =>
      (surveyHit ??= surveyViewWithHit(
        ctx,
        view,
        waterEnabled(world) ? activeWater(world) : null,
        getActiveDigVolume(world)?.store,
        { timeS: world.clock.timeS, repairedMask: getArtificialRepairedMask(world) },
      ));
    const refs: ResolvedSidekickRef[] = [];
    for (const ref of new Set<SidekickRef>(message.refs)) {
      if (typeof ref !== 'string' || ref.length > 64) continue;
      let pos: RingPos | undefined;
      let feature: Feature | undefined;
      let material: number | undefined;
      let selected: ResolvedSidekickRef['selected'];
      if (ref === '@player') pos = view.pos;
      else if (ref === '@target') {
        const hit = survey();
        pos = hit.hitPos;
        material = hit.result.material;
      } else if (ref === '@selected') {
        if (!world.flags.has(SIDEKICK_BUILD_FLAG)) continue;
        const hit = survey();
        const visibleM =
          hit.hitDistM !== undefined && Number.isFinite(hit.hitDistM)
            ? Math.max(0, hit.hitDistM)
            : groundSurveyRangeM(ring);
        const projected = extractSelectedSummary(
          selection.resolve(world, getBuilds(world), visibleM),
        );
        if (!projected) continue;
        pos = projected.pos;
        selected = projected.selected;
      } else if (ref.startsWith('@place:')) pos = places.lookup(ringKey(ring), ref.slice(7));
      else if (ref.startsWith('feature:')) {
        feature = landmark(ref.slice(8), ring, view, nearby);
        pos = feature?.pos;
      }
      if (!isValidPos(pos) || Math.abs(pos.u) > ctx.halfWidthM) continue;
      const surface = material ?? materialAt(ctx, pos.ts0, pos.s, pos.u);
      const slopeDeg = surface === ctx.materialIds.water ? 0 : slope(world, ring, pos);
      if (!Number.isSafeInteger(surface) || !Number.isFinite(slopeDeg)) continue;
      const binding: ResolvedSidekickRef = {
        ref,
        pos: position(pos),
        radiusM: feature?.sizeM ?? DEFAULT_RADIUS_M,
        surface,
        slopeDeg,
      };
      if (feature) binding.featureKind = feature.kind;
      if (selected) binding.selected = selected;
      refs.push(binding);
    }
    return { v: 1, type: 'refsResolved', ownerId, sidekick, id: message.id, refs };
  }
  return { places, selection, handle };
}
