// Public contract types and DOM event constants for `?flags=ui-survey-callouts`
// (task `ui-survey-callouts`, #166 Part 2). Re-exported from `@arcward/ui` `src/index.ts`.
import type { RingPos, ViewState } from '@arcward/core';

/** Feature flag name activating diegetic projected world-space survey callouts. */
export const SURVEY_CALLOUTS_FLAG = 'ui-survey-callouts';

/** CustomEvent dispatched on `document` from `apps/web` to the dormant `survey-callouts` panel. */
export const SURVEY_CALLOUTS_EVENT = 'arcward:ui-survey-callouts';

/** CustomEvent dispatched on `document` by `survey-callouts` on mount to prevent startup races. */
export const SURVEY_CALLOUTS_READY_EVENT = 'arcward:ui-survey-callouts-ready';

/** Root `document.documentElement.dataset` key seeding activation before lazy UI mount completes. */
export const SURVEY_CALLOUTS_DATASET_KEY = 'awSurveyCalloutsEnabled';

/** Maximum simultaneously rendered projected survey callout pins (matching `MAX_SURVEY_PINS`). */
export const MAX_SURVEY_CALLOUTS = 3;

/** Hard upper bound on sanitized text fields in survey callout pins. */
export const MAX_SURVEY_CALLOUT_TEXT_LEN = 128;

/** Active presentation mode selected by the isolated HTML-in-canvas mount adapter. */
export type CalloutRenderMode = 'overlay' | 'html-in-canvas';

/** Projected world-space survey callout pin payload. */
export interface SurveyCalloutPin {
  readonly id: string;
  readonly title: string;
  readonly kindLabel: string;
  readonly material: string | null;
  readonly scaleHint: string | null;
  readonly pos: RingPos;
  readonly isPrimary: boolean;
  readonly isNew: boolean;
  readonly isArch: boolean;
}

/** Snapshot/toggle payload carried by `SURVEY_CALLOUTS_EVENT`. */
export interface SurveyCalloutsDetail {
  readonly enabled: boolean;
  readonly visible: boolean;
  readonly pins?: readonly SurveyCalloutPin[];
  /** Optional fallback view snapshot reader when `api.readViewSnapshot` is omitted on the host. */
  readonly readView?: ((out: ViewState) => boolean) | null;
  /** Optional canvas surface for isolated HTML-in-canvas rendering when browser support exists. */
  readonly canvas?: HTMLCanvasElement | null;
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function cleanText(raw: unknown, fallback: string, maxLen = MAX_SURVEY_CALLOUT_TEXT_LEN): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = stripControlChars(raw).trim();
  if (cleaned.length === 0) return fallback;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

function sanitizeRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const ts0 = own(p, 'ts0');
  const s = own(p, 's');
  const u = own(p, 'u');
  const h = own(p, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    typeof h !== 'number' ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return {
    ts0: ts0 === 0 ? 0 : ts0,
    s: s === 0 ? 0 : s,
    u: u === 0 ? 0 : u,
    h: h === 0 ? 0 : h,
  };
}

/** Validates and sanitizes an untrusted `SurveyCalloutPin` entry. */
export function sanitizeSurveyCalloutPin(raw: unknown): SurveyCalloutPin | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  const id = cleanText(own(p, 'id'), '');
  if (id.length === 0) return null;
  const pos = sanitizeRingPos(own(p, 'pos'));
  if (!pos) return null;
  const rawMaterial = own(p, 'material');
  const cleanedMaterial = typeof rawMaterial === 'string' ? cleanText(rawMaterial, '') : '';
  const rawHint = own(p, 'scaleHint');
  const cleanedHint = typeof rawHint === 'string' ? cleanText(rawHint, '') : '';
  return {
    id,
    title: cleanText(own(p, 'title'), 'Survey Target'),
    kindLabel: cleanText(own(p, 'kindLabel'), 'Ground'),
    material: cleanedMaterial.length > 0 ? cleanedMaterial : null,
    scaleHint: cleanedHint.length > 0 ? cleanedHint : null,
    pos,
    isPrimary: Boolean(own(p, 'isPrimary')),
    isNew: Boolean(own(p, 'isNew')),
    isArch: Boolean(own(p, 'isArch')),
  };
}

/** Validates and sanitizes an untrusted `SURVEY_CALLOUTS_EVENT` payload. */
export function normalizeSurveyCalloutsDetail(raw: unknown): SurveyCalloutsDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;
  let pins: SurveyCalloutPin[] | undefined;
  const rawPins = own(d, 'pins');
  if (rawPins !== undefined) {
    pins = [];
    if (Array.isArray(rawPins)) {
      for (const item of rawPins) {
        if (pins.length >= MAX_SURVEY_CALLOUTS) break;
        const clean = sanitizeSurveyCalloutPin(item);
        if (clean) pins.push(clean);
      }
    }
  }
  const rawReadView = own(d, 'readView');
  const readView: ((out: ViewState) => boolean) | null | undefined =
    rawReadView === null
      ? null
      : typeof rawReadView === 'function'
        ? (rawReadView as (out: ViewState) => boolean)
        : undefined;
  const rawCanvas = own(d, 'canvas');
  const canvas: HTMLCanvasElement | null | undefined =
    rawCanvas === null
      ? null
      : rawCanvas && typeof rawCanvas === 'object' && !Array.isArray(rawCanvas)
        ? (rawCanvas as HTMLCanvasElement)
        : undefined;
  return {
    enabled: Boolean(own(d, 'enabled')),
    visible: Boolean(own(d, 'visible')),
    pins,
    readView,
    canvas,
  };
}
