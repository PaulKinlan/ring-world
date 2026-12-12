// Lightweight resting launcher pill & Alt+Shift+X listener for `?flags=shared-edits` (#4765).
// Loaded lazily inside flag `apply()` so bare `/` (/r/ solo rings) skips `boot.ts` and the
// `net` worker host until clicked, Alt+Shift+X pressed, an edit op fires, or `/w/<ring>` opens.
import type { App } from '../app.ts';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  localizeShortcutLabel,
} from '../keyboard-guards.ts';
import { isSharedWorldPath, resolveWindowPathname } from '../shared-world/pathname.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { SharedEditsController } from './boot.ts';
import type { SharedEditOpInput } from './types.ts';

const STYLE_ID = 'aw-shared-edits-stub-style';
const STYLE_ATTR = 'data-aw-shared-edits-stub-style';
const OP_EVENT = 'arcward:shared-edits-op';
const HOTKEY_CODE = 'KeyX';

const STUB_CSS = `
.aw-se-root {
  position: fixed;
  top: 60px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  color: #f1f5f9;
  pointer-events: auto;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])),
  body:has(.aw-first-light:not([hidden])),
  body:has(.aw-sd-host:not([hidden])),
  body:has(.aw-live-presence:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden]))
) .aw-se-root {
  top: 108px;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-oneill-pill:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden])):has(.aw-oneill-pill:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden])):has(.aw-sd-host:not([hidden]))
) .aw-se-root {
  top: 152px;
}
:where(
  body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])),
  body:has(.aw-live-presence:not([hidden])):has(.aw-oneill-pill:not([hidden])):has(.aw-sd-host:not([hidden])),
  body:has(.aw-mcpc-trigger:not([hidden])):has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))
) .aw-se-root {
  top: 196px;
}
html.aw-clean .aw-se-root,
body.aw-clean .aw-se-root,
.aw-ui.aw-clean .aw-se-root,
.aw-clean .aw-se-root,
body:has(.aw-ui.aw-clean) .aw-se-root {
  display: none;
}
.aw-se-pill {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: rgba(12, 18, 26, 0.9);
  color: #f8fafc;
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.01em;
  cursor: pointer;
  min-height: 32px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.aw-se-pill:hover:not(:disabled) {
  background: rgba(20, 30, 44, 0.96);
  border-color: rgba(186, 230, 253, 0.65);
}
.aw-se-pill:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-se-pill:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
@media (prefers-reduced-motion: reduce) {
  .aw-se-pill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-se-pill,
  .aw-se-pill:hover:not(:disabled),
  .aw-se-pill:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-se-pill:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border: 1px solid GrayText;
    opacity: 1;
  }
  .aw-se-pill:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

export interface AttachSharedEditsStubOptions {
  readonly mountTrigger?: boolean;
}

export function attachSharedEditsStub(
  app: App,
  opts: AttachSharedEditsStubOptions = {},
): () => void {
  const mountTrigger = opts?.mountTrigger !== false;
  let stopped = false;
  let upgrading = false;
  let ctrl: SharedEditsController | null = null;
  let rootEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let styleEl: HTMLStyleElement | null = null;
  let offRing: (() => void) | undefined;
  const pendingOps: SharedEditOpInput[] = [];

  const cleanupStubDom = () => {
    rootEl?.remove?.();
    rootEl = null;
    pillBtn = null;
    styleEl?.remove?.();
    styleEl = null;
  };

  const cleanupStubListeners = () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown, true);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('arcward:open-shared-edits', onStubOpenEvent);
      document.removeEventListener(OP_EVENT, onOpEvent);
    }
    try {
      offRing?.();
    } catch {
      // Ignore ring listener cleanup throws.
    }
    offRing = undefined;
  };

  const upgrade = (startOpen: boolean) => {
    if (stopped || ctrl || upgrading) return;
    upgrading = true;
    if (pillBtn) pillBtn.disabled = true;
    cleanupStubListeners();
    void import('./boot.ts')
      .then(({ attachSharedEdits }) => {
        if (stopped) {
          cleanupStubDom();
          return;
        }
        const ops = pendingOps.splice(0);
        cleanupStubDom();
        const mounted = attachSharedEdits(
          app,
          startOpen ? { startOpen: true, mountTrigger } : { mountTrigger },
        );
        ctrl = mounted;
        for (const op of ops) {
          const res = mounted.submitEdit(op);
          if (res.ok && res.queuedForNetwork) {
            void mounted.client.flushQueue();
          }
        }
      })
      .catch((err: unknown) => {
        upgrading = false;
        if (pillBtn) pillBtn.disabled = false;
        if (!stopped) {
          reportLazyImportError(err, 'shared-edits-flag');
        }
      });
  };

  function onStubOpenEvent(ev: Event) {
    if (stopped || ctrl || upgrading) return;
    ev.preventDefault?.();
    upgrade(true);
  }

  function onKeyDown(ev: Event) {
    if (stopped || ctrl || upgrading) return;
    const ke = ev as KeyboardEvent;
    const doc = typeof document !== 'undefined' ? document : null;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      ke.code !== HOTKEY_CODE ||
      !ke.altKey ||
      !ke.shiftKey ||
      ke.ctrlKey ||
      ke.metaKey
    ) {
      return;
    }
    if (isEditableKeyTarget(ke, doc)) return;
    if (isCleanViewActive(doc)) return;
    if (hasOpenModalDialog(doc)) return;
    ke.preventDefault?.();
    upgrade(true);
  }

  function onOpEvent(ev: Event) {
    if (stopped || ctrl) return;
    const detail = (ev as CustomEvent<SharedEditOpInput> | undefined)?.detail;
    if (!detail || typeof detail !== 'object') return;
    pendingOps.push(detail);
    if (!upgrading) upgrade(false);
  }

  if (isSharedWorldPath(resolveWindowPathname())) {
    upgrade(false);
  } else {
    if (
      mountTrigger &&
      typeof document !== 'undefined' &&
      typeof document.createElement === 'function'
    ) {
      const hasStyle =
        typeof document.getElementById === 'function'
          ? Boolean(document.getElementById(STYLE_ID))
          : typeof document.head?.querySelector === 'function'
            ? Boolean(document.head.querySelector(`style[${STYLE_ATTR}]`))
            : false;
      if (document.head && !hasStyle) {
        styleEl = document.createElement('style');
        styleEl.id = STYLE_ID;
        styleEl.setAttribute(STYLE_ATTR, '1');
        styleEl.textContent = STUB_CSS;
        document.head.appendChild(styleEl);
      }
      const parent = document.body ?? document.documentElement;
      if (parent && typeof parent.appendChild === 'function') {
        rootEl = document.createElement('div');
        rootEl.className = 'aw-se-root';
        pillBtn = document.createElement('button');
        pillBtn.type = 'button';
        pillBtn.className = 'aw-se-pill';
        pillBtn.setAttribute('aria-expanded', 'false');
        pillBtn.textContent = `Edits · Local (${localizeShortcutLabel('Alt+Shift+X')})`;
        pillBtn.addEventListener('click', () => upgrade(true));
        rootEl.appendChild(pillBtn);
        parent.appendChild(rootEl);
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', onKeyDown, true);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('arcward:open-shared-edits', onStubOpenEvent);
      document.addEventListener(OP_EVENT, onOpEvent);
    }
    if (typeof app.onRingChange === 'function') {
      try {
        offRing = app.onRingChange(() => {
          if (!stopped && isSharedWorldPath(resolveWindowPathname())) {
            upgrade(false);
          }
        });
      } catch {
        offRing = undefined;
      }
    }
  }

  return () => {
    if (stopped) return;
    stopped = true;
    pendingOps.length = 0;
    cleanupStubListeners();
    cleanupStubDom();
    ctrl?.stop();
    ctrl = null;
  };
}
