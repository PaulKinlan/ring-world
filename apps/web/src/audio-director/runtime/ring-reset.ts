import { type AmbientMusicController, habitatProfileFromRing } from '@arcward/audio';
import { obs } from '@arcward/obs';
import type { App } from '../../app.ts';
import { createEarnedMomentTracker } from '../../audio/moments.ts';
import { createEclipseTracker, ringSpecToHabitatRing, ringSpecToMusicSeed } from '../types.ts';
import type { EngineInputs } from './context.ts';
import type { DirectorEngines } from './engine-registry.ts';
import type { DirectorSessionState } from './session-state.ts';

interface RingResetDeps {
  readonly app: App;
  readonly inputs: EngineInputs;
  readonly session: DirectorSessionState;
  readonly music: AmbientMusicController;
  readonly engines: DirectorEngines;
  readonly emitStatus: () => void;
}

/** Wires `app.onRingChange` to reset per-ring trackers, state, and engines cleanly. */
export function attachRingReset(deps: RingResetDeps): (() => void) | undefined {
  const { app, inputs, session, music, engines, emitStatus } = deps;

  return app.onRingChange?.((next) => {
    if (inputs.disposed) return;
    session.momentTracker = createEarnedMomentTracker();
    session.eclipseTracker = createEclipseTracker();
    session.lastTimeS = Number.isFinite(next.timeS) ? next.timeS : 0;
    session.hasSimTime = true;
    session.repairedMask = 0;
    session.cachedSpec = undefined;
    session.cachedWorldCtx = null;
    session.prevViewPos = null;
    session.prevViewYawRad = null;
    session.prevViewTimeMs = null;
    inputs.traversalSpeedMps = 0;
    inputs.traversalVerticalMps = 0;
    inputs.traversalBankRad = 0;
    engines.traversal.reset();
    inputs.stormIntensity = 0;
    inputs.stormPrecipIntensity = 0;
    inputs.stormWindMps = 0;
    inputs.stormCellDistM = 50_000;
    session.stormDuck = 0;
    session.lastAutoThunderMs = Number.NEGATIVE_INFINITY;
    inputs.stormAirDensity = engines.storm.getSpecAirDensity();
    engines.storm.reset();
    inputs.lastPos = null;
    inputs.lastAglM = 2;
    inputs.lastGroundH = 12;
    inputs.lastHeightM = 14;
    session.lastBiomeOptionB = false;
    session.lastBiomeSubmerged = false;
    inputs.listenerVelS = 0;
    inputs.listenerVelU = 0;
    inputs.listenerVelH = 0;
    engines.beacons.clearParams();
    engines.biome.reset();
    if (next.spec) {
      const nextProfile = music.setRing(ringSpecToMusicSeed(next.spec));
      const habitatRing = ringSpecToHabitatRing(next.spec);
      if (engines.habitat.handle) {
        try {
          inputs.habitatProfile = engines.habitat.handle.setRing(habitatRing);
        } catch {
          inputs.habitatProfile = habitatProfileFromRing(habitatRing);
        }
        engines.habitat.sync();
      } else {
        inputs.habitatProfile = habitatProfileFromRing(habitatRing);
      }
      try {
        obs.event('audio.director.ring', {
          mode: nextProfile.modeName,
          starClass: nextProfile.starClass,
          rootHz: Math.round(nextProfile.rootHz * 10) / 10,
        });
      } catch {
        // Isolate telemetry errors.
      }
    }
    engines.beacons.reset();
    engines.water.reset();
    engines.cylinder.reset();
    engines.volcanic.reset();
    engines.glacier.reset();
    engines.desert.reset();
    inputs.shelterEnclosure = 0;
    inputs.shelterHearthLit = false;
    inputs.shelterHearthWarmth = 0;
    inputs.shelterMaterial = 'timber';
    inputs.shelterBeaconLit = false;
    inputs.shelterPressurized = false;
    inputs.enclosure = inputs.caveEnclosure;
    engines.shelter.reset();
    inputs.buildersGatePhase = null;
    inputs.craftMounted = false;
    inputs.craftRegime = null;
    inputs.craftSpeedMps = 0;
    inputs.craftAirDensity = null;
    inputs.craftRcsAuthority = 0;
    inputs.craftOrbitalHandoffReady = false;
    inputs.buildersGateCabinPressurized = false;
    inputs.buildersGateProximity = 0;
    inputs.buildersGatePan = 0;
    inputs.buildersGateRailCharge = 0;
    inputs.buildersGateOrbitalHush = 0;
    engines.buildersGate.reset();
    inputs.maglevLineMode = 'under-floor-tube';
    inputs.maglevSpeedMps = 0;
    inputs.maglevBraking = 0;
    inputs.maglevCabinPressurized = true;
    session.maglevWasArrived = false;
    session.maglevWasMoving = false;
    engines.maglev.reset();
    inputs.soaringThermalOverride = null;
    inputs.soaringCloudOverride = null;
    inputs.soaringBankOverride = null;
    session.soaringWasInThermal = false;
    session.soaringWasInCloud = false;
    engines.soaringWind.reset();
    inputs.excavationStratum = 'soil';
    inputs.excavationDigIntensity = 0;
    inputs.excavationDepthM = 0;
    session.excavationLastDigMs = Number.NEGATIVE_INFINITY;
    session.lastDigPanelOpen = undefined;
    engines.excavation.reset();
    inputs.caveEnclosure = 0;
    inputs.caveDepthM = 0;
    inputs.caveWetness = 0.4;
    inputs.caveThemeOverride = null;
    inputs.caveKindOverride = null;
    inputs.caveFlooded = false;
    session.hasUndergroundCaveAcoustics = false;
    inputs.enclosure = inputs.shelterEnclosure;
    engines.caveDrip.reset();
    inputs.auroraGateApproach01 = 0;
    inputs.prevAuroraStrength = 0;
    inputs.lastAuroraGlintMs = Number.NEGATIVE_INFINITY;
    engines.auroraChoir.reset();
    inputs.prevWetlandPresence = 0;
    inputs.lastTidalBubbleMs = Number.NEGATIVE_INFINITY;
    engines.tidalEstuary.reset();
    inputs.prevCanopyDensity = 0;
    inputs.lastRedwoodDripMs = Number.NEGATIVE_INFINITY;
    engines.redwoodCanopy.reset();
    inputs.prevSteppePresence = 0;
    inputs.lastObsidianShardMs = Number.NEGATIVE_INFINITY;
    engines.obsidianSteppe.reset();
    inputs.prevLagoonPresence = 0;
    inputs.lastCoralShrimpMs = Number.NEGATIVE_INFINITY;
    engines.coralLagoon.reset();
    inputs.prevSalarPresence = 0;
    inputs.lastSalarCrackleMs = Number.NEGATIVE_INFINITY;
    engines.salarSaltflats.reset();
    if (inputs.unlocked) {
      engines.water.ensureStarted();
      engines.cylinder.ensureStarted();
      engines.volcanic.ensureStarted();
      engines.glacier.ensureStarted();
      engines.desert.ensureStarted();
      engines.auroraChoir.ensureStarted();
      engines.tidalEstuary.ensureStarted();
      engines.redwoodCanopy.ensureStarted();
      engines.obsidianSteppe.ensureStarted();
      engines.coralLagoon.ensureStarted();
      engines.salarSaltflats.ensureStarted();
      engines.beacons.ensureStarted();
    }
    emitStatus();
  });
}
