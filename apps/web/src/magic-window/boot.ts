// The "Look around" button (task web-magic-window, design 43, idea W2), loaded on demand
// by `?flags=magic-window`. On a phone, one tap makes the view follow the phone; a second
// tap gives it back to the thumb. Dragging still works while it is on and adds to the turn.
// Nothing starts without a tap, whatever the link says (choice MW1), and it only looks:
// the thumb stick still walks (choice MW2).
import {
  createOrientationLook,
  type OrientationLook,
  type OrientationTarget,
  watchOrientationAvailable,
} from '@arcward/input';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { acquireMagicWindowStyle } from './style.ts';

export type MagicWindowState =
  /** No sign of a motion sensor: the button is not shown (desktop). */
  | 'absent'
  | 'off'
  /** Tapped; waiting for the browser's permission answer or the first reading. */
  | 'starting'
  | 'on'
  /** The browser refused, or no readings came: the button stays, switched off, with why. */
  | 'blocked';

export interface MagicWindowController {
  readonly element: HTMLElement;
  readonly state: MagicWindowState;
  /** What a tap on the button does: start following the phone, or stop. */
  toggle(): Promise<void>;
  /** The way the phone points now becomes the heading the view had when it started. */
  recentre(): void;
  stop(): void;
}

export interface AttachMagicWindowOptions {
  readonly doc?: Document;
  readonly win?: Window;
  /** The link asked for it (`?look=window`): show the button large, with a line of help. */
  readonly prominent?: boolean;
  /** How long the line confirming it is on stays up, ms. 0: until it is turned off. Default 5000. */
  readonly onNoteMs?: number;
  /** How long to wait for a first reading after a tap before giving up, ms. Default 2000. */
  readonly sensorWaitMs?: number;
  /**
   * The browser's permission call, or null when it has none. Default:
   * `DeviceOrientationEvent.requestPermission` where it exists (Safari; Chrome too).
   */
  readonly requestPermission?: (() => Promise<string>) | null;
}

export const MAGIC_WINDOW_TEXT = {
  button: 'Look around',
  recentre: 'Recentre',
  invite: 'Tap, then turn your phone to look around.',
  on: 'The view follows your phone. Drag to turn more.',
  denied: 'Motion sensors are blocked for this site. Allow them in the browser to look around.',
  noSensor: 'This device is not sending motion readings.',
} as const;

const DEFAULT_SENSOR_WAIT_MS = 2000;
/** How long the "view follows your phone" line stays up, ms. */
const DEFAULT_ON_NOTE_MS = 5000;

const PHONE_ICON = [
  'M9 4.5h6a1.5 1.5 0 0 1 1.5 1.5v12a1.5 1.5 0 0 1-1.5 1.5H9A1.5 1.5 0 0 1 7.5 18V6A1.5 1.5 0 0 1 9 4.5z',
  'M4.2 9.5a8 8 0 0 0 0 5M2.7 12.6l1.5 1.9 1.9-1.4',
  'M19.8 14.5a8 8 0 0 0 0-5M21.3 11.4l-1.5-1.9-1.9 1.4',
];
/** A sight: a ring with four ticks. */
const RECENTRE_ICON = [
  'M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10z',
  'M12 2.5v4M12 17.5v4M2.5 12h4M17.5 12h4',
];
const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(doc: Document, paths: readonly string[]): SVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'aw-mw-icon');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of paths) {
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function defaultPermissionCall(win: Window): (() => Promise<string>) | null {
  try {
    const ctor = (win as unknown as { DeviceOrientationEvent?: { requestPermission?: unknown } })
      .DeviceOrientationEvent;
    const fn = ctor?.requestPermission;
    if (typeof fn !== 'function') return null;
    return () => (fn as () => Promise<string>).call(ctor);
  } catch {
    return null;
  }
}

/** True when the player asked for less motion: the OS setting, or the game's own (a11y). */
export function prefersReducedMotion(doc: Document, win: Window): boolean {
  try {
    if (doc.documentElement?.getAttribute('data-aw-reduced-motion') === 'true') return true;
    if (doc.body?.getAttribute('data-aw-reduced-motion') === 'true') return true;
    return win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

/** A touch device whose primary pointer is a finger: where a permission prompt may hide the sensor. */
function looksLikeTouchDevice(win: Window): boolean {
  try {
    const touch = (win.navigator?.maxTouchPoints ?? 0) > 0;
    return touch && win.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    return false;
  }
}

export function attachMagicWindow(
  app: Pick<App, 'input' | 'readLiveView' | 'readCurrentView'>,
  options: AttachMagicWindowOptions = {},
): MagicWindowController {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const sensorWaitMs =
    typeof options.sensorWaitMs === 'number' && options.sensorWaitMs >= 0
      ? options.sensorWaitMs
      : DEFAULT_SENSOR_WAIT_MS;
  const onNoteMs =
    typeof options.onNoteMs === 'number' && options.onNoteMs >= 0
      ? options.onNoteMs
      : DEFAULT_ON_NOTE_MS;
  const askPermission =
    options.requestPermission === undefined
      ? defaultPermissionCall(win)
      : options.requestPermission;
  const releaseStyle = acquireMagicWindowStyle(doc);
  const target = win as unknown as OrientationTarget;

  let state: MagicWindowState = 'absent';
  let stopped = false;
  /** A real reading has been seen at some point: the sensor exists and is allowed. */
  let sensorSeen = false;
  let waitTimer: ReturnType<typeof setTimeout> | undefined;
  let noteTimer: ReturnType<typeof setTimeout> | undefined;
  let startedAt = 0;
  // Reduced motion: never push the feature at the player. The button is still there to
  // be turned on by hand.
  let prominent = options.prominent === true && !prefersReducedMotion(doc, win);

  const root = doc.createElement('div');
  root.className = 'aw-mw';
  root.hidden = true;
  const row = doc.createElement('div');
  row.className = 'aw-mw-row';
  const toggle = doc.createElement('button');
  toggle.type = 'button';
  toggle.className = 'aw-mw-btn aw-mw-toggle';
  toggle.setAttribute('aria-pressed', 'false');
  const label = doc.createElement('span');
  label.textContent = MAGIC_WINDOW_TEXT.button;
  toggle.append(icon(doc, PHONE_ICON), label);
  const recentreBtn = doc.createElement('button');
  recentreBtn.type = 'button';
  recentreBtn.className = 'aw-mw-btn aw-mw-recentre';
  recentreBtn.setAttribute('aria-label', MAGIC_WINDOW_TEXT.recentre);
  recentreBtn.title = MAGIC_WINDOW_TEXT.recentre;
  recentreBtn.append(icon(doc, RECENTRE_ICON));
  recentreBtn.hidden = true;
  row.append(toggle, recentreBtn);
  const note = doc.createElement('p');
  note.className = 'aw-mw-note';
  note.setAttribute('role', 'status');
  root.append(row, note);
  doc.body.append(root);

  const look: OrientationLook = createOrientationLook({
    target,
    onLook: (dx, dy, t) => {
      try {
        app.input?.addLook?.(dx, dy, t);
      } catch {
        // Input stopped under us: the next toggle or stop() tidies up.
      }
    },
  });

  function cameraLook(): readonly [number, number] | undefined {
    try {
      const live = app.readLiveView?.()?.look ?? app.readCurrentView?.()?.look;
      if (live && Number.isFinite(live[0]) && Number.isFinite(live[1])) return live;
    } catch {
      // No view yet.
    }
    return undefined;
  }

  function render(): void {
    root.hidden = state === 'absent';
    const on = state === 'on' || state === 'starting';
    toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
    toggle.disabled = state === 'blocked' && !sensorSeen && askPermission === null;
    recentreBtn.hidden = state !== 'on';
    root.dataset.state = state;
    if (prominent && state === 'off') root.dataset.prominent = '';
    else delete root.dataset.prominent;
    if (state === 'off') note.textContent = prominent ? MAGIC_WINDOW_TEXT.invite : '';
  }

  /** Read through a call, so the compiler does not assume it is unchanged across an await. */
  const current = (): MagicWindowState => state;

  function setState(next: MagicWindowState): void {
    state = next;
    render();
  }

  function clearWait(): void {
    if (waitTimer !== undefined) clearTimeout(waitTimer);
    waitTimer = undefined;
  }

  function clearNoteTimer(): void {
    if (noteTimer !== undefined) clearTimeout(noteTimer);
    noteTimer = undefined;
  }

  /** Following the phone: say so for a moment, then leave the corner to the button. */
  function enterOn(): void {
    clearWait();
    clearNoteTimer();
    setState('on');
    note.textContent = MAGIC_WINDOW_TEXT.on;
    if (onNoteMs > 0) {
      noteTimer = setTimeout(() => {
        noteTimer = undefined;
        if (!stopped && current() === 'on') note.textContent = '';
      }, onNoteMs);
    }
  }

  function stopLooking(reason: 'tap' | 'stop' | 'no-sensor'): void {
    clearWait();
    clearNoteTimer();
    const was = state;
    look.stop();
    if (was === 'on') {
      obs.event('magic-window.stop', {
        reason,
        seconds: Math.round((performance.now() - startedAt) / 1000),
      });
    }
  }

  const stopWatching = watchOrientationAvailable(target, () => {
    sensorSeen = true;
    if (stopped) return;
    if (state === 'absent') setState('off');
    else if (state === 'starting') enterOn();
  });
  // Where the browser gates the sensor behind a permission call (Safari), no reading can
  // arrive before the tap, so a touch device with that call gets the button up front.
  if (askPermission !== null && looksLikeTouchDevice(win)) setState('off');

  async function toggleLook(): Promise<void> {
    if (stopped || state === 'absent') return;
    if (state === 'on' || state === 'starting') {
      stopLooking('tap');
      note.textContent = '';
      setState('off');
      return;
    }
    // The first tap ends the invitation, whatever happens next.
    prominent = false;
    setState('starting');
    if (askPermission !== null) {
      let answer = '';
      try {
        // Called straight from the tap: Safari only prompts inside a user gesture.
        answer = await askPermission();
      } catch {
        // Not allowed to ask here; readings may still arrive, so carry on and see.
        answer = '';
      }
      if (stopped || current() !== 'starting') return;
      // Safari answers granted or denied. Chrome answers from its sensor setting, which
      // can also be undecided; readings then still arrive if the setting allows them.
      if (answer === 'denied') {
        obs.event('magic-window.blocked', { reason: 'denied' });
        setState('blocked');
        note.textContent = MAGIC_WINDOW_TEXT.denied;
        return;
      }
    }
    const cam = cameraLook();
    look.start(cam?.[0], cam?.[1]);
    startedAt = performance.now();
    obs.event('magic-window.start', { fromLink: options.prominent === true });
    if (sensorSeen) {
      enterOn();
      return;
    }
    waitTimer = setTimeout(() => {
      waitTimer = undefined;
      if (stopped || current() !== 'starting') return;
      stopLooking('no-sensor');
      obs.event('magic-window.blocked', { reason: 'no-readings' });
      setState('blocked');
      note.textContent = MAGIC_WINDOW_TEXT.noSensor;
    }, sensorWaitMs);
  }

  function recentre(): void {
    if (stopped || state !== 'on') return;
    const cam = cameraLook();
    look.recentre(cam?.[0], cam?.[1]);
    obs.event('magic-window.recentre', {});
  }

  const onToggle = (): void => void toggleLook();
  toggle.addEventListener('click', onToggle);
  recentreBtn.addEventListener('click', recentre);
  render();

  return {
    element: root,
    get state(): MagicWindowState {
      return state;
    },
    toggle: toggleLook,
    recentre,
    stop(): void {
      if (stopped) return;
      stopLooking('stop');
      stopped = true;
      state = 'absent';
      stopWatching();
      toggle.removeEventListener('click', onToggle);
      recentreBtn.removeEventListener('click', recentre);
      root.remove();
      releaseStyle();
    },
  };
}
