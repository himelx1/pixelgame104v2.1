import { WORLD_CONFIG } from '../config/worldConfig';
import { clamp01, smoothstep } from '../math/Noise';
import { BiomeId } from './types';

export interface BiomeWeights {
  dominant: BiomeId;
  normal: number; // [0, 1]
  desert: number; // [0, 1]
  snow: number;   // [0, 1]
}

/**
 * Evaluate continuous biome suitability weights from temperature, moisture, and elevation.
 * Guarantees smooth multi-tile transition zones without hard rectangular boundaries.
 */
export function evaluateBiomeWeights(
  temp: number,
  moisture: number,
  elevation: number
): BiomeWeights {
  const cfg = WORLD_CONFIG.BIOME;

  // Snow suitability rises smoothly in cold regions and high alpine elevations
  const tempCold =
    1 -
    smoothstep(
      cfg.snowTempCenter - cfg.snowTempWidth,
      cfg.snowTempCenter + cfg.snowTempWidth,
      temp
    );
  const alpineCold = smoothstep(0.76, 0.9, elevation) * (1 - smoothstep(0.45, 0.72, temp));
  const rawSnow = clamp01(Math.max(tempCold, alpineCold));

  // Desert suitability rises smoothly when moisture is low and temperature is warm enough
  const dryness =
    1 -
    smoothstep(
      cfg.desertMoistureCenter - cfg.desertMoistureWidth,
      cfg.desertMoistureCenter + cfg.desertMoistureWidth,
      moisture
    );
  const warmth = smoothstep(
    cfg.desertMinTemp - cfg.desertTempWidth,
    cfg.desertMinTemp + cfg.desertTempWidth,
    temp
  );
  // Dampen desert at extreme mountain ridges so high peaks turn snowy/rocky instead of sandy
  const notAlpine = 1 - smoothstep(0.7, 0.86, elevation);
  const rawDesert = clamp01(dryness * warmth * notAlpine * (1 - rawSnow * 0.85));

  // Normal / Forest fills the habitable temperate-to-warm moderate/high-moisture space
  const rawNormal = clamp01((1 - rawSnow) * (1 - rawDesert));

  // Apply gentle power curve for coherent core biomes while keeping rich 10-18 tile transitions
  const p = cfg.blendSharpness;
  const sW = Math.pow(rawSnow + 1e-4, p);
  const dW = Math.pow(rawDesert + 1e-4, p);
  const nW = Math.pow(rawNormal + 1e-4, p);
  const invSum = 1 / (sW + dW + nW);

  const normal = nW * invSum;
  const desert = dW * invSum;
  const snow = sW * invSum;

  let dominant = BiomeId.Normal;
  if (snow >= normal && snow >= desert) {
    dominant = BiomeId.Snow;
  } else if (desert >= normal && desert >= snow) {
    dominant = BiomeId.Desert;
  }

  return { dominant, normal, desert, snow };
}

/**
 * Classify every tile in the 512 x 512 world and store quantized weights (0..255).
 * Stored directly on WorldData so rendering never recalculates environmental rules.
 */
export function classifyWorldBiomes(
  elevation: Float32Array,
  temperature: Float32Array,
  moisture: Float32Array,
  biomeOut: Uint8Array,
  normalOut: Uint8Array,
  desertOut: Uint8Array,
  snowOut: Uint8Array
): void {
  const len = elevation.length;
  for (let i = 0; i < len; i++) {
    const w = evaluateBiomeWeights(temperature[i], moisture[i], elevation[i]);
    biomeOut[i] = w.dominant;

    const nQ = Math.round(w.normal * 255);
    const dQ = Math.round(w.desert * 255);
    const sQ = Math.max(0, 255 - nQ - dQ);
    normalOut[i] = nQ;
    desertOut[i] = dQ;
    snowOut[i] = sQ;
  }
}
