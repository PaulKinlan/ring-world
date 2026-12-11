// Custom keyboard, mouse, and gamepad binding engine & live controller (design 30, Refs #4857).
// Pure TypeScript with zero allocations in hot paths; pairs with InputHandle.setBindings().
import { ACTIONS, type Action, type Bindings, defaultBindings, VIRTUAL_CODES } from './bindings.ts';

export const BINDINGS_SNAPSHOT_VERSION = 1;
export const MAX_CODES_PER_ACTION = 8;
export const MAX_BINDINGS_JSON_BYTES = 32_768;

export type BindingDevice = 'keyboard' | 'mouse' | 'gamepad';
export type BindingDeviceGroup = 'pointer-key' | 'gamepad';
export type RebindMode = 'replace-device' | 'replace-all' | 'add';
export type RebindConflictPolicy = 'swap' | 'steal' | 'allow' | 'reject';

export interface ActionBindingMeta {
  readonly action: Action;
  readonly label: string;
  readonly category: 'movement' | 'actions' | 'look' | 'camera' | 'flight';
  readonly supportsToggle: boolean;
}

/** Human-readable action catalog ordered for accessibility settings & Controls Guide (#4857). */
export const ACTION_BINDING_META: readonly ActionBindingMeta[] = [
  { action: 'moveForward', label: 'Move Forward', category: 'movement', supportsToggle: false },
  { action: 'moveBack', label: 'Move Back', category: 'movement', supportsToggle: false },
  { action: 'moveLeft', label: 'Strafe Left', category: 'movement', supportsToggle: false },
  { action: 'moveRight', label: 'Strafe Right', category: 'movement', supportsToggle: false },
  { action: 'run', label: 'Run / Sprint', category: 'movement', supportsToggle: true },
  { action: 'jump', label: 'Jump / Climb', category: 'actions', supportsToggle: false },
  { action: 'flyToggle', label: 'Toggle Walk / Fly', category: 'flight', supportsToggle: false },
  { action: 'survey', label: 'Survey', category: 'actions', supportsToggle: true },
  { action: 'crouch', label: 'Crouch', category: 'actions', supportsToggle: true },
  { action: 'releasePointer', label: 'Release Cursor', category: 'camera', supportsToggle: false },
  { action: 'speedUp', label: 'Fly Faster', category: 'flight', supportsToggle: false },
  { action: 'speedDown', label: 'Fly Slower', category: 'flight', supportsToggle: false },
  { action: 'lookUp', label: 'Look Up', category: 'look', supportsToggle: false },
  { action: 'lookDown', label: 'Look Down', category: 'look', supportsToggle: false },
  { action: 'lookLeft', label: 'Look Left', category: 'look', supportsToggle: false },
  { action: 'lookRight', label: 'Look Right', category: 'look', supportsToggle: false },
  {
    action: 'togglePointerLock',
    label: 'Toggle Mouse Lock',
    category: 'camera',
    supportsToggle: false,
  },
  {
    action: 'holdReleasePointer',
    label: 'Hold to Free Cursor',
    category: 'camera',
    supportsToggle: false,
  },
];

const ACTION_SET: ReadonlySet<string> = new Set<string>(ACTIONS);
const VIRTUAL_SET: ReadonlySet<string> = new Set<string>(Object.values(VIRTUAL_CODES));
const KEY_CODE_RE = /^[A-Z][A-Za-z0-9]{0,31}$/;
const MOUSE_CODE_RE = /^Mouse(?:[0-9]|1[0-5])$/;
const PAD_CODE_RE = /^Pad(?:[0-9]|[12][0-9]|3[01])$/;
const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'constructor', 'prototype']);

const SPECIAL_KEY_LABELS: Readonly<Record<string, string>> = {
  Space: 'Space',
  Escape: 'Esc',
  Tab: 'Tab',
  Enter: 'Enter',
  NumpadEnter: 'Num Enter',
  Backspace: 'Backspace',
  Delete: 'Del',
  Insert: 'Ins',
  Home: 'Home',
  End: 'End',
  PageUp: 'PgUp',
  PageDown: 'PgDn',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  ShiftLeft: 'Left Shift',
  ShiftRight: 'Right Shift',
  ControlLeft: 'Left Ctrl',
  ControlRight: 'Right Ctrl',
  AltLeft: 'Left Alt',
  AltRight: 'Right Alt',
  MetaLeft: 'Left Super',
  MetaRight: 'Right Super',
  CapsLock: 'Caps Lock',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Minus: '-',
  Equal: '=',
  Backquote: '`',
};

const PAD_LABELS: readonly string[] = [
  'A / Cross',
  'B / Circle',
  'X / Square',
  'Y / Triangle',
  'LB / L1',
  'RB / R1',
  'LT / L2',
  'RT / R2',
  'View / Back',
  'Menu / Start',
  'L3',
  'R3',
  'D-Pad Up',
  'D-Pad Down',
  'D-Pad Left',
  'D-Pad Right',
  'Guide',
];

export function isValidAction(raw: unknown): raw is Action {
  return typeof raw === 'string' && ACTION_SET.has(raw);
}

/** Validates physical `KeyboardEvent.code`, `'Mouse0'..'Mouse15'`, and `'Pad0'..'Pad31'`. */
export function isValidBindingCode(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 32) return false;
  if (FORBIDDEN_KEYS.has(raw) || VIRTUAL_SET.has(raw)) return false;
  if (MOUSE_CODE_RE.test(raw) || PAD_CODE_RE.test(raw)) return true;
  if (raw.startsWith('Mouse') || raw.startsWith('Pad') || raw.startsWith('Virtual')) return false;
  return KEY_CODE_RE.test(raw);
}

export function classifyBindingDevice(code: string): BindingDevice | 'unknown' {
  if (!isValidBindingCode(code)) return 'unknown';
  if (MOUSE_CODE_RE.test(code)) return 'mouse';
  if (PAD_CODE_RE.test(code)) return 'gamepad';
  return 'keyboard';
}

export function bindingDeviceGroup(device: BindingDevice): BindingDeviceGroup {
  return device === 'gamepad' ? 'gamepad' : 'pointer-key';
}

export function formatBindingCode(code: string): string {
  if (!isValidBindingCode(code)) return '';
  if (MOUSE_CODE_RE.test(code)) {
    const idx = Number.parseInt(code.slice(5), 10);
    if (idx === 0) return 'Left Click';
    if (idx === 1) return 'Middle Click';
    if (idx === 2) return 'Right Click';
    return `Mouse ${idx + 1}`;
  }
  if (PAD_CODE_RE.test(code)) {
    const idx = Number.parseInt(code.slice(3), 10);
    return PAD_LABELS[idx] ?? `Pad ${idx}`;
  }
  if (Object.hasOwn(SPECIAL_KEY_LABELS, code)) {
    return SPECIAL_KEY_LABELS[code] as string;
  }
  if (code.startsWith('Key') && code.length === 4) return code.slice(3);
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad') && code.length > 6) return `Num ${code.slice(6)}`;
  return code;
}

export function sanitizeBindingCodes(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (!isValidBindingCode(item)) continue;
    if (out.includes(item)) continue;
    out.push(item);
    if (out.length >= MAX_CODES_PER_ACTION) break;
  }
  return out;
}

/** Clones and validates a complete `Bindings` table, falling back per missing action to `base`. */
export function cloneBindings(src: Bindings, base: Bindings = defaultBindings): Bindings {
  const safeSrc =
    src && typeof src === 'object' && !Array.isArray(src)
      ? (src as unknown as Record<string, unknown>)
      : {};
  const safeBase =
    base && typeof base === 'object' && !Array.isArray(base)
      ? (base as unknown as Record<string, unknown>)
      : (defaultBindings as unknown as Record<string, unknown>);
  const out = {} as Record<Action, readonly string[]>;
  for (const action of ACTIONS) {
    const raw = Object.hasOwn(safeSrc, action) ? safeSrc[action] : undefined;
    if (Array.isArray(raw)) {
      out[action] = sanitizeBindingCodes(raw);
    } else {
      const baseRaw = Object.hasOwn(safeBase, action) ? safeBase[action] : undefined;
      out[action] = sanitizeBindingCodes(baseRaw);
    }
  }
  return out as Bindings;
}

function toMutableBindings(src: Bindings): Record<Action, string[]> {
  const cloned = cloneBindings(src);
  const out = {} as Record<Action, string[]>;
  for (const action of ACTIONS) {
    out[action] = [...cloned[action]];
  }
  return out;
}

/** Lists every other action currently bound to `code`. */
export function findBindingConflicts(
  bindings: Bindings,
  targetAction: Action,
  code: string,
): readonly Action[] {
  if (!isValidAction(targetAction) || !isValidBindingCode(code)) return [];
  const normalized = cloneBindings(bindings);
  const conflicts: Action[] = [];
  for (const action of ACTIONS) {
    if (action === targetAction) continue;
    if (normalized[action].includes(code)) conflicts.push(action);
  }
  return conflicts;
}

export interface RebindOptions {
  readonly mode?: RebindMode;
  readonly conflictPolicy?: RebindConflictPolicy;
  readonly slotIndex?: number;
}

export interface SwappedBindingChange {
  readonly action: Action;
  readonly removedCode: string;
  readonly addedCode: string | null;
}

export type RebindOutcome =
  | {
      readonly ok: true;
      readonly bindings: Bindings;
      readonly swapped: readonly SwappedBindingChange[];
      readonly conflicts: readonly Action[];
    }
  | {
      readonly ok: false;
      readonly reason: 'invalid-action' | 'invalid-code' | 'conflict';
      readonly conflicts?: readonly Action[];
    };

function pickDisplacedCode(
  prevList: readonly string[],
  group: BindingDeviceGroup,
  mode: RebindMode,
  slotIndex: number | undefined,
): string | null {
  if (mode === 'add') return null;
  if (mode === 'replace-all') return prevList[0] ?? null;
  const matching = prevList.filter((c) => {
    const dev = classifyBindingDevice(c);
    return dev !== 'unknown' && bindingDeviceGroup(dev) === group;
  });
  if (matching.length === 0) return null;
  if (
    slotIndex !== undefined &&
    Number.isSafeInteger(slotIndex) &&
    slotIndex >= 0 &&
    slotIndex < matching.length
  ) {
    return matching[slotIndex] as string;
  }
  return matching[0] as string;
}

/**
 * Updates one binding on `action` with configurable device preservation and conflict handling.
 * Never mutates the input `bindings` object.
 */
export function rebindAction(
  bindings: Bindings,
  action: Action,
  code: string,
  opts: RebindOptions = {},
): RebindOutcome {
  if (!isValidAction(action)) return { ok: false, reason: 'invalid-action' };
  const device = classifyBindingDevice(code);
  if (device === 'unknown') return { ok: false, reason: 'invalid-code' };

  const mode: RebindMode = opts.mode ?? 'replace-device';
  const conflictPolicy: RebindConflictPolicy = opts.conflictPolicy ?? 'swap';
  const group = bindingDeviceGroup(device);
  const next = toMutableBindings(bindings);
  const conflicts = findBindingConflicts(next as Bindings, action, code);

  if (conflicts.length > 0 && conflictPolicy === 'reject') {
    return { ok: false, reason: 'conflict', conflicts };
  }

  const prevList = next[action];
  const displaced = pickDisplacedCode(prevList, group, mode, opts.slotIndex);

  if (mode === 'replace-all') {
    next[action] = [code];
  } else if (mode === 'add') {
    if (!prevList.includes(code) && prevList.length < MAX_CODES_PER_ACTION) {
      next[action] = [...prevList, code];
    }
  } else {
    // 'replace-device': preserve bindings from the other device group (e.g. gamepad vs keys).
    const otherGroupCodes: string[] = [];
    const sameGroupCodes: string[] = [];
    for (const c of prevList) {
      const cDev = classifyBindingDevice(c);
      if (cDev !== 'unknown' && bindingDeviceGroup(cDev) !== group) {
        otherGroupCodes.push(c);
      } else if (cDev !== 'unknown') {
        sameGroupCodes.push(c);
      }
    }
    let updatedSame: string[];
    if (
      opts.slotIndex !== undefined &&
      Number.isSafeInteger(opts.slotIndex) &&
      opts.slotIndex >= 0 &&
      opts.slotIndex < sameGroupCodes.length
    ) {
      updatedSame = sameGroupCodes.map((c, idx) => (idx === opts.slotIndex ? code : c));
      updatedSame = [...new Set(updatedSame)];
    } else {
      updatedSame = [code];
    }
    const merged =
      group === 'gamepad'
        ? [...otherGroupCodes, ...updatedSame]
        : [...updatedSame, ...otherGroupCodes];
    next[action] = merged.slice(0, MAX_CODES_PER_ACTION);
  }

  const swapped: SwappedBindingChange[] = [];
  if (conflicts.length > 0 && conflictPolicy !== 'allow') {
    let giveBack = conflictPolicy === 'swap' ? displaced : null;
    for (const other of conflicts) {
      const filtered = next[other].filter((c) => c !== code);
      let addedCode: string | null = null;
      if (
        giveBack !== null &&
        giveBack !== code &&
        !filtered.includes(giveBack) &&
        filtered.length < MAX_CODES_PER_ACTION
      ) {
        filtered.push(giveBack);
        addedCode = giveBack;
        giveBack = null; // Give displaced code to at most one conflicting action.
      }
      next[other] = filtered;
      swapped.push({ action: other, removedCode: code, addedCode });
    }
  }

  return {
    ok: true,
    bindings: next as Bindings,
    swapped,
    conflicts,
  };
}

export function unbindActionCode(bindings: Bindings, action: Action, code: string): Bindings {
  const next = toMutableBindings(bindings);
  if (!isValidAction(action)) return next as Bindings;
  next[action] = next[action].filter((c) => c !== code);
  return next as Bindings;
}

export function clearActionBindings(
  bindings: Bindings,
  action: Action,
  group?: BindingDeviceGroup,
): Bindings {
  const next = toMutableBindings(bindings);
  if (!isValidAction(action)) return next as Bindings;
  if (!group) {
    next[action] = [];
  } else {
    next[action] = next[action].filter((c) => {
      const dev = classifyBindingDevice(c);
      return dev !== 'unknown' && bindingDeviceGroup(dev) !== group;
    });
  }
  return next as Bindings;
}

export function resetActionBindings(
  bindings: Bindings,
  action: Action,
  base: Bindings = defaultBindings,
): Bindings {
  const next = toMutableBindings(bindings);
  if (!isValidAction(action)) return next as Bindings;
  const safeBase = cloneBindings(base);
  next[action] = [...safeBase[action]];
  return next as Bindings;
}

export function resetAllBindings(base: Bindings = defaultBindings): Bindings {
  return cloneBindings(base);
}

export interface SerializedBindingsPayload {
  readonly version: typeof BINDINGS_SNAPSHOT_VERSION;
  readonly bindings: Bindings;
}

export type ParseBindingsOutcome =
  | { readonly ok: true; readonly bindings: Bindings }
  | {
      readonly ok: false;
      readonly reason: 'too-large' | 'invalid-json' | 'invalid-version' | 'invalid-bindings';
    };

export function serializeBindingsPayload(
  bindings: Bindings,
  base: Bindings = defaultBindings,
): SerializedBindingsPayload {
  return {
    version: BINDINGS_SNAPSHOT_VERSION,
    bindings: cloneBindings(bindings, base),
  };
}

export function exportBindingsJson(bindings: Bindings, base: Bindings = defaultBindings): string {
  return JSON.stringify(serializeBindingsPayload(bindings, base));
}

export function parseBindingsPayload(
  raw: unknown,
  base: Bindings = defaultBindings,
): ParseBindingsOutcome {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, reason: 'invalid-bindings' };
  }
  const envelope = raw as Record<string, unknown>;
  if (!Object.hasOwn(envelope, 'version') || envelope.version !== BINDINGS_SNAPSHOT_VERSION) {
    return { ok: false, reason: 'invalid-version' };
  }
  if (!Object.hasOwn(envelope, 'bindings')) {
    return { ok: false, reason: 'invalid-bindings' };
  }
  const rawMap = envelope.bindings;
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
    return { ok: false, reason: 'invalid-bindings' };
  }
  const mapRecord = rawMap as Record<string, unknown>;
  for (const key of Object.keys(mapRecord)) {
    if (FORBIDDEN_KEYS.has(key) || !isValidAction(key)) {
      return { ok: false, reason: 'invalid-bindings' };
    }
    const list = mapRecord[key];
    if (!Array.isArray(list) || list.length > MAX_CODES_PER_ACTION) {
      return { ok: false, reason: 'invalid-bindings' };
    }
    for (const item of list) {
      if (!isValidBindingCode(item)) {
        return { ok: false, reason: 'invalid-bindings' };
      }
    }
  }
  return {
    ok: true,
    bindings: cloneBindings(rawMap as Bindings, base),
  };
}

export function importBindingsJson(
  text: unknown,
  base: Bindings = defaultBindings,
): ParseBindingsOutcome {
  if (typeof text !== 'string' || text.length === 0) {
    return { ok: false, reason: 'invalid-json' };
  }
  if (text.length > MAX_BINDINGS_JSON_BYTES) {
    return { ok: false, reason: 'too-large' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'invalid-json' };
  }
  return parseBindingsPayload(parsed, base);
}

export interface LiveInputTarget {
  setBindings(b: Bindings): void;
}

export interface BindingsControllerOptions {
  readonly initialBindings?: Bindings;
  readonly baseBindings?: Bindings;
  readonly target?: LiveInputTarget | null;
  readonly onChange?: (bindings: Bindings) => void;
}

export interface BindingsController {
  getBindings(): Bindings;
  attach(target: LiveInputTarget | null): void;
  rebind(action: Action, code: string, opts?: RebindOptions): RebindOutcome;
  unbind(action: Action, code: string): Bindings;
  clearAction(action: Action, group?: BindingDeviceGroup): Bindings;
  resetAction(action: Action): Bindings;
  resetAll(): Bindings;
  applyPreset(preset: Bindings): Bindings;
  exportJson(): string;
  importJson(text: unknown): ParseBindingsOutcome;
  subscribe(listener: (bindings: Bindings) => void): () => void;
}

/**
 * Stateful rebinding manager that validates, resolves conflicts, exports JSON, and
 * pushes updates live into an attached `InputHandle` via `setBindings()`.
 */
export function createBindingsController(opts: BindingsControllerOptions = {}): BindingsController {
  const safeOpts: BindingsControllerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const base = cloneBindings(safeOpts.baseBindings ?? defaultBindings);
  let current = cloneBindings(safeOpts.initialBindings ?? base, base);
  let target: LiveInputTarget | null = safeOpts.target ?? null;
  const listeners = new Set<(bindings: Bindings) => void>();

  const pushToTarget = (bindings: Bindings): void => {
    try {
      target?.setBindings(bindings);
    } catch {
      // Isolate consumer/stopped handle failures from controller state.
    }
  };

  const commit = (next: Bindings): Bindings => {
    current = cloneBindings(next, base);
    pushToTarget(current);
    try {
      safeOpts.onChange?.(current);
    } catch {
      // Isolate observer failures.
    }
    for (const listener of [...listeners]) {
      try {
        listener(current);
      } catch {
        // Isolate subscriber failures.
      }
    }
    return cloneBindings(current, base);
  };

  if (target) pushToTarget(current);

  return {
    getBindings: () => cloneBindings(current, base),
    attach(nextTarget) {
      target = nextTarget ?? null;
      if (target) pushToTarget(current);
    },
    rebind(action, code, rebindOpts) {
      const res = rebindAction(current, action, code, rebindOpts);
      if (!res.ok) return res;
      const saved = commit(res.bindings);
      return {
        ok: true,
        bindings: saved,
        swapped: res.swapped,
        conflicts: res.conflicts,
      };
    },
    unbind(action, code) {
      return commit(unbindActionCode(current, action, code));
    },
    clearAction(action, group) {
      return commit(clearActionBindings(current, action, group));
    },
    resetAction(action) {
      return commit(resetActionBindings(current, action, base));
    },
    resetAll() {
      return commit(resetAllBindings(base));
    },
    applyPreset(preset) {
      return commit(cloneBindings(preset, base));
    },
    exportJson() {
      return exportBindingsJson(current, base);
    },
    importJson(text) {
      const parsed = importBindingsJson(text, base);
      if (!parsed.ok) return parsed;
      return { ok: true, bindings: commit(parsed.bindings) };
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
