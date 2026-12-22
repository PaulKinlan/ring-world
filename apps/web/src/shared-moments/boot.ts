// Moments with friends on `/w/<ring>` (design 79): wave (1) and hold up a light (2) to the
// people near you, and watch the dawn arrive together. One quiet line and two small buttons,
// and only while somebody is there. Loaded with live presence, on shared worlds only.
import { absS, deltaPosS } from '@arcward/core';
import { dayLengthS, nextSpectacle } from '@arcward/light';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import type { LivePresenceController } from '../live-presence/boot.ts';
import { LIGHT_MS, type LocalGesture, type MomentPeer, SharedMoments, WAVE_MS } from './model.ts';

export const SHARED_MOMENTS_STYLE_ID = 'aw-moment-style';
/** Often enough for a countdown in seconds and to see a three-second wave. */
export const MOMENT_STEP_MS = 250;
export const WAVE_KEY = 'Digit1';
export const LIGHT_KEY = 'Digit2';

const CSS = `
.aw-moment{position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom, 0px) + 112px);
  transform:translateX(-50%);z-index:var(--aw-z-hud-pill, 15);pointer-events:none;
  display:flex;flex-direction:column;align-items:center;gap:8px;box-sizing:border-box;
  max-width:calc(100dvw - 24px);font:15px/1.4 system-ui,sans-serif;color:#fff7e6;text-align:center}
.aw-moment[hidden],.aw-moment__acts[hidden],.aw-moment button[hidden]{display:none}
.aw-moment__line{margin:0;padding:4px 14px;border-radius:999px;background:rgb(11 15 22 / .62);
  text-shadow:0 1px 2px rgb(0 0 0 / .6);font-variant-numeric:tabular-nums}
.aw-moment__line:empty{visibility:hidden}
.aw-moment__acts{display:flex;gap:8px}
.aw-moment button{pointer-events:auto;min-height:36px;padding:4px 14px;font:600 13px/1.3 system-ui,sans-serif;
  color:#fff7e6;cursor:pointer;background:rgb(11 15 22 / .78);border:1px solid rgb(251 191 36 / .5);
  border-radius:999px;white-space:nowrap}
.aw-moment button:hover{background:rgb(38 30 14 / .9)}
.aw-moment button:focus-visible{outline:2px solid #fff;outline-offset:2px}
.aw-moment kbd{margin-left:8px;font:inherit;font-weight:500;opacity:.8}
@media (pointer: coarse){.aw-moment button{min-height:44px}.aw-moment kbd{display:none}}
html.aw-clean .aw-moment,.aw-clean .aw-moment,body.aw-clean .aw-moment,body:has(.aw-ui.aw-clean) .aw-moment{display:none}
@media (forced-colors: active){.aw-moment button:focus-visible{outline:2px solid Highlight}}
`;

export interface AttachSharedMomentsOptions {
  readonly doc?: Document;
  readonly win?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  readonly now?: () => number;
  /** Tests step by hand. */
  readonly manual?: boolean;
}

export interface SharedMomentsController {
  readonly element: HTMLElement;
  gesture(kind: LocalGesture): boolean;
  step(): void;
  stop(): void;
}

export function attachSharedMoments(
  app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  presence: Pick<LivePresenceController, 'client' | 'status' | 'setEmote'>,
  options: AttachSharedMomentsOptions = {},
): SharedMomentsController {
  const doc = options.doc ?? document;
  const win = options.win ?? window;
  const now = options.now ?? Date.now;
  const model = new SharedMoments();
  let stopped = false;
  let ringS: number | null = null;
  let previewing = false;

  if (!doc.getElementById(SHARED_MOMENTS_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = SHARED_MOMENTS_STYLE_ID;
    style.textContent = CSS;
    doc.head.append(style);
  }
  const root = doc.createElement('div');
  root.className = 'aw-moment';
  root.hidden = true;
  const line = doc.createElement('p');
  line.className = 'aw-moment__line';
  // The countdown changes every second, so a screen reader hears the line below instead.
  line.setAttribute('aria-hidden', 'true');
  const spoken = doc.createElement('p');
  spoken.setAttribute('role', 'status');
  spoken.style.cssText =
    'position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%)';
  const acts = doc.createElement('div');
  acts.className = 'aw-moment__acts';
  const makeButton = (label: string, key: string): HTMLButtonElement => {
    const b = doc.createElement('button');
    b.type = 'button';
    const hint = doc.createElement('kbd');
    hint.textContent = key;
    b.append(label, hint);
    acts.append(b);
    return b;
  };
  const waveButton = makeButton('Wave', '1');
  const lightButton = makeButton('Hold up a light', '2');
  waveButton.setAttribute('aria-keyshortcuts', '1');
  lightButton.setAttribute('aria-keyshortcuts', '2');
  root.append(line, spoken, acts);
  doc.body.append(root);

  const readPos = () => app.readLiveView?.()?.pos ?? app.readCurrentView?.()?.pos ?? null;

  const readPeers = (): MomentPeer[] => {
    const pos = readPos();
    const circumferenceM = app.spec?.circumferenceM ?? 0;
    if (!pos || !(circumferenceM > 0)) return [];
    const out: MomentPeer[] = [];
    for (const a of presence.client.actors()) {
      if (a.actorKind !== 'human') continue;
      const distanceM = Math.hypot(
        deltaPosS(pos, a.pos, circumferenceM),
        a.pos.u - pos.u,
        a.pos.h - pos.h,
      );
      out.push({ id: a.entityId, distanceM, emote: a.emote });
    }
    return out;
  };

  const readNextDawnS = (): number | null => {
    const spec = app.spec;
    const pos = readPos();
    if (!spec || !pos || ringS === null || !(dayLengthS(spec) > 0)) return null;
    return nextSpectacle(spec, absS(pos), ringS, 'dawn', 0).timeS;
  };

  const step = (): void => {
    if (stopped) return;
    const next = model.step({
      nowMs: now(),
      ringS,
      nextDawnS: readNextDawnS(),
      previewing,
      visible: presence.status().visibility === 'public',
      peers: readPeers(),
    });
    if (next.raiseLight) {
      presence.setEmote('beacon', LIGHT_MS);
      obs.event('shared-moments.dawn', {});
    }
    if (line.textContent !== next.line) {
      line.textContent = next.line;
      const said = next.line.startsWith('Dawn reaches') ? 'Dawn is about to arrive.' : next.line;
      if (spoken.textContent !== said) spoken.textContent = said;
    }
    waveButton.hidden = !next.canWave;
    lightButton.hidden = !next.canLight;
    acts.hidden = !next.canWave && !next.canLight;
    root.hidden = acts.hidden && next.line === '';
  };

  const gesture = (kind: LocalGesture): boolean => {
    if (stopped || (kind === 'wave' ? waveButton : lightButton).hidden) return false;
    presence.setEmote(kind, kind === 'wave' ? WAVE_MS : LIGHT_MS);
    model.gesture(kind, now());
    obs.event('shared-moments.gesture', { kind });
    step();
    return true;
  };

  const onWave = (): void => void gesture('wave');
  const onLight = (): void => void gesture('beacon');
  const onKeyDown = (ev: Event): void => {
    const e = ev as KeyboardEvent;
    const kind = e.code === WAVE_KEY ? 'wave' : e.code === LIGHT_KEY ? 'beacon' : null;
    if (!kind || e.defaultPrevented || e.repeat || e.isComposing) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return;
    if (hasOpenModalDialog(doc) || isCleanViewActive(doc)) return;
    if (gesture(kind)) e.preventDefault();
  };
  waveButton.addEventListener('click', onWave);
  lightButton.addEventListener('click', onLight);
  win.addEventListener('keydown', onKeyDown);

  const offView = app.sim?.on('view', (m) => {
    ringS = typeof m.ringNowS === 'number' ? m.ringNowS : null;
    previewing = m.previewing === true;
  });
  const offRing = app.onRingChange?.(() => {
    ringS = null;
    model.reset();
  });
  const timer = options.manual ? undefined : setInterval(step, MOMENT_STEP_MS);

  return {
    element: root,
    gesture,
    step,
    stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      offView?.();
      offRing?.();
      win.removeEventListener('keydown', onKeyDown);
      waveButton.removeEventListener('click', onWave);
      lightButton.removeEventListener('click', onLight);
      root.remove();
    },
  };
}
