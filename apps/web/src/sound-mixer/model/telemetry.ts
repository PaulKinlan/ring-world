// AudioDirector live telemetry chip extraction for the sound mixer.
import { ownProp } from './presets.ts';
import type { SoundMixerEngineChip, SoundMixerEngineChipId } from './types.ts';

function ownRecord(
  obj: Record<string, unknown> | null,
  key: string,
): Record<string, unknown> | null {
  if (!obj || !Object.hasOwn(obj, key)) return null;
  const val = obj[key];
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

function clampUnit(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

interface BiomePresenceChipSpec {
  readonly obj: Record<string, unknown> | null;
  readonly presenceKey: string;
  readonly defaultMode: string;
  readonly fallbackLabel: string;
  readonly modeLabels: Readonly<Record<string, string>>;
  readonly id: SoundMixerEngineChipId;
  readonly label: string;
}

function extractBiomePresenceChip(spec: BiomePresenceChipSpec): SoundMixerEngineChip {
  const { obj, presenceKey, defaultMode, fallbackLabel, modeLabels, id, label } = spec;
  const presence = clampUnit(obj?.[presenceKey]);
  const silent =
    obj?.vacuumSilent === true || obj?.optionBSilent === true || obj?.inOptionBWindow === true;
  const active = obj?.active === true && !silent && presence > 0.05;
  const modeRaw = typeof obj?.mode === 'string' ? obj.mode : defaultMode;
  const modeLabel = Object.hasOwn(modeLabels, modeRaw)
    ? (modeLabels[modeRaw] as string)
    : fallbackLabel;
  return {
    id,
    label,
    active,
    detail: active ? `${modeLabel} ${Math.round(presence * 100)}%` : 'Standby',
  };
}

/** Extracts live active audio-engine status chips from AudioDirector status or bridge snapshot. */
export function extractDirectorTelemetry(
  status: Record<string, unknown> | null | undefined,
  mixerMuted: boolean,
): readonly SoundMixerEngineChip[] {
  const s = status && typeof status === 'object' && !Array.isArray(status) ? status : null;
  const habitatObj = ownRecord(s, 'habitat');
  const traversalObj = ownRecord(s, 'traversal');
  const stormObj = ownRecord(s, 'storm');
  const shelterObj = ownRecord(s, 'shelter');
  const gateObj = ownRecord(s, 'buildersGate');
  const maglevObj = ownRecord(s, 'maglev');
  const soaringObj = ownRecord(s, 'soaringWind');
  const excavationObj = ownRecord(s, 'excavation');
  const caveDripObj = ownRecord(s, 'caveDrip');
  const auroraChoirObj = ownRecord(s, 'auroraChoir');

  const habitatActive = habitatObj?.active === true;
  const rt60 =
    typeof habitatObj?.rt60S === 'number' && Number.isFinite(habitatObj.rt60S)
      ? habitatObj.rt60S
      : null;
  const habitatDetail = habitatActive
    ? habitatObj?.isEnclosedCylinder === true && rt60 !== null
      ? `FDN ${rt60.toFixed(1)}s`
      : 'Active'
    : 'Standby';

  const traversalActive = traversalObj?.active === true;
  const traversalMode = typeof traversalObj?.mode === 'string' ? traversalObj.mode : '';
  const traversalDetail = traversalActive ? traversalMode || 'Active' : 'Standby';

  const stormActive = stormObj?.active === true;
  const stormKind = typeof stormObj?.precipitation === 'string' ? stormObj.precipitation : '';
  const stormInt =
    typeof stormObj?.intensity === 'number' && Number.isFinite(stormObj.intensity)
      ? stormObj.intensity
      : 0;
  const stormDetail = stormActive
    ? stormInt > 0.01
      ? `${stormKind || 'rain'} ${Math.round(stormInt * 100)}%`
      : 'Calm'
    : 'Standby';

  const shelterEnc = clampUnit(shelterObj?.enclosure);
  const shelterActive = shelterObj?.active === true && shelterEnc > 0.02;
  const shelterHearthLit = shelterObj?.hearthLit === true;
  const shelterPressurized = shelterObj?.pressurized === true;
  const shelterDetail = shelterActive
    ? shelterHearthLit
      ? `Hearth ${Math.round(shelterEnc * 100)}%`
      : shelterPressurized
        ? `Dome ${Math.round(shelterEnc * 100)}%`
        : `Enclosed ${Math.round(shelterEnc * 100)}%`
    : 'Standby';

  const gateProx = clampUnit(gateObj?.gateProximity ?? gateObj?.proximity);
  const gateHush = clampUnit(gateObj?.orbitalHush);
  const gateActive = gateObj?.active === true && (gateProx > 0.05 || gateHush > 0.05);
  const gatePhase = typeof gateObj?.phase === 'string' && gateObj.phase ? gateObj.phase : '';
  const gateDetail = gateActive
    ? gatePhase && gatePhase !== 'idle'
      ? `Gate ${gatePhase}`
      : gateHush > 0.15
        ? 'Orbital Hush'
        : `Gate ${Math.round(gateProx * 100)}%`
    : 'Standby';

  const maglevSpeed =
    typeof maglevObj?.speedMps === 'number' && Number.isFinite(maglevObj.speedMps)
      ? Math.max(0, maglevObj.speedMps)
      : 0;
  const maglevActive = maglevObj?.active === true && maglevSpeed > 0.25;
  const maglevDetail = maglevActive ? `${Math.round(maglevSpeed)} m/s` : 'Standby';

  const rawSoaringSpeed = soaringObj?.airspeedMps ?? soaringObj?.speedMps;
  const soaringSpeed =
    typeof rawSoaringSpeed === 'number' && Number.isFinite(rawSoaringSpeed)
      ? Math.max(0, rawSoaringSpeed)
      : 0;
  const soaringThermal =
    soaringObj?.inThermal === true ||
    (typeof soaringObj?.thermalLift === 'number' &&
      Number.isFinite(soaringObj.thermalLift) &&
      soaringObj.thermalLift >= 0.45);
  const soaringCloud =
    soaringObj?.inCloud === true ||
    (typeof soaringObj?.cloudMoisture === 'number' &&
      Number.isFinite(soaringObj.cloudMoisture) &&
      soaringObj.cloudMoisture >= 0.5);
  const soaringVacuumSilent = soaringObj?.vacuumSilent === true;
  const soaringActive =
    soaringObj?.active === true &&
    !soaringVacuumSilent &&
    (soaringThermal || soaringCloud || soaringSpeed > 20);
  const soaringDetail = soaringActive
    ? soaringThermal
      ? 'Thermal'
      : soaringCloud
        ? 'Cloud'
        : `${Math.round(soaringSpeed)} m/s`
    : 'Standby';

  const excIntensity = clampUnit(excavationObj?.digIntensity);
  const excActive = excavationObj?.active === true && excIntensity > 0.01;
  const excStratumRaw = typeof excavationObj?.stratum === 'string' ? excavationObj.stratum : 'soil';
  const excStratumLabel =
    excStratumRaw === 'builderAlloy' || excStratumRaw === 'builder-alloy'
      ? 'Alloy'
      : excStratumRaw === 'basalt'
        ? 'Basalt'
        : excStratumRaw === 'calcite'
          ? 'Calcite'
          : 'Soil';
  const excDetail = excActive ? `${excStratumLabel} ${Math.round(excIntensity * 100)}%` : 'Standby';

  const caveEnc = clampUnit(caveDripObj?.enclosure);
  const caveVacuumSilent = caveDripObj?.vacuumSilent === true;
  const caveInWindow = caveDripObj?.inOptionBWindow === true;
  const caveActive =
    caveDripObj?.active === true && !caveVacuumSilent && !caveInWindow && caveEnc > 0.05;
  const caveThemeRaw = typeof caveDripObj?.theme === 'string' ? caveDripObj.theme : 'karst-cenote';
  const caveUndercroft =
    typeof caveDripObj?.undercroft === 'number' &&
    Number.isFinite(caveDripObj.undercroft) &&
    caveDripObj.undercroft >= 0.6;
  const caveThemeLabel =
    caveThemeRaw === 'metal-vault' || caveUndercroft
      ? 'Undercroft'
      : caveThemeRaw === 'ice-grotto'
        ? 'Ice Grotto'
        : caveThemeRaw === 'ember-tube'
          ? 'Ember Tube'
          : caveThemeRaw === 'root-hall'
            ? 'Root Hall'
            : 'Karst';
  const caveDetail = caveActive ? `${caveThemeLabel} ${Math.round(caveEnc * 100)}%` : 'Standby';

  const auroraVacuumSilent = auroraChoirObj?.vacuumSilent === true;
  const auroraChoirLevel =
    typeof auroraChoirObj?.choirLevel === 'number' && Number.isFinite(auroraChoirObj.choirLevel)
      ? Math.max(0, auroraChoirObj.choirLevel)
      : 0;
  const auroraIntensity = clampUnit(auroraChoirObj?.auroraIntensity);
  const auroraEclipse = clampUnit(auroraChoirObj?.eclipseDepth);
  const auroraActive =
    auroraChoirObj?.active === true &&
    !auroraVacuumSilent &&
    (auroraChoirLevel > 0.005 || auroraIntensity > 0.05 || auroraEclipse > 0.05);
  const auroraModeRaw =
    typeof auroraChoirObj?.mode === 'string' ? auroraChoirObj.mode : 'polar-curtain';
  const auroraModeLabel =
    auroraModeRaw === 'eclipse-corona'
      ? 'Eclipse Corona'
      : auroraModeRaw === 'relay-harmonic'
        ? 'Relay Harmonic'
        : auroraModeRaw === 'fjord-phosphor'
          ? 'Fjord Phosphor'
          : 'Polar Curtain';
  const auroraSkylight = auroraChoirObj?.inOptionBWindow === true ? ' · Skylight' : '';
  const auroraDetail = auroraActive ? `${auroraModeLabel}${auroraSkylight}` : 'Standby';

  const mutedField = s ? ownProp(s, 'muted') : undefined;
  const isMuted = typeof mutedField === 'boolean' ? mutedField || mixerMuted : mixerMuted;

  return [
    { id: 'habitat', label: 'Habitat Reverb', active: habitatActive, detail: habitatDetail },
    { id: 'traversal', label: 'Traversal', active: traversalActive, detail: traversalDetail },
    { id: 'storm', label: 'Storm Front', active: stormActive, detail: stormDetail },
    { id: 'shelter', label: 'Shelter Hearth', active: shelterActive, detail: shelterDetail },
    { id: 'builders-gate', label: 'Builders Gate', active: gateActive, detail: gateDetail },
    { id: 'transit', label: 'Maglev Transit', active: maglevActive, detail: maglevDetail },
    { id: 'soaring', label: 'Soaring Wind', active: soaringActive, detail: soaringDetail },
    { id: 'excavation', label: 'Excavation', active: excActive, detail: excDetail },
    { id: 'cave-drip', label: 'Cavern Acoustics', active: caveActive, detail: caveDetail },
    { id: 'aurora-choir', label: 'Aurora Choir', active: auroraActive, detail: auroraDetail },
    extractBiomePresenceChip({
      obj: ownRecord(s, 'tidalEstuary'),
      presenceKey: 'wetlandPresence',
      defaultMode: 'mangrove-delta',
      fallbackLabel: 'Mangrove',
      modeLabels: {
        'tidal-flats': 'Tidal Flats',
        'salt-marsh': 'Salt Marsh',
        'cenote-basin': 'Cenote Basin',
      },
      id: 'tidal-estuary',
      label: 'Tidal Estuary',
    }),
    extractBiomePresenceChip({
      obj: ownRecord(s, 'redwoodCanopy'),
      presenceKey: 'canopyDensity',
      defaultMode: 'redwood-grove',
      fallbackLabel: 'Redwood Grove',
      modeLabels: {
        'cloud-canopy': 'Cloud Canopy',
        'mist-ravine': 'Mist Ravine',
        'timber-ridge': 'Timber Ridge',
      },
      id: 'redwood-canopy',
      label: 'Redwood Canopy',
    }),
    extractBiomePresenceChip({
      obj: ownRecord(s, 'obsidianSteppe'),
      presenceKey: 'steppePresence',
      defaultMode: 'basalt-harp',
      fallbackLabel: 'Basalt Harp',
      modeLabels: {
        'obsidian-plain': 'Obsidian Plain',
        'sea-stack': 'Sea Stack',
        'mesa-rim': 'Mesa Rim',
      },
      id: 'obsidian-steppe',
      label: 'Obsidian Steppe',
    }),
    extractBiomePresenceChip({
      obj: ownRecord(s, 'coralLagoon'),
      presenceKey: 'lagoonPresence',
      defaultMode: 'atoll-reef',
      fallbackLabel: 'Atoll Reef',
      modeLabels: {
        'kelp-cove': 'Kelp Cove',
        'tide-pool': 'Tide Pool',
        'biolum-shoal': 'Biolum Shoal',
      },
      id: 'coral-lagoon',
      label: 'Coral Lagoon',
    }),
    extractBiomePresenceChip({
      obj: ownRecord(s, 'salarSaltflats'),
      presenceKey: 'salarPresence',
      defaultMode: 'mirror-basin',
      fallbackLabel: 'Mirror Basin',
      modeLabels: {
        'polygon-crust': 'Polygon Crust',
        'brine-terrace': 'Brine Terrace',
        'halite-spire': 'Halite Spire',
      },
      id: 'salar-saltflats',
      label: 'Salar Salt Flats',
    }),
    {
      id: 'mute',
      label: isMuted ? 'Master Muted' : 'Master Live',
      active: isMuted,
      detail: isMuted ? 'Muted' : 'Live',
    },
  ];
}
