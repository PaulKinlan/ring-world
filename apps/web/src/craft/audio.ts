// Lazy Web Audio bridge for `?flags=craft` (`Refs #1099, Refs #331`, `docs/design/25-audio.md`).
// Dynamically loaded only when `?flags=craft` is active; waits for the first user gesture
// (`pointerdown` or `keydown`) before unlocking Web Audio, streams `CraftTelemetry` from the
// shared craft bridge into `createCraftAudioController`, resets cleanly on ring switch, and
// tears down idempotently on `stop()`.
import { type CraftAudioController, createCraftAudioController } from '@arcward/audio';
import type { App } from '../app.ts';
import {
  type AudioA11yEventTarget,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import {
  type AudioGestureRetryHandle,
  type AudioGestureUnlock,
  createAudioGestureUnlock,
  releaseUnlockedAudioContext,
  unlockAudioContextOnGesture,
} from '../audio/gesture-unlock.ts';
import { subscribeCraftTelemetry } from './bridge.ts';

/** Calmed linear base volume for standalone craft audio (`#5273`, `Refs #5231`). */
export const CRAFT_AUDIO_BASE_VOLUME = 0.28;

export interface CraftAudioEventTarget {
  addEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: EventListener): void;
}

export interface AttachCraftAudioOptions {
  /** Override gesture event target (defaults to `window`). */
  readonly win?: CraftAudioEventTarget | null;
  /** Override accessibility event target (defaults to `document`). */
  readonly doc?: AudioA11yEventTarget | null;
  /** Override persisted accessibility storage (defaults to `window.localStorage`). */
  readonly storage?: Pick<Storage, 'getItem'> | null;
  /** Override audio controller factory (defaults to `createCraftAudioController`). */
  readonly createController?: () => CraftAudioController;
  /** When `true`, unlocks Web Audio immediately on attach (e.g., loaded after a user gesture, #4765). */
  readonly unlockOnAttach?: boolean;
}

export interface CraftAudioBridgeHandle {
  /** Permanently detaches gesture/telemetry/ring listeners and disposes audio. Idempotent. */
  stop(): void;
}

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate audio/listener teardown errors so remaining cleanup always completes.
  }
}

/**
 * Connects procedural craft audio to `app`'s `?flags=craft` telemetry stream.
 * Allocates zero Web Audio nodes until the first user gesture and an active craft tier.
 */
export function attachCraftAudio(
  app: App,
  opts: AttachCraftAudioOptions = {},
): CraftAudioBridgeHandle {
  if (!app || typeof app !== 'object') {
    return { stop() {} };
  }
  const win: CraftAudioEventTarget | null =
    opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  let trackedCtx: AudioContext | null = null;
  const ctrl = opts.createController
    ? opts.createController()
    : createCraftAudioController(null, {
        createContext: () => trackedCtx,
        ownsContext: false,
      });

  let stopped = false;

  const applyCraftVolume = () => {
    if (stopped) return;
    const prefs = a11ySub.get();
    const muteFactor = muteSub.get() ? 0 : 1;
    safeCall(() => ctrl.setVolume(CRAFT_AUDIO_BASE_VOLUME * prefs.effectsGain * muteFactor));
  };

  const a11ySub = subscribeAudioA11yPreferences(
    (prefs) => {
      if (stopped) return;
      applyCraftVolume();
      safeCall(() => ctrl.update({ mono: prefs.monoAudio }));
    },
    { doc: opts.doc, storage: opts.storage },
  );
  const muteSub = subscribeAudioMutePreference(
    () => {
      applyCraftVolume();
    },
    { doc: opts.doc, storage: opts.storage },
  );
  const initialA11y = a11ySub.get();
  if (initialA11y.effectsGain !== 1 || muteSub.get()) {
    applyCraftVolume();
  }
  if (initialA11y.monoAudio) {
    safeCall(() => ctrl.update({ mono: true }));
  }

  let sharedGesture: AudioGestureUnlock | null = null;
  let gestureUnlock: AudioGestureRetryHandle | null = null;
  if (opts.createController) {
    gestureUnlock = unlockAudioContextOnGesture(
      () => {
        if (!stopped) safeCall(() => ctrl.unlock());
      },
      { target: win },
    );
  } else {
    const shared = createAudioGestureUnlock('feature.craft', true, { target: win });
    sharedGesture = shared;
    shared.onUnlock(() => {
      if (stopped) return;
      if (!trackedCtx) trackedCtx = shared.takeContext();
      safeCall(() => ctrl.unlock());
    });
  }

  if (opts.unlockOnAttach === true) {
    if (sharedGesture) {
      sharedGesture.trigger?.();
      if (!ctrl.unlocked) safeCall(() => ctrl.unlock());
    } else {
      gestureUnlock?.trigger();
    }
  }

  const offTelemetry = subscribeCraftTelemetry(app, (telemetry) => {
    if (!stopped) safeCall(() => ctrl.updateTelemetry(telemetry));
  });

  const offRing =
    typeof app.onRingChange === 'function'
      ? app.onRingChange(() => {
          if (!stopped) {
            safeCall(() =>
              ctrl.update({
                tier: 'none',
                mounted: false,
                speedMps: 0,
                boostActive: false,
              }),
            );
          }
        })
      : undefined;

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(() => a11ySub.stop());
      safeCall(() => muteSub.stop());
      gestureUnlock?.dispose();
      safeCall(offTelemetry);
      safeCall(offRing);
      safeCall(() => ctrl.dispose());
      const ctxToRelease = trackedCtx;
      trackedCtx = null;
      safeCall(() => releaseUnlockedAudioContext(ctxToRelease, sharedGesture));
      sharedGesture?.dispose();
    },
  };
}
