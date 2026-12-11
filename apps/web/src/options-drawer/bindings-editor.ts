// Options dialog custom Keyboard, Mouse & Gamepad Rebinding Editor (#4857).
// Observes `dialog.aw-opt-dialog` (both `@arcward/ui` Options `.aw-opt-grid` and
// `#aw-options-drawer-dialog`), persists `customBindings` cleanly inside `arcward.options.v1`,
// and applies changes live via `createBindingsController` + `InputHandle.setBindings()`.
import {
  ACTION_BINDING_META,
  type Action,
  type ActionBindingMeta,
  type BindingDeviceGroup,
  type Bindings,
  bindingDeviceGroup,
  classifyBindingDevice,
  cloneBindings,
  createBindingsController,
  defaultBindings,
  formatBindingCode,
  isValidAction,
  type LiveInputTarget,
  mouseCode,
  padCode,
  parseBindingsPayload,
  type RebindOutcome,
  type SwappedBindingChange,
  serializeBindingsPayload,
} from '@arcward/input';

export const OPTIONS_STORAGE_KEY = 'arcward.options.v1';
export const CUSTOM_BINDINGS_OPTION_KEY = 'customBindings';
export const CUSTOM_BINDINGS_CHANGE_EVENT = 'arcward:custom-bindings-change';
export const OPTIONS_DIALOG_SELECTOR = 'dialog.aw-opt-dialog';
export const BINDINGS_EDITOR_SECTION_ATTR = 'data-opt-section';
export const BINDINGS_EDITOR_SECTION_VALUE = 'key-bindings';
export const BINDINGS_EDITOR_STYLE_ID = 'aw-bindings-editor-style';
export const MAX_SHARED_OPTIONS_BYTES = 16 * 1024;

const MAX_GAMEPAD_BUTTONS = 32;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const UTF8_ENCODER = typeof TextEncoder === 'function' ? new TextEncoder() : null;

const CATEGORY_TITLES: Readonly<Record<ActionBindingMeta['category'], string>> = {
  movement: 'Movement',
  actions: 'Actions',
  flight: 'Flight',
  camera: 'Camera & Cursor',
  look: 'Keyboard Look',
};

const CATEGORY_ORDER: readonly ActionBindingMeta['category'][] = [
  'movement',
  'actions',
  'flight',
  'camera',
  'look',
];

const ACTION_LABEL_BY_ID = new Map<Action, string>(
  ACTION_BINDING_META.map((meta) => [meta.action, meta.label]),
);

export const BINDINGS_EDITOR_CSS = `
section[data-opt-section="key-bindings"] .aw-kb-intro {
  margin: 0 0 8px;
  font-size: 12px;
  line-height: 1.4;
  color: #cbd5e1;
}
section[data-opt-section="key-bindings"] .aw-kb-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
section[data-opt-section="key-bindings"] .aw-kb-status {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: #e2e8f0;
  flex: 1 1 220px;
}
section[data-opt-section="key-bindings"] .aw-kb-status[data-tone="swap"] {
  color: #fde68a;
}
section[data-opt-section="key-bindings"] .aw-kb-status[data-tone="listening"] {
  color: #7dd3fc;
}
section[data-opt-section="key-bindings"] .aw-kb-status[data-tone="warn"] {
  color: #fca5a5;
}
section[data-opt-section="key-bindings"] .aw-kb-capture-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  margin-bottom: 10px;
  border-radius: 8px;
  border: 1px solid #38bdf8;
  background: rgba(14, 116, 144, 0.2);
}
section[data-opt-section="key-bindings"] .aw-kb-capture-bar[hidden] {
  display: none;
}
section[data-opt-section="key-bindings"] .aw-kb-capture-text {
  margin: 0;
  font-size: 12px;
  color: #e0f2fe;
  flex: 1 1 200px;
}
section[data-opt-section="key-bindings"] .aw-kb-groups {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
section[data-opt-section="key-bindings"] .aw-kb-group-title {
  margin: 0 0 6px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #94a3b8;
}
section[data-opt-section="key-bindings"] .aw-kb-rows {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(290px, 1fr));
  gap: 6px;
}
section[data-opt-section="key-bindings"] .aw-kb-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.25);
  background: rgba(15, 23, 42, 0.55);
  max-width: 100%;
  box-sizing: border-box;
}
section[data-opt-section="key-bindings"] .aw-kb-label {
  font-size: 12px;
  font-weight: 600;
  color: #f8fafc;
  min-width: 112px;
  flex: 1 1 112px;
}
section[data-opt-section="key-bindings"] .aw-kb-btns {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  max-width: 100%;
}
section[data-opt-section="key-bindings"] .aw-kb-bind-btn,
section[data-opt-section="key-bindings"] .aw-kb-reset-btn {
  min-height: 36px;
  padding: 4px 8px;
  font-size: 11px;
  line-height: 1.25;
  max-width: 100%;
  white-space: normal;
  word-break: break-word;
}
section[data-opt-section="key-bindings"] .aw-kb-bind-btn[data-listening="true"] {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.45);
  color: #f0f9ff;
}
section[data-opt-section="key-bindings"] .aw-kb-bind-btn[data-unbound="true"] {
  color: #94a3b8;
}
@media (max-width: 520px) {
  section[data-opt-section="key-bindings"] .aw-kb-rows {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (forced-colors: active) {
  section[data-opt-section="key-bindings"] .aw-kb-intro,
  section[data-opt-section="key-bindings"] .aw-kb-status,
  section[data-opt-section="key-bindings"] .aw-kb-group-title,
  section[data-opt-section="key-bindings"] .aw-kb-label,
  section[data-opt-section="key-bindings"] .aw-kb-capture-text {
    color: CanvasText;
  }
  section[data-opt-section="key-bindings"] .aw-kb-row,
  section[data-opt-section="key-bindings"] .aw-kb-capture-bar {
    border: 1px solid CanvasText;
    background: Canvas;
  }
  section[data-opt-section="key-bindings"] .aw-kb-bind-btn[data-unbound="true"],
  section[data-opt-section="key-bindings"] .aw-kb-bind-btn[data-listening="true"] {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  section[data-opt-section="key-bindings"] .aw-kb-bind-btn[data-listening="true"] {
    outline: 2px solid Highlight;
    outline-offset: 1px;
  }
  section[data-opt-section="key-bindings"] .aw-opt-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

export type OptionsStorage = Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'setItem'>>;

const STYLE_REFS = new WeakMap<Document, { style: HTMLStyleElement; refs: number }>();

function utf8ByteLength(text: string): number {
  return UTF8_ENCODER ? UTF8_ENCODER.encode(text).byteLength : text.length * 3;
}

function acquireBindingsStyle(doc: Document): () => void {
  const existingEntry = STYLE_REFS.get(doc);
  if (existingEntry) {
    existingEntry.refs += 1;
    return () => releaseBindingsStyle(doc);
  }
  const existing = doc.getElementById?.(BINDINGS_EDITOR_STYLE_ID) as HTMLStyleElement | null;
  const style = existing ?? doc.createElement('style');
  if (!existing) {
    style.id = BINDINGS_EDITOR_STYLE_ID;
    style.textContent = BINDINGS_EDITOR_CSS;
    doc.head?.appendChild(style);
  }
  STYLE_REFS.set(doc, { style, refs: 1 });
  return () => releaseBindingsStyle(doc);
}

function releaseBindingsStyle(doc: Document): void {
  const entry = STYLE_REFS.get(doc);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs <= 0) {
    STYLE_REFS.delete(doc);
    entry.style.remove?.();
  }
}

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === 'object' && !Array.isArray(raw);
}

function readOptionsRecord(
  storage: Partial<Pick<Storage, 'getItem'>> | null | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!storage || typeof storage.getItem !== 'function') return out;
  let raw: string | null = null;
  try {
    raw = storage.getItem(OPTIONS_STORAGE_KEY);
  } catch {
    return out;
  }
  if (!raw || raw.length > MAX_SHARED_OPTIONS_BYTES) return out;
  if (utf8ByteLength(raw) > MAX_SHARED_OPTIONS_BYTES) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!isPlainRecord(parsed)) return out;
  for (const key of Object.keys(parsed)) {
    if (FORBIDDEN_KEYS.has(key)) continue;
    out[key] = Object.hasOwn(parsed, key) ? parsed[key] : undefined;
  }
  return out;
}

/** True when `a` and `b` match across every action in order. */
export function areBindingsEqual(a: Bindings, b: Bindings): boolean {
  for (const meta of ACTION_BINDING_META) {
    const listA = a[meta.action];
    const listB = b[meta.action];
    if (listA.length !== listB.length) return false;
    for (let i = 0; i < listA.length; i++) {
      if (listA[i] !== listB[i]) return false;
    }
  }
  return true;
}

/** Reads persisted custom bindings cleanly from `arcward.options.v1` or returns `null`. */
export function readStoredCustomBindings(
  storage: Partial<Pick<Storage, 'getItem'>> | null | undefined,
  base: Bindings = defaultBindings,
): Bindings | null {
  const record = readOptionsRecord(storage);
  if (!Object.hasOwn(record, CUSTOM_BINDINGS_OPTION_KEY)) return null;
  const parsed = parseBindingsPayload(record[CUSTOM_BINDINGS_OPTION_KEY], base);
  return parsed.ok ? parsed.bindings : null;
}

/**
 * Writes `customBindings` into `arcward.options.v1` while preserving every key owned by sibling
 * options writers (`fovDeg`, `quality`, `uiScale`, `flagOverrides`, etc.), or deletes
 * `customBindings` when `bindings` equals `base`.
 */
export function saveStoredCustomBindings(
  bindings: Bindings,
  storage?: OptionsStorage | null,
  base: Bindings = defaultBindings,
): boolean {
  let target = storage;
  if (target === undefined) {
    try {
      target = typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
      target = null;
    }
  }
  if (!target || typeof target.setItem !== 'function') return false;

  const existing = readOptionsRecord(target);
  if (areBindingsEqual(bindings, base)) {
    delete existing[CUSTOM_BINDINGS_OPTION_KEY];
  } else {
    existing[CUSTOM_BINDINGS_OPTION_KEY] = serializeBindingsPayload(bindings);
  }

  let serialized: string;
  try {
    serialized = JSON.stringify(existing);
  } catch {
    return false;
  }
  if (
    serialized.length > MAX_SHARED_OPTIONS_BYTES ||
    utf8ByteLength(serialized) > MAX_SHARED_OPTIONS_BYTES
  ) {
    return false;
  }
  try {
    target.setItem(OPTIONS_STORAGE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

/** Removes any stored `customBindings` field from `arcward.options.v1`. */
export function clearStoredCustomBindings(storage?: OptionsStorage | null): boolean {
  return saveStoredCustomBindings(defaultBindings, storage, defaultBindings);
}

/** Returns codes bound to `action` matching the given device group (`pointer-key` or `gamepad`). */
export function getActionGroupCodes(
  bindings: Bindings,
  action: Action,
  group: BindingDeviceGroup,
): string[] {
  if (!isValidAction(action)) return [];
  const out: string[] = [];
  for (const code of bindings[action]) {
    const dev = classifyBindingDevice(code);
    if (dev !== 'unknown' && bindingDeviceGroup(dev) === group) {
      out.push(code);
    }
  }
  return out;
}

/** Formats human-readable binding labels for an action's device group (`Unbound` if empty). */
export function formatActionBindingSummary(
  bindings: Bindings,
  action: Action,
  group: BindingDeviceGroup,
): string {
  const codes = getActionGroupCodes(bindings, action, group);
  if (codes.length === 0) return 'Unbound';
  return codes.map((c) => formatBindingCode(c)).join(' · ');
}

/** Builds an accessible status message after a rebind (noting any swapped conflict). */
export function describeRebindOutcome(
  action: Action,
  code: string,
  outcome: RebindOutcome,
): { text: string; tone: 'plain' | 'swap' | 'warn' } {
  const label = ACTION_LABEL_BY_ID.get(action) ?? action;
  const codeLabel = formatBindingCode(code);
  if (!outcome.ok) {
    return {
      text: `Could not bind ${label} to ${codeLabel} (${outcome.reason}).`,
      tone: 'warn',
    };
  }
  const swapped: readonly SwappedBindingChange[] = outcome.swapped;
  const first = swapped[0];
  if (first) {
    const targetLabel = ACTION_LABEL_BY_ID.get(first.action) ?? first.action;
    if (first.addedCode) {
      return {
        text: `${label} set to ${codeLabel} (swapped ${formatBindingCode(first.addedCode)} to ${targetLabel}).`,
        tone: 'swap',
      };
    }
    return {
      text: `${label} set to ${codeLabel} (moved from ${targetLabel}).`,
      tone: 'swap',
    };
  }
  return {
    text: `${label} set to ${codeLabel}.`,
    tone: 'plain',
  };
}

export interface BindingsEditorSectionOptions {
  readonly doc?: Document;
  readonly win?: Window | EventTarget | null;
  readonly host: HTMLElement;
  readonly insertBefore?: Node | null;
  readonly baseBindings?: Bindings;
  readonly controller: ReturnType<typeof createBindingsController>;
}

export interface BindingsEditorSectionHandle {
  readonly section: HTMLElement;
  sync(): void;
  cancelCapture(): void;
  stop(): void;
}

interface CaptureState {
  readonly action: Action;
  readonly group: BindingDeviceGroup;
  readonly baselinePressed: Set<number>;
}

/**
 * Mounts the Key & Gamepad Rebinding Editor inside an Options dialog (`dialog.aw-opt-dialog`).
 */
export function mountBindingsEditorSection(
  opts: BindingsEditorSectionOptions,
): BindingsEditorSectionHandle {
  const doc = opts.doc ?? opts.host.ownerDocument;
  const win = opts.win === undefined ? (doc.defaultView ?? globalThis.window ?? null) : opts.win;
  const base = cloneBindings(opts.baseBindings ?? defaultBindings);
  const controller = opts.controller;
  const releaseStyle = doc ? acquireBindingsStyle(doc) : () => {};

  const section = doc.createElement('section');
  section.className = 'aw-opt-section aw-opt-section-wide';
  section.setAttribute(BINDINGS_EDITOR_SECTION_ATTR, BINDINGS_EDITOR_SECTION_VALUE);

  const title = doc.createElement('h3');
  title.className = 'aw-opt-section-title';
  title.textContent = 'Controls & Key Bindings';

  const intro = doc.createElement('p');
  intro.className = 'aw-opt-hint aw-kb-intro';
  intro.textContent =
    'Click a Keyboard/Mouse or Gamepad binding to rebind it cleanly. Conflicting keys swap automatically.';

  const toolbar = doc.createElement('div');
  toolbar.className = 'aw-kb-toolbar';

  const statusEl = doc.createElement('p');
  statusEl.className = 'aw-kb-status';
  statusEl.setAttribute('data-rebind-status', '');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  const resetAllBtn = doc.createElement('button');
  resetAllBtn.type = 'button';
  resetAllBtn.className = 'aw-opt-btn';
  resetAllBtn.setAttribute('data-rebind-reset-all', '');
  resetAllBtn.textContent = 'Reset All Bindings';

  toolbar.append(statusEl, resetAllBtn);

  const captureBar = doc.createElement('div');
  captureBar.className = 'aw-kb-capture-bar';
  captureBar.setAttribute('data-rebind-capture-bar', '');
  captureBar.hidden = true;

  const captureText = doc.createElement('p');
  captureText.className = 'aw-kb-capture-text';

  const mousePadBtn = doc.createElement('button');
  mousePadBtn.type = 'button';
  mousePadBtn.className = 'aw-opt-btn';
  mousePadBtn.setAttribute('data-rebind-mouse-pad', '');
  mousePadBtn.textContent = 'Bind Mouse Click (Left/Mid/Right)';

  const cancelBtn = doc.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'aw-opt-btn';
  cancelBtn.setAttribute('data-rebind-cancel', '');
  cancelBtn.textContent = 'Cancel';

  captureBar.append(captureText, mousePadBtn, cancelBtn);

  const groupsWrap = doc.createElement('div');
  groupsWrap.className = 'aw-kb-groups';

  const keyBtns = new Map<Action, HTMLButtonElement>();
  const padBtns = new Map<Action, HTMLButtonElement>();
  const resetBtns = new Map<Action, HTMLButtonElement>();

  for (const category of CATEGORY_ORDER) {
    const items = ACTION_BINDING_META.filter((m) => m.category === category);
    if (items.length === 0) continue;

    const groupEl = doc.createElement('div');
    const heading = doc.createElement('h4');
    heading.className = 'aw-kb-group-title';
    heading.textContent = CATEGORY_TITLES[category];
    const rowsEl = doc.createElement('div');
    rowsEl.className = 'aw-kb-rows';

    for (const meta of items) {
      const row = doc.createElement('div');
      row.className = 'aw-kb-row';
      row.setAttribute('data-rebind-row', meta.action);

      const label = doc.createElement('span');
      label.className = 'aw-kb-label';
      label.textContent = meta.label;

      const btns = doc.createElement('div');
      btns.className = 'aw-kb-btns';

      const keyBtn = doc.createElement('button');
      keyBtn.type = 'button';
      keyBtn.className = 'aw-opt-btn aw-kb-bind-btn';
      keyBtn.setAttribute('data-rebind-action', meta.action);
      keyBtn.setAttribute('data-rebind-device', 'pointer-key');

      const padBtn = doc.createElement('button');
      padBtn.type = 'button';
      padBtn.className = 'aw-opt-btn aw-kb-bind-btn';
      padBtn.setAttribute('data-rebind-action', meta.action);
      padBtn.setAttribute('data-rebind-device', 'gamepad');

      const resetBtn = doc.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'aw-opt-btn aw-kb-reset-btn';
      resetBtn.setAttribute('data-rebind-reset', meta.action);
      resetBtn.textContent = 'Reset';
      resetBtn.setAttribute('aria-label', `Reset ${meta.label} to default`);

      keyBtns.set(meta.action, keyBtn);
      padBtns.set(meta.action, padBtn);
      resetBtns.set(meta.action, resetBtn);

      btns.append(keyBtn, padBtn, resetBtn);
      row.append(label, btns);
      rowsEl.appendChild(row);
    }

    groupEl.append(heading, rowsEl);
    groupsWrap.appendChild(groupEl);
  }

  section.append(title, intro, toolbar, captureBar, groupsWrap);

  if (opts.insertBefore && opts.insertBefore.parentNode === opts.host) {
    opts.host.insertBefore(section, opts.insertBefore);
  } else {
    opts.host.appendChild(section);
  }

  let activeCapture: CaptureState | null = null;
  let padRafId: number | null = null;
  let stopped = false;
  let lastStatusText = '';
  let lastStatusTone: 'plain' | 'swap' | 'listening' | 'warn' = 'plain';

  const setStatus = (
    text: string,
    tone: 'plain' | 'swap' | 'listening' | 'warn' = 'plain',
  ): void => {
    lastStatusText = text;
    lastStatusTone = tone;
    statusEl.textContent = text;
    statusEl.dataset.tone = tone;
  };

  const stopGamepadPoll = (): void => {
    if (padRafId !== null) {
      const cancelRaf = (win as { cancelAnimationFrame?: (id: number) => void } | null)
        ?.cancelAnimationFrame;
      try {
        cancelRaf?.(padRafId);
      } catch {
        // Ignore stub RAF cancel errors.
      }
      padRafId = null;
    }
  };

  const snapshotPressedGamepadButtons = (): Set<number> => {
    const pressed = new Set<number>();
    const nav = (win as { navigator?: { getGamepads?: () => ArrayLike<Gamepad | null> } } | null)
      ?.navigator;
    if (!nav || typeof nav.getGamepads !== 'function') return pressed;
    let pads: ArrayLike<Gamepad | null>;
    try {
      pads = nav.getGamepads();
    } catch {
      return pressed;
    }
    if (!pads) return pressed;
    for (let p = 0; p < pads.length; p++) {
      const pad = pads[p];
      if (!pad?.connected || !pad.buttons) continue;
      const limit = Math.min(MAX_GAMEPAD_BUTTONS, pad.buttons.length);
      for (let i = 0; i < limit; i++) {
        const btn = pad.buttons[i];
        if (btn && (btn.pressed || btn.value > 0.5)) pressed.add(i);
      }
    }
    return pressed;
  };

  const sync = (): void => {
    if (stopped) return;
    const bindings = controller.getBindings();
    const isAllDefault = areBindingsEqual(bindings, base);
    resetAllBtn.disabled = isAllDefault;

    for (const meta of ACTION_BINDING_META) {
      const kbSummary = formatActionBindingSummary(bindings, meta.action, 'pointer-key');
      const padSummary = formatActionBindingSummary(bindings, meta.action, 'gamepad');
      const keyBtn = keyBtns.get(meta.action);
      const padBtn = padBtns.get(meta.action);
      const resetBtn = resetBtns.get(meta.action);

      const kbListening =
        activeCapture?.action === meta.action && activeCapture.group === 'pointer-key';
      const padListening =
        activeCapture?.action === meta.action && activeCapture.group === 'gamepad';

      if (keyBtn) {
        keyBtn.textContent = kbListening ? 'Listening…' : kbSummary;
        keyBtn.dataset.listening = kbListening ? 'true' : 'false';
        keyBtn.dataset.unbound = kbSummary === 'Unbound' && !kbListening ? 'true' : 'false';
        keyBtn.setAttribute(
          'aria-label',
          `Rebind Keyboard or Mouse for ${meta.label}, currently ${kbSummary}`,
        );
      }
      if (padBtn) {
        padBtn.textContent = padListening ? 'Listening…' : `Pad: ${padSummary}`;
        padBtn.dataset.listening = padListening ? 'true' : 'false';
        padBtn.dataset.unbound = padSummary === 'Unbound' && !padListening ? 'true' : 'false';
        padBtn.setAttribute(
          'aria-label',
          `Rebind Gamepad for ${meta.label}, currently ${padSummary}`,
        );
      }
      if (resetBtn) {
        const curList = bindings[meta.action];
        const baseList = base[meta.action];
        const sameAction =
          curList.length === baseList.length && curList.every((c, idx) => c === baseList[idx]);
        resetBtn.disabled = sameAction;
      }
    }

    if (activeCapture) {
      const label = ACTION_LABEL_BY_ID.get(activeCapture.action) ?? activeCapture.action;
      captureBar.hidden = false;
      const isGamepad = activeCapture.group === 'gamepad';
      mousePadBtn.hidden = isGamepad;
      captureText.textContent = isGamepad
        ? `Press a gamepad button for "${label}" (Esc to cancel)`
        : `Press a key or click the mouse box for "${label}" (Esc to cancel)`;
    } else {
      captureBar.hidden = true;
      mousePadBtn.hidden = true;
      captureText.textContent = '';
    }

    if (!lastStatusText) {
      setStatus(isAllDefault ? 'Using default controls.' : 'Custom controls active.', 'plain');
    }
  };

  const cancelCapture = (announce = true): void => {
    const wasActive = activeCapture !== null;
    activeCapture = null;
    stopGamepadPoll();
    if (wasActive && announce) {
      setStatus('Rebind canceled.', 'plain');
    }
    sync();
  };

  const applyCapturedCode = (action: Action, code: string): void => {
    activeCapture = null;
    stopGamepadPoll();
    const outcome = controller.rebind(action, code, {
      mode: 'replace-device',
      conflictPolicy: 'swap',
    });
    const feedback = describeRebindOutcome(action, code, outcome);
    setStatus(feedback.text, feedback.tone);
    sync();
  };

  const pollGamepad = (): void => {
    if (stopped || !activeCapture || activeCapture.group !== 'gamepad') {
      padRafId = null;
      return;
    }
    const nav = (win as { navigator?: { getGamepads?: () => ArrayLike<Gamepad | null> } } | null)
      ?.navigator;
    if (nav && typeof nav.getGamepads === 'function') {
      let pads: ArrayLike<Gamepad | null> = [];
      try {
        pads = nav.getGamepads();
      } catch {
        pads = [];
      }
      const nextPressed = new Set<number>();
      let matchedButton: number | null = null;
      for (let p = 0; p < (pads?.length ?? 0); p++) {
        const pad = pads[p];
        if (!pad?.connected || !pad.buttons) continue;
        const limit = Math.min(MAX_GAMEPAD_BUTTONS, pad.buttons.length);
        for (let i = 0; i < limit; i++) {
          const btn = pad.buttons[i];
          if (btn && (btn.pressed || btn.value > 0.5)) {
            nextPressed.add(i);
            if (matchedButton === null && !activeCapture.baselinePressed.has(i)) {
              matchedButton = i;
            }
          }
        }
      }
      // Clear buttons from baseline once released so they can be re-pressed cleanly.
      for (const prevBtn of [...activeCapture.baselinePressed]) {
        if (!nextPressed.has(prevBtn)) activeCapture.baselinePressed.delete(prevBtn);
      }
      if (matchedButton !== null) {
        applyCapturedCode(activeCapture.action, padCode(matchedButton));
        return;
      }
    }
    const raf = (win as { requestAnimationFrame?: (cb: () => void) => number } | null)
      ?.requestAnimationFrame;
    if (typeof raf === 'function') {
      padRafId = raf(pollGamepad);
    }
  };

  const startCapture = (action: Action, group: BindingDeviceGroup): void => {
    if (stopped) return;
    stopGamepadPoll();
    const baselinePressed =
      group === 'gamepad' ? snapshotPressedGamepadButtons() : new Set<number>();
    activeCapture = { action, group, baselinePressed };
    const label = ACTION_LABEL_BY_ID.get(action) ?? action;
    setStatus(
      group === 'gamepad'
        ? `Listening for ${label} gamepad button (Esc to cancel)…`
        : `Listening for ${label} key or mouse button (Esc to cancel)…`,
      'listening',
    );
    sync();
    if (group === 'gamepad') {
      const raf = (win as { requestAnimationFrame?: (cb: () => void) => number } | null)
        ?.requestAnimationFrame;
      if (typeof raf === 'function') {
        padRafId = raf(pollGamepad);
      }
    }
  };

  const onSectionClick = (ev: Event): void => {
    if (stopped) return;
    const target = ev.target as Element | null;
    if (!target) return;

    if (target.closest?.('[data-rebind-cancel]')) {
      cancelCapture(true);
      return;
    }
    if (target.closest?.('[data-rebind-reset-all]')) {
      activeCapture = null;
      stopGamepadPoll();
      controller.resetAll();
      setStatus('All controls reset to default bindings.', 'plain');
      sync();
      return;
    }
    const resetEl = target.closest?.('[data-rebind-reset]');
    if (resetEl) {
      const actionAttr = resetEl.getAttribute('data-rebind-reset');
      if (actionAttr && isValidAction(actionAttr)) {
        activeCapture = null;
        stopGamepadPoll();
        controller.resetAction(actionAttr);
        const label = ACTION_LABEL_BY_ID.get(actionAttr) ?? actionAttr;
        setStatus(`Reset ${label} to defaults.`, 'plain');
        sync();
      }
      return;
    }
    const bindEl = target.closest?.('[data-rebind-action]');
    if (bindEl) {
      const actionAttr = bindEl.getAttribute('data-rebind-action');
      const deviceAttr = bindEl.getAttribute('data-rebind-device');
      if (
        actionAttr &&
        isValidAction(actionAttr) &&
        (deviceAttr === 'pointer-key' || deviceAttr === 'gamepad')
      ) {
        if (activeCapture?.action === actionAttr && activeCapture.group === deviceAttr) {
          cancelCapture(true);
        } else {
          startCapture(actionAttr, deviceAttr);
        }
      }
    }
  };

  const onMousePadPointerDown = (ev: Event): void => {
    if (stopped || !activeCapture || activeCapture.group !== 'pointer-key') return;
    const pe = ev as PointerEvent;
    const button = typeof pe.button === 'number' ? pe.button : 0;
    const code = mouseCode(button);
    if (!code) return;
    pe.preventDefault?.();
    pe.stopPropagation?.();
    applyCapturedCode(activeCapture.action, code);
  };

  const onMousePadContextMenu = (ev: Event): void => {
    if (stopped || !activeCapture || activeCapture.group !== 'pointer-key') return;
    ev.preventDefault?.();
  };

  const onCaptureKeyDown = (ev: Event): void => {
    if (stopped || !activeCapture) return;
    const ke = ev as KeyboardEvent;
    if (ke.code === 'Escape' || ke.key === 'Escape') {
      ke.preventDefault?.();
      ke.stopImmediatePropagation?.();
      ke.stopPropagation?.();
      cancelCapture(true);
      return;
    }
    if (activeCapture.group !== 'pointer-key') return;
    if (!ke.code) return;
    ke.preventDefault?.();
    ke.stopImmediatePropagation?.();
    ke.stopPropagation?.();
    applyCapturedCode(activeCapture.action, ke.code);
  };

  const ownerDialog = section.closest?.('dialog') ?? null;
  const onDialogCancel = (ev: Event): void => {
    if (stopped || !activeCapture) return;
    ev.preventDefault?.();
    ev.stopImmediatePropagation?.();
    ev.stopPropagation?.();
    cancelCapture(true);
  };

  section.addEventListener('click', onSectionClick);
  mousePadBtn.addEventListener('pointerdown', onMousePadPointerDown);
  mousePadBtn.addEventListener('contextmenu', onMousePadContextMenu);
  win?.addEventListener('keydown', onCaptureKeyDown, true);
  ownerDialog?.addEventListener('cancel', onDialogCancel, true);

  const unsubscribe = controller.subscribe(() => {
    if (stopped) return;
    if (lastStatusTone !== 'listening' && lastStatusText === '') {
      setStatus(
        areBindingsEqual(controller.getBindings(), base)
          ? 'Using default controls.'
          : 'Custom controls active.',
        'plain',
      );
    }
    sync();
  });

  sync();

  return {
    section,
    sync,
    cancelCapture: () => cancelCapture(false),
    stop() {
      if (stopped) return;
      stopped = true;
      activeCapture = null;
      stopGamepadPoll();
      section.removeEventListener('click', onSectionClick);
      mousePadBtn.removeEventListener('pointerdown', onMousePadPointerDown);
      mousePadBtn.removeEventListener('contextmenu', onMousePadContextMenu);
      win?.removeEventListener('keydown', onCaptureKeyDown, true);
      ownerDialog?.removeEventListener('cancel', onDialogCancel, true);
      unsubscribe();
      section.remove?.();
      releaseStyle();
    },
  };
}

export interface BindingsEditorOptionsBootOptions {
  readonly doc?: Document;
  readonly win?: Window | EventTarget | null;
  readonly storage?: OptionsStorage | null;
  readonly input?: LiveInputTarget | null;
  readonly baseBindings?: Bindings;
}

/**
 * Hydrates saved custom bindings onto `input` (`InputHandle.setBindings`), persists updates cleanly
 * inside `arcward.options.v1`, broadcasts `arcward:custom-bindings-change` for Controls Guide sync,
 * and mounts the interactive rebinding section inside any `dialog.aw-opt-dialog`.
 */
export function attachBindingsEditorOptions(
  opts: BindingsEditorOptionsBootOptions = {},
): () => void {
  const doc = opts.doc ?? (typeof document === 'undefined' ? null : document);
  const win = opts.win === undefined ? (typeof window === 'undefined' ? null : window) : opts.win;
  let storage: OptionsStorage | null | undefined = opts.storage;
  if (storage === undefined) {
    try {
      storage = (win as Window | null)?.localStorage ?? globalThis.localStorage ?? null;
    } catch {
      storage = null;
    }
  }

  const base = cloneBindings(opts.baseBindings ?? defaultBindings);
  const initialStored = readStoredCustomBindings(storage, base);
  let targetInput: LiveInputTarget | null = opts.input ?? null;
  let attached = initialStored !== null && targetInput !== null;
  let syncingFromStorage = false;

  const dispatchBindingsChange = (bindings: Bindings): void => {
    const CustomEv =
      (win as { CustomEvent?: typeof CustomEvent } | null)?.CustomEvent ??
      (typeof CustomEvent === 'function' ? CustomEvent : null);
    if (!CustomEv) return;
    const payload = { detail: { bindings: cloneBindings(bindings, base) } };
    try {
      win?.dispatchEvent?.(new CustomEv(CUSTOM_BINDINGS_CHANGE_EVENT, payload));
    } catch {
      // Ignore partial window stubs.
    }
    try {
      doc?.dispatchEvent?.(new CustomEv(CUSTOM_BINDINGS_CHANGE_EVENT, payload));
    } catch {
      // Ignore partial document stubs.
    }
  };

  const controller = createBindingsController({
    initialBindings: initialStored ?? base,
    baseBindings: base,
    target: attached ? targetInput : null,
    onChange(next) {
      if (!attached && targetInput) {
        attached = true;
        controller.attach(targetInput);
      }
      if (!syncingFromStorage) {
        saveStoredCustomBindings(next, storage, base);
      }
      dispatchBindingsChange(next);
    },
  });

  if (attached) {
    dispatchBindingsChange(controller.getBindings());
  }

  const mounted = new WeakMap<Element, BindingsEditorSectionHandle>();
  const handles = new Set<BindingsEditorSectionHandle>();
  const dialogObservers = new Set<MutationObserver>();
  let bodyObserver: MutationObserver | undefined;
  let stopped = false;

  const tryMountDialog = (dialog: Element): void => {
    if (stopped || mounted.has(dialog)) return;
    const existing = dialog.querySelector?.(
      `[${BINDINGS_EDITOR_SECTION_ATTR}="${BINDINGS_EDITOR_SECTION_VALUE}"]`,
    );
    if (existing) return;
    const grid = dialog.querySelector?.('.aw-opt-grid') as HTMLElement | null;
    const statusFooter = dialog.querySelector?.(':scope > .aw-opt-status') ?? null;
    const host = grid ?? (dialog as HTMLElement);
    const handle = mountBindingsEditorSection({
      doc: doc ?? undefined,
      win,
      host,
      insertBefore: grid ? null : statusFooter,
      baseBindings: base,
      controller,
    });
    mounted.set(dialog, handle);
    handles.add(handle);

    if (typeof MutationObserver === 'function') {
      const openObs = new MutationObserver(() => {
        if (!stopped && !(dialog as HTMLDialogElement).open) {
          handle.cancelCapture();
        }
      });
      openObs.observe(dialog, { attributes: true, attributeFilter: ['open'] });
      dialogObservers.add(openObs);
    }
  };

  const scanDialogs = (): void => {
    if (!doc || typeof doc.querySelectorAll !== 'function') return;
    const dialogs = doc.querySelectorAll(OPTIONS_DIALOG_SELECTOR);
    for (const d of dialogs) {
      tryMountDialog(d);
    }
  };

  scanDialogs();

  if (doc?.body && typeof MutationObserver === 'function') {
    bodyObserver = new MutationObserver(() => {
      scanDialogs();
    });
    bodyObserver.observe(doc.body, { childList: true, subtree: true });
  }

  const onStorage = (ev: Event): void => {
    if (stopped) return;
    const se = ev as Partial<StorageEvent>;
    if (se.key !== null && se.key !== undefined && se.key !== OPTIONS_STORAGE_KEY) return;
    const next = readStoredCustomBindings(storage, base) ?? base;
    if (areBindingsEqual(next, controller.getBindings())) return;
    syncingFromStorage = true;
    try {
      controller.applyPreset(next);
    } finally {
      syncingFromStorage = false;
    }
  };

  try {
    win?.addEventListener?.('storage', onStorage);
  } catch {
    // Isolate partial window stubs.
  }

  return () => {
    if (stopped) return;
    stopped = true;
    targetInput = null;
    bodyObserver?.disconnect();
    bodyObserver = undefined;
    for (const obs of dialogObservers) {
      obs.disconnect();
    }
    dialogObservers.clear();
    try {
      win?.removeEventListener?.('storage', onStorage);
    } catch {
      // Ignore partial window teardown errors.
    }
    for (const h of handles) {
      h.stop();
    }
    handles.clear();
  };
}
