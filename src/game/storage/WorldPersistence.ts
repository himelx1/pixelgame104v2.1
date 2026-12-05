import { BALANCE_CONFIG } from '../config/balanceConfig';
import { getItemDef } from '../data/ItemRegistry';
import { AudioSettings, DEFAULT_AUDIO_SETTINGS } from '../systems/AudioManager';
import {
  EquipmentState,
  InventorySlot,
  PlayerInventory,
  sanitizeSingleSlot,
  sanitizeSlots,
} from '../systems/InventorySystem';
import { SurvivalState } from '../systems/SurvivalSystem';
import { SerializedWorldChanges } from '../systems/WorldStateManager';
import type { FacingDirection } from '../engine/PlayerController';

const DB_NAME = 'eight-world-db';
const DB_VERSION = 2;
const STORE_NAME = 'worlds';
const ACTIVE_KEY = 'active_world';
const BACKUP_KEY = 'backup_world';
const AUDIO_KEY = 'audio_settings';

/** Legacy V1 record shape (preserved for automatic migration) */
export interface WorldSaveDataV1 {
  schemaVersion: 1;
  seed: string;
  worldSize: number;
  chunkSize: number;
  player: {
    tileX: number;
    tileY: number;
  };
  updatedAt: number;
}

/** Versioned V2 persistent save snapshot */
export interface WorldSaveDataV2 {
  schemaVersion: 2;
  worldGenVersion: number;
  seed: string;
  worldSize: number;
  chunkSize: number;
  clock: {
    day: number;
    minuteOfDay: number;
  };
  player: {
    tileX: number;
    tileY: number;
    facing: FacingDirection;
    survival: SurvivalState;
    inventory: InventorySlot[];
    equipment: EquipmentState;
    selectedQuickFoodId?: string | null;
  };
  changes: SerializedWorldChanges;
  updatedAt: number;
}

/**
 * Migrate a V1 save record or validate/sanitize a V2 save record safely.
 * Returns null if the data is corrupt or missing a usable seed.
 */
export function normalizeSaveRecord(raw: unknown): WorldSaveDataV2 | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  if (typeof rec.seed !== 'string' || rec.seed.trim().length === 0) return null;

  const p = (rec.player && typeof rec.player === 'object'
    ? rec.player
    : {}) as Record<string, unknown>;
  const tileX = Number(p.tileX);
  const tileY = Number(p.tileY);

  // V1 -> V2 seamless migration (keeps seed & player location, initializes V2 starter kit)
  if (rec.schemaVersion === 1 || rec.schemaVersion === undefined) {
    const starter = new PlayerInventory();
    starter.initNewGame();
    return {
      schemaVersion: 2,
      worldGenVersion: BALANCE_CONFIG.WORLD_GEN_VERSION,
      seed: rec.seed.trim(),
      worldSize: Number(rec.worldSize) || 512,
      chunkSize: Number(rec.chunkSize) || 32,
      clock: {
        day: BALANCE_CONFIG.CLOCK.START_DAY,
        minuteOfDay: BALANCE_CONFIG.CLOCK.START_MINUTE,
      },
      player: {
        tileX: Number.isFinite(tileX) ? tileX : 256,
        tileY: Number.isFinite(tileY) ? tileY : 256,
        facing: 'down',
        survival: {
          health: 100,
          hunger: 100,
          thirst: 100,
          temperature: BALANCE_CONFIG.SURVIVAL.IDEAL_TEMP,
          stamina: 100,
          isDead: false,
          deathCause: '',
        },
        inventory: starter.slots,
        equipment: starter.equipment,
        selectedQuickFoodId: 'berry',
      },
      changes: {
        nodes: [],
        placedObjects: [],
        droppedItems: [],
        nextIdCounter: 1,
      },
      updatedAt: Number(rec.updatedAt) || Date.now(),
    };
  }

  if (rec.schemaVersion !== 2) return null;

  const clk = (rec.clock && typeof rec.clock === 'object'
    ? rec.clock
    : {}) as Record<string, unknown>;
  const surv = (p.survival && typeof p.survival === 'object'
    ? p.survival
    : {}) as Partial<SurvivalState>;
  const eq = (p.equipment && typeof p.equipment === 'object'
    ? p.equipment
    : {}) as Partial<EquipmentState>;
  const ch = (rec.changes && typeof rec.changes === 'object'
    ? rec.changes
    : {}) as Partial<SerializedWorldChanges>;

  const validFacings = new Set(['down', 'up', 'left', 'right']);
  const facing: FacingDirection =
    typeof p.facing === 'string' && validFacings.has(p.facing)
      ? (p.facing as FacingDirection)
      : 'down';

  const clamp100 = (v: unknown, fallback: number) => {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, n));
  };

  const health = clamp100(surv.health, 100);
  const rawMin = Number(clk.minuteOfDay);
  const minuteOfDay = Number.isFinite(rawMin)
    ? ((rawMin % BALANCE_CONFIG.CLOCK.MINUTES_PER_DAY) +
        BALANCE_CONFIG.CLOCK.MINUTES_PER_DAY) %
      BALANCE_CONFIG.CLOCK.MINUTES_PER_DAY
    : BALANCE_CONFIG.CLOCK.START_MINUTE;

  const rawQuickFood = p.selectedQuickFoodId;
  const quickFoodDef = typeof rawQuickFood === 'string' ? getItemDef(rawQuickFood) : undefined;
  const selectedQuickFoodId =
    quickFoodDef && quickFoodDef.category === 'food' && quickFoodDef.consume
      ? quickFoodDef.id
      : null;

  return {
    schemaVersion: 2,
    worldGenVersion: Number(rec.worldGenVersion) || BALANCE_CONFIG.WORLD_GEN_VERSION,
    seed: rec.seed.trim(),
    worldSize: Number(rec.worldSize) || 512,
    chunkSize: Number(rec.chunkSize) || 32,
    clock: {
      day: Math.max(1, Math.floor(Number(clk.day) || BALANCE_CONFIG.CLOCK.START_DAY)),
      minuteOfDay,
    },
    player: {
      tileX: Number.isFinite(tileX) ? tileX : 256,
      tileY: Number.isFinite(tileY) ? tileY : 256,
      facing,
      survival: {
        health,
        hunger: clamp100(surv.hunger, 100),
        thirst: clamp100(surv.thirst, 100),
        temperature: clamp100(surv.temperature, BALANCE_CONFIG.SURVIVAL.IDEAL_TEMP),
        stamina: clamp100(surv.stamina, 100),
        isDead: health <= 0,
        deathCause: health <= 0 ? String(surv.deathCause || 'Survival hazard') : '',
      },
      inventory: sanitizeSlots(p.inventory, BALANCE_CONFIG.INVENTORY.PLAYER_SLOTS),
      equipment: {
        mainHand: sanitizeSingleSlot(eq.mainHand),
        offHand: sanitizeSingleSlot(eq.offHand),
      },
      selectedQuickFoodId,
    },
    changes: {
      nodes: Array.isArray(ch.nodes) ? ch.nodes : [],
      placedObjects: Array.isArray(ch.placedObjects) ? ch.placedObjects : [],
      droppedItems: Array.isArray(ch.droppedItems) ? ch.droppedItems : [],
      nextIdCounter: Math.max(1, Math.floor(Number(ch.nextIdCounter) || 1)),
    },
    updatedAt: Number(rec.updatedAt) || Date.now(),
  };
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readKey(db: IDBDatabase, key: string): Promise<unknown> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Load active saved world with automatic V1->V2 migration and backup slot fallback.
 */
export async function loadActiveWorldSave(): Promise<WorldSaveDataV2 | null> {
  const db = await openDatabase();
  if (db) {
    const primary = normalizeSaveRecord(await readKey(db, ACTIVE_KEY));
    if (primary) return primary;

    const backup = normalizeSaveRecord(await readKey(db, BACKUP_KEY));
    if (backup) return backup;
  }

  // Fallback to localStorage if IndexedDB is disabled in private mobile mode
  try {
    const raw = window.localStorage.getItem('eight_save_v2');
    if (raw) {
      const parsed = normalizeSaveRecord(JSON.parse(raw));
      if (parsed) return parsed;
    }
  } catch {
    // ignore storage errors
  }

  return null;
}

/**
 * Persist V2 world save atomically with prior-save rotation into backup_world.
 */
export async function saveActiveWorld(data: WorldSaveDataV2): Promise<boolean> {
  const payload: WorldSaveDataV2 = {
    ...data,
    schemaVersion: 2,
    updatedAt: Date.now(),
  };

  let saved = false;
  const db = await openDatabase();
  if (db) {
    try {
      const existing = await readKey(db, ACTIVE_KEY);
      saved = await new Promise<boolean>((resolve) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        if (existing) {
          store.put(existing, BACKUP_KEY);
        }
        store.put(payload, ACTIVE_KEY);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      });
    } catch {
      saved = false;
    }
  }

  // Also mirror compact backup in localStorage when small enough (guards iOS Safari pagehide)
  try {
    const json = JSON.stringify(payload);
    if (json.length < 1_800_000) {
      window.localStorage.setItem('eight_save_v2', json);
      saved = true;
    }
  } catch {
    // ignore quota errors
  }

  return saved;
}

export async function loadAudioSettings(): Promise<AudioSettings> {
  const db = await openDatabase();
  let raw: unknown = null;
  if (db) {
    raw = await readKey(db, AUDIO_KEY);
  }
  if (!raw) {
    try {
      const ls = window.localStorage.getItem('eight_audio_v2');
      if (ls) raw = JSON.parse(ls);
    } catch {
      // ignore
    }
  }
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_AUDIO_SETTINGS };
  const s = raw as Partial<AudioSettings>;
  const c = (v: unknown, fb: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : fb;
  };
  return {
    masterVolume: c(s.masterVolume, DEFAULT_AUDIO_SETTINGS.masterVolume),
    sfxVolume: c(s.sfxVolume, DEFAULT_AUDIO_SETTINGS.sfxVolume),
    ambientVolume: c(s.ambientVolume, DEFAULT_AUDIO_SETTINGS.ambientVolume),
    muted: Boolean(s.muted),
  };
}

export async function saveAudioSettings(settings: AudioSettings): Promise<void> {
  try {
    window.localStorage.setItem('eight_audio_v2', JSON.stringify(settings));
  } catch {
    // ignore
  }
  const db = await openDatabase();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(settings, AUDIO_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // ignore
  }
}
