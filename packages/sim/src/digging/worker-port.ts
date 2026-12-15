// Lazy-loaded worker-sideband digging handlers (`__arcwardDiggingSimPort` + sidekick relay, #6362).
import type { VolumeBrushOp } from '@arcward/worldgen';
import type { World } from '../core/types.ts';
import type { DiggingSimPortPayload } from '../core/worker-sideband.ts';
import { isFullRingSpec } from '../player/system.ts';
import type { DigEditAuthorOptions } from './edit-log.ts';
import { diggingEnabled, getDiggingState, setWorldDigging } from './state.ts';
import { applyDigOp, undoWorldDig } from './system.ts';
import { DiggingWorkerRelay } from './worker-relay.ts';

const MAX_DIG_SIM_RESTORE_OPS = 2_048;

function applyDigOpToLiveWorld(
  world: World,
  op: VolumeBrushOp,
  author?: DigEditAuthorOptions,
): void {
  if (!world.ring || !isFullRingSpec(world.ring)) return;
  const centre = op?.centre;
  if (
    !centre ||
    typeof centre !== 'object' ||
    !Number.isFinite(centre.ts0) ||
    !Number.isFinite(centre.s) ||
    !Number.isFinite(centre.u) ||
    !Number.isFinite(centre.h)
  ) {
    return;
  }
  if (!diggingEnabled(world)) {
    setWorldDigging(world, true);
  }
  // Restored or already validated strokes need not be near the live camera.
  applyDigOp(world, op, { ...author, ignoreCadence: true, reachOrigin: centre });
}

/** Stateful digging sideband handler loaded lazily on first port payload or sidekick relay. */
export class DiggingWorkerPortSession {
  private relayInstance: DiggingWorkerRelay | null = null;

  resetRelay(): void {
    this.relayInstance = null;
  }

  relay(world: World, port: MessagePort | null, ringKey: string | null): void {
    if (!port || !ringKey) return;
    this.relayInstance ??= new DiggingWorkerRelay();
    this.relayInstance.sync(world, port, ringKey);
  }

  handlePayload(
    world: World,
    msg: DiggingSimPortPayload,
    port: MessagePort | null,
    activeDigRingKey: string | null,
  ): void {
    if (
      msg.ringKey !== undefined &&
      activeDigRingKey !== null &&
      msg.ringKey !== activeDigRingKey
    ) {
      return;
    }
    switch (msg.type) {
      case 'applyOp':
        applyDigOpToLiveWorld(world, msg.op);
        break;
      case 'undo':
        if (diggingEnabled(world)) {
          undoWorldDig(world);
        }
        break;
      case 'clear':
        setWorldDigging(world, false);
        setWorldDigging(world, true);
        break;
      case 'restore': {
        // Disk IO may finish after a task has started. Replay live edits last,
        // retaining attribution only from this worker, never from the port.
        const rt = getDiggingState(world);
        const live = msg.prepend && rt.ring === world.ring ? rt.log.entries : [];
        setWorldDigging(world, false);
        setWorldDigging(world, true);
        const limit = Math.min(msg.ops.length, MAX_DIG_SIM_RESTORE_OPS);
        for (let i = 0; i < limit; i++) {
          const op = msg.ops[i];
          if (op) applyDigOpToLiveWorld(world, op);
        }
        for (const entry of live) applyDigOpToLiveWorld(world, entry.op, entry);
        break;
      }
    }
    if (port && activeDigRingKey) {
      this.relayInstance ??= new DiggingWorkerRelay();
      this.relayInstance.sync(world, port, activeDigRingKey, msg);
    }
  }
}
