// The first-lap HUD (#4929, design 53): a small card that offers a lap, then a thin ring with
// a dot for the lap cairn and a dot for you, then the completion card. Draws `FirstLapState`
// and nothing else; every colour is its own because this is HUD chrome, not the world.
import {
  formatLapDistance,
  formatLapDuration,
  formatLapPercent,
  lapModeLabel,
  lapOfferLine,
} from './format.ts';
import type { FirstLapState } from './model.ts';

export const FIRST_LAP_HOST_CLASS = 'aw-fl-host';
export const FIRST_LAP_STYLE_ID = 'aw-fl-style';

const SVG_NS = 'http://www.w3.org/2000/svg';
const RING_R = 26;
const RING_C = 2 * Math.PI * RING_R;

export const FIRST_LAP_CSS = `
.${FIRST_LAP_HOST_CLASS} {
  position: fixed;
  /* Top centre, under the compass: the one place no other panel opens over. */
  left: 50%;
  top: max(96px, calc(env(safe-area-inset-top, 0px) + 96px));
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  width: 248px;
  box-sizing: border-box;
  padding: 12px 14px;
  border-radius: 16px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(10, 13, 20, 0.72);
  backdrop-filter: blur(10px);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
  color: #eef1f6;
  font: 13px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif;
  pointer-events: auto;
}
.${FIRST_LAP_HOST_CLASS}[hidden],
html.aw-clean .${FIRST_LAP_HOST_CLASS},
body.aw-clean .${FIRST_LAP_HOST_CLASS},
.aw-clean .${FIRST_LAP_HOST_CLASS},
body:has(.aw-ui.aw-clean) .${FIRST_LAP_HOST_CLASS} { display: none; }
.aw-fl-title {
  margin: 0 0 2px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #ffc66b;
}
.aw-fl-line { margin: 0; color: #c9d0dc; text-wrap: pretty; }
.aw-fl-line + .aw-fl-line { margin-top: 2px; }
.aw-fl-strong { color: #fff; font-size: 15px; font-weight: 600; }
.aw-fl-row { display: flex; align-items: center; gap: 12px; margin: 6px 0 8px; }
.aw-fl-ring { flex: none; width: 64px; height: 64px; }
.aw-fl-ring-track { fill: none; stroke: rgba(255, 255, 255, 0.18); stroke-width: 2; }
.aw-fl-ring-done { fill: none; stroke: #ffc66b; stroke-width: 2.5; stroke-linecap: round; }
/* Matches the rose-violet lap cairn light on the arch (#4981). */
.aw-fl-ring-cairn { fill: #f56cd0; }
.aw-fl-ring-you { fill: #fff; stroke: rgba(10, 13, 20, 0.9); stroke-width: 1.5; }
.aw-fl-pct { font-size: 20px; font-weight: 600; color: #fff; font-variant-numeric: tabular-nums; }
.aw-fl-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.aw-fl-btn {
  flex: 1 1 auto;
  min-height: 32px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.aw-fl-btn:hover { background: rgba(255, 255, 255, 0.16); }
.aw-fl-btn:focus-visible { outline: 2px solid #ffc66b; outline-offset: 2px; }
.aw-fl-btn--primary { background: #ffc66b; border-color: #ffc66b; color: #1a1408; }
.aw-fl-btn--primary:hover { background: #ffd58f; }
.aw-fl-btn--quiet { font-weight: 500; color: #c9d0dc; }
@media (max-width: 760px), (max-height: 560px) {
  .${FIRST_LAP_HOST_CLASS} {
    top: max(72px, calc(env(safe-area-inset-top, 0px) + 72px));
    width: 200px;
    padding: 10px 12px;
  }
}
`;

export const FIRST_LAP_OPEN_EVENT = 'arcward:open-first-lap';

export interface FirstLapUiHandlers {
  onStart(): void;
  onAbandon(): void;
  onDismiss(): void;
  /** Absent when no postcard feature is on the page. */
  onPostcard?: (() => void) | undefined;
  /** Initial card visibility (false tucks bare `/` offer until opened from Tools or active lap). */
  readonly initialVisible?: boolean;
  /** Optional hide handler shown on idle/unavailable states in tucked bare-`/` mode. */
  onClose?: (() => void) | undefined;
}

export interface FirstLapUi {
  readonly host: HTMLElement;
  render(state: FirstLapState): void;
  setVisible(visible: boolean): void;
  remove(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(doc: Document, label: string, variant: string, onClick: () => void) {
  const b = el(doc, 'button', `aw-fl-btn${variant ? ` aw-fl-btn--${variant}` : ''}`, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/**
 * The ring: the lap cairn sits at twelve o'clock; your dot goes round clockwise when you travel
 * spinward and anticlockwise the other way, and the arc between is the part done.
 */
function ringSvg(doc: Document): {
  svg: SVGSVGElement;
  set(fraction: number, spinward: boolean): void;
} {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'aw-fl-ring');
  svg.setAttribute('viewBox', '0 0 64 64');
  svg.setAttribute('aria-hidden', 'true');
  const mk = (cls: string, r: number): SVGCircleElement => {
    const c = doc.createElementNS(SVG_NS, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '32');
    c.setAttribute('cy', '32');
    c.setAttribute('r', String(r));
    svg.appendChild(c);
    return c;
  };
  mk('aw-fl-ring-track', RING_R);
  const done = mk('aw-fl-ring-done', RING_R);
  const cairn = mk('aw-fl-ring-cairn', 3.5);
  cairn.setAttribute('cy', String(32 - RING_R));
  const you = mk('aw-fl-ring-you', 4);
  return {
    svg,
    set(fraction, spinward) {
      const f = Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0;
      const angle = (spinward ? 1 : -1) * f * 2 * Math.PI;
      you.setAttribute('cx', (32 + RING_R * Math.sin(angle)).toFixed(2));
      you.setAttribute('cy', (32 - RING_R * Math.cos(angle)).toFixed(2));
      done.setAttribute('stroke-dasharray', `${(f * RING_C).toFixed(2)} ${RING_C.toFixed(2)}`);
      // The arc starts at twelve o'clock and runs the way the player went.
      done.setAttribute('transform', spinward ? 'rotate(-90 32 32)' : 'matrix(0 -1 -1 0 64 64)');
    },
  };
}

export function mountFirstLapUi(doc: Document, handlers: FirstLapUiHandlers): FirstLapUi {
  if (!doc.getElementById(FIRST_LAP_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = FIRST_LAP_STYLE_ID;
    style.textContent = FIRST_LAP_CSS;
    doc.head.appendChild(style);
  }
  const host = el(doc, 'section', FIRST_LAP_HOST_CLASS);
  host.setAttribute('aria-label', 'Lap of the ring');
  host.dataset.phase = 'unavailable';
  doc.body.appendChild(host);

  // Active-phase nodes are built once and updated in place: this runs on every view message.
  const ring = ringSvg(doc);
  const pct = el(doc, 'div', 'aw-fl-pct');
  const left = el(doc, 'p', 'aw-fl-line');
  const how = el(doc, 'p', 'aw-fl-line');
  let revealed = handlers.initialVisible !== false;
  if (!revealed) host.hidden = true;
  let latestState: FirstLapState | null = null;
  let drawnPhase = '';
  let drawnKey = '';

  const syncVisibility = (state: FirstLapState): void => {
    if (state.phase === 'active' || state.phase === 'complete') {
      revealed = true;
      host.hidden = false;
      return;
    }
    if (state.phase === 'unavailable') {
      host.hidden = !revealed || state.reason === 'no-ring';
      return;
    }
    host.hidden = !revealed;
  };

  const rebuild = (state: FirstLapState): void => {
    host.replaceChildren();
    host.dataset.phase = state.phase;
    host.removeAttribute('role');
    syncVisibility(state);
    if (state.phase === 'unavailable') {
      host.append(
        el(doc, 'h2', 'aw-fl-title', 'Lap'),
        el(doc, 'p', 'aw-fl-line', 'This world is too far round for a lap, even by ship.'),
        el(doc, 'p', 'aw-fl-line', 'Try a cylinder world or a small ring.'),
      );
      if (handlers.onClose && state.reason !== 'no-ring') {
        const actions = el(doc, 'div', 'aw-fl-actions');
        actions.append(button(doc, 'Close', 'quiet', handlers.onClose));
        host.append(actions);
      }
      return;
    }
    if (state.phase === 'idle') {
      host.append(
        el(doc, 'h2', 'aw-fl-title', state.lapsDone > 0 ? 'Another lap' : 'First lap'),
        el(doc, 'p', 'aw-fl-line', lapOfferLine(state.estimate)),
        el(
          doc,
          'p',
          'aw-fl-line',
          state.nearCairnId
            ? 'Start from this cairn and come back to it the other way.'
            : 'Sets a lap cairn where you stand. Come back to it the other way.',
        ),
      );
      const actions = el(doc, 'div', 'aw-fl-actions');
      actions.append(button(doc, 'Start a lap here', 'primary', handlers.onStart));
      if (handlers.onClose) {
        actions.append(button(doc, 'Not now', 'quiet', handlers.onClose));
      }
      host.append(actions);
      return;
    }
    if (state.phase === 'active') {
      const row = el(doc, 'div', 'aw-fl-row');
      const text = el(doc, 'div', '');
      text.append(pct, left);
      row.append(ring.svg, text);
      const actions = el(doc, 'div', 'aw-fl-actions');
      actions.append(button(doc, 'Abandon lap', 'quiet', handlers.onAbandon));
      host.append(el(doc, 'h2', 'aw-fl-title', 'Lap under way'), row, how, actions);
      return;
    }
    host.setAttribute('role', 'status');
    const lap = state.lap;
    const title = lap.first ? `First lap of ${state.ringName}` : `Lap of ${state.ringName}`;
    host.append(
      el(doc, 'h2', 'aw-fl-title', 'Lap complete'),
      el(doc, 'p', 'aw-fl-line aw-fl-strong', title),
      el(
        doc,
        'p',
        'aw-fl-line',
        `${formatLapDistance(lap.lapLengthM)} ${lapModeLabel(lap.mode)}, ${lap.direction}, in ${formatLapDuration(lap.completedSimS - lap.startedSimS)}.`,
      ),
      el(
        doc,
        'p',
        'aw-fl-line',
        lap.firstOnFoot
          ? 'All the way round on foot. It is in your journal.'
          : 'It is in your journal.',
      ),
    );
    const actions = el(doc, 'div', 'aw-fl-actions');
    if (handlers.onPostcard) {
      actions.append(button(doc, 'Save a postcard', 'primary', handlers.onPostcard));
    }
    actions.append(
      button(doc, 'Done', handlers.onPostcard ? 'quiet' : 'primary', handlers.onDismiss),
    );
    host.append(actions);
  };

  return {
    host,
    render(state) {
      latestState = state;
      const key =
        state.phase === 'idle'
          ? `${state.nearCairnId ?? ''}|${state.lapsDone}|${state.estimate.circumferenceM}`
          : state.phase === 'unavailable'
            ? state.reason
            : '';
      if (state.phase !== drawnPhase || key !== drawnKey) {
        drawnPhase = state.phase;
        drawnKey = key;
        rebuild(state);
      } else {
        syncVisibility(state);
      }
      if (state.phase === 'active') {
        const p = state.progress;
        ring.set(p.fraction, p.direction !== 'antispinward');
        pct.textContent = formatLapPercent(p.fraction);
        left.textContent = `${formatLapDistance(p.distanceLeftM)} to go`;
        how.textContent =
          p.direction === 'none'
            ? 'Set off either way round.'
            : `Heading ${p.direction}, ${lapModeLabel(p.mode)}.`;
      }
    },
    setVisible(visible) {
      revealed = visible;
      if (latestState) syncVisibility(latestState);
      else host.hidden = !visible;
    },
    remove() {
      host.remove();
      if (!doc.querySelector(`.${FIRST_LAP_HOST_CLASS}`)) {
        doc.getElementById(FIRST_LAP_STYLE_ID)?.remove();
      }
    },
  };
}
