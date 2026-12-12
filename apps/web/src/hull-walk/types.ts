// Shared hull-walk types on the web side (task web-hull-walk, design 60, idea G10),
// grounded directly on `@arcward/core`'s additive hull-walk worker contract (#5192).
import type {
  HullWalkComfortMessage,
  HullWalkRenderBasis,
  HullWalkRenderHatch,
  HullWalkRenderView,
  HullWalkWireEvent,
  HullWalkWirePhase,
  HullWalkWireReleasedEvent,
  HullWalkWireReleaseReason,
  HullWalkWireState,
  HullWalkWireTetherReturnEvent,
  RingPos,
} from '@arcward/core';

/** Feature flag gating idea G10 (shared with `@arcward/worldgen`, `@arcward/sim`, `@arcward/render`). */
export const HULL_WALK_FLAG = 'hull-walk';

export type HullWalkPhaseLike = Exclude<HullWalkWirePhase, 'inside'>;
export type HullReleaseReasonLike = HullWalkWireReleaseReason;
export type HullWalkComfortSettings = HullWalkComfortMessage;
export type HullReleasedEventLike = HullWalkWireReleasedEvent;
export type HullTetherReturnEventLike = HullWalkWireTetherReturnEvent;
export type HullWalkEventLike = HullWalkWireEvent;
export type { HullWalkRenderBasis, HullWalkRenderHatch, HullWalkRenderView, HullWalkWireState };

/** What the page needs each frame from the sim's hull-walk state (`HullWalkWireState` fits directly). */
export interface HullWalkViewState {
  readonly active: boolean;
  readonly phase: HullWalkPhaseLike;
  readonly footPos?: RingPos;
  readonly eyePos?: RingPos;
  readonly deckH?: number;
  readonly driftElapsedS: number;
  readonly driftDistanceM: number;
  readonly radialSeparationM: number;
  /** 0..1 while the tether reels the player back to the last hatch. */
  readonly tetherProgress: number;
  readonly lastReleaseReason: HullReleaseReasonLike | null;
  readonly canExitAtHatch: boolean;
  readonly outwardGravityG: number;
  /** 0 unloaded .. >= 1 boots let go. */
  readonly holdLoad: number;
  readonly lastHatchId: string | null;
  readonly surfaceMaterial: string;
}

/**
 * Where the page reads the hull walk from and sends its requests to. The live game wires this
 * to the sim and render workers via `createWorkerHullWalkSource`; tests use `createScriptedHullWalkSource`.
 */
export interface HullWalkSource {
  /** Current state while outside the ring, or null while inside. */
  read(): HullWalkViewState | null;
  subscribe(listener: (event: HullWalkEventLike) => void): () => void;
  /** Cycle out through the nearest undercroft hatch onto the hull. */
  enter(): boolean;
  /** Cycle back in through the last hatch (only while standing at it). */
  exit(): boolean;
  /** Ask the tether to reel the player in now. */
  recall(): boolean;
  setComfort(comfort: HullWalkComfortSettings): void;
  /** Optional hook forwarding the live exterior camera + comfort roll to the render worker. */
  syncRender?(
    view: HullWalkViewState | null,
    comfort: HullWalkComfortSettings,
    rollRad: number,
  ): void;
  dispose?(): void;
}
