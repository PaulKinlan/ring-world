// Draft-only subset of contract-sidekick-messages. Remove when #4864 lands.
export type SidekickBehaviour =
  | { kind: 'follow'; keepDistM: number }
  | { kind: 'wait' }
  | { kind: 'terraform'; area: '@player'; radiusM: number; shape: 'flatten' }
  | { kind: 'dig_down'; at: '@player'; depthM: number };
type Identity = { ownerId: string; sidekick: string };
export type MainToSim =
  | {
      v: 1;
      type: 'sidekickTask';
      task: Identity & { id: string; commandId: string; behaviour: SidekickBehaviour };
    }
  | ({ v: 1; type: 'sidekickRecall' } & Identity)
  | ({ v: 1; type: 'sidekickUndo'; taskId: string } & Identity);
