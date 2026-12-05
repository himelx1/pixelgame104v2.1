export enum BiomeId {
  Normal = 0,
  Desert = 1,
  Snow = 2,
}

export const BIOME_LABELS: Record<BiomeId, string> = {
  [BiomeId.Normal]: 'Forest',
  [BiomeId.Desert]: 'Desert',
  [BiomeId.Snow]: 'Snow',
};

export enum WaterType {
  None = 0,
  River = 1,
  Lake = 2,
  Pond = 3,
}

export enum WaterDepth {
  Land = 0,
  Shallow = 1,
  Medium = 2,
  Deep = 3,
}

export type TreeVariant =
  | 'normal_green'
  | 'normal_deep'
  | 'oak'
  | 'birch'
  | 'pine'
  | 'pine_snow'
  | 'autumn_orange'
  | 'autumn_yellow'
  | 'desert_dry'
  | 'desert_sparse'
  | 'snow_frosted'
  | 'winter_bare';

export type PropKind = 'tree' | 'bush' | 'rock' | 'log' | 'plant' | 'ground';

export type ResourceNodeKind =
  | 'tree'
  | 'fruit_tree'
  | 'banana_tree'
  | 'coconut_palm'
  | 'rock'
  | 'coal_rock'
  | 'berry_bush'
  | 'carrot'
  | 'potato'
  | 'tomato'
  | 'cabbage'
  | 'corn'
  | 'onion'
  | 'mushroom'
  | 'branch'
  | 'stone_pickup'
  | 'fiber'
  | 'herb'
  | 'decor';

export interface VegetationInstance {
  id: number;
  /** Stable deterministic global identifier for persistent save/load tracking */
  nodeId: string;
  kind: PropKind;
  resourceKind: ResourceNodeKind;
  textureKey: string;
  /** Visual texture when harvested (apples picked, berries gathered, veggies harvested) */
  emptyTextureKey?: string;
  shadowKey: string;
  /** Global floating-point tile coordinate of ground anchor */
  tileX: number;
  tileY: number;
  /** Integer tile elevation tier at ground anchor */
  elevTier: number;
  /** Slight deterministic scale multiplier for silhouette diversity */
  scale: number;
  /** Mirror horizontally for extra non-repetitive silhouettes */
  flipX: boolean;
  /** Solid ground collision radius in tiles (0 = walkable) */
  collisionRadius: number;
  /** Optional subtle vertical shadow offset in art pixels */
  shadowScale: number;
  /** Maximum durability hits for trees/rocks */
  maxHp?: number;
  /** Game-minutes before harvested fruit/berries/veggies/ground items regrow */
  regenGameMin?: number;
}

export interface SpawnPoint {
  tileX: number;
  tileY: number;
  elevTier: number;
}

export interface BiomeCoverageStats {
  normalPct: number;
  desertPct: number;
  snowPct: number;
  waterPct: number;
  riverTiles: number;
  lakeTiles: number;
  pondTiles: number;
}

/**
 * Compact global 512 x 512 environmental maps stored in flat TypedArrays (~5.5 MB total).
 * All chunk rendering, collision queries, and vegetation placement read from these arrays.
 */
export interface WorldData {
  readonly seed: string;
  readonly rootSeed: number;
  readonly size: number;
  readonly chunkSize: number;
  readonly chunksPerSide: number;

  /** Normalized continuous elevation [0, 1] */
  readonly elevation: Float32Array;
  /** Discrete isometric terrace level [0..MAX_ELEV_TIER] */
  readonly elevTier: Uint8Array;
  /** Normalized continuous temperature [0, 1] */
  readonly temperature: Float32Array;
  /** Normalized continuous moisture [0, 1] (includes riverbank humidity boost) */
  readonly moisture: Float32Array;
  /** Dominant biome id (0=Normal/Forest, 1=Desert, 2=Snow) */
  readonly biome: Uint8Array;
  /** Normalized biome blend weights quantized to 0..255 (sum ~= 255) */
  readonly normalWeight: Uint8Array;
  readonly desertWeight: Uint8Array;
  readonly snowWeight: Uint8Array;
  /** Water classification (0=None, 1=River, 2=Lake, 3=Pond) */
  readonly waterType: Uint8Array;
  /** Water depth (0=Land, 1=Shallow, 2=Medium, 3=Deep) */
  readonly waterDepth: Uint8Array;
  /** Bitmask of waterfall drops (bit 1 = left face drop to gy+1, bit 2 = right face drop to gx+1) */
  readonly waterfallMask: Uint8Array;
  /** D8 flow accumulation (clamped to Uint16 for compact debugging & width queries) */
  readonly flowAccum: Uint16Array;
  /** Precomputed local vegetation density field [0..255] */
  readonly vegDensity: Uint8Array;
  /** Autumn accent field [0..255] for coherent orange/yellow forest groves */
  readonly autumnField: Uint8Array;
  /** Validated initial spawn point inside Normal/Forest biome */
  readonly spawn: SpawnPoint;
  /** Generation telemetry */
  readonly generationMs: number;
  readonly stats: BiomeCoverageStats;
}

export type GenerationStageCallback = (stage: string, progress: number) => void;

export interface DebugSnapshot {
  seed: string;
  tileX: number;
  tileY: number;
  elevTier: number;
  biome: string;
  biomeWeights: { forest: number; desert: number; snow: number };
  waterLabel: string;
  chunkX: number;
  chunkY: number;
  loadedChunks: number;
  totalChunks: number;
  fps: number;
  generationStatus: string;
  rendererType: string;
  zoom: number;
  stats: BiomeCoverageStats;
}
