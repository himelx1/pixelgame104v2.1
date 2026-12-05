/**
 * Central configuration for EIGHT V1 procedural world generation,
 * isometric projection, chunk streaming, and movement.
 */
export const WORLD_CONFIG = {
  // Logical world grid (512 x 512 = 262,144 tiles, 16 x 16 = 256 chunks)
  WORLD_SIZE: 512,
  CHUNK_SIZE: 32,
  CHUNKS_PER_SIDE: 16, // 512 / 32

  // True 2:1 isometric logical tile dimensions (in screen pixels at zoom 1)
  TILE_WIDTH: 64,
  TILE_HEIGHT: 32,
  TILE_HALF_W: 32,
  TILE_HALF_H: 16,

  // Pixel art grid: every art pixel is rendered 2x2 logical screen pixels
  // so tiles, cliffs, trees, bushes, rocks, and character share 1 uniform density.
  ART_SCALE: 2,
  ART_TILE_W: 32,
  ART_TILE_H: 16,
  ART_TILE_HALF_W: 16,
  ART_TILE_HALF_H: 8,

  // Discrete terrain elevation tiers (0..8)
  // Step height is 4 art-px = 8 screen-px (< TILE_HALF_H = 16) so cliffs look crisp
  // and terraced without obscuring lower walkable tiles behind them.
  MAX_ELEV_TIER: 8,
  ELEV_STEP_ART_PX: 4,
  ELEV_STEP_PX: 8,

  // Noise & environmental field parameters
  ELEVATION: {
    continentFreq: 0.0042,
    continentOctaves: 4,
    continentPersistence: 0.52,
    continentLacunarity: 2.05,
    warpFreq: 0.0055,
    warpAmp: 46,
    hillFreq: 0.015,
    hillOctaves: 3,
    ridgeFreq: 0.0075,
    ridgeOctaves: 3,
    detailFreq: 0.055,
    detailAmp: 0.045,
    lowlandThreshold: 0.31,
    hillThreshold: 0.62,
    mountainThreshold: 0.78,
  },

  TEMPERATURE: {
    regionalFreq: 0.0036,
    regionalOctaves: 4,
    regionalPersistence: 0.5,
    regionalLacunarity: 2.0,
    warpFreq: 0.0048,
    warpAmp: 38,
    localFreq: 0.024,
    localAmp: 0.065,
    latitudeStrength: 0.34,
    elevationCoolingStart: 0.52,
    elevationCoolingRate: 1.08,
  },

  MOISTURE: {
    regionalFreq: 0.004,
    regionalOctaves: 4,
    regionalPersistence: 0.52,
    regionalLacunarity: 2.0,
    warpFreq: 0.005,
    warpAmp: 42,
    mediumFreq: 0.014,
    mediumAmp: 0.16,
    localFreq: 0.04,
    localAmp: 0.05,
    waterHumidityRadius: 9,
    waterHumidityBoost: 0.24,
  },

  // Biome classifier transition sharpness (higher = crisper border, lower = wider blend)
  BIOME: {
    snowTempCenter: 0.27,
    snowTempWidth: 0.11,
    desertMoistureCenter: 0.44,
    desertMoistureWidth: 0.11,
    desertMinTemp: 0.36,
    desertTempWidth: 0.1,
    blendSharpness: 2.35,
  },

  // Hydrology / drainage parameters
  WATER: {
    lakeElevationThreshold: 0.195,
    depressionLakeMinDepth: 0.022,
    minLakeTiles: 32,
    riverAccumThreshold: 540,
    majorRiverAccumThreshold: 2400,
    wideRiverAccumThreshold: 8000,
    minSourceElevation: 0.58,
    maxExtraSources: 6,
    pondCountTarget: 52,
    pondMinMoisture: 0.55,
    pondMinElev: 0.25,
    pondMaxElev: 0.54,
    pondMaxSlope: 0.018,
    pondMinSpacing: 24,
  },

  // Vegetation placement & density parameters
  VEGETATION: {
    densityFreq: 0.022,
    densityOctaves: 3,
    microDensityFreq: 0.075,
    treeCellSize: 3, // Jittered grid cell size in tiles for Poisson-like spacing
    treeMinDistForest: 2.05,
    treeMinDistDesert: 3.1,
    treeMinDistSnow: 2.45,
    autumnPatchFreq: 0.014,
  },

  // Chunk streaming & camera
  STREAMING: {
    loadBufferChunks: 1,
    unloadBufferChunks: 2,
    maxChunkBakesPerFrame: 2,
  },

  CAMERA: {
    defaultZoom: 1.0,
    minZoom: 0.5,
    maxZoom: 2.25,
    zoomStep: 0.25,
    followLerp: 0.14,
  },

  // Player movement
  PLAYER: {
    speedTilesPerSec: 4.8,
    collisionRadius: 0.28,
    worldEdgeMargin: 4,
    spawnEdgeMargin: 64,
  },
} as const;
