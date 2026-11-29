/* WKC STRAWBERRY BATANG BUANG – worker app.
   Open app -> camera opens -> scan the QR at the table where work STARTS.
   When work ends -> open app -> scan the QR at the ending table -> tap who worked -> Finished / Not finished.
   Works offline: every record is saved on the phone first and uploaded when there is internet.
   Data: Supabase (same database as the QR system), only through field_* functions. */
(function () {
  'use strict';
  var WORK_TYPE = 'buah batang buang';
  var APP = 'batang';
  var cfg = window.WKC_CONFIG || {};
  var API = (cfg.SUPABASE_URL || '').replace(/\/+$/, '') + '/rest/v1/rpc/';
  var KEY = cfg.SUPABASE_ANON_KEY || '';
  var JSQR_CDN = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js';
  var LS = 'wkc_batang_v1';
  var app = document.getElementById('app');

  /* ================= local storage ================= */
  var S = load();
  function blank() { return { token: null, device: uid(), plots: [], tables: [], workers: [], jobs: {}, periods: {}, lastPull: null, lastSync: null }; }
  function load() {
    try { var s = JSON.parse(localStorage.getItem(LS)); if (s && s.device) return Object.assign(blank(), s); } catch (e) {}
    return blank();
  }
  function persist() {
    try { localStorage.setItem(LS, JSON.stringify(S)); }
    catch (e) { toast('Phone storage is full – records could not be saved!'); throw e; }
  }
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    var b = new Uint8Array(16); crypto.getRandomValues(b); b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  // Save a record made on this phone: marked "waiting to sync" until the server has it.
  function saveLocal(kind, rec) {
    var old = S[kind][rec.id];
    rec._v = ((old && old._v) || 0) + 1; rec._dirty = 1;
    S[kind][rec.id] = rec; persist(); status();
    setTimeout(sync, 200);
  }

  /* ================= helpers ================= */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ts(v) { return typeof v === 'number' ? v : Date.parse(v); }
  function nowIso() { return new Date().toISOString(); }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fTime(v) { var d = new Date(ts(v)); return pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function fDate(v) { var d = new Date(ts(v)); return d.getDate() + ' ' + MON[d.getMonth()]; }
  function fDT(v) { return fDate(v) + ' ' + fTime(v); }
  // Farm rules (farm time UTC+8): lunch 13:00-13:30 is not working time; working time stops at 19:00.
  var TZ = 8 * 3600000, HR = 3600000, DAY = 24 * HR;
  function dayStart(v) { var t = ts(v); return Math.floor((t + TZ) / DAY) * DAY - TZ; }
  function dayKey(v) { var d = new Date(dayStart(v) + TZ); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  function cutoff7pm(v) { return Math.max(ts(v), dayStart(v) + 19 * HR); }
  function workMs(s, e) {
    s = ts(s); e = ts(e); if (!(e > s)) return 0;
    var n = 0;
    for (var d = dayStart(s); d < e; d += DAY) {
      n += Math.max(0, Math.min(e, d + 19 * HR) - Math.max(s, d)) - Math.max(0, Math.min(e, d + 13.5 * HR) - Math.max(s, d + 13 * HR));
    }
    return n;
  }
  function fDur(ms) { if (!(ms > 0)) ms = 0; var m = Math.floor(ms / 60000); return Math.floor(m / 60) + 'h ' + pad(m % 60) + 'm'; }
  function natural(a, b) { return (a.sort || 0) - (b.sort || 0) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }); }
  function toast(m) { var t = document.getElementById('toast'); t.textContent = m; t.className = 'toast show'; clearTimeout(t._h); t._h = setTimeout(function () { t.className = 'toast'; }, 3200); }
  function vib() { if (navigator.vibrate) navigator.vibrate(80); }

  function plot(id) { return S.plots.find(function (p) { return p.id === id; }); }
  function table(id) { return S.tables.find(function (t) { return t.id === id; }); }
  function workerName(id) { var w = S.workers.find(function (x) { return x.id === id; }); return w ? w.name : '(?)'; }
  function names(ids) { return (ids || []).map(workerName).join(', '); }
  function activeWorkers() { return S.workers.filter(function (w) { return w.active; }).sort(natural); }
  function tableLabel(t) { var p = plot(t.plot_id); return (p ? p.name : '?') + ' / ' + t.name; }

  function jobs() { return Object.keys(S.jobs).map(function (k) { return S.jobs[k]; }).filter(function (j) { return !j.deleted; }); }
  function periodsOf(jid) {
    return Object.keys(S.periods).map(function (k) { return S.periods[k]; })
      .filter(function (p) { return p.job_id === jid && !p.deleted; }).sort(function (a, b) { return ts(a.start_at) - ts(b.start_at); });
  }
  function running(jid) { return periodsOf(jid).find(function (p) { return !p.end_at; }); }
  function pMs(p) { return workMs(p.start_at, p.end_at ? p.end_at : Date.now()); }
  function jobMs(jid) { return periodsOf(jid).reduce(function (s, p) { return s + pMs(p); }, 0); }
  function jobWorkers(jid) { var o = []; periodsOf(jid).forEach(function (p) { (p.worker_ids || []).forEach(function (w) { if (o.indexOf(w) < 0) o.push(w); }); }); return o; }
  function workerJobMs(jid, wid) { return periodsOf(jid).filter(function (p) { return p.end_at && (p.worker_ids || []).indexOf(wid) >= 0; }).reduce(function (s, p) { return s + pMs(p); }, 0); }
  function openJobs() { return jobs().filter(function (j) { return j.status === 'open'; }).sort(function (a, b) { return ts(b.created_at) - ts(a.created_at); }); }
  function pending() {
    var n = 0;
    ['jobs', 'periods'].forEach(function (k) { Object.keys(S[k]).forEach(function (i) { if (S[k][i]._dirty) n++; }); });
    return n;
  }

  // QR sticker text: WKC|T|<tableId>|<plot>|<table>  (WKCF|T|... for newer plots)
  function parseQR(text) {
    var m = /^(WKC|WKCF)\|T\|([0-9a-fA-F-]{36})\|([^|]*)\|(.*)$/.exec(String(text || '').trim());
    if (!m) return null;
    var t = table(m[2].toLowerCase());
    if (t) return { id: t.id, label: tableLabel(t) };
    return { id: m[2].toLowerCase(), label: m[3] + ' / ' + m[4] };
  }

  // A period still running after 19:00 of its start day is ended at 19:00. The job stays open (continue next day).
  function autoEnd() {
    Object.keys(S.periods).forEach(function (k) {
      var p = S.periods[k];
      if (p.end_at || p.deleted) return;
      var c = cutoff7pm(p.start_at);
      if (Date.now() < c) return;
      saveLocal('periods', Object.assign({}, p, { end_at: new Date(c).toISOString(), end_action: 'stop', auto: 'end7pm', end_table_id: p.start_table_id, end_label: p.start_label }));
    });
  }
  function unnamed(jid) { return periodsOf(jid).filter(function (p) { return p.end_at && !(p.worker_ids || []).length; }); }
  function periodText(p) {
    return fDate(p.start_at) + ' ' + fTime(p.start_at) + '–' + fTime(p.end_at) + (p.auto === 'gap' ? ' (missed day)' : p.auto === 'end7pm' ? ' (auto-ended 7pm)' : '');
  }

  /* ================= server ================= */
  function rpc(fn, args) {
    return fetch(API + fn, { method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.message || ('Server ' + r.status)); return j; }); });
  }
  function errText(e) { return { wrong: 'Wrong passcode', locked: 'Too many wrong tries. Locked for 10 minutes.', nopass: 'No worker passcode set yet', format: 'Passcode must be 4–12 digits', token: 'This phone must log in again' }[e] || e; }
  function clean(r) { var o = {}; Object.keys(r).forEach(function (k) { if (k.charAt(0) !== '_' && k !== 'updated_at') o[k] = r[k]; }); return o; }

  var syncing = false, again = false, syncErr = null;
  function sync() {
    if (!S.token || !navigator.onLine) { status(); return Promise.resolve(); }
    if (syncing) { again = true; return Promise.resolve(); }
    syncing = true; status();
    var dj = Object.keys(S.jobs).map(function (k) { return S.jobs[k]; }).filter(function (r) { return r._dirty; });
    var dp = Object.keys(S.periods).map(function (k) { return S.periods[k]; }).filter(function (r) { return r._dirty; });
    var sentJ = dj.map(function (r) { return [r.id, r._v]; }), sentP = dp.map(function (r) { return [r.id, r._v]; });
    var p = (dj.length || dp.length) ? rpc('field_push', { p_token: S.token, p_jobs: dj.map(clean), p_periods: dp.map(clean) }) : Promise.resolve({ ok: true });
    return p.then(function (j) {
      if (j.error) throw Object.assign(new Error(errText(j.error)), { code: j.error });
      sentJ.forEach(function (x) { var r = S.jobs[x[0]]; if (r && r._v === x[1]) r._dirty = 0; });
      sentP.forEach(function (x) { var r = S.periods[x[0]]; if (r && r._v === x[1]) r._dirty = 0; });
      persist();
      var since = S.lastPull ? new Date(Date.parse(S.lastPull) - 120000).toISOString() : null;
      return rpc('field_pull', { p_token: S.token, p_since: since, p_work_type: WORK_TYPE });
    }).then(function (d) {
      if (d.error) throw Object.assign(new Error(errText(d.error)), { code: d.error });
      S.plots = d.plots; S.tables = d.tables; S.workers = d.workers;
      var changed = false;
      (d.jobs || []).forEach(function (r) { var l = S.jobs[r.id]; if (l && l._dirty) return; if (!l || l.updated_at !== r.updated_at) { S.jobs[r.id] = r; changed = true; } });
      (d.periods || []).forEach(function (r) { var l = S.periods[r.id]; if (l && l._dirty) return; if (!l || l.updated_at !== r.updated_at) { S.periods[r.id] = r; changed = true; } });
      S.lastPull = d.server_time; S.lastSync = nowIso(); syncErr = null;
      prune(); persist(); autoEnd();
      if (changed && onDataChange) onDataChange();
    }).catch(function (e) {
      syncErr = e.message || String(e);
      if (e.code === 'token') { S.token = null; persist(); go(screenLogin); }
    }).then(function () {
      syncing = false; status();
      if (again) { again = false; return sync(); }
    });
  }
  // Keep the phone light: drop synced, finished jobs older than 45 days.
  function prune() {
    var cut = Date.now() - 45 * 86400000;
    jobs().forEach(function (j) {
      if (j.status !== 'finished' || j._dirty || ts(j.finished_at || j.created_at) > cut) return;
      var ps = periodsOf(j.id);
      if (ps.some(function (p) { return p._dirty; })) return;
      ps.forEach(function (p) { delete S.periods[p.id]; });
      delete S.jobs[j.id];
    });
  }

  function status() {
    var net = document.getElementById('net'), bar = document.getElementById('syncbar'), n = pending();
    net.textContent = navigator.onLine ? '● Online' : '● Offline';
    net.className = 'pill' + (navigator.onLine ? '' : ' off');
    var t, w = false;
    if (!S.token) { t = 'Not logged in'; w = true; }
    else if (syncing) t = 'Syncing…';
    else if (syncErr && navigator.onLine) { t = '⚠ Sync problem: ' + syncErr + (n ? ' · ' + n + ' waiting' : ''); w = true; }
    else if (n) { t = '⏳ ' + n + ' record' + (n > 1 ? 's' : '') + ' waiting to sync' + (navigator.onLine ? '' : ' – will send when online'); w = !navigator.onLine; }
    else t = '✓ All records synced' + (S.lastSync ? ' · ' + fTime(S.lastSync) : '');
    bar.textContent = t; bar.className = 'syncbar' + (w ? ' warn' : '');
    document.querySelectorAll('[data-badge]').forEach(function (el) {
      var k = el.getAttribute('data-badge').split(':'), r = S[k[0]][k[1]], pend = !r || r._dirty;
      el.textContent = pend ? '⏳ Waiting to sync' : '✓ Synced'; el.className = 'badge ' + (pend ? 'pend' : 'done');
    });
  }
  function badge(kind, id) { return '<span data-badge="' + kind + ':' + id + '"></span>'; }

  /* ================= camera ================= */
  var Cam = (function () {
    var stream = null, timer = null, on = false, decoder = null;
    function loadScript(src) { return new Promise(function (ok, bad) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = function () { bad(new Error('QR reader could not load – open the app once with internet')); }; document.head.appendChild(s); }); }
    function getDecoder() {
      if (decoder) return Promise.resolve(decoder);
      var p = ('BarcodeDetector' in window) ? BarcodeDetector.getSupportedFormats().then(function (f) {
        if (f.indexOf('qr_code') < 0) throw 0;
        var det = new BarcodeDetector({ formats: ['qr_code'] });
        return function (v) { return det.detect(v).then(function (c) { return c.length ? c[0].rawValue : null; }); };
      }) : Promise.reject(0);
      return p.catch(function () {
        return (window.jsQR ? Promise.resolve() : loadScript(JSQR_CDN)).then(function () {
          if (!window.jsQR) throw new Error('QR reader not available');
          var cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
          return function (v) {
            var w = v.videoWidth, h = v.videoHeight; if (!w || !h) return Promise.resolve(null);
            var k = Math.min(1, 640 / Math.max(w, h)); cv.width = Math.round(w * k); cv.height = Math.round(h * k);
            cx.drawImage(v, 0, 0, cv.width, cv.height);
            var img = cx.getImageData(0, 0, cv.width, cv.height), c = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
            return Promise.resolve(c ? c.data : null);
          };
        });
      }).then(function (d) { decoder = d; return d; });
    }
    function start(video, onCode, onErr) {
      stop(); on = true;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { onErr('This phone cannot open the camera here. Use "Choose table from list".'); return; }
      navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }).then(function (s) {
        if (!on) { s.getTracks().forEach(function (t) { t.stop(); }); return; }
        stream = s; video.srcObject = s; video.setAttribute('playsinline', ''); video.muted = true;
        return video.play().then(getDecoder).then(function (decode) {
          (function tick() {
            if (!on) return;
            decode(video).then(function (txt) { if (!on) return; if (txt) onCode(txt); else timer = setTimeout(tick, 150); })
              .catch(function () { timer = setTimeout(tick, 300); });
          })();
        });
      }).catch(function (e) {
        stop();
        onErr(e && e.name === 'NotAllowedError' ? 'Camera permission refused. Allow the camera for this app in the phone settings, or use "Choose table from list".'
          : 'Could not start the camera (' + (e && e.message ? e.message : e) + '). Use "Choose table from list".');
      });
    }
    function pause() { on = false; clearTimeout(timer); timer = null; }   // keep camera open, stop reading
    function stop() { pause(); if (stream) { stream.getTracks().forEach(function (t) { t.stop(); }); stream = null; } }
    return { start: start, stop: stop, pause: pause };
  })();

  /* ================= screens ================= */
  var current = null, onDataChange = null, liveT = null, homeT = null, busy = false;
  function go(fn) {
    var args = Array.prototype.slice.call(arguments, 1);
    Cam.stop(); clearInterval(liveT); clearTimeout(homeT); onDataChange = null; busy = false;
    current = function () { fn.apply(null, args); };
    current(); window.scrollTo(0, 0);
  }
  function draw(html) { app.innerHTML = html; status(); }
  function live() {
    clearInterval(liveT);
    liveT = setInterval(function () {
      autoEnd();
      document.querySelectorAll('[data-live]').forEach(function (el) { el.textContent = fDur(workMs(Number(el.getAttribute('data-live')), Date.now())); });
    }, 20000);
  }

  /* ---------- login / first setup ---------- */
  function screenLogin() {
    draw('<h1>Log in this phone</h1><p class="muted">Checking…</p>');
    if (!navigator.onLine) { draw('<h1>Log in this phone</h1><p class="warn">Logging in needs internet once. Connect to Wi-Fi or data, then try again.</p><button class="btn btn-light" id="re">↻ Try again</button>'); document.getElementById('re').onclick = function () { go(screenLogin); }; return; }
    rpc('field_status', {}).then(function (s) { if (s.has_staff_code) loginForm(); else setupForm(); })
      .catch(function (e) { draw('<h1>Log in this phone</h1><p class="warn">Cannot reach the database: ' + esc(e.message) + '</p><button class="btn btn-light" id="re">↻ Try again</button>'); document.getElementById('re').onclick = function () { go(screenLogin); }; });
  }
  function loginForm() {
    draw('<h1>Log in this phone</h1><p class="muted">Enter the <b>worker passcode</b>. You only do this once on each phone.</p>' +
      '<input id="pc" class="pin" type="password" inputmode="numeric" autocomplete="off" maxlength="12">' +
      '<button class="btn btn-start" id="ok">Log in</button>');
    var pc = document.getElementById('pc'), ok = document.getElementById('ok'); pc.focus();
    function doIt() {
      if (!pc.value) return toast('Enter the passcode');
      ok.disabled = true; ok.textContent = 'Logging in…';
      rpc('field_login', { p_code: pc.value, p_name: 'batang ' + navigator.userAgent.slice(0, 60) }).then(function (j) {
        if (j.error) throw new Error(errText(j.error));
        S.token = j.token; S.lastPull = null; persist();
        return sync();
      }).then(function () { if (S.token) go(screenHome); }).catch(function (e) { ok.disabled = false; ok.textContent = 'Log in'; pc.value = ''; toast(e.message); });
    }
    ok.onclick = doIt; pc.onkeydown = function (e) { if (e.key === 'Enter') doIt(); };
  }
  function setupForm() {
    draw('<h1>First-time setup</h1><p class="muted">No worker passcode exists yet. Admin: enter the <b>admin passcode</b> of the WKC QR system, then choose a new <b>worker passcode</b> (4–12 digits) that workers will use on their phones.</p>' +
      '<label>Admin passcode (QR system)<input id="a" class="pin" type="password" inputmode="numeric" autocomplete="off"></label>' +
      '<label>New worker passcode<input id="n1" class="pin" type="password" inputmode="numeric" autocomplete="off"></label>' +
      '<label>New worker passcode again<input id="n2" class="pin" type="password" inputmode="numeric" autocomplete="off"></label>' +
      '<button class="btn btn-start" id="ok">Save and log in</button>');
    document.getElementById('ok').onclick = function () {
      var a = document.getElementById('a').value, n1 = document.getElementById('n1').value, n2 = document.getElementById('n2').value;
      if (!/^[0-9]{4,12}$/.test(n1)) return toast('Worker passcode must be 4–12 digits');
      if (n1 !== n2) return toast('The two worker passcodes are different');
      rpc('field_set_staff_code', { p_admin: a, p_new: n1 }).then(function (j) {
        if (j.error) throw new Error(j.error === 'wrong' ? 'Wrong admin passcode' : errText(j.error));
        return rpc('field_login', { p_code: n1, p_name: 'batang setup' });
      }).then(function (j) {
        if (j.error) throw new Error(errText(j.error));
        S.token = j.token; S.lastPull = null; persist(); toast('Worker passcode saved'); return sync();
      }).then(function () { if (S.token) go(screenHome); }).catch(function (e) { toast(e.message); });
    };
  }

  /* ---------- home = camera ---------- */
  function screenHome() {
    autoEnd();
    var open = openJobs(), run = open.filter(function (j) { return running(j.id); }), paused = open.length - run.length;
    draw('<p class="center big" style="margin:4px 0 8px">Scan the QR at the table</p>' +
      '<div class="video-wrap"><video id="cam" playsinline muted></video><div class="aim"></div></div>' +
      '<p id="msg" class="scanmsg">Starting camera…</p>' +
      (run.length ? '<div class="card run">🔴 <b>' + run.length + ' job' + (run.length > 1 ? 's' : '') + ' working now</b><div class="muted">To END: scan the table where the work ended.</div></div>' : '') +
      (paused ? '<div class="card paused">⏸ <b>' + paused + ' unfinished job' + (paused > 1 ? 's' : '') + '</b><div class="muted">To CONTINUE: scan the table where you start again.</div></div>' : '') +
      '<div class="row"><button class="btn btn-light" id="pick">☰ Choose table from list</button><button class="btn btn-light" id="jobs">📋 Jobs & hours</button></div>');
    var v = document.getElementById('cam'), msg = document.getElementById('msg');
    function begin() {
      if (!document.getElementById('cam')) return;
      msg.textContent = 'Point the camera at the QR sticker'; msg.className = 'scanmsg';
      Cam.start(v, function (txt) {
        var loc = parseQR(txt);
        if (!loc) { Cam.pause(); msg.textContent = 'This is not a WKC table sticker'; msg.className = 'scanmsg err'; setTimeout(begin, 1800); return; }
        vib(); afterScan(loc);
      }, function (e) { msg.textContent = e; msg.className = 'scanmsg err'; });
    }
    begin();
    document.getElementById('pick').onclick = function () { go(screenPick, null); };
    document.getElementById('jobs').onclick = function () { go(screenJobs); };
    onDataChange = function () { go(screenHome); };
  }

  function screenPick(plotId) {
    if (!plotId) {
      var withTables = S.plots.filter(function (p) { return p.active && S.tables.some(function (t) { return t.plot_id === p.id && t.active; }); }).sort(natural);
      draw('<h1>Choose plot</h1><div class="grid">' + withTables.map(function (p) { return '<button class="btn" data-p="' + p.id + '">' + esc(p.name) + '</button>'; }).join('') + '</div>' +
        (withTables.length ? '' : '<p class="warn">No plots on this phone yet. Connect to internet once.</p>') +
        '<button class="btn btn-light" id="back">← Back to camera</button>');
      app.querySelectorAll('[data-p]').forEach(function (b) { b.onclick = function () { go(screenPick, b.getAttribute('data-p')); }; });
    } else {
      var tl = S.tables.filter(function (t) { return t.plot_id === plotId && t.active; }).sort(natural);
      draw('<h1>' + esc(plot(plotId).name) + ' – choose table</h1><div class="grid">' + tl.map(function (t) { return '<button class="btn" data-t="' + t.id + '">' + esc(t.name) + '</button>'; }).join('') + '</div>' +
        '<div class="row"><button class="btn btn-light" id="plots">← Plots</button><button class="btn btn-light" id="back">Camera</button></div>');
      app.querySelectorAll('[data-t]').forEach(function (b) { b.onclick = function () { var t = table(b.getAttribute('data-t')); afterScan({ id: t.id, label: tableLabel(t) }); }; });
      document.getElementById('plots').onclick = function () { go(screenPick, null); };
    }
    document.getElementById('back').onclick = function () { go(screenHome); };
  }

  /* ---------- after a scan: start / end / continue ---------- */
  function afterScan(loc) {
    autoEnd();
    var open = openJobs();
    if (!open.length) return startJob(loc);
    go(screenChoose, loc);
  }
  function screenChoose(loc) {
    var open = openJobs(), run = open.filter(function (j) { return running(j.id); }), paused = open.filter(function (j) { return !running(j.id); });
    draw('<div class="loc">📍 ' + esc(loc.label) + '</div>' +
      run.map(function (j) {
        var p = running(j.id);
        return '<div class="card run"><div>🔴 Working since <b>' + fTime(p.start_at) + '</b> · from <b>' + esc(p.start_label) + '</b></div>' +
          '<div class="clock" data-live="' + ts(p.start_at) + '">' + fDur(pMs(p)) + '</div>' +
          '<button class="btn btn-end" data-end="' + j.id + '">■ END this job here<small>then choose who worked</small></button></div>';
      }).join('') +
      paused.map(function (j) {
        var ps = periodsOf(j.id), last = ps[ps.length - 1];
        return '<div class="card paused"><div>⏸ Unfinished job started <b>' + fDT(j.created_at) + '</b> at ' + esc(j.start_label) + '</div>' +
          (last ? '<div class="muted">Last stopped at ' + esc(last.end_label) + ' · ' + fDT(last.end_at) + ' · ' + esc(names(jobWorkers(j.id))) + '</div>' : '') +
          (unnamed(j.id).length ? '<div class="warn">Not ended by 7pm – ended automatically. Who worked is not chosen yet.</div>' +
            '<button class="btn btn-end" data-end="' + j.id + '">■ END this job here<small>choose who worked</small></button>' : '') +
          '<button class="btn btn-cont" data-cont="' + j.id + '">↻ CONTINUE this job here</button></div>';
      }).join('') +
      '<button class="btn btn-start" id="new">▶ START NEW job here</button>' +
      '<button class="btn btn-light" id="cancel">✕ Cancel</button>');
    app.querySelectorAll('[data-end]').forEach(function (b) { b.onclick = function () { go(screenNames, b.getAttribute('data-end'), loc); }; });
    app.querySelectorAll('[data-cont]').forEach(function (b) { b.onclick = function () { askMissedDays(b.getAttribute('data-cont'), loc); }; });
    document.getElementById('new').onclick = function () { startJob(loc); };
    document.getElementById('cancel').onclick = function () { go(screenHome); };
    if (run.length) live();
  }

  function newPeriod(job, loc, at) {
    return { id: uid(), job_id: job.id, work_type: WORK_TYPE, start_at: at, end_at: null, start_table_id: loc.id, start_label: loc.label,
      end_table_id: null, end_label: null, end_action: null, worker_ids: [], device_id: S.device, deleted: false, auto: null };
  }
  function startJob(loc) {
    if (busy) return; busy = true;
    var now = nowIso();
    var job = { id: uid(), work_type: WORK_TYPE, status: 'open', start_table_id: loc.id, start_label: loc.label, end_table_id: null, end_label: null,
      created_at: now, finished_at: null, app: APP, device_id: S.device, deleted: false };
    var p = newPeriod(job, loc, now);
    saveLocal('jobs', job); saveLocal('periods', p);
    go(screenOk, { title: 'Job STARTED', icon: '▶', kind: 'periods', id: p.id,
      lines: [['Start table', loc.label], ['Time', fDT(now)]], note: 'When the work ends: open the app and scan the ending table.' });
  }
  // Days between the last scan of this job and today with no scan: counted 1:30pm-7pm (unless unticked).
  function missedDays(jid) {
    var ps = periodsOf(jid), last = ps[ps.length - 1], out = [];
    if (!last || !last.end_at) return out;
    for (var d = dayStart(last.end_at) + DAY; d < dayStart(Date.now()); d += DAY) out.push(d);
    return out;
  }
  function askMissedDays(jid, loc) {
    var days = missedDays(jid);
    if (!days.length) return continueJob(jid, loc, []);
    go(screenMissed, jid, loc, days);
  }
  function screenMissed(jid, loc, days) {
    var sel = days.slice();
    draw('<div class="loc">📍 ' + esc(loc.label) + '</div><h1>Days not scanned</h1>' +
      '<p>This job was not scanned on these days. They will be counted as work <b>1:30pm – 7pm</b>. Untick a day if nobody did this job that day.</p>' +
      '<div class="names">' + days.map(function (d) { return '<button class="btn name sel" data-d="' + d + '">' + fDate(d + 12 * HR) + '</button>'; }).join('') + '</div>' +
      '<button class="btn btn-cont" id="go">↻ CONTINUE this job here</button><button class="btn btn-light" id="cancel">✕ Cancel</button>');
    app.querySelectorAll('[data-d]').forEach(function (b) {
      b.onclick = function () { var d = Number(b.getAttribute('data-d')), i = sel.indexOf(d); if (i >= 0) sel.splice(i, 1); else sel.push(d); b.classList.toggle('sel', i < 0); };
    });
    document.getElementById('go').onclick = function () { continueJob(jid, loc, sel.slice().sort()); };
    document.getElementById('cancel').onclick = function () { go(screenHome); };
  }
  function continueJob(jid, loc, gapDays) {
    if (busy) return; busy = true;
    var j = S.jobs[jid];
    if (!j || j.status !== 'open' || running(jid)) { toast('This job changed. Please scan again.'); return go(screenHome); }
    var ps = periodsOf(jid), last = ps[ps.length - 1];
    gapDays.forEach(function (d) {
      saveLocal('periods', { id: uid(), job_id: j.id, work_type: WORK_TYPE, start_at: new Date(d + 13.5 * HR).toISOString(), end_at: new Date(d + 19 * HR).toISOString(),
        start_table_id: last ? last.end_table_id : null, start_label: last ? last.end_label : j.start_label, end_table_id: loc.id, end_label: loc.label,
        end_action: 'stop', auto: 'gap', worker_ids: [], device_id: S.device, deleted: false });
    });
    var now = nowIso(), p = newPeriod(j, loc, now);
    saveLocal('periods', p);
    var lines = [['Job started', fDT(j.created_at) + ' at ' + j.start_label], ['Now at', loc.label], ['Time', fDT(now)]];
    if (gapDays.length) lines.push(['Days not scanned', gapDays.map(function (d) { return fDate(d + 12 * HR); }).join(', ') + ' (1:30pm–7pm each)']);
    lines.push(['Job time so far', fDur(jobMs(jid))]);
    go(screenOk, { title: 'Job CONTINUED', icon: '↻', kind: 'periods', id: p.id, lines: lines,
      note: unnamed(jid).length ? 'Names for the earlier days are chosen when you END this job.' : '' });
  }

  /* ---------- end: choose workers, then finished / not finished ---------- */
  function screenNames(jid, loc) {
    var p = running(jid);
    var prev = periodsOf(jid).filter(function (x) { return x.end_at && (x.worker_ids || []).length; }).pop(), also = unnamed(jid);
    var sel = prev ? prev.worker_ids.filter(function (w) { return S.workers.some(function (x) { return x.id === w && x.active; }); }) : [];
    if (!p && !also.length) { toast('This job is not running any more.'); return go(screenHome); }
    var endAt = Date.now();
    draw('<div class="card">' + (p ? '<div><b>' + esc(p.start_label) + '</b> → <b>' + esc(loc.label) + '</b></div>' +
      '<div>' + fTime(p.start_at) + ' – ' + fTime(endAt) + ' · <b>' + fDur(workMs(p.start_at, endAt)) + '</b>' + (workMs(p.start_at, endAt) < endAt - ts(p.start_at) - 60000 ? ' <span class="muted">(lunch / after 7pm not counted)</span>' : '') + '</div>' : '<div>📍 <b>' + esc(loc.label) + '</b></div>') +
      (also.length ? '<div class="warn">' + (p ? 'The same names are also used for: ' : 'Names for: ') + also.map(function (x) { return esc(periodText(x)); }).join(' · ') + '</div>' : '') + '</div>' +
      '<h1>Who did this work?</h1><p class="muted">Tap every name.</p>' +
      '<div class="names">' + activeWorkers().map(function (w) {
        return '<button class="btn name' + (sel.indexOf(w.id) >= 0 ? ' sel' : '') + '" data-w="' + w.id + '">' + esc(w.name) + '</button>';
      }).join('') + '</div>' +
      (activeWorkers().length ? '' : '<p class="warn">No workers on this phone yet. Connect to internet once.</p>') +
      '<div class="sticky"><p class="center muted" id="cnt"></p><div class="row">' +
      '<button class="btn btn-finish" id="fin">✔ FINISHED<small>job complete</small></button>' +
      '<button class="btn btn-stop" id="stop">⏸ NOT finished<small>continue another time</small></button></div>' +
      '<button class="btn btn-light" id="cancel">✕ Cancel</button></div>');
    var cnt = document.getElementById('cnt'), fin = document.getElementById('fin'), st = document.getElementById('stop');
    function upd() { cnt.textContent = sel.length ? sel.length + ' worker' + (sel.length > 1 ? 's' : '') + ' selected' : 'Select at least one name'; fin.disabled = st.disabled = !sel.length; }
    app.querySelectorAll('[data-w]').forEach(function (b) {
      b.onclick = function () { var id = b.getAttribute('data-w'), i = sel.indexOf(id); if (i >= 0) sel.splice(i, 1); else sel.push(id); b.classList.toggle('sel', i < 0); upd(); };
    });
    upd();
    fin.onclick = function () { endJob(jid, p ? p.id : null, loc, true, sel.slice()); };
    st.onclick = function () { endJob(jid, p ? p.id : null, loc, false, sel.slice()); };
    document.getElementById('cancel').onclick = function () { go(screenHome); };
  }
  function endJob(jid, pid, loc, finish, ids) {
    if (busy || !ids.length) return; busy = true;
    var p = pid ? S.periods[pid] : null, j = S.jobs[jid];
    if (pid && (!p || p.end_at)) { toast('This work period was already ended.'); return go(screenHome); }
    var now = nowIso();
    var also = unnamed(jid);
    also.forEach(function (x) { saveLocal('periods', Object.assign({}, x, { worker_ids: ids })); });
    if (p) saveLocal('periods', Object.assign({}, p, { end_at: now, end_table_id: loc.id, end_label: loc.label, end_action: finish ? 'finish' : 'stop', worker_ids: ids }));
    if (finish) saveLocal('jobs', Object.assign({}, j, { status: 'finished', finished_at: now, end_table_id: loc.id, end_label: loc.label }));
    var lines = p ? [['From', p.start_label], ['To', loc.label], ['This time', fTime(p.start_at) + ' – ' + fTime(now) + ' (' + fDur(workMs(p.start_at, now)) + ')'], ['Workers', names(ids)]]
      : [['At', loc.label], ['Workers', names(ids)]];
    if (also.length) lines.push(['Also for', also.map(periodText).join(', ')]);
    if (periodsOf(jid).length > 1) {
      lines.push([finish ? 'Whole job' : 'Job so far', j.start_label + ' → ' + loc.label], ['Total job time', fDur(jobMs(jid))],
        ['Each worker', jobWorkers(jid).map(function (w) { return workerName(w) + ' ' + fDur(workerJobMs(jid, w)); }).join(', ')]);
    }
    var badgeId = pid || (also.length ? also[also.length - 1].id : null);
    go(screenOk, { title: finish ? 'Job FINISHED' : 'Stopped – not finished', icon: finish ? '✔' : '⏸', kind: badgeId ? 'periods' : 'jobs', id: badgeId || jid, lines: lines,
      note: finish ? '' : 'The job stays open. Next time scan the table where you start again and tap "CONTINUE".' });
  }

  function screenOk(c) {
    draw('<div class="ok"><div class="ok-icon">✅</div><h1>' + c.icon + ' ' + esc(c.title) + '</h1>' +
      '<table class="kv">' + c.lines.map(function (l) { return '<tr><th>' + esc(l[0]) + '</th><td>' + esc(l[1]) + '</td></tr>'; }).join('') + '</table>' +
      (c.note ? '<p class="warn">' + esc(c.note) + '</p>' : '') +
      '<p>💾 Saved on this phone · ' + badge(c.kind, c.id) + '</p></div>' +
      '<button class="btn btn-start" id="done">OK</button><p class="muted center">Back to the camera in 15 s</p>');
    status();
    document.getElementById('done').onclick = function () { go(screenHome); };
    homeT = setTimeout(function () { go(screenHome); }, 15000);
  }

  /* ---------- jobs & hours ---------- */
  function screenJobs() {
    var open = openJobs(), since = Date.now() - 14 * 86400000, per = {};
    Object.keys(S.periods).forEach(function (k) {
      var p = S.periods[k]; if (p.deleted || !p.end_at || ts(p.start_at) < since) return;
      var d = dayKey(p.start_at);
      (p.worker_ids || []).forEach(function (w) { var o = per[w] = per[w] || {}; o[d] = (o[d] || 0) + pMs(p); });
    });
    var days = []; for (var i = 0; i < 7; i++) days.push(dayKey(Date.now() - i * 86400000));
    var ws = Object.keys(per).sort(function (a, b) { return workerName(a).localeCompare(workerName(b)); });
    draw('<h1>Jobs & hours</h1>' +
      '<h2>Open jobs</h2>' + (open.length ? open.map(function (j) {
        var r = running(j.id), ps = periodsOf(j.id), last = ps[ps.length - 1];
        return '<div class="card ' + (r ? 'run' : 'paused') + '"><div>' + (r ? '🔴 Working since ' + fDT(r.start_at) + ' at <b>' + esc(r.start_label) + '</b>' : '⏸ Stopped at <b>' + esc(last ? last.end_label : '') + '</b> · ' + (last ? fDT(last.end_at) : '')) + '</div>' +
          '<div class="muted">Job started ' + fDT(j.created_at) + ' at ' + esc(j.start_label) + ' · job time ' + fDur(jobMs(j.id)) + (jobWorkers(j.id).length ? ' · ' + esc(names(jobWorkers(j.id))) : '') + '</div>' +
          (r ? '' : '<button class="btn btn-light btn-small" data-close="' + j.id + '">✔ Mark as finished (no more work)</button>') + ' ' + badge('jobs', j.id) + '</div>';
      }).join('') : '<p class="muted">No open jobs.</p>') +
      '<h2>Hours per worker (last 7 days)</h2>' + (ws.length ? '<div style="overflow-x:auto"><table class="list"><tr><th>Worker</th>' + days.map(function (d) { return '<th>' + fDate(d + 'T12:00:00') + '</th>'; }).join('') + '</tr>' +
        ws.map(function (w) { return '<tr><td><b>' + esc(workerName(w)) + '</b></td>' + days.map(function (d) { return '<td>' + (per[w][d] ? fDur(per[w][d]) : '–') + '</td>'; }).join('') + '</tr>'; }).join('') + '</table></div>'
        : '<p class="muted">No finished work yet.</p>') +
      '<p class="muted">Each worker gets the time of every period where their name was chosen at the end scan. Lunch 1:00–1:30pm and time after 7pm are not counted. A job not ended by 7pm is ended automatically at 7pm and continues next time.</p>' +
      '<div class="row"><button class="btn btn-light" id="sync">↻ Sync now</button><button class="btn btn-start" id="back">📷 Back to camera</button></div>' +
      '<p class="muted center">Phone ID ' + esc(S.device.slice(0, 8)) + '</p>');
    app.querySelectorAll('[data-close]').forEach(function (b) {
      b.onclick = function () {
        var j = S.jobs[b.getAttribute('data-close')];
        if (!j || running(j.id) || !confirm('Mark this job as finished? It was started ' + fDT(j.created_at) + ' at ' + j.start_label + '.')) return;
        var ps = periodsOf(j.id), last = ps[ps.length - 1];
        saveLocal('jobs', Object.assign({}, j, { status: 'finished', finished_at: nowIso(), end_table_id: last ? last.end_table_id : null, end_label: last ? last.end_label : null }));
        toast('Job marked finished'); go(screenJobs);
      };
    });
    document.getElementById('sync').onclick = function () { sync().then(function () { toast(syncErr ? syncErr : 'Synced'); }); };
    document.getElementById('back').onclick = function () { go(screenHome); };
    onDataChange = function () { go(screenJobs); };
  }

  /* ================= start ================= */
  document.getElementById('homeBtn').onclick = function () { go(S.token ? screenHome : screenLogin); };
  document.getElementById('syncbar').onclick = function () { if (S.token) sync(); else go(screenLogin); };
  window.addEventListener('online', function () { status(); sync(); });
  window.addEventListener('offline', status);
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { Cam.stop(); return; }
    sync();
    if (current && app.querySelector('#cam')) current();   // camera turns on again when the app comes back
  });
  // Another tab/phone window changed the saved data
  window.addEventListener('storage', function (e) { if (e.key === LS) { S = load(); if (current) current(); } });
  setInterval(function () { autoEnd(); sync(); }, 60000);

  if (!KEY) { draw('<p class="warn">The app is not connected to the database (config missing).</p>'); return; }
  autoEnd();
  go(S.token ? screenHome : screenLogin);
  sync();

  if ('serviceWorker' in navigator && window.isSecureContext) {
    var had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      document.addEventListener('visibilitychange', function () { if (!document.hidden) reg.update().catch(function () {}); });
    }).catch(function () {});
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (!had) { had = true; return; }
      if (app.querySelector('#cam')) location.reload();   // new version: reload when on the camera screen
    });
  }
  window.WKCBB = { S: function () { return S; }, sync: sync, afterScan: afterScan, parseQR: parseQR, workMs: workMs, autoEnd: autoEnd };   // for testing
})();
