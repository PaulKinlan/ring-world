// Lazy-loaded runtime for `?flags=first-light` (docs/design/31-onboarding.md, Lens 1 #2):
// Times arrival to an upcoming dawn/eclipse window via `ringSpectacles(spec)`, frames a nearby
// high-notability ridge/arch vista on fresh starts, and renders a 1-line non-blocking reactive
// prompt centered below the compass that auto-completes purely on player behavior (zero modal,
// zero HUD overlap, zero innerHTML, Clean View & reduced-motion safe).
import { PROTOCOL_VERSION, type RingPos, type RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey } from '@arcward/ringspec';
import type { RingContext } from '@arcward/worldgen';
import type { App, AppRingUpdate } from '../app.ts';
import { skipArrivalTime } from '../ring-real-time/arrival.ts';
import { sharedMainRingContext } from '../shared-ring-context.ts';
import {
  acquireFirstLightStyle,
  hasMovedHorizontally,
  isFinitePos,
  releaseFirstLightStyle,
  safeSend,
} from './helpers.ts';
import {
  advanceFirstLightOnDiscovery,
  advanceFirstLightOnSurvey,
  advanceFirstLightOnView,
  createFirstLightState,
  dismissFirstLight,
  FIRST_LIGHT_ARCH_PITCH_RAD,
  FIRST_LIGHT_SPECTACLE_LEAD_S,
  FIRST_LIGHT_STEPS,
  type FirstLightState,
  type FirstLightTarget,
  formatFirstLightPrompt,
  pickFirstLightSpectacle,
  pickFirstLightTarget,
} from './sequence.ts';

/** CustomEvent name dispatched on `window` whenever First Light progress updates. */
export const FIRST_LIGHT_EVENT = 'arcward:first-light';

/** Quiet follow-on continuation signal dispatched once First Light hides after completion. */
export const FIRST_LIGHT_NEXT_EVENT = 'first-light:next';

/** Quiet clue seed emitted when First Light is dismissed early so compass pip still guides (#6607). */
export const FIRST_LIGHT_CLUE_SEED_EVENT = 'first-light:clue-seed';

export const FIRST_LIGHT_NEXT_SUGGESTIONS = ['vista-hunts', 'first-lap', 'lore-decoder'] as const;

export interface FirstLightNextDetail {
  readonly ringName: string;
  readonly ringKey?: string;
  readonly pos: RingPos;
  readonly target: FirstLightTarget | null;
  readonly discoveredName: string | null;
  readonly explicitView?: boolean;
  readonly suggestions: typeof FIRST_LIGHT_NEXT_SUGGESTIONS;
}

/** Delay before the completion banner gently fades away automatically (ms). */
const COMPLETE_AUTO_HIDE_MS = 4_500;

/** Fallback spawn when no live view snapshot has arrived yet. */
const FALLBACK_POS: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

export interface FirstLightController {
  getState(): FirstLightState;
  dismiss(): void;
  stop(): void;
}

export interface AttachFirstLightOptions {
  readonly doc?: Document;
  readonly win?: Window;
  /** Lead seconds before optical dawn/eclipse onset (default 24 s). */
  readonly spectacleLeadS?: number;
  /** Override auto-hide duration after completion (0 disables auto-hide timer, useful in tests). */
  readonly completeHideMs?: number;
  /** Optional clock override (ms) for deterministic timing tests. */
  readonly nowMs?: () => number;
  /** Optional RingContext factory override for unit tests. */
  readonly getRingContext?: (spec: RingSpec) => RingContext | null;
  /** Skip initial arrival teleport/time framing when user input already occurred before mount (#6618). */
  readonly skipArrivalFraming?: boolean;
  /** Live check queried right before sending an arrival teleport so late user input never snaps back (#6641). */
  readonly shouldSkipArrivalFraming?: () => boolean;
}

/** Style tag ID for the ref-counted `?flags=first-light` stylesheet. */
export const FIRST_LIGHT_STYLE_ID = 'aw-first-light-style';

export const FIRST_LIGHT_CSS = [
  '.aw-first-light {',
  '  position: fixed; top: 64px; left: 50%; transform: translateX(-50%); z-index: var(--aw-z-hud-pill, 15);',
  '  box-sizing: border-box;',
  '  display: inline-flex; align-items: center; gap: 10px;',
  '  max-width: min(560px, calc(100dvw - 32px)); padding: 7px 12px 7px 14px;',
  '  border-radius: 999px; border: 1px solid rgba(148,163,184,0.34);',
  '  background: rgba(11,15,24,0.86); background-color: rgba(11,15,24,0.86); color: #f1f5f9;',
  '  backdrop-filter: blur(8px); font: 500 12.5px/1.35 system-ui, -apple-system, sans-serif;',
  '  pointer-events: auto; user-select: none; box-shadow: 0 6px 20px rgba(0,0,0,0.35);',
  '  transition: opacity 220ms ease-out, border-color 220ms ease-out;',
  '}',
  'body:has(.aw-oneill-pill:not([hidden])) .aw-first-light { top: 108px; }',
  '.aw-first-light[data-step="complete"] { border-color: rgba(126,242,166,0.65); }',
  'aside.aw-first-light[hidden], html.aw-clean .aw-first-light, body.aw-clean .aw-first-light, .aw-clean .aw-first-light, body:has(.aw-ui.aw-clean) .aw-first-light { display: none; }',
  '.aw-fl-dots { display: inline-flex; align-items: center; gap: 5px; flex: 0 0 auto; }',
  '.aw-fl-dot { width: 6px; height: 6px; border-radius: 50%; background: rgba(148,163,184,0.38); }',
  '.aw-fl-dot[data-state="active"] { background: #38bdf8; box-shadow: 0 0 0 2px rgba(56,189,248,0.28); }',
  '.aw-fl-dot[data-state="done"] { background: #7ef2a6; }',
  '.aw-fl-text { min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #f8fafc; }',
  '.aw-fl-dismiss {',
  '  flex: 0 0 auto; width: 22px; height: 22px; padding: 0; box-sizing: border-box;',
  '  display: inline-flex; align-items: center; justify-content: center;',
  '  border-radius: 50%; border: 1px solid transparent; background: transparent;',
  '  color: #cbd5e1; font: 600 14px/1 system-ui, sans-serif; cursor: pointer;',
  '}',
  '.aw-fl-dismiss:hover { background: rgba(148,163,184,0.2); color: #ffffff; }',
  '.aw-fl-dismiss:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }',
  '@media (max-width: 640px) {',
  '  .aw-first-light { top: max(64px, calc(env(safe-area-inset-top, 0px) + 52px)); max-width: calc(100dvw - 24px); padding: 4px 8px 4px 12px; font-size: 12px; }',
  '  body:has(.aw-mobile-hint:not([hidden])) .aw-first-light { top: max(76px, calc(env(safe-area-inset-top, 0px) + 76px)); }',
  '  body:has(.aw-oneill-pill:not([hidden])) .aw-first-light { top: max(144px, calc(env(safe-area-inset-top, 0px) + 132px)); }',
  '  .aw-fl-dismiss { min-width: 44px; min-height: 44px; }',
  '}',
  // Fit between the ring picker and shared-world entry, leaving the right-hand
  // launchers their 48dvw lane even when the drawer hides the Options panel.
  '@media (max-width: 640px) and (pointer: fine) {',
  '  :where(body:has(.aw-top-right :is(.aw-p-options, .aw-p-share, .aw-p-help):not([hidden]))) .aw-first-light {',
  '    top: calc(max(8px, env(safe-area-inset-top)) + 44px); left: 12px; transform: none;',
  '    max-width: calc(52dvw - 20px - max(8px, env(safe-area-inset-right))); gap: 2px; padding: 4px 2px 4px 8px; border-radius: 12px;',
  '    .aw-fl-dots { display: none; }',
  '    .aw-fl-text { white-space: normal; min-height: 44px; line-height: 1.2; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; }',
  '  }',
  '}',
  '@media (prefers-reduced-motion: reduce) { .aw-first-light { transition: none; } }',
  '@media (forced-colors: active) {',
  '  .aw-first-light { forced-color-adjust: auto; background: Canvas; background-color: Canvas; color: CanvasText; border-color: CanvasText; box-shadow: none; }',
  '  .aw-fl-text { forced-color-adjust: auto; color: CanvasText; }',
  '  .aw-fl-dot[data-state="active"], .aw-fl-dot[data-state="done"] { forced-color-adjust: auto; background: Highlight; box-shadow: none; }',
  '  .aw-fl-dismiss, .aw-fl-dismiss:hover, .aw-fl-dismiss:focus-visible { forced-color-adjust: auto; background: ButtonFace; background-color: ButtonFace; color: ButtonText; border-color: ButtonText; }',
  '  .aw-fl-dismiss:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
  '}',
].join('\n');

/**
 * Attaches the `?flags=first-light` reactive arrival experience to `app`.
 */
export function attachFirstLight(
  app: App,
  opts: AttachFirstLightOptions = {},
): FirstLightController {
  const safeOpts: AttachFirstLightOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const leadS =
    typeof safeOpts.spectacleLeadS === 'number' &&
    Number.isFinite(safeOpts.spectacleLeadS) &&
    safeOpts.spectacleLeadS >= 0
      ? safeOpts.spectacleLeadS
      : FIRST_LIGHT_SPECTACLE_LEAD_S;
  const completeHideMs =
    typeof safeOpts.completeHideMs === 'number' &&
    Number.isFinite(safeOpts.completeHideMs) &&
    safeOpts.completeHideMs >= 0
      ? Math.min(60_000, safeOpts.completeHideMs)
      : COMPLETE_AUTO_HIDE_MS;
  const nowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => performance.now();
  const getCtx =
    typeof safeOpts.getRingContext === 'function'
      ? safeOpts.getRingContext
      : (spec: RingSpec): RingContext | null => {
          try {
            return sharedMainRingContext(spec);
          } catch {
            return null;
          }
        };

  let stopped = false;
  let activeSpec: RingSpec | undefined = app.spec;
  let explicitArrivalView = false;
  let state: FirstLightState = createFirstLightState({
    spectacleLeadS: leadS,
    startedAtMs: nowMs(),
  });

  let rootEl: HTMLElement | null = null;
  let textEl: HTMLElement | null = null;
  const dotEls: HTMLElement[] = [];
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let emittedNextForCycle = false;

  const MOBILE_START_DISMISSED = 'arcward:mobile-start-dismissed';
  const hasMobileStart = (): boolean =>
    Boolean(doc?.querySelector?.('.aw-mobile-start:not([hidden])'));

  function safeObs(name: string, data: Record<string, string | number | boolean>): void {
    try {
      obs.event(name, data);
    } catch {
      // Never block gameplay on telemetry failure.
    }
  }

  function clearHideTimer(): void {
    if (hideTimer !== null) clearTimeout(hideTimer);
    hideTimer = null;
  }

  function renderDom(): void {
    if (!rootEl || !textEl) return;
    if (state.dismissed || hasMobileStart()) {
      rootEl.hidden = true;
      return;
    }
    rootEl.hidden = false;
    rootEl.setAttribute('data-step', state.step);
    textEl.textContent = formatFirstLightPrompt(state);

    const doneSet = new Set(state.completedSteps);
    for (let i = 0; i < dotEls.length; i++) {
      const dot = dotEls[i];
      const stepId = FIRST_LIGHT_STEPS[i];
      if (!dot || !stepId) continue;
      const dotState = doneSet.has(stepId) ? 'done' : state.step === stepId ? 'active' : 'pending';
      dot.setAttribute('data-state', dotState);
    }
  }

  function emitState(): void {
    renderDom();
    if (win && typeof CustomEvent !== 'undefined') {
      try {
        win.dispatchEvent(new CustomEvent<FirstLightState>(FIRST_LIGHT_EVENT, { detail: state }));
      } catch {
        // Isolate custom listener exceptions.
      }
    }
  }

  function dispatchWindowSignal(eventType: string): void {
    const livePos = app.readCurrentView?.()?.pos ?? app.readLiveView?.()?.pos ?? state.originPos;
    const pos = isFinitePos(livePos) ? livePos : FALLBACK_POS;
    const ringName = activeSpec?.name ?? app.address?.ring ?? '';
    let activeRingKey: string | undefined;
    if (activeSpec) {
      try {
        activeRingKey = ringKey(activeSpec);
      } catch {
        activeRingKey = undefined;
      }
    }
    if (win && typeof CustomEvent !== 'undefined') {
      try {
        win.dispatchEvent(
          new CustomEvent<FirstLightNextDetail>(eventType, {
            detail: {
              ringName,
              ...(activeRingKey ? { ringKey: activeRingKey } : {}),
              pos,
              target: state.target,
              discoveredName: state.discoveredName,
              explicitView: explicitArrivalView,
              suggestions: FIRST_LIGHT_NEXT_SUGGESTIONS,
            },
          }),
        );
      } catch {
        // Isolate custom listener exceptions.
      }
    }
  }

  function emitNextSignal(): void {
    if (stopped || emittedNextForCycle) return;
    emittedNextForCycle = true;
    const ringName = activeSpec?.name ?? app.address?.ring ?? '';
    safeObs('onboarding.first_light.next', {
      ringName,
      discoveredName: state.discoveredName ?? '',
    });
    dispatchWindowSignal(FIRST_LIGHT_NEXT_EVENT);
  }

  function scheduleCompletionHide(): void {
    clearHideTimer();
    if (completeHideMs <= 0) return;
    hideTimer = setTimeout(() => {
      hideTimer = null;
      if (stopped) return;
      state = dismissFirstLight(state);
      emitState();
      emitNextSignal();
    }, completeHideMs);
    (hideTimer as unknown as { unref?: () => void }).unref?.();
  }

  function recordTransition(
    next: FirstLightState,
    changed: boolean,
    newlyCompleted: readonly string[],
  ): void {
    state = next;
    if (!changed) return;
    const elapsedMs = Math.max(0, Math.round(nowMs() - state.startedAtMs));
    for (let i = 0; i < newlyCompleted.length; i++) {
      const stepName = newlyCompleted[i];
      if (stepName) safeObs('onboarding.first_light.step', { step: stepName, elapsedMs });
    }
    if (state.step === 'complete') {
      safeObs('onboarding.first_light.complete', {
        elapsedMs,
        travelledM: Math.round(state.travelledM),
      });
      scheduleCompletionHide();
    }
    emitState();
  }

  const arrivalFramingBlocked = (): boolean =>
    safeOpts.skipArrivalFraming === true || safeOpts.shouldSkipArrivalFraming?.() === true;
  let pendingArrivalSpec: RingSpec | null = null;

  function sendArrivalTeleport(
    spec: RingSpec,
    pos: RingPos,
    initialYaw: number,
    target: FirstLightTarget | null,
  ): number {
    if (!app.sim || arrivalFramingBlocked()) return initialYaw;
    const liveAfter = typeof app.readLiveView === 'function' ? app.readLiveView() : null;
    if (liveAfter && hasMovedHorizontally(pos, liveAfter.pos, spec.circumferenceM)) {
      return initialYaw;
    }
    const framedYaw = target ? target.yawRad : initialYaw;
    const framedPitch = target ? target.pitchRad : FIRST_LIGHT_ARCH_PITCH_RAD;
    safeSend(app, { v: PROTOCOL_VERSION, type: 'teleport', pos, look: [framedYaw, framedPitch] });
    return framedYaw;
  }

  function configureForRing(spec: RingSpec | undefined, applyArrivalFraming: boolean): void {
    clearHideTimer();
    emittedNextForCycle = false;
    pendingArrivalSpec = null;
    activeSpec = spec;
    if (!spec) {
      state = dismissFirstLight(createFirstLightState({ startedAtMs: nowMs() }));
      emitState();
      return;
    }

    const hasLiveReader = typeof app.readLiveView === 'function';
    const liveView = hasLiveReader ? app.readLiveView() : null;
    const curView = liveView ? null : (app.readCurrentView?.() ?? null);
    const rawPos = liveView?.pos ?? curView?.pos ?? null;
    const pos = isFinitePos(rawPos) ? rawPos : FALLBACK_POS;
    const look = liveView?.look ?? curView?.look ?? null;
    const initialYaw = Array.isArray(look) && Number.isFinite(look[0]) ? look[0] : 0;

    const spectacleChoice = pickFirstLightSpectacle(spec, pos, leadS);

    // On a fresh start (no explicit ?t=, sector, or ?look= in URL), time arrival to an upcoming
    // dawn/eclipse and gently aim toward the scenic landmark + rising ring arch without moving the
    // player's spot.
    const hasExplicitTime = app.address?.t !== undefined && Number.isFinite(app.address.t);
    const hasExplicitPlace = app.address?.sector !== undefined;
    const hasExplicitLook =
      Array.isArray(app.address?.look) &&
      Number.isFinite(app.address.look[0]) &&
      Number.isFinite(app.address.look[1]);
    explicitArrivalView = hasExplicitPlace || hasExplicitLook;
    const allowArrival = applyArrivalFraming && !arrivalFramingBlocked();
    const wantsArrivalFrame =
      allowArrival && !hasExplicitPlace && !hasExplicitLook && Boolean(app.sim);
    const awaitingGroundedView = wantsArrivalFrame && hasLiveReader && liveView === null;
    const willFrameNow = wantsArrivalFrame && !awaitingGroundedView && isFinitePos(rawPos);
    const target = willFrameNow ? pickFirstLightTarget(spec, getCtx(spec), pos) : null;

    // Ring time (design 61): only the first arrival ever opens on the box-art moment (as a
    // preview that eases to now); after that a ring opens at its real time.
    if (allowArrival && !hasExplicitTime && spectacleChoice && app.sim && !skipArrivalTime(app)) {
      safeSend(app, { v: PROTOCOL_VERSION, type: 'setTime', timeS: spectacleChoice.timeS });
    }

    let framedYaw = initialYaw;
    if (awaitingGroundedView) {
      pendingArrivalSpec = spec;
    } else if (willFrameNow) {
      framedYaw = sendArrivalTeleport(spec, pos, initialYaw, target);
    }

    state = createFirstLightState({
      spectacleLabel: spectacleChoice?.spectacle.label ?? 'First Light',
      // No "Dawn in ~24 s" when the ring was left at its real time (design 61).
      spectacleLeadS: skipArrivalTime(app) ? 0 : (spectacleChoice?.spectacle.leadS ?? leadS),
      target,
      originPos: isFinitePos(rawPos) ? rawPos : null,
      initialYawRad: framedYaw,
      startedAtMs: nowMs(),
    });

    safeObs('onboarding.first_light.start', {
      spectacle: state.spectacleLabel,
      hasTarget: target !== null,
      targetDistM: target ? Math.round(target.distanceM) : -1,
    });
    emitState();
  }

  function dismiss(): void {
    if (stopped || state.dismissed) return;
    pendingArrivalSpec = null;
    clearHideTimer();
    clearMobileStartWatch();
    const elapsedMs = Math.max(0, Math.round(nowMs() - state.startedAtMs));
    safeObs('onboarding.first_light.dismiss', { step: state.step, elapsedMs });
    const wasComplete = state.step === 'complete';
    state = dismissFirstLight(state);
    emitState();
    if (!wasComplete && !emittedNextForCycle) {
      dispatchWindowSignal(FIRST_LIGHT_CLUE_SEED_EVENT);
    }
  }

  let styleAcquired = false;
  // Mount sleek 1-line reactive arrival pill centered below the top compass (zero innerHTML).
  if (doc?.body) {
    styleAcquired = acquireFirstLightStyle(doc, FIRST_LIGHT_STYLE_ID, FIRST_LIGHT_CSS);
    const pill = doc.createElement('aside');
    pill.className = 'aw-first-light';
    pill.hidden = true;
    pill.setAttribute('role', 'status');
    pill.setAttribute('aria-label', 'First Light arrival guide');

    const dots = doc.createElement('span');
    dots.className = 'aw-fl-dots';
    dots.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < FIRST_LIGHT_STEPS.length; i++) {
      const dot = doc.createElement('span');
      dot.className = 'aw-fl-dot';
      dot.setAttribute('data-state', i === 0 ? 'active' : 'pending');
      dotEls.push(dot);
      dots.append(dot);
    }

    const text = doc.createElement('span');
    text.className = 'aw-fl-text';
    text.setAttribute('aria-live', 'polite');

    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-fl-dismiss';
    closeBtn.setAttribute('aria-label', 'Dismiss First Light guide');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => dismiss());

    pill.append(dots, text, closeBtn);
    doc.body.append(pill);
    rootEl = pill;
    textEl = text;
  }

  let offView: (() => void) | undefined;
  let offSurvey: (() => void) | undefined;
  let offDiscovery: (() => void) | undefined;
  let simAttached = false;

  function attachSimListeners(): void {
    if (stopped || simAttached || !app.sim) return;
    simAttached = true;
    offView = app.sim.on('view', (m) => {
      if (stopped || !activeSpec || !m) return;
      if (pendingArrivalSpec === activeSpec) {
        pendingArrivalSpec = null;
        if (!arrivalFramingBlocked() && isFinitePos(m.pos)) {
          const target = pickFirstLightTarget(activeSpec, getCtx(activeSpec), m.pos);
          const viewYaw = Array.isArray(m.look) && Number.isFinite(m.look[0]) ? m.look[0] : 0;
          const framedYaw = sendArrivalTeleport(activeSpec, m.pos, viewYaw, target);
          state = { ...state, target, originPos: m.pos, initialYawRad: framedYaw };
          emitState();
          return;
        }
      }
      const tr = advanceFirstLightOnView(
        state,
        { pos: m.pos, look: m.look, mode: m.mode },
        activeSpec.circumferenceM,
      );
      recordTransition(tr.state, tr.changed, tr.newlyCompleted);
    });

    offSurvey = app.sim.on('survey', (m) => {
      if (stopped || !m) return;
      const raw = m as {
        kind?: string;
        distanceM?: number;
        distance?: number;
        feature?: { name?: string };
      };
      const tr = advanceFirstLightOnSurvey(state, {
        kind: raw.kind,
        distanceM: raw.distanceM ?? raw.distance,
        featureName: raw.feature?.name,
      });
      recordTransition(tr.state, tr.changed, tr.newlyCompleted);
    });

    offDiscovery = app.sim.on('discovery', (m) => {
      if (stopped || !m) return;
      const entry = (m as { entry?: { name?: string } }).entry;
      const tr = advanceFirstLightOnDiscovery(state, entry?.name ?? null);
      recordTransition(tr.state, tr.changed, tr.newlyCompleted);
    });
  }

  let startedSequence = false;
  let startObserver: MutationObserver | null = null;
  let watchingStartEvent = false;
  function clearMobileStartWatch(): void {
    startObserver?.disconnect();
    startObserver = null;
    if (!watchingStartEvent) return;
    watchingStartEvent = false;
    doc?.removeEventListener?.(MOBILE_START_DISMISSED, onMobileStartChange);
  }
  const onMobileStartChange = (): void => {
    if (!hasMobileStart()) begin();
  };
  function begin(): void {
    if (stopped || state.dismissed || startedSequence) return;
    if (hasMobileStart()) {
      if (rootEl) rootEl.hidden = true;
      if (!watchingStartEvent && doc?.addEventListener) {
        watchingStartEvent = true;
        doc.addEventListener(MOBILE_START_DISMISSED, onMobileStartChange);
      }
      const canObserve =
        typeof MutationObserver === 'function' &&
        typeof Node === 'function' &&
        doc?.body instanceof Node;
      if (!startObserver && canObserve && doc?.body) {
        startObserver = new MutationObserver(onMobileStartChange);
        const obsOpts = {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['hidden'],
        };
        startObserver.observe(doc.body, obsOpts);
      }
      return;
    }
    clearMobileStartWatch();
    startedSequence = true;
    attachSimListeners();
    configureForRing(app.spec, safeOpts.skipArrivalFraming !== true);
  }

  const offRing = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next || !startedSequence) return;
    configureForRing(next.spec, false);
  });

  if (app.sim || !app.started) begin();
  else
    void app.started.then(
      (ok) => ok && !stopped && begin(),
      () => {},
    );

  return {
    getState: () => state,
    dismiss,
    stop() {
      if (stopped) return;
      stopped = true;
      pendingArrivalSpec = null;
      clearHideTimer();
      clearMobileStartWatch();
      for (const off of [offView, offSurvey, offDiscovery, offRing]) {
        try {
          off?.();
        } catch {
          // Isolate listener teardown.
        }
      }
      rootEl?.remove();
      rootEl = null;
      textEl = null;
      dotEls.length = 0;
      if (styleAcquired) {
        styleAcquired = false;
        releaseFirstLightStyle(doc, FIRST_LIGHT_STYLE_ID);
      }
      activeSpec = undefined;
    },
  };
}
