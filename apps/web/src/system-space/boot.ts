// Lazy `?flags=system-space` web controller (docs/tasks/web-system-space-flag.md, #1411).
// Bridges live `@arcward/sim` (`sim-system-space`), `@arcward/render` (`SystemSpacePass` via
// MessagePort `render-bridge.ts`), and `@arcward/ui` (`UNIVERSE_CHART_*` + `Shift+U` modal toggle).
import {
  floorMod,
  PROTOCOL_VERSION,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type WorldAddress,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import {
  type NearestRimPortOut,
  nearestRimPortInto,
  type RimLaunchPort,
  rimPortsForRing,
  SYSTEM_SPACE_AU_M,
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_LAUNCH_DURATION_S,
  SYSTEM_SPACE_RETURN_DURATION_S,
} from '@arcward/sim';
import {
  UNIVERSE_CHART_ACTION_EVENT,
  UNIVERSE_CHART_EVENT,
  UNIVERSE_CHART_READY_EVENT,
  type UniverseChartActionDetail,
  type UniverseChartPanelDetail,
  type UniverseFlightMode,
} from '@arcward/ui';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { type CreateSystemSpaceAudioBridgeOptions, createSystemSpaceAudioBridge } from './audio.ts';
import {
  createSystemSpaceSender,
  type SystemSpaceRenderSnapshot,
  type SystemSpaceSender,
} from './render-bridge.ts';
import { DiscoveredUniverseStore, type UniverseStorage } from './store.ts';

export { SYSTEM_SPACE_FLAG };

/** Collision-free hotkey toggling the Universe Star Chart modal (`KeyU` belongs to sky-arch beacons). */
export const SYSTEM_SPACE_TOGGLE_KEY = 'KeyU';
export const SYSTEM_SPACE_RENDER_EVENT = 'arcward:system-space-render';
export const SYSTEM_SPACE_POLL_MS = 100;
export const SYSTEM_SPACE_STEP_S = 1 / 60;

const TWO_PI = 2 * Math.PI;

export interface AttachSystemSpaceOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: UniverseStorage | null;
  readonly renderPort?: MessagePort | null;
  readonly pollMs?: number;
  readonly nowMs?: () => number;
  readonly onRenderSnapshot?: (snapshot: SystemSpaceRenderSnapshot) => void;
  readonly enableAudio?: boolean;
  readonly createAudioController?: CreateSystemSpaceAudioBridgeOptions['createAudioController'];
}

export interface SystemSpaceController {
  readonly mode: UniverseFlightMode;
  readonly dialogOpen: boolean;
  toggleDialog(open?: boolean): void;
  launchFromRimPort(): boolean;
  returnToRimPort(): boolean;
  jumpToSystem(systemId: string, method?: 'gate' | 'jump-drive'): boolean;
  sampleNow(): UniverseChartPanelDetail | null;
  stepFlight(dtS: number): UniverseChartPanelDetail | null;
  stop(): void;
}

function starOrbitDistanceForRing(ring: RingSpec): number {
  if (ring.light.kind === 'squares') return ring.radiusM;
  const lum =
    Number.isFinite(ring.star.luminositySun) && ring.star.luminositySun > 0
      ? ring.star.luminositySun
      : 1;
  return Math.sqrt(lum) * SYSTEM_SPACE_AU_M;
}

function computeStarPosInto(
  ring: RingSpec,
  pos: Readonly<RingPos>,
  clockTimeS: number,
  outPos: [number, number, number],
): number {
  const rotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
  const ringPhaseRad = floorMod((clockTimeS / rotS) * TWO_PI, TWO_PI);
  const circ = ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const absS = pos.ts0 * TILE_BASE_M + pos.s;
  const theta = ringPhaseRad + (absS / circ) * TWO_PI;
  const rLocal = Math.max(1, ring.radiusM - pos.h);
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  if (ring.light.kind === 'squares') {
    outPos[0] = rLocal * c;
    outPos[1] = pos.u;
    outPos[2] = rLocal * s;
  } else {
    const orbitDist = starOrbitDistanceForRing(ring);
    const orbitPhase =
      ring.light.kind === 'orbital' ? ring.light.orbit.phase : ring.light.artificial.phase;
    const tilt = ring.light.kind === 'orbital' ? ring.light.orbit.tiltRad : 0.25;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    outPos[0] = orbitDist * Math.cos(orbitPhase) + rLocal * c;
    outPos[1] = pos.u * ct - rLocal * s * st;
    outPos[2] = orbitDist * Math.sin(orbitPhase) + pos.u * st + rLocal * s * ct;
  }

  return ring.light.kind === 'squares'
    ? floorMod(
        ring.light.plates.phase + (clockTimeS / Math.max(1, ring.light.plates.periodS)) * TWO_PI,
        TWO_PI,
      )
    : 0;
}

function smootherstep01(t: number): number {
  const x = t <= 0 ? 0 : Math.min(t, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

/**
 * Guards `Shift+U` cleanly against non-Shift `KeyU` (reserved for sky-arch beacons),
 * other modifiers, repeat events, open modal dialogs, editable fields, and `.aw-clean`.
 */
export function shouldIgnoreSystemSpaceHotkey(
  e: Pick<
    KeyboardEvent,
    'defaultPrevented' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'
  >,
  doc: Pick<Document, 'activeElement' | 'documentElement' | 'querySelector'>,
): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return true;
  if (hasOpenModalDialog(doc as Document)) return true;
  if (
    doc.documentElement?.classList?.contains('aw-clean') ||
    doc.querySelector?.('.aw-ui.aw-clean') !== null
  ) {
    return true;
  }
  return false;
}

function defaultStorage(): UniverseStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function attachSystemSpace(
  app: Pick<
    App,
    'spec' | 'address' | 'flags' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
  > &
    Partial<Pick<App, 'sim' | 'updateRing'>>,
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

  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = activeSpec ? ringKey(activeSpec) : '';
  let stopped = false;
  let dialogOpen = false;
  let mode: UniverseFlightMode = 'on-ring';
  let phaseElapsedS = 0;
  let activePort: RimLaunchPort | null = null;
  let ports: readonly RimLaunchPort[] = activeSpec ? rimPortsForRing(activeSpec) : [];
  let statusMessage = 'Ready at rim gate';
  let currentSimTimeS = 0;
  let rafId = 0;
  let lastFrameMs = 0;

  if (activeSpec) {
    store.registerRing(activeSpec);
  }
  const audioBridge = createSystemSpaceAudioBridge({
    spec: activeSpec,
    doc: doc ?? null,
    win: win ?? null,
    enableAudio: opts.enableAudio,
    createAudioController: opts.createAudioController,
  });

  const camStarPosM: [number, number, number] = [0, 0, 0];
  const nearestOut: NearestRimPortOut = { port: null, distM: Number.POSITIVE_INFINITY };
  let shadowPhaseRad = 0;
  let launchArcProgress = 0;
  let blendAlpha = 0;

  function readPose(): { pos: RingPos; timeS: number } {
    const snap = app.readCurrentView?.();
    if (snap) {
      currentSimTimeS = Number.isFinite(snap.timeS) ? snap.timeS : currentSimTimeS;
      return { pos: snap.pos, timeS: currentSimTimeS };
    }
    const live = app.readLiveView();
    if (live) return { pos: live.pos, timeS: currentSimTimeS };
    return { pos: { ts0: 0, s: 0, u: 0, h: 10 }, timeS: currentSimTimeS };
  }

  function isReducedMotion(): boolean {
    try {
      if (doc?.documentElement?.dataset?.awReducedMotion === 'true') return true;
      return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
    } catch {
      return false;
    }
  }

  function emitUi(openDialogOverride?: boolean): UniverseChartPanelDetail | null {
    if (stopped || !activeSpec) return null;
    const { pos, timeS } = readPose();
    shadowPhaseRad = computeStarPosInto(activeSpec, pos, timeS, camStarPosM);

    nearestRimPortInto(activeSpec, pos, nearestOut);
    const nearest = nearestOut.port;
    const nearestDistM = nearestOut.distM;

    const starOrbitM = starOrbitDistanceForRing(activeSpec);
    const rimSpinKms = Math.round((activeSpec.spinMps / 1_000) * 10) / 10;
    const speedKms = mode === 'on-ring' ? 0 : rimSpinKms;
    const starRangeAu = Math.round((starOrbitM / SYSTEM_SPACE_AU_M) * 100) / 100;
    const gateNearby =
      Boolean(nearest?.hasBuildersGate) &&
      (mode !== 'on-ring' || nearestDistM <= 50_000 || activeSpec.condition === 'pristine');

    const gateAngles: number[] = [];
    for (let i = 0; i < ports.length && gateAngles.length < 4; i++) {
      const p = ports[i];
      if (p?.hasBuildersGate) gateAngles.push(p.sNorm * TWO_PI);
    }

    const renderSnap: SystemSpaceRenderSnapshot = {
      active: mode !== 'on-ring',
      blendAlpha,
      camStarPosM: [camStarPosM[0], camStarPosM[1], camStarPosM[2]],
      ringPos: pos,
      launchArcProgress,
      gateAnglesRad: gateAngles,
      shadowPhaseRad,
    };
    opts.onRenderSnapshot?.(renderSnap);
    renderSender?.send(activeRingKey, renderSnap, isReducedMotion());
    doc?.dispatchEvent(new CustomEvent(SYSTEM_SPACE_RENDER_EVENT, { detail: renderSnap }));

    const detail: UniverseChartPanelDetail = {
      active: true,
      openDialog: openDialogOverride ?? dialogOpen,
      mode,
      speedKms,
      starRangeAu,
      rimSpinKms,
      currentSystemId: activeSpec.name,
      currentSystemName: activeSpec.name,
      hasJumpDrive: true,
      gateNearby: gateNearby || mode !== 'on-ring',
      systems: store.list(),
      statusMessage,
    };
    doc?.dispatchEvent(new CustomEvent(UNIVERSE_CHART_EVENT, { detail }));
    return detail;
  }

  function stopLoop(): void {
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
  }

  function stepFlight(dtS: number): UniverseChartPanelDetail | null {
    if (stopped || !activeSpec || mode === 'on-ring') return emitUi();
    const port = activePort ?? ports[0] ?? null;
    if (!port) {
      mode = 'on-ring';
      stopLoop();
      return emitUi();
    }

    const step = Number.isFinite(dtS) && dtS > 0 ? Math.min(0.25, dtS) : SYSTEM_SPACE_STEP_S;
    phaseElapsedS += step;

    if (mode === 'rim-launch') {
      const t = Math.min(1, phaseElapsedS / SYSTEM_SPACE_LAUNCH_DURATION_S);
      const smooth = smootherstep01(t);
      launchArcProgress = smooth;
      blendAlpha = smooth;
      const sideSign = port.rimSide === 'north' ? 1 : -1;
      const axialLift = sideSign * Math.max(12_000, activeSpec.widthM * 0.25) * smooth;
      const radialOut = Math.max(25_000, activeSpec.radiusM * 0.12) * smooth;
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: {
          ts0: port.pos.ts0,
          s: port.pos.s,
          u: port.pos.u + axialLift,
          h: port.pos.h - radialOut,
        },
        look: [0, -0.35 * smooth],
      });
      if (t >= 1) {
        mode = 'whole-ring-reveal';
        phaseElapsedS = 0;
        statusMessage = `Spin departure stabilized (${Math.round(activeSpec.spinMps / 1_000)} km/s)`;
        obs.event('web.system-space.reveal', { ring: activeSpec.name });
        stopLoop();
      }
    } else if (mode === 'system-space') {
      const t = Math.min(1, phaseElapsedS / SYSTEM_SPACE_RETURN_DURATION_S);
      const smooth = smootherstep01(t);
      launchArcProgress = 1 - smooth;
      blendAlpha = 1 - smooth;
      if (t >= 1) {
        mode = 'on-ring';
        phaseElapsedS = 0;
        blendAlpha = 0;
        launchArcProgress = 0;
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: { ...port.dockPos },
          look: [0, 0],
        });
        audioBridge.triggerDockSeal();
        statusMessage = `Docked safely at ${port.name}`;
        obs.event('web.system-space.dock', { portId: port.id });
        stopLoop();
      }
    }

    const phaseProgress =
      mode === 'rim-launch'
        ? Math.min(1, phaseElapsedS / SYSTEM_SPACE_LAUNCH_DURATION_S)
        : mode === 'system-space'
          ? Math.min(1, phaseElapsedS / SYSTEM_SPACE_RETURN_DURATION_S)
          : mode === 'whole-ring-reveal'
            ? 1
            : 0;
    audioBridge.sync({
      mode,
      phaseProgress,
      spec: activeSpec,
    });

    return emitUi();
  }

  function startLoop(): void {
    stopLoop();
    if (typeof requestAnimationFrame !== 'function') return;
    lastFrameMs = nowMs();
    const tick = (): void => {
      if (stopped || (mode !== 'rim-launch' && mode !== 'system-space')) {
        rafId = 0;
        return;
      }
      const now = nowMs();
      const dt = Math.max(0.001, (now - lastFrameMs) * 0.001);
      lastFrameMs = now;
      stepFlight(dt);
      if (mode === 'rim-launch' || mode === 'system-space') {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  function launchFromRimPort(): boolean {
    if (stopped || !activeSpec) return false;
    activePort = ports[0] ?? null;
    if (!activePort) return false;
    mode = 'rim-launch';
    phaseElapsedS = 0;
    launchArcProgress = 0;
    statusMessage = `Launching along rim spin (${activePort.name})`;
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'fly' });
    app.sim?.send({
      v: PROTOCOL_VERSION,
      type: 'teleport',
      pos: { ...activePort.pos },
      look: [0, 0.1],
    });
    obs.event('web.system-space.launch', { portId: activePort.id });
    audioBridge.triggerLaunch();
    audioBridge.sync({ mode, phaseProgress: 0, spec: activeSpec });
    startLoop();
    emitUi();
    return true;
  }

  function returnToRimPort(): boolean {
    if (stopped || !activeSpec || mode === 'on-ring') return false;
    activePort = activePort ?? ports[0] ?? null;
    if (!activePort) return false;
    mode = 'system-space';
    phaseElapsedS = 0;
    statusMessage = `Matching rim velocity for return to ${activePort.name}`;
    obs.event('web.system-space.return', { portId: activePort.id });
    audioBridge.sync({ mode, phaseProgress: 0, spec: activeSpec });
    startLoop();
    emitUi();
    return true;
  }

  function jumpToSystem(systemId: string, method: 'gate' | 'jump-drive' = 'gate'): boolean {
    if (stopped || !activeSpec) return false;
    const entry = store.find(systemId);
    if (!entry) return false;

    const generated = ringSpecFromName(entry.id, { ringClass: entry.ringClass });
    store.registerRing(generated.spec);
    const nextAddress: WorldAddress = {
      ring: generated.spec.name,
      overrides: generated.corrected,
      flags: [...app.flags],
    };

    statusMessage =
      method === 'gate'
        ? `Builders' Gate transit -> ${entry.name}`
        : `Jump drive spin-entry -> ${entry.name}`;
    obs.event('web.system-space.jump', { target: entry.id, method });
    audioBridge.triggerGateJump(method);

    if (app.updateRing) {
      const nextUpdate: AppRingUpdate = {
        spec: generated.spec,
        address: nextAddress,
        spawn: { ts0: 0, s: 10, u: 0, h: 10 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: activeSpec.ringClass,
        toClass: generated.spec.ringClass,
        keepView: false,
      };
      app.updateRing(nextUpdate);
    } else {
      activeSpec = generated.spec;
      activeRingKey = ringKey(activeSpec);
      ports = rimPortsForRing(activeSpec);
      mode = 'on-ring';
      blendAlpha = 0;
      launchArcProgress = 0;
    }
    emitUi(false);
    return true;
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc || e.code !== SYSTEM_SPACE_TOGGLE_KEY) return;
    if (shouldIgnoreSystemSpaceHotkey(e, doc)) return;
    e.preventDefault();
    dialogOpen = !dialogOpen;
    emitUi(dialogOpen);
  };

  const onReady = (): void => {
    if (stopped) return;
    emitUi();
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const detail = (ev as CustomEvent<UniverseChartActionDetail | undefined>).detail;
    if (!detail) return;
    if (detail.action === 'launch-rim-port') {
      launchFromRimPort();
    } else if (detail.action === 'return-rim-port') {
      returnToRimPort();
    } else if (detail.action === 'select-system') {
      const target = store.find(detail.systemId);
      if (target) {
        statusMessage = `Selected ${target.name} (${target.ringClass})`;
        emitUi();
      }
    } else if (detail.action === 'jump-system') {
      dialogOpen = false;
      jumpToSystem(detail.systemId, detail.method);
    }
  };

  const offRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped) return;
    stopLoop();
    activeSpec = next.spec;
    activeRingKey = ringKey(activeSpec);
    ports = rimPortsForRing(activeSpec);
    store.registerRing(activeSpec);
    mode = 'on-ring';
    phaseElapsedS = 0;
    blendAlpha = 0;
    launchArcProgress = 0;
    renderSender?.clear(activeRingKey);
    audioBridge.onRingSwap(activeSpec);
    statusMessage = `Arrived at ${activeSpec.name}`;
    emitUi();
  });

  win?.addEventListener('keydown', onKeyDown);
  doc?.addEventListener(UNIVERSE_CHART_READY_EVENT, onReady);
  doc?.addEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction);

  const pollTimer = setInterval(() => {
    if (stopped) return;
    if (mode === 'rim-launch' || mode === 'system-space') {
      if (!rafId) stepFlight(SYSTEM_SPACE_STEP_S);
    } else {
      emitUi();
    }
  }, opts.pollMs ?? SYSTEM_SPACE_POLL_MS);

  emitUi();

  return {
    get mode() {
      return mode;
    },
    get dialogOpen() {
      return dialogOpen;
    },
    toggleDialog(open?: boolean) {
      if (stopped) return;
      dialogOpen = open ?? !dialogOpen;
      emitUi(dialogOpen);
    },
    launchFromRimPort,
    returnToRimPort,
    jumpToSystem,
    sampleNow: () => emitUi(),
    stepFlight,
    stop() {
      if (stopped) return;
      stopped = true;
      stopLoop();
      clearInterval(pollTimer);
      offRingChange?.();
      win?.removeEventListener('keydown', onKeyDown);
      doc?.removeEventListener(UNIVERSE_CHART_READY_EVENT, onReady);
      doc?.removeEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction);
      renderSender?.clear(activeRingKey);
      renderSender?.close();
      audioBridge.stop();
      doc?.dispatchEvent(
        new CustomEvent(UNIVERSE_CHART_EVENT, {
          detail: { active: false },
        }),
      );
      doc?.dispatchEvent(
        new CustomEvent(SYSTEM_SPACE_RENDER_EVENT, {
          detail: { active: false },
        }),
      );
    },
  };
}
