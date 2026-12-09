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
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
  }
  return false;
}

/**
 * Returns true when `KeyI` must be ignored because a modal dialog is open, an editable input
 * has focus, modifier/repeat keys are held, or clean-view mode (`.aw-clean`) is active.
 */
export function shouldIgnoreSurveyCalloutsHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return true;
  if (isEditableTarget(e.target) || isEditableTarget(doc.activeElement)) return true;
  if (doc.querySelector('dialog[open]') !== null) return true;
  if (
    doc.documentElement.classList.contains('aw-clean') ||
    doc.querySelector('.aw-ui.aw-clean') !== null
  ) {
    return true;
  }
  return false;
}

function sameSpot(spec: RingSpec, a: RingPos, b: RingPos): boolean {
  const ds = deltaPosS(a, b, spec.circumferenceM);
  const du = b.u - a.u;
  return ds * ds + du * du <= DEDUPE_RADIUS_M * DEDUPE_RADIUS_M;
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
    if (stopped) return false;
    const live = app.readLiveView?.();
    const cur = live ? null : app.readCurrentView?.();
    const src = live ?? cur;
    if (!src) return false;
    const { ts0, s, u, h } = src.pos;
    const yaw = src.look[0];
    const pitch = src.look[1];
    if (
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(h) ||
      !Number.isFinite(yaw) ||
      !Number.isFinite(pitch)
    ) {
      return false;
    }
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
    const detail: SurveyCalloutsDetail = {
      enabled,
      visible: enabled && visible,
      pins: enabled ? pins : [],
      readView: enabled ? readView : null,
      canvas: enabled ? doc.querySelector<HTMLCanvasElement>('canvas') : null,
    };
    doc.dispatchEvent(new CustomEvent(SURVEY_CALLOUTS_EVENT, { detail }));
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
    atlasEntries = m.snapshot?.entries ?? [];
  });

  const offSurvey = app.sim?.on('survey', (msg) => {
    if (stopped || !spec) return;
    const survey: SurveyResult = msg;
    const live = app.readLiveView?.();
    const cur = live ? null : app.readCurrentView?.();
    const poseSrc = live ?? cur;
    const pose = poseSrc
      ? {
          pos: poseSrc.pos,
          yaw: poseSrc.look[0],
          pitch: poseSrc.look[1],
        }
      : null;

    const hitPos = resolveSurveyCalloutPos(
      survey,
      atlasEntries,
      pose,
      spec.radiusM,
      spec.circumferenceM,
    );
    if (!hitPos) return;

    const id = `sc-${nextPinSeq++}`;
    const nextPrimary = buildSurveyCalloutPin(survey, hitPos, true, id);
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
    if (stopped) return;
    spec = next.spec;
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
      offSurvey?.();
      offAtlas?.();
      offRing?.();
      doc?.removeEventListener(SURVEY_CALLOUTS_READY_EVENT, onReady);
      win?.removeEventListener('keydown', onKeyDown);
      pins = [];
      atlasEntries = [];
      if (doc?.documentElement?.dataset) {
        delete doc.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY];
      }
      dispatch(false);
    },
  };
}
