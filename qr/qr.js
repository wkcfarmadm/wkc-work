/* WKC QR & Plant Capacity – generate QR stickers and record how many plants each table/plot holds.
   Data: Supabase tables qr_plots / qr_tables, reached only through passcode-checked functions (qr_setup.sql). */
(function () {
  var cfg = window.WKC_CONFIG || {};
  var API = (cfg.SUPABASE_URL || '').replace(/\/+$/, '') + '/rest/v1/rpc/';
  var KEY = cfg.SUPABASE_ANON_KEY || '';
  var app = document.getElementById('app');
  var code = null;                    // passcode in memory while unlocked
  var plots = [], tables = [];
  var tab = 'plots', openAreaId = null, openPlotId = null, qrAreaId = null, qrPlotId = null;

  /* ---------- helpers ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function num(n) { return (Number(n) || 0).toLocaleString('en-US'); }
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function natural(a, b) { return (a.sort || 0) - (b.sort || 0) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }); }
  function byName(a, b) { return String(a.name).localeCompare(String(b.name), undefined, { numeric: true }); }
  function toast(m) { var t = document.getElementById('toast'); t.textContent = m; t.className = 'toast show'; clearTimeout(t._h); t._h = setTimeout(function () { t.className = 'toast'; }, 3000); }
  function store(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function recall(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function plotOf(id) { return plots.find(function (p) { return p.id === id; }); }
  function tablesOf(pid) { return tables.filter(function (t) { return t.plot_id === pid; }).sort(natural); }
  function plotTotal(pid) { return tablesOf(pid).filter(function (t) { return t.active; }).reduce(function (s, t) { return s + (Number(t.capacity) || 0); }, 0); }
  // Areas = top level (A1, B4 …). Plots = inside an area (A1 GC, B4-1 …). Tables belong to plots.
  function areas() { return plots.filter(function (p) { return !p.parent_id; }).sort(natural); }
  function subsOf(aid) { return plots.filter(function (p) { return p.parent_id === aid; }).sort(natural); }
  function areaTotal(aid) { return subsOf(aid).filter(function (p) { return p.active; }).reduce(function (s, p) { return s + plotTotal(p.id); }, 0) + plotTotal(aid); }
  function areaTables(aid) { return subsOf(aid).reduce(function (s, p) { return s + tablesOf(p.id).length; }, 0) + tablesOf(aid).length; }
  function nextSort(list) { return list.reduce(function (m, x) { return Math.max(m, x.sort || 0); }, 0) + 1; }
  function draw(html) { var y = window.scrollY; app.innerHTML = html; window.scrollTo(0, y); }

  function rpc(fn, args) {
    if (!navigator.onLine) return Promise.reject(new Error('No internet. This system needs internet to save.'));
    return fetch(API + fn, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.message || ('Server ' + r.status)); return j; }); });
  }
  function errText(e) { return { wrong: 'Wrong passcode', locked: 'Too many wrong tries. Locked for 10 minutes.', nopass: 'No passcode set yet', format: 'Passcode must be 4–12 digits' }[e] || e; }
  // Save changed rows; on success update local copies.
  function save(plotRows, tableRows) {
    return rpc('qr_save', { p_code: code, p_plots: plotRows || [], p_tables: tableRows || [] }).then(function (j) {
      if (j.error) { if (j.error === 'wrong' || j.error === 'locked') { lock(); } throw new Error(errText(j.error)); }
      (plotRows || []).forEach(function (r) {
        var i = plots.findIndex(function (p) { return p.id === r.id; });
        if (r.delete) {
          var gone = [r.id].concat(plots.filter(function (p) { return p.parent_id === r.id; }).map(function (p) { return p.id; }));
          plots = plots.filter(function (p) { return gone.indexOf(p.id) < 0; });
          tables = tables.filter(function (t) { return gone.indexOf(t.plot_id) < 0; });
          return;
        }
        if (i >= 0) plots[i] = Object.assign({}, plots[i], r); else plots.push(r);
      });
      (tableRows || []).forEach(function (r) {
        var i = tables.findIndex(function (t) { return t.id === r.id; });
        if (r.delete) { if (i >= 0) tables.splice(i, 1); }
        else if (i >= 0) tables[i] = Object.assign({}, tables[i], r); else tables.push(r);
      });
    });
  }
  function saveThen(p, t, msg) {
    return save(p, t).then(function () { if (msg) toast(msg); render(); }).catch(function (e) { toast(e.message); render(); });
  }

  /* ---------- passcode ---------- */
  function lock() { code = null; store('wkc_qr_code', null); screenLock(); }

  function screenLock(first) {
    var entered = '', step = first ? 1 : 0, firstCode = '';
    function paint(msg) {
      app.innerHTML = '<div class="lockbox"><h1>' + (first ? (step === 1 ? 'Create a passcode' : 'Enter it again') : 'Enter passcode') + '</h1>' +
        '<p class="muted">' + (first ? '4 to 12 digits. Everyone who uses this system will use this passcode.' : 'WKC QR & Plant Capacity') + '</p>' +
        '<div class="dots">' + (entered ? entered.replace(/./g, '●') : '<span class="muted">––––</span>') + '</div>' +
        (msg ? '<p class="warn">' + esc(msg) + '</p>' : '') +
        '<div class="keypad">' + [1, 2, 3, 4, 5, 6, 7, 8, 9, 'C', 0, '⌫'].map(function (k) { return '<button class="btn" data-k="' + k + '">' + k + '</button>'; }).join('') + '</div>' +
        (first ? '' : '<label class="check" style="justify-content:center;margin:10px auto;max-width:360px"><input type="checkbox" id="remember"' + (recall('wkc_qr_remember') === '1' ? ' checked' : '') + '> Remember on this device</label>') +
        '<button class="btn btn-primary btn-xl" id="go" style="max-width:360px;margin:10px auto">' + (first ? (step === 1 ? 'Next' : 'Save passcode') : 'Open') + '</button>' +
        '</div>';
      app.querySelectorAll('[data-k]').forEach(function (b) {
        b.onclick = function () {
          var k = b.getAttribute('data-k');
          if (k === 'C') entered = ''; else if (k === '⌫') entered = entered.slice(0, -1); else if (entered.length < 12) entered += k;
          paint();
        };
      });
      document.getElementById('go').onclick = submit;
    }
    function submit() {
      if (!/^[0-9]{4,12}$/.test(entered)) return paint('Passcode must be 4–12 digits');
      if (first) {
        if (step === 1) { firstCode = entered; entered = ''; step = 2; return paint(); }
        if (entered !== firstCode) { entered = ''; step = 1; return paint('The two passcodes were different. Try again.'); }
        return rpc('qr_set_passcode', { p_old: null, p_new: entered }).then(function (j) {
          if (j.error) throw new Error(errText(j.error));
          code = entered; toast('Passcode saved'); return loadAll();
        }).catch(function (e) { entered = ''; paint(e.message); });
      }
      var rem = document.getElementById('remember').checked;
      store('wkc_qr_remember', rem ? '1' : '0');
      var tryCode = entered;
      rpc('qr_load', { p_code: tryCode }).then(function (j) {
        if (j.error) { entered = ''; return paint(errText(j.error)); }
        code = tryCode; if (rem) store('wkc_qr_code', code); else store('wkc_qr_code', null);
        plots = j.plots || []; tables = j.tables || []; render();
      }).catch(function (e) { paint(e.message); });
    }
    document.onkeydown = function (e) {
      if (code) return;
      if (/^[0-9]$/.test(e.key) && entered.length < 12) { entered += e.key; paint(); }
      else if (e.key === 'Backspace') { entered = entered.slice(0, -1); paint(); }
      else if (e.key === 'Enter') submit();
    };
    paint();
  }

  function loadAll() {
    return rpc('qr_load', { p_code: code }).then(function (j) {
      if (j.error) { lock(); throw new Error(errText(j.error)); }
      plots = j.plots || []; tables = j.tables || []; render();
    });
  }

  /* ---------- main screens ---------- */
  var TABS = [['plots', 'Plots & tables'], ['qr', 'QR stickers'], ['summary', 'Summary'], ['settings', 'Passcode']];
  function head() {
    return '<div class="tabs">' + TABS.map(function (t) { return '<button class="tab' + (tab === t[0] ? ' active' : '') + '" data-tab="' + t[0] + '">' + t[1] + '</button>'; }).join('') + '</div>';
  }
  function wireTabs() {
    app.querySelectorAll('[data-tab]').forEach(function (b) { b.onclick = function () { tab = b.getAttribute('data-tab'); openAreaId = null; openPlotId = null; render(); window.scrollTo(0, 0); }; });
  }
  function render() {
    if (!code) return screenLock();
    ({ plots: openPlotId ? viewPlot : (openAreaId ? viewArea : viewAreas), qr: viewQR, summary: viewSummary, settings: viewSettings })[tab]();
    wireTabs();
  }

  function card(id, name, line1, line2, active, attr) {
    return '<button class="plot-card' + (active ? '' : ' off') + '" ' + attr + '="' + id + '"><b>' + esc(name) + '</b>' + line1 +
      '<br><span class="muted">' + line2 + '</span>' + (active ? '' : '<br><span class="muted">hidden</span>') + '</button>';
  }
  function plural(n, w) { return n + ' ' + w + (n === 1 ? '' : 's'); }

  function viewAreas() {
    draw(head() +
      '<p class="muted">Tap an area to see its plots.</p>' +
      '<div class="plot-grid">' + areas().map(function (a) {
        return card(a.id, a.name, plural(subsOf(a.id).length, 'plot'), num(areaTotal(a.id)) + ' plants', a.active, 'data-a');
      }).join('') + '</div>' +
      '<div class="card"><div class="card-title">Add an area</div><div class="add-row"><input id="na" placeholder="e.g. C6"><button class="btn btn-primary btn-small" id="adda">+ Add area</button></div></div>');
    app.querySelectorAll('[data-a]').forEach(function (b) { b.onclick = function () { openAreaId = b.getAttribute('data-a'); render(); window.scrollTo(0, 0); }; });
    document.getElementById('adda').onclick = function () {
      var n = document.getElementById('na').value.trim();
      if (!n) return toast('Type the area name');
      if (plots.some(function (p) { return p.name.toLowerCase() === n.toLowerCase(); })) return toast('That name is already used');
      saveThen([{ id: uid(), name: n, sort: nextSort(areas()), active: true, parent_id: null }], [], 'Area added');
    };
  }

  function viewArea() {
    var a = plotOf(openAreaId);
    if (!a) { openAreaId = null; return viewAreas(); }
    var subs = subsOf(a.id);
    draw(head() +
      '<button class="btn btn-light btn-small" id="back">← All areas</button>' +
      '<div class="stat-grid"><div class="stat">Area<b>' + esc(a.name) + '</b></div><div class="stat">Plots<b>' + subs.length + '</b></div>' +
      '<div class="stat">Tables<b>' + areaTables(a.id) + '</b></div><div class="stat">Plants (total)<b>' + num(areaTotal(a.id)) + '</b></div></div>' +
      '<h2>Plots in ' + esc(a.name) + '</h2>' +
      (subs.length ? '<div class="plot-grid">' + subs.map(function (p) {
        return card(p.id, p.name, plural(tablesOf(p.id).length, 'table'), num(plotTotal(p.id)) + ' plants', p.active, 'data-p');
      }).join('') + '</div>' : '<p class="empty">No plots yet. Add one below (e.g. ' + esc(a.name) + ' GC, ' + esc(a.name) + ' RC).</p>') +
      '<div class="card"><div class="card-title">Add a plot to ' + esc(a.name) + '</div><div class="add-row">' +
      '<input id="np" value="' + esc(a.name) + ' "><button class="btn btn-primary btn-small" id="addp">+ Add plot</button></div>' +
      '<p class="muted">The name is printed on the stickers, e.g. "' + esc(a.name) + ' GC".</p></div>' +
      '<div class="card"><div class="card-title">Area settings</div><div class="add-row"><input id="an" value="' + esc(a.name) + '"><button class="btn btn-secondary btn-small" id="ren">Rename area</button></div>' +
      '<button class="btn btn-light btn-small" id="tog">' + (a.active ? 'Hide this area' : 'Show this area again') + '</button>' +
      '<button class="btn btn-light btn-small" id="del">🗑 Delete area</button></div>');
    document.getElementById('back').onclick = function () { openAreaId = null; render(); };
    app.querySelectorAll('[data-p]').forEach(function (b) { b.onclick = function () { openPlotId = b.getAttribute('data-p'); render(); window.scrollTo(0, 0); }; });
    document.getElementById('addp').onclick = function () {
      var n = document.getElementById('np').value.trim();
      if (!n || n === a.name) return toast('Type the plot name, e.g. ' + a.name + ' GC');
      if (plots.some(function (p) { return p.name.toLowerCase() === n.toLowerCase(); })) return toast('That name is already used');
      saveThen([{ id: uid(), name: n, sort: nextSort(subs), active: true, parent_id: a.id }], [], 'Plot added');
    };
    document.getElementById('ren').onclick = function () {
      var n = document.getElementById('an').value.trim();
      if (!n) return toast('Name cannot be empty');
      if (plots.some(function (x) { return x.id !== a.id && x.name.toLowerCase() === n.toLowerCase(); })) return toast('That name is already used');
      saveThen([Object.assign({}, a, { name: n })], [], 'Renamed');
    };
    document.getElementById('tog').onclick = function () { saveThen([Object.assign({}, a, { active: !a.active })], [], 'Saved'); };
    document.getElementById('del').onclick = function () {
      var nt = areaTables(a.id);
      if (!confirm('Delete area ' + a.name + '?\n\nThis also deletes its ' + subs.length + ' plots and ' + nt + ' tables. This cannot be undone.')) return;
      if (nt && prompt('Type DELETE to confirm deleting ' + nt + ' tables') !== 'DELETE') return toast('Not deleted');
      openAreaId = null;
      saveThen([{ id: a.id, delete: true }], [], 'Deleted ' + a.name);
    };
  }

  function viewPlot() {
    var p = plotOf(openPlotId);
    if (!p) { openPlotId = null; return render(); }
    var area = p.parent_id ? plotOf(p.parent_id) : null;
    var tl = tablesOf(p.id);
    var nextNo = tl.length + 1;
    draw(head() +
      '<button class="btn btn-light btn-small" id="back">← ' + esc(area ? area.name : 'All areas') + '</button>' +
      '<div class="stat-grid"><div class="stat">Plot<b>' + esc(p.name) + '</b></div><div class="stat">Tables<b>' + tl.length + '</b></div>' +
      '<div class="stat">Plants (total)<b>' + num(plotTotal(p.id)) + '</b><span class="muted">sum of table capacities</span></div></div>' +
      '<div class="card"><div class="card-title">Add tables quickly</div><div class="form-grid">' +
      '<label>Name prefix<input id="tp" value="' + esc(p.name) + '-"></label>' +
      '<label>From number<input id="tf" type="number" inputmode="numeric" value="' + nextNo + '"></label>' +
      '<label>To number<input id="tt" type="number" inputmode="numeric" value="' + (nextNo + 9) + '"></label>' +
      '<label>Plants per table (capacity)<input id="tc" type="number" inputmode="numeric" min="0" value="0"></label></div>' +
      '<button class="btn btn-primary btn-small" id="addt">+ Add these tables</button>' +
      '<p class="muted">Example: prefix "' + esc(p.name) + '-", from 1 to 20 makes ' + esc(p.name) + '-1 … ' + esc(p.name) + '-20.</p></div>' +
      '<h2>Tables in ' + esc(p.name) + '</h2>' + (tl.length ? '' : '<p class="empty">No tables yet.</p>') +
      '<table class="list"><tr><th>Table name</th><th>Capacity (plants)</th><th></th></tr>' +
      tl.map(function (t) {
        return '<tr><td><input data-tn="' + t.id + '" value="' + esc(t.name) + '"></td>' +
          '<td><input class="num" type="number" inputmode="numeric" min="0" data-tc="' + t.id + '" value="' + (t.capacity || 0) + '"></td>' +
          '<td><button class="btn btn-light btn-small" data-del="' + t.id + '">Delete</button></td></tr>';
      }).join('') +
      (tl.length ? '<tr class="total-row"><th>Total</th><th>' + num(plotTotal(p.id)) + '</th><th></th></tr>' : '') + '</table>' +
      '<div class="card"><div class="card-title">Plot settings</div><div class="add-row"><input id="pn" value="' + esc(p.name) + '"><button class="btn btn-secondary btn-small" id="ren">Rename</button></div>' +
      '<button class="btn btn-light btn-small" id="tog">' + (p.active ? 'Hide this plot' : 'Show this plot again') + '</button>' +
      '<button class="btn btn-light btn-small" id="delp">🗑 Delete plot</button></div>');
    document.getElementById('back').onclick = function () { openPlotId = null; openAreaId = p.parent_id || null; render(); };
    document.getElementById('delp').onclick = function () {
      var nt = tl.length;
      if (!confirm('Delete plot ' + p.name + (nt ? ' and its ' + nt + ' tables' : '') + '? This cannot be undone.')) return;
      if (nt && prompt('Type DELETE to confirm deleting ' + nt + ' tables') !== 'DELETE') return toast('Not deleted');
      openPlotId = null; openAreaId = p.parent_id || null;
      saveThen([{ id: p.id, delete: true }], [], 'Deleted ' + p.name);
    };
    document.getElementById('addt').onclick = function () {
      var prefix = document.getElementById('tp').value, from = parseInt(document.getElementById('tf').value, 10), to = parseInt(document.getElementById('tt').value, 10);
      var cap = Math.max(0, parseInt(document.getElementById('tc').value, 10) || 0);
      if (isNaN(from) || isNaN(to) || to < from) return toast('Check the From/To numbers');
      if (to - from > 300) return toast('Max 300 at once');
      var names = tl.map(function (t) { return t.name.toLowerCase(); }), sort = tl.reduce(function (m, t) { return Math.max(m, t.sort || 0); }, 0), add = [], skip = 0;
      for (var i = from; i <= to; i++) {
        var nm = prefix + i;
        if (names.indexOf(nm.toLowerCase()) >= 0) { skip++; continue; }
        add.push({ id: uid(), plot_id: p.id, name: nm, capacity: cap, sort: ++sort, active: true });
      }
      if (!add.length) return toast('These tables already exist');
      saveThen([], add, 'Added ' + add.length + ' tables' + (skip ? ' (skipped ' + skip + ' existing)' : ''));
    };
    app.querySelectorAll('[data-tn]').forEach(function (inp) {
      inp.onchange = function () {
        var t = tables.find(function (x) { return x.id === inp.getAttribute('data-tn'); }), n = inp.value.trim();
        if (!n) { inp.value = t.name; return toast('Name cannot be empty'); }
        if (tl.some(function (x) { return x.id !== t.id && x.name.toLowerCase() === n.toLowerCase(); })) { inp.value = t.name; return toast('That name is already used in this plot'); }
        saveThen([], [Object.assign({}, t, { name: n })], 'Saved');
      };
    });
    app.querySelectorAll('[data-tc]').forEach(function (inp) {
      inp.onchange = function () {
        var t = tables.find(function (x) { return x.id === inp.getAttribute('data-tc'); }), v = parseInt(inp.value, 10);
        if (isNaN(v) || v < 0) { inp.value = t.capacity; return toast('Enter 0 or more'); }
        saveThen([], [Object.assign({}, t, { capacity: v })], 'Saved');
      };
    });
    app.querySelectorAll('[data-del]').forEach(function (b) {
      b.onclick = function () {
        var t = tables.find(function (x) { return x.id === b.getAttribute('data-del'); });
        if (!confirm('Delete table ' + t.name + '? Its printed QR sticker will no longer be in the list.')) return;
        saveThen([], [{ id: t.id, delete: true }], 'Deleted ' + t.name);
      };
    });
    document.getElementById('ren').onclick = function () {
      var n = document.getElementById('pn').value.trim();
      if (!n) return toast('Name cannot be empty');
      if (plots.some(function (x) { return x.id !== p.id && x.name.toLowerCase() === n.toLowerCase(); })) return toast('That plot name is already used');
      saveThen([Object.assign({}, p, { name: n })], [], 'Renamed (reprint stickers to show the new name)');
    };
    document.getElementById('tog').onclick = function () { saveThen([Object.assign({}, p, { active: !p.active })], [], 'Saved'); };
  }

  /* ---------- QR stickers ---------- */
  function qrText(t) {
    var p = plotOf(t.plot_id) || {};
    var safe = function (s) { return String(s).replace(/\|/g, '/').replace(/[^\x20-\x7E]/g, '?'); };
    // Plots copied from the old strawberry system keep the old QR format, so stickers already printed stay the same.
    return (p.qr_prefix === 'WKC' ? 'WKC' : 'WKCF') + '|T|' + t.id + '|' + safe(p.name) + '|' + safe(t.name);
  }
  function qrSvg(text) {
    var m = window.WKCQR(text), n = m.length, q = 4, size = n + q * 2, d = '';
    for (var r = 0; r < n; r++) for (var c = 0; c < n; c++) if (m[r][c]) d += 'M' + (c + q) + ' ' + (r + q) + 'h1v1h-1z';
    return '<svg class="qr" viewBox="0 0 ' + size + ' ' + size + '" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }
  function sticker(t) {
    var p = plotOf(t.plot_id) || {};
    return '<div class="sticker">' + qrSvg(qrText(t)) + '<div class="st-text">' +
      '<div class="st-plot">' + esc(p.name) + '</div><div class="st-table">' + esc(t.name) + '</div>' +
      '<div class="st-line">Capacity: <b>' + num(t.capacity) + '</b> plants</div></div></div>';
  }
  function paper() { return recall('wkc_qr_paper') || 'label'; }
  function setPrintPage(kind) {
    var el = document.getElementById('page-style');
    if (!el) { el = document.createElement('style'); el.id = 'page-style'; document.head.appendChild(el); }
    el.textContent = '@media print { @page { ' + ({ label: 'size: 100mm 50mm; margin: 0;', 'label-rot': 'size: 50mm 100mm; margin: 0;', a4: 'size: A4 landscape; margin: 5mm;' }[kind]) + ' } }';
  }
  function viewQR() {
    var al = areas().filter(function (a) { return a.active; });
    if (!qrAreaId || !plotOf(qrAreaId)) qrAreaId = al.length ? al[0].id : null;
    var list = qrAreaId ? subsOf(qrAreaId).filter(function (p) { return p.active; }) : [];
    if (qrAreaId && tablesOf(qrAreaId).length) list = [plotOf(qrAreaId)].concat(list);
    if (!qrPlotId || !list.some(function (p) { return p.id === qrPlotId; })) qrPlotId = list.length ? list[0].id : null;
    var tl = qrPlotId ? tablesOf(qrPlotId) : [];
    draw(head() +
      '<label>Paper <select id="paper">' + [
        ['label', 'Sticker printer – 100 × 50 mm, landscape (1 sticker per label)'],
        ['label-rot', 'Sticker printer set up as 50 × 100 mm (sticker is turned)'],
        ['a4', 'A4 paper, landscape – 8 stickers per page (cut out)']
      ].map(function (o) { return '<option value="' + o[0] + '"' + (paper() === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></label>' +
      '<p class="muted">Print window: Scale <b>100%</b>, Margins <b>None</b>' + (paper() === 'a4' ? ', paper A4, Landscape.' : ', printer T4301 with paper 100x50.') + '</p>' +
      '<div class="form-grid"><label>Area <select id="qa">' + al.map(function (a) { return '<option value="' + a.id + '"' + (a.id === qrAreaId ? ' selected' : '') + '>' + esc(a.name) + '</option>'; }).join('') + '</select></label>' +
      '<label>Plot <select id="qp">' + list.map(function (p) { return '<option value="' + p.id + '"' + (p.id === qrPlotId ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('') + '</select></label></div>' +
      (list.length ? '' : '<p class="empty">This area has no plots yet. Add them in "Plots & tables".</p>') +
      '<div class="row"><button class="btn btn-light btn-small" id="all">Tick all</button><button class="btn btn-light btn-small" id="none">Untick all</button></div>' +
      '<div class="checks">' + tl.map(function (t) { return '<label class="check"><input type="checkbox" data-qt="' + t.id + '" checked> ' + esc(t.name) + '</label>'; }).join('') + '</div>' +
      (tl.length ? '' : '<p class="empty">This plot has no tables yet. Add them in "Plots & tables".</p>') +
      '<button class="btn btn-primary btn-xl" id="print">🖨 Print selected stickers</button><h2>Preview</h2><div class="sheet" id="preview"></div>');
    document.getElementById('paper').onchange = function (e) { store('wkc_qr_paper', e.target.value); render(); };
    document.getElementById('qa').onchange = function (e) { qrAreaId = e.target.value; qrPlotId = null; render(); };
    var qp = document.getElementById('qp');
    if (qp) qp.onchange = function () { qrPlotId = qp.value; render(); };
    function selected() {
      var out = [];
      app.querySelectorAll('[data-qt]').forEach(function (c) { if (c.checked) out.push(sticker(tables.find(function (t) { return t.id === c.getAttribute('data-qt'); }))); });
      return out;
    }
    function preview() { document.getElementById('preview').innerHTML = selected().slice(0, 12).join('') || '<p class="empty">Nothing selected.</p>'; }
    app.querySelectorAll('[data-qt]').forEach(function (c) { c.onchange = preview; });
    document.getElementById('all').onclick = function () { app.querySelectorAll('[data-qt]').forEach(function (c) { c.checked = true; }); preview(); };
    document.getElementById('none').onclick = function () { app.querySelectorAll('[data-qt]').forEach(function (c) { c.checked = false; }); preview(); };
    document.getElementById('print').onclick = function () {
      var s = selected(), kind = paper();
      if (!s.length) return toast('Nothing selected');
      setPrintPage(kind);
      if (kind === 'label-rot') s = s.map(function (h) { return '<div class="sticker-wrap">' + h + '</div>'; });
      document.getElementById('print-area').innerHTML = '<div class="sheet ' + { label: 'sheet-label', 'label-rot': 'sheet-rot', a4: 'sheet-a4' }[kind] + '">' + s.join('') + '</div>';
      setTimeout(function () { window.print(); }, 100);
    };
    preview();
  }

  /* ---------- summary ---------- */
  function viewSummary() {
    var grand = 0, gt = 0, rowsHtml = '';
    areas().forEach(function (a) {
      var subs = subsOf(a.id), at = areaTotal(a.id), an = areaTables(a.id);
      if (a.active) { grand += at; gt += an; }
      rowsHtml += '<tr class="total-row' + (a.active ? '' : ' inactive') + '"><td>' + esc(a.name) + (a.active ? '' : ' (hidden)') + '</td><td class="num-right">' + subs.length + '</td><td class="num-right">' + an + '</td><td class="num-right">' + num(at) + '</td></tr>';
      subs.forEach(function (p) {
        rowsHtml += '<tr' + (p.active ? '' : ' class="inactive"') + '><td style="padding-left:28px">' + esc(p.name) + (p.active ? '' : ' (hidden)') + '</td><td></td><td class="num-right">' + tablesOf(p.id).length + '</td><td class="num-right">' + num(plotTotal(p.id)) + '</td></tr>';
      });
    });
    draw(head() +
      '<button class="btn btn-secondary btn-small" id="csv">⬇ Download all tables (CSV / Excel)</button>' +
      '<table class="list"><tr><th>Area / plot</th><th class="num-right">Plots</th><th class="num-right">Tables</th><th class="num-right">Plants</th></tr>' + rowsHtml +
      '<tr class="total-row"><th>Total (all shown areas)</th><th></th><th class="num-right">' + gt + '</th><th class="num-right">' + num(grand) + '</th></tr></table>');
    document.getElementById('csv').onclick = function () {
      var rows = [['Area', 'Plot', 'Table', 'Capacity (plants)']];
      areas().forEach(function (a) {
        tablesOf(a.id).forEach(function (t) { rows.push([a.name, a.name, t.name, t.capacity]); });
        subsOf(a.id).forEach(function (p) { tablesOf(p.id).forEach(function (t) { rows.push([a.name, p.name, t.name, t.capacity]); }); });
      });
      var csv = rows.map(function (r) { return r.map(function (v) { v = String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\r\n');
      var el = document.createElement('a');
      el.href = URL.createObjectURL(new Blob([String.fromCharCode(0xFEFF) + csv], { type: 'text/csv' }));
      el.download = 'wkc-plant-capacity.csv'; document.body.appendChild(el); el.click(); setTimeout(function () { el.remove(); }, 500);
    };
  }

  /* ---------- passcode settings ---------- */
  function viewSettings() {
    draw(head() +
      '<div class="card"><div class="card-title">Change passcode</div><div class="form-grid">' +
      '<label>Current passcode<input id="o" type="password" inputmode="numeric"></label>' +
      '<label>New passcode (4–12 digits)<input id="n1" type="password" inputmode="numeric"></label>' +
      '<label>New passcode again<input id="n2" type="password" inputmode="numeric"></label></div>' +
      '<button class="btn btn-primary btn-small" id="chg">Change passcode</button></div>' +
      '<div class="card"><div class="card-title">This device</div><p class="muted">"Lock" asks for the passcode again on this device.</p>' +
      '<button class="btn btn-light btn-small" id="lk">🔒 Lock</button></div>');
    document.getElementById('chg').onclick = function () {
      var o = document.getElementById('o').value, a = document.getElementById('n1').value, b = document.getElementById('n2').value;
      if (!/^[0-9]{4,12}$/.test(a)) return toast('New passcode must be 4–12 digits');
      if (a !== b) return toast('The new passcodes are different');
      rpc('qr_set_passcode', { p_old: o, p_new: a }).then(function (j) {
        if (j.error) return toast(errText(j.error));
        code = a; if (recall('wkc_qr_code')) store('wkc_qr_code', a);
        toast('Passcode changed'); render();
      }).catch(function (e) { toast(e.message); });
    };
    document.getElementById('lk').onclick = lock;
  }

  /* ---------- start ---------- */
  function net() { var n = document.getElementById('net'); n.textContent = navigator.onLine ? '● Online' : '● Offline'; n.className = 'pill ' + (navigator.onLine ? 'pill-on' : 'pill-off'); }
  window.addEventListener('online', net); window.addEventListener('offline', net); net();
  document.getElementById('homeBtn').onclick = function () { tab = 'plots'; openAreaId = null; openPlotId = null; render(); };
  if (!KEY) { app.innerHTML = '<div class="card card-error">Database address missing in shared/config.js</div>'; return; }
  rpc('qr_status', {}).then(function (s) {
    if (!s.has_passcode) return screenLock(true);
    var saved = recall('wkc_qr_code');
    if (!saved) return screenLock();
    code = saved;
    return loadAll().catch(function () { screenLock(); });
  }).catch(function (e) {
    app.innerHTML = '<div class="card card-error"><h2>Cannot reach the database</h2><p>' + esc(e.message) + '</p><p>Check the internet connection and refresh.</p></div>';
  });
})();
