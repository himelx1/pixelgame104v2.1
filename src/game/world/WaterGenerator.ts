import { WORLD_CONFIG } from '../config/worldConfig';
import { clamp01, SeededNoise2D } from '../math/Noise';
import { hashCoordsFloat, SeedManager } from '../math/SeedManager';
import { WaterDepth, WaterType } from './types';

// D8 neighbor offsets (clockwise from East)
const D8_DX = new Int8Array([1, 1, 0, -1, -1, -1, 0, 1]);
const D8_DY = new Int8Array([0, 1, 1, 1, 0, -1, -1, -1]);
const D8_INV_DIST = new Float32Array([
  1,
  Math.SQRT1_2,
  1,
  Math.SQRT1_2,
  1,
  Math.SQRT1_2,
  1,
  Math.SQRT1_2,
]);

/**
 * Compact allocation-free binary min-heap for Priority-Flood depression filling.
 */
class FlatMinHeap {
  private keys: Float32Array;
  private vals: Int32Array;
  public size = 0;

  constructor(capacity: number) {
    this.keys = new Float32Array(capacity);
    this.vals = new Int32Array(capacity);
  }

  public push(key: number, val: number): void {
    let i = this.size++;
    if (i >= this.keys.length) {
      const nextCap = this.keys.length * 2;
      const nk = new Float32Array(nextCap);
      const nv = new Int32Array(nextCap);
      nk.set(this.keys);
      nv.set(this.vals);
      this.keys = nk;
      this.vals = nv;
    }
    const keys = this.keys;
    const vals = this.vals;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      keys[i] = keys[p];
      vals[i] = vals[p];
      i = p;
    }
    keys[i] = key;
    vals[i] = val;
  }

  public popVal(): number {
    const out = this.vals[0];
    const n = --this.size;
    if (n > 0) {
      const key = this.keys[n];
      const val = this.vals[n];
      const keys = this.keys;
      const vals = this.vals;
      let i = 0;
      const half = n >> 1;
      while (i < half) {
        let c = (i << 1) + 1;
        const r = c + 1;
        if (r < n && keys[r] < keys[c]) c = r;
        if (key <= keys[c]) break;
        keys[i] = keys[c];
        vals[i] = vals[c];
        i = c;
      }
      keys[i] = key;
      vals[i] = val;
    }
    return out;
  }
}

export interface HydrologyResult {
  waterType: Uint8Array;
  waterDepth: Uint8Array;
  waterfallMask: Uint8Array;
  flowAccum: Uint16Array;
  riverTiles: number;
  lakeTiles: number;
  pondTiles: number;
}

/**
 * Stage A: Barnes Priority-Flood depression filling with strict epsilon gradient.
 * Produces a pit-free drainage surface so D8 rivers always flow strictly downhill
 * without stalling in artificial noise pits, while also exposing real basin depths
 * via (filled[i] - elevation[i]) for lake generation.
 */
export function fillDepressionsPriorityFlood(
  elevation: Float32Array,
  size: number
): Float32Array {
  const n = size * size;
  const filled = new Float32Array(n);
  const visited = new Uint8Array(n);
  const heap = new FlatMinHeap(Math.floor(n * 0.25));
  const EPS = 1.5e-5;

  // Seed priority queue with map border outlets
  for (let x = 0; x < size; x++) {
    const top = x;
    const bot = (size - 1) * size + x;
    filled[top] = elevation[top];
    visited[top] = 1;
    heap.push(filled[top], top);

    filled[bot] = elevation[bot];
    visited[bot] = 1;
    heap.push(filled[bot], bot);
  }
  for (let y = 1; y < size - 1; y++) {
    const left = y * size;
    const right = y * size + (size - 1);
    filled[left] = elevation[left];
    visited[left] = 1;
    heap.push(filled[left], left);

    filled[right] = elevation[right];
    visited[right] = 1;
    heap.push(filled[right], right);
  }

  // Pit FIFO ring / queue for O(1) spillover inside depressions (Barnes Priority-Flood+Epsilon)
  const pitQueue = new Int32Array(n);
  let pitHead = 0;
  let pitTail = 0;

  while (heap.size > 0 || pitHead < pitTail) {
    const idx = pitHead < pitTail ? pitQueue[pitHead++] : heap.popVal();
    const cx = idx % size;
    const cy = (idx - cx) / size;
    const cElev = filled[idx];

    for (let d = 0; d < 8; d++) {
      const nx = cx + D8_DX[d];
      const ny = cy + D8_DY[d];
      if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
      const nIdx = ny * size + nx;
      if (visited[nIdx]) continue;
      visited[nIdx] = 1;

      const raw = elevation[nIdx];
      const minNext = cElev + EPS;
      if (raw <= minNext) {
        filled[nIdx] = minNext;
        pitQueue[pitTail++] = nIdx;
      } else {
        filled[nIdx] = raw;
        heap.push(raw, nIdx);
      }
    }
  }

  return filled;
}

/**
 * Stage B: Full connected drainage, river tracing, basin lakes, small local ponds,
 * shoreline carving into elevation tiers, depth tiers, and riparian humidity boost.
 */
export function generateHydrology(
  elevation: Float32Array,
  filledElevation: Float32Array,
  moisture: Float32Array,
  elevTier: Uint8Array,
  size: number,
  seedManager: SeedManager
): HydrologyResult {
  const cfg = WORLD_CONFIG.WATER;
  const n = size * size;
  const waterSeed = seedManager.getStreamSeed('water');
  const shoreNoise = new SeededNoise2D(seedManager.getStreamSeed('water_shore'));

  const waterType = new Uint8Array(n);
  const waterDepth = new Uint8Array(n);
  const flowDir = new Int8Array(n);
  flowDir.fill(-1);

  // 1. Compute D8 steepest-descent downhill flow direction on filled surface
  const inDegree = new Uint8Array(n);
  for (let y = 1; y < size - 1; y++) {
    const row = y * size;
    for (let x = 1; x < size - 1; x++) {
      const idx = row + x;
      const e0 = filledElevation[idx];
      let bestSlope = 0;
      let bestDir = -1;

      for (let d = 0; d < 8; d++) {
        const nIdx = (y + D8_DY[d]) * size + (x + D8_DX[d]);
        const drop = e0 - filledElevation[nIdx];
        if (drop > 0) {
          const slope = drop * D8_INV_DIST[d];
          // Tiny deterministic tie-breaker avoids robotic straight lines on flat depressions
          const tieBias = hashCoordsFloat(waterSeed, x, y, d) * 1e-7;
          if (slope + tieBias > bestSlope) {
            bestSlope = slope + tieBias;
            bestDir = d;
          }
        }
      }

      flowDir[idx] = bestDir;
      if (bestDir !== -1) {
        const tIdx = (y + D8_DY[bestDir]) * size + (x + D8_DX[bestDir]);
        inDegree[tIdx]++;
      }
    }
  }

  // 2. Topological Kahn's BFS for exact O(N) strict monotonic D8 flow accumulation
  const accum = new Uint32Array(n);
  accum.fill(1);
  const queue = new Int32Array(n);
  let qHead = 0;
  let qTail = 0;
  for (let i = 0; i < n; i++) {
    if (inDegree[i] === 0) queue[qTail++] = i;
  }
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const d = flowDir[idx];
    if (d === -1) continue;
    const x = idx % size;
    const y = (idx - x) / size;
    const tIdx = (y + D8_DY[d]) * size + (x + D8_DX[d]);
    accum[tIdx] += accum[idx];
    if (--inDegree[tIdx] === 0) queue[qTail++] = tIdx;
  }

  // 3. Lake generation from natural elevation basins & depression detection
  const rawLakeMask = new Uint8Array(n);
  for (let y = 4; y < size - 4; y++) {
    const row = y * size;
    for (let x = 4; x < size - 4; x++) {
      const idx = row + x;
      const e = elevation[idx];
      const dep = filledElevation[idx] - e;
      const m = moisture[idx];
      // Organic warped shoreline bias so lakes never form rigid geometric shapes
      const edgeJitter = (shoreNoise.noise2D(x * 0.06, y * 0.06) + 0.25) * 0.018;

      const isLowBasin = e + edgeJitter < cfg.lakeElevationThreshold && m > 0.28;
      const isDepressionLake =
        dep > cfg.depressionLakeMinDepth && e < 0.56 && m > 0.42;

      if (isLowBasin || isDepressionLake) {
        rawLakeMask[idx] = 1;
      }
    }
  }

  // Filter out tiny noisy lake specks (< minLakeTiles) via connected-component BFS
  const seenLake = new Uint8Array(n);
  const compBuf = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    if (!rawLakeMask[i] || seenLake[i]) continue;
    let cHead = 0;
    let cTail = 0;
    seenLake[i] = 1;
    compBuf[cTail++] = i;

    while (cHead < cTail) {
      const cur = compBuf[cHead++];
      const cx = cur % size;
      const cy = (cur - cx) / size;
      // 4-connected BFS for cleaner natural lake basins
      if (cx > 1) {
        const l = cur - 1;
        if (rawLakeMask[l] && !seenLake[l]) {
          seenLake[l] = 1;
          compBuf[cTail++] = l;
        }
      }
      if (cx < size - 2) {
        const r = cur + 1;
        if (rawLakeMask[r] && !seenLake[r]) {
          seenLake[r] = 1;
          compBuf[cTail++] = r;
        }
      }
      if (cy > 1) {
        const u = cur - size;
        if (rawLakeMask[u] && !seenLake[u]) {
          seenLake[u] = 1;
          compBuf[cTail++] = u;
        }
      }
      if (cy < size - 2) {
        const dn = cur + size;
        if (rawLakeMask[dn] && !seenLake[dn]) {
          seenLake[dn] = 1;
          compBuf[cTail++] = dn;
        }
      }
    }

    if (cTail >= cfg.minLakeTiles) {
      // Find uniform lowest elevation tier for this lake surface so water stays flat!
      let minTier: number = WORLD_CONFIG.MAX_ELEV_TIER;
      for (let k = 0; k < cTail; k++) {
        const t = elevTier[compBuf[k]];
        if (t < minTier) minTier = t;
      }
      for (let k = 0; k < cTail; k++) {
        const tileIdx = compBuf[k];
        waterType[tileIdx] = WaterType.Lake;
        elevTier[tileIdx] = minTier;
      }
    }
  }

  // 4. Trace connected downhill river paths from high-accumulation channels & highland sources
  const riverMask = new Uint8Array(n);
  const paintRiverDisc = (cx: number, cy: number, radius: number, surfaceTier: number) => {
    const rCeil = Math.ceil(radius);
    const rSq = radius * radius;
    for (let dy = -rCeil; dy <= rCeil; dy++) {
      const ny = cy + dy;
      if (ny < 1 || ny >= size - 1) continue;
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        const nx = cx + dx;
        if (nx < 1 || nx >= size - 1) continue;
        // Organic edge irregularity using seeded noise
        const jitter = shoreNoise.noise2D(nx * 0.14, ny * 0.14) * 0.35;
        if (dx * dx + dy * dy <= rSq + jitter) {
          const nIdx = ny * size + nx;
          if (waterType[nIdx] === WaterType.None) {
            waterType[nIdx] = WaterType.River;
            riverMask[nIdx] = 1;
            // Carve river gently so it flows monotonically downhill relative to banks
            if (elevTier[nIdx] > surfaceTier) {
              elevTier[nIdx] = surfaceTier;
            }
          }
        }
      }
    }
  };

  const traceDownstream = (startIdx: number, baseAccumBoost: number) => {
    let cur = startIdx;
    let steps = 0;
    let maxAllowedTier = elevTier[cur];
    const maxSteps = size * 3;

    while (cur >= 0 && steps++ < maxSteps) {
      const cx = cur % size;
      const cy = (cur - cx) / size;
      if (cx <= 0 || cx >= size - 1 || cy <= 0 || cy >= size - 1) break;

      // Stop naturally if we connect into an existing lake
      if (waterType[cur] === WaterType.Lake) {
        // Blend mouth slightly into lake
        paintRiverDisc(cx, cy, 1.8, Math.min(maxAllowedTier, elevTier[cur]));
        break;
      }

      const flow = accum[cur] + baseAccumBoost;
      let radius = 0.85;
      if (flow >= cfg.wideRiverAccumThreshold) {
        radius = 2.85;
      } else if (flow >= cfg.majorRiverAccumThreshold) {
        radius = 2.1;
      } else if (flow >= cfg.riverAccumThreshold * 2.1) {
        radius = 1.45;
      } else if (flow >= cfg.riverAccumThreshold) {
        radius = 1.05;
      }

      // Strictly enforce non-increasing river elevation tier downstream
      if (elevTier[cur] < maxAllowedTier) {
        maxAllowedTier = elevTier[cur];
      }

      paintRiverDisc(cx, cy, radius, maxAllowedTier);

      // Connect diagonal D8 steps with a 4-connected bridge tile so rivers never pinch apart
      const d = flowDir[cur];
      if (d === -1) break;
      const ndx = D8_DX[d];
      const ndy = D8_DY[d];
      if (ndx !== 0 && ndy !== 0) {
        const bIdx = cy * size + (cx + ndx);
        if (waterType[bIdx] === WaterType.None) {
          waterType[bIdx] = WaterType.River;
          riverMask[bIdx] = 1;
          if (elevTier[bIdx] > maxAllowedTier) elevTier[bIdx] = maxAllowedTier;
        }
      }

      const nextIdx = (cy + ndy) * size + (cx + ndx);
      // Validate strict downhill flow on the filled surface
      if (filledElevation[nextIdx] >= filledElevation[cur]) break;
      cur = nextIdx;
    }
  };

  // Start rivers along every cell meeting the accumulation threshold (traced highest-first)
  const riverHeads: number[] = [];
  for (let y = 6; y < size - 6; y++) {
    const row = y * size;
    for (let x = 6; x < size - 6; x++) {
      const idx = row + x;
      if (accum[idx] >= cfg.riverAccumThreshold && waterType[idx] === WaterType.None) {
        // Prefer starting near headwaters (only boost moist enough regions slightly)
        if (moisture[idx] > 0.22 || accum[idx] >= cfg.majorRiverAccumThreshold) {
          riverHeads.push(idx);
        }
      }
    }
  }
  // Sort highest elevation first so main stem carving runs smoothly downhill
  riverHeads.sort((a, b) => filledElevation[b] - filledElevation[a]);
  for (let i = 0; i < riverHeads.length; i++) {
    const idx = riverHeads[i];
    if (riverMask[idx]) continue;
    traceDownstream(idx, 0);
  }

  // Ensure scenic highland river branches even on drier seeds
  const rng = seedManager.createStream('river_sources');
  let addedSources = 0;
  for (let attempt = 0; attempt < 260 && addedSources < cfg.maxExtraSources; attempt++) {
    const sx = 28 + Math.floor(rng() * (size - 56));
    const sy = 28 + Math.floor(rng() * (size - 56));
    const sIdx = sy * size + sx;
    if (
      elevation[sIdx] >= cfg.minSourceElevation &&
      moisture[sIdx] >= 0.44 &&
      waterType[sIdx] === WaterType.None &&
      accum[sIdx] >= 24
    ) {
      traceDownstream(sIdx, cfg.riverAccumThreshold);
      addedSources++;
    }
  }

  // 5. Generate small natural ponds in flat, moist lowland/midland clearings
  const pondRng = seedManager.createStream('ponds');
  const placedPonds: Array<[number, number]> = [];
  const minPondDistSq = cfg.pondMinSpacing * cfg.pondMinSpacing;

  for (let attempt = 0; attempt < 1800 && placedPonds.length < cfg.pondCountTarget; attempt++) {
    const px = 16 + Math.floor(pondRng() * (size - 32));
    const py = 16 + Math.floor(pondRng() * (size - 32));
    const pIdx = py * size + px;
    const e = elevation[pIdx];
    if (e < cfg.pondMinElev || e > cfg.pondMaxElev) continue;
    if (moisture[pIdx] < cfg.pondMinMoisture) continue;
    if (waterType[pIdx] !== WaterType.None) continue;

    // Check gentle local slope (don't place ponds on steep hillsides)
    const slopeX = Math.abs(elevation[pIdx + 1] - elevation[pIdx - 1]);
    const slopeY = Math.abs(elevation[pIdx + size] - elevation[pIdx - size]);
    if (slopeX > cfg.pondMaxSlope || slopeY > cfg.pondMaxSlope) continue;

    // Enforce spacing between ponds
    let tooClose = false;
    for (let k = 0; k < placedPonds.length; k++) {
      const dx = placedPonds[k][0] - px;
      const dy = placedPonds[k][1] - py;
      if (dx * dx + dy * dy < minPondDistSq) {
        tooClose = true;
        break;
      }
    }
    if (tooClose) continue;

    // Ensure no river/lake right next to pond center
    let hitsWater = false;
    for (let dy = -5; dy <= 5 && !hitsWater; dy++) {
      for (let dx = -5; dx <= 5; dx++) {
        if (waterType[(py + dy) * size + (px + dx)] !== WaterType.None) {
          hitsWater = true;
          break;
        }
      }
    }
    if (hitsWater) continue;

    // Paint irregular noise-warped organic pond footprint (radius 1.8..3.4 tiles)
    const rx = 1.8 + pondRng() * 1.8;
    const ry = 1.6 + pondRng() * 1.7;
    const pondTier = elevTier[pIdx];
    let tilesPainted = 0;
    const rMax = Math.ceil(Math.max(rx, ry)) + 1;
    for (let dy = -rMax; dy <= rMax; dy++) {
      for (let dx = -rMax; dx <= rMax; dx++) {
        const nx = px + dx;
        const ny = py + dy;
        const normDist = (dx * dx) / (rx * rx) + (dy * dy) / (ry * ry);
        const wobble = shoreNoise.noise2D(nx * 0.28, ny * 0.28) * 0.42;
        if (normDist + wobble <= 1.0) {
          const nIdx = ny * size + nx;
          if (Math.abs(elevTier[nIdx] - pondTier) <= 1) {
            waterType[nIdx] = WaterType.Pond;
            elevTier[nIdx] = pondTier;
            tilesPainted++;
          }
        }
      }
    }
    if (tilesPainted >= 5) {
      placedPonds.push([px, py]);
    }
  }

  // 5b. Harmonize accidental >1 tier shoreline cliff walls on lakes, ponds, and gentle riverbanks
  // so every natural basin & gentle riverbank can be entered and exited smoothly.
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 2; y < size - 2; y++) {
      const row = y * size;
      for (let x = 2; x < size - 2; x++) {
        const idx = row + x;
        if (waterType[idx] !== WaterType.None) continue;
        // Preserve steep high-altitude mountain gorges
        if (elevation[idx] >= 0.74) continue;

        let lowestWaterTier = 255;
        let touchesLakeOrPond = false;
        let touchesWater = false;
        for (let d = 0; d < 8; d++) {
          const nIdx = (y + D8_DY[d]) * size + (x + D8_DX[d]);
          const nWt = waterType[nIdx];
          if (nWt !== WaterType.None) {
            touchesWater = true;
            if (nWt === WaterType.Lake || nWt === WaterType.Pond) touchesLakeOrPond = true;
            if (elevTier[nIdx] < lowestWaterTier) lowestWaterTier = elevTier[nIdx];
          }
        }
        if (!touchesWater) continue;

        const diff = elevTier[idx] - lowestWaterTier;
        if (diff >= 2 && (touchesLakeOrPond || diff === 2)) {
          elevTier[idx] = lowestWaterTier + 1;
        }
      }
    }
  }

  // Bevel 1 outer dry ring if bank lowering exposed a 2-tier inland step
  for (let y = 2; y < size - 2; y++) {
    const row = y * size;
    for (let x = 2; x < size - 2; x++) {
      const idx = row + x;
      if (waterType[idx] !== WaterType.None || elevation[idx] >= 0.74) continue;
      let minAdjWaterBankTier = 255;
      for (let d = 0; d < 8; d += 2) {
        const nx = x + D8_DX[d];
        const ny = y + D8_DY[d];
        const nIdx = ny * size + nx;
        if (waterType[nIdx] !== WaterType.None) continue;
        // Check if neighbor directly touches water
        let adjWater = false;
        for (let k = 0; k < 4; k++) {
          const wIdx = (ny + D8_DY[k * 2]) * size + (nx + D8_DX[k * 2]);
          if (waterType[wIdx] !== WaterType.None) {
            adjWater = true;
            break;
          }
        }
        if (adjWater && elevTier[nIdx] < minAdjWaterBankTier) {
          minAdjWaterBankTier = elevTier[nIdx];
        }
      }
      if (minAdjWaterBankTier < 255 && elevTier[idx] - minAdjWaterBankTier >= 2) {
        elevTier[idx] = minAdjWaterBankTier + 1;
      }
    }
  }

  // 6. Compute natural water depth (Shallow=1, Medium=2, Deep=3) via multi-ring shore distance
  const shoreDist = new Uint8Array(n);
  const dQueue = new Int32Array(n);
  let dHead = 0;
  let dTail = 0;

  for (let y = 0; y < size; y++) {
    const row = y * size;
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      if (waterType[idx] === WaterType.None) continue;
      // Check if adjacent (4-way or 8-way) to land
      let nearLand = false;
      for (let d = 0; d < 8; d++) {
        const nx = x + D8_DX[d];
        const ny = y + D8_DY[d];
        if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
        if (waterType[ny * size + nx] === WaterType.None) {
          nearLand = true;
          break;
        }
      }
      if (nearLand) {
        shoreDist[idx] = 1;
        dQueue[dTail++] = idx;
      }
    }
  }

  while (dHead < dTail) {
    const cur = dQueue[dHead++];
    const nextDist = shoreDist[cur] + 1;
    if (nextDist > 5) continue;
    const cx = cur % size;
    const cy = (cur - cx) / size;
    for (let d = 0; d < 8; d += 2) {
      const nx = cx + D8_DX[d];
      const ny = cy + D8_DY[d];
      if (nx < 0 || nx >= size || ny < 0 || ny >= size) continue;
      const nIdx = ny * size + nx;
      if (waterType[nIdx] !== WaterType.None && shoreDist[nIdx] === 0) {
        shoreDist[nIdx] = nextDist;
        dQueue[dTail++] = nIdx;
      }
    }
  }

  let riverTiles = 0;
  let lakeTiles = 0;
  let pondTiles = 0;

  for (let i = 0; i < n; i++) {
    const wt = waterType[i];
    if (wt === WaterType.None) continue;
    if (wt === WaterType.River) riverTiles++;
    else if (wt === WaterType.Lake) lakeTiles++;
    else if (wt === WaterType.Pond) pondTiles++;

    const dist = shoreDist[i];
    // V2.1 guarantee: every water tile touching land (dist === 1) is always Shallow
    // so shorelines are cleanly wadeable and never block water entry/exit at edge tiles.
    if (dist === 1) {
      waterDepth[i] = WaterDepth.Shallow;
    } else if (wt === WaterType.Pond) {
      waterDepth[i] = WaterDepth.Medium;
    } else if (wt === WaterType.River) {
      if (dist === 2) {
        waterDepth[i] =
          accum[i] >= cfg.majorRiverAccumThreshold ? WaterDepth.Deep : WaterDepth.Medium;
      } else {
        waterDepth[i] = WaterDepth.Deep;
      }
    } else {
      // Lake: smooth ring from shallow -> medium -> deep
      if (dist === 2) waterDepth[i] = WaterDepth.Medium;
      else waterDepth[i] = WaterDepth.Deep;
    }
  }

  // 6b. Detect true downhill water-to-water vertical transitions for waterfalls
  // bit 1: drop toward front-left neighbor (x, y + 1)
  // bit 2: drop toward front-right neighbor (x + 1, y)
  const waterfallMask = new Uint8Array(n);
  for (let y = 1; y < size - 1; y++) {
    const row = y * size;
    for (let x = 1; x < size - 1; x++) {
      const idx = row + x;
      if (waterType[idx] === WaterType.None) continue;
      const tier = elevTier[idx];
      const nDown = idx + size;
      const nRight = idx + 1;
      if (waterType[nDown] !== WaterType.None && tier > elevTier[nDown]) {
        waterfallMask[idx] |= 1;
      }
      if (waterType[nRight] !== WaterType.None && tier > elevTier[nRight]) {
        waterfallMask[idx] |= 2;
      }
    }
  }

  // 7. Gentle riverbank/lakeshore moisture boost for natural green riparian oases
  const mCfg = WORLD_CONFIG.MOISTURE;
  const maxR = mCfg.waterHumidityRadius;
  const mDist = new Uint8Array(n);
  mDist.fill(255);
  let mHead = 0;
  let mTail = 0;

  for (let i = 0; i < n; i++) {
    if (waterType[i] !== WaterType.None) {
      mDist[i] = 0;
      dQueue[mTail++] = i;
    }
  }
  while (mHead < mTail) {
    const cur = dQueue[mHead++];
    const nd = mDist[cur] + 1;
    if (nd > maxR) continue;
    const cx = cur % size;
    const cy = (cur - cx) / size;
    if (cx > 0 && mDist[cur - 1] > nd) {
      mDist[cur - 1] = nd;
      dQueue[mTail++] = cur - 1;
    }
    if (cx < size - 1 && mDist[cur + 1] > nd) {
      mDist[cur + 1] = nd;
      dQueue[mTail++] = cur + 1;
    }
    if (cy > 0 && mDist[cur - size] > nd) {
      mDist[cur - size] = nd;
      dQueue[mTail++] = cur - size;
    }
    if (cy < size - 1 && mDist[cur + size] > nd) {
      mDist[cur + size] = nd;
      dQueue[mTail++] = cur + size;
    }
  }

  for (let i = 0; i < n; i++) {
    const d = mDist[i];
    if (d > 0 && d <= maxR) {
      const falloff = 1 - d / (maxR + 1);
      moisture[i] = clamp01(moisture[i] + falloff * falloff * mCfg.waterHumidityBoost);
    }
  }

  // Pack clamped flow accumulation into Uint16Array for compact storage
  const flowAccum = new Uint16Array(n);
  for (let i = 0; i < n; i++) {
    flowAccum[i] = accum[i] > 65535 ? 65535 : accum[i];
  }

  return {
    waterType,
    waterDepth,
    waterfallMask,
    flowAccum,
    riverTiles,
    lakeTiles,
    pondTiles,
  };
}
