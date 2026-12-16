import type {
  AmbientMusicController,
  AudioDirector,
  MusicBloomKind,
  RingMusicProfile,
} from '@arcward/audio';
import type { AudioDirectorEngineLoaders } from '../engines/loaders.ts';
import type { AudioDirectorController, AudioDirectorStatus } from '../types.ts';
import { createAuroraChoirEngine } from './aurora-choir.ts';
import { createBeaconsEngine } from './beacons.ts';
import { createBiomeEngine } from './biome.ts';
import { createBuildersGateEngine } from './builders-gate.ts';
import { createCaveDripEngine } from './cave-drip.ts';
import type { EngineContext, EngineInputs } from './context.ts';
import { createCoralLagoonEngine } from './coral-lagoon.ts';
import { createCylinderEngine } from './cylinder.ts';
import { createDesertEngine } from './desert.ts';
import { createExcavationEngine } from './excavation.ts';
import { createGlacierEngine } from './glacier.ts';
import { createHabitatEngine } from './habitat.ts';
import { createMaglevEngine } from './maglev.ts';
import { createObsidianSteppeEngine } from './obsidian-steppe.ts';
import { createRedwoodCanopyEngine } from './redwood-canopy.ts';
import { createSalarSaltflatsEngine } from './salar-saltflats.ts';
import type { DirectorSessionState } from './session-state.ts';
import { createShelterEngine } from './shelter.ts';
import { createSoaringWindEngine } from './soaring-wind.ts';
import { createStormEngine } from './storm.ts';
import { createTidalEstuaryEngine } from './tidal-estuary.ts';
import { createTraversalEngine } from './traversal.ts';
import { createVolcanicEngine } from './volcanic.ts';
import { createWaterEngine } from './water.ts';

/** Constructs the ordered per-attachment runtime engine registry matching loader keys. */
export function createDirectorEngines(engineContext: EngineContext) {
  return {
    habitat: createHabitatEngine(engineContext),
    traversal: createTraversalEngine(engineContext),
    storm: createStormEngine(engineContext),
    biome: createBiomeEngine(engineContext),
    beacons: createBeaconsEngine(engineContext),
    water: createWaterEngine(engineContext),
    cylinder: createCylinderEngine(engineContext),
    volcanic: createVolcanicEngine(engineContext),
    glacier: createGlacierEngine(engineContext),
    desert: createDesertEngine(engineContext),
    shelter: createShelterEngine(engineContext),
    buildersGate: createBuildersGateEngine(engineContext),
    maglev: createMaglevEngine(engineContext),
    soaringWind: createSoaringWindEngine(engineContext),
    excavation: createExcavationEngine(engineContext),
    caveDrip: createCaveDripEngine(engineContext),
    auroraChoir: createAuroraChoirEngine(engineContext),
    tidalEstuary: createTidalEstuaryEngine(engineContext),
    redwoodCanopy: createRedwoodCanopyEngine(engineContext),
    obsidianSteppe: createObsidianSteppeEngine(engineContext),
    coralLagoon: createCoralLagoonEngine(engineContext),
    salarSaltflats: createSalarSaltflatsEngine(engineContext),
  } satisfies Record<keyof AudioDirectorEngineLoaders, unknown>;
}

export type DirectorEngines = ReturnType<typeof createDirectorEngines>;

/** Snapshots the full `AudioDirectorStatus` payload across all 22 subsystems and mix state. */
export function buildDirectorStatus(
  director: AudioDirector,
  inputs: EngineInputs,
  session: DirectorSessionState,
  musicProfile: RingMusicProfile,
  engines: DirectorEngines,
): AudioDirectorStatus {
  const mix = director.getMixState();
  return {
    active: !inputs.disposed,
    unlocked: inputs.unlocked && !inputs.disposed,
    muted: mix.muted,
    mono: mix.mono,
    mix,
    musicProfile,
    lastBloom: session.lastBloom,
    windIntensity: inputs.windIntensity,
    enclosure: inputs.enclosure,
    daylight: inputs.daylight,
    eclipse: inputs.eclipse,
    habitat: engines.habitat.status(),
    traversal: engines.traversal.status(),
    storm: engines.storm.status(),
    biome: engines.biome.status(),
    beacons: engines.beacons.status(),
    water: engines.water.status(),
    cylinder: engines.cylinder.status(),
    volcanic: engines.volcanic.status(),
    glacier: engines.glacier.status(),
    desert: engines.desert.status(),
    shelter: engines.shelter.status(),
    buildersGate: engines.buildersGate.status(),
    maglev: engines.maglev.status(),
    soaringWind: engines.soaringWind.status(),
    excavation: engines.excavation.status(),
    caveDrip: engines.caveDrip.status(),
    auroraChoir: engines.auroraChoir.status(),
    tidalEstuary: engines.tidalEstuary.status(),
    redwoodCanopy: engines.redwoodCanopy.status(),
    obsidianSteppe: engines.obsidianSteppe.status(),
    coralLagoon: engines.coralLagoon.status(),
    salarSaltflats: engines.salarSaltflats.status(),
  };
}

interface DirectorControllerDeps {
  readonly director: AudioDirector;
  readonly music: AmbientMusicController;
  readonly inputs: EngineInputs;
  readonly engines: DirectorEngines;
  readonly getStatus: () => AudioDirectorStatus;
  readonly setMuted: (muted: boolean) => void;
  readonly toggleMute: () => boolean;
  readonly triggerBloom: (kind: MusicBloomKind) => boolean;
  readonly sampleNow: () => void;
  readonly unlock: () => void;
  readonly stop: () => void;
}

/** Builds the public `AudioDirectorController` with live disposed-guarded engine getters. */
export function createDirectorController(deps: DirectorControllerDeps): AudioDirectorController {
  const { director, music, inputs, engines } = deps;
  return {
    director,
    music,
    get habitat() {
      return inputs.disposed ? null : engines.habitat.handle;
    },
    get traversal() {
      return inputs.disposed ? null : engines.traversal.handle;
    },
    get storm() {
      return inputs.disposed ? null : engines.storm.handle;
    },
    get biome() {
      return inputs.disposed ? null : engines.biome.handle;
    },
    get beacons() {
      return inputs.disposed ? null : engines.beacons.handle;
    },
    get water() {
      return inputs.disposed ? null : engines.water.handle;
    },
    get cylinder() {
      return inputs.disposed ? null : engines.cylinder.handle;
    },
    get volcanic() {
      return inputs.disposed ? null : engines.volcanic.handle;
    },
    get glacier() {
      return inputs.disposed ? null : engines.glacier.handle;
    },
    get desert() {
      return inputs.disposed ? null : engines.desert.handle;
    },
    get shelter() {
      return inputs.disposed ? null : engines.shelter.handle;
    },
    get buildersGate() {
      return inputs.disposed ? null : engines.buildersGate.handle;
    },
    get maglev() {
      return inputs.disposed ? null : engines.maglev.handle;
    },
    get soaringWind() {
      return inputs.disposed ? null : engines.soaringWind.handle;
    },
    get excavation() {
      return inputs.disposed ? null : engines.excavation.handle;
    },
    get caveDrip() {
      return inputs.disposed ? null : engines.caveDrip.handle;
    },
    get auroraChoir() {
      return inputs.disposed ? null : engines.auroraChoir.handle;
    },
    get tidalEstuary() {
      return inputs.disposed ? null : engines.tidalEstuary.handle;
    },
    get redwoodCanopy() {
      return inputs.disposed ? null : engines.redwoodCanopy.handle;
    },
    get obsidianSteppe() {
      return inputs.disposed ? null : engines.obsidianSteppe.handle;
    },
    get coralLagoon() {
      return inputs.disposed ? null : engines.coralLagoon.handle;
    },
    get salarSaltflats() {
      return inputs.disposed ? null : engines.salarSaltflats.handle;
    },
    get muted(): boolean {
      return director.getMixState().muted;
    },
    get unlocked(): boolean {
      return inputs.unlocked && !inputs.disposed;
    },
    getStatus: deps.getStatus,
    setMuted: deps.setMuted,
    toggleMute: deps.toggleMute,
    triggerBloom: deps.triggerBloom,
    sampleNow: deps.sampleNow,
    unlock: deps.unlock,
    stop: deps.stop,
  };
}
