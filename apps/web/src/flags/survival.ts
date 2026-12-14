// ?flags=survival (Wave 20 / Wave 50 M5 Survival in the page, #1379, #5967):
// Lazy-loads the opt-in survival vitals, camps, blackout & HUD bridge only when `?flags=survival`
// is enabled so Explore mode pays zero startup bytes and zero runtime ticks.
import type { MainToRender } from '@arcward/core';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SurvivalBridgeController } from '../survival/boot.ts';

/** Canonical flag name matching `SIM_SURVIVAL_FLAG` / `INVENTORY_FLAG`. */
export const SURVIVAL_FLAG = 'survival';

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

function openSurvivalRenderPort(
  app: Parameters<NonNullable<FeatureFlag['apply']>>[0],
): MessagePort | null {
  if (typeof app.render?.send !== 'function' || typeof MessageChannel !== 'function') {
    return null;
  }
  const channel = new MessageChannel();
  try {
    app.render.send(
      { __arcwardSurvivalPort: true, port: channel.port2 } as unknown as MainToRender,
      [channel.port2],
    );
    return channel.port1;
  } catch {
    closePortQuietly(channel.port1);
    closePortQuietly(channel.port2);
    return null;
  }
}

const flag: FeatureFlag = {
  name: SURVIVAL_FLAG,
  task: 'web-survival-flag',
  hub: {
    label: 'Survival & Inventory',
    milestone: 'm5-survival-inventory',
    description:
      'Camps, dropped pack recovery, check-yourself vitals, frost/vignette cues, and survival ladder.',
  },
  turnsOn:
    'Opt-in survival vitals, thermal/hypoxia hazards, shelter respawn, and pack HUD (Alt+Shift+B)',
  apply(app) {
    if (!app.spec) return undefined;
    const renderPort = openSurvivalRenderPort(app);

    let stopped = false;
    let controller: SurvivalBridgeController | undefined;

    void import('../survival/boot.ts').then(
      ({ attachSurvivalBridge }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachSurvivalBridge(app, ...(renderPort ? [{ renderPort }] : []));
      },
      () => {
        closePortQuietly(renderPort);
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
