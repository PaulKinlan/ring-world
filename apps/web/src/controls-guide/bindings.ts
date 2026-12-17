// Pure adaptive control-binding tables, A11y storage reader, and `?` (`Shift+/`) hotkey guard
// for `?flags=controls-guide`. Zero DOM construction and zero heavy package imports.
import {
  type Action,
  type BindingDeviceGroup,
  type Bindings,
  bindingDeviceGroup,
  classifyBindingDevice,
  defaultBindings,
  formatBindingCode,
  parseBindingsPayload,
} from '@arcward/input';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  localizeShortcutLabel,
} from '../keyboard-guards.ts';

import { type CommandState, conflicts, keyboardCatalog } from './catalog.ts';

export const CONTROLS_GUIDE_FLAG = 'controls-guide';
export const CONTROLS_A11Y_STORAGE_KEY = 'arcward.a11y.v1';
export const CONTROLS_A11Y_CHANGE_EVENT = 'arcward:a11y-settings-change';
export const CONTROLS_OPTIONS_STORAGE_KEY = 'arcward.options.v1';
export const CONTROLS_CUSTOM_BINDINGS_CHANGE_EVENT = 'arcward:custom-bindings-change';
/** Hard UTF-8 byte cap before `JSON.parse` when reading `arcward.a11y.v1` from storage. */
export const MAX_CONTROLS_A11Y_BYTES = 16_384;
const FORBIDDEN_OPTION_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const textEncoder = new TextEncoder();

export type ControlsInputMode = 'keyboard' | 'touch' | 'gamepad';
export type ControlsOneHandedPreset = 'standard' | 'left-hand' | 'right-hand';
export type ControlDeviceTag = 'keyboard' | 'mouse' | 'gamepad';
export type ControlsDeviceFilter = 'all' | ControlDeviceTag;

export const CONTROLS_DEVICE_FILTERS: readonly {
  readonly id: ControlsDeviceFilter;
  readonly label: string;
}[] = [
  { id: 'all', label: 'All' },
  { id: 'keyboard', label: 'Keyboard' },
  { id: 'mouse', label: 'Mouse & Trackpad' },
  { id: 'gamepad', label: 'Gamepad' },
];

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
  readonly owner: string;
  readonly action: string;
  readonly keys: string;
  readonly note?: string;
  readonly devices?: readonly ControlDeviceTag[];
}

export type ControlBindingGroupId =
  | 'movement-flight'
  | 'world-oneill'
  | 'navigation-tools'
  | 'photo-audio-ai';

export interface ControlBindingGroup {
  readonly id: ControlBindingGroupId;
  readonly title: string;
  readonly rows: readonly ControlBindingRow[];
}

export interface FilteredControlGroups {
  readonly groups: readonly ControlBindingGroup[];
  readonly matchedRows: number;
  readonly totalRows: number;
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
    if (
      raw.length > MAX_CONTROLS_A11Y_BYTES ||
      textEncoder.encode(raw).byteLength > MAX_CONTROLS_A11Y_BYTES
    ) {
      return DEFAULT_CONTROLS_A11Y;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return DEFAULT_CONTROLS_A11Y;
    }
    const r = parsed as Record<string, unknown>;
    const rawPreset = Object.hasOwn(r, 'oneHandedPreset') ? r.oneHandedPreset : undefined;
    const rawToggle = Object.hasOwn(r, 'holdToToggleInput') ? r.holdToToggleInput : undefined;
    return {
      oneHandedPreset: normalizePreset(rawPreset, DEFAULT_CONTROLS_A11Y.oneHandedPreset),
      holdToToggleInput:
        typeof rawToggle === 'boolean' ? rawToggle : DEFAULT_CONTROLS_A11Y.holdToToggleInput,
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
  const rawPreset = Object.hasOwn(r, 'oneHandedPreset') ? r.oneHandedPreset : undefined;
  const rawToggle = Object.hasOwn(r, 'holdToToggleInput') ? r.holdToToggleInput : undefined;
  const oneHandedPreset =
    rawPreset !== undefined
      ? normalizePreset(rawPreset, prev.oneHandedPreset)
      : prev.oneHandedPreset;
  const holdToToggleInput = typeof rawToggle === 'boolean' ? rawToggle : prev.holdToToggleInput;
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

/** Reads custom `arcward.options.v1` bindings safely or returns `null` when absent/invalid. */
export function readControlsCustomBindings(
  storage: Pick<Storage, 'getItem'> | null | undefined,
): Bindings | null {
  if (!storage || typeof storage.getItem !== 'function') return null;
  try {
    const raw = storage.getItem(CONTROLS_OPTIONS_STORAGE_KEY);
    if (!raw) return null;
    if (
      raw.length > MAX_CONTROLS_A11Y_BYTES ||
      textEncoder.encode(raw).byteLength > MAX_CONTROLS_A11Y_BYTES
    ) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (!Object.hasOwn(rec, 'customBindings') || FORBIDDEN_OPTION_KEYS.has('customBindings')) {
      return null;
    }
    const outcome = parseBindingsPayload(rec.customBindings, defaultBindings);
    return outcome.ok ? outcome.bindings : null;
  } catch {
    return null;
  }
}

function codesInGroup(list: readonly string[], group: BindingDeviceGroup): string[] {
  const out: string[] = [];
  for (const code of list) {
    const dev = classifyBindingDevice(code);
    if (dev !== 'unknown' && bindingDeviceGroup(dev) === group) {
      out.push(code);
    }
  }
  return out;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function customGroupDisplay(
  customBindings: Bindings | null | undefined,
  action: Action,
  group: BindingDeviceGroup,
): string | null {
  if (!customBindings) return null;
  const cur = codesInGroup(customBindings[action], group);
  const def = codesInGroup(defaultBindings[action], group);
  if (sameList(cur, def)) return null;
  return cur.length > 0 ? cur.map((c) => formatBindingCode(c)).join(' · ') : 'Unbound';
}

/** Builds live-adaptive Traversal and Exploration control rows for the active mode & A11y state. */
export function buildControlGroups(
  mode: ControlsInputMode,
  a11y: ControlsA11ySnapshot,
  customBindings: Bindings | null = null,
  state: CommandState = {},
): readonly ControlBindingGroup[] {
  const toggleMode = a11y.holdToToggleInput;
  const commands = keyboardCatalog({ ...state, bindings: customBindings, toggle: toggleMode });
  const collisions = conflicts(commands);
  const rows = (group: ControlBindingGroupId): ControlBindingRow[] =>
    commands
      .filter(
        (c) =>
          c.group === group &&
          (mode === 'keyboard' || (c.owner !== 'input' && c.owner !== 'interaction-v2')),
      )
      .map((c) => {
        const clash = collisions.find(([, a, b]) => a === c.id || b === c.id);
        if (!clash) return c;
        const other = commands.find(
          (other) => other.id === (clash[1] === c.id ? clash[2] : clash[1]),
        );
        return { ...c, note: `Conflict with ${other?.action}: ${clash[0]}. ${c.note}` };
      });
  let traversalRows: Omit<ControlBindingRow, 'owner'>[] = [];
  let surveyKey = '';

  if (mode === 'touch') {
    surveyKey = toggleMode ? 'Tap Surface (Toggle)' : 'Tap / Hold Surface';
    traversalRows = [
      {
        action: 'Walk & Auto-Sprint',
        keys: 'Left Thumb Stick',
        note: 'Push past 85% outer ring to auto-sprint',
        devices: ['mouse'],
      },
      {
        action: 'Look Around',
        keys: 'Drag Right Screen',
        note: 'Smooth direct drag look',
        devices: ['mouse'],
      },
      {
        action: 'Jump / Coyote-Jump',
        keys: 'Jump Button',
        note: 'Includes ledge coyote-time & jump buffer',
        devices: ['mouse'],
      },
      {
        action: 'Walk ↔ Fly & Speed',
        keys: 'Fly Button + Speed Pill',
        note: 'Scrub Fly Speed slider while airborne',
        devices: ['mouse'],
      },
      {
        action: "O'Neill Zero-G Axis Flight",
        keys: 'Fly Up / Down (Aloft)',
        note: 'Ascend toward 0.72 R zero-G axis (capped at 0.85 R)',
        devices: ['mouse'],
      },
      {
        action: 'Ring Glider & Craft',
        keys: 'Sprint+Jump → Jump Aloft · Craft',
        note: 'Tap Jump aloft after Sprint-Jump to deploy MV2 Ring Glider, or mount Flycycle/Ship',
        devices: ['mouse'],
      },
    ];
  } else if (mode === 'gamepad') {
    const customSurveyPad = customGroupDisplay(customBindings, 'survey', 'gamepad');
    const customRunPad = customGroupDisplay(customBindings, 'run', 'gamepad');
    const customJumpPad = customGroupDisplay(customBindings, 'jump', 'gamepad');
    const customFlyPad = customGroupDisplay(customBindings, 'flyToggle', 'gamepad');
    const surveyPadLabel = customSurveyPad ?? 'X / Square';
    surveyKey = toggleMode ? `${surveyPadLabel} (Toggle)` : `Hold ${surveyPadLabel}`;
    traversalRows = [
      {
        action: 'Move & Look',
        keys: 'Left Stick · Right Stick',
        note: 'Smooth analog movement and camera look',
        devices: ['gamepad'],
      },
      {
        action: 'Sprint / Strider',
        keys: customRunPad ?? 'L3 Click (Toggle)',
        note: 'Auto-releases cleanly when stick returns to neutral',
        devices: ['gamepad'],
      },
      {
        action: 'Jump / Coyote-Jump',
        keys: customJumpPad ?? 'A / Cross',
        note: 'Sprint-jump then tap again aloft to deploy Ring Glider',
        devices: ['gamepad'],
      },
      {
        action: 'Ring Glider (Soar)',
        keys: `${customJumpPad ?? 'A / Cross'} (Aloft) · L2 Dive`,
        note: 'Flare with Jump, dive with L2, or hold Jump at Suit apex to glide',
        devices: ['gamepad'],
      },
      {
        action: 'Walk ↔ Fly & Altitude',
        keys: `${customFlyPad ?? 'Y / Triangle'} · R2 / L2`,
        note: 'Analog R2 ascend, L2 descend while flying',
        devices: ['gamepad'],
      },
      {
        action: "O'Neill Zero-G Axis Flight",
        keys: 'Hold R2 / L2 (Aloft)',
        note: 'Climb to 0.72 R zero-G spin axis (capped at 0.85 R)',
        devices: ['gamepad'],
      },
      {
        action: 'Fly speed',
        keys: `${customGroupDisplay(customBindings, 'speedUp', 'gamepad') ?? 'D-pad ↑'} / ${customGroupDisplay(customBindings, 'speedDown', 'gamepad') ?? 'D-pad ↓'}`,
        note: 'Faster / slower. Four taps change speed tenfold.',
        devices: ['gamepad'],
      },
      {
        action: 'Craft Tiers',
        keys: 'D-Pad Left / Right',
        note: 'Switch Foot, Suit, Flycycle, and Ship',
        devices: ['gamepad'],
      },
    ];
  }
  const movement = rows('movement-flight');
  const world = rows('world-oneill');
  if (mode === 'keyboard') {
    const jump = commands.find((c) => c.id === 'jump');
    const dive = commands.find((c) => c.id === 'crouch');
    const diveKey = dive?.resolved.includes('KeyC')
      ? state.layout?.get('KeyC')?.toUpperCase() || 'C'
      : dive?.keys;
    movement.push({
      owner: 'input',
      action: 'Ring Glider (Soar)',
      keys: `${jump?.keys} (Aloft) · ${diveKey} Dive`,
      note: `Tap Jump aloft after sprint-jumping; hold Jump to flare, ${dive?.keys} to dive`,
      devices: ['keyboard', 'gamepad'],
    });
  } else {
    movement.unshift(...traversalRows.map((row) => ({ ...row, owner: 'input' })));
    world.unshift({
      owner: 'input',
      action: 'Survey Surface / Landmark',
      keys: surveyKey,
      devices: ['mouse', 'gamepad'],
    });
  }
  const navigation = rows('navigation-tools');
  navigation.push({
    owner: 'a11y-settings',
    action: 'Accessibility Settings',
    keys: 'A11y Pill',
    note: 'Scale, contrast, motor presets',
    devices: ['mouse'],
  });
  return [
    { id: 'movement-flight', title: 'Movement & Flight', rows: movement },
    { id: 'world-oneill', title: "World & O'Neill Habitats", rows: world },
    { id: 'navigation-tools', title: 'Navigation & Tools', rows: navigation },
    { id: 'photo-audio-ai', title: 'Photo, Audio & AI Agents', rows: rows('photo-audio-ai') },
  ];
}

export function filterControlGroups(
  groups: readonly ControlBindingGroup[],
  rawQuery: string,
  deviceFilter: ControlsDeviceFilter = 'all',
): FilteredControlGroups {
  let totalRows = 0;
  for (const g of groups) totalRows += g.rows.length;

  const q = rawQuery.trim().toLowerCase();
  const hasDeviceFilter = deviceFilter !== 'all';
  if (!q && !hasDeviceFilter) {
    return { groups, matchedRows: totalRows, totalRows };
  }

  const filtered: ControlBindingGroup[] = [];
  let matchedRows = 0;
  for (const group of groups) {
    const deviceRows = hasDeviceFilter
      ? group.rows.filter((row) => row.devices?.includes(deviceFilter) ?? false)
      : group.rows;
    if (deviceRows.length === 0) continue;

    const titleMatches = q.length > 0 && group.title.toLowerCase().includes(q);
    const rows =
      !q || titleMatches
        ? deviceRows
        : deviceRows.filter(
            (row) =>
              row.action.toLowerCase().includes(q) ||
              row.keys.toLowerCase().includes(q) ||
              localizeShortcutLabel(row.keys).toLowerCase().includes(q) ||
              (row.note?.toLowerCase().includes(q) ?? false),
          );
    if (rows.length > 0) {
      filtered.push({ id: group.id, title: group.title, rows });
      matchedRows += rows.length;
    }
  }
  return { groups: filtered, matchedRows, totalRows };
}

/** Exports the currently visible control groups as a clean Markdown cheat sheet. */
export function formatControlsMarkdownCheatSheet(
  groups: readonly ControlBindingGroup[],
  opts: {
    readonly mode: ControlsInputMode;
    readonly a11y: ControlsA11ySnapshot;
    readonly deviceFilter?: ControlsDeviceFilter;
    readonly query?: string;
  },
): string {
  const modeLabel =
    CONTROLS_INPUT_MODES.find((m) => m.id === opts.mode)?.label ?? 'Trackpad / Keyboard';
  const presetLabel = formatOneHandedPresetLabel(opts.a11y.oneHandedPreset);
  const holdLabel = opts.a11y.holdToToggleInput ? 'Toggle' : 'Hold';
  const filterMeta = CONTROLS_DEVICE_FILTERS.find((f) => f.id === (opts.deviceFilter ?? 'all'));
  const cleanQuery = (opts.query ?? '').trim();

  const lines: string[] = [
    '# Arcward Controls Cheat Sheet',
    '',
    `- **Mode:** ${modeLabel} · **Preset:** ${presetLabel} · **Sprint/Survey:** ${holdLabel}`,
    `- **Device Filter:** ${filterMeta?.label ?? 'All'}${cleanQuery ? ` · **Search:** "${cleanQuery}"` : ''}`,
  ];

  const escapeCell = (v: string): string => v.replace(/\|/g, '\\|');

  for (const group of groups) {
    lines.push('', `## ${group.title}`, '', '| Action | Keys | Notes |', '| --- | --- | --- |');
    for (const row of group.rows) {
      lines.push(
        `| ${escapeCell(row.action)} | \`${escapeCell(row.keys)}\` | ${escapeCell(row.note ?? '')} |`,
      );
    }
  }
  return lines.join('\n');
}

/** Returns true when any `<dialog open>` or visible `[aria-modal="true"]` other than `ownDialog` is open. */
export function hasOtherModalOpen(
  doc: Document | null | undefined,
  ownDialog: Element | null,
): boolean {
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
  if (typeof doc.querySelector === 'function') {
    try {
      const dlg = doc.querySelector('dialog[open]');
      if (dlg != null && dlg !== ownDialog) return true;
      const modal = doc.querySelector('[aria-modal="true"]:not([hidden])');
      return modal != null && modal !== ownDialog;
    } catch {
      return false;
    }
  }
  return hasOpenModalDialog(doc);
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
  if (isCleanViewActive(doc)) return false;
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
