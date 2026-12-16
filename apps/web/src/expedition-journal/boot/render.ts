import type { App } from '../../app.ts';
import {
  EXPEDITION_JOURNAL_EVENT,
  EXPEDITION_MILESTONES,
  filterJournalEntries,
  formatAltitudeMetric,
  formatDistanceMetric,
  formatDurationMetric,
  formatJournalGeneratorName,
  resolveJournalGeneratorId,
  resolveJournalHabitatClass,
  resolveJournalStripLabel,
  saveJournalStore,
} from '../model.ts';
import { syncSaveWarningUi } from '../save-warning.ts';
import { type JournalBootState, readPoseSample, SAVE_DEBOUNCE_MS } from './types.ts';

interface JournalRenderContext {
  readonly app: App;
  readonly doc: Document | undefined;
  readonly storage: Storage | null;
  readonly state: JournalBootState;
}

export interface JournalRenderer {
  flushStorage(): void;
  scheduleSave(): void;
  emitEvent(): void;
  renderEntriesDom(): void;
  syncDom(): void;
}

export function createJournalRenderer(rctx: JournalRenderContext): JournalRenderer {
  const { app, doc, storage, state } = rctx;

  const flushStorage = (): void => {
    if (state.saveTimer !== null) {
      clearTimeout(state.saveTimer);
      state.saveTimer = null;
    }
    if (!state.dirty) return;
    state.store = {
      v: 1,
      rings: { ...state.store.rings, [state.currentKey]: state.record },
      entries: state.entries,
    };
    if (saveJournalStore(storage, state.store)) {
      state.dirty = false;
      const recovered = state.saveFailed;
      state.saveFailed = false;
      if (state.dom) syncSaveWarningUi(state.dom.statusEl, state.dom.exportBtn, false, recovered);
      return;
    }
    state.saveFailed = true;
    if (state.dom) syncSaveWarningUi(state.dom.statusEl, state.dom.exportBtn, true, false);
  };

  const scheduleSave = (): void => {
    state.dirty = true;
    if (state.saveTimer !== null || typeof setTimeout !== 'function') return;
    state.saveTimer = setTimeout(() => {
      state.saveTimer = null;
      if (!state.stopped) flushStorage();
    }, SAVE_DEBOUNCE_MS);
  };

  const emitEvent = (): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function') return;
    try {
      const detail = {
        active: !state.stopped,
        open: state.open,
        ringKey: state.currentKey,
        record: state.record,
        entries: state.entries,
        filter: state.filter,
        searchQuery: state.searchQuery,
      };
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(EXPEDITION_JOURNAL_EVENT, { detail }));
      } else {
        doc.dispatchEvent({ type: EXPEDITION_JOURNAL_EVENT, detail } as unknown as Event);
      }
    } catch {
      // Isolate DOM listener throws.
    }
  };

  const renderEntriesDom = (): void => {
    if (!state.dom || !doc) return;
    if (state.dom.searchInput.value !== state.searchQuery) {
      state.dom.searchInput.value = state.searchQuery;
    }
    state.dom.searchClearBtn.hidden = state.searchQuery.trim().length === 0;
    for (const [modeId, btn] of state.dom.filterButtons.entries()) {
      btn.setAttribute('aria-pressed', modeId === state.filter ? 'true' : 'false');
    }
    const baseFiltered = filterJournalEntries(state.entries, state.filter, state.currentKey);
    const filtered = filterJournalEntries(
      state.entries,
      state.filter,
      state.currentKey,
      state.searchQuery,
    );
    const trimmedQuery = state.searchQuery.trim();
    state.dom.filterCountEl.textContent = trimmedQuery
      ? `${filtered.length} of ${baseFiltered.length} ${baseFiltered.length === 1 ? 'entry' : 'entries'}`
      : `${filtered.length} ${filtered.length === 1 ? 'entry' : 'entries'}`;

    while (state.dom.entryListEl.firstChild) {
      state.dom.entryListEl.removeChild(state.dom.entryListEl.firstChild);
    }

    if (filtered.length === 0) {
      state.dom.entryListEl.hidden = true;
      state.dom.entryEmptyEl.hidden = false;
      state.dom.entryEmptyEl.textContent = trimmedQuery
        ? `No entries match "${trimmedQuery}". Try a different term or clear the search.`
        : state.filter === 'pinned'
          ? 'No bookmarked entries yet. Star an entry to bookmark it.'
          : state.filter === 'open-ring'
            ? 'No Open Ring entries logged yet.'
            : state.filter === 'oneill'
              ? "No O'Neill cylinder entries logged yet."
              : state.filter === 'this-world'
                ? 'No entries logged on this world yet.'
                : 'No entries logged yet. Click "Log Entry" to stamp your location.';
      return;
    }

    state.dom.entryListEl.hidden = false;
    state.dom.entryEmptyEl.hidden = true;

    for (const item of filtered) {
      const li = doc.createElement('li');
      li.className = 'aw-ej-entry-item';
      li.dataset.entryId = item.id;

      const body = doc.createElement('div');
      body.className = 'aw-ej-entry-body';

      const noteEl = doc.createElement('span');
      noteEl.className = 'aw-ej-entry-note';
      noteEl.textContent = item.note;
      body.appendChild(noteEl);

      const meta = doc.createElement('div');
      meta.className = 'aw-ej-entry-meta';

      const worldTag = doc.createElement('span');
      worldTag.className = 'aw-ej-entry-tag';
      worldTag.textContent = `${item.worldName} · ${formatJournalGeneratorName(item.generator)} (${item.generator})`;
      meta.appendChild(worldTag);

      const habTag = doc.createElement('span');
      habTag.className = 'aw-ej-entry-tag';
      habTag.textContent = item.stripLabel
        ? `${item.habitatClass} · ${item.stripLabel}`
        : item.habitatClass;
      meta.appendChild(habTag);

      const coordTag = doc.createElement('span');
      coordTag.className = 'aw-ej-entry-tag';
      const gravTxt = item.gravityG !== null ? ` · ${item.gravityG.toFixed(2)}g` : '';
      coordTag.textContent = `${formatAltitudeMetric(item.altitudeM)}${gravTxt} · s=${Math.round(item.posS)}m`;
      meta.appendChild(coordTag);

      body.appendChild(meta);

      const btns = doc.createElement('div');
      btns.className = 'aw-ej-entry-btns';

      const pinBtn = doc.createElement('button');
      pinBtn.type = 'button';
      pinBtn.className = 'aw-ej-pin-btn';
      pinBtn.dataset.action = 'toggle-pin';
      pinBtn.dataset.entryId = item.id;
      pinBtn.setAttribute('aria-pressed', item.pinned ? 'true' : 'false');
      pinBtn.setAttribute('aria-label', item.pinned ? 'Unpin entry' : 'Pin entry');
      pinBtn.textContent = item.pinned ? '★' : '☆';

      const delBtn = doc.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'aw-ej-del-btn';
      delBtn.dataset.action = 'delete-entry';
      delBtn.dataset.entryId = item.id;
      delBtn.setAttribute('aria-label', 'Delete entry');
      delBtn.textContent = '×';

      btns.appendChild(pinBtn);
      btns.appendChild(delBtn);

      li.appendChild(body);
      li.appendChild(btns);
      state.dom.entryListEl.appendChild(li);
    }
  };

  const syncDom = (): void => {
    if (!state.dom) return;
    const unlockedCount = Object.keys(state.record.milestones).length;
    state.dom.trigger.textContent = `Journal · ${unlockedCount}/${EXPEDITION_MILESTONES.length}`;
    state.dom.trigger.setAttribute('aria-expanded', state.open ? 'true' : 'false');
    const spec = state.activeSpec ?? app?.spec;
    const sample = readPoseSample(app);
    const genId = resolveJournalGeneratorId(spec);
    state.dom.stampGenEl.dataset.generatorId = genId;
    state.dom.stampGenEl.textContent = `${formatJournalGeneratorName(genId)} · ${genId}`;
    state.dom.stampHabitatEl.textContent = resolveJournalHabitatClass(spec);
    const strip = resolveJournalStripLabel(spec, sample.pos);
    state.dom.stampStripEl.hidden = strip === null;
    state.dom.stampStripEl.textContent = strip ?? '';
    state.dom.walkEl.textContent = formatDistanceMetric(state.record.walkDistanceM);
    state.dom.flightEl.textContent = formatDistanceMetric(state.record.flightDistanceM);
    state.dom.altEl.textContent = `${Math.round(state.record.peakAltitudeM)} m`;
    state.dom.speedEl.textContent = `${state.record.peakSpeedMps.toFixed(1)} m/s`;
    state.dom.timeEl.textContent = formatDurationMetric(state.record.timeExploringS);
    const isCyl = spec?.ends === 'caps';
    state.dom.gravCard.hidden = !isCyl;
    state.dom.gravEl.textContent =
      state.record.minGravityG !== null ? `${state.record.minGravityG.toFixed(2)} g` : '1.00 g';
    for (const def of EXPEDITION_MILESTONES) {
      const badge = state.dom.milestoneBadges.get(def.id);
      if (!badge) continue;
      const on = state.record.milestones[def.id] !== undefined;
      badge.textContent = on ? 'UNLOCKED' : 'LOCKED';
      badge.className = on ? 'aw-ej-badge aw-ej-badge--on' : 'aw-ej-badge';
    }
    renderEntriesDom();
    if (state.saveFailed) syncSaveWarningUi(state.dom.statusEl, state.dom.exportBtn, true, false);
  };

  return {
    flushStorage,
    scheduleSave,
    emitEvent,
    renderEntriesDom,
    syncDom,
  };
}
