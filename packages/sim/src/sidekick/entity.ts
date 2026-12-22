import type {
  MainToSim,
  RingPos,
  RingSpec,
  SidekickBehaviour,
  SidekickEvent,
  SidekickRef,
  SidekickState,
  SidekickTask,
} from '@arcward/core';
import type { System, World } from '../core/types.ts';
import { isFiniteRingPos } from '../player/capsule.ts';
import {
  bindSidekickTerraform,
  handleWorldSidekickUndo,
  stepWorldSidekickTerraform,
} from '../sidekick-terraform/session.ts';
import {
  type ActiveTerraformRuntime,
  SIDEKICK_DIG_DOWN_MAX_DEPTH_M,
  SIDEKICK_MAX_RADIUS_M,
  SIDEKICK_MIN_RADIUS_M,
} from '../sidekick-terraform/types.ts';
import { isValidSidekickIdentifier } from '../sidekick-terraform/undo.ts';
import { Motion } from './motion.ts';

type Command = Extract<
  MainToSim,
  { type: 'sidekickSpawn' | 'sidekickTask' | 'sidekickRecall' | 'sidekickUndo' }
>;
type Resolve = (ref: SidekickRef) => RingPos | null;
interface Drone {
  id: string;
  motion: Motion;
  queue: SidekickTask[];
  terrain: ActiveTerraformRuntime | null;
  recalling: boolean;
  status: SidekickState['status'];
}
type StepBuild = (motion: Motion, dt: number) => 'idle' | 'running' | 'finished';
interface Session {
  ownerId: string;
  stepBuild: StepBuild | null;
  ring: RingSpec;
  resolve: Resolve;
  drone?: Drone;
}
const sessions = new WeakMap<World, Session>();
const MAX_TASKS = 16;

function validId(id: string) {
  return typeof id === 'string' && id.length > 0 && id.length <= 128;
}

/** Worker-only: supply the authenticated private session, never the owner from a command.
 * Rebind on setRing/session change, pass null to revoke. No shared/server runner here. */
export function bindSidekick(
  world: World,
  ownerId: string | null,
  resolve: Resolve = () => null,
  spawnAnchor: RingPos | null = null,
  stepBuild: StepBuild | null = null,
) {
  sessions.delete(world);
  bindSidekickTerraform(world, ownerId ? { ownerId, resolve, spawnAnchor } : null);
  if (world.flags.has('sidekick') && world.ring && ownerId && validId(ownerId)) {
    sessions.set(world, { ownerId, ring: world.ring, resolve, stepBuild });
  }
}

function sessionFor(world: World) {
  const session = sessions.get(world);
  if (session && world.flags.has('sidekick') && session.ring === world.ring) return session;
  sessions.delete(world);
  return null;
}

export function hasSidekickDrone(world: World, sidekick: string): boolean {
  return sessionFor(world)?.drone?.id === sidekick;
}

function validRef(ref: SidekickRef) {
  return (
    validId(ref) && (ref === '@player' || ref === '@target' || /^(?:@place:|feature:).+$/.test(ref))
  );
}

// Project onto the supported, bounded subset. Never echo arbitrary input fields to main.
function parseBehaviour(b: SidekickBehaviour): SidekickBehaviour | null {
  switch (b?.kind) {
    case 'wait':
    case 'return':
      return { kind: b.kind };
    case 'follow':
      return Number.isFinite(b.keepDistM) && b.keepDistM >= 0 && b.keepDistM <= 100
        ? { kind: b.kind, keepDistM: b.keepDistM }
        : null;
    case 'go_to':
      return validRef(b.to) ? { kind: b.kind, to: b.to } : null;
    case 'terraform':
      return validRef(b.area) &&
        Number.isFinite(b.radiusM) &&
        b.radiusM >= SIDEKICK_MIN_RADIUS_M &&
        b.radiusM <= SIDEKICK_MAX_RADIUS_M &&
        ['dig', 'fill', 'flatten', 'smooth'].includes(b.shape)
        ? { kind: b.kind, area: b.area, radiusM: b.radiusM, shape: b.shape }
        : null;
    case 'dig_down':
      return validRef(b.at) &&
        Number.isFinite(b.depthM) &&
        b.depthM > 0 &&
        b.depthM <= SIDEKICK_DIG_DOWN_MAX_DEPTH_M
        ? { kind: b.kind, at: b.at, depthM: b.depthM }
        : null;
    default:
      return null;
  }
}

function emit(
  world: World,
  task: Omit<SidekickTask, 'behaviour'>,
  event: SidekickEvent['event'],
  reason: SidekickEvent['reason'],
) {
  const { ownerId, sidekick, id: taskId, commandId } = task;
  world.outbox.push({
    v: 1,
    type: 'sidekickEvent',
    ownerId,
    sidekick,
    taskId,
    commandId,
    event,
    reason,
  });
}

export function handleSidekick(
  world: World,
  message: Command,
  undoBuild?: (
    world: World,
    ownerId: string,
    sidekick: string,
    jobId: string,
  ) => boolean | undefined,
): boolean {
  const session = sessionFor(world);
  if (!session || message?.v !== 1) return false;
  const address = message.type === 'sidekickTask' ? message.task : message;
  if (address?.ownerId !== session.ownerId) return false;
  const { ownerId, sidekick } = address;
  const drone = session.drone;
  if (message.type === 'sidekickSpawn') {
    if (
      drone ||
      !validId(sidekick) ||
      !sidekick.startsWith(`${ownerId}:`) ||
      !/^\d+$/.test(sidekick.slice(ownerId.length + 1))
    )
      return false;
    session.drone = {
      id: sidekick,
      motion: new Motion(world, session.ring),
      queue: [],
      terrain: null,
      recalling: false,
      status: 'idle',
    };
    return true;
  }
  if (!drone || drone.id !== sidekick) return false;
  if (message.type === 'sidekickUndo') {
    const { taskId } = message;
    if (!isValidSidekickIdentifier(taskId)) return false;
    // A known build owns this id even when rollback fails. Only unmatched ids reach digging.
    const buildResult = undoBuild?.(world, session.ownerId, drone.id, taskId);
    const ok = buildResult ?? handleWorldSidekickUndo(world, message).ok;
    if (buildResult === undefined && ok && drone.terrain?.task.id === taskId) {
      drone.terrain = null;
      drone.queue.shift();
      drone.status = drone.queue.length ? 'running' : 'idle';
    }
    // sidekickUndo carries no commandId; correlate its receipt by taskId.
    emit(
      world,
      { ownerId, sidekick, id: taskId, commandId: taskId },
      ok ? 'done' : 'refused',
      ok ? 'completed' : 'invalid',
    );
    return ok;
  }
  if (message.type === 'sidekickRecall') {
    drone.terrain = null;
    drone.queue.length = 0;
    drone.motion.stop();
    drone.recalling = true;
    return true;
  }
  if (message.type !== 'sidekickTask') return false;
  const { id, commandId } = message.task;
  if (!validId(id) || !validId(commandId)) return false;
  const behaviour = parseBehaviour(message.task.behaviour);
  if (!behaviour || drone.queue.some((task) => task.id === id)) {
    emit(world, message.task, 'refused', 'invalid');
    return false;
  }
  if (drone.queue.length >= MAX_TASKS) {
    emit(world, message.task, 'refused', 'budget');
    return false;
  }
  drone.queue.push({ id, commandId, ownerId, sidekick, behaviour });
  return true;
}

function advance(world: World, session: Session, drone: Drone, dt: number) {
  const { motion, queue } = drone;
  if (drone.recalling) {
    drone.recalling = !motion.approach(2, dt);
    drone.status = drone.recalling || queue.length ? 'running' : 'idle';
    return;
  }
  // A single motion controller owns the drone. Finish an active terrain stroke before
  // flying to a build, and suspend continuous follow while the job owns the pose.
  if (!drone.terrain && session.stepBuild) {
    const build = session.stepBuild(motion, dt);
    if (build !== 'idle') {
      drone.status = build === 'running' || queue.length ? 'running' : 'idle';
      return;
    }
  }
  const task = queue[0];
  if (!task) {
    if (drone.status === 'running') drone.status = 'idle';
    return;
  }
  const b = task.behaviour;
  drone.status = 'running';
  let event: SidekickEvent['event'] = 'done';
  let reason: SidekickEvent['reason'] = 'completed';
  switch (b.kind) {
    case 'follow':
      motion.approach(b.keepDistM, dt);
      // Follow is continuous until superseded, not a barrier to the next command.
      if (queue.length === 1) return;
      break;
    case 'return':
      if (!motion.approach(2, dt)) return;
      break;
    case 'go_to': {
      const result = motion.navigate(() => {
        const pos = b.to === '@player' ? world.view.pos : session.resolve(b.to);
        return pos && isFiniteRingPos(pos) ? pos : null;
      }, dt);
      if (result === 'moving') return;
      if (result === 'unresolved') {
        event = 'blocked';
        reason = 'unresolved';
      } else if (result !== 'arrived') {
        event = 'stuck';
        reason = 'unreachable';
      }
      break;
    }
    case 'terraform':
    case 'dig_down': {
      motion.stop();
      const { runtime, outcome } = stepWorldSidekickTerraform(world, drone.terrain, task, {
        pos: motion.pos,
        grounded: motion.mode === 'walk',
      });
      drone.terrain = runtime;
      if (runtime) return;
      queue.shift();
      drone.status =
        outcome.status === 'blocked' || outcome.status === 'stuck'
          ? outcome.status
          : queue.length
            ? 'running'
            : 'idle';
      // The terrain session emits terminal events except when digging is unavailable.
      if (!outcome.event) emit(world, task, 'refused', 'invalid');
      return;
    }
    case 'wait':
      break;
    default:
      return;
  }
  motion.stop();
  queue.shift();
  drone.status = event === 'done' ? (queue.length ? 'running' : 'idle') : event;
  emit(world, task, event, reason);
}

export const system: System = {
  name: 'sidekick',
  order: 130,
  tick(world, dt) {
    const session = sessionFor(world);
    const drone = session?.drone;
    if (!session || !drone || !Number.isFinite(dt) || dt <= 0) return;
    advance(world, session, drone, dt);
    const { motion, queue, status } = drone;
    world.outbox.push({
      v: 1,
      type: 'sidekickState',
      ownerId: session.ownerId,
      sidekick: drone.id,
      pose: { pos: { ...motion.pos }, look: { yaw: motion.yaw, pitch: 0 } },
      mode: motion.mode,
      queue: queue.slice(),
      status,
    });
  },
};
