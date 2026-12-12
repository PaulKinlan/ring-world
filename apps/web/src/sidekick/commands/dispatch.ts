import type { MainToSim, SidekickBehaviour } from './contract.ts';
import { parseSidekickCommand } from './grammar.ts';

type Message = Extract<MainToSim, { type: 'sidekickTask' | 'sidekickRecall' | 'sidekickUndo' }>;

export interface CommandSession {
  ownerId: string;
  sidekick: string;
  nextCommandId(): string;
  /** From confirmed edits, including those initiated outside the grammar. */
  lastEditTaskId(): string | undefined;
  send(message: Message): void;
}

// Distances are fixed by the game, never parsed from the utterance.
const behaviours = {
  follow: { kind: 'follow', keepDistM: 3 },
  stay: { kind: 'wait' },
  'flatten here': { kind: 'terraform', shape: 'flatten', area: '@player', radiusM: 3 },
  'dig down': { kind: 'dig_down', at: '@player', depthM: 2 },
} satisfies Record<string, SidekickBehaviour>;

export function createSidekickCommands(session: CommandSession) {
  const { ownerId, sidekick } = session;
  function recall() {
    session.send({
      v: 1,
      type: 'sidekickRecall',
      ownerId,
      sidekick,
      commandId: session.nextCommandId(),
    });
  }

  /** True consumes the input before any free-form planner, even if nothing is undoable. */
  function handle(text: string): boolean {
    const phrase = parseSidekickCommand(text);
    if (!phrase) return false;
    if (phrase === 'stop' || phrase === 'come back') {
      recall();
    } else if (phrase === 'undo that') {
      const taskId = session.lastEditTaskId();
      if (taskId)
        session.send({
          v: 1,
          type: 'sidekickUndo',
          ownerId,
          sidekick,
          commandId: session.nextCommandId(),
          taskId,
        });
    } else {
      // One fixed command produces exactly one task.
      const commandId = session.nextCommandId();
      session.send({
        v: 1,
        type: 'sidekickTask',
        task: { id: commandId, ownerId, sidekick, commandId, behaviour: { ...behaviours[phrase] } },
      });
    }
    return true;
  }
  return { handle, recall };
}
