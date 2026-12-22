import { deltaPosS, normalisePos, type RingSpec } from '@arcward/core';
import { getBuildingPartSpec } from '../building/catalog.ts';
import type { BuildingPartRecord } from '../building/types.ts';
import type { View, World } from '../core/types.ts';
import { viewDirection } from '../survey/arch.ts';

type Part = Pick<BuildingPartRecord, 'kind' | 'pos' | 'yawRad' | 'scaleX' | 'scaleY' | 'scaleZ'>;
// Live parts grouped by sim-local instance handle, never by player-supplied author text.
type Builds = ReadonlyMap<number, readonly Part[]>;

function box(part: Part) {
  const spec = getBuildingPartSpec(part.kind);
  return {
    c: Math.cos(part.yawRad),
    s: Math.sin(part.yawRad),
    x: (spec.sizeS * part.scaleX) / 2,
    y: (spec.sizeU * part.scaleY) / 2,
    height: spec.heightM * part.scaleZ,
  };
}

/** Intersect individual catalogue boxes in their local axes, not the empty space
 * inside the whole build's bounds. Clip the ray at the survey hit. */
function underReticle(view: View, circumferenceM: number, builds: Builds, limitM: number) {
  const [ds, du, dh] = viewDirection(view.yaw, view.pitch);
  let closest: number | undefined;
  for (const [id, parts] of builds) {
    if (!Number.isSafeInteger(id)) continue;
    for (const part of parts) {
      const { c, s, x, y, height } = box(part);
      const along = deltaPosS(part.pos, view.pos, circumferenceM);
      const across = view.pos.u - part.pos.u;
      let near = 0;
      let far = limitM;
      function clip(origin: number, direction: number, half: number) {
        if (direction === 0) return Math.abs(origin) <= half;
        const a = (-half - origin) / direction;
        const b = (half - origin) / direction;
        near = Math.max(near, Math.min(a, b));
        far = Math.min(far, Math.max(a, b));
        return near <= far;
      }
      if (
        clip(along * c + across * s, ds * c + du * s, x) &&
        clip(across * c - along * s, du * c - ds * s, y) &&
        clip(view.pos.h - part.pos.h - height / 2, dh, height / 2) &&
        (near < limitM || closest === undefined || id < closest)
      ) {
        closest = id;
        limitM = near;
      }
    }
  }
  return closest;
}

function binding(instanceId: number, parts: readonly Part[] | undefined, circumferenceM: number) {
  if (!parts) return;
  const anchor = parts[0]?.pos;
  if (!anchor) return;
  let minS = Infinity;
  let minU = Infinity;
  let minH = Infinity;
  let maxS = -Infinity;
  let maxU = -Infinity;
  let maxH = -Infinity;
  for (const part of parts) {
    const { c, s, x, y, height } = box(part);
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
    ref: '@selected' as const,
    instanceId,
    pos,
    bounds: { sizeS: maxS - minS, sizeU: maxU - minU, heightM: maxH - minH },
    partCount: parts.length,
  };
}

function enabled(world: World) {
  return world.flags.has('sidekick') && world.flags.has('sidekick-build');
}

/** One per trusted resolver session, like Places. Resolution grants no edit rights. */
export class BuildSelection {
  #last?: { ring: RingSpec; id: number };

  select(world: World, id: number | null) {
    this.#last =
      enabled(world) && world.ring && id !== null && Number.isSafeInteger(id)
        ? { ring: world.ring, id }
        : undefined;
  }

  /** Pass the current ring's live builds and the survey's unobstructed distance in metres. */
  resolve(world: World, builds: Builds, visibleM: number) {
    const { ring, view } = world;
    if (!enabled(world) || !ring) return;
    if (this.#last?.ring === ring) {
      const parts = builds.get(this.#last.id);
      if (parts?.length) return binding(this.#last.id, parts, ring.circumferenceM);
    }
    this.#last = undefined;
    if (!Number.isFinite(view.yaw) || !Number.isFinite(view.pitch) || !(visibleM > 0)) return;
    const id = underReticle(view, ring.circumferenceM, builds, visibleM);
    if (id !== undefined) return binding(id, builds.get(id), ring.circumferenceM);
  }
}
