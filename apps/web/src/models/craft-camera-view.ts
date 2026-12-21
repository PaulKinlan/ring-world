// Shared mounted craft camera view mode (`chase` <-> `first-person`) and capture-phase `V`
// hotkey toggle (#6897). Lives inside `apps/web/src/models/` (`world-features` chunk) so
// `chase-driver.ts`, `craft-models.ts`, and `world-screens/cockpit/controller.ts` stay in
// lockstep with zero duplicate toggles and zero `lazy-shared` coupling.
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  type KeyboardEventLike,
  type KeyboardGuardDocumentLike,
} from '../keyboard-guards.ts';

export type CraftCameraViewMode = 'chase' | 'first-person';

type ViewModeListener = (mode: CraftCameraViewMode) => void;

interface ViewModeStore {
  mode: CraftCameraViewMode;
  readonly listeners: Set<ViewModeListener>;
}

const storesByDoc = new WeakMap<Document, ViewModeStore>();
const fallbackStore: ViewModeStore = { mode: 'chase', listeners: new Set() };

function resolveDoc(doc?: Document | null): Document | null {
  if (doc !== undefined) return doc;
  return typeof document !== 'undefined' ? document : null;
}

function getStore(doc?: Document | null): ViewModeStore {
  const target = resolveDoc(doc);
  if (!target) return fallbackStore;
  let store = storesByDoc.get(target);
  if (!store) {
    store = { mode: 'chase', listeners: new Set() };
    storesByDoc.set(target, store);
  }
  return store;
}

export function getCraftCameraViewMode(doc?: Document | null): CraftCameraViewMode {
  return getStore(doc).mode;
}

export function setCraftCameraViewMode(
  mode: CraftCameraViewMode,
  doc?: Document | null,
): CraftCameraViewMode {
  const next: CraftCameraViewMode = mode === 'first-person' ? 'first-person' : 'chase';
  const store = getStore(doc);
  if (store.mode === next) return next;
  store.mode = next;
  for (const fn of [...store.listeners]) {
    try {
      fn(next);
    } catch {
      // Isolate throwing view-mode subscribers.
    }
  }
  return next;
}

function toggleCraftCameraViewMode(doc?: Document | null): CraftCameraViewMode {
  const cur = getCraftCameraViewMode(doc);
  return setCraftCameraViewMode(cur === 'chase' ? 'first-person' : 'chase', doc);
}

export function resetCraftCameraViewMode(doc?: Document | null): void {
  setCraftCameraViewMode('chase', doc);
}

export function subscribeCraftCameraViewMode(
  listener: ViewModeListener,
  doc?: Document | null,
): () => void {
  const store = getStore(doc);
  store.listeners.add(listener);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    store.listeners.delete(listener);
  };
}

/**
 * Pure keyboard guard for the mounted craft `V` view toggle: returns `true` only for unmodified,
 * non-repeat, non-composing, non-defaultPrevented `KeyV` / `v` / `V` outside editable controls,
 * modal dialogs, and Clean View.
 */
export function shouldToggleCraftCameraView(
  ev: KeyboardEventLike | null | undefined,
  doc?: KeyboardGuardDocumentLike | null,
): boolean {
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return false;
  try {
    if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
    const isV = ev.code === 'KeyV' || ev.key === 'v' || ev.key === 'V';
    if (!isV) return false;
  } catch {
    return false;
  }
  if (isEditableKeyTarget(ev, doc)) return false;
  if (hasOpenModalDialog(doc)) return false;
  if (isCleanViewActive(doc)) return false;
  return true;
}

interface TargetBinding {
  readonly checks: Set<() => boolean>;
  readonly onKeyDown: (ev: Event) => void;
}

const bindingsByTarget = new WeakMap<EventTarget, TargetBinding>();

/**
 * Registers a mounted-craft predicate on a ref-counted capture-phase `keydown` listener so
 * pressing `V` while riding a Flycycle or Personal Ship toggles `chase` <-> `first-person`
 * exactly once (preventing downstream foot-mode `V` hotkeys while mounted, and leaving `V`
 * untouched when on foot or in suit).
 */
export function attachCraftCameraViewToggle(
  isMounted: () => boolean,
  opts: {
    readonly doc?: Document | null;
    readonly target?: EventTarget | null;
  } = {},
): () => void {
  const doc = resolveDoc(opts.doc);
  const target: EventTarget | null =
    opts.target !== undefined
      ? opts.target
      : (doc?.defaultView ?? (typeof window !== 'undefined' ? window : null));
  if (!target || typeof target.addEventListener !== 'function') {
    return () => {};
  }

  let binding = bindingsByTarget.get(target);
  if (!binding) {
    const checks = new Set<() => boolean>();
    const onKeyDown = (raw: Event): void => {
      const ev = raw as KeyboardEvent;
      let anyMounted = false;
      for (const check of checks) {
        try {
          if (check()) {
            anyMounted = true;
            break;
          }
        } catch {
          // Ignore failing mounted predicates.
        }
      }
      if (!anyMounted) return;
      if (!shouldToggleCraftCameraView(ev, doc)) return;
      ev.preventDefault?.();
      toggleCraftCameraViewMode(doc);
    };
    binding = { checks, onKeyDown };
    bindingsByTarget.set(target, binding);
    target.addEventListener('keydown', onKeyDown, true);
  }

  binding.checks.add(isMounted);
  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    const current = bindingsByTarget.get(target);
    if (!current) return;
    current.checks.delete(isMounted);
    if (current.checks.size === 0) {
      bindingsByTarget.delete(target);
      target.removeEventListener('keydown', current.onKeyDown, true);
    }
  };
}
