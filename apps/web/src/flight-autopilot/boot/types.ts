import type { RingSpec } from '@arcward/core';
import type { FlightAutopilotHeightSampler } from '@arcward/sim';
import { isCleanViewActive } from '../../keyboard-guards.ts';
import type {
  createFlightAutopilotSession,
  FlightAutopilotAltitudePresetId,
  FlightAutopilotCraftEnvelopeSnapshot,
  FlightAutopilotHeadingSnapId,
  FlightAutopilotPose,
  FlightAutopilotPresetId,
  FlightAutopilotTelemetry,
  FlightAutopilotYieldReason,
} from '../model.ts';

export const NO_ACTIVE_DOC = {} as Document;

/** Returns true when any Clean View class (`html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`) is active. */
export function isFlightAutopilotCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore minimal test Document mocks.
  }
  return isCleanViewActive(doc);
}

export interface FlightAutopilotController {
  readonly open: boolean;
  readonly active: boolean;
  readonly preset: FlightAutopilotPresetId;
  readonly altitudePreset: FlightAutopilotAltitudePresetId | null;
  readonly headingSnap: FlightAutopilotHeadingSnapId | null;
  readonly stayOnLandStrip: boolean;
  readonly contourFollow: boolean;
  readonly contourTargetAglM: number;
  readonly circuitLoop: boolean;
  readonly craftEnvelope: FlightAutopilotCraftEnvelopeSnapshot | null;
  setOpen(next: boolean): void;
  setPreset(preset: FlightAutopilotPresetId): void;
  setAltitudePreset(id: FlightAutopilotAltitudePresetId): number;
  snapHeading(id: FlightAutopilotHeadingSnapId): void;
  setStayOnLandStrip(next: boolean): void;
  setContourFollow(next: boolean): void;
  setContourTargetAgl(aglM: number): number;
  startScenicCircuit(): void;
  startOrbitalClimb(): void;
  setCircuitLoop(next: boolean): void;
  getCircuitShareUrl(): string | null;
  copyCircuitLink(): Promise<boolean>;
  disengage(reason?: FlightAutopilotYieldReason): void;
  step(dtS?: number): FlightAutopilotPose | null;
  telemetry(): FlightAutopilotTelemetry;
  stop(): void;
}

export interface AttachFlightAutopilotOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly nowMs?: () => number;
  readonly reducedMotion?: boolean;
  readonly sampleHeightM?: FlightAutopilotHeightSampler;
  readonly autoStartLoop?: boolean;
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly baseHref?: string;
  readonly pathname?: string;
  readonly mountTrigger?: boolean;
}

export type FlightAutopilotSession = ReturnType<typeof createFlightAutopilotSession>;

export interface FlightAutopilotState {
  stopped: boolean;
  open: boolean;
  rafId: number | null;
  lastTickMs: number | null;
  copyResetTimer: ReturnType<typeof setTimeout> | null;
  activeSpec: RingSpec | undefined;
  cachedSamplerKey: string;
  cachedSampler: FlightAutopilotHeightSampler | null;
  samplerLoadingKey: string;
  lastAnnouncedStripKey: string;
  readonly session: FlightAutopilotSession;
}

export interface FlightAutopilotDomRefs {
  hostEl: HTMLDivElement | null;
  pillBtn: HTMLButtonElement | null;
  pillLabelEl: HTMLSpanElement | null;
  quickOffBtn: HTMLButtonElement | null;
  dialogEl: HTMLDialogElement | null;
  corridorEl: HTMLDivElement | null;
  stripBadgeEl: HTMLSpanElement | null;
  corridorLayoutEl: HTMLSpanElement | null;
  guardStatusEl: HTMLDivElement | null;
  envelopeEl: HTMLDivElement | null;
  envelopeBadgeEl: HTMLSpanElement | null;
  envelopeMetaEl: HTMLSpanElement | null;
  envelopeDetailEl: HTMLDivElement | null;
  stripRowEl: HTMLDivElement | null;
  stripSwitchBtn: HTMLButtonElement | null;
  contourSwitchBtn: HTMLButtonElement | null;
  contourBadgeEl: HTMLSpanElement | null;
  circuitStartBtn: HTMLButtonElement | null;
  circuitLoopSwitchBtn: HTMLButtonElement | null;
  circuitReadoutEl: HTMLDivElement | null;
  circuitCopyBtn: HTMLButtonElement | null;
  telemetryEl: HTMLDivElement | null;
  statusEl: HTMLParagraphElement | null;
  readonly modeButtons: Map<FlightAutopilotPresetId, HTMLButtonElement>;
  readonly altitudeButtons: Map<FlightAutopilotAltitudePresetId, HTMLButtonElement>;
  readonly contourAglButtons: Map<number, HTMLButtonElement>;
  readonly headingButtons: Map<FlightAutopilotHeadingSnapId, HTMLButtonElement>;
}

export interface FlightAutopilotDomCallbacks {
  readonly onToggleOpen: () => void;
  readonly onQuickOff: () => void;
  readonly onClose: () => void;
  readonly onSelectPreset: (id: FlightAutopilotPresetId) => void;
  readonly onSelectAltitudePreset: (id: FlightAutopilotAltitudePresetId) => void;
  readonly onSnapHeading: (id: FlightAutopilotHeadingSnapId) => void;
  readonly onToggleContourFollow: () => void;
  readonly onSelectContourAgl: (aglM: number) => void;
  readonly onToggleCircuitLoop: () => void;
  readonly onStartScenicCircuit: () => void;
  readonly onCopyCircuitLink: () => void;
  readonly onToggleStayOnLandStrip: () => void;
}

export function createEmptyDomRefs(): FlightAutopilotDomRefs {
  return {
    hostEl: null,
    pillBtn: null,
    pillLabelEl: null,
    quickOffBtn: null,
    dialogEl: null,
    corridorEl: null,
    stripBadgeEl: null,
    corridorLayoutEl: null,
    guardStatusEl: null,
    envelopeEl: null,
    envelopeBadgeEl: null,
    envelopeMetaEl: null,
    envelopeDetailEl: null,
    stripRowEl: null,
    stripSwitchBtn: null,
    contourSwitchBtn: null,
    contourBadgeEl: null,
    circuitStartBtn: null,
    circuitLoopSwitchBtn: null,
    circuitReadoutEl: null,
    circuitCopyBtn: null,
    telemetryEl: null,
    statusEl: null,
    modeButtons: new Map(),
    altitudeButtons: new Map(),
    contourAglButtons: new Map(),
    headingButtons: new Map(),
  };
}

export function hasOtherOpenDialog(
  doc: Document | undefined,
  self: HTMLDialogElement | null,
): boolean {
  if (!doc) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])');
      for (let i = 0; i < modals.length; i++) {
        const el = modals[i];
        if (
          el !== self &&
          !(self && el && typeof self.contains === 'function' && self.contains(el))
        ) {
          return true;
        }
      }
      return false;
    } catch {
      // Fall through to querySelector for minimal fake DOM implementations.
    }
  }
  if (typeof doc.querySelector === 'function') {
    try {
      const dlg = doc.querySelector('dialog[open]');
      if (dlg != null && dlg !== self) return true;
    } catch {
      // Ignore non-standard fake DOM querySelector errors.
    }
    try {
      const aria = doc.querySelector('[aria-modal="true"]:not([hidden])');
      if (
        aria != null &&
        aria !== self &&
        !(self && typeof self.contains === 'function' && self.contains(aria))
      ) {
        return true;
      }
    } catch {
      // Ignore non-standard fake DOM querySelector errors.
    }
  }
  return false;
}

export function isTargetInsideElement(target: EventTarget | null, el: Element | null): boolean {
  if (!target || !el || typeof el.contains !== 'function') return false;
  try {
    return el.contains(target as Node);
  } catch {
    return false;
  }
}

export function ringSamplerKey(spec: RingSpec | undefined): string {
  if (!spec) return 'none';
  return `${spec.name}:${String(spec.seed)}:${spec.circumferenceM}:${spec.widthM}:${spec.ends ?? 'rim'}:${spec.bands ?? 1}:${spec.generator ?? 'ring-v1'}`;
}

export function yieldMessage(reason: FlightAutopilotYieldReason): string {
  switch (reason) {
    case 'manual-key':
      return 'Autopilot disengaged — manual flight keys active.';
    case 'pointer-drag':
      return 'Autopilot disengaged — manual camera drag active.';
    case 'escape':
      return 'Autopilot disengaged via Escape.';
    case 'ring-change':
      return 'Autopilot disengaged for new world.';
    case 'stop':
      return 'Autopilot stopped.';
    default:
      return 'Autopilot off — manual control.';
  }
}
