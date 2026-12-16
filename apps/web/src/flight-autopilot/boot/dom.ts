import { localizeShortcutLabel } from '../../keyboard-guards.ts';
import {
  FLIGHT_AUTOPILOT_ALTITUDE_PRESETS,
  FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS,
  FLIGHT_AUTOPILOT_HEADING_SNAPS,
  FLIGHT_AUTOPILOT_HOTKEY_LABEL,
  FLIGHT_AUTOPILOT_PRESETS,
} from '../model.ts';
import { ensureStyles } from './styles.ts';
import {
  createEmptyDomRefs,
  type FlightAutopilotDomCallbacks,
  type FlightAutopilotDomRefs,
} from './types.ts';

/** Mounts the Flight Autopilot pill launcher and modal dialog DOM nodes, returning refs when mounted. */
export function mountFlightAutopilotDom(
  doc: Document | undefined,
  mountTrigger: boolean,
  initialContourTargetAglM: number,
  callbacks: FlightAutopilotDomCallbacks,
  dom: FlightAutopilotDomRefs = createEmptyDomRefs(),
): FlightAutopilotDomRefs {
  if (!doc?.body || typeof doc.createElement !== 'function') {
    return dom;
  }

  ensureStyles(doc);
  const host = doc.createElement('div');
  host.className = 'aw-fa-host';
  host.dataset.flag = 'flight-autopilot';

  const pill = doc.createElement('button');
  pill.type = 'button';
  pill.className = 'aw-fa-pill';
  pill.dataset.active = 'false';
  pill.setAttribute('aria-haspopup', 'dialog');
  pill.setAttribute('aria-expanded', 'false');
  const shortcutLabel = localizeShortcutLabel(
    FLIGHT_AUTOPILOT_HOTKEY_LABEL,
    doc.defaultView?.navigator,
  );
  pill.setAttribute('aria-keyshortcuts', FLIGHT_AUTOPILOT_HOTKEY_LABEL);
  pill.setAttribute('aria-label', `Flight Autopilot: Off (${shortcutLabel})`);

  const pLbl = doc.createElement('span');
  pLbl.textContent = 'Autopilot · Off';
  const kbd = doc.createElement('span');
  kbd.className = 'aw-fa-kbd';
  kbd.textContent = shortcutLabel;
  pill.append(pLbl, kbd);
  pill.addEventListener('click', callbacks.onToggleOpen);

  const quickOff = doc.createElement('button');
  quickOff.type = 'button';
  quickOff.className = 'aw-fa-quick-off';
  quickOff.textContent = 'Stop';
  quickOff.setAttribute('aria-label', 'Disengage Flight Autopilot');
  quickOff.hidden = true;
  quickOff.addEventListener('click', callbacks.onQuickOff);

  host.append(pill, quickOff);

  const dialog = doc.createElement('dialog');
  dialog.className = 'aw-fa-dialog';
  dialog.setAttribute('aria-label', 'Flight Autopilot & O’Neill Corridor Guidance');

  const head = doc.createElement('div');
  head.className = 'aw-fa-head';
  const headLeft = doc.createElement('div');
  const title = doc.createElement('h2');
  title.className = 'aw-fa-title';
  title.textContent = 'Flight Autopilot';
  const sub = doc.createElement('p');
  sub.className = 'aw-fa-sub';
  sub.textContent = `Terrain-following cruise, orbit loiter & corridor safety (${shortcutLabel})`;
  headLeft.append(title, sub);

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-fa-close';
  closeBtn.textContent = 'Close';
  closeBtn.addEventListener('click', callbacks.onClose);
  head.append(headLeft, closeBtn);

  const modesGrid = doc.createElement('div');
  modesGrid.className = 'aw-fa-modes';
  modesGrid.setAttribute('role', 'group');
  modesGrid.setAttribute('aria-label', 'Autopilot flight modes');

  for (const preset of FLIGHT_AUTOPILOT_PRESETS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-fa-btn';
    btn.dataset.preset = preset.id;
    btn.setAttribute('aria-pressed', preset.id === 'off' ? 'true' : 'false');

    const nameSpan = doc.createElement('span');
    nameSpan.textContent = preset.label;
    const descSpan = doc.createElement('span');
    descSpan.className = 'aw-fa-btn-desc';
    descSpan.textContent = preset.description;
    btn.append(nameSpan, descSpan);

    btn.addEventListener('click', () => callbacks.onSelectPreset(preset.id));
    dom.modeButtons.set(preset.id, btn);
    modesGrid.appendChild(btn);
  }

  const altSection = doc.createElement('div');
  altSection.className = 'aw-fa-section';
  altSection.dataset.section = 'altitude-presets';
  const altLabel = doc.createElement('h3');
  altLabel.className = 'aw-fa-section-label';
  altLabel.textContent = '1-Click Altitude Presets';
  const altRow = doc.createElement('div');
  altRow.className = 'aw-fa-chip-row';
  altRow.setAttribute('role', 'group');
  altRow.setAttribute('aria-label', '1-Click Altitude Presets');
  for (const altPreset of FLIGHT_AUTOPILOT_ALTITUDE_PRESETS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-fa-chip';
    btn.dataset.altitudePreset = altPreset.id;
    btn.title = altPreset.description;
    btn.textContent = altPreset.label;
    btn.setAttribute('aria-pressed', 'false');
    if (altPreset.cylinderOnly) btn.hidden = true;
    btn.addEventListener('click', () => callbacks.onSelectAltitudePreset(altPreset.id));
    dom.altitudeButtons.set(altPreset.id, btn);
    altRow.appendChild(btn);
  }
  altSection.append(altLabel, altRow);

  const headingSection = doc.createElement('div');
  headingSection.className = 'aw-fa-section';
  headingSection.dataset.section = 'heading-snaps';
  const headingLabel = doc.createElement('h3');
  headingLabel.className = 'aw-fa-section-label';
  headingLabel.textContent = 'Cardinal Heading Snaps';
  const headingRow = doc.createElement('div');
  headingRow.className = 'aw-fa-chip-row';
  headingRow.setAttribute('role', 'group');
  headingRow.setAttribute('aria-label', 'Cardinal Heading Snaps');
  for (const snap of FLIGHT_AUTOPILOT_HEADING_SNAPS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-fa-chip';
    btn.dataset.headingSnap = snap.id;
    btn.title = snap.description;
    btn.textContent = snap.label;
    btn.setAttribute('aria-pressed', 'false');
    btn.addEventListener('click', () => callbacks.onSnapHeading(snap.id));
    dom.headingButtons.set(snap.id, btn);
    headingRow.appendChild(btn);
  }
  headingSection.append(headingLabel, headingRow);

  const contourCard = doc.createElement('div');
  contourCard.className = 'aw-fa-card';
  contourCard.dataset.section = 'contour-follow';
  const contourHead = doc.createElement('div');
  contourHead.className = 'aw-fa-card-head';
  const contourTitleWrap = doc.createElement('div');
  const contourLabel = doc.createElement('h3');
  contourLabel.className = 'aw-fa-section-label';
  contourLabel.style.marginBottom = '4px';
  contourLabel.textContent = 'Terrain-Contour AGL Following';
  const contourBadge = doc.createElement('span');
  contourBadge.className = 'aw-fa-contour-badge';
  contourBadge.dataset.faContour = 'true';
  contourBadge.dataset.enabled = 'true';
  contourBadge.textContent = 'Contour · +140 m AGL';
  contourTitleWrap.append(contourLabel, contourBadge);

  const contourSwitch = doc.createElement('button');
  contourSwitch.type = 'button';
  contourSwitch.className = 'aw-fa-switch';
  contourSwitch.dataset.faContourToggle = 'true';
  contourSwitch.setAttribute('role', 'switch');
  contourSwitch.setAttribute('aria-label', 'Terrain-Contour AGL Following');
  contourSwitch.setAttribute('aria-checked', 'true');
  contourSwitch.textContent = 'On';
  contourSwitch.addEventListener('click', callbacks.onToggleContourFollow);
  contourHead.append(contourTitleWrap, contourSwitch);

  const contourRow = doc.createElement('div');
  contourRow.className = 'aw-fa-chip-row';
  contourRow.setAttribute('role', 'group');
  contourRow.setAttribute('aria-label', 'Target Contour AGL (80–500 m)');
  for (const aglOption of FLIGHT_AUTOPILOT_CONTOUR_AGL_OPTIONS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-fa-chip';
    btn.dataset.contourAgl = String(aglOption);
    btn.textContent = `+${aglOption} m`;
    btn.setAttribute('aria-pressed', aglOption === initialContourTargetAglM ? 'true' : 'false');
    btn.addEventListener('click', () => callbacks.onSelectContourAgl(aglOption));
    dom.contourAglButtons.set(aglOption, btn);
    contourRow.appendChild(btn);
  }
  contourCard.append(contourHead, contourRow);

  const circuitCard = doc.createElement('div');
  circuitCard.className = 'aw-fa-card';
  circuitCard.dataset.section = 'scenic-circuit';
  const circuitHead = doc.createElement('div');
  circuitHead.className = 'aw-fa-card-head';
  const circuitLabel = doc.createElement('h3');
  circuitLabel.className = 'aw-fa-section-label';
  circuitLabel.style.marginBottom = '0';
  circuitLabel.textContent = '4-Stop Scenic Circuit';
  const circuitLoopBtn = doc.createElement('button');
  circuitLoopBtn.type = 'button';
  circuitLoopBtn.className = 'aw-fa-switch';
  circuitLoopBtn.dataset.faCircuitLoop = 'true';
  circuitLoopBtn.setAttribute('role', 'switch');
  circuitLoopBtn.setAttribute('aria-label', 'Loop 4-Stop Scenic Circuit');
  circuitLoopBtn.setAttribute('aria-checked', 'true');
  circuitLoopBtn.textContent = 'Loop On';
  circuitLoopBtn.addEventListener('click', callbacks.onToggleCircuitLoop);
  circuitHead.append(circuitLabel, circuitLoopBtn);

  const circuitReadout = doc.createElement('div');
  circuitReadout.className = 'aw-fa-circuit-readout';
  circuitReadout.dataset.faCircuitReadout = 'true';
  circuitReadout.textContent = 'Standby · 4-Stop Scenic Circuit';

  const circuitActions = doc.createElement('div');
  circuitActions.className = 'aw-fa-chip-row';
  const startCircuitBtn = doc.createElement('button');
  startCircuitBtn.type = 'button';
  startCircuitBtn.className = 'aw-fa-chip';
  startCircuitBtn.dataset.faAction = 'start-circuit';
  startCircuitBtn.setAttribute('aria-pressed', 'false');
  startCircuitBtn.textContent = '4-Stop Scenic Circuit';
  startCircuitBtn.addEventListener('click', callbacks.onStartScenicCircuit);

  const copyCircuitBtn = doc.createElement('button');
  copyCircuitBtn.type = 'button';
  copyCircuitBtn.className = 'aw-fa-chip aw-fa-copy-btn';
  copyCircuitBtn.dataset.faAction = 'copy-circuit-link';
  copyCircuitBtn.textContent = 'Copy Circuit Link';
  copyCircuitBtn.addEventListener('click', callbacks.onCopyCircuitLink);
  circuitActions.append(startCircuitBtn, copyCircuitBtn);
  circuitCard.append(circuitHead, circuitReadout, circuitActions);

  const corridorBox = doc.createElement('div');
  corridorBox.className = 'aw-fa-corridor';
  corridorBox.dataset.faCorridor = 'readout';
  corridorBox.hidden = true;
  const corridorHead = doc.createElement('div');
  corridorHead.className = 'aw-fa-corridor-head';
  const stripBadge = doc.createElement('span');
  stripBadge.className = 'aw-fa-strip-badge';
  stripBadge.dataset.faStripBadge = 'true';
  stripBadge.dataset.stripKind = 'land';
  stripBadge.textContent = 'Land Strip 1/3';
  const corridorLayout = doc.createElement('span');
  corridorLayout.className = 'aw-fa-corridor-layout';
  corridorLayout.dataset.faCorridorLayout = 'true';
  corridorLayout.textContent = 'Option B · 3L+3W';
  corridorHead.append(stripBadge, corridorLayout);
  const guardStatus = doc.createElement('div');
  guardStatus.className = 'aw-fa-guard-text';
  guardStatus.dataset.faGuardStatus = 'true';
  guardStatus.dataset.guardState = 'armed';
  guardStatus.textContent = 'Corridor guard armed';
  corridorBox.append(corridorHead, guardStatus);

  const envelopeBox = doc.createElement('div');
  envelopeBox.className = 'aw-fa-envelope';
  envelopeBox.dataset.faEnvelope = 'readout';
  envelopeBox.hidden = true;
  const envelopeHead = doc.createElement('div');
  envelopeHead.className = 'aw-fa-envelope-head';
  const envelopeBadge = doc.createElement('span');
  envelopeBadge.className = 'aw-fa-envelope-badge';
  envelopeBadge.dataset.faEnvelopeBadge = 'true';
  envelopeBadge.dataset.state = 'active';
  envelopeBadge.textContent = 'Aero Ascent';
  const envelopeMeta = doc.createElement('span');
  envelopeMeta.className = 'aw-fa-envelope-meta';
  envelopeMeta.dataset.faEnvelopeMeta = 'true';
  envelopeMeta.textContent = '0% of target';
  envelopeHead.append(envelopeBadge, envelopeMeta);
  const envelopeDetail = doc.createElement('div');
  envelopeDetail.className = 'aw-fa-envelope-detail';
  envelopeDetail.dataset.faEnvelopeDetail = 'true';
  envelopeDetail.dataset.warn = 'false';
  envelopeDetail.textContent = 'Standby';
  envelopeBox.append(envelopeHead, envelopeDetail);

  const stripRow = doc.createElement('div');
  stripRow.className = 'aw-fa-strip-row';
  const stripMeta = doc.createElement('div');
  const stripTitle = doc.createElement('div');
  stripTitle.textContent = 'Stay on Land Strip';
  stripTitle.style.fontWeight = '600';
  stripTitle.style.fontSize = '13px';
  const stripDesc = doc.createElement('div');
  stripDesc.className = 'aw-fa-btn-desc';
  stripDesc.textContent =
    'Keeps O’Neill Option B flights inside habitable land strips away from glass window bands';
  stripMeta.append(stripTitle, stripDesc);

  const stripSwitch = doc.createElement('button');
  stripSwitch.type = 'button';
  stripSwitch.className = 'aw-fa-switch';
  stripSwitch.setAttribute('role', 'switch');
  stripSwitch.setAttribute('aria-label', 'Stay on Land Strip');
  stripSwitch.setAttribute('aria-checked', 'true');
  stripSwitch.textContent = 'On';
  stripSwitch.addEventListener('click', callbacks.onToggleStayOnLandStrip);
  stripRow.append(stripMeta, stripSwitch);

  const telemetryBox = doc.createElement('div');
  telemetryBox.className = 'aw-fa-telemetry';
  telemetryBox.textContent = 'Standby';

  const hint = doc.createElement('p');
  hint.className = 'aw-fa-hint';
  hint.textContent =
    'Engaging switches to Fly mode automatically. Press WASD, arrows, Escape, or drag the view at any moment for instant manual control.';

  const status = doc.createElement('p');
  status.className = 'aw-fa-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.textContent = 'Autopilot ready.';

  dialog.append(
    head,
    modesGrid,
    altSection,
    headingSection,
    envelopeBox,
    corridorBox,
    stripRow,
    contourCard,
    circuitCard,
    telemetryBox,
    hint,
    status,
  );

  if (mountTrigger) {
    doc.body.append(host, dialog);
    dom.hostEl = host;
  } else {
    doc.body.append(dialog);
    dom.hostEl = null;
  }
  dom.pillBtn = pill;
  dom.pillLabelEl = pLbl;
  dom.quickOffBtn = quickOff;
  dom.dialogEl = dialog;
  dom.corridorEl = corridorBox;
  dom.stripBadgeEl = stripBadge;
  dom.corridorLayoutEl = corridorLayout;
  dom.guardStatusEl = guardStatus;
  dom.envelopeEl = envelopeBox;
  dom.envelopeBadgeEl = envelopeBadge;
  dom.envelopeMetaEl = envelopeMeta;
  dom.envelopeDetailEl = envelopeDetail;
  dom.stripRowEl = stripRow;
  dom.stripSwitchBtn = stripSwitch;
  dom.contourSwitchBtn = contourSwitch;
  dom.contourBadgeEl = contourBadge;
  dom.circuitStartBtn = startCircuitBtn;
  dom.circuitLoopSwitchBtn = circuitLoopBtn;
  dom.circuitReadoutEl = circuitReadout;
  dom.circuitCopyBtn = copyCircuitBtn;
  dom.telemetryEl = telemetryBox;
  dom.statusEl = status;

  return dom;
}
