import { expect, it, vi } from 'vitest';
import { createSidekickCommands } from './dispatch.ts';

const identity = { ownerId: 'pilot', sidekick: 'pilot:1' };
function session() {
  const send = vi.fn();
  let sequence = 0;
  const commands = createSidekickCommands({
    ...identity,
    send,
    nextCommandId: () => `input-${++sequence}`,
    lastEditTaskId: () => 'previous-edit',
  });
  return { send, ...commands };
}

it('sends recall inline for either phrase and the whistle without waiting for a planner', () => {
  const { send, handle, recall } = session();
  expect(handle('please stop digging')).toBe(false);
  expect(send).not.toHaveBeenCalled();
  expect(handle('STOP')).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(handle('come back')).toBe(true);
  recall();
  expect(send.mock.calls.map(([message]) => message)).toEqual(
    [1, 2, 3].map((n) => ({
      v: 1,
      type: 'sidekickRecall',
      ...identity,
      commandId: `input-${n}`,
    })),
  );
});

it.each([
  ['follow', { kind: 'follow', keepDistM: 3 }],
  ['stay', { kind: 'wait' }],
  ['flatten here', { kind: 'terraform', shape: 'flatten', area: '@player', radiusM: 3 }],
  ['dig down', { kind: 'dig_down', at: '@player', depthM: 2 }],
] as const)('dispatches %s as one owner-bound task', (phrase, behaviour) => {
  const { send, handle } = session();
  expect(handle(phrase)).toBe(true);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    v: 1,
    type: 'sidekickTask',
    task: { ...identity, commandId: 'input-1', id: 'input-1', behaviour },
  });
});

it('targets the last edit, not a task ID dictated by the user', () => {
  const { send, handle } = session();
  expect(handle('undo that pilot:2')).toBe(false);
  expect(handle('undo that')).toBe(true);
  expect(send).toHaveBeenCalledExactlyOnceWith({
    v: 1,
    type: 'sidekickUndo',
    ...identity,
    commandId: 'input-1',
    taskId: 'previous-edit',
  });
});
