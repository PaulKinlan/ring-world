// ?flags=craft (task ui-craft, #331):
// Enables personal craft tiers (Foot, Suit, Flycycle, Ship) and telemetry HUD controls
// behind `?flags=craft`, lazy-loading controller logic so default pages add zero bytes.
import { CRAFT_FLAG } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { CraftAudioBridgeHandle } from '../craft/audio.ts';
import { registerCraftBridge } from '../craft/bridge.ts';
import type { CraftController } from '../craft/controller.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { CRAFT_FLAG };

const flag: FeatureFlag = {
  name: CRAFT_FLAG,
  task: 'ui-craft',
  defaultEnabled: true,
  turnsOn: 'Personal craft tiers (Suit boost, Flycycle, Personal ship) and rotating-frame HUD',
  apply(app) {
    let stopped = false;
    let ctrlPromise: Promise<CraftController | undefined> | undefined;
    let ctrl: CraftController | undefined;
    let audio: CraftAudioBridgeHandle | undefined;

    const getCtrl = (): Promise<CraftController | undefined> => {
      if (!ctrlPromise) {
        const pending = import('../craft/controller.ts').then(
          ({ createCraftController }) => {
            const next = createCraftController(app);
            if (stopped) {
              next.stop();
              return undefined;
            }
            ctrl = next;
            return next;
          },
          (err: unknown) => {
            if (ctrlPromise === pending) ctrlPromise = undefined;
            obs.error(err, { source: 'craft-flag' });
            return undefined;
          },
        );
        ctrlPromise = pending;
      }
      return ctrlPromise;
    };

    const unregister = registerCraftBridge(app, {
      setCraftTier(tier) {
        if (stopped) return;
        void getCtrl().then((c) => {
          if (!stopped) c?.setCraftTier(tier);
        });
      },
      setCraftReducedMotion(reducedMotion) {
        if (stopped) return;
        void getCtrl().then((c) => {
          if (!stopped) c?.setCraftReducedMotion(reducedMotion);
        });
      },
    });

    // Begin listening for initial sim craft telemetry right away once workers are ready,
    // and lazily attach procedural craft audio (zero Web Audio nodes until user gesture + mount).
    void getCtrl();
    void import('../craft/audio.ts').then(
      ({ attachCraftAudio }) => {
        const next = attachCraftAudio(app);
        if (stopped) {
          next.stop();
          return;
        }
        audio = next;
      },
      (err: unknown) => {
        obs.error(err, { source: 'craft-audio-flag' });
      },
    );

    return () => {
      stopped = true;
      unregister();
      audio?.stop();
      ctrl?.stop();
    };
  },
};

export default flag;
