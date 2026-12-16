// Lazy-loaded `?flags=flight-autopilot` Terrain-Following Cruise & O'Neill Corridor Autopilot UI (#331, #2219).
// Guaranteed 0-overlap left-rail dock (`left: 14px; top: 374px;`), native `<dialog>` control panel,
// powered by `@arcward/sim`'s `stepFlightAutopilot`, instant manual yield on WASD/arrows/pointer-drag/
// Escape/onRingChange/stop, collision-free `Alt+Shift+=`, WCAG 2.2 AA, zero `innerHTML`,
// `#5106`-clean CSS, ref-counted `<style>`, and idempotent `stop()`.
import type { App } from '../app.ts';
import { createFlightAutopilotActions } from './boot/actions.ts';
import { mountFlightAutopilotDom } from './boot/dom.ts';
import { attachFlightAutopilotListeners } from './boot/events.ts';
import { FLIGHT_AUTOPILOT_CSS, releaseStyles } from './boot/styles.ts';
import {
  type AttachFlightAutopilotOptions,
  createEmptyDomRefs,
  type FlightAutopilotController,
  type FlightAutopilotState,
  isFlightAutopilotCleanViewActive,
} from './boot/types.ts';
import {
  buildAutopilotTelemetry,
  clampContourAglM,
  createFlightAutopilotSession,
} from './model.ts';

export {
  type AttachFlightAutopilotOptions,
  FLIGHT_AUTOPILOT_CSS,
  type FlightAutopilotController,
  isFlightAutopilotCleanViewActive,
};

/** Attaches the `?flags=flight-autopilot` terrain-following cruise & O'Neill corridor UI controller. */
export function attachFlightAutopilot(
  app: App,
  opts: AttachFlightAutopilotOptions = {},
): FlightAutopilotController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = opts.nowMs ?? (() => performance.now());
  const autoStartLoop = opts.autoStartLoop ?? true;
  const mountTrigger = opts.mountTrigger !== false;

  const state: FlightAutopilotState = {
    stopped: false,
    open: false,
    rafId: null,
    lastTickMs: null,
    copyResetTimer: null,
    activeSpec: app?.spec,
    cachedSamplerKey: '',
    cachedSampler: opts.sampleHeightM ?? null,
    samplerLoadingKey: '',
    lastAnnouncedStripKey: '',
    session: createFlightAutopilotSession(undefined, true),
  };
  const dom = createEmptyDomRefs();

  const actions = createFlightAutopilotActions({
    app,
    opts,
    doc,
    win,
    nowMs,
    autoStartLoop,
    state,
    dom,
  });

  mountFlightAutopilotDom(
    doc,
    mountTrigger,
    state.session.contourTargetAglM,
    {
      onToggleOpen: () => actions.setOpen(!state.open),
      onQuickOff: () => actions.disengage('manual-mode'),
      onClose: () => actions.setOpen(false),
      onSelectPreset: (id) => actions.setPreset(id),
      onSelectAltitudePreset: (id) => {
        actions.setAltitudePreset(id);
      },
      onSnapHeading: (id) => actions.snapHeading(id),
      onToggleContourFollow: () => actions.setContourFollow(!state.session.contourFollow),
      onSelectContourAgl: (aglOption) => {
        actions.setContourTargetAgl(aglOption);
      },
      onToggleCircuitLoop: () => actions.setCircuitLoop(!state.session.circuitLoop),
      onStartScenicCircuit: () => actions.startScenicCircuit(),
      onCopyCircuitLink: () => {
        void actions.copyCircuitLink();
      },
      onToggleStayOnLandStrip: () => actions.setStayOnLandStrip(!state.session.stayOnLandStrip),
    },
    dom,
  );

  const detachListeners = attachFlightAutopilotListeners({
    app,
    opts,
    doc,
    win,
    state,
    dom,
    actions,
  });

  actions.syncUi();

  return {
    get open() {
      return state.open;
    },
    get active() {
      return state.session.preset !== 'off';
    },
    get preset() {
      return state.session.preset;
    },
    get altitudePreset() {
      return state.session.altitudePresetId;
    },
    get headingSnap() {
      return state.session.headingSnapId;
    },
    get stayOnLandStrip() {
      return state.session.stayOnLandStrip;
    },
    get contourFollow() {
      return state.session.contourFollow;
    },
    get contourTargetAglM() {
      return clampContourAglM(state.session.contourTargetAglM, state.activeSpec);
    },
    get circuitLoop() {
      return state.session.circuitLoop;
    },
    get craftEnvelope() {
      return state.session.craftEnvelope;
    },
    setOpen: actions.setOpen,
    setPreset: actions.setPreset,
    setAltitudePreset: actions.setAltitudePreset,
    snapHeading: actions.snapHeading,
    setStayOnLandStrip: actions.setStayOnLandStrip,
    setContourFollow: actions.setContourFollow,
    setContourTargetAgl: actions.setContourTargetAgl,
    startScenicCircuit: actions.startScenicCircuit,
    startOrbitalClimb: actions.startOrbitalClimb,
    setCircuitLoop: actions.setCircuitLoop,
    getCircuitShareUrl: actions.getCircuitShareUrl,
    copyCircuitLink: actions.copyCircuitLink,
    disengage: actions.disengage,
    step: actions.step,
    telemetry: () => buildAutopilotTelemetry(state.session, state.activeSpec),
    stop() {
      if (state.stopped) return;
      state.stopped = true;
      actions.cancelLoop();
      detachListeners();
      if (state.copyResetTimer !== null) {
        clearTimeout(state.copyResetTimer);
        state.copyResetTimer = null;
      }
      state.session.preset = 'off';
      state.session.speedMps = 0;
      state.session.orbitTarget = null;
      state.session.circuitPlan = null;
      state.session.craftEnvelope = null;
      if (dom.dialogEl) {
        if (typeof dom.dialogEl.close === 'function' && dom.dialogEl.open) {
          dom.dialogEl.close();
        }
        dom.dialogEl.remove();
        dom.dialogEl = null;
      }
      if (dom.hostEl) {
        dom.hostEl.remove();
        dom.hostEl = null;
      }
      dom.modeButtons.clear();
      dom.altitudeButtons.clear();
      dom.contourAglButtons.clear();
      dom.headingButtons.clear();
      if (doc) releaseStyles(doc);
    },
  };
}
