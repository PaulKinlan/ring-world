import type { AmbientMusicController, AudioDirector, ShelterMaterialKind } from '@arcward/audio';
import { clamp01, normalizeDigStratum } from '../types.ts';
import { type EngineInputs, safeCall } from './context.ts';
import type { DirectorEngines } from './engine-registry.ts';
import type { DirectorSessionState } from './session-state.ts';

/** Matches `BUILDING_ENCLOSURE_EVENT` in `apps/web/src/building/enclosure.ts`. */
const BUILDING_ENCLOSURE_EVENT_NAME = 'arcward:building-enclosure';

/** Matches `GEAR_BEACON_DEPLOYED_EVENT` in `apps/web/src/gear/survival-bridge.ts`. */
const GEAR_BEACON_DEPLOYED_EVENT_NAME = 'arcward:gear-beacon-deployed';

/** Matches `CRAFT_FLIGHT_ENVELOPE_EVENT` in `apps/web/src/craft/envelope-bridge.ts`. */
const CRAFT_FLIGHT_ENVELOPE_EVENT_NAME = 'arcward:craft-flight-envelope';

/** Matches `SYSTEM_SPACE_RENDER_EVENT` in `apps/web/src/system-space/`. */
const SYSTEM_SPACE_RENDER_EVENT_NAME = 'arcward:system-space-render';

/** Matches `TRANSIT_RIDE_EVENT` in `packages/ui/src/panels/transit-ride/types.ts`. */
const TRANSIT_RIDE_EVENT_NAME = 'arcward:transit-ride';

/** Matches `TRANSIT_RELAY_REPAIRED_EVENT` in `apps/web/src/transit/relay-bridge.ts`. */
const TRANSIT_RELAY_REPAIRED_EVENT_NAME = 'arcward:transit-relay-repaired';

/** Matches `DIG_SALVAGE_YIELD_EVENT` in `apps/web/src/digging/excavation-bridge.ts`. */
const DIG_SALVAGE_YIELD_EVENT_NAME = 'arcward:dig-salvage-yield';

/** Matches `DIGGING_STATE_EVENT` in `apps/web/src/digging/boot.ts`. */
const DIGGING_STATE_EVENT_NAME = 'arcward:digging-state';

interface WorldActivityEventsDeps {
  readonly win: (Window & Record<string, unknown>) | null;
  readonly doc: Document | null;
  readonly inputs: EngineInputs;
  readonly session: DirectorSessionState;
  readonly director: AudioDirector;
  readonly music: AmbientMusicController;
  readonly engines: DirectorEngines;
  readonly nowMs: () => number;
  readonly emitStatus: () => void;
}

/** Wires building, craft, orbital/builders-gate, maglev transit, and excavation event listeners. */
export function attachWorldActivityEvents(deps: WorldActivityEventsDeps): { detach(): void } {
  const { win, doc, inputs, session, director, music, engines, nowMs, emitStatus } = deps;

  let lastHandledShelterEv: Event | null = null;
  let lastHandledBeaconEv: Event | null = null;
  let lastHandledCraftEnvEv: Event | null = null;
  let lastHandledSystemSpaceEv: Event | null = null;
  let lastHandledTransitRideEv: Event | null = null;
  let lastHandledTransitRelayEv: Event | null = null;
  let lastHandledDigYieldEv: Event | null = null;
  let lastHandledDigStateEv: Event | null = null;

  const onBuildingEnclosure = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledShelterEv) return;
    lastHandledShelterEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const nextShelterEnc =
      typeof detail.enclosure === 'number' && Number.isFinite(detail.enclosure)
        ? clamp01(detail.enclosure)
        : 0;
    const nextWarmth =
      typeof detail.hearthWarmth === 'number' && Number.isFinite(detail.hearthWarmth)
        ? clamp01(detail.hearthWarmth)
        : 0;
    const nextHearthLit =
      typeof detail.hearthLit === 'boolean'
        ? detail.hearthLit
        : nextShelterEnc > 0.02 && nextWarmth > 0.05;
    const rawMat = detail.dominantMaterial ?? detail.material;
    const nextMat: ShelterMaterialKind =
      rawMat === 'stone' || rawMat === 'composite' || rawMat === 'timber'
        ? rawMat
        : inputs.shelterMaterial;
    const nextBeaconLit =
      typeof detail.beaconLit === 'boolean' ? detail.beaconLit : inputs.shelterBeaconLit;
    const nextPressurized =
      typeof detail.pressurized === 'boolean' ? detail.pressurized : inputs.shelterPressurized;

    inputs.shelterEnclosure = nextShelterEnc;
    inputs.shelterHearthWarmth = nextWarmth;
    inputs.shelterHearthLit = nextHearthLit;
    inputs.shelterMaterial = nextMat;
    inputs.shelterBeaconLit = nextBeaconLit;
    inputs.shelterPressurized = nextPressurized;

    const nextEnc = Math.max(inputs.caveEnclosure, inputs.shelterEnclosure);
    if (Math.abs(nextEnc - inputs.enclosure) >= 0.005) {
      inputs.enclosure = nextEnc;
      music.setParams({ enclosure: inputs.enclosure });
      engines.storm.sync();
    }
    engines.shelter.sync();
    emitStatus();
  };

  const onGearBeaconDeployed = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledBeaconEv) return;
    lastHandledBeaconEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    const nextLit =
      detail && typeof detail === 'object' && typeof detail.active === 'boolean'
        ? detail.active
        : true;
    if (nextLit !== inputs.shelterBeaconLit) {
      inputs.shelterBeaconLit = nextLit;
      engines.shelter.sync();
      emitStatus();
    }
  };

  const onCraftFlightEnvelope = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledCraftEnvEv) return;
    lastHandledCraftEnvEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const wasHandoff = inputs.craftOrbitalHandoffReady;
    if (typeof detail.mounted === 'boolean') inputs.craftMounted = detail.mounted;
    if (typeof detail.regime === 'string') inputs.craftRegime = detail.regime;
    if (typeof detail.speedMps === 'number' && Number.isFinite(detail.speedMps)) {
      inputs.craftSpeedMps = Math.max(0, detail.speedMps);
    }
    if (typeof detail.airDensity === 'number' && Number.isFinite(detail.airDensity)) {
      inputs.craftAirDensity = Math.max(0, Math.min(4, detail.airDensity));
    }
    if (typeof detail.rcsAuthority === 'number' && Number.isFinite(detail.rcsAuthority)) {
      inputs.craftRcsAuthority = clamp01(detail.rcsAuthority);
    }
    if (typeof detail.orbitalHandoffReady === 'boolean') {
      inputs.craftOrbitalHandoffReady = detail.orbitalHandoffReady;
    }
    if (typeof detail.altitudeM === 'number' && Number.isFinite(detail.altitudeM)) {
      inputs.lastHeightM = detail.altitudeM;
    }
    if (detail.mounted === false) {
      inputs.soaringThermalOverride = null;
      inputs.soaringCloudOverride = null;
      inputs.soaringBankOverride = null;
    } else {
      if (typeof detail.thermalLift === 'number' && Number.isFinite(detail.thermalLift)) {
        inputs.soaringThermalOverride = clamp01(detail.thermalLift);
      }
      if (typeof detail.cloudMoisture === 'number' && Number.isFinite(detail.cloudMoisture)) {
        inputs.soaringCloudOverride = clamp01(detail.cloudMoisture);
      }
      if (typeof detail.bankRad === 'number' && Number.isFinite(detail.bankRad)) {
        inputs.soaringBankOverride = Math.max(-1.4, Math.min(1.4, detail.bankRad));
      }
    }
    engines.buildersGate.sync();
    engines.soaringWind.sync();
    const soaringSample = engines.soaringWind.sample();
    const soaringTargets = engines.soaringWind.targets;
    const soaringHasAir = !soaringTargets?.vacuumSilent && soaringSample.airDensity > 0.005;
    const inThermal = soaringHasAir && soaringSample.thermalLift >= 0.45;
    const inCloud = soaringHasAir && soaringSample.cloudMoisture >= 0.5;
    if (
      ((inThermal && !session.soaringWasInThermal) || (inCloud && !session.soaringWasInCloud)) &&
      engines.soaringWind.handle &&
      !director.getMixState().muted
    ) {
      try {
        const strength = inputs.reducedMotion
          ? 0.5
          : Math.max(0.65, soaringSample.thermalLift, soaringSample.cloudMoisture);
        engines.soaringWind.handle.triggerThermalGust(strength, soaringTargets?.bankPan ?? 0);
      } catch {
        // Isolate gust port errors.
      }
    }
    session.soaringWasInThermal = inThermal;
    session.soaringWasInCloud = inCloud;
    if (
      !wasHandoff &&
      inputs.craftOrbitalHandoffReady &&
      engines.buildersGate.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.buildersGate.handle.triggerHarmonicSurge(
          inputs.reducedMotion ? 0.55 : 0.85,
          inputs.buildersGatePan,
        );
      } catch {
        // Isolate surge port errors.
      }
    }
    emitStatus();
  };

  const onSystemSpaceRender = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledSystemSpaceEv) return;
    lastHandledSystemSpaceEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const prevProx = inputs.buildersGateProximity;
    if (
      detail.phase === 'on-ring' ||
      detail.phase === 'rim-port' ||
      detail.phase === 'launching' ||
      detail.phase === 'orbital' ||
      detail.phase === 'gate-transit'
    ) {
      inputs.buildersGatePhase = detail.phase;
    }
    if (typeof detail.cabinPressurized === 'boolean') {
      inputs.buildersGateCabinPressurized = detail.cabinPressurized;
    }
    if (typeof detail.gateProximity === 'number' && Number.isFinite(detail.gateProximity)) {
      inputs.buildersGateProximity = clamp01(detail.gateProximity);
    }
    if (typeof detail.gatePan === 'number' && Number.isFinite(detail.gatePan)) {
      inputs.buildersGatePan = Math.max(-1, Math.min(1, detail.gatePan));
    }
    if (typeof detail.railCharge === 'number' && Number.isFinite(detail.railCharge)) {
      inputs.buildersGateRailCharge = clamp01(detail.railCharge);
    }
    if (typeof detail.orbitalHush === 'number' && Number.isFinite(detail.orbitalHush)) {
      inputs.buildersGateOrbitalHush = clamp01(detail.orbitalHush);
    }
    if (detail.active === false) {
      inputs.auroraGateApproach01 = 0;
    } else if (
      typeof detail.gateApproach01 === 'number' &&
      Number.isFinite(detail.gateApproach01)
    ) {
      inputs.auroraGateApproach01 = clamp01(detail.gateApproach01);
    }
    engines.buildersGate.sync();
    engines.auroraChoir.sync();
    if (
      prevProx < 0.65 &&
      inputs.buildersGateProximity >= 0.65 &&
      engines.buildersGate.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.buildersGate.handle.triggerHarmonicSurge(
          inputs.reducedMotion ? 0.55 : 0.9,
          inputs.buildersGatePan,
        );
      } catch {
        // Isolate surge port errors.
      }
    }
    emitStatus();
  };

  const onTransitRide = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledTransitRideEv) return;
    lastHandledTransitRideEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const active = Boolean(detail.active);
    const ride =
      detail.ride && typeof detail.ride === 'object' && !Array.isArray(detail.ride)
        ? (detail.ride as Record<string, unknown>)
        : null;
    if (!active || !ride) {
      const fireArrivalOnStop = session.maglevWasMoving && !session.maglevWasArrived;
      inputs.maglevSpeedMps = 0;
      inputs.maglevBraking = 0;
      session.maglevWasMoving = false;
      session.maglevWasArrived = false;
      engines.maglev.sync();
      if (fireArrivalOnStop && engines.maglev.handle && !director.getMixState().muted) {
        try {
          engines.maglev.handle.triggerStationDetent(inputs.reducedMotion ? 0.55 : 0.9, 0);
        } catch {
          // Isolate detent port errors.
        }
      }
      emitStatus();
      return;
    }

    const phase = typeof ride.phase === 'string' ? ride.phase.toLowerCase() : '';
    const rimWeightless = Boolean(ride.rimWeightless);
    inputs.maglevLineMode =
      rimWeightless || phase === 'rim-ascend' || phase === 'rim-cruise'
        ? 'rim-wall'
        : 'under-floor-tube';
    const rawSpeedMps =
      typeof ride.speedMps === 'number' && Number.isFinite(ride.speedMps)
        ? ride.speedMps
        : typeof ride.speedKms === 'number' && Number.isFinite(ride.speedKms)
          ? ride.speedKms * 1_000
          : 0;
    const isIdleOrBoarding = phase === 'idle' || phase === 'boarding' || phase === 'arrived';
    inputs.maglevSpeedMps = isIdleOrBoarding ? 0 : Math.max(0, rawSpeedMps);
    const progress =
      typeof ride.progress === 'number' && Number.isFinite(ride.progress)
        ? clamp01(ride.progress)
        : 0;
    const isBrakingPhase = phase === 'arriving' || phase === 'braking' || phase === 'decelerating';
    inputs.maglevBraking = isBrakingPhase ? Math.max(0.55, progress) : 0;
    inputs.maglevCabinPressurized =
      typeof ride.cabinPressurized === 'boolean' ? ride.cabinPressurized : true;

    const isArrivalPhase = phase === 'arriving' || phase === 'arrived';
    const fireOnIdleStop = phase === 'idle' && session.maglevWasMoving && !session.maglevWasArrived;
    engines.maglev.sync();
    if (
      ((isArrivalPhase && !session.maglevWasArrived) || fireOnIdleStop) &&
      engines.maglev.handle &&
      !director.getMixState().muted
    ) {
      try {
        engines.maglev.handle.triggerStationDetent(inputs.reducedMotion ? 0.55 : 0.9, 0);
      } catch {
        // Isolate detent port errors.
      }
    }
    if (isArrivalPhase) {
      session.maglevWasArrived = true;
      session.maglevWasMoving = false;
    } else if (phase === 'idle' || phase === 'boarding') {
      session.maglevWasArrived = false;
      session.maglevWasMoving = false;
    } else if (inputs.maglevSpeedMps > 0.25) {
      session.maglevWasArrived = false;
      session.maglevWasMoving = true;
    }
    emitStatus();
  };

  const onTransitRelayRepaired = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledTransitRelayEv) return;
    lastHandledTransitRelayEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    const status =
      typeof detail.status === 'string'
        ? detail.status.toLowerCase()
        : typeof detail.stage === 'string'
          ? detail.stage.toLowerCase()
          : 'online';
    if (status === 'damaged' || status === 'offline' || status === 'broken') return;
    if (engines.maglev.handle && !director.getMixState().muted) {
      try {
        engines.maglev.handle.triggerStationDetent(inputs.reducedMotion ? 0.5 : 0.78, 0);
      } catch {
        // Isolate detent port errors.
      }
    }
  };

  const onDigSalvageYield = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledDigYieldEv) return;
    lastHandledDigYieldEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    inputs.excavationStratum = normalizeDigStratum(detail.stratum);
    if (
      typeof detail.depthBelowSurfaceM === 'number' &&
      Number.isFinite(detail.depthBelowSurfaceM)
    ) {
      inputs.excavationDepthM = Math.max(0, Math.min(200, detail.depthBelowSurfaceM));
    }
    const vol =
      typeof detail.excavatedVolumeM3 === 'number' && Number.isFinite(detail.excavatedVolumeM3)
        ? Math.max(0, detail.excavatedVolumeM3)
        : 1.5;
    inputs.excavationDigIntensity = clamp01(0.35 + vol * 0.14);
    session.excavationLastDigMs = nowMs();
    engines.excavation.sync();
    if (engines.excavation.handle && !director.getMixState().muted) {
      try {
        const strength = inputs.reducedMotion ? 0.5 : Math.max(0.55, inputs.excavationDigIntensity);
        engines.excavation.handle.triggerFractureBurst(inputs.excavationStratum, strength, 0);
      } catch {
        // Isolate fracture port errors.
      }
    }
    if (inputs.caveEnclosure > 0.25 && engines.caveDrip.handle && !director.getMixState().muted) {
      try {
        engines.caveDrip.handle.triggerRockfallRumble(
          inputs.reducedMotion ? 0.4 : Math.max(0.45, inputs.excavationDigIntensity * 0.75),
          0,
        );
      } catch {
        // Isolate rockfall port errors.
      }
    }
    emitStatus();
  };

  const onDiggingState = (ev: Event): void => {
    if (inputs.disposed || ev === lastHandledDigStateEv) return;
    lastHandledDigStateEv = ev;
    const detail = (ev as CustomEvent<Record<string, unknown>> | undefined)?.detail;
    if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return;
    if (detail.active === false) return;
    const prevPanelOpen = session.lastDigPanelOpen;
    const nextPanelOpen = typeof detail.panelOpen === 'boolean' ? detail.panelOpen : undefined;
    if (nextPanelOpen !== undefined) {
      session.lastDigPanelOpen = nextPanelOpen;
    }
    if (detail.lastReason === 'option-b-window') {
      if (
        nextPanelOpen !== undefined &&
        prevPanelOpen !== undefined &&
        nextPanelOpen !== prevPanelOpen
      ) {
        return;
      }
      if (
        typeof detail.lastMessage === 'string' &&
        detail.lastMessage.length > 0 &&
        !/glass|window/i.test(detail.lastMessage)
      ) {
        return;
      }
      if (!engines.excavation.handle) {
        if (inputs.unlocked) engines.excavation.ensureStarted(true);
      } else if (!director.getMixState().muted) {
        try {
          engines.excavation.handle.triggerGlassGuardPing(inputs.reducedMotion ? 0.5 : 0.85, 0);
        } catch {
          // Isolate glass-guard port errors.
        }
      }
    }
  };

  const attachTarget = (target: Pick<EventTarget, 'addEventListener'> | null | undefined): void => {
    target?.addEventListener?.(BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure);
    target?.addEventListener?.(GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed);
    target?.addEventListener?.(CRAFT_FLIGHT_ENVELOPE_EVENT_NAME, onCraftFlightEnvelope);
    target?.addEventListener?.(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender);
    target?.addEventListener?.(TRANSIT_RIDE_EVENT_NAME, onTransitRide);
    target?.addEventListener?.(TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired);
    target?.addEventListener?.(DIG_SALVAGE_YIELD_EVENT_NAME, onDigSalvageYield);
    target?.addEventListener?.(DIGGING_STATE_EVENT_NAME, onDiggingState);
  };
  const detachTarget = (
    target: Pick<EventTarget, 'removeEventListener'> | null | undefined,
  ): void => {
    safeCall(() =>
      target?.removeEventListener?.(BUILDING_ENCLOSURE_EVENT_NAME, onBuildingEnclosure),
    );
    safeCall(() =>
      target?.removeEventListener?.(GEAR_BEACON_DEPLOYED_EVENT_NAME, onGearBeaconDeployed),
    );
    safeCall(() =>
      target?.removeEventListener?.(CRAFT_FLIGHT_ENVELOPE_EVENT_NAME, onCraftFlightEnvelope),
    );
    safeCall(() =>
      target?.removeEventListener?.(SYSTEM_SPACE_RENDER_EVENT_NAME, onSystemSpaceRender),
    );
    safeCall(() => target?.removeEventListener?.(TRANSIT_RIDE_EVENT_NAME, onTransitRide));
    safeCall(() =>
      target?.removeEventListener?.(TRANSIT_RELAY_REPAIRED_EVENT_NAME, onTransitRelayRepaired),
    );
    safeCall(() => target?.removeEventListener?.(DIG_SALVAGE_YIELD_EVENT_NAME, onDigSalvageYield));
    safeCall(() => target?.removeEventListener?.(DIGGING_STATE_EVENT_NAME, onDiggingState));
  };

  attachTarget(win);
  if ((doc as unknown) !== (win as unknown)) {
    attachTarget(doc);
  }

  return {
    detach(): void {
      detachTarget(win);
      if ((doc as unknown) !== (win as unknown)) {
        detachTarget(doc);
      }
    },
  };
}
