import { WORLD_CONFIG } from '../config/worldConfig';
import {
  clamp01,
  normalizeFieldPercentile,
  SeededNoise2D,
  smoothstep,
} from '../math/Noise';
import { SeedManager } from '../math/SeedManager';
import { classifyWorldBiomes } from './BiomeClassifier';
import {
  BiomeCoverageStats,
  BiomeId,
  GenerationStageCallback,
  SpawnPoint,
  WaterType,
  WorldData,
} from './types';
import { fillDepressionsPriorityFlood, generateHydrology } from './WaterGenerator';

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => resolve());
    } else {
      setTimeout(resolve, 0);
    }
  });
}

/**
 * Convert continuous normalized elevation [0, 1] into smooth terraced discrete tiers (0..MAX_ELEV_TIER).
 * Keeps lowlands gently open while sculpting distinct rolling hills and alpine plateaus.
 */
function elevationToTier(e: number): number {
  if (e < 0.24) return 0;
  if (e < 0.36) return 1;
  if (e < 0.48) return 2;
  if (e < 0.58) return 3;
  if (e < 0.67) return 4;
  if (e < 0.75) return 5;
  if (e < 0.82) return 6;
  if (e < 0.89) return 7;
  return 8;
}

/**
 * Select a validated, scenic starting location inside the Normal / Forest biome:
 * - Walkable dry terrain (not water or shoreline cliff)
 * - Relatively flat surrounding radius
 * - Safely away from world borders
 * - Moderate lush vegetation nearby (not barren, not suffocatingly jammed)
 * - Slight bonus when a river or lake is within pleasant exploration distance (12..40 tiles)
 */
function findValidForestSpawn(
  size: number,
  elevation: Float32Array,
  elevTier: Uint8Array,
  biome: Uint8Array,
  normalWeight: Uint8Array,
  waterType: Uint8Array,
  vegDensity: Uint8Array,
  seedManager: SeedManager
): SpawnPoint {
  const margin = WORLD_CONFIG.PLAYER.spawnEdgeMargin;
  const center = size * 0.5;
  let bestScore = -Infinity;
  let bestX = Math.floor(center);
  let bestY = Math.floor(center);

  // Coarse deterministic scan across interior tiles (stride 6 -> ~4,000 spots)
  const rng = seedManager.createStream('spawn_jitter');
  const stride = 6;
  for (let y = margin; y < size - margin; y += stride) {
    for (let x = margin; x < size - margin; x += stride) {
      const idx = y * size + x;
      if (biome[idx] !== BiomeId.Normal) continue;
      if (normalWeight[idx] < 210) continue;
      if (waterType[idx] !== WaterType.None) continue;

      const t0 = elevTier[idx];
      if (t0 < 1 || t0 > 4) continue;

      // Verify a dry, flat 5x5 landing pad
      let clearPad = true;
      let flatScore = 0;
      for (let dy = -2; dy <= 2 && clearPad; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const nIdx = (y + dy) * size + (x + dx);
          if (waterType[nIdx] !== WaterType.None) {
            clearPad = false;
            break;
          }
          const diff = Math.abs(elevTier[nIdx] - t0);
          if (diff > 1) {
            clearPad = false;
            break;
          }
          if (diff === 0) flatScore++;
        }
      }
      if (!clearPad) continue;

      // Prefer moderate-high forest purity in surrounding 16-tile ring
      let forestNeighbors = 0;
      let scenicWaterBonus = 0;
      for (let oy = -18; oy <= 18; oy += 6) {
        for (let ox = -18; ox <= 18; ox += 6) {
          const nIdx = (y + oy) * size + (x + ox);
          if (biome[nIdx] === BiomeId.Normal) forestNeighbors++;
          if (waterType[nIdx] !== WaterType.None) {
            const d = Math.hypot(ox, oy);
            if (d >= 7 && d <= 20) scenicWaterBonus = Math.max(scenicWaterBonus, 14);
          }
        }
      }

      // Prefer inviting vegetation density around 0.55 (trees nearby without claustrophobia)
      const dens = vegDensity[idx] / 255;
      const densScore = 12 * (1 - Math.abs(dens - 0.55) * 1.8);

      // Gentle preference toward central world region so all 3 biomes are reachable
      const distCenter = Math.hypot(x - center, y - center) / (size * 0.5);
      const centerScore = (1 - distCenter) * 10;

      // Prefer gentle slope in continuous elevation
      const slope =
        Math.abs(elevation[idx + 1] - elevation[idx - 1]) +
        Math.abs(elevation[idx + size] - elevation[idx - size]);
      const slopeScore = Math.max(0, 8 - slope * 250);

      const score =
        flatScore * 0.9 +
        forestNeighbors * 0.45 +
        scenicWaterBonus +
        densScore +
        centerScore +
        slopeScore +
        rng() * 0.5;

      if (score > bestScore) {
        bestScore = score;
        bestX = x;
        bestY = y;
      }
    }
  }

  // Fallback spiral search if a pathological seed had no strict match
  if (bestScore === -Infinity) {
    for (let r = 0; r < size / 2 - 8; r += 2) {
      for (let a = 0; a < 16; a++) {
        const ang = (a / 16) * Math.PI * 2;
        const tx = Math.floor(center + Math.cos(ang) * r);
        const ty = Math.floor(center + Math.sin(ang) * r);
        const idx = ty * size + tx;
        if (waterType[idx] === WaterType.None) {
          return { tileX: tx + 0.5, tileY: ty + 0.5, elevTier: elevTier[idx] };
        }
      }
    }
  }

  return {
    tileX: bestX + 0.5,
    tileY: bestY + 0.5,
    elevTier: elevTier[bestY * size + bestX],
  };
}

/**
 * Compute summary biome & water coverage metrics for debug readout and verification.
 */
function computeStats(
  biome: Uint8Array,
  waterType: Uint8Array,
  riverTiles: number,
  lakeTiles: number,
  pondTiles: number
): BiomeCoverageStats {
  const n = biome.length;
  let norm = 0;
  let des = 0;
  let snow = 0;
  let water = 0;
  for (let i = 0; i < n; i++) {
    if (waterType[i] !== WaterType.None) water++;
    const b = biome[i];
    if (b === BiomeId.Normal) norm++;
    else if (b === BiomeId.Desert) des++;
    else snow++;
  }
  const toPct = (v: number) => Math.round((v / n) * 1000) / 10;
  return {
    normalPct: toPct(norm),
    desertPct: toPct(des),
    snowPct: toPct(snow),
    waterPct: toPct(water),
    riverTiles,
    lakeTiles,
    pondTiles,
  };
}

/**
 * Full deterministic asynchronous 512 x 512 world generator.
 * Yields between stages so mobile browsers stay responsive with zero UI freeze.
 */
export async function generateWorldAsync(
  seedInput?: string,
  onProgress?: GenerationStageCallback,
  abortSignal?: { cancelled: boolean }
): Promise<WorldData> {
  const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const size = WORLD_CONFIG.WORLD_SIZE;
  const n = size * size;
  const seedManager = new SeedManager(seedInput);

  const report = async (stage: string, pct: number) => {
    onProgress?.(stage, pct);
    await yieldToBrowser();
    if (abortSignal?.cancelled) {
      throw new Error('WORLD_GEN_CANCELLED');
    }
  };

  await report('Seeding terrain fields', 6);

  // --- Stage 1: Layered Domain-Warped Elevation Map ---
  const eCfg = WORLD_CONFIG.ELEVATION;
  const elevContinent = new SeededNoise2D(seedManager.getStreamSeed('elev_continent'));
  const elevWarpX = new SeededNoise2D(seedManager.getStreamSeed('elev_warp_x'));
  const elevWarpY = new SeededNoise2D(seedManager.getStreamSeed('elev_warp_y'));
  const elevHill = new SeededNoise2D(seedManager.getStreamSeed('elev_hill'));
  const elevRidge = new SeededNoise2D(seedManager.getStreamSeed('elev_ridge'));
  const elevDetail = new SeededNoise2D(seedManager.getStreamSeed('elev_detail'));

  const elevation = new Float32Array(n);
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const [wx, wy] = elevWarpX.warp(x, y, elevWarpY, eCfg.warpFreq, eCfg.warpAmp);
      const cont = elevContinent.fbm(wx, wy, {
        frequency: eCfg.continentFreq,
        octaves: eCfg.continentOctaves,
        persistence: eCfg.continentPersistence,
        lacunarity: eCfg.continentLacunarity,
      });
      const hills = elevHill.fbm(x, y, {
        frequency: eCfg.hillFreq,
        octaves: eCfg.hillOctaves,
        persistence: 0.48,
        lacunarity: 2.0,
      });
      const ridges = elevRidge.ridged(wx * 0.9, wy * 0.9, {
        frequency: eCfg.ridgeFreq,
        octaves: eCfg.ridgeOctaves,
        persistence: 0.5,
        lacunarity: 2.1,
      });
      const detail = (elevDetail.noise2D(x * eCfg.detailFreq, y * eCfg.detailFreq) * 0.5 + 0.5);

      // Amplify ridges only on elevated continental backbones for coherent mountain chains
      const ridgeMask = smoothstep(0.46, 0.78, cont);
      let e =
        cont * 0.58 +
        hills * 0.22 +
        ridges * ridgeMask * 0.34 +
        detail * eCfg.detailAmp;

      // Very gentle outer rim tapering (keeps river outlets draining gracefully off the map edge)
      const nx = (x / (size - 1)) * 2 - 1;
      const ny = (y / (size - 1)) * 2 - 1;
      const edgeDist = Math.max(Math.abs(nx), Math.abs(ny));
      if (edgeDist > 0.88) {
        const taper = smoothstep(0.88, 1.0, edgeDist);
        e -= taper * 0.16;
      }

      elevation[row + x] = e;
    }
  }
  normalizeFieldPercentile(elevation, 0.015, 0.988);

  const elevTier = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    elevTier[i] = elevationToTier(elevation[i]);
  }

  await report('Shaping climate & moisture', 26);

  // --- Stage 2: Temperature & Moisture Fields ---
  const tCfg = WORLD_CONFIG.TEMPERATURE;
  const mCfg = WORLD_CONFIG.MOISTURE;

  const tempReg = new SeededNoise2D(seedManager.getStreamSeed('temp_regional'));
  const tempWarpX = new SeededNoise2D(seedManager.getStreamSeed('temp_warp_x'));
  const tempWarpY = new SeededNoise2D(seedManager.getStreamSeed('temp_warp_y'));
  const tempLocal = new SeededNoise2D(seedManager.getStreamSeed('temp_local'));

  const moistReg = new SeededNoise2D(seedManager.getStreamSeed('moist_regional'));
  const moistWarpX = new SeededNoise2D(seedManager.getStreamSeed('moist_warp_x'));
  const moistWarpY = new SeededNoise2D(seedManager.getStreamSeed('moist_warp_y'));
  const moistMed = new SeededNoise2D(seedManager.getStreamSeed('moist_medium'));
  const moistLocal = new SeededNoise2D(seedManager.getStreamSeed('moist_local'));

  // Seed-rotated subtle climate axis so cold/warm poles shift naturally across seeds
  const axisRng = seedManager.createStream('climate_axis');
  const tempAngle = axisRng() * Math.PI * 2;
  const tCos = Math.cos(tempAngle);
  const tSin = Math.sin(tempAngle);

  const temperature = new Float32Array(n);
  const moisture = new Float32Array(n);
  const invSize = 1 / size;

  for (let y = 0; y < size; y++) {
    const row = y * size;
    const ny = y * invSize - 0.5;
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      const nx = x * invSize - 0.5;

      // Temperature = rotated broad band + domain-warped regional FBM + local variation
      const [twx, twy] = tempWarpX.warp(x, y, tempWarpY, tCfg.warpFreq, tCfg.warpAmp);
      const tRegional = tempReg.fbm(twx, twy, {
        frequency: tCfg.regionalFreq,
        octaves: tCfg.regionalOctaves,
        persistence: tCfg.regionalPersistence,
        lacunarity: tCfg.regionalLacunarity,
      });
      const tLocal = tempLocal.noise2D(x * tCfg.localFreq, y * tCfg.localFreq) * tCfg.localAmp;
      const latBand = clamp01(0.5 + (nx * tCos + ny * tSin) * 1.15);
      temperature[idx] =
        tRegional * (1 - tCfg.latitudeStrength) + latBand * tCfg.latitudeStrength + tLocal;

      // Moisture = independent domain-warped regional FBM + medium & local variation
      const [mwx, mwy] = moistWarpX.warp(x, y, moistWarpY, mCfg.warpFreq, mCfg.warpAmp);
      const mRegional = moistReg.fbm(mwx, mwy, {
        frequency: mCfg.regionalFreq,
        octaves: mCfg.regionalOctaves,
        persistence: mCfg.regionalPersistence,
        lacunarity: mCfg.regionalLacunarity,
      });
      const mMed = moistMed.fbm(x, y, {
        frequency: mCfg.mediumFreq,
        octaves: 3,
        persistence: 0.5,
      });
      const mLoc = moistLocal.noise2D(x * mCfg.localFreq, y * mCfg.localFreq) * mCfg.localAmp;
      moisture[idx] = mRegional * 0.78 + mMed * mCfg.mediumAmp + mLoc;
    }
  }

  normalizeFieldPercentile(temperature, 0.02, 0.98);
  normalizeFieldPercentile(moisture, 0.02, 0.98);

  // Apply elevation-based cooling after base normalization so high mountains naturally get snowy
  for (let i = 0; i < n; i++) {
    const e = elevation[i];
    if (e > tCfg.elevationCoolingStart) {
      const cool = (e - tCfg.elevationCoolingStart) * tCfg.elevationCoolingRate;
      temperature[i] = clamp01(temperature[i] - cool);
    }
  }

  await report('Filling drainage basins', 48);

  // --- Stage 3: Priority-Flood Depression Filling ---
  const filledElevation = fillDepressionsPriorityFlood(elevation, size);

  await report('Tracing rivers & lakes', 68);

  // --- Stage 4: Connected D8 Rivers, Basin Lakes, Ponds & Riparian Humidity ---
  const hydro = generateHydrology(
    elevation,
    filledElevation,
    moisture,
    elevTier,
    size,
    seedManager
  );

  await report('Blending biome transitions', 82);

  // --- Stage 5: Smooth Biome Classification & Stored Blend Weights ---
  const biome = new Uint8Array(n);
  const normalWeight = new Uint8Array(n);
  const desertWeight = new Uint8Array(n);
  const snowWeight = new Uint8Array(n);
  classifyWorldBiomes(
    elevation,
    temperature,
    moisture,
    biome,
    normalWeight,
    desertWeight,
    snowWeight
  );

  await report('Mapping forest density', 92);

  // --- Stage 6: Vegetation Density & Autumn Grove Fields ---
  const vCfg = WORLD_CONFIG.VEGETATION;
  const densNoise = new SeededNoise2D(seedManager.getStreamSeed('veg_density'));
  const microDensNoise = new SeededNoise2D(seedManager.getStreamSeed('veg_micro'));
  const autumnNoise = new SeededNoise2D(seedManager.getStreamSeed('veg_autumn'));

  const vegDensity = new Uint8Array(n);
  const autumnField = new Uint8Array(n);
  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      const macro = densNoise.fbm(x, y, {
        frequency: vCfg.densityFreq,
        octaves: vCfg.densityOctaves,
        persistence: 0.55,
      });
      const micro = microDensNoise.noise2D(x * vCfg.microDensityFreq, y * vCfg.microDensityFreq) * 0.5 + 0.5;
      // Contrast slightly so forests alternate between lush thickets and welcoming glades
      const combined = smoothstep(0.18, 0.84, macro * 0.78 + micro * 0.22);
      vegDensity[idx] = Math.round(combined * 255);

      const aut = autumnNoise.fbm(x, y, {
        frequency: vCfg.autumnPatchFreq,
        octaves: 3,
        persistence: 0.5,
      });
      autumnField[idx] = Math.round(aut * 255);
    }
  }

  // --- Stage 7: Intelligent Spawn Selection (Forest Biome) ---
  const spawn = findValidForestSpawn(
    size,
    elevation,
    elevTier,
    biome,
    normalWeight,
    hydro.waterType,
    vegDensity,
    seedManager
  );

  const stats = computeStats(
    biome,
    hydro.waterType,
    hydro.riverTiles,
    hydro.lakeTiles,
    hydro.pondTiles
  );

  const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
  onProgress?.('World ready', 100);

  return {
    seed: seedManager.seedString,
    rootSeed: seedManager.rootSeed,
    size,
    chunkSize: WORLD_CONFIG.CHUNK_SIZE,
    chunksPerSide: WORLD_CONFIG.CHUNKS_PER_SIDE,
    elevation,
    elevTier,
    temperature,
    moisture,
    biome,
    normalWeight,
    desertWeight,
    snowWeight,
    waterType: hydro.waterType,
    waterDepth: hydro.waterDepth,
    waterfallMask: hydro.waterfallMask,
    flowAccum: hydro.flowAccum,
    vegDensity,
    autumnField,
    spawn,
    generationMs: Math.round(tEnd - tStart),
    stats,
  };
}
