// The ring of light on the page (design 82): press Shift+O and light leaves you both ways round
// the ring, climbs the arch on either side, meets overhead and comes home.
import { absS, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { type RingPulseTiming, ringPulseTiming } from '@arcward/render';
import { A11Y_SETTINGS_STORAGE_KEY, loadA11yPreferences } from '@arcward/ui';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { PulsePayload } from './render-bridge.ts';
import { playPulseSound } from './sound.ts';
import { mountRingPulseView } from './view.ts';
import { pulseLines } from './words.ts';

export const RING_PULSE_OPEN_EVENT = 'arcward:open-ring-pulse';
/** Set once this browser has sent the light, so the button is not offered again. */
export const RING_PULSE_SENT_KEY = 'arcward.ring-pulse.v1';
/** How far up the player looks, in radians, before the button is offered. */
const OFFER_PITCH_RAD = 0.35;
const OFFER_POLL_MS = 400;

export interface RingPulseController {
  /** Sends the light. False when a trip is still under way or the ring is not ready. */
  send(): boolean;
  stop(): void;
}

interface AttachRingPulseOptions {
  readonly doc?: Document;
  readonly port?: MessagePort | null;
  readonly playSound?: typeof playPulseSound;
}

function storageOf(win: Window | null): Storage | null {
  try {
    return win?.localStorage ?? null;
  } catch {
    return null;
  }
}

function hasSent(storage: Storage | null): boolean {
  try {
    return storage?.getItem(RING_PULSE_SENT_KEY) === '1';
  } catch {
    return false;
  }
}

function rememberSent(storage: Storage | null): void {
  try {
    storage?.setItem(RING_PULSE_SENT_KEY, '1');
  } catch {
    // Storage is full or refused: the button is offered again next time.
  }
}

function wantsReducedMotion(win: Window | null, storage: Storage | null): boolean {
  if (storage?.getItem(A11Y_SETTINGS_STORAGE_KEY)) {
    return loadA11yPreferences(storage).reducedMotion;
  }
  return win?.matchMedia('(prefers-reduced-motion: reduce)').matches ?? false;
}

export function attachRingPulse(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachRingPulseOptions = {},
): RingPulseController {
  const doc = opts.doc ?? document;
  const win = doc.defaultView;
  const storage = storageOf(win);
  const playSound = opts.playSound ?? playPulseSound;
  let spec: RingSpec | undefined = app.spec;
  let timers: ReturnType<typeof setTimeout>[] = [];
  let stopSound = (): void => {};
  let travelling = false;
  let offerTimer: ReturnType<typeof setInterval> | undefined;

  const post = (payload: PulsePayload): void => opts.port?.postMessage(payload);

  const later = (s: number, run: () => void): void => {
    timers.push(setTimeout(run, s * 1000));
  };

  const cancel = (): void => {
    for (const t of timers) clearTimeout(t);
    timers = [];
    stopSound();
    stopSound = () => {};
    travelling = false;
    view.say(null);
  };

  const send = (): boolean => {
    const pos = app.readLiveView()?.pos ?? app.readCurrentView?.()?.pos;
    const timing: RingPulseTiming | null = spec ? ringPulseTiming(spec.circumferenceM) : null;
    if (travelling || !spec || !pos || !timing) return false;
    cancel();
    travelling = true;
    endOffer();
    rememberSent(storage);
    post({
      pulse: { originS: absS(pos), playS: timing.playS },
      reducedMotion: wantsReducedMotion(win, storage),
    });
    stopSound = playSound(timing.playS, storage);
    for (const line of pulseLines(timing, spec.radiusM)) {
      later(line.atS, () => view.say(line.text));
      later(line.atS + line.forS, () => view.say(null));
    }
    later(timing.playS, () => {
      travelling = false;
      obs.event('ring_pulse.home', { realS: timing.realS, playS: timing.playS });
    });
    obs.event('ring_pulse.send', { realS: timing.realS });
    return true;
  };

  const view = mountRingPulseView(doc, send);

  const endOffer = (): void => {
    clearInterval(offerTimer);
    offerTimer = undefined;
    view.offer(false);
  };
  // The button waits until the player looks up at the arch, and goes when they look away.
  const offerWhenLookingUp = (): void => {
    if (view.offerFocused) return;
    const pitch = app.readLiveView()?.look[1] ?? 0;
    view.offer(
      pitch > OFFER_PITCH_RAD &&
        !doc.documentElement.classList.contains('aw-arriving') &&
        !hasOpenModalDialog(doc) &&
        !isCleanViewActive(doc),
    );
  };
  view.offer(false);
  if (!hasSent(storage)) offerTimer = setInterval(offerWhenLookingUp, OFFER_POLL_MS);

  const onKey = (e: KeyboardEvent): void => {
    if (e.code !== 'KeyO' || !e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.repeat || e.isComposing || e.defaultPrevented) return;
    if (isEditableKeyTarget(e.target, doc) || hasOpenModalDialog(doc)) return;
    e.preventDefault();
    send();
  };
  const onOpen = (e: Event): void => {
    e.preventDefault();
    send();
  };
  win?.addEventListener('keydown', onKey);
  doc.addEventListener(RING_PULSE_OPEN_EVENT, onOpen);
  const offRing = app.onRingChange?.((next) => {
    cancel();
    spec = next.spec;
  });

  return {
    send,
    stop() {
      cancel();
      endOffer();
      post({ pulse: null, reducedMotion: false });
      opts.port?.close();
      win?.removeEventListener('keydown', onKey);
      doc.removeEventListener(RING_PULSE_OPEN_EVENT, onOpen);
      offRing?.();
      view.remove();
    },
  };
}
