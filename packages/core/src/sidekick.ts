// Design 39: deterministic sim inputs and results, never prompts or model output.
import type { Orientation, RingPos } from './coords.ts';
import type { FeatureKind } from './explore.ts';
import type { RingSpec } from './ring-spec.ts';
import type { MaterialId } from './worldgen.ts';

/** `${ownerId}:${n}`. An address, not proof of ownership. */
export type SidekickId = string;
/** Opaque ids must be aliased before entering model context (design 40 A1.2). */
export type SidekickRef =
  | '@player'
  | '@target'
  | '@selected'
  | `@place:${string}`
  | `feature:${string}`;

export type SidekickBehaviour =
  | { kind: 'follow'; keepDistM: number }
  | { kind: 'go_to'; to: SidekickRef }
  | {
      kind: 'terraform';
      area: SidekickRef;
      radiusM: number;
      shape: 'dig' | 'fill' | 'flatten' | 'smooth';
    }
  | { kind: 'dig_down'; at: SidekickRef; depthM: number }
  | { kind: 'survey'; area: SidekickRef; radiusM: number }
  | { kind: 'wait' }
  | { kind: 'return' };

/** Receivers must check the owner against the authenticated session. */
export interface SidekickAddress {
  ownerId: string;
  sidekick: SidekickId;
}

export interface SidekickTask extends SidekickAddress {
  id: string;
  commandId: string;
  behaviour: SidekickBehaviour;
}

export interface SidekickState extends SidekickAddress {
  pose: { pos: RingPos; look: Orientation };
  mode: 'walk' | 'fly';
  /** Active task first, followed by pending tasks. */
  queue: readonly SidekickTask[];
  status: 'idle' | 'running' | 'stuck' | 'blocked';
}

export interface SidekickEvent extends SidekickAddress {
  taskId: string;
  commandId: string;
  event: 'done' | 'stuck' | 'blocked' | 'refused';
  reason: 'completed' | 'unreachable' | 'unresolved' | 'protected' | 'budget' | 'owner' | 'invalid';
}

/** Only successful bindings are returned. No labels or descriptions from other players. */
export interface ResolvedSidekickRef {
  ref: SidekickRef;
  pos: RingPos;
  radiusM: number;
  surface: MaterialId;
  slopeDeg: number;
  featureKind?: FeatureKind;
  /** Only for @selected (design 77 §4). pos is the centre; instance identity stays in sim. */
  selected?: {
    /** Full extents in metres along the ring, across it and vertically. */
    bounds: { sizeS: number; sizeU: number; heightM: number };
    partCount: number;
  };
}

/** Maximum sidekick drones carried in a bounded render state projection. */
export const MAX_RENDER_SIDEKICKS = 8;

/** Closed-vocabulary active work indicator for rendering the SK4 drone (39 §3). */
export const SIDEKICK_RENDER_WORKS = ['idle', 'travel', 'dig', 'survey'] as const;

export type SidekickRenderWork = (typeof SIDEKICK_RENDER_WORKS)[number];

/** Runtime guard validating a closed-vocabulary `SidekickRenderWork` tag. */
export function isSidekickRenderWork(value: unknown): value is SidekickRenderWork {
  return value === 'idle' || value === 'travel' || value === 'dig' || value === 'survey';
}

/**
 * Bounded render-only projection of a sidekick (`MainToRender`).
 * Excludes `ownerId`, session credentials, task queues, command ids, and ref strings.
 */
export interface SidekickRenderState {
  readonly sidekick: SidekickId;
  readonly pose: { readonly pos: RingPos; readonly look: Orientation };
  readonly mode: SidekickState['mode'];
  readonly work: SidekickRenderWork;
  readonly status?: SidekickState['status'];
  /** Optional active work focus in ring coordinates for dig/survey effects. */
  readonly workPos?: RingPos;
  /** Forwarded accessibility hint when driving particle sparks and beacon pulses. */
  readonly reducedMotion?: boolean;
}

/**
 * Additive `MainToRender` update or removal signal for sidekick drone rendering:
 * pass `{ state }` to upsert by `state.sidekick`, `{ state: null, sidekick }` to
 * remove one drone by id, or `{ state: null }` to clear all drones.
 */
export type SidekickRenderUpdate =
  | { readonly state: SidekickRenderState; readonly sidekick?: never }
  | { readonly state: null; readonly sidekick?: SidekickId };

/** One runner's hand-off (39 §7). Session credentials and lease stay outside worker state. */
export interface SidekickSnapshot {
  spec: RingSpec;
  state: SidekickState;
  /** Sim-encoded edits for the queued task area plus margin only, not the world edit log. */
  areaEdits: ArrayBuffer;
}
