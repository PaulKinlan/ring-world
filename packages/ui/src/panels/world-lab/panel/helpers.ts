import type { UiApi } from '../../../types.ts';

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    type?: string;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const ce = el.getAttribute('contenteditable')?.toLowerCase();
      if (ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
      const role = el.getAttribute('role')?.toLowerCase();
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    } catch {
      // Ignore attribute lookup failures on synthetic or restricted targets.
    }
  }
  const tag = el.tagName?.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = el.type?.toLowerCase();
    return (
      type !== 'button' &&
      type !== 'submit' &&
      type !== 'reset' &&
      type !== 'checkbox' &&
      type !== 'radio' &&
      type !== 'range' &&
      type !== 'file' &&
      type !== 'color' &&
      type !== 'image'
    );
  }
  return false;
}

/** True when `e` originated from or is focused inside an editable form control. */
export function isEditableEventTarget(e: KeyboardEvent, doc: Document): boolean {
  if (isEditableTarget(e.target)) return true;
  try {
    const composed = typeof e.composedPath === 'function' ? e.composedPath()[0] : undefined;
    if (isEditableTarget(composed)) return true;
  } catch {
    // Synthetic or shadow-DOM events may restrict composedPath.
  }
  try {
    return isEditableTarget(doc.activeElement);
  } catch {
    return false;
  }
}

/** Exits pointer lock and releases game key capture before presenting a modal dialog. */
export function releaseForDialog(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) api.exitPointerLock();
    else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // Ignore pointer-lock exit errors.
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // Ignore releaseGameInput errors.
  }
}

/** Returns true if any modal `<dialog open>` or `[aria-modal="true"]` is active on `doc`. */
export function hasOpenModal(doc: Document): boolean {
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return (
      doc.querySelector('dialog[open]') !== null ||
      doc.querySelector('[aria-modal="true"]:not([hidden])') !== null
    );
  } catch {
    return false;
  }
}

/** Returns true when Clean View (`aw-clean`) hides HUD chrome around `el` or `doc`. */
export function isCleanView(el: HTMLElement, doc: Document): boolean {
  try {
    if (el.closest?.('.aw-clean')) return true;
  } catch {
    // Ignore selector errors on detached or mock nodes.
  }
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore classList errors on mock documents.
  }
  try {
    return typeof doc.querySelector === 'function' && doc.querySelector('.aw-ui.aw-clean') !== null;
  } catch {
    return false;
  }
}

/** Copies a shareable World Lab URL using `api.copyText`, Navigator Clipboard, or textarea fallback. */
export function copyWorldLabUrl(
  api: UiApi,
  doc: Document,
  fullUrl: string,
  onSuccess: () => void,
  onFailure: () => void,
): void {
  const writeFallback = (): Promise<void> => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(fullUrl);
    }
    if (doc.body && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      try {
        ta.value = fullUrl;
        ta.setAttribute('readonly', '');
        ta.setAttribute('aria-hidden', 'true');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        ta.style.pointerEvents = 'none';
        doc.body.appendChild(ta);
        ta.select();
        if (doc.execCommand('copy')) return Promise.resolve();
      } finally {
        ta.remove();
      }
    }
    return Promise.reject(new Error('Clipboard unavailable'));
  };
  const writer = api.copyText ?? writeFallback;
  void Promise.resolve()
    .then(() => writer(fullUrl))
    .then(onSuccess, onFailure);
}
