/*
 * Snowflake optimizer: rank the six passive Snowflakes upgrades by the extra
 * flakes/hour they add per snowflake spent.
 *
 * Depends on snowflakedata.js (window.SnowflakeData). Event progress is not
 * in ExportStats, so the levels are entered by hand and saved in the browser.
 *
 * Exposed as window.SnowflakeTool so app.js can initialise it and reset it.
 */
(function (global) {
  "use strict";

  var SD = global.SnowflakeData || null;
  var KEY = "obelisk-snowflakes-v1";

  var state = {
    levels: SD ? SD.defaultLevels() : {},
    corrupted: false,
    blizzard: false,
    budget: 0
  };

  var undoStack = [];
  var lastBuy = null;
  var lastPlan = null;
  var nodes = {};

  /* ---------------------------------------------------------------- */
  /* helpers                                                          */
  /* ---------------------------------------------------------------- */

  var SUFFIX = ["", "k", "m", "b", "t", "q", "qi", "sx", "sp", "oc", "no", "dc", "ud", "dd", "td"];

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt !== undefined) e.textContent = txt;
    return e;
  }

  function scrollWrap(table) {
    var w = el("div", "table-scroll");
    w.appendChild(table);
    return w;
  }

  function fmt(n) {
    if (n === null || n === undefined || !isFinite(n)) return "-";
    if (n === 0) return "0";
    var neg = n < 0;
    var abs = Math.abs(n);
    if (abs >= 1e45) return (neg ? "-" : "") + abs.toExponential(3);
    if (abs < 0.001) return (neg ? "-" : "") + abs.toPrecision(3);
    if (abs < 1) return (neg ? "-" : "") + abs.toPrecision(3);

    var tier = 0;
    while (abs >= 1000 && tier < SUFFIX.length - 1) {
      abs /= 1000;
      tier++;
    }
    var s;
    if (tier === 0) s = abs < 10 ? abs.toFixed(2) : abs < 100 ? abs.toFixed(1) : Math.round(abs).toString();
    else s = abs.toFixed(abs < 10 ? 2 : abs < 100 ? 1 : 0) + SUFFIX[tier];
    return (neg ? "-" : "") + s;
  }

  function fmtInt(n) {
    if (n === null || n === undefined || !isFinite(n)) return "-";
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function fmtChance(v) {
    if (v === null || v === undefined || !isFinite(v)) return "-";
    var p = v * 100;
    if (p === 0) return "0%";
    if (Math.abs(p - Math.round(p)) < 1e-9) return Math.round(p) + "%";
    if (p < 0.001) return p.toFixed(4) + "%";
    if (p < 0.1) return p.toFixed(3) + "%";
    if (p < 1) return p.toFixed(2) + "%";
    return p.toFixed(1) + "%";
  }

  function fmtMulti(n) {
    var r = Math.round(n * 100) / 100;
    return "x" + String(r);
  }

  function fmtPer(n) {
    if (n === null || n === undefined || !isFinite(n)) return "-";
    if (n >= 0.01) return n.toFixed(4);
    if (n >= 0.0001) return n.toFixed(6);
    return n.toExponential(2);
  }

  function fmtHours(h) {
    if (h === null || h === undefined || !isFinite(h)) return "-";
    if (h <= 0) return "0";
    if (h < 1 / 60) return "< 1 min";
    if (h < 1) return Math.round(h * 60) + " min";
    if (h < 48) return (h < 10 ? h.toFixed(1) : String(Math.round(h))) + " h";
    return (h / 24).toFixed(1) + " days";
  }

  function intervalText(st) {
    var low = Math.round(st.intervalLow * 10) / 10;
    var high = Math.round(st.intervalHigh * 10) / 10;
    return low.toFixed(1) + "\u2013" + high.toFixed(1) + "s";
  }

  function asNumber(v, fallback) {
    if (typeof v === "number" && isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
      var n = parseFloat(v);
      if (isFinite(n)) return n;
    }
    return fallback;
  }

  function cloneLevels(levels) {
    return SD ? SD.cloneLevels(levels) : {};
  }

  function opts() {
    return { corrupted: state.corrupted, blizzard: state.blizzard };
  }

  function getStorage() {
    try {
      if (global && global.localStorage) return global.localStorage;
    } catch (e) { /* storage blocked */ }
    return null;
  }

  /* ---------------------------------------------------------------- */
  /* saved levels                                                     */
  /* ---------------------------------------------------------------- */

  function loadSaved() {
    var store = getStorage();
    if (!store) return;
    var saved = null;
    try { saved = JSON.parse(store.getItem(KEY) || "null"); } catch (e) { saved = null; }
    if (!saved || typeof saved !== "object") return;

    state.corrupted = !!saved.corrupted;
    state.blizzard = !!saved.blizzard;
    state.budget = Math.max(0, Math.floor(asNumber(saved.budget, 0)));
    state.levels = SD.normalizeLevels(saved.levels, state.corrupted);
  }

  function saveState() {
    var store = getStorage();
    if (!store) return;
    try {
      store.setItem(KEY, JSON.stringify({
        version: 1,
        savedAt: new Date().toISOString(),
        levels: state.levels,
        corrupted: state.corrupted,
        blizzard: state.blizzard,
        budget: state.budget
      }));
    } catch (e) { /* storage full or blocked */ }
  }

  function clearSaved() {
    var store = getStorage();
    if (!store) return;
    try { store.removeItem(KEY); } catch (e) { /* ignored */ }
  }

  /* ---------------------------------------------------------------- */
  /* level inputs                                                     */
  /* ---------------------------------------------------------------- */

  function renderLevelInputs() {
    if (!nodes.levels || !SD) return;
    nodes.levels.innerHTML = "";

    var grid = el("div", "snow-controls");
    SD.UPGRADES.forEach(function (u) {
      var wrap = el("label", "field");
      wrap.appendChild(el("span", "field-label", u.name));

      var inp = el("input");
      inp.type = "number";
      inp.id = "snowflakes-level-" + u.id;
      inp.min = "0";
      inp.step = "1";
      inp.max = String(SD.capFor(u.id, state.corrupted));
      inp.value = String(state.levels[u.id]);
      inp.title = u.effect + " - " + (u.persists
        ? "Persists through Corruption"
        : "Resets when Corruption starts");
      inp.addEventListener("input", function () {
        var v = parseInt(inp.value, 10);
        if (!isFinite(v)) v = 0;
        var cap = SD.capFor(u.id, state.corrupted);
        if (v < 0) v = 0;
        if (v > cap) v = cap;
        state.levels[u.id] = v;
        if (String(v) !== inp.value && inp.value !== "") inp.value = String(v);
        lastBuy = null;
        update();
      });

      wrap.appendChild(inp);
      grid.appendChild(wrap);
    });

    nodes.levels.appendChild(grid);
    nodes.levels.appendChild(el("p", "hint",
      "Enter the levels shown on the Snowflakes \u2192 Passive Upgrades screen. " +
      "Auto Catch persists through Corruption; the other five reset."));
  }

  function syncLevelInputs() {
    if (!SD) return;
    SD.UPGRADES.forEach(function (u) {
      var inp = document.getElementById("snowflakes-level-" + u.id);
      if (!inp) return;
      inp.max = String(SD.capFor(u.id, state.corrupted));
      inp.value = String(state.levels[u.id]);
    });
  }

  function syncBudgetInput() {
    if (nodes.budget) nodes.budget.value = String(state.budget);
  }

  /* ---------------------------------------------------------------- */
  /* controls                                                         */
  /* ---------------------------------------------------------------- */

  function setMode(corrupted) {
    if (state.corrupted === corrupted) return;
    state.corrupted = corrupted;
    state.levels = SD.normalizeLevels(state.levels, corrupted);
    undoStack = [];
    lastBuy = null;
    syncLevelInputs();
    update();
  }

  function resetLevels() {
    state.levels = SD.defaultLevels();
    state.blizzard = false;
    undoStack = [];
    lastBuy = null;
    syncLevelInputs();
    update();
  }

  function resetAll() {
    state.corrupted = false;
    state.budget = 0;
    lastPlan = null;
    clearSaved();
    resetLevels();
    syncBudgetInput();
  }

  function applyCorruptionReset() {
    state.levels = SD.resetForCorruption(state.levels);
    state.corrupted = true;
    state.blizzard = false;
    state.budget = 0;
    undoStack = [];
    lastBuy = null;
    syncLevelInputs();
    syncBudgetInput();
    update();
  }

  function commitLevel(id) {
    if (!SD) return;
    var cap = SD.capFor(id, state.corrupted);
    if (state.levels[id] >= cap) return;
    undoStack.push({ levels: cloneLevels(state.levels), blizzard: state.blizzard, budget: state.budget, id: id });
    state.levels[id] = state.levels[id] + 1;
    lastBuy = id;
    syncLevelInputs();
    update();
  }

  function undoChange() {
    var a = undoStack.pop();
    if (!a) return;
    state.levels = a.levels;
    state.blizzard = a.blizzard;
    state.budget = a.budget;
    lastBuy = a.id || null;
    syncLevelInputs();
    syncBudgetInput();
    update();
  }

  function applyPlan() {
    if (!lastPlan || !lastPlan.buys.length) return;
    undoStack.push({ levels: cloneLevels(state.levels), blizzard: state.blizzard, budget: state.budget, id: null });
    state.levels = cloneLevels(lastPlan.levels);
    state.budget = lastPlan.remaining;
    lastBuy = null;
    syncLevelInputs();
    syncBudgetInput();
    update();
  }

  function bindControls() {
    if (nodes.modeBase) {
      nodes.modeBase.addEventListener("change", function () {
        if (nodes.modeBase.checked) setMode(false);
      });
    }
    if (nodes.modeCorrupted) {
      nodes.modeCorrupted.addEventListener("change", function () {
        if (nodes.modeCorrupted.checked) setMode(true);
      });
    }
    if (nodes.blizzard) {
      nodes.blizzard.addEventListener("change", function () {
        state.blizzard = !!nodes.blizzard.checked;
        lastBuy = null;
        update();
      });
    }
    if (nodes.reset) nodes.reset.addEventListener("click", resetLevels);
    if (nodes.corruptionReset) nodes.corruptionReset.addEventListener("click", applyCorruptionReset);
    if (nodes.undo) nodes.undo.addEventListener("click", undoChange);
    if (nodes.planApply) nodes.planApply.addEventListener("click", applyPlan);
    if (nodes.budget) {
      nodes.budget.addEventListener("input", function () {
        var v = parseFloat(nodes.budget.value);
        state.budget = isFinite(v) ? Math.max(0, Math.floor(v)) : 0;
        update();
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* summary                                                          */
  /* ---------------------------------------------------------------- */

  function statCard(grid, label, value, sub) {
    var card = el("div", "snow-stat");
    card.appendChild(el("span", "snow-stat-label", label));
    card.appendChild(el("strong", "snow-stat-value", value));
    if (sub) card.appendChild(el("span", "snow-stat-sub", sub));
    grid.appendChild(card);
  }

  function renderSummary() {
    if (!nodes.summary || !SD) return;
    nodes.summary.innerHTML = "";

    var st = SD.stats(state.levels, opts());
    var grid = el("div", "snow-summary");

    statCard(grid, "Snowfall", intervalText(st),
      Math.round(st.snowfallRate * 100) + "% of base rate");
    statCard(grid, "Catch chance", fmtChance(st.catchChance),
      "Auto Catch " + st.levels.autoCatch + " / " + st.caps.autoCatch);
    statCard(grid, "Golden flakes", fmtChance(st.goldenShare),
      fmtMulti(st.goldenMulti) + " each");
    statCard(grid, "Rainbow flakes", fmtChance(st.rainbowShare),
      fmtMulti(st.goldenMulti * st.rainbowMulti) + " each");
    statCard(grid, "Value per flake", "x" + fmt(st.expectedValue),
      "chance-weighted snowflakes");
    statCard(grid, "Flakes / hour", fmt(st.flakesPerHour),
      st.blizzard ? "includes Blizzard" : "after catch and multipliers");

    nodes.summary.appendChild(grid);

    nodes.summary.appendChild(el("p", "hint",
      "Spawned flakes: " + fmt(st.generationPerHour) + "/hour before catch. " +
      "Golden chance is taken from the general pool and Rainbow from the Golden pool, " +
      "so the shares above are the effective ones the game shows."));

    if (st.catchChance <= 0) {
      nodes.summary.appendChild(el("p", "goal-warning",
        "Auto Catch is 0%, so no flakes are being collected yet. Buy Auto Catch first."));
    }

    var offer = SD.blizzardOffer(state.levels, opts());
    if (st.blizzard) {
      nodes.summary.appendChild(el("p", "hint",
        "Blizzard is included: +4.5% generation (about " +
        fmt(st.spawnPerHour * SD.BLIZZARD_BONUS * st.catchChance * st.expectedValue) +
        " extra flakes/hour at your current rate)."));
    } else if (offer) {
      if (offer.gain > 0) {
        nodes.summary.appendChild(el("p", "hint",
          "Blizzard (2,500 snowflakes) adds 4.5% generation: worth about +" +
          fmt(offer.gain) + " flakes/hour at your current rate, paying back in " +
          fmtHours(offer.payback) + "."));
      } else {
        nodes.summary.appendChild(el("p", "hint",
          "Blizzard (2,500 snowflakes) adds 4.5% generation, but it is worth nothing until Auto Catch is above 0%."));
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* ranking                                                          */
  /* ---------------------------------------------------------------- */

  function renderRanking() {
    if (!nodes.ranking || !SD) return;
    nodes.ranking.innerHTML = "";

    var ranked = SD.rankNext(state.levels, opts());

    if (nodes.undo) nodes.undo.disabled = undoStack.length === 0;
    if (nodes.lastChange) {
      if (lastBuy) {
        var bought = null;
        SD.UPGRADES.forEach(function (u) { if (u.id === lastBuy) bought = u; });
        nodes.lastChange.textContent = "Last change: " + (bought ? bought.name : lastBuy) +
          " is now level " + state.levels[lastBuy] + ". The next-level ranking below is updated.";
      } else {
        nodes.lastChange.textContent = "Press +1 to plan a level; the ranking updates immediately.";
      }
    }

    var table = el("table", "results-table");
    var thead = el("thead");
    var hr = el("tr");
    ["Rank", "Upgrade", "Level", "Cap", "Next cost", "Effect", "+Flakes/h",
      "Per snowflake", "Payback", "Buy", "Note"].forEach(function (label) {
      hr.appendChild(el("th", null, label));
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = el("tbody");
    ranked.rows.forEach(function (row) {
      var tr = el("tr");
      if (row.per === null) tr.className = "blocked";
      if (row.id === lastBuy) tr.className += " just-bought";

      tr.appendChild(el("td", "rank", row.rank ? String(row.rank) : "-"));
      tr.appendChild(el("td", "name", row.name));
      tr.appendChild(el("td", "num", String(row.level)));
      tr.appendChild(el("td", "num", String(row.cap)));
      tr.appendChild(el("td", "num", row.cost === null ? "-" : fmtInt(row.cost)));
      tr.appendChild(el("td", "effect", row.effectText));
      tr.appendChild(el("td", "num", row.gain > 0 ? "+" + fmt(row.gain) : "-"));
      tr.appendChild(el("td", "num", fmtPer(row.per)));
      tr.appendChild(el("td", "num", row.payback === null ? "-" : fmtHours(row.payback)));

      var buyCell = el("td", "buy");
      var button = el("button", "buy-btn", "+1");
      button.type = "button";
      button.title = "Plan one level of " + row.name + " and re-rank";
      button.disabled = row.per === null;
      button.addEventListener("click", function () { commitLevel(row.id); });
      buyCell.appendChild(button);
      tr.appendChild(buyCell);

      tr.appendChild(el("td", "note", row.state || (row.persists ? "Persists" : "")));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);

    nodes.ranking.appendChild(scrollWrap(table));
    nodes.ranking.appendChild(el("p", "hint",
      "Ranked by extra flakes/hour per snowflake spent. Press +1 to plan a level and re-rank. " +
      "Rows with no current effect are greyed out; they can become useful after the prerequisite chance. " +
      "Auto Catch persists through Corruption, so its payback can continue past a reset; the other five reset."));
  }

  /* ---------------------------------------------------------------- */
  /* budget plan                                                      */
  /* ---------------------------------------------------------------- */

  function renderPlan() {
    if (!nodes.plan || !SD) return;
    nodes.plan.innerHTML = "";
    lastPlan = SD.planSpend(state.levels, state.budget, opts());

    if (nodes.planApply) {
      nodes.planApply.disabled = lastPlan.buys.length === 0;
    }

    if (!(state.budget > 0)) {
      nodes.plan.appendChild(el("p", "hint",
        "Enter the snowflakes you have on hand to build a spend plan."));
      if (lastPlan.nextBest) {
        nodes.plan.appendChild(el("p", "hint",
          "Next best buy: " + lastPlan.nextBest.name + " at " +
          fmtInt(lastPlan.nextBest.cost) + " snowflakes."));
      }
      return;
    }

    var before = SD.stats(state.levels, opts());
    var bar = el("div", "summary");
    bar.appendChild(el("div", "stat", "Budget: " + fmtInt(state.budget)));
    bar.appendChild(el("div", "stat", "Planned: " + fmtInt(lastPlan.spent)));
    bar.appendChild(el("div", "stat", "Left: " + fmtInt(lastPlan.remaining)));
    bar.appendChild(el("div", "stat",
      "Rate: " + fmt(before.flakesPerHour) + " \u2192 " + fmt(lastPlan.stats.flakesPerHour) + " /h"));
    if (lastPlan.stats.flakesPerHour > before.flakesPerHour) {
      bar.appendChild(el("div", "stat delta up",
        "+" + fmt(lastPlan.stats.flakesPerHour - before.flakesPerHour) + " /h"));
    }
    nodes.plan.appendChild(bar);

    if (!lastPlan.buys.length) {
      if (lastPlan.nextBest) {
        var short = lastPlan.nextBest.cost - lastPlan.remaining;
        nodes.plan.appendChild(el("p", "hint",
          "Nothing affordable yet. Next best: " + lastPlan.nextBest.name + " at " +
          fmtInt(lastPlan.nextBest.cost) + " snowflakes (" + fmtInt(short) + " short)."));
      } else {
        nodes.plan.appendChild(el("p", "hint", "All six upgrades are at cap for this run."));
      }
      return;
    }

    var table = el("table", "results-table");
    var thead = el("thead");
    var hr = el("tr");
    ["#", "Upgrade", "Cost", "New level", "Flakes/h after"].forEach(function (label) {
      hr.appendChild(el("th", null, label));
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = el("tbody");
    lastPlan.buys.forEach(function (buy, index) {
      var tr = el("tr");
      tr.appendChild(el("td", "rank", String(index + 1)));
      tr.appendChild(el("td", "name", buy.name));
      tr.appendChild(el("td", "num", fmtInt(buy.cost)));
      tr.appendChild(el("td", "num", String(buy.level)));
      tr.appendChild(el("td", "num", fmt(buy.flakesPerHour)));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    nodes.plan.appendChild(scrollWrap(table));
    nodes.plan.appendChild(el("p", "hint",
      "Greedy plan: each step buys the affordable upgrade with the best extra flakes/hour per snowflake. " +
      "It does not save up for an unaffordable upgrade, and it does not include the one-off Blizzard " +
      "purchase; compare Blizzard's payback in section 2 before applying a plan."));
  }

  /* ---------------------------------------------------------------- */
  /* cost to cap                                                      */
  /* ---------------------------------------------------------------- */

  function renderMax() {
    if (!nodes.max || !SD) return;
    nodes.max.innerHTML = "";

    var summary = SD.totalToCap(state.levels, state.corrupted);
    var bar = el("div", "summary");
    bar.appendChild(el("div", "stat", "Levels: " + summary.totals.level + " / " + summary.totals.cap));
    bar.appendChild(el("div", "stat", "To max: " + fmtInt(summary.totals.toMax) + " snowflakes"));
    bar.appendChild(el("div", "stat", "Full cap: " + fmtInt(summary.totals.full) + " snowflakes"));
    nodes.max.appendChild(bar);

    var table = el("table", "results-table");
    var thead = el("thead");
    var hr = el("tr");
    ["Upgrade", "Level", "Cap", "Next", "To cap", "Full cap"].forEach(function (label) {
      hr.appendChild(el("th", null, label));
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = el("tbody");
    summary.rows.forEach(function (row) {
      var tr = el("tr");
      tr.appendChild(el("td", "name", row.name));
      tr.appendChild(el("td", "num", String(row.level)));
      tr.appendChild(el("td", "num", String(row.cap)));
      tr.appendChild(el("td", "num", row.next === null ? "-" : fmtInt(row.next)));
      tr.appendChild(el("td", "num", fmtInt(row.toMax)));
      tr.appendChild(el("td", "num", fmtInt(row.full)));
      tbody.appendChild(tr);
    });

    var totalRow = el("tr", "total-row");
    totalRow.appendChild(el("td", "name", "Total"));
    totalRow.appendChild(el("td", "num", String(summary.totals.level)));
    totalRow.appendChild(el("td", "num", String(summary.totals.cap)));
    totalRow.appendChild(el("td", "num", "-"));
    totalRow.appendChild(el("td", "num", fmtInt(summary.totals.toMax)));
    totalRow.appendChild(el("td", "num", fmtInt(summary.totals.full)));
    tbody.appendChild(totalRow);

    table.appendChild(tbody);
    nodes.max.appendChild(scrollWrap(table));
    nodes.max.appendChild(el("p", "hint",
      "Costs use the wiki's exponential tables: round(base \u00d7 ratio ^ owned level). " +
      "\"Full cap\" is the cost of every level from 0 to the cap; \"To cap\" starts at your current level."));
  }

  /* ---------------------------------------------------------------- */
  /* mode / update                                                    */
  /* ---------------------------------------------------------------- */

  function renderMode() {
    if (nodes.modeBase) nodes.modeBase.checked = !state.corrupted;
    if (nodes.modeCorrupted) nodes.modeCorrupted.checked = state.corrupted;
    if (nodes.blizzard) nodes.blizzard.checked = !!state.blizzard;

    if (nodes.modeNote) {
      nodes.modeNote.textContent = state.corrupted
        ? "Corrupted run caps: Golden chance 25, Golden multi 20, Rainbow chance 20, Rainbow multi 20. " +
          "Auto Catch persists; all other snowflake upgrades reset when Corruption starts."
        : "Base run caps: Auto Catch 25, Snowfall 20, Golden chance 15, Golden multi 10, " +
          "Rainbow chance 10, Rainbow multi 15.";
    }
  }

  function update() {
    if (!SD) return;
    renderMode();
    renderSummary();
    renderRanking();
    renderPlan();
    renderMax();
    saveState();
  }

  /* ---------------------------------------------------------------- */
  /* init                                                             */
  /* ---------------------------------------------------------------- */

  function cacheNodes() {
    nodes.levels = document.getElementById("snowflakes-levels");
    nodes.modeBase = document.getElementById("snowflakes-mode-base");
    nodes.modeCorrupted = document.getElementById("snowflakes-mode-corrupted");
    nodes.modeNote = document.getElementById("snowflakes-mode-note");
    nodes.blizzard = document.getElementById("snowflakes-blizzard");
    nodes.reset = document.getElementById("snowflakes-reset");
    nodes.corruptionReset = document.getElementById("snowflakes-corruption-reset");
    nodes.summary = document.getElementById("snowflakes-summary");
    nodes.ranking = document.getElementById("snowflakes-ranking");
    nodes.undo = document.getElementById("snowflakes-undo");
    nodes.lastChange = document.getElementById("snowflakes-last-change");
    nodes.budget = document.getElementById("snowflakes-budget");
    nodes.plan = document.getElementById("snowflakes-plan");
    nodes.planApply = document.getElementById("snowflakes-plan-apply");
    nodes.max = document.getElementById("snowflakes-max");
    nodes.accountStatus = document.getElementById("snowflakes-account-status");
    nodes.accountNote = document.getElementById("snowflakes-account-note");
  }

  function init() {
    if (!SD) return;
    cacheNodes();
    if (!nodes.levels || !nodes.summary) return;

    loadSaved();
    renderLevelInputs();
    bindControls();
    syncBudgetInput();
    syncLevelInputs();

    if (nodes.accountStatus) {
      nodes.accountStatus.textContent =
        "Manual event levels. ExportStats does not record snowflake or event progress.";
    }
    if (nodes.accountNote) {
      nodes.accountNote.textContent = getStorage()
        ? "Event levels are manual and stay in this browser."
        : "This browser is blocking local storage, so levels will not be remembered.";
    }

    update();
  }

  global.SnowflakeTool = {
    init: init,
    resetAll: resetAll,
    getState: function () {
      return {
        levels: cloneLevels(state.levels),
        corrupted: state.corrupted,
        blizzard: state.blizzard,
        budget: state.budget,
        undo: undoStack.length
      };
    }
  };

})(typeof window !== "undefined" ? window : globalThis);
