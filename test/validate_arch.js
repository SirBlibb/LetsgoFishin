// Validates Arch Simulator derived stats, the expected-value run model,
// the skill-point optimizer (deepest + fragment objectives), and page wiring.
require("../archdata.js");

var fs = require("fs");
var path = require("path");

var AD = globalThis.ArchData;

var fails = 0;
function check(name, cond) {
  if (!cond) { fails++; console.log("FAIL " + name); }
}
function close(a, b) {
  var m = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) / m < 1e-9;
}

/* ---- derived stats --------------------------------------------------- */

check("five base skills with Asc0 caps",
  AD.SKILLS.map(function (s) { return s.id + ":" + s.cap; }).join(",") ===
  "strength:50,agility:50,perception:25,intellect:25,luck:25");

var zeroStats = AD.deriveStats({}, null);
check("zero build: flat damage 10", zeroStats.flatDamage === 10);
check("zero build: base hit 10", zeroStats.baseHit === 10);
check("zero build: stamina 100", zeroStats.maxStamina === 100);
check("zero build: multipliers x1", zeroStats.expMult === 1 && zeroStats.fragmentMult === 1);
check("zero build: attack rate 1/s", zeroStats.attackRate === 1);
check("zero build: no crits", zeroStats.pCrit === 0 && zeroStats.expectedCritMult === 1);

var maxedStats = AD.deriveStats({ strength: 50, agility: 50, perception: 25, intellect: 25, luck: 25 }, null);
check("maxed skills: flat 60", maxedStats.flatDamage === 60);
check("maxed skills: damage +50%", maxedStats.damagePct === 50);
check("maxed skills: crit chance 100%", maxedStats.critChancePct === 100);
check("maxed skills: crit damage +150%", maxedStats.critDamagePct === 150);
check("maxed skills: stamina 350", maxedStats.maxStamina === 350);
check("maxed skills: fragment x2", maxedStats.fragmentMult === 2);
check("maxed skills: exp x2.25", maxedStats.expMult === 2.25);
check("maxed skills: armor pen 50 flat / 75%", maxedStats.armorPenFlat === 50 && maxedStats.armorPenPct === 75);

var clamped = AD.normalizeSkills({ strength: 999, agility: -3, luck: 25.9 });
check("skills clamp to caps and floors", clamped.strength === 50 && clamped.agility === 0 && clamped.luck === 25);
check("points spent sums skills", AD.pointsSpent({ strength: 50, agility: 50, perception: 25, intellect: 25, luck: 25 }) === 175);

var lumpStats = AD.deriveStats({ strength: 10 }, { flatDamage: 80 });
check("lump flat damage adds: base hit 110", close(lumpStats.baseHit, 110));
check("damage vs 0 armor is the base hit", close(AD.expectedDamagePerHit(lumpStats, 0), 110));
check("damage vs 5 armor loses 5", close(AD.expectedDamagePerHit(lumpStats, 5), 105));
check("armor pen pct applies before flat",
  close(AD.effectiveArmor(AD.deriveStats({ intellect: 25, perception: 25 }, null), 100), 0));
check("guide threshold: 100 base hit vs dirt armor 0", close(AD.expectedDamagePerHit(lumpStats, 0), 110));

// Guide: 90 damage 1-hits T1 dirt when the card lowers hp to 90; 100 without it.
var oneHit = AD.deriveStats({}, { flatDamage: 90 });
check("flat 100 one-shots base T1 dirt (100 hp)", close(AD.expectedDamagePerHit(oneHit, 0), 100));

/* ---- blocks, spawn, scaling ------------------------------------------ */

check("stage 11 is a dirt boss floor", AD.stageLayout(11).length === 1 && AD.stageLayout(11)[0].count === 24);
check("stage 49 boss floor sums to 24 blocks",
  AD.stageLayout(49).reduce(function (a, e) { return a + e.count; }, 0) === 24);
check("normal stages sum to 24 blocks",
  close(AD.stageLayout(30).reduce(function (a, e) { return a + e.count; }, 0), 24));
check("no divine blocks in Ascension 0",
  [1, 30, 60, 100, 160].every(function (st) {
    return AD.stageLayout(st).every(function (e) { return e.rarity !== "divine"; });
  }));
check("dirt tier unlocks at stage 24 (tier 3)", AD.blockForStage("dirt", 24).tier === 3 && AD.blockForStage("dirt", 23).tier === 2);
check("mythic tier 1 unlocks at stage 20", AD.blockForStage("mythic", 20).tier === 1);
check("stage 100 doubles dirt hp", AD.scaledBlock(AD.blockForStage("dirt", 100), 100).hp === 5400);
check("stage 150 quadruples dirt hp", AD.scaledBlock(AD.blockForStage("dirt", 150), 150).hp === 10800);

/* ---- run model -------------------------------------------------------- */

var zeroRun = AD.simulateRun({}, {});
check("zero build: deepest stage 1, none cleared", zeroRun.deepestStage === 1 && zeroRun.stagesCleared === 0);
check("zero build: 17.85% into stage 1", close(zeroRun.partialFraction, 0.17854762380857161));
check("zero build: spends all 100 stamina in 100 attacks", zeroRun.totalAttacks === 100 && zeroRun.runTimeSeconds === 100);
check("zero build: xp/run is fractional stage-1 xp", close(zeroRun.xpPerRun, 0.357128574285143));
check("zero build: only common fragments", zeroRun.fragmentsPerRun.common > 0 &&
  zeroRun.fragmentsPerRun.mythic === 0 && zeroRun.fragmentsPerRun.epic === 0);

var flatRun = AD.simulateRun({}, { lump: { flatDamage: 90 } });
check("flat 100 build clears stage 1 and 2", flatRun.stagesCleared === 2 && flatRun.deepestStage === 3);
check("flat 100 build: xp/run", close(flatRun.xpPerRun, 5));
check("depth = stages cleared + partial", close(flatRun.depth, flatRun.stagesCleared + flatRun.partialFraction));

/* ---- hits to kill (overkill is wasted) -------------------------------- */

check("one-shot block still costs one attack",
  AD.expectedHitsToKill(100, [{ p: 1, d: 300 }]) === 1);
check("deterministic hits round up", AD.expectedHitsToKill(250, [{ p: 1, d: 100 }]) === 3);
// 50/50 between 60 and 120 damage on 100 hp: 1 hit half the time, else 2.
check("crit overkill is not banked", close(AD.expectedHitsToKill(100, [{ p: 0.5, d: 60 }, { p: 0.5, d: 120 }]), 1.5));
check("never below hp / expected damage",
  AD.expectedHitsToKill(1000, [{ p: 0.7, d: 40 }, { p: 0.3, d: 150 }]) >= 1000 / (0.7 * 40 + 0.3 * 150));
(function () {
  // Long fights use the renewal approximation; it must agree with the
  // exact sum near the switch-over.
  var outs = [{ p: 0.6, d: 10 }, { p: 0.4, d: 25 }];
  var mu = 0.6 * 10 + 0.4 * 25, m2 = 0.6 * 100 + 0.4 * 625;
  var exact = AD.expectedHitsToKill(11.5 * mu, outs);
  var approx = 11.5 + m2 / (2 * mu * mu);
  check("renewal approximation matches exact near the limit", Math.abs(exact - approx) < 0.1);
})();

var cappedRun = AD.simulateRun(
  { strength: 50, agility: 50, perception: 25, intellect: 25, luck: 25 },
  { lump: { flatDamage: 100000, staminaFlat: 100000 }, stageCap: 5 });
check("huge build ends at the stage cap", cappedRun.endedAtCap === true && cappedRun.deepestStage === 5 && cappedRun.stagesCleared === 5);

/* ---- optimizer -------------------------------------------------------- */

var optNone = AD.optimizeAllocation(0, { objective: { type: "deepest" } });
check("zero points buys nothing", AD.pointsSpent(optNone.skills) === 0 && optNone.pointsLeft === 0);

var lump = { flatDamage: 80 };
var optDeep = AD.optimizeAllocation(50, { lump: lump, objective: { type: "deepest" } });
check("deepest optimizer spends all 50 points", optDeep.pointsSpent === 50);
check("deepest optimizer reaches stage 6 (about 6.0 stages)", optDeep.run.deepestStage === 6 ||
  (optDeep.run.deepestStage === 7 && optDeep.run.partialFraction < 0.05));
var pureStrength = AD.simulateRun({ strength: 50 }, { lump: lump });
check("deepest optimizer beats all-in-strength", optDeep.run.depth > pureStrength.depth);
(function () {
  // Small exhaustive check: the optimizer must find the true best split.
  var L2 = { flatDamage: 40, critDamagePct: 50, staminaFlat: 40 };
  var best = null;
  for (var a = 0; a <= 30; a++) for (var p = 0; p <= Math.min(25, 30 - a); p++)
    for (var l = 0; l <= Math.min(25, 30 - a - p); l++) {
      var sk = { strength: 30 - a - p - l, agility: a, perception: p, intellect: 0, luck: l };
      var d = AD.simulateRun(sk, { lump: L2 }).depth;
      if (!best || d > best) best = d;
    }
  var o = AD.optimizeAllocation(30, { lump: L2, objective: { type: "deepest" } });
  check("deepest optimizer matches exhaustive search (30 pts, no intellect)", o.run.depth >= best - 1e-9);
})();
(function () {
  // A full clear of the stage cap must outrank dying inside the last stage.
  var full = { depth: 5, totalFragmentsPerSecond: 0, xpPerSecond: 0 };
  var almost = { depth: 4.9, totalFragmentsPerSecond: 9, xpPerSecond: 9 };
  check("full clear beats 90% of the final stage",
    AD.compareKeys(AD.objectiveKey(full, { type: "deepest" }), AD.objectiveKey(almost, { type: "deepest" })) > 0);
})();

var optCommon = AD.optimizeAllocation(50, { lump: lump, objective: { type: "fragments", rarity: "common" } });
check("common optimizer spends all 50 points", optCommon.pointsSpent === 50);
check("common optimizer maxes perception for fragment gain", optCommon.skills.perception === 25);
check("common optimizer beats deepest build on common/sec",
  optCommon.run.fragmentsPerSecond.common > optDeep.run.fragmentsPerSecond.common);
check("common build goes less deep than the deepest build",
  optCommon.run.deepestStage < optDeep.run.deepestStage);

var optMythic = AD.optimizeAllocation(50, { lump: lump, objective: { type: "fragments", rarity: "mythic" } });
check("unreachable mythic tier stays at 0/sec (deepest tie-break)",
  optMythic.run.fragmentsPerSecond.mythic === 0);

var ranked = AD.rankNextPoint({ strength: 49, agility: 50, perception: 25, intellect: 25, luck: 25 },
  { totalPoints: 175, lump: lump, objective: { type: "deepest" } });
check("next-point ranking has five rows", ranked.rows.length === 5);
var cappedRow = ranked.rows.filter(function (r) { return r.id === "agility"; })[0];
check("capped skill is marked maxed", cappedRow.capped === true && cappedRow.rank === null);

var swaps = AD.bestSwaps({ strength: 50, agility: 50 }, { lump: lump, objective: { type: "deepest" } }, 5);
check("swap analysis returns rows", swaps.rows.length > 0 && swaps.rows.length <= 5);
check("swap rows name both skills", swaps.rows[0].fromName && swaps.rows[0].toName);

/* ---- screenshot import ---------------------------------------------- */

check("super crit base is 2x (2.80x at +40%)",
  close(AD.deriveStats({}, { superCritDamagePct: 40 }).superMult, 2.8));
check("ultra crit base is 3x", AD.deriveStats({}, null).ultraMult === 3);
check("speed mod chance lump adds on top of skills",
  close(AD.deriveStats({ agility: 30, luck: 5 }, { speedModChancePct: 10.1 }).speedModChancePct, 17.1));
check("number suffixes parse", AD.parsePopupNumber("1.5k") === 1500 &&
  close(AD.parsePopupNumber("8.20x"), 8.2) && AD.parsePopupNumber("+25") === 25 &&
  AD.parsePopupNumber("737") === 737);

// Transcribed from a real stats-popup screenshot (arch level 96).
var shotText = [
  "Archaeology Level: 96", "Highest Stage: 143", "Max Stamina: 1518",
  "Current Stamina: 1368", "Damage: 737", "Armor Penetration: 102",
  "Atk Speed: 2/sec", "Crit Chance: 98.25%", "Crit Damage: 4.00x",
  "Super Crit Chance: 15.75%", "Super Crit Damage: 2.80x",
  "Ultra Crit Chance: 20%", "Ultra Crit Damage: 3x",
  "Ability Instacharge: 9%", "Gold Crosshair Chance: 15%",
  "Gold Crosshair Multi: 3x", "Exp Gain: 8.20x", "Fragment Gain: 3.32x",
  "Exp Mod Chance: 10.75%", "Exp Mod Gain: 5x", "Loot Mod Chance: 8.75%",
  "Loot Mod Gain: 5x", "Speed Mod Chance: 17.10%", "Speed Mod Gain: +25",
  "Speed Mod Atk Rate: 2x", "Stamina Mod Chance: 11%", "Stamina Mod Gain: +10"
].join("\n");
var shotSkills = { strength: 30, agility: 30, perception: 15, intellect: 15, luck: 5 };
var shot = AD.parseArchScreenshotText(shotText, shotSkills, null);
check("screenshot: level 96 suggests 96 points", shot.totalPoints === 96);
check("screenshot: all 20 popup stats recognised", shot.recognized.length === 20);
check("screenshot: non-lump lines are ignored, not converted",
  shot.ignored.length === 7 && shot.ignored.some(function (r) { return r.label === "Highest Stage"; }) &&
  shot.ignored.some(function (r) { return r.label === "Gold Crosshair Multi"; }));
check("screenshot: damage absorbs into flat damage",
  close(shot.lump.flatDamage, 526.9230769230769) && shot.lump.damagePct === 0);
check("screenshot: stamina absorbs into flat stamina",
  shot.lump.staminaFlat === 1268 && shot.lump.staminaPct === 0);
check("screenshot: armor pen flat", shot.lump.armorPenFlat === 72);
check("screenshot: crit chance/damage lumps",
  close(shot.lump.critChancePct, 58.25) && close(shot.lump.critDamagePct, 76.66666666666666));
check("screenshot: super/ultra conversions",
  shot.lump.superCritChancePct === 15.75 && close(shot.lump.superCritDamagePct, 40) &&
  shot.lump.ultraCritChancePct === 20 && shot.lump.ultraCritDamagePct === 0);
check("screenshot: exp/fragment x absorbed into %",
  close(shot.lump.expGainPct, 645) && shot.lump.expGainMult === 1 &&
  close(shot.lump.fragmentGainPct, 172) && shot.lump.fragmentGainMult === 1);
check("screenshot: mod chance lumps",
  close(shot.lump.speedModChancePct, 10.1) && close(shot.lump.lootModChancePct, 3.25) &&
  close(shot.lump.expModChancePct, 5.25) && shot.lump.staminaModChancePct === 10);
check("screenshot: mod gain bonuses",
  shot.lump.speedModGainBonus === 15 && shot.lump.staminaModGainBonus === 7 &&
  shot.lump.lootModGainBonus === 3 && shot.lump.expModGainBonus === 2);

// Replaying the converted lump at the screenshot skills must reproduce
// every popup total exactly.
var replay = AD.deriveStats(shotSkills, shot.lump);
check("replay: damage and stamina", close(replay.baseHit, 737) && replay.maxStamina === 1518);
check("replay: armor pen and crits", replay.armorPenFlat === 102 &&
  close(replay.critChancePct, 98.25) && close(replay.critMult, 4) &&
  close(replay.superMult, 2.8) && replay.ultraMult === 3);
check("replay: exp/fragment multipliers", close(replay.expMult, 8.2) && close(replay.fragmentMult, 3.32));
check("replay: mod chances and gains", close(replay.expModChancePct, 10.75) &&
  close(replay.lootModChancePct, 8.75) && close(replay.speedModChancePct, 17.1) &&
  replay.staminaModChancePct === 11 && replay.expModAvg === 5 && replay.lootModAvg === 5 &&
  replay.speedModGain === 25 && replay.staminaModGain === 10);

var fuzzy = AD.parseArchScreenshotText(
  "Max Stamima: 1518\nCrit Chanc: 98.25%\nSuper Crit Damag: 2.80x\nDamage: 737 Exp Gain: 8.20x",
  shotSkills, null);
var fuzzyKinds = fuzzy.recognized.map(function (r) { return r.kind; }).sort().join(",");
check("OCR typos and merged two-column lines still parse",
  fuzzyKinds === "critChance,stamina,superDamage,damage,expGain".split(",").sort().join(","));

/* ---- stat caps + skill buffs (from a real skills screenshot) -------- */

check("luck cap is 30 with the +5 stat-cap upgrade",
  AD.capFor("luck", { statCapBonus: 5 }) === 30 &&
  AD.normalizeSkills({ luck: 30 }, { statCapBonus: 5 }).luck === 30 &&
  AD.capFor("strength", { statCapBonus: 5 }) === 55);

var buffCoeffs = AD.skillCoeffs({
  strengthSkillBuffLvl: 5, agilitySkillBuffLvl: 5,
  perceptionSkillBuffLvl: 5, intellectSkillBuffLvl: 5
});
check("buff 5 coefficients match the in-game tooltips",
  buffCoeffs.flatPerStr === 2 && buffCoeffs.dmgPctPerStr === 1.5 &&
  buffCoeffs.staminaPerAgi === 10 && close(buffCoeffs.speedModPerAgi, 0.3) &&
  buffCoeffs.armorPenFlatPerPer === 7 && buffCoeffs.expPerInt === 10 &&
  close(buffCoeffs.lootModPerPer, 0.35) && close(buffCoeffs.expModPerInt, 0.35));

var buffStats = AD.deriveStats(
  { strength: 34, agility: 32, perception: 10, intellect: 10, luck: 30 },
  { statCapBonus: 5, strengthSkillBuffLvl: 5, agilitySkillBuffLvl: 5,
    perceptionSkillBuffLvl: 5, intellectSkillBuffLvl: 5 });
check("buffed skills: flat 78", buffStats.flatDamage === 78);
check("buffed skills: damage +51%", buffStats.damagePct === 51);
check("buffed skills: stamina 420 before lumps", buffStats.maxStamina === 420);
check("buffed skills: armor pen 70 flat", buffStats.armorPenFlat === 70);
check("buffed skills: exp +100%", buffStats.expGainPct === 100);

// Real allocation from the skills screenshot: Str 34 / Agi 32 / Per 0 /
// Int 0 / Luck 30, all buffs 5, caps +5, all-mod upgrade 1.5. Converting
// the popup totals must replay them exactly, with clean lump values.
var realSkills = { strength: 34, agility: 32, perception: 0, intellect: 0, luck: 30 };
var realLump = AD.normalizeLump({
  statCapBonus: 5, strengthSkillBuffLvl: 5, agilitySkillBuffLvl: 5,
  perceptionSkillBuffLvl: 5, intellectSkillBuffLvl: 5, allModChancePct: 1.5
});
var realShot = AD.parseArchScreenshotText(shotText, realSkills, realLump);
check("real build: 96 points at level 96", realShot.totalPoints === 96 &&
  AD.pointsSpent(realSkills, realLump) === 96);
var realReplay = AD.deriveStats(realSkills, realShot.lump);
check("real build replay: damage/stamina/crit",
  close(realReplay.baseHit, 737) && realReplay.maxStamina === 1518 &&
  close(realReplay.critChancePct, 98.25) && close(realReplay.critMult, 4) &&
  close(realReplay.superMult, 2.8) && realReplay.ultraMult === 3);
check("real build replay: gains and mods",
  close(realReplay.expMult, 8.2) && close(realReplay.fragmentMult, 3.32) &&
  close(realReplay.speedModChancePct, 17.1) && close(realReplay.expModChancePct, 10.75) &&
  close(realReplay.lootModChancePct, 8.75) && realReplay.staminaModChancePct === 11);
check("real build: clean lump values from maxed upgrades",
  close(realShot.lump.critChancePct, 6.25) && close(realShot.lump.lootModChancePct, 1.25) &&
  close(realShot.lump.expModChancePct, 3.25) && realShot.lump.speedModChancePct === 0);

var misread = AD.parseArchScreenshotText("Crit Damage: 1.00x", realSkills, realLump);
check("misread crit damage is unreliable, never converted",
  misread.lump.critDamagePct === 0 &&
  misread.unreliable.some(function (r) { return r.kind === "critDamage"; }) &&
  misread.warnings.some(function (w) {
    return w.indexOf("Crit Damage was not imported") >= 0 && w.indexOf("read as 1") >= 0;
  }));

// Real OCR output from a phone screenshot (pixel font, icon garbage,
// merged columns, "4" read as "&", "(" inserted into labels).
var userOcrText = [
  "Archaeology Level: 96 <. Exp Gain: 8.20x",
  "{® Highest Stage: 143 «7% Fragment Gain: 3.32x",
  "4 Max Stamina: 1518 XP Exp Mod Chance: 10.75%",
  "4 (Current Stamina: 1372 XP Exp Mod Gain: 5x",
  "~ Damage: 737 «5 Loot Mod Chance: 8.75%",
  ", Armor Penetration: 102 <% Loot Mod Gain: 5x",
  "iv Atk Speed: 2/sec i + Speed Mod Chance: 17.10%",
  "~, [rit Chance: 98.25% i * Speed Mod Gain: +25",
  "“y Crit Damage: &.00x i. + Speed Mod Atk Rate: 2x",
  "Super Crit Chance: 15.75% 4. Stamina Mod Chance: 11%",
  "*y Super (rit Damage: 2.80x 4 Stamina Mod Gain: +10",
  "“5 Ultra Crit Chance: 20%",
  "“3 Ultra (rit Damage: 3x",
  "(=) Ability Instacharge: 9%",
  "#% bold Crosshair Chance: 15%",
  "#% Gold Crosshair Multi: 3x"
].join("\n");
var userOcr = AD.parseArchScreenshotText(userOcrText, realSkills, realLump);
var userKinds = userOcr.recognized.map(function (r) { return r.kind; });
check("phone OCR: & value recovers as pixel-font 4 and converts",
  close(userOcr.lump.critDamagePct, 64.66666666666666) &&
  !userOcr.unreliable.some(function (r) { return r.kind === "critDamage"; }) &&
  userOcr.recognized.some(function (r) {
    return r.kind === "critDamage" && close(r.total, 4) &&
      r.note.indexOf("read as \"&\"") >= 0;
  }));
check("phone OCR: (rit labels still match",
  userKinds.indexOf("superDamage") >= 0 && userKinds.indexOf("superChance") >= 0 &&
  userKinds.indexOf("ultraDamage") >= 0 && userKinds.indexOf("ultraChance") >= 0 &&
  userKinds.indexOf("critChance") >= 0);
check("phone OCR: merged columns parse",
  userKinds.indexOf("damage") >= 0 && userKinds.indexOf("expGain") >= 0 &&
  userKinds.indexOf("fragmentGain") >= 0 && userKinds.indexOf("stamina") >= 0 &&
  userKinds.indexOf("speedModGain") >= 0);
check("phone OCR: values convert cleanly",
  close(userOcr.lump.superCritDamagePct, 40) && close(userOcr.lump.critChancePct, 6.25) &&
  close(userOcr.lump.speedModChancePct, 0));
check("implausible totals are unreliable (crit damage below base 1.5x)",
  AD.parseArchScreenshotText("Crit Damage: 1.00x", realSkills, realLump)
    .unreliable.some(function (r) { return r.kind === "critDamage"; }));
check("pixel-font & tokens parse as 4, other ambiguous digits do not",
  close(AD.parsePopupNumber("&.00x"), 4) && AD.parsePopupNumber("1&3") === 143 &&
  AD.parsePopupNumber("& 737") === 737 &&
  AD.parsePopupNumber("S.00x") === null && AD.parsePopupNumber("B.00x") === null &&
  AD.parsePopupNumber("Z.00x") === null && AD.parsePopupNumber("G.00x") === null &&
  AD.parsePopupNumber("q.00x") === null && close(AD.parsePopupNumber("1O.75%"), 10.75));

var cappedOpt = AD.optimizeAllocation(200, { lump: { statCapBonus: 5 }, objective: { type: "deepest" } });
check("optimizer respects raised caps (200 points)", cappedOpt.pointsSpent === 200 && cappedOpt.skills.luck === 30);

var fewStats = AD.parseArchScreenshotText("Damage: 737", shotSkills, null);
check("sparse screenshot warns", fewStats.warnings.some(function (w) {
  return w.indexOf("Only 1 stats recognised") >= 0;
}));

/* ---- page wiring ------------------------------------------------------ */

var html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf-8");
var app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf-8");
[
  "view-arch",
  "arch-total-points", "arch-stage-cap", "arch-points-note", "arch-reset-build",
  "arch-skills", "arch-lump", "arch-summary", "arch-fragments",
  "arch-obj-deepest", "arch-obj-fragments", "arch-obj-rarity",
  "arch-optimize", "arch-apply-plan", "arch-undo", "arch-last-change", "arch-plan",
  "arch-next", "arch-swaps",
  "arch-import-drop", "arch-import-file", "arch-import-paste",
  "arch-import-status", "arch-import-review",
  "arch-badge", "arch-account-note", "arch-account-status"
].forEach(function (id) {
  check("index.html has #" + id, html.indexOf('id="' + id + '"') >= 0);
});
check("archdata.js is loaded", html.indexOf('src="archdata.js"') >= 0);
check("arch.js is loaded", html.indexOf('src="arch.js"') >= 0);
check("nav links to the arch tool", html.indexOf('href="#/arch" data-nav="arch"') >= 0);
check("home card links to the arch tool", html.indexOf('href="#/arch">Open tool</a>') >= 0);
check("app routes the arch view", app.indexOf('arch: "view-arch"') >= 0);
check("app initialises the arch tool", app.indexOf("ArchTool.init") >= 0);
check("app resets the arch tool", app.indexOf("ArchTool.resetAll") >= 0);
check("app titles the arch view", app.indexOf("Arch Simulator - Best Skill Points") >= 0);

/* ---- speed mods: banked attacks keep the run going -------------------- */

(function () {
  var base = { flatDamage: 40, staminaFlat: 100 };
  var noSpeed = AD.simulateRun({ agility: 20 }, { lump: base });
  var withSpeed = AD.simulateRun({ agility: 20 }, { lump: Object.assign({ speedModChancePct: 20, speedModGainBonus: 40 }, base) });
  check("speed-mod attacks extend the run past stamina", withSpeed.depth > noSpeed.depth + 0.5);
  check("speed-mod attacks are counted and run at x2", withSpeed.speedAttacks > 0 &&
    close(withSpeed.runTimeSeconds, withSpeed.totalAttacks - withSpeed.speedAttacks / 2));
})();

(function () {
  // Real player check (97 points, 35 Str / 32 Agi / 30 Luck, +5 caps):
  // in-game this build reached stage 144 and 43 Str / 54 Agi about 110.
  var popup = ["Archaeology Level: 97", "Max Stamina: 1518", "Damage: 751", "Armor Penetration: 102",
    "Crit Chance: 98.25%", "Crit Damage: 4.05x", "Super Crit Chance: 15.75%", "Super Crit Damage: 2.80x",
    "Ultra Crit Chance: 20%", "Ultra Crit Damage: 3x", "Exp Gain: 8.20x", "Fragment Gain: 3.32x",
    "Exp Mod Chance: 10.75%", "Exp Mod Gain: 5x", "Loot Mod Chance: 8.75%", "Loot Mod Gain: 5x",
    "Speed Mod Chance: 17.10%", "Speed Mod Gain: +25", "Stamina Mod Chance: 11%", "Stamina Mod Gain: +10"].join("\n");
  var build = { strength: 35, agility: 32, perception: 0, intellect: 0, luck: 30 };
  var imp = AD.parseArchScreenshotText(popup, build, { statCapBonus: 5 });
  var real = AD.simulateRun(build, { lump: imp.lump });
  var alt = AD.simulateRun({ strength: 43, agility: 54 }, { lump: imp.lump });
  check("real build: model reaches the 130s-150 (in-game 144)", real.depth > 130);
  check("real build beats 43/54 by a wide margin (in-game 144 vs ~110)", real.depth > alt.depth + 15);
  var best = AD.optimizeAllocation(97, { lump: imp.lump, objective: { type: "deepest" } });
  check("optimizer keeps Luck maxed and Str/Agi near the real build",
    best.skills.luck === 30 && Math.abs(best.skills.strength - 35) <= 5 && best.run.depth >= real.depth);
})();

console.log("Zero build deepest " + zeroRun.deepestStage + " | 50pts deepest build " +
  AD.SKILLS.map(function (s) { return s.name + " " + optDeep.skills[s.id]; }).join(", ") +
  " -> stage " + optDeep.run.deepestStage + " | common farm " +
  AD.SKILLS.map(function (s) { return s.name + " " + optCommon.skills[s.id]; }).join(", ") +
  " -> " + optCommon.run.fragmentsPerSecond.common.toFixed(5) + " common/s");
console.log(fails === 0 ? "ARCH VALIDATION OK" : fails + " FAILED");
process.exitCode = fails === 0 ? 0 : 1;
