// Worker message shapes for the hull walk (idea G10, design 60, Refs #4954):
// - Page -> sim (`hullWalk`): cycle out / in, trigger tether recall, or push comfort settings.
// - Sim -> page (`hullWalkState`): live hull-walk state plus any `released` / `tetherReturn` events.
// - Page -> render (`setHullView`): live exterior camera / comfort basis / nearby hatches for `HullPass`.
import type { RingPos } from './coords.ts';

/** Lifecycle phase of the hull-walk controller. */
export type HullWalkWirePhase = 'inside' | 'walking' | 'drifting' | 'tether-returning';

/** Cause of magnetic boot release on the underside hull. */
export type HullWalkWireReleaseReason = 'jump' | 'speed' | 'gap' | 'overload' | 'manual';

/** Comfort settings shared between the page, sim tether, and hull renderer (design 60). */
export interface HullWalkComfortMessage {
  /** Shortens the fall and removes camera roll. */
  readonly reducedMotion: boolean;
  /** Keeps a visible floor grid while outside on the hull. */
  readonly showFloorGrid: boolean;
  /** Keeps a fixed artificial horizon (no camera roll). */
  readonly fixedHorizon: boolean;
}

/** Page -> sim command behind `?flags=hull-walk`. */
export type HullWalkCommand =
  | { readonly op: 'enter' }
  | { readonly op: 'exit' }
  | { readonly op: 'recall' }
  | { readonly op: 'setComfort'; readonly comfort: Partial<HullWalkComfortMessage> };

/** Sim -> page state snapshot for the tether indicator and exterior renderer. */
export interface HullWalkWireState {
  readonly active: boolean;
  readonly phase: HullWalkWirePhase;
  readonly footPos: RingPos;
  readonly eyePos: RingPos;
  /** Outer hull deck datum `h` beneath the player, metres (`< foundationH`). */
  readonly deckH: number;
  readonly driftElapsedS: number;
  readonly driftDistanceM: number;
  readonly radialSeparationM: number;
  /** `0..1` while the safety tether reels the player back to the last hatch. */
  readonly tetherProgress: number;
  readonly lastReleaseReason: HullWalkWireReleaseReason | null;
  readonly canExitAtHatch: boolean;
  readonly outwardGravityG: number;
  /** Normalized magnetic clamp load (`0` unloaded .. `>= 1` release). */
  readonly holdLoad: number;
  readonly lastHatchId: string | null;
  readonly surfaceMaterial: string;
}

/** Emitted when the player's magnetic boots release on the outer hull. */
export interface HullWalkWireReleasedEvent {
  readonly type: 'released';
  readonly reason: HullWalkWireReleaseReason;
  readonly hatchId: string;
  readonly timeS: number;
}

/** Emitted when the safety tether engages and when it arrives back at the last hatch. */
export interface HullWalkWireTetherReturnEvent {
  readonly type: 'tetherReturn';
  readonly stage: 'engaged' | 'arrived';
  readonly hatchId: string;
  readonly timeS: number;
  readonly maxDriftDistanceM: number;
  readonly driftDurationS: number;
  readonly reducedMotion: boolean;
}

/** Union of hull-walk events forwarded from the sim worker to the page. */
export type HullWalkWireEvent = HullWalkWireReleasedEvent | HullWalkWireTetherReturnEvent;

/** Sim -> page update: latest hull-walk state plus any events emitted since the prior update. */
export interface HullWalkUpdate {
  readonly state: HullWalkWireState;
  readonly events: readonly HullWalkWireEvent[];
}

/** Minimal hatch descriptor sent to the render worker (`HullPass`). */
export interface HullWalkRenderHatch {
  readonly pos: Pick<RingPos, 'ts0' | 's' | 'u'>;
  readonly radiusM: number;
}

/** Explicit camera basis in local `(s, u, h)` coordinates for comfort modes / roll. */
export interface HullWalkRenderBasis {
  readonly forward: readonly [number, number, number];
  readonly right: readonly [number, number, number];
  readonly up: readonly [number, number, number];
}

/** Page -> render view payload forwarded to `HullPass.setHullView` (`null` when inside). */
export interface HullWalkRenderView {
  readonly active: boolean;
  readonly pos: RingPos;
  readonly deckH?: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad?: number;
  readonly basis?: HullWalkRenderBasis;
  readonly hatches?: readonly HullWalkRenderHatch[];
  readonly lampOn?: boolean;
}
