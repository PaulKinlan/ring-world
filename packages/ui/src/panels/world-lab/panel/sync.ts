import { h, setAttr } from '../../../dom.ts';
import {
  buildWorldLabUrl,
  computeCylinderPhysicsReadout,
  extractWorldSeedFromHref,
  filterWorldLabShowcaseCards,
  formatCylinderPhysicsReadout,
  WORLD_LAB_SHOWCASE_CARDS,
  WORLD_LAB_SHOWCASE_CATEGORIES,
  type WorldLabBands,
  type WorldLabGeneratorOption,
  type WorldLabPresetId,
  type WorldLabSelection,
  type WorldLabShowcaseCategory,
  type WorldLabSpecPhysics,
} from '../types.ts';

export interface WorldLabState {
  destroyed: boolean;
  active: boolean;
  styleAcquired: boolean;
  currentHref: string;
  selection: WorldLabSelection;
  generators: readonly WorldLabGeneratorOption[];
  specPhysics: WorldLabSpecPhysics | undefined;
  activeShowcaseCategory: WorldLabShowcaseCategory;
  showcaseQuery: string;
  seedRollCounter: number;
  dialogWasOpen: boolean;
  returnFocusEl: HTMLElement | null;
}

export interface WorldLabDomRefs {
  openBtn: HTMLButtonElement | null;
  dialog: HTMLDialogElement | null;
  subEl: HTMLParagraphElement | null;
  closeBtn: HTMLButtonElement | null;
  presetButtons: Map<WorldLabPresetId, HTMLButtonElement>;
  showcaseButtons: Map<string, HTMLButtonElement>;
  showcaseItems: Map<string, HTMLElement>;
  showcaseFilterButtons: Map<WorldLabShowcaseCategory, HTMLButtonElement>;
  showcaseSearchInput: HTMLInputElement | null;
  showcaseClearBtn: HTMLButtonElement | null;
  showcaseEmptyEl: HTMLParagraphElement | null;
  showcaseCountEl: HTMLElement | null;
  bandButtons: Map<WorldLabBands, HTMLButtonElement>;
  bandNoteEl: HTMLParagraphElement | null;
  physicsSectionEl: HTMLDivElement | null;
  physicsGravityEl: HTMLElement | null;
  physicsDiameterEl: HTMLElement | null;
  physicsSpinEl: HTMLElement | null;
  physicsPeriodEl: HTMLElement | null;
  physicsZeroGEl: HTMLElement | null;
  genSelect: HTMLSelectElement | null;
  genCategoryEl: HTMLElement | null;
  genDescEl: HTMLParagraphElement | null;
  seedInput: HTMLInputElement | null;
  urlCodeEl: HTMLElement | null;
  livingSwitchBtn: HTMLButtonElement | null;
  livingSwitchBadge: HTMLElement | null;
  copyStatusEl: HTMLParagraphElement | null;
}

/** Creates empty nullable DOM reference storage for a mounted World Lab instance. */
export function createEmptyRefs(): WorldLabDomRefs {
  return {
    openBtn: null,
    dialog: null,
    subEl: null,
    closeBtn: null,
    presetButtons: new Map(),
    showcaseButtons: new Map(),
    showcaseItems: new Map(),
    showcaseFilterButtons: new Map(),
    showcaseSearchInput: null,
    showcaseClearBtn: null,
    showcaseEmptyEl: null,
    showcaseCountEl: null,
    bandButtons: new Map(),
    bandNoteEl: null,
    physicsSectionEl: null,
    physicsGravityEl: null,
    physicsDiameterEl: null,
    physicsSpinEl: null,
    physicsPeriodEl: null,
    physicsZeroGEl: null,
    genSelect: null,
    genCategoryEl: null,
    genDescEl: null,
    seedInput: null,
    urlCodeEl: null,
    livingSwitchBtn: null,
    livingSwitchBadge: null,
    copyStatusEl: null,
  };
}

/** Rebuilds `<select>` generator optgroups/options and selects `state.selection.generator`. */
export function populateGeneratorOptions(
  doc: Document,
  state: WorldLabState,
  refs: WorldLabDomRefs,
): void {
  if (!refs.genSelect) return;
  const frag = doc.createDocumentFragment();
  let hasSelected = false;
  const hasCategories = state.generators.some((g) => Boolean(g.category));
  if (hasCategories) {
    const groups = new Map<string, HTMLOptGroupElement>();
    for (const g of state.generators) {
      if (g.id === state.selection.generator) hasSelected = true;
      const cat = g.category ?? 'Classic';
      let grp = groups.get(cat);
      if (!grp) {
        grp = h('optgroup', { label: cat }) as HTMLOptGroupElement;
        groups.set(cat, grp);
        frag.append(grp);
      }
      grp.append(h('option', { value: g.id }, g.label));
    }
  } else {
    for (const g of state.generators) {
      if (g.id === state.selection.generator) hasSelected = true;
      frag.append(h('option', { value: g.id }, g.label));
    }
  }
  if (!hasSelected) {
    frag.append(h('option', { value: state.selection.generator }, state.selection.generator));
  }
  refs.genSelect.replaceChildren(frag);
  refs.genSelect.value = state.selection.generator;
}

/** Synchronizes all rendered DOM controls, filter counts, URL preview, and physics metrics to `state`. */
export function syncControls(doc: Document, state: WorldLabState, refs: WorldLabDomRefs): void {
  if (refs.subEl) {
    refs.subEl.textContent = `Switch between Open Rings, Closed Cylinders, Deep Cylinders, and ${state.generators.length} pluggable worldgen profiles.`;
  }
  for (const [id, btn] of refs.presetButtons) {
    setAttr(btn, 'aria-pressed', String(state.selection.preset === id));
  }
  const visibleShowcases = filterWorldLabShowcaseCards(
    state.activeShowcaseCategory,
    state.showcaseQuery,
  );
  const visibleIds = new Set(visibleShowcases.map((c) => c.id));
  const hasShowcaseFilter =
    state.activeShowcaseCategory !== 'all' || state.showcaseQuery.trim().length > 0;
  if (refs.showcaseSearchInput && refs.showcaseSearchInput.value !== state.showcaseQuery) {
    refs.showcaseSearchInput.value = state.showcaseQuery;
  }
  if (refs.showcaseClearBtn) {
    refs.showcaseClearBtn.hidden = !hasShowcaseFilter;
  }
  if (refs.showcaseEmptyEl) {
    refs.showcaseEmptyEl.hidden = visibleShowcases.length > 0;
  }
  for (const cat of WORLD_LAB_SHOWCASE_CATEGORIES) {
    const filterBtn = refs.showcaseFilterButtons.get(cat.id);
    if (filterBtn) {
      setAttr(filterBtn, 'aria-pressed', String(state.activeShowcaseCategory === cat.id));
    }
  }
  if (refs.showcaseCountEl) {
    const catMeta = WORLD_LAB_SHOWCASE_CATEGORIES.find(
      (c) => c.id === state.activeShowcaseCategory,
    );
    refs.showcaseCountEl.textContent = !hasShowcaseFilter
      ? `${visibleShowcases.length} showcases`
      : state.activeShowcaseCategory === 'all'
        ? `${visibleShowcases.length} of ${WORLD_LAB_SHOWCASE_CARDS.length} matching`
        : `${visibleShowcases.length} of ${WORLD_LAB_SHOWCASE_CARDS.length} · ${catMeta?.label ?? state.activeShowcaseCategory}`;
  }
  for (const card of WORLD_LAB_SHOWCASE_CARDS) {
    const btn = refs.showcaseButtons.get(card.id);
    const itemWrap = refs.showcaseItems.get(card.id);
    const hidden = !visibleIds.has(card.id);
    if (itemWrap) itemWrap.hidden = hidden;
    if (!btn) continue;
    btn.hidden = hidden;
    const matched =
      state.selection.preset === card.preset &&
      state.selection.ends === card.ends &&
      state.selection.bands === card.bands &&
      state.selection.generator === card.generator;
    setAttr(btn, 'aria-pressed', String(matched));
  }
  const isCaps = state.selection.ends === 'caps';
  for (const [b, btn] of refs.bandButtons) {
    btn.disabled = !isCaps;
    setAttr(btn, 'aria-pressed', String(isCaps && state.selection.bands === b));
  }
  if (refs.bandNoteEl) {
    refs.bandNoteEl.textContent = isCaps
      ? 'Switch between continuous landscape (Option A) and alternating land/window bands (Option B).'
      : 'Select Closed Cylinder or Deep Cylinder (closed end caps) to toggle cylinder window bands.';
  }
  if (refs.genSelect) {
    if (refs.genSelect.value !== state.selection.generator) {
      refs.genSelect.value = state.selection.generator;
    }
    const match = state.generators.find((g) => g.id === state.selection.generator);
    if (refs.genCategoryEl) {
      const cat = match?.category ?? 'Classic';
      refs.genCategoryEl.textContent = cat;
      setAttr(refs.genCategoryEl, 'data-gen-category', cat);
    }
    if (refs.genDescEl) {
      refs.genDescEl.textContent = match?.description ?? '';
    }
  }
  if (refs.livingSwitchBtn && refs.livingSwitchBadge) {
    const enabled = state.selection.livingExplore !== false;
    setAttr(refs.livingSwitchBtn, 'aria-checked', String(enabled));
    refs.livingSwitchBadge.textContent = enabled ? 'ON' : 'OFF';
  }
  if (refs.seedInput) {
    const displaySeed = state.selection.seed ?? extractWorldSeedFromHref(state.currentHref);
    if (doc.activeElement !== refs.seedInput && refs.seedInput.value !== displaySeed) {
      refs.seedInput.value = displaySeed;
    }
  }
  if (refs.urlCodeEl) {
    refs.urlCodeEl.textContent = buildWorldLabUrl(state.currentHref, state.selection);
  }
  if (refs.physicsSectionEl) {
    const phys = computeCylinderPhysicsReadout(state.selection, state.specPhysics);
    if (!phys) {
      refs.physicsSectionEl.hidden = true;
    } else {
      const fmt = formatCylinderPhysicsReadout(phys);
      refs.physicsSectionEl.hidden = false;
      if (refs.physicsGravityEl) refs.physicsGravityEl.textContent = fmt.gravity;
      if (refs.physicsDiameterEl) refs.physicsDiameterEl.textContent = fmt.diameter;
      if (refs.physicsSpinEl) refs.physicsSpinEl.textContent = fmt.rimSpin;
      if (refs.physicsPeriodEl) refs.physicsPeriodEl.textContent = fmt.period;
      if (refs.physicsZeroGEl) refs.physicsZeroGEl.textContent = fmt.zeroGAltitude;
    }
  }
}
