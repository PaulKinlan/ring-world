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

function customMovementDisplay(customBindings: Bindings | null | undefined): string | null {
  if (!customBindings) return null;
  const dirs: readonly Action[] = ['moveForward', 'moveLeft', 'moveBack', 'moveRight'];
  let changed = false;
  const labels: string[] = [];
  for (const action of dirs) {
    const cur = codesInGroup(customBindings[action], 'pointer-key');
    const def = codesInGroup(defaultBindings[action], 'pointer-key');
    if (!sameList(cur, def)) changed = true;
    labels.push(cur[0] ? formatBindingCode(cur[0]) : '—');
  }
  return changed ? labels.join(' ') : null;
}

/** Builds live-adaptive Traversal and Exploration control rows for the active mode & A11y state. */
export function buildControlGroups(
  mode: ControlsInputMode,
  a11y: ControlsA11ySnapshot,
  customBindings?: Bindings | null,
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
        action: 'Fly speed',
        keys: `${customGroupDisplay(customBindings, 'speedUp', 'gamepad') ?? 'D-pad ↑'} / ${customGroupDisplay(customBindings, 'speedDown', 'gamepad') ?? 'D-pad ↓'}`,
        note: 'Faster / slower. Four taps change speed tenfold.',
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
        action: 'Craft Tiers',
        keys: 'D-Pad Left / Right',
        note: 'Switch Foot, Suit, Flycycle, and Ship',
        devices: ['gamepad'],
      },
    ];
  } else {
    const isLeft = a11y.oneHandedPreset === 'left-hand';
    const isRight = a11y.oneHandedPreset === 'right-hand';
    const customMove = customMovementDisplay(customBindings);
    const customRun = customGroupDisplay(customBindings, 'run', 'pointer-key');
    const customJump = customGroupDisplay(customBindings, 'jump', 'pointer-key');
    const customFly = customGroupDisplay(customBindings, 'flyToggle', 'pointer-key');
    const customSurvey = customGroupDisplay(customBindings, 'survey', 'pointer-key');

    const moveKeys = customMove ?? (isRight ? 'I J K L / Arrows' : 'W A S D');
    const lookKeys = isLeft
      ? 'Q / E Turn · R / F Pitch'
      : isRight
        ? 'U / O Turn · H / N Pitch'
        : 'Drag Trackpad · L Lock';
    const sprintKey = customRun ?? (isRight ? 'Right Shift' : 'Shift');
    surveyKey = customSurvey
      ? `${holdVerb} ${customSurvey}`
      : isLeft
        ? `${holdVerb} G`
        : isRight
          ? `${holdVerb} P / Click`
          : `${holdVerb} Click`;

    traversalRows = [
      {
        action: 'Walk / Strafe',
        keys: moveKeys,
        note: customMove
          ? 'Custom movement bindings active'
          : isLeft
            ? 'Left-Hand one-handed preset active'
            : isRight
              ? 'Right-Hand one-handed preset active'
              : 'Standard movement',
        devices: ['keyboard', 'gamepad'],
      },
      {
        action: 'Look / Turn',
        keys: lookKeys,
        note:
          isLeft || isRight
            ? 'Mouse / trackpad drag still supported'
            : 'Drag-first; double-click or L to pointer-lock',
        devices: ['keyboard', 'mouse', 'gamepad'],
      },
      {
        action: 'Sprint / Strider',
        keys: `${holdVerb} ${sprintKey}`,
        note: toggleMode
          ? 'Toggle mode enabled in A11y Settings'
          : 'Hold to sprint (toggleable in A11y)',
        devices: ['keyboard', 'gamepad'],
      },
      {
        action: 'Jump / Coyote-Jump',
        keys: customJump ?? 'Space',
        note: 'Sprint-jump (Shift+Space) then tap Space aloft for Ring Glider',
        devices: ['keyboard', 'gamepad'],
      },
      {
        action: 'Ring Glider (Soar)',
        keys: `${customJump ?? 'Space'} (Aloft) · C Dive`,
        note: 'Tap Jump aloft (or hold Space at Suit apex) to open Glider; hold Jump to flare, C to dive',
        devices: ['keyboard', 'gamepad'],
      },
      {
        action: 'Walk ↔ Fly',
        keys: customFly ?? 'Double-Tap Space · F',
        note: 'Switch smoothly between ground and flight',
        devices: ['keyboard', 'gamepad'],
      },
      {
        action: "O'Neill Zero-G Axis Flight",
        keys: 'Space / Ctrl (Aloft)',
        note: 'Ascend toward 0.72 R zero-G axis (capped at 0.85 R)',
        devices: ['keyboard', 'gamepad'],
      },
      {
        action: 'Fly speed',
        keys: `${customGroupDisplay(customBindings, 'speedUp', 'pointer-key') ?? '] or ='} / ${customGroupDisplay(customBindings, 'speedDown', 'pointer-key') ?? '[ or -'} · Wheel`,
        note: `Hold for faster / slower. Four taps change speed tenfold. ${sprintKey} boosts 10× while held.`,
        devices: ['keyboard', 'mouse'],
      },
      {
        action: 'Long-distance flight',
        keys: 'Page Up / Page Down · Home',
        note: 'Fly 10× faster or slower. Home sets 10 m/s. On Mac use Fn with ↑, ↓ or ←.',
        devices: ['keyboard'],
      },
      {
        action: 'Auto-Walk / Cruise',
        keys: 'V',
        note: 'Press S or ↓ to brake; Shift to sprint',
        devices: ['keyboard'],
      },
      {
        action: 'Flight Autopilot & Heading',
        keys: 'Alt+Shift+=',
        note: 'Altitude presets, cardinal snaps & Option B strip cruise',
        devices: ['keyboard', 'mouse'],
      },
      {
        action: 'Craft Tiers',
        keys: 'G · Alt+Shift+F',
        note: 'Cycle Foot, Suit, Flycycle and Ship when available. Alt+Shift+F opens Flight Deck.',
        devices: ['keyboard', 'gamepad'],
      },
      {
        action: 'Soaring Flight HUD',
        keys: 'Alt+Shift+6',
        note: 'Total-energy variometer, thermal centering & L/D',
        devices: ['keyboard'],
      },
    ];
  }

  if (mode === 'touch' || mode === 'gamepad') {
    traversalRows.push(
      {
        action: 'Flight Autopilot & Heading',
        keys: 'Alt+Shift+=',
        note: 'Altitude presets, cardinal snaps & Option B strip cruise',
        devices: ['keyboard', 'mouse', 'gamepad'],
      },
      {
        action: 'Soaring Flight HUD',
        keys: 'Alt+Shift+6',
        note: 'Total-energy variometer, thermal centering & O’Neill L/D',
        devices: ['keyboard', 'gamepad'],
      },
    );
  }

  const worldOneillRows: ControlBindingRow[] = [
    {
      action: 'Survey Surface / Landmark',
      keys: surveyKey,
      devices: ['keyboard', 'mouse', 'gamepad'],
    },
    {
      action: 'World Lab Switcher',
      keys: 'Alt+Shift+0',
      note: 'Open Ring · O’Neill 3+3 Banded · Deep Cylinder · 13+ Generators',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'Ring & O’Neill Mini-Map',
      keys: 'Alt+Shift+5',
      note: 'Orbital terminator & radial 3+3 cylinder cross-section',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'Naturalist Field Guide',
      keys: 'Alt+Shift+3',
      note: 'Biome, atmosphere, Coriolis & O’Neill g(h) field cards',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'Explore Modes & Flag Hub',
      keys: 'Alt+Shift+L · Shift+F',
      note: 'Curated Experience Bundles, 30 spectacles & live flag search',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'Shared World Edits',
      keys: 'Alt+Shift+X',
      note: 'Place pins/cairns, AI-agent filter & Option B window guard',
      devices: ['keyboard', 'mouse'],
    },
  ];

  const navigationToolsRows: ControlBindingRow[] = [
    {
      action: 'Fast Travel Waypoint Warp',
      keys: 'Alt+Shift+2',
      note: 'Arrival altitudes, Land Strip 1–3 shortcuts & warp history',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'Expedition Journal',
      keys: 'Alt+Shift+1',
      note: 'Habitat stamps, pin/filter bar & Markdown travelogue',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'Ring Atlas & Waypoints',
      keys: 'J',
      note: 'Tab shows the cursor without leaving the game',
      devices: ['keyboard', 'mouse'],
    },
    { action: 'Hide HUD (Clean View)', keys: 'H', devices: ['keyboard'] },
    {
      action: 'Audio Mute / HUD Peek',
      keys: 'Alt+Shift+D · Alt+Shift+K',
      devices: ['keyboard'],
    },
    {
      action: 'Accessibility Settings',
      keys: 'A11y Pill',
      note: 'Scale, contrast, motor presets',
      devices: ['mouse'],
    },
    {
      action: 'Controls Quick Guide',
      keys: '? (Shift+/)',
      note: 'Esc clears filter, then closes',
      devices: ['keyboard', 'mouse'],
    },
  ];

  const photoAudioAiRows: ControlBindingRow[] = [
    {
      action: 'Photo Studio & Postcard',
      keys: 'Alt+Shift+9',
      note: 'Composition guides, Option B stamp & PNG export',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'Photo Mode',
      keys: 'P',
      note: 'Free camera & time-of-day scrub',
      devices: ['keyboard', 'mouse', 'gamepad'],
    },
    {
      action: 'Soundscape Mixer',
      keys: 'Alt+Shift+4',
      note: 'Per-channel audio faders, 5 acoustic presets & mono',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: '3D Audio Compass',
      keys: 'Alt+Shift+8',
      note: 'Cardinal ear-cons, landmark ping & glide variometer',
      devices: ['keyboard'],
    },
    {
      action: 'Invite AI Agent (MCP Connect)',
      keys: 'Alt+Shift+N',
      note: 'Remote MCP v5 (15 tools), WebMCP v4 (13 tools) & Client JSON',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'Shared Worlds Directory',
      keys: 'Alt+Shift+7',
      note: 'Filter Open Rings / O’Neill / Activity & Copy MCP Join CLI',
      devices: ['keyboard', 'mouse'],
    },
    {
      action: 'AI Companions & Live Presence',
      keys: 'Alt+Shift+G · Alt+Shift+V · Alt+Shift+P',
      note: 'Agent Explorer personas · Toggle avatars · Live presence',
      devices: ['keyboard', 'mouse'],
    },
  ];

  return [
    { id: 'movement-flight', title: 'Movement & Flight', rows: traversalRows },
    { id: 'world-oneill', title: "World & O'Neill Habitats", rows: worldOneillRows },
    { id: 'navigation-tools', title: 'Navigation & Tools', rows: navigationToolsRows },
    { id: 'photo-audio-ai', title: 'Photo, Audio & AI Agents', rows: photoAudioAiRows },
  ];
}

/** Filters categorized control groups by input-device tag and case-insensitive search substring. */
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
