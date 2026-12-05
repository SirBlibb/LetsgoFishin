/*
 * Snowflake event maths: the six passive Snowflakes upgrades.
 *
 * Sources:
 *   https://shminer.miraheze.org/wiki/Events (Snowflakes -> Passive Upgrades)
 *   https://shminer.miraheze.org/wiki/Guides/Events_Guide (Expected Value,
 *   generation rate, corruption caps)
 *
 * Cost tables are the wiki's Module:Costs exponential tables:
 *   cost(owned level) = round(base * ratio ^ owned level)
 * so costs[0] is the price of level 1 and costs[cap - 1] is the last level.
 *
 * Generation model:
 *   - Snow falls every 12-20 s at level 0 (mean 16 s).
 *   - Snowfall level N divides both bounds by (1 + 0.05 N).
 *   - Auto Catch level N catches N * 4% of all flakes.
 *   - Golden chance G is taken from the general pool; Rainbow chance R is
 *     taken from the Golden pool. A Golden flake pays the Golden multiplier,
 *     a Rainbow flake pays Golden multiplier * Rainbow multiplier.
 *   - Both multipliers start at x5.
 *
 * Exposed as window.SnowflakeData.
 */
(function (global) {
  "use strict";

  var BASE_INTERVAL_LOW = 12;
  var BASE_INTERVAL_HIGH = 20;
  var BASE_INTERVAL_MEAN = 16;
  var BASE_RATE = 3600 / BASE_INTERVAL_MEAN; // 225 flakes/hour before upgrades

  var CATCH_PER_LEVEL = 0.04;
  var SNOWFALL_PER_LEVEL = 0.05;
  var GOLDEN_CHANCE_PER_LEVEL = 0.02;
  var RAINBOW_CHANCE_PER_LEVEL = 0.01;
  var GOLDEN_MULTI_BASE = 5;
  var RAINBOW_MULTI_BASE = 5;

  var BLIZZARD_COST = 2500;
  var BLIZZARD_BONUS = 0.045; // 0.5% per catch, 10 flakes, capped: ~4.5% more flakes

  var UPGRADES = [
    {
      id: "autoCatch",
      name: "Snowflake Auto Catch",
      short: "Auto Catch",
      effect: "+4% Snowflake Auto Catch",
      costBase: 10,
      costRatio: 1.4,
      baseCap: 25,
      corruptedCap: 25,
      persists: true
    },
    {
      id: "snowfall",
      name: "Snowfall Rate",
      short: "Snowfall",
      effect: "+5% Snowfall Rate",
      costBase: 10,
      costRatio: 1.25,
      baseCap: 20,
      corruptedCap: 20,
      persists: false
    },
    {
      id: "goldenChance",
      name: "Golden Snowflake Chance",
      short: "Golden chance",
      effect: "+2% Golden Snowflake Chance",
      costBase: 100,
      costRatio: 1.4,
      baseCap: 15,
      corruptedCap: 25,
      persists: false
    },
    {
      id: "goldenMulti",
      name: "Golden Snowflake Multiplier",
      short: "Golden multi",
      effect: "+1x Golden Snowflake Multiplier",
      costBase: 250,
      costRatio: 1.4,
      baseCap: 10,
      corruptedCap: 20,
      persists: false
    },
    {
      id: "rainbowChance",
      name: "Rainbow Snowflake Chance",
      short: "Rainbow chance",
      effect: "+1% Rainbow Snowflake Chance",
      costBase: 500,
      costRatio: 1.4,
      baseCap: 10,
      corruptedCap: 20,
      persists: false
    },
    {
      id: "rainbowMulti",
      name: "Rainbow Snowflake Multiplier",
      short: "Rainbow multi",
      effect: "+1x Rainbow Snowflake Multiplier",
      costBase: 1000,
      costRatio: 1.4,
      baseCap: 15,
      corruptedCap: 20,
      persists: false
    }
  ];

  var BY_ID = {};
  UPGRADES.forEach(function (u, index) {
    u.index = index;
    BY_ID[u.id] = u;
  });

  function isNum(v) {
    return typeof v === "number" && isFinite(v);
  }

  function cloneLevels(levels) {
    var out = {};
    UPGRADES.forEach(function (u) {
      out[u.id] = levels && isNum(levels[u.id]) ? levels[u.id] : 0;
    });
    return out;
  }

  function defaultLevels() {
    return cloneLevels(null);
  }

  function capFor(id, corrupted) {
    var u = BY_ID[id];
    if (!u) return 0;
    return corrupted ? u.corruptedCap : u.baseCap;
  }

  function capsFor(corrupted) {
    var caps = {};
    UPGRADES.forEach(function (u) { caps[u.id] = capFor(u.id, corrupted); });
    return caps;
  }

  function normalizeLevels(levels, corrupted) {
    var out = {};
    UPGRADES.forEach(function (u) {
      var raw = levels && levels[u.id];
      var v = isNum(raw) ? Math.floor(raw) : 0;
      if (v < 0) v = 0;
      var cap = capFor(u.id, corrupted);
      if (v > cap) v = cap;
      out[u.id] = v;
    });
    return out;
  }

  // Price of the NEXT level when `level` levels are already owned.
  function levelCost(u, level) {
    return Math.round(u.costBase * Math.pow(u.costRatio, level));
  }

  function nextCost(id, level, corrupted) {
    var u = BY_ID[id];
    if (!u) return null;
    var lv = isNum(level) ? Math.floor(level) : 0;
    if (lv < 0) lv = 0;
    if (lv >= capFor(id, corrupted)) return null;
    return levelCost(u, lv);
  }

  function costFrom(u, level, corrupted) {
    var total = 0;
    var cap = corrupted ? u.corruptedCap : u.baseCap;
    var from = isNum(level) ? Math.floor(level) : 0;
    if (from < 0) from = 0;
    for (var lv = from; lv < cap; lv++) total += levelCost(u, lv);
    return total;
  }

  function costToCap(id, level, corrupted) {
    var u = BY_ID[id];
    if (!u) return 0;
    return costFrom(u, level, corrupted);
  }

  /*
   * Current generation stats. `opts` is { corrupted, blizzard }.
   * flake shares are the effective shares shown by the game:
   *   golden = G * (1 - R), rainbow = G * R, common = 1 - G.
   */
  function stats(levels, opts) {
    opts = opts || {};
    var corrupted = !!opts.corrupted;
    var blizzard = !!opts.blizzard;
    var L = normalizeLevels(levels, corrupted);

    var catchChance = Math.min(1, CATCH_PER_LEVEL * L.autoCatch);
    var snowfallRate = 1 + SNOWFALL_PER_LEVEL * L.snowfall;

    var goldenChance = GOLDEN_CHANCE_PER_LEVEL * L.goldenChance;
    var goldenMulti = GOLDEN_MULTI_BASE + L.goldenMulti;
    var rainbowChance = RAINBOW_CHANCE_PER_LEVEL * L.rainbowChance;
    var rainbowMulti = RAINBOW_MULTI_BASE + L.rainbowMulti;

    var commonShare = 1 - goldenChance;
    var goldenShare = goldenChance * (1 - rainbowChance);
    var rainbowShare = goldenChance * rainbowChance;

    var expectedValue = commonShare + goldenShare * goldenMulti +
      rainbowShare * goldenMulti * rainbowMulti;

    var spawnPerHour = BASE_RATE * snowfallRate;
    var generationPerHour = spawnPerHour * (blizzard ? 1 + BLIZZARD_BONUS : 1);
    var flakesPerHour = generationPerHour * catchChance * expectedValue;

    return {
      levels: L,
      caps: capsFor(corrupted),
      corrupted: corrupted,
      blizzard: blizzard,
      catchChance: catchChance,
      snowfallRate: snowfallRate,
      intervalLow: BASE_INTERVAL_LOW / snowfallRate,
      intervalHigh: BASE_INTERVAL_HIGH / snowfallRate,
      goldenChance: goldenChance,
      goldenMulti: goldenMulti,
      rainbowChance: rainbowChance,
      rainbowMulti: rainbowMulti,
      commonShare: commonShare,
      goldenShare: goldenShare,
      rainbowShare: rainbowShare,
      expectedValue: expectedValue,
      spawnPerHour: spawnPerHour,
      generationPerHour: generationPerHour,
      flakesPerHour: flakesPerHour
    };
  }

  function fmt1(n) {
    return (Math.round(n * 10) / 10).toFixed(1);
  }

  function intervalText(st) {
    return fmt1(st.intervalLow) + "\u2013" + fmt1(st.intervalHigh) + "s";
  }

  function pct(n, digits) {
    return (n * 100).toFixed(digits) + "%";
  }

  function multiplierText(n) {
    var rounded = Math.round(n * 100) / 100;
    return "x" + String(rounded);
  }

  function effectText(u, st, next) {
    if (!next) return "Maxed";
    switch (u.id) {
      case "autoCatch":
        return pct(st.catchChance, 0) + " \u2192 " + pct(next.catchChance, 0) + " catch";
      case "snowfall":
        return intervalText(st) + " \u2192 " + intervalText(next);
      case "goldenChance":
        return pct(st.goldenChance, 1) + " \u2192 " + pct(next.goldenChance, 1) + " golden chance";
      case "goldenMulti":
        return multiplierText(st.goldenMulti) + " \u2192 " + multiplierText(next.goldenMulti) + " golden";
      case "rainbowChance":
        return pct(st.rainbowShare, 3) + " \u2192 " + pct(next.rainbowShare, 3) + " rainbow";
      case "rainbowMulti":
        return multiplierText(st.goldenMulti * st.rainbowMulti) + " \u2192 " +
          multiplierText(next.goldenMulti * next.rainbowMulti) + " rainbow";
      default:
        return u.effect;
    }
  }

  // Why a row cannot be bought / has no effect right now.
  function noGainReason(u, st) {
    if (u.id === "autoCatch") return "";
    if (st.catchChance <= 0) return "Needs Auto Catch";
    if ((u.id === "goldenMulti" || u.id === "rainbowChance" || u.id === "rainbowMulti") &&
        st.goldenChance <= 0) {
      return "Needs Golden chance";
    }
    if (u.id === "rainbowMulti" && st.rainbowChance <= 0) {
      return "Needs Rainbow chance";
    }
    return "";
  }

  /*
   * One row per upgrade. Rows with a positive gain are ranked by extra
   * flakes/hour per snowflake spent; capped and no-effect rows are kept but
   * sorted after them.
   */
  function rankNext(levels, opts) {
    opts = opts || {};
    var st = stats(levels, opts);
    var rows = UPGRADES.map(function (u) {
      var level = st.levels[u.id];
      var cap = st.caps[u.id];
      var capped = level >= cap;
      var cost = capped ? null : nextCost(u.id, level, st.corrupted);
      var nextStats = null;
      var gain = 0;
      var per = null;
      var payback = null;

      if (!capped) {
        var nextLevels = cloneLevels(st.levels);
        nextLevels[u.id] = level + 1;
        nextStats = stats(nextLevels, opts);
        gain = nextStats.flakesPerHour - st.flakesPerHour;
        if (cost > 0 && gain > 0) {
          per = gain / cost;
          payback = cost / gain;
        }
      }

      var stateText = capped ? "Maxed" : noGainReason(u, st);
      if (!capped && gain <= 0 && !stateText) stateText = "No income gain";

      return {
        id: u.id,
        name: u.name,
        short: u.short,
        index: u.index,
        persists: u.persists,
        level: level,
        cap: cap,
        capped: capped,
        cost: cost,
        gain: gain,
        per: per,
        payback: payback,
        state: stateText,
        effectText: effectText(u, st, nextStats),
        newFlakesPerHour: nextStats ? nextStats.flakesPerHour : st.flakesPerHour
      };
    });

    rows.sort(function (a, b) {
      var aRank = a.per !== null;
      var bRank = b.per !== null;
      if (aRank && bRank) {
        if (Math.abs(b.per - a.per) > 1e-15) return b.per - a.per;
        if (a.cost !== b.cost) return a.cost - b.cost;
        return a.index - b.index;
      }
      if (aRank) return -1;
      if (bRank) return 1;
      if (a.capped !== b.capped) return a.capped ? 1 : -1;
      return a.index - b.index;
    });

    var rank = 0;
    rows.forEach(function (row) {
      if (row.per !== null) {
        rank += 1;
        row.rank = rank;
      } else {
        row.rank = null;
      }
    });

    return { stats: st, rows: rows };
  }

  // Blizzard is a one-off purchase, not a level, so it is offered separately.
  function blizzardOffer(levels, opts) {
    opts = opts || {};
    if (opts.blizzard) return null;
    var st = stats(levels, opts);
    var gain = st.flakesPerHour * BLIZZARD_BONUS;
    return {
      cost: BLIZZARD_COST,
      gain: gain,
      per: gain > 0 ? gain / BLIZZARD_COST : null,
      payback: gain > 0 ? BLIZZARD_COST / gain : null,
      state: st.catchChance > 0 ? "" : "Needs Auto Catch"
    };
  }

  /*
   * Greedy budget plan: repeatedly buy the affordable upgrade with the best
   * extra flakes/hour per snowflake. This is a "spend it now" heuristic, not
   * a proof of the globally optimal order.
   */
  function planSpend(levels, budget, opts) {
    opts = opts || {};
    var sim = normalizeLevels(levels, opts.corrupted);
    var money = isNum(budget) && budget > 0 ? budget : 0;
    var spent = 0;
    var buys = [];
    var guard = 0;

    while (spent < money && guard < 1000) {
      guard += 1;
      var ranked = rankNext(sim, opts).rows;
      var best = null;
      for (var i = 0; i < ranked.length; i++) {
        var row = ranked[i];
        if (row.cost === null || row.per === null || row.gain <= 0) continue;
        if (row.cost > money - spent) continue;
        if (!best ||
            row.per > best.per + 1e-15 ||
            (Math.abs(row.per - best.per) <= 1e-15 && row.cost < best.cost)) {
          best = row;
        }
      }
      if (!best) break;

      sim[best.id] = best.level + 1;
      spent += best.cost;
      var after = stats(sim, opts);
      buys.push({
        id: best.id,
        name: best.name,
        short: best.short,
        level: sim[best.id],
        cost: best.cost,
        gain: best.gain,
        per: best.per,
        payback: best.payback,
        flakesPerHour: after.flakesPerHour
      });
    }

    var finalStats = stats(sim, opts);
    var next = null;
    var remainingRows = rankNext(sim, opts).rows;
    for (var j = 0; j < remainingRows.length; j++) {
      if (remainingRows[j].per !== null) { next = remainingRows[j]; break; }
    }

    return {
      budget: money,
      buys: buys,
      spent: spent,
      remaining: money - spent,
      levels: sim,
      stats: finalStats,
      nextBest: next
    };
  }

  function totalToCap(levels, corrupted) {
    var L = normalizeLevels(levels, corrupted);
    var rows = [];
    var totals = { level: 0, cap: 0, spent: 0, toMax: 0, full: 0 };

    UPGRADES.forEach(function (u) {
      var level = L[u.id];
      var cap = capFor(u.id, corrupted);
      var full = 0;
      for (var lv = 0; lv < cap; lv++) full += levelCost(u, lv);
      var spent = 0;
      for (var sv = 0; sv < level; sv++) spent += levelCost(u, sv);
      var toMax = full - spent;

      rows.push({
        id: u.id,
        name: u.name,
        level: level,
        cap: cap,
        next: level < cap ? levelCost(u, level) : null,
        spent: spent,
        toMax: toMax,
        full: full
      });

      totals.level += level;
      totals.cap += cap;
      totals.spent += spent;
      totals.toMax += toMax;
      totals.full += full;
    });

    return { levels: L, rows: rows, totals: totals };
  }

  // Corruption keeps only Auto Catch (and, outside this tool, the gem bars).
  function resetForCorruption(levels) {
    var L = normalizeLevels(levels, false);
    var out = defaultLevels();
    out.autoCatch = L.autoCatch;
    return out;
  }

  global.SnowflakeData = {
    BASE_INTERVAL_LOW: BASE_INTERVAL_LOW,
    BASE_INTERVAL_HIGH: BASE_INTERVAL_HIGH,
    BASE_INTERVAL_MEAN: BASE_INTERVAL_MEAN,
    BASE_RATE: BASE_RATE,
    BLIZZARD_COST: BLIZZARD_COST,
    BLIZZARD_BONUS: BLIZZARD_BONUS,
    UPGRADES: UPGRADES,
    defaultLevels: defaultLevels,
    cloneLevels: cloneLevels,
    normalizeLevels: normalizeLevels,
    capFor: capFor,
    capsFor: capsFor,
    nextCost: nextCost,
    costToCap: costToCap,
    stats: stats,
    rankNext: rankNext,
    blizzardOffer: blizzardOffer,
    planSpend: planSpend,
    totalToCap: totalToCap,
    resetForCorruption: resetForCorruption
  };

})(typeof window !== "undefined" ? window : globalThis);
