// Lazy dialog body & build-metadata hydration for `panels/help` (#5323, #5374).
import { h, setAttr, setText } from '../../dom.ts';
import {
  formatShortcut,
  type KeyboardLayoutMapLike,
  primeKeyboardLayoutMap,
} from '../../key-labels.ts';
import type { UiApi } from '../../types.ts';
import { HELP_CSS } from './css.ts';
import { upgradeHelpStyle } from './trigger-style.ts';
import {
  HELP_CONTROL_SECTIONS,
  type HelpBuildMetadata,
  parseHealthBuildResponse,
  resolveHelpBuildMetadata,
} from './types.ts';

export interface HydratedHelpDialog {
  readonly prepareOpen: () => void;
  readonly destroy: () => void;
}

export function hydrateHelpDialog(opts: {
  readonly api: UiApi;
  readonly doc: Document;
  readonly win: Window | null;
  readonly dialog: HTMLDialogElement;
  readonly titleId: string;
  readonly onRequestClose: () => void;
  readonly isDestroyed: () => boolean;
}): HydratedHelpDialog {
  const { api, doc, win, dialog, titleId, onRequestClose, isDestroyed } = opts;
  upgradeHelpStyle(doc, HELP_CSS);

  let healthAbort: AbortController | null = null;
  let healthFetched = false;
  let buildMeta: HelpBuildMetadata = resolveHelpBuildMetadata(api.buildInfo, doc);

  const closeBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-help-close',
      'aria-label': 'Close Help & Controls',
    },
    'Close',
  );
  closeBtn.addEventListener('click', onRequestClose);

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
    if (isDestroyed()) return;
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
  const changelogLink = h(
    'a',
    {
      class: 'aw-help-health-link',
      href: '/changelog',
      target: '_blank',
      rel: 'noopener noreferrer',
      'data-help-link': 'changelog',
    },
    'Changelog',
  );
  const benchmarksLink = h(
    'a',
    {
      class: 'aw-help-health-link',
      href: '/benchmarks',
      target: '_blank',
      rel: 'noopener noreferrer',
      'data-help-link': 'benchmarks',
    },
    'Benchmarks',
  );
  // Privacy and terms (task launch-privacy-and-terms, #5899).
  const legalLink = (path: 'privacy' | 'terms', label: string): HTMLElement =>
    h(
      'a',
      {
        class: 'aw-help-health-link',
        href: `/legal/${path}`,
        target: '_blank',
        rel: 'noopener noreferrer',
        'data-help-link': path,
      },
      label,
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
    h(
      'nav',
      { class: 'aw-help-build-group', 'aria-label': 'Release notes, benchmarks, and status' },
      healthLink,
      h('span', { 'aria-hidden': 'true' }, '·'),
      changelogLink,
      h('span', { 'aria-hidden': 'true' }, '·'),
      benchmarksLink,
    ),
    h(
      'nav',
      { class: 'aw-help-build-group', 'aria-label': 'Privacy and terms' },
      legalLink('privacy', 'Privacy'),
      h('span', { 'aria-hidden': 'true' }, '·'),
      legalLink('terms', 'Terms'),
    ),
  );

  const existingTitle =
    typeof dialog.querySelector === 'function' ? dialog.querySelector('.aw-help-title') : null;
  const titleHeading =
    existingTitle ?? h('h2', { id: titleId, class: 'aw-help-title' }, 'Help & Controls');
  dialog.replaceChildren(
    h(
      'div',
      { class: 'aw-help-head' },
      h(
        'div',
        {},
        titleHeading,
        h(
          'p',
          { class: 'aw-help-sub' },
          'Default controls. Close Help and press ? to search current bindings when enabled.',
        ),
      ),
      closeBtn,
    ),
    grid,
    footer,
  );
  dialog.setAttribute('aria-labelledby', titleId);

  const maybeHydrateCommitFromHealth = (): void => {
    if (isDestroyed() || buildMeta.commit || healthFetched) return;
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
        if (isDestroyed()) return;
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

  return {
    prepareOpen() {
      if (!buildMeta.commit) {
        const refreshed = resolveHelpBuildMetadata(api.buildInfo, doc);
        if (refreshed.commit) {
          buildMeta = refreshed;
          renderBuildSlot(buildMeta);
        }
      }
      maybeHydrateCommitFromHealth();
    },
    destroy() {
      cancelLayoutPrime();
      healthAbort?.abort();
      healthAbort = null;
      closeBtn.removeEventListener('click', onRequestClose);
    },
  };
}
