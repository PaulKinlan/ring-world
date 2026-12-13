// Sidekick author identity validation and authenticated task-scoped `sidekickUndo` (#4876, #5774).
import type { World } from '../core/types.ts';
import { DIG_MAX_AUTHOR_LEN } from '../digging/edit-log.ts';
import { diggingEnabled } from '../digging/state.ts';
import { rollbackWorldDigByTask } from '../digging/system.ts';
import { isFullRingSpec } from '../player/system.ts';
import {
  SIDEKICK_TERRAFORM_FLAG,
  type SidekickAgentAuthor,
  type TerraformUndoOutcome,
} from './types.ts';

const MAX_ID_LEN = 128;
const FORBIDDEN_IDS = new Set(['__proto__', 'constructor', 'prototype']);

/** Validates an opaque session/task/op identifier against empty, oversize, control-char, or prototype keys. */
export function isValidSidekickIdentifier(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed !== value || value.length > MAX_ID_LEN) return false;
  if (FORBIDDEN_IDS.has(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/**
 * Formats and validates `agent:sidekick:<ownerId>:<n>`, verifying that `sidekick` is strictly
 * addressed under `ownerId` (`${ownerId}:${digits}`). Rejects truncated or forged addresses.
 */
export function formatSidekickAuthor(
  ownerId: unknown,
  sidekick: unknown,
): SidekickAgentAuthor | null {
  if (!isValidSidekickIdentifier(ownerId) || !isValidSidekickIdentifier(sidekick)) {
    return null;
  }
  const prefix = `${ownerId}:`;
  if (!sidekick.startsWith(prefix)) return null;
  const suffix = sidekick.slice(prefix.length);
  if (!/^\d+$/.test(suffix)) return null;
  const droneNum = Number.parseInt(suffix, 10);
  if (!Number.isSafeInteger(droneNum) || droneNum < 0) return null;
  const author = `agent:sidekick:${ownerId}:${droneNum}`;
  if (author.length > DIG_MAX_AUTHOR_LEN) return null;
  return {
    ownerId,
    droneNum,
    author,
    authorKind: 'agent',
  };
}

/**
 * Authenticates `sessionOwnerId === cmd.ownerId`, verifies `cmd.sidekick` binds under that
 * owner, and rolls back only `(agent:sidekick:<owner>:<n>, cmd.taskId)` via `rollbackWorldDigByTask`.
 */
export function undoWorldSidekickTask(
  world: World,
  sessionOwnerId: string | null,
  cmd: { readonly ownerId: string; readonly sidekick: string; readonly taskId: string },
): TerraformUndoOutcome {
  const taskId = typeof cmd?.taskId === 'string' ? cmd.taskId : '';
  const ownerId = typeof cmd?.ownerId === 'string' ? cmd.ownerId : '';
  if (!isValidSidekickIdentifier(sessionOwnerId) || ownerId !== sessionOwnerId) {
    return {
      ok: false,
      reason: 'forbidden-owner',
      taskId,
      ownerId,
      removedCount: 0,
      touched: [],
    };
  }
  const agent = formatSidekickAuthor(sessionOwnerId, cmd.sidekick);
  if (!agent || !isValidSidekickIdentifier(taskId)) {
    return {
      ok: false,
      reason: 'invalid',
      taskId,
      ownerId: sessionOwnerId,
      removedCount: 0,
      touched: [],
    };
  }
  if (!world?.flags.has(SIDEKICK_TERRAFORM_FLAG) || !diggingEnabled(world)) {
    return {
      ok: false,
      reason: 'disabled',
      taskId,
      ownerId: sessionOwnerId,
      removedCount: 0,
      touched: [],
    };
  }
  if (!isFullRingSpec(world.ring)) {
    return {
      ok: false,
      reason: 'no-ring',
      taskId,
      ownerId: sessionOwnerId,
      removedCount: 0,
      touched: [],
    };
  }

  const res = rollbackWorldDigByTask(world, agent.author, taskId);
  if (!res) {
    return {
      ok: false,
      reason: 'no-ring',
      taskId,
      ownerId: sessionOwnerId,
      removedCount: 0,
      touched: [],
    };
  }
  if (res.removedCount === 0) {
    return {
      ok: false,
      reason: 'unknown-task',
      taskId,
      ownerId: sessionOwnerId,
      removedCount: 0,
      touched: [],
    };
  }
  return {
    ok: true,
    reason: 'undone',
    taskId,
    ownerId: sessionOwnerId,
    removedCount: res.removedCount,
    touched: res.touched,
  };
}
