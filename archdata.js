/*
 * Archaeology (Ascension 0) run model + skill-point optimizer.
 *
 * A from-scratch expected-value port of the community Rust optimizer
 * (lightbeamsoup/ob_arch_optimizer) and the wiki tables:
 *   https://shminer.miraheze.org/wiki/Archaeology
 *   https://shminer.miraheze.org/wiki/Guides/Archaeology_Guide
 *
 * Scope (v1): Ascension 0 only. Skills are the five base skills; every
 * fragment/gem upgrade, card, bundle and similar bonus is folded into the
 * `lump` bonuses the player copies from the in-game Archaeology stats
 * popup, so no per-upgrade cost tables are needed. ExportStats records
 * none of this, so everything here is manual entry (like Snowflakes).
 *
 * The run is deterministic expected value, not attack-by-attack
 * simulation: each stage has the expected block mix, a block takes
 * hp / expected-damage-per-hit attacks, stamina mods refund their
 * expected value, and the final stage is taken fractionally. Abilities,
 * crosshairs and cards are not modelled; use the lump bonuses to
 * approximate them. Block tiers, spawn weights and boss floors are the
 * Rust optimizer's extracted wiki data (Divine blocks excluded: they
 * only appear from Ascension 1).
 *
 * Exposed as window.ArchData.
 */
(function (global) {
  "use strict";

  var BASE_DAMAGE = 10;
  var BASE_STAMINA = 100;
  var BLOCKS_PER_STAGE = 24;
  var BASE_STAMINA_MOD_GAIN = 3;
  var BASE_SPEED_MOD_GAIN = 10;

  var SKILLS = [
    { id: "strength", name: "Strength", cap: 50,
      effect: "+1 flat damage, +1% damage, +3% crit damage per level" },
    { id: "agility", name: "Agility", cap: 50,
      effect: "+5 max stamina, +1% crit chance, +0.2% speed mod chance per level" },
    { id: "perception", name: "Perception", cap: 25,
      effect: "+4% fragment gain, +0.3% loot mod chance, +2 armor penetration per level" },
    { id: "intellect", name: "Intellect", cap: 25,
      effect: "+5% experience gain, +0.3% exp mod chance, +3% armor penetration per level" },
    { id: "luck", name: "Luck", cap: 25,
      effect: "+2% crit chance, +0.2% all mod chances per level" }
  ];
  var SKILL_BY_ID = {};
  SKILLS.forEach(function (s) { SKILL_BY_ID[s.id] = s; });

  var RARITIES = ["dirt", "common", "rare", "epic", "legendary", "mythic"];
  var FRAGMENT_RARITIES = ["common", "rare", "epic", "legendary", "mythic"];

  // Lump bonuses: everything the skills do not provide (fragment/gem
  // upgrades, cards, bundles, Block Bonker, ...), copied from the
  // in-game stats popup. Defaults are neutral.
  var LUMP_FIELDS = [
    { id: "flatDamage", label: "Flat damage (bonus)", def: 0, step: "any" },
    { id: "damagePct", label: "Damage (bonus %)", def: 0, step: "any" },
    { id: "critChancePct", label: "Crit chance (bonus %)", def: 0, step: "any" },
    { id: "critDamagePct", label: "Crit damage (bonus %)", def: 0, step: "any" },
    { id: "superCritChancePct", label: "Super crit chance (% total)", def: 0, step: "any" },
    { id: "superCritDamagePct", label: "Super crit damage (bonus %)", def: 0, step: "any" },
    { id: "ultraCritChancePct", label: "Ultra crit chance (% total)", def: 0, step: "any" },
    { id: "ultraCritDamagePct", label: "Ultra crit damage (bonus %)", def: 0, step: "any" },
    { id: "armorPenFlat", label: "Armor penetration (flat bonus)", def: 0, step: "any" },
    { id: "armorPenPct", label: "Armor penetration (bonus %)", def: 0, step: "any" },
    { id: "expGainPct", label: "Exp gain (bonus %)", def: 0, step: "any" },
    { id: "expGainMult", label: "Exp gain multiplier (x)", def: 1, step: "any" },
    { id: "fragmentGainPct", label: "Fragment gain (bonus %)", def: 0, step: "any" },
    { id: "fragmentGainMult", label: "Fragment gain multiplier (x)", def: 1, step: "any" },
    { id: "staminaFlat", label: "Max stamina (flat bonus)", def: 0, step: "any" },
    { id: "staminaPct", label: "Max stamina (bonus %)", def: 0, step: "any" },
    { id: "staminaModChancePct", label: "Stamina mod chance (bonus %)", def: 0, step: "any" },
    { id: "staminaModGainBonus", label: "Stamina mod gain (bonus)", def: 0, step: "any" },
    { id: "lootModChancePct", label: "Loot mod chance (bonus %)", def: 0, step: "any" },
    { id: "expModChancePct", label: "Exp mod chance (bonus %)", def: 0, step: "any" },
    { id: "allModChancePct", label: "All mod chances (bonus %)", def: 0, step: "any" },
    { id: "speedModChancePct", label: "Speed mod chance (bonus %)", def: 0, step: "any" },
    { id: "lootModGainBonus", label: "Loot mod gain (bonus x)", def: 0, step: "any" },
    { id: "expModGainBonus", label: "Exp mod gain (bonus x)", def: 0, step: "any" },
    { id: "speedModGainBonus", label: "Speed mod gain (bonus attacks)", def: 0, step: "any" },
    { id: "statCapBonus", label: "All stat caps bonus (+5 upgrade)", def: 0, step: "1" },
    // Block cards per rarity: % block health removed (and % exp/fragments
    // added). Edited with the card selectors in section 1.
    { id: "cardDirtPct", label: "Dirt card (% HP removed)", def: 0, step: "any", card: "dirt" },
    { id: "cardCommonPct", label: "Common card (% HP removed)", def: 0, step: "any", card: "common" },
    { id: "cardRarePct", label: "Rare card (% HP removed)", def: 0, step: "any", card: "rare" },
    { id: "cardEpicPct", label: "Epic card (% HP removed)", def: 0, step: "any", card: "epic" },
    { id: "cardLegendaryPct", label: "Legendary card (% HP removed)", def: 0, step: "any", card: "legendary" },
    { id: "cardMythicPct", label: "Mythic card (% HP removed)", def: 0, step: "any", card: "mythic" },
    { id: "strengthSkillBuffLvl", label: "Strength skill buff level (0-5)", def: 0, step: "1" },
    { id: "agilitySkillBuffLvl", label: "Agility skill buff level (0-5)", def: 0, step: "1" },
    { id: "perceptionSkillBuffLvl", label: "Perception skill buff level (0-5)", def: 0, step: "1" },
    { id: "intellectSkillBuffLvl", label: "Intellect skill buff level (0-5)", def: 0, step: "1" }
  ];

  /* Archaeology block cards: -X% block health, +X% exp and fragments
   * from that block (Rust optimizer values; Polychrome is 50% with the
   * "Polychrome Archaeology Card Bonus +15%" upgrade). */
  var CARD_TYPES = [
    { id: "none", label: "None", pct: 0 },
    { id: "standard", label: "Standard -10%", pct: 10 },
    { id: "gilded", label: "Gilded -20%", pct: 20 },
    { id: "polychrome", label: "Poly -35%", pct: 35 },
    { id: "polychrome50", label: "Poly + bonus -50%", pct: 50 }
  ];
  var CARD_FIELD = {};
  LUMP_FIELDS.forEach(function (f) { if (f.card) CARD_FIELD[f.card] = f.id; });

  /* Block tiers: base stats, plus the stage-100 (x2 hp) and stage-150
   * (x4 hp) scalings. `fragments` is the fragment currency of the same
   * rarity (dirt drops none). Tier 4 of every rarity only spawns from
   * Ascension 2 (the wiki lists its starting floor as "2: 81" etc.), so
   * the Ascension 0 model never uses it; see BLOCK_MIN_ASCENSION. */
  function bt(rarity, tier, unlock, hp, armor, xp, fragments, hp100, armor100, hp150, armor150) {
    return { rarity: rarity, tier: tier, unlock: unlock, hp: hp, armor: armor, xp: xp,
             fragments: fragments, hp100: hp100, armor100: armor100, hp150: hp150, armor150: armor150 };
  }
  var BLOCK_MIN_ASCENSION = { 4: 2 };
  var BLOCK_TIERS = [
    bt("dirt", 1, 1, 100, 0, 0.05, 0, 200, 0, 400, 0),
    bt("dirt", 2, 12, 300, 0, 0.15, 0, 600, 0, 1200, 0),
    bt("dirt", 3, 24, 900, 0, 0.45, 0, 1800, 0, 3600, 0),
    bt("dirt", 4, 81, 2700, 0, 1.35, 0, 5400, 0, 10800, 0),
    bt("common", 1, 1, 250, 5, 0.15, 0.01, 500, 7.5, 1000, 7.5),
    bt("common", 2, 18, 750, 8.25, 0.45, 0.02, 1500, 12.38, 3000, 12.38),
    bt("common", 3, 30, 2250, 13.61, 1.35, 0.04, 4500, 20.42, 9000, 20.42),
    bt("common", 4, 96, 6780, 22.46, 4.05, 0.08, 13500, 33.69, 27000, 33.69),
    bt("rare", 1, 3, 550, 12, 0.35, 0.01, 1100, 18, 2200, 18),
    bt("rare", 2, 26, 1650, 19.8, 1.05, 0.02, 3300, 29.7, 6600, 29.7),
    bt("rare", 3, 36, 4950, 32.67, 3.15, 0.04, 9900, 49, 19800, 49),
    bt("rare", 4, 111, 14850, 53.91, 9.45, 0.08, 29700, 80.86, 59400, 80.86),
    bt("epic", 1, 6, 1150, 25, 1.0, 0.01, 2300, 37.5, 4600, 37.5),
    bt("epic", 2, 30, 3450, 41.25, 3.0, 0.02, 6900, 61.88, 13800, 61.88),
    bt("epic", 3, 42, 10350, 68.06, 9.0, 0.04, 20700, 102.09, 41400, 102.09),
    bt("epic", 4, 126, 31050, 112.3, 27.0, 0.08, 62100, 168.45, 124200, 168.45),
    bt("legendary", 1, 12, 1950, 50, 3.5, 0.01, 3900, 75, 7800, 75),
    bt("legendary", 2, 32, 5850, 82.5, 10.5, 0.02, 11700, 123.75, 23400, 123.75),
    bt("legendary", 3, 45, 17550, 136.12, 31.5, 0.04, 35100, 204.19, 70200, 204.19),
    bt("legendary", 4, 136, 52650, 224.61, 94.5, 0.08, 105300, 336.91, 210600, 336.91),
    bt("mythic", 1, 20, 3500, 150, 7.5, 0.01, 7000, 225, 14000, 225),
    bt("mythic", 2, 35, 10500, 247.5, 22.5, 0.02, 21000, 371.25, 42000, 371.25),
    bt("mythic", 3, 50, 31500, 408.37, 67.5, 0.04, 63000, 612.56, 126000, 612.56),
    bt("mythic", 4, 141, 94500, 673.82, 202.5, 0.08, 189000, 1010.73, 378000, 1010.73)
  ];

  /* Spawn chances per stage range (wiki Block Spawn Chance table), in %
   * per slot. Each of the 24 slots rolls these chances; whatever is left
   * of 100% is an empty slot, so a normal stage holds a random number of
   * blocks (about 10 early, about 16 at 100-149). Players confirm the
   * count varies per stage, and this reading matches their typical runs;
   * filling all 24 slots under-predicted depth badly. Divine chances are
   * kept for reference, but Divine blocks do not spawn in Ascension 0
   * (confirmed by a player at stage 144), so those slots stay empty. */
  var SPAWN_TABLE = [
    [1, 2, [["dirt", 28.57], ["common", 14.29]]],
    [3, 4, [["dirt", 25.40], ["common", 12.70], ["rare", 11.11]]],
    [5, 5, [["dirt", 25.52], ["common", 10.94], ["rare", 12.50]]],
    [6, 9, [["dirt", 22.97], ["common", 9.84], ["rare", 11.25], ["epic", 10.00]]],
    [10, 11, [["dirt", 23.41], ["common", 8.78], ["rare", 9.88], ["epic", 11.11]]],
    [12, 14, [["dirt", 21.74], ["common", 8.15], ["rare", 9.17], ["epic", 10.32], ["legendary", 7.14]]],
    [15, 19, [["dirt", 21.27], ["common", 7.98], ["rare", 8.97], ["epic", 11.54], ["legendary", 7.69]]],
    [20, 24, [["dirt", 19.50], ["common", 7.31], ["rare", 8.23], ["epic", 12.34], ["legendary", 8.64], ["mythic", 5.00]]],
    [25, 29, [["dirt", 18.47], ["common", 7.92], ["rare", 9.05], ["epic", 12.06], ["legendary", 10.56], ["mythic", 5.00]]],
    [30, 49, [["dirt", 18.10], ["common", 9.05], ["rare", 7.92], ["epic", 11.88], ["legendary", 11.88], ["mythic", 5.00]]],
    [50, 59, [["dirt", 16.53], ["common", 8.26], ["rare", 9.64], ["epic", 13.50], ["legendary", 11.57], ["mythic", 5.44], ["divine", 2.00]]],
    [60, 69, [["dirt", 16.49], ["common", 8.25], ["rare", 9.62], ["epic", 13.47], ["legendary", 11.54], ["mythic", 5.43], ["divine", 2.22]]],
    [70, 99, [["dirt", 16.39], ["common", 9.83], ["rare", 9.83], ["epic", 11.47], ["legendary", 11.47], ["mythic", 5.74], ["divine", 2.50]]],
    [100, 149, [["dirt", 15.70], ["common", 9.42], ["rare", 9.42], ["epic", 10.99], ["legendary", 12.82], ["mythic", 6.90], ["divine", 3.33]]],
    [150, 100000, [["dirt", 13.50], ["common", 8.10], ["rare", 9.72], ["epic", 11.67], ["legendary", 14.00], ["mythic", 9.33], ["divine", 6.67]]]
  ];

  /* Boss floors keep exact block counts (wiki Boss Floors table). */
  var BOSS_FLOORS = {
    11: [["dirt", 24]], 17: [["common", 24]], 23: [["dirt", 24]],
    25: [["rare", 24]], 29: [["epic", 24]], 31: [["legendary", 24]],
    34: [["common", 20], ["legendary", 4]], 35: [["rare", 24]],
    41: [["epic", 24]], 44: [["legendary", 24]],
    49: [["dirt", 6], ["common", 6], ["rare", 6], ["mythic", 6]],
    74: [["common", 22], ["divine", 2]], 95: [["common", 24]],
    98: [["mythic", 24]],
    99: [["common", 4], ["rare", 4], ["epic", 4], ["legendary", 4], ["mythic", 4], ["divine", 4]],
    110: [["rare", 24]], 125: [["epic", 24]], 135: [["legendary", 24]],
    140: [["mythic", 24]], 149: [["divine", 24]]
  };

  /* Block Stat Multipliers beyond stage 150 (wiki): each threshold
   * multiplies all blocks' health and armour again. Stages 100 and 150
   * are built into the block tiers (hp100/hp150). */
  var STAGE_MULTIPLIERS = [
    [200, 2, 1.5], [250, 2, 1.5], [300, 4, 2.25], [350, 2, 1.5],
    [400, 2, 1.5], [450, 2, 1.5], [500, 2, 1.5]
  ];

  /* ---------------------------------------------------------------- */
  /* helpers                                                          */

  function isNum(v) { return typeof v === "number" && isFinite(v); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function clamp01(v) { return clamp(v, 0, 1); }
  function num(v, fallback) { return isNum(v) ? v : fallback; }

  // Effective cap: base cap plus the lump stat-cap bonus (the stage-42
  // "All Stat Point Caps +5" upgrade: Luck 25 -> 30, Strength 50 -> 55).
  function capFor(skill, lump) {
    var base = typeof skill === "string" ? (SKILL_BY_ID[skill] || {}).cap : skill && skill.cap;
    if (!isNum(base)) return 0;
    var bonus = lump && isNum(lump.statCapBonus) ? Math.max(0, Math.floor(lump.statCapBonus)) : 0;
    return base + bonus;
  }

  function normalizeSkills(skills, lump) {
    var out = {};
    SKILLS.forEach(function (s) {
      var v = skills && isNum(skills[s.id]) ? Math.floor(skills[s.id]) : 0;
      out[s.id] = clamp(v, 0, capFor(s, lump));
    });
    return out;
  }

  function cloneSkills(skills, lump) { return normalizeSkills(skills, lump); }

  function pointsSpent(skills, lump) {
    var s = normalizeSkills(skills, lump), total = 0;
    SKILLS.forEach(function (k) { total += s[k.id]; });
    return total;
  }

  // Per-level skill values including the skill-buff fragment upgrades
  // (each 0-5): e.g. Strength Buff 5 makes flat damage +2/level and
  // damage +1.5%/level; Agility Buff 5 makes stamina +10/level.
  function skillCoeffs(lump) {
    var L = normalizeLump(lump);
    var strBuff = clamp(Math.floor(num(L.strengthSkillBuffLvl, 0)), 0, 5);
    var agiBuff = clamp(Math.floor(num(L.agilitySkillBuffLvl, 0)), 0, 5);
    var perBuff = clamp(Math.floor(num(L.perceptionSkillBuffLvl, 0)), 0, 5);
    var intBuff = clamp(Math.floor(num(L.intellectSkillBuffLvl, 0)), 0, 5);
    return {
      flatPerStr: 1 + 0.2 * strBuff,
      dmgPctPerStr: 1 + 0.1 * strBuff,
      critDmgPerStr: 3,
      staminaPerAgi: 5 + agiBuff,
      critChancePerAgi: 1,
      speedModPerAgi: 0.2 + 0.02 * agiBuff,
      fragPerPer: 4,
      lootModPerPer: 0.3 + 0.01 * perBuff,
      armorPenFlatPerPer: 2 + perBuff,
      expPerInt: 5 + intBuff,
      expModPerInt: 0.3 + 0.01 * intBuff,
      armorPenPctPerInt: 3
    };
  }

  function defaultLump() {
    var out = {};
    LUMP_FIELDS.forEach(function (f) { out[f.id] = f.def; });
    return out;
  }

  function normalizeLump(lump) {
    var out = defaultLump();
    LUMP_FIELDS.forEach(function (f) {
      if (lump && isNum(lump[f.id])) out[f.id] = lump[f.id];
    });
    if (!(out.expGainMult > 0)) out.expGainMult = 1;
    if (!(out.fragmentGainMult > 0)) out.fragmentGainMult = 1;
    out.statCapBonus = clamp(Math.floor(num(out.statCapBonus, 0)), 0, 99);
    ["strengthSkillBuffLvl", "agilitySkillBuffLvl", "perceptionSkillBuffLvl", "intellectSkillBuffLvl"]
      .forEach(function (k) { out[k] = clamp(Math.floor(num(out[k], 0)), 0, 5); });
    return out;
  }

  /* ---------------------------------------------------------------- */
  /* derived stats                                                    */

  function deriveStats(skills, lump) {
    var L = normalizeLump(lump);
    var s = normalizeSkills(skills, L);
    var C = skillCoeffs(L);

    var flatDamage = BASE_DAMAGE + s.strength * C.flatPerStr + L.flatDamage;
    var damagePct = s.strength * C.dmgPctPerStr + L.damagePct;
    var critChancePct = s.agility * C.critChancePerAgi + 2 * s.luck + L.critChancePct;
    var critDamagePct = s.strength * C.critDmgPerStr + L.critDamagePct;
    var superCritChancePct = L.superCritChancePct;
    var superCritDamagePct = L.superCritDamagePct;
    var ultraCritChancePct = L.ultraCritChancePct;
    var ultraCritDamagePct = L.ultraCritDamagePct;

    var armorPenFlat = s.perception * C.armorPenFlatPerPer + L.armorPenFlat;
    var armorPenPct = s.intellect * C.armorPenPctPerInt + L.armorPenPct;

    var fragmentGainPct = s.perception * C.fragPerPer + L.fragmentGainPct;
    var fragmentMult = (1 + fragmentGainPct / 100) * L.fragmentGainMult;
    var expGainPct = s.intellect * C.expPerInt + L.expGainPct;
    var expMult = (1 + expGainPct / 100) * L.expGainMult;

    var maxStamina = Math.max(1,
      (BASE_STAMINA + s.agility * C.staminaPerAgi + L.staminaFlat) * (1 + L.staminaPct / 100));

    var allModPct = 0.2 * s.luck + L.allModChancePct;
    var speedModChancePct = s.agility * C.speedModPerAgi + allModPct + L.speedModChancePct;
    var staminaModChancePct = L.staminaModChancePct + allModPct;
    var lootModChancePct = s.perception * C.lootModPerPer + allModPct + L.lootModChancePct;
    var expModChancePct = s.intellect * C.expModPerInt + allModPct + L.expModChancePct;

    var lootModAvg = 2 + L.lootModGainBonus;
    var expModAvg = 3 + L.expModGainBonus;
    var staminaModGain = BASE_STAMINA_MOD_GAIN + L.staminaModGainBonus;
    var speedModGain = BASE_SPEED_MOD_GAIN + L.speedModGainBonus;

    var speedProcBonus = (speedModChancePct / 100) * (0.45 + speedModGain / 100);
    var attackRate = Math.max(0.1, 1 + speedProcBonus);

    var pc = clamp01(critChancePct / 100);
    var ps = clamp01(superCritChancePct / 100);
    var pu = clamp01(ultraCritChancePct / 100);
    var critMult = 1.5 * (1 + critDamagePct / 100);
    // Bases from a real stats popup: Super Crit Damage 2.80x with the
    // +40% upgrade maxed (2 x 1.4), Ultra Crit Damage 3x at no bonus.
    var superMult = 2 * (1 + superCritDamagePct / 100);
    var ultraMult = 3 * (1 + ultraCritDamagePct / 100);
    var expectedCritMult = (1 - pc)
      + pc * (1 - ps) * critMult
      + pc * ps * (1 - pu) * critMult * superMult
      + pc * ps * pu * critMult * superMult * ultraMult;

    var cards = {};
    Object.keys(CARD_FIELD).forEach(function (r) {
      cards[r] = clamp(num(L[CARD_FIELD[r]], 0), 0, 90) / 100;
    });

    return {
      skills: s, lump: L, cards: cards,
      flatDamage: flatDamage, damagePct: damagePct, baseHit: flatDamage * (1 + damagePct / 100),
      critChancePct: critChancePct, critDamagePct: critDamagePct,
      superCritChancePct: superCritChancePct, superCritDamagePct: superCritDamagePct,
      ultraCritChancePct: ultraCritChancePct, ultraCritDamagePct: ultraCritDamagePct,
      critMult: critMult, superMult: superMult, ultraMult: ultraMult,
      expectedCritMult: expectedCritMult,
      pCrit: pc, pSuper: ps, pUltra: pu,
      armorPenFlat: armorPenFlat, armorPenPct: armorPenPct,
      fragmentGainPct: fragmentGainPct, fragmentMult: fragmentMult,
      expGainPct: expGainPct, expMult: expMult,
      maxStamina: maxStamina,
      speedModChancePct: speedModChancePct, staminaModChancePct: staminaModChancePct,
      lootModChancePct: lootModChancePct, expModChancePct: expModChancePct,
      lootModAvg: lootModAvg, expModAvg: expModAvg,
      staminaModGain: staminaModGain, speedModGain: speedModGain,
      attackRate: attackRate,
      lootModEV: 1 + clamp01(lootModChancePct / 100) * (lootModAvg - 1),
      expModEV: 1 + clamp01(expModChancePct / 100) * (expModAvg - 1),
      staminaModP: clamp01(staminaModChancePct / 100)
    };
  }

  function effectiveArmor(stats, armor) {
    return Math.max(0, armor * (1 - stats.armorPenPct / 100) - stats.armorPenFlat);
  }

  // Expected damage of one hit against a block with this armour.
  // Hierarchical crits; every outcome deals at least 1 after armour.
  function expectedDamagePerHit(stats, armor) {
    var eff = effectiveArmor(stats, armor);
    var base = stats.baseHit;
    var pc = stats.pCrit, ps = stats.pSuper, pu = stats.pUltra;
    var hit = function (mult) { return Math.max(1, base * mult - eff); };
    return (1 - pc) * hit(1)
      + pc * (1 - ps) * hit(stats.critMult)
      + pc * ps * (1 - pu) * hit(stats.critMult * stats.superMult)
      + pc * ps * pu * hit(stats.critMult * stats.superMult * stats.ultraMult);
  }

  // The distinct per-hit outcomes against a block: [{ p, d }] with every
  // d >= 1 after armour (non-crit, crit, super, ultra; zero-p dropped).
  function hitOutcomes(stats, armor) {
    var eff = effectiveArmor(stats, armor);
    var base = stats.baseHit;
    var pc = stats.pCrit, ps = stats.pSuper, pu = stats.pUltra;
    var raw = [
      [1 - pc, 1],
      [pc * (1 - ps), stats.critMult],
      [pc * ps * (1 - pu), stats.critMult * stats.superMult],
      [pc * ps * pu, stats.critMult * stats.superMult * stats.ultraMult]
    ];
    var out = [];
    raw.forEach(function (r) {
      if (r[0] > 1e-12) out.push({ p: r[0], d: Math.max(1, base * r[1] - eff) });
    });
    return out;
  }

  var EXACT_HITS_LIMIT = 12;

  /*
   * Expected number of attacks to destroy one block of `hp`. Damage is
   * applied to the front block only, so overkill on the killing hit is
   * wasted and every block needs at least one attack: this is NOT
   * hp / expected damage. Short fights (where crit overkill matters
   * most) are computed exactly as E[N] = sum_n P(S_n < hp) over the
   * distribution of cumulative damage; long fights use the renewal
   * approximation hp/mu + E[X^2]/(2 mu^2), the mean overshoot.
   */
  function expectedHitsToKill(hp, outcomes) {
    if (!(hp > 0)) return 0;
    var mu = 0, m2 = 0;
    outcomes.forEach(function (o) { mu += o.p * o.d; m2 += o.p * o.d * o.d; });
    if (outcomes.length === 1) return Math.ceil(hp / outcomes[0].d - 1e-9);
    if (hp / mu > EXACT_HITS_LIMIT) return hp / mu + m2 / (2 * mu * mu);
    var dist = new Map();
    dist.set(0, 1);
    var expected = 0;
    for (var n = 0; n < 4 * EXACT_HITS_LIMIT && dist.size; n++) {
      var alive = 0;
      dist.forEach(function (p) { alive += p; });
      expected += alive;
      if (alive < 1e-10) break;
      var next = new Map();
      dist.forEach(function (p, s) {
        outcomes.forEach(function (o) {
          var s2 = s + o.d;
          if (s2 >= hp) return;
          var q = p * o.p;
          if (q < 1e-13) return;
          var k = Math.round(s2 * 1e6) / 1e6;
          next.set(k, (next.get(k) || 0) + q);
        });
      });
      dist = next;
    }
    return expected;
  }

  function blockForStage(rarity, stage) {
    var best = null;
    BLOCK_TIERS.forEach(function (b) {
      if (b.rarity === rarity && !(BLOCK_MIN_ASCENSION[b.tier] > 0) &&
          b.unlock <= stage && (!best || b.unlock > best.unlock)) best = b;
    });
    if (best) return best;
    for (var i = 0; i < BLOCK_TIERS.length; i++) {
      if (BLOCK_TIERS[i].rarity === rarity) return BLOCK_TIERS[i];
    }
    return BLOCK_TIERS[0];
  }

  function scaledBlock(block, stage) {
    if (stage >= 150) {
      var hp = block.hp150, armor = block.armor150;
      STAGE_MULTIPLIERS.forEach(function (m) {
        if (stage >= m[0]) { hp *= m[1]; armor *= m[2]; }
      });
      return { hp: hp, armor: armor };
    }
    if (stage >= 100) return { hp: block.hp100, armor: block.armor100 };
    return { hp: block.hp, armor: block.armor };
  }

  function stageLayout(stage) {
    if (BOSS_FLOORS[stage]) {
      return BOSS_FLOORS[stage]
        .filter(function (e) { return e[0] !== "divine"; })
        .map(function (e) { return { rarity: e[0], count: e[1] }; });
    }
    var weights = null;
    for (var i = 0; i < SPAWN_TABLE.length; i++) {
      if (stage >= SPAWN_TABLE[i][0] && stage <= SPAWN_TABLE[i][1]) { weights = SPAWN_TABLE[i][2]; break; }
    }
    if (!weights) weights = SPAWN_TABLE[SPAWN_TABLE.length - 1][2];
    weights = weights.filter(function (e) { return e[0] !== "divine"; });
    return weights.map(function (e) {
      return { rarity: e[0], count: BLOCKS_PER_STAGE * e[1] / 100 };
    });
  }

  /* ---------------------------------------------------------------- */
  /* run simulation (expected value)                                  */
  /*
   * opts: { lump, stageCap } (stageCap default 150).
   * Stamina mods refund expected value per destroyed block (cap at max
   * stamina ignored). The run stops when the pool cannot pay a stage's
   * expected cost; that stage still counts fractionally.
   */
  function simulateRun(skills, opts) {
    opts = opts || {};
    var stats = deriveStats(skills, opts.lump);
    var stageCap = isNum(opts.stageCap) && opts.stageCap > 0 ? Math.floor(opts.stageCap) : 150;
    stageCap = clamp(stageCap, 1, 500);

    var pool = stats.maxStamina;
    var fragmentsPerRun = {}, totalAttacks = 0, blocksDestroyed = 0;
    FRAGMENT_RARITIES.forEach(function (r) { fragmentsPerRun[r] = 0; });
    var xpPerRun = 0;
    var stagesCleared = 0;
    var deepestStage = 0;
    var partialFraction = 0;
    var endedAtCap = false;

    // Hits-to-kill depends only on (hp, armour) for fixed stats.
    var hitsCache = {};
    function hitsFor(scaled) {
      var key = scaled.hp + "|" + scaled.armor;
      if (!(key in hitsCache)) {
        hitsCache[key] = expectedHitsToKill(scaled.hp, hitOutcomes(stats, scaled.armor));
      }
      return hitsCache[key];
    }

    for (var stage = 1; stage <= stageCap; stage++) {
      var layout = stageLayout(stage);
      var stageAttacks = 0, stageBlocks = 0, stageXp = 0, stageFrags = {};
      layout.forEach(function (entry) {
        var block = blockForStage(entry.rarity, stage);
        var scaled = scaledBlock(block, stage);
        var card = stats.cards[entry.rarity] || 0;
        if (card > 0) scaled = { hp: scaled.hp * (1 - card), armor: scaled.armor };
        var hits = hitsFor(scaled);
        stageAttacks += entry.count * hits;
        stageBlocks += entry.count;
        stageXp += entry.count * block.xp * (1 + card) * stats.expMult * stats.expModEV;
        if (entry.rarity !== "dirt" && block.fragments > 0) {
          stageFrags[entry.rarity] = (stageFrags[entry.rarity] || 0)
            + entry.count * block.fragments * (1 + card) * stats.fragmentMult * stats.lootModEV;
        }
      });
      var refund = stageBlocks * stats.staminaModP * stats.staminaModGain;
      var netCost = stageAttacks - refund;

      if (netCost <= pool) {
        pool = Math.min(stats.maxStamina, pool - netCost);
        totalAttacks += stageAttacks;
        blocksDestroyed += stageBlocks;
        xpPerRun += stageXp;
        Object.keys(stageFrags).forEach(function (r) { fragmentsPerRun[r] += stageFrags[r]; });
        stagesCleared += 1;
        deepestStage = stage;
        if (stage === stageCap) endedAtCap = true;
      } else {
        var frac = netCost > 0 ? clamp01(pool / netCost) : 0;
        partialFraction = frac;
        totalAttacks += stageAttacks * frac;
        blocksDestroyed += stageBlocks * frac;
        xpPerRun += stageXp * frac;
        Object.keys(stageFrags).forEach(function (r) { fragmentsPerRun[r] += stageFrags[r] * frac; });
        if (frac > 0) deepestStage = stage;
        pool = 0;
        break;
      }
    }

    var runTimeSeconds = stats.attackRate > 0 ? totalAttacks / stats.attackRate : 0;
    var fragmentsPerSecond = {};
    FRAGMENT_RARITIES.forEach(function (r) {
      fragmentsPerSecond[r] = runTimeSeconds > 0 ? fragmentsPerRun[r] / runTimeSeconds : 0;
    });
    var fragTotalPerSec = 0;
    FRAGMENT_RARITIES.forEach(function (r) { fragTotalPerSec += fragmentsPerSecond[r]; });

    return {
      stats: stats,
      skills: stats.skills,
      stageCap: stageCap,
      deepestStage: deepestStage,
      stagesCleared: stagesCleared,
      partialFraction: partialFraction,
      // Continuous progress: full stages cleared plus the fraction of the
      // stage the run died in (so a full clear of stage N beats dying at
      // 90% of stage N, which [deepestStage, partialFraction] did not).
      depth: stagesCleared + partialFraction,
      endedAtCap: endedAtCap,
      xpPerRun: xpPerRun,
      xpPerSecond: runTimeSeconds > 0 ? xpPerRun / runTimeSeconds : 0,
      fragmentsPerRun: fragmentsPerRun,
      fragmentsPerSecond: fragmentsPerSecond,
      totalFragmentsPerSecond: fragTotalPerSec,
      blocksDestroyed: blocksDestroyed,
      totalAttacks: totalAttacks,
      runTimeSeconds: runTimeSeconds,
      attacksPerSecond: stats.attackRate
    };
  }

  /* ---------------------------------------------------------------- */
  /* objectives + optimizer                                           */
  /*
   * An objective is { type: "deepest" } or { type: "fragments", rarity }.
   * Comparison is lexicographic on a small key array (higher is better):
   * fragments/sec of the target rarity (or deepest stage), then the
   * other measure, then XP/sec as a tie-break.
   */
  function normalizeObjective(objective) {
    if (objective && objective.type === "fragments"
        && FRAGMENT_RARITIES.indexOf(objective.rarity) >= 0) {
      return { type: "fragments", rarity: objective.rarity };
    }
    return { type: "deepest" };
  }

  function objectiveKey(run, objective) {
    var o = normalizeObjective(objective);
    if (o.type === "fragments") {
      return [run.fragmentsPerSecond[o.rarity] || 0, run.depth, run.xpPerSecond];
    }
    return [run.depth, run.totalFragmentsPerSecond, run.xpPerSecond];
  }

  function primaryValue(run, objective) {
    var o = normalizeObjective(objective);
    return o.type === "fragments"
      ? (run.fragmentsPerSecond[o.rarity] || 0)
      : run.depth;
  }

  function compareKeys(a, b) {
    for (var i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
    }
    return 0;
  }

  function runOpts(lump, stageCap) { return { lump: lump, stageCap: stageCap }; }

  // Value of putting the next point into each skill, from `skills`.
  // Hypothetical +1 even when every point is spent (flagged as such).
  function rankNextPoint(skills, opts) {
    opts = opts || {};
    var objective = normalizeObjective(opts.objective);
    var lump = opts.lump, stageCap = opts.stageCap;
    var L = normalizeLump(lump);
    var baseSkills = normalizeSkills(skills, L);
    var baseRun = simulateRun(baseSkills, runOpts(lump, stageCap));
    var baseKey = objectiveKey(baseRun, objective);
    var unspent = isNum(opts.totalPoints) ? opts.totalPoints - pointsSpent(baseSkills, L) : 1;

    var rows = SKILLS.map(function (s, index) {
      var level = baseSkills[s.id];
      var cap = capFor(s, L);
      var capped = level >= cap;
      var run = null, key = null, delta = null;
      if (!capped) {
        var next = cloneSkills(baseSkills, L);
        next[s.id] = level + 1;
        run = simulateRun(next, runOpts(lump, stageCap));
        key = objectiveKey(run, objective);
        delta = primaryValue(run, objective) - primaryValue(baseRun, objective);
      }
      return {
        id: s.id, name: s.name, index: index, level: level, cap: cap,
        capped: capped, effect: s.effect,
        run: run, key: key, delta: delta,
        hypothetical: unspent <= 0,
        better: key ? compareKeys(key, baseKey) > 0 : false
      };
    });

    rows.sort(function (a, b) {
      if (!a.capped && !b.capped) {
        var c = compareKeys(b.key, a.key);
        if (c !== 0) return c;
      }
      if (a.capped !== b.capped) return a.capped ? 1 : -1;
      return a.index - b.index;
    });
    var rank = 0;
    rows.forEach(function (r) { r.rank = r.capped ? null : ++rank; });

    return { baseRun: baseRun, baseKey: baseKey, rows: rows, unspent: unspent, objective: objective };
  }

  // Best single-point swaps (move one point from skill A to skill B).
  function bestSwaps(skills, opts, limit) {
    opts = opts || {};
    var objective = normalizeObjective(opts.objective);
    var lump = opts.lump, stageCap = opts.stageCap;
    var L = normalizeLump(lump);
    var baseSkills = normalizeSkills(skills, L);
    var baseRun = simulateRun(baseSkills, runOpts(lump, stageCap));
    var baseKey = objectiveKey(baseRun, objective);
    var rows = [];

    SKILLS.forEach(function (from) {
      if (baseSkills[from.id] <= 0) return;
      SKILLS.forEach(function (to) {
        if (to.id === from.id || baseSkills[to.id] >= capFor(to, L)) return;
        var next = cloneSkills(baseSkills, L);
        next[from.id] -= 1;
        next[to.id] += 1;
        var run = simulateRun(next, runOpts(lump, stageCap));
        var key = objectiveKey(run, objective);
        rows.push({
          from: from.id, fromName: from.name, to: to.id, toName: to.name,
          skills: next, run: run, key: key,
          delta: primaryValue(run, objective) - primaryValue(baseRun, objective),
          better: compareKeys(key, baseKey) > 0
        });
      });
    });

    rows.sort(function (a, b) {
      var c = compareKeys(b.key, a.key);
      if (c !== 0) return c;
      return a.from < b.from ? -1 : a.to < b.to ? -1 : 1;
    });
    if (isNum(limit) && limit > 0) rows = rows.slice(0, Math.floor(limit));
    return { baseRun: baseRun, rows: rows, objective: objective };
  }

  /*
   * Best allocation of exactly `totalPoints` (capped at the sum of the
   * skill caps). The objective is not concave in the skills (armour and
   * overkill thresholds), so a one-point greedy build stalls in local
   * optima. Search instead:
   *   1. starts: the greedy +1 build (from `startSkills`, default zero)
   *      and the best few points of a coarse grid over every skill;
   *   2. from each start, steepest-ascent hill climbing over swaps of
   *      5, 2 and 1 points between any two skills.
   * Every candidate is scored by simulating the full run. Still a
   * heuristic, but it matches an exhaustive search on tested builds.
   */
  function optimizeAllocation(totalPoints, opts) {
    opts = opts || {};
    var objective = normalizeObjective(opts.objective);
    var lump = opts.lump, stageCap = opts.stageCap;
    var L = normalizeLump(lump);
    var total = isNum(totalPoints) ? Math.max(0, Math.floor(totalPoints)) : 0;
    var caps = SKILLS.map(function (s) { return capFor(s, L); });
    var maxSpendable = caps.reduce(function (a, c) { return a + c; }, 0);
    total = Math.min(total, maxSpendable);

    var memo = {};
    function score(sk) {
      var id = SKILLS.map(function (s) { return sk[s.id]; }).join(",");
      if (!memo[id]) {
        var run = simulateRun(sk, runOpts(lump, stageCap));
        memo[id] = { skills: sk, run: run, key: objectiveKey(run, objective) };
      }
      return memo[id];
    }
    function better(a, b) { return !b || compareKeys(a.key, b.key) > 0; }

    // 1a. Greedy +1 build.
    var skills = normalizeSkills(opts.startSkills, L);
    if (pointsSpent(skills, L) > total) skills = normalizeSkills(null, L);
    var guard = 0;
    while (pointsSpent(skills, L) < total && guard < 1000) {
      guard++;
      var best = null;
      SKILLS.forEach(function (s) {
        if (skills[s.id] >= capFor(s, L)) return;
        var cand = cloneSkills(skills, L);
        cand[s.id] += 1;
        var c = score(cand);
        if (better(c, best)) best = { id: s.id, key: c.key };
      });
      if (!best) break;
      skills[best.id] += 1;
    }
    var starts = [score(skills)];

    // 1b. Coarse grid: skills 1..4 on a step grid (cap included), the
    // first skill takes the remainder; keep the best few as starts.
    var GRID_KEEP = 3;
    var grid = [];
    var step = 5;
    function levels(cap) {
      var out = [];
      for (var v = 0; v < cap; v += step) out.push(v);
      out.push(cap);
      return out;
    }
    var lv = caps.map(levels);
    var cur = new Array(SKILLS.length);
    (function walk(i, used) {
      if (used > total) return;
      if (i === SKILLS.length) {
        var rest = total - used;
        if (rest < 0 || rest > caps[0]) return;
        var sk = {};
        sk[SKILLS[0].id] = rest;
        for (var j = 1; j < SKILLS.length; j++) sk[SKILLS[j].id] = cur[j];
        var c = score(sk);
        grid.push(c);
        grid.sort(function (a, b) { return compareKeys(b.key, a.key); });
        if (grid.length > GRID_KEEP) grid.length = GRID_KEEP;
        return;
      }
      for (var k = 0; k < lv[i].length; k++) {
        cur[i] = lv[i][k];
        walk(i + 1, used + lv[i][k]);
      }
    })(1, 0);
    starts = starts.concat(grid);

    // 2. Steepest-ascent hill climbing over multi-point swaps.
    function climb(start) {
      var at = start;
      for (var iter = 0; iter < 500; iter++) {
        var bestN = null;
        var sizes = [5, 2, 1];
        for (var z = 0; z < sizes.length && !bestN; z++) {
          var d = sizes[z];
          for (var f = 0; f < SKILLS.length; f++) {
            for (var t = 0; t < SKILLS.length; t++) {
              if (f === t) continue;
              var from = SKILLS[f].id, to = SKILLS[t].id;
              if (at.skills[from] < d || at.skills[to] + d > caps[t]) continue;
              var cand = cloneSkills(at.skills, L);
              cand[from] -= d;
              cand[to] += d;
              var c = score(cand);
              if (compareKeys(c.key, at.key) > 0 && better(c, bestN)) bestN = c;
            }
          }
        }
        if (!bestN) break;
        at = bestN;
      }
      return at;
    }
    var winner = null;
    starts.forEach(function (st) {
      var r = climb(st);
      if (better(r, winner)) winner = r;
    });
    skills = cloneSkills(winner.skills, L);

    var finalRun = simulateRun(skills, runOpts(lump, stageCap));
    return {
      skills: skills, run: finalRun, objective: objective,
      pointsSpent: pointsSpent(skills, L), pointsLeft: total - pointsSpent(skills, L)
    };
  }

  /* ---------------------------------------------------------------- */
  /* screenshot import (stats popup totals -> lump bonuses)           */
  /*
   * The popup shows final totals (skills + upgrades). Conversion
   * subtracts the contribution of the player's current skill points:
   *   lump = popup total - skill contribution
   * For pairs the popup only shows combined (Damage = flat x (1+dmg%),
   * Max Stamina flat vs %, Exp/Fragment % vs multiplier x), the whole
   * total is absorbed into one field and the partner field is set to
   * neutral; derived totals replay identically at the current skills.
   * Armor penetration % is not shown in the popup and is never touched.
   * Mod chances keep the current all-mod lump and absorb the rest into
   * each mod's own lump field.
   */
  var POPUP_STATS = [
    { label: "Archaeology Level", kind: "level" },
    { label: "Damage", kind: "damage" },
    { label: "Max Stamina", kind: "stamina" },
    { label: "Armor Penetration", kind: "armorPen" },
    { label: "Crit Chance", kind: "critChance" },
    { label: "Crit Damage", kind: "critDamage" },
    { label: "Super Crit Chance", kind: "superChance" },
    { label: "Super Crit Damage", kind: "superDamage" },
    { label: "Ultra Crit Chance", kind: "ultraChance" },
    { label: "Ultra Crit Damage", kind: "ultraDamage" },
    { label: "Exp Gain", kind: "expGain" },
    { label: "Fragment Gain", kind: "fragmentGain" },
    { label: "Exp Mod Chance", kind: "expModChance" },
    { label: "Exp Mod Gain", kind: "expModGain" },
    { label: "Loot Mod Chance", kind: "lootModChance" },
    { label: "Loot Mod Gain", kind: "lootModGain" },
    { label: "Speed Mod Chance", kind: "speedModChance" },
    { label: "Speed Mod Gain", kind: "speedModGain" },
    { label: "Stamina Mod Chance", kind: "staminaModChance" },
    { label: "Stamina Mod Gain", kind: "staminaModGain" }
  ];
  var POPUP_IGNORED = [
    "Highest Stage", "Current Stamina", "Atk Speed", "Speed Mod Atk Rate",
    "Ability Instacharge", "Gold Crosshair Chance", "Gold Crosshair Multi"
  ];

  var MAGNITUDE = {
    k: 1e3, m: 1e6, b: 1e9, t: 1e12, q: 1e15, qi: 1e18,
    sx: 1e21, sp: 1e24, oc: 1e27, no: 1e30, dc: 1e33
  };

  function normLabel(text) {
    return String(text || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function editDistance(a, b) {
    var i, j;
    if (a === b) return 0;
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var prev = [], cur = [];
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      for (j = 1; j <= b.length; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      }
      prev = cur.slice();
    }
    return prev[b.length];
  }

  // Best fuzzy label match over a raw OCR label fragment; tries word
  // suffixes so leading icon garbage does not break the match. Stripped
  // words are penalised so a short exact suffix ("Damage") cannot beat
  // the intended longer label at small distance ("Super Crit Damage").
  function matchPopupLabel(raw, table) {
    var words = String(raw || "").trim().split(/\s+/).filter(Boolean);
    var best = null;
    for (var w = 0; w < words.length; w++) {
      var cand = normLabel(words.slice(w).join(" "));
      if (!cand) continue;
      for (var i = 0; i < table.length; i++) {
        var canon = typeof table[i] === "string" ? table[i] : table[i].label;
        var target = normLabel(canon);
        var d = editDistance(cand, target);
        var limit = Math.max(2, Math.floor(target.length * 0.25));
        var score = d + 2 * w;
        if (d <= limit && (!best || score < best.score ||
            (score === best.score && target.length > best.targetLength))) {
          best = { entry: table[i], distance: d, score: score, targetLength: target.length };
        }
      }
    }
    return best;
  }

  // First number in a value fragment, with game magnitude suffixes.
  // Unambiguous OCR confusions are normalised (O->0, l/I/|->1). The
  // pixel-font "4" is reliably read as "&" by Tesseract (e.g. Crit
  // Damage "4.00x" -> "&.00x"), so "&" maps back to 4 when the rest of
  // the token is numeric; the caller range-checks the recovered value
  // and flags it for review. A token containing another ambiguous
  // character (S, B, Z, G, q) returns null instead of a guessed
  // number, so the caller can flag it unreliable rather than convert
  // a wrong value.
  function parsePopupNumber(text) {
    var tokens = String(text || "").trim().split(/\s+/).filter(Boolean);
    for (var t = 0; t < tokens.length; t++) {
      var tok = tokens[t];
      if (!/[0-9&]/.test(tok) && !/^[&SBZqG]/.test(tok)) continue;
      var sign = 1;
      if (tok.charAt(0) === "+") tok = tok.slice(1);
      else if (tok.charAt(0) === "-") { sign = -1; tok = tok.slice(1); }
      tok = tok.replace(/[%xX]+$/, "");
      var mult = 1;
      var suf = /([a-z]+)$/i.exec(tok);
      if (suf) {
        var key = suf[1].toLowerCase();
        if (MAGNITUDE[key]) { mult = MAGNITUDE[key]; tok = tok.slice(0, tok.length - suf[1].length); }
        else if (!/[0-9]/.test(tok.replace(/[a-z]+$/i, ""))) continue;
        else tok = tok.replace(/[a-z]+$/i, "");
      }
      if (/[SBZqG]/.test(tok)) return null;
      if (tok.indexOf("&") >= 0) {
        if (!/[0-9]/.test(tok)) continue;
        tok = tok.replace(/&/g, "4");
      }
      var numText = tok.replace(/,/g, "").replace(/[Oo]/g, "0").replace(/[lI|]/g, "1");
      var value = parseFloat(numText);
      if (!isFinite(value)) continue;
      return sign * value * mult;
    }
    return null;
  }

  function parseArchScreenshotText(text, skills, currentLump) {
    var lump = normalizeLump(currentLump);
    var s = normalizeSkills(skills, lump);
    var C = skillCoeffs(lump);
    var allModCurrent = 0.2 * s.luck + lump.allModChancePct;
    var recognized = [];
    var unreliable = [];
    var ignored = [];
    var unrecognized = [];
    var parsedFields = {};
    var totalPoints = null;
    var seen = {};

    function setField(row, field, value, note) {
      lump[field] = value;
      parsedFields[field] = true;
      if (!row.lumpFields) row.lumpFields = [];
      row.lumpFields.push({ field: field, value: value, note: note || "" });
      if (value < 0) row.negative = true;
    }

    // Popup totals cannot go below their no-bonus bases; a read outside
    // the range is an OCR misread and is skipped, never converted.
    var RANGES = {
      level: [1, 1000], damage: [0.01, 1e30], stamina: [1, 1e30],
      armorPen: [0, 1e30], critChance: [0, 100], critDamage: [1.5, 100],
      superChance: [0, 100], superDamage: [2, 100],
      ultraChance: [0, 100], ultraDamage: [3, 100],
      expGain: [1, 1e6], fragmentGain: [1, 1e6],
      expModChance: [0, 100], lootModChance: [0, 100],
      speedModChance: [0, 100], staminaModChance: [0, 100],
      expModGain: [3, 100], lootModGain: [2, 100],
      speedModGain: [10, 10000], staminaModGain: [3, 10000]
    };

    function convert(entry, value, rawLine) {
      var row = {
        label: entry.label, kind: entry.kind, total: value, raw: rawLine,
        lumpFields: [], note: ""
      };
      var range = RANGES[entry.kind];
      if (range && (value < range[0] || value > range[1])) {
        row.unreliable = true;
        row.note = "read as " + value + ", outside the plausible range";
        return row;
      }
      switch (entry.kind) {
        case "level":
          totalPoints = Math.max(0, Math.floor(value));
          row.note = "Suggests " + totalPoints + " skill points";
          break;
        case "damage":
          setField(row, "flatDamage",
            value / (1 + s.strength * C.dmgPctPerStr / 100) - BASE_DAMAGE - s.strength * C.flatPerStr,
            "Damage absorbs damage % (set to neutral)");
          setField(row, "damagePct", 0, "absorbed into flat damage");
          break;
        case "stamina":
          setField(row, "staminaFlat", value - BASE_STAMINA - s.agility * C.staminaPerAgi,
            "Max stamina absorbs stamina % (set to neutral)");
          setField(row, "staminaPct", 0, "absorbed into flat stamina");
          break;
        case "armorPen":
          setField(row, "armorPenFlat", value - s.perception * C.armorPenFlatPerPer);
          row.note = "Armor pen % is not shown in the popup and is kept as-is";
          break;
        case "critChance":
          setField(row, "critChancePct", value - s.agility - 2 * s.luck);
          break;
        case "critDamage":
          setField(row, "critDamagePct", (value / 1.5 - 1) * 100 - 3 * s.strength);
          break;
        case "superChance":
          setField(row, "superCritChancePct", value);
          break;
        case "superDamage":
          setField(row, "superCritDamagePct", (value / 2 - 1) * 100);
          break;
        case "ultraChance":
          setField(row, "ultraCritChancePct", value);
          break;
        case "ultraDamage":
          setField(row, "ultraCritDamagePct", (value / 3 - 1) * 100);
          break;
        case "expGain":
          setField(row, "expGainPct", (value - 1) * 100 - s.intellect * C.expPerInt,
            "Exp x absorbs the multiplier (set to x1)");
          setField(row, "expGainMult", 1, "absorbed into exp %");
          break;
        case "fragmentGain":
          setField(row, "fragmentGainPct", (value - 1) * 100 - s.perception * C.fragPerPer,
            "Fragment x absorbs the multiplier (set to x1)");
          setField(row, "fragmentGainMult", 1, "absorbed into fragment %");
          break;
        case "expModChance":
          setField(row, "expModChancePct", value - s.intellect * C.expModPerInt - allModCurrent);
          break;
        case "lootModChance":
          setField(row, "lootModChancePct", value - s.perception * C.lootModPerPer - allModCurrent);
          break;
        case "speedModChance":
          setField(row, "speedModChancePct", value - s.agility * C.speedModPerAgi - allModCurrent);
          break;
        case "staminaModChance":
          setField(row, "staminaModChancePct", value - allModCurrent);
          break;
        case "expModGain":
          setField(row, "expModGainBonus", value - 3);
          break;
        case "lootModGain":
          setField(row, "lootModGainBonus", value - 2);
          break;
        case "speedModGain":
          setField(row, "speedModGainBonus", value - BASE_SPEED_MOD_GAIN);
          break;
        case "staminaModGain":
          setField(row, "staminaModGainBonus", value - BASE_STAMINA_MOD_GAIN);
          break;
      }
      return row;
    }

    var lines = String(text || "").replace(/[×✕]/g, "x").split(/\r?\n/);
    lines.forEach(function (line) {
      var trimmed = line.trim();
      if (!trimmed || trimmed.indexOf(":") < 0) return;
      // Segments of "Label: value" (also handles merged two-column lines).
      // Label charset tolerates OCR insertions like "(" in "Super (rit".
      var segments = [];
      var re = /([A-Za-z][A-Za-z0-9 ()\[\].·]{1,40}?):\s*/g;
      var matches = [];
      var m;
      while ((m = re.exec(line)) !== null) matches.push(m);
      matches.forEach(function (mm, idx) {
        var end = idx + 1 < matches.length ? matches[idx + 1].index : line.length;
        segments.push({ label: mm[1], valueText: line.slice(mm.index + mm[0].length, end) });
      });
      if (!segments.length) segments.push({ label: trimmed.split(":")[0], valueText: trimmed });

      segments.forEach(function (seg) {
        var hit = matchPopupLabel(seg.label, POPUP_STATS);
        var value = parsePopupNumber(seg.valueText);
        if (hit && value !== null) {
          if (seen[hit.entry.kind]) return;
          seen[hit.entry.kind] = true;
          var row = convert(hit.entry, value, trimmed);
          if (!row.unreliable && /&(?=[0-9.]*[0-9])/.test(seg.valueText)) {
            row.note = (row.note ? row.note + " " : "") +
              "A digit was read as \"&\" (pixel-font 4) - verify this total.";
          }
          if (row.unreliable) unreliable.push(row);
          else recognized.push(row);
          return;
        }
        if (hit && value === null && /[0-9&]/.test(seg.valueText)) {
          // Label recognised but the number was ambiguous/unreadable.
          if (!seen[hit.entry.kind]) {
            seen[hit.entry.kind] = true;
            unreliable.push({
              label: hit.entry.label, kind: hit.entry.kind, total: null, raw: trimmed,
              lumpFields: [], note: "number could not be read reliably", unreliable: true
            });
          }
          return;
        }
        var ign = matchPopupLabel(seg.label, POPUP_IGNORED);
        if (ign) {
          ignored.push({ label: ign.entry, total: value, raw: trimmed });
          return;
        }
        if (value !== null) unrecognized.push(trimmed);
      });
    });

    var warnings = [];
    function rounded(v) { return String(Math.round(v * 100) / 100); }
    recognized.forEach(function (row) {
      (row.lumpFields || []).forEach(function (f) {
        if (f.value < 0) {
          warnings.push(row.label + ": lump " + f.field + " would be " + rounded(f.value) +
            " (popup total read as " + rounded(row.total) + " with section 1 skills " +
            "Strength " + s.strength + " / Agility " + s.agility + " / Perception " + s.perception +
            " / Intellect " + s.intellect + " / Luck " + s.luck + "). A negative bonus usually " +
            "means OCR misread the number, or those skills do not match the screenshot - " +
            "check the screenshot-total column and the raw OCR text below.");
        }
      });
    });
    unreliable.forEach(function (row) {
      warnings.push(row.label + " was not imported: " + row.note +
        " (read as " + (row.total === null ? "unreadable" : rounded(row.total)) +
        "). Enter that lump bonus by hand or retry with a tighter crop.");
    });
    if (recognized.length < 8) {
      warnings.push("Only " + recognized.length + " stats recognised. Use a full-resolution " +
        "crop of the stats popup for a better read.");
    }
    if (unrecognized.length) {
      warnings.push(unrecognized.length + " line(s) could not be matched (listed below).");
    }

    return {
      lump: normalizeLump(lump),
      parsedFields: parsedFields,
      totalPoints: totalPoints,
      recognized: recognized,
      unreliable: unreliable,
      ignored: ignored,
      unrecognized: unrecognized,
      warnings: warnings,
      skills: s
    };
  }

  global.ArchData = {
    BASE_DAMAGE: BASE_DAMAGE, BASE_STAMINA: BASE_STAMINA,
    BLOCKS_PER_STAGE: BLOCKS_PER_STAGE,
    BLOCK_MIN_ASCENSION: BLOCK_MIN_ASCENSION,
    SKILLS: SKILLS, SKILL_BY_ID: SKILL_BY_ID,
    RARITIES: RARITIES, FRAGMENT_RARITIES: FRAGMENT_RARITIES,
    LUMP_FIELDS: LUMP_FIELDS, BLOCK_TIERS: BLOCK_TIERS,
    SPAWN_TABLE: SPAWN_TABLE, BOSS_FLOORS: BOSS_FLOORS,
    STAGE_MULTIPLIERS: STAGE_MULTIPLIERS,
    CARD_TYPES: CARD_TYPES, CARD_FIELD: CARD_FIELD,
    normalizeSkills: normalizeSkills, cloneSkills: cloneSkills,
    pointsSpent: pointsSpent, capFor: capFor, skillCoeffs: skillCoeffs,
    defaultLump: defaultLump, normalizeLump: normalizeLump,
    deriveStats: deriveStats,
    effectiveArmor: effectiveArmor,
    expectedDamagePerHit: expectedDamagePerHit,
    hitOutcomes: hitOutcomes,
    expectedHitsToKill: expectedHitsToKill,
    blockForStage: blockForStage, scaledBlock: scaledBlock,
    stageLayout: stageLayout,
    simulateRun: simulateRun,
    normalizeObjective: normalizeObjective,
    objectiveKey: objectiveKey, primaryValue: primaryValue,
    compareKeys: compareKeys,
    rankNextPoint: rankNextPoint,
    bestSwaps: bestSwaps,
    optimizeAllocation: optimizeAllocation,
    POPUP_STATS: POPUP_STATS, POPUP_IGNORED: POPUP_IGNORED,
    parsePopupNumber: parsePopupNumber,
    parseArchScreenshotText: parseArchScreenshotText
  };
})(typeof window !== "undefined" ? window : globalThis);
