import { describe, expect, it } from 'vitest';
import { projectSidekick, type SidekickPanelInput } from './model.ts';

const address = { ownerId: 'pilot', sidekick: 'pilot:1' };
const edit = {
  ...address,
  id: 'job',
  commandId: 'request',
  behaviour: { kind: 'dig_down', at: '@target', depthM: 3 },
} as const;
const idle: SidekickPanelInput = { state: { ...address, mode: 'walk', queue: [], status: 'idle' } };

describe('sidekick panel projection', () => {
  it('defaults to idle without assuming consent or an undo history', () => {
    expect(projectSidekick(idle)).toMatchObject({
      status: 'Idle · On foot',
      current: 'No current job',
      queue: [],
      undo: null,
      enabled: false,
      available: false,
    });
  });
  it('splits the active job from the pending queue without exposing identifiers', () => {
    const queue = [edit, { ...edit, id: 'next', behaviour: { kind: 'return' } as const }];
    expect(
      projectSidekick({
        state: { ...idle.state, mode: 'fly', status: 'running', queue },
        undoableTask: edit,
      }),
    ).toMatchObject({
      status: 'Working · Flying',
      current: 'Dig down 3 m',
      queue: ['Return to you'],
      undo: null,
    });
  });
  it('only offers the confirmed eligible edit for this sidekick', () => {
    const event = {
      ...address,
      taskId: edit.id,
      commandId: edit.commandId,
      event: 'done',
      reason: 'completed',
    } as const;
    expect(projectSidekick({ ...idle, event }).undo).toBeNull();
    expect(projectSidekick({ ...idle, event, undoableTask: edit })).toMatchObject({
      message: 'Job complete',
      undo: { id: 'job', label: 'Dig down 3 m' },
    });
    for (const task of [
      { ...edit, ownerId: 'other' },
      { ...edit, sidekick: 'pilot:2' },
      { ...edit, behaviour: { kind: 'wait' } as const },
    ]) {
      expect(projectSidekick({ ...idle, undoableTask: task }).undo).toBeNull();
    }
  });
  it.each([
    ['stuck', 'unreachable', 'Stuck: cannot reach the destination'],
    ['blocked', 'protected', 'Blocked: protected ground'],
    ['refused', 'budget', 'Refused: work limit reached'],
  ] as const)('explains %s and preserves long literal replies', (event, reason, message) => {
    const lastReply = '<img>'.repeat(300);
    const input = {
      ...idle,
      lastReply,
      event: { ...address, event, reason, taskId: edit.id, commandId: edit.commandId },
    };
    expect(projectSidekick(input)).toMatchObject({ message, lastReply });
    expect(projectSidekick({ ...input, event: { ...input.event, ownerId: 'other' } }).message).toBe(
      '',
    );
  });
  it('requires a supported session and explicit consent', () => {
    expect(projectSidekick({ ...idle, handoff: { available: false, enabled: true } }).enabled).toBe(
      false,
    );
    expect(projectSidekick({ ...idle, handoff: { available: true, enabled: false } }).enabled).toBe(
      false,
    );
    expect(projectSidekick({ ...idle, handoff: { available: true, enabled: true } }).enabled).toBe(
      true,
    );
  });
});
