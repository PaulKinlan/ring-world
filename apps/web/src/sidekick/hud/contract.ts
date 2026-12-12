// Temporary rule 2 mirror of #5439; replace with @arcward/core before review.
import type { Orientation, RingPos } from '@arcward/core';

type SidekickRef = '@player' | '@target' | `@place:${string}` | `feature:${string}`;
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
interface SidekickAddress {
  ownerId: string;
  sidekick: string;
}
export interface SidekickTask extends SidekickAddress {
  id: string;
  commandId: string;
  behaviour: SidekickBehaviour;
}
export interface SidekickState extends SidekickAddress {
  pose: { pos: RingPos; look: Orientation };
  mode: 'walk' | 'fly';
  queue: readonly SidekickTask[];
  status: 'idle' | 'running' | 'stuck' | 'blocked';
}
export interface SidekickEvent extends SidekickAddress {
  taskId: string;
  commandId: string;
  event: 'done' | 'stuck' | 'blocked' | 'refused';
  reason: 'completed' | 'unreachable' | 'unresolved' | 'protected' | 'budget' | 'owner' | 'invalid';
}
