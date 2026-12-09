// Safe-DOM Tour Selector Drawer & aria-live Chapter Narration Bar (createElement/textContent only, #5106 compliant).
import {
  CURATED_FLYTHROUGH_TOURS,
  FLYTHROUGH_SPEED_PRESETS,
  type FlythroughSample,
  type FlythroughTourSpec,
} from './tours.ts';

const STYLE_CSS = `
.aw-flythrough-root {
  position: fixed;
  left: 50%;
  bottom: 1rem;
  transform: translateX(-50%);
  width: min(30rem, calc(100vw - 2rem));
  z-index: 9;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
  pointer-events: none;
  display: grid;
  gap: 0.45rem;
}
.aw-clean .aw-flythrough-root,
body:has(.aw-ui.aw-clean) .aw-flythrough-root {
  display: none;
}
.aw-flythrough-caption {
  pointer-events: auto;
  padding: 0.45rem 0.75rem;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.86);
  text-align: center;
  font-size: 0.85rem;
}
.aw-flythrough-drawer {
  pointer-events: auto;
  padding: 0.75rem 0.9rem;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.92);
  display: grid;
  gap: 0.5rem;
}
.aw-flythrough-drawer[hidden],
.aw-flythrough-caption[hidden] {
  display: none;
}
.aw-flythrough-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.aw-flythrough-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
}
.aw-flythrough-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.aw-flythrough-slider {
  width: 100%;
  accent-color: #f2b33d;
}
.aw-flythrough-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 0.25rem 0.5rem;
  cursor: pointer;
}
.aw-flythrough-btn[aria-pressed='true'] {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-flythrough-btn:focus-visible,
.aw-flythrough-slider:focus-visible {
  outline: 2px solid #f2b33d;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-flythrough-root,
  .aw-flythrough-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-flythrough-caption,
  .aw-flythrough-drawer {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-flythrough-btn {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-flythrough-btn[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

export interface FlythroughUiViewModel {
  readonly open: boolean;
  readonly playing: boolean;
  readonly speed: number;
  readonly tour: FlythroughTourSpec;
  readonly sample: FlythroughSample;
}

export interface FlythroughUiCallbacks {
  onToggleOpen(): void;
  onSelectTour(id: string): void;
  onTogglePlay(): void;
  onScrub(progress: number): void;
  onSetSpeed(speed: number): void;
}

export interface FlythroughUi {
  sync(vm: FlythroughUiViewModel): void;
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

/** Mounts the safe-DOM Ringworld Sightseeing Flythrough drawer & caption bar (createElement/textContent only). */
export function createFlythroughUi(doc: Document, cb: FlythroughUiCallbacks): FlythroughUi {
  const styleEl = doc.createElement('style');
  styleEl.textContent = STYLE_CSS;
  doc.head?.appendChild(styleEl);

  const root = makeEl(doc, 'div', {
    class: 'aw-flythrough-root',
    'data-flythrough': 'root',
  });
  const onRootKeyDown = (ev: KeyboardEvent): void => {
    // Allow Shift+Z toggle to reach window handler; isolate Space/Enter/WASD on HUD controls.
    if (ev.shiftKey && !ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.code === 'KeyZ') {
      return;
    }
    ev.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const captionBar = makeEl(doc, 'p', {
    class: 'aw-flythrough-caption',
    role: 'status',
    'aria-live': 'polite',
  });
  captionBar.hidden = true;

  const drawer = makeEl(doc, 'section', {
    class: 'aw-flythrough-drawer',
    role: 'region',
    'aria-label': 'Ringworld Flythrough Tours',
  });
  drawer.hidden = true;

  const header = makeEl(doc, 'div', { class: 'aw-flythrough-header' });
  const titleEl = makeEl(doc, 'h2', { class: 'aw-flythrough-title' }, 'Flythrough Tours');
  const timeEl = makeEl(doc, 'span', {}, '0 / 48 s');
  const closeBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-flythrough-btn', 'aria-expanded': 'false' },
    'Hide (Shift+Z)',
  );
  closeBtn.addEventListener('click', () => cb.onToggleOpen());
  header.append(titleEl, timeEl, closeBtn);

  const slider = makeEl(doc, 'input', {
    type: 'range',
    min: '0',
    max: '1000',
    step: '1',
    class: 'aw-flythrough-slider',
    'aria-label': 'Tour progress scrub',
  }) as HTMLInputElement;
  slider.addEventListener('input', () => {
    const val = Number(slider.value);
    if (Number.isFinite(val)) cb.onScrub(val / 1000);
  });

  const controlsRow = makeEl(doc, 'div', { class: 'aw-flythrough-row' });
  const playBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-flythrough-btn', 'aria-pressed': 'false' },
    'Play',
  );
  playBtn.addEventListener('click', () => cb.onTogglePlay());
  controlsRow.append(playBtn);

  const speedButtons = new Map<number, HTMLButtonElement>();
  for (const sp of FLYTHROUGH_SPEED_PRESETS) {
    const btn = makeEl(
      doc,
      'button',
      { type: 'button', class: 'aw-flythrough-btn', 'aria-pressed': 'false' },
      `${sp}×`,
    );
    btn.addEventListener('click', () => cb.onSetSpeed(sp));
    speedButtons.set(sp, btn);
    controlsRow.append(btn);
  }

  const tourRow = makeEl(doc, 'div', { class: 'aw-flythrough-row' });
  const tourButtons = new Map<string, HTMLButtonElement>();
  for (const t of CURATED_FLYTHROUGH_TOURS) {
    const btn = makeEl(
      doc,
      'button',
      { type: 'button', class: 'aw-flythrough-btn', 'aria-pressed': 'false' },
      t.title,
    );
    btn.addEventListener('click', () => cb.onSelectTour(t.id));
    tourButtons.set(t.id, btn);
    tourRow.append(btn);
  }

  drawer.append(header, slider, controlsRow, tourRow);
  root.append(captionBar, drawer);
  doc.body?.appendChild(root);

  let disposed = false;

  return {
    sync(vm: FlythroughUiViewModel): void {
      if (disposed) return;
      drawer.hidden = !vm.open;
      captionBar.hidden = !(vm.open || vm.playing);
      closeBtn.setAttribute('aria-expanded', vm.open ? 'true' : 'false');
      captionBar.textContent = vm.sample.chapter;
      timeEl.textContent = `${Math.round(vm.sample.elapsedS)} / ${vm.tour.durationS} s`;
      slider.value = String(Math.round(vm.sample.progress * 1000));
      playBtn.textContent = vm.playing ? 'Pause' : 'Play';
      playBtn.setAttribute('aria-pressed', vm.playing ? 'true' : 'false');

      for (const [sp, btn] of speedButtons) {
        btn.setAttribute('aria-pressed', vm.speed === sp ? 'true' : 'false');
      }
      for (const [id, btn] of tourButtons) {
        btn.setAttribute('aria-pressed', vm.tour.id === id ? 'true' : 'false');
      }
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
        // Ignore removal errors.
      }
      try {
        styleEl.remove();
      } catch {
        // Ignore style removal errors.
      }
    },
  };
}
