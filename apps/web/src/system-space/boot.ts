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
  type UniverseChartPanelDetail,
  type UniverseFlightMode,
} from '@arcward/ui';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { type CreateSystemSpaceAudioBridgeOptions, createSystemSpaceAudioBridge } from './audio.ts';
import {
  evaluateSystemSpaceJumpSequence,
  normalizeSystemSpaceOptionBBandPairs,
  SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT,
  type SystemSpaceCraftEnvelopeSnapshot,
  type SystemSpaceJumpSequenceStatus,
  type SystemSpacePlumePhase,
  sanitizeSystemSpaceCraftEnvelope,
} from './jump-sequence.ts';
import {
  createSystemSpaceSender,
  type SystemSpaceRenderSnapshot,
  type SystemSpaceSender,
} from './render-bridge.ts';
import { DiscoveredUniverseStore, type UniverseStorage } from './store.ts';

export { SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, SYSTEM_SPACE_FLAG };

/** Collision-free hotkey toggling the Universe Star Chart modal (`KeyU` belongs to sky-arch beacons). */
export const SYSTEM_SPACE_TOGGLE_KEY = 'KeyU';
export const SYSTEM_SPACE_RENDER_EVENT = 'arcward:system-space-render';
export const SYSTEM_SPACE_POLL_MS = 100;
export const SYSTEM_SPACE_STEP_S = 1 / 60;
export const SYSTEM_SPACE_V3_STYLE_ID = 'aw-system-space-v3-styles';

export const SYSTEM_SPACE_V3_CSS = `
html.aw-clean .aw-ss-v3-strip,
body.aw-clean .aw-ss-v3-strip,
.aw-clean .aw-ss-v3-strip,
.aw-ui.aw-clean .aw-ss-v3-strip,
body:has(.aw-ui.aw-clean) .aw-ss-v3-strip,
html.aw-clean dialog.aw-uchart-dialog,
body.aw-clean dialog.aw-uchart-dialog,
.aw-clean dialog.aw-uchart-dialog,
.aw-ui.aw-clean dialog.aw-uchart-dialog,
body:has(.aw-ui.aw-clean) dialog.aw-uchart-dialog {
  display: none;
}
dialog.aw-uchart-dialog {
  box-sizing: border-box;
}
:where(body:has(.aw-live-presence:not([hidden]))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-p-tool-dock:not([hidden]))) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 180px);
}
:where(
  body:has(.aw-p-tool-dock:not([hidden])):has(.aw-toast.aw-show),
  body:has(.aw-p-tool-dock:not([hidden])):has(.aw-p-audio-captions:not([hidden]):not(:empty))
) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-uchart-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-ss-v3-strip {
  box-sizing: border-box;
  margin-top: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid rgba(125, 211, 252, 0.36);
  background: rgba(12, 22, 42, 0.94);
  color: #f0f6fc;
  display: flex;
  flex-direction: column;
  gap: 5px;
  max-width: 100%;
  overflow-wrap: anywhere;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
}
.aw-ss-v3-strip[hidden] {
  display: none;
}
.aw-ss-v3-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.aw-ss-v3-badge {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  max-width: 100%;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid rgba(125, 211, 252, 0.55);
  background: #0c4a6e;
  color: #e0f2fe;
  overflow-wrap: anywhere;
  font: 700 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
}
.aw-ss-v3-badge[data-state="handoff"],
.aw-ss-v3-badge[data-state="gate"] {
  background: #065f46;
  color: #d1fae5;
  border-color: rgba(52, 211, 153, 0.72);
}
.aw-ss-v3-badge[data-state="warn"] {
  background: #78350f;
  color: #fef3c7;
  border-color: rgba(251, 191, 36, 0.72);
}
.aw-ss-v3-meta {
  font: 600 11px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  color: #bae6fd;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.aw-ss-v3-detail {
  font-size: 12px;
  line-height: 1.35;
  color: #e2e8f0;
  overflow-wrap: anywhere;
}
.aw-ss-v3-detail[data-warn="true"] {
  color: #fde68a;
  font-weight: 600;
}
@media (max-width: 600px) {
  dialog.aw-uchart-dialog {
    box-sizing: border-box;
    width: calc(100vw - 24px);
    max-width: calc(100vw - 24px);
    padding: 12px;
  }
  .aw-ss-v3-strip {
    padding: 8px 10px;
  }
}
@media (forced-colors: active) {
  .aw-ss-v3-strip,
  .aw-ss-v3-badge,
  .aw-ss-v3-badge[data-state="handoff"],
  .aw-ss-v3-badge[data-state="gate"],
  .aw-ss-v3-badge[data-state="warn"] {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ss-v3-meta,
  .aw-ss-v3-detail,
  .aw-ss-v3-detail[data-warn="true"] {
    forced-color-adjust: auto;
    color: CanvasText;
  }
  .aw-ss-v3-strip button,
  .aw-ss-v3-strip button:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
  }
  .aw-ss-v3-strip button[aria-pressed="true"],
  .aw-ss-v3-strip button[aria-pressed="true"]:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ss-v3-strip button:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ss-v3-strip button:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const v3StyleRefCounts = new WeakMap<Document, number>();

function acquireV3Styles(doc: Document | undefined): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const target = doc.head ?? doc.documentElement;
  if (!target || typeof target.appendChild !== 'function') return false;
  const prev = v3StyleRefCounts.get(doc) ?? 0;
  v3StyleRefCounts.set(doc, prev + 1);
  if (
    prev === 0 &&
    (typeof doc.getElementById !== 'function' || !doc.getElementById(SYSTEM_SPACE_V3_STYLE_ID))
  ) {
    const style = doc.createElement('style');
    style.id = SYSTEM_SPACE_V3_STYLE_ID;
    style.textContent = SYSTEM_SPACE_V3_CSS;
    target.appendChild(style);
  }
  return true;
}

function releaseV3Styles(doc: Document | undefined): void {
  if (!doc) return;
  const count = v3StyleRefCounts.get(doc) ?? 0;
  if (count <= 0) return;
  if (count === 1) {
    v3StyleRefCounts.delete(doc);
    if (typeof doc.getElementById === 'function') {
      doc.getElementById(SYSTEM_SPACE_V3_STYLE_ID)?.remove();
    }
  } else {
    v3StyleRefCounts.set(doc, count - 1);
  }
}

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

function safeCall(fn: (() => void) | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Isolate teardown / event-seam errors so controller state stays consistent.
  }
}

function safeRingKey(spec: RingSpec | undefined): string {
  if (!spec) return '';
  try {
    return ringKey(spec);
  } catch {
    return '';
  }
}

function safeRimPorts(spec: RingSpec | undefined): readonly RimLaunchPort[] {
  if (!spec) return [];
  try {
    const out = rimPortsForRing(spec);
    return Array.isArray(out) ? out : [];
  } catch {
    return [];
  }
}

function safeDispatchEvent(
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

function starOrbitDistanceForRing(ring: RingSpec): number {
  if (ring.light.kind === 'squares') {
    return Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : SYSTEM_SPACE_AU_M;
  }
  const lum =
    Number.isFinite(ring.star.luminositySun) && ring.star.luminositySun > 0
      ? ring.star.luminositySun
      : 1;
  return Math.sqrt(lum) * SYSTEM_SPACE_AU_M;
}

function wrapRingAbsS(safeTs0: number, safeS: number, circ: number): number {
  const rawAbsS = safeTs0 * TILE_BASE_M + safeS;
  if (Number.isFinite(rawAbsS)) {
    return floorMod(rawAbsS, circ);
  }
  const tiles = circ / TILE_BASE_M;
  const candidate =
    Number.isFinite(tiles) && tiles > 0
      ? floorMod(floorMod(safeTs0, tiles) * TILE_BASE_M + floorMod(safeS, circ), circ)
      : 0;
  return Number.isFinite(candidate) ? candidate : 0;
}

function computeStarPosInto(
  ring: RingSpec,
  pos: Readonly<RingPos>,
  clockTimeS: number,
  outPos: [number, number, number],
): number {
  const safeTimeS = Number.isFinite(clockTimeS) ? clockTimeS : 0;
  const rotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
  const ringPhaseRad = floorMod((floorMod(safeTimeS, rotS) / rotS) * TWO_PI, TWO_PI);
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const safeTs0 = Number.isFinite(pos?.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos?.s) ? pos.s : 0;
  const safeU = Number.isFinite(pos?.u) ? pos.u : 0;
  const safeH = Number.isFinite(pos?.h) ? pos.h : 0;
  const wrappedAbsS = wrapRingAbsS(safeTs0, safeS, circ);
  const theta = ringPhaseRad + (wrappedAbsS / circ) * TWO_PI;
  const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const rLocal = Math.max(1, safeRadiusM - safeH);
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  if (ring.light.kind === 'squares') {
    outPos[0] = rLocal * c;
    outPos[1] = safeU;
    outPos[2] = rLocal * s;
  } else {
    const orbitDist = starOrbitDistanceForRing(ring);
    const rawOrbitPhase =
      ring.light.kind === 'orbital' ? ring.light.orbit.phase : ring.light.artificial.phase;
    const orbitPhase = Number.isFinite(rawOrbitPhase) ? rawOrbitPhase : 0;
    const rawTilt = ring.light.kind === 'orbital' ? ring.light.orbit.tiltRad : 0.25;
    const tilt = Number.isFinite(rawTilt) ? rawTilt : 0.25;
    const ct = Math.cos(tilt);
    const st = Math.sin(tilt);
    outPos[0] = orbitDist * Math.cos(orbitPhase) + rLocal * c;
    outPos[1] = safeU * ct - rLocal * s * st;
    outPos[2] = orbitDist * Math.sin(orbitPhase) + safeU * st + rLocal * s * ct;
  }

  if (ring.light.kind !== 'squares') return 0;
  const periodS =
    Number.isFinite(ring.light.plates.periodS) && ring.light.plates.periodS > 0
      ? Math.max(1, ring.light.plates.periodS)
      : 1;
  const phase = Number.isFinite(ring.light.plates.phase) ? ring.light.plates.phase : 0;
  return floorMod(phase + (floorMod(safeTimeS, periodS) / periodS) * TWO_PI, TWO_PI);
}

function smootherstep01(t: number): number {
  const x = t <= 0 ? 0 : Math.min(t, 1);
  return x * x * x * (x * (x * 6 - 15) + 10);
}

function resolveOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | undefined,
): number {
  return normalizeSystemSpaceOptionBBandPairs(spec);
}

/**
 * Computes a safe arrival spawn on `spec`, projecting O'Neill Option B cylinders (`bands: 6` & `3`)
 * squarely onto Land Strip 1 center so Builders' Gate jumps never land on glass window edges.
 */
export function computeSafeInterRingSpawn(spec: RingSpec): RingPos {
  const pairs = resolveOptionBBandPairs(spec);
  if (pairs <= 0 || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) {
    return { ts0: 0, s: 10, u: 0, h: 10 };
  }
  const absS = floorMod((0.25 / pairs) * spec.circumferenceM, spec.circumferenceM);
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const s = absS - ts0 * TILE_BASE_M;
  return { ts0, s, u: 0, h: 10 };
}

function computeRingCenterAndAxisInto(
  ring: RingSpec,
  clockTimeS: number,
  outCenter: [number, number, number],
  outAxis: [number, number, number],
): void {
  if (ring.light.kind === 'squares') {
    outCenter[0] = 0;
    outCenter[1] = 0;
    outCenter[2] = 0;
    outAxis[0] = 0;
    outAxis[1] = 1;
    outAxis[2] = 0;
    return;
  }
  const orbitDist = starOrbitDistanceForRing(ring);
  const rawOrbitPhase =
    ring.light.kind === 'orbital' ? ring.light.orbit.phase : ring.light.artificial.phase;
  const orbitPhase = Number.isFinite(rawOrbitPhase) ? rawOrbitPhase : 0;
  const rawTilt = ring.light.kind === 'orbital' ? ring.light.orbit.tiltRad : 0.25;
  const tilt = Number.isFinite(rawTilt) ? rawTilt : 0.25;
  void clockTimeS;
  outCenter[0] = orbitDist * Math.cos(orbitPhase);
  outCenter[1] = 0;
  outCenter[2] = orbitDist * Math.sin(orbitPhase);
  outAxis[0] = 0;
  outAxis[1] = Math.cos(tilt);
  outAxis[2] = Math.sin(tilt);
}

function computeStarVelInto(
  ring: RingSpec,
  pos: Readonly<RingPos>,
  clockTimeS: number,
  outVel: [number, number, number],
): void {
  const safeTimeS = Number.isFinite(clockTimeS) ? clockTimeS : 0;
  const rotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 1;
  const ringPhaseRad = floorMod((floorMod(safeTimeS, rotS) / rotS) * TWO_PI, TWO_PI);
  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const safeTs0 = Number.isFinite(pos?.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos?.s) ? pos.s : 0;
  const safeH = Number.isFinite(pos?.h) ? pos.h : 0;
  const wrappedAbsS = wrapRingAbsS(safeTs0, safeS, circ);
  const theta = ringPhaseRad + (wrappedAbsS / circ) * TWO_PI;
  const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const rLocal = Math.max(1, safeRadiusM - safeH);
  const spinMps = Number.isFinite(ring.spinMps) ? ring.spinMps : 0;
  // Launch rails impart at least full ring floor spin velocity (`ring.spinMps`) on departure.
  const speed = Math.max(spinMps, (rLocal / safeRadiusM) * spinMps);
  const c = Math.cos(theta);
  const s = Math.sin(theta);

  if (ring.light.kind === 'squares') {
    outVel[0] = -s * speed;
    outVel[1] = 0;
    outVel[2] = c * speed;
  } else {
    const rawTilt = ring.light.kind === 'orbital' ? ring.light.orbit.tiltRad : 0.25;
    const tilt = Number.isFinite(rawTilt) ? rawTilt : 0.25;
    outVel[0] = -s * speed;
    outVel[1] = -c * Math.sin(tilt) * speed;
    outVel[2] = c * Math.cos(tilt) * speed;
  }
}

function computeOrbitalBasisInto(
  shipPos: readonly [number, number, number],
  center: readonly [number, number, number],
  axis: readonly [number, number, number],
  yawRad: number,
  pitchRad: number,
  outFwd: [number, number, number],
  outRight: [number, number, number],
  outUp: [number, number, number],
): void {
  let fx = center[0] - shipPos[0];
  let fy = center[1] - shipPos[1];
  let fz = center[2] - shipPos[2];
  const fLen = Math.hypot(fx, fy, fz);
  if (fLen > 1e-6) {
    fx /= fLen;
    fy /= fLen;
    fz /= fLen;
  } else {
    fx = -1;
    fy = 0;
    fz = 0;
  }

  let refUx = axis[0];
  let refUy = axis[1];
  let refUz = axis[2];
  if (Math.abs(fx * refUx + fy * refUy + fz * refUz) > 0.99) {
    refUx = Math.abs(fx) < 0.9 ? 1 : 0;
    refUy = 0;
    refUz = Math.abs(fx) < 0.9 ? 0 : 1;
  }

  let rx = fy * refUz - fz * refUy;
  let ry = fz * refUx - fx * refUz;
  let rz = fx * refUy - fy * refUx;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  rx /= rLen;
  ry /= rLen;
  rz /= rLen;

  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const yaw = Number.isFinite(yawRad) ? yawRad : 0;
  const pitch = Math.max(-1.45, Math.min(1.45, Number.isFinite(pitchRad) ? pitchRad : 0));
  const cyaw = Math.cos(yaw);
  const syaw = Math.sin(yaw);
  const cpitch = Math.cos(pitch);
  const spitch = Math.sin(pitch);

  const yFx = cyaw * fx + syaw * rx;
  const yFy = cyaw * fy + syaw * ry;
  const yFz = cyaw * fz + syaw * rz;

  const yRx = -syaw * fx + cyaw * rx;
  const yRy = -syaw * fy + cyaw * ry;
  const yRz = -syaw * fz + cyaw * rz;

  let outFx = cpitch * yFx + spitch * ux;
  let outFy = cpitch * yFy + spitch * uy;
  let outFz = cpitch * yFz + spitch * uz;
  const outFLen = Math.hypot(outFx, outFy, outFz) || 1;
  outFx /= outFLen;
  outFy /= outFLen;
  outFz /= outFLen;

  const outUx = yRy * outFz - yRz * outFy;
  const outUy = yRz * outFx - yRx * outFz;
  const outUz = yRx * outFy - yRy * outFx;
  const outULen = Math.hypot(outUx, outUy, outUz) || 1;

  outFwd[0] = outFx;
  outFwd[1] = outFy;
  outFwd[2] = outFz;
  outRight[0] = yRx;
  outRight[1] = yRy;
  outRight[2] = yRz;
  outUp[0] = outUx / outULen;
  outUp[1] = outUy / outULen;
  outUp[2] = outUz / outULen;
}

/**
 * Guards `Shift+U` cleanly against non-Shift `KeyU` (reserved for sky-arch beacons),
 * other modifiers, repeat events, open modal dialogs, editable fields, and `.aw-clean`.
 */
export function shouldIgnoreSystemSpaceHotkey(
  e: Pick<
    KeyboardEvent,
    'defaultPrevented' | 'repeat' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'target'
  > & { readonly isComposing?: boolean; readonly keyCode?: number },
  doc: Pick<Document, 'activeElement' | 'documentElement' | 'querySelector'> & {
    readonly body?: Pick<HTMLElement, 'classList'> | null;
  },
): boolean {
  if (!e || typeof e !== 'object') return true;
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (!e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return true;
  if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc?.activeElement)) return true;
  if (hasOpenModalDialog(doc as Document)) return true;
  if (doc?.documentElement?.classList?.contains?.('aw-clean')) return true;
  if (doc?.body?.classList?.contains?.('aw-clean')) return true;
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures on stub documents.
    }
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
  const safeNowMs = (): number => {
    try {
      const t = nowMs();
      return typeof t === 'number' && Number.isFinite(t) ? t : Number.NaN;
    } catch {
      return Number.NaN;
    }
  };
  const renderSender: SystemSpaceSender | null = opts.renderPort
    ? createSystemSpaceSender(opts.renderPort)
    : null;
  const store = new DiscoveredUniverseStore(
    opts.storage !== undefined ? opts.storage : defaultStorage(),
  );

  let activeSpec: RingSpec | undefined = app.spec;
  let activeRingKey = safeRingKey(activeSpec);
  let stopped = false;
  let dialogOpen = false;
  let mode: UniverseFlightMode = 'on-ring';
  let preLaunchMode: 'walk' | 'fly' | null = null;
  let phaseElapsedS = 0;
  let activePort: RimLaunchPort | null = null;
  let ports: readonly RimLaunchPort[] = safeRimPorts(activeSpec);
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
  const orbitalPosM: [number, number, number] = [0, 0, 0];
  const orbitalVelMps: [number, number, number] = [0, 0, 0];
  const returnStartPosM: [number, number, number] = [0, 0, 0];
  const portStarPosM: [number, number, number] = [0, 0, 0];
  const portStarVelMps: [number, number, number] = [0, 0, 0];
  const ringCenterM: [number, number, number] = [0, 0, 0];
  const ringAxisDir: [number, number, number] = [0, 1, 0];
  const camForward: [number, number, number] = [-1, 0, 0];
  const camRight: [number, number, number] = [0, 0, 1];
  const camUp: [number, number, number] = [0, 1, 0];
  const orbitalControls = {
    forward: 0,
    strafe: 0,
    up: 0,
    yawRate: 0,
    pitchRate: 0,
    boost: false,
    brake: false,
    matchRingSpin: false,
  };
  const heldOrbitalKeys = new Set<string>();
  let orbitalLookYaw = 0;
  let orbitalLookPitch = 0;
  let hasOrbitalStarState = false;
  const nearestOut: NearestRimPortOut = { port: null, distM: Number.POSITIVE_INFINITY };
  let shadowPhaseRad = 0;
  let launchArcProgress = 0;
  let blendAlpha = 0;
  let lastDistToPortM = 0;
  let lastRelSpeedMps = 0;
  let lastSpinMatched = true;
  let lastGateNearby = false;
  let craftEnvelope: SystemSpaceCraftEnvelopeSnapshot | null = null;
  let hasV3Style = false;
  let v3StripEl: HTMLElement | null = null;
  let v3BadgeEl: HTMLElement | null = null;
  let v3MetaEl: HTMLElement | null = null;
  let v3DetailEl: HTMLElement | null = null;

  function computeJumpSequence(): SystemSpaceJumpSequenceStatus {
    return evaluateSystemSpaceJumpSequence({
      spec: activeSpec,
      mode,
      launchArcProgress,
      gateNearby: lastGateNearby,
      nearestPortDistM: lastDistToPortM,
      spinMatched: lastSpinMatched,
      envelope: craftEnvelope,
    });
  }

  function syncV3DialogStrip(seq: SystemSpaceJumpSequenceStatus): void {
    if (stopped || !doc || typeof doc.querySelector !== 'function') return;
    let dialogNode: HTMLElement | null = null;
    try {
      dialogNode = doc.querySelector('dialog.aw-uchart-dialog') as HTMLElement | null;
    } catch {
      return;
    }
    if (!dialogNode || typeof dialogNode.appendChild !== 'function') return;
    if (!v3StripEl && typeof doc.createElement === 'function') {
      if (!hasV3Style) hasV3Style = acquireV3Styles(doc);
      const strip = doc.createElement('section');
      strip.className = 'aw-ss-v3-strip';
      strip.dataset.ssTelemetry = 'true';
      strip.setAttribute('aria-label', 'Orbital Handoff & Exterior Telemetry');
      const head = doc.createElement('div');
      head.className = 'aw-ss-v3-head';
      const badge = doc.createElement('span');
      badge.className = 'aw-ss-v3-badge';
      badge.dataset.ssBadge = 'true';
      const meta = doc.createElement('span');
      meta.className = 'aw-ss-v3-meta';
      meta.dataset.ssMeta = 'true';
      head.append(badge, meta);
      const detail = doc.createElement('div');
      detail.className = 'aw-ss-v3-detail';
      detail.dataset.ssDetail = 'true';
      strip.append(head, detail);
      dialogNode.appendChild(strip);
      v3StripEl = strip;
      v3BadgeEl = badge;
      v3MetaEl = meta;
      v3DetailEl = detail;
    } else if (v3StripEl && v3StripEl.parentNode !== dialogNode) {
      dialogNode.appendChild(v3StripEl);
    }
    if (!v3StripEl) return;
    v3StripEl.hidden = !seq.visible;
    if (v3BadgeEl) {
      v3BadgeEl.dataset.state = seq.badgeState;
      v3BadgeEl.textContent = seq.badgeLabel;
    }
    if (v3MetaEl) {
      v3MetaEl.textContent = seq.metaLabel;
    }
    if (v3DetailEl) {
      v3DetailEl.dataset.warn = seq.badgeState === 'warn' ? 'true' : 'false';
      v3DetailEl.textContent = seq.detailLabel;
    }
  }

  function clearOrbitalControls(): void {
    orbitalControls.forward = 0;
    orbitalControls.strafe = 0;
    orbitalControls.up = 0;
    orbitalControls.yawRate = 0;
    orbitalControls.pitchRate = 0;
    orbitalControls.boost = false;
    orbitalControls.brake = false;
    orbitalControls.matchRingSpin = false;
    heldOrbitalKeys.clear();
  }

  function syncKeyboardOrbitalControls(): void {
    if (heldOrbitalKeys.size === 0) return;
    orbitalControls.forward =
      (heldOrbitalKeys.has('KeyW') ? 1 : 0) - (heldOrbitalKeys.has('KeyS') ? 1 : 0);
    orbitalControls.strafe =
      (heldOrbitalKeys.has('KeyD') ? 1 : 0) - (heldOrbitalKeys.has('KeyA') ? 1 : 0);
    orbitalControls.up =
      (heldOrbitalKeys.has('Space') ? 1 : 0) - (heldOrbitalKeys.has('KeyC') ? 1 : 0);
    orbitalControls.yawRate =
      (heldOrbitalKeys.has('ArrowRight') ? 1 : 0) - (heldOrbitalKeys.has('ArrowLeft') ? 1 : 0);
    orbitalControls.pitchRate =
      (heldOrbitalKeys.has('ArrowUp') ? 1 : 0) - (heldOrbitalKeys.has('ArrowDown') ? 1 : 0);
    orbitalControls.boost = heldOrbitalKeys.has('ShiftLeft') || heldOrbitalKeys.has('ShiftRight');
    orbitalControls.brake = heldOrbitalKeys.has('KeyX');
    orbitalControls.matchRingSpin = heldOrbitalKeys.has('KeyM');
  }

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
    computeRingCenterAndAxisInto(activeSpec, timeS, ringCenterM, ringAxisDir);
    if (hasOrbitalStarState && (mode === 'whole-ring-reveal' || mode === 'system-space')) {
      camStarPosM[0] = orbitalPosM[0];
      camStarPosM[1] = orbitalPosM[1];
      camStarPosM[2] = orbitalPosM[2];
    }
    computeOrbitalBasisInto(
      camStarPosM,
      ringCenterM,
      ringAxisDir,
      orbitalLookYaw,
      orbitalLookPitch,
      camForward,
      camRight,
      camUp,
    );

    try {
      nearestRimPortInto(activeSpec, pos, nearestOut);
    } catch {
      nearestOut.port = null;
      nearestOut.distM = Number.POSITIVE_INFINITY;
    }
    const nearest = nearestOut.port;
    const nearestDistM = nearestOut.distM;
    const targetPort = activePort ?? nearest ?? ports[0] ?? null;
    if (targetPort) {
      computeStarPosInto(activeSpec, targetPort.pos, timeS, portStarPosM);
      computeStarVelInto(activeSpec, targetPort.pos, timeS, portStarVelMps);
      lastDistToPortM = Math.hypot(
        camStarPosM[0] - portStarPosM[0],
        camStarPosM[1] - portStarPosM[1],
        camStarPosM[2] - portStarPosM[2],
      );
      lastRelSpeedMps = hasOrbitalStarState
        ? Math.hypot(
            orbitalVelMps[0] - portStarVelMps[0],
            orbitalVelMps[1] - portStarVelMps[1],
            orbitalVelMps[2] - portStarVelMps[2],
          )
        : 0;
      const tolMps = Math.max(50, Math.abs(activeSpec.spinMps) * 0.02);
      lastSpinMatched = lastRelSpeedMps <= tolMps;
    } else {
      lastDistToPortM = Number.POSITIVE_INFINITY;
      lastRelSpeedMps = 0;
      lastSpinMatched = false;
    }

    const starOrbitM = starOrbitDistanceForRing(activeSpec);
    const rimSpinKms =
      Number.isFinite(activeSpec.spinMps) && activeSpec.spinMps >= 0
        ? Math.round((activeSpec.spinMps / 1_000) * 10) / 10
        : 0;
    const liveOrbitalSpeedKms =
      hasOrbitalStarState && mode === 'whole-ring-reveal'
        ? Math.round(
            (Math.hypot(orbitalVelMps[0], orbitalVelMps[1], orbitalVelMps[2]) / 1_000) * 10,
          ) / 10
        : rimSpinKms;
    const speedKms = mode === 'on-ring' ? 0 : liveOrbitalSpeedKms;
    const starRangeAu = Math.round((starOrbitM / SYSTEM_SPACE_AU_M) * 100) / 100;
    const gateNearby =
      Boolean(nearest?.hasBuildersGate) &&
      (mode !== 'on-ring' || nearestDistM <= 50_000 || activeSpec.condition === 'pristine');
    lastGateNearby = gateNearby || mode !== 'on-ring';

    const gateAngles: number[] = [];
    for (let i = 0; i < ports.length && gateAngles.length < 4; i++) {
      const p = ports[i];
      if (p?.hasBuildersGate) gateAngles.push(p.sNorm * TWO_PI);
    }

    const jumpSeq = computeJumpSequence();
    syncV3DialogStrip(jumpSeq);

    const mirrorDeploy = jumpSeq.oneill.mirrorDeploy;
    const renderSnap: SystemSpaceRenderSnapshot = {
      active: mode !== 'on-ring',
      blendAlpha,
      camStarPosM: [camStarPosM[0], camStarPosM[1], camStarPosM[2]],
      camForward: [camForward[0], camForward[1], camForward[2]],
      camRight: [camRight[0], camRight[1], camRight[2]],
      camUp: [camUp[0], camUp[1], camUp[2]],
      ringPos: pos,
      launchArcProgress,
      gateAnglesRad: gateAngles,
      shadowPhaseRad,
      mirrorDeploy,
      orbitalHandoffReady: jumpSeq.orbitalHandoffReady,
      ...(jumpSeq.craftRegime ? { craftRegime: jumpSeq.craftRegime } : {}),
      plumeClimbPhase: jumpSeq.plumePhase,
      gateApproach01: jumpSeq.gateApproach01,
      oneillBandPairs: jumpSeq.oneill.bandPairs,
      mirrorBankDeg: jumpSeq.oneill.mirrorBankDeg,
      axialZeroGRadiusM: jumpSeq.oneill.axialZeroGRadiusM,
    };
    safeCall(() => opts.onRenderSnapshot?.(renderSnap));
    renderSender?.send(activeRingKey, renderSnap, isReducedMotion());
    safeDispatchEvent(doc, SYSTEM_SPACE_RENDER_EVENT, renderSnap);

    const effectiveStatusMessage =
      mode === 'on-ring' && statusMessage === 'Ready at rim gate' && jumpSeq.orbitalHandoffReady
        ? 'Orbital Handoff ready — launch from Rim Port for System Space'
        : statusMessage;

    const detail: UniverseChartPanelDetail = {
      active: true,
      ...(openDialogOverride !== undefined ? { openDialog: openDialogOverride } : {}),
      mode,
      speedKms,
      starRangeAu,
      rimSpinKms,
      currentSystemId: activeSpec.name,
      currentSystemName: activeSpec.name,
      hasJumpDrive: true,
      gateNearby: lastGateNearby,
      systems: store.list(),
      statusMessage: effectiveStatusMessage,
    };
    safeDispatchEvent(doc, UNIVERSE_CHART_EVENT, detail);
    return detail;
  }

  function restorePreLaunchMode(): void {
    if (preLaunchMode === null) return;
    const target = preLaunchMode;
    preLaunchMode = null;
    app.sim?.send({ v: PROTOCOL_VERSION, type: 'setMode', mode: target });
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
      restorePreLaunchMode();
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
      const isClosedCylinder = activeSpec.ends === 'caps';
      const axialLift = isClosedCylinder
        ? sideSign * Math.max(2_500, activeSpec.widthM * 0.35) * smooth
        : sideSign * Math.max(12_000, activeSpec.widthM * 0.25) * smooth;
      const radialOut = isClosedCylinder
        ? Math.max(2_500, activeSpec.radiusM * 1.8) * smooth
        : Math.max(25_000, activeSpec.radiusM * 0.12) * smooth;
      const launchPos: RingPos = {
        ts0: port.pos.ts0,
        s: port.pos.s,
        u: port.pos.u + axialLift,
        h: port.pos.h - radialOut,
      };
      app.sim?.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: launchPos,
        look: [0, -0.35 * smooth],
      });
      if (t >= 1) {
        const { timeS } = readPose();
        computeStarPosInto(activeSpec, launchPos, timeS, orbitalPosM);
        computeStarVelInto(activeSpec, port.pos, timeS, orbitalVelMps);
        hasOrbitalStarState = true;
        orbitalLookYaw = 0;
        orbitalLookPitch = -0.18;
        mode = 'whole-ring-reveal';
        phaseElapsedS = 0;
        statusMessage = `Spin departure stabilized (${Math.round(activeSpec.spinMps / 1_000)} km/s) · WASD/Space/Shift to fly`;
        obs.event('web.system-space.reveal', { ring: activeSpec.name, portId: port.id });
      }
    } else if (mode === 'whole-ring-reveal') {
      currentSimTimeS += step;
      syncKeyboardOrbitalControls();
      computeRingCenterAndAxisInto(activeSpec, currentSimTimeS, ringCenterM, ringAxisDir);
      const dx = orbitalPosM[0] - ringCenterM[0];
      const dy = orbitalPosM[1] - ringCenterM[1];
      const dz = orbitalPosM[2] - ringCenterM[2];
      const dLen = Math.hypot(dx, dy, dz) || 1;
      const rHatX = dx / dLen;
      const rHatY = dy / dLen;
      const rHatZ = dz / dLen;
      const axX = ringAxisDir[0];
      const axY = ringAxisDir[1];
      const axZ = ringAxisDir[2];
      let tHatX = axY * rHatZ - axZ * rHatY;
      let tHatY = axZ * rHatX - axX * rHatZ;
      let tHatZ = axX * rHatY - axY * rHatX;
      const tLen = Math.hypot(tHatX, tHatY, tHatZ) || 1;
      tHatX /= tLen;
      tHatY /= tLen;
      tHatZ /= tLen;

      const safeSpinMps = Number.isFinite(activeSpec.spinMps) ? activeSpec.spinMps : 0;
      const safeRadiusM =
        Number.isFinite(activeSpec.radiusM) && activeSpec.radiusM > 0 ? activeSpec.radiusM : 1;
      const accelMps2 =
        Math.max(Math.abs(safeSpinMps) * 0.25, safeRadiusM * 0.04) *
        (orbitalControls.boost ? 4 : 1);

      if (
        orbitalControls.forward !== 0 ||
        orbitalControls.strafe !== 0 ||
        orbitalControls.up !== 0
      ) {
        orbitalVelMps[0] +=
          (orbitalControls.forward * tHatX +
            orbitalControls.strafe * rHatX +
            orbitalControls.up * axX) *
          accelMps2 *
          step;
        orbitalVelMps[1] +=
          (orbitalControls.forward * tHatY +
            orbitalControls.strafe * rHatY +
            orbitalControls.up * axY) *
          accelMps2 *
          step;
        orbitalVelMps[2] +=
          (orbitalControls.forward * tHatZ +
            orbitalControls.strafe * rHatZ +
            orbitalControls.up * axZ) *
          accelMps2 *
          step;
      }

      if (orbitalControls.brake) {
        const damp = Math.exp(-3.5 * step);
        orbitalVelMps[0] *= damp;
        orbitalVelMps[1] *= damp;
        orbitalVelMps[2] *= damp;
      }

      if (orbitalControls.matchRingSpin) {
        computeStarVelInto(activeSpec, port.pos, currentSimTimeS, portStarVelMps);
        const blend = 1 - Math.exp(-4.0 * step);
        orbitalVelMps[0] += (portStarVelMps[0] - orbitalVelMps[0]) * blend;
        orbitalVelMps[1] += (portStarVelMps[1] - orbitalVelMps[1]) * blend;
        orbitalVelMps[2] += (portStarVelMps[2] - orbitalVelMps[2]) * blend;
      }

      orbitalPosM[0] += orbitalVelMps[0] * step;
      orbitalPosM[1] += orbitalVelMps[1] * step;
      orbitalPosM[2] += orbitalVelMps[2] * step;

      if (orbitalControls.yawRate !== 0) {
        orbitalLookYaw = floorMod(orbitalLookYaw + orbitalControls.yawRate * 1.1 * step, TWO_PI);
      }
      if (orbitalControls.pitchRate !== 0) {
        orbitalLookPitch = Math.max(
          -1.4,
          Math.min(1.4, orbitalLookPitch + orbitalControls.pitchRate * 0.9 * step),
        );
      }
      blendAlpha = 1;
      launchArcProgress = 1;
    } else if (mode === 'system-space') {
      const t = Math.min(1, phaseElapsedS / SYSTEM_SPACE_RETURN_DURATION_S);
      const smooth = smootherstep01(t);
      launchArcProgress = 1 - smooth;
      blendAlpha = 1 - smooth;
      if (hasOrbitalStarState) {
        const { timeS } = readPose();
        computeStarPosInto(activeSpec, port.dockPos, timeS, portStarPosM);
        computeStarVelInto(activeSpec, port.dockPos, timeS, portStarVelMps);
        orbitalPosM[0] = returnStartPosM[0] + (portStarPosM[0] - returnStartPosM[0]) * smooth;
        orbitalPosM[1] = returnStartPosM[1] + (portStarPosM[1] - returnStartPosM[1]) * smooth;
        orbitalPosM[2] = returnStartPosM[2] + (portStarPosM[2] - returnStartPosM[2]) * smooth;
        orbitalVelMps[0] += (portStarVelMps[0] - orbitalVelMps[0]) * smooth;
        orbitalVelMps[1] += (portStarVelMps[1] - orbitalVelMps[1]) * smooth;
        orbitalVelMps[2] += (portStarVelMps[2] - orbitalVelMps[2]) * smooth;
      }
      if (t >= 1) {
        mode = 'on-ring';
        phaseElapsedS = 0;
        blendAlpha = 0;
        launchArcProgress = 0;
        hasOrbitalStarState = false;
        clearOrbitalControls();
        app.sim?.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: { ...port.dockPos },
          look: [0, 0],
        });
        restorePreLaunchMode();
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
    const initialNow = safeNowMs();
    lastFrameMs = Number.isFinite(initialNow) ? initialNow : 0;
    const tick = (): void => {
      if (
        stopped ||
        (mode !== 'rim-launch' && mode !== 'whole-ring-reveal' && mode !== 'system-space')
      ) {
        rafId = 0;
        return;
      }
      const now = safeNowMs();
      let dt = SYSTEM_SPACE_STEP_S;
      if (Number.isFinite(now)) {
        if (Number.isFinite(lastFrameMs) && now > lastFrameMs) {
          dt = Math.max(0.001, (now - lastFrameMs) * 0.001);
        }
        lastFrameMs = now;
      }
      stepFlight(dt);
      if (mode === 'rim-launch' || mode === 'whole-ring-reveal' || mode === 'system-space') {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };
    rafId = requestAnimationFrame(tick);
  }

  function findPortById(portId: string | undefined): RimLaunchPort | null {
    if (!portId) return null;
    for (let i = 0; i < ports.length; i++) {
      const p = ports[i];
      if (p && p.id === portId) return p;
    }
    return null;
  }

  function selectPort(portId: string): boolean {
    if (stopped || !activeSpec) return false;
    const found = findPortById(portId);
    if (!found) return false;
    activePort = found;
    statusMessage = `Targeted ${found.name}`;
    emitUi();
    return true;
  }

  function launchFromRimPort(portId?: string): boolean {
    if (stopped || !activeSpec) return false;
    const explicit = findPortById(portId);
    let chosen: RimLaunchPort | null = explicit;
    if (!chosen) {
      const { pos } = readPose();
      try {
        nearestRimPortInto(activeSpec, pos, nearestOut);
      } catch {
        nearestOut.port = null;
      }
      chosen = nearestOut.port ?? ports[0] ?? null;
    }
    activePort = chosen;
    if (!activePort) return false;
    if (mode === 'on-ring' && preLaunchMode === null) {
      const curMode = app.readCurrentView?.()?.mode;
      preLaunchMode = curMode === 'fly' ? 'fly' : 'walk';
    }
    clearOrbitalControls();
    hasOrbitalStarState = false;
    orbitalLookYaw = 0;
    orbitalLookPitch = 0;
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

  function returnToRimPort(portId?: string): boolean {
    if (stopped || !activeSpec || mode === 'on-ring') return false;
    const chosen = findPortById(portId) ?? activePort ?? ports[0] ?? null;
    if (!chosen) return false;
    activePort = chosen;
    clearOrbitalControls();
    if (hasOrbitalStarState) {
      returnStartPosM[0] = orbitalPosM[0];
      returnStartPosM[1] = orbitalPosM[1];
      returnStartPosM[2] = orbitalPosM[2];
    }
    mode = 'system-space';
    phaseElapsedS = 0;
    statusMessage = `Matching rim velocity for return to ${activePort.name}`;
    obs.event('web.system-space.return', { portId: activePort.id });
    audioBridge.sync({ mode, phaseProgress: 0, spec: activeSpec });
    startLoop();
    emitUi();
    return true;
  }

  function setOrbitalControls(patch: Partial<SystemSpaceOrbitalInput>): void {
    if (stopped) return;
    if (patch.forward !== undefined && Number.isFinite(patch.forward)) {
      orbitalControls.forward = Math.max(-1, Math.min(1, patch.forward));
    }
    if (patch.strafe !== undefined && Number.isFinite(patch.strafe)) {
      orbitalControls.strafe = Math.max(-1, Math.min(1, patch.strafe));
    }
    if (patch.up !== undefined && Number.isFinite(patch.up)) {
      orbitalControls.up = Math.max(-1, Math.min(1, patch.up));
    }
    if (patch.yawRate !== undefined && Number.isFinite(patch.yawRate)) {
      orbitalControls.yawRate = Math.max(-1, Math.min(1, patch.yawRate));
    }
    if (patch.pitchRate !== undefined && Number.isFinite(patch.pitchRate)) {
      orbitalControls.pitchRate = Math.max(-1, Math.min(1, patch.pitchRate));
    }
    if (patch.boost !== undefined) orbitalControls.boost = Boolean(patch.boost);
    if (patch.brake !== undefined) orbitalControls.brake = Boolean(patch.brake);
    if (patch.matchRingSpin !== undefined) {
      orbitalControls.matchRingSpin = Boolean(patch.matchRingSpin);
    }
  }

  function getOrbitalTelemetry(): SystemSpaceOrbitalTelemetry {
    const port = activePort ?? ports[0] ?? null;
    const jumpSeq = computeJumpSequence();
    const speedKms =
      hasOrbitalStarState && mode === 'whole-ring-reveal'
        ? Math.round(
            (Math.hypot(orbitalVelMps[0], orbitalVelMps[1], orbitalVelMps[2]) / 1_000) * 10,
          ) / 10
        : mode === 'on-ring'
          ? 0
          : Math.round(((activeSpec?.spinMps ?? 0) / 1_000) * 10) / 10;
    return {
      active: mode !== 'on-ring',
      portId: port?.id ?? null,
      portName: port?.name ?? null,
      distanceToPortM: lastDistToPortM,
      relativeSpeedMps: lastRelSpeedMps,
      spinMatched: lastSpinMatched,
      speedKms,
      mirrorDeploy: jumpSeq.oneill.mirrorDeploy,
      oneillBandPairs: jumpSeq.oneill.bandPairs,
      mirrorBankDeg: jumpSeq.oneill.mirrorBankDeg,
      orbitalHandoffReady: jumpSeq.orbitalHandoffReady,
      gateApproach01: jumpSeq.gateApproach01,
      plumePhase: jumpSeq.plumePhase,
      shipStarPosM: [camStarPosM[0], camStarPosM[1], camStarPosM[2]],
      shipStarVelMps: [orbitalVelMps[0], orbitalVelMps[1], orbitalVelMps[2]],
      camForward: [camForward[0], camForward[1], camForward[2]],
      camRight: [camRight[0], camRight[1], camRight[2]],
      camUp: [camUp[0], camUp[1], camUp[2]],
    };
  }

  function jumpToSystem(systemId: string, method: 'gate' | 'jump-drive' = 'gate'): boolean {
    if (stopped || !activeSpec) return false;
    const entry = store.find(systemId);
    if (!entry) return false;

    let generated: ReturnType<typeof ringSpecFromName>;
    try {
      generated = ringSpecFromName(entry.id, { ringClass: entry.ringClass });
    } catch {
      return false;
    }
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
        spawn: computeSafeInterRingSpawn(generated.spec),
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        fromClass: activeSpec.ringClass,
        toClass: generated.spec.ringClass,
        keepView: false,
      };
      app.updateRing(nextUpdate);
    } else {
      stopLoop();
      clearOrbitalControls();
      hasOrbitalStarState = false;
      const prevRingKey = activeRingKey;
      if (prevRingKey) renderSender?.clear(prevRingKey);
      if (mode !== 'on-ring') restorePreLaunchMode();
      else preLaunchMode = null;
      activeSpec = generated.spec;
      activeRingKey = safeRingKey(activeSpec);
      ports = safeRimPorts(activeSpec);
      activePort = null;
      craftEnvelope = null;
      mode = 'on-ring';
      phaseElapsedS = 0;
      blendAlpha = 0;
      launchArcProgress = 0;
      audioBridge.onRingSwap(activeSpec);
    }
    dialogOpen = false;
    emitUi(false);
    return true;
  }

  const ORBITAL_FLIGHT_KEYS = new Set([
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

  const hasOtherOpenDialog = (self: unknown): boolean => {
    if (!doc || typeof doc.querySelectorAll !== 'function') return false;
    try {
      const dialogs = doc.querySelectorAll('dialog[open]');
      for (let i = 0; i < dialogs.length; i++) {
        if (dialogs[i] !== self) return true;
      }
    } catch {
      // Ignore stub document querySelectorAll errors.
    }
    return false;
  };

  const onKeyDownCapture = (e: KeyboardEvent): void => {
    if (stopped || !doc || e.code !== 'Escape') return;
    if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return;
    if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return;
    let domDialog: { open?: boolean; hasAttribute?: (name: string) => boolean } | null = null;
    try {
      domDialog =
        (doc.querySelector?.('dialog.aw-uchart-dialog') as
          | { open?: boolean; hasAttribute?: (name: string) => boolean }
          | null
          | undefined) ?? null;
    } catch {
      domDialog = null;
    }
    const isChartOpen = domDialog
      ? typeof domDialog.open === 'boolean'
        ? domDialog.open
        : Boolean(domDialog.hasAttribute?.('open'))
      : dialogOpen;
    if (!isChartOpen) return;
    if (hasOtherOpenDialog(domDialog)) return;
    e.preventDefault();
    e.stopPropagation();
    dialogOpen = false;
    emitUi(false);
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (e.code === SYSTEM_SPACE_TOGGLE_KEY) {
      if (shouldIgnoreSystemSpaceHotkey(e, doc)) return;
      e.preventDefault();
      const domDialog = doc.querySelector?.('dialog.aw-uchart-dialog') as
        | { open?: boolean; hasAttribute?: (name: string) => boolean }
        | null
        | undefined;
      if (domDialog) {
        const isOpen =
          typeof domDialog.open === 'boolean'
            ? domDialog.open
            : Boolean(domDialog.hasAttribute?.('open'));
        dialogOpen = !isOpen;
      } else {
        dialogOpen = !dialogOpen;
      }
      emitUi(dialogOpen);
      return;
    }
    if (mode !== 'whole-ring-reveal' || !ORBITAL_FLIGHT_KEYS.has(e.code)) return;
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableKeyTarget(e.target) || isEditableKeyTarget(doc.activeElement)) return;
    if (hasOpenModalDialog(doc)) return;
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return;
    if (doc.body?.classList?.contains?.('aw-clean')) return;
    heldOrbitalKeys.add(e.code);
    syncKeyboardOrbitalControls();
  };

  const seenEnvelopeEvents = new WeakSet<Event>();
  const onCraftEnvelopeEvent = (ev: Event): void => {
    if (stopped || seenEnvelopeEvents.has(ev)) return;
    seenEnvelopeEvents.add(ev);
    const snap = sanitizeSystemSpaceCraftEnvelope((ev as CustomEvent<unknown>).detail);
    if (!snap) return;
    craftEnvelope = snap;
    emitUi();
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    if (stopped || !heldOrbitalKeys.has(e.code)) return;
    heldOrbitalKeys.delete(e.code);
    if (heldOrbitalKeys.size === 0) {
      clearOrbitalControls();
    } else {
      syncKeyboardOrbitalControls();
    }
  };

  const onBlur = (): void => {
    if (stopped) return;
    clearOrbitalControls();
  };

  const onReady = (): void => {
    if (stopped) return;
    emitUi(dialogOpen ? true : undefined);
  };

  const onAction = (ev: Event): void => {
    if (stopped) return;
    const rawDetail = (ev as CustomEvent<unknown>).detail;
    if (!rawDetail || typeof rawDetail !== 'object' || Array.isArray(rawDetail)) return;
    const d = rawDetail as Record<string, unknown>;
    const action = Object.hasOwn(d, 'action') ? d.action : undefined;
    if (action === 'launch-rim-port') {
      launchFromRimPort();
    } else if (action === 'return-rim-port') {
      returnToRimPort();
    } else if (action === 'select-system') {
      const systemId = Object.hasOwn(d, 'systemId') ? d.systemId : undefined;
      if (typeof systemId === 'string') {
        const target = store.find(systemId);
        if (target) {
          statusMessage = `Selected ${target.name} (${target.ringClass})`;
          emitUi();
        }
      }
    } else if (action === 'jump-system') {
      const systemId = Object.hasOwn(d, 'systemId') ? d.systemId : undefined;
      if (typeof systemId === 'string') {
        const rawMethod = Object.hasOwn(d, 'method') ? d.method : undefined;
        const method = rawMethod === 'jump-drive' ? 'jump-drive' : 'gate';
        jumpToSystem(systemId, method);
      }
    }
  };

  const offRingChange = app.onRingChange?.((next: AppRingUpdate) => {
    if (stopped || !next || typeof next !== 'object') return;
    stopLoop();
    const prevRingKey = activeRingKey;
    const wasInFlight = mode !== 'on-ring';
    if (prevRingKey) renderSender?.clear(prevRingKey);
    mode = 'on-ring';
    phaseElapsedS = 0;
    blendAlpha = 0;
    launchArcProgress = 0;
    hasOrbitalStarState = false;
    clearOrbitalControls();
    activePort = null;
    craftEnvelope = null;
    if (wasInFlight && next.mode === undefined) {
      restorePreLaunchMode();
    } else {
      preLaunchMode = null;
    }
    activeSpec = next.spec;
    if (!activeSpec) {
      activeRingKey = '';
      ports = [];
      statusMessage = 'Ready at rim gate';
      safeDispatchEvent(doc, UNIVERSE_CHART_EVENT, { active: false, openDialog: false });
      safeDispatchEvent(doc, SYSTEM_SPACE_RENDER_EVENT, { active: false });
      return;
    }
    activeRingKey = safeRingKey(activeSpec);
    ports = safeRimPorts(activeSpec);
    store.registerRing(activeSpec);
    audioBridge.onRingSwap(activeSpec);
    statusMessage = `Arrived at ${activeSpec.name}`;
    emitUi();
  });

  win?.addEventListener('keydown', onKeyDownCapture, true);
  win?.addEventListener('keydown', onKeyDown);
  win?.addEventListener('keyup', onKeyUp);
  win?.addEventListener('blur', onBlur);
  doc?.addEventListener(UNIVERSE_CHART_READY_EVENT, onReady);
  doc?.addEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction);
  doc?.addEventListener(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent, { passive: true });
  win?.addEventListener(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent, { passive: true });

  const pollMs =
    opts.pollMs === 0
      ? 0
      : typeof opts.pollMs === 'number' && Number.isFinite(opts.pollMs) && opts.pollMs > 0
        ? Math.max(16, Math.min(60_000, opts.pollMs))
        : SYSTEM_SPACE_POLL_MS;
  const pollTimer =
    pollMs > 0
      ? setInterval(() => {
          if (stopped) return;
          if (mode === 'rim-launch' || mode === 'whole-ring-reveal' || mode === 'system-space') {
            if (!rafId) stepFlight(SYSTEM_SPACE_STEP_S);
          } else {
            emitUi();
          }
        }, pollMs)
      : null;

  emitUi();

  return {
    get mode() {
      return mode;
    },
    get dialogOpen() {
      return dialogOpen;
    },
    get craftEnvelope() {
      return craftEnvelope;
    },
    toggleDialog(open?: boolean) {
      if (stopped) return;
      dialogOpen = open ?? !dialogOpen;
      emitUi(dialogOpen);
    },
    launchFromRimPort,
    returnToRimPort,
    selectPort,
    setOrbitalControls,
    getOrbitalTelemetry,
    getJumpSequenceStatus: computeJumpSequence,
    jumpToSystem,
    sampleNow: () => emitUi(),
    stepFlight,
    stop() {
      if (stopped) return;
      stopped = true;
      safeCall(stopLoop);
      clearOrbitalControls();
      hasOrbitalStarState = false;
      craftEnvelope = null;
      if (pollTimer !== null) safeCall(() => clearInterval(pollTimer));
      safeCall(offRingChange);
      safeCall(() => win?.removeEventListener('keydown', onKeyDownCapture, true));
      safeCall(() => win?.removeEventListener('keydown', onKeyDown));
      safeCall(() => win?.removeEventListener('keyup', onKeyUp));
      safeCall(() => win?.removeEventListener('blur', onBlur));
      safeCall(() => doc?.removeEventListener(UNIVERSE_CHART_READY_EVENT, onReady));
      safeCall(() => doc?.removeEventListener(UNIVERSE_CHART_ACTION_EVENT, onAction));
      safeCall(() =>
        doc?.removeEventListener(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent),
      );
      safeCall(() =>
        win?.removeEventListener(SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT, onCraftEnvelopeEvent),
      );
      if (v3StripEl) {
        safeCall(() => v3StripEl?.remove());
        v3StripEl = null;
        v3BadgeEl = null;
        v3MetaEl = null;
        v3DetailEl = null;
      }
      if (hasV3Style) {
        hasV3Style = false;
        releaseV3Styles(doc);
      }
      if (mode !== 'on-ring') {
        safeCall(restorePreLaunchMode);
      } else {
        preLaunchMode = null;
      }
      mode = 'on-ring';
      activePort = null;
      safeCall(() => renderSender?.clear(activeRingKey));
      safeCall(() => renderSender?.close());
      safeCall(() => audioBridge.stop());
      safeDispatchEvent(doc, UNIVERSE_CHART_EVENT, { active: false });
      safeDispatchEvent(doc, SYSTEM_SPACE_RENDER_EVENT, { active: false });
    },
  };
}
