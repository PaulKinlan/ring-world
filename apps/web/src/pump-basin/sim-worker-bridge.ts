// Lazy Sim Worker sideband bridge for `?flags=pump-basin` (#5988).
// Binds `__arcwardPumpBasinSimPort` directly to `handle.world` in `workers/sim-boot.ts`,
// keeping `packages/sim/src/worker.ts` and `packages/core` completely untouched.
import { ringKey } from '@arcward/ringspec';
import {
  exportPumpBasinSnapshotInWorld,
  getPumpBasinWorldView,
  importPumpBasinSnapshotInWorld,
  performPumpBasinStepInWorld,
  type World,
} from '@arcward/sim';
import type { PumpBasinSimPortPayload, PumpBasinSimStateMessage } from './types.ts';

function safeRingKey(world: World): string {
  if (!world.ring) return '';
  try {
    return ringKey(world.ring);
  } catch {
    return '';
  }
}

export function attachPumpBasinSimPort(
  port: MessagePort,
  getWorld: () => World | null,
): () => void {
  const pushState = (world: World): void => {
    const rk = safeRingKey(world);
    const payload: PumpBasinSimStateMessage = {
      type: 'stateSync',
      ringKey: rk,
      view: getPumpBasinWorldView(world),
      snapshot: exportPumpBasinSnapshotInWorld(world),
    };
    try {
      port.postMessage(payload);
    } catch {
      // Ignore closed MessagePort cleanly.
    }
  };

  const onMessage = (ev: MessageEvent<unknown>): void => {
    const world = getWorld();
    if (!world) return;
    const msg = ev?.data as Partial<PumpBasinSimPortPayload> | undefined;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'importSnapshot') {
      const targetRk = typeof msg.ringKey === 'string' ? msg.ringKey : '';
      if (targetRk && targetRk === safeRingKey(world)) {
        importPumpBasinSnapshotInWorld(world, msg.snapshot);
      }
      pushState(world);
      return;
    }
    if (msg.type === 'performStep') {
      performPumpBasinStepInWorld(world);
      pushState(world);
      return;
    }
    if (msg.type === 'pollState') {
      pushState(world);
    }
  };

  port.addEventListener('message', onMessage);
  port.start?.();
  return () => {
    try {
      port.removeEventListener('message', onMessage);
      port.close();
    } catch {
      // Ignore closed port cleanup.
    }
  };
}
