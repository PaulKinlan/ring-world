// DOM option comparison card builder & seam-safe SVG strip overlay for `#5989` Journey Planner.
import { formatDistanceM } from '../waypoints/model.ts';
import { toAbsS } from './journey-env.ts';
import type {
  ActiveJourneyState,
  JourneyOption,
  JourneyVehicleAvailability,
  JourneyVehicleMode,
} from './journey-types.ts';

export const JOURNEY_VEHICLE_LABELS: Readonly<Record<JourneyVehicleMode, string>> = {
  walk: 'Walk',
  suit: 'Exo-Suit',
  flycycle: 'Flycycle',
  ship: 'Ship',
  fly: 'Fly',
};

const ALL_MODES: readonly JourneyVehicleMode[] = ['walk', 'suit', 'flycycle', 'ship', 'fly'];

/** Renders unlocked vs. locked travel mode buttons into `modeGroup`, preserving keyboard focus. */
export function renderJourneyModeButtons(
  doc: Document,
  modeGroup: HTMLElement,
  avail: JourneyVehicleAvailability,
  activeMode: JourneyVehicleMode | null,
  onSelectMode: (mode: JourneyVehicleMode) => void,
  buttonsMap?: Map<JourneyVehicleMode, HTMLButtonElement>,
): void {
  const needsInit = !buttonsMap || buttonsMap.size !== ALL_MODES.length;
  if (needsInit) {
    modeGroup.replaceChildren();
    buttonsMap?.clear();
  }
  for (const m of ALL_MODES) {
    const unlocked = avail.unlockedModes.includes(m);
    const lockedInfo = avail.lockedModes.find((l) => l.mode === m);
    let btn = buttonsMap?.get(m);
    if (!btn) {
      btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'aw-atlas-chip';
      btn.setAttribute('data-journey-mode', m);
      btn.addEventListener('click', () => {
        if (!btn?.disabled) onSelectMode(m);
      });
      buttonsMap?.set(m, btn);
      modeGroup.appendChild(btn);
    }
    btn.setAttribute('aria-pressed', activeMode === m ? 'true' : 'false');
    if (!unlocked) {
      btn.disabled = true;
      btn.setAttribute('aria-disabled', 'true');
      btn.title = lockedInfo?.reason ?? `Locked (${m})`;
      btn.textContent = `${JOURNEY_VEHICLE_LABELS[m]} (Locked)`;
    } else {
      btn.disabled = false;
      btn.removeAttribute('aria-disabled');
      btn.title = '';
      btn.textContent = JOURNEY_VEHICLE_LABELS[m];
    }
  }
}

/** Renders active route progress + Next Stop / Skip Stop / Cancel Route controls. */
export function renderActiveJourneyBar(
  doc: Document,
  activeBox: HTMLElement,
  activeJourney: ActiveJourneyState | null,
  actions: {
    readonly onAdvance: () => void;
    readonly onSkip: () => void;
    readonly onCancel: () => void;
  },
): void {
  activeBox.replaceChildren();
  if (!activeJourney) {
    activeBox.hidden = true;
    return;
  }
  activeBox.hidden = false;
  const stop = activeJourney.stops[activeJourney.currentStopIndex];
  const info = doc.createElement('div');
  info.className = 'aw-atlas-item-meta';
  const titleEl = doc.createElement('strong');
  titleEl.textContent = `Active ${activeJourney.optionId === 'scenic' ? 'Scenic' : 'Direct'} Route (${activeJourney.currentStopIndex + 1}/${activeJourney.stops.length})`;
  const sub = doc.createElement('div');
  sub.textContent = stop
    ? `Heading to: ${stop.name} (${stop.attractionReason})`
    : `Arrived at ${activeJourney.destinationName}`;
  info.appendChild(titleEl);
  info.appendChild(sub);

  const btns = doc.createElement('div');
  btns.className = 'aw-atlas-row';
  const nextBtn = doc.createElement('button');
  nextBtn.type = 'button';
  nextBtn.className = 'aw-atlas-btn aw-atlas-btn-primary';
  nextBtn.setAttribute('data-action', 'advance-stop');
  nextBtn.textContent =
    activeJourney.currentStopIndex + 1 < activeJourney.stops.length ? 'Next Stop' : 'Complete';
  nextBtn.addEventListener('click', actions.onAdvance);
  const skipBtn = doc.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'aw-atlas-btn';
  skipBtn.setAttribute('data-action', 'skip-stop');
  skipBtn.textContent = 'Skip Stop';
  skipBtn.disabled = activeJourney.currentStopIndex >= activeJourney.stops.length - 1;
  skipBtn.addEventListener('click', actions.onSkip);
  const cancelBtn = doc.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'aw-atlas-btn';
  cancelBtn.setAttribute('data-action', 'cancel-journey');
  cancelBtn.textContent = 'Cancel Route';
  cancelBtn.addEventListener('click', actions.onCancel);
  btns.appendChild(nextBtn);
  btns.appendChild(skipBtn);
  btns.appendChild(cancelBtn);
  activeBox.appendChild(info);
  activeBox.appendChild(btns);
}

const LIGHT_LABELS: Readonly<Record<string, string>> = {
  daylight: 'Daylight arrival',
  twilight: 'Dusk arrival',
  'night-or-eclipse': 'Dark / Eclipse',
  unknown: 'Light unknown',
};

/** Renders one Direct or Scenic route comparison card with accessible WCAG `.aw-atlas-*` controls. */
export function renderJourneyOptionCard(
  doc: Document,
  opt: JourneyOption,
  selected: boolean,
  actions: {
    readonly onPreview: (id: 'direct' | 'scenic') => void;
    readonly onStart: (id: 'direct' | 'scenic') => void;
    readonly onCopyAddress: (addr: string) => void;
  },
): HTMLDivElement {
  const card = doc.createElement('div');
  card.className = 'aw-atlas-card';
  card.setAttribute('data-journey-option', opt.id);
  card.setAttribute('data-journey-safety', opt.safety);
  card.setAttribute('data-selected', selected ? 'true' : 'false');

  const top = doc.createElement('div');
  top.className = 'aw-atlas-card-head';
  const optTitle = doc.createElement('span');
  optTitle.className = 'aw-atlas-card-title';
  optTitle.textContent = `${opt.title}${opt.vehicleMode ? ` · ${JOURNEY_VEHICLE_LABELS[opt.vehicleMode]}` : ''}`;
  const badge = doc.createElement('span');
  badge.className = 'aw-atlas-badge';
  badge.textContent =
    opt.safety === 'blocked'
      ? 'Blocked'
      : opt.safety === 'unverified'
        ? 'Unverified'
        : opt.safety === 'caution'
          ? 'Caution'
          : 'Passable';
  top.appendChild(optTitle);
  top.appendChild(badge);

  const distMeta = doc.createElement('div');
  distMeta.className = 'aw-atlas-item-meta';
  distMeta.setAttribute('data-journey-distance', opt.id);
  distMeta.textContent = `Surface travelled: ${formatDistanceM(opt.travelledM)} · Straight line: ${formatDistanceM(opt.straightLineM)}${opt.detourExtraM > 0 ? ` (+${formatDistanceM(opt.detourExtraM)} detour)` : ''} · ${opt.cardinal} (${Math.round(opt.bearingDeg)}°)`;

  const etaMeta = doc.createElement('div');
  etaMeta.className = 'aw-atlas-item-meta';
  etaMeta.setAttribute('data-journey-eta', opt.id);
  const coverageLabel =
    opt.verifiedCoverage === 'complete'
      ? 'Sampled dense'
      : opt.verifiedCoverage === 'sampled-coarse'
        ? 'Coarse (unsampled gaps)'
        : 'Terrain unverified';
  etaMeta.textContent = `ETA: ${opt.etaText} · Wall: ${opt.wallArrivalText} · ${LIGHT_LABELS[opt.arrivalLight] ?? opt.arrivalLight} · ${coverageLabel}`;

  const summaryP = doc.createElement('p');
  summaryP.className = 'aw-atlas-desc';
  summaryP.textContent = opt.tradeoffSummary;

  const stopsMeta = doc.createElement('div');
  stopsMeta.className = 'aw-atlas-item-meta';
  stopsMeta.textContent = `Stops: ${opt.stops.map((s) => `${s.name} [${s.weatherNote}]`).join(' → ')}`;

  card.appendChild(top);
  card.appendChild(distMeta);
  card.appendChild(etaMeta);
  card.appendChild(summaryP);
  card.appendChild(stopsMeta);

  if (opt.warnings.length > 0) {
    const warnBox = doc.createElement('div');
    warnBox.className = 'aw-atlas-item-meta';
    warnBox.setAttribute('data-journey-warnings', opt.id);
    warnBox.textContent = `Advisories: ${opt.warnings.map((w) => w.detail).join(' | ')}`;
    card.appendChild(warnBox);
  }

  const btnRow = doc.createElement('div');
  btnRow.className = 'aw-atlas-row';

  const previewBtn = doc.createElement('button');
  previewBtn.type = 'button';
  previewBtn.className = 'aw-atlas-chip';
  previewBtn.setAttribute('aria-pressed', selected ? 'true' : 'false');
  previewBtn.setAttribute('data-action', 'preview-journey');
  previewBtn.setAttribute('data-option-id', opt.id);
  previewBtn.textContent = selected ? 'Shown on Map' : 'Preview on Map';
  previewBtn.addEventListener('click', () => actions.onPreview(opt.id));

  const startBtn = doc.createElement('button');
  startBtn.type = 'button';
  startBtn.className = 'aw-atlas-btn aw-atlas-btn-primary';
  startBtn.setAttribute('data-action', 'start-journey');
  startBtn.setAttribute('data-option-id', opt.id);
  startBtn.textContent = 'Start Route';
  startBtn.disabled = !opt.feasible;
  startBtn.addEventListener('click', () => actions.onStart(opt.id));

  const addrBtn = doc.createElement('button');
  addrBtn.type = 'button';
  addrBtn.className = 'aw-atlas-btn';
  addrBtn.setAttribute('data-action', 'copy-journey-address');
  addrBtn.textContent = 'Copy Dest Address';
  addrBtn.addEventListener('click', () => actions.onCopyAddress(opt.destinationAddress));

  btnRow.appendChild(previewBtn);
  btnRow.appendChild(startBtn);
  btnRow.appendChild(addrBtn);
  card.appendChild(btnRow);
  return card;
}

/** Draws seam-safe polyline segments of `opt` onto the Ring Atlas SVG strip map. */
export function drawJourneyOnSvgMap(
  svgEl: Element,
  opt: JourneyOption | null | undefined,
  createSvgEl: (tag: string, attrs: Record<string, string | number>) => Element,
  coordToSvgXY: (sVal: number, uVal: number) => { readonly x: number; readonly y: number },
  circM: number,
  mapW: number,
): void {
  if (!opt) return;
  const stroke = opt.feasible ? (opt.id === 'scenic' ? '#fbbf24' : '#38bdf8') : '#f87171';
  for (const leg of opt.legs) {
    for (let i = 1; i < leg.samplePath.length; i++) {
      const p0 = leg.samplePath[i - 1];
      const p1 = leg.samplePath[i];
      if (!p0 || !p1) continue;
      const a = coordToSvgXY(toAbsS(p0, circM), p0.u);
      const b = coordToSvgXY(toAbsS(p1, circM), p1.u);
      // Skip the wrap-around span across the SVG seam so seam crossings don't streak across the map.
      if (Math.abs(a.x - b.x) > mapW * 0.5) continue;
      svgEl.appendChild(
        createSvgEl('line', {
          x1: a.x.toFixed(1),
          y1: a.y.toFixed(1),
          x2: b.x.toFixed(1),
          y2: b.y.toFixed(1),
          stroke,
          'stroke-width': 2.2,
          'stroke-dasharray': opt.id === 'scenic' ? '5 3' : '3 2',
          'data-atlas-route': opt.id,
        }),
      );
    }
  }
}
