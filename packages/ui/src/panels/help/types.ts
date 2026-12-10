// Bare-`/` `?` Help & Controls Guide modal metadata & guards (`packages/ui/src/panels/help/types.ts`).
// Pure helpers — zero DOM side effects, zero `@arcward/sim`/`@arcward/render` imports.
import type { UiBuildInfo } from '../../types.ts';

export const HELP_PANEL_ID = 'help';
export const HELP_STYLE_ID = 'aw-help-style';

/** Optional CustomEvent allowing other panels or menus to open/close the Help & Controls dialog. */
export const HELP_OPEN_EVENT = 'arcward:open-help';

/** Sentinel document object ensuring Escape handlers never match across unrelated documents. */
export const NO_ACTIVE_DOC: Readonly<Record<string, never>> = Object.freeze({});

const GITHUB_COMMIT_PREFIX = 'https://github.com/PaulKinlan/ring-world/commit/';
const GITHUB_COMMIT_PATH_RE = /^\/PaulKinlan\/ring-world\/commit\/[0-9a-f]{7,40}$/i;
const COMMIT_SHA_RE = /^[0-9a-f]{7,40}$/i;
const MAX_HELP_SHORT_COMMIT_LEN = 12;
const MAX_HELP_BUILT_AT_LEN = 64;

function stripHelpControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i] ?? '';
  }
  return out;
}

function ownRecordProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function sanitizeShortText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return stripHelpControlChars(raw).trim().slice(0, maxLen);
}

export interface HelpControlItem {
  readonly keys: readonly string[];
  readonly label: string;
  readonly detail: string;
}

export interface HelpControlSection {
  readonly id: string;
  readonly title: string;
  readonly items: readonly HelpControlItem[];
}

export interface HelpBuildMetadata {
  readonly commit: string;
  readonly shortCommit: string;
  readonly commitUrl: string;
  readonly healthUrl: string;
  readonly builtAt: string;
}

/** Scannable 6-section Help & Controls reference surfaced directly on bare `/`. */
export const HELP_CONTROL_SECTIONS: readonly HelpControlSection[] = Object.freeze([
  {
    id: 'movement',
    title: 'Walk, Run & Jump',
    items: [
      {
        keys: ['W', 'A', 'S', 'D'],
        label: 'Move',
        detail: 'Arrow keys also move; drag or click canvas to look',
      },
      {
        keys: ['Shift'],
        label: 'Sprint / Run',
        detail: 'Hold while walking for a faster stride (touch Sprint on phone)',
      },
      {
        keys: ['Space'],
        label: 'Jump',
        detail: 'Crisp variable-height jump with coyote time & input buffer',
      },
    ],
  },
  {
    id: 'flight',
    title: 'Fly & Autopilot',
    items: [
      { keys: ['F'], label: 'Walk / Fly', detail: 'Switch between ground walking and free flight' },
      {
        keys: ['Wheel', 'Q', 'E'],
        label: 'Fly Speed',
        detail: 'Scale flight speed from gentle glide to orbital cruise',
      },
      {
        keys: ['Space', 'C'],
        label: 'Ascend / Descend',
        detail: 'Climb or dive vertically while flying',
      },
      {
        keys: ['Autopilot'],
        label: 'Autopilot Modes',
        detail: 'Open Cruise, Tour, Terrain-Follow & Orbital Climb in the Fly bar',
      },
    ],
  },
  {
    id: 'craft',
    title: 'Flying Craft',
    items: [
      {
        keys: ['Craft'],
        label: 'Spawn & Mount',
        detail: 'Click Craft beside Walk | Fly for Personal Ship & Flycycle',
      },
      {
        keys: ['1', '2', '3'],
        label: 'Craft Tiers',
        detail: 'Switch hover, aero-glider & orbital ship tiers when active',
      },
    ],
  },
  {
    id: 'tools',
    title: 'Dig, Draw & Build',
    items: [
      {
        keys: ['Dig'],
        label: 'Excavate Terrain',
        detail: 'Open Dig in the top-right dock to carve caves & strata',
      },
      {
        keys: ['Draw', 'X'],
        label: 'World Markings',
        detail: 'Open the Stamp & Stencil Kit to paint mineral rock motifs',
      },
      {
        keys: ['Build'],
        label: 'Modular Shelters',
        detail: 'Snap walls, roofs, hearths & beacons on solid land strips',
      },
    ],
  },
  {
    id: 'sharing',
    title: 'Share & Live Location',
    items: [
      {
        keys: ['Share'],
        label: 'Screenshot & Share',
        detail: 'Capture a PNG screenshot and share natively or copy link',
      },
      {
        keys: ['Live /w/'],
        label: 'Share Live Location',
        detail: 'Create a /w/ join link so friends spawn right beside you',
      },
      {
        keys: ['B'],
        label: 'Saved Vistas',
        detail: 'Bookmark favorite viewpoints and jump back across rings',
      },
    ],
  },
  {
    id: 'shortcuts',
    title: 'Shortcuts & View',
    items: [
      { keys: ['?'], label: 'Help & Controls', detail: 'Toggle this guide anytime' },
      {
        keys: ['Alt+Shift+,'],
        label: 'Options Drawer',
        detail: 'Switch Open Ring / Closed Habitat / 3-Land 3-Window presets, Sound & Captions',
      },
      {
        keys: ['M', 'R'],
        label: 'World Picker',
        detail: 'Switch Open Ring, Closed Habitat & 3-Land 3-Window cylinder presets',
      },
      {
        keys: ['Alt+Shift+D', 'Alt+Shift+4'],
        label: 'Sound & Captions',
        detail: 'Mute audio, toggle soundscape captions & mixer presets',
      },
      {
        keys: ['T'],
        label: 'Time of Day',
        detail: 'Scrub sunlight, dawn, dusk & shadow-square eclipses',
      },
      { keys: ['H'], label: 'Clean View', detail: 'Hide all HUD overlays for clean screenshots' },
      { keys: ['`'], label: 'Perf HUD', detail: 'Toggle live frame-time & draw telemetry' },
      { keys: ['Esc'], label: 'Close Dialog', detail: 'Dismiss the topmost open dialog' },
    ],
  },
]);

function normalizeSha(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/-dirty$/i, '');
  return COMMIT_SHA_RE.test(cleaned) ? cleaned.toLowerCase() : '';
}

function sanitizeCommitUrl(raw: unknown, sha: string): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed.length > 0 && stripHelpControlChars(trimmed) === trimmed) {
      try {
        const parsed = new URL(trimmed);
        if (
          parsed.protocol === 'https:' &&
          parsed.hostname === 'github.com' &&
          parsed.username === '' &&
          parsed.password === '' &&
          parsed.port === '' &&
          parsed.search === '' &&
          parsed.hash === '' &&
          GITHUB_COMMIT_PATH_RE.test(parsed.pathname)
        ) {
          return parsed.href;
        }
      } catch {
        // Fall through to canonical commit URL.
      }
    }
  }
  return sha ? `${GITHUB_COMMIT_PREFIX}${sha}` : '';
}

function sanitizeHealthUrl(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (
      trimmed.startsWith('/') &&
      !trimmed.startsWith('//') &&
      !trimmed.includes('\\') &&
      !/\s/.test(trimmed) &&
      stripHelpControlChars(trimmed) === trimmed
    ) {
      return trimmed;
    }
  }
  return '/health';
}

/**
 * Resolves hosted build commit metadata from explicit `UiApi.buildInfo` props first,
 * falling back to `document.documentElement.dataset` published by `apps/web/src/main.ts`.
 */
export function resolveHelpBuildMetadata(
  apiBuildInfo: UiBuildInfo | null | undefined,
  doc: Document | null | undefined,
): HelpBuildMetadata {
  const apiRec =
    apiBuildInfo && typeof apiBuildInfo === 'object' && !Array.isArray(apiBuildInfo)
      ? (apiBuildInfo as unknown as Record<string, unknown>)
      : null;
  const ds = doc?.documentElement?.dataset;
  const commit =
    normalizeSha(apiRec ? ownRecordProp(apiRec, 'commit') : undefined) ||
    normalizeSha(ds?.awBuildCommit);
  const rawShort =
    sanitizeShortText(
      apiRec ? ownRecordProp(apiRec, 'shortCommit') : undefined,
      MAX_HELP_SHORT_COMMIT_LEN,
    ) || sanitizeShortText(ds?.awBuildShort, MAX_HELP_SHORT_COMMIT_LEN);
  const shortCommit = commit ? commit.slice(0, 7) : rawShort || 'dev';
  const commitUrl = sanitizeCommitUrl(
    (apiRec ? ownRecordProp(apiRec, 'commitUrl') : undefined) ?? ds?.awBuildCommitUrl,
    commit,
  );
  const healthUrl = sanitizeHealthUrl(
    (apiRec ? ownRecordProp(apiRec, 'healthUrl') : undefined) ?? ds?.awBuildHealthUrl,
  );
  const builtAt =
    sanitizeShortText(
      apiRec ? ownRecordProp(apiRec, 'builtAt') : undefined,
      MAX_HELP_BUILT_AT_LEN,
    ) || sanitizeShortText(ds?.awBuildTime, MAX_HELP_BUILT_AT_LEN);
  return { commit, shortCommit, commitUrl, healthUrl, builtAt };
}

/** Parses an optional `/health` JSON response safely into commit metadata when build-time SHA is absent. */
export function parseHealthBuildResponse(raw: unknown): Partial<HelpBuildMetadata> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const commit = normalizeSha(ownRecordProp(obj, 'commit') ?? ownRecordProp(obj, 'sha'));
  if (!commit) return null;
  const rawShort = sanitizeShortText(ownRecordProp(obj, 'shortCommit'), MAX_HELP_SHORT_COMMIT_LEN);
  const shortCommit = rawShort || commit.slice(0, 7);
  const commitUrl = sanitizeCommitUrl(ownRecordProp(obj, 'commitUrl'), commit);
  const builtAt = sanitizeShortText(ownRecordProp(obj, 'builtAt'), MAX_HELP_BUILT_AT_LEN);
  return { commit, shortCommit, commitUrl, builtAt };
}

/** True when Clean View is active across all 4 canonical Arcward selectors. */
export function isHelpCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function') {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector('.aw-clean') !== null) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isEditableElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    type?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const t = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
    return t !== 'button' && t !== 'checkbox' && t !== 'radio' && t !== 'range';
  }
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  }
  return false;
}

/**
 * Returns `true` when pressing `?` (`key === '?'` or `Shift+Slash`) should toggle the Help modal.
 * Guards against editable inputs, Ctrl/Meta/Alt modifiers, key repeats, IME `229`, Clean View,
 * and foreign open modals (allowing `?` to toggle closed when the Help dialog itself is open).
 */
export function shouldHandleHelpHotkey(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined = null,
): boolean {
  if (!ev || !doc) return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  const isQuestionKey = ev.key === '?' || (ev.code === 'Slash' && ev.shiftKey);
  if (!isQuestionKey) return false;
  if (isEditableElement(ev.target) || isEditableElement(doc.activeElement)) return false;
  if (isHelpCleanViewActive(doc)) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])');
      for (let i = 0; i < modals.length; i++) {
        if (modals[i] !== ownDialog) return false;
      }
    } catch {
      // Ignore stub document querySelectorAll errors.
    }
  }
  return true;
}

/**
 * Isolated capture-phase Escape check verifying owner document (`NO_ACTIVE_DOC` safe),
 * unmodified non-composing Escape, Clean View guard, and topmost `dialog.aw-help-dialog`.
 */
export function shouldCloseHelpOnEscape(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined,
  activeDoc: unknown = doc ?? NO_ACTIVE_DOC,
): boolean {
  if (!ev || !doc || !ownDialog?.open) return false;
  if (activeDoc === NO_ACTIVE_DOC || activeDoc !== doc) return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return false;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
  if (isHelpCleanViewActive(doc)) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = Array.from(
        doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])'),
      );
      if (modals.length > 0 && modals[modals.length - 1] !== ownDialog) return false;
    } catch {
      return false;
    }
  }
  return true;
}
