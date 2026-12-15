// Accessible, quiet non-blocking UI card for connected Builder journey clues (`#5979`).
// Zero `innerHTML`, Clean-View safe, coarse-pointer >= 44 px, forced-colors & reduced-motion safe.
import type { LoreJourneyClueSummary } from './types.ts';

export const LORE_CLUE_HOST_CLASS = 'aw-lore-clue';
export const LORE_CLUE_STYLE_ID = 'aw-lore-clue-style';
const LORE_WHISPER_STYLE_ATTR = 'data-aw-lore-whisper-style';
const LORE_WHISPER_CSS = `
.aw-lore-whisper {
  position: fixed;
  bottom: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  max-width: min(560px, calc(100vw - 32px));
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid rgba(190, 218, 255, 0.24);
  background: rgba(10, 16, 26, 0.72);
  backdrop-filter: blur(8px);
  color: rgba(235, 244, 255, 0.94);
  font: 500 13px/1.35 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  letter-spacing: 0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  opacity: 0.96;
  transition: opacity 280ms ease-out;
}
.aw-lore-whisper[hidden] {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-lore-whisper {
    transition: none;
  }
}
body:has(.aw-ui.aw-clean) .aw-lore-whisper,
html.aw-clean .aw-lore-whisper,
body.aw-clean .aw-lore-whisper,
.aw-clean .aw-lore-whisper {
  display: none;
}
`;

export const LORE_CLUE_CSS = `
.${LORE_CLUE_HOST_CLASS} {
  position: fixed;
  bottom: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-popover, 50);
  box-sizing: border-box;
  width: min(560px, calc(100dvw - 24px));
  max-width: min(560px, calc(100dvw - 24px));
  padding: 12px 14px;
  border-radius: 14px;
  border: 1px solid rgba(190, 218, 255, 0.28);
  background: rgba(10, 16, 26, 0.88);
  backdrop-filter: blur(10px);
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.42);
  color: #edf4ff;
  font: 500 13px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;
  pointer-events: auto;
  transition: opacity 220ms ease-out, bottom 220ms ease-out;
}
body:has(.aw-lore-whisper:not([hidden])) .${LORE_CLUE_HOST_CLASS} {
  bottom: 108px;
}
.${LORE_CLUE_HOST_CLASS}[hidden],
html.aw-clean .${LORE_CLUE_HOST_CLASS},
body.aw-clean .${LORE_CLUE_HOST_CLASS},
.aw-clean .${LORE_CLUE_HOST_CLASS},
body:has(.aw-ui.aw-clean) .${LORE_CLUE_HOST_CLASS} {
  display: none;
}
.aw-lore-clue-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-lore-clue-eyebrow {
  margin: 0;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #a9d6ff;
}
.aw-lore-clue-text {
  margin: 4px 0 0;
  color: #f8fafc;
  text-wrap: pretty;
}
.aw-lore-clue-fact {
  margin: 4px 0 0;
  font-size: 12px;
  color: #cbd5e1;
  text-wrap: pretty;
}
.aw-lore-clue-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
}
.aw-lore-clue-btn,
.aw-lore-clue-link {
  appearance: none;
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 32px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid rgba(169, 214, 255, 0.36);
  background: rgba(169, 214, 255, 0.12);
  color: #eef6ff;
  font: inherit;
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
}
.aw-lore-clue-btn--primary {
  background: rgba(169, 214, 255, 0.24);
  border-color: rgba(169, 214, 255, 0.62);
}
.aw-lore-clue-btn:hover,
.aw-lore-clue-link:hover {
  background: rgba(169, 214, 255, 0.28);
}
.aw-lore-clue-close {
  appearance: none;
  box-sizing: border-box;
  min-width: 28px;
  min-height: 28px;
  padding: 0 6px;
  border-radius: 999px;
  border: 1px solid rgba(148, 163, 184, 0.32);
  background: transparent;
  color: #cbd5e1;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-lore-clue-btn:focus-visible,
.aw-lore-clue-link:focus-visible,
.aw-lore-clue-close:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (pointer: coarse), (max-width: 640px) {
  .aw-lore-clue-btn,
  .aw-lore-clue-link,
  .aw-lore-clue-close {
    min-height: 44px;
    min-width: 44px;
  }
}
@media (max-width: 640px) {
  .${LORE_CLUE_HOST_CLASS} {
    bottom: 52px;
    padding: 10px 12px;
    max-height: calc(100dvh - 140px);
    overflow-y: auto;
  }
  body:has(.aw-lore-whisper:not([hidden])) .${LORE_CLUE_HOST_CLASS} {
    bottom: 100px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .${LORE_CLUE_HOST_CLASS} {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .${LORE_CLUE_HOST_CLASS} {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    box-shadow: none;
  }
  .aw-lore-clue-eyebrow,
  .aw-lore-clue-text,
  .aw-lore-clue-fact {
    color: CanvasText;
  }
  .aw-lore-clue-btn,
  .aw-lore-clue-btn:hover,
  .aw-lore-clue-link,
  .aw-lore-clue-link:hover,
  .aw-lore-clue-close,
  .aw-lore-clue-close:hover {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-lore-clue-btn:focus-visible,
  .aw-lore-clue-link:focus-visible,
  .aw-lore-clue-close:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

const clueStyleRefs = new WeakMap<Document, number>();

interface LoreClueUiHandlers {
  readonly onNoteInJournal: () => void;
  readonly onOpenJournal: () => void;
  readonly onSetWaypoint: () => void;
  readonly onNextLead?: () => void;
  readonly onOpenDecoder: () => void;
  readonly onDismiss: () => void;
}

interface LoreClueRenderOptions {
  /** Replaces the card's eyebrow line (used by the three-site expedition card, #5985). */
  readonly eyebrow?: string;
}

interface LoreClueUiHandle {
  render(clue: LoreJourneyClueSummary, canWaypoint: boolean, opts?: LoreClueRenderOptions): void;
  hide(): void;
  readonly visible: boolean;
  remove(): void;
}

function appendNode(parent: unknown, child: unknown): boolean {
  const p = parent as { appendChild?(n: unknown): void; append?(...n: unknown[]): void };
  if (typeof p.appendChild === 'function') {
    p.appendChild(child);
    return true;
  }
  if (typeof p.append === 'function') {
    p.append(child);
    return true;
  }
  return false;
}

function clearChildren(node: unknown): void {
  const n = node as { replaceChildren?(): void; textContent?: string };
  if (typeof n.replaceChildren === 'function') n.replaceChildren();
  else n.textContent = '';
}

function acquireStyle(doc: Document): boolean {
  const host = doc.head ?? doc.documentElement;
  if (!host) return false;
  clueStyleRefs.set(doc, (clueStyleRefs.get(doc) ?? 0) + 1);
  if (!doc.getElementById?.(LORE_CLUE_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = LORE_CLUE_STYLE_ID;
    style.textContent = LORE_CLUE_CSS;
    appendNode(host, style);
  }
  return true;
}

function releaseStyle(doc: Document): void {
  const prev = clueStyleRefs.get(doc) ?? 0;
  if (prev <= 1) {
    clueStyleRefs.delete(doc);
    try {
      const styleEl = doc.getElementById?.(LORE_CLUE_STYLE_ID) as { remove?(): void } | null;
      styleEl?.remove?.();
    } catch {
      // Ignore cleanup errors on stub docs.
    }
  } else {
    clueStyleRefs.set(doc, prev - 1);
  }
}

function setElementAction(el: unknown, action: string): void {
  const node = el as {
    setAttribute?(key: string, value: string): void;
    dataset?: Record<string, string>;
  };
  if (typeof node.setAttribute === 'function') {
    node.setAttribute('data-action', action);
  }
  if (node.dataset && typeof node.dataset === 'object') {
    node.dataset.action = action;
  }
}

function makeButton(
  doc: Document,
  label: string,
  action: string,
  cls: string,
  onClick: () => void,
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = cls;
  setElementAction(btn, action);
  btn.textContent = label;
  btn.addEventListener?.('click', onClick);
  return btn;
}

export function mountLoreClueUi(
  doc: Document | undefined,
  handlers: LoreClueUiHandlers,
  ariaLabel = 'Builder journey clue',
): LoreClueUiHandle {
  let rootEl: HTMLElement | null = null;
  let styleHeld = false;
  let visible = false;

  const ensureRoot = (): HTMLElement | null => {
    if (!doc || typeof doc.createElement !== 'function') return null;
    const host = doc.body ?? doc.documentElement;
    if (!host) return null;
    if (!styleHeld) styleHeld = acquireStyle(doc);
    if (!rootEl) {
      const aside = doc.createElement('aside');
      aside.className = LORE_CLUE_HOST_CLASS;
      aside.setAttribute?.('role', 'region');
      aside.setAttribute?.('aria-label', ariaLabel);
      aside.hidden = true;
      aside.addEventListener?.('keydown', (ev: Event) => {
        const ke = ev as KeyboardEvent;
        if (ke.key === 'Escape' || ke.code === 'Escape') {
          ke.preventDefault?.();
          handlers.onDismiss();
        }
      });
      if (!appendNode(host, aside)) return null;
      rootEl = aside;
    }
    return rootEl;
  };

  return {
    get visible() {
      return visible;
    },
    render(clue, canWaypoint, opts) {
      const root = ensureRoot();
      if (!root || !doc) return;
      clearChildren(root);

      const top = doc.createElement('div');
      top.className = 'aw-lore-clue-top';

      const eyebrow = doc.createElement('p');
      eyebrow.className = 'aw-lore-clue-eyebrow';
      eyebrow.textContent =
        opts?.eyebrow ??
        (clue.status === 'discovered'
          ? 'Builder journey · destination reached'
          : clue.journalRecorded
            ? 'Builder clue · saved in journal'
            : 'Builder inscription clue');

      const closeBtn = makeButton(
        doc,
        '×',
        'dismiss-clue',
        'aw-lore-clue-close',
        handlers.onDismiss,
      );
      closeBtn.setAttribute?.('aria-label', 'Dismiss Builder clue');
      appendNode(top, eyebrow);
      appendNode(top, closeBtn);

      const line = doc.createElement('p');
      line.className = 'aw-lore-clue-text';
      line.textContent =
        clue.status === 'discovered'
          ? `Reached the ${clue.targetLabel} described at the earlier site.`
          : clue.clueText;

      appendNode(root, top);
      appendNode(root, line);

      if (clue.historyFact) {
        const fact = doc.createElement('p');
        fact.className = 'aw-lore-clue-fact';
        fact.textContent = clue.historyFact;
        appendNode(root, fact);
      }

      const actions = doc.createElement('div');
      actions.className = 'aw-lore-clue-actions';

      if (!clue.journalRecorded && clue.status !== 'discovered') {
        appendNode(
          actions,
          makeButton(
            doc,
            'Note clue in journal',
            'record-clue',
            'aw-lore-clue-btn aw-lore-clue-btn--primary',
            handlers.onNoteInJournal,
          ),
        );
      } else {
        if (clue.status === 'discovered' && handlers.onNextLead) {
          appendNode(
            actions,
            makeButton(
              doc,
              'Next lead',
              'next-lead',
              'aw-lore-clue-btn aw-lore-clue-btn--primary',
              handlers.onNextLead,
            ),
          );
        }
        appendNode(
          actions,
          makeButton(
            doc,
            'Open journal',
            'open-journal',
            'aw-lore-clue-btn',
            handlers.onOpenJournal,
          ),
        );
        if (clue.returnHref?.startsWith('/')) {
          const link = doc.createElement('a');
          link.className = 'aw-lore-clue-link';
          link.href = clue.returnHref;
          setElementAction(link, 'return-link');
          link.textContent = 'Site address';
          appendNode(actions, link);
        }
      }

      if (canWaypoint && clue.status !== 'discovered') {
        appendNode(
          actions,
          makeButton(
            doc,
            'Set waypoint',
            'set-waypoint',
            'aw-lore-clue-btn',
            handlers.onSetWaypoint,
          ),
        );
      }

      appendNode(
        actions,
        makeButton(
          doc,
          'Decode glyphs',
          'open-decoder',
          'aw-lore-clue-btn',
          handlers.onOpenDecoder,
        ),
      );

      appendNode(root, actions);
      root.hidden = false;
      visible = true;
    },
    hide() {
      visible = false;
      if (rootEl) rootEl.hidden = true;
    },
    remove() {
      visible = false;
      if (rootEl) {
        try {
          rootEl.remove();
        } catch {
          // Ignore stub DOM errors.
        }
        rootEl = null;
      }
      if (styleHeld && doc) {
        styleHeld = false;
        releaseStyle(doc);
      }
    },
  };
}

interface LoreWhisperPillHandle {
  show(text: string): void;
  hide(): void;
  remove(): void;
}

export function createLoreWhisperPill(
  doc: Document | undefined,
  fadeMs: number,
): LoreWhisperPillHandle {
  let whisperTimer: ReturnType<typeof setTimeout> | undefined;
  let whisperStyleEl: HTMLElement | null = null;
  let whisperPillEl: HTMLElement | null = null;
  let removed = false;

  const hide = (): void => {
    if (whisperTimer !== undefined) {
      try {
        clearTimeout(whisperTimer);
      } catch {
        // Ignore timer teardown errors.
      }
      whisperTimer = undefined;
    }
    if (whisperPillEl) {
      whisperPillEl.hidden = true;
    }
  };

  return {
    hide,
    show(text) {
      if (removed || !doc || typeof doc.createElement !== 'function') return;
      const host = doc.body ?? doc.documentElement;
      if (!host || typeof host.appendChild !== 'function') return;
      if (!whisperStyleEl) {
        const existing =
          typeof doc.querySelector === 'function'
            ? doc.querySelector(`style[${LORE_WHISPER_STYLE_ATTR}="1"]`)
            : null;
        if (!existing) {
          const styleHost = doc.head ?? doc.documentElement ?? host;
          if (styleHost && typeof styleHost.appendChild === 'function') {
            const styleEl = doc.createElement('style');
            styleEl.setAttribute(LORE_WHISPER_STYLE_ATTR, '1');
            styleEl.textContent = LORE_WHISPER_CSS;
            styleHost.appendChild(styleEl);
            whisperStyleEl = styleEl;
          }
        }
      }
      if (!whisperPillEl) {
        const pill = doc.createElement('div');
        pill.className = 'aw-lore-whisper';
        pill.setAttribute('role', 'status');
        pill.setAttribute('aria-live', 'polite');
        pill.setAttribute('aria-atomic', 'true');
        host.appendChild(pill);
        whisperPillEl = pill;
      }
      whisperPillEl.textContent = text;
      whisperPillEl.hidden = false;
      if (whisperTimer !== undefined) {
        try {
          clearTimeout(whisperTimer);
        } catch {
          // Ignore timer teardown errors.
        }
      }
      whisperTimer = setTimeout(() => {
        whisperTimer = undefined;
        if (!removed && whisperPillEl) whisperPillEl.hidden = true;
      }, fadeMs);
    },
    remove() {
      removed = true;
      hide();
      if (whisperPillEl) {
        try {
          whisperPillEl.remove();
        } catch {
          // Ignore stub DOM errors.
        }
        whisperPillEl = null;
      }
      if (whisperStyleEl) {
        try {
          whisperStyleEl.remove();
        } catch {
          // Ignore stub DOM errors.
        }
        whisperStyleEl = null;
      }
    },
  };
}
