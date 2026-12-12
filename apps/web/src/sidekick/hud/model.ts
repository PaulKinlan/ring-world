import type { SidekickBehaviour, SidekickEvent, SidekickState, SidekickTask } from './contract.ts';

/** One authenticated owner/sidekick pair. Integration supplies the confirmed history and preference. */
export interface SidekickPanelInput {
  state: Omit<SidekickState, 'pose'>;
  event?: SidekickEvent;
  lastReply?: string;
  /** Last completed edit still reversible in the edit log. Never inferred from the queue. */
  undoableTask?: SidekickTask;
  /** Only available with an owner session that supports hand-off. */
  handoff?: { available: boolean; enabled: boolean };
}

const status = { idle: 'Idle', running: 'Working', stuck: 'Stuck', blocked: 'Blocked' };
const reasons = {
  completed: 'job complete',
  unreachable: 'cannot reach the destination',
  unresolved: 'destination not found',
  protected: 'protected ground',
  budget: 'work limit reached',
  owner: 'permission required',
  invalid: 'invalid request',
};

function describe(job: SidekickBehaviour): string {
  switch (job.kind) {
    case 'follow':
      return `Follow you at ${job.keepDistM} m`;
    case 'go_to':
      return job.to === '@player'
        ? 'Come to you'
        : job.to === '@target'
          ? 'Go to your target'
          : 'Go to the marked place';
    case 'terraform':
      return `${{ dig: 'Dig', fill: 'Fill', flatten: 'Flatten', smooth: 'Smooth' }[job.shape]} ground within ${job.radiusM} m`;
    case 'dig_down':
      return `Dig down ${job.depthM} m`;
    case 'survey':
      return `Survey within ${job.radiusM} m`;
    case 'wait':
      return 'Stay here';
    case 'return':
      return 'Return to you';
  }
}

export function projectSidekick({
  state,
  event,
  lastReply,
  undoableTask: edit,
  handoff,
}: SidekickPanelInput) {
  const matches = (item: SidekickEvent | SidekickTask) =>
    item.ownerId === state.ownerId && item.sidekick === state.sidekick;
  const [active, ...pending] = state.queue;
  const undo =
    edit?.id &&
    matches(edit) &&
    (edit.behaviour.kind === 'terraform' || edit.behaviour.kind === 'dig_down') &&
    !state.queue.some((task) => task.id === edit.id)
      ? { id: edit.id, label: describe(edit.behaviour) }
      : null;
  let message = '';
  if (event && matches(event)) {
    message =
      event.event === 'done'
        ? 'Job complete'
        : `${{ stuck: 'Stuck', blocked: 'Blocked', refused: 'Refused' }[event.event]}: ${reasons[event.reason]}`;
  }
  const available = Boolean(state.ownerId && handoff?.available);
  return {
    status: `${status[state.status]} · ${state.mode === 'fly' ? 'Flying' : 'On foot'}`,
    current: active ? describe(active.behaviour) : 'No current job',
    queue: pending.map((task) => describe(task.behaviour)),
    message,
    lastReply: lastReply ?? '',
    undo,
    available,
    enabled: available && handoff?.enabled === true,
  };
}
