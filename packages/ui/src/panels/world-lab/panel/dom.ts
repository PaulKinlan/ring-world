import { h, setAttr, uid } from '../../../dom.ts';
import { formatShortcut } from '../../../key-labels.ts';
import type { UiApi } from '../../../types.ts';
import {
  buildWorldLabUrl,
  extractWorldSeedFromHref,
  presetById,
  rollWorldLabSeed,
  sanitizeWorldSeedSlug,
  WORLD_LAB_APPLY_EVENT,
  WORLD_LAB_BAND_OPTIONS,
  WORLD_LAB_PRESETS,
  type WorldLabApplyDetail,
  type WorldLabBands,
  type WorldLabPresetId,
  type WorldLabSelection,
} from '../types.ts';
import { copyWorldLabUrl, isCleanView, releaseForDialog } from './helpers.ts';
import { buildShowcaseSection } from './showcase.ts';
import { acquireStyle, releaseStyle } from './styles.ts';
import {
  createEmptyRefs,
  populateGeneratorOptions,
  syncControls,
  type WorldLabDomRefs,
  type WorldLabState,
} from './sync.ts';

/** Owns the World Lab launcher button, `<dialog>` DOM tree, and open/close lifecycle. */
export function createWorldLabControllerDom(
  api: UiApi,
  el: HTMLElement,
  doc: Document,
  state: WorldLabState,
  toast: (msg: string) => void,
  shouldHandleEscape: (e: KeyboardEvent) => boolean,
) {
  let refs: WorldLabDomRefs = createEmptyRefs();

  const setStyleActive = (need: boolean): void => {
    if (need === state.styleAcquired) return;
    state.styleAcquired = need;
    if (need) acquireStyle(doc);
    else releaseStyle(doc);
  };

  const syncClosedState = (): void => {
    if (refs.openBtn) setAttr(refs.openBtn, 'aria-expanded', 'false');
    if (!state.dialogWasOpen) return;
    state.dialogWasOpen = false;
    const target = state.returnFocusEl?.isConnected ? state.returnFocusEl : refs.openBtn;
    state.returnFocusEl = null;
    if (!state.destroyed && target?.isConnected && typeof target.focus === 'function') {
      target.focus();
    }
  };

  const closeDialog = (): void => {
    const dlg = refs.dialog;
    if (!dlg) return;
    if (dlg.open) {
      if (typeof dlg.close === 'function') dlg.close();
      else dlg.removeAttribute('open');
    }
    syncClosedState();
  };

  const openDialog = (): void => {
    const dlg = refs.dialog;
    if (state.destroyed || !state.active || !dlg || dlg.open || isCleanView(el, doc)) return;
    const prev = doc.activeElement as HTMLElement | null;
    state.returnFocusEl = prev && prev !== doc.body ? prev : refs.openBtn;
    releaseForDialog(api, doc);
    populateGeneratorOptions(doc, state, refs);
    syncControls(doc, state, refs);
    state.dialogWasOpen = true;
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else setAttr(dlg, 'open', '');
    if (refs.openBtn) setAttr(refs.openBtn, 'aria-expanded', 'true');
    refs.closeBtn?.focus();
  };

  const ensureDom = (): void => {
    if (refs.openBtn && refs.dialog) return;
    const dialogId = uid('world-lab-dialog');
    const titleId = uid('world-lab-title');
    const genSelectId = uid('world-lab-gen');
    const seedInputId = uid('world-lab-seed');

    const openBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-worldlab-open',
        'aria-haspopup': 'dialog',
        'aria-controls': dialogId,
        'aria-expanded': 'false',
        'aria-keyshortcuts': 'Alt+Shift+0',
        title: `Open World Lab geometry & generator switcher (${formatShortcut('Alt+Shift+0', { nav: doc.defaultView?.navigator })})`,
      },
      'World Lab',
    ) as HTMLButtonElement;
    refs.openBtn = openBtn;
    openBtn.addEventListener('click', () => {
      if (!state.destroyed) openDialog();
    });

    const closeBtn = h(
      'button',
      { type: 'button', 'aria-label': 'Close World Lab' },
      'Close',
    ) as HTMLButtonElement;
    refs.closeBtn = closeBtn;
    closeBtn.addEventListener('click', () => {
      if (!state.destroyed) closeDialog();
    });

    const showcaseSection = buildShowcaseSection(api, doc, state, refs, toast);

    refs.presetButtons = new Map();
    const presetGrid = h('div', {
      class: 'aw-worldlab-presets',
      role: 'group',
      'aria-label': 'Geometry preset',
    });
    for (const p of WORLD_LAB_PRESETS) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-worldlab-card',
          'data-preset': p.id,
          'aria-pressed': 'false',
        },
        h('span', { class: 'aw-worldlab-card-name' }, p.label),
        h('span', { class: 'aw-worldlab-card-dim' }, p.dimensions),
        h('span', { class: 'aw-worldlab-card-desc' }, p.description),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (state.destroyed) return;
        state.selection = {
          preset: p.id,
          ends: p.ends,
          bands: p.defaultBands,
          generator: p.defaultGenerator,
          ...(state.selection.seed !== undefined ? { seed: state.selection.seed } : {}),
          livingExplore: state.selection.livingExplore !== false,
        };
        populateGeneratorOptions(doc, state, refs);
        syncControls(doc, state, refs);
      });
      refs.presetButtons.set(p.id, btn);
      presetGrid.append(btn);
    }

    refs.bandButtons = new Map();
    const bandGrid = h('div', {
      class: 'aw-worldlab-bands',
      role: 'group',
      'aria-label': 'Cylinder banding option',
    });
    for (const opt of WORLD_LAB_BAND_OPTIONS) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-worldlab-band',
          'data-bands': String(opt.bands),
          'aria-pressed': 'false',
        },
        h('span', { class: 'aw-worldlab-card-name' }, opt.label),
        h('span', { class: 'aw-worldlab-card-desc' }, opt.description),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (state.destroyed || state.selection.ends !== 'caps') return;
        const nextGen = opt.bands === 6 ? 'oneill-banded-v1' : 'oneill-habitat-v1';
        const nextPreset: WorldLabPresetId =
          state.selection.preset === 'deep-cylinder'
            ? 'deep-cylinder'
            : opt.bands === 6
              ? 'banded-cylinder'
              : 'closed-cylinder';
        state.selection = {
          ...state.selection,
          preset: nextPreset,
          bands: opt.bands,
          generator: nextGen,
        };
        populateGeneratorOptions(doc, state, refs);
        syncControls(doc, state, refs);
      });
      refs.bandButtons.set(opt.bands, btn);
      bandGrid.append(btn);
    }
    refs.bandNoteEl = h('p', { class: 'aw-worldlab-note' }) as HTMLParagraphElement;

    const genSelect = h('select', {
      id: genSelectId,
      class: 'aw-worldlab-select',
      'aria-label': 'World generator profile',
    }) as HTMLSelectElement;
    refs.genSelect = genSelect;
    genSelect.addEventListener('change', () => {
      if (state.destroyed) return;
      const nextId = genSelect.value;
      const opt = state.generators.find((g) => g.id === nextId);
      const nextEnds = opt?.recommendedEnds ?? state.selection.ends;
      const nextBands: WorldLabBands =
        nextEnds === 'caps' ? (opt?.recommendedBands ?? state.selection.bands) : 1;
      const nextPreset: WorldLabPresetId =
        nextEnds === 'rim'
          ? 'open-ring'
          : state.selection.preset === 'deep-cylinder'
            ? 'deep-cylinder'
            : nextBands === 6
              ? 'banded-cylinder'
              : 'closed-cylinder';
      state.selection = {
        preset: nextPreset,
        ends: nextEnds,
        bands: nextBands,
        generator: nextId,
        ...(state.selection.seed !== undefined ? { seed: state.selection.seed } : {}),
        livingExplore: state.selection.livingExplore !== false,
      };
      syncControls(doc, state, refs);
    });
    refs.genCategoryEl = h(
      'span',
      { class: 'aw-worldlab-cat-badge', 'data-gen-category': 'Classic' },
      'Classic',
    );
    refs.genDescEl = h('p', { class: 'aw-worldlab-note' }) as HTMLParagraphElement;

    const seedInput = h('input', {
      id: seedInputId,
      type: 'text',
      class: 'aw-worldlab-seed-input',
      maxlength: '48',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'World seed or ring name',
      value: extractWorldSeedFromHref(state.currentHref),
    }) as HTMLInputElement;
    refs.seedInput = seedInput;
    seedInput.addEventListener('input', () => {
      if (state.destroyed) return;
      const clean = sanitizeWorldSeedSlug(seedInput.value);
      const baseSeed = extractWorldSeedFromHref(state.currentHref);
      if (clean && clean !== baseSeed) {
        state.selection = { ...state.selection, seed: clean };
      } else {
        const { seed: _removed, ...rest } = state.selection;
        state.selection = rest;
      }
      syncControls(doc, state, refs);
    });

    const seedRollBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-worldlab-secondary aw-worldlab-seed-roll',
        'data-action': 'randomize-seed',
      },
      'Randomize Seed',
    ) as HTMLButtonElement;
    seedRollBtn.addEventListener('click', () => {
      if (state.destroyed) return;
      state.seedRollCounter += 1;
      const curSeed =
        state.selection.seed ??
        sanitizeWorldSeedSlug(seedInput.value) ??
        extractWorldSeedFromHref(state.currentHref);
      const nextSeed = rollWorldLabSeed(curSeed, state.seedRollCounter);
      state.selection = { ...state.selection, seed: nextSeed };
      seedInput.value = nextSeed;
      syncControls(doc, state, refs);
      if (refs.copyStatusEl) refs.copyStatusEl.textContent = `Rolled seed: ${nextSeed}.`;
    });

    refs.physicsGravityEl = h(
      'span',
      { class: 'aw-worldlab-metric-v', 'data-metric': 'gravity' },
      '',
    );
    refs.physicsDiameterEl = h(
      'span',
      { class: 'aw-worldlab-metric-v', 'data-metric': 'diameter' },
      '',
    );
    refs.physicsSpinEl = h('span', { class: 'aw-worldlab-metric-v', 'data-metric': 'spin' }, '');
    refs.physicsPeriodEl = h(
      'span',
      { class: 'aw-worldlab-metric-v', 'data-metric': 'period' },
      '',
    );
    refs.physicsZeroGEl = h('span', { class: 'aw-worldlab-metric-v', 'data-metric': 'zero-g' }, '');

    const metric = (label: string, valEl: HTMLElement) =>
      h(
        'div',
        { class: 'aw-worldlab-metric' },
        h('span', { class: 'aw-worldlab-metric-k' }, label),
        valEl,
      );

    refs.physicsSectionEl = h(
      'div',
      { class: 'aw-worldlab-section', 'data-section': 'cylinder-physics', hidden: true },
      h('span', { class: 'aw-worldlab-label' }, 'Cylinder Rotational Physics'),
      h(
        'div',
        { class: 'aw-worldlab-physics' },
        metric('Rim Gravity g₀', refs.physicsGravityEl),
        metric('Diameter 2R', refs.physicsDiameterEl),
        metric('Rim Spin v_rim', refs.physicsSpinEl),
        metric('Rotation Period T', refs.physicsPeriodEl),
        metric('0g Axis Altitude', refs.physicsZeroGEl),
      ),
    ) as HTMLDivElement;

    refs.urlCodeEl = h('code', { class: 'aw-worldlab-url' });

    refs.livingSwitchBadge = h('span', { class: 'aw-worldlab-switch-badge' }, 'ON');
    refs.livingSwitchBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-worldlab-switch',
        role: 'switch',
        'aria-checked': 'true',
        'data-action': 'toggle-living-explore',
      },
      'Launch with Living Explore',
      refs.livingSwitchBadge,
    ) as HTMLButtonElement;
    refs.livingSwitchBtn.addEventListener('click', () => {
      if (state.destroyed) return;
      state.selection = {
        ...state.selection,
        livingExplore: state.selection.livingExplore === false,
      };
      syncControls(doc, state, refs);
    });

    refs.copyStatusEl = h('p', {
      class: 'aw-worldlab-copy-status',
      role: 'status',
      'aria-live': 'polite',
      'data-status': 'copy',
    }) as HTMLParagraphElement;

    const copyBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-worldlab-secondary',
        'data-action': 'copy-link',
      },
      'Copy Shareable World Link',
    ) as HTMLButtonElement;
    copyBtn.addEventListener('click', () => {
      if (state.destroyed) return;
      const targetUrl = buildWorldLabUrl(state.currentHref, state.selection);
      const full = `${api.origin ?? doc.defaultView?.location?.origin ?? 'https://arcward.app'}${targetUrl}`;
      copyWorldLabUrl(
        api,
        doc,
        full,
        () => {
          if (!state.destroyed && refs.copyStatusEl) {
            refs.copyStatusEl.textContent = 'Copied shareable World Lab link.';
          }
          if (!state.destroyed) toast('Copied World Lab link');
        },
        () => {
          if (!state.destroyed && refs.copyStatusEl) {
            refs.copyStatusEl.textContent = 'Could not copy shareable link.';
          }
          if (!state.destroyed) toast('Could not copy link');
        },
      );
    });

    const launchBtn = h(
      'button',
      { type: 'button', class: 'aw-worldlab-primary', 'data-action': 'launch' },
      'Apply World',
    ) as HTMLButtonElement;
    launchBtn.addEventListener('click', () => {
      if (state.destroyed) return;
      const url = buildWorldLabUrl(state.currentHref, state.selection);
      const sel: WorldLabSelection = { ...state.selection };
      const presetLabel = presetById(sel.preset).label;
      closeDialog();
      toast(`Launching ${presetLabel} (${sel.generator})`);
      doc.dispatchEvent(
        new CustomEvent<WorldLabApplyDetail>(WORLD_LAB_APPLY_EVENT, {
          detail: { selection: sel, url },
        }),
      );
    });

    refs.subEl = h(
      'p',
      { class: 'aw-worldlab-sub' },
      `Switch between Open Rings, Closed Cylinders, Deep Cylinders, and ${state.generators.length} pluggable worldgen profiles.`,
    ) as HTMLParagraphElement;

    const dlg = h(
      'dialog',
      {
        id: dialogId,
        class: 'aw-worldlab-dialog',
        closedby: 'any',
        'aria-labelledby': titleId,
      },
      h(
        'div',
        { class: 'aw-worldlab-head' },
        h('h2', { id: titleId, class: 'aw-worldlab-title' }, 'World Lab · Geometry & Generator'),
        closeBtn,
      ),
      refs.subEl,
      showcaseSection,
      h(
        'div',
        { class: 'aw-worldlab-section' },
        h('span', { class: 'aw-worldlab-label' }, 'Geometry Preset'),
        presetGrid,
      ),
      h(
        'div',
        { class: 'aw-worldlab-section' },
        h('span', { class: 'aw-worldlab-label' }, 'Cylinder Banding'),
        bandGrid,
        refs.bandNoteEl,
      ),
      refs.physicsSectionEl,
      h(
        'div',
        { class: 'aw-worldlab-section' },
        h(
          'div',
          { class: 'aw-worldlab-gen-head' },
          h('label', { class: 'aw-worldlab-label', for: genSelectId }, 'World Generator Profile'),
          refs.genCategoryEl,
        ),
        genSelect,
        refs.genDescEl,
      ),
      h(
        'div',
        { class: 'aw-worldlab-section' },
        h('label', { class: 'aw-worldlab-label', for: seedInputId }, 'World Seed / Ring Name'),
        h('div', { class: 'aw-worldlab-seed-row' }, seedInput, seedRollBtn),
      ),
      h(
        'div',
        { class: 'aw-worldlab-section' },
        h('span', { class: 'aw-worldlab-label' }, 'Shareable Link'),
        refs.urlCodeEl,
      ),
      h(
        'div',
        { class: 'aw-worldlab-footer' },
        refs.livingSwitchBtn,
        h('div', { class: 'aw-worldlab-actions' }, copyBtn, launchBtn),
      ),
      refs.copyStatusEl,
    ) as HTMLDialogElement;

    refs.dialog = dlg;
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeDialog();
    });
    dlg.addEventListener('close', () => {
      if (!state.destroyed) syncClosedState();
    });
    dlg.addEventListener('keydown', (e) => {
      if (!shouldHandleEscape(e)) return;
      e.preventDefault();
      e.stopPropagation();
      closeDialog();
    });
    dlg.addEventListener('click', (e) => {
      if (e.target !== dlg) return;
      const r = dlg.getBoundingClientRect();
      const inside =
        e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inside) closeDialog();
    });

    el.replaceChildren(openBtn, dlg);
    populateGeneratorOptions(doc, state, refs);
    syncControls(doc, state, refs);
  };

  const teardownDom = (): void => {
    closeDialog();
    refs = createEmptyRefs();
    state.activeShowcaseCategory = 'all';
    state.showcaseQuery = '';
    state.seedRollCounter = 0;
    el.replaceChildren();
    el.hidden = true;
    setStyleActive(false);
  };

  return {
    getDialog: () => refs.dialog,
    setStyleActive,
    ensureDom,
    syncAndPopulate: () => {
      populateGeneratorOptions(doc, state, refs);
      syncControls(doc, state, refs);
    },
    openDialog,
    closeDialog,
    teardownDom,
  };
}
