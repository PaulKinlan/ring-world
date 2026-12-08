// Public barrel for render-atmosphere-hifi (docs/tasks/render-atmosphere-hifi.md).
export { AtmosphereHifiApplyPass, HIFI_APPLY_SHADER_WGSL } from './apply-pass.ts';
export {
  DEFAULT_HIFI_ART_DIALS,
  HIFI_ATMOS_QUALITY_SETTINGS,
  HIFI_PASS_ORDER,
  type HifiArtDials,
  type HifiAtmosphereResources,
  type HifiAtmosTierSettings,
  type HifiTier,
  type SkyLightSample,
  tierFromQuality,
} from './contracts.ts';
export { HIFI_SKY_SHADER_WGSL, HifiSkyPass } from './hifi-sky-pass.ts';
export {
  type AtmosFroxelVolumeCpu,
  type AtmosLut2D,
  buildFroxelRaySlicesCpu,
  buildMultiScatterLutCpu,
  buildSkyViewLutCpu,
  buildTransmittanceLutCpu,
  evalMultiScatterPointCpu,
  integrateSkyRayCpu,
  integrateSlabTransmittanceCpu,
  sampleMultiScatterCpu,
  sampleSkyViewLutCpu,
  sampleTransmittanceLutCpu,
} from './luts.ts';
export {
  analyticFlatSlabTransmittance,
  type HifiAtmosParams,
  hifiAtmosParams,
  miePhaseCornetteShanks,
  rayleighPhase,
  sampleMediumAtHeight,
} from './model.ts';
export {
  AtmosphereHifiPass,
  type AtmosphereHifiPrepareStats,
  createAtmosphereHifiPass,
  flag,
} from './pass.ts';
export { evalArchAndOwnAirCpu, HIFI_SKYLIGHT_WGSL, integrateSkyLightCpu } from './skylight.ts';
