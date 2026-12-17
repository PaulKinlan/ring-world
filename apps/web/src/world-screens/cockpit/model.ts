// Pure cockpit telemetry formatting (`web-world-screen-cockpit`, #4901, design 44):
// Feeds speed, height, heading, and next waypoint straight from `apps/web/src/craft`,
// `apps/web/src/flight-deck/telemetry.ts`, and `apps/web/src/waypoints/model.ts` so every readout
// matches the existing Flight Deck / Craft HUD with zero new craft instruments.
import type { CraftTelemetry, RingPos, RingSpec, Waypoint } from '@arcward/core';
import { datan2, dhypot, floorMod } from '@arcward/detmath';
import {
  computeFlightDeckTelemetry,
  formatCompassCardinal,
  formatSigned,
} from '../../flight-deck/telemetry.ts';
import {
  cardinalForDeg,
  formatDistanceM,
  formatEtaS,
  safeSignedDeltaS,
} from '../../waypoints/model.ts';
import type { CockpitCraftTier } from './pose.ts';

/** Target cockpit instrument update rate (10 Hz, task spec). */
export const COCKPIT_REFRESH_HZ = 10;
/** Milliseconds between cockpit panel text updates (100 ms = 10 Hz). */
export const COCKPIT_REFRESH_MS = 1000 / COCKPIT_REFRESH_HZ;

const RAD_TO_DEG = 180 / Math.PI;

export interface CockpitModelInput {
  readonly spec: RingSpec;
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly craft: CraftTelemetry & { readonly tier: CockpitCraftTier };
  readonly waypoints?: readonly Waypoint[] | null;
}

export interface CockpitViewModel {
  readonly tier: CockpitCraftTier;
  readonly craftLabel: string;
  readonly statusLabel: string;
  readonly boostText: string;
  readonly boostPct: number;
  readonly boostActive: boolean;
  readonly speedValue: string;
  readonly speedSub: string;
  readonly heightValue: string;
  readonly heightSub: string;
  readonly headingValue: string;
  readonly headingSub: string;
  readonly pitchDeg: number;
  readonly bankDeg: number;
  readonly waypointLabel: string;
  readonly waypointDistance: string;
  readonly waypointSub: string;
  readonly hasWaypoint: boolean;
}

function sanitizeLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c < 0x20 || c === 0x7f || (c >= 0x80 && c <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out.trim().slice(0, 64);
}

interface NextWaypointSummary {
  readonly hasWaypoint: boolean;
  readonly label: string;
  readonly distance: string;
  readonly sub: string;
}

function resolveNextWaypoint(
  spec: RingSpec,
  pos: RingPos,
  speedMps: number,
  waypoints: readonly Waypoint[] | null | undefined,
): NextWaypointSummary {
  if (!Array.isArray(waypoints) || waypoints.length === 0) {
    return {
      hasWaypoint: false,
      label: 'No waypoint',
      distance: '—',
      sub: 'Set one in Atlas',
    };
  }
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 1_000_000;

  // Pick the nearest valid waypoint (matches "next waypoint" along the player's route).
  let best: { wp: Waypoint; ds: number; du: number; d3: number } | null = null;
  for (const wp of waypoints) {
    if (!wp?.pos) continue;
    const ds = safeSignedDeltaS(pos, wp.pos, circ);
    const du = (Number.isFinite(wp.pos.u) ? wp.pos.u : 0) - (Number.isFinite(pos.u) ? pos.u : 0);
    const dh = (Number.isFinite(wp.pos.h) ? wp.pos.h : 0) - (Number.isFinite(pos.h) ? pos.h : 0);
    const d3 = dhypot(dhypot(ds, du), dh);
    if (!Number.isFinite(d3)) continue;
    if (!best || d3 < best.d3) {
      best = { wp, ds, du, d3 };
    }
  }
  if (!best) {
    return {
      hasWaypoint: false,
      label: 'No waypoint',
      distance: '—',
      sub: 'Set one in Atlas',
    };
  }

  const horiz = dhypot(best.ds, best.du);
  const bearingDeg = horiz > 0.001 ? floorMod(datan2(best.du, best.ds) * RAD_TO_DEG, 360) : 0;
  const bearingStr = `${Math.round(bearingDeg).toString().padStart(3, '0')}° ${cardinalForDeg(bearingDeg)}`;
  const effectiveSpeed = Number.isFinite(speedMps) && speedMps > 2 ? speedMps : 25;
  const etaText = best.d3 > 1 ? formatEtaS(best.d3 / effectiveSpeed) : 'Arrived';
  const label = sanitizeLabel(best.wp.label) || `Waypoint #${best.wp.id}`;

  return {
    hasWaypoint: true,
    label,
    distance: formatDistanceM(best.d3),
    sub: `${bearingStr} · ETA ${etaText}`,
  };
}

/**
 * Computes cockpit instrument readouts directly from `computeFlightDeckTelemetry`, matching
 * `apps/web/src/flight-deck/ui.ts` formatting verbatim.
 */
export function buildCockpitViewModel(input: CockpitModelInput): CockpitViewModel {
  const { spec, pos, look, craft, waypoints } = input;
  const t = computeFlightDeckTelemetry({
    spec,
    pos,
    look,
    profile: craft.tier,
    craft,
    boostCharge01: craft.energy,
    boosting: craft.boostActive,
  });

  const machStr = t.mach === null ? 'VAC' : `M ${t.mach.toFixed(2)}`;
  const hdgRounded = Math.round(floorMod(t.headingDeg, 360)) % 360;
  const hdgStr = `${hdgRounded.toString().padStart(3, '0')}° ${formatCompassCardinal(t.headingDeg)}`;
  const wp = resolveNextWaypoint(spec, pos, t.speedMps, waypoints);

  return {
    tier: craft.tier,
    craftLabel: craft.tier === 'ship' ? 'Ship' : 'Flycycle',
    statusLabel: t.statusLabel,
    boostText: t.boostActive ? `${t.boostChargePct}% BOOST` : `${t.boostChargePct}%`,
    boostPct: t.boostChargePct,
    boostActive: t.boostActive,
    speedValue: `${t.speedMps.toFixed(1)} m/s`,
    speedSub: `${t.speedKph.toFixed(0)} km/h · ${machStr}`,
    heightValue: `${t.altAglM.toFixed(0)} m AGL`,
    heightSub: `${t.altMslM.toFixed(0)} m MSL · VSI ${formatSigned(t.verticalVelMps, 1)} m/s`,
    headingValue: hdgStr,
    headingSub: `P ${formatSigned(t.pitchDeg, 1)}° · R ${formatSigned(t.bankDeg, 1)}°`,
    pitchDeg: t.pitchDeg,
    bankDeg: t.bankDeg,
    waypointLabel: wp.label,
    waypointDistance: wp.distance,
    waypointSub: wp.sub,
    hasWaypoint: wp.hasWaypoint,
  };
}

/** Stable signature so HTML-in-canvas only repaints when rendered cockpit strings change. */
export function cockpitSignature(vm: CockpitViewModel): string {
  return [
    vm.tier,
    vm.statusLabel,
    vm.boostText,
    vm.speedValue,
    vm.speedSub,
    vm.heightValue,
    vm.heightSub,
    vm.headingValue,
    vm.headingSub,
    vm.waypointLabel,
    vm.waypointDistance,
    vm.waypointSub,
  ].join('|');
}
