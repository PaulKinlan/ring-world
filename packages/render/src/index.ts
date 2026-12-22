// @arcward/render: WebGPU in the render worker: device, frame loop, passes (sky, terrain, atmosphere, debug).
// Public entry point. Other packages may import only from here.
export {
  type ArchTelescopeEye,
  clampTelescopeZoom,
  telescopeAim,
  telescopeBasis,
  telescopeFootprint,
} from './arch-telescope/geometry.ts';
export { ARCH_TELESCOPE_SHADER_WGSL, ArchTelescopePass } from './arch-telescope/pass.ts';
export {
  ARCH_TELESCOPE_FLAG,
  ARCH_TELESCOPE_MAX_ZOOM,
  ARCH_TELESCOPE_MIN_ZOOM,
  ARCH_TELESCOPE_PASS_ORDER,
  ARCH_TELESCOPE_PATCH_SIZE,
  ARCH_TELESCOPE_RADIUS_FRACTION,
  type ArchTelescopeAim,
  type ArchTelescopeFootprint,
  type ArchTelescopePatchInput,
  type ArchTelescopeView,
} from './arch-telescope/types.ts';
export {
  ARTIFACTS_SHADER_F16_WGSL,
  ARTIFACTS_SHADER_WGSL,
  ArtifactsPass,
  type ArtifactsPassOptions,
  type ArtifactsPassStats,
  buildArtifactsShaderWgsl,
  createArtifactsPass,
} from './artifacts/pass.ts';
export {
  ARTIFACT_DRAW_DISTANCE_M,
  ARTIFACT_FADE_START_M,
  ARTIFACT_MATERIALS,
  ARTIFACT_SCALES,
  ARTIFACT_VISUAL_KINDS,
  ARTIFACTS_HDR_CAP,
  ARTIFACTS_PASS_ORDER,
  type ArtifactMaterial,
  type ArtifactRenderItem,
  type ArtifactScale,
  type ArtifactVisualKind,
  MAX_VISIBLE_ARTIFACTS,
  PHYSICAL_ARTIFACTS_FLAG,
} from './artifacts/types.ts';
export {
  BUILDERS_GATE_SHADER_F16_WGSL,
  BUILDERS_GATE_SHADER_WGSL,
  BuildersGatePass,
  createBuildersGatePass,
} from './builders-gate/pass.ts';
export {
  BUILDERS_GATE_FLAG,
  BUILDERS_GATE_MAX_HDR,
  BUILDERS_GATE_PASS_ORDER,
  type BuildersGateHabitatMode,
  type BuildersGateOptions,
  type BuildersGateSkipReason,
  type BuildersGateState,
} from './builders-gate/types.ts';
export {
  buildCloudGloriesShaderWgsl,
  CLOUD_GLORIES_SHADER_F16_WGSL,
  CLOUD_GLORIES_SHADER_WGSL,
  CloudGloriesPass,
  type CloudGloriesPassOptions,
  createCloudGloriesPass,
} from './cloud-glories/pass.ts';
export {
  CLOUD_GLORIES_FLAG,
  CLOUD_GLORIES_HDR_CAP,
  CLOUD_GLORIES_PASS_ORDER,
  type CloudGloriesDebugOverride,
  type CloudGloriesHabitatMode,
  type CloudGloriesPassStats,
  type CloudGloriesSkipReason,
} from './cloud-glories/types.ts';
export {
  buildFeatureRequestAttempts,
  createTransientRenderAttachment,
  detectImmediatesSupport,
  GPU_TEXTURE_USAGE_RENDER_ATTACHMENT,
  GPU_TEXTURE_USAGE_TRANSIENT_ATTACHMENT,
  type GpuCapabilities,
  type GpuCompressionSupport,
  type GpuImmediatesInfo,
  hasTransientAttachmentUsageBit,
  isTransientTextureUsage,
  OPTIONAL_EXTENSION_FEATURES,
  type OptionalExtensionFeature,
  probeGpuCapabilities,
  probeTransientAttachment,
  registerTransientAttachmentSupport,
  selectPreferredCompressionFormat,
  supportsTransientAttachment,
  type TransientRenderAttachmentDescriptor,
  transientAttachmentUsage,
} from './device/capabilities.ts';
export { createGpu, type Gpu, gpuRequests, NoWebGpuError } from './device/device.ts';
export {
  attachVramTracker,
  classifyVramSubsystem,
  estimateBufferBytes,
  estimateTextureBytes,
  formatBlockLayout,
  VRAM_CEILING_BYTES,
  VRAM_METRIC,
  VRAM_SUBSYSTEMS,
  type VramFormatBlock,
  VramGovernor,
  type VramGovernorOptions,
  type VramGuidance,
  type VramPressure,
  type VramSnapshot,
  type VramSubsystem,
  VramTracker,
  type VramTrackerOptions,
  vramCeilingForQuality,
  vramTrackerFor,
} from './device/vram.ts';
export {
  assembleModularFaunaMesh,
  computeLodBudget,
  MODULAR_FAUNA_LOD_TRI_LIMITS,
  type ModularFaunaBounds,
  type ModularFaunaMesh,
} from './fauna/modular/assemble.ts';
export {
  isModularFaunaEnabled,
  MAX_FAUNA_SPECIES_SLOTS,
  ModularFaunaAtlas,
  type ModularFaunaAtlasStats,
  type ModularFaunaSpeciesSpec,
  type ModularSpeciesSlot,
  NO_MODULAR_FAUNA_FLAG,
  skinLayerForBodyPlan,
} from './fauna/modular-atlas.ts';
export {
  type DorsalOrnamentKind,
  FAUNA_BODY_PLANS,
  FAUNA_LOD_COUNT,
  FAUNA_MATERIAL_ID,
  FAUNA_PLAN_ID,
  FAUNA_VERTEX_BYTES,
  FAUNA_VERTEX_FLOATS,
  type FaunaBodyPlan,
  type FaunaLodLevel,
  type FaunaMeshRange,
  type FaunaPatternKind,
  type FaunaSpeciesRenderSpec,
  type FaunaSurface,
  type HeadCrestKind,
  type LegStance,
  type MorphologyDorsalOrnament,
  type MorphologyGenome,
  type MorphologyHeadProfile,
  type MorphologyLimbTopology,
  type MorphologySpineProfile,
  type MorphologySurfaceMaterial,
  type MorphologyWingOrFin,
  type SkullShape,
  type TailTipKind,
  type WingOrFinKind,
} from './fauna/types.ts';
export { NEAR_M } from './frame/camera.ts';
export {
  COALESCED_GPU_PASSES_EVENT,
  type CoalescedGpuGroups,
} from './frame/coalesce-telemetry.ts';
export type { LifeDensityMode, MicroEcologyPassControl } from './frame/micro-ecology-director.ts';
// HDR output (42-hdr-sky): the canvas that can switch range, and the by-eye test pattern.
export { CanvasOutput } from './frame/output.ts';
export {
  CLOSED_CYLINDER_AUTO_FLAGS,
  enabledLazyPasses,
  enabledPasses,
  isClosedCylinderRing,
  isPassEnabled,
  type LazyPassEntry,
  type PassEntry,
  type PassMeta,
  type PassModule,
} from './frame/pass-filter.ts';
export { discoverPasses } from './frame/passes.ts';
export {
  discoverLazyPasses,
  loadEnabledPasses,
  PASS_METADATA,
} from './frame/passes-lazy.ts';
export {
  MAX_RECOVERIES,
  Renderer,
  type RendererOptions,
  type RendererStats,
  type SnapshotSource,
} from './frame/renderer.ts';
export { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from './frame/targets.ts';
export type { PostToneMapHook } from './frame/tonemap.ts';
export { defaultLight, type LightFill } from './frame/uniforms.ts';
export { REBASE_M } from './frame/view.ts';
export {
  type AdaptiveScrimResult,
  computeAdaptiveScrimAlpha,
  createGlassHudPass,
  createGlassHudRenderPass,
  GLASS_HUD_DEFAULT_CORNER_RADIUS_PX,
  GLASS_HUD_DEFAULT_REFRACTION_PX,
  GLASS_HUD_DEFAULT_TEXT_SRGB,
  GLASS_HUD_DEFAULT_TINT,
  GLASS_HUD_HEADER_VEC4S,
  GLASS_HUD_ITEM_VEC4S,
  GLASS_HUD_MAX_CORNER_RADIUS_PX,
  GLASS_HUD_MAX_REFRACTION_PX,
  GLASS_HUD_METAL3_BUDGET_MS,
  GLASS_HUD_MIN_CONTRAST_RATIO,
  GLASS_HUD_PASS_NAME,
  GLASS_HUD_PASS_ORDER,
  GLASS_HUD_SHADER_WGSL,
  GLASS_HUD_UNIFORM_BYTES,
  GLASS_HUD_UNIFORM_FLOATS,
  type GlassHudFrameContext,
  type GlassHudOutputTarget,
  type GlassHudPackOptions,
  type GlassHudPanelInput,
  GlassHudPass,
  type GlassHudPassHandle,
  type GlassHudPassStats,
  type GlassHudRectPx,
  GlassHudRenderPass,
  type GlassHudSkipReason,
  isGlassHudRenderPass,
  linearToSrgbChannel,
  MAX_GLASS_HUD_PANELS,
  packGlassHudPanelsInto,
  relativeLuminance,
  type StandaloneGlassHudOptions,
  srgbToLinearChannel,
  wcagContrastRatio,
} from './glass-hud/index.ts';
export { type GroveChange, GroveStore, renderGroves } from './groves/index.ts';
export { HdrTestPattern } from './hdr/test-pattern.ts';
export * from './horizon-cues/index.ts';
export { HULL_SHADER_WGSL, HullPass } from './hull/pass.ts';
export {
  decodeHullPatchRelief,
  encodeHullPatchRelief,
  isValidHullSurfacePatch,
  packHullPatchTexelsInto,
} from './hull/patch.ts';
export {
  HULL_OUTSIDE_ATMOSPHERE_PASSES,
  HULL_OUTSIDE_KEEP_PASSES,
  HullFrameGate,
  isPassSuppressedOutside,
} from './hull/policy.ts';
export {
  buildHullUniformsInto,
  hullBasis,
  hullStarVisibility,
  resolveHullScene,
  traceHullRay,
} from './hull/scene.ts';
export {
  HULL_GPU_BUDGET_MS,
  HULL_PASS_ORDER,
  HULL_PATCH_MAX_SIZE,
  HULL_PATCH_MIN_SIZE,
  HULL_PATCH_RELIEF_MAX_M,
  HULL_PATCH_RELIEF_MIN_M,
  HULL_WALK_FLAG,
  type HullCameraBasis,
  type HullHatchInput,
  type HullPassStats,
  type HullRayHit,
  type HullSurfacePatch,
  type HullView,
} from './hull/types.ts';
export {
  buildMigrationFlocksShaderWgsl,
  createMigrationFlocksPass,
  MIGRATION_FLOCKS_SHADER_F16_WGSL,
  MIGRATION_FLOCKS_SHADER_WGSL,
  type MigrationFlocksDebugOverride,
  MigrationFlocksPass,
  type MigrationFlocksPassOptions,
} from './migration-flocks/pass.ts';
export {
  MIGRATION_FLOCKS_FLAG,
  MIGRATION_FLOCKS_HDR_CAP,
  MIGRATION_FLOCKS_PASS_ORDER,
  type MigrationFlocksPackOptions,
  type MigrationFlocksPassStats,
  type MigrationFlocksSkipReason,
  type MigrationFlocksState,
  type MigrationSeasonQuarter,
} from './migration-flocks/types.ts';
export {
  type BeveledPrismOptions,
  type BezierPoint2D,
  buildBeveledPolygonRing,
  buildBeveledPrism,
  type ChamferBoxOptions,
  type ComputeCreaseNormalsOptions,
  type CubicBezierSegment2D,
  chamferBox,
  computeCornerNormalsTs,
  computeCreaseNormals,
  computeCreaseNormalsTs,
  computeCreaseNormalsWasm,
  computeSignedVolume,
  computeVertexCentroid,
  type LatheBezierOptions,
  latheBezierProfile,
  type MeshGeometry,
  type MeshInput,
  type NormalWeightMode,
  type OrientOutwardCwOptions,
  type OrientOutwardCwResult,
  type OutwardOrientationMode,
  orientOutwardCw,
  type ProfilePoint2D,
  packMeshVec4Pair,
  type RingPoint2D,
  sampleBezierProfile2D,
  sampleCubicBezier2D,
  type Vec3,
  type VerifyOutwardCwResult,
  verifyOutwardCw,
  type WeldVerticesOptions,
  weldVertices,
} from './models/mesh-ops/index.ts';
export {
  createOrbitalRelaysPass,
  ORBITAL_RELAYS_SHADER_F16_WGSL,
  ORBITAL_RELAYS_SHADER_WGSL,
  OrbitalRelaysPass,
} from './orbital-relays/pass.ts';
export {
  ORBITAL_RELAYS_FLAG,
  ORBITAL_RELAYS_MAX_HDR,
  ORBITAL_RELAYS_PASS_ORDER,
  type OrbitalRelaysHabitatMode,
  type OrbitalRelaysOptions,
  type OrbitalRelaysOverride,
  type OrbitalRelaysSkipReason,
} from './orbital-relays/types.ts';
export {
  createRimLaunchPlumesPass,
  RIM_LAUNCH_PLUMES_SHADER_F16_WGSL,
  RIM_LAUNCH_PLUMES_SHADER_WGSL,
  RimLaunchPlumesPass,
} from './rim-launch-plumes/pass.ts';
export {
  RIM_LAUNCH_PLUMES_FLAG,
  RIM_LAUNCH_PLUMES_MAX_HDR,
  RIM_LAUNCH_PLUMES_PASS_ORDER,
  type RimLaunchHabitatMode,
  type RimLaunchOptions,
  type RimLaunchOverride,
  type RimLaunchSkipReason,
} from './rim-launch-plumes/types.ts';
export {
  buildRimWallPlumesShaderWgsl,
  createRimWallPlumesPass,
  RIM_WALL_PLUMES_SHADER_F16_WGSL,
  RIM_WALL_PLUMES_SHADER_WGSL,
  type RimWallPlumesDebugOverride,
  RimWallPlumesPass,
  type RimWallPlumesPassOptions,
} from './rim-wall-plumes/pass.ts';
export {
  RIM_WALL_PLUMES_FLAG,
  RIM_WALL_PLUMES_HDR_CAP,
  RIM_WALL_PLUMES_PASS_ORDER,
  type RimWallPlumesHabitatMode,
  type RimWallPlumesPackOptions,
  type RimWallPlumesPassStats,
  type RimWallPlumesSkipReason,
} from './rim-wall-plumes/types.ts';
export {
  RING_PULSE_MEET_AT,
  type RingPulseTiming,
  ringPulseSeenAt,
  ringPulseTiming,
} from './ring-pulse/model.ts';
export { RING_PULSE_SHADER_WGSL, RingPulsePass } from './ring-pulse/pass.ts';
export { RING_PULSE_FLAG, RING_PULSE_PASS_ORDER, type RingPulseInput } from './ring-pulse/types.ts';
export {
  SEASON_DRY_MAX,
  SEASON_LOOK_WGSL,
  SEASON_LUMA,
  SEASON_SNOW_SLOPE_EDGES,
  SEASON_SNOW_UP_EDGES,
  SEASON_STRAW,
  seasonBloomCpu,
  seasonDryTintCpu,
  seasonLeafCpu,
  seasonPhaseCpu,
  seasonSnowLineMCpu,
  seasonSnowOnFlatCpu,
  seasonTurnTintCpu,
} from './season-look/index.ts';
export {
  blendEcologySeasonState,
  blendSeasonLook,
  blendWeatherSeasonSample,
  createSetterChannel,
  type EcologySeasonTarget,
  ecologySeasonChannel,
  type SeasonLookTarget,
  type SetterChannel,
  type SetterChannelOptions,
  seasonLookChannel,
  type WeatherSeasonTarget,
  weatherSeasonChannel,
} from './season-preview/channel.ts';
export { SeasonPreview } from './season-preview/preview.ts';
export {
  SEASON_MAX_KEYFRAMES,
  SEASON_PREPARE_BUDGET_MS,
  SEASON_SHOW_GPU_BUDGET_MS,
  SEASON_SLICE_BUDGET_MS,
  type SeasonChannel,
  type SeasonPreviewOptions,
  type SeasonPreviewStats,
  type SeasonSlot,
  YEAR_SCRUB_FLAG,
} from './season-preview/types.ts';
export {
  bracketSeasonDayInto,
  SEASON_KEYFRAMES_HERO,
  SEASON_KEYFRAMES_LAPTOP,
  SEASON_KEYFRAMES_MIN,
  type SeasonBracket,
  seasonKeyframeCountForQuality,
  seasonKeyframeDay,
  wrapSeasonDay,
} from './season-preview/year.ts';
export * from './shadow-squares/public.ts';
export {
  buildShelterHearthShaderWgsl,
  createShelterHearthPass,
  SHELTER_HEARTH_SHADER_F16_WGSL,
  SHELTER_HEARTH_SHADER_WGSL,
  type ShelterHearthDebugOverride,
  ShelterHearthPass,
  type ShelterHearthPassOptions,
} from './shelter-hearth/pass.ts';
export {
  SHELTER_HEARTH_FLAG,
  SHELTER_HEARTH_HDR_CAP,
  SHELTER_HEARTH_PASS_ORDER,
  type ShelterHearthHeightSampler,
  type ShelterHearthPackOptions,
  type ShelterHearthPassStats,
  type ShelterHearthSkipReason,
  type ShelterHearthSource,
} from './shelter-hearth/types.ts';
export { clusterBrightness, farFireRelPosInto, splitSignalFires } from './signal-fires/far.ts';
export { SIGNAL_FIRES_SHADER_WGSL, SignalFiresPass } from './signal-fires/pass.ts';
export {
  SIGNAL_FIRES_FLAG,
  SIGNAL_FIRES_MAX_FAR,
  SIGNAL_FIRES_MAX_NEAR,
  SIGNAL_FIRES_NEAR_MAX_DISTANCE_M,
  SIGNAL_FIRES_PASS_ORDER,
  SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE,
  type SignalFireRenderInput,
} from './signal-fires/types.ts';
export {
  CYLINDER_LIGHT_SOURCES_FLAG,
  CYLINDER_SOURCES_HERO,
  CYLINDER_SOURCES_LAPTOP,
  type CylinderSourcesMode,
  cylinderSourcesTierForQuality,
} from './sky/cylinder-sources.ts';
export { frameLightAtInto } from './sky/light-compat.ts';
export {
  type BuildOneillCylinderOptions,
  buildOneillCylinderRingSpec,
  type EndCapHit,
  type ExternalSolarMirrorHit,
  encodeOneillWallSentinel,
  intersectEndCaps,
  intersectExternalSolarMirror,
  isCappedCylinder,
  isOneillWindowStrip,
  ONEILL_CYLINDER_FLAG,
  ONEILL_CYLINDER_PRESETS,
  type OneillCylinderPreset,
  type OneillCylinderPresetAliasId,
  type OneillCylinderPresetId,
  ringEndsOf,
  SKY_ENDCAP_SENTINEL,
  windowBandPairCount,
} from './sky/oneill.ts';
export {
  buildSubsunGlitterShaderWgsl,
  createSubsunGlitterPass,
  SUBSUN_GLITTER_SHADER_F16_WGSL,
  SUBSUN_GLITTER_SHADER_WGSL,
  SubsunGlitterPass,
  type SubsunGlitterPassOptions,
} from './subsun-glitter/pass.ts';
export {
  SUBSUN_GLITTER_FLAG,
  SUBSUN_GLITTER_HDR_CAP,
  SUBSUN_GLITTER_PASS_ORDER,
  type SubsunGlitterDebugOverride,
  type SubsunGlitterHabitatMode,
  type SubsunGlitterPassStats,
  type SubsunGlitterSkipReason,
} from './subsun-glitter/types.ts';
export * from './survival-cues/public.ts';
export type { TileSlot } from './terrain/cache.ts';
export {
  type ApplyProvinceMutationOptions,
  applyRingProvinceMutation,
  EXTENDED_SURFACE_IDS_19,
  type ExtendedSurfaceId19,
  type MutatedProvinceSurfaceSet,
  type RingProvinceMutation,
  resolveMutatedSurfaceIndex,
} from './terrain/materials/province-mutations.ts';
export type { TerrainTileSource } from './terrain/pass.ts';
export {
  ALIEN_CANOPY_ARCHETYPES,
  type AlienCanopyArchetype,
  CANOPY_ARCHETYPE_PROFILES,
  type CanopyArchetypeRenderProfile,
  type FloraGrammarInput,
  FROND_CARD_COUNT,
  FROND_CARD_IDS,
  FROND_CARD_INDEX,
  type FrondCardId,
  packFloraGrammarPalette,
  resolveFrondCardIndexForSpecies,
  SPECIES_FROND_META_BYTES,
  SPECIES_FROND_META_FLOATS,
} from './trees/canopy-archetypes.ts';
export {
  createFrondCardBindGroupLayout,
  createFrondCardLibrary,
  createTreeMeshBindGroup,
  createTreeMeshBindGroupLayout,
  FROND_ASSETS_BASE_PATH,
  FROND_CARD_LOD0_WGSL,
  FROND_UNIFORMS_BYTES,
  type FrondCardLibrary,
  type FrondCardLibraryState,
  type FrondManifestCardSpec,
  type FrondManifestFileRef,
  type ParsedFrondManifest,
  parseFrondManifest,
  resolveSafeFrondCardUrl,
  startFrondCardStreaming,
} from './trees/frond-cards.ts';
export { type RenderWorker, type RenderWorkerHooks, startRenderWorker } from './worker.ts';
export { buildStampAtlasTexture, evaluateStampSdf } from './world-markings/atlas.ts';
export {
  createWorldMarkingsPass,
  packVisibleMarkingsInto,
  WORLD_MARKINGS_SHADER_WGSL,
  WorldMarkingsPass,
} from './world-markings/pass.ts';
export {
  DECAL_INSTANCE_BYTES,
  DECAL_INSTANCE_FLOATS,
  MARKING_ATLAS_COLS,
  MARKING_ATLAS_ROWS,
  MARKING_ATLAS_SIZE,
  MARKING_DRAW_DISTANCE_M,
  MARKING_FADE_START_M,
  MARKING_PIGMENT_IDS,
  MARKING_PIGMENT_RENDER_SPECS,
  MARKING_STAMP_COUNT,
  MARKING_STAMP_IDS,
  MARKING_STAMP_INDEX,
  MAX_VISIBLE_DECALS,
  type MarkingPigmentId,
  type MarkingPigmentRenderSpec,
  type MarkingStampId,
  type StampAtlasTexture,
  WORLD_MARKINGS_FLAG,
  WORLD_MARKINGS_PASS_ORDER,
  type WorldMarkingRenderItem,
} from './world-markings/types.ts';
export { buildMarkingsGallery, type MarkingsWorkbenchOptions } from './world-markings/workbench.ts';
export {
  createWorldScreensPass,
  WORLD_SCREEN_MIP_FORMAT,
  WorldScreensPass,
  type WorldScreensPassStats,
  type WorldScreensSkipReason,
} from './world-screens/pass.ts';
export {
  hitWorldScreen,
  MAX_WORLD_SCREENS,
  WORLD_SCREENS_FLAG,
  WORLD_SCREENS_PASS_ORDER,
  type WorldScreenHit,
  type WorldScreenInput,
  type WorldScreenPose,
  type WorldScreenRay,
  worldScreenBasis,
  worldScreenRayFromView,
} from './world-screens/screens.ts';
