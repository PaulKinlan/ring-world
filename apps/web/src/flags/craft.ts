// ?flags=craft (task ui-craft, #331):
// Enables personal craft tiers (Foot, Suit, Flycycle, Ship) and telemetry HUD controls.
// On dormant bare `/` boots, keeps `craft/controller.ts` and `craft/audio.ts` (`@arcward/audio`)
// completely off the main thread until craft is activated (`setCraftTier`, `setCraftReducedMotion`,
// or live active sim telemetry); explicit `?flags=craft` loads the controller eagerly while still
// deferring `@arcward/audio` until first user gesture or craft activation (#4765).
import { CRAFT_FLAG } from '@arcward/core';
import { obs } from '@arcward/obs';
import { AUDIO_UNLOCK_GESTURE_EVENTS } from '../audio/gesture-unlock.ts';
import type { CraftAudioBridgeHandle } from '../craft/audio.ts';
import {
  publishCraftTelemetry,
  registerCraftBridge,
  subscribeCraftTelemetry,
} from '../craft/bridge.ts';
import type { CraftController } from '../craft/controller.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { CRAFT_FLAG };

function isExplicitFlag(
  app: { readonly address?: { readonly flags?: readonly string[] } },
  name: string,
): boolean {
  const explicit = app.address?.flags;
  return Array.isArray(explicit) && explicit.includes(name);
}

const flag: FeatureFlag = {
  name: CRAFT_FLAG,
  defaults: { group: 'bare-root-lazy', order: 0 },
  task: 'ui-craft',
  hub: {
    label: 'Craft',
    milestone: 'm2-craft-audio',
    description: 'Flight & surface craft controls with airframe telemetry (KeyG).',
  },
  defaultEnabled: true,
  turnsOn: 'Personal craft tiers (Suit boost, Flycycle, Personal ship) and rotating-frame HUD',
  apply(app) {
    let stopped = false;
    let ctrlPromise: Promise<CraftController | undefined> | undefined;
    let ctrl: CraftController | undefined;
    let audioLoading = false;
    let audio: CraftAudioBridgeHandle | undefined;
    let gestureSeen = false;
    let gestureAttached = false;
    let offSimCraft: (() => void) | undefined;
    let offTelemetryAudio: (() => void) | undefined;
    const win = typeof window !== 'undefined' ? window : undefined;

    const detachGesture = (): void => {
      if (!gestureAttached || !win) return;
      gestureAttached = false;
      for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
        try {
          win.removeEventListener(type, onFirstGesture);
        } catch {
          // Ignore restricted host teardown errors.
        }
      }
    };

    const detachSimWake = (): void => {
      const off = offSimCraft;
      offSimCraft = undefined;
      try {
        off?.();
      } catch {
        // Ignore worker teardown errors.
      }
    };

    const detachTelemetryAudio = (): void => {
      const off = offTelemetryAudio;
      offTelemetryAudio = undefined;
      try {
        off?.();
      } catch {
        // Ignore teardown errors.
      }
    };

    const ensureAudio = (unlockNow: boolean): void => {
      if (stopped || audio || audioLoading) return;
      audioLoading = true;
      detachGesture();
      detachTelemetryAudio();
      void import('../craft/audio.ts').then(
        ({ attachCraftAudio }) => {
          audioLoading = false;
          if (stopped) return;
          const next = attachCraftAudio(app, {
            unlockOnAttach: unlockNow || gestureSeen,
          });
          if (stopped) {
            next.stop();
            return;
          }
          audio = next;
        },
        (err: unknown) => {
          audioLoading = false;
          if (!stopped) obs.error(err, { source: 'craft-audio-flag' });
        },
      );
    };

    const getCtrl = (): Promise<CraftController | undefined> => {
      if (!ctrlPromise) {
        detachSimWake();
        const pending = import('../craft/controller.ts').then(
          ({ createCraftController }) => {
            if (stopped) return undefined;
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
            if (!stopped) obs.error(err, { source: 'craft-flag' });
            return undefined;
          },
        );
        ctrlPromise = pending;
      }
      return ctrlPromise;
    };

    function onFirstGesture(): void {
      gestureSeen = true;
      detachGesture();
    }

    if (win && typeof win.addEventListener === 'function') {
      gestureAttached = true;
      for (const type of AUDIO_UNLOCK_GESTURE_EVENTS) {
        try {
          win.addEventListener(type, onFirstGesture, { passive: true });
        } catch {
          // Ignore restricted host attach errors.
        }
      }
    }

    // Wake craft audio whenever any active craft telemetry publishes (covers explicit `?flags=craft`
    // and sim-side equips even after `getCtrl()` has already loaded via reduced-motion).
    offTelemetryAudio = subscribeCraftTelemetry(app, (telemetry) => {
      if (stopped) return;
      if (telemetry.tier !== 'none' || telemetry.mounted) {
        ensureAudio(gestureSeen);
      }
    });

    const unregister = registerCraftBridge(app, {
      setCraftTier(tier) {
        if (stopped) return;
        if (tier !== 'none') ensureAudio(true);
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

    if (isExplicitFlag(app, CRAFT_FLAG)) {
      // Explicit `?flags=craft` connects the sim telemetry controller immediately while keeping
      // `@arcward/audio` (`craft/audio.ts`) deferred until craft actually activates.
      void getCtrl();
    } else if (typeof app.sim?.on === 'function') {
      // Dormant bare `/` boot: stay zero-import until the player activates craft or the sim
      // pushes an active non-default craft telemetry frame.
      offSimCraft = app.sim.on('craft', (m) => {
        if (stopped || !m || typeof m !== 'object') return;
        if (m.tier === 'none' && !m.mounted) return;
        const { v: _v, type: _t, ...telemetry } = m;
        void _v;
        void _t;
        publishCraftTelemetry(app, telemetry);
        ensureAudio(gestureSeen);
        void getCtrl();
      });
    }

    return () => {
      stopped = true;
      detachGesture();
      detachSimWake();
      detachTelemetryAudio();
      unregister();
      audio?.stop();
      audio = undefined;
      ctrl?.stop();
      ctrl = undefined;
    };
  },
};

export default flag;
