import {
  deltaPosS,
  type Feature,
  featureRefKey,
  type MainToSim,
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
import type { View, World } from '../core/types.ts';
import { getActiveDigVolume } from '../digging/state.ts';
import { getPlayerGround, isFullRingSpec } from '../player/system.ts';
import { viewDirection } from '../survey/arch.ts';
import { getArtificialRepairedMask } from '../survey/artificial-state.ts';
import { surveyViewWithHit } from '../survey/survey.ts';
import { activeWater, sharedRingContext, waterEnabled } from '../water/state.ts';
import { Places, position } from './places.ts';

type Request = Extract<MainToSim, { type: 'resolveRefs' }>;
type Reply = Extract<SimToMain, { type: 'refsResolved' }>;
const DEFAULT_RADIUS_M = 6;
const SEARCH_M = 600;
const terrain: FeatureSource = {
  featuresNear: (spec, pos, radius) => featuresNear(sharedRingContext(spec), pos, radius),
};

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
export function createRefResolver({ ownerId, sidekick }: SidekickAddress, source = terrain) {
  const places = new Places();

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
    const refs: ResolvedSidekickRef[] = [];
    for (const ref of new Set<SidekickRef>(message.refs)) {
      if (typeof ref !== 'string' || ref.length > 64) continue;
      let pos: RingPos | undefined;
      let feature: Feature | undefined;
      let material: number | undefined;
      if (ref === '@player') pos = view.pos;
      else if (ref === '@target') {
        const hit = surveyViewWithHit(
          ctx,
          view,
          waterEnabled(world) ? activeWater(world) : null,
          getActiveDigVolume(world)?.store,
          { timeS: world.clock.timeS, repairedMask: getArtificialRepairedMask(world) },
        );
        pos = hit.hitPos;
        material = hit.result.material;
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
      refs.push(binding);
    }
    return { v: 1, type: 'refsResolved', ownerId, sidekick, id: message.id, refs };
  }
  return { places, handle };
}
