import { attachFieldGuideAiTranslate } from '../../chrome-caps/ui-triggers.ts';
import { FIELD_GUIDE_BIOME_PROFILES, type FieldGuideTabId } from '../entries.ts';
import { acquireStyle } from './helpers.ts';
import { type AttachFieldGuideOptions, type FieldGuideDomRefs, TAB_ORDER } from './types.ts';

export function createEmptyFieldGuideDomRefs(): FieldGuideDomRefs {
  return {
    hostEl: null,
    pillBtn: null,
    dialogEl: null,
    subEl: null,
    copyStatusEl: null,
    bannerClassEl: null,
    bannerGenEl: null,
    bannerStripEl: null,
    tabButtons: new Map(),
    tabPanels: new Map(),
    liveDiscoveriesTitleEl: null,
    liveDiscoveriesListEl: null,
    liveListEl: null,
    allListEl: null,
    checklistTitleEl: null,
    milestonesEl: null,
    biomeSearchInput: null,
    biomeClearBtn: null,
    biomeCountEl: null,
    biomeEmptyEl: null,
    activeBiomeTitleEl: null,
    allBiomesTitleEl: null,
    biomesActiveEl: null,
    biomesAllEl: null,
    habitatMetricsEl: null,
    habitatRefsEl: null,
    speciesPanelEl: null,
    aiTranslateHandle: null,
    releaseStyle: null,
  };
}

interface MountFieldGuideCallbacks {
  isStopped(): boolean;
  getActiveTab(): FieldGuideTabId;
  toggleOpen(): boolean;
  setOpen(next: boolean): void;
  setTab(tab: FieldGuideTabId): void;
  setBiomeSearch(query: string): void;
  copyFieldNote(): Promise<boolean>;
  getFieldNoteText(): string;
  resetDiscoveries(): void;
  onDialogClose(): void;
}

export function mountFieldGuideDom(
  doc: Document,
  win: Window | null,
  opts: AttachFieldGuideOptions,
  refs: FieldGuideDomRefs,
  callbacks: MountFieldGuideCallbacks,
): () => void {
  refs.releaseStyle = acquireStyle(doc);

  if (opts.mountTrigger !== false) {
    const hostEl = doc.createElement('div');
    hostEl.className = 'aw-fg-host';
    const pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-fg-pill';
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.setAttribute('aria-haspopup', 'dialog');
    pillBtn.addEventListener('click', () => callbacks.toggleOpen());
    hostEl.appendChild(pillBtn);
    refs.hostEl = hostEl;
    refs.pillBtn = pillBtn;
  }

  const dialogEl = doc.createElement('dialog');
  dialogEl.className = 'aw-fg-dialog';
  dialogEl.setAttribute('closedby', 'any');
  dialogEl.setAttribute('aria-label', 'Naturalist and Astrophysics Field Guide');

  const onDialogClick = (ev: Event): void => {
    if (ev.target !== dialogEl) return;
    const me = ev as MouseEvent;
    if (
      typeof dialogEl.getBoundingClientRect === 'function' &&
      typeof me.clientX === 'number' &&
      typeof me.clientY === 'number' &&
      (me.clientX !== 0 || me.clientY !== 0)
    ) {
      const rect = dialogEl.getBoundingClientRect();
      if (
        rect.width > 0 &&
        rect.height > 0 &&
        me.clientX >= rect.left &&
        me.clientX <= rect.right &&
        me.clientY >= rect.top &&
        me.clientY <= rect.bottom
      ) {
        return;
      }
    }
    callbacks.setOpen(false);
  };
  const onDialogCancel = (ev: Event): void => {
    ev.preventDefault();
    callbacks.setOpen(false);
  };
  const onDialogKeyDown = (ev: Event): void => {
    const ke = ev as KeyboardEvent;
    if (
      ke.code === 'Escape' ||
      (ke.altKey && ke.shiftKey && !ke.ctrlKey && !ke.metaKey && ke.code === 'Digit3')
    ) {
      return;
    }
    ev.stopPropagation?.();
  };

  dialogEl.addEventListener('click', onDialogClick);
  dialogEl.addEventListener('cancel', onDialogCancel);
  dialogEl.addEventListener('close', callbacks.onDialogClose);
  dialogEl.addEventListener('keydown', onDialogKeyDown);

  const head = doc.createElement('div');
  head.className = 'aw-fg-head';
  const titleWrap = doc.createElement('div');
  const title = doc.createElement('h2');
  title.className = 'aw-fg-title';
  title.textContent = 'Naturalist & Astrophysics Field Guide';
  const subEl = doc.createElement('p');
  subEl.className = 'aw-fg-sub';
  titleWrap.appendChild(title);
  titleWrap.appendChild(subEl);

  const headActions = doc.createElement('div');
  headActions.className = 'aw-fg-head-actions';
  const copyNoteBtn = doc.createElement('button');
  copyNoteBtn.type = 'button';
  copyNoteBtn.className = 'aw-fg-btn aw-fg-copy-btn';
  copyNoteBtn.setAttribute('data-action', 'copy-field-note');
  copyNoteBtn.textContent = 'Copy Field Note';
  copyNoteBtn.addEventListener('click', () => {
    void callbacks.copyFieldNote();
  });
  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-fg-btn';
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', () => callbacks.setOpen(false));
  headActions.appendChild(copyNoteBtn);
  headActions.appendChild(closeBtn);
  head.appendChild(titleWrap);
  head.appendChild(headActions);

  const copyStatusEl = doc.createElement('p');
  copyStatusEl.className = 'aw-fg-copy-status';
  copyStatusEl.setAttribute('role', 'status');
  copyStatusEl.setAttribute('aria-live', 'polite');
  copyStatusEl.setAttribute('data-fg-copy-status', '1');

  const banner = doc.createElement('div');
  banner.className = 'aw-fg-banner';
  banner.setAttribute('data-fg-banner', '1');
  const bannerClassEl = doc.createElement('span');
  bannerClassEl.className = 'aw-fg-badge';
  bannerClassEl.setAttribute('data-fg-habitat-class', '1');
  const bannerGenEl = doc.createElement('span');
  bannerGenEl.className = 'aw-fg-badge';
  bannerGenEl.setAttribute('data-fg-generator', '1');
  const bannerStripEl = doc.createElement('span');
  bannerStripEl.className = 'aw-fg-badge';
  bannerStripEl.setAttribute('data-fg-strip-badge', '1');
  banner.appendChild(bannerClassEl);
  banner.appendChild(bannerGenEl);
  banner.appendChild(bannerStripEl);

  const tabList = doc.createElement('div');
  tabList.className = 'aw-fg-tabs';
  tabList.setAttribute('role', 'tablist');
  tabList.setAttribute('aria-label', 'Field Guide sections');
  refs.tabButtons = new Map();
  refs.tabPanels = new Map();
  const initialTab = callbacks.getActiveTab();
  for (let i = 0; i < TAB_ORDER.length; i++) {
    const def = TAB_ORDER[i] as { readonly id: FieldGuideTabId; readonly label: string };
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-fg-tab';
    btn.id = `aw-fg-tab-${def.id}`;
    btn.setAttribute('role', 'tab');
    btn.setAttribute('data-tab', def.id);
    btn.setAttribute('aria-controls', `aw-fg-panel-${def.id}`);
    btn.setAttribute('aria-selected', String(initialTab === def.id));
    btn.tabIndex = initialTab === def.id ? 0 : -1;
    btn.textContent = def.label;
    btn.addEventListener('click', () => callbacks.setTab(def.id));
    btn.addEventListener('keydown', (ev) => {
      const ke = ev as KeyboardEvent;
      if (
        ke.defaultPrevented ||
        ke.isComposing ||
        ke.keyCode === 229 ||
        ke.altKey ||
        ke.ctrlKey ||
        ke.metaKey ||
        ke.shiftKey
      ) {
        return;
      }
      if (ke.code !== 'ArrowRight' && ke.code !== 'ArrowLeft') return;
      ke.preventDefault();
      ke.stopPropagation();
      const delta = ke.code === 'ArrowRight' ? 1 : -1;
      const nextIdx = (i + delta + TAB_ORDER.length) % TAB_ORDER.length;
      const nextDef = TAB_ORDER[nextIdx];
      if (!nextDef) return;
      callbacks.setTab(nextDef.id);
      refs.tabButtons.get(nextDef.id)?.focus?.();
    });
    refs.tabButtons.set(def.id, btn);
    tabList.appendChild(btn);
  }

  const herePanel = doc.createElement('div');
  herePanel.className = 'aw-fg-tabpanel';
  herePanel.id = 'aw-fg-panel-here';
  herePanel.setAttribute('role', 'tabpanel');
  herePanel.setAttribute('aria-labelledby', 'aw-fg-tab-here');
  herePanel.setAttribute('data-tabpanel', 'here');

  const liveDiscoveriesTitleEl = doc.createElement('h3');
  liveDiscoveriesTitleEl.className = 'aw-fg-sec-title';
  liveDiscoveriesTitleEl.textContent = 'Live Field Observations (M3–M6)';
  liveDiscoveriesTitleEl.hidden = true;
  const liveDiscoveriesListEl = doc.createElement('div');
  liveDiscoveriesListEl.className = 'aw-fg-list';
  liveDiscoveriesListEl.setAttribute('data-fg-live-discoveries', 'true');
  liveDiscoveriesListEl.hidden = true;

  const liveSecTitle = doc.createElement('h3');
  liveSecTitle.className = 'aw-fg-sec-title';
  liveSecTitle.textContent = 'Live Around You';
  const liveListEl = doc.createElement('div');
  liveListEl.className = 'aw-fg-list';

  const checkHead = doc.createElement('div');
  checkHead.className = 'aw-fg-check-head';
  const checklistTitleEl = doc.createElement('h3');
  checklistTitleEl.className = 'aw-fg-sec-title';
  const resetBtn = doc.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'aw-fg-btn';
  resetBtn.textContent = 'Reset';
  resetBtn.addEventListener('click', () => callbacks.resetDiscoveries());
  checkHead.appendChild(checklistTitleEl);
  checkHead.appendChild(resetBtn);
  const milestonesEl = doc.createElement('div');
  milestonesEl.className = 'aw-fg-milestones';

  const refTitle = doc.createElement('h3');
  refTitle.className = 'aw-fg-sec-title';
  refTitle.textContent = 'Field Reference';
  const allListEl = doc.createElement('div');
  allListEl.className = 'aw-fg-list';

  herePanel.appendChild(liveDiscoveriesTitleEl);
  herePanel.appendChild(liveDiscoveriesListEl);
  herePanel.appendChild(liveSecTitle);
  herePanel.appendChild(liveListEl);
  herePanel.appendChild(checkHead);
  herePanel.appendChild(milestonesEl);
  herePanel.appendChild(refTitle);
  herePanel.appendChild(allListEl);
  refs.tabPanels.set('here', herePanel);

  const biomesPanel = doc.createElement('div');
  biomesPanel.className = 'aw-fg-tabpanel';
  biomesPanel.id = 'aw-fg-panel-biomes';
  biomesPanel.setAttribute('role', 'tabpanel');
  biomesPanel.setAttribute('aria-labelledby', 'aw-fg-tab-biomes');
  biomesPanel.setAttribute('data-tabpanel', 'biomes');
  biomesPanel.hidden = true;

  const searchRow = doc.createElement('div');
  searchRow.className = 'aw-fg-search-row';
  const biomeSearchInput = doc.createElement('input');
  biomeSearchInput.type = 'search';
  biomeSearchInput.className = 'aw-fg-search';
  biomeSearchInput.setAttribute('role', 'searchbox');
  biomeSearchInput.setAttribute('aria-label', 'Search biome ecology profiles');
  biomeSearchInput.placeholder = `Search ${FIELD_GUIDE_BIOME_PROFILES.length} biome profiles (e.g. mangrove, obsidian, cenote, tepui)…`;
  biomeSearchInput.addEventListener('input', () => {
    callbacks.setBiomeSearch(biomeSearchInput.value);
  });
  const biomeClearBtn = doc.createElement('button');
  biomeClearBtn.type = 'button';
  biomeClearBtn.className = 'aw-fg-btn aw-fg-search-clear';
  biomeClearBtn.setAttribute('data-action', 'clear-biome-search');
  biomeClearBtn.textContent = 'Clear';
  biomeClearBtn.hidden = true;
  biomeClearBtn.addEventListener('click', () => {
    callbacks.setBiomeSearch('');
    biomeSearchInput.focus?.();
  });
  const biomeCountEl = doc.createElement('span');
  biomeCountEl.className = 'aw-fg-search-count';
  biomeCountEl.setAttribute('aria-live', 'polite');
  biomeCountEl.setAttribute('data-fg-biome-count', '1');
  searchRow.appendChild(biomeSearchInput);
  searchRow.appendChild(biomeClearBtn);
  searchRow.appendChild(biomeCountEl);

  const biomeEmptyEl = doc.createElement('p');
  biomeEmptyEl.className = 'aw-fg-empty';
  biomeEmptyEl.setAttribute('data-fg-biome-empty', 'true');
  biomeEmptyEl.textContent = 'No biome ecology profiles match your search.';
  biomeEmptyEl.hidden = true;

  const activeBiomeTitleEl = doc.createElement('h3');
  activeBiomeTitleEl.className = 'aw-fg-sec-title';
  activeBiomeTitleEl.textContent = 'Active World-Generator Ecology';
  const biomesActiveEl = doc.createElement('div');
  biomesActiveEl.className = 'aw-fg-list';
  const allBiomesTitleEl = doc.createElement('h3');
  allBiomesTitleEl.className = 'aw-fg-sec-title';
  allBiomesTitleEl.textContent = 'All Pluggable World Generators';
  const biomesAllEl = doc.createElement('div');
  biomesAllEl.className = 'aw-fg-list';
  biomesPanel.appendChild(searchRow);
  biomesPanel.appendChild(biomeEmptyEl);
  biomesPanel.appendChild(activeBiomeTitleEl);
  biomesPanel.appendChild(biomesActiveEl);
  biomesPanel.appendChild(allBiomesTitleEl);
  biomesPanel.appendChild(biomesAllEl);
  refs.tabPanels.set('biomes', biomesPanel);

  const habitatPanel = doc.createElement('div');
  habitatPanel.className = 'aw-fg-tabpanel';
  habitatPanel.id = 'aw-fg-panel-habitat';
  habitatPanel.setAttribute('role', 'tabpanel');
  habitatPanel.setAttribute('aria-labelledby', 'aw-fg-tab-habitat');
  habitatPanel.setAttribute('data-tabpanel', 'habitat');
  habitatPanel.hidden = true;
  const habGeomTitle = doc.createElement('h3');
  habGeomTitle.className = 'aw-fg-sec-title';
  habGeomTitle.textContent = 'Active Habitat Geometry & Strip Sensor';
  const habitatMetricsEl = doc.createElement('div');
  habitatMetricsEl.className = 'aw-fg-kv-grid';
  const habRefTitle = doc.createElement('h3');
  habRefTitle.className = 'aw-fg-sec-title';
  habRefTitle.textContent = 'Habitat & Astrophysics Notes';
  const habitatRefsEl = doc.createElement('div');
  habitatRefsEl.className = 'aw-fg-list';
  habitatPanel.appendChild(habGeomTitle);
  habitatPanel.appendChild(habitatMetricsEl);
  habitatPanel.appendChild(habRefTitle);
  habitatPanel.appendChild(habitatRefsEl);
  refs.tabPanels.set('habitat', habitatPanel);

  const speciesPanelEl = doc.createElement('div');
  speciesPanelEl.className = 'aw-fg-tabpanel';
  speciesPanelEl.id = 'aw-fg-panel-species';
  speciesPanelEl.setAttribute('role', 'tabpanel');
  speciesPanelEl.setAttribute('aria-labelledby', 'aw-fg-tab-species');
  speciesPanelEl.setAttribute('data-tabpanel', 'species');
  speciesPanelEl.hidden = true;
  refs.tabPanels.set('species', speciesPanelEl);

  dialogEl.appendChild(head);
  dialogEl.appendChild(copyStatusEl);
  dialogEl.appendChild(banner);
  dialogEl.appendChild(tabList);
  dialogEl.appendChild(herePanel);
  dialogEl.appendChild(biomesPanel);
  dialogEl.appendChild(habitatPanel);
  dialogEl.appendChild(speciesPanelEl);

  refs.aiTranslateHandle = attachFieldGuideAiTranslate({
    doc,
    win,
    actionsHost: headActions,
    cardParent: dialogEl,
    insertBeforeEl: banner,
    getNoteText: callbacks.getFieldNoteText,
    onStatus: (msg) => {
      if (!callbacks.isStopped() && refs.copyStatusEl) refs.copyStatusEl.textContent = msg;
    },
  });

  const parent = doc.body ?? doc.documentElement;
  if (refs.hostEl) parent?.appendChild(refs.hostEl);
  parent?.appendChild(dialogEl);

  refs.dialogEl = dialogEl;
  refs.subEl = subEl;
  refs.copyStatusEl = copyStatusEl;
  refs.bannerClassEl = bannerClassEl;
  refs.bannerGenEl = bannerGenEl;
  refs.bannerStripEl = bannerStripEl;
  refs.liveDiscoveriesTitleEl = liveDiscoveriesTitleEl;
  refs.liveDiscoveriesListEl = liveDiscoveriesListEl;
  refs.liveListEl = liveListEl;
  refs.allListEl = allListEl;
  refs.checklistTitleEl = checklistTitleEl;
  refs.milestonesEl = milestonesEl;
  refs.biomeSearchInput = biomeSearchInput;
  refs.biomeClearBtn = biomeClearBtn;
  refs.biomeCountEl = biomeCountEl;
  refs.biomeEmptyEl = biomeEmptyEl;
  refs.activeBiomeTitleEl = activeBiomeTitleEl;
  refs.allBiomesTitleEl = allBiomesTitleEl;
  refs.biomesActiveEl = biomesActiveEl;
  refs.biomesAllEl = biomesAllEl;
  refs.habitatMetricsEl = habitatMetricsEl;
  refs.habitatRefsEl = habitatRefsEl;
  refs.speciesPanelEl = speciesPanelEl;

  return () => {
    dialogEl.removeEventListener?.('click', onDialogClick);
    dialogEl.removeEventListener?.('cancel', onDialogCancel);
    dialogEl.removeEventListener?.('close', callbacks.onDialogClose);
    dialogEl.removeEventListener?.('keydown', onDialogKeyDown);
  };
}
