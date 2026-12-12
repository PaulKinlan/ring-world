// Craft-specific cockpit panel placement (`web-world-screen-cockpit`, #4901, design 44).
// Uses Arcward's local `(s, u, h)` camera frame (yaw=0 -> +s, yaw=+pi/2 -> +u, pitch>0 -> +h).
import { type CraftTelemetry, normalisePos, type RingPos, type RingSpec } from '@arcward/core';
import type { WorldScreenPose } from '@arcward/render';

export type CockpitCraftTier = 'flycycle' | 'ship';

export interface CockpitPlacementSpec {
  readonly widthM: number;
  readonly heightM: number;
  readonly forwardM: number;
  readonly downM: number;
  readonly tiltUpRad: number;
}

/** Per-craft dash geometry: compact handlebar console on Flycycle, wider glass dash in Ship. */
export const COCKPIT_PLACEMENT_BY_CRAFT: Readonly<Record<CockpitCraftTier, CockpitPlacementSpec>> =
  Object.freeze({
    flycycle: Object.freeze({
      widthM: 0.34,
      heightM: 0.17,
      forwardM: 0.72,
      downM: 0.22,
      tiltUpRad: 0.24,
    }),
    ship: Object.freeze({
      widthM: 0.56,
      heightM: 0.24,
      forwardM: 0.96,
      downM: 0.34,
      tiltUpRad: 0.24,
    }),
  });

export interface CockpitPanelPlacement {
  readonly tier: CockpitCraftTier;
  readonly pose: WorldScreenPose;
  readonly sizeM: readonly [widthM: number, heightM: number];
}

/** True iff `craft` is mounted in a craft that carries a cockpit panel (Flycycle or Ship). */
export function isCockpitCraft(
  craft: Pick<CraftTelemetry, 'tier' | 'mounted'> | null | undefined,
): craft is Pick<CraftTelemetry, 'mounted'> & { readonly tier: CockpitCraftTier } {
  return Boolean(
    craft && craft.mounted === true && (craft.tier === 'flycycle' || craft.tier === 'ship'),
  );
}

/**
 * Computes the cockpit panel pose anchored inside the active craft's forward console, facing back
 * toward the pilot's eyes (`yawRad = lookYaw + pi`) and tilted slightly upward for legibility.
 */
export function computeCockpitPanelPose(
  spec: Pick<RingSpec, 'circumferenceM'>,
  viewPos: RingPos,
  look: readonly [number, number],
  tier: CockpitCraftTier,
): CockpitPanelPlacement {
  const cfg = COCKPIT_PLACEMENT_BY_CRAFT[tier];
  const yaw = Number.isFinite(look[0]) ? look[0] : 0;
  const pitch = Number.isFinite(look[1]) ? Math.max(-1.45, Math.min(1.45, look[1])) : 0;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fwd: readonly [number, number, number] = [cp * cy, cp * sy, sp];
  const up: readonly [number, number, number] = [-sp * cy, -sp * sy, cp];

  const ds = fwd[0] * cfg.forwardM - up[0] * cfg.downM;
  const du = fwd[1] * cfg.forwardM - up[1] * cfg.downM;
  const dh = fwd[2] * cfg.forwardM - up[2] * cfg.downM;

  const pos = normalisePos(
    {
      ts0: viewPos.ts0,
      s: viewPos.s + ds,
      u: viewPos.u + du,
      h: viewPos.h + dh,
    },
    spec.circumferenceM,
  );

  return {
    tier,
    pose: {
      pos,
      yawRad: yaw + Math.PI,
      pitchRad: -pitch + cfg.tiltUpRad,
    },
    sizeM: [cfg.widthM, cfg.heightM],
  };
}
