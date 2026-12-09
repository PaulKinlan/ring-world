// Main-thread bridge for `?flags=ui-survey-callouts` (`docs/tasks/ui-survey-callouts.md`,
// #166 Part 2): converts sim `survey` messages into up to 3 deduplicated float64 world-space
// callout pins, handles `#959`-safe `SURVEY_CALLOUTS_READY_EVENT` late-mount replay, clears
// pins on `onRingChange`, and binds collision-free `KeyI` toggle.
import {
  type AtlasEntry,
  deltaPosS,
  type RingPos,
  type RingSpec,
  type SurveyResult,
  type ViewState,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { DEFAULT_FOV_RAD } from '@arcward/sim';
import {
  buildSurveyCalloutPin,
  MAX_SURVEY_CALLOUTS,
  resolveSurveyCalloutPos,
  SURVEY_CALLOUTS_DATASET_KEY,
  SURVEY_CALLOUTS_EVENT,
  SURVEY_CALLOUTS_READY_EVENT,
  type SurveyCalloutPin,
  type SurveyCalloutsDetail,
} from '@arcward/ui';
import type { App } from '../app.ts';

const DEDUPE_RADIUS_M = 25;

export interface SurveyCalloutsController {
  isVisible(): boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): boolean;
  getPins(): readonly SurveyCalloutPin[];
  stop(): void;
}

export interface AttachSurveyCalloutsOptions {
  readonly doc?: Document;
  readonly win?: Window;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as { tagName?: string; isContentEditable?: boolean; type?: string };
  if (el.isContentEditable) return true;
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return (
      type !== 'range' &&
      type !== 'button' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'file' &&
      type !== 'image' &&
      type !== 'color' &&
      type !== 'hidden'
    );
  }
  return false;
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos !== null &&
    pos !== undefined &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function isFiniteLook(
  look: readonly [number, number] | null | undefined,
): look is readonly [number, number] {
  return (
    Array.isArray(look) && look.length >= 2 && Number.isFinite(look[0]) && Number.isFinite(look[1])
  );
}

function safeRun(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown throws so remaining listeners and dataset flags are always cleaned up.
  }
}

/**
 * Returns true when `KeyI` must be ignored because a modal dialog is open, an editable input
 * has focus, modifier/repeat keys are held, or clean-view mode (`.aw-clean`) is active.
 */
export function shouldIgnoreSurveyCalloutsHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  let pathTarget: EventTarget | null = null;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = (e.composedPath()[0] as EventTarget | undefined) ?? null;
    } catch {
      pathTarget = null;
    }
  }
  if (
    isEditableTarget(pathTarget ?? null) ||
    isEditableTarget(e.target) ||
    isEditableTarget(doc.activeElement)
  ) {
    return true;
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('dialog[open]') != null) return true;
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector errors on stub documents.
    }
  }
  if (doc.documentElement?.classList?.contains('aw-clean')) {
    return true;
  }
  return false;
}

function sameSpot(spec: RingSpec, a: RingPos, b: RingPos): boolean {
  if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  if (!isFinitePos(a) || !isFinitePos(b)) return false;
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  if (!Number.isFinite(ds) || !Number.isFinite(du)) return false;
  return Math.hypot(ds, du) <= DEDUPE_RADIUS_M;
}

/**
 * Attaches the `?flags=ui-survey-callouts` bridge to `app`.
 * Zero `@arcward/core` protocol changes; reuses `sim` `'survey'` and `'atlas'` streams.
 */
export function attachSurveyCallouts(
  app: Pick<App, 'spec' | 'sim' | 'readLiveView' | 'readCurrentView' | 'onRingChange'>,
  opts: AttachSurveyCalloutsOptions = {},
): SurveyCalloutsController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;

  let spec: RingSpec | undefined = app.spec;
  let visible = true;
  let stopped = false;
  let nextPinSeq = 1;
  let atlasEntries: readonly AtlasEntry[] = [];
  let pins: SurveyCalloutPin[] = [];

  const readView = (out: ViewState): boolean => {
    if (stopped || !out || typeof out !== 'object') return false;
    let live: ReturnType<App['readLiveView']> = null;
    try {
      live = app.readLiveView?.() ?? null;
    } catch {
      live = null;
    }
    let cur: ReturnType<NonNullable<App['readCurrentView']>> = null;
    if (!live) {
      try {
        cur = app.readCurrentView?.() ?? null;
      } catch {
        cur = null;
      }
    }
    const src = live ?? cur;
    if (!src || !isFinitePos(src.pos) || !isFiniteLook(src.look)) return false;
    const { ts0, s, u, h } = src.pos;
    const yaw = src.look[0];
    const pitch = src.look[1];
    out.ts0 = ts0;
    out.s = s;
    out.u = u;
    out.h = h;
    out.yaw = yaw;
    out.pitch = pitch;
    out.fovRad = DEFAULT_FOV_RAD;
    out.timeS = cur && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    return true;
  };

  const dispatch = (enabled: boolean) => {
    if (!doc) return;
    let canvas: HTMLCanvasElement | null = null;
    if (enabled && typeof doc.querySelector === 'function') {
      try {
        canvas = doc.querySelector<HTMLCanvasElement>('canvas');
      } catch {
        canvas = null;
      }
    }
    const detail: SurveyCalloutsDetail = {
      enabled,
      visible: enabled && visible,
      pins: enabled ? pins : [],
      readView: enabled ? readView : null,
      canvas,
    };
    safeRun(() => doc.dispatchEvent(new CustomEvent(SURVEY_CALLOUTS_EVENT, { detail })));
  };

  if (doc?.documentElement?.dataset) {
    doc.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY] = '1';
  }
  dispatch(true);

  const onReady = () => {
    if (stopped) return;
    dispatch(true);
  };
  doc?.addEventListener(SURVEY_CALLOUTS_READY_EVENT, onReady);

  const offAtlas = app.sim?.on('atlas', (m) => {
    if (stopped) return;
    const entries = m?.snapshot?.entries;
    atlasEntries = Array.isArray(entries) ? entries : [];
  });

  const offSurvey = app.sim?.on('survey', (msg) => {
    if (stopped || !spec || !msg || typeof msg !== 'object') return;
    if (
      !Number.isFinite(spec.radiusM) ||
      spec.radiusM <= 0 ||
      !Number.isFinite(spec.circumferenceM) ||
      spec.circumferenceM <= 0
    ) {
      return;
    }
    const survey: SurveyResult = msg;
    let live: ReturnType<App['readLiveView']> = null;
    try {
      live = app.readLiveView?.() ?? null;
    } catch {
      live = null;
    }
    let cur: ReturnType<NonNullable<App['readCurrentView']>> = null;
    if (!live) {
      try {
        cur = app.readCurrentView?.() ?? null;
      } catch {
        cur = null;
      }
    }
    const poseSrc = live ?? cur;
    const pose =
      poseSrc && isFinitePos(poseSrc.pos) && isFiniteLook(poseSrc.look)
        ? {
            pos: poseSrc.pos,
            yaw: poseSrc.look[0],
            pitch: poseSrc.look[1],
          }
        : null;

    let hitPos: RingPos | null = null;
    try {
      hitPos = resolveSurveyCalloutPos(
        survey,
        atlasEntries,
        pose,
        spec.radiusM,
        spec.circumferenceM,
      );
    } catch {
      hitPos = null;
    }
    if (!isFinitePos(hitPos)) return;

    const id = `sc-${nextPinSeq++}`;
    let nextPrimary: SurveyCalloutPin;
    try {
      nextPrimary = buildSurveyCalloutPin(survey, hitPos, true, id);
    } catch {
      return;
    }
    const activeSpec = spec;
    const kept: SurveyCalloutPin[] = [nextPrimary];
    for (let i = 0; i < pins.length && kept.length < MAX_SURVEY_CALLOUTS; i++) {
      const existing = pins[i];
      if (!existing) continue;
      if (sameSpot(activeSpec, existing.pos, hitPos)) continue;
      kept.push(
        existing.isPrimary || existing.scaleHint !== null
          ? { ...existing, isPrimary: false, scaleHint: null }
          : existing,
      );
    }
    pins = kept;
    dispatch(true);
    obs.event('ui.survey_callouts.pin', { kind: survey.kind, count: pins.length });
  });

  const offRing = app.onRingChange?.((next) => {
    if (stopped || !next || typeof next !== 'object' || Array.isArray(next)) return;
    if (next.spec && typeof next.spec === 'object') spec = next.spec;
    atlasEntries = [];
    pins = [];
    dispatch(true);
  });

  const setVisible = (next: boolean) => {
    if (stopped) return;
    const clamped = Boolean(next);
    if (clamped === visible) return;
    visible = clamped;
    dispatch(true);
    obs.event('ui.survey_callouts.toggle', { visible });
  };

  const toggleVisible = (): boolean => {
    setVisible(!visible);
    return visible;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (stopped || !doc || e.code !== 'KeyI') return;
    if (shouldIgnoreSurveyCalloutsHotkey(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  win?.addEventListener('keydown', onKeyDown);

  return {
    isVisible: () => visible,
    setVisible,
    toggleVisible,
    getPins: () => pins,
    stop() {
      if (stopped) return;
      stopped = true;
      safeRun(offSurvey);
      safeRun(offAtlas);
      safeRun(offRing);
      safeRun(() => doc?.removeEventListener(SURVEY_CALLOUTS_READY_EVENT, onReady));
      safeRun(() => win?.removeEventListener('keydown', onKeyDown));
      pins = [];
      atlasEntries = [];
      safeRun(() => {
        if (doc?.documentElement?.dataset) {
          delete doc.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY];
        }
      });
      safeRun(() => dispatch(false));
    },
  };
}
