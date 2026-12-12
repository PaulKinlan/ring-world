// Accessible, ordinary HTML cockpit panel element for Flycycle & Ship
// (`web-world-screen-cockpit`, #4901, design 44: Screens in the world).
// Zero `innerHTML`; ref-counted CSS with Clean View, forced-colors, and reduced-motion parity.
import type { CockpitViewModel } from './model.ts';

/** Style element id for the world-screen craft cockpit panel. */
export const COCKPIT_STYLE_ID = 'aw-ws-cockpit-styles';

/** Canonical texture dimensions (px) for the cockpit console quad (2:1 wide dash). */
export const COCKPIT_WIDTH_PX = 512;
export const COCKPIT_HEIGHT_PX = 256;

export const COCKPIT_CSS = `
.aw-ws-cockpit {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  padding: 12px 14px;
  gap: 10px;
  border: 2px solid #2b4c6f;
  border-radius: 10px;
  background: linear-gradient(180deg, #091321 0%, #0d1d33 100%);
  color: #edf4ff;
  font-family: ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  font-size: 13px;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
}
.aw-ws-cockpit[data-craft="flycycle"] {
  border-color: #d97706;
  background: linear-gradient(180deg, #12121a 0%, #191d2b 100%);
}
.aw-ws-cockpit[data-craft="ship"] {
  border-color: #38bdf8;
  background: linear-gradient(180deg, #07121f 0%, #0b2038 100%);
}
html.aw-clean .aw-ws-cockpit,
body.aw-clean .aw-ws-cockpit,
.aw-clean .aw-ws-cockpit,
.aw-ui.aw-clean .aw-ws-cockpit,
body:has(.aw-ui.aw-clean) .aw-ws-cockpit {
  display: none;
}
.aw-ws-cp-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid #253d5c;
}
.aw-ws-cp-craft {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: #7dd3fc;
}
.aw-ws-cockpit[data-craft="flycycle"] .aw-ws-cp-craft {
  color: #fbbf24;
}
.aw-ws-cp-badges {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aw-ws-cp-badge {
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid #355276;
  background: #13253e;
  color: #dbeafe;
  font-size: 11px;
  font-weight: 700;
  white-space: nowrap;
}
.aw-ws-cp-badge[data-boost="true"] {
  border-color: #f59e0b;
  background: #3a2308;
  color: #fde68a;
}
.aw-ws-cp-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  flex: 1 1 auto;
}
.aw-ws-cp-card {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid #233b59;
  border-radius: 7px;
  background: rgba(16, 30, 50, 0.85);
  min-width: 0;
}
.aw-ws-cp-label {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: #8fa8c8;
}
.aw-ws-cp-val {
  font-size: 20px;
  font-weight: 800;
  color: #f8fbff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-ws-cp-sub {
  font-size: 11px;
  color: #b7cae4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-ws-cp-wp-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.aw-ws-cp-wp-dist {
  font-size: 14px;
  font-weight: 700;
  color: #6ee7b7;
  flex-shrink: 0;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ws-cockpit,
  .aw-ws-cp-card {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-ws-cockpit,
  .aw-ws-cockpit[data-craft="flycycle"],
  .aw-ws-cockpit[data-craft="ship"],
  .aw-ws-cp-card,
  .aw-ws-cp-badge {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    forced-color-adjust: auto;
  }
  .aw-ws-cp-craft,
  .aw-ws-cp-label,
  .aw-ws-cp-val,
  .aw-ws-cp-sub,
  .aw-ws-cp-wp-dist {
    color: CanvasText;
  }
}
`;

const styleRefCounts = new WeakMap<Document, number>();

export function acquireCockpitStyles(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && typeof doc.createElement === 'function') {
    try {
      if (!doc.getElementById?.(COCKPIT_STYLE_ID)) {
        const style = doc.createElement('style');
        style.id = COCKPIT_STYLE_ID;
        style.textContent = COCKPIT_CSS;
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
        doc.getElementById?.(COCKPIT_STYLE_ID)?.remove?.();
      } catch {
        // Ignore teardown failures on stub documents.
      }
    } else {
      styleRefCounts.set(doc, cur - 1);
    }
  };
}

export interface CockpitView {
  readonly root: HTMLElement;
  update(vm: CockpitViewModel): void;
  dispose(): void;
}

function makeCard(
  doc: Document,
  label: string,
  field: string,
): { card: HTMLElement; val: HTMLElement; sub: HTMLElement } {
  const card = doc.createElement('div');
  card.className = 'aw-ws-cp-card';
  const lbl = doc.createElement('span');
  lbl.className = 'aw-ws-cp-label';
  lbl.textContent = label;
  const val = doc.createElement('span');
  val.className = 'aw-ws-cp-val';
  val.setAttribute('data-field', field);
  val.textContent = '—';
  const sub = doc.createElement('span');
  sub.className = 'aw-ws-cp-sub';
  sub.textContent = '';
  card.append(lbl, val, sub);
  return { card, val, sub };
}

/**
 * Mounts one ordinary HTML cockpit instrument panel `<section>` showing Speed, Height, Heading,
 * and Next Waypoint. Zero `innerHTML`.
 */
export function createCockpitView(doc: Document): CockpitView {
  const releaseStyles = acquireCockpitStyles(doc);

  const root = doc.createElement('section');
  root.className = 'aw-ws-cockpit';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Craft Cockpit Panel');
  root.setAttribute('data-craft', 'flycycle');

  const header = doc.createElement('header');
  header.className = 'aw-ws-cp-header';

  const craftTitle = doc.createElement('span');
  craftTitle.className = 'aw-ws-cp-craft';
  craftTitle.textContent = 'Flycycle Cockpit';

  const badges = doc.createElement('div');
  badges.className = 'aw-ws-cp-badges';

  const statusBadge = doc.createElement('span');
  statusBadge.className = 'aw-ws-cp-badge';
  statusBadge.setAttribute('data-field', 'status');

  const boostBadge = doc.createElement('span');
  boostBadge.className = 'aw-ws-cp-badge';
  boostBadge.setAttribute('data-field', 'boost');

  badges.append(statusBadge, boostBadge);
  header.append(craftTitle, badges);

  const grid = doc.createElement('div');
  grid.className = 'aw-ws-cp-grid';

  const speed = makeCard(doc, 'Speed', 'speed');
  const height = makeCard(doc, 'Height', 'height');
  const heading = makeCard(doc, 'Heading', 'heading');

  const wpCard = doc.createElement('div');
  wpCard.className = 'aw-ws-cp-card';
  const wpLbl = doc.createElement('span');
  wpLbl.className = 'aw-ws-cp-label';
  wpLbl.textContent = 'Next Waypoint';
  const wpRow = doc.createElement('div');
  wpRow.className = 'aw-ws-cp-wp-row';
  const wpVal = doc.createElement('span');
  wpVal.className = 'aw-ws-cp-val';
  wpVal.setAttribute('data-field', 'waypoint');
  wpVal.textContent = 'No waypoint';
  const wpDist = doc.createElement('span');
  wpDist.className = 'aw-ws-cp-wp-dist';
  wpDist.setAttribute('data-field', 'waypoint-distance');
  wpDist.textContent = '—';
  wpRow.append(wpVal, wpDist);
  const wpSub = doc.createElement('span');
  wpSub.className = 'aw-ws-cp-sub';
  wpSub.textContent = 'Set one in Atlas';
  wpCard.append(wpLbl, wpRow, wpSub);

  grid.append(speed.card, height.card, heading.card, wpCard);
  root.append(header, grid);

  return {
    root,
    update(vm) {
      root.setAttribute('data-craft', vm.tier);
      root.setAttribute('aria-label', `${vm.craftLabel} Cockpit Panel`);
      craftTitle.textContent = `${vm.craftLabel} Cockpit`;
      statusBadge.textContent = vm.statusLabel;
      boostBadge.textContent = `Boost ${vm.boostText}`;
      boostBadge.setAttribute('data-boost', vm.boostActive ? 'true' : 'false');
      speed.val.textContent = vm.speedValue;
      speed.sub.textContent = vm.speedSub;
      height.val.textContent = vm.heightValue;
      height.sub.textContent = vm.heightSub;
      heading.val.textContent = vm.headingValue;
      heading.sub.textContent = vm.headingSub;
      wpVal.textContent = vm.waypointLabel;
      wpDist.textContent = vm.waypointDistance;
      wpSub.textContent = vm.waypointSub;
    },
    dispose() {
      root.remove();
      releaseStyles();
    },
  };
}
