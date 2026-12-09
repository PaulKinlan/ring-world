// Isolated temporary contract mirrors matching open PRs:
// - PR #1406 (`sim-system-space`)
// - PR #1405 (`render-system-space`)
// - PR #1400 (`ui-universe-chart`)
// Deleted and swapped to direct `@arcward/{sim,ui}` imports once those PRs land on `main`.
import { floorMod, fromAbsS, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

export const SYSTEM_SPACE_FLAG = 'system-space';
export const SYSTEM_SPACE_AU_M = 1.495978707e11;
export const SYSTEM_SPACE_PORT_ABOVE_RIM_M = 2_000;
export const SYSTEM_SPACE_LAUNCH_DURATION_S = 6;
export const SYSTEM_SPACE_RETURN_DURATION_S = 5;

export const UNIVERSE_CHART_EVENT = 'arcward:universe-chart';
export const UNIVERSE_CHART_READY_EVENT = 'arcward:universe-chart-ready';
export const UNIVERSE_CHART_ACTION_EVENT = 'arcward:universe-chart-action';
export const SYSTEM_SPACE_RENDER_EVENT = 'arcward:system-space-render';

export type UniverseFlightMode = 'on-ring' | 'rim-launch' | 'system-space' | 'whole-ring-reveal';

export interface UniverseSystemEntry {
  readonly id: string;
  readonly name: string;
  readonly starClass: string;
  readonly ringClass: string;
  readonly xNorm: number;
  readonly yNorm: number;
  readonly distanceLy: number;
  readonly gateLinked: boolean;
  readonly discovered: boolean;
  readonly address: string;
}

export interface UniverseChartPanelDetail {
  readonly active: boolean;
  readonly openDialog?: boolean;
  readonly mode: UniverseFlightMode;
  readonly speedKms: number;
  readonly starRangeAu: number;
  readonly rimSpinKms: number;
  readonly currentSystemId: string;
  readonly currentSystemName: string;
  readonly hasJumpDrive: boolean;
  readonly gateNearby: boolean;
  readonly systems: readonly UniverseSystemEntry[];
  readonly statusMessage?: string;
}

export type UniverseChartActionDetail =
  | { readonly action: 'launch-rim-port' }
  | { readonly action: 'return-rim-port' }
  | { readonly action: 'select-system'; readonly systemId: string }
  | {
      readonly action: 'jump-system';
      readonly systemId: string;
      readonly method: 'gate' | 'jump-drive';
    };

export interface SystemSpaceRenderSnapshot {
  readonly active: boolean;
  readonly blendAlpha?: number;
  readonly camStarPosM?: readonly [number, number, number];
  readonly camForward?: readonly [number, number, number];
  readonly camRight?: readonly [number, number, number];
  readonly camUp?: readonly [number, number, number];
  readonly ringPos?: RingPos;
  readonly fovRad?: number;
  readonly launchArcProgress?: number;
  readonly gateAnglesRad?: readonly number[];
  readonly shadowPhaseRad?: number;
}

export interface MirroredRimPort {
  readonly id: string;
  readonly name: string;
  readonly index: number;
  readonly rimSide: 'south' | 'north';
  readonly hasBuildersGate: boolean;
  readonly pos: Readonly<RingPos>;
  readonly dockPos: Readonly<RingPos>;
  readonly sNorm: number;
}

const TWO_PI = 2 * Math.PI;

export function starOrbitDistanceForRing(ring: RingSpec): number {
  if (ring.light.kind === 'squares') return ring.radiusM;
  const lum =
    Number.isFinite(ring.star.luminositySun) && ring.star.luminositySun > 0
      ? ring.star.luminositySun
      : 1;
  return Math.sqrt(lum) * SYSTEM_SPACE_AU_M;
}

export function primaryRimPortsForRing(ring: RingSpec): MirroredRimPort[] {
  const halfWidthM = Math.max(0, ring.widthM * 0.5);
  const portU = Math.max(0, halfWidthM - Math.min(500, halfWidthM * 0.05));
  const rimTopH = Math.max(0, ring.rimWallHeightM) + SYSTEM_SPACE_PORT_ABOVE_RIM_M;
  const dockH = rimTopH + 400;
  const count = 4;
  const out: MirroredRimPort[] = [];
  for (let i = 0; i < count; i++) {
    const sNorm = (i + 0.5) / count;
    const absS = sNorm * ring.circumferenceM;
    const ts = fromAbsS(absS, ring.circumferenceM);
    const rimSide: 'south' | 'north' = i % 2 === 0 ? 'north' : 'south';
    const u = rimSide === 'north' ? portU : -portU;
    out.push({
      id: `rp:${i}:${rimSide}`,
      name: `Rim Gate ${i + 1}`,
      index: i,
      rimSide,
      hasBuildersGate: i % 2 === 0,
      pos: { ts0: ts.ts0, s: ts.s, u, h: rimTopH },
      dockPos: { ts0: ts.ts0, s: ts.s, u, h: dockH },
      sNorm,
    });
  }
  return out;
}

export function starPosForRingCoordInto(
  ring: RingSpec,
  pos: Readonly<RingPos>,
  clockTimeS: number,
  outPos: [number, number, number],
): number {
  const rotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
  const ringPhaseRad = floorMod((clockTimeS / rotS) * TWO_PI, TWO_PI);
  const circ = ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const absS = pos.ts0 * TILE_BASE_M + pos.s;
  const theta = ringPhaseRad + (absS / circ) * TWO_PI;
  const rLocal = Math.max(1, ring.radiusM - pos.h);
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  if (ring.light.kind === 'squares') {
    outPos[0] = rLocal * c;
    outPos[1] = pos.u;
    outPos[2] = rLocal * s;
  } else {
    const orbitDist = starOrbitDistanceForRing(ring);
    const orbitPhase =
      ring.light.kind === 'orbital' ? ring.light.orbit.phase : ring.light.artificial.phase;
    const tilt = ring.light.kind === 'orbital' ? ring.light.orbit.tiltRad : 0.25;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    outPos[0] = orbitDist * Math.cos(orbitPhase) + rLocal * c;
    outPos[1] = pos.u * ct - rLocal * s * st;
    outPos[2] = orbitDist * Math.sin(orbitPhase) + pos.u * st + rLocal * s * ct;
  }

  return ring.light.kind === 'squares'
    ? floorMod(
        ring.light.plates.phase + (clockTimeS / Math.max(1, ring.light.plates.periodS)) * TWO_PI,
        TWO_PI,
      )
    : 0;
}

export function smootherstep01(t: number): number {
  const x = t <= 0 ? 0 : Math.min(t, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}
