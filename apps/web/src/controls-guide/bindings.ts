// Pure adaptive control-binding tables, A11y storage reader, and `?` (`Shift+/`) hotkey guard
// for `?flags=controls-guide`. Zero DOM construction and zero heavy package imports.
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

export const CONTROLS_GUIDE_FLAG = 'controls-guide';
export const CONTROLS_A11Y_STORAGE_KEY = 'arcward.a11y.v1';
export const CONTROLS_A11Y_CHANGE_EVENT = 'arcward:a11y-settings-change';

export type ControlsInputMode = 'keyboard' | 'touch' | 'gamepad';
export type ControlsOneHandedPreset = 'standard' | 'left-hand' | 'right-hand';

export const CONTROLS_INPUT_MODES: readonly {
  readonly id: ControlsInputMode;
  readonly label: string;
}[] = [
  { id: 'keyboard', label: 'Trackpad / Keyboard' },
  { id: 'touch', label: 'Touch' },
  { id: 'gamepad', label: 'Gamepad' },
];

export interface ControlsA11ySnapshot {
  readonly oneHandedPreset: ControlsOneHandedPreset;
  readonly holdToToggleInput: boolean;
}

export const DEFAULT_CONTROLS_A11Y: ControlsA11ySnapshot = {
  oneHandedPreset: 'standard',
  holdToToggleInput: false,
};

export interface ControlBindingRow {
  readonly action: string;
  readonly keys: string;
  readonly note?: string;
}

export interface ControlBindingGroup {
  readonly id: 'traversal' | 'exploration';
  readonly title: string;
  readonly rows: readonly ControlBindingRow[];
}

const VALID_PRESETS: ReadonlySet<string> = new Set(['standard', 'left-hand', 'right-hand']);

function normalizePreset(raw: unknown, fallback: ControlsOneHandedPreset): ControlsOneHandedPreset {
  return typeof raw === 'string' && VALID_PRESETS.has(raw)
    ? (raw as ControlsOneHandedPreset)
    : fallback;
}

/** Reads `oneHandedPreset` and `holdToToggleInput` cleanly from `arcward.a11y.v1` storage. */
export function readControlsA11ySnapshot(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): ControlsA11ySnapshot {
  if (!storage || typeof storage.getItem !== 'function') return DEFAULT_CONTROLS_A11Y;
  try {
    const raw = storage.getItem(CONTROLS_A11Y_STORAGE_KEY);
    if (!raw) return DEFAULT_CONTROLS_A11Y;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return DEFAULT_CONTROLS_A11Y;
    }
    const r = parsed as Record<string, unknown>;
    return {
      oneHandedPreset: normalizePreset(r.oneHandedPreset, DEFAULT_CONTROLS_A11Y.oneHandedPreset),
      holdToToggleInput:
        typeof r.holdToToggleInput === 'boolean'
          ? r.holdToToggleInput
          : DEFAULT_CONTROLS_A11Y.holdToToggleInput,
    };
  } catch {
    return DEFAULT_CONTROLS_A11Y;
  }
}

/** Applies a partial or full `arcward:a11y-settings-change` payload onto the current snapshot. */
export function mergeControlsA11yDetail(
  prev: ControlsA11ySnapshot,
  detail: unknown,
): ControlsA11ySnapshot {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return prev;
  const r = detail as Record<string, unknown>;
  const oneHandedPreset =
    r.oneHandedPreset !== undefined
      ? normalizePreset(r.oneHandedPreset, prev.oneHandedPreset)
      : prev.oneHandedPreset;
  const holdToToggleInput =
    typeof r.holdToToggleInput === 'boolean' ? r.holdToToggleInput : prev.holdToToggleInput;
  if (oneHandedPreset === prev.oneHandedPreset && holdToToggleInput === prev.holdToToggleInput) {
    return prev;
  }
  return { oneHandedPreset, holdToToggleInput };
}

/** Detects the best initial input mode from connected gamepads and coarse-pointer media queries. */
export function detectInitialInputMode(
  win: Pick<Window, 'matchMedia' | 'navigator'> | undefined = typeof window !== 'undefined'
    ? window
    : undefined,
): ControlsInputMode {
  if (!win) return 'keyboard';
  try {
    const pads = win.navigator?.getGamepads?.();
    if (pads) {
      for (const pad of pads) {
        if (pad?.connected) return 'gamepad';
      }
    }
  } catch {
    // Ignore gamepad permission restrictions.
  }
  try {
    const coarse = Boolean(win.matchMedia?.('(pointer: coarse)').matches);
    const fine = Boolean(win.matchMedia?.('(pointer: fine)').matches);
    const touchPoints = win.navigator?.maxTouchPoints ?? 0;
    if (coarse || (touchPoints > 0 && !fine)) return 'touch';
  } catch {
    // Ignore matchMedia failures.
  }
  return 'keyboard';
}

export function formatOneHandedPresetLabel(preset: ControlsOneHandedPreset): string {
  if (preset === 'left-hand') return 'Left-Hand';
  if (preset === 'right-hand') return 'Right-Hand';
  return 'Standard';
}

/** Builds live-adaptive Traversal and Exploration control rows for the active mode & A11y state. */
export function buildControlGroups(
  mode: ControlsInputMode,
  a11y: ControlsA11ySnapshot,
): readonly ControlBindingGroup[] {
  const toggleMode = a11y.holdToToggleInput;
  const holdVerb = toggleMode ? 'Toggle' : 'Hold';

  let traversalRows: ControlBindingRow[];
  let surveyKey: string;

  if (mode === 'touch') {
    surveyKey = toggleMode ? 'Tap Surface (Toggle)' : 'Tap / Hold Surface';
    traversalRows = [
      {
        action: 'Walk & Auto-Sprint',
        keys: 'Left Thumb Stick',
        note: 'Push past 85% outer ring to auto-sprint',
      },
      {
        action: 'Look Around',
        keys: 'Drag Right Screen',
        note: 'Smooth direct drag look',
      },
      {
        action: 'Jump / Coyote-Jump',
        keys: 'Jump Button',
        note: 'Includes ledge coyote-time & jump buffer',
      },
      {
        action: 'Walk ↔ Fly & Speed',
        keys: 'Fly Button + Speed Pill',
        note: 'Scrub Fly Speed slider while airborne',
      },
      {
        action: 'Craft & Glider',
        keys: 'Craft Dock · Jump Aloft',
        note: 'Deploy ring glider in midair',
      },
    ];
  } else if (mode === 'gamepad') {
    surveyKey = toggleMode ? 'X / Square (Toggle)' : 'Hold X / Square';
    traversalRows = [
      {
        action: 'Move & Look',
        keys: 'Left Stick · Right Stick',
        note: 'Smooth analog movement and camera look',
      },
      {
        action: 'Sprint / Strider',
        keys: 'L3 Click (Toggle)',
        note: 'Auto-releases cleanly when stick returns to neutral',
      },
      {
        action: 'Jump / Coyote-Jump',
        keys: 'A / Cross',
        note: 'Tap aloft to deploy glider',
      },
      {
        action: 'Walk ↔ Fly & Altitude',
        keys: 'Y / Triangle · R2 / L2',
        note: 'Analog R2 ascend, L2 descend while flying',
      },
      {
        action: 'Craft Tiers',
        keys: 'D-Pad Left / Right',
        note: 'Switch Foot, Suit, Flycycle, and Ship',
      },
    ];
  } else {
    const isLeft = a11y.oneHandedPreset === 'left-hand';
    const isRight = a11y.oneHandedPreset === 'right-hand';
    const moveKeys = isRight ? 'I J K L / Arrows' : 'W A S D';
    const lookKeys = isLeft
      ? 'Q / E Turn · R / F Pitch'
      : isRight
        ? 'U / O Turn · H / N Pitch'
        : 'Drag Trackpad · L Lock';
    const sprintKey = isRight ? 'Right Shift' : 'Shift';
    surveyKey = isLeft ? `${holdVerb} G` : isRight ? `${holdVerb} P / Click` : `${holdVerb} Click`;

    traversalRows = [
      {
        action: 'Walk / Strafe',
        keys: moveKeys,
        note: isLeft
          ? 'Left-Hand one-handed preset active'
          : isRight
            ? 'Right-Hand one-handed preset active'
            : 'Standard movement',
      },
      {
        action: 'Look / Turn',
        keys: lookKeys,
        note:
          isLeft || isRight
            ? 'Mouse / trackpad drag still supported'
            : 'Drag-first; double-click or L to pointer-lock',
      },
      {
        action: 'Sprint / Strider',
        keys: `${holdVerb} ${sprintKey}`,
        note: toggleMode
          ? 'Toggle mode enabled in A11y Settings'
          : 'Hold to sprint (toggleable in A11y)',
      },
      {
        action: 'Jump / Coyote-Jump',
        keys: 'Space',
        note: 'Tap again in midair to deploy glider',
      },
      {
        action: 'Walk ↔ Fly',
        keys: 'Double-Tap Space · F',
        note: 'Switch smoothly between ground and flight',
      },
      {
        action: 'Auto-Walk / Cruise',
        keys: 'V',
        note: 'Press S or ↓ to brake; Shift to sprint',
      },
      {
        action: 'Craft & Glider',
        keys: '1–4 Craft · Alt+Shift+F',
        note: 'Cycle Suit/Flycycle/Ship; toggle Flight Deck',
      },
    ];
  }

  const explorationRows: ControlBindingRow[] = [
    { action: 'Survey Surface / Landmark', keys: surveyKey },
    { action: 'Photo Mode', keys: 'P' },
    { action: 'Hide HUD (Clean View)', keys: 'H' },
    { action: 'Ring Atlas & Waypoints', keys: 'J', note: 'Tab unlocks cursor cleanly' },
    { action: 'Explore Modes / Flag Hub', keys: 'Shift+F' },
    { action: 'World Lab Switcher', keys: 'Alt+Shift+W', note: 'Open Ring · Island Three · Rama' },
    {
      action: 'AI Agents & Live Presence',
      keys: 'Alt+Shift+V · Alt+Shift+P',
      note: 'Hide/Show AI · Presence',
    },
    { action: 'Accessibility Settings', keys: 'A11y Pill', note: 'Scale, contrast, motor presets' },
    { action: 'Audio Mute / HUD Peek', keys: 'Alt+Shift+D · Alt+Shift+K' },
    { action: 'Controls Quick Guide', keys: '? (Shift+/)', note: 'Esc closes' },
  ];

  return [
    { id: 'traversal', title: 'Traversal', rows: traversalRows },
    { id: 'exploration', title: 'Exploration & Tools', rows: explorationRows },
  ];
}

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore minimal document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Ignore querySelector failures.
    }
  }
  return false;
}

function hasOtherModalOpen(doc: Document | null | undefined, ownDialog: Element | null): boolean {
  if (!doc) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      for (const el of doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])')) {
        if (el !== ownDialog) return true;
      }
      return false;
    } catch {
      // Fall through to single-node checks.
    }
  }
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      const m = doc.querySelector('[aria-modal="true"]:not([hidden])');
      return m != null && m !== ownDialog;
    } catch {
      return false;
    }
  }
  return false;
}

export type ControlsGuideKeyEvent = Pick<
  KeyboardEvent,
  | 'defaultPrevented'
  | 'repeat'
  | 'isComposing'
  | 'keyCode'
  | 'altKey'
  | 'shiftKey'
  | 'ctrlKey'
  | 'metaKey'
  | 'key'
  | 'code'
  | 'target'
> & { composedPath?: () => readonly EventTarget[] };

/**
 * Returns true strictly for `?` (`Shift+/`) when not typing in an editable control,
 * not in `.aw-clean`, and not blocked by another open modal dialog.
 */
export function shouldToggleControlsGuideKey(
  e: ControlsGuideKeyEvent,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
  ownDialog: Element | null = null,
): boolean {
  if (e.defaultPrevented || e.repeat) return false;
  if (e.isComposing || e.keyCode === 229) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;
  const isQuestionMark = e.key === '?' || (e.code === 'Slash' && e.shiftKey);
  if (!isQuestionMark) return false;
  if (hasCleanModeActive(doc)) return false;
  if (hasOtherModalOpen(doc, ownDialog)) return false;

  let pathTarget: EventTarget | null | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0];
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target)) return false;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return false;
  }
  return true;
}
