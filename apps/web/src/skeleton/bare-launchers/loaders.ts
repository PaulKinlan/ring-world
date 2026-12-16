// On-demand dynamic module loaders and telemetry helpers for bare-`/` lazy launchers.
import { type CraftTier, PROTOCOL_VERSION } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../../app.ts';
import type { BuildingBridgeController } from '../../building/boot.ts';
import type { CraftAudioBridgeHandle } from '../../craft/audio.ts';
import type { CraftModelsController } from '../../craft/craft-models.ts';
import type { DiggingController } from '../../digging/boot.ts';
import type { FlightAutopilotController } from '../../flight-autopilot/boot.ts';
import type { WorldMarkingsController } from '../../world-markings/boot.ts';
import { reportLazyImportError } from '../stale-chunk.ts';
import type { CraftRuntimeHandles } from './types.ts';

export function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

export async function defaultLoadFlightAutopilot(app: App): Promise<FlightAutopilotController> {
  const { attachFlightAutopilot } = await import('../../flight-autopilot/boot.ts');
  return attachFlightAutopilot(app);
}

export async function defaultLoadCraft(
  app: App,
  onTelemetry: (telemetry: {
    readonly tier: CraftTier;
    readonly speedMps: number;
    readonly altAglM: number;
    readonly energy: number;
  }) => void,
  modelsPort: MessagePort | null = null,
): Promise<CraftRuntimeHandles> {
  const [
    { createCraftController },
    { registerCraftBridge, subscribeCraftTelemetry },
    audioMod,
    craftModelsMod,
  ] = await Promise.all([
    import('../../craft/controller.ts'),
    import('../../craft/bridge.ts'),
    import('../../craft/audio.ts'),
    modelsPort ? import('../../craft/craft-models.ts') : Promise.resolve(null),
  ]);
  const ctrl = createCraftController(app);
  const unregister = registerCraftBridge(app, {
    setCraftTier(tier) {
      ctrl.setCraftTier(tier);
    },
    setCraftReducedMotion(reducedMotion) {
      ctrl.setCraftReducedMotion(reducedMotion);
    },
  });
  const unsub = subscribeCraftTelemetry(app, (t) => {
    onTelemetry({
      tier: t.tier,
      speedMps: t.speedMps,
      altAglM: t.altAglM,
      energy: t.energy,
    });
  });
  let craftModels: CraftModelsController | undefined;
  if (modelsPort && craftModelsMod) {
    try {
      craftModels = craftModelsMod.attachCraftModels(app, { renderPort: modelsPort });
    } catch (err) {
      closePortQuietly(modelsPort);
      obs.error(err, { kind: 'bare-launcher.craft-models' });
    }
  }
  let audio: CraftAudioBridgeHandle | undefined;
  try {
    audio = audioMod.attachCraftAudio(app);
  } catch (err) {
    obs.error(err, { kind: 'bare-launcher.craft-audio' });
  }
  return {
    ctrl,
    stop() {
      try {
        unsub();
      } catch {
        // Isolate listener cleanup errors.
      }
      try {
        unregister();
      } catch {
        // Isolate bridge cleanup errors.
      }
      try {
        craftModels?.stop();
      } catch {
        // Isolate craft-models cleanup errors.
      }
      try {
        audio?.stop();
      } catch {
        // Isolate audio cleanup errors.
      }
      try {
        ctrl.stop();
      } catch {
        // Isolate controller cleanup errors.
      }
    },
  };
}

export async function defaultLoadDigging(
  app: App,
  renderPort: MessagePort | null,
  simPort: MessagePort | null = null,
): Promise<DiggingController> {
  const { attachDiggingBridge } = await import('../../digging/boot.ts');
  return attachDiggingBridge(app, { renderPort, simPort });
}

export async function defaultLoadWorldMarkings(
  app: App,
  renderPort: MessagePort | null,
): Promise<WorldMarkingsController> {
  const { attachWorldMarkings } = await import('../../world-markings/boot.ts');
  return attachWorldMarkings(app, { renderPort });
}

export async function defaultLoadBuilding(
  app: App,
  renderPort: MessagePort | null,
): Promise<BuildingBridgeController> {
  const { attachBuildingBridge } = await import('../../building/boot.ts');
  return attachBuildingBridge(app, { renderPort });
}

export function sendFlyModeIfNeeded(app: App): void {
  try {
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
  } catch {
    // Isolate closed sim channels in tests.
  }
}

export function safeObsEvent(name: string, data: Record<string, unknown>): void {
  try {
    obs.event(name, data);
  } catch {
    // Isolate telemetry errors from interactive launcher clicks.
  }
}

export function safeObsError(err: unknown, data: Record<string, unknown>): void {
  const source = typeof data.kind === 'string' ? data.kind : 'bare-launcher';
  reportLazyImportError(err, source, data);
}
