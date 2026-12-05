// Validates Snowflake Optimizer costs, generation/EV maths, ranking, plans,
// corruption caps, and page wiring.
require("../snowflakedata.js");

var fs = require("fs");
var path = require("path");

var SD = globalThis.SnowflakeData;

var fails = 0;
function check(name, cond) {
  if (!cond) { fails++; console.log("FAIL " + name); }
}
function close(a, b) {
  var m = Math.max(1, Math.abs(a), Math.abs(b));
  return Math.abs(a - b) / m < 1e-9;
}

/* ---- cost tables ---------------------------------------------------- */

check("auto catch level 1 costs 10", SD.nextCost("autoCatch", 0, false) === 10);
check("auto catch level 2 costs 14", SD.nextCost("autoCatch", 1, false) === 14);
check("auto catch level 25 costs 32,142", SD.nextCost("autoCatch", 24, false) === 32142);
check("auto catch is capped at 25", SD.nextCost("autoCatch", 25, false) === null);
check("auto catch total is 112,473", SD.costToCap("autoCatch", 0, false) === 112473);

check("snowfall level 20 costs 694", SD.nextCost("snowfall", 19, false) === 694);
check("snowfall total is 3,431", SD.costToCap("snowfall", 0, false) === 3431);
check("snowfall is capped at 20", SD.nextCost("snowfall", 20, false) === null);

check("golden chance level 15 costs 11,112", SD.nextCost("goldenChance", 14, false) === 11112);
check("golden chance total is 38,642 at the base cap",
  SD.costToCap("goldenChance", 0, false) === 38642);
check("golden chance corrupted total is 1,124,721",
  SD.costToCap("goldenChance", 0, true) === 1124721);
check("golden chance cap grows to 25 in Corruption",
  SD.capFor("goldenChance", false) === 15 && SD.capFor("goldenChance", true) === 25);

check("golden multi base total is 17,452", SD.costToCap("goldenMulti", 0, false) === 17452);
check("golden multi corrupted total is 522,300",
  SD.costToCap("goldenMulti", 0, true) === 522300);
check("rainbow chance base total is 34,908", SD.costToCap("rainbowChance", 0, false) === 34908);
check("rainbow chance corrupted total is 1,044,605",
  SD.costToCap("rainbowChance", 0, true) === 1044605);
check("rainbow multi base total is 386,420", SD.costToCap("rainbowMulti", 0, false) === 386420);
check("rainbow multi corrupted total is 2,089,205",
  SD.costToCap("rainbowMulti", 0, true) === 2089205);

var baseTotals = SD.totalToCap(SD.defaultLevels(), false).totals;
check("base total levels are 95", baseTotals.cap === 95 && baseTotals.level === 0);
check("base full cap is 593,326", baseTotals.full === 593326);
check("base to-max starts at the full cap", baseTotals.toMax === 593326);
var corruptedTotals = SD.totalToCap(SD.defaultLevels(), true).totals;
check("corrupted total levels are 130", corruptedTotals.cap === 130);
check("corrupted full cap is 4,896,735", corruptedTotals.full === 4896735);

/* ---- normalization and caps ---------------------------------------- */

var clampedBase = SD.normalizeLevels(
  { autoCatch: 99, snowfall: -2, goldenChance: 20, goldenMulti: 11, rainbowChance: 11, rainbowMulti: 16 }, false);
check("base levels clamp to their caps",
  clampedBase.autoCatch === 25 && clampedBase.snowfall === 0 &&
  clampedBase.goldenChance === 15 && clampedBase.goldenMulti === 10 &&
  clampedBase.rainbowChance === 10 && clampedBase.rainbowMulti === 15);
var clampedCorrupted = SD.normalizeLevels({ goldenChance: 20, goldenMulti: 11, rainbowChance: 11, rainbowMulti: 16 }, true);
check("corrupted caps allow the extra levels",
  clampedCorrupted.goldenChance === 20 && clampedCorrupted.goldenMulti === 11 &&
  clampedCorrupted.rainbowChance === 11 && clampedCorrupted.rainbowMulti === 16);

/* ---- generation / expected value ----------------------------------- */

var zero = SD.stats(SD.defaultLevels(), {});
check("default snowfall is 12-20s", zero.intervalLow === 12 && zero.intervalHigh === 20);
check("default spawn rate is 225/hour", zero.spawnPerHour === 225 && zero.generationPerHour === 225);
check("default catch is 0%", zero.catchChance === 0);
check("default value per flake is 1x", zero.expectedValue === 1);
check("default flakes/hour is 0", zero.flakesPerHour === 0);

var midLevels = { autoCatch: 8, snowfall: 9, goldenChance: 1 };
var mid = SD.stats(midLevels, {});
check("32% catch at Auto Catch 8", close(mid.catchChance, 0.32));
check("10 snowfall upgrades give a 1.45x rate", close(mid.snowfallRate, 1.45));
check("mid snowfall interval", close(mid.intervalLow, 12 / 1.45) && close(mid.intervalHigh, 20 / 1.45));
check("first golden level is 2%", close(mid.goldenChance, 0.02));
check("golden multiplier starts at 5x", mid.goldenMulti === 5);
check("2% golden is 2% effective when rainbow is 0", close(mid.goldenShare, 0.02));
check("mid value per flake is 1.08x", close(mid.expectedValue, 1.08));
check("mid flakes/hour is 112.752", close(mid.flakesPerHour, 112.752));
check("Blizzard adds 4.5%", close(SD.stats(midLevels, { blizzard: true }).flakesPerHour, 112.752 * 1.045));

var rainbowLevels = { autoCatch: 25, goldenChance: 1, goldenMulti: 1, rainbowChance: 1, rainbowMulti: 1 };
var rainbow = SD.stats(rainbowLevels, {});
check("rainbow is taken from the golden pool",
  close(rainbow.goldenShare, 0.02 * 0.99) && close(rainbow.rainbowShare, 0.02 * 0.01));
check("golden and rainbow multipliers are 6x each", rainbow.goldenMulti === 6 && rainbow.rainbowMulti === 6);
check("rainbow effective value is 1.106x", close(rainbow.expectedValue, 1.106));
check("rainbow flakes/hour", close(rainbow.flakesPerHour, 225 * 1.106));

// The in-game stats panel: Auto Catch 72%, Snowfall 7.5-12.5s, Golden 2% at 5x,
// Rainbow 0% at an effective 25x. This is Auto Catch 18, Snowfall 12, Golden 1.
var shot = SD.stats({ autoCatch: 18, snowfall: 12, goldenChance: 1 }, {});
check("screenshot falls every 7.5-12.5s", close(shot.intervalLow, 7.5) && close(shot.intervalHigh, 12.5));
check("screenshot catch chance is 72%", close(shot.catchChance, 0.72));
check("screenshot golden is 2% at 5x", close(shot.goldenShare, 0.02) && shot.goldenMulti === 5);
check("screenshot rainbow multiplier is effectively 25x",
  shot.rainbowShare === 0 && shot.goldenMulti * shot.rainbowMulti === 25);

var maxBase = { autoCatch: 25, snowfall: 20, goldenChance: 15, goldenMulti: 10, rainbowChance: 10, rainbowMulti: 15 };
var maxed = SD.stats(maxBase, {});
check("max base catch is 100%", maxed.catchChance === 1);
check("max base snowfall is 2x", maxed.snowfallRate === 2);
check("max base interval is 6-10s", maxed.intervalLow === 6 && maxed.intervalHigh === 10);
check("max base shares", close(maxed.commonShare, 0.70) && close(maxed.goldenShare, 0.27) &&
  close(maxed.rainbowShare, 0.03));
check("max base value per flake is 13.75x", close(maxed.expectedValue, 13.75));
check("max base flakes/hour is 6,187.5", close(maxed.flakesPerHour, 6187.5));

/* ---- ranking -------------------------------------------------------- */

var zeroRank = SD.rankNext(SD.defaultLevels(), {});
check("auto catch is the first purchase", zeroRank.rows[0].id === "autoCatch" && zeroRank.rows[0].rank === 1);
check("auto catch's first level gains 9 flakes/hour", close(zeroRank.rows[0].gain, 9));
check("auto catch's first level costs 10", zeroRank.rows[0].cost === 10);
check("auto catch's first payback is 1.11 hours", close(zeroRank.rows[0].payback, 10 / 9));
check("other upgrades do nothing at 0% catch", zeroRank.rows.slice(1).every(function (row) {
  return row.rank === null && row.gain === 0 && row.state === "Needs Auto Catch";
}));

var midRank = SD.rankNext(midLevels, {});
check("mid rank order", midRank.rows.map(function (r) { return r.id; }).join(",") ===
  "autoCatch,goldenChance,snowfall,goldenMulti,rainbowChance,rainbowMulti");
check("mid auto catch cost is 148", midRank.rows[0].cost === 148);
check("mid auto catch gain is 14.094", close(midRank.rows[0].gain, 14.094));
check("mid rainbow multi needs a rainbow chance",
  midRank.rows[5].id === "rainbowMulti" && midRank.rows[5].rank === null &&
  midRank.rows[5].state === "Needs Rainbow chance");

var cappedRank = SD.rankNext({ autoCatch: 25 }, {});
var cappedAuto = null;
cappedRank.rows.forEach(function (row) { if (row.id === "autoCatch") cappedAuto = row; });
check("capped auto catch is marked maxed",
  cappedAuto && cappedAuto.capped === true &&
  cappedAuto.cost === null && cappedAuto.state === "Maxed");

var blizzard = SD.blizzardOffer(midLevels, {});
check("Blizzard costs 2,500", blizzard.cost === 2500);
check("Blizzard gain and payback", close(blizzard.gain, 112.752 * 0.045) &&
  close(blizzard.payback, 2500 / (112.752 * 0.045)));
check("owned Blizzard is not offered", SD.blizzardOffer(midLevels, { blizzard: true }) === null);
check("Blizzard is worthless at 0% catch", SD.blizzardOffer(SD.defaultLevels(), {}).gain === 0);

/* ---- budget plan ---------------------------------------------------- */

var plan24 = SD.planSpend(SD.defaultLevels(), 24, {});
check("24 snowflakes buy two auto catch levels",
  plan24.buys.length === 2 && plan24.buys[0].id === "autoCatch" &&
  plan24.buys[1].id === "autoCatch" && plan24.levels.autoCatch === 2);
check("24 snowflakes are fully spent", plan24.spent === 24 && plan24.remaining === 0);

var plan100 = SD.planSpend(SD.defaultLevels(), 100, {});
check("100-snowflake plan buys auto catch to 4 and snowfall to 2",
  plan100.levels.autoCatch === 4 && plan100.levels.snowfall === 2 &&
  plan100.levels.goldenChance === 0);
check("100-snowflake plan spends 94", plan100.spent === 94 && plan100.remaining === 6);
check("plan's final rate is 39.6/hour", close(plan100.stats.flakesPerHour, 39.6));
check("plan's next best is auto catch", plan100.nextBest && plan100.nextBest.id === "autoCatch");

var emptyPlan = SD.planSpend(SD.defaultLevels(), 0, {});
check("empty budget buys nothing", emptyPlan.buys.length === 0 && emptyPlan.spent === 0);
check("empty budget still names the next best", emptyPlan.nextBest && emptyPlan.nextBest.id === "autoCatch");

var richPlan = SD.planSpend(SD.defaultLevels(), 10000000, {});
check("base plan maxes all 95 levels", richPlan.buys.length === 95 &&
  richPlan.levels.autoCatch === 25 && richPlan.levels.snowfall === 20 &&
  richPlan.levels.goldenChance === 15 && richPlan.levels.goldenMulti === 10 &&
  richPlan.levels.rainbowChance === 10 && richPlan.levels.rainbowMulti === 15);
check("base max plan spends the full cap cost", richPlan.spent === 593326);
check("base max plan leaves the rest", richPlan.remaining === 10000000 - 593326);

var corruptedPlan = SD.planSpend(SD.defaultLevels(), 10000000, { corrupted: true });
check("corrupted plan maxes all 130 levels", corruptedPlan.buys.length === 130 &&
  corruptedPlan.levels.goldenChance === 25 && corruptedPlan.levels.goldenMulti === 20 &&
  corruptedPlan.levels.rainbowChance === 20 && corruptedPlan.levels.rainbowMulti === 20);
check("corrupted plan spends the full cap cost", corruptedPlan.spent === 4896735);

/* ---- corruption reset ---------------------------------------------- */

var reset = SD.resetForCorruption({
  autoCatch: 12, snowfall: 5, goldenChance: 3, goldenMulti: 2, rainbowChance: 1, rainbowMulti: 4
});
check("corruption keeps auto catch", reset.autoCatch === 12);
check("corruption clears the other five",
  reset.snowfall === 0 && reset.goldenChance === 0 && reset.goldenMulti === 0 &&
  reset.rainbowChance === 0 && reset.rainbowMulti === 0);

/* ---- page wiring ---------------------------------------------------- */

var html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf-8");
var app = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf-8");
[
  "view-snowflakes",
  "snowflakes-levels", "snowflakes-mode-base", "snowflakes-mode-corrupted", "snowflakes-mode-note",
  "snowflakes-blizzard", "snowflakes-reset", "snowflakes-corruption-reset",
  "snowflakes-summary", "snowflakes-ranking", "snowflakes-undo", "snowflakes-last-change",
  "snowflakes-budget", "snowflakes-plan", "snowflakes-plan-apply", "snowflakes-max",
  "snowflakes-badge", "snowflakes-account-note", "snowflakes-account-status"
].forEach(function (id) {
  check("index.html has #" + id, html.indexOf('id="' + id + '"') >= 0);
});
check("snowflakedata.js is loaded", html.indexOf('src="snowflakedata.js"') >= 0);
check("snowflakes.js is loaded", html.indexOf('src="snowflakes.js"') >= 0);
check("nav links to the snowflake tool", html.indexOf('href="#/snowflakes" data-nav="snowflakes"') >= 0);
check("home card links to the snowflake tool", html.indexOf('href="#/snowflakes">Open tool</a>') >= 0);
check("app routes the snowflake view", app.indexOf('snowflakes: "view-snowflakes"') >= 0);
check("app initialises the snowflake tool", app.indexOf("SnowflakeTool.init") >= 0);
check("app resets the snowflake tool", app.indexOf("SnowflakeTool.resetAll") >= 0);
check("app titles the snowflake view", app.indexOf("Snowflake Optimizer - Event Upgrade Planner") >= 0);

console.log("Base cap " + baseTotals.full + " | Corrupted cap " + corruptedTotals.full +
  " | first buy " + zeroRank.rows[0].name + " (" + zeroRank.rows[0].gain.toFixed(1) + "/h for " +
  zeroRank.rows[0].cost + ")");
console.log(fails === 0 ? "SNOWFLAKE VALIDATION OK" : fails + " FAILED");
process.exitCode = fails === 0 ? 0 : 1;
