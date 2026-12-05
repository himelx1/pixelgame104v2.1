/**
 * Central balancing & gameplay configuration for EIGHT V2: The Living Survival Update.
 * All timers, depletion rates, thresholds, durability, rewards, and modifiers live here
 * so gameplay can be tuned without modifying core system logic.
 */
export const BALANCE_CONFIG = {
  SAVE_VERSION: 2,
  WORLD_GEN_VERSION: 1,
  AUTO_SAVE_INTERVAL_SEC: 20,

  // Exact day/night cycle: 8 real-world minutes = 24 game hours (1 game hour = 20 real sec)
  CLOCK: {
    DAY_DURATION_REAL_SEC: 480,
    MINUTES_PER_DAY: 1440,
    START_DAY: 1,
    START_MINUTE: 7 * 60, // 7:00 AM
    SLEEP_START_MINUTE: 20 * 60, // 8:00 PM (inclusive)
    SLEEP_END_MINUTE: 6 * 60, // 6:00 AM (exclusive)
    WAKE_MINUTE: 6 * 60, // 6:00 AM
    SLEEP_DURATION_SEC: 2.6,
    SLEEP_WAKE_HOLD_SEC: 0.45,
  },

  // Survival bars (0..100; temperature 50 = ideal neutral comfort)
  SURVIVAL: {
    MAX_VALUE: 100,
    IDEAL_TEMP: 50,
    COLD_WARNING: 30,
    COLD_EXTREME: 18,
    HOT_WARNING: 70,
    HOT_EXTREME: 82,
    LOW_WARNING: 25,
    CRITICAL_WARNING: 12,

    // Depletion per real-world second (comfortable survival pacing)
    HUNGER_DRAIN_PER_SEC: 0.14, // ~11.9 real min full->empty at rest
    THIRST_DRAIN_PER_SEC: 0.19, // ~8.8 real min full->empty at rest
    HEAT_THIRST_MULTIPLIER: 1.85,
    EXERTION_HUNGER_MULT: 1.45,
    EXERTION_THIRST_MULT: 1.55,

    // Sustained zero-bar damage delay & HP loss per second
    STARVE_GRACE_SEC: 4,
    DEHYDRATE_GRACE_SEC: 4,
    STARVE_HP_DRAIN_PER_SEC: 1.6,
    DEHYDRATE_HP_DRAIN_PER_SEC: 2.1,
    COLD_HP_DRAIN_PER_SEC: 1.8,
    HEAT_HP_DRAIN_PER_SEC: 1.6,
    DROWNING_HP_DRAIN_PER_SEC: 2.8,

    // Gentle passive health regen when well-fed, hydrated, and comfortable
    REGEN_MIN_HUNGER: 70,
    REGEN_MIN_THIRST: 70,
    REGEN_HP_PER_SEC: 0.35,

    // Temperature steering speed (units per second toward ambient target)
    TEMP_CHANGE_RATE: 1.8,
    CAMPFIRE_WARM_RADIUS: 5.5,
    CAMPFIRE_WARM_BONUS: 26,
    FURNACE_WARM_RADIUS: 4.0,
    FURNACE_WARM_BONUS: 16,
    WATER_COOL_OFFSET: -12,
    SWIM_COOL_OFFSET: -18,

    // Ambient baseline biome temperatures (0..100 comfort scale)
    BIOME_BASE_TEMP: {
      normal: 52,
      desert: 76,
      snow: 22,
    },

    // Stamina exact action thresholds
    STAMINA_STRENUOUS_MIN: 50, // > 50% permitted; <= 50% restricts chopping, mining, swim entry
    STAMINA_RUN_MIN: 20, // < 20% disables running
    STAMINA_RUN_DRAIN_PER_SEC: 10.5,
    STAMINA_DESERT_RUN_MULT: 1.25,
    STAMINA_SWIM_DRAIN_PER_SEC: 6.2,
    STAMINA_JUMP_COST: 7,
    STAMINA_CHOP_COST: 9,
    STAMINA_MINE_COST: 10,
    STAMINA_GATHER_COST: 2.5,

    // Stamina recovery per real second
    STAMINA_IDLE_REGEN_PER_SEC: 12.5,
    STAMINA_WALK_REGEN_PER_SEC: 5.2,
    STAMINA_LOW_FOOD_REGEN_MULT: 0.48,
    STAMINA_LOW_WATER_REGEN_MULT: 0.45,

    // Sleep recovery (partial balanced recovery — does NOT refill all bars to 100%)
    SLEEP_RECOVERY: {
      staminaGain: 50,
      healthGain: 18,
      hungerCost: 10,
      thirstCost: 12,
      tempNudge: 0.65, // Moves 65% closer to ideal comfort (50)
    },

    // Respawn values after defeat
    RESPAWN: {
      health: 65,
      hunger: 55,
      thirst: 55,
      temperature: 50,
      stamina: 80,
    },
  },

  // Movement speeds & biome modifiers
  MOVEMENT: {
    BASE_WALK_SPEED: 4.5,
    RUN_SPEED_MULT: 1.56,
    LOW_STAMINA_WALK_MULT: 0.72,
    SEVERE_THIRST_SPEED_MULT: 0.8,
    EXTREME_COLD_SPEED_MULT: 0.82,
    EMERGENCY_SWIM_MULT: 0.68,

    BIOME_MOD: {
      normal: 1.0,
      desert: 0.88,
      snow: 0.78,
    },
    SHALLOW_WATER_MULT: 0.72,
    DEEP_WATER_SWIM_MULT: 0.6,

    JUMP_DURATION_SEC: 0.44,
    JUMP_PEAK_PX: 26,
    LAND_DURATION_SEC: 0.12,
    WATER_TRANSITION_SEC: 0.2,
  },

  // Inventory & Storage
  INVENTORY: {
    PLAYER_SLOTS: 24,
    MAX_STACK_SIZE: 64,
    CHEST_SLOTS: 16, // Exact requirement: 16 slots x 64 = 1,024 max items per chest
  },

  // Resource nodes, interaction range & durability
  INTERACTION: {
    RANGE_TILES: 2.15,
    WATER_RANGE_TILES: 1.85,
    WORKSTATION_RANGE_TILES: 2.35,
    PLACEMENT_MAX_RANGE: 4.2,

    // Action durations (seconds) — synced with animation hit/completion frames
    CHOP_SWING_SEC: 0.56,
    MINE_SWING_SEC: 0.62,
    GATHER_SEC: 0.46,
    PICKUP_SEC: 0.28,
    EAT_SEC: 0.68,
    DRINK_SEC: 0.62,
    CRAFT_ANIM_SEC: 0.52,
    INTERACT_ANIM_SEC: 0.26,

    // Node durability (hits required)
    TREE_HP: 4,
    ROCK_HP: 4,
    COAL_ROCK_HP: 5,

    // Natural regeneration intervals (in GAME minutes: 1440 = 1 full 5-min game day)
    FRUIT_REGEN_GAME_MIN: 960, // ~16 game hours (~3.3 real minutes)
    BERRY_REGEN_GAME_MIN: 720, // ~12 game hours (~2.5 real minutes)
    VEG_REGEN_GAME_MIN: 1080, // ~18 game hours (~3.75 real minutes)
    GROUND_REGEN_GAME_MIN: 1440, // ~1 game day

    // Ground resource drop pickup behavior
    DROP_PICKUP_DELAY_SEC: 0.55,
    DROP_PICKUP_RADIUS_TILES: 1.25,

    // Direct safe fresh water drink recovery
    DIRECT_DRINK_THIRST: 26,
  },

  // Campfire & Furnace fuel burn times (real-world seconds)
  WORKSTATIONS: {
    CAMPFIRE_COOK_CHECK_INTERVAL: 0.1,
    FUEL_BURN_SEC: {
      branch: 18,
      plank: 28,
      wood: 45,
      charcoal: 90,
      coal: 120,
    } as Record<string, number>,
  },

  // Visual environmental effects pooling
  EFFECTS: {
    MAX_FOOTPRINTS: 96,
    MAX_PARTICLES: 120,
    FOOTPRINT_STEP_DIST: 0.58,
    FOOTPRINT_LIFETIME_SEC: {
      grass: 2.4,
      sand: 7.5,
      snow: 11.0,
    },
  },
} as const;
