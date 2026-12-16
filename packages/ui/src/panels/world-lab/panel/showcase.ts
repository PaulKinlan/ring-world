import { h } from '../../../dom.ts';
import type { UiApi } from '../../../types.ts';
import {
  buildShowcaseCardUrl,
  WORLD_LAB_SHOWCASE_CARDS,
  WORLD_LAB_SHOWCASE_CATEGORIES,
} from '../types.ts';
import { copyWorldLabUrl } from './helpers.ts';
import {
  populateGeneratorOptions,
  syncControls,
  type WorldLabDomRefs,
  type WorldLabState,
} from './sync.ts';

/** Builds the Showcase Search + Category Filters + 1-Click Showcase Card section. */
export function buildShowcaseSection(
  api: UiApi,
  doc: Document,
  state: WorldLabState,
  refs: WorldLabDomRefs,
  toast: (msg: string) => void,
): HTMLElement {
  const showcaseSearchInput = h('input', {
    type: 'search',
    role: 'searchbox',
    class: 'aw-worldlab-search',
    'aria-label': 'Filter showcase worlds and generators',
    placeholder: 'Search showcases, generators, or biomes…',
    autocomplete: 'off',
  }) as HTMLInputElement;
  refs.showcaseSearchInput = showcaseSearchInput;
  showcaseSearchInput.addEventListener('input', () => {
    if (state.destroyed) return;
    state.showcaseQuery = showcaseSearchInput.value;
    syncControls(doc, state, refs);
  });

  const showcaseClearBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-worldlab-search-clear',
      'data-action': 'clear-showcase-search',
      hidden: true,
    },
    'Clear',
  ) as HTMLButtonElement;
  refs.showcaseClearBtn = showcaseClearBtn;
  showcaseClearBtn.addEventListener('click', () => {
    if (state.destroyed) return;
    state.showcaseQuery = '';
    state.activeShowcaseCategory = 'all';
    syncControls(doc, state, refs);
    showcaseSearchInput.focus();
  });

  const showcaseSearchRow = h(
    'div',
    { class: 'aw-worldlab-search-row' },
    showcaseSearchInput,
    showcaseClearBtn,
  );

  refs.showcaseFilterButtons = new Map();
  const showcaseFilterRow = h('div', {
    class: 'aw-worldlab-cat-filters',
    role: 'group',
    'aria-label': 'Filter showcase worlds by category',
  });
  for (const cat of WORLD_LAB_SHOWCASE_CATEGORIES) {
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'aw-worldlab-cat-filter',
        'data-showcase-category': cat.id,
        'aria-pressed': String(cat.id === state.activeShowcaseCategory),
      },
      cat.label,
    ) as HTMLButtonElement;
    btn.addEventListener('click', () => {
      if (state.destroyed) return;
      state.activeShowcaseCategory = cat.id;
      syncControls(doc, state, refs);
    });
    refs.showcaseFilterButtons.set(cat.id, btn);
    showcaseFilterRow.append(btn);
  }
  refs.showcaseCountEl = h(
    'span',
    {
      class: 'aw-worldlab-showcase-count',
      'data-showcase-count': '',
      role: 'status',
      'aria-live': 'polite',
    },
    `${WORLD_LAB_SHOWCASE_CARDS.length} showcases`,
  );

  refs.showcaseButtons = new Map();
  refs.showcaseItems = new Map();
  const showcaseRow = h('div', {
    class: 'aw-worldlab-showcases',
    role: 'group',
    'aria-label': '1-click showcase worlds',
  });
  for (const card of WORLD_LAB_SHOWCASE_CARDS) {
    const pairingsList = card.pairingFlags?.join(', ') ?? '';
    const btn = h(
      'button',
      {
        type: 'button',
        class: 'aw-worldlab-showcase',
        'data-showcase': card.id,
        ...(pairingsList ? { 'data-showcase-pairings': pairingsList } : {}),
        ...(pairingsList
          ? { title: `${card.label} (${card.generator}) · Pairs with: ${pairingsList}` }
          : { title: `${card.label} (${card.generator})` }),
        'aria-pressed': 'false',
      },
      h('span', {}, card.label),
      h('span', { class: 'aw-worldlab-showcase-tag' }, card.tag),
    ) as HTMLButtonElement;
    btn.addEventListener('click', () => {
      if (state.destroyed) return;
      state.selection = {
        preset: card.preset,
        ends: card.ends,
        bands: card.bands,
        generator: card.generator,
        ...(state.selection.seed !== undefined ? { seed: state.selection.seed } : {}),
        livingExplore: state.selection.livingExplore !== false,
      };
      populateGeneratorOptions(doc, state, refs);
      syncControls(doc, state, refs);
    });

    const cardCopyBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-worldlab-showcase-copy',
        'data-action': 'copy-showcase-link',
        'data-showcase-copy': card.id,
        'aria-label': `Copy shareable link for ${card.label}`,
        title: `Copy launch link for ${card.label} (${card.generator})`,
      },
      'Copy Link',
    ) as HTMLButtonElement;
    cardCopyBtn.addEventListener('click', () => {
      if (state.destroyed) return;
      const relUrl = buildShowcaseCardUrl(state.currentHref, card, {
        ...(state.selection.seed !== undefined ? { seed: state.selection.seed } : {}),
        livingExplore: state.selection.livingExplore !== false,
      });
      const full = `${api.origin ?? doc.defaultView?.location?.origin ?? 'https://arcward.app'}${relUrl}`;
      copyWorldLabUrl(
        api,
        doc,
        full,
        () => {
          if (!state.destroyed && refs.copyStatusEl) {
            refs.copyStatusEl.textContent = `Copied ${card.label} link.`;
          }
          if (!state.destroyed) toast(`Copied ${card.label} link`);
        },
        () => {
          if (!state.destroyed && refs.copyStatusEl) {
            refs.copyStatusEl.textContent = 'Could not copy shareable link.';
          }
          if (!state.destroyed) toast('Could not copy link');
        },
      );
    });

    const itemWrap = h(
      'div',
      { class: 'aw-worldlab-showcase-item', 'data-showcase-item': card.id },
      btn,
      cardCopyBtn,
    );
    refs.showcaseButtons.set(card.id, btn);
    refs.showcaseItems.set(card.id, itemWrap);
    showcaseRow.append(itemWrap);
  }

  refs.showcaseEmptyEl = h(
    'p',
    { class: 'aw-worldlab-showcase-empty', 'data-showcase-empty': 'true', hidden: true },
    'No showcase worlds match your search or category filter.',
  ) as HTMLParagraphElement;

  return h(
    'div',
    { class: 'aw-worldlab-section' },
    h(
      'div',
      { class: 'aw-worldlab-showcase-head' },
      h('span', { class: 'aw-worldlab-label' }, '1-Click Showcase Presets'),
      refs.showcaseCountEl,
    ),
    showcaseSearchRow,
    showcaseFilterRow,
    showcaseRow,
    refs.showcaseEmptyEl,
  );
}
