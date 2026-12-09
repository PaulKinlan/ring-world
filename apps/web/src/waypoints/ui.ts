// Safe-DOM top-edge azimuth compass strip, bearing pill & accessible waypoint drawer (createElement/textContent only, #5106 compliant).
import {
  formatDistanceM,
  formatEta,
  type RingWaypoint,
  type TravelSpeedProfile,
  type WaypointBearing,
} from './state.ts';

const STYLE_CSS = `
.aw-waypoints-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 9;
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
}
.aw-clean .aw-waypoints-root,
body:has(.aw-ui.aw-clean) .aw-waypoints-root {
  display: none;
}
.aw-wp-compass {
  position: absolute;
  top: 0.75rem;
  left: 50%;
  transform: translateX(-50%);
  width: min(22rem, calc(100vw - 2rem));
  padding: 0.4rem 0.75rem;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.84);
  pointer-events: auto;
  display: grid;
  gap: 0.2rem;
}
.aw-wp-compass-track {
  position: relative;
  height: 1.1rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 0.78rem;
  font-variant-numeric: tabular-nums;
}
.aw-wp-marker {
  position: absolute;
  top: 50%;
  transform: translate(-50%, -50%);
  color: #f2b33d;
  font-weight: 700;
}
.aw-wp-pill {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: 0.8rem;
}
.aw-wp-pill-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-wp-pill-meta {
  font-variant-numeric: tabular-nums;
  color: #c9d4e0;
  white-space: nowrap;
}
.aw-wp-drawer {
  position: absolute;
  top: 4.5rem;
  left: 50%;
  transform: translateX(-50%);
  width: min(24rem, calc(100vw - 2rem));
  max-height: min(65vh, 28rem);
  overflow: auto;
  padding: 0.8rem 0.95rem;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.92);
  pointer-events: auto;
  display: grid;
  gap: 0.6rem;
}
.aw-wp-drawer[hidden] {
  display: none;
}
.aw-wp-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.35rem;
}
.aw-wp-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.35rem;
}
.aw-wp-item {
  display: grid;
  grid-template-columns: 1fr auto auto;
  align-items: center;
  gap: 0.35rem;
  padding: 0.3rem 0.45rem;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.05);
}
.aw-wp-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 0.25rem 0.5rem;
  cursor: pointer;
}
.aw-wp-btn[aria-pressed='true'] {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-wp-btn:focus-visible {
  outline: 2px solid #f2b33d;
  outline-offset: 2px;
}
.aw-wp-status {
  margin: 0;
  min-height: 1.1em;
  font-size: 0.78rem;
  color: #c9d4e0;
}
@media (prefers-reduced-motion: reduce) {
  .aw-waypoints-root,
  .aw-wp-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-wp-compass,
  .aw-wp-drawer {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-wp-btn {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-wp-btn[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
}
`;

export interface WaypointsUiViewModel {
  readonly open: boolean;
  readonly headingDeg: number;
  readonly cardinal: string;
  readonly activeBearing: WaypointBearing | null;
  readonly waypoints: readonly RingWaypoint[];
  readonly activeId: string;
  readonly profile: TravelSpeedProfile;
}

export interface WaypointsUiCallbacks {
  onToggleOpen(): void;
  onSelect(id: string): void;
  onDropPin(): void;
  onCycleNext(): void;
  onCopyLink(id: string): void;
  onDeletePin(id: string): void;
  onSetProfile(profile: TravelSpeedProfile): void;
}

export interface WaypointsUi {
  sync(vm: WaypointsUiViewModel): void;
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

/** Mounts the safe-DOM azimuth compass strip, bearing pill, and waypoint drawer (createElement/textContent only). */
export function createWaypointsUi(doc: Document, cb: WaypointsUiCallbacks): WaypointsUi {
  const styleEl = doc.createElement('style');
  styleEl.textContent = STYLE_CSS;
  doc.head?.appendChild(styleEl);

  const root = makeEl(doc, 'div', {
    class: 'aw-waypoints-root',
    'data-waypoints': 'root',
  });
  const onRootKeyDown = (ev: KeyboardEvent): void => {
    // Allow Escape and Shift+M/Shift+N hotkeys through; block Space/Enter/WASD bubbling into game input.
    if (ev.code === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) return;
    if (
      ev.shiftKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      (ev.code === 'KeyM' || ev.code === 'KeyN')
    ) {
      return;
    }
    ev.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const compass = makeEl(doc, 'div', {
    class: 'aw-wp-compass',
    role: 'region',
    'aria-label': 'Ring azimuth compass',
  });
  const track = makeEl(doc, 'div', { class: 'aw-wp-compass-track' });
  const headingEl = makeEl(doc, 'span', {}, '000° +S Spin');
  const markerEl = makeEl(doc, 'span', { class: 'aw-wp-marker', 'aria-hidden': 'true' }, '◆');
  const toggleBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-wp-btn', 'aria-expanded': 'false' },
    'Pins',
  );
  toggleBtn.addEventListener('click', () => cb.onToggleOpen());
  track.append(headingEl, markerEl, toggleBtn);

  const pill = makeEl(doc, 'div', { class: 'aw-wp-pill', 'data-waypoints': 'pill' });
  const pillName = makeEl(doc, 'span', { class: 'aw-wp-pill-name' }, 'No waypoint');
  const pillMeta = makeEl(doc, 'span', { class: 'aw-wp-pill-meta' }, '--');
  pill.append(pillName, pillMeta);
  compass.append(track, pill);

  const drawer = makeEl(doc, 'section', {
    class: 'aw-wp-drawer',
    role: 'region',
    'aria-label': 'Ring Waypoints and Landmarks',
  });
  drawer.hidden = true;

  const actionRow = makeEl(doc, 'div', { class: 'aw-wp-row' });
  const dropBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-wp-btn' },
    'Drop Pin (Shift+M)',
  );
  dropBtn.addEventListener('click', () => cb.onDropPin());
  const nextBtn = makeEl(doc, 'button', { type: 'button', class: 'aw-wp-btn' }, 'Next (Shift+N)');
  nextBtn.addEventListener('click', () => cb.onCycleNext());
  actionRow.append(dropBtn, nextBtn);

  const profileRow = makeEl(doc, 'div', { class: 'aw-wp-row' });
  const profileButtons = new Map<TravelSpeedProfile, HTMLButtonElement>();
  const profiles: readonly { id: TravelSpeedProfile; label: string }[] = [
    { id: 'walk', label: 'Walk' },
    { id: 'flycycle', label: 'Flycycle' },
    { id: 'ship', label: 'Ship' },
  ];
  for (const p of profiles) {
    const btn = makeEl(
      doc,
      'button',
      { type: 'button', class: 'aw-wp-btn', 'aria-pressed': 'false' },
      p.label,
    );
    btn.addEventListener('click', () => cb.onSetProfile(p.id));
    profileButtons.set(p.id, btn);
    profileRow.append(btn);
  }

  const listEl = makeEl(doc, 'ul', { class: 'aw-wp-list' });
  const statusEl = makeEl(doc, 'p', {
    class: 'aw-wp-status',
    role: 'status',
    'aria-live': 'polite',
  });

  drawer.append(actionRow, profileRow, listEl, statusEl);
  root.append(compass, drawer);
  doc.body?.appendChild(root);

  let disposed = false;

  return {
    sync(vm: WaypointsUiViewModel): void {
      if (disposed) return;
      const degInt = Math.round(((vm.headingDeg % 360) + 360) % 360) % 360;
      headingEl.textContent = `${String(degInt).padStart(3, '0')}° ${vm.cardinal}`;

      if (vm.activeBearing) {
        const b = vm.activeBearing;
        const pct = Math.min(92, Math.max(8, 50 + (b.relativeDeg / 180) * 42));
        markerEl.style.left = `${pct.toFixed(1)}%`;
        markerEl.hidden = false;
        pillName.textContent = b.waypoint.label;
        pillMeta.textContent = `${formatDistanceM(b.distanceM)} · ${Math.round(b.azimuthDeg)}° · ${formatEta(b.etaS)}`;
      } else {
        markerEl.hidden = true;
        pillName.textContent = 'No waypoint';
        pillMeta.textContent = '--';
      }

      drawer.hidden = !vm.open;
      toggleBtn.setAttribute('aria-expanded', vm.open ? 'true' : 'false');
      for (const [id, btn] of profileButtons) {
        btn.setAttribute('aria-pressed', vm.profile === id ? 'true' : 'false');
      }

      if (vm.open) {
        const rows: HTMLLIElement[] = [];
        for (const wp of vm.waypoints) {
          const li = makeEl(doc, 'li', { class: 'aw-wp-item' });
          const selectBtn = makeEl(
            doc,
            'button',
            {
              type: 'button',
              class: 'aw-wp-btn',
              'aria-pressed': wp.id === vm.activeId ? 'true' : 'false',
            },
            wp.kind === 'landmark' ? `★ ${wp.label}` : wp.label,
          );
          selectBtn.addEventListener('click', () => cb.onSelect(wp.id));

          const copyBtn = makeEl(doc, 'button', { type: 'button', class: 'aw-wp-btn' }, 'Link');
          copyBtn.addEventListener('click', () => cb.onCopyLink(wp.id));

          li.append(selectBtn, copyBtn);
          if (wp.kind === 'user') {
            const delBtn = makeEl(doc, 'button', { type: 'button', class: 'aw-wp-btn' }, 'Del');
            delBtn.addEventListener('click', () => cb.onDeletePin(wp.id));
            li.append(delBtn);
          }
          rows.push(li);
        }
        listEl.replaceChildren(...rows);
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
