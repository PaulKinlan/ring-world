// Specialization constant builders for TerrainPass WGSL pipeline variants.

export function buildM1SpecConstants(key: number): Record<string, number> {
  return {
    TER_HAS_AO: (key & 1) !== 0 ? 1 : 0,
    TER_HAS_DETAIL: (key & 2) !== 0 ? 1 : 0,
    TER_HAS_SUPPRESS: (key & 4) !== 0 ? 1 : 0,
    TER_HAS_WINDOW_CUTOUT: (key & 8) !== 0 ? 1 : 0,
    TER_HAS_WATER: (key & 32) !== 0 ? 1 : 0,
    TER_HAS_DIG_CUTOUT: (key & 64) !== 0 ? 1 : 0,
    TER_HAS_RIM_FACE: (key & 128) !== 0 ? 1 : 0,
    TER_HAS_SEASON: (key & 256) !== 0 ? 1 : 0,
    TER_HAS_FAR_OCEAN_REFL: 1,
    TER_HAS_MAT_FOOTPRINT: 1,
  };
}

export function buildSurfSpecConstants(key: number): Record<string, number> {
  return {
    TER_HAS_AO: (key & 1) !== 0 ? 1 : 0,
    TER_HAS_DETAIL: 0,
    TER_HAS_SUPPRESS: (key & 2) !== 0 ? 1 : 0,
    TER_HAS_STRATA: (key & 4) !== 0 ? 1 : 0,
    TER_HAS_CANOPY: (key & 8) !== 0 ? 1 : 0,
    TER_HAS_SNOW: (key & 16) !== 0 ? 1 : 0,
    TER_HAS_WET: (key & 32) !== 0 ? 1 : 0,
    TER_HAS_TRIPLANAR: (key & 64) !== 0 ? 1 : 0,
    TER_HAS_GEOLOGY: (key & 128) !== 0 ? 1 : 0,
    TER_HAS_FINE: (key & 256) !== 0 ? 1 : 0,
    TER_MAX_2_LAYERS: (key & 512) !== 0 ? 1 : 0,
    TER_HAS_WINDOW_CUTOUT: (key & 1024) !== 0 ? 1 : 0,
    TER_HAS_WATER: (key & 4096) !== 0 ? 1 : 0,
    TER_HAS_DIG_CUTOUT: (key & 8192) !== 0 ? 1 : 0,
    TER_HAS_RIM_FACE: (key & 16384) !== 0 ? 1 : 0,
    TER_HAS_NEAR_SHADOW: (key & 32768) !== 0 ? 1 : 0,
    TER_HAS_SEASON: (key & 65536) !== 0 ? 1 : 0,
    TER_HAS_FAR_OCEAN_REFL: 0,
    // Keep 5-tap shoreline AA on coastal/water buckets; dry < 374 m buckets use 1-tap hardware bilinear (#5834).
    TER_HAS_MAT_FOOTPRINT: (key & 4096) !== 0 ? 1 : 0,
    TER_HAS_NORMAL_ROUGHNESS: 0,
    TER_SURFACES_ACTIVE: 1,
  };
}

export function buildSurfFarSpecConstants(key: number): Record<string, number> {
  return {
    TER_HAS_DETAIL: 0,
    TER_HAS_SUPPRESS: (key & 1) !== 0 ? 1 : 0,
    TER_HAS_STRATA: (key & 2) !== 0 ? 1 : 0,
    TER_HAS_CANOPY: (key & 4) !== 0 ? 1 : 0,
    TER_HAS_SNOW: (key & 8) !== 0 ? 1 : 0,
    TER_HAS_GEOLOGY: (key & 16) !== 0 ? 1 : 0,
    TER_HAS_WINDOW_CUTOUT: (key & 32) !== 0 ? 1 : 0,
    TER_HAS_WATER: (key & 128) !== 0 ? 1 : 0,
    TER_HAS_DIG_CUTOUT: (key & 256) !== 0 ? 1 : 0,
    TER_HAS_WET: (key & 512) !== 0 ? 1 : 0,
    TER_HAS_RIM_FACE: (key & 1024) !== 0 ? 1 : 0,
    TER_HAS_SEASON: (key & 2048) !== 0 ? 1 : 0,
    TER_HAS_FAR_OCEAN_REFL: 1,
    TER_HAS_MAT_FOOTPRINT: 0,
    TER_MAX_2_LAYERS: 1,
    TER_HAS_NORMAL_ROUGHNESS: 0,
    TER_SURFACES_ACTIVE: 1,
  };
}

export function buildPrepassLeanSpecConstants(key: number): Record<string, number> {
  return {
    TER_HAS_WATER: (key & 32) !== 0 ? 1 : 0,
  };
}

export function buildPrepassFarLeanSpecConstants(_key: number): Record<string, number> {
  return {};
}

export function buildPrepassSpecConstants(key: number): Record<string, number> {
  const surfaces = (key & 1) !== 0;
  const cutout = (key & 2) !== 0 ? 1 : 0;
  const water = (key & 32) !== 0 ? 1 : 0;
  const digCutout = (key & 128) !== 0 ? 1 : 0;
  const rimFace = (key & 256) !== 0 ? 1 : 0;
  if (!surfaces) {
    return {
      TER_SURFACES_ACTIVE: 0,
      TER_HAS_WINDOW_CUTOUT: cutout,
      TER_HAS_WATER: water,
      TER_HAS_DIG_CUTOUT: digCutout,
      TER_HAS_RIM_FACE: rimFace,
    };
  }
  return {
    TER_SURFACES_ACTIVE: 1,
    TER_HAS_WINDOW_CUTOUT: cutout,
    TER_HAS_WATER: water,
    TER_HAS_DIG_CUTOUT: digCutout,
    TER_HAS_RIM_FACE: rimFace,
    TER_HAS_SNOW: (key & 4) !== 0 ? 1 : 0,
    TER_HAS_WET: (key & 8) !== 0 ? 1 : 0,
    TER_MAX_2_LAYERS: (key & 16) !== 0 ? 1 : 0,
  };
}

export function buildPrepassFarSpecConstants(key: number): Record<string, number> {
  return {
    TER_HAS_WINDOW_CUTOUT: (key & 1) !== 0 ? 1 : 0,
    TER_HAS_DIG_CUTOUT: (key & 8) !== 0 ? 1 : 0,
    TER_HAS_RIM_FACE: (key & 16) !== 0 ? 1 : 0,
  };
}

function buildVertSpecConstants(
  hasWater: boolean,
  hasSuppress: boolean,
  hasCutout: boolean,
  hasRimFace: boolean,
): Record<string, number> {
  return {
    TER_HAS_WATER: hasWater ? 1 : 0,
    TER_HAS_SUPPRESS: hasSuppress ? 1 : 0,
    TER_HAS_WINDOW_CUTOUT: hasCutout ? 1 : 0,
    TER_HAS_RIM_FACE: hasRimFace ? 1 : 0,
  };
}

export function buildM1VertSpecConstants(key: number): Record<string, number> {
  const hasWater = (key & 32) !== 0;
  return buildVertSpecConstants(
    hasWater,
    hasWater && (key & 4) !== 0,
    (key & 8) !== 0,
    (key & 128) !== 0,
  );
}

export function buildSurfVertSpecConstants(key: number): Record<string, number> {
  const hasWater = (key & 4096) !== 0;
  return buildVertSpecConstants(
    hasWater,
    hasWater && (key & 2) !== 0,
    (key & 1024) !== 0,
    (key & 16384) !== 0,
  );
}

export function buildSurfFarVertSpecConstants(key: number): Record<string, number> {
  const hasWater = (key & 128) !== 0;
  return buildVertSpecConstants(
    hasWater,
    hasWater && (key & 1) !== 0,
    (key & 32) !== 0,
    (key & 1024) !== 0,
  );
}

export function buildPrepassVertSpecConstants(key: number): Record<string, number> {
  return buildVertSpecConstants(
    (key & 32) !== 0,
    (key & 64) !== 0,
    (key & 2) !== 0,
    (key & 256) !== 0,
  );
}

export function buildPrepassFarVertSpecConstants(key: number): Record<string, number> {
  return buildVertSpecConstants(
    (key & 2) !== 0,
    (key & 4) !== 0,
    (key & 1) !== 0,
    (key & 16) !== 0,
  );
}
