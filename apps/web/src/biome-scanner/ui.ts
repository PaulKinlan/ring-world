// Safe-DOM Field Analysis Visor UI (createElement/textContent only, #5106 compliant).
import { type BiomeFieldScan, MAX_SCANNED_SECTORS, type ScannedSectorEntry } from './scanner.ts';

const STYLE_CSS = `
.aw-scanner-root {
  position: fixed;
  left: 1rem;
  bottom: 1rem;
  z-index: 9;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
  pointer-events: none;
}
.aw-clean .aw-scanner-root,
body:has(.aw-ui.aw-clean) .aw-scanner-root {
  display: none;
}
.aw-scanner-chip,
.aw-scanner-panel {
  pointer-events: auto;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.9);
  border-radius: 10px;
}
.aw-scanner-chip {
  padding: 0.45rem 0.7rem;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
}
.aw-scanner-chip[hidden],
.aw-scanner-panel[hidden] {
  display: none;
}
.aw-scanner-panel {
  width: min(24rem, calc(100vw - 2rem));
  max-height: min(65vh, 29rem);
  overflow: auto;
  padding: 0.8rem 0.95rem;
  display: grid;
  gap: 0.55rem;
}
.aw-scanner-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.aw-scanner-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
}
.aw-scanner-grid {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 0.2rem 0.65rem;
  font-size: 0.82rem;
  font-variant-numeric: tabular-nums;
}
.aw-scanner-key {
  color: #a6b4c4;
}
.aw-scanner-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.aw-scanner-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 0.28rem 0.55rem;
  cursor: pointer;
}
.aw-scanner-btn-primary {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-scanner-btn:focus-visible {
  outline: 2px solid #f2b33d;
  outline-offset: 2px;
}
.aw-scanner-log {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.25rem;
  font-size: 0.78rem;
}
.aw-scanner-log-item {
  padding: 0.25rem 0.45rem;
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.05);
}
.aw-scanner-status {
  margin: 0;
  min-height: 1.1em;
  font-size: 0.78rem;
  color: #c9d4e0;
}
@media (prefers-reduced-motion: reduce) {
  .aw-scanner-root,
  .aw-scanner-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-scanner-chip,
  .aw-scanner-panel {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-scanner-btn {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-scanner-btn-primary {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

export interface BiomeScannerViewModel {
  readonly open: boolean;
  readonly scan: BiomeFieldScan | null;
  readonly log: readonly ScannedSectorEntry[];
}

export interface BiomeScannerUiCallbacks {
  onToggleOpen(): void;
  onScanHere(): void;
  onCopyNote(): void;
}

export interface BiomeScannerUi {
  sync(vm: BiomeScannerViewModel): void;
  setStatus(message: string): void;
  dispose(): void;
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Mounts the safe-DOM Field Analysis Visor (createElement/textContent only). */
export function createBiomeScannerUi(doc: Document, cb: BiomeScannerUiCallbacks): BiomeScannerUi {
  const styleEl = doc.createElement('style');
  styleEl.textContent = STYLE_CSS;
  doc.head?.appendChild(styleEl);

  const root = makeEl(doc, 'div', {
    class: 'aw-scanner-root',
    'data-biome-scanner': 'root',
  });
  const onRootKeyDown = (ev: KeyboardEvent): void => {
    // Allow Escape and Shift+J toggle through; block Space/Enter/WASD bubbling into game input.
    if (ev.code === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) return;
    if (ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.code === 'KeyJ') return;
    ev.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const chip = makeEl(doc, 'div', { class: 'aw-scanner-chip' });
  const chipBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-scanner-btn', 'aria-expanded': 'false' },
    'Field Visor (Shift+J)',
  );
  chipBtn.addEventListener('click', () => cb.onToggleOpen());
  chip.append(chipBtn);

  const panel = makeEl(doc, 'section', {
    class: 'aw-scanner-panel',
    role: 'region',
    'aria-label': 'Biome and Geological Field Scanner',
  });
  panel.hidden = true;

  const header = makeEl(doc, 'div', { class: 'aw-scanner-header' });
  const title = makeEl(doc, 'h2', { class: 'aw-scanner-title' }, 'Field Visor');
  const closeBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-scanner-btn', 'aria-expanded': 'true' },
    'Hide',
  );
  closeBtn.addEventListener('click', () => cb.onToggleOpen());
  header.append(title, closeBtn);

  const sectorEl = makeEl(doc, 'span', {}, '--');
  const zoneEl = makeEl(doc, 'span', {}, '--');
  const surfaceEl = makeEl(doc, 'span', {}, '--');
  const elevEl = makeEl(doc, 'span', {}, '--');
  const slopeEl = makeEl(doc, 'span', {}, '--');
  const climateEl = makeEl(doc, 'span', {}, '--');
  const solarEl = makeEl(doc, 'span', {}, '--');
  const surveyedEl = makeEl(doc, 'span', {}, `0 / ${MAX_SCANNED_SECTORS}`);

  const grid = makeEl(doc, 'div', { class: 'aw-scanner-grid' });
  const rows: Array<[string, HTMLElement]> = [
    ['Sector', sectorEl],
    ['Zone', zoneEl],
    ['Surface', surfaceEl],
    ['Elevation', elevEl],
    ['Slope', slopeEl],
    ['Climate', climateEl],
    ['Solar', solarEl],
    ['Surveyed', surveyedEl],
  ];
  for (const [k, valEl] of rows) {
    grid.append(makeEl(doc, 'span', { class: 'aw-scanner-key' }, k), valEl);
  }

  const row = makeEl(doc, 'div', { class: 'aw-scanner-row' });
  const scanBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-scanner-btn aw-scanner-btn-primary' },
    'Scan Here',
  );
  scanBtn.addEventListener('click', () => cb.onScanHere());
  const copyBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-scanner-btn' },
    'Copy Field Note',
  );
  copyBtn.addEventListener('click', () => cb.onCopyNote());
  row.append(scanBtn, copyBtn);

  const logList = makeEl(doc, 'ul', { class: 'aw-scanner-log' });
  const statusEl = makeEl(doc, 'p', {
    class: 'aw-scanner-status',
    role: 'status',
    'aria-live': 'polite',
  });

  panel.append(header, grid, row, logList, statusEl);
  root.append(chip, panel);
  doc.body?.appendChild(root);

  let disposed = false;

  return {
    sync(vm: BiomeScannerViewModel): void {
      if (disposed) return;
      chip.hidden = vm.open;
      panel.hidden = !vm.open;
      chipBtn.setAttribute('aria-expanded', vm.open ? 'true' : 'false');

      const s = vm.scan;
      if (s) {
        sectorEl.textContent = s.sector;
        zoneEl.textContent = s.zone;
        surfaceEl.textContent = s.material;
        elevEl.textContent = `${Math.round(s.groundM)} m (${Math.round(s.altitudeAglM)} m AGL)`;
        slopeEl.textContent = `${s.slopeClass} (${s.slope.toFixed(2)})`;
        climateEl.textContent = `${s.moistureZone} · ${Math.round(s.rainMm)} mm · ${s.tempC.toFixed(1)} °C`;
        solarEl.textContent = `${s.solarExposure} (${Math.round(s.sunVisible * 100)}%)`;
      }
      surveyedEl.textContent = `${vm.log.length} / ${MAX_SCANNED_SECTORS}`;

      if (vm.open) {
        const items: HTMLLIElement[] = [];
        for (const item of vm.log.slice(0, 12)) {
          items.push(
            makeEl(
              doc,
              'li',
              { class: 'aw-scanner-log-item' },
              `${item.sector} · ${item.zone} (${item.moistureZone}, ${item.groundM} m)`,
            ),
          );
        }
        logList.replaceChildren(...items);
      }
    },
    setStatus(message: string): void {
      if (disposed) return;
      statusEl.textContent = message;
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        root.removeEventListener('keydown', onRootKeyDown);
      } catch {
        // Ignore listener removal errors.
      }
      try {
        root.remove();
      } catch {
        // Ignore DOM removal errors.
      }
      try {
        styleEl.remove();
      } catch {
        // Ignore style removal errors.
      }
    },
  };
}
