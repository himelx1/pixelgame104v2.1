import { BALANCE_CONFIG } from '../config/balanceConfig';
import { WORLD_CONFIG } from '../config/worldConfig';
import { hashCoordsFloat, hashCoordsUint32 } from '../math/SeedManager';
import {
  BiomeId,
  ResourceNodeKind,
  TreeVariant,
  VegetationInstance,
  WaterType,
  WorldData,
} from './types';

export const TREE_SILHOUETTE_COUNT = 4;

interface TreeCandidate {
  cellX: number;
  cellY: number;
  tileX: number;
  tileY: number;
  priority: number;
  minDist: number;
  valid: boolean;
}

/**
 * Evaluate a single deterministic spatial hash cell for tree placement.
 * Uses strictly global coordinates + world seed so chunk load order NEVER affects results.
 * Preserves exact V1 tree coordinates for full seed compatibility.
 */
function evalTreeCandidate(
  world: WorldData,
  treeSeed: number,
  cellX: number,
  cellY: number
): TreeCandidate {
  const cellSize = WORLD_CONFIG.VEGETATION.treeCellSize;
  const baseX = cellX * cellSize;
  const baseY = cellY * cellSize;

  const jx = hashCoordsFloat(treeSeed, cellX, cellY, 1) * (cellSize - 0.15) + 0.075;
  const jy = hashCoordsFloat(treeSeed, cellX, cellY, 2) * (cellSize - 0.15) + 0.075;
  const tileX = baseX + jx;
  const tileY = baseY + jy;
  const gx = Math.floor(tileX);
  const gy = Math.floor(tileY);

  const invalid: TreeCandidate = {
    cellX,
    cellY,
    tileX,
    tileY,
    priority: -1,
    minDist: 2.5,
    valid: false,
  };

  const margin = 2;
  if (gx < margin || gy < margin || gx >= world.size - margin || gy >= world.size - margin) {
    return invalid;
  }

  const idx = gy * world.size + gx;
  if (world.waterType[idx] !== WaterType.None) return invalid;

  const t0 = world.elevTier[idx];
  const nearWater =
    world.waterType[idx - 1] !== WaterType.None ||
    world.waterType[idx + 1] !== WaterType.None ||
    world.waterType[idx - world.size] !== WaterType.None ||
    world.waterType[idx + world.size] !== WaterType.None;
  if (nearWater && hashCoordsFloat(treeSeed, cellX, cellY, 9) < 0.45) {
    return invalid;
  }

  const steepCliff =
    Math.abs(t0 - world.elevTier[idx + 1]) >= 2 ||
    Math.abs(t0 - world.elevTier[idx - 1]) >= 2 ||
    Math.abs(t0 - world.elevTier[idx + world.size]) >= 2 ||
    Math.abs(t0 - world.elevTier[idx - world.size]) >= 2;
  if (steepCliff) return invalid;

  const sdx = tileX - world.spawn.tileX;
  const sdy = tileY - world.spawn.tileY;
  if (sdx * sdx + sdy * sdy < 4.5) return invalid;

  const wNorm = world.normalWeight[idx] / 255;
  const wDes = world.desertWeight[idx] / 255;
  const wSnow = world.snowWeight[idx] / 255;
  const density = world.vegDensity[idx] / 255;
  const moist = world.moisture[idx];
  const elev = world.elevation[idx];

  if (elev > 0.89) return invalid;

  const forestChance = 0.22 + density * 0.62 + moist * 0.14;
  const desertChance = 0.025 + density * 0.095 + (moist > 0.35 ? 0.12 : 0);
  const snowChance = 0.14 + density * 0.42;
  const probability =
    forestChance * wNorm + desertChance * wDes + snowChance * wSnow;

  const probFinal = nearWater ? Math.min(0.9, probability * 1.15) : probability;
  const roll = hashCoordsFloat(treeSeed, cellX, cellY, 3);
  if (roll > probFinal) return invalid;

  const vCfg = WORLD_CONFIG.VEGETATION;
  const minDist =
    vCfg.treeMinDistForest * wNorm +
    vCfg.treeMinDistDesert * wDes +
    vCfg.treeMinDistSnow * wSnow;

  return {
    cellX,
    cellY,
    tileX,
    tileY,
    priority: hashCoordsFloat(treeSeed, cellX, cellY, 4),
    minDist,
    valid: true,
  };
}

function pickTreeVariant(
  world: WorldData,
  idx: number,
  rollA: number,
  rollB: number
): TreeVariant {
  const wNorm = world.normalWeight[idx] / 255;
  const wDes = world.desertWeight[idx] / 255;
  const autumn = world.autumnField[idx] / 255;
  const temp = world.temperature[idx];
  const elev = world.elevation[idx];

  if (rollA < wNorm) {
    if ((temp < 0.44 || elev > 0.64) && rollB < 0.34) {
      return 'pine';
    }
    if (autumn > 0.64 && rollB < (autumn - 0.56) * 2.1) {
      return rollB < 0.36 ? 'autumn_orange' : 'autumn_yellow';
    }
    if (rollB < 0.34) return 'normal_green';
    if (rollB < 0.58) return 'oak';
    if (rollB < 0.80) return 'birch';
    return 'normal_deep';
  }

  if (rollA < wNorm + wDes) {
    return rollB < 0.55 ? 'desert_dry' : 'desert_sparse';
  }

  if (rollB < 0.52) return 'pine_snow';
  const bareChance = temp < 0.18 ? 0.36 : 0.2;
  return rollB < 0.52 + bareChance ? 'winter_bare' : 'snow_frosted';
}

/**
 * Resolve natural regeneration duration (in game minutes) directly from a stable nodeId prefix.
 */
export function getRegenMinutesForNodeId(nodeId: string): number {
  const ic = BALANCE_CONFIG.INTERACTION;
  if (
    nodeId.startsWith('tf_') ||
    nodeId.startsWith('tfb_') ||
    nodeId.startsWith('tfc_')
  ) {
    return ic.FRUIT_REGEN_GAME_MIN;
  }
  if (nodeId.startsWith('bb_')) return ic.BERRY_REGEN_GAME_MIN;
  if (nodeId.startsWith('vg_')) return ic.VEG_REGEN_GAME_MIN;
  if (nodeId.startsWith('gr_')) return ic.GROUND_REGEN_GAME_MIN;
  return 0;
}

/**
 * Deterministically generate all trees, fruit trees, banana/coconut trees, bushes, rocks,
 * coal rocks, fallen logs, harvestable vegetables, mushrooms, and ground collectibles for a 32x32 chunk.
 * Order-independent across chunks and backwards-compatible with V1/V2 world seeds.
 */
export function generateChunkVegetation(
  world: WorldData,
  chunkX: number,
  chunkY: number
): VegetationInstance[] {
  const cs = world.chunkSize;
  const startX = chunkX * cs;
  const startY = chunkY * cs;
  const endX = startX + cs;
  const endY = startY + cs;

  // Preserved V1 stream seeds
  const treeSeed = (world.rootSeed ^ 0x51a7c291) >>> 0;
  const bushSeed = (world.rootSeed ^ 0x2b9e44d3) >>> 0;
  const rockSeed = (world.rootSeed ^ 0x7c318fa5) >>> 0;
  const logSeed = (world.rootSeed ^ 0x19d6b3e7) >>> 0;
  // Independent V2 forage stream seed (never shifts existing V1 placements!)
  const forageSeed = (world.rootSeed ^ 0x4f83a15b) >>> 0;
  // Independent V2.1 fruit/palm stream seed (never shifts existing V1/V2 trees!)
  const tropicalSeed = (world.rootSeed ^ 0x6a92e51d) >>> 0;

  const ic = BALANCE_CONFIG.INTERACTION;
  const instances: VegetationInstance[] = [];
  const treePositions: Array<[number, number]> = [];

  // 1. Primary reusable trees (+ visible apple fruit trees on ~28% of normal_green trees)
  const cellSize = WORLD_CONFIG.VEGETATION.treeCellSize;
  const minCellX = Math.floor(startX / cellSize) - 1;
  const maxCellX = Math.floor((endX - 1) / cellSize) + 1;
  const minCellY = Math.floor(startY / cellSize) - 1;
  const maxCellY = Math.floor((endY - 1) / cellSize) + 1;

  const cw = maxCellX - minCellX + 1;
  const ch = maxCellY - minCellY + 1;
  const cands = new Array<TreeCandidate>(cw * ch);

  for (let cy = minCellY; cy <= maxCellY; cy++) {
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      cands[(cy - minCellY) * cw + (cx - minCellX)] = evalTreeCandidate(
        world,
        treeSeed,
        cx,
        cy
      );
    }
  }

  for (let cy = minCellY; cy <= maxCellY; cy++) {
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      const c = cands[(cy - minCellY) * cw + (cx - minCellX)];
      if (!c.valid) continue;

      let blocked = false;
      for (let ny = -1; ny <= 1 && !blocked; ny++) {
        const ry = cy + ny;
        if (ry < minCellY || ry > maxCellY) continue;
        for (let nx = -1; nx <= 1; nx++) {
          if (nx === 0 && ny === 0) continue;
          const rx = cx + nx;
          if (rx < minCellX || rx > maxCellX) continue;
          const other = cands[(ry - minCellY) * cw + (rx - minCellX)];
          if (!other.valid) continue;
          const req = Math.max(c.minDist, other.minDist);
          const dx = c.tileX - other.tileX;
          const dy = c.tileY - other.tileY;
          if (dx * dx + dy * dy < req * req) {
            if (
              other.priority > c.priority ||
              (other.priority === c.priority &&
                (other.cellY < c.cellY || (other.cellY === c.cellY && other.cellX < c.cellX)))
            ) {
              blocked = true;
              break;
            }
          }
        }
      }
      if (blocked) continue;

      treePositions.push([c.tileX, c.tileY]);

      if (c.tileX < startX || c.tileX >= endX || c.tileY < startY || c.tileY >= endY) {
        continue;
      }

      const gx = Math.floor(c.tileX);
      const gy = Math.floor(c.tileY);
      const idx = gy * world.size + gx;
      const rollA = hashCoordsFloat(treeSeed, cx, cy, 5);
      const rollB = hashCoordsFloat(treeSeed, cx, cy, 6);
      const variant = pickTreeVariant(world, idx, rollA, rollB);
      const silhouette = hashCoordsUint32(treeSeed, cx, cy, 7) % TREE_SILHOUETTE_COUNT;
      const scaleJitter = 0.88 + hashCoordsFloat(treeSeed, cx, cy, 8) * 0.24;
      const flipX = (hashCoordsUint32(treeSeed, cx, cy, 10) & 1) === 1;

      const isFruitTree =
        variant === 'normal_green' &&
        hashCoordsFloat(forageSeed, cx, cy, 31) < 0.30;

      const baseTex = `tree_${variant}_${silhouette}`;

      instances.push({
        id: hashCoordsUint32(treeSeed, cx, cy, 11),
        nodeId: isFruitTree ? `tf_${cx}_${cy}` : `tr_${cx}_${cy}`,
        kind: 'tree',
        resourceKind: isFruitTree ? 'fruit_tree' : 'tree',
        textureKey: isFruitTree ? `tree_apple_${silhouette}` : baseTex,
        emptyTextureKey: isFruitTree ? baseTex : undefined,
        shadowKey:
          variant === 'desert_dry' || variant === 'winter_bare'
            ? 'shadow_tree_sparse'
            : 'shadow_tree',
        tileX: c.tileX,
        tileY: c.tileY,
        elevTier: world.elevTier[idx],
        scale: scaleJitter,
        flipX,
        collisionRadius: 0.34,
        shadowScale: scaleJitter * (silhouette === 2 ? 0.92 : 1.0),
        maxHp: ic.TREE_HP,
        regenGameMin: isFruitTree ? ic.FRUIT_REGEN_GAME_MIN : undefined,
      });
    }
  }

  const tooCloseToTree = (tx: number, ty: number, minR: number): boolean => {
    const rSq = minR * minR;
    for (let i = 0; i < treePositions.length; i++) {
      const dx = treePositions[i][0] - tx;
      const dy = treePositions[i][1] - ty;
      if (dx * dx + dy * dy < rSq) return true;
    }
    return false;
  };

  // 1b. Secondary V2.1 fruit & palm tree pass (Banana trees in warm lush forest, Coconut palms near warm shorelines)
  const tropCellSize = 5;
  const tMinX = Math.floor(startX / tropCellSize);
  const tMaxX = Math.floor((endX - 1) / tropCellSize);
  const tMinY = Math.floor(startY / tropCellSize);
  const tMaxY = Math.floor((endY - 1) / tropCellSize);

  for (let cy = tMinY; cy <= tMaxY; cy++) {
    for (let cx = tMinX; cx <= tMaxX; cx++) {
      const jx = 0.4 + hashCoordsFloat(tropicalSeed, cx, cy, 1) * (tropCellSize - 0.8);
      const jy = 0.4 + hashCoordsFloat(tropicalSeed, cx, cy, 2) * (tropCellSize - 0.8);
      const tx = cx * tropCellSize + jx;
      const ty = cy * tropCellSize + jy;
      if (tx < startX || tx >= endX || ty < startY || ty >= endY) continue;

      const gx = Math.floor(tx);
      const gy = Math.floor(ty);
      if (gx < 3 || gy < 3 || gx >= world.size - 3 || gy >= world.size - 3) continue;

      const idx = gy * world.size + gx;
      if (world.waterType[idx] !== WaterType.None) continue;

      const t0 = world.elevTier[idx];
      const steepCliff =
        Math.abs(t0 - world.elevTier[idx + 1]) >= 2 ||
        Math.abs(t0 - world.elevTier[idx - 1]) >= 2 ||
        Math.abs(t0 - world.elevTier[idx + world.size]) >= 2 ||
        Math.abs(t0 - world.elevTier[idx - world.size]) >= 2;
      if (steepCliff) continue;

      const sdx = tx - world.spawn.tileX;
      const sdy = ty - world.spawn.tileY;
      if (sdx * sdx + sdy * sdy < 9) continue;

      if (tooCloseToTree(tx, ty, 1.38)) continue;

      const wNorm = world.normalWeight[idx] / 255;
      const wDes = world.desertWeight[idx] / 255;
      const wSnow = world.snowWeight[idx] / 255;
      const moist = world.moisture[idx];
      const temp = world.temperature[idx];
      const elev = world.elevation[idx];
      if (wSnow > 0.14 || elev > 0.82) continue;

      let nearWater2 = false;
      for (let oy = -2; oy <= 2 && !nearWater2; oy++) {
        for (let ox = -2; ox <= 2; ox++) {
          if (world.waterType[(gy + oy) * world.size + (gx + ox)] !== WaterType.None) {
            nearWater2 = true;
            break;
          }
        }
      }

      const roll = hashCoordsFloat(tropicalSeed, cx, cy, 3);
      const flipX = (hashCoordsUint32(tropicalSeed, cx, cy, 4) & 1) === 1;
      const scaleJitter = 0.94 + hashCoordsFloat(tropicalSeed, cx, cy, 5) * 0.14;

      // Coconut palms grow along warm lakeshores, riverbanks, ponds, and moist desert oases
      const coconutEligible =
        nearWater2 && temp > 0.36 && (wDes > 0.18 || (wNorm > 0.35 && moist > 0.36));
      if (coconutEligible && roll < 0.36) {
        treePositions.push([tx, ty]);
        instances.push({
          id: hashCoordsUint32(tropicalSeed, cx, cy, 6),
          nodeId: `tfc_${cx}_${cy}`,
          kind: 'tree',
          resourceKind: 'coconut_palm',
          textureKey: 'tree_coconut_ready',
          emptyTextureKey: 'tree_coconut_empty',
          shadowKey: 'shadow_tree_sparse',
          tileX: tx,
          tileY: ty,
          elevTier: t0,
          scale: scaleJitter,
          flipX,
          collisionRadius: 0.28,
          shadowScale: scaleJitter * 0.92,
          maxHp: ic.TREE_HP,
          regenGameMin: ic.FRUIT_REGEN_GAME_MIN,
        });
        continue;
      }

      // Banana trees grow in warm moist temperate/riparian clearings
      const bananaEligible =
        wNorm > 0.45 && temp > 0.36 && (moist > 0.42 || nearWater2);
      if (bananaEligible && roll < (nearWater2 ? 0.26 : 0.16)) {
        treePositions.push([tx, ty]);
        instances.push({
          id: hashCoordsUint32(tropicalSeed, cx, cy, 7),
          nodeId: `tfb_${cx}_${cy}`,
          kind: 'tree',
          resourceKind: 'banana_tree',
          textureKey: 'tree_banana_ready',
          emptyTextureKey: 'tree_banana_empty',
          shadowKey: 'shadow_tree',
          tileX: tx,
          tileY: ty,
          elevTier: t0,
          scale: scaleJitter,
          flipX,
          collisionRadius: 0.28,
          shadowScale: scaleJitter * 0.9,
          maxHp: ic.TREE_HP,
          regenGameMin: ic.FRUIT_REGEN_GAME_MIN,
        });
      }
    }
  }

  // 2. Per-tile rocks (including coal veins), bushes (including harvestable berry bushes), logs & V2 forage
  for (let ly = 0; ly < cs; ly++) {
    const gy = startY + ly;
    if (gy < 2 || gy >= world.size - 2) continue;
    const row = gy * world.size;
    for (let lx = 0; lx < cs; lx++) {
      const gx = startX + lx;
      if (gx < 2 || gx >= world.size - 2) continue;
      const idx = row + gx;

      if (world.waterType[idx] !== WaterType.None) continue;

      const t0 = world.elevTier[idx];
      const onCliff =
        t0 !== world.elevTier[idx + 1] ||
        t0 !== world.elevTier[idx + world.size];

      const sdx = gx + 0.5 - world.spawn.tileX;
      const sdy = gy + 0.5 - world.spawn.tileY;
      const spawnDistSq = sdx * sdx + sdy * sdy;
      if (spawnDistSq < 3.6) continue;

      const wNorm = world.normalWeight[idx] / 255;
      const wDes = world.desertWeight[idx] / 255;
      const wSnow = world.snowWeight[idx] / 255;
      const density = world.vegDensity[idx] / 255;
      const elev = world.elevation[idx];
      const dominant = world.biome[idx] as BiomeId;

      // --- Rocks & Coal-Veined Boulders ---
      const rockChance =
        (0.008 + (elev > 0.6 ? (elev - 0.6) * 0.08 : 0)) *
        (wNorm * 0.9 + wDes * 1.45 + wSnow * 1.35);
      if (!onCliff && hashCoordsFloat(rockSeed, gx, gy, 1) < rockChance) {
        const tx = gx + 0.25 + hashCoordsFloat(rockSeed, gx, gy, 2) * 0.5;
        const ty = gy + 0.25 + hashCoordsFloat(rockSeed, gx, gy, 3) * 0.5;
        if (!tooCloseToTree(tx, ty, 0.95)) {
          const rockStyle =
            dominant === BiomeId.Desert
              ? 'desert'
              : dominant === BiomeId.Snow
                ? 'snow'
                : 'normal';
          const v = hashCoordsUint32(rockSeed, gx, gy, 4) % 3;
          const isLarge = v === 0;
          const isCoal =
            rockStyle !== 'desert' &&
            hashCoordsFloat(forageSeed, gx, gy, 41) < (elev > 0.55 ? 0.36 : 0.24);
          instances.push({
            id: hashCoordsUint32(rockSeed, gx, gy, 5),
            nodeId: `rk_${gx}_${gy}`,
            kind: 'rock',
            resourceKind: isCoal ? 'coal_rock' : 'rock',
            textureKey: isCoal ? `rock_coal_${v}` : `rock_${rockStyle}_${v}`,
            shadowKey: isLarge ? 'shadow_med' : 'shadow_small',
            tileX: tx,
            tileY: ty,
            elevTier: t0,
            scale: 0.92 + hashCoordsFloat(rockSeed, gx, gy, 6) * 0.18,
            flipX: (hashCoordsUint32(rockSeed, gx, gy, 7) & 1) === 1,
            collisionRadius: isLarge ? 0.36 : 0.22,
            shadowScale: 1,
            maxHp: isCoal ? ic.COAL_ROCK_HP : ic.ROCK_HP,
          });
          continue;
        }
      }

      // --- Bushes & Harvestable Berry Bushes ---
      const bushChance =
        wNorm * (0.02 + density * 0.048) +
        wDes * (0.01 + density * 0.018) +
        wSnow * (0.012 + density * 0.024);
      if (!onCliff && hashCoordsFloat(bushSeed, gx, gy, 1) < bushChance) {
        const tx = gx + 0.2 + hashCoordsFloat(bushSeed, gx, gy, 2) * 0.6;
        const ty = gy + 0.2 + hashCoordsFloat(bushSeed, gx, gy, 3) * 0.6;
        if (!tooCloseToTree(tx, ty, 0.85)) {
          const bPick = hashCoordsFloat(bushSeed, gx, gy, 4);
          let key = 'bush_green_0';
          let resKind: ResourceNodeKind = 'fiber';
          let emptyKey: string | undefined;
          let nodeId = `bs_${gx}_${gy}`;
          let regen: number | undefined;

          if (bPick < wNorm) {
            const sub = hashCoordsFloat(bushSeed, gx, gy, 5);
            if (sub < 0.34) {
              key = 'bush_green_0';
              resKind = 'decor';
            } else if (sub < 0.56) {
              key = 'bush_green_1';
              resKind = 'decor';
            } else if (sub < 0.72) {
              key = 'bush_flower';
              resKind = 'decor';
            } else {
              // Plentiful visible red berry bushes for early foraging!
              key = 'bush_berry';
              resKind = 'berry_bush';
              emptyKey = 'bush_berry_empty';
              nodeId = `bb_${gx}_${gy}`;
              regen = ic.BERRY_REGEN_GAME_MIN;
            }
          } else if (bPick < wNorm + wDes) {
            const sub = hashCoordsUint32(bushSeed, gx, gy, 5) % 2;
            key = `bush_desert_${sub}`;
            resKind = 'decor';
          } else {
            const sub = hashCoordsUint32(bushSeed, gx, gy, 5) % 2;
            key = `bush_snow_${sub}`;
            resKind = 'decor';
          }

          instances.push({
            id: hashCoordsUint32(bushSeed, gx, gy, 6),
            nodeId,
            kind: 'bush',
            resourceKind: resKind,
            textureKey: key,
            emptyTextureKey: emptyKey,
            shadowKey: 'shadow_small',
            tileX: tx,
            tileY: ty,
            elevTier: t0,
            scale: 0.9 + hashCoordsFloat(bushSeed, gx, gy, 7) * 0.2,
            flipX: (hashCoordsUint32(bushSeed, gx, gy, 8) & 1) === 1,
            collisionRadius: 0.16,
            shadowScale: 0.95,
            regenGameMin: regen,
          });
          continue;
        }
      }

      // --- Fallen hollow logs (can be chopped for bonus wood or hand-foraged for branches!) ---
      if (!onCliff && wNorm > 0.65 && density > 0.48) {
        if (hashCoordsFloat(logSeed, gx, gy, 1) < 0.0048) {
          const tx = gx + 0.3 + hashCoordsFloat(logSeed, gx, gy, 2) * 0.4;
          const ty = gy + 0.3 + hashCoordsFloat(logSeed, gx, gy, 3) * 0.4;
          if (!tooCloseToTree(tx, ty, 1.15)) {
            instances.push({
              id: hashCoordsUint32(logSeed, gx, gy, 4),
              nodeId: `lg_${gx}_${gy}`,
              kind: 'log',
              resourceKind: 'tree',
              textureKey: 'prop_log_0',
              shadowKey: 'shadow_med',
              tileX: tx,
              tileY: ty,
              elevTier: t0,
              scale: 1,
              flipX: (hashCoordsUint32(logSeed, gx, gy, 5) & 1) === 1,
              collisionRadius: 0.28,
              shadowScale: 0.95,
              maxHp: 2,
            });
            continue;
          }
        }
      }

      // --- V2 Natural Hand-Gatherable Vegetables, Mushrooms & Starter Resources ---
      if (onCliff) continue;
      const fRoll = hashCoordsFloat(forageSeed, gx, gy, 1);
      // Generous probability near spawn clearing so new players quickly find twigs, stones, fiber & veggies
      const spawnBonus = spawnDistSq < 196 ? 1.75 : 1.0;

      // Wild carrots, potatoes, tomatoes, cabbages, corn, onions, and woodland mushrooms (Forest / temperate moist areas)
      if (wNorm > 0.42 && fRoll < 0.022 * spawnBonus) {
        const tx = gx + 0.28 + hashCoordsFloat(forageSeed, gx, gy, 2) * 0.44;
        const ty = gy + 0.28 + hashCoordsFloat(forageSeed, gx, gy, 3) * 0.44;
        if (!tooCloseToTree(tx, ty, 0.72)) {
          const pick = hashCoordsFloat(forageSeed, gx, gy, 4);
          const idHash = hashCoordsUint32(forageSeed, gx, gy, 5);
          const flipX = (hashCoordsUint32(forageSeed, gx, gy, 6) & 1) === 1;

          if (pick < 0.16) {
            instances.push({
              id: idHash,
              nodeId: `vg_c_${gx}_${gy}`,
              kind: 'plant',
              resourceKind: 'carrot',
              textureKey: 'plant_carrot_ready',
              emptyTextureKey: 'plant_carrot_empty',
              shadowKey: 'shadow_small',
              tileX: tx,
              tileY: ty,
              elevTier: t0,
              scale: 0.96,
              flipX,
              collisionRadius: 0,
              shadowScale: 0.55,
              regenGameMin: ic.VEG_REGEN_GAME_MIN,
            });
          } else if (pick < 0.32) {
            instances.push({
              id: idHash,
              nodeId: `vg_p_${gx}_${gy}`,
              kind: 'plant',
              resourceKind: 'potato',
              textureKey: 'plant_potato_ready',
              emptyTextureKey: 'plant_potato_empty',
              shadowKey: 'shadow_small',
              tileX: tx,
              tileY: ty,
              elevTier: t0,
              scale: 0.96,
              flipX,
              collisionRadius: 0,
              shadowScale: 0.55,
              regenGameMin: ic.VEG_REGEN_GAME_MIN,
            });
          } else if (pick < 0.47) {
            instances.push({
              id: idHash,
              nodeId: `vg_t_${gx}_${gy}`,
              kind: 'plant',
              resourceKind: 'tomato',
              textureKey: 'plant_tomato_ready',
              emptyTextureKey: 'plant_tomato_empty',
              shadowKey: 'shadow_small',
              tileX: tx,
              tileY: ty,
              elevTier: t0,
              scale: 0.98,
              flipX,
              collisionRadius: 0,
              shadowScale: 0.58,
              regenGameMin: ic.VEG_REGEN_GAME_MIN,
            });
          } else if (pick < 0.62) {
            instances.push({
              id: idHash,
              nodeId: `vg_b_${gx}_${gy}`,
              kind: 'plant',
              resourceKind: 'cabbage',
              textureKey: 'plant_cabbage_ready',
              emptyTextureKey: 'plant_cabbage_empty',
              shadowKey: 'shadow_small',
              tileX: tx,
              tileY: ty,
              elevTier: t0,
              scale: 0.96,
              flipX,
              collisionRadius: 0,
              shadowScale: 0.56,
              regenGameMin: ic.VEG_REGEN_GAME_MIN,
            });
          } else if (pick < 0.76) {
            instances.push({
              id: idHash,
              nodeId: `vg_n_${gx}_${gy}`,
              kind: 'plant',
              resourceKind: 'corn',
              textureKey: 'plant_corn_ready',
              emptyTextureKey: 'plant_corn_empty',
              shadowKey: 'shadow_small',
              tileX: tx,
              tileY: ty,
              elevTier: t0,
              scale: 1.04,
              flipX,
              collisionRadius: 0,
              shadowScale: 0.58,
              regenGameMin: ic.VEG_REGEN_GAME_MIN,
            });
          } else if (pick < 0.89) {
            instances.push({
              id: idHash,
              nodeId: `vg_o_${gx}_${gy}`,
              kind: 'plant',
              resourceKind: 'onion',
              textureKey: 'plant_onion_ready',
              emptyTextureKey: 'plant_onion_empty',
              shadowKey: 'shadow_small',
              tileX: tx,
              tileY: ty,
              elevTier: t0,
              scale: 0.92,
              flipX,
              collisionRadius: 0,
              shadowScale: 0.52,
              regenGameMin: ic.VEG_REGEN_GAME_MIN,
            });
          } else {
            instances.push({
              id: idHash,
              nodeId: `gr_m_${gx}_${gy}`,
              kind: 'plant',
              resourceKind: 'mushroom',
              textureKey: 'plant_mushroom_ready',
              shadowKey: 'shadow_small',
              tileX: tx,
              tileY: ty,
              elevTier: t0,
              scale: 0.95,
              flipX,
              collisionRadius: 0,
              shadowScale: 0.45,
              regenGameMin: ic.VEG_REGEN_GAME_MIN,
            });
          }
          continue;
        }
      }

      // Ground collectible branches, loose stones, plant fibers, and wild herbs (across all biomes!)
      const gRoll = hashCoordsFloat(forageSeed, gx, gy, 10);
      const groundChance = (wNorm * 0.025 + wDes * 0.015 + wSnow * 0.014) * spawnBonus;
      if (gRoll < groundChance) {
        const tx = gx + 0.25 + hashCoordsFloat(forageSeed, gx, gy, 11) * 0.5;
        const ty = gy + 0.25 + hashCoordsFloat(forageSeed, gx, gy, 12) * 0.5;
        if (!tooCloseToTree(tx, ty, 0.65)) {
          const gPick = hashCoordsFloat(forageSeed, gx, gy, 13);
          let resKind: ResourceNodeKind = 'branch';
          let texKey = 'ground_branch';
          let prefix = 'gr_b';
          if (wDes > 0.55) {
            if (gPick < 0.55) {
              resKind = 'stone_pickup';
              texKey = 'ground_stone';
              prefix = 'gr_s';
            } else {
              resKind = 'branch';
              texKey = 'ground_branch';
              prefix = 'gr_b';
            }
          } else if (gPick < 0.34) {
            resKind = 'branch';
            texKey = 'ground_branch';
            prefix = 'gr_b';
          } else if (gPick < 0.62) {
            resKind = 'stone_pickup';
            texKey = 'ground_stone';
            prefix = 'gr_s';
          } else if (gPick < 0.84 && wNorm > 0.3) {
            resKind = 'fiber';
            texKey = 'ground_fiber';
            prefix = 'gr_f';
          } else if (wNorm > 0.35) {
            resKind = 'herb';
            texKey = 'ground_herb';
            prefix = 'gr_h';
          } else {
            resKind = 'stone_pickup';
            texKey = 'ground_stone';
            prefix = 'gr_s';
          }

          instances.push({
            id: hashCoordsUint32(forageSeed, gx, gy, 14),
            nodeId: `${prefix}_${gx}_${gy}`,
            kind: 'ground',
            resourceKind: resKind,
            textureKey: texKey,
            shadowKey: 'shadow_small',
            tileX: tx,
            tileY: ty,
            elevTier: t0,
            scale: 0.94,
            flipX: (hashCoordsUint32(forageSeed, gx, gy, 15) & 1) === 1,
            collisionRadius: 0,
            shadowScale: 0.42,
            regenGameMin: ic.GROUND_REGEN_GAME_MIN,
          });
        }
      }
    }
  }

  return instances;
}
