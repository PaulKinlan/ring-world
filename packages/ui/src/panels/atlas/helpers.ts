// Shared UI-only helpers for the explore-loop overlay panels (`?flags=ui-atlas-and-waypoints`).
// Contract types (`FeatureKind`, `FeatureRef`, `featureRefKey`, `Waypoint`, `AtlasEntry`,
// `AtlasSnapshot`, `SurveyResult`) come directly from `@arcward/core` (#456 / PR #466).
import { type FeatureKind, type FeatureRef, featureRefKey, type RingPos } from '@arcward/core';

/** Feature flag enabling the M1.6 atlas, waypoint markers, discovery toast and survey mark UI. */
export const EXPLORE_FLAG = 'ui-atlas-and-waypoints';

/** Ordered list of all notable-feature kinds from `contract-explore`. */
export const FEATURE_KINDS = [
  'peak',
  'ridge',
  'canyon',
  'basin',
  'vista',
  'shore',
  'waterfall',
] as const satisfies readonly FeatureKind[];

/** Human-readable singular labels for each notable-feature kind. */
export const FEATURE_KIND_LABELS: Readonly<Record<FeatureKind, string>> = {
  peak: 'Peak',
  ridge: 'Ridge',
  canyon: 'Canyon',
  basin: 'Basin',
  vista: 'Vista',
  shore: 'Shore',
  waterfall: 'Waterfall',
};

/** Maximum display length for sanitized unknown feature kind strings. */
export const MAX_FEATURE_KIND_LEN = 48;

/** Hard cap on scanned gamepad slots per poll tick to prevent runaway loops on host stubs. */
export const MAX_GAMEPADS = 32;

function sanitizeFeatureKindText(raw: string): string {
  let out = '';
  let prevSpace = true;
  for (let i = 0; i < raw.length && out.length < MAX_FEATURE_KIND_LEN; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code === 0x20) {
      if (!prevSpace) {
        out += ' ';
        prevSpace = true;
      }
      continue;
    }
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw.charAt(i);
    prevSpace = false;
  }
  return out.trim();
}

/** Safe human-readable label for a feature kind (capitalizes future unknown kinds cleanly). */
export function formatFeatureKind(kind: string): string {
  if (typeof kind !== 'string') return 'Feature';
  if (Object.hasOwn(FEATURE_KIND_LABELS, kind)) {
    return FEATURE_KIND_LABELS[kind as FeatureKind];
  }
  const trimmed = sanitizeFeatureKindText(kind);
  const first = trimmed[0];
  return first ? first.toUpperCase() + trimmed.slice(1) : 'Feature';
}

/**
 * Formats a `FeatureRef` via canonical `featureRefKey`, falling back without throwing if a
 * persisted or malformed entry carries non-safe-integer coordinates.
 */
export function safeFeatureRefKey(ref: FeatureRef): string {
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return '0/0/0';
  if (Number.isSafeInteger(ref.i) && Number.isSafeInteger(ref.j) && Number.isSafeInteger(ref.id)) {
    return featureRefKey(ref);
  }
  return `${ref.i}/${ref.j}/${ref.id}`;
}

export interface SetWaypointInput {
  pos: RingPos;
  label: string;
  feature?: FeatureRef;
}

/** True when `?flags=ui-atlas-and-waypoints` or the host's explicit `api.explore` flag is active. */
export function isExploreEnabled(
  exploreOpt: boolean | undefined,
  flags: readonly string[],
): boolean {
  if (exploreOpt !== undefined) return Boolean(exploreOpt);
  return Array.isArray(flags) && flags.includes(EXPLORE_FLAG);
}

const EDITABLE_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const NON_TEXT_INPUTS = new Set(['range', 'button', 'checkbox', 'radio', 'submit', 'reset']);

interface EditableLike {
  isContentEditable?: unknown;
  tagName?: unknown;
  type?: unknown;
  getAttribute?(name: string): unknown;
  closest?(selector: string): unknown;
}

/** Resolves deepest Shadow DOM target via `composedPath()` when available. */
export function atlasEventTarget(e: Event): EventTarget | null {
  if (e && typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0) return path[0] ?? e.target ?? null;
    } catch {
      // ignore synthetic or cross-origin composedPath() throws
    }
  }
  return e?.target ?? null;
}

/** True when an event target accepts text editing (so panel shortcuts must leave it alone). */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const t = target as EditableLike;
  if (t.isContentEditable === true) return true;
  const tag = typeof t.tagName === 'string' ? t.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = typeof t.type === 'string' ? t.type.toLowerCase() : '';
    return !NON_TEXT_INPUTS.has(type);
  }
  try {
    if (
      typeof t.closest === 'function' &&
      t.closest(
        '[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
      ) != null
    ) {
      return true;
    }
    if (typeof t.getAttribute === 'function') {
      const ce = t.getAttribute('contenteditable');
      if (typeof ce === 'string') {
        const norm = ce.trim().toLowerCase();
        if (norm === '' || norm === 'true' || norm === 'plaintext-only') return true;
      }
      const role = t.getAttribute('role');
      if (typeof role === 'string' && EDITABLE_ROLES.has(role.trim().toLowerCase())) return true;
    }
  } catch {
    // ignore foreign/disconnected DOM probe failures
  }
  return false;
}

/**
 * Watches a single standard-mapping gamepad button for rising edges. Runs a rAF loop only
 * while `active` AND at least one standard gamepad is connected, so desktop sessions with
 * no controller do zero per-frame work.
 */
export function watchGamepadButton(
  win: Window,
  buttonIndex: number,
  isActive: () => boolean,
  onPress: () => void,
  getGamepads?: () => readonly (Gamepad | null)[],
): { sync(): void; destroy(): void } {
  if (
    !win ||
    typeof win.addEventListener !== 'function' ||
    typeof win.requestAnimationFrame !== 'function' ||
    !Number.isInteger(buttonIndex) ||
    buttonIndex < 0
  ) {
    return { sync() {}, destroy() {} };
  }
  const readPads =
    getGamepads ?? (() => (win.navigator?.getGamepads ? win.navigator.getGamepads() : []));
  let rafId = 0;
  let wasDown = false;
  let destroyed = false;

  const safeActive = (): boolean => {
    try {
      return Boolean(isActive());
    } catch {
      return false;
    }
  };

  const readState = (): { connected: boolean; down: boolean } => {
    let pads: readonly (Gamepad | null)[];
    try {
      pads = readPads() ?? [];
    } catch {
      return { connected: false, down: false };
    }
    let len = 0;
    try {
      len =
        typeof pads.length === 'number' && Number.isFinite(pads.length)
          ? Math.floor(pads.length)
          : 0;
    } catch {
      return { connected: false, down: false };
    }
    const count = Math.max(0, Math.min(MAX_GAMEPADS, len));
    let connected = false;
    let down = false;
    for (let i = 0; i < count; i++) {
      try {
        const p = pads[i];
        if (!p?.connected || p.mapping !== 'standard') continue;
        connected = true;
        if (p.buttons?.[buttonIndex]?.pressed) down = true;
      } catch {
        // ignore WebIDL Gamepad proxy access errors
      }
    }
    return { connected, down };
  };

  const scheduleTick = () => {
    try {
      rafId = win.requestAnimationFrame(tick);
    } catch {
      rafId = 0;
    }
  };

  const stop = () => {
    if (rafId !== 0) {
      const id = rafId;
      rafId = 0;
      try {
        win.cancelAnimationFrame(id);
      } catch {
        // ignore host cancelAnimationFrame errors
      }
    }
    wasDown = false;
  };

  const tick = () => {
    rafId = 0;
    if (destroyed || !safeActive()) {
      wasDown = false;
      return;
    }
    const { connected, down } = readState();
    if (!connected) {
      wasDown = false;
      return;
    }
    if (down && !wasDown) {
      try {
        onPress();
      } catch {
        // isolate press callback errors from gamepad poll loop
      }
    }
    wasDown = down;
    if (!destroyed && safeActive()) {
      scheduleTick();
    }
  };

  const sync = () => {
    if (destroyed || !safeActive()) {
      stop();
      return;
    }
    const { connected, down } = readState();
    if (!connected) {
      stop();
      return;
    }
    if (rafId === 0) {
      wasDown = down;
      scheduleTick();
    }
  };

  win.addEventListener('gamepadconnected', sync);
  win.addEventListener('gamepaddisconnected', sync);

  return {
    sync,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stop();
      win.removeEventListener('gamepadconnected', sync);
      win.removeEventListener('gamepaddisconnected', sync);
    },
  };
}
