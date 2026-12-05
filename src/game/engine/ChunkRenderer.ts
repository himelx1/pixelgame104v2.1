import Phaser from 'phaser';
import {
  blendThreeRgb,
  mixRgb,
  packRgba,
  RGB,
  TERRAIN_PALETTE,
  WATER_PALETTE,
} from '../assets/palettes';
import { bayerThreshold, PixelBuffer } from '../assets/PixelCanvas';
import { WORLD_CONFIG } from '../config/worldConfig';
import {
  computeChunkGroundDepth,
  computeGroundDepth,
  tileToScreen,
} from '../math/Isometric';
import { hashCoordsFloat, hashCoordsUint32 } from '../math/SeedManager';
import { generateChunkVegetation } from '../world/VegetationGenerator';
import {
  VegetationInstance,
  WaterDepth,
  WaterType,
  WorldData,
} from '../world/types';
import { WorldStateManager } from '../systems/WorldStateManager';

const CS = WORLD_CONFIG.CHUNK_SIZE; // 32
const ART_SCALE = WORLD_CONFIG.ART_SCALE; // 2
const HALF_W = WORLD_CONFIG.ART_TILE_HALF_W; // 16
const HALF_H = WORLD_CONFIG.ART_TILE_HALF_H; // 8
const ELEV_STEP_ART = WORLD_CONFIG.ELEV_STEP_ART_PX; // 4
const MAX_TIER = WORLD_CONFIG.MAX_ELEV_TIER; // 8

// Exact art-pixel canvas dimensions for a 32x32 isometric chunk
const TOP_PAD = MAX_TIER * ELEV_STEP_ART + 10; // 42
const BOT_PAD = MAX_TIER * ELEV_STEP_ART + 16; // 48
const CHUNK_ART_W = CS * WORLD_CONFIG.ART_TILE_W; // 1024
const CHUNK_ART_H = TOP_PAD + CS * WORLD_CONFIG.ART_TILE_H + BOT_PAD; // 602
const CHUNK_ORIGIN_X = CS * HALF_W; // 512

// Precomputed 2:1 isometric diamond half-widths per scanline dy in [0..15]
// Widths: 4, 8, 12, 16, 20, 24, 28, 32, 32, 28, 24, 20, 16, 12, 8, 4
const ISO_ROW_HALF = new Int8Array([
  2, 4, 6, 8, 10, 12, 14, 16,
  16, 14, 12, 10, 8, 6, 4, 2,
]);

// Reusable scratch pixel buffer to avoid 2.4MB heap allocation on every chunk bake
const scratchBuffer = new PixelBuffer(CHUNK_ART_W, CHUNK_ART_H);

export interface WaterfallNode {
  tileX: number;
  tileY: number;
  elevTier: number;
}

export interface LoadedChunk {
  key: string;
  cx: number;
  cy: number;
  textureKey: string;
  groundImage: Phaser.GameObjects.Image;
  props: VegetationInstance[];
  propSprites: Phaser.GameObjects.Image[];
  shadowSprites: Phaser.GameObjects.Image[];
  waterfallSprites: Phaser.GameObjects.Sprite[];
  waterfalls: WaterfallNode[];
  nodeSpriteMap: Map<
    string,
    {
      prop: VegetationInstance;
      sprite: Phaser.GameObjects.Image;
      shadow: Phaser.GameObjects.Image;
      baseX: number;
    }
  >;
}

export function chunkKey(cx: number, cy: number): string {
  return `${cx}_${cy}`;
}

/**
 * Sample quantized biome weights safely at any global tile coordinate.
 */
function sampleWeights(
  world: WorldData,
  gx: number,
  gy: number
): [number, number, number] {
  const cx = gx < 0 ? 0 : gx >= world.size ? world.size - 1 : gx;
  const cy = gy < 0 ? 0 : gy >= world.size ? world.size - 1 : gy;
  const idx = cy * world.size + cx;
  const inv = 1 / 255;
  return [
    world.normalWeight[idx] * inv,
    world.desertWeight[idx] * inv,
    world.snowWeight[idx] * inv,
  ];
}

/**
 * Rasterize a stepped isometric front-left or front-right cliff wall with natural
 * horizontal rock/earth strata, crisp shading, dark rim, and overhanging top lip.
 */
function drawCliffSide(
  buf: PixelBuffer,
  topX: number,
  topY: number,
  dropPx: number,
  side: 'left' | 'right',
  wn: number,
  wd: number,
  ws: number,
  gx: number,
  gy: number,
  seed: number
): void {
  const N = TERRAIN_PALETTE.normal;
  const D = TERRAIN_PALETTE.desert;
  const S = TERRAIN_PALETTE.snow;

  const baseRgb =
    side === 'left'
      ? blendThreeRgb(N.cliffLeft, D.cliffLeft, S.cliffLeft, wn, wd, ws)
      : blendThreeRgb(N.cliffRight, D.cliffRight, S.cliffRight, wn, wd, ws);
  const darkRgb =
    side === 'left'
      ? blendThreeRgb(N.cliffLeftDark, D.cliffLeftDark, S.cliffLeftDark, wn, wd, ws)
      : blendThreeRgb(N.cliffRightDark, D.cliffRightDark, S.cliffRightDark, wn, wd, ws);
  const lipRgb = blendThreeRgb(N.cliffLip, D.cliffLip, S.cliffLip, wn, wd, ws);
  const outRgb = blendThreeRgb(N.cliffOutline, D.cliffOutline, S.cliffOutline, wn, wd, ws);

  const cBase = packRgba(baseRgb[0], baseRgb[1], baseRgb[2]);
  const cDark = packRgba(darkRgb[0], darkRgb[1], darkRgb[2]);
  const cLip = packRgba(lipRgb[0], lipRgb[1], lipRgb[2]);
  const cOut = packRgba(outRgb[0], outRgb[1], outRgb[2]);

  // 16 columns along the diagonal bottom edge of the 32x16 diamond
  for (let i = 0; i < 16; i++) {
    const px = side === 'left' ? topX - 16 + i : topX + i;
    const edgeY = side === 'left' ? topY + 8 + (i >> 1) : topY + 15 - (i >> 1);
    const lipExtra = ((gx * 5 + gy * 7 + i * 3 + seed) & 3) === 0 ? 1 : 0;

    for (let d = 0; d < dropPx; d++) {
      const py = edgeY + 1 + d;
      if (d === dropPx - 1) {
        buf.set(px, py, cOut);
      } else if (d <= lipExtra && dropPx >= 3) {
        buf.set(px, py, cLip);
      } else {
        // Horizontal stone/dirt strata bands & subtle vertical fissures
        const strata = ((d + ((i + gx + gy) >> 2)) % 3) === 0;
        const crack = (i === 5 || i === 11) && d >= 2 && ((gx + gy + d) & 1) === 0;
        buf.set(px, py, strata || crack ? cDark : cBase);
      }
    }
  }
}

/**
 * Draw subtle small ground decorations (grass tufts, wildflowers, pebbles, snow sparkles,
 * dry scrub wisps) directly into the baked chunk texture using global coordinate hashes.
 */
function drawTileDecal(
  buf: PixelBuffer,
  cx: number,
  topY: number,
  gx: number,
  gy: number,
  wn: number,
  wd: number,
  ws: number,
  vegDens: number,
  nearWater: boolean,
  seed: number
): void {
  const r0 = hashCoordsFloat(seed, gx, gy, 21);
  const ox = Math.floor((hashCoordsFloat(seed, gx, gy, 22) - 0.5) * 14);
  const oy = Math.floor((hashCoordsFloat(seed, gx, gy, 23) - 0.5) * 5);
  const px = cx + ox;
  const py = topY + 8 + oy;

  // Forest / Normal meadow decorations
  if (wn > 0.42) {
    const grassProb = (0.24 + vegDens * 0.28 + (nearWater ? 0.14 : 0)) * wn;
    if (r0 < grassProb) {
      const dark = packRgba(45, 118, 52);
      const mid = packRgba(62, 154, 62);
      const light = packRgba(158, 232, 118);
      const kind = hashCoordsUint32(seed, gx, gy, 24) % 5;
      if (kind === 0 || kind === 1) {
        // Crisp V-shaped grass blade tuft (like references #5, #6, #16)
        buf.set(px, py, dark);
        buf.set(px - 1, py - 1, mid);
        buf.set(px + 1, py - 1, mid);
        buf.set(px - 2, py - 2, light);
        buf.set(px + 2, py - 2, mid);
      } else if (kind === 2) {
        // Triple meadow sprout
        buf.set(px - 1, py, dark);
        buf.set(px, py, dark);
        buf.set(px + 1, py, dark);
        buf.set(px - 1, py - 1, mid);
        buf.set(px, py - 2, light);
        buf.set(px + 1, py - 1, mid);
      } else if (kind === 3 && nearWater) {
        // Tall shoreline reed
        const reedD = packRgba(42, 102, 54);
        const reedL = packRgba(92, 168, 78);
        buf.set(px, py, reedD);
        buf.set(px, py - 1, reedD);
        buf.set(px, py - 2, reedL);
        buf.set(px, py - 3, packRgba(122, 82, 48));
        buf.set(px + 2, py, reedD);
        buf.set(px + 2, py - 1, reedL);
      } else if (kind === 4 && r0 < 0.095 * wn) {
        // Tiny daisy wildflower (inspired by references #1 & #5!)
        const petal =
          (hashCoordsUint32(seed, gx, gy, 25) & 3) === 0
            ? packRgba(248, 214, 110)
            : packRgba(252, 250, 240);
        const core = packRgba(242, 184, 52);
        buf.set(px, py, core);
        buf.set(px - 1, py, petal);
        buf.set(px + 1, py, petal);
        buf.set(px, py - 1, petal);
        buf.set(px, py + 1, petal);
      }
      return;
    }
  }

  // Desert pebbles, dune wisps & dry grass blades
  if (wd > 0.42) {
    if (r0 < 0.16 * wd) {
      const kind = hashCoordsUint32(seed, gx, gy, 26) % 3;
      if (kind === 0) {
        // Small warm sandstone pebble pair
        buf.set(px, py, packRgba(142, 106, 62));
        buf.set(px + 1, py, packRgba(118, 86, 48));
        buf.set(px, py - 1, packRgba(184, 146, 94));
      } else if (kind === 1) {
        // Wind-blown sunlit dune ripple streak
        const hi = packRgba(249, 234, 184);
        const sh = packRgba(196, 156, 82);
        buf.set(px - 2, py, hi);
        buf.set(px - 1, py, hi);
        buf.set(px, py + 1, hi);
        buf.set(px + 1, py + 1, hi);
        buf.set(px - 1, py + 1, sh);
        buf.set(px, py + 2, sh);
      } else {
        // Tiny dry desert straw tuft
        const dryD = packRgba(136, 118, 56);
        const dryL = packRgba(176, 158, 78);
        buf.set(px, py, dryD);
        buf.set(px - 1, py - 1, dryL);
        buf.set(px + 1, py - 1, dryD);
      }
      return;
    }
  }

  // Snow sparkles, drift shadows & frosted pebbles
  if (ws > 0.42) {
    if (r0 < 0.18 * ws) {
      const kind = hashCoordsUint32(seed, gx, gy, 27) % 3;
      if (kind === 0) {
        // Curved cool-blue snow drift crease
        const drift = packRgba(158, 186, 214);
        buf.set(px - 2, py, drift);
        buf.set(px - 1, py, drift);
        buf.set(px, py + 1, drift);
        buf.set(px + 1, py + 1, drift);
      } else if (kind === 1) {
        // Crisp white sunlit sparkle
        buf.set(px, py, packRgba(255, 255, 255));
        buf.set(px + 1, py, packRgba(240, 248, 255));
      } else {
        // Tiny exposed cold slate pebble
        buf.set(px, py, packRgba(110, 124, 145));
        buf.set(px + 1, py, packRgba(86, 98, 118));
      }
    }
  }
}

/**
 * Bake all 32 x 32 isometric terrain tiles, stepped cliffs, smooth Bayer-dithered
 * biome transitions, water depth tiers, shorelines, and micro decals into one crisp
 * offscreen CanvasTexture (1024 x 602 art-pixels, rendered 2x nearest-neighbor).
 */
function bakeChunkGroundCanvas(
  world: WorldData,
  chunkX: number,
  chunkY: number
): HTMLCanvasElement {
  scratchBuffer.clear();
  const buf = scratchBuffer;
  const size = world.size;
  const startX = chunkX * CS;
  const startY = chunkY * CS;
  const texSeed = (world.rootSeed ^ 0x6a09e667) >>> 0;

  const N = TERRAIN_PALETTE.normal;
  const D = TERRAIN_PALETTE.desert;
  const S = TERRAIN_PALETTE.snow;
  const WN = WATER_PALETTE.normal;
  const WD = WATER_PALETTE.desert;
  const WS = WATER_PALETTE.snow;

  // Painter's order: iterate back-to-front (ly ascending, lx ascending)
  for (let ly = 0; ly < CS; ly++) {
    const gy = startY + ly;
    const rowIdx = gy * size;
    for (let lx = 0; lx < CS; lx++) {
      const gx = startX + lx;
      const idx = rowIdx + gx;

      const tier = world.elevTier[idx];
      const wt = world.waterType[idx] as WaterType;
      const isWater = wt !== WaterType.None;
      const elev = world.elevation[idx];
      const vegDens = world.vegDensity[idx] / 255;

      // Top-center art-pixel of this tile's 32x16 isometric diamond
      const ox = (lx - ly) * HALF_W + CHUNK_ORIGIN_X;
      // Water sits gently recessed 2 art-px below its land bank tier
      const waterRecess = isWater ? 2 : 0;
      const topY = (lx + ly) * HALF_H + TOP_PAD - tier * ELEV_STEP_ART + waterRecess;

      // Center & 4-neighbor biome weights for seamless cross-tile blending
      const [wnC, wdC, wsC] = sampleWeights(world, gx, gy);
      const [wnL, wdL, wsL] = sampleWeights(world, gx - 1, gy);
      const [wnR, wdR, wsR] = sampleWeights(world, gx + 1, gy);
      const [wnU, wdU, wsU] = sampleWeights(world, gx, gy - 1);
      const [wnD, wdD, wsD] = sampleWeights(world, gx, gy + 1);

      const needSmoothBlend =
        Math.abs(wnC - wnL) + Math.abs(wnC - wnR) + Math.abs(wnC - wnU) + Math.abs(wnC - wnD) > 0.04 ||
        Math.abs(wdC - wdL) + Math.abs(wdC - wdR) + Math.abs(wdC - wdU) + Math.abs(wdC - wdD) > 0.04;

      // Neighbor water & elevation flags (strictly global lookups -> zero chunk seam artifacts!)
      const wNegX = gx > 0 && world.waterType[idx - 1] !== WaterType.None;
      const wPosX = gx < size - 1 && world.waterType[idx + 1] !== WaterType.None;
      const wNegY = gy > 0 && world.waterType[idx - size] !== WaterType.None;
      const wPosY = gy < size - 1 && world.waterType[idx + size] !== WaterType.None;
      const nearWater = wNegX || wPosX || wNegY || wPosY;

      const tPosX = gx < size - 1 ? world.elevTier[idx + 1] : tier;
      const tPosY = gy < size - 1 ? world.elevTier[idx + size] : tier;
      const tNegX = gx > 0 ? world.elevTier[idx - 1] : tier;
      const tNegY = gy > 0 ? world.elevTier[idx - size] : tier;

      // --- 1. Recessed upper bank lips when land lies behind/above a water tile ---
      if (isWater) {
        if (!wNegX && tNegX >= tier) {
          // Draw crisp recessed dirt/sand/ice bank along upper-left edge (gx-1 face)
          const bankRgb = blendThreeRgb(N.cliffRight, D.cliffRight, S.cliffRight, wnC, wdC, wsC);
          const bankOut = blendThreeRgb(N.cliffOutline, D.cliffOutline, S.cliffOutline, wnC, wdC, wsC);
          const cB = packRgba(bankRgb[0], bankRgb[1], bankRgb[2]);
          const cO = packRgba(bankOut[0], bankOut[1], bankOut[2]);
          for (let i = 0; i < 16; i++) {
            const px = ox - 16 + i;
            const ey = topY + 7 - (i >> 1);
            buf.set(px, ey - 2, cO);
            buf.set(px, ey - 1, cB);
            buf.set(px, ey, cB);
          }
        }
        if (!wNegY && tNegY >= tier) {
          // Draw crisp recessed sunlit bank along upper-right edge (gy-1 face)
          const bankRgb = blendThreeRgb(N.cliffLeft, D.cliffLeft, S.cliffLeft, wnC, wdC, wsC);
          const bankOut = blendThreeRgb(N.cliffOutline, D.cliffOutline, S.cliffOutline, wnC, wdC, wsC);
          const cB = packRgba(bankRgb[0], bankRgb[1], bankRgb[2]);
          const cO = packRgba(bankOut[0], bankOut[1], bankOut[2]);
          for (let i = 0; i < 16; i++) {
            const px = ox + i;
            const ey = topY + (i >> 1);
            buf.set(px, ey - 2, cO);
            buf.set(px, ey - 1, cB);
            buf.set(px, ey, cB);
          }
        }
      }

      // Deterministic macro & local terrain variation without checkerboard striping
      const tileVar = hashCoordsFloat(texSeed, gx, gy, 1);
      const macroVar =
        Math.sin(gx * 0.21 + Math.cos(gy * 0.17) * 1.4) * 0.5 + 0.5;
      const isSoilPatch = !isWater && tileVar > 0.91 && macroVar < 0.34 && elev < 0.72;
      const isAlpineRock = !isWater && elev > 0.78 && (tileVar + (elev - 0.78) * 2.2) > 0.78;

      // Precompute water depth values for smooth depth transitions
      const dC = world.waterDepth[idx];
      const dL = gx > 0 ? world.waterDepth[idx - 1] : dC;
      const dR = gx < size - 1 ? world.waterDepth[idx + 1] : dC;
      const dU = gy > 0 ? world.waterDepth[idx - size] : dC;
      const dD = gy < size - 1 ? world.waterDepth[idx + size] : dC;

      // --- 2. Rasterize the 32x16 isometric diamond surface ---
      for (let dy = 0; dy < 16; dy++) {
        const hw = ISO_ROW_HALF[dy];
        const py = topY + dy;
        const xStart = ox - hw;
        const xEnd = ox + hw;

        for (let px = xStart; px < xEnd; px++) {
          const rdx = px - ox + 0.5;
          const rdy = dy + 0.5;
          // Local tile coordinates (u along +tileX, v along +tileY) in [0, 1]
          const u = rdx / 32 + rdy / 16;
          const v = rdy / 16 - rdx / 32;

          // Global art-pixel coords for seamless Bayer dithering & caustic patterns across chunks
          const gpx = gx * 16 + Math.floor(u * 16);
          const gpy = gy * 16 + Math.floor(v * 16);
          const dith = bayerThreshold(gpx, gpy);

          // Interpolated continuous biome weights at this pixel
          let wn = wnC;
          let wd = wdC;
          let ws = wsC;
          if (needSmoothBlend) {
            const tx = u < 0.5 ? (0.5 - u) : (u - 0.5);
            const ty = v < 0.5 ? (0.5 - v) : (v - 0.5);
            const wxN = u < 0.5 ? wnL : wnR;
            const wyN = v < 0.5 ? wnU : wnD;
            const wxD = u < 0.5 ? wdL : wdR;
            const wyD = v < 0.5 ? wdU : wdD;
            const wxS = u < 0.5 ? wsL : wsR;
            const wyS = v < 0.5 ? wsU : wsD;
            wn = wnC * (1 - tx * 0.5 - ty * 0.5) + wxN * (tx * 0.5) + wyN * (ty * 0.5);
            wd = wdC * (1 - tx * 0.5 - ty * 0.5) + wxD * (tx * 0.5) + wyD * (ty * 0.5);
            ws = wsC * (1 - tx * 0.5 - ty * 0.5) + wxS * (tx * 0.5) + wyS * (ty * 0.5);
          }

          if (isWater) {
            // Interpolate depth gently for organic shallow -> medium -> deep rings
            const depthVal =
              dC * 0.55 +
              (u < 0.5 ? dL : dR) * 0.225 +
              (v < 0.5 ? dU : dD) * 0.225;

            let cN: RGB;
            let cD: RGB;
            let cS: RGB;
            if (depthVal < 1.45 - (dith - 0.5) * 0.35) {
              cN = WN.shallow;
              cD = WD.shallow;
              cS = WS.shallow;
            } else if (depthVal < 2.38 - (dith - 0.5) * 0.35) {
              cN = WN.medium;
              cD = WD.medium;
              cS = WS.medium;
            } else {
              cN = WN.deep;
              cD = WD.deep;
              cS = WS.deep;
            }

            let rgb = blendThreeRgb(cN, cD, cS, wn, wd, ws);

            // Crisp shoreline foam where water hugs land edges
            const edgeFoam =
              (!wNegX && u < 0.17 + dith * 0.06) ||
              (!wPosX && u > 0.83 - dith * 0.06) ||
              (!wNegY && v < 0.17 + dith * 0.06) ||
              (!wPosY && v > 0.83 - dith * 0.06);

            if (edgeFoam) {
              const foam = blendThreeRgb(WN.foam, WD.foam, WS.foam, wn, wd, ws);
              rgb = mixRgb(rgb, foam, 0.72);
            } else {
              // Subtle pixel-art woven water caustic ripples (inspired by refs #4 & #13)
              const waveA = Math.sin(gpx * 0.42 + gpy * 0.28);
              const waveB = Math.sin(gpx * 0.22 - gpy * 0.48 + 1.2);
              const ripple = waveA + waveB;
              if (dC === WaterDepth.Shallow && ripple > 1.48) {
                const caus = blendThreeRgb(WN.caustic, WD.caustic, WS.caustic, wn, wd, ws);
                rgb = mixRgb(rgb, caus, 0.62);
              } else if (dC === WaterDepth.Medium && ripple > 1.66) {
                const caus = blendThreeRgb(WN.caustic, WD.caustic, WS.caustic, wn, wd, ws);
                rgb = mixRgb(rgb, caus, 0.36);
              } else if (dC === WaterDepth.Deep && ripple > 1.78 && ((gpx + gpy) & 1) === 0) {
                const caus = blendThreeRgb(WN.causticDeep, WD.causticDeep, WS.causticDeep, wn, wd, ws);
                rgb = mixRgb(rgb, caus, 0.55);
              }
            }

            buf.set(px, py, packRgba(rgb[0], rgb[1], rgb[2]));
            continue;
          }

          // --- Land Terrain Shading with Smooth Ordered-Dither Biome Blending ---
          const microWave =
            Math.sin(gpx * 0.31 + Math.cos(gpy * 0.27) * 1.2) * 0.5 + 0.5;
          const patchTone = macroVar * 0.62 + microWave * 0.25 + (tileVar - 0.5) * 0.22;

          // Pick per-biome textured tone (avoiding flat single-color tiles!)
          let nCol: RGB = N.mid;
          if (isSoilPatch) {
            nCol = dith > 0.45 ? N.soil : N.soilDark;
          } else if (patchTone > 0.68 - (dith - 0.5) * 0.16) {
            nCol = N.light;
          } else if (patchTone < 0.28 + (dith - 0.5) * 0.16) {
            nCol = N.dark;
          } else if (patchTone < 0.48 + (dith - 0.5) * 0.12) {
            nCol = N.rich;
          }
          // Warm dry-grass intermediate band during Forest -> Desert transitions!
          if (wd > 0.12 && wn > 0.12) {
            const dryFactor = Math.min(1, wd * 2.1);
            nCol = mixRgb(nCol, N.dryGrass, dryFactor * 0.65);
          }

          let dCol: RGB = D.mid;
          if (isSoilPatch) {
            dCol = dith > 0.5 ? D.soil : D.soilDark;
          } else if (patchTone > 0.66 - (dith - 0.5) * 0.18) {
            dCol = D.light;
          } else if (patchTone < 0.28 + (dith - 0.5) * 0.18) {
            dCol = D.dark;
          } else if (patchTone < 0.46) {
            dCol = D.rich;
          }

          let sCol: RGB = S.mid;
          if (isAlpineRock) {
            sCol = dith > 0.48 ? S.rock : S.rockDark;
          } else if (patchTone > 0.65 - (dith - 0.5) * 0.18) {
            sCol = S.light;
          } else if (patchTone < 0.3 + (dith - 0.5) * 0.18) {
            sCol = S.dark;
          } else if (patchTone < 0.48) {
            sCol = S.rich;
          }

          // Combine smooth color blending + crisp Bayer ordered pixel dithering in transition zones
          let rgb: RGB;
          const maxW = Math.max(wn, wd, ws);
          if (maxW > 0.92) {
            rgb = wn >= wd && wn >= ws ? nCol : wd >= ws ? dCol : sCol;
          } else {
            // Hybrid soft blend + tactile pixel-art dither specks across biome transitions
            const blended = blendThreeRgb(nCol, dCol, sCol, wn, wd, ws);
            const picked = dith < wn ? nCol : dith < wn + wd ? dCol : sCol;
            rgb = mixRgb(blended, picked, 0.52);
          }

          // Natural sandy/earthy shoreline bank edging next to water
          if (nearWater) {
            const shoreW = 0.28 + (dith - 0.5) * 0.14;
            const onBank =
              (wNegX && u < shoreW) ||
              (wPosX && u > 1 - shoreW) ||
              (wNegY && v < shoreW) ||
              (wPosY && v > 1 - shoreW);
            if (onBank) {
              const bank = blendThreeRgb(N.bank, D.bank, S.bank, wn, wd, ws);
              rgb = mixRgb(rgb, bank, 0.78);
            }
          }

          // Subtle crisp sunlight highlight along upper-left ridge edges above a lower tile
          if ((tNegX < tier && u < 0.1) || (tNegY < tier && v < 0.1)) {
            rgb = [
              Math.min(255, rgb[0] + 14),
              Math.min(255, rgb[1] + 14),
              Math.min(255, rgb[2] + 10),
            ];
          }
          // Subtle crisp shadow along lower edges where a cliff drops off
          if ((tPosX < tier && u > 0.9) || (tPosY < tier && v > 0.9)) {
            rgb = [
              Math.max(0, rgb[0] - 18),
              Math.max(0, rgb[1] - 16),
              Math.max(0, rgb[2] - 12),
            ];
          }

          // Very delicate ambient occlusion shadow cast by an adjacent higher terrace behind us
          if ((tNegX > tier && u < 0.22) || (tNegY > tier && v < 0.22)) {
            if (dith > 0.28) {
              rgb = [
                Math.max(0, Math.round(rgb[0] * 0.84)),
                Math.max(0, Math.round(rgb[1] * 0.86)),
                Math.max(0, Math.round(rgb[2] * 0.9)),
              ];
            }
          }

          buf.set(px, py, packRgba(rgb[0], rgb[1], rgb[2]));
        }
      }

      // --- 3. Micro Ground Decorations (grass tufts, wildflowers, pebbles, ripples) ---
      if (!isWater && !isSoilPatch && !isAlpineRock) {
        drawTileDecal(buf, ox, topY, gx, gy, wnC, wdC, wsC, vegDens, nearWater, texSeed);
      }

      // --- 4. Stepped Isometric Cliff Faces ---
      if (!isWater) {
        // Front-left face borders (gx, gy + 1)
        const neighborPosYWater = wPosY;
        const dropLeftTiers = tier - tPosY;
        if (dropLeftTiers > 0 || (dropLeftTiers === 0 && neighborPosYWater)) {
          const dropPx = dropLeftTiers * ELEV_STEP_ART + (neighborPosYWater ? 2 : 0);
          drawCliffSide(buf, ox, topY, dropPx, 'left', wnC, wdC, wsC, gx, gy, texSeed);
        }
        // Front-right face borders (gx + 1, gy)
        const neighborPosXWater = wPosX;
        const dropRightTiers = tier - tPosX;
        if (dropRightTiers > 0 || (dropRightTiers === 0 && neighborPosXWater)) {
          const dropPx = dropRightTiers * ELEV_STEP_ART + (neighborPosXWater ? 2 : 0);
          drawCliffSide(buf, ox, topY, dropPx, 'right', wnC, wdC, wsC, gx, gy, texSeed);
        }
      } else {
        // If a river waterfall drops down a tier along its downhill path, paint wet rock lip & chute backing
        const wfMask = world.waterfallMask[idx];
        const dropL = tier - tPosY;
        const dropR = tier - tPosX;
        if ((wfMask & 1) !== 0 && dropL > 0) {
          const rockRgb = blendThreeRgb(N.cliffLeftDark, D.cliffLeftDark, S.cliffLeftDark, wnC, wdC, wsC);
          const cFoam = blendThreeRgb(WN.foam, WD.foam, WS.foam, wnC, wdC, wsC);
          const cMid = blendThreeRgb(WN.shallow, WD.shallow, WS.shallow, wnC, wdC, wsC);
          const pRock = packRgba(rockRgb[0], rockRgb[1], rockRgb[2]);
          const pF = packRgba(cFoam[0], cFoam[1], cFoam[2]);
          const pM = packRgba(cMid[0], cMid[1], cMid[2]);
          const dropPx = dropL * ELEV_STEP_ART + 2;
          for (let i = 0; i < 16; i++) {
            const px = ox - 16 + i;
            const ey = topY + 8 + (i >> 1);
            const inChute = i >= 2 && i <= 13;
            for (let d = 0; d < dropPx; d++) {
              if (!inChute) {
                buf.set(px, ey + 1 + d, pRock);
              } else {
                buf.set(px, ey + 1 + d, d === 0 || ((i + d) & 1) === 0 ? pF : pM);
              }
            }
          }
        }
        if ((wfMask & 2) !== 0 && dropR > 0) {
          const rockRgb = blendThreeRgb(N.cliffRightDark, D.cliffRightDark, S.cliffRightDark, wnC, wdC, wsC);
          const cFoam = blendThreeRgb(WN.foam, WD.foam, WS.foam, wnC, wdC, wsC);
          const cMid = blendThreeRgb(WN.medium, WD.medium, WS.medium, wnC, wdC, wsC);
          const pRock = packRgba(rockRgb[0], rockRgb[1], rockRgb[2]);
          const pF = packRgba(cFoam[0], cFoam[1], cFoam[2]);
          const pM = packRgba(cMid[0], cMid[1], cMid[2]);
          const dropPx = dropR * ELEV_STEP_ART + 2;
          for (let i = 0; i < 16; i++) {
            const px = ox + i;
            const ey = topY + 15 - (i >> 1);
            const inChute = i >= 2 && i <= 13;
            for (let d = 0; d < dropPx; d++) {
              if (!inChute) {
                buf.set(px, ey + 1 + d, pRock);
              } else {
                buf.set(px, ey + 1 + d, d === 0 || ((i + d) & 1) === 0 ? pF : pM);
              }
            }
          }
        }
      }
    }
  }

  return buf.toCanvas(1);
}

/**
 * Manages visible 32x32 chunk loading, ground texture baking, deterministic
 * vegetation instantiation, collision queries, and full memory cleanup on unload.
 */
export class ChunkManager {
  private readonly scene: Phaser.Scene;
  private world: WorldData;
  private worldState: WorldStateManager;
  private currentGameMin = 0;
  private readonly loaded = new Map<string, LoadedChunk>();
  private readonly propCache = new Map<string, VegetationInstance[]>();
  private generationToken = 0;

  constructor(
    scene: Phaser.Scene,
    world: WorldData,
    worldState: WorldStateManager,
    initialGameMin = 0
  ) {
    this.scene = scene;
    this.world = world;
    this.worldState = worldState;
    this.currentGameMin = initialGameMin;
  }

  public setWorld(nextWorld: WorldData, initialGameMin = 0): void {
    this.clearAll();
    this.world = nextWorld;
    this.currentGameMin = initialGameMin;
    this.generationToken++;
  }

  public setCurrentGameMin(totalGameMin: number): void {
    this.currentGameMin = totalGameMin;
  }

  public get loadedCount(): number {
    return this.loaded.size;
  }

  /**
   * Determine effective collision radius of a prop considering persistent depletion/stump state.
   */
  public getEffectiveCollisionRadius(prop: VegetationInstance): number {
    const st = this.worldState.getNodeState(prop.nodeId);
    if (st?.depleted || st?.isStump) return 0;
    return prop.collisionRadius;
  }

  /**
   * Apply persistent visual state (stump, mined/hidden, harvested empty fruit/berry/veg) to a sprite.
   */
  private applyNodeVisual(
    prop: VegetationInstance,
    sprite: Phaser.GameObjects.Image,
    shadow: Phaser.GameObjects.Image
  ): void {
    const st = this.worldState.getNodeState(prop.nodeId);

    // Chopped tree -> persistent stump (zero blocking collision)
    if (st?.isStump) {
      sprite.setTexture('tree_stump').setOrigin(0.5, 0.86).setScale(1).setVisible(true);
      shadow.setTexture('shadow_small').setScale(0.75).setVisible(true);
      return;
    }

    // Mined rock / felled fallen log -> removed visually & physically
    if (st?.depleted) {
      sprite.setVisible(false);
      shadow.setVisible(false);
      return;
    }

    // Harvested regenerating fruit tree, berry bush, vegetable plant, or ground item
    const regen = prop.regenGameMin ?? 0;
    const isHarvested =
      regen > 0 &&
      st?.harvestedAtGameMin !== undefined &&
      this.currentGameMin - st.harvestedAtGameMin < regen;

    if (isHarvested) {
      if (prop.emptyTextureKey) {
        const anchorY = prop.kind === 'tree' ? 0.925 : 0.86;
        sprite
          .setTexture(prop.emptyTextureKey)
          .setOrigin(0.5, anchorY)
          .setScale(prop.scale)
          .setVisible(true);
        shadow.setVisible(true);
      } else {
        // Picked ground branch/stone/fiber/herb/mushroom hides cleanly until regrown
        sprite.setVisible(false);
        shadow.setVisible(false);
      }
      return;
    }

    // Default full intact / ready-to-harvest appearance
    const anchorY = prop.kind === 'tree' ? 0.925 : prop.kind === 'log' ? 0.82 : 0.86;
    sprite
      .setTexture(prop.textureKey)
      .setOrigin(0.5, anchorY)
      .setScale(prop.scale)
      .setVisible(true);
    shadow.setTexture(prop.shadowKey).setScale(prop.shadowScale).setVisible(true);
  }

  /**
   * Refresh a single resource node's live sprite across currently loaded chunks without re-baking.
   */
  public refreshNodeVisual(nodeId: string): void {
    for (const chunk of this.loaded.values()) {
      const entry = chunk.nodeSpriteMap.get(nodeId);
      if (entry) {
        this.applyNodeVisual(entry.prop, entry.sprite, entry.shadow);
        return;
      }
    }
  }

  /**
   * Brief crisp pixel shake feedback when hitting a tree or rock.
   */
  public shakeNode(nodeId: string): void {
    for (const chunk of this.loaded.values()) {
      const entry = chunk.nodeSpriteMap.get(nodeId);
      if (!entry || !entry.sprite.visible) continue;
      this.scene.tweens.killTweensOf(entry.sprite);
      entry.sprite.x = entry.baseX;
      this.scene.tweens.add({
        targets: entry.sprite,
        x: { from: entry.baseX - 3, to: entry.baseX + 3 },
        duration: 42,
        yoyo: true,
        repeat: 2,
        onComplete: () => {
          if (entry.sprite.scene) entry.sprite.x = entry.baseX;
        },
      });
      return;
    }
  }

  /**
   * Ensure a single chunk is loaded synchronously (used for the player's spawn area on boot).
   */
  public loadChunkImmediate(cx: number, cy: number): void {
    if (cx < 0 || cy < 0 || cx >= this.world.chunksPerSide || cy >= this.world.chunksPerSide) {
      return;
    }
    const key = chunkKey(cx, cy);
    if (this.loaded.has(key)) return;

    const texKey = `chunk_${this.generationToken}_${key}`;
    const canvas = bakeChunkGroundCanvas(this.world, cx, cy);
    const tex = this.scene.textures.addCanvas(texKey, canvas);
    if (tex) {
      tex.setFilter(Phaser.Textures.FilterMode.NEAREST);
    }

    const startX = cx * CS;
    const startY = cy * CS;
    const originScreen = tileToScreen(startX, startY, 0);

    const groundImage = this.scene.add
      .image(
        Math.round(originScreen.x - CHUNK_ORIGIN_X * ART_SCALE),
        Math.round(originScreen.y - TOP_PAD * ART_SCALE),
        texKey
      )
      .setOrigin(0, 0)
      .setScale(ART_SCALE)
      .setDepth(computeChunkGroundDepth(cx, cy));

    // Retrieve or deterministically generate chunk vegetation
    let props = this.propCache.get(key);
    if (!props) {
      props = generateChunkVegetation(this.world, cx, cy);
      this.propCache.set(key, props);
    }

    const propSprites: Phaser.GameObjects.Image[] = [];
    const shadowSprites: Phaser.GameObjects.Image[] = [];
    const waterfallSprites: Phaser.GameObjects.Sprite[] = [];
    const waterfalls: WaterfallNode[] = [];
    const nodeSpriteMap: LoadedChunk['nodeSpriteMap'] = new Map();

    // Instantiate animated waterfall cascade overlays where water drops down a tier
    const wSize = this.world.size;
    if (this.scene.anims.exists('waterfall_l_anim') && this.scene.anims.exists('waterfall_r_anim')) {
      for (let ly = 0; ly < CS; ly++) {
        const gy = startY + ly;
        const row = gy * wSize;
        for (let lx = 0; lx < CS; lx++) {
          const gx = startX + lx;
          const idx = row + gx;
          const wf = this.world.waterfallMask[idx];
          if (wf === 0) continue;
          const tier = this.world.elevTier[idx];

          if ((wf & 1) !== 0 && gy + 1 < wSize) {
            const drop = Math.max(1, tier - this.world.elevTier[idx + wSize]);
            const topPos = tileToScreen(gx + 0.5, gy + 1.0, tier);
            const wfSprite = this.scene.add
              .sprite(Math.round(topPos.x), Math.round(topPos.y + 2), 'waterfall_l_0')
              .setOrigin(0.5, 0.12)
              .setScale(1, Math.max(1, drop * 0.72))
              .setDepth(computeGroundDepth(gx + 0.5, gy + 1.0, 2));
            wfSprite.play('waterfall_l_anim');
            waterfallSprites.push(wfSprite);
            waterfalls.push({ tileX: gx + 0.5, tileY: gy + 1.0, elevTier: this.world.elevTier[idx + wSize] });
          }

          if ((wf & 2) !== 0 && gx + 1 < wSize) {
            const drop = Math.max(1, tier - this.world.elevTier[idx + 1]);
            const topPos = tileToScreen(gx + 1.0, gy + 0.5, tier);
            const wfSprite = this.scene.add
              .sprite(Math.round(topPos.x), Math.round(topPos.y + 2), 'waterfall_r_0')
              .setOrigin(0.5, 0.12)
              .setScale(1, Math.max(1, drop * 0.72))
              .setDepth(computeGroundDepth(gx + 1.0, gy + 0.5, 2));
            wfSprite.play('waterfall_r_anim');
            waterfallSprites.push(wfSprite);
            waterfalls.push({ tileX: gx + 1.0, tileY: gy + 0.5, elevTier: this.world.elevTier[idx + 1] });
          }
        }
      }
    }

    for (let i = 0; i < props.length; i++) {
      const p = props[i];
      const sp = tileToScreen(p.tileX, p.tileY, p.elevTier);
      const anchorY = p.kind === 'tree' ? 0.925 : p.kind === 'log' ? 0.82 : 0.86;
      const rx = Math.round(sp.x);
      const ry = Math.round(sp.y);

      const shOffX = p.kind === 'tree' ? 12 : 4;
      const shOffY = p.kind === 'tree' ? 3 : 2;
      const shadow = this.scene.add
        .image(rx + shOffX, ry + shOffY, p.shadowKey)
        .setOrigin(0.5, 0.5)
        .setScale(p.shadowScale)
        .setDepth(-50000 + computeGroundDepth(p.tileX, p.tileY) * 0.01);
      shadowSprites.push(shadow);

      const sprite = this.scene.add
        .image(rx, ry, p.textureKey)
        .setOrigin(0.5, anchorY)
        .setScale(p.scale)
        .setFlipX(p.flipX)
        .setDepth(
          p.kind === 'ground'
            ? computeGroundDepth(p.tileX, p.tileY, -6)
            : computeGroundDepth(p.tileX, p.tileY)
        );
      propSprites.push(sprite);

      this.applyNodeVisual(p, sprite, shadow);
      nodeSpriteMap.set(p.nodeId, { prop: p, sprite, shadow, baseX: rx });
    }

    this.loaded.set(key, {
      key,
      cx,
      cy,
      textureKey: texKey,
      groundImage,
      props,
      propSprites,
      shadowSprites,
      waterfallSprites,
      waterfalls,
      nodeSpriteMap,
    });
  }

  /**
   * Stream visible chunks into memory (throttled per frame for steady mobile FPS)
   * and unload distant chunks with complete Phaser texture + GameObject cleanup.
   */
  public updateStreaming(
    minCx: number,
    maxCx: number,
    minCy: number,
    maxCy: number,
    focusCx: number,
    focusCy: number,
    unloadMargin: number,
    maxBakesThisFrame: number
  ): void {
    // 1. Unload distant chunks and free GPU textures
    for (const [key, chunk] of this.loaded) {
      if (
        chunk.cx < minCx - unloadMargin ||
        chunk.cx > maxCx + unloadMargin ||
        chunk.cy < minCy - unloadMargin ||
        chunk.cy > maxCy + unloadMargin
      ) {
        this.unloadChunk(key, chunk);
      }
    }

    // 2. Collect missing chunks within visible + buffer bounds, prioritizing closest to camera
    const missing: Array<{ cx: number; cy: number; distSq: number }> = [];
    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        if (!this.loaded.has(chunkKey(cx, cy))) {
          const dx = cx - focusCx;
          const dy = cy - focusCy;
          missing.push({ cx, cy, distSq: dx * dx + dy * dy });
        }
      }
    }

    if (missing.length === 0) return;
    missing.sort((a, b) => a.distSq - b.distSq);

    const limit = Math.min(maxBakesThisFrame, missing.length);
    for (let i = 0; i < limit; i++) {
      this.loadChunkImmediate(missing[i].cx, missing[i].cy);
    }
  }

  /**
   * Return vegetation colliders around a given tile coordinate (checks immediate neighbor chunks
   * near seams so boundary trees always collide cleanly).
   */
  public getNearbyProps(tileX: number, tileY: number): VegetationInstance[] {
    const cx = Math.floor(tileX / CS);
    const cy = Math.floor(tileY / CS);
    const lx = tileX - cx * CS;
    const ly = tileY - cy * CS;

    const minX = lx < 2 ? Math.max(0, cx - 1) : cx;
    const maxX = lx > CS - 2 ? Math.min(this.world.chunksPerSide - 1, cx + 1) : cx;
    const minY = ly < 2 ? Math.max(0, cy - 1) : cy;
    const maxY = ly > CS - 2 ? Math.min(this.world.chunksPerSide - 1, cy + 1) : cy;

    if (minX === maxX && minY === maxY) {
      return this.getChunkProps(cx, cy);
    }

    const out: VegetationInstance[] = [];
    for (let y = minY; y <= maxY; y++) {
      for (let x = minX; x <= maxX; x++) {
        const list = this.getChunkProps(x, y);
        for (let i = 0; i < list.length; i++) out.push(list[i]);
      }
    }
    return out;
  }

  private getChunkProps(cx: number, cy: number): VegetationInstance[] {
    const key = chunkKey(cx, cy);
    const existing = this.propCache.get(key);
    if (existing) return existing;
    const generated = generateChunkVegetation(this.world, cx, cy);
    this.propCache.set(key, generated);
    return generated;
  }

  public getLoadedWaterfalls(): WaterfallNode[] {
    const out: WaterfallNode[] = [];
    for (const chunk of this.loaded.values()) {
      for (let i = 0; i < chunk.waterfalls.length; i++) {
        out.push(chunk.waterfalls[i]);
      }
    }
    return out;
  }

  private unloadChunk(key: string, chunk: LoadedChunk): void {
    chunk.groundImage.destroy();
    for (let i = 0; i < chunk.propSprites.length; i++) {
      chunk.propSprites[i].destroy();
    }
    for (let i = 0; i < chunk.shadowSprites.length; i++) {
      chunk.shadowSprites[i].destroy();
    }
    for (let i = 0; i < chunk.waterfallSprites.length; i++) {
      chunk.waterfallSprites[i].destroy();
    }
    if (this.scene.textures.exists(chunk.textureKey)) {
      this.scene.textures.remove(chunk.textureKey);
    }
    this.loaded.delete(key);
  }

  public clearAll(): void {
    for (const [key, chunk] of this.loaded) {
      this.unloadChunk(key, chunk);
    }
    this.loaded.clear();
    this.propCache.clear();
  }
}
