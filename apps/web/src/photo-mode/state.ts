// Pure state math, timelapse cadence bounds, and #5106 keyboard guards for `?flags=photo-mode`.
import { floorMod } from '@arcward/core';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

export const PHOTO_MODE_FLAG = 'photo-mode';
export const PHOTO_MODE_TOGGLE_KEY = 'KeyP';
export const PHOTO_MODE_MAX_TIMELAPSE_SPEED = 120;
export const PHOTO_MODE_TIMELAPSE_SPEEDS = [0, 1, 10, 30, 60, 120] as const;

export type PhotoModeGuide = 'none' | 'thirds' | 'golden' | 'cinema-239';

export const PHOTO_MODE_GUIDES: readonly PhotoModeGuide[] = [
  'none',
  'thirds',
  'golden',
  'cinema-239',
];

export interface PhotoModeState {
  readonly active: boolean;
  readonly dayFraction: number;
  readonly timeSpeed: number;
  readonly guide: PhotoModeGuide;
  readonly hideHud: boolean;
  readonly sceneLabel?: string;
  readonly sceneTip?: string;
  readonly recommendedT?: number;
  readonly recommendedGuide?: PhotoModeGuide;
}

export function createInitialPhotoModeState(dayFraction = 0.38): PhotoModeState {
  return {
    active: false,
    dayFraction: wrapDayFraction(dayFraction),
    timeSpeed: 1,
    guide: 'thirds',
    hideHud: true,
  };
}

/** Wraps any finite solar day fraction cleanly into `[0, 1)`, normalizing `-0` to `+0`. */
export function wrapDayFraction(t: number): number {
  if (typeof t !== 'number' || !Number.isFinite(t)) return 0;
  const wrapped = floorMod(t, 1);
  return wrapped === 0 ? 0 : wrapped;
}

/** Clamps timelapse playback speed safely into `[0, 120]` (`0` paused, `1` real-time, `<= 120` non-strobing). */
export function clampTimelapseSpeed(speed: number): number {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return 1;
  const clamped = Math.min(PHOTO_MODE_MAX_TIMELAPSE_SPEED, Math.max(0, speed));
  return clamped === 0 ? 0 : clamped;
}

/** Advances solar day fraction by `dtS` seconds at `speed` multiplier over a ring day of `dayLengthS`. */
export function stepTimelapseFraction(
  t: number,
  dtS: number,
  speed: number,
  dayLengthS: number,
): number {
  const safeT = wrapDayFraction(t);
  if (
    typeof dtS !== 'number' ||
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    typeof dayLengthS !== 'number' ||
    !Number.isFinite(dayLengthS) ||
    dayLengthS <= 0
  ) {
    return safeT;
  }
  const safeSpeed = clampTimelapseSpeed(speed);
  if (safeSpeed <= 0) return safeT;
  return wrapDayFraction(safeT + (dtS * safeSpeed) / dayLengthS);
}

/** Cycles to the next framing guide preset in order. */
export function nextPhotoModeGuide(current: PhotoModeGuide): PhotoModeGuide {
  const idx = PHOTO_MODE_GUIDES.indexOf(current);
  return PHOTO_MODE_GUIDES[(idx + 1) % PHOTO_MODE_GUIDES.length] ?? 'none';
}

function hasAnyOpenModal(doc: Document): boolean {
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('[aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

function isEditableEventOrShadowTarget(e: KeyboardEvent, doc: Document): boolean {
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (let i = 0; i < path.length; i++) {
          if (isEditableKeyTarget(path[i])) return true;
        }
      }
    } catch {
      // Ignore synthetic event objects with throwing composedPath.
    }
  }
  return false;
}

function isImeComposingKey(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing) || e.keyCode === 229;
}

function isUserCleanViewActive(doc: Document): boolean {
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function') {
      return doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Guards `Shift+P` against IME composition (`isComposing` / `keyCode === 229`), defaultPrevented, key repeat,
 * non-Shift modifiers, editable controls (including Shadow DOM targets), open modal dialogs,
 * and Clean View (`html.aw-clean` / `body.aw-clean` / `.aw-ui.aw-clean`) when Photo Mode is not currently open (#5106).
 */
export function shouldIgnorePhotoModeHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
  photoModeActive = false,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || isImeComposingKey(e)) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== PHOTO_MODE_TOGGLE_KEY) return true;
  if (!photoModeActive && isUserCleanViewActive(doc)) return true;
  if (isEditableEventOrShadowTarget(e, doc)) return true;
  if (hasAnyOpenModal(doc)) return true;
  return false;
}

/** Guards `Escape` to close an active Photo Mode overlay without stealing from open modals or IME/inputs. */
export function shouldIgnorePhotoModeEscape(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.defaultPrevented || e.repeat || isImeComposingKey(e)) return true;
  if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== 'Escape') return true;
  if (isEditableEventOrShadowTarget(e, doc)) return true;
  if (hasAnyOpenModal(doc)) return true;
  return false;
}
