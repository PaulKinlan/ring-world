// Main-thread bridge for `?flags=ui-survey-callouts` (`docs/tasks/ui-survey-callouts.md`,
// #166 Part 2): converts sim `survey` messages into up to 3 deduplicated float64 world-space
// callout pins, handles `#959`-safe `SURVEY_CALLOUTS_READY_EVENT` late-mount replay, clears
// pins on `onRingChange`, and binds collision-free `KeyI` toggle.
import {
  type AtlasEntry,
  deltaPosS,
  floorMod,
  type RingPos,
  type RingSpec,
  type SurveyResult,
  TILE_BASE_M,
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

/** Maximum number of atlas entries retained for survey callout pin resolution. */
export const MAX_SURVEY_ATLAS_ENTRIES = 4_096;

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
    !Array.isArray(pos) &&
    Object.hasOwn(pos, 'ts0') &&
    Object.hasOwn(pos, 's') &&
    Object.hasOwn(pos, 'u') &&
    Object.hasOwn(pos, 'h') &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function mulModFinite(a: number, b: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(m) || m <= 0) return 0;
  let x = a % m;
  const y = b % m;
  const direct = x * y;
  if (Number.isFinite(direct)) {
    const r = direct % m;
    return r === 0 ? 0 : r;
  }
  const sign = x < 0 ? -1 : 1;
  x = Math.abs(x);
  let intPart = Math.floor(x);
  const fracPart = x - intPart;
  let acc = (fracPart * y) % m;
  let add = y;
  while (intPart > 0) {
    if (intPart % 2 === 1) {
      acc = (acc + add) % m;
    }
    add = (add + add) % m;
    intPart = Math.floor(intPart / 2);
  }
  return acc === 0 ? 0 : sign * acc;
}

/** Overflow-safe multi-tile wrap of `pos` into `[0, circumferenceM)`. */
export function wrapSurveyCalloutAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const w = floorMod(raw, circumferenceM);
    return w === 0 ? 0 : w;
  }
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const tsPart = mulModFinite(ts0 % circumferenceM, tileMod, circumferenceM);
  const sPart = s % circumferenceM;
  const w = floorMod(tsPart + sPart, circumferenceM);
  return !Number.isFinite(w) || w === 0 ? 0 : w;
}

function safeSurveyDeltaS(a: RingPos, b: RingPos, circ: number): number {
  try {
    const ds = deltaPosS(a, b, circ);
    if (Number.isFinite(ds)) return ds;
  } catch {
    // Fall through to overflow-safe modular wrap.
  }
  if (!Number.isFinite(circ) || circ <= 0) return Number.NaN;
  const sa = wrapSurveyCalloutAbsS(a, circ);
  const sb = wrapSurveyCalloutAbsS(b, circ);
  let d = floorMod(sb - sa, circ);
  if (d > circ * 0.5) d -= circ;
  return d;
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
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableTarget(node)) return true;
        }
      }
    } catch {
      // Ignore composedPath errors on synthetic events.
    }
  }
  if (isEditableTarget(e.target) || isEditableTarget(doc.activeElement)) {
    return true;
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('dialog[open]') != null) return true;
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
      if (doc.querySelector('.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector errors on stub documents.
    }
  }
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.body?.classList?.contains('aw-clean')
  ) {
    return true;
  }
  return false;
}

function sameSpot(spec: RingSpec, a: RingPos, b: RingPos): boolean {
  if (!Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return false;
  if (!isFinitePos(a) || !isFinitePos(b)) return false;
  const ds = safeSurveyDeltaS(a, b, spec.circumferenceM);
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
  const safeOpts: AttachSurveyCalloutsOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;

  const safeApp = app && typeof app === 'object' && !Array.isArray(app) ? app : null;
  let spec: RingSpec | undefined = safeApp?.spec;
  let visible = true;
  let stopped = false;
  let nextPinSeq = 1;
  let atlasEntries: readonly AtlasEntry[] = [];
  let pins: SurveyCalloutPin[] = [];

  const readView = (out: ViewState): boolean => {
    if (stopped || !out || typeof out !== 'object') return false;
    let live: ReturnType<App['readLiveView']> = null;
    try {
      live = safeApp?.readLiveView?.() ?? null;
    } catch {
      live = null;
    }
    let cur: ReturnType<NonNullable<App['readCurrentView']>> = null;
    if (!live) {
      try {
        cur = safeApp?.readCurrentView?.() ?? null;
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

  safeRun(() => {
    if (doc?.documentElement?.dataset) {
      doc.documentElement.dataset[SURVEY_CALLOUTS_DATASET_KEY] = '1';
    }
  });
  dispatch(true);

  const onReady = () => {
    if (stopped) return;
    dispatch(true);
  };
  safeRun(() => doc?.addEventListener(SURVEY_CALLOUTS_READY_EVENT, onReady));

  let offAtlas: (() => void) | undefined;
  safeRun(() => {
    offAtlas = safeApp?.sim?.on('atlas', (m) => {
      if (stopped || !m || typeof m !== 'object' || Array.isArray(m)) return;
      if (!Object.hasOwn(m, 'snapshot')) return;
      const snap = m.snapshot;
      const entries =
        snap && typeof snap === 'object' && !Array.isArray(snap) && Object.hasOwn(snap, 'entries')
          ? snap.entries
          : null;
      atlasEntries = Array.isArray(entries)
        ? entries.length > MAX_SURVEY_ATLAS_ENTRIES
          ? entries.slice(0, MAX_SURVEY_ATLAS_ENTRIES)
          : entries
        : [];
    });
  });

  let offSurvey: (() => void) | undefined;
  safeRun(() => {
    offSurvey = safeApp?.sim?.on('survey', (msg) => {
      if (stopped || !spec || !msg || typeof msg !== 'object' || Array.isArray(msg)) return;
      if (!Object.hasOwn(msg, 'kind')) return;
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
        live = safeApp?.readLiveView?.() ?? null;
      } catch {
        live = null;
      }
      let cur: ReturnType<NonNullable<App['readCurrentView']>> = null;
      if (!live) {
        try {
          cur = safeApp?.readCurrentView?.() ?? null;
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
      safeRun(() => obs.event('ui.survey_callouts.pin', { kind: survey.kind, count: pins.length }));
    });
  });

  let offRing: (() => void) | undefined;
  safeRun(() => {
    offRing = safeApp?.onRingChange?.((next) => {
      if (stopped || !next || typeof next !== 'object' || Array.isArray(next)) return;
      if (
        Object.hasOwn(next, 'spec') &&
        next.spec &&
        typeof next.spec === 'object' &&
        !Array.isArray(next.spec)
      ) {
        spec = next.spec;
      }
      atlasEntries = [];
      pins = [];
      dispatch(true);
    });
  });

  const setVisible = (next: boolean) => {
    if (stopped) return;
    const clamped = Boolean(next);
    if (clamped === visible) return;
    visible = clamped;
    dispatch(true);
    safeRun(() => obs.event('ui.survey_callouts.toggle', { visible }));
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
  safeRun(() => win?.addEventListener('keydown', onKeyDown));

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
