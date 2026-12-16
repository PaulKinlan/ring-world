// Lazy audio completion cue bridge for the Water House solo encounter (`#6499`).
// Routes strictly through `@arcward/web`'s existing gesture-unlock, sting-shim, and a11y/caption
// primitives so completion honors mute/effects gain, emits WCAG captions, and cleans up on `stop()`.
import type { StingPlayer } from '@arcward/audio';
import {
  AUDIO_CAPTIONS_CUE_EVENT,
  subscribeAudioA11yPreferences,
  subscribeAudioMutePreference,
} from '../audio/a11y-bridge.ts';
import {
  type AudioGestureUnlock,
  createAudioGestureUnlock,
  releaseUnlockedAudioContext,
} from '../audio/gesture-unlock.ts';
import { createStingPlayer, formatStingCaption } from '../audio/stings-audio-shim.ts';

const WATER_HOUSE_STING_CAPTION_EVENT = 'arcward:audio-sting-caption';
const STING_UI_BASE_GAIN = 0.3;
const STING_MUSIC_BASE_GAIN = 0.28;

export interface WaterHouseAudioBridge {
  playCompletionCue(): void;
  dispose(): void;
}

export function createWaterHouseAudioBridge(doc: Document): WaterHouseAudioBridge {
  let disposed = false;
  let ctx: AudioContext | null = null;
  let player: StingPlayer | null = null;

  const win = (() => {
    try {
      return doc.defaultView ?? null;
    } catch {
      return null;
    }
  })();

  const gesture: AudioGestureUnlock = createAudioGestureUnlock('flag.web-ring-repairs', true, {
    target: win,
  });

  const applyGains = () => {
    if (disposed || !player) return;
    const prefs = a11ySub.get();
    const muteFactor = muteSub.get() ? 0 : 1;
    try {
      player.setUiGain(STING_UI_BASE_GAIN * prefs.uiGain * muteFactor);
      player.setMusicGain(STING_MUSIC_BASE_GAIN * prefs.effectsGain * muteFactor);
      player.setMono(prefs.monoAudio);
    } catch {
      // Ignore post-teardown player errors.
    }
  };

  const a11ySub = subscribeAudioA11yPreferences(() => applyGains(), { doc });
  const muteSub = subscribeAudioMutePreference(() => applyGains(), { doc });

  gesture.onUnlock(() => {
    if (disposed || ctx) return;
    const borrowed = gesture.takeContext();
    if (!borrowed) return;
    ctx = borrowed;
    try {
      player = createStingPlayer(borrowed);
      applyGains();
    } catch {
      player = null;
    }
  });

  return {
    playCompletionCue() {
      if (disposed) return;
      const caption = formatStingCaption('discovery');
      if (caption) {
        try {
          if (typeof CustomEvent === 'function') {
            doc.dispatchEvent(
              new CustomEvent(WATER_HOUSE_STING_CAPTION_EVENT, { detail: caption }),
            );
            doc.dispatchEvent(
              new CustomEvent(AUDIO_CAPTIONS_CUE_EVENT, {
                detail: {
                  kind: `sting-${caption.kind}`,
                  label: caption.label,
                  direction: 'center',
                  pan: 0,
                  intensity: 0.55,
                  tsMs: performance.now(),
                },
              }),
            );
          }
        } catch {
          // Ignore host DOM dispatch errors.
        }
      }
      if (doc.hidden || muteSub.get()) return;
      try {
        player?.play('discovery');
      } catch {
        // Ignore player teardown races.
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      a11ySub.stop();
      muteSub.stop();
      const activePlayer = player;
      player = null;
      try {
        activePlayer?.dispose();
      } catch {
        // Ignore player dispose errors.
      }
      const closing = ctx;
      ctx = null;
      releaseUnlockedAudioContext(closing, gesture);
      gesture.dispose();
    },
  };
}
