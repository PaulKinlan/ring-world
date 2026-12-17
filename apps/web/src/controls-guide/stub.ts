// Lightweight resting `?` trigger & hotkey listener for `?flags=controls-guide` (#4765).
// Loaded lazily inside flag `apply()` so bare `/` skips `boot.ts` (33.4 kB) until clicked or `?` pressed.
import type { App } from '../app.ts';
import { hasOpenModalDialog, isCleanViewActive, isEditableKeyTarget } from '../keyboard-guards.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';
import type { ControlsGuideHandle } from './boot.ts';

const STYLE_ID = 'aw-controls-guide-stub-style';

const STUB_CSS = `
button.aw-cg-trigger {
  position: fixed;
  top: max(14px, env(safe-area-inset-top, 0px));
  left: calc(50% + 132px);
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 30px;
  min-height: 30px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(147, 229, 255, 0.55);
  background: #101724;
  background-color: #101724;
  color: #f4f7fc;
  font: 700 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.45);
  cursor: pointer;
  pointer-events: auto;
}
@media (max-width: 720px) {
  button.aw-cg-trigger {
    top: max(64px, calc(env(safe-area-inset-top, 0px) + 52px));
    left: 50%;
    transform: translateX(-50%);
    min-height: 44px;
    padding: 8px 14px;
  }
  :where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden])), body:has(.aw-sg-wrap:not([hidden]))) button.aw-cg-trigger {
    top: max(108px, calc(env(safe-area-inset-top, 0px) + 96px));
  }
  :where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])), body:has(.aw-oneill-pill:not([hidden])):has(.aw-sg-wrap:not([hidden])), body:has(.aw-first-light:not([hidden])):has(.aw-sg-wrap:not([hidden]))) button.aw-cg-trigger {
    top: max(152px, calc(env(safe-area-inset-top, 0px) + 140px));
  }
  :where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-sg-wrap:not([hidden]))) button.aw-cg-trigger {
    top: max(196px, calc(env(safe-area-inset-top, 0px) + 184px));
  }
}
button.aw-cg-trigger:hover {
  background: #1b2840;
  background-color: #1b2840;
  border-color: #baefff;
}
button.aw-cg-trigger:focus-visible {
  outline: 2px solid #ffc872;
  outline-offset: 2px;
}
button.aw-cg-trigger:disabled {
  opacity: 0.7;
  cursor: wait;
}
@media (prefers-reduced-motion: reduce) {
  button.aw-cg-trigger {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  button.aw-cg-trigger,
  button.aw-cg-trigger:hover,
  button.aw-cg-trigger:focus-visible {
    forced-color-adjust: auto;
    background: ButtonFace;
    background-color: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  button.aw-cg-trigger:disabled,
  button.aw-cg-trigger:disabled:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    background-color: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  button.aw-cg-trigger:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
html.aw-clean button.aw-cg-trigger,
body.aw-clean button.aw-cg-trigger,
.aw-clean button.aw-cg-trigger,
body:has(.aw-ui.aw-clean) button.aw-cg-trigger {
  display: none;
}
`;

export interface AttachControlsGuideStubOptions {
  readonly mountTrigger?: boolean;
}

export function attachControlsGuideStub(
  app: App,
  opts: AttachControlsGuideStubOptions = {},
): () => void {
  const mountTrigger = opts?.mountTrigger !== false;
  let stopped = false;
  let upgrading = false;
  let handle: ControlsGuideHandle | undefined;
  let triggerBtn: HTMLButtonElement | null = null;
  let styleEl: HTMLStyleElement | null = null;

  const cleanupStubDom = () => {
    triggerBtn?.remove?.();
    triggerBtn = null;
    styleEl?.remove?.();
    styleEl = null;
  };

  const detachKeyListener = () => {
    if (typeof window !== 'undefined') {
      window.removeEventListener('keydown', onKeyDown, true);
    }
  };

  const onOpenEvent = (ev: Event) => {
    if (stopped || handle) return;
    // A second request during import is still ours; don't also open fallback Help.
    ev.preventDefault?.();
    upgrade();
  };

  const upgrade = () => {
    if (stopped || handle || upgrading) return;
    upgrading = true;
    if (triggerBtn) triggerBtn.disabled = true;
    detachKeyListener();
    void import('./boot.ts')
      .then(({ attachControlsGuide }) => {
        if (stopped) {
          cleanupStubDom();
          return;
        }
        cleanupStubDom();
        const mounted = attachControlsGuide(app, { mountTrigger });
        handle = mounted;
        // Do not steal focus from a dialog or editor opened during the import.
        if (
          !hasOpenModalDialog(document) &&
          !isCleanViewActive(document) &&
          !isEditableKeyTarget(document.activeElement)
        )
          mounted.open();
      })
      .catch((err: unknown) => {
        upgrading = false;
        if (triggerBtn) triggerBtn.disabled = false;
        if (mountTrigger && typeof window !== 'undefined' && !stopped) {
          window.addEventListener('keydown', onKeyDown, true);
        }
        if (!stopped) {
          reportLazyImportError(err, 'controls-guide-flag');
        }
      });
  };

  function onKeyDown(ev: Event) {
    if (stopped || handle || upgrading) return;
    const ke = ev as KeyboardEvent;
    const doc = typeof document !== 'undefined' ? document : null;
    const isQuestionMark = ke.key === '?' || (ke.code === 'Slash' && ke.shiftKey);
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      ke.ctrlKey ||
      ke.metaKey ||
      ke.altKey ||
      !isQuestionMark
    ) {
      return;
    }
    if (isCleanViewActive(doc)) return;
    if (hasOpenModalDialog(doc)) return;
    if (isEditableKeyTarget(ke, doc)) return;
    ke.preventDefault?.();
    upgrade();
  }

  if (
    mountTrigger &&
    typeof document !== 'undefined' &&
    typeof document.createElement === 'function'
  ) {
    if (document.head && !document.getElementById(STYLE_ID)) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
      styleEl.textContent = STUB_CSS;
      document.head.appendChild(styleEl);
    }
    const parent = document.body ?? document.documentElement;
    if (parent && typeof parent.appendChild === 'function') {
      triggerBtn = document.createElement('button');
      triggerBtn.type = 'button';
      triggerBtn.className = 'aw-cg-trigger';
      triggerBtn.setAttribute('data-panel', 'controls-guide');
      triggerBtn.setAttribute('aria-label', 'Open Controls Quick-Reference Guide (?)');
      triggerBtn.setAttribute('aria-haspopup', 'dialog');
      triggerBtn.setAttribute('aria-expanded', 'false');
      triggerBtn.textContent = '?';
      triggerBtn.addEventListener('click', upgrade);
      parent.appendChild(triggerBtn);
    }
  }

  if (mountTrigger && typeof window !== 'undefined') {
    window.addEventListener('keydown', onKeyDown, true);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('arcward:open-controls-guide', onOpenEvent);
  }

  return () => {
    if (stopped) return;
    stopped = true;
    detachKeyListener();
    if (typeof document !== 'undefined') {
      document.removeEventListener('arcward:open-controls-guide', onOpenEvent);
    }
    cleanupStubDom();
    handle?.stop();
    handle = undefined;
  };
}
