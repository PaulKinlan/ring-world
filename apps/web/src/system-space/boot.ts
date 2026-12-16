// Lazy `?flags=system-space` web controller (docs/tasks/web-system-space-flag.md, #1411).
// Bridges live `@arcward/sim` (`sim-system-space`), `@arcward/render` (`SystemSpacePass` via
// MessagePort `render-bridge.ts`), and `@arcward/ui` (`UNIVERSE_CHART_*` + `Shift+U` modal toggle).
import type { RingSpec } from '@arcward/core';
import { SYSTEM_SPACE_FLAG } from '@arcward/sim';
import { createSystemSpaceAudioBridge } from './audio.ts';
import { attachSystemSpaceListeners } from './boot/events.ts';
import { createSystemSpaceFlight } from './boot/flight.ts';
import { computeSafeInterRingSpawn, shouldIgnoreSystemSpaceHotkey } from './boot/kinematics.ts';
import { createSystemSpaceTelemetry } from './boot/telemetry.ts';
import {
  type AttachSystemSpaceOptions,
  defaultStorage,
  SYSTEM_SPACE_POLL_MS,
  SYSTEM_SPACE_RENDER_EVENT,
  SYSTEM_SPACE_STEP_S,
  SYSTEM_SPACE_TOGGLE_KEY,
  SYSTEM_SPACE_V3_STYLE_ID,
  type SystemSpaceAppHandle,
  type SystemSpaceBootState,
  type SystemSpaceController,
  type SystemSpaceOrbitalInput,
  type SystemSpaceOrbitalTelemetry,
  safeRimPorts,
  safeRingKey,
} from './boot/types.ts';
import { SYSTEM_SPACE_V3_CSS } from './boot/ui.ts';
import { SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT } from './jump-sequence.ts';
import { createSystemSpaceSender, type SystemSpaceSender } from './render-bridge.ts';
import { DiscoveredUniverseStore } from './store.ts';

export {
  type AttachSystemSpaceOptions,
  computeSafeInterRingSpawn,
  SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT,
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_POLL_MS,
  SYSTEM_SPACE_RENDER_EVENT,
  SYSTEM_SPACE_STEP_S,
  SYSTEM_SPACE_TOGGLE_KEY,
  SYSTEM_SPACE_V3_CSS,
  SYSTEM_SPACE_V3_STYLE_ID,
  type SystemSpaceController,
  type SystemSpaceOrbitalInput,
  type SystemSpaceOrbitalTelemetry,
  shouldIgnoreSystemSpaceHotkey,
};

export function attachSystemSpace(
  app: SystemSpaceAppHandle,
  opts: AttachSystemSpaceOptions = {},
): SystemSpaceController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = opts.nowMs ?? (() => Date.now());
  const renderSender: SystemSpaceSender | null = opts.renderPort
    ? createSystemSpaceSender(opts.renderPort)
    : null;
  const store = new DiscoveredUniverseStore(
    opts.storage !== undefined ? opts.storage : defaultStorage(),
  );

  const activeSpec: RingSpec | undefined = app.spec;
  const state: SystemSpaceBootState = {
    activeSpec,
    activeRingKey: safeRingKey(activeSpec),
    stopped: false,
    dialogOpen: false,
    mode: 'on-ring',
    preLaunchMode: null,
    phaseElapsedS: 0,
    activePort: null,
    ports: safeRimPorts(activeSpec),
    statusMessage: 'Ready at rim gate',
    currentSimTimeS: 0,
    rafId: 0,
    lastFrameMs: 0,
    camStarPosM: [0, 0, 0],
    orbitalPosM: [0, 0, 0],
    orbitalVelMps: [0, 0, 0],
    returnStartPosM: [0, 0, 0],
    portStarPosM: [0, 0, 0],
    portStarVelMps: [0, 0, 0],
    ringCenterM: [0, 0, 0],
    ringAxisDir: [0, 1, 0],
    camForward: [-1, 0, 0],
    camRight: [0, 0, 1],
    camUp: [0, 1, 0],
    orbitalControls: {
      forward: 0,
      strafe: 0,
      up: 0,
      yawRate: 0,
      pitchRate: 0,
      boost: false,
      brake: false,
      matchRingSpin: false,
    },
    heldOrbitalKeys: new Set(),
    orbitalLookYaw: 0,
    orbitalLookPitch: 0,
    hasOrbitalStarState: false,
    nearestOut: { port: null, distM: Number.POSITIVE_INFINITY },
    shadowPhaseRad: 0,
    launchArcProgress: 0,
    blendAlpha: 0,
    lastDistToPortM: 0,
    lastRelSpeedMps: 0,
    lastSpinMatched: true,
    lastGateNearby: false,
    craftEnvelope: null,
    hasV3Style: false,
    v3StripEl: null,
    v3BadgeEl: null,
    v3MetaEl: null,
    v3DetailEl: null,
  };

  if (state.activeSpec) {
    store.registerRing(state.activeSpec);
  }
  const audioBridge = createSystemSpaceAudioBridge({
    spec: state.activeSpec,
    doc: doc ?? null,
    win: win ?? null,
    enableAudio: opts.enableAudio,
    createAudioController: opts.createAudioController,
  });

  const telemetry = createSystemSpaceTelemetry({
    app,
    opts,
    doc,
    win,
    state,
    store,
    renderSender,
  });
  const flight = createSystemSpaceFlight({
    app,
    nowMs,
    state,
    store,
    renderSender,
    audioBridge,
    telemetry,
  });
  const stop = attachSystemSpaceListeners({
    app,
    opts,
    doc,
    win,
    state,
    store,
    renderSender,
    audioBridge,
    telemetry,
    flight,
  });

  return {
    get mode() {
      return state.mode;
    },
    get dialogOpen() {
      return state.dialogOpen;
    },
    get craftEnvelope() {
      return state.craftEnvelope;
    },
    toggleDialog(open?: boolean) {
      if (state.stopped) return;
      state.dialogOpen = open ?? !state.dialogOpen;
      telemetry.emitUi(state.dialogOpen);
    },
    launchFromRimPort: flight.launchFromRimPort,
    returnToRimPort: flight.returnToRimPort,
    selectPort: flight.selectPort,
    setOrbitalControls: flight.setOrbitalControls,
    getOrbitalTelemetry: telemetry.getOrbitalTelemetry,
    getJumpSequenceStatus: telemetry.computeJumpSequence,
    jumpToSystem: flight.jumpToSystem,
    sampleNow: () => telemetry.emitUi(),
    stepFlight: flight.stepFlight,
    stop,
  };
}
