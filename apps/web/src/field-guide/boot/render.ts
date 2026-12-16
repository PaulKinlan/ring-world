import { localizeShortcutLabel } from '../../keyboard-guards.ts';
import {
  FIELD_GUIDE_BIOME_PROFILES,
  FIELD_GUIDE_ENTRIES,
  FIELD_GUIDE_MILESTONES,
  type FieldGuideBiomeProfile,
  type FieldGuideContext,
  type FieldGuideMilestoneId,
  type FieldGuideTabId,
  filterFieldGuideBiomeProfiles,
} from '../entries.ts';
import type { FieldGuideLiveHighlight } from '../live-discoveries.ts';
import type { SpeciesEvidenceState } from '../species-evidence.ts';
import { renderSpeciesEvidencePanel } from '../species-panel.ts';
import { clearNode, formatMetricKm } from './helpers.ts';
import type { FieldGuideDomRefs } from './types.ts';

function renderCard(
  doc: Document,
  container: HTMLDivElement,
  entryId: (typeof FIELD_GUIDE_ENTRIES)[number]['id'],
  isLive: boolean,
  latest: FieldGuideContext,
): void {
  const entry = FIELD_GUIDE_ENTRIES.find((e) => e.id === entryId);
  if (!entry) return;
  const card = doc.createElement('article');
  card.className = 'aw-fg-card';
  card.dataset.live = String(isLive);

  const top = doc.createElement('div');
  top.className = 'aw-fg-card-top';
  const name = doc.createElement('span');
  name.className = 'aw-fg-card-name';
  name.textContent = entry.title;
  const chip = doc.createElement('span');
  chip.className = 'aw-fg-chip';
  chip.textContent = isLive ? `Live · ${entry.category}` : entry.category;
  top.appendChild(name);
  top.appendChild(chip);

  const formula = doc.createElement('div');
  formula.className = 'aw-fg-formula';
  formula.textContent = entry.formula;

  const body = doc.createElement('p');
  body.className = 'aw-fg-body';
  body.textContent = entry.summary;

  card.appendChild(top);
  card.appendChild(formula);
  const liveNote = latest.liveNotes[entry.id];
  if (liveNote) {
    const noteEl = doc.createElement('div');
    noteEl.className = 'aw-fg-note';
    noteEl.textContent = liveNote;
    card.appendChild(noteEl);
  }
  card.appendChild(body);
  container.appendChild(card);
}

function renderBiomeCard(
  doc: Document,
  container: HTMLDivElement,
  profile: FieldGuideBiomeProfile,
  isActive: boolean,
): void {
  const card = doc.createElement('article');
  card.className = 'aw-fg-card';
  card.dataset.live = String(isActive);
  if (isActive) card.setAttribute('data-fg-active-biome', 'true');
  card.setAttribute('data-biome-id', profile.id);

  const top = doc.createElement('div');
  top.className = 'aw-fg-card-top';
  const name = doc.createElement('span');
  name.className = 'aw-fg-card-name';
  name.textContent = profile.name;
  const chip = doc.createElement('span');
  chip.className = 'aw-fg-chip';
  chip.textContent = isActive ? `Active · ${profile.id}` : profile.id;
  top.appendChild(name);
  top.appendChild(chip);

  const geo = doc.createElement('p');
  geo.className = 'aw-fg-body';
  geo.textContent = `Geology: ${profile.geology}`;

  const flora = doc.createElement('p');
  flora.className = 'aw-fg-body';
  flora.textContent = `Flora & Phenomena: ${profile.floraAndPhenomena}`;

  const zones = doc.createElement('div');
  zones.className = 'aw-fg-formula';
  zones.textContent = profile.elevationZones;

  card.appendChild(top);
  card.appendChild(geo);
  card.appendChild(flora);
  card.appendChild(zones);
  container.appendChild(card);
}

export function syncFieldGuideTabs(refs: FieldGuideDomRefs, activeTab: FieldGuideTabId): void {
  for (const [id, btn] of refs.tabButtons) {
    const selected = activeTab === id;
    btn.setAttribute('aria-selected', String(selected));
    btn.tabIndex = selected ? 0 : -1;
  }
  for (const [id, panel] of refs.tabPanels) {
    panel.hidden = activeTab !== id;
  }
}

export function renderBiomesSection(
  doc: Document | null,
  refs: FieldGuideDomRefs,
  latest: FieldGuideContext,
  biomeQuery: string,
): void {
  if (!doc || !refs.biomesActiveEl || !refs.biomesAllEl) return;
  const hasCustomActive = !FIELD_GUIDE_BIOME_PROFILES.some((p) => p.id === latest.biomeProfile.id);
  const allCatalog = hasCustomActive
    ? [latest.biomeProfile, ...FIELD_GUIDE_BIOME_PROFILES]
    : FIELD_GUIDE_BIOME_PROFILES;
  const trimmed = biomeQuery.trim();
  const filtered = filterFieldGuideBiomeProfiles(allCatalog, biomeQuery);
  const activeMatched = filtered.some((p) => p.id === latest.biomeProfile.id);
  const otherMatches = filtered.filter((p) => p.id !== latest.biomeProfile.id);

  if (refs.biomeSearchInput && doc.activeElement !== refs.biomeSearchInput) {
    if (refs.biomeSearchInput.value !== biomeQuery) refs.biomeSearchInput.value = biomeQuery;
  }
  if (refs.biomeClearBtn) refs.biomeClearBtn.hidden = trimmed.length === 0;
  if (refs.biomeCountEl) {
    refs.biomeCountEl.textContent =
      trimmed.length === 0
        ? `${allCatalog.length} biome profiles`
        : `${filtered.length} of ${allCatalog.length} matching`;
  }
  if (refs.biomeEmptyEl) refs.biomeEmptyEl.hidden = filtered.length > 0;
  if (refs.activeBiomeTitleEl) refs.activeBiomeTitleEl.hidden = !activeMatched;
  if (refs.allBiomesTitleEl) refs.allBiomesTitleEl.hidden = otherMatches.length === 0;

  clearNode(refs.biomesActiveEl);
  if (activeMatched) {
    renderBiomeCard(doc, refs.biomesActiveEl, latest.biomeProfile, true);
  }
  clearNode(refs.biomesAllEl);
  for (const profile of otherMatches) {
    renderBiomeCard(doc, refs.biomesAllEl, profile, false);
  }
}

interface RenderFieldGuideParams {
  readonly stopped: boolean;
  readonly open: boolean;
  readonly activeTab: FieldGuideTabId;
  readonly doc: Document | null;
  readonly win: Window | null;
  readonly refs: FieldGuideDomRefs;
  readonly latest: FieldGuideContext;
  readonly discovered: readonly FieldGuideMilestoneId[];
  readonly liveDiscoveries: readonly FieldGuideLiveHighlight[];
  readonly speciesState: SpeciesEvidenceState;
  readonly biomeQuery: string;
  readonly selectSpecies: (speciesKey: string) => void;
}

export function renderFieldGuideHud(params: RenderFieldGuideParams): void {
  const { doc, win, refs, latest, discovered, liveDiscoveries } = params;
  if (params.stopped || !refs.pillBtn) return;
  refs.pillBtn.setAttribute('aria-expanded', String(params.open));
  refs.pillBtn.textContent = `Field Guide · ${discovered.length}/${FIELD_GUIDE_MILESTONES.length} (${localizeShortcutLabel('Alt+Shift+3', win?.navigator)})`;

  if (
    !params.open ||
    !refs.subEl ||
    !refs.liveListEl ||
    !refs.allListEl ||
    !refs.checklistTitleEl ||
    !refs.milestonesEl ||
    !doc
  ) {
    return;
  }
  syncFieldGuideTabs(refs, params.activeTab);

  refs.subEl.textContent = latest.isCylinder
    ? `${latest.ringName} · ${latest.habitatClass} (${latest.effectiveGravityG.toFixed(2)} g · ${latest.stripLabel})`
    : `${latest.ringName} · ${latest.habitatClass} (AGL ${Math.round(latest.aglM)} m)`;

  if (refs.bannerClassEl) refs.bannerClassEl.textContent = latest.habitatClass;
  if (refs.bannerGenEl) {
    refs.bannerGenEl.textContent = `${latest.biomeProfile.name} (${latest.generatorId})`;
  }
  if (refs.bannerStripEl) {
    refs.bannerStripEl.textContent = latest.stripInfo.label;
    refs.bannerStripEl.className =
      latest.stripInfo.kind === 'land'
        ? 'aw-fg-badge aw-fg-badge--land'
        : latest.stripInfo.kind === 'window'
          ? 'aw-fg-badge aw-fg-badge--window'
          : 'aw-fg-badge';
  }

  clearNode(refs.liveListEl);
  const activeSet = new Set(latest.activeEntryIds);
  for (const id of latest.activeEntryIds) {
    renderCard(doc, refs.liveListEl, id, true, latest);
  }

  if (refs.liveDiscoveriesTitleEl && refs.liveDiscoveriesListEl) {
    const hasObs = liveDiscoveries.length > 0;
    refs.liveDiscoveriesTitleEl.hidden = !hasObs;
    refs.liveDiscoveriesListEl.hidden = !hasObs;
    clearNode(refs.liveDiscoveriesListEl);
    for (const h of liveDiscoveries) {
      const card = doc.createElement('article');
      card.className = 'aw-fg-card';
      card.dataset.live = 'true';
      card.setAttribute('data-fg-discovery-kind', h.kind);
      const top = doc.createElement('div');
      top.className = 'aw-fg-card-top';
      const name = doc.createElement('span');
      name.className = 'aw-fg-card-name';
      name.textContent = h.title;
      const chip = doc.createElement('span');
      chip.className = 'aw-fg-chip';
      chip.textContent = h.tier;
      top.appendChild(name);
      top.appendChild(chip);
      const body = doc.createElement('p');
      body.className = 'aw-fg-body';
      body.textContent = h.summary;
      card.appendChild(top);
      card.appendChild(body);
      refs.liveDiscoveriesListEl.appendChild(card);
    }
  }

  refs.checklistTitleEl.textContent = `Auto-Discovery Checklist (${discovered.length}/${FIELD_GUIDE_MILESTONES.length})`;
  clearNode(refs.milestonesEl);
  const doneSet = new Set(discovered);
  for (const ms of FIELD_GUIDE_MILESTONES) {
    const done = doneSet.has(ms.id);
    const item = doc.createElement('div');
    item.className = 'aw-fg-ms';
    item.dataset.done = String(done);
    const t = doc.createElement('span');
    t.className = 'aw-fg-ms-title';
    t.textContent = `${done ? '✓' : '○'} ${ms.label}`;
    const h = doc.createElement('span');
    h.className = 'aw-fg-ms-hint';
    h.textContent = ms.hint;
    item.appendChild(t);
    item.appendChild(h);
    refs.milestonesEl.appendChild(item);
  }

  clearNode(refs.allListEl);
  for (const entry of FIELD_GUIDE_ENTRIES) {
    if (!activeSet.has(entry.id)) {
      renderCard(doc, refs.allListEl, entry.id, false, latest);
    }
  }

  renderBiomesSection(doc, refs, latest, params.biomeQuery);

  if (refs.habitatMetricsEl && refs.habitatRefsEl) {
    clearNode(refs.habitatMetricsEl);
    const kvItems: [string, string][] = [
      ['Habitat Class', latest.habitatClass],
      ['Strip Sensor', latest.stripInfo.label],
      ['Local Gravity g(h)', `${latest.effectiveGravityG.toFixed(2)} g`],
      ['Radius R', formatMetricKm(latest.radiusM)],
      ['Circumference C', formatMetricKm(latest.circumferenceM)],
      ['Width / Length', formatMetricKm(latest.widthM)],
    ];
    if (latest.stripInfo.isOptionB) {
      kvItems.push([
        'Solar Mirrors',
        `${latest.stripInfo.total}L+${latest.stripInfo.total}W · 45° mirror banks`,
      ]);
    }
    for (const [k, v] of kvItems) {
      const box = doc.createElement('div');
      box.className = 'aw-fg-kv';
      const kEl = doc.createElement('span');
      kEl.className = 'aw-fg-kv-k';
      kEl.textContent = k;
      const vEl = doc.createElement('span');
      vEl.className = 'aw-fg-kv-v';
      vEl.textContent = v;
      box.appendChild(kEl);
      box.appendChild(vEl);
      refs.habitatMetricsEl.appendChild(box);
    }
    clearNode(refs.habitatRefsEl);
    for (const entry of FIELD_GUIDE_ENTRIES) {
      if (entry.category === 'Astrophysics' || entry.category === 'Habitat') {
        renderCard(doc, refs.habitatRefsEl, entry.id, activeSet.has(entry.id), latest);
      }
    }
  }

  if (refs.speciesPanelEl) {
    renderSpeciesEvidencePanel({
      doc,
      container: refs.speciesPanelEl,
      state: params.speciesState,
      onSelectSpecies: params.selectSpecies,
    });
  }
}
