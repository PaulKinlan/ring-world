// Quiet, Clean-View-safe 1-line `[role="status"]` arrival whisper for newly discovered
// Wave 40 Signature World Experiences (`#6475`, Refs `#5375, #6449, #6445`).
// Zero persistent HUD chrome, zero `innerHTML`, `prefers-reduced-motion` & `.aw-clean` gated.
import type { WorldExperienceDiscoveryDetail } from './types.ts';

export const EXPERIENCE_WHISPER_HOST_CLASS = 'aw-exp-whisper';
const EXPERIENCE_WHISPER_STYLE_ATTR = 'data-aw-exp-whisper-style';
const DEFAULT_FADE_MS = 7_000;

const EXPERIENCE_WHISPER_CSS = `
.${EXPERIENCE_WHISPER_HOST_CLASS} {
  position: fixed;
  bottom: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 16);
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: min(580px, calc(100dvw - 28px));
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(190, 218, 255, 0.24);
  background: rgba(10, 16, 26, 0.78);
  backdrop-filter: blur(8px);
  color: rgba(235, 244, 255, 0.96);
  font: 500 13px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 0.01em;
  pointer-events: auto;
  transition: opacity 280ms ease-out;
}
.${EXPERIENCE_WHISPER_HOST_CLASS}[hidden] {
  display: none;
}
.${EXPERIENCE_WHISPER_HOST_CLASS}-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.${EXPERIENCE_WHISPER_HOST_CLASS}-btn,
.${EXPERIENCE_WHISPER_HOST_CLASS}-close {
  flex: 0 0 auto;
  border: 1px solid rgba(190, 218, 255, 0.3);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: 600 12px/1.2 inherit;
  padding: 4px 10px;
  cursor: pointer;
}
.${EXPERIENCE_WHISPER_HOST_CLASS}-close {
  padding: 4px 8px;
  border-color: transparent;
  background: transparent;
}
body:has(.aw-lore-whisper:not([hidden])) .${EXPERIENCE_WHISPER_HOST_CLASS} {
  bottom: 112px;
}
@media (prefers-reduced-motion: reduce) {
  .${EXPERIENCE_WHISPER_HOST_CLASS} {
    transition: none;
  }
}
body:has(.aw-ui.aw-clean) .${EXPERIENCE_WHISPER_HOST_CLASS},
html.aw-clean .${EXPERIENCE_WHISPER_HOST_CLASS},
body.aw-clean .${EXPERIENCE_WHISPER_HOST_CLASS},
.aw-clean .${EXPERIENCE_WHISPER_HOST_CLASS} {
  display: none !important;
}
`;

export interface ExperienceWhisperHandle {
  show(detail: Pick<WorldExperienceDiscoveryDetail, 'label' | 'siteId'>): void;
  hide(): void;
  remove(): void;
}

export function isCleanViewActiveForExperiences(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    const htmlClean = doc.documentElement?.classList?.contains?.('aw-clean') === true;
    const bodyClean = doc.body?.classList?.contains?.('aw-clean') === true;
    const rootClean =
      typeof doc.querySelector === 'function' &&
      doc.querySelector('.aw-ui.aw-clean, .aw-clean') !== null;
    return htmlClean || bodyClean || rootClean;
  } catch {
    return false;
  }
}

function dispatchOpenFieldGuideAction(doc: Document): void {
  if (typeof CustomEvent !== 'function' || typeof doc.dispatchEvent !== 'function') return;
  try {
    // Route via `@arcward/ui` `OPTIONS_OPEN_TOOL_EVENT` (`arcward:open-tool`) so bare `/`
    // Tools launches the shared lazy Field Guide instance without duplicate controllers.
    const toolEv = new CustomEvent('arcward:open-tool', {
      cancelable: true,
      detail: { id: 'field-guide', flag: 'field-guide' },
    });
    if (!doc.dispatchEvent(toolEv)) return;
  } catch {
    // Fall through to direct Field Guide open event.
  }
  try {
    doc.dispatchEvent(
      new CustomEvent('arcward:open-field-guide', {
        cancelable: true,
        detail: { open: true },
      }),
    );
  } catch {
    // Ignore isolated dispatch failures.
  }
}

export function createExperienceWhisper(
  doc: Document | null | undefined,
  opts: { readonly fadeMs?: number } = {},
): ExperienceWhisperHandle {
  const fadeMs =
    typeof opts.fadeMs === 'number' && Number.isFinite(opts.fadeMs) && opts.fadeMs >= 0
      ? opts.fadeMs
      : DEFAULT_FADE_MS;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let styleEl: HTMLElement | null = null;
  let hostEl: HTMLElement | null = null;
  let textEl: HTMLElement | null = null;
  let removed = false;

  const clearHideTimer = (): void => {
    if (timer !== undefined) {
      try {
        clearTimeout(timer);
      } catch {
        // Ignore timer teardown failures.
      }
      timer = undefined;
    }
  };

  const hide = (): void => {
    clearHideTimer();
    if (hostEl) hostEl.hidden = true;
  };

  const ensureDom = (): boolean => {
    if (removed || !doc || typeof doc.createElement !== 'function') return false;
    const body = doc.body ?? doc.documentElement;
    if (!body || typeof body.appendChild !== 'function') return false;

    if (!styleEl) {
      const existing =
        typeof doc.querySelector === 'function'
          ? doc.querySelector(`style[${EXPERIENCE_WHISPER_STYLE_ATTR}="1"]`)
          : null;
      if (!existing) {
        const styleHost = doc.head ?? doc.documentElement ?? body;
        if (styleHost && typeof styleHost.appendChild === 'function') {
          const el = doc.createElement('style');
          el.setAttribute(EXPERIENCE_WHISPER_STYLE_ATTR, '1');
          el.textContent = EXPERIENCE_WHISPER_CSS;
          styleHost.appendChild(el);
          styleEl = el;
        }
      }
    }

    if (!hostEl) {
      const aside = doc.createElement('aside');
      aside.className = EXPERIENCE_WHISPER_HOST_CLASS;
      aside.setAttribute('role', 'status');
      aside.setAttribute('aria-live', 'polite');
      aside.setAttribute('aria-atomic', 'true');
      aside.hidden = true;

      const label = doc.createElement('span');
      label.className = `${EXPERIENCE_WHISPER_HOST_CLASS}-text`;

      const openBtn = doc.createElement('button');
      openBtn.type = 'button';
      openBtn.className = `${EXPERIENCE_WHISPER_HOST_CLASS}-btn`;
      openBtn.textContent = 'Open Field Guide';
      openBtn.addEventListener('click', () => {
        hide();
        dispatchOpenFieldGuideAction(doc);
      });

      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = `${EXPERIENCE_WHISPER_HOST_CLASS}-close`;
      closeBtn.setAttribute('aria-label', 'Dismiss discovery notice');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => hide());

      aside.append(label, openBtn, closeBtn);
      body.appendChild(aside);
      hostEl = aside;
      textEl = label;
    }
    return true;
  };

  return {
    hide,
    show(detail) {
      if (removed || isCleanViewActiveForExperiences(doc)) return;
      if (!ensureDom() || !hostEl || !textEl) return;
      textEl.textContent = `Discovered ${detail.label}`;
      hostEl.setAttribute('data-site-id', detail.siteId);
      hostEl.hidden = false;
      clearHideTimer();
      if (fadeMs > 0) {
        timer = setTimeout(() => {
          timer = undefined;
          if (!removed && hostEl) hostEl.hidden = true;
        }, fadeMs);
        (timer as { unref?: () => void }).unref?.();
      }
    },
    remove() {
      removed = true;
      hide();
      try {
        hostEl?.remove?.();
      } catch {
        // Ignore stub DOM removal errors.
      }
      try {
        styleEl?.remove?.();
      } catch {
        // Ignore stub DOM removal errors.
      }
      hostEl = null;
      textEl = null;
      styleEl = null;
    },
  };
}
