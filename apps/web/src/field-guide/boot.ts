// Live Naturalist & Astrophysics Field Guide (`?flags=field-guide`).
// Zero `innerHTML`, WCAG 2.2 AA (>= 4.5:1), `#5106`-clean CSS, top-left zero-overlap pill
// (`top: 12px; left: 388px;`), centered `<dialog>`, collision-free `Alt+Shift+3` (`Digit3`),
// capture-phase `Escape`, cross-tab `localStorage` sync, and full idempotent `stop()`.
import { floorMod, type RingPos, type RingSpec } from '@arcward/core';
import type { App } from '../app.ts';
import {
  attachFieldGuideAiTranslate,
  type ChromeCapsTriggerHandle,
} from '../chrome-caps/ui-triggers.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import { tAt } from '../world.ts';
import {
  buildFieldGuideNoteText,
  evaluateFieldGuideContext,
  FIELD_GUIDE_BIOME_PROFILES,
  FIELD_GUIDE_ENTRIES,
  FIELD_GUIDE_EVENT,
  FIELD_GUIDE_MILESTONES,
  FIELD_GUIDE_STORAGE_KEY,
  FIELD_GUIDE_WEATHER_EVENT,
  type FieldGuideBiomeProfile,
  type FieldGuideContext,
  type FieldGuideMilestoneId,
  type FieldGuideTabId,
  filterFieldGuideBiomeProfiles,
  isFieldGuideCleanViewActive,
  loadDiscoveredMilestones,
  normalizeDiscoveredMilestones,
  type StorageLike,
  sanitizeFieldGuideLabel,
  saveDiscoveredMilestones,
  shouldCloseFieldGuideOnEscape,
  shouldToggleFieldGuide,
} from './entries.ts';
import {
  FIELD_GUIDE_EXPERIENCES_STORAGE_KEY,
  FIELD_GUIDE_SPECIMENS_STORAGE_KEY,
  hydratePersistedExperienceHighlight,
  hydratePersistedSpecimenHighlight,
} from './experience-entries.ts';
import {
  applyFieldGuideDiscoveryUpdate,
  FIELD_GUIDE_ECOLOGY_EVENT,
  FIELD_GUIDE_FAUNA_EVENT,
  FIELD_GUIDE_LIVE_DISCOVERY_EVENTS,
  type FieldGuideLiveHighlight,
  parseFieldGuideLiveDiscovery,
} from './live-discoveries.ts';
import {
  createInitialSpeciesEvidenceState,
  FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY,
  loadSpeciesEvidenceStore,
  type PhotoFramingSubjectInput,
  type PhotoObservationResult,
  recordFaunaGuideSnapshot,
  recordSpeciesCallObservation,
  recordSpeciesPhotoObservation,
  type SpeciesEvidenceState,
  saveSpeciesEvidenceStore,
  syncSpeciesEvidenceRingContext,
  type UpcomingMigrationWindow,
  updateSpeciesEcologyContext,
} from './species-evidence.ts';
import { FIELD_GUIDE_SPECIES_CSS, renderSpeciesEvidencePanel } from './species-panel.ts';
import { FIELD_GUIDE_BASE_CSS } from './styles.ts';

const STYLE_ID = 'aw-field-guide-style';
const DEFAULT_SAMPLE_MS = 500;
const styleRefCounts = new WeakMap<Document, number>();
const FAUNA_GUIDE_EVENT_NAME = 'arcward:fauna-guide';
const AUDIO_CAPTION_CUE_EVENT_NAME = 'arcward:audio-soundscape-cue';
const PHOTO_SAVED_EVENT_NAME = 'arcward:photo-saved';

export const FIELD_GUIDE_CSS = `${FIELD_GUIDE_BASE_CSS}\n${FIELD_GUIDE_SPECIES_CSS}`;

export interface AttachFieldGuideOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly storage?: StorageLike | null;
  readonly sampleMs?: number;
  readonly nowMs?: () => number;
  readonly ringKey?: string | null;
  readonly readGroundH?: (pos: Readonly<RingPos>) => number | undefined;
  readonly readDaylight?: () => number | undefined;
  readonly readPhotoSubjects?: () => readonly PhotoFramingSubjectInput[];
  readonly readUpcomingMigrations?: () => readonly UpcomingMigrationWindow[];
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly mountHud?: boolean;
  readonly mountTrigger?: boolean;
  /** Open the Field Guide modal immediately upon attach (used by lazy click / `Alt+Shift+3`). */
  readonly startOpen?: boolean;
}

export interface FieldGuideController {
  readonly open: boolean;
  setOpen(next: boolean): void;
  toggleOpen(): boolean;
  getTab(): FieldGuideTabId;
  setTab(tab: FieldGuideTabId): void;
  getBiomeSearch(): string;
  setBiomeSearch(query: string): void;
  getFieldNoteText(): string;
  copyFieldNote(): Promise<boolean>;
  sampleNow(): FieldGuideContext;
  getContext(): FieldGuideContext;
  getLiveDiscoveries(): readonly FieldGuideLiveHighlight[];
  getDiscovered(): readonly FieldGuideMilestoneId[];
  getSpeciesEvidenceState?(): SpeciesEvidenceState;
  selectSpecies?(speciesKey: string): void;
  recordSpeciesPhoto?(opts: {
    readonly photoId: string;
    readonly candidates: readonly PhotoFramingSubjectInput[];
    readonly sector?: string;
    readonly timeS?: number;
    readonly thumbnailUrl?: string | null;
    readonly fovDeg?: number;
    readonly aspect?: number;
  }): PhotoObservationResult;
  updateSpeciesEcology?(opts: {
    readonly seasonQuarter?:
      | 'spring-bloom'
      | 'summer-peak'
      | 'autumn-drift'
      | 'winter-refuge'
      | null;
    readonly seasonPhaseDeg?: number | null;
    readonly seasonPeriodGameS?: number | null;
    readonly upcomingMigrations?: readonly UpcomingMigrationWindow[];
  }): SpeciesEvidenceState;
  resetDiscoveries(): void;
  stop(): void;
}

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

function acquireStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && doc.head && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById(STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = STYLE_ID;
        style.textContent = FIELD_GUIDE_CSS;
        doc.head.appendChild(style);
      }
    } catch {
      // Tolerate stub documents.
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefCounts.get(doc) ?? 0;
    if (cur <= 1) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore cleanup errors.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

function dispatchDocEvent(doc: Document | null | undefined, name: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(name, { detail }));
    } else {
      doc.dispatchEvent({ type: name, detail } as unknown as Event);
    }
  } catch {
    // Isolate listener errors.
  }
}

function resolveWeatherSeverity(detail: unknown): string | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const rec = detail as Record<string, unknown>;
  const rawSeverity = Object.hasOwn(rec, 'severity')
    ? sanitizeFieldGuideLabel(rec.severity, 32)
    : '';
  if (rawSeverity.length > 0) {
    return rawSeverity;
  }
  const stormCellDistM = Object.hasOwn(rec, 'stormCellDistM') ? rec.stormCellDistM : undefined;
  const precipRate = Object.hasOwn(rec, 'precipRate') ? rec.precipRate : undefined;
  const windSpeedMps = Object.hasOwn(rec, 'windSpeedMps') ? rec.windSpeedMps : undefined;
  const hasDist = typeof stormCellDistM === 'number' && Number.isFinite(stormCellDistM);
  const hasPrecip = typeof precipRate === 'number' && Number.isFinite(precipRate);
  const hasWind = typeof windSpeedMps === 'number' && Number.isFinite(windSpeedMps);
  if (!hasDist && !hasPrecip && !hasWind) return null;
  if (hasDist && stormCellDistM < 8_000) return 'warning';
  if ((hasPrecip && precipRate >= 0.35) || (hasWind && windSpeedMps >= 14)) {
    return 'watch';
  }
  return 'calm';
}

function defaultStorage(win: Window | null): StorageLike | null {
  try {
    return win?.localStorage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  } catch {
    return null;
  }
}

function clearNode(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

/**
 * Attaches the `?flags=field-guide` naturalist & astrophysics field guide controller.
 */
export function attachFieldGuide(
  app: App,
  opts: AttachFieldGuideOptions = {},
): FieldGuideController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const storage = opts.storage !== undefined ? opts.storage : defaultStorage(win);
  const sampleMs =
    typeof opts.sampleMs === 'number' && Number.isFinite(opts.sampleMs) && opts.sampleMs >= 0
      ? opts.sampleMs
      : DEFAULT_SAMPLE_MS;
  const shouldMount = opts.mountHud !== false && doc != null;

  let stopped = false;
  let open = false;
  let activeTab: FieldGuideTabId = 'here';
  let biomeQuery = '';
  let stormSeverity = 'calm';
  let timer: ReturnType<typeof setInterval> | undefined;
  let releaseStyle: (() => void) | null = null;
  let aiTranslateHandle: ChromeCapsTriggerHandle | null = null;
  const nowMs = typeof opts.nowMs === 'function' ? opts.nowMs : () => Date.now();
  let discovered: FieldGuideMilestoneId[] = loadDiscoveredMilestones(storage);
  let liveDiscoveries: FieldGuideLiveHighlight[] = [];
  let speciesState: SpeciesEvidenceState = createInitialSpeciesEvidenceState(
    app.spec,
    opts.ringKey,
    storage,
  );
  const hydratePersistedWave40Discoveries = (): void => {
    const activeKey = speciesState.ringIdentity?.ringKey ?? opts.ringKey ?? null;
    const expUpdate = hydratePersistedExperienceHighlight(storage, activeKey);
    if (expUpdate) {
      liveDiscoveries = applyFieldGuideDiscoveryUpdate(liveDiscoveries, expUpdate);
    }
    const specUpdate = hydratePersistedSpecimenHighlight(storage, activeKey);
    if (specUpdate) {
      liveDiscoveries = applyFieldGuideDiscoveryUpdate(liveDiscoveries, specUpdate);
    }
  };
  hydratePersistedWave40Discoveries();
  let lastNearbyActiveSpecies: { speciesId: number; speciesName?: string }[] = [];
  const seenLiveEvents = new WeakSet<Event>();

  let hostEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let dialogEl: HTMLDialogElement | null = null;
  let subEl: HTMLParagraphElement | null = null;
  let copyStatusEl: HTMLParagraphElement | null = null;
  let bannerClassEl: HTMLSpanElement | null = null;
  let bannerGenEl: HTMLSpanElement | null = null;
  let bannerStripEl: HTMLSpanElement | null = null;
  let tabButtons: Map<FieldGuideTabId, HTMLButtonElement> = new Map();
  let tabPanels: Map<FieldGuideTabId, HTMLDivElement> = new Map();
  let liveDiscoveriesTitleEl: HTMLHeadingElement | null = null;
  let liveDiscoveriesListEl: HTMLDivElement | null = null;
  let liveListEl: HTMLDivElement | null = null;
  let allListEl: HTMLDivElement | null = null;
  let checklistTitleEl: HTMLHeadingElement | null = null;
  let milestonesEl: HTMLDivElement | null = null;
  let biomeSearchInput: HTMLInputElement | null = null;
  let biomeClearBtn: HTMLButtonElement | null = null;
  let biomeCountEl: HTMLSpanElement | null = null;
  let biomeEmptyEl: HTMLParagraphElement | null = null;
  let activeBiomeTitleEl: HTMLHeadingElement | null = null;
  let allBiomesTitleEl: HTMLHeadingElement | null = null;
  let biomesActiveEl: HTMLDivElement | null = null;
  let biomesAllEl: HTMLDivElement | null = null;
  let habitatMetricsEl: HTMLDivElement | null = null;
  let habitatRefsEl: HTMLDivElement | null = null;
  let speciesPanelEl: HTMLDivElement | null = null;

  const readCurrentContext = (): FieldGuideContext => {
    let live: ReturnType<NonNullable<App['readLiveView']>> | undefined;
    try {
      live = app.readLiveView?.();
    } catch {
      live = undefined;
    }
    const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    let groundH: number | undefined;
    if (typeof opts.readGroundH === 'function') {
      try {
        groundH = opts.readGroundH(pos);
      } catch {
        groundH = undefined;
      }
    }
    let daylight: number | undefined;
    if (typeof opts.readDaylight === 'function') {
      try {
        daylight = opts.readDaylight();
      } catch {
        daylight = undefined;
      }
    } else if (app.spec) {
      try {
        const timeS = app.readCurrentView?.()?.timeS;
        if (typeof timeS === 'number' && Number.isFinite(timeS)) {
          const dayFrac = floorMod(tAt(app.spec, pos, timeS, app.flags), 1);
          daylight = 0.5 - 0.5 * Math.cos(2 * Math.PI * dayFrac);
        }
      } catch {
        daylight = undefined;
      }
    }
    return evaluateFieldGuideContext({
      spec: app.spec,
      pos,
      groundH,
      daylight,
      stormSeverity,
    });
  };

  let latest: FieldGuideContext = readCurrentContext();

  const mergeDiscoveries = (incoming: readonly FieldGuideMilestoneId[]): boolean => {
    const prevCount = discovered.length;
    const merged = normalizeDiscoveredMilestones([...discovered, ...incoming]);
    if (merged.length !== prevCount) {
      discovered = merged;
      saveDiscoveredMilestones(storage, discovered);
      return true;
    }
    return false;
  };

  const renderCard = (
    container: HTMLDivElement,
    entryId: (typeof FIELD_GUIDE_ENTRIES)[number]['id'],
    isLive: boolean,
  ): void => {
    if (!doc) return;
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
  };

  const renderBiomeCard = (
    container: HTMLDivElement,
    profile: FieldGuideBiomeProfile,
    isActive: boolean,
  ): void => {
    if (!doc) return;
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
  };

  const formatMetricKm = (m: number): string => {
    if (!Number.isFinite(m) || m <= 0) return '—';
    if (m >= 1_000_000_000) return `${(m / 1_000_000_000).toFixed(2)} Gm`;
    if (m >= 10_000) return `${(m / 1_000).toFixed(1)} km`;
    if (m >= 1_000) return `${(m / 1_000).toFixed(2)} km`;
    return `${Math.round(m)} m`;
  };

  const syncTabs = (): void => {
    for (const [id, btn] of tabButtons) {
      const selected = activeTab === id;
      btn.setAttribute('aria-selected', String(selected));
      btn.tabIndex = selected ? 0 : -1;
    }
    for (const [id, panel] of tabPanels) {
      panel.hidden = activeTab !== id;
    }
  };

  const setTab = (next: FieldGuideTabId): void => {
    if (stopped) return;
    activeTab = next === 'biomes' || next === 'habitat' || next === 'species' ? next : 'here';
    syncTabs();
  };

  const selectSpecies = (speciesKey: string): void => {
    if (stopped || !speciesKey) return;
    speciesState = { ...speciesState, selectedSpeciesKey: speciesKey };
    render();
  };

  const persistSpeciesState = (next: SpeciesEvidenceState): void => {
    if (next === speciesState) return;
    speciesState = next;
    saveSpeciesEvidenceStore(storage, speciesState.store);
  };

  const getFieldNoteText = (): string =>
    buildFieldGuideNoteText(latest, discovered, liveDiscoveries);

  const copyFieldNote = async (): Promise<boolean> => {
    if (stopped) return false;
    const text = getFieldNoteText();
    const setStatus = (msg: string) => {
      if (!stopped && copyStatusEl) copyStatusEl.textContent = msg;
    };
    if (typeof opts.copyText === 'function') {
      try {
        await opts.copyText(text);
        setStatus(`Copied field note for ${latest.ringName}.`);
        return true;
      } catch {
        setStatus('Could not copy field note.');
        return false;
      }
    }
    const nav = win?.navigator ?? (typeof navigator !== 'undefined' ? navigator : undefined);
    if (nav?.clipboard && typeof nav.clipboard.writeText === 'function') {
      try {
        await nav.clipboard.writeText(text);
        setStatus(`Copied field note for ${latest.ringName}.`);
        return true;
      } catch {
        // Fall through to execCommand fallback.
      }
    }
    if (doc && typeof doc.createElement === 'function' && typeof doc.execCommand === 'function') {
      const ta = doc.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      (doc.body ?? doc.documentElement)?.appendChild(ta);
      try {
        ta.select();
        const ok = doc.execCommand('copy');
        setStatus(ok ? `Copied field note for ${latest.ringName}.` : 'Could not copy field note.');
        return ok;
      } catch {
        setStatus('Could not copy field note.');
        return false;
      } finally {
        ta.remove();
      }
    }
    setStatus('Clipboard unavailable.');
    return false;
  };

  const renderBiomes = (): void => {
    if (!biomesActiveEl || !biomesAllEl) return;
    const hasCustomActive = !FIELD_GUIDE_BIOME_PROFILES.some(
      (p) => p.id === latest.biomeProfile.id,
    );
    const allCatalog = hasCustomActive
      ? [latest.biomeProfile, ...FIELD_GUIDE_BIOME_PROFILES]
      : FIELD_GUIDE_BIOME_PROFILES;
    const trimmed = biomeQuery.trim();
    const filtered = filterFieldGuideBiomeProfiles(allCatalog, biomeQuery);
    const activeMatched = filtered.some((p) => p.id === latest.biomeProfile.id);
    const otherMatches = filtered.filter((p) => p.id !== latest.biomeProfile.id);

    if (biomeSearchInput && doc?.activeElement !== biomeSearchInput) {
      if (biomeSearchInput.value !== biomeQuery) biomeSearchInput.value = biomeQuery;
    }
    if (biomeClearBtn) biomeClearBtn.hidden = trimmed.length === 0;
    if (biomeCountEl) {
      biomeCountEl.textContent =
        trimmed.length === 0
          ? `${allCatalog.length} biome profiles`
          : `${filtered.length} of ${allCatalog.length} matching`;
    }
    if (biomeEmptyEl) biomeEmptyEl.hidden = filtered.length > 0;
    if (activeBiomeTitleEl) activeBiomeTitleEl.hidden = !activeMatched;
    if (allBiomesTitleEl) allBiomesTitleEl.hidden = otherMatches.length === 0;

    clearNode(biomesActiveEl);
    if (activeMatched) {
      renderBiomeCard(biomesActiveEl, latest.biomeProfile, true);
    }
    clearNode(biomesAllEl);
    for (const profile of otherMatches) {
      renderBiomeCard(biomesAllEl, profile, false);
    }
  };

  const setBiomeSearch = (query: string): void => {
    if (stopped) return;
    biomeQuery = typeof query === 'string' ? query : '';
    renderBiomes();
  };

  const render = (): void => {
    if (stopped || !pillBtn) return;
    pillBtn.setAttribute('aria-expanded', String(open));
    pillBtn.textContent = `Field Guide · ${discovered.length}/${FIELD_GUIDE_MILESTONES.length} (${localizeShortcutLabel('Alt+Shift+3', win?.navigator)})`;

    if (
      !open ||
      !subEl ||
      !liveListEl ||
      !allListEl ||
      !checklistTitleEl ||
      !milestonesEl ||
      !doc
    ) {
      return;
    }
    syncTabs();

    subEl.textContent = latest.isCylinder
      ? `${latest.ringName} · ${latest.habitatClass} (${latest.effectiveGravityG.toFixed(2)} g · ${latest.stripLabel})`
      : `${latest.ringName} · ${latest.habitatClass} (AGL ${Math.round(latest.aglM)} m)`;

    if (bannerClassEl) {
      bannerClassEl.textContent = latest.habitatClass;
    }
    if (bannerGenEl) {
      bannerGenEl.textContent = `${latest.biomeProfile.name} (${latest.generatorId})`;
    }
    if (bannerStripEl) {
      bannerStripEl.textContent = latest.stripInfo.label;
      bannerStripEl.className =
        latest.stripInfo.kind === 'land'
          ? 'aw-fg-badge aw-fg-badge--land'
          : latest.stripInfo.kind === 'window'
            ? 'aw-fg-badge aw-fg-badge--window'
            : 'aw-fg-badge';
    }

    clearNode(liveListEl);
    const activeSet = new Set(latest.activeEntryIds);
    for (const id of latest.activeEntryIds) {
      renderCard(liveListEl, id, true);
    }

    if (liveDiscoveriesTitleEl && liveDiscoveriesListEl) {
      const hasObs = liveDiscoveries.length > 0;
      liveDiscoveriesTitleEl.hidden = !hasObs;
      liveDiscoveriesListEl.hidden = !hasObs;
      clearNode(liveDiscoveriesListEl);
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
        liveDiscoveriesListEl.appendChild(card);
      }
    }

    checklistTitleEl.textContent = `Auto-Discovery Checklist (${discovered.length}/${FIELD_GUIDE_MILESTONES.length})`;
    clearNode(milestonesEl);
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
      milestonesEl.appendChild(item);
    }

    clearNode(allListEl);
    for (const entry of FIELD_GUIDE_ENTRIES) {
      if (!activeSet.has(entry.id)) {
        renderCard(allListEl, entry.id, false);
      }
    }

    renderBiomes();

    if (habitatMetricsEl && habitatRefsEl) {
      clearNode(habitatMetricsEl);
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
        habitatMetricsEl.appendChild(box);
      }
      clearNode(habitatRefsEl);
      for (const entry of FIELD_GUIDE_ENTRIES) {
        if (entry.category === 'Astrophysics' || entry.category === 'Habitat') {
          renderCard(habitatRefsEl, entry.id, activeSet.has(entry.id));
        }
      }
    }

    if (speciesPanelEl) {
      renderSpeciesEvidencePanel({
        doc,
        container: speciesPanelEl,
        state: speciesState,
        onSelectSpecies: selectSpecies,
      });
    }
  };

  const sampleNow = (): FieldGuideContext => {
    if (stopped) return latest;
    latest = readCurrentContext();
    mergeDiscoveries(latest.triggeredMilestones);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
    return latest;
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const target = Boolean(next);
    if (target === open) return;
    open = target;
    if (dialogEl) {
      if (open) {
        dialogEl.setAttribute('aria-modal', 'true');
        try {
          if (typeof dialogEl.showModal === 'function') {
            if (!dialogEl.open) dialogEl.showModal();
          } else {
            dialogEl.setAttribute('open', '');
          }
        } catch {
          dialogEl.setAttribute('open', '');
        }
      } else {
        dialogEl.removeAttribute('aria-modal');
        try {
          if (typeof dialogEl.close === 'function' && dialogEl.open) {
            dialogEl.close();
          } else {
            dialogEl.removeAttribute('open');
          }
        } catch {
          dialogEl.removeAttribute('open');
        }
        if (!isFieldGuideCleanViewActive(doc)) {
          pillBtn?.focus?.();
        }
      }
    }
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  const toggleOpen = (): boolean => {
    setOpen(!open);
    return open;
  };

  const resetDiscoveries = (): void => {
    if (stopped) return;
    discovered = [];
    saveDiscoveredMilestones(storage, discovered);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };

  const onDialogClick = (ev: Event): void => {
    if (ev.target !== dialogEl || !dialogEl) return;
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
    setOpen(false);
  };

  const onDialogCancel = (ev: Event): void => {
    ev.preventDefault();
    setOpen(false);
  };

  const onDialogClose = (): void => {
    dialogEl?.removeAttribute('aria-modal');
    if (stopped || !open) return;
    open = false;
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
    if (!isFieldGuideCleanViewActive(doc)) {
      pillBtn?.focus?.();
    }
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

  if (shouldMount && doc && typeof doc.createElement === 'function') {
    releaseStyle = acquireStyle(doc);
    if (opts.mountTrigger !== false) {
      hostEl = doc.createElement('div');
      hostEl.className = 'aw-fg-host';

      pillBtn = doc.createElement('button');
      pillBtn.type = 'button';
      pillBtn.className = 'aw-fg-pill';
      pillBtn.setAttribute('aria-expanded', 'false');
      pillBtn.setAttribute('aria-haspopup', 'dialog');
      pillBtn.addEventListener('click', () => toggleOpen());
      hostEl.appendChild(pillBtn);
    }

    dialogEl = doc.createElement('dialog');
    dialogEl.className = 'aw-fg-dialog';
    dialogEl.setAttribute('closedby', 'any');
    dialogEl.setAttribute('aria-label', 'Naturalist and Astrophysics Field Guide');
    dialogEl.addEventListener('click', onDialogClick);
    dialogEl.addEventListener('cancel', onDialogCancel);
    dialogEl.addEventListener('close', onDialogClose);
    dialogEl.addEventListener('keydown', onDialogKeyDown);

    const head = doc.createElement('div');
    head.className = 'aw-fg-head';
    const titleWrap = doc.createElement('div');
    const title = doc.createElement('h2');
    title.className = 'aw-fg-title';
    title.textContent = 'Naturalist & Astrophysics Field Guide';
    subEl = doc.createElement('p');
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
      void copyFieldNote();
    });
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-fg-btn';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => setOpen(false));
    headActions.appendChild(copyNoteBtn);
    headActions.appendChild(closeBtn);
    head.appendChild(titleWrap);
    head.appendChild(headActions);

    copyStatusEl = doc.createElement('p');
    copyStatusEl.className = 'aw-fg-copy-status';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');
    copyStatusEl.setAttribute('data-fg-copy-status', '1');

    const banner = doc.createElement('div');
    banner.className = 'aw-fg-banner';
    banner.setAttribute('data-fg-banner', '1');
    bannerClassEl = doc.createElement('span');
    bannerClassEl.className = 'aw-fg-badge';
    bannerClassEl.setAttribute('data-fg-habitat-class', '1');
    bannerGenEl = doc.createElement('span');
    bannerGenEl.className = 'aw-fg-badge';
    bannerGenEl.setAttribute('data-fg-generator', '1');
    bannerStripEl = doc.createElement('span');
    bannerStripEl.className = 'aw-fg-badge';
    bannerStripEl.setAttribute('data-fg-strip-badge', '1');
    banner.appendChild(bannerClassEl);
    banner.appendChild(bannerGenEl);
    banner.appendChild(bannerStripEl);

    const tabOrder: readonly { readonly id: FieldGuideTabId; readonly label: string }[] = [
      { id: 'here', label: 'Here' },
      { id: 'biomes', label: 'Biomes' },
      { id: 'habitat', label: 'Habitat' },
      { id: 'species', label: 'Species' },
    ];
    const tabList = doc.createElement('div');
    tabList.className = 'aw-fg-tabs';
    tabList.setAttribute('role', 'tablist');
    tabList.setAttribute('aria-label', 'Field Guide sections');
    tabButtons = new Map();
    tabPanels = new Map();
    for (let i = 0; i < tabOrder.length; i++) {
      const def = tabOrder[i] as { readonly id: FieldGuideTabId; readonly label: string };
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-fg-tab';
      btn.id = `aw-fg-tab-${def.id}`;
      btn.setAttribute('role', 'tab');
      btn.setAttribute('data-tab', def.id);
      btn.setAttribute('aria-controls', `aw-fg-panel-${def.id}`);
      btn.setAttribute('aria-selected', String(activeTab === def.id));
      btn.tabIndex = activeTab === def.id ? 0 : -1;
      btn.textContent = def.label;
      btn.addEventListener('click', () => setTab(def.id));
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
        const nextIdx = (i + delta + tabOrder.length) % tabOrder.length;
        const nextDef = tabOrder[nextIdx];
        if (!nextDef) return;
        setTab(nextDef.id);
        tabButtons.get(nextDef.id)?.focus?.();
      });
      tabButtons.set(def.id, btn);
      tabList.appendChild(btn);
    }

    const herePanel = doc.createElement('div');
    herePanel.className = 'aw-fg-tabpanel';
    herePanel.id = 'aw-fg-panel-here';
    herePanel.setAttribute('role', 'tabpanel');
    herePanel.setAttribute('aria-labelledby', 'aw-fg-tab-here');
    herePanel.setAttribute('data-tabpanel', 'here');

    liveDiscoveriesTitleEl = doc.createElement('h3');
    liveDiscoveriesTitleEl.className = 'aw-fg-sec-title';
    liveDiscoveriesTitleEl.textContent = 'Live Field Observations (M3–M6)';
    liveDiscoveriesTitleEl.hidden = true;
    liveDiscoveriesListEl = doc.createElement('div');
    liveDiscoveriesListEl.className = 'aw-fg-list';
    liveDiscoveriesListEl.setAttribute('data-fg-live-discoveries', 'true');
    liveDiscoveriesListEl.hidden = true;

    const liveSecTitle = doc.createElement('h3');
    liveSecTitle.className = 'aw-fg-sec-title';
    liveSecTitle.textContent = 'Live Around You';
    liveListEl = doc.createElement('div');
    liveListEl.className = 'aw-fg-list';

    const checkHead = doc.createElement('div');
    checkHead.className = 'aw-fg-check-head';
    checklistTitleEl = doc.createElement('h3');
    checklistTitleEl.className = 'aw-fg-sec-title';
    const resetBtn = doc.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'aw-fg-btn';
    resetBtn.textContent = 'Reset';
    resetBtn.addEventListener('click', () => resetDiscoveries());
    checkHead.appendChild(checklistTitleEl);
    checkHead.appendChild(resetBtn);
    milestonesEl = doc.createElement('div');
    milestonesEl.className = 'aw-fg-milestones';

    const refTitle = doc.createElement('h3');
    refTitle.className = 'aw-fg-sec-title';
    refTitle.textContent = 'Field Reference';
    allListEl = doc.createElement('div');
    allListEl.className = 'aw-fg-list';

    herePanel.appendChild(liveDiscoveriesTitleEl);
    herePanel.appendChild(liveDiscoveriesListEl);
    herePanel.appendChild(liveSecTitle);
    herePanel.appendChild(liveListEl);
    herePanel.appendChild(checkHead);
    herePanel.appendChild(milestonesEl);
    herePanel.appendChild(refTitle);
    herePanel.appendChild(allListEl);
    tabPanels.set('here', herePanel);

    const biomesPanel = doc.createElement('div');
    biomesPanel.className = 'aw-fg-tabpanel';
    biomesPanel.id = 'aw-fg-panel-biomes';
    biomesPanel.setAttribute('role', 'tabpanel');
    biomesPanel.setAttribute('aria-labelledby', 'aw-fg-tab-biomes');
    biomesPanel.setAttribute('data-tabpanel', 'biomes');
    biomesPanel.hidden = true;

    const searchRow = doc.createElement('div');
    searchRow.className = 'aw-fg-search-row';
    biomeSearchInput = doc.createElement('input');
    biomeSearchInput.type = 'search';
    biomeSearchInput.className = 'aw-fg-search';
    biomeSearchInput.setAttribute('role', 'searchbox');
    biomeSearchInput.setAttribute('aria-label', 'Search biome ecology profiles');
    biomeSearchInput.placeholder = `Search ${FIELD_GUIDE_BIOME_PROFILES.length} biome profiles (e.g. mangrove, obsidian, cenote, tepui)…`;
    biomeSearchInput.addEventListener('input', () => {
      setBiomeSearch(biomeSearchInput?.value ?? '');
    });
    biomeClearBtn = doc.createElement('button');
    biomeClearBtn.type = 'button';
    biomeClearBtn.className = 'aw-fg-btn aw-fg-search-clear';
    biomeClearBtn.setAttribute('data-action', 'clear-biome-search');
    biomeClearBtn.textContent = 'Clear';
    biomeClearBtn.hidden = true;
    biomeClearBtn.addEventListener('click', () => {
      setBiomeSearch('');
      biomeSearchInput?.focus?.();
    });
    biomeCountEl = doc.createElement('span');
    biomeCountEl.className = 'aw-fg-search-count';
    biomeCountEl.setAttribute('aria-live', 'polite');
    biomeCountEl.setAttribute('data-fg-biome-count', '1');
    searchRow.appendChild(biomeSearchInput);
    searchRow.appendChild(biomeClearBtn);
    searchRow.appendChild(biomeCountEl);

    biomeEmptyEl = doc.createElement('p');
    biomeEmptyEl.className = 'aw-fg-empty';
    biomeEmptyEl.setAttribute('data-fg-biome-empty', 'true');
    biomeEmptyEl.textContent = 'No biome ecology profiles match your search.';
    biomeEmptyEl.hidden = true;

    activeBiomeTitleEl = doc.createElement('h3');
    activeBiomeTitleEl.className = 'aw-fg-sec-title';
    activeBiomeTitleEl.textContent = 'Active World-Generator Ecology';
    biomesActiveEl = doc.createElement('div');
    biomesActiveEl.className = 'aw-fg-list';
    allBiomesTitleEl = doc.createElement('h3');
    allBiomesTitleEl.className = 'aw-fg-sec-title';
    allBiomesTitleEl.textContent = 'All Pluggable World Generators';
    biomesAllEl = doc.createElement('div');
    biomesAllEl.className = 'aw-fg-list';
    biomesPanel.appendChild(searchRow);
    biomesPanel.appendChild(biomeEmptyEl);
    biomesPanel.appendChild(activeBiomeTitleEl);
    biomesPanel.appendChild(biomesActiveEl);
    biomesPanel.appendChild(allBiomesTitleEl);
    biomesPanel.appendChild(biomesAllEl);
    tabPanels.set('biomes', biomesPanel);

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
    habitatMetricsEl = doc.createElement('div');
    habitatMetricsEl.className = 'aw-fg-kv-grid';
    const habRefTitle = doc.createElement('h3');
    habRefTitle.className = 'aw-fg-sec-title';
    habRefTitle.textContent = 'Habitat & Astrophysics Notes';
    habitatRefsEl = doc.createElement('div');
    habitatRefsEl.className = 'aw-fg-list';
    habitatPanel.appendChild(habGeomTitle);
    habitatPanel.appendChild(habitatMetricsEl);
    habitatPanel.appendChild(habRefTitle);
    habitatPanel.appendChild(habitatRefsEl);
    tabPanels.set('habitat', habitatPanel);

    speciesPanelEl = doc.createElement('div');
    speciesPanelEl.className = 'aw-fg-tabpanel';
    speciesPanelEl.id = 'aw-fg-panel-species';
    speciesPanelEl.setAttribute('role', 'tabpanel');
    speciesPanelEl.setAttribute('aria-labelledby', 'aw-fg-tab-species');
    speciesPanelEl.setAttribute('data-tabpanel', 'species');
    speciesPanelEl.hidden = true;
    tabPanels.set('species', speciesPanelEl);

    dialogEl.appendChild(head);
    dialogEl.appendChild(copyStatusEl);
    dialogEl.appendChild(banner);
    dialogEl.appendChild(tabList);
    dialogEl.appendChild(herePanel);
    dialogEl.appendChild(biomesPanel);
    dialogEl.appendChild(habitatPanel);
    dialogEl.appendChild(speciesPanelEl);

    aiTranslateHandle = attachFieldGuideAiTranslate({
      doc,
      win,
      actionsHost: headActions,
      cardParent: dialogEl,
      insertBeforeEl: banner,
      getNoteText: getFieldNoteText,
      onStatus: (msg) => {
        if (!stopped && copyStatusEl) copyStatusEl.textContent = msg;
      },
    });

    const parent = doc.body ?? doc.documentElement;
    if (hostEl) parent?.appendChild(hostEl);
    parent?.appendChild(dialogEl);
  }

  const onOpenFieldGuide = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    const openDetail = (ev as CustomEvent<{ open?: unknown } | undefined>).detail?.open;
    if (openDetail === true) setOpen(true);
    else toggleOpen();
  };
  doc?.addEventListener?.('arcward:open-field-guide', onOpenFieldGuide);

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if (keyEv.code === 'Escape' && open) {
      if (!shouldCloseFieldGuideOnEscape(keyEv, doc, dialogEl)) return;
      keyEv.preventDefault?.();
      keyEv.stopPropagation?.();
      setOpen(false);
      return;
    }
    if (!shouldToggleFieldGuide(keyEv, doc, dialogEl)) return;
    keyEv.preventDefault?.();
    toggleOpen();
  };
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const onWeather = (ev: Event): void => {
    if (stopped) return;
    const nextSeverity = resolveWeatherSeverity((ev as CustomEvent<unknown>).detail);
    if (nextSeverity !== null) {
      stormSeverity = nextSeverity;
      sampleNow();
    }
  };
  win?.addEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather);
  doc?.addEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather);

  const onStorage = (ev: Event): void => {
    if (stopped) return;
    const storageEv = ev as StorageEvent;
    if (storageEv.storageArea != null && storage != null && storageEv.storageArea !== storage) {
      return;
    }
    if (
      storageEv.key !== null &&
      storageEv.key !== FIELD_GUIDE_STORAGE_KEY &&
      storageEv.key !== FIELD_GUIDE_SPECIES_EVIDENCE_STORAGE_KEY &&
      storageEv.key !== FIELD_GUIDE_EXPERIENCES_STORAGE_KEY &&
      storageEv.key !== FIELD_GUIDE_SPECIMENS_STORAGE_KEY
    ) {
      return;
    }
    discovered = loadDiscoveredMilestones(storage);
    speciesState = { ...speciesState, store: loadSpeciesEvidenceStore(storage) };
    hydratePersistedWave40Discoveries();
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  };
  win?.addEventListener?.('storage', onStorage);

  const onLiveDiscovery = (ev: Event): void => {
    if (stopped || !ev) return;
    if (seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const detail = (ev as CustomEvent<unknown>).detail;
    if (ev.type === FIELD_GUIDE_FAUNA_EVENT && detail && typeof detail === 'object') {
      const rec = detail as Record<string, unknown>;
      persistSpeciesState(
        recordSpeciesCallObservation(speciesState, {
          kind:
            typeof rec.kind === 'string'
              ? rec.kind
              : typeof rec.callKind === 'string'
                ? rec.callKind
                : 'call',
          direction: typeof rec.direction === 'string' ? rec.direction : null,
          distanceM: typeof rec.nearestDistM === 'number' ? rec.nearestDistM : null,
          caption: typeof rec.message === 'string' ? rec.message : null,
          speciesId: typeof rec.speciesId === 'number' ? rec.speciesId : null,
          speciesKey: typeof rec.speciesKey === 'string' ? rec.speciesKey : null,
          speciesName:
            typeof rec.speciesName === 'string'
              ? rec.speciesName
              : typeof rec.species === 'string'
                ? rec.species
                : null,
          nearbyActiveSpecies: Array.isArray(rec.nearbyActiveSpecies)
            ? (rec.nearbyActiveSpecies as {
                speciesId?: number;
                speciesKey?: string;
                speciesName?: string;
              }[])
            : lastNearbyActiveSpecies,
          cooledDown: rec.cooledDown === true,
          tsMs: typeof rec.tsMs === 'number' ? rec.tsMs : nowMs(),
        }),
      );
    } else if (ev.type === FIELD_GUIDE_ECOLOGY_EVENT && detail && typeof detail === 'object') {
      const rec = detail as Record<string, unknown>;
      const migs =
        typeof opts.readUpcomingMigrations === 'function'
          ? opts.readUpcomingMigrations()
          : undefined;
      persistSpeciesState(
        updateSpeciesEcologyContext(speciesState, {
          seasonQuarter:
            typeof rec.seasonQuarter === 'string' ? (rec.seasonQuarter as never) : undefined,
          seasonPhaseDeg: typeof rec.seasonPhaseDeg === 'number' ? rec.seasonPhaseDeg : null,
          seasonPeriodGameS:
            typeof rec.seasonPeriodGameS === 'number' ? rec.seasonPeriodGameS : null,
          upcomingMigrations: migs,
        }),
      );
    }
    const parsed = parseFieldGuideLiveDiscovery(ev.type, detail);
    if (!parsed) {
      render();
      return;
    }
    liveDiscoveries = applyFieldGuideDiscoveryUpdate(liveDiscoveries, parsed);
    render();
    dispatchDocEvent(doc, FIELD_GUIDE_EVENT, {
      open,
      context: latest,
      discovered,
      liveDiscoveries,
    });
  };
  for (const eventName of FIELD_GUIDE_LIVE_DISCOVERY_EVENTS) {
    doc?.addEventListener?.(eventName, onLiveDiscovery, { passive: true });
    win?.addEventListener?.(eventName, onLiveDiscovery, { passive: true });
  }

  const onFaunaGuideEvent = (ev: Event): void => {
    if (stopped || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const detail = (ev as CustomEvent<unknown>).detail as Record<string, unknown> | undefined;
    if (detail?.active !== true || !Array.isArray(detail.species)) return;
    const activeList = detail.species as {
      id: number;
      name?: string;
      discovered: boolean;
      creatureCount: number;
      behavior: never;
    }[];
    lastNearbyActiveSpecies = activeList
      .filter((s) => s && typeof s.id === 'number' && s.creatureCount > 0)
      .map((s) => ({
        speciesId: s.id,
        ...(typeof s.name === 'string' ? { speciesName: s.name } : {}),
      }));
    persistSpeciesState(
      recordFaunaGuideSnapshot(speciesState, activeList, {
        location: latest.stripInfo.label,
        seasonQuarter: speciesState.currentSeasonQuarter,
        tsMs: nowMs(),
      }),
    );
    render();
  };
  doc?.addEventListener?.(FAUNA_GUIDE_EVENT_NAME, onFaunaGuideEvent, { passive: true });

  const onAudioCaptionCue = (ev: Event): void => {
    if (stopped || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const rec = (ev as CustomEvent<unknown>).detail as Record<string, unknown> | undefined;
    if (!rec || typeof rec.kind !== 'string' || !rec.kind.startsWith('fauna-call')) return;
    persistSpeciesState(
      recordSpeciesCallObservation(speciesState, {
        kind: rec.kind.slice('fauna-call-'.length) || 'call',
        direction: typeof rec.direction === 'string' ? rec.direction : null,
        caption: typeof rec.label === 'string' ? rec.label : null,
        nearbyActiveSpecies: lastNearbyActiveSpecies,
        tsMs: typeof rec.tsMs === 'number' ? rec.tsMs : nowMs(),
      }),
    );
    render();
  };
  doc?.addEventListener?.(AUDIO_CAPTION_CUE_EVENT_NAME, onAudioCaptionCue, { passive: true });

  const onPhotoSaved = (ev: Event): void => {
    if (stopped || !ev || seenLiveEvents.has(ev)) return;
    seenLiveEvents.add(ev);
    const rec = (ev as CustomEvent<unknown>).detail as Record<string, unknown> | undefined;
    const candidates = typeof opts.readPhotoSubjects === 'function' ? opts.readPhotoSubjects() : [];
    const spec = (rec?.spec as RingSpec | undefined) ?? app.spec;
    const rk = speciesState.ringIdentity?.ringKey;
    const pos = rec?.pos as RingPos | undefined;
    const lookRaw = rec?.look as readonly [number, number] | undefined;
    if (!spec || !rk || !pos || !Array.isArray(lookRaw) || candidates.length === 0) return;
    const capObj = rec?.caption as { title?: string } | undefined;
    const res = recordSpeciesPhotoObservation(speciesState, {
      photoId: typeof rec?.filename === 'string' ? rec.filename : `photo-${nowMs()}`,
      camera: {
        ringKey: rk,
        pos,
        look: { yaw: lookRaw[0] ?? 0, pitch: lookRaw[1] ?? 0 },
        circumferenceM: spec.circumferenceM,
        sampleGroundH: opts.readGroundH
          ? (ts0, s, u) => opts.readGroundH?.({ ts0, s, u, h: pos.h })
          : undefined,
      },
      candidates,
      sector: capObj?.title || latest.ringName,
      timeS: typeof rec?.timeS === 'number' ? rec.timeS : 0,
      tsMs: nowMs(),
    });
    if (res.recorded) {
      persistSpeciesState(res.state);
      render();
    }
  };
  doc?.addEventListener?.(PHOTO_SAVED_EVENT_NAME, onPhotoSaved, { passive: true });

  const offRing = app.onRingChange?.(() => {
    if (!stopped) {
      liveDiscoveries = [];
      lastNearbyActiveSpecies = [];
      speciesState = syncSpeciesEvidenceRingContext(speciesState, app.spec, opts.ringKey);
      hydratePersistedWave40Discoveries();
      sampleNow();
    }
  });

  // Initial discovery & render.
  mergeDiscoveries(latest.triggeredMilestones);
  render();
  dispatchDocEvent(doc, FIELD_GUIDE_EVENT, { open, context: latest, discovered });
  if (opts.startOpen) setOpen(true);

  if (sampleMs > 0) {
    timer = setInterval(() => {
      if (!stopped) sampleNow();
    }, sampleMs);
  }

  return {
    get open(): boolean {
      return open && !stopped;
    },
    setOpen,
    toggleOpen,
    getTab: () => activeTab,
    setTab,
    getBiomeSearch: () => biomeQuery,
    setBiomeSearch,
    getFieldNoteText,
    copyFieldNote,
    sampleNow,
    getContext: () => latest,
    getLiveDiscoveries: () => [...liveDiscoveries],
    getDiscovered: () => [...discovered],
    getSpeciesEvidenceState: () => speciesState,
    selectSpecies,
    recordSpeciesPhoto(photoOpts) {
      const spec = app.spec;
      const rk = speciesState.ringIdentity?.ringKey;
      const live = app.readLiveView?.();
      const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
      const look = live?.look ?? ([0, 0] as const);
      if (!spec || !rk) {
        return {
          state: speciesState,
          recorded: false,
          attributedSpeciesKey: null,
          reason: 'wrong-ring',
        };
      }
      const res = recordSpeciesPhotoObservation(speciesState, {
        photoId: photoOpts.photoId,
        camera: {
          ringKey: rk,
          pos,
          look: { yaw: look[0], pitch: look[1] },
          circumferenceM: spec.circumferenceM,
          fovDeg: photoOpts.fovDeg,
          aspect: photoOpts.aspect,
          sampleGroundH: opts.readGroundH
            ? (ts0, s, u) => opts.readGroundH?.({ ts0, s, u, h: pos.h })
            : undefined,
        },
        candidates: photoOpts.candidates,
        sector: photoOpts.sector ?? latest.ringName,
        timeS: photoOpts.timeS ?? 0,
        thumbnailUrl: photoOpts.thumbnailUrl,
        tsMs: nowMs(),
      });
      if (res.recorded) {
        persistSpeciesState(res.state);
        render();
      }
      return res;
    },
    updateSpeciesEcology(ecoOpts) {
      persistSpeciesState(updateSpeciesEcologyContext(speciesState, ecoOpts));
      render();
      return speciesState;
    },
    resetDiscoveries,
    stop(): void {
      if (stopped) return;
      stopped = true;
      open = false;
      biomeQuery = '';
      liveDiscoveries = [];
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      safeCall(offRing);
      for (const eventName of FIELD_GUIDE_LIVE_DISCOVERY_EVENTS) {
        safeCall(() => doc?.removeEventListener?.(eventName, onLiveDiscovery));
        safeCall(() => win?.removeEventListener?.(eventName, onLiveDiscovery));
      }
      safeCall(() => doc?.removeEventListener?.(FAUNA_GUIDE_EVENT_NAME, onFaunaGuideEvent));
      safeCall(() => doc?.removeEventListener?.(AUDIO_CAPTION_CUE_EVENT_NAME, onAudioCaptionCue));
      safeCall(() => doc?.removeEventListener?.(PHOTO_SAVED_EVENT_NAME, onPhotoSaved));
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => doc?.removeEventListener?.('arcward:open-field-guide', onOpenFieldGuide));
      safeCall(() => win?.removeEventListener?.('storage', onStorage));
      safeCall(() => win?.removeEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
      safeCall(() => doc?.removeEventListener?.(FIELD_GUIDE_WEATHER_EVENT, onWeather));
      safeCall(() => dialogEl?.removeEventListener?.('click', onDialogClick));
      safeCall(() => dialogEl?.removeEventListener?.('cancel', onDialogCancel));
      safeCall(() => dialogEl?.removeEventListener?.('close', onDialogClose));
      safeCall(() => dialogEl?.removeEventListener?.('keydown', onDialogKeyDown));
      safeCall(() => {
        if (dialogEl?.open && typeof dialogEl.close === 'function') dialogEl.close();
      });
      safeCall(() => aiTranslateHandle?.dispose());
      aiTranslateHandle = null;
      safeCall(() => dialogEl?.remove?.());
      safeCall(() => hostEl?.remove?.());
      dialogEl = null;
      hostEl = null;
      pillBtn = null;
      subEl = null;
      copyStatusEl = null;
      bannerClassEl = null;
      bannerGenEl = null;
      bannerStripEl = null;
      tabButtons.clear();
      tabPanels.clear();
      liveDiscoveriesTitleEl = null;
      liveDiscoveriesListEl = null;
      liveListEl = null;
      allListEl = null;
      checklistTitleEl = null;
      milestonesEl = null;
      biomeSearchInput = null;
      biomeClearBtn = null;
      biomeCountEl = null;
      biomeEmptyEl = null;
      activeBiomeTitleEl = null;
      allBiomesTitleEl = null;
      biomesActiveEl = null;
      biomesAllEl = null;
      habitatMetricsEl = null;
      habitatRefsEl = null;
      speciesPanelEl = null;
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
