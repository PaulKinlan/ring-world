// Accessible, ordinary HTML departures board element for transit stations
// (`web-world-screen-transit-board`, #4900, design 44: Screens in the world).
// Zero `innerHTML`; ref-counted CSS with Clean View, forced-colors, and reduced-motion parity.
import type { TransitBoardViewModel, TransitDepartureRow } from './model.ts';

/** Style element id for the world-screen transit departures board. */
export const TRANSIT_BOARD_STYLE_ID = 'aw-ws-transit-board-styles';

/** Canonical texture dimensions (px) for a 2.4 m × 1.5 m station departures board (16:10). */
export const TRANSIT_BOARD_WIDTH_PX = 640;
export const TRANSIT_BOARD_HEIGHT_PX = 400;

export const TRANSIT_BOARD_CSS = `
.aw-ws-transit-board {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 320px;
  padding: 14px 16px;
  border: 2px solid #2b4263;
  border-radius: 10px;
  background: linear-gradient(180deg, #0b1322 0%, #0f1b30 100%);
  color: #edf3fc;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 14px;
  line-height: 1.35;
  gap: 10px;
  overflow: hidden;
}
html.aw-clean .aw-ws-transit-board,
body.aw-clean .aw-ws-transit-board,
.aw-clean .aw-ws-transit-board,
.aw-ui.aw-clean .aw-ws-transit-board,
body:has(.aw-ui.aw-clean) .aw-ws-transit-board {
  display: none;
}
.aw-ws-tb-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid #284060;
}
.aw-ws-tb-title-group {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.aw-ws-tb-kicker {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
  color: #f6c453;
}
.aw-ws-tb-station {
  margin: 0;
  font-size: 18px;
  font-weight: 700;
  color: #f8fbff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-ws-tb-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.aw-ws-tb-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 8px;
  border-radius: 999px;
  border: 1px solid #3c587f;
  background: #14233b;
  color: #9ed8ff;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.aw-ws-tb-badge[data-boarding="true"] {
  border-color: #34d399;
  background: #0c2e24;
  color: #a7f3d0;
}
.aw-ws-tb-cols {
  display: grid;
  grid-template-columns: minmax(0, 1.9fr) 86px 98px 56px 92px;
  gap: 8px;
  padding: 0 10px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #91a8c7;
}
.aw-ws-tb-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;
}
.aw-ws-tb-row {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1.9fr) 86px 98px 56px 92px;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 7px 10px;
  border: 1px solid #243855;
  border-radius: 6px;
  background: #122038;
  color: #eef4fc;
  font: inherit;
  text-align: left;
  cursor: pointer;
  font-variant-numeric: tabular-nums;
}
.aw-ws-tb-row:hover:not(:disabled),
.aw-ws-tb-row:focus-visible {
  border-color: #7dd3fc;
  background: #1a3052;
  outline: 2px solid #7dd3fc;
  outline-offset: 1px;
}
.aw-ws-tb-row:disabled {
  opacity: 0.62;
  cursor: default;
}
.aw-ws-tb-dest {
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-ws-tb-dir {
  font-size: 12px;
  color: #b7cae4;
}
.aw-ws-tb-departs {
  font-weight: 700;
  color: #fcd34d;
  white-space: nowrap;
}
.aw-ws-tb-row[data-status="broken"] .aw-ws-tb-departs {
  color: #fda4af;
}
.aw-ws-tb-row[data-status="undiscovered"] .aw-ws-tb-departs {
  color: #94a3b8;
}
.aw-ws-tb-ride {
  font-size: 12px;
  color: #cbd5e1;
  text-align: right;
}
.aw-ws-tb-status {
  font-size: 11px;
  font-weight: 700;
  text-align: right;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #6ee7b7;
}
.aw-ws-tb-row[data-status="degraded"] .aw-ws-tb-status {
  color: #fcd34d;
}
.aw-ws-tb-row[data-status="broken"] .aw-ws-tb-status {
  color: #fda4af;
}
.aw-ws-tb-row[data-status="undiscovered"] .aw-ws-tb-status {
  color: #94a3b8;
}
.aw-ws-tb-empty {
  padding: 18px 12px;
  border: 1px dashed #2e4566;
  border-radius: 6px;
  color: #b5c7e0;
  text-align: center;
}
.aw-ws-tb-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 6px;
  border-top: 1px solid #243855;
  font-size: 12px;
  color: #a9bedb;
}
.aw-ws-tb-status-msg {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ws-transit-board,
  .aw-ws-tb-row {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-ws-transit-board,
  .aw-ws-tb-badge,
  .aw-ws-tb-badge[data-boarding="true"] {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    forced-color-adjust: auto;
  }
  .aw-ws-tb-row,
  .aw-ws-tb-row:hover:not(:disabled),
  .aw-ws-tb-row:focus-visible {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    forced-color-adjust: auto;
  }
  .aw-ws-tb-row:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    forced-color-adjust: auto;
  }
  .aw-ws-tb-kicker,
  .aw-ws-tb-station,
  .aw-ws-tb-departs,
  .aw-ws-tb-status,
  .aw-ws-tb-dir,
  .aw-ws-tb-ride,
  .aw-ws-tb-footer {
    color: CanvasText;
  }
  .aw-ws-tb-row .aw-ws-tb-departs,
  .aw-ws-tb-row .aw-ws-tb-status,
  .aw-ws-tb-row .aw-ws-tb-dir,
  .aw-ws-tb-row .aw-ws-tb-ride,
  .aw-ws-tb-row[data-status="degraded"] .aw-ws-tb-status,
  .aw-ws-tb-row[data-status="broken"] .aw-ws-tb-status,
  .aw-ws-tb-row[data-status="broken"] .aw-ws-tb-departs {
    color: ButtonText;
  }
  .aw-ws-tb-row[data-status="undiscovered"] .aw-ws-tb-status,
  .aw-ws-tb-row[data-status="undiscovered"] .aw-ws-tb-departs {
    color: GrayText;
  }
  .aw-ws-tb-row:focus-visible {
    outline: 2px solid Highlight;
    border-color: Highlight;
  }
}
`;

const styleRefCounts = new WeakMap<Document, number>();

export function acquireTransitBoardStyles(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById?.(TRANSIT_BOARD_STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = TRANSIT_BOARD_STYLE_ID;
        style.textContent = TRANSIT_BOARD_CSS;
        (doc.head ?? doc.documentElement)?.appendChild?.(style);
      }
    } catch {
      // Ignore synthetic document style failures.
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
        doc.getElementById?.(TRANSIT_BOARD_STYLE_ID)?.remove?.();
      } catch {
        // Ignore teardown failures on stub documents.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

export interface TransitBoardView {
  readonly root: HTMLElement;
  update(vm: TransitBoardViewModel): void;
  setStatus(message: string): void;
  dispose(): void;
}

export interface CreateTransitBoardViewOptions {
  readonly onPickRow: (row: TransitDepartureRow) => void;
}

/**
 * Mounts one ordinary HTML departures board `<section>` with clickable destination rows.
 * Zero `innerHTML`; every node is constructed via `createElement` and `textContent`.
 */
export function createTransitBoardView(
  doc: Document,
  options: CreateTransitBoardViewOptions,
): TransitBoardView {
  const releaseStyles = acquireTransitBoardStyles(doc);
  let currentRows: readonly TransitDepartureRow[] = [];

  const root = doc.createElement('section');
  root.className = 'aw-ws-transit-board';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Transit Departures');

  const header = doc.createElement('header');
  header.className = 'aw-ws-tb-header';

  const titleGroup = doc.createElement('div');
  titleGroup.className = 'aw-ws-tb-title-group';

  const kicker = doc.createElement('span');
  kicker.className = 'aw-ws-tb-kicker';
  kicker.textContent = 'Departures';

  const title = doc.createElement('h2');
  title.className = 'aw-ws-tb-station';
  title.textContent = 'Transit Station';

  titleGroup.append(kicker, title);

  const meta = doc.createElement('div');
  meta.className = 'aw-ws-tb-meta';

  const linePill = doc.createElement('span');
  linePill.className = 'aw-ws-tb-badge';
  linePill.setAttribute('data-role', 'line');

  const nextPill = doc.createElement('span');
  nextPill.className = 'aw-ws-tb-badge';
  nextPill.setAttribute('data-role', 'next');

  meta.append(linePill, nextPill);
  header.append(titleGroup, meta);

  const cols = doc.createElement('div');
  cols.className = 'aw-ws-tb-cols';
  cols.setAttribute('aria-hidden', 'true');
  for (const label of ['Destination', 'Bound', 'Departs', 'Ride', 'Status']) {
    const col = doc.createElement('span');
    col.textContent = label;
    cols.appendChild(col);
  }

  const list = doc.createElement('ul');
  list.className = 'aw-ws-tb-list';

  const footer = doc.createElement('footer');
  footer.className = 'aw-ws-tb-footer';

  const statusMsg = doc.createElement('span');
  statusMsg.className = 'aw-ws-tb-status-msg';
  statusMsg.setAttribute('role', 'status');
  statusMsg.setAttribute('aria-live', 'polite');
  statusMsg.textContent = 'Select a destination to board.';

  const hint = doc.createElement('span');
  hint.textContent = 'Z · Transit Network';

  footer.append(statusMsg, hint);
  root.append(header, cols, list, footer);

  const onListClick = (ev: Event): void => {
    const target = ev.target as HTMLElement | null;
    const btn = target?.closest?.('button.aw-ws-tb-row') as HTMLButtonElement | null;
    if (!btn || btn.disabled) return;
    const toId = btn.dataset.toId;
    if (!toId) return;
    const picked = currentRows.find((r) => r.toId === toId);
    if (picked) options.onPickRow(picked);
  };
  list.addEventListener('click', onListClick);

  const renderRows = (rows: readonly TransitDepartureRow[]): void => {
    currentRows = rows;
    list.replaceChildren();
    if (rows.length === 0) {
      const li = doc.createElement('li');
      li.className = 'aw-ws-tb-empty';
      li.textContent = 'No connected destinations discovered yet.';
      list.appendChild(li);
      return;
    }
    for (const row of rows) {
      const li = doc.createElement('li');
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-ws-tb-row';
      btn.dataset.fromId = row.fromId;
      btn.dataset.toId = row.toId;
      btn.dataset.direction = row.direction;
      btn.dataset.status = row.status;
      if (row.status === 'undiscovered') {
        btn.disabled = true;
      }
      btn.setAttribute(
        'aria-label',
        row.boardable
          ? `Board ${row.directionLabel} ride to ${row.destinationName}, ${row.departsText}, ${row.rideText}`
          : `${row.destinationName}, ${row.statusLabel}`,
      );

      const destEl = doc.createElement('span');
      destEl.className = 'aw-ws-tb-dest';
      destEl.textContent = row.destinationName;

      const dirEl = doc.createElement('span');
      dirEl.className = 'aw-ws-tb-dir';
      dirEl.textContent = `${row.directionLabel}`;

      const depEl = doc.createElement('span');
      depEl.className = 'aw-ws-tb-departs';
      depEl.textContent = row.departsText;

      const rideEl = doc.createElement('span');
      rideEl.className = 'aw-ws-tb-ride';
      rideEl.textContent = row.rideText;

      const statEl = doc.createElement('span');
      statEl.className = 'aw-ws-tb-status';
      statEl.textContent = row.statusLabel;

      btn.append(destEl, dirEl, depEl, rideEl, statEl);
      li.appendChild(btn);
      list.appendChild(li);
    }
  };

  return {
    root,
    update(vm) {
      root.setAttribute('data-station-id', vm.stationId);
      root.setAttribute('aria-label', `Departures — ${vm.stationName}`);
      kicker.textContent = `${vm.stationKindLabel} · Departures`;
      title.textContent = vm.stationName;
      linePill.textContent = vm.lineClassLabel;
      nextPill.textContent = vm.nextDepartureText;
      nextPill.setAttribute('data-boarding', vm.doorsOpen ? 'true' : 'false');
      renderRows(vm.rows);
      if (vm.activeRideNotice) {
        statusMsg.textContent = vm.activeRideNotice;
      }
    },
    setStatus(message) {
      statusMsg.textContent = message;
    },
    dispose() {
      list.removeEventListener('click', onListClick);
      root.remove();
      releaseStyles();
    },
  };
}
