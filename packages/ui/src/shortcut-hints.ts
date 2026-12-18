import { formatPhysicalKey, primeKeyboardLayoutMap } from './key-labels.ts';
import type { UiState } from './types.ts';

// First keyboard choices shared by both input presets. The options editor broadcasts
// its resolved map on hydration and every edit/reset, including explicitly empty lists.
const defaults = {
  moveForward: 'KeyW',
  moveLeft: 'KeyA',
  moveBack: 'KeyS',
  moveRight: 'KeyD',
  run: 'ShiftLeft',
  flyToggle: 'KeyF',
  survey: 'KeyE',
  speedDown: 'BracketLeft',
  speedUp: 'BracketRight',
};
type Action = keyof typeof defaults;
type Bindings = Partial<Record<Action, unknown>>;

const EDITABLE_ARIA_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);

export function isImeComposing(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

export function isTypingTarget(target: EventTarget | null): boolean {
  const t = target as HTMLElement | null;
  if (!t || typeof t !== 'object') return false;
  if (t.isContentEditable) return true;
  const tag = t.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = (t as HTMLInputElement).type;
    return type !== 'range' && type !== 'button' && type !== 'checkbox' && type !== 'radio';
  }
  try {
    if (
      typeof t.closest === 'function' &&
      t.closest('[contenteditable=""], [contenteditable="true"]') != null
    ) {
      return true;
    }
    if (typeof t.getAttribute === 'function') {
      const role = t.getAttribute('role')?.trim().toLowerCase();
      if (role && EDITABLE_ARIA_ROLES.has(role)) return true;
    }
  } catch {
    // ignore foreign/disconnected node attribute errors
  }
  return false;
}

export function mountShortcutHints(
  host: HTMLElement,
  state: UiState,
  canCycleCraft: () => boolean,
  blocked: () => boolean,
) {
  const doc = host.ownerDocument;
  const win = doc.defaultView;
  let bindings: Bindings = {};
  let strip: HTMLElement | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let observer: MutationObserver | undefined;
  let cancelLayout: (() => void) | undefined;

  function render() {
    if (!strip) return;
    const row = strip;
    row.replaceChildren();
    const label = (action: Action) => {
      const codes = bindings[action];
      if (!Array.isArray(codes)) return formatPhysicalKey(defaults[action]);
      const code = codes.find(
        (c) =>
          typeof c === 'string' &&
          /^[A-Za-z0-9]{1,32}$/.test(c) &&
          !/^(Pad|Mouse|Virtual|Wheel)/.test(c),
      );
      return code ? formatPhysicalKey(code) : '';
    };
    const hint = (action: string, ...keys: string[]) => {
      if (keys.some((k) => !k)) return;
      const item = doc.createElement('span');
      const cap = doc.createElement('kbd');
      cap.style.cssText = 'font:inherit;font-weight:650;color:var(--aw-accent)';
      cap.textContent = keys.join(' ');
      item.append(cap, ` ${action}`);
      row.append(item);
    };
    const fly = state.mode === 'fly';
    hint(
      fly ? 'Fly' : 'Walk',
      label('moveForward'),
      label('moveLeft'),
      label('moveBack'),
      label('moveRight'),
    );
    if (fly) hint('Speed', label('speedDown'), label('speedUp'));
    if (fly) hint('×10 / ÷10', formatPhysicalKey('PageUp'), formatPhysicalKey('PageDown'));
    else hint('Run', label('run'));
    hint(fly ? 'Walk' : 'Fly', label('flyToggle'));
    if (canCycleCraft()) hint('Craft', formatPhysicalKey('KeyG'));
    hint('Survey', label('survey'));
    hint('Clean view', formatPhysicalKey('KeyH'));
    if (doc.querySelector('.aw-help-trigger, .aw-cg-trigger')) hint('Help', '?');
  }

  function hide() {
    clearTimeout(timer);
    timer = undefined;
    observer?.disconnect();
    observer = undefined;
    cancelLayout?.();
    cancelLayout = undefined;
    strip?.remove();
    strip = undefined;
  }

  const unavailable = () => doc.hidden || isTypingTarget(doc.activeElement) || blocked();
  function check() {
    if ((timer !== undefined || strip) && unavailable()) hide();
  }
  function show() {
    timer = undefined;
    if (unavailable()) return hide();
    strip = doc.createElement('div');
    strip.className = 'aw-shortcut-hints';
    strip.style.cssText = `position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);
      width:max-content;max-width:calc(100% - 2em);display:flex;flex-wrap:wrap;justify-content:center;
      gap:.4em 1em;padding:.65em 1em;border:1px solid var(--aw-line);border-radius:var(--aw-radius);
      background:var(--aw-bg-strong);color:var(--aw-text);pointer-events:none;overflow-wrap:anywhere`;
    render();
    host.append(strip);
    cancelLayout = primeKeyboardLayoutMap(render);
  }

  function down(e: KeyboardEvent) {
    const alt = e.key === 'Alt' || (!e.key && (e.code === 'AltLeft' || e.code === 'AltRight'));
    if (
      !alt ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      e.getModifierState('AltGraph') ||
      isImeComposing(e) ||
      e.defaultPrevented ||
      isTypingTarget(e.target)
    ) {
      if (timer !== undefined || strip) hide();
      return;
    }
    if (e.repeat || timer !== undefined || strip || unavailable()) return;
    // Only watch while held: dialogs can open programmatically without moving focus.
    observer = new MutationObserver(check);
    observer.observe(doc, {
      subtree: true,
      childList: true,
      attributeFilter: ['open', 'hidden', 'role', 'aria-modal', 'class'],
    });
    timer = setTimeout(show, 300);
  }
  function rebind(e: Event) {
    bindings = (e as CustomEvent).detail?.bindings ?? {};
    render();
  }
  // Observe before the overlay focus boundary. Input alone owns release/relock and Tab.
  const listeners = new AbortController();
  const options = { capture: true, passive: true, signal: listeners.signal };
  win?.addEventListener('keydown', down, options);
  win?.addEventListener(
    'keyup',
    () => {
      if (timer !== undefined || strip) hide();
    },
    options,
  );
  win?.addEventListener('blur', hide, { signal: listeners.signal });
  win?.addEventListener('arcward:custom-bindings-change', rebind, options);
  doc.addEventListener('visibilitychange', hide, options);
  doc.addEventListener('compositionstart', hide, options);
  doc.addEventListener('focusin', check, options);
  return {
    render,
    hide,
    destroy() {
      listeners.abort();
      hide();
    },
  };
}
