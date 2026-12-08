// Temporary local mirror matching `PR #466` (`docs/tasks/contract-explore.md`, #456) 1:1.
// TODO(#456): Delete the contract types/helpers here and import directly from `@arcward/core`
// once `PR #466` merges onto `main`.
import type { RingKey, RingPos, SurveyResult } from '@arcward/core';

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
] as const;

export type FeatureKind = (typeof FEATURE_KINDS)[number];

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

/** Safe human-readable label for a feature kind (capitalizes future unknown kinds cleanly). */
export function formatFeatureKind(kind: string): string {
  if (Object.hasOwn(FEATURE_KIND_LABELS, kind)) {
    return FEATURE_KIND_LABELS[kind as FeatureKind];
  }
  const first = kind[0];
  return first ? first.toUpperCase() + kind.slice(1) : 'Feature';
}

export type FeatureRef = {
  i: number;
  j: number;
  id: number;
};

/** Canonical `i/j/id` key matching `PR #466`'s `featureRefKey`. */
export function featureRefKey(ref: FeatureRef): string {
  const { i, j, id } = ref;
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j) || !Number.isSafeInteger(id)) {
    throw new RangeError(`FeatureRef fields must be safe integers, got (${i}, ${j}, ${id})`);
  }
  return `${i + 0}/${j + 0}/${id + 0}`;
}

export interface Waypoint {
  id: number;
  pos: RingPos;
  label: string;
  feature?: FeatureRef;
}

export interface AtlasEntry {
  ref: FeatureRef;
  kind: FeatureKind;
  nameSeed: number;
  pos: RingPos;
  atMs: number;
  how: 'arrived' | 'surveyed';
}

export interface AtlasSnapshot {
  ringKey: RingKey;
  entries: AtlasEntry[];
  waypoints: Waypoint[];
  sectorsVisited: number;
}

export interface SurveyFeature {
  ref: FeatureRef;
  kind: FeatureKind;
  nameSeed: number;
  discovered: boolean;
}

export type SurveyResultWithFeature = SurveyResult & {
  feature?: SurveyFeature;
};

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
  if (exploreOpt !== undefined) return exploreOpt;
  return flags.includes(EXPLORE_FLAG);
}

/** True when an event target accepts text editing (so panel shortcuts must leave it alone). */
export function isEditableTarget(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  if (!t) return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (t as HTMLInputElement).type;
    return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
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
  getGamepads: () => readonly (Gamepad | null)[] = () =>
    win.navigator.getGamepads ? win.navigator.getGamepads() : [],
): { sync(): void; destroy(): void } {
  let rafId = 0;
  let wasDown = false;
  let destroyed = false;

  const readState = (): { connected: boolean; down: boolean } => {
    const pads = getGamepads();
    let connected = false;
    let down = false;
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (!p?.connected || p.mapping !== 'standard') continue;
      connected = true;
      if (p.buttons[buttonIndex]?.pressed) down = true;
    }
    return { connected, down };
  };

  const stop = () => {
    if (rafId !== 0) {
      win.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    wasDown = false;
  };

  const tick = () => {
    rafId = 0;
    if (destroyed || !isActive()) {
      wasDown = false;
      return;
    }
    const { connected, down } = readState();
    if (!connected) {
      wasDown = false;
      return;
    }
    if (down && !wasDown) onPress();
    wasDown = down;
    if (!destroyed && isActive()) {
      rafId = win.requestAnimationFrame(tick);
    }
  };

  const sync = () => {
    if (destroyed || !isActive()) {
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
      rafId = win.requestAnimationFrame(tick);
    }
  };

  win.addEventListener('gamepadconnected', sync);
  win.addEventListener('gamepaddisconnected', sync);

  return {
    sync,
    destroy() {
      destroyed = true;
      stop();
      win.removeEventListener('gamepadconnected', sync);
      win.removeEventListener('gamepaddisconnected', sync);
    },
  };
}
