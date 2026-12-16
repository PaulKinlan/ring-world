import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { type NearestRimPortOut, type RimLaunchPort, rimPortsForRing } from '@arcward/sim';
import type { UniverseChartPanelDetail, UniverseFlightMode } from '@arcward/ui';
import type { App } from '../../app.ts';
import type { CreateSystemSpaceAudioBridgeOptions } from '../audio.ts';
import type {
  SystemSpaceCraftEnvelopeSnapshot,
  SystemSpaceJumpSequenceStatus,
  SystemSpacePlumePhase,
} from '../jump-sequence.ts';
import type { SystemSpaceRenderSnapshot } from '../render-bridge.ts';
import type { UniverseStorage } from '../store.ts';

/** Collision-free hotkey toggling the Universe Star Chart modal (`KeyU` belongs to sky-arch beacons). */
export const SYSTEM_SPACE_TOGGLE_KEY = 'KeyU';
export const SYSTEM_SPACE_RENDER_EVENT = 'arcward:system-space-render';
export const SYSTEM_SPACE_POLL_MS = 100;
export const SYSTEM_SPACE_STEP_S = 1 / 60;
export const SYSTEM_SPACE_V3_STYLE_ID = 'aw-system-space-v3-styles';
export const TWO_PI = 2 * Math.PI;

export const ORBITAL_FLIGHT_KEYS = new Set([
  'KeyW',
  'KeyS',
  'KeyA',
  'KeyD',
  'Space',
  'KeyC',
  'KeyX',
  'KeyM',
  'ShiftLeft',
  'ShiftRight',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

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

export interface SystemSpaceOrbitalInput {
  readonly forward: number;
  readonly strafe: number;
  readonly up: number;
  readonly yawRate: number;
  readonly pitchRate: number;
  readonly boost: boolean;
  readonly brake: boolean;
  readonly matchRingSpin: boolean;
}

export interface SystemSpaceOrbitalTelemetry {
  readonly active: boolean;
  readonly portId: string | null;
  readonly portName: string | null;
  readonly distanceToPortM: number;
  readonly relativeSpeedMps: number;
  readonly spinMatched: boolean;
  readonly speedKms: number;
  readonly mirrorDeploy: number;
  readonly oneillBandPairs: number;
  readonly mirrorBankDeg: number;
  readonly orbitalHandoffReady: boolean;
  readonly gateApproach01: number;
  readonly plumePhase: SystemSpacePlumePhase;
  readonly shipStarPosM: readonly [number, number, number];
  readonly shipStarVelMps: readonly [number, number, number];
  readonly camForward: readonly [number, number, number];
  readonly camRight: readonly [number, number, number];
  readonly camUp: readonly [number, number, number];
}

export interface SystemSpaceController {
  readonly mode: UniverseFlightMode;
  readonly dialogOpen: boolean;
  readonly craftEnvelope: SystemSpaceCraftEnvelopeSnapshot | null;
  toggleDialog(open?: boolean): void;
  launchFromRimPort(portId?: string): boolean;
  returnToRimPort(portId?: string): boolean;
  selectPort(portId: string): boolean;
  setOrbitalControls(patch: Partial<SystemSpaceOrbitalInput>): void;
  getOrbitalTelemetry(): SystemSpaceOrbitalTelemetry;
  getJumpSequenceStatus(): SystemSpaceJumpSequenceStatus;
  jumpToSystem(systemId: string, method?: 'gate' | 'jump-drive'): boolean;
  sampleNow(): UniverseChartPanelDetail | null;
  stepFlight(dtS: number): UniverseChartPanelDetail | null;
  stop(): void;
}

export type SystemSpaceAppHandle = Pick<
  App,
  'spec' | 'address' | 'flags' | 'readLiveView' | 'readCurrentView' | 'onRingChange'
> &
  Partial<Pick<App, 'sim' | 'updateRing'>>;

export interface SystemSpaceBootState {
  activeSpec: RingSpec | undefined;
  activeRingKey: string;
  stopped: boolean;
  dialogOpen: boolean;
  mode: UniverseFlightMode;
  preLaunchMode: 'walk' | 'fly' | null;
  phaseElapsedS: number;
  activePort: RimLaunchPort | null;
  ports: readonly RimLaunchPort[];
  statusMessage: string;
  currentSimTimeS: number;
  rafId: number;
  lastFrameMs: number;
  readonly camStarPosM: [number, number, number];
  readonly orbitalPosM: [number, number, number];
  readonly orbitalVelMps: [number, number, number];
  readonly returnStartPosM: [number, number, number];
  readonly portStarPosM: [number, number, number];
  readonly portStarVelMps: [number, number, number];
  readonly ringCenterM: [number, number, number];
  readonly ringAxisDir: [number, number, number];
  readonly camForward: [number, number, number];
  readonly camRight: [number, number, number];
  readonly camUp: [number, number, number];
  readonly orbitalControls: {
    forward: number;
    strafe: number;
    up: number;
    yawRate: number;
    pitchRate: number;
    boost: boolean;
    brake: boolean;
    matchRingSpin: boolean;
  };
  readonly heldOrbitalKeys: Set<string>;
  orbitalLookYaw: number;
  orbitalLookPitch: number;
  hasOrbitalStarState: boolean;
  readonly nearestOut: NearestRimPortOut;
  shadowPhaseRad: number;
  launchArcProgress: number;
  blendAlpha: number;
  lastDistToPortM: number;
  lastRelSpeedMps: number;
  lastSpinMatched: boolean;
  lastGateNearby: boolean;
  craftEnvelope: SystemSpaceCraftEnvelopeSnapshot | null;
  hasV3Style: boolean;
  v3StripEl: HTMLElement | null;
  v3BadgeEl: HTMLElement | null;
  v3MetaEl: HTMLElement | null;
  v3DetailEl: HTMLElement | null;
}

export function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown / event-seam errors so controller state stays consistent.
  }
}

export function safeRingKey(spec: RingSpec | undefined): string {
  if (!spec) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

export function safeRimPorts(spec: RingSpec | undefined): readonly RimLaunchPort[] {
  if (!spec) return [];
  try {
    const out = rimPortsForRing(spec);
    return Array.isArray(out) ? out : [];
  } catch {
    return [];
  }
}

export function safeDispatchEvent(
  doc: Pick<Document, 'dispatchEvent'> | undefined,
  type: string,
  detail: unknown,
): void {
  if (!doc) return;
  safeCall(() => {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(type, { detail }));
    } else {
      doc.dispatchEvent({ type, detail } as unknown as Event);
    }
  });
}

export function defaultStorage(): UniverseStorage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function isReducedMotion(doc: Document | undefined, win: Window | undefined): boolean {
  try {
    if (doc?.documentElement?.dataset?.awReducedMotion === 'true') return true;
    return Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  } catch {
    return false;
  }
}
