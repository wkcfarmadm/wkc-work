/* WKC Management Dashboard.
   Home: work progress per work type and per plot (green = on target, red = behind).
   Also: correct records (with history), workers, phones & worker passcode, home settings (progress boxes + their KPI rules).
   Login: admin passcode of the WKC QR system. Data: Supabase dash_* functions. */
(function () {
  'use strict';
  var cfg = window.WKC_CONFIG || {};
  var API = (cfg.SUPABASE_URL || '').replace(/\/+$/, '') + '/rest/v1/rpc/';
  var KEY = cfg.SUPABASE_ANON_KEY || '';
  var TK = 'wkc_dash_token';
  var app = document.getElementById('app');
  var D = null, tab = 'home', token = recall();
  var KNOWN_TYPES = ['buah batang buang', 'daun buang', 'Anak tanam', 'pokok masuk'];

  /* ---------- helpers ---------- */
  function recall() { try { return localStorage.getItem(TK); } catch (e) { return null; } }
  function remember(v) { try { if (v) localStorage.setItem(TK, v); else localStorage.removeItem(TK); } catch (e) {} }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ts(v) { return typeof v === 'number' ? v : Date.parse(v); }
  var TZ = 8 * 3600000, HR = 3600000, DAY = 24 * HR;   // farm time UTC+8
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  function farm(v) { return new Date(ts(v) + TZ); }   // read with getUTC*
  function dayStart(v) { return Math.floor((ts(v) + TZ) / DAY) * DAY - TZ; }
  function dayKey(v) { var d = farm(dayStart(v)); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function fDate(v) { var d = farm(v); return d.getUTCDate() + ' ' + MON[d.getUTCMonth()]; }
  function fDay(v) { var d = farm(v); return WD[d.getUTCDay()] + ' ' + d.getUTCDate() + '/' + (d.getUTCMonth() + 1); }
  function fTime(v) { var d = farm(v); return pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()); }
  function fDT(v) { return fDate(v) + ' ' + fTime(v); }
  function fNum(n) { return (Math.round(Number(n) || 0)).toLocaleString('en-US'); }
  function fDur(ms) { if (!(ms > 0)) ms = 0; var m = Math.round(ms / 60000); return Math.floor(m / 60) + 'h ' + pad(m % 60) + 'm'; }
  function toInput(v) { return v ? new Date(ts(v) + TZ).toISOString().slice(0, 16) : ''; }
  function fromInput(v) { return v ? new Date(Date.parse(v + ':00+08:00')).toISOString() : null; }
  function natural(a, b) { return (a.sort || 0) - (b.sort || 0) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }); }
  function toast(m) { var t = document.getElementById('toast'); t.textContent = m; t.className = 'toast show'; clearTimeout(t._h); t._h = setTimeout(function () { t.className = 'toast'; }, 3000); }
  function uid() { return crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, function () { return (Math.random() * 16 | 0).toString(16); }); }
  // Same rule as the worker app and the database: lunch 13:00-13:30 and time after 19:00 are not counted.
  function workMs(s, e) {
    s = ts(s); e = ts(e); if (!(e > s)) return 0;
    var n = 0;
    for (var d = dayStart(s); d < e; d += DAY) n += Math.max(0, Math.min(e, d + 19 * HR) - Math.max(s, d)) - Math.max(0, Math.min(e, d + 13.5 * HR) - Math.max(s, d + 13 * HR));
    return n;
  }

  function rpc(fn, args) {
    return fetch(API + fn, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || ('Server ' + r.status)); return j; }); })
      .then(function (j) {
        if (j && j.error === 'token') { remember(null); token = null; screenLogin(); throw new Error('Please log in again'); }
        if (j && j.error) throw new Error({ wrong: 'Wrong passcode', locked: 'Too many wrong tries. Locked for 10 minutes.', nopass: 'No admin passcode set in the QR system' }[j.error] || j.error);
        return j;
      });
  }
  function load() {
    return rpc('dash_load', { p_token: token, p_days: 365 }).then(function (d) { D = d; index(); return d; });
  }

  /* ---------- lookups ---------- */
  var plotById = {}, tableById = {}, workerById = {}, order = {}, ordered = [];
  function index() {
    plotById = {}; tableById = {}; workerById = {}; order = {};
    D.plots.forEach(function (p) { plotById[p.id] = p; });
    D.tables.forEach(function (t) { tableById[t.id] = t; });
    D.workers.forEach(function (w) { workerById[w.id] = w; });
    // One farm-wide order of tables: area -> plot -> table. A scan from table A to table B covers every table in between.
    function plotKey(p) { var a = p.parent_id ? plotById[p.parent_id] : null; return [a ? a : p, a ? p : null]; }
    ordered = D.tables.filter(function (t) { return t.active && plotById[t.plot_id]; }).sort(function (x, y) {
      var px = plotKey(plotById[x.plot_id]), py = plotKey(plotById[y.plot_id]);
      return natural(px[0], py[0]) || (px[1] && py[1] ? natural(px[1], py[1]) : 0) || natural(plotById[x.plot_id], plotById[y.plot_id]) || natural(x, y);
    });
    ordered.forEach(function (t, i) { order[t.id] = i; });
  }
  function wName(id) { return workerById[id] ? workerById[id].name : '(?)'; }
  function wNames(ids) { return (ids || []).map(wName).join(', '); }
  function plotName(id) { return plotById[id] ? plotById[id].name : '?'; }
  function plotTables(pid) { return ordered.filter(function (t) { return t.plot_id === pid; }); }
  function plotTotal(pid) { return plotTables(pid).reduce(function (s, t) { return s + (Number(t.capacity) || 0); }, 0); }
  function plotsWithTables() { return D.plots.filter(function (p) { return p.active && plotTables(p.id).length; }).sort(function (a, b) { return order[plotTables(a.id)[0].id] - order[plotTables(b.id)[0].id]; }); }
  function periodsOf(jid) { return D.periods.filter(function (p) { return p.job_id === jid; }).sort(function (a, b) { return ts(a.start_at) - ts(b.start_at); }); }

  /* ---------- progress calculation ---------- */
  // Every period becomes an "event": the tables it covered (start table .. end table) and when.
  function events(workType) {
    var jobs = {}; D.jobs.forEach(function (j) { if (j.work_type === workType) jobs[j.id] = j; });
    var out = [];
    Object.keys(jobs).forEach(function (jid) {
      var prevEnd = null;
      periodsOf(jid).forEach(function (p) {
        var a = order[p.start_table_id], b = order[p.end_at ? p.end_table_id : p.start_table_id];
        if (a == null && b == null) { prevEnd = p.end_table_id; return; }
        if (a == null) a = b; if (b == null) b = a;
        var lo = Math.min(a, b), hi = Math.max(a, b), tables = [];
        for (var i = lo; i <= hi; i++) tables.push(ordered[i]);
        // the table where the last period ended is not counted twice
        if (prevEnd && p.start_table_id === prevEnd) tables = tables.filter(function (t) { return t.id !== prevEnd; });
        var last = ordered[b];
        out.push({ p: p, at: ts(p.end_at || p.start_at), tables: tables, last: last,
          plants: tables.reduce(function (s, t) { return s + (Number(t.capacity) || 0); }, 0) });
        prevEnd = p.end_at ? p.end_table_id : null;
      });
    });
    return out.sort(function (x, y) { return x.at - y.at; });
  }
  function tilePlots(tile) {
    var all = plotsWithTables();
    return tile.plot_ids && tile.plot_ids.length ? all.filter(function (p) { return tile.plot_ids.indexOf(p.id) >= 0; }) : all;
  }
  // Rounds per plot: a round starts at the first table done and ends when every table of the plot is done.
  function plotRounds(pid, evs) {
    var need = plotTables(pid).map(function (t) { return t.id; }), cur = null, done = [];
    evs.forEach(function (e) {
      var mine = e.tables.filter(function (t) { return t.plot_id === pid; });
      if (!mine.length) return;
      if (!cur) cur = { start: ts(e.p.start_at), covered: {}, days: {}, lastTable: null };
      var dk = dayKey(e.at), dl = cur.days[dk] = cur.days[dk] || { plants: 0, reached: null, workers: {} };
      mine.forEach(function (t) { if (!cur.covered[t.id]) { cur.covered[t.id] = 1; dl.plants += Number(t.capacity) || 0; } });
      var reached = e.last && e.last.plot_id === pid ? e.last : mine[mine.length - 1];
      cur.lastTable = reached; dl.reached = reached;
      (e.p.worker_ids || []).forEach(function (w) { dl.workers[w] = 1; });
      if (need.every(function (id) { return cur.covered[id]; })) { cur.end = e.at; done.push(cur); cur = null; }
    });
    return { current: cur, done: done };
  }
  function windowStart(unit, now) {
    var d0 = dayStart(now), wd = farm(d0).getUTCDay();
    if (unit === 'week') return d0 - ((wd + 6) % 7) * DAY;          // Monday
    if (unit === 'month') { var f = farm(d0); return Date.UTC(f.getUTCFullYear(), f.getUTCMonth(), 1) - TZ; }
    return d0;                                                       // day / hour: today
  }
  var UNIT = { hour: 'Today (per hour)', day: 'Today', week: 'This week', month: 'This month' };
  var UNIT_TXT = { hour: 'per person per hour', day: 'per person per day', week: 'per person per week', month: 'per person per month' };
  function kpi(tile, evs, now) {
    var from = windowStart(tile.kpi_unit, now), plots = tilePlots(tile).map(function (p) { return p.id; });
    var inWin = evs.filter(function (e) { return e.at >= from && e.at <= now; });
    var done = 0;
    inWin.forEach(function (e) { e.tables.forEach(function (t) { if (plots.indexOf(t.plot_id) >= 0) done += Number(t.capacity) || 0; }); });
    var people = {}, personHours = 0, unnamed = 0, personDays = {};
    D.periods.forEach(function (p) {
      var j = D.jobs.find(function (x) { return x.id === p.job_id; });
      if (!j || j.work_type !== tile.work_type) return;
      var s = Math.max(ts(p.start_at), from), e = Math.min(p.end_at ? ts(p.end_at) : now, now);
      if (e <= s) return;
      if (!(p.worker_ids || []).length) { unnamed++; return; }
      p.worker_ids.forEach(function (w) { people[w] = 1; personDays[w + dayKey(s)] = 1; });
      personHours += workMs(s, e) / HR * p.worker_ids.length;
    });
    var persons = tile.kpi_unit === 'hour' ? personHours : tile.kpi_unit === 'day' ? Object.keys(personDays).length : Object.keys(people).length;
    var target = (Number(tile.target_per_person) || 0) * persons;
    var pct = target ? done / target * 100 : 0;
    var color = !target ? 'grey' : pct >= (Number(tile.green_pct) || 100) ? 'green' : 'red';
    return { done: done, target: target, persons: persons, people: Object.keys(people).length, pct: pct, color: color, unnamed: unnamed, from: from };
  }
  function pace(tile, cur, total, now) {
    if (!cur) return { color: 'grey', expected: 0 };
    var donePct = total ? Object.keys(cur.covered).reduce(function (s, id) { return s + (Number(tableById[id].capacity) || 0); }, 0) / total * 100 : 0;
    if (!tile.round_days) return { color: 'grey', expected: 0, donePct: donePct };
    var days = Math.floor((dayStart(now) - dayStart(cur.start)) / DAY) + 1;
    var expected = Math.min(100, days / tile.round_days * 100);
    return { color: donePct >= expected * (Number(tile.green_pct) || 100) / 100 ? 'green' : 'red', expected: expected, donePct: donePct, days: days };
  }
  function roundDays(r) { return Math.floor((dayStart(r.end) - dayStart(r.start)) / DAY) + 1; }
  function lastRoundText(done) {
    if (!done.length) return '<span class="muted">–</span>';
    var r = done[done.length - 1], recent = done.slice(-3);
    var avg = recent.reduce(function (s, x) { return s + roundDays(x); }, 0) / recent.length;
    return '<b>' + fDay(r.end) + '</b><div class="muted">took ' + roundDays(r) + ' day' + (roundDays(r) > 1 ? 's' : '') + ' (' + fDate(r.start) + ' → ' + fDate(r.end) + ')' +
      (done.length > 1 ? ' · avg ' + avg.toFixed(1) + ' days (last ' + recent.length + ')' : '') + '</div>';
  }
  function bar(pct, color, mark, label) {
    return '<div class="bar ' + color + '"><span style="width:' + Math.max(0, Math.min(100, pct)).toFixed(1) + '%"></span>' +
      (mark != null ? '<i style="left:' + Math.min(100, mark).toFixed(1) + '%" title="where it should be today"></i>' : '') +
      '<em>' + esc(label != null ? label : Math.round(pct) + '%') + '</em></div>';
  }

  /* ---------- layout ---------- */
  var TABS = [['home', '🏠 Progress'], ['records', '📝 Records'], ['workers', '👷 Workers'], ['phones', '📱 Phones & passcode'], ['settings', '⚙ Home settings']];
  function nav() {
    document.getElementById('tabs').innerHTML = token ? TABS.map(function (t) { return '<button data-tab="' + t[0] + '" class="' + (tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>'; }).join('') : '';
    document.getElementById('who').innerHTML = token ? '<button id="logout">Log out</button>' : '';
    document.querySelectorAll('[data-tab]').forEach(function (b) { b.onclick = function () { tab = b.getAttribute('data-tab'); edit = null; show(); }; });
    var lo = document.getElementById('logout');
    if (lo) lo.onclick = function () { rpc('dash_logout', { p_token: token }).catch(function () {}); remember(null); token = null; screenLogin(); };
  }
  function show() {
    nav();
    var f = { home: tabHome, records: tabRecords, workers: tabWorkers, phones: tabPhones, settings: tabSettings }[tab];
    var y = window.scrollY; f(); window.scrollTo(0, y);
  }
  function reload(msg) { return load().then(function () { if (msg) toast(msg); show(); }); }
  function fail(e) { toast(e.message || String(e)); }

  function screenLogin() {
    nav();
    app.innerHTML = '<div class="login card"><h1>Management Dashboard</h1><p class="muted">Enter the <b>admin passcode</b> (same as the WKC QR system).</p>' +
      '<input id="pc" type="password" inputmode="numeric" autocomplete="off"><button class="btn primary big" id="ok">Log in</button></div>';
    var pc = document.getElementById('pc'); pc.focus();
    function go() {
      if (!pc.value) return;
      rpc('dash_login', { p_code: pc.value, p_name: navigator.userAgent.slice(0, 70) }).then(function (j) {
        token = j.token; remember(token); tab = 'home'; return reload();
      }).catch(function (e) { pc.value = ''; fail(e); });
    }
    document.getElementById('ok').onclick = go; pc.onkeydown = function (e) { if (e.key === 'Enter') go(); };
  }

  /* ---------- HOME: progress ---------- */
  var openPlot = null;
  function tabHome() {
    var now = Date.now(), tiles = D.tiles.filter(function (t) { return t.active; });
    var running = D.periods.filter(function (p) { return !p.end_at; });
    app.innerHTML = '<div class="row" style="justify-content:space-between"><h1>Work progress</h1><span class="muted">Updated ' + fTime(now) + ' · <button class="btn" id="rf">↻ Refresh</button></span></div>' +
      (tiles.length ? '' : '<div class="warn">No progress boxes yet. Add one in ⚙ Home settings.</div>') +
      tiles.map(function (tile) {
        var evs = events(tile.work_type), k = kpi(tile, evs, now), plots = tilePlots(tile);
        var grand = 0, grandDone = 0;
        var rows = plots.map(function (p) {
          var total = plotTotal(p.id), r = plotRounds(p.id, evs), cur = r.current, last = r.done[r.done.length - 1], pc = pace(tile, cur, total, now);
          grand += total;
          var left = cur ? plotTables(p.id).filter(function (t) { return !cur.covered[t.id]; }).length : last ? 0 : plotTables(p.id).length;
          var doneCap = cur ? Math.round(pc.donePct * total / 100) : last ? total : 0; grandDone += doneCap;
          var status = cur ? bar(pc.donePct, pc.color, tile.round_days ? pc.expected : null, Math.round(pc.donePct) + '%')
            : last ? '<span class="pill green">✔ Done – waiting for next round</span>' : '<span class="pill grey">Not started</span>';
          var open = openPlot === tile.id + p.id;
          return '<tr class="click" data-plot="' + tile.id + p.id + '"><td><span class="dot ' + (cur ? pc.color : last ? 'green' : 'grey') + '"></span><b>' + esc(p.name) + '</b></td>' +
            '<td>' + (cur ? fDay(cur.start) + (tile.round_days ? ' <span class="muted">(day ' + pc.days + ' of ' + tile.round_days + ')</span>' : '') : '–') + '</td>' +
            '<td>' + (cur && cur.lastTable ? esc(cur.lastTable.name) : '–') + '</td>' +
            '<td class="num">' + left + ' / ' + plotTables(p.id).length + '</td>' +
            '<td class="num hide-sm">' + fNum(doneCap) + ' / ' + fNum(total) + '</td><td>' + lastRoundText(r.done) + '</td><td style="min-width:180px">' + status + '</td></tr>' +
            (open ? '<tr class="edit"><td colspan="7">' + plotLog(cur, r.done) + '</td></tr>' : '');
        }).join('');
        return '<div class="card"><div class="row" style="justify-content:space-between"><h2>' + esc(tile.title) + '</h2><span class="pill ' + k.color + '">' +
          (k.color === 'green' ? 'ON TARGET' : k.color === 'red' ? 'BEHIND' : 'NO TARGET YET') + '</span></div>' +
          '<div class="kpi"><div><span class="muted">' + UNIT[tile.kpi_unit] + ' (from ' + fDay(k.from) + ')</span><b class="big">' + fNum(k.done) + ' plants</b>' +
          '<span class="muted">Target ' + fNum(k.target) + ' = ' + fNum(tile.target_per_person) + ' ' + UNIT_TXT[tile.kpi_unit] + ' × ' +
          (tile.kpi_unit === 'hour' ? k.persons.toFixed(1) + ' person-hours' : tile.kpi_unit === 'day' ? k.persons + ' person-days' : k.persons + ' workers') +
          ' · green at ' + tile.green_pct + '%</span>' + (k.unnamed ? '<div class="muted">⏳ ' + k.unnamed + ' period(s) without names yet (not in target)</div>' : '') + '</div>' +
          '<div>' + bar(k.pct, k.color, null, k.target ? Math.round(k.pct) + '% of target' : 'set a target in ⚙ Home settings') + '</div></div>' +
          '<div class="muted" style="margin:6px 0">All plots (finished plots count as done until their next round starts): ' + fNum(grandDone) + ' / ' + fNum(grand) + ' plants</div>' +
          bar(grand ? grandDone / grand * 100 : 0, 'grey', null) +
          '<table class="list" style="margin-top:10px"><tr><th>Plot</th><th>Round started</th><th>Now at</th><th class="num">Tables left</th><th class="num hide-sm">Plants done</th><th>Last finished</th><th>Progress</th></tr>' + rows + '</table>' +
          '<p class="muted">Tap a plot to see where the work reached each day. The black line in a bar = where it should be today (' + tile.round_days + ' days per round).</p></div>';
      }).join('') +
      '<div class="card"><h2>Working now</h2>' + (running.length ? '<table class="list"><tr><th>Work</th><th>Since</th><th>Started at</th></tr>' + running.map(function (p) {
        return '<tr><td>' + esc(p.work_type) + '</td><td>' + fDT(p.start_at) + '</td><td>' + esc(p.start_label) + '</td></tr>';
      }).join('') + '</table>' : '<p class="muted">Nobody is scanned in right now.</p>') + '</div>';
    document.getElementById('rf').onclick = function () { reload('Updated').catch(fail); };
    app.querySelectorAll('[data-plot]').forEach(function (r) { r.onclick = function () { var k = r.getAttribute('data-plot'); openPlot = openPlot === k ? null : k; show(); }; });
  }
  function plotLog(cur, done) {
    var h = '';
    if (cur) {
      h += '<b>Current round – started ' + fDay(cur.start) + '</b><table class="list"><tr><th>Day</th><th>Reached</th><th class="num">Plants that day</th><th>Workers</th></tr>' +
        Object.keys(cur.days).sort().map(function (k) {
          var d = cur.days[k];
          return '<tr><td>' + fDay(Date.parse(k + 'T12:00:00+08:00')) + '</td><td>' + esc(d.reached ? d.reached.name : '') + '</td><td class="num">' + fNum(d.plants) + '</td><td>' + esc(wNames(Object.keys(d.workers))) + '</td></tr>';
        }).join('') + '</table>';
    }
    if (done.length) h += '<b>Finished rounds</b><table class="list"><tr><th>Started</th><th>Finished</th><th class="num">Days</th></tr>' +
      done.slice(-10).reverse().map(function (r) { return '<tr><td>' + fDay(r.start) + '</td><td>' + fDay(r.end) + '</td><td class="num">' + roundDays(r) + '</td></tr>'; }).join('') + '</table>';
    return h || '<p class="muted">No work recorded in this plot yet.</p>';
  }

  /* ---------- RECORDS: correct records + hours ---------- */
  var recFrom = null, recTo = null, edit = null;
  function tabRecords() {
    if (!recFrom) { recTo = dayKey(Date.now()); recFrom = dayKey(Date.now() - 6 * DAY); }
    var a = Date.parse(recFrom + 'T00:00:00+08:00'), b = Date.parse(recTo + 'T23:59:59+08:00');
    var jobs = D.jobs.filter(function (j) { return periodsOf(j.id).some(function (p) { return ts(p.start_at) >= a && ts(p.start_at) <= b; }) || (j.status === 'open' && ts(j.created_at) <= b); })
      .sort(function (x, y) { return ts(y.created_at) - ts(x.created_at); });
    var per = {}, days = [];
    for (var d = a; d <= b; d += DAY) days.push(dayKey(d));
    D.periods.forEach(function (p) {
      if (!p.end_at || ts(p.start_at) < a || ts(p.start_at) > b) return;
      (p.worker_ids || []).forEach(function (w) { var o = per[w] = per[w] || {}; var k = dayKey(p.start_at); o[k] = (o[k] || 0) + workMs(p.start_at, p.end_at); });
    });
    var ws = Object.keys(per).sort(function (x, y) { return wName(x).localeCompare(wName(y)); });
    app.innerHTML = '<h1>Records</h1><div class="row"><label>From <input type="date" id="rf" value="' + recFrom + '"></label><label>To <input type="date" id="rt" value="' + recTo + '"></label>' +
      '<button class="btn" id="csv">⬇ Hours CSV (Excel)</button></div>' +
      '<div class="card"><h2>Hours per worker</h2><p class="muted">Lunch 1:00–1:30pm and after 7pm not counted.</p>' + (ws.length ? '<div style="overflow-x:auto"><table class="list"><tr><th>Worker</th>' + days.map(function (k) { return '<th class="num">' + fDay(Date.parse(k + 'T12:00:00+08:00')) + '</th>'; }).join('') + '<th class="num">Total</th></tr>' +
        ws.map(function (w) { var t = 0; return '<tr><td><b>' + esc(wName(w)) + '</b></td>' + days.map(function (k) { t += per[w][k] || 0; return '<td class="num">' + (per[w][k] ? fDur(per[w][k]) : '–') + '</td>'; }).join('') + '<td class="num"><b>' + fDur(t) + '</b></td></tr>'; }).join('') + '</table></div>' : '<p class="muted">No finished work in these days.</p>') + '</div>' +
      '<h2>Jobs</h2>' + (jobs.length ? jobs.map(jobCard).join('') : '<p class="muted">No jobs in these days.</p>') +
      '<div class="card"><h2>Edit history</h2>' + (D.edits.length ? '<table class="list"><tr><th>When</th><th>What</th><th>Change</th><th>Note</th></tr>' + D.edits.slice(0, 100).map(editRow).join('') + '</table>' : '<p class="muted">No changes yet.</p>') + '</div>';
    document.getElementById('rf').onchange = function (e) { recFrom = e.target.value || recFrom; show(); };
    document.getElementById('rt').onchange = function (e) { recTo = e.target.value || recTo; show(); };
    document.getElementById('csv').onclick = function () {
      var lines = [['Worker'].concat(days, ['Total hours'])];
      ws.forEach(function (w) { var t = 0; lines.push([wName(w)].concat(days.map(function (k) { t += per[w][k] || 0; return per[w][k] ? (per[w][k] / HR).toFixed(2) : ''; }), [(t / HR).toFixed(2)])); });
      var csv = '﻿' + lines.map(function (r) { return r.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\r\n');
      var l = document.createElement('a'); l.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); l.download = 'worker-hours_' + recFrom + '_' + recTo + '.csv'; document.body.appendChild(l); l.click(); l.remove();
    };
    wireRecords();
  }
  function jobCard(j) {
    var ps = periodsOf(j.id), total = ps.reduce(function (s, p) { return s + workMs(p.start_at, p.end_at || Date.now()); }, 0);
    return '<div class="card"><div class="row" style="justify-content:space-between"><div><b>' + esc(j.work_type) + '</b> · ' + esc(j.start_label) + ' → ' + esc(j.end_label || (ps.length ? ps[ps.length - 1].end_label || '…' : '…')) +
      ' · <span class="pill ' + (j.status === 'finished' ? 'green' : 'run') + '">' + j.status + '</span> · job time ' + fDur(total) + '</div><div>' +
      (j.status === 'open' ? '<button class="btn" data-jfin="' + j.id + '">✔ Mark finished</button>' : '<button class="btn" data-jopen="' + j.id + '">↺ Reopen</button>') +
      '<button class="btn danger" data-jdel="' + j.id + '">Delete job</button></div></div>' +
      '<table class="list"><tr><th>Start</th><th>End</th><th>From → To</th><th class="num">Time</th><th>Workers</th><th></th></tr>' + ps.map(function (p) {
        if (edit === p.id) return '<tr class="edit"><td colspan="6">' + editForm(p) + '</td></tr>';
        return '<tr><td>' + fDT(p.start_at) + '</td><td>' + (p.end_at ? fDT(p.end_at) : '<span class="pill run">working</span>') + (p.auto ? ' <span class="pill grey">' + (p.auto === 'gap' ? 'missed day' : 'auto 7pm') + '</span>' : '') + '</td>' +
          '<td>' + esc(p.start_label) + ' → ' + esc(p.end_label || '…') + '</td><td class="num">' + fDur(workMs(p.start_at, p.end_at || Date.now())) + '</td>' +
          '<td>' + (p.worker_ids.length ? esc(wNames(p.worker_ids)) : '<span class="pill red">no names</span>') + '</td><td><button class="btn" data-edit="' + p.id + '">✎ Edit</button></td></tr>';
      }).join('') + '</table></div>';
  }
  function editForm(p) {
    return '<div class="form"><label>Start<input type="datetime-local" id="es" value="' + toInput(p.start_at) + '"></label><label>End<input type="datetime-local" id="ee" value="' + toInput(p.end_at) + '"></label>' +
      '<label>Reason (shown in history)<input id="en" placeholder="e.g. forgot to scan"></label></div><p class="muted">Workers</p><div class="chips">' +
      D.workers.slice().sort(natural).filter(function (w) { return w.active || p.worker_ids.indexOf(w.id) >= 0; }).map(function (w) {
        return '<span class="chip' + (p.worker_ids.indexOf(w.id) >= 0 ? ' on' : '') + '" data-ew="' + w.id + '">' + esc(w.name) + '</span>';
      }).join('') + '</div><div class="row" style="margin-top:10px"><button class="btn primary" data-esave="' + p.id + '">Save</button><button class="btn" id="ecancel">Cancel</button><button class="btn danger" data-pdel="' + p.id + '">Delete this period</button></div>';
  }
  function editRow(e) {
    var what = { period: 'Work period', job: 'Job', worker: 'Worker', passcode: 'Worker passcode', phone: 'Phone' }[e.kind] || e.kind, ch = '';
    var b = e.before || {}, a = e.after || {};
    if (e.kind === 'period') {
      if (a.deleted && !b.deleted) ch = 'Deleted ' + fDT(b.start_at);
      else {
        if (b.start_at !== a.start_at) ch += 'Start ' + fDT(b.start_at) + ' → ' + fDT(a.start_at) + '. ';
        if (b.end_at !== a.end_at) ch += 'End ' + (b.end_at ? fDT(b.end_at) : '–') + ' → ' + (a.end_at ? fDT(a.end_at) : '–') + '. ';
        if (JSON.stringify(b.worker_ids) !== JSON.stringify(a.worker_ids)) ch += 'Workers ' + (wNames(b.worker_ids) || '–') + ' → ' + (wNames(a.worker_ids) || '–') + '.';
      }
    } else if (e.kind === 'job') ch = a.deleted && !b.deleted ? 'Deleted job ' + (b.start_label || '') : 'Status ' + b.status + ' → ' + a.status;
    else if (e.kind === 'worker') ch = !b.name ? 'Added ' + a.name : b.name !== a.name ? 'Renamed ' + b.name + ' → ' + a.name : (a.active ? 'Activated ' : 'Deactivated ') + a.name;
    return '<tr><td>' + fDT(e.at) + '</td><td>' + what + '</td><td>' + esc(ch) + '</td><td>' + esc(e.note || '') + '</td></tr>';
  }
  function wireRecords() {
    app.querySelectorAll('[data-edit]').forEach(function (b) { b.onclick = function () { edit = b.getAttribute('data-edit'); show(); }; });
    var ec = document.getElementById('ecancel'); if (ec) ec.onclick = function () { edit = null; show(); };
    app.querySelectorAll('[data-ew]').forEach(function (c) { c.onclick = function () { c.classList.toggle('on'); }; });
    app.querySelectorAll('[data-esave]').forEach(function (b) {
      b.onclick = function () {
        var ids = Array.prototype.map.call(app.querySelectorAll('[data-ew].on'), function (c) { return c.getAttribute('data-ew'); });
        var row = { id: b.getAttribute('data-esave'), start_at: fromInput(document.getElementById('es').value), end_at: fromInput(document.getElementById('ee').value), worker_ids: ids };
        if (!row.start_at) return toast('Start time is needed');
        rpc('dash_edit_period', { p_token: token, p_row: row, p_note: document.getElementById('en').value }).then(function () { edit = null; return reload('Saved – kept in edit history'); }).catch(fail);
      };
    });
    app.querySelectorAll('[data-pdel]').forEach(function (b) {
      b.onclick = function () {
        if (!confirm('Delete this work period? (It stays in the edit history.)')) return;
        rpc('dash_edit_period', { p_token: token, p_row: { id: b.getAttribute('data-pdel'), deleted: true }, p_note: document.getElementById('en').value }).then(function () { edit = null; return reload('Deleted'); }).catch(fail);
      };
    });
    function jobAct(attr, row, q) {
      app.querySelectorAll('[' + attr + ']').forEach(function (b) {
        b.onclick = function () {
          if (q && !confirm(q)) return;
          rpc('dash_edit_job', { p_token: token, p_row: Object.assign({ id: b.getAttribute(attr) }, row), p_note: '' }).then(function () { return reload('Saved'); }).catch(fail);
        };
      });
    }
    jobAct('data-jfin', { status: 'finished' }); jobAct('data-jopen', { status: 'open' });
    jobAct('data-jdel', { deleted: true }, 'Delete this whole job and all its periods? (It stays in the edit history.)');
  }

  /* ---------- WORKERS ---------- */
  function tabWorkers() {
    var list = D.workers.slice().sort(natural);
    app.innerHTML = '<h1>Workers</h1><div class="card"><div class="row"><input id="nn" placeholder="New worker name" style="flex:1"><button class="btn primary" id="add">+ Add worker</button></div></div>' +
      '<table class="list"><tr><th>Name</th><th>Status</th></tr>' + list.map(function (w) {
        return '<tr class="' + (w.active ? '' : 'off') + '"><td><input data-wn="' + w.id + '" value="' + esc(w.name) + '" style="width:100%"></td><td><button class="btn" data-wt="' + w.id + '">' + (w.active ? 'Active – remove from list' : 'Removed – bring back') + '</button></td></tr>';
      }).join('') + '</table><p class="muted">Removed workers disappear from the phones (after the phones sync). Their old hours are kept. Change a name and click outside the box to save.</p>';
    function save(w, msg) { return rpc('dash_save_worker', { p_token: token, p_row: w }).then(function () { return reload(msg); }).catch(fail); }
    document.getElementById('add').onclick = function () {
      var n = document.getElementById('nn').value.trim(); if (!n) return toast('Type a name');
      if (D.workers.some(function (w) { return w.name.toLowerCase() === n.toLowerCase(); })) return toast('That name already exists');
      save({ id: uid(), name: n, active: true, sort: D.workers.reduce(function (m, w) { return Math.max(m, w.sort || 0); }, 0) + 1 }, 'Worker added');
    };
    app.querySelectorAll('[data-wn]').forEach(function (i) { i.onchange = function () { var w = workerById[i.getAttribute('data-wn')]; if (!i.value.trim()) { i.value = w.name; return; } save(Object.assign({}, w, { name: i.value.trim() }), 'Saved'); }; });
    app.querySelectorAll('[data-wt]').forEach(function (b) { b.onclick = function () { var w = workerById[b.getAttribute('data-wt')]; save(Object.assign({}, w, { active: !w.active }), w.active ? 'Removed' : 'Back on the list'); }; });
  }

  /* ---------- PHONES & PASSCODE ---------- */
  function tabPhones() {
    app.innerHTML = '<h1>Phones & passcode</h1><div class="card"><h2>Worker passcode</h2><p class="muted">Workers type this once on each new phone. Changing it does not log out phones that are already logged in (stop them below).</p>' +
      '<div class="row"><input id="p1" type="password" inputmode="numeric" placeholder="New passcode (4–12 digits)"><input id="p2" type="password" inputmode="numeric" placeholder="Again"><button class="btn primary" id="ps">Change passcode</button></div></div>' +
      '<div class="card"><h2>Phones</h2><table class="list"><tr><th>Phone</th><th>Logged in</th><th>Last used</th><th></th></tr>' + D.devices.map(function (d, i) {
        return '<tr class="' + (d.revoked ? 'off' : '') + '"><td><b>Phone ' + (i + 1) + '</b><div class="muted">' + esc(d.name) + '</div></td><td>' + fDT(d.created_at) + '</td><td>' + (d.last_seen ? fDT(d.last_seen) : '–') + '</td>' +
          '<td><button class="btn ' + (d.revoked ? '' : 'danger') + '" data-dev="' + d.id + '" data-rev="' + (!d.revoked) + '">' + (d.revoked ? 'Allow again' : 'Stop this phone') + '</button></td></tr>';
      }).join('') + '</table>' + (D.devices.length ? '' : '<p class="muted">No phones yet.</p>') + '<p class="muted">A stopped phone must log in again with the worker passcode.</p></div>';
    document.getElementById('ps').onclick = function () {
      var a = document.getElementById('p1').value, b = document.getElementById('p2').value;
      if (!/^[0-9]{4,12}$/.test(a)) return toast('4–12 digits'); if (a !== b) return toast('The two passcodes are different');
      rpc('dash_set_staff_code', { p_token: token, p_new: a }).then(function () { return reload('Worker passcode changed'); }).catch(fail);
    };
    app.querySelectorAll('[data-dev]').forEach(function (b) {
      b.onclick = function () {
        var stop = b.getAttribute('data-rev') === 'true';
        if (stop && !confirm('Stop this phone? It can no longer send records until it logs in again.')) return;
        rpc('dash_set_device', { p_token: token, p_id: b.getAttribute('data-dev'), p_revoked: stop }).then(function () { return reload('Saved'); }).catch(fail);
      };
    });
  }

  /* ---------- HOME SETTINGS: progress boxes and their red/green rules ---------- */
  var editTile = null;
  function tabSettings() {
    var tiles = D.tiles.slice().sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
    app.innerHTML = '<h1>Home settings</h1><p class="muted">Each box on the Progress page follows one kind of work. Add a box for every app (e.g. later the vegetable apps). The KPI decides green or red.</p>' +
      tiles.map(function (t, i) {
        return editTile === t.id ? tileForm(t) : '<div class="card"><div class="row" style="justify-content:space-between"><div><b>' + esc(t.title) + '</b>' + (t.active ? '' : ' <span class="pill grey">hidden</span>') +
          '<div class="muted">Work: ' + esc(t.work_type) + ' · Target ' + fNum(t.target_per_person) + ' plants ' + UNIT_TXT[t.kpi_unit] + ' · green at ' + t.green_pct + '% · ' + t.round_days + ' days per plot round · plots: ' +
          (t.plot_ids.length ? esc(t.plot_ids.map(plotName).join(', ')) : 'all') + '</div></div><div>' +
          (i > 0 ? '<button class="btn" data-up="' + t.id + '">↑</button>' : '') + '<button class="btn" data-te="' + t.id + '">✎ Edit</button></div></div></div>';
      }).join('') + (editTile === 'new' ? tileForm(null) : '<button class="btn primary big" id="tadd">+ Add a progress box</button>');
    app.querySelectorAll('[data-te]').forEach(function (b) { b.onclick = function () { editTile = b.getAttribute('data-te'); show(); }; });
    app.querySelectorAll('[data-up]').forEach(function (b) {
      b.onclick = function () {
        var i = tiles.findIndex(function (t) { return t.id === b.getAttribute('data-up'); }), a = tiles[i - 1], c = tiles[i];
        Promise.all([rpc('dash_save_tile', { p_token: token, p_row: Object.assign({}, a, { sort: i }) }), rpc('dash_save_tile', { p_token: token, p_row: Object.assign({}, c, { sort: i - 1 }) })])
          .then(function () { tiles.forEach(function (t, k) { if (k !== i && k !== i - 1 && t.sort !== k) rpc('dash_save_tile', { p_token: token, p_row: Object.assign({}, t, { sort: k }) }); }); return reload(); }).catch(fail);
      };
    });
    var ta = document.getElementById('tadd'); if (ta) ta.onclick = function () { editTile = 'new'; show(); };
    wireTileForm();
  }
  function tileForm(t) {
    t = t || { id: uid(), title: '', work_type: 'buah batang buang', plot_ids: [], kpi_unit: 'week', target_per_person: 1000, green_pct: 100, round_days: 7, sort: D.tiles.length, active: true, _new: true };
    var types = KNOWN_TYPES.slice(); if (types.indexOf(t.work_type) < 0) types.push(t.work_type);
    return '<div class="card edit" id="tf" data-id="' + t.id + '" data-new="' + (t._new ? 1 : 0) + '"><h2>' + (t._new ? 'New progress box' : 'Edit: ' + esc(t.title)) + '</h2><div class="form">' +
      '<label>Title<input id="tt" value="' + esc(t.title) + '" placeholder="e.g. Strawberry – buah batang buang"></label>' +
      '<label>Work (from the worker app)<select id="tw">' + types.map(function (x) { return '<option' + (x === t.work_type ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('') + '</select></label>' +
      '<label>KPI period<select id="tu">' + ['hour', 'day', 'week', 'month'].map(function (u) { return '<option value="' + u + '"' + (u === t.kpi_unit ? ' selected' : '') + '>' + { hour: 'Hourly', day: 'Daily', week: 'Weekly', month: 'Monthly' }[u] + '</option>'; }).join('') + '</select></label>' +
      '<label>Target plants per person (per period)<input id="tg" type="number" min="0" value="' + t.target_per_person + '"></label>' +
      '<label>Green when done ≥ this % of target<input id="tp" type="number" min="1" value="' + t.green_pct + '"></label>' +
      '<label>Days to finish one round of a plot<input id="td" type="number" min="0" value="' + t.round_days + '"></label></div>' +
      '<p class="muted">Example: Weekly, 1,000 per person, green at 100%. Mon–Wed 3 workers did 3,000 plants → target 3 × 1,000 = 3,000 → green. A plot row is green when its % done is at least where it should be after that many days.</p>' +
      '<p><b>Plots</b> <span class="muted">(none ticked = all plots)</span></p><div class="chips">' + plotsWithTables().map(function (p) {
        return '<span class="chip' + (t.plot_ids.indexOf(p.id) >= 0 ? ' on' : '') + '" data-tpl="' + p.id + '">' + esc(p.name) + '</span>';
      }).join('') + '</div><label style="display:block;margin-top:10px"><input type="checkbox" id="ta"' + (t.active ? ' checked' : '') + '> Show on Progress page</label>' +
      '<div class="row" style="margin-top:12px"><button class="btn primary" id="tsave">Save</button><button class="btn" id="tcancel">Cancel</button>' + (t._new ? '' : '<button class="btn danger" id="tdel">Delete box</button>') + '</div></div>';
  }
  function wireTileForm() {
    var f = document.getElementById('tf'); if (!f) return;
    var cur = D.tiles.find(function (t) { return t.id === f.getAttribute('data-id'); }) || { sort: D.tiles.length };
    app.querySelectorAll('[data-tpl]').forEach(function (c) { c.onclick = function () { c.classList.toggle('on'); }; });
    document.getElementById('tcancel').onclick = function () { editTile = null; show(); };
    document.getElementById('tsave').onclick = function () {
      var row = { id: f.getAttribute('data-id'), title: document.getElementById('tt').value.trim(), work_type: document.getElementById('tw').value, kpi_unit: document.getElementById('tu').value,
        target_per_person: parseInt(document.getElementById('tg').value, 10) || 0, green_pct: parseInt(document.getElementById('tp').value, 10) || 100,
        round_days: parseInt(document.getElementById('td').value, 10) || 0, sort: cur.sort || 0, active: document.getElementById('ta').checked,
        plot_ids: Array.prototype.map.call(app.querySelectorAll('[data-tpl].on'), function (c) { return c.getAttribute('data-tpl'); }) };
      if (!row.title) return toast('Give the box a title');
      rpc('dash_save_tile', { p_token: token, p_row: row }).then(function () { editTile = null; return reload('Saved'); }).catch(fail);
    };
    var del = document.getElementById('tdel');
    if (del) del.onclick = function () { if (!confirm('Delete this progress box? (Work records are not deleted.)')) return; rpc('dash_save_tile', { p_token: token, p_row: { id: f.getAttribute('data-id'), delete: true } }).then(function () { editTile = null; return reload('Deleted'); }).catch(fail); };
  }

  /* ---------- start ---------- */
  if (!KEY) { app.innerHTML = '<p class="warn">Not connected to the database (config missing).</p>'; return; }
  if (!token) screenLogin();
  else load().then(show).catch(function (e) { if (token) app.innerHTML = '<p class="warn">Cannot load: ' + esc(e.message) + '</p>'; });
  setInterval(function () {
    if (!token || tab !== 'home' || document.hidden) return;
    load().then(function () { if (tab === 'home') show(); }).catch(function () {});
  }, 60000);
  window.WKCDASH = { data: function () { return D; }, events: events, plotRounds: plotRounds, kpi: kpi };   // for testing
})();
