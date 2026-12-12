/*
 * Archaeology simulator UI (Ascension 0): enter your skill points and
 * lump bonuses, see one expected-value run, then find the best skill
 * allocation for a target fragment tier or for the deepest run.
 *
 * Depends on archdata.js (window.ArchData). ExportStats records no
 * archaeology progress, so everything is manual entry, saved locally.
 *
 * Exposed as window.ArchTool so app.js can initialise and reset it.
 */
(function (global) {
  "use strict";

  var AD = global.ArchData || null;
  var KEY = "obelisk-arch-v1";

  var state = {
    skills: AD ? AD.normalizeSkills(null) : {},
    lump: AD ? AD.defaultLump() : {},
    totalPoints: 0,
    stageCap: 150,
    objectiveType: "deepest",
    objectiveRarity: "mythic"
  };

  var undoStack = [];
  var lastPlan = null;
  var lastChange = null;
  var pendingImport = null;
  var tesseractPromise = null;
  var nodes = {};

  /* ---------------------------------------------------------------- */
  /* helpers                                                          */

  var SUFFIX = ["", "k", "m", "b", "t", "q", "qi", "sx", "sp", "oc", "no", "dc", "ud", "dd", "td"];

  function el(tag, cls, txt) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (txt !== undefined) e.textContent = txt;
    return e;
  }

  // Continuous progress: stages cleared + fraction of the final stage.
  function depthText(run) {
    return run && isFinite(run.depth) ? run.depth.toFixed(2) : "-";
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
    while (abs >= 1000 && tier < SUFFIX.length - 1) { abs /= 1000; tier++; }
    var s = abs < 10 ? abs.toFixed(2) : abs < 100 ? abs.toFixed(1) : Math.round(abs).toString();
    if (tier > 0) s = (abs < 10 ? abs.toFixed(2) : abs < 100 ? abs.toFixed(1) : Math.round(abs).toString()) + SUFFIX[tier];
    return (neg ? "-" : "") + s;
  }

  function fmtInt(n) {
    if (n === null || n === undefined || !isFinite(n)) return "-";
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  }

  function fmtPctPoints(n) {
    if (n === null || n === undefined || !isFinite(n)) return "-";
    return (Math.round(n * 10) / 10) + "%";
  }

  function fmtTime(sec) {
    if (!isFinite(sec)) return "-";
    var s = Math.round(sec);
    if (s >= 86400) return Math.floor(s / 86400) + "d " + Math.floor((s % 86400) / 3600) + "h";
    if (s >= 3600) return Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m";
    if (s >= 60) return Math.floor(s / 60) + "m " + (s % 60) + "s";
    return s + "s";
  }

  function asNumber(v, fallback) {
    if (typeof v === "number" && isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
      var n = parseFloat(v);
      if (isFinite(n)) return n;
    }
    return fallback;
  }

  function getStorage() {
    try {
      if (global && global.localStorage) return global.localStorage;
    } catch (e) { /* storage blocked */ }
    return null;
  }

  function objective() {
    return state.objectiveType === "fragments"
      ? { type: "fragments", rarity: state.objectiveRarity }
      : { type: "deepest" };
  }

  function objectiveLabel(obj) {
    return obj.type === "fragments"
      ? "Farming " + obj.rarity + " fragments/sec"
      : "Deepest run";
  }

  function simOpts(extra) {
    var o = { lump: state.lump, stageCap: state.stageCap };
    if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
    return o;
  }

  /* ---------------------------------------------------------------- */
  /* saved state                                                      */

  function loadSaved() {
    var store = getStorage();
    if (!store || !AD) return;
    var saved = null;
    try { saved = JSON.parse(store.getItem(KEY) || "null"); } catch (e) { saved = null; }
    if (!saved || typeof saved !== "object") return;

    state.lump = AD.normalizeLump(saved.lump);
    state.skills = AD.normalizeSkills(saved.skills, state.lump);
    state.totalPoints = Math.max(0, Math.floor(asNumber(saved.totalPoints, 0)));
    state.stageCap = Math.max(1, Math.floor(asNumber(saved.stageCap, 150)));
    if (saved.objectiveType === "fragments" || saved.objectiveType === "deepest") {
      state.objectiveType = saved.objectiveType;
    }
    if (AD.FRAGMENT_RARITIES.indexOf(saved.objectiveRarity) >= 0) {
      state.objectiveRarity = saved.objectiveRarity;
    }
  }

  function saveState() {
    var store = getStorage();
    if (!store) return;
    try {
      store.setItem(KEY, JSON.stringify({
        version: 1,
        savedAt: new Date().toISOString(),
        skills: state.skills,
        lump: state.lump,
        totalPoints: state.totalPoints,
        stageCap: state.stageCap,
        objectiveType: state.objectiveType,
        objectiveRarity: state.objectiveRarity
      }));
    } catch (e) { /* storage full or blocked */ }
  }

  function clearSaved() {
    var store = getStorage();
    if (!store) return;
    try { store.removeItem(KEY); } catch (e) { /* ignored */ }
  }

  /* ---------------------------------------------------------------- */
  /* inputs                                                           */

  function renderSkillInputs() {
    if (!nodes.skills || !AD) return;
    nodes.skills.innerHTML = "";
    var grid = el("div", "goal-controls");
    AD.SKILLS.forEach(function (s) {
      var cap = AD.capFor(s, state.lump);
      var wrap = el("label", "field");
      var lbl = el("span", "field-label", s.name + " (max " + cap + ")");
      lbl.id = "arch-skill-label-" + s.id;
      wrap.appendChild(lbl);
      var inp = el("input");
      inp.type = "number";
      inp.id = "arch-skill-" + s.id;
      inp.min = "0";
      inp.max = String(cap);
      inp.step = "1";
      inp.value = String(state.skills[s.id]);
      inp.title = s.effect;
      inp.addEventListener("input", function () {
        var v = parseInt(inp.value, 10);
        if (!isFinite(v)) v = 0;
        v = Math.max(0, Math.min(AD.capFor(s, state.lump), v));
        state.skills[s.id] = v;
        if (String(v) !== inp.value && inp.value !== "") inp.value = String(v);
        lastPlan = null;
        lastChange = null;
        update();
      });
      wrap.appendChild(inp);
      grid.appendChild(wrap);
    });
    nodes.skills.appendChild(grid);
  }

  // Block cards: one selector per rarity plus "set all".
  function cardSelect(id, withMixed) {
    var sel = el("select");
    sel.id = id;
    if (withMixed) {
      var o0 = el("option", null, "Mixed");
      o0.value = "";
      sel.appendChild(o0);
    }
    AD.CARD_TYPES.forEach(function (c) {
      var o = el("option", null, c.label);
      o.value = String(c.pct);
      sel.appendChild(o);
    });
    return sel;
  }

  function setCards(rarities, pct, label) {
    pushUndo(label);
    rarities.forEach(function (r) { state.lump[AD.CARD_FIELD[r]] = pct; });
    lastPlan = null;
    lastChange = label;
    syncInputs();
    update();
  }

  function renderCardInputs() {
    if (!nodes.cards || !AD || !AD.CARD_FIELD) return;
    nodes.cards.innerHTML = "";
    var rarities = Object.keys(AD.CARD_FIELD);
    var grid = el("div", "goal-controls");
    var allWrap = el("label", "field");
    allWrap.appendChild(el("span", "field-label", "Block cards: all"));
    var all = cardSelect("arch-card-all", true);
    all.addEventListener("change", function () {
      if (all.value === "") return;
      var pct = parseFloat(all.value);
      setCards(rarities, pct, "All block cards set to -" + pct + "% HP");
    });
    allWrap.appendChild(all);
    grid.appendChild(allWrap);
    rarities.forEach(function (r) {
      var wrap = el("label", "field");
      wrap.appendChild(el("span", "field-label", r.charAt(0).toUpperCase() + r.slice(1) + " card"));
      var sel = cardSelect("arch-card-" + r, false);
      sel.addEventListener("change", function () {
        var pct = parseFloat(sel.value);
        setCards([r], isFinite(pct) ? pct : 0, r + " card set to -" + sel.value + "% HP");
      });
      wrap.appendChild(sel);
      grid.appendChild(wrap);
    });
    nodes.cards.appendChild(grid);
    nodes.cards.appendChild(el("p", "hint",
      "Cards remove that % of a block's health and add the same % to its exp and fragments. " +
      "Polychrome is -35%, or -50% with the Polychrome Archaeology Card Bonus +15% upgrade."));
  }

  function syncCardInputs() {
    if (!AD || !AD.CARD_FIELD) return;
    var vals = [];
    Object.keys(AD.CARD_FIELD).forEach(function (r) {
      var v = Number(state.lump[AD.CARD_FIELD[r]]) || 0;
      vals.push(v);
      var sel = document.getElementById("arch-card-" + r);
      if (sel) sel.value = String(v);
    });
    var all = document.getElementById("arch-card-all");
    if (all) {
      var same = vals.every(function (v) { return v === vals[0]; });
      all.value = same && AD.CARD_TYPES.some(function (c) { return c.pct === vals[0]; })
        ? String(vals[0]) : "";
    }
  }

  function renderLumpInputs() {
    if (!nodes.lump || !AD) return;
    nodes.lump.innerHTML = "";
    var grid = el("div", "goal-controls");
    AD.LUMP_FIELDS.forEach(function (f) {
      // The +5 stat-cap upgrade and block cards are edited in section 1.
      if (f.id === "statCapBonus" || f.card) return;
      var wrap = el("label", "field");
      wrap.appendChild(el("span", "field-label", f.label));
      var inp = el("input");
      inp.type = "number";
      inp.id = "arch-lump-" + f.id;
      inp.step = f.step || "any";
      inp.value = String(state.lump[f.id]);
      inp.addEventListener("input", function () {
        var v = parseFloat(inp.value);
        state.lump[f.id] = isFinite(v) ? v : f.def;
        lastPlan = null;
        update();
      });
      wrap.appendChild(inp);
      grid.appendChild(wrap);
    });
    nodes.lump.appendChild(grid);
    nodes.lump.appendChild(el("p", "hint",
      "Copy these from the in-game Archaeology stats popup - or use the screenshot import above: " +
      "everything grants flat damage / damage % / crit / armor penetration / exp, fragment and " +
      "stamina bonuses beyond your skill points counts here. Leave a field at its default " +
      "(0, or x1 for multipliers) if you do not have that bonus. Abilities, crosshairs and block " +
      "cards are not modelled separately in v1 - fold their average effect into these fields."));
  }

  function syncInputs() {
    if (nodes.totalPoints) nodes.totalPoints.value = String(state.totalPoints);
    if (nodes.stageCap) nodes.stageCap.value = String(state.stageCap);
    if (AD) {
      AD.SKILLS.forEach(function (s) {
        var cap = AD.capFor(s, state.lump);
        var inp = document.getElementById("arch-skill-" + s.id);
        if (inp) { inp.value = String(state.skills[s.id]); inp.max = String(cap); }
        var lbl = document.getElementById("arch-skill-label-" + s.id);
        if (lbl) lbl.textContent = s.name + " (max " + cap + ")";
      });
      if (nodes.capBonus) nodes.capBonus.checked = state.lump.statCapBonus > 0;
      syncCardInputs();
      AD.LUMP_FIELDS.forEach(function (f) {
        if (f.id === "statCapBonus" || f.card) return;
        var inp = document.getElementById("arch-lump-" + f.id);
        if (inp) inp.value = String(state.lump[f.id]);
      });
    }
    if (nodes.objDeepest) nodes.objDeepest.checked = state.objectiveType === "deepest";
    if (nodes.objFragments) nodes.objFragments.checked = state.objectiveType === "fragments";
    if (nodes.objRarity) nodes.objRarity.value = state.objectiveRarity;
  }

  function pushUndo(label) {
    undoStack.push({
      skills: AD.cloneSkills(state.skills, state.lump),
      lump: AD.normalizeLump(state.lump),
      totalPoints: state.totalPoints,
      label: label || null
    });
    if (undoStack.length > 50) undoStack.shift();
  }

  /* ---------------------------------------------------------------- */
  /* sections                                                         */

  function renderPointsNote(run) {
    if (!nodes.pointsNote || !AD) return;
    var spent = AD.pointsSpent(state.skills, state.lump);
    var unspent = state.totalPoints - spent;
    var text = "Skill points: " + spent + " spent of " + state.totalPoints + " available";
    if (spent === state.totalPoints) text += " (full respec = the optimizer below).";
    else if (unspent > 0) text += " - " + unspent + " unspent.";
    else text += " - over budget by " + (-unspent) + "; the run below still uses your entered skills.";
    text += " (Points = arch level. ExportStats does not record archaeology, so enter them by hand.)";
    if (run && run.endedAtCap) {
      text += " This build clears the stage cap, so deepest-stage comparisons are capped.";
    }
    nodes.pointsNote.textContent = text;
  }

  function renderSummary(run) {
    if (!nodes.summary) return;
    nodes.summary.innerHTML = "";
    var st = run.stats;
    var bar = el("div", "summary");
    bar.appendChild(el("div", "stat", "Deepest stage: " + run.deepestStage +
      (run.endedAtCap ? " (stage cap)" : "") +
      " / " + run.stageCap));
    bar.appendChild(el("div", "stat", "Stages cleared: " + run.stagesCleared +
      (run.partialFraction > 0 && !run.endedAtCap
        ? " (+ " + Math.round(run.partialFraction * 100) + "% of stage " + run.deepestStage + ")"
        : "")));
    bar.appendChild(el("div", "stat", "XP/run: " + fmt(run.xpPerRun) + " (" + fmt(run.xpPerSecond) + "/s)"));
    bar.appendChild(el("div", "stat", "Run time: " + fmtTime(run.runTimeSeconds)));
    bar.appendChild(el("div", "stat", "Blocks destroyed: " + fmtInt(run.blocksDestroyed)));
    bar.appendChild(el("div", "stat", "Attacks: " + fmtInt(run.totalAttacks) + " at " + fmt(st.attackRate) + "/s"));
    nodes.summary.appendChild(bar);

    var table = el("table", "results-table");
    var thead = el("thead");
    var hr = el("tr");
    ["Stat", "Value"].forEach(function (t) { hr.appendChild(el("th", null, t)); });
    thead.appendChild(hr);
    var tbody = el("tbody");
    [
      ["Flat damage", fmt(st.flatDamage) + " (base hit " + fmt(st.baseHit) + ")"],
      ["Damage bonus", fmtPctPoints(st.damagePct)],
      ["Crit chance / damage", fmtPctPoints(st.critChancePct) + " / +" + fmtPctPoints(st.critDamagePct) +
        " (x" + fmt(st.critMult) + ")"],
      ["Super crit chance / damage", fmtPctPoints(st.superCritChancePct) + " / +" +
        fmtPctPoints(st.superCritDamagePct) + " (x" + fmt(st.superMult) + ")"],
      ["Ultra crit chance / damage", fmtPctPoints(st.ultraCritChancePct) + " / +" +
        fmtPctPoints(st.ultraCritDamagePct) + " (x" + fmt(st.ultraMult) + ")"],
      ["Expected damage / hit (no armor)", fmt(st.baseHit * st.expectedCritMult)],
      ["Armor penetration", fmt(st.armorPenFlat) + " flat / " + fmtPctPoints(st.armorPenPct)],
      ["Exp gain", "x" + fmt(st.expMult) + " (+" + fmtPctPoints(st.expGainPct) + ")"],
      ["Fragment gain", "x" + fmt(st.fragmentMult) + " (+" + fmtPctPoints(st.fragmentGainPct) + ")"],
      ["Max stamina", fmtInt(st.maxStamina)],
      ["Mod chances (exp / loot / stamina / speed)",
        fmtPctPoints(st.expModChancePct) + " / " + fmtPctPoints(st.lootModChancePct) + " / " +
        fmtPctPoints(st.staminaModChancePct) + " / " + fmtPctPoints(st.speedModChancePct)]
    ].forEach(function (row) {
      var tr = el("tr");
      tr.appendChild(el("td", "name", row[0]));
      tr.appendChild(el("td", "num", row[1]));
      tbody.appendChild(tr);
    });
    table.appendChild(thead);
    table.appendChild(tbody);
    nodes.summary.appendChild(scrollWrap(table));
  }

  function renderFragments(run) {
    if (!nodes.fragments || !AD) return;
    nodes.fragments.innerHTML = "";
    var table = el("table", "results-table");
    var thead = el("thead");
    var hr = el("tr");
    ["Fragment tier", "Per run", "Per second"].forEach(function (t) { hr.appendChild(el("th", null, t)); });
    thead.appendChild(hr);
    var tbody = el("tbody");
    AD.FRAGMENT_RARITIES.forEach(function (r) {
      var tr = el("tr");
      if (state.objectiveType === "fragments" && state.objectiveRarity === r) tr.className = "just-bought";
      tr.appendChild(el("td", "name", r.charAt(0).toUpperCase() + r.slice(1)));
      tr.appendChild(el("td", "num", fmt(run.fragmentsPerRun[r])));
      tr.appendChild(el("td", "num", fmt(run.fragmentsPerSecond[r])));
      tbody.appendChild(tr);
    });
    var total = el("tr", "total-row");
    total.appendChild(el("td", "name", "All fragments"));
    total.appendChild(el("td", "num", fmt(AD.FRAGMENT_RARITIES.reduce(function (a, r) { return a + run.fragmentsPerRun[r]; }, 0))));
    total.appendChild(el("td", "num", fmt(run.totalFragmentsPerSecond)));
    tbody.appendChild(total);
    table.appendChild(thead);
    table.appendChild(tbody);
    nodes.fragments.appendChild(scrollWrap(table));
    nodes.fragments.appendChild(el("p", "hint",
      "Expected value over one full run (stage 1 until stamina runs out), and per second of run time. " +
      "Fragment farming is compared per second: a build that wastes stamina on very deep, slow stages " +
      "can win per run and still lose per second."));
  }

  function skillLine(skills) {
    return AD.SKILLS.map(function (s) {
      return s.name + " " + skills[s.id];
    }).join(", ");
  }

  function renderPlan(currentRun) {
    if (!nodes.plan) return;
    nodes.plan.innerHTML = "";
    if (nodes.planApply) nodes.planApply.disabled = !lastPlan;

    if (!lastPlan) {
      nodes.plan.appendChild(el("p", "hint",
        "Pick an objective above, then press Find best allocation. It spends all " +
        state.totalPoints + " skill points from scratch (grid search, then multi-point swaps) " +
        "and compares the result with your current build."));
      return;
    }

    var obj = lastPlan.objective;
    var bar = el("div", "summary");
    bar.appendChild(el("div", "stat", "Objective: " + objectiveLabel(obj)));
    bar.appendChild(el("div", "stat", "Deepest: " + depthText(currentRun) + " -> " + depthText(lastPlan.run)));
    if (obj.type === "fragments") {
      bar.appendChild(el("div", "stat", obj.rarity + " fragments/s: " +
        fmt(currentRun.fragmentsPerSecond[obj.rarity]) + " -> " + fmt(lastPlan.run.fragmentsPerSecond[obj.rarity])));
    }
    bar.appendChild(el("div", "stat", "XP/s: " + fmt(currentRun.xpPerSecond) + " -> " + fmt(lastPlan.run.xpPerSecond)));
    nodes.plan.appendChild(bar);

    nodes.plan.appendChild(el("p", null, "Recommended allocation: " + skillLine(lastPlan.skills) +
      " (" + lastPlan.pointsSpent + " points)."));

    if (obj.type === "fragments" && !(lastPlan.run.fragmentsPerSecond[obj.rarity] > 0)) {
      nodes.plan.appendChild(el("p", "goal-warning",
        "No " + obj.rarity + " fragments in this run at all: the build never reaches a stage where " +
        obj.rarity + " blocks spawn (or never breaks one). Deepest stage is used as the tie-break, " +
        "so raising flat damage / upgrades (lump bonuses) is what unlocks this tier."));
    }

    var table = el("table", "results-table");
    var thead = el("thead");
    var hr = el("tr");
    ["", "Your build", "Recommended"].forEach(function (t) { hr.appendChild(el("th", null, t)); });
    thead.appendChild(hr);
    var tbody = el("tbody");
    [
      ["Deepest stage", String(currentRun.deepestStage), String(lastPlan.run.deepestStage)],
      ["Progress (stages)", depthText(currentRun), depthText(lastPlan.run)],
      ["Stages cleared", String(currentRun.stagesCleared), String(lastPlan.run.stagesCleared)],
      ["XP / run", fmt(currentRun.xpPerRun), fmt(lastPlan.run.xpPerRun)],
      ["XP / second", fmt(currentRun.xpPerSecond), fmt(lastPlan.run.xpPerSecond)],
      ["All fragments / second", fmt(currentRun.totalFragmentsPerSecond), fmt(lastPlan.run.totalFragmentsPerSecond)]
    ].concat(AD.FRAGMENT_RARITIES.map(function (r) {
      return [r.charAt(0).toUpperCase() + r.slice(1) + " fragments / second",
              fmt(currentRun.fragmentsPerSecond[r]), fmt(lastPlan.run.fragmentsPerSecond[r])];
    })).forEach(function (row) {
      var tr = el("tr");
      tr.appendChild(el("td", "name", row[0]));
      tr.appendChild(el("td", "num", row[1]));
      tr.appendChild(el("td", "num", row[2]));
      tbody.appendChild(tr);
    });
    table.appendChild(thead);
    table.appendChild(tbody);
    nodes.plan.appendChild(scrollWrap(table));
    nodes.plan.appendChild(el("p", "hint",
      "Greedy heuristic: repeatedly add the point with the best simulated objective, then apply " +
      "improving single-point swaps. It is close to optimal for this model, not a proof. " +
      "Press Apply to load this allocation into section 1 (Undo reverses it)."));
  }

  function renderNextPoint() {
    if (!nodes.nextPoint || !AD) return;
    nodes.nextPoint.innerHTML = "";
    var obj = objective();
    var ranked = AD.rankNextPoint(state.skills, simOpts({
      totalPoints: state.totalPoints, objective: obj
    }));

    if (nodes.lastChange) {
      nodes.lastChange.textContent = lastChange
        ? "Last change: " + lastChange + "."
        : "Objective: " + objectiveLabel(obj) + ".";
    }
    if (nodes.undo) nodes.undo.disabled = undoStack.length === 0;

    var table = el("table", "results-table");
    var thead = el("thead");
    var hr = el("tr");
    ["Rank", "Skill", "Level", "Cap", "Effect of +1", "Deepest after", "Target after", "Delta", "Buy", "Note"]
      .forEach(function (t) { hr.appendChild(el("th", null, t)); });
    thead.appendChild(hr);
    var tbody = el("tbody");
    ranked.rows.forEach(function (row) {
      var tr = el("tr");
      if (row.capped) tr.className = "blocked";
      tr.appendChild(el("td", "rank", row.rank ? String(row.rank) : "-"));
      tr.appendChild(el("td", "name", row.name));
      tr.appendChild(el("td", "num", String(row.level)));
      tr.appendChild(el("td", "num", String(row.cap)));
      tr.appendChild(el("td", "effect", row.effect));
      if (row.capped || !row.run) {
        tr.appendChild(el("td", "num", "-"));
        tr.appendChild(el("td", "num", "-"));
        tr.appendChild(el("td", "num", "-"));
      } else {
        var targetAfter = obj.type === "fragments"
          ? fmt(row.run.fragmentsPerSecond[obj.rarity]) + "/s"
          : depthText(row.run);
        tr.appendChild(el("td", "num", String(row.run.deepestStage)));
        tr.appendChild(el("td", "num", targetAfter));
        var d = row.delta;
        var dText = obj.type === "fragments"
          ? (d > 0 ? "+" + fmt(d) : fmt(d))
          : (d > 0 ? "+" + d.toFixed(2) : d.toFixed(2));
        tr.appendChild(el("td", "num", dText));
      }
      var buyCell = el("td", "buy");
      var btn = el("button", "buy-btn", "+1");
      btn.type = "button";
      btn.title = "Plan one more point of " + row.name;
      btn.disabled = row.capped;
      btn.addEventListener("click", function () { commitPoint(row.id); });
      buyCell.appendChild(btn);
      tr.appendChild(buyCell);
      tr.appendChild(el("td", "note", row.capped ? "Maxed"
        : row.hypothetical ? "No unspent points - hypothetical" : ""));
      tbody.appendChild(tr);
    });
    table.appendChild(thead);
    table.appendChild(tbody);
    nodes.nextPoint.appendChild(scrollWrap(table));
    nodes.nextPoint.appendChild(el("p", "hint",
      "Each row adds one point to that skill (hypothetical once every point is spent) and " +
      "re-simulates the whole run for the selected objective. If all points are already spent, " +
      "use the swaps below or the full respec in section 3."));

    // Swaps
    if (nodes.swaps) {
      nodes.swaps.innerHTML = "";
      var swaps = AD.bestSwaps(state.skills, simOpts({ objective: obj }), 5);
      var stable = swaps.rows.length && swaps.rows[0].better;
      nodes.swaps.appendChild(el("h3", null, "Best one-point swaps from your current build"));
      if (!swaps.rows.length) {
        nodes.swaps.appendChild(el("p", "hint", "No swaps available yet (every skill that could give is at 0)."));
      } else {
        var stable2 = el("table", "results-table");
        var th2 = el("thead");
        var hr2 = el("tr");
        ["Move", "Effect", "Deepest after", "Target after", "Delta", "Note"].forEach(function (t) { hr2.appendChild(el("th", null, t)); });
        th2.appendChild(hr2);
        var tb2 = el("tbody");
        swaps.rows.forEach(function (row) {
          var tr2 = el("tr");
          if (!row.better) tr2.className = "blocked";
          tr2.appendChild(el("td", "name", row.fromName + " -> " + row.toName));
          var toSkill = AD.SKILL_BY_ID[row.to];
          tr2.appendChild(el("td", "effect", toSkill ? toSkill.effect : ""));
          tr2.appendChild(el("td", "num", String(row.run.deepestStage)));
          tr2.appendChild(el("td", "num", obj.type === "fragments"
            ? fmt(row.run.fragmentsPerSecond[obj.rarity]) + "/s"
            : depthText(row.run)));
          var d2 = obj.type === "fragments"
            ? (row.delta > 0 ? "+" + fmt(row.delta) : fmt(row.delta))
            : (row.delta > 0 ? "+" + row.delta.toFixed(2) : row.delta.toFixed(2));
          tr2.appendChild(el("td", "num", d2));
          tr2.appendChild(el("td", "note", row.better ? "" : "No improvement"));
          tb2.appendChild(tr2);
        });
        stable2.appendChild(th2);
        stable2.appendChild(tb2);
        nodes.swaps.appendChild(scrollWrap(stable2));
        nodes.swaps.appendChild(el("p", "hint", stable
          ? "Top swaps that improve the selected objective. Apply one by editing section 1, or press Find best allocation for a full respec."
          : "No single-point swap improves the selected objective from here."));
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* actions                                                          */

  function update() {
    if (!AD) return;
    var run = AD.simulateRun(state.skills, simOpts());
    renderPointsNote(run);
    renderSummary(run);
    renderFragments(run);
    renderPlan(run);
    renderNextPoint();
    saveState();
  }

  function commitPoint(id) {
    if (!AD || state.skills[id] >= AD.capFor(id, state.lump)) return;
    pushUndo(null);
    state.skills[id] += 1;
    state.totalPoints = Math.max(state.totalPoints, AD.pointsSpent(state.skills, state.lump));
    lastChange = AD.SKILL_BY_ID[id].name + " is now " + state.skills[id];
    lastPlan = null;
    syncInputs();
    update();
  }

  function undoChange() {
    var a = undoStack.pop();
    if (!a) return;
    state.skills = a.skills;
    if (a.lump) state.lump = a.lump;
    state.totalPoints = a.totalPoints;
    lastChange = a.label;
    lastPlan = null;
    syncInputs();
    update();
  }

  function applyPlan() {
    if (!lastPlan) return;
    pushUndo("Applied recommended allocation");
    state.skills = AD.cloneSkills(lastPlan.skills, state.lump);
    lastChange = "Applied the recommended allocation (" + skillLine(state.skills) + ")";
    lastPlan = null;
    syncInputs();
    update();
  }

  function findBest() {
    if (!AD) return;
    lastPlan = AD.optimizeAllocation(state.totalPoints, simOpts({ objective: objective() }));
    lastChange = "Best allocation for " + objectiveLabel(objective()) + " computed";
    update();
  }

  function resetBuild() {
    pushUndo("Reset build");
    state.skills = AD.normalizeSkills(null);
    lastPlan = null;
    lastChange = "Build reset to zero skill points";
    syncInputs();
    update();
  }

  function resetAll() {
    undoStack = [];
    lastPlan = null;
    lastChange = null;
    pendingImport = null;
    if (nodes.importReview) nodes.importReview.innerHTML = "";
    if (nodes.importStatus) nodes.importStatus.textContent = "";
    state.skills = AD ? AD.normalizeSkills(null) : {};
    state.lump = AD ? AD.defaultLump() : {};
    state.totalPoints = 0;
    state.stageCap = 150;
    state.objectiveType = "deepest";
    state.objectiveRarity = "mythic";
    clearSaved();
    syncInputs();
    update();
  }

  function bindControls() {
    if (nodes.capBonus) {
      nodes.capBonus.addEventListener("change", function () {
        var on = !!nodes.capBonus.checked;
        pushUndo(on ? "Stat caps +5 on" : "Stat caps +5 off");
        state.lump.statCapBonus = on ? 5 : 0;
        // Unticking lowers the caps: clamp any skill above its new cap.
        state.skills = AD.normalizeSkills(state.skills, state.lump);
        lastPlan = null;
        lastChange = on
          ? "All stat caps +5 turned on"
          : "All stat caps +5 turned off (skills above the base caps were lowered)";
        syncInputs();
        update();
      });
    }
    if (nodes.totalPoints) {
      nodes.totalPoints.addEventListener("input", function () {
        var v = parseInt(nodes.totalPoints.value, 10);
        state.totalPoints = isFinite(v) ? Math.max(0, Math.min(200, v)) : 0;
        lastPlan = null;
        update();
      });
    }
    if (nodes.stageCap) {
      nodes.stageCap.addEventListener("input", function () {
        var v = parseInt(nodes.stageCap.value, 10);
        state.stageCap = isFinite(v) ? Math.max(1, Math.min(500, v)) : 150;
        lastPlan = null;
        update();
      });
    }
    if (nodes.objDeepest) {
      nodes.objDeepest.addEventListener("change", function () {
        if (nodes.objDeepest.checked) { state.objectiveType = "deepest"; lastPlan = null; update(); }
      });
    }
    if (nodes.objFragments) {
      nodes.objFragments.addEventListener("change", function () {
        if (nodes.objFragments.checked) { state.objectiveType = "fragments"; lastPlan = null; update(); }
      });
    }
    if (nodes.objRarity) {
      nodes.objRarity.addEventListener("change", function () {
        state.objectiveRarity = nodes.objRarity.value;
        lastPlan = null;
        update();
      });
    }
    if (nodes.optimize) nodes.optimize.addEventListener("click", findBest);
    if (nodes.planApply) nodes.planApply.addEventListener("click", applyPlan);
    if (nodes.undo) nodes.undo.addEventListener("click", undoChange);
    if (nodes.resetBuild) nodes.resetBuild.addEventListener("click", resetBuild);
    bindImportControls();
  }

  /* ---------------------------------------------------------------- */
  /* screenshot import (in-browser OCR, review before applying)       */

  function setImportStatus(text) {
    if (nodes.importStatus) nodes.importStatus.textContent = text || "";
  }

  function loadTesseract() {
    if (global.Tesseract) return Promise.resolve(global.Tesseract);
    if (tesseractPromise) return tesseractPromise;
    tesseractPromise = new Promise(function (resolve, reject) {
      var script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.0.5/dist/tesseract.min.js";
      script.onload = function () {
        if (global.Tesseract) resolve(global.Tesseract);
        else reject(new Error("OCR library loaded but did not initialise"));
      };
      script.onerror = function () {
        tesseractPromise = null;
        reject(new Error("OCR library failed to load - check your connection, or enter values manually"));
      };
      document.head.appendChild(script);
    });
    return tesseractPromise;
  }

  // Game screenshots are light text on dark panels, which Tesseract
  // often refuses to read at all. Upscale + grayscale, optionally
  // inverted to dark-on-light, and OCR tries several variants, keeping
  // whichever parse recognises the most stats.
  function imageToCanvas(blob, invert) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var scale = Math.max(1, Math.min(4, 2600 / Math.max(1, img.naturalWidth)));
        var canvas = document.createElement("canvas");
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        var ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        try {
          var data = ctx.getImageData(0, 0, canvas.width, canvas.height);
          var px = data.data;
          for (var i = 0; i < px.length; i += 4) {
            var lum = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
            if (invert) lum = 255 - lum;
            px[i] = lum; px[i + 1] = lum; px[i + 2] = lum;
          }
          ctx.putImageData(data, 0, 0);
        } catch (e) { /* keep the colour image */ }
        URL.revokeObjectURL(url);
        resolve(canvas);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("That file is not a readable image"));
      };
      img.src = url;
    });
  }

  function ocrImage(blob) {
    if (!AD || !blob) return Promise.resolve(null);
    setImportStatus("Reading screenshot in your browser (nothing is uploaded)...");
    var variants = [
      { invert: true, psm: "6", label: "inverted, block" },
      { invert: false, psm: "6", label: "plain, block" },
      { invert: true, psm: "11", label: "inverted, sparse" },
      { invert: false, psm: "3", label: "plain, auto" }
    ];
    var best = null;
    var bestText = "";

    function attempt(T, index) {
      if (index >= variants.length) return Promise.resolve(best);
      var v = variants[index];
      setImportStatus("Reading screenshot (" + v.label + ")... " +
        (index + 1) + "/" + variants.length);
      return imageToCanvas(blob, v.invert).then(function (canvas) {
        return T.recognize(canvas, "eng", {
          tessedit_pageseg_mode: v.psm,
          logger: function (m) {
            if (m && m.status === "recognizing text" && isFinite(m.progress)) {
              setImportStatus("Reading screenshot (" + v.label + ")... " +
                Math.round(m.progress * 100) + "%");
            }
          }
        });
      }).then(function (result) {
        var text = result && result.data && result.data.text ? result.data.text : "";
        var parsed = AD.parseArchScreenshotText(text, state.skills, state.lump);
        if (!best || parsed.recognized.length > best.recognized.length) {
          best = parsed;
          bestText = text;
        }
        if (best.recognized.length >= 15) return best;
        return attempt(T, index + 1);
      }).catch(function () {
        return attempt(T, index + 1);
      });
    }

    return loadTesseract().then(function (T) {
      return attempt(T, 0);
    }).then(function (parsed) {
      if (!parsed) {
        setImportStatus("Screenshot import failed. You can enter the lump bonuses by hand below.");
        return null;
      }
      parsed.rawText = bestText;
      pendingImport = parsed;
      renderImportReview();
      if (parsed.recognized.length === 0) {
        setImportStatus("No arch stats recognised in that image. Best results come from a cropped, " +
          "full-resolution screenshot of just the stats popup - zoom into the popup in your gallery (or " +
          "crop the screenshot) and try again. The raw OCR text is shown in the review for diagnosis.");
      } else {
        setImportStatus("Recognised " + parsed.recognized.length + " stats. Review below before applying.");
      }
      return parsed;
    }).catch(function (err) {
      setImportStatus("Screenshot import failed: " + (err && err.message ? err.message : err) +
        ". You can enter the lump bonuses by hand below.");
      return null;
    });
  }

  // Parse OCR text (or pasted stats text) against the current skills and
  // show the review table. Returns the parsed model, or null.
  function importFromText(text) {
    if (!AD || typeof text !== "string" || !text.trim()) return null;
    pendingImport = AD.parseArchScreenshotText(text, state.skills, state.lump);
    renderImportReview();
    return pendingImport;
  }

  function renderImportReview() {
    if (!nodes.importReview) return;
    nodes.importReview.innerHTML = "";
    if (!pendingImport) return;

    var parsed = pendingImport;
    nodes.importReview.appendChild(el("h3", null, "Review screenshot import"));
    nodes.importReview.appendChild(el("p", "hint",
      "Converted from the popup totals using your section 1 skills (" + skillLine(state.skills) +
      "). Fields not in the screenshot keep their current values. Correct your skills first " +
      "if they do not match the screenshot."));

    parsed.warnings.forEach(function (w) {
      nodes.importReview.appendChild(el("p", "goal-warning", w));
    });

    if (parsed.totalPoints !== null) {
      nodes.importReview.appendChild(el("p", null,
        "Archaeology level suggests " + parsed.totalPoints + " total skill points" +
        (parsed.totalPoints === state.totalPoints ? " (already set)." : " (currently " + state.totalPoints + ").")));
    }

    var table = el("table", "results-table");
    var thead = el("thead");
    var hr = el("tr");
    ["Popup stat", "Screenshot total", "Lump fields"].forEach(function (t) { hr.appendChild(el("th", null, t)); });
    thead.appendChild(hr);
    var tbody = el("tbody");
    parsed.recognized.forEach(function (row) {
      var tr = el("tr");
      if (row.negative) tr.className = "blocked";
      tr.appendChild(el("td", "name", row.label));
      tr.appendChild(el("td", "num", fmt(row.total)));
      var fieldsText = row.lumpFields.map(function (f) {
        return f.field + " = " + fmt(f.value) + (f.note ? " (" + f.note + ")" : "");
      }).join("; ");
      tr.appendChild(el("td", "effect", fieldsText + (row.note ? " " + row.note : "")));
      tbody.appendChild(tr);
    });
    table.appendChild(thead);
    table.appendChild(tbody);
    nodes.importReview.appendChild(scrollWrap(table));

    if (parsed.unreliable && parsed.unreliable.length) {
      nodes.importReview.appendChild(el("p", "hint",
        "Not imported (unreadable/implausible OCR value - enter by hand): " +
        parsed.unreliable.map(function (r) {
          return r.label + (r.total === null ? "" : " (read as " + fmt(r.total) + ")");
        }).join(", ") + "."));
    }
    if (parsed.ignored.length) {
      nodes.importReview.appendChild(el("p", "hint",
        "Not imported (not lump bonuses): " + parsed.ignored.map(function (r) { return r.label; }).join(", ") + "."));
    }
    if (parsed.unrecognized.length) {
      nodes.importReview.appendChild(el("p", "hint",
        "Unrecognised lines: " + parsed.unrecognized.join(" | ")));
    }

    if (parsed.rawText) {
      var details = el("details");
      var summary = el("summary", null, "Raw OCR text (for diagnosis)");
      details.appendChild(summary);
      var pre = el("pre", "hint", parsed.rawText.trim() || "(OCR returned no text)");
      pre.style.whiteSpace = "pre-wrap";
      pre.style.wordBreak = "break-word";
      details.appendChild(pre);
      nodes.importReview.appendChild(details);
    }

    var actions = el("div", "snow-options");
    var apply = el("button", null, "Apply import");
    apply.type = "button";
    apply.disabled = parsed.recognized.length === 0;
    apply.addEventListener("click", applyImport);
    var cancel = el("button", "ghost", "Cancel");
    cancel.type = "button";
    cancel.addEventListener("click", cancelImport);
    actions.appendChild(apply);
    actions.appendChild(cancel);
    nodes.importReview.appendChild(actions);
  }

  function applyImport() {
    if (!pendingImport || !AD) return;
    pushUndo("Imported lump bonuses from a screenshot");
    state.lump = AD.normalizeLump(pendingImport.lump);
    if (pendingImport.totalPoints !== null) state.totalPoints = pendingImport.totalPoints;
    lastChange = "Imported lump bonuses from a screenshot (" +
      pendingImport.recognized.length + " stats recognised)";
    pendingImport = null;
    if (nodes.importReview) nodes.importReview.innerHTML = "";
    setImportStatus("Imported. Derived totals now replay your screenshot at your current skills.");
    syncInputs();
    update();
  }

  function cancelImport() {
    pendingImport = null;
    if (nodes.importReview) nodes.importReview.innerHTML = "";
    setImportStatus("Screenshot import cancelled - nothing changed.");
  }

  function bindImportControls() {
    if (nodes.importFile) {
      nodes.importFile.addEventListener("change", function () {
        var file = nodes.importFile.files && nodes.importFile.files[0];
        if (file) ocrImage(file);
        nodes.importFile.value = "";
      });
    }
    if (nodes.importPaste) {
      nodes.importPaste.addEventListener("click", function () {
        if (typeof navigator === "undefined" || !navigator.clipboard || !navigator.clipboard.read) {
          setImportStatus("Clipboard image reading is unavailable here - use the file picker, or copy the image and press Ctrl+V on this page.");
          return;
        }
        navigator.clipboard.read().then(function (items) {
          for (var i = 0; i < items.length; i++) {
            var types = items[i].types || [];
            var type = types.filter(function (t) { return t.indexOf("image/") === 0; })[0];
            if (type) return items[i].getType(type).then(ocrImage);
          }
          setImportStatus("No image found on the clipboard. Copy a screenshot first, then try again.");
          return null;
        }).catch(function () {
          setImportStatus("Clipboard image reading was denied - use the file picker, or copy the image and press Ctrl+V on this page.");
        });
      });
    }
    if (nodes.importDrop) {
      nodes.importDrop.addEventListener("dragover", function (e) { if (e.preventDefault) e.preventDefault(); });
      nodes.importDrop.addEventListener("drop", function (e) {
        if (e.preventDefault) e.preventDefault();
        var file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (file) ocrImage(file);
      });
    }
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("paste", function (e) {
        var view = document.getElementById("view-arch");
        if (!view || view.hidden !== false) return;
        var items = e.clipboardData && e.clipboardData.items;
        if (!items) return;
        for (var i = 0; i < items.length; i++) {
          if (items[i].type && items[i].type.indexOf("image/") === 0) {
            var file = items[i].getAsFile();
            if (file) ocrImage(file);
            break;
          }
        }
      });
    }
  }

  /* ---------------------------------------------------------------- */
  /* init                                                             */

  function cacheNodes() {
    nodes.skills = document.getElementById("arch-skills");
    nodes.lump = document.getElementById("arch-lump");
    nodes.totalPoints = document.getElementById("arch-total-points");
    nodes.stageCap = document.getElementById("arch-stage-cap");
    nodes.pointsNote = document.getElementById("arch-points-note");
    nodes.resetBuild = document.getElementById("arch-reset-build");
    nodes.capBonus = document.getElementById("arch-cap-bonus");
    nodes.cards = document.getElementById("arch-cards");
    nodes.summary = document.getElementById("arch-summary");
    nodes.fragments = document.getElementById("arch-fragments");
    nodes.objDeepest = document.getElementById("arch-obj-deepest");
    nodes.objFragments = document.getElementById("arch-obj-fragments");
    nodes.objRarity = document.getElementById("arch-obj-rarity");
    nodes.optimize = document.getElementById("arch-optimize");
    nodes.plan = document.getElementById("arch-plan");
    nodes.planApply = document.getElementById("arch-apply-plan");
    nodes.undo = document.getElementById("arch-undo");
    nodes.lastChange = document.getElementById("arch-last-change");
    nodes.nextPoint = document.getElementById("arch-next");
    nodes.swaps = document.getElementById("arch-swaps");
    nodes.accountStatus = document.getElementById("arch-account-status");
    nodes.accountNote = document.getElementById("arch-account-note");
    nodes.importFile = document.getElementById("arch-import-file");
    nodes.importPaste = document.getElementById("arch-import-paste");
    nodes.importDrop = document.getElementById("arch-import-drop");
    nodes.importStatus = document.getElementById("arch-import-status");
    nodes.importReview = document.getElementById("arch-import-review");
  }

  function init() {
    if (!AD) return;
    cacheNodes();
    if (!nodes.skills || !nodes.summary) return;

    loadSaved();
    renderSkillInputs();
    renderCardInputs();
    renderLumpInputs();
    bindControls();
    syncInputs();

    if (nodes.accountStatus) {
      nodes.accountStatus.textContent =
        "Manual archaeology entry. ExportStats does not record arch level, skills, upgrades or fragments.";
    }
    if (nodes.accountNote) {
      nodes.accountNote.textContent = getStorage()
        ? "Arch build is manual and stays in this browser."
        : "This browser is blocking local storage, so the build will not be remembered.";
    }

    update();
  }

  global.ArchTool = {
    init: init,
    resetAll: resetAll,
    importFromText: importFromText,
    getState: function () {
      return {
        skills: AD ? AD.cloneSkills(state.skills, state.lump) : {},
        lump: AD ? AD.normalizeLump(state.lump) : {},
        totalPoints: state.totalPoints,
        stageCap: state.stageCap,
        objectiveType: state.objectiveType,
        objectiveRarity: state.objectiveRarity,
        undo: undoStack.length,
        hasPlan: !!lastPlan,
        hasPendingImport: !!pendingImport
      };
    }
  };
})(typeof window !== "undefined" ? window : globalThis);
