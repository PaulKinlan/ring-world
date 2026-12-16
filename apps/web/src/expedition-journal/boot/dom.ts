import {
  EXPEDITION_JOURNAL_HOTKEY,
  EXPEDITION_MILESTONES,
  type ExpeditionMilestoneId,
  isExpeditionJournalCleanViewActive,
  type JournalFilterMode,
} from '../model.ts';
import { DIALOG_ID, type JournalDom, type MountJournalHandlers, safeCall } from './types.ts';

export const EXPEDITION_JOURNAL_CLEAN_VIEW_CSS = `html.aw-clean .aw-ej-host,
body.aw-clean .aw-ej-host,
body:has(.aw-ui.aw-clean) .aw-ej-host,
.aw-clean .aw-ej-host,
html.aw-clean dialog.aw-ej-dialog,
body.aw-clean dialog.aw-ej-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-ej-dialog,
.aw-clean dialog.aw-ej-dialog {
  display: none;
}`;

export function mountJournalDom(
  doc: Document,
  handlers: MountJournalHandlers,
  acquireStyle: (targetDoc: Document) => () => void,
): JournalDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    const releaseStyle = acquireStyle(doc);
    const removers: Array<() => void> = [];

    const host = doc.createElement('div');
    host.className = 'aw-ej-host';
    host.dataset.panel = 'expedition-journal';

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aw-ej-trigger';
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-controls', DIALOG_ID);
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-keyshortcuts', EXPEDITION_JOURNAL_HOTKEY);
    trigger.textContent = `Journal · 0/${EXPEDITION_MILESTONES.length}`;
    trigger.addEventListener('click', handlers.onToggleOpen);
    removers.push(() => trigger.removeEventListener('click', handlers.onToggleOpen));

    const dialog = doc.createElement('dialog') as HTMLDialogElement;
    dialog.id = DIALOG_ID;
    dialog.className = 'aw-ej-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-label', 'Expedition Journal');

    const head = doc.createElement('div');
    head.className = 'aw-ej-head';
    const title = doc.createElement('h2');
    title.className = 'aw-ej-title';
    title.textContent = 'Expedition Journal & Odometer';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-ej-close';
    closeBtn.setAttribute('aria-label', 'Close Expedition Journal');
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', handlers.onClose);
    removers.push(() => closeBtn.removeEventListener('click', handlers.onClose));
    head.appendChild(title);
    head.appendChild(closeBtn);
    dialog.appendChild(head);

    const stampBar = doc.createElement('div');
    stampBar.className = 'aw-ej-stamp-bar';
    stampBar.dataset.journalStamp = 'bar';
    const stampGenEl = doc.createElement('span');
    stampGenEl.className = 'aw-ej-stamp-chip aw-ej-stamp-chip--gen';
    stampGenEl.dataset.journalStamp = 'generator';
    stampGenEl.textContent = 'ring-v1';
    const stampHabitatEl = doc.createElement('span');
    stampHabitatEl.className = 'aw-ej-stamp-chip';
    stampHabitatEl.dataset.journalStamp = 'habitat';
    stampHabitatEl.textContent = 'Open Ring';
    const stampStripEl = doc.createElement('span');
    stampStripEl.className = 'aw-ej-stamp-chip aw-ej-stamp-chip--strip';
    stampStripEl.dataset.journalStamp = 'strip';
    stampStripEl.hidden = true;
    stampBar.appendChild(stampGenEl);
    stampBar.appendChild(stampHabitatEl);
    stampBar.appendChild(stampStripEl);
    dialog.appendChild(stampBar);

    const grid = doc.createElement('div');
    grid.className = 'aw-ej-grid';

    const makeStat = (key: string, label: string, initial: string) => {
      const box = doc.createElement('div');
      box.className = 'aw-ej-stat';
      box.dataset.stat = key;
      const k = doc.createElement('span');
      k.className = 'aw-ej-stat-k';
      k.textContent = label;
      const v = doc.createElement('span');
      v.className = 'aw-ej-stat-v';
      v.dataset.value = key;
      v.textContent = initial;
      box.appendChild(k);
      box.appendChild(v);
      grid.appendChild(box);
      return { box, val: v };
    };

    const walk = makeStat('walk', 'Walk Distance', '0 m');
    const flight = makeStat('flight', 'Flight Distance', '0 m');
    const alt = makeStat('altitude', 'Peak Altitude', '0 m');
    const speed = makeStat('speed', 'Peak Speed', '0.0 m/s');
    const time = makeStat('time', 'Time Exploring', '0s');
    const grav = makeStat('gravity', 'Min Gravity', '—');
    grav.box.hidden = true;
    dialog.appendChild(grid);

    const logHeading = doc.createElement('h3');
    logHeading.className = 'aw-ej-section-title';
    logHeading.textContent = 'Field Log Entries';
    dialog.appendChild(logHeading);

    const entryForm = doc.createElement('form');
    entryForm.className = 'aw-ej-entry-form';
    const noteInput = doc.createElement('input') as HTMLInputElement;
    noteInput.type = 'text';
    noteInput.className = 'aw-ej-note-input';
    noteInput.dataset.input = 'entry-note';
    noteInput.setAttribute('aria-label', 'Expedition log note');
    noteInput.setAttribute('placeholder', 'Add field note (optional)...');
    noteInput.maxLength = 240;
    const addBtn = doc.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'aw-ej-log-btn';
    addBtn.dataset.action = 'add-entry';
    addBtn.textContent = 'Log Entry';
    const onSubmit = (ev: Event) => {
      ev.preventDefault();
      const text = noteInput.value;
      noteInput.value = '';
      handlers.onAddEntry(text);
    };
    entryForm.addEventListener('submit', onSubmit);
    removers.push(() => entryForm.removeEventListener('submit', onSubmit));
    entryForm.appendChild(noteInput);
    entryForm.appendChild(addBtn);
    dialog.appendChild(entryForm);

    const searchRow = doc.createElement('div');
    searchRow.className = 'aw-ej-search-row';
    const searchInput = doc.createElement('input') as HTMLInputElement;
    searchInput.type = 'search';
    searchInput.className = 'aw-ej-search-input';
    searchInput.dataset.input = 'entry-search';
    searchInput.setAttribute('role', 'searchbox');
    searchInput.setAttribute('aria-label', 'Search journal entries');
    searchInput.setAttribute('placeholder', 'Search notes, worlds, generators, or strips...');
    const onSearchInput = () => handlers.onSearchChange(searchInput.value);
    searchInput.addEventListener('input', onSearchInput);
    removers.push(() => searchInput.removeEventListener('input', onSearchInput));

    const searchClearBtn = doc.createElement('button') as HTMLButtonElement;
    searchClearBtn.type = 'button';
    searchClearBtn.className = 'aw-ej-search-clear';
    searchClearBtn.dataset.action = 'clear-search';
    searchClearBtn.setAttribute('aria-label', 'Clear search');
    searchClearBtn.textContent = 'Clear';
    searchClearBtn.hidden = true;
    const onSearchClear = () => {
      searchInput.value = '';
      handlers.onSearchChange('');
      safeCall(() => searchInput.focus?.());
    };
    searchClearBtn.addEventListener('click', onSearchClear);
    removers.push(() => searchClearBtn.removeEventListener('click', onSearchClear));
    searchRow.appendChild(searchInput);
    searchRow.appendChild(searchClearBtn);
    dialog.appendChild(searchRow);

    const filterRow = doc.createElement('div');
    filterRow.className = 'aw-ej-filter-row';
    const filterGroup = doc.createElement('div');
    filterGroup.className = 'aw-ej-filter-group';
    filterGroup.setAttribute('role', 'group');
    filterGroup.setAttribute('aria-label', 'Filter journal entries');

    const filterDefs: ReadonlyArray<{
      readonly id: JournalFilterMode;
      readonly label: string;
      readonly ariaLabel?: string;
    }> = [
      { id: 'all', label: 'All' },
      { id: 'open-ring', label: 'Open Ring' },
      { id: 'oneill', label: "O'Neill" },
      { id: 'pinned', label: 'Bookmarks', ariaLabel: 'Bookmarks (pinned entries)' },
      { id: 'this-world', label: 'This World' },
    ];
    const filterButtons = new Map<JournalFilterMode, HTMLButtonElement>();
    for (const def of filterDefs) {
      const btn = doc.createElement('button') as HTMLButtonElement;
      btn.type = 'button';
      btn.className = 'aw-ej-filter-btn';
      btn.dataset.filter = def.id;
      btn.setAttribute('aria-pressed', def.id === 'all' ? 'true' : 'false');
      if (def.ariaLabel) btn.setAttribute('aria-label', def.ariaLabel);
      btn.textContent = def.label;
      const onClick = () => handlers.onFilterChange(def.id);
      btn.addEventListener('click', onClick);
      removers.push(() => btn.removeEventListener('click', onClick));
      filterButtons.set(def.id, btn);
      filterGroup.appendChild(btn);
    }

    const filterCountEl = doc.createElement('span');
    filterCountEl.className = 'aw-ej-filter-count';
    filterCountEl.dataset.journalCount = 'entries';
    filterCountEl.setAttribute('aria-live', 'polite');
    filterCountEl.textContent = '0 entries';
    filterRow.appendChild(filterGroup);
    filterRow.appendChild(filterCountEl);
    dialog.appendChild(filterRow);

    const entryListEl = doc.createElement('ul');
    entryListEl.className = 'aw-ej-entry-list';
    entryListEl.dataset.journalEntries = 'list';
    entryListEl.hidden = true;
    const onEntryClick = (ev: Event) => {
      const target = ev.target as HTMLElement | null;
      const btn = target?.closest?.('button[data-action]') as HTMLButtonElement | null;
      if (!btn) return;
      const entryId = btn.dataset.entryId;
      if (!entryId) return;
      if (btn.dataset.action === 'toggle-pin') {
        handlers.onTogglePin(entryId);
      } else if (btn.dataset.action === 'delete-entry') {
        handlers.onDeleteEntry(entryId);
      }
    };
    entryListEl.addEventListener('click', onEntryClick);
    removers.push(() => entryListEl.removeEventListener('click', onEntryClick));
    dialog.appendChild(entryListEl);

    const entryEmptyEl = doc.createElement('p');
    entryEmptyEl.className = 'aw-ej-empty';
    entryEmptyEl.dataset.journalEmpty = 'true';
    entryEmptyEl.textContent = 'No entries logged yet. Click "Log Entry" to stamp your location.';
    dialog.appendChild(entryEmptyEl);

    const msHeading = doc.createElement('h3');
    msHeading.className = 'aw-ej-section-title';
    msHeading.textContent = 'Journey Logbook Milestones';
    dialog.appendChild(msHeading);

    const list = doc.createElement('ul');
    list.className = 'aw-ej-list';
    const milestoneBadges = new Map<ExpeditionMilestoneId, HTMLElement>();
    for (const def of EXPEDITION_MILESTONES) {
      const li = doc.createElement('li');
      li.className = 'aw-ej-milestone';
      li.dataset.milestone = def.id;

      const textWrap = doc.createElement('div');
      textWrap.className = 'aw-ej-ms-text';
      const nameEl = doc.createElement('span');
      nameEl.className = 'aw-ej-ms-name';
      nameEl.textContent = def.label;
      const descEl = doc.createElement('span');
      descEl.className = 'aw-ej-ms-desc';
      descEl.textContent = def.description;
      textWrap.appendChild(nameEl);
      textWrap.appendChild(descEl);

      const badge = doc.createElement('span');
      badge.className = 'aw-ej-badge';
      badge.textContent = 'LOCKED';
      milestoneBadges.set(def.id, badge);

      li.appendChild(textWrap);
      li.appendChild(badge);
      list.appendChild(li);
    }
    dialog.appendChild(list);

    const actions = doc.createElement('div');
    actions.className = 'aw-ej-actions';

    const resetBtn = doc.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'aw-ej-secondary';
    resetBtn.dataset.action = 'reset-journal';
    resetBtn.textContent = 'Reset Logbook';
    resetBtn.addEventListener('click', handlers.onReset);
    removers.push(() => resetBtn.removeEventListener('click', handlers.onReset));

    const copyLogBtn = doc.createElement('button') as HTMLButtonElement;
    copyLogBtn.type = 'button';
    copyLogBtn.className = 'aw-ej-copy-log-btn';
    copyLogBtn.dataset.action = 'copy-markdown-log';
    copyLogBtn.textContent = 'Copy Markdown Log';
    copyLogBtn.addEventListener('click', handlers.onCopyMarkdownLog);
    removers.push(() => copyLogBtn.removeEventListener('click', handlers.onCopyMarkdownLog));

    const exportBtn = doc.createElement('button') as HTMLButtonElement;
    exportBtn.type = 'button';
    exportBtn.className = 'aw-ej-secondary';
    exportBtn.dataset.action = 'export-journal-fallback';
    exportBtn.textContent = 'Export Log';
    exportBtn.hidden = true;
    exportBtn.addEventListener('click', handlers.onExport);
    removers.push(() => exportBtn.removeEventListener('click', handlers.onExport));

    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'aw-ej-primary';
    copyBtn.dataset.action = 'copy-travelogue';
    copyBtn.textContent = 'Copy Travelogue';
    copyBtn.addEventListener('click', handlers.onCopy);
    removers.push(() => copyBtn.removeEventListener('click', handlers.onCopy));

    actions.appendChild(resetBtn);
    actions.appendChild(exportBtn);
    actions.appendChild(copyLogBtn);
    actions.appendChild(copyBtn);
    dialog.appendChild(actions);

    const statusEl = doc.createElement('p');
    statusEl.className = 'aw-ej-status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    statusEl.dataset.status = 'journal';
    dialog.appendChild(statusEl);

    const onCancel = (ev: Event) => {
      ev.preventDefault();
      handlers.onClose();
    };
    const onDialogClose = () => {
      // Ignore stale queued HTML <dialog> 'close' events when already synchronously reopened.
      if (dialog.open) return;
      handlers.onClose();
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('close', onDialogClose);
    removers.push(() => dialog.removeEventListener('cancel', onCancel));
    removers.push(() => dialog.removeEventListener('close', onDialogClose));

    const onDialogKeyDown = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      if (ke.code !== 'Escape') {
        ev.stopPropagation();
      }
    };
    dialog.addEventListener('keydown', onDialogKeyDown);
    removers.push(() => dialog.removeEventListener('keydown', onDialogKeyDown));

    if (handlers.mountTrigger !== false) {
      host.appendChild(trigger);
    }
    host.appendChild(dialog);
    doc.body.appendChild(host);

    return {
      host,
      trigger,
      dialog,
      stampGenEl,
      stampHabitatEl,
      stampStripEl,
      walkEl: walk.val,
      flightEl: flight.val,
      altEl: alt.val,
      speedEl: speed.val,
      timeEl: time.val,
      gravCard: grav.box,
      gravEl: grav.val,
      noteInput,
      searchInput,
      searchClearBtn,
      filterButtons,
      filterCountEl,
      entryListEl,
      entryEmptyEl,
      copyLogBtn,
      exportBtn,
      actionsEl: actions,
      milestoneBadges,
      statusEl,
      remove() {
        for (const fn of removers) safeCall(fn);
        filterButtons.clear();
        milestoneBadges.clear();
        safeCall(() => {
          if (dialog.open) {
            if (typeof dialog.close === 'function') dialog.close();
            else dialog.removeAttribute('open');
          }
        });
        safeCall(() => host.remove());
        safeCall(releaseStyle);
      },
    };
  } catch {
    return null;
  }
}

export function setJournalDialogOpen(
  dom: JournalDom,
  doc: Document | undefined,
  open: boolean,
): void {
  if (open) {
    if (typeof dom.dialog.showModal === 'function') {
      try {
        if (!dom.dialog.open) dom.dialog.showModal();
      } catch {
        dom.dialog.setAttribute('open', '');
      }
    } else {
      dom.dialog.setAttribute('open', '');
    }
  } else {
    if (dom.dialog.open) {
      if (typeof dom.dialog.close === 'function') dom.dialog.close();
      else dom.dialog.removeAttribute('open');
    }
    if (!isExpeditionJournalCleanViewActive(doc)) {
      safeCall(() => dom.trigger.focus?.());
    }
  }
  dom.trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
}

export function copyViaHiddenTextarea(doc: Document, text: string): void {
  const ta = doc.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  doc.body.appendChild(ta);
  try {
    ta.select();
    if (!doc.execCommand('copy')) throw new Error('execCommand copy failed');
  } finally {
    ta.remove();
  }
}
