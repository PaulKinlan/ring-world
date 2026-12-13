// Design 39: deterministic sim inputs and results, never prompts or model output.
import type { Orientation, RingPos } from './coords.ts';
import type { FeatureKind } from './explore.ts';
import type { RingSpec } from './ring-spec.ts';
import type { MaterialId } from './worldgen.ts';

/** `${ownerId}:${n}`. An address, not proof of ownership. */
export type SidekickId = string;
/** Opaque ids must be aliased before entering model context (design 40 A1.2). */
export type SidekickRef = '@player' | '@target' | `@place:${string}` | `feature:${string}`;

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
}

/** One runner's hand-off (39 §7). Session credentials and lease stay outside worker state. */
export interface SidekickSnapshot {
  spec: RingSpec;
  state: SidekickState;
  /** Sim-encoded edits for the queued task area plus margin only, not the world edit log. */
  areaEdits: ArrayBuffer;
}
