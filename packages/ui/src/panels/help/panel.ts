// Bare-`/` `?` Help Button & Controls Guide Modal (`packages/ui/src/panels/help/panel.ts`,
// Paul's #5323 Item #8 & #5333 Hosted Commit Link).
// Mounted automatically by `discoverPanels()` inside `.aw-top-right` (`order: 1`, right below
// `Share | Saved` with `0 px` overlap on desktop and folded cleanly into `.aw-sheet` on phones).
// Pure DOM (`h()` only — zero `innerHTML`), zero `!important`, full 4-selector Clean View,
// all 6 `#3053`/`#3088` progressive `max-height` tiers, `NO_ACTIVE_DOC` Escape isolation,
// and complete `@media (forced-colors: active)` system-color parity.
import { h, setAttr, setText, uid } from '../../dom.ts';
import {
  formatShortcut,
  type KeyboardLayoutMapLike,
  primeKeyboardLayoutMap,
} from '../../key-labels.ts';
import type { Panel } from '../../types.ts';
import {
  HELP_CONTROL_SECTIONS,
  HELP_OPEN_EVENT,
  HELP_PANEL_ID,
  HELP_STYLE_ID,
  type HelpBuildMetadata,
  NO_ACTIVE_DOC,
  parseHealthBuildResponse,
  resolveHelpBuildMetadata,
  shouldCloseHelpOnEscape,
  shouldHandleHelpHotkey,
} from './types.ts';

export const HELP_CSS = `
.aw-panel.aw-p-help {
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 999px;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-help[hidden],
html.aw-clean .aw-panel.aw-p-help,
body.aw-clean .aw-panel.aw-p-help,
.aw-clean .aw-panel.aw-p-help,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-help,
html.aw-clean dialog.aw-help-dialog,
body.aw-clean dialog.aw-help-dialog,
.aw-clean dialog.aw-help-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-help-dialog {
  display: none;
}
.aw-ui button.aw-help-trigger,
button.aw-help-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.4em;
  min-width: 32px;
  min-height: 32px;
  padding: 0.34em 0.78em;
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  border-radius: 999px;
  background: #141b2a;
  color: #f4f7fc;
  font: 600 0.88em/1.2 system-ui, -apple-system, "Segoe UI", sans-serif;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-help-trigger:hover:not(:disabled),
button.aw-help-trigger:hover:not(:disabled) {
  background: #1e2940;
  border-color: var(--aw-accent, #ffc872);
}
.aw-ui button.aw-help-trigger:focus-visible,
button.aw-help-trigger:focus-visible,
.aw-ui button.aw-help-close:focus-visible,
button.aw-help-close:focus-visible,
.aw-help-footer a:focus-visible {
  outline: 2px solid var(--aw-accent, #ffc872);
  outline-offset: 2px;
}
.aw-help-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 1.35em;
  height: 1.35em;
  border-radius: 50%;
  background: #25334d;
  color: #f8fafc;
  font-weight: 700;
  font-size: 0.92em;
}
dialog.aw-help-dialog {
  box-sizing: border-box;
  pointer-events: auto;
  width: min(44em, calc(100dvw - 24px));
  max-height: calc(100dvh - 36px);
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 1.05em 1.2em;
  border-radius: var(--aw-radius, 12px);
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  background: #0c121e;
  color: #f3f6fb;
  box-shadow: 0 20px 52px rgb(0 0 0 / 0.72);
}
dialog.aw-help-dialog::backdrop {
  background: rgb(4 7 14 / 0.66);
}
/* dialog.aw-help-dialog opens via showModal() in the top layer with max-height: calc(100dvh - 36px),
   so it must not shrink by 196-328px for underlying canvas-layer toasts, captions, or banner pills
   (which would crush the Help modal to ~62px tall on 844x390 landscape phones). */
.aw-help-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75em;
  margin-bottom: 0.75em;
}
.aw-help-head > div {
  min-width: 0;
}
.aw-help-title {
  margin: 0;
  font-size: 1.12em;
  font-weight: 700;
  color: #f8fafc;
}
.aw-help-sub {
  margin: 0.18em 0 0;
  font-size: 0.84em;
  color: #cbd5e1;
}
.aw-ui button.aw-help-close,
button.aw-help-close {
  flex-shrink: 0;
  white-space: nowrap;
  min-width: 32px;
  min-height: 32px;
  padding: 0.28em 0.72em;
  border-radius: var(--aw-control-radius, 7px);
  border: 1px solid var(--aw-control-line, rgba(255, 255, 255, 0.28));
  background: #182235;
  color: #f8fafc;
  font: 600 0.84em/1.2 inherit;
  cursor: pointer;
}
.aw-ui button.aw-help-close:hover:not(:disabled),
button.aw-help-close:hover:not(:disabled) {
  background: #22304a;
  border-color: var(--aw-accent, #ffc872);
}
.aw-help-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(17.5em, 100%), 1fr));
  gap: 0.7em;
}
.aw-help-section {
  padding: 0.68em 0.78em;
  border-radius: 9px;
  border: 1px solid rgba(148, 163, 184, 0.26);
  background: #121a2a;
}
.aw-help-section-title {
  margin: 0 0 0.45em;
  font-size: 0.8em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #93c5fd;
}
.aw-help-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.42em;
}
.aw-help-row {
  display: flex;
  flex-direction: column;
  gap: 0.14em;
}
.aw-help-row-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.35em;
}
.aw-help-kbd {
  display: inline-block;
  padding: 0.08em 0.42em;
  border-radius: 5px;
  border: 1px solid rgba(148, 163, 184, 0.45);
  background: #1e293b;
  color: #f8fafc;
  font: 600 0.78em/1.25 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.aw-help-label {
  font-size: 0.86em;
  font-weight: 600;
  color: #f8fafc;
}
.aw-help-detail {
  font-size: 0.78em;
  color: #cbd5e1;
  line-height: 1.35;
}
.aw-help-footer {
  margin-top: 0.85em;
  padding-top: 0.65em;
  border-top: 1px solid rgba(148, 163, 184, 0.24);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em 1em;
  font-size: 0.82em;
  color: #cbd5e1;
}
.aw-help-build-group {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4em;
}
.aw-help-commit-link,
.aw-help-health-link {
  color: #7dd3fc;
  text-decoration: underline;
  text-underline-offset: 2px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.aw-help-commit-link:hover,
.aw-help-health-link:hover {
  color: #bae6fd;
}
@media (pointer: coarse) {
  .aw-ui button.aw-help-trigger,
  button.aw-help-trigger,
  .aw-ui button.aw-help-close,
  button.aw-help-close {
    min-width: 44px;
    min-height: 44px;
  }
  dialog.aw-help-dialog {
    width: min(44em, calc(100dvw - 24px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
    max-height: calc(100dvh - 36px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px));
  }
}
@media (prefers-reduced-motion: no-preference) {
  dialog.aw-help-dialog[open] {
    opacity: 1;
    translate: 0 0;
    transition: opacity 0.16s ease, translate 0.16s ease;
  }
  @starting-style {
    dialog.aw-help-dialog[open] {
      opacity: 0.01;
      translate: 0 8px;
    }
  }
}
@supports (content-visibility: auto) {
  .aw-help-section {
    content-visibility: auto;
    contain-intrinsic-size: auto 140px;
  }
}
@supports (reading-flow: grid-rows) {
  .aw-help-grid {
    reading-flow: grid-rows;
  }
}
@supports (text-box: trim-both cap alphabetic) {
  .aw-help-kbd,
  .aw-ui button.aw-help-close,
  button.aw-help-close {
    text-box: trim-both cap alphabetic;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-help-trigger,
  .aw-help-close,
  dialog.aw-help-dialog {
    transition: none;
    animation: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  dialog.aw-help-dialog,
  .aw-help-section,
  .aw-help-kbd {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-help-title,
  .aw-help-sub,
  .aw-help-section-title,
  .aw-help-label,
  .aw-help-detail,
  .aw-help-footer,
  .aw-help-glyph {
    color: CanvasText;
  }
  .aw-ui button.aw-help-trigger,
  button.aw-help-trigger,
  .aw-ui button.aw-help-close,
  button.aw-help-close {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ui button.aw-help-trigger:hover:not(:disabled),
  button.aw-help-trigger:hover:not(:disabled),
  .aw-ui button.aw-help-close:hover:not(:disabled),
  button.aw-help-close:hover:not(:disabled) {
    border-color: Highlight;
  }
  .aw-ui button.aw-help-trigger:disabled,
  button.aw-help-trigger:disabled,
  .aw-ui button.aw-help-close:disabled,
  button.aw-help-close:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-help-trigger:focus-visible,
  button.aw-help-trigger:focus-visible,
  .aw-ui button.aw-help-close:focus-visible,
  button.aw-help-close:focus-visible,
  .aw-help-footer a:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-help-commit-link,
  .aw-help-commit-link:hover,
  .aw-help-health-link,
  .aw-help-health-link:hover {
    color: LinkText;
  }
}
`;

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireHelpStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseHelpStyle(doc);
  }
  const style = doc.createElement('style');
  style.id = HELP_STYLE_ID;
  style.textContent = HELP_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return () => releaseHelpStyle(doc);
}

function releaseHelpStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already detached style elements.
    }
  }
}

const helpPanel: Panel = {
  id: HELP_PANEL_ID,
  area: 'top-right',
  order: 1,
  mount({ api, el }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    let ownerDoc: unknown = doc;
    let destroyed = false;
    let releaseStyle: (() => void) | null = acquireHelpStyle(doc);
    let healthAbort: AbortController | null = null;
    let healthFetched = false;
    let buildMeta: HelpBuildMetadata = resolveHelpBuildMetadata(api.buildInfo, doc);

    const titleId = uid('aw-help-title');
    const triggerBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-help-trigger',
        'aria-label': 'Help & Controls',
        'aria-keyshortcuts': '?',
        'aria-haspopup': 'dialog',
        'aria-expanded': 'false',
        title: 'Help & Controls (?)',
      },
      h('span', { class: 'aw-help-glyph', 'aria-hidden': 'true' }, '?'),
      h('span', {}, 'Help'),
    );

    const closeBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-help-close',
        'aria-label': 'Close Help & Controls',
      },
      'Close',
    );

    const kbdBindings: Array<{ readonly el: HTMLElement; readonly canonical: string }> = [];
    const grid = h(
      'div',
      { class: 'aw-help-grid' },
      ...HELP_CONTROL_SECTIONS.map((section) =>
        h(
          'section',
          { class: 'aw-help-section', 'data-help-section': section.id },
          h('h3', { class: 'aw-help-section-title' }, section.title),
          h(
            'ul',
            { class: 'aw-help-list' },
            ...section.items.map((item) =>
              h(
                'li',
                { class: 'aw-help-row' },
                h(
                  'div',
                  { class: 'aw-help-row-top' },
                  ...item.keys.map((k) => {
                    const kbd = h(
                      'kbd',
                      { class: 'aw-help-kbd' },
                      formatShortcut(k, { nav: win?.navigator }),
                    );
                    kbdBindings.push({ el: kbd, canonical: k });
                    return kbd;
                  }),
                  h('span', { class: 'aw-help-label' }, item.label),
                ),
                h('div', { class: 'aw-help-detail' }, item.detail),
              ),
            ),
          ),
        ),
      ),
    );
    const cancelLayoutPrime = primeKeyboardLayoutMap((layoutMap: KeyboardLayoutMapLike) => {
      if (destroyed) return;
      for (const b of kbdBindings) {
        setText(b.el, formatShortcut(b.canonical, { nav: win?.navigator, layoutMap }));
      }
    }, win?.navigator);

    const buildPrefix = h('span', {}, 'Running build:');
    const commitSlot = h('span', { 'data-help-build-slot': '1' });
    const healthLink = h(
      'a',
      {
        class: 'aw-help-health-link',
        href: buildMeta.healthUrl,
        target: '_blank',
        rel: 'noopener noreferrer',
      },
      '/health',
    );

    const renderBuildSlot = (meta: HelpBuildMetadata): void => {
      while (commitSlot.firstChild) commitSlot.firstChild.remove();
      if (meta.commit && meta.commitUrl) {
        const link = h(
          'a',
          {
            class: 'aw-help-commit-link',
            href: meta.commitUrl,
            target: '_blank',
            rel: 'noopener noreferrer',
            title: `Commit ${meta.commit}`,
            'data-help-commit': meta.commit,
          },
          meta.shortCommit,
        );
        commitSlot.append(link);
      } else {
        setText(commitSlot, meta.shortCommit);
      }
      setAttr(healthLink, 'href', meta.healthUrl);
    };
    renderBuildSlot(buildMeta);

    const footer = h(
      'footer',
      { class: 'aw-help-footer' },
      h('div', { class: 'aw-help-build-group' }, buildPrefix, commitSlot),
      healthLink,
    );

    const dialog = h(
      'dialog',
      {
        class: 'aw-help-dialog',
        closedby: 'any',
        'aria-labelledby': titleId,
        hidden: true,
      },
      h(
        'div',
        { class: 'aw-help-head' },
        h(
          'div',
          {},
          h('h2', { id: titleId, class: 'aw-help-title' }, 'Help & Controls'),
          h(
            'p',
            { class: 'aw-help-sub' },
            'Explore, fly, build, and share anywhere along the Ringworld.',
          ),
        ),
        closeBtn,
      ),
      grid,
      footer,
    );

    const maybeHydrateCommitFromHealth = (): void => {
      if (destroyed || buildMeta.commit || healthFetched) return;
      if (typeof fetch !== 'function' || !win?.location?.protocol?.startsWith('http')) return;
      healthFetched = true;
      healthAbort?.abort();
      healthAbort = typeof AbortController === 'function' ? new AbortController() : null;
      void fetch(buildMeta.healthUrl, {
        cache: 'no-store',
        ...(healthAbort ? { signal: healthAbort.signal } : {}),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((json: unknown) => {
          if (destroyed) return;
          const parsed = parseHealthBuildResponse(json);
          if (!parsed?.commit) return;
          buildMeta = {
            ...buildMeta,
            commit: parsed.commit,
            shortCommit: parsed.shortCommit ?? parsed.commit.slice(0, 7),
            commitUrl: parsed.commitUrl ?? buildMeta.commitUrl,
            builtAt: parsed.builtAt ?? buildMeta.builtAt,
          };
          renderBuildSlot(buildMeta);
        })
        .catch(() => {
          // Graceful fallback when /health is offline in tests or local static previews.
        });
    };

    const syncExpanded = (isOpen: boolean): void => {
      setAttr(triggerBtn, 'aria-expanded', isOpen ? 'true' : 'false');
    };

    const openModal = (): void => {
      if (destroyed || dialog.open) return;
      // Re-read dataset in case main.ts populated it after UI mount.
      if (!buildMeta.commit) {
        const refreshed = resolveHelpBuildMetadata(api.buildInfo, doc);
        if (refreshed.commit) {
          buildMeta = refreshed;
          renderBuildSlot(buildMeta);
        }
      }
      api.exitPointerLock?.();
      api.releaseGameInput?.();
      dialog.hidden = false;
      try {
        if (typeof dialog.showModal === 'function') dialog.showModal();
        else dialog.setAttribute('open', '');
      } catch {
        dialog.setAttribute('open', '');
      }
      syncExpanded(true);
      maybeHydrateCommitFromHealth();
    };

    const closeModal = (restoreFocus = false): void => {
      if (!dialog.open) {
        dialog.hidden = true;
        return;
      }
      try {
        if (typeof dialog.close === 'function') dialog.close();
        else dialog.removeAttribute('open');
      } catch {
        dialog.removeAttribute('open');
      }
      dialog.hidden = true;
      syncExpanded(false);
      if (restoreFocus && !destroyed) {
        try {
          triggerBtn.focus();
        } catch {
          // Ignore focus errors in detached documents.
        }
      }
    };

    const onTriggerClick = (): void => {
      if (dialog.open) closeModal(false);
      else openModal();
    };
    const onCloseClick = (): void => {
      closeModal(true);
    };
    const onDialogClick = (ev: MouseEvent): void => {
      if (ev.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (
        ev.clientX < rect.left ||
        ev.clientX > rect.right ||
        ev.clientY < rect.top ||
        ev.clientY > rect.bottom
      ) {
        closeModal(true);
      }
    };
    const onDialogCancel = (ev: Event): void => {
      ev.preventDefault();
      closeModal(true);
    };
    const onDialogClose = (): void => {
      dialog.hidden = true;
      syncExpanded(false);
    };
    const onWindowKeyDown = (ev: KeyboardEvent): void => {
      if (destroyed) return;
      if (shouldCloseHelpOnEscape(ev, doc, dialog, ownerDoc)) {
        ev.preventDefault();
        ev.stopPropagation?.();
        closeModal(true);
        return;
      }
      if (shouldHandleHelpHotkey(ev, doc, dialog)) {
        ev.preventDefault();
        if (dialog.open) closeModal(true);
        else openModal();
      }
    };
    const onOpenEvent = (ev: Event): void => {
      if (destroyed) return;
      const d = (ev as CustomEvent<{ open?: boolean } | undefined>).detail;
      if (d && typeof d === 'object' && !Array.isArray(d) && Object.hasOwn(d, 'open')) {
        if (typeof d.open === 'boolean') {
          if (d.open) openModal();
          else closeModal(false);
          return;
        }
      }
      openModal();
    };

    triggerBtn.addEventListener('click', onTriggerClick);
    closeBtn.addEventListener('click', onCloseClick);
    dialog.addEventListener('click', onDialogClick);
    dialog.addEventListener('cancel', onDialogCancel);
    dialog.addEventListener('close', onDialogClose);
    doc.addEventListener(HELP_OPEN_EVENT, onOpenEvent);
    win?.addEventListener('keydown', onWindowKeyDown, true);

    el.append(triggerBtn, dialog);

    return {
      render() {
        // Static control guide; build metadata hydrated on mount/open.
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        ownerDoc = NO_ACTIVE_DOC;
        cancelLayoutPrime();
        healthAbort?.abort();
        healthAbort = null;
        if (dialog.open) closeModal(false);
        triggerBtn.removeEventListener('click', onTriggerClick);
        closeBtn.removeEventListener('click', onCloseClick);
        dialog.removeEventListener('click', onDialogClick);
        dialog.removeEventListener('cancel', onDialogCancel);
        dialog.removeEventListener('close', onDialogClose);
        doc.removeEventListener(HELP_OPEN_EVENT, onOpenEvent);
        win?.removeEventListener('keydown', onWindowKeyDown, true);
        releaseStyle?.();
        releaseStyle = null;
      },
    };
  },
};

export default helpPanel;
