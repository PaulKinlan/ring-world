// Pure zero-DOM M6 System Space craft flight-envelope bridge, Rim Launch Plume & Builders' Gate
// approach sequencer, and O'Neill Option B 3L+3W 45-degree solar-mirror / axial zero-G telemetry
// (#1411, #2219, #331). Zero DOM, worker, or `@arcward/core` changes.
import type { RingSpec } from '@arcward/core';
import type { UniverseFlightMode } from '@arcward/ui';

/** Passive DOM CustomEvent dispatched by `?flags=craft` (`#3410`) with live flight-envelope telemetry. */
export const SYSTEM_SPACE_CRAFT_ENVELOPE_EVENT = 'arcward:craft-flight-envelope';

/** Nominal O'Neill Option B exterior solar mirror bank angle, degrees. */
export const SYSTEM_SPACE_ONEILL_MIRROR_BANK_DEG = 45;

/** Strict closed O'Neill cylinder interior ceiling fraction (`<= 0.85 * R`). */
export const SYSTEM_SPACE_ONEILL_CEILING_FRAC = 0.85;

export type SystemSpaceCraftRegime =
  | 'surface-aero'
  | 'stratosphere-blend'
  | 'exosphere-rcs'
  | 'orbital-handoff'
  | 'oneill-axial-lowg';

export type SystemSpacePlumePhase =
  | 'idle'
  | 'pre-handoff'
  | 'plume-burn'
  | 'orbital-cruise'
  | 'return-entry';

export interface SystemSpaceCraftEnvelopeSnapshot {
  readonly regime: SystemSpaceCraftRegime;
  readonly altitudeM: number;
  readonly aeroAuthority: number;
  readonly rcsAuthority: number;
  readonly localGravityG: number;
  readonly orbitalHandoffReady: boolean;
  readonly isOneillCylinder: boolean;
  readonly ceilingExceeded: boolean;
  readonly overOptionBWindow: boolean;
  readonly landingSafe: boolean;
  readonly landingWarning: string | null;
}

export interface SystemSpaceOneillExteriorMetrics {
  readonly isOneillCylinder: boolean;
  readonly bandPairs: number;
  readonly layoutLabel: string;
  readonly mirrorDeploy: number;
  readonly mirrorBankDeg: number;
  readonly axialZeroGRadiusM: number;
  readonly axialZeroGActive: boolean;
  readonly axialCeilingM: number | null;
}

export type SystemSpaceBadgeState = 'idle' | 'climb' | 'handoff' | 'gate' | 'oneill' | 'warn';

export interface SystemSpaceJumpSequenceStatus {
  readonly visible: boolean;
  readonly plumePhase: SystemSpacePlumePhase;
  readonly orbitalHandoffReady: boolean;
  readonly gateApproach01: number;
  readonly craftRegime: SystemSpaceCraftRegime | null;
  readonly oneill: SystemSpaceOneillExteriorMetrics;
  readonly badgeState: SystemSpaceBadgeState;
  readonly badgeLabel: string;
  readonly metaLabel: string;
  readonly detailLabel: string;
}

const VALID_CRAFT_REGIMES = new Set<SystemSpaceCraftRegime>([
  'surface-aero',
  'stratosphere-blend',
  'exosphere-rcs',
  'orbital-handoff',
  'oneill-axial-lowg',
]);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Normalizes O'Neill Option B cylinder land/window band pairs so even (`bands: 6`), odd
 * (`bands: 3`), AND omitted/non-finite `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'`
 * all resolve identically to `3` pairs (`3L+3W`), capped at 12. Open rings (`ends !== 'caps'`) and
 * explicit Option A specs (`bands < 2`, e.g. `bands: 1`) always return `0`.
 */
export function normalizeSystemSpaceOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    return n % 2 === 0 ? Math.min(12, Math.floor(n / 2)) : Math.min(12, n);
  }
  return isBandedGen ? 3 : 0;
}

/** Computes O'Neill Option B `3L+3W` exterior solar-mirror (45°) & axial zero-G metrics. */
export function resolveSystemSpaceOneillExterior(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'radiusM'> | null | undefined,
  mode: UniverseFlightMode,
  envelope: SystemSpaceCraftEnvelopeSnapshot | null,
): SystemSpaceOneillExteriorMetrics {
  const bandPairs = normalizeSystemSpaceOptionBBandPairs(spec);
  const isOneillCylinder = spec?.ends === 'caps' || bandPairs > 0;
  const radiusM = spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 0;
  const axialCeilingM =
    isOneillCylinder && radiusM > 0
      ? Math.max(10, Math.floor(radiusM * SYSTEM_SPACE_ONEILL_CEILING_FRAC))
      : null;
  const mirrorDeploy = bandPairs > 0 ? 1 : 0;
  const mirrorBankDeg = bandPairs > 0 ? SYSTEM_SPACE_ONEILL_MIRROR_BANK_DEG : 0;
  const layoutLabel =
    bandPairs > 0
      ? `Option B · ${bandPairs}L+${bandPairs}W`
      : isOneillCylinder
        ? "O'Neill Cylinder"
        : 'Open Ringworld';
  const axialZeroGActive =
    isOneillCylinder &&
    (mode !== 'on-ring' ||
      envelope?.regime === 'oneill-axial-lowg' ||
      (envelope !== null && envelope.localGravityG <= 0.35));

  return {
    isOneillCylinder,
    bandPairs,
    layoutLabel,
    mirrorDeploy,
    mirrorBankDeg,
    axialZeroGRadiusM: isOneillCylinder ? radiusM : 0,
    axialZeroGActive,
    axialCeilingM,
  };
}

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Validates an incoming `arcward:craft-flight-envelope` payload (`#3410`) across all 5 regimes. */
export function sanitizeSystemSpaceCraftEnvelope(
  detail: unknown,
): SystemSpaceCraftEnvelopeSnapshot | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const regime = ownField(d, 'regime');
  if (typeof regime !== 'string' || !VALID_CRAFT_REGIMES.has(regime as SystemSpaceCraftRegime)) {
    return null;
  }
  const rawAlt = ownField(d, 'altitudeM');
  const altitudeM = typeof rawAlt === 'number' && Number.isFinite(rawAlt) ? Math.max(0, rawAlt) : 0;
  const rawAero = ownField(d, 'aeroAuthority');
  const aeroAuthority =
    typeof rawAero === 'number' && Number.isFinite(rawAero) ? clamp(rawAero, 0, 1) : 0;
  const rawRcs = ownField(d, 'rcsAuthority');
  const rcsAuthority =
    typeof rawRcs === 'number' && Number.isFinite(rawRcs)
      ? clamp(rawRcs, 0, 1)
      : clamp(1 - aeroAuthority, 0, 1);
  const rawGrav = ownField(d, 'localGravityG');
  const localGravityG =
    typeof rawGrav === 'number' && Number.isFinite(rawGrav) ? clamp(rawGrav, 0, 5) : 1;
  const rawWarn = ownField(d, 'landingWarning');
  const landingWarning =
    typeof rawWarn === 'string' && rawWarn.trim().length > 0 ? rawWarn.trim() : null;

  return {
    regime: regime as SystemSpaceCraftRegime,
    altitudeM,
    aeroAuthority,
    rcsAuthority,
    localGravityG,
    orbitalHandoffReady: Boolean(ownField(d, 'orbitalHandoffReady')),
    isOneillCylinder: Boolean(ownField(d, 'isOneillCylinder')),
    ceilingExceeded: Boolean(ownField(d, 'ceilingExceeded')),
    overOptionBWindow: Boolean(ownField(d, 'overOptionBWindow')),
    landingSafe: ownField(d, 'landingSafe') !== false,
    landingWarning,
  };
}

/** Formats a `#3410` craft regime into a compact telemetry label. */
export function formatSystemSpaceCraftRegime(regime: SystemSpaceCraftRegime): string {
  switch (regime) {
    case 'surface-aero':
      return 'Surface Aero';
    case 'stratosphere-blend':
      return 'Aero/RCS Blend';
    case 'exosphere-rcs':
      return 'Exosphere RCS';
    case 'orbital-handoff':
      return 'Orbital Handoff';
    case 'oneill-axial-lowg':
      return 'Axial Low-G';
  }
}

export interface EvaluateJumpSequenceInput {
  readonly spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'radiusM'> | null | undefined;
  readonly mode: UniverseFlightMode;
  readonly launchArcProgress: number;
  readonly gateNearby: boolean;
  readonly nearestPortDistM: number;
  readonly spinMatched: boolean;
  readonly envelope: SystemSpaceCraftEnvelopeSnapshot | null;
}

/**
 * Computes combined M6 orbital handoff readiness, Rim Launch Plume climb phase, Builders' Jump Gate
 * approach factor, and O'Neill Option B `3L+3W` 45° solar-mirror / axial zero-G telemetry.
 */
export function evaluateSystemSpaceJumpSequence(
  input: EvaluateJumpSequenceInput,
): SystemSpaceJumpSequenceStatus {
  const oneill = resolveSystemSpaceOneillExterior(input.spec, input.mode, input.envelope);
  const env = input.envelope;
  const orbitalHandoffReady = !oneill.isOneillCylinder && Boolean(env?.orbitalHandoffReady);

  let plumePhase: SystemSpacePlumePhase;
  if (input.mode === 'rim-launch') {
    plumePhase = 'plume-burn';
  } else if (input.mode === 'whole-ring-reveal') {
    plumePhase = 'orbital-cruise';
  } else if (input.mode === 'system-space') {
    plumePhase = 'return-entry';
  } else if (
    orbitalHandoffReady ||
    env?.regime === 'exosphere-rcs' ||
    env?.regime === 'stratosphere-blend'
  ) {
    plumePhase = 'pre-handoff';
  } else {
    plumePhase = 'idle';
  }

  let gateApproach01 = 0;
  if (input.mode === 'whole-ring-reveal' && input.gateNearby) {
    gateApproach01 = 1;
  } else if (input.mode === 'rim-launch') {
    gateApproach01 = clamp(input.launchArcProgress, 0, 1);
  } else if (
    input.gateNearby &&
    Number.isFinite(input.nearestPortDistM) &&
    input.nearestPortDistM < 80_000
  ) {
    gateApproach01 = clamp(1 - input.nearestPortDistM / 80_000, 0, 1);
  } else if (orbitalHandoffReady) {
    gateApproach01 = 0.75;
  }

  const visible = input.mode !== 'on-ring' || env !== null || oneill.isOneillCylinder;

  const warnActive = Boolean(
    env?.ceilingExceeded ||
      env?.overOptionBWindow ||
      (oneill.isOneillCylinder &&
        oneill.axialCeilingM !== null &&
        env !== null &&
        env.altitudeM > oneill.axialCeilingM),
  );

  let badgeState: SystemSpaceBadgeState;
  let badgeLabel: string;
  if (warnActive) {
    badgeState = 'warn';
    badgeLabel = env?.overOptionBWindow ? 'Option B Glass Guard' : 'Ceiling 0.85 R';
  } else if (input.mode === 'rim-launch') {
    badgeState = 'climb';
    badgeLabel = `Rim Plume Burn · ${Math.round(clamp(input.launchArcProgress, 0, 1) * 100)}%`;
  } else if (input.mode === 'whole-ring-reveal' && input.gateNearby) {
    badgeState = 'gate';
    badgeLabel = 'Builders’ Gate Lock';
  } else if (orbitalHandoffReady) {
    badgeState = 'handoff';
    badgeLabel = 'Orbital Handoff Ready';
  } else if (oneill.bandPairs > 0) {
    badgeState = 'oneill';
    badgeLabel = `${oneill.layoutLabel} · ${oneill.mirrorBankDeg}° Mirrors`;
  } else if (env) {
    badgeState = env.regime === 'exosphere-rcs' ? 'climb' : 'idle';
    badgeLabel = formatSystemSpaceCraftRegime(env.regime);
  } else {
    badgeState = oneill.isOneillCylinder ? 'oneill' : 'idle';
    badgeLabel = oneill.layoutLabel;
  }

  const metaParts: string[] = [];
  if (env) {
    metaParts.push(
      `Aero ${Math.round(env.aeroAuthority * 100)}% / RCS ${Math.round(env.rcsAuthority * 100)}%`,
    );
    metaParts.push(`${env.localGravityG.toFixed(2)} g`);
  }
  if (oneill.bandPairs > 0) {
    metaParts.push(
      `${oneill.bandPairs}L+${oneill.bandPairs}W · ${oneill.mirrorBankDeg}° mirror bank`,
    );
  } else if (oneill.isOneillCylinder && oneill.axialCeilingM !== null) {
    metaParts.push(`0.85 R cap ${oneill.axialCeilingM.toLocaleString('en-US')} m`);
  }
  if (gateApproach01 > 0) {
    metaParts.push(`Gate ${Math.round(gateApproach01 * 100)}%`);
  }
  const metaLabel = metaParts.join(' · ') || 'Standby';

  let detailLabel: string;
  if (warnActive && env?.landingWarning) {
    detailLabel = env.landingWarning;
  } else if (input.mode === 'rim-launch') {
    detailLabel = `Rim launch plume active (${Math.round(clamp(input.launchArcProgress, 0, 1) * 100)}%) — clearing atmosphere toward Builders’ Gate.`;
  } else if (input.mode === 'whole-ring-reveal') {
    detailLabel =
      oneill.bandPairs > 0
        ? `Exterior axial zero-G free flight · ${oneill.layoutLabel} 45° solar mirrors deployed (${input.spinMatched ? 'spin matched' : 'free drift'}).`
        : `Exterior system space · Builders’ Gate approach ${Math.round(gateApproach01 * 100)}% (${input.spinMatched ? 'spin matched' : 'free drift'}).`;
  } else if (input.mode === 'system-space') {
    detailLabel = 'Return entry burn active — matching ring spin for rim-port dock seal.';
  } else if (orbitalHandoffReady) {
    detailLabel = 'M6 Orbital Handoff armed — launch from Rim Port to enter System Space.';
  } else if (oneill.bandPairs > 0) {
    detailLabel = `${oneill.layoutLabel} exterior mirrors at ${oneill.mirrorBankDeg}° · interior cap <= ${oneill.axialCeilingM?.toLocaleString('en-US') ?? '0.85 R'} m · axial zero-G ${oneill.axialZeroGActive ? 'active' : 'standby'}.`;
  } else if (env) {
    detailLabel = `${formatSystemSpaceCraftRegime(env.regime)} at ${Math.round(env.altitudeM).toLocaleString('en-US')} m — climb to 50 km for M6 Orbital Handoff.`;
  } else {
    detailLabel = `${oneill.layoutLabel} — open Rim Launch Port when ready for orbital departure.`;
  }

  return {
    visible,
    plumePhase,
    orbitalHandoffReady,
    gateApproach01,
    craftRegime: env?.regime ?? null,
    oneill,
    badgeState,
    badgeLabel,
    metaLabel,
    detailLabel,
  };
}
