import { localizeShortcutLabel } from '../../keyboard-guards.ts';
import {
  buildAutopilotTelemetry,
  clampContourAglM,
  FLIGHT_AUTOPILOT_HOTKEY_LABEL,
  type FlightAutopilotPose,
  formatCraftRegimeLabel,
  getFlightAutopilotAltitudePreset,
  getFlightAutopilotPreset,
  resolveAutopilotAltitudePresetM,
} from '../model.ts';
import type { FlightAutopilotDomRefs, FlightAutopilotState } from './types.ts';

/** Synchronizes DOM controls, telemetry badges, and ARIA attributes with current autopilot state. */
export function syncFlightAutopilotUi(
  state: FlightAutopilotState,
  dom: FlightAutopilotDomRefs,
  doc: Document | undefined,
  readCurrentPose: () => FlightAutopilotPose,
  setStatus: (msg: string) => void,
): void {
  const { session, activeSpec } = state;
  if (session.preset === 'off') {
    const livePose = readCurrentPose();
    session.pos = livePose.pos;
  }
  const t = buildAutopilotTelemetry(session, activeSpec);
  const meta = getFlightAutopilotPreset(t.preset);
  const isCylinder = activeSpec?.ends === 'caps';

  if (dom.pillBtn) {
    const shortcutLabel = localizeShortcutLabel(
      FLIGHT_AUTOPILOT_HOTKEY_LABEL,
      doc?.defaultView?.navigator,
    );
    dom.pillBtn.dataset.active = t.active ? 'true' : 'false';
    dom.pillBtn.setAttribute(
      'aria-label',
      `Flight Autopilot: ${meta.shortLabel} (${shortcutLabel})`,
    );
  }
  if (dom.pillLabelEl) {
    dom.pillLabelEl.textContent = t.active ? `Autopilot · ${meta.shortLabel}` : 'Autopilot · Off';
  }
  if (dom.quickOffBtn) {
    dom.quickOffBtn.hidden = !t.active;
  }
  for (const [id, btn] of dom.modeButtons) {
    btn.setAttribute('aria-pressed', id === t.preset ? 'true' : 'false');
  }
  for (const [id, btn] of dom.altitudeButtons) {
    const altMeta = getFlightAutopilotAltitudePreset(id);
    if (altMeta.cylinderOnly) {
      btn.hidden = !isCylinder;
      if (isCylinder) {
        const resolvedM = resolveAutopilotAltitudePresetM(id, activeSpec);
        btn.textContent = `${altMeta.label} (${resolvedM.toLocaleString('en-US')} m)`;
      }
    }
    btn.setAttribute('aria-pressed', id === t.altitudePresetId ? 'true' : 'false');
  }
  for (const [id, btn] of dom.headingButtons) {
    btn.setAttribute('aria-pressed', id === t.headingSnapId ? 'true' : 'false');
  }
  if (dom.corridorEl) {
    dom.corridorEl.hidden = !t.corridor.supported;
  }
  if (dom.stripBadgeEl && t.corridor.supported) {
    dom.stripBadgeEl.dataset.stripKind = t.corridor.stripKind;
    dom.stripBadgeEl.textContent = t.corridor.stripLabel;
  }
  if (dom.corridorLayoutEl && t.corridor.supported) {
    dom.corridorLayoutEl.textContent = `Option B · ${t.corridor.layoutLabel}`;
  }
  if (dom.guardStatusEl && t.corridor.supported) {
    dom.guardStatusEl.dataset.guardState = t.corridor.guardStatus;
    dom.guardStatusEl.textContent = t.corridor.guardLabel;
  }
  if (t.corridor.supported) {
    const stripKey = `${t.corridor.stripKind}:${t.corridor.stripIndex}:${t.corridor.guardStatus}`;
    if (t.active && state.lastAnnouncedStripKey && state.lastAnnouncedStripKey !== stripKey) {
      setStatus(`O’Neill Corridor: ${t.corridor.stripLabel} — ${t.corridor.guardLabel}.`);
    }
    state.lastAnnouncedStripKey = stripKey;
  } else {
    state.lastAnnouncedStripKey = '';
  }
  if (dom.stripRowEl) {
    dom.stripRowEl.hidden = !t.supportsLandStrip;
  }
  if (dom.stripSwitchBtn) {
    dom.stripSwitchBtn.setAttribute('aria-checked', t.stayOnLandStrip ? 'true' : 'false');
    dom.stripSwitchBtn.textContent = t.stayOnLandStrip ? 'On' : 'Off';
  }
  if (dom.contourSwitchBtn) {
    dom.contourSwitchBtn.setAttribute('aria-checked', t.contourFollow ? 'true' : 'false');
    dom.contourSwitchBtn.textContent = t.contourFollow ? 'On' : 'Off';
  }
  if (dom.contourBadgeEl) {
    dom.contourBadgeEl.dataset.enabled = t.contourFollow ? 'true' : 'false';
    dom.contourBadgeEl.textContent = t.contourBadgeLabel;
  }
  for (const [aglOption, btn] of dom.contourAglButtons) {
    const clampedOpt = clampContourAglM(aglOption, activeSpec);
    btn.setAttribute(
      'aria-pressed',
      t.contourFollow && t.contourTargetAglM === clampedOpt ? 'true' : 'false',
    );
  }
  if (dom.circuitStartBtn) {
    dom.circuitStartBtn.setAttribute('aria-pressed', t.circuit.active ? 'true' : 'false');
    dom.circuitStartBtn.textContent = t.circuit.active
      ? 'Restart 4-Stop Circuit'
      : '4-Stop Scenic Circuit';
  }
  if (dom.circuitLoopSwitchBtn) {
    dom.circuitLoopSwitchBtn.setAttribute('aria-checked', t.circuit.loop ? 'true' : 'false');
    dom.circuitLoopSwitchBtn.textContent = t.circuit.loop ? 'Loop On' : 'Loop Off';
  }
  if (dom.circuitReadoutEl) {
    dom.circuitReadoutEl.textContent = t.circuit.active
      ? `${t.circuit.readoutLabel} · ${t.circuit.stopLabel} (${t.circuit.distanceToStopM} m)`
      : t.circuit.readoutLabel;
  }
  if (dom.circuitCopyBtn) {
    dom.circuitCopyBtn.disabled = !activeSpec;
  }
  const env = t.craftEnvelope;
  const showEnvelope = t.orbital.active || env !== null;
  if (dom.envelopeEl) {
    dom.envelopeEl.hidden = !showEnvelope;
  }
  if (showEnvelope) {
    const warnActive = Boolean(
      env?.overOptionBWindow || env?.ceilingExceeded || t.orbital.phase === 'cylinder-ceiling',
    );
    const handoffActive = Boolean(t.orbital.handoffReady || env?.orbitalHandoffReady);
    if (dom.envelopeBadgeEl) {
      dom.envelopeBadgeEl.dataset.state = warnActive
        ? 'warn'
        : handoffActive
          ? 'handoff'
          : 'active';
      dom.envelopeBadgeEl.textContent = env
        ? formatCraftRegimeLabel(env.regime)
        : t.orbital.handoffReady
          ? 'Orbital Handoff'
          : t.orbital.phase === 'cylinder-ceiling'
            ? 'Ceiling 0.85 R'
            : t.orbital.phase === 'rcs-transition'
              ? 'RCS Transition'
              : 'Aero Ascent';
    }
    if (dom.envelopeMetaEl) {
      if (env) {
        const aeroPct = Math.round(env.aeroAuthority * 100);
        const rcsPct = Math.round(env.rcsAuthority * 100);
        dom.envelopeMetaEl.textContent = `Aero ${aeroPct}% · RCS ${rcsPct}% · ${env.localGravityG.toFixed(2)} g`;
      } else {
        dom.envelopeMetaEl.textContent = `${Math.round(t.orbital.progress01 * 100)}% of target`;
      }
    }
    if (dom.envelopeDetailEl) {
      dom.envelopeDetailEl.dataset.warn = warnActive ? 'true' : 'false';
      if (env?.landingWarning) {
        dom.envelopeDetailEl.textContent = env.landingWarning;
      } else if (t.orbital.active) {
        dom.envelopeDetailEl.textContent = t.orbital.statusLabel;
      } else if (env?.orbitalHandoffReady) {
        dom.envelopeDetailEl.textContent =
          'M6 Orbital Handoff ready — clear atmospheric rim for System Space.';
      } else if (env) {
        dom.envelopeDetailEl.textContent = `Craft envelope active · Alt ${Math.round(env.altitudeM).toLocaleString('en-US')} m`;
      }
    }
  }
  if (dom.telemetryEl) {
    const guardsText = t.activeGuards.length > 0 ? ` · Guards: ${t.activeGuards.join(', ')}` : '';
    const targetText = t.active && t.altitudePresetId ? ` (Target ${t.targetAglM} m)` : '';
    const stripText = t.corridor.supported ? ` · ${t.corridor.stripLabel}` : '';
    const circuitText = t.circuit.active ? ` · ${t.circuit.readoutLabel}` : '';
    const orbitalText = t.orbital.active ? ` · ${t.orbital.statusLabel}` : '';
    dom.telemetryEl.textContent = t.active
      ? `Mode: ${meta.shortLabel} · AGL ${t.aglM} m${targetText} · Alt ${t.altitudeM} m · ${t.speedMps} m/s · HDG ${String(t.headingDeg).padStart(3, '0')}°${circuitText}${orbitalText}${stripText}${guardsText}`
      : `Standby · Alt ${t.altitudeM} m · ${t.contourBadgeLabel}${t.corridor.supported ? ` (${t.corridor.stripLabel} · ${t.corridor.layoutLabel})` : ''}`;
  }
}
