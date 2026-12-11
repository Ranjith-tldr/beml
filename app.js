/* StreetQuest UI */
(() => {
  'use strict';
  const E = window.Engine;
  const KEY = 'streetquest.v1';
  const DEFAULT_CENTER = [12.969, 77.716]; // Brookfield, Bengaluru (approx.) — you draw the exact area
  const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  const COLORS = { done: '#16a34a', partial: '#f59e0b', todo: '#e05d5d' };
  const LEVELS = [[0, 'Rookie'], [10, 'Scout'], [25, 'Explorer'], [50, 'Pathfinder'], [75, 'Legend'], [100, 'Layout Master']];

  const $ = (id) => document.getElementById(id);
  const fmtKm = (m) => (m / 1000).toFixed(m < 10000 ? 2 : 1);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- state ----------
  let store = load();
  let tracker = null;
  let segLayers = [];
  let segState = [];

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY));
      if (s) return Object.assign(defaults(), s, { settings: Object.assign(defaults().settings, s.settings || {}) });
    } catch (e) { /* ignore */ }
    return defaults();
  }
  function defaults() {
    return { boundary: null, segments: null, achieved: [], rides: [], settings: { radius: 18, maxAcc: 25, sound: true, vibrate: true, includeService: false } };
  }
  function save() {
    if (tracker) { store.segments = tracker.serializeSegments(); store.achieved = [...tracker.achieved]; }
    try { localStorage.setItem(KEY, JSON.stringify(store)); }
    catch (e) { toast('⚠️ Could not save progress (storage full?)'); }
  }

  // ---------- map ----------
  const map = L.map('map', { zoomControl: false, attributionControl: true, preferCanvas: true }).setView(DEFAULT_CENTER, 16);
  L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
    maxZoom: 20, subdomains: 'abcd',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
  }).addTo(map);
  const renderer = L.canvas({ padding: 0.5, tolerance: 8 });
  const segGroup = L.layerGroup().addTo(map);
  const boundaryLayer = L.polygon([], { color: '#2563eb', weight: 2, dashArray: '6 6', fill: false, interactive: false }).addTo(map);
  const trackLayer = L.polyline([], { color: '#2563eb', weight: 3, opacity: 0.7, interactive: false }).addTo(map);
  const targetLayer = L.layerGroup().addTo(map);
  const meIcon = L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [18, 18], iconAnchor: [9, 9] });
  let meMarker = null, accCircle = null;

  function drawSegments() {
    segGroup.clearLayers();
    segLayers = []; segState = [];
    if (!tracker) return;
    tracker.segments.forEach((s, i) => {
      const st = stateOf(s);
      const pl = L.polyline(s.coords, { renderer, color: COLORS[st], weight: 6, opacity: 0.9, lineCap: 'round' });
      pl.on('click', () => {
        const pc = Math.round((100 * s.hitCount) / s.samples.length);
        pl.bindPopup(`<b>${esc(s.name || 'Unnamed road')}</b><br>${Math.round(s.length)} m block · ${s.done ? '✅ done' : pc + '% covered'}${s.deadEnd ? '<br>🔚 dead end' : ''}`).openPopup();
      });
      pl.addTo(segGroup);
      segLayers[i] = pl; segState[i] = st;
    });
  }
  const stateOf = (s) => (s.done ? 'done' : s.hitCount > 0 ? 'partial' : 'todo');
  function refreshColors() {
    if (!tracker) return;
    tracker.segments.forEach((s, i) => {
      const st = stateOf(s);
      if (st !== segState[i]) { segState[i] = st; segLayers[i].setStyle({ color: COLORS[st] }); }
    });
  }

  // ---------- HUD ----------
  function updateHud() {
    if (!tracker) {
      $('pct').textContent = '0%'; $('sub').textContent = 'Set up your area to start'; $('level').textContent = '';
      $('bar').firstElementChild.style.width = '0'; return;
    }
    const st = tracker.stats();
    const pct = st.pct >= 99.95 && st.doneCount < st.total ? 99.9 : st.pct;
    $('pct').textContent = (pct >= 10 || pct === 0 ? Math.floor(pct) : (Math.floor(pct * 10) / 10).toFixed(1)) + '%';
    $('sub').innerHTML = `${st.streetsDone}/${st.streetsTotal} streets · ${fmtKm(st.totalLength - st.doneLen)} km left`;
    $('bar').firstElementChild.style.width = pct + '%';
    const lvl = LEVELS.filter(([p]) => st.pct >= p || (p === 100 && st.doneCount === st.total)).pop();
    $('level').textContent = '⭐ ' + lvl[1] + (streak() > 1 ? ` · 🔥${streak()}d` : '');
  }
  function streak() {
    const days = new Set(store.rides.filter((r) => r.newSegs > 0 || r.km > 0.3).map((r) => new Date(r.start).toDateString()));
    let n = 0; const d = new Date();
    if (!days.has(d.toDateString())) d.setDate(d.getDate() - 1);
    while (days.has(d.toDateString())) { n++; d.setDate(d.getDate() - 1); }
    return n;
  }

  // ---------- feedback ----------
  let audio = null;
  function initAudio() {
    if (audio) return;
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audio = null; }
  }
  function tone(freqs, dur = 0.12, gap = 0.09) {
    if (!store.settings.sound || !audio) return;
    if (audio.state === 'suspended') audio.resume();
    const t0 = audio.currentTime;
    freqs.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      o.type = 'triangle'; o.frequency.value = f;
      const s = t0 + i * gap;
      g.gain.setValueAtTime(0.0001, s); g.gain.exponentialRampToValueAtTime(0.35, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + dur);
      o.connect(g).connect(audio.destination); o.start(s); o.stop(s + dur + 0.02);
    });
  }
  const buzz = (p) => { if (store.settings.vibrate && navigator.vibrate) navigator.vibrate(p); };

  function toast(html, cls = '', ms = 2600) {
    const el = document.createElement('div');
    el.className = 'toast ' + cls; el.innerHTML = html;
    const box = $('toasts');
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), ms);
  }

  let ride = null;
  function handleEvents(events, quiet = false) {
    if (!events.length) return;
    let segs = 0;
    for (const ev of events) {
      if (ev.type === 'segment') { segs++; if (ride) { ride.newSegs++; ride.newLen += ev.seg.length; } }
      else if (ev.type === 'street') {
        if (!quiet) { toast(`✅ ${esc(ev.name)} complete!`, 'good', 3500); tone([660, 880, 1100], 0.15, 0.1); buzz([80, 60, 80]); }
      } else if (ev.type === 'milestone') {
        const m = ev.milestone;
        toast(`<span class="ic">${m.icon}</span>${esc(m.title)}<br><small style="font-weight:500">${esc(m.desc)}</small>`, 'big', 5000);
        if (!quiet) { tone([523, 659, 784, 1047], 0.22, 0.13); buzz([200, 80, 200, 80, 400]); }
      }
    }
    if (segs && !quiet && !events.some((e) => e.type !== 'segment')) {
      toast(`+${segs} new block${segs > 1 ? 's' : ''}`, '', 1600); tone([880], 0.1); buzz(60);
    }
    refreshColors(); updateHud();
  }

  // ---------- ride / GPS ----------
  let watchId = null, wakeLock = null, timer = null, lastSave = 0;
  async function keepAwake() {
    try { if ('wakeLock' in navigator) { wakeLock = await navigator.wakeLock.request('screen'); } }
    catch (e) { /* user may have battery saver on */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && ride && !wakeLock) keepAwake();
    if (document.visibilityState === 'hidden') save();
  });

  function startRide() {
    if (!tracker) { toast('Set up your area first'); return openSetup(); }
    if (!('geolocation' in navigator)) return toast('This browser has no GPS access');
    initAudio(); tone([440, 660], 0.1);
    ride = { start: Date.now(), km: 0, newSegs: 0, newLen: 0, last: null, track: [] };
    tracker.resetTrail();
    trackLayer.setLatLngs([]);
    keepAwake().then(() => { if (!('wakeLock' in navigator)) toast('⚠️ Keep the screen on manually (no wake-lock support)', '', 4000); });
    watchId = navigator.geolocation.watchPosition(onFix, onGpsError, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
    $('rideBtn').textContent = '■ Stop ride'; $('rideBtn').classList.add('stop');
    $('ridebox').classList.add('on');
    timer = setInterval(tickRide, 1000);
    followMe = true;
  }
  function stopRide() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null; clearInterval(timer);
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    $('rideBtn').textContent = '▶ Start ride'; $('rideBtn').classList.remove('stop');
    $('ridebox').classList.remove('on');
    if (ride) {
      const r = { start: ride.start, end: Date.now(), km: +ride.km.toFixed(2), newSegs: ride.newSegs, newKm: +(ride.newLen / 1000).toFixed(2) };
      if (r.km > 0.05 || r.newSegs) store.rides.unshift(r);
      store.rides = store.rides.slice(0, 200);
      save();
      toast(`🏍️ Ride saved: ${r.km} km · ${r.newSegs} new blocks (${r.newKm} km new)`, 'good', 5000);
      ride = null;
    }
    updateHud();
  }
  function tickRide() {
    if (!ride) return;
    const s = Math.floor((Date.now() - ride.start) / 1000);
    $('rTime').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    $('rKm').textContent = ride.km.toFixed(1);
    $('rNew').textContent = ride.newSegs;
    if (Date.now() - lastSave > 15000) { save(); lastSave = Date.now(); }
  }
  let followMe = true;
  map.on('dragstart', () => { followMe = false; });

  function onFix(pos) {
    const c = pos.coords, p = [c.latitude, c.longitude];
    showMe(p, c.accuracy);
    $('rAcc').textContent = Math.round(c.accuracy);
    const good = c.accuracy <= store.settings.maxAcc;
    $('gpsdot').style.background = good ? '#22c55e' : '#f59e0b';
    if (followMe) map.panTo(p, { animate: true });
    if (!ride || !good) return;
    if (ride.last) {
      const d = E.dist(ride.last, p);
      if (d > 150) tracker.resetTrail(); // GPS jumped; don't paint roads in between
      else ride.km += d / 1000;
    }
    ride.last = p;
    ride.track.push(p);
    trackLayer.addLatLng(p);
    handleEvents(tracker.feed(p));
  }
  function onGpsError(err) {
    $('gpsdot').style.background = '#dc2626';
    if (err.code === 1) { toast('📍 Location permission denied. Allow it in browser settings.', '', 5000); stopRide(); }
    else toast('📍 Waiting for GPS…', '', 1500);
  }
  function showMe(p, acc) {
    if (!meMarker) {
      meMarker = L.marker(p, { icon: meIcon, interactive: false, zIndexOffset: 1000 }).addTo(map);
      accCircle = L.circle(p, { radius: acc, color: '#38bdf8', weight: 1, fillOpacity: 0.08, interactive: false }).addTo(map);
    } else { meMarker.setLatLng(p); accCircle.setLatLng(p).setRadius(acc); }
  }

  $('rideBtn').onclick = () => (ride ? stopRide() : startRide());
  $('locBtn').onclick = () => {
    followMe = true;
    if (meMarker) return map.setView(meMarker.getLatLng(), Math.max(map.getZoom(), 17));
    navigator.geolocation.getCurrentPosition((pos) => {
      const p = [pos.coords.latitude, pos.coords.longitude];
      showMe(p, pos.coords.accuracy); map.setView(p, 17);
    }, () => toast('Could not get your location'), { enableHighAccuracy: true, timeout: 15000 });
  };

  // ---------- next street ----------
  $('nextBtn').onclick = () => {
    if (!tracker) return openSetup();
    const from = meMarker ? [meMarker.getLatLng().lat, meMarker.getLatLng().lng] : [map.getCenter().lat, map.getCenter().lng];
    const n = tracker.nearestUndone(from);
    targetLayer.clearLayers();
    if (!n) return toast('👑 Nothing left. You rode it all!');
    L.polyline(n.seg.coords, { color: '#a855f7', weight: 11, opacity: 0.55, interactive: false }).addTo(targetLayer);
    L.circleMarker(n.point, { radius: 8, color: '#a855f7', fillOpacity: 0.9, interactive: false }).addTo(targetLayer);
    followMe = false;
    map.fitBounds(L.latLngBounds([from, n.point]).pad(0.4), { maxZoom: 18 });
    const name = n.seg.name || 'Unnamed road';
    $('targetText').innerHTML = `🎯 <b>${esc(name)}</b> · ${n.distance < 1000 ? Math.round(n.distance) + ' m' : (n.distance / 1000).toFixed(1) + ' km'} away`;
    $('targetNav').href = `https://www.google.com/maps/dir/?api=1&destination=${n.point[0].toFixed(6)},${n.point[1].toFixed(6)}&travelmode=driving`;
    $('target').classList.add('on');
  };
  $('targetClose').onclick = () => { $('target').classList.remove('on'); targetLayer.clearLayers(); };

  // ---------- setup (draw boundary + fetch streets) ----------
  let drawing = false, drawPts = [];
  const drawLine = L.polygon([], { color: '#2563eb', weight: 3, fillOpacity: 0.08, interactive: false }).addTo(map);
  const drawMarkers = L.layerGroup().addTo(map);
  function openSetup() {
    if (ride) return toast('Stop the ride first');
    closeSheet(); $('welcome').classList.remove('on');
    drawing = true; drawPts = store.boundary ? store.boundary.slice() : [];
    $('incService').checked = !!store.settings.includeService;
    $('setup').classList.add('on'); $('controls').style.display = 'none';
    redrawDraft();
  }
  function closeSetup() {
    drawing = false; drawPts = []; redrawDraft();
    $('setup').classList.remove('on'); $('controls').style.display = '';
  }
  function redrawDraft() {
    drawLine.setLatLngs(drawPts);
    drawMarkers.clearLayers();
    drawPts.forEach((p) => L.circleMarker(p, { radius: 6, color: '#2563eb', fillColor: '#fff', fillOpacity: 1, interactive: false }).addTo(drawMarkers));
    $('setupText').textContent = drawPts.length < 3
      ? `Tap the map to drop corners around BEML Layout (${drawPts.length}/3 minimum). Then load the streets.`
      : `${drawPts.length} corners. Keep tapping to refine, or load the streets.`;
  }
  map.on('click', (e) => { if (drawing) { drawPts.push([e.latlng.lat, e.latlng.lng]); redrawDraft(); } });
  $('undoPt').onclick = () => { drawPts.pop(); redrawDraft(); };
  $('clearPt').onclick = () => { drawPts = []; redrawDraft(); };
  $('cancelSetup').onclick = closeSetup;
  $('loadStreets').onclick = async () => {
    if (drawPts.length < 3) return toast('Drop at least 3 corners');
    const hasProgress = tracker && tracker.segments.some((s) => s.hitCount > 0);
    if (hasProgress && !confirm('Reloading streets resets street progress (ride history stays). Continue?')) return;
    const btn = $('loadStreets'); btn.disabled = true; btn.textContent = 'Loading…';
    store.settings.includeService = $('incService').checked;
    try {
      const q = E.buildOverpassQuery(drawPts, { includeService: store.settings.includeService });
      let data = null, lastErr = null;
      for (const url of OVERPASS) {
        try {
          const res = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(q), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          data = await res.json(); break;
        } catch (e) { lastErr = e; }
      }
      if (!data) throw lastErr || new Error('No response');
      const segs = E.buildSegments(data, drawPts, { maxLen: 80 });
      if (!segs.length) throw new Error('No streets found inside that area');
      store.boundary = drawPts.slice();
      store.achieved = [];
      tracker = new E.Tracker(segs, { radius: store.settings.radius }, []);
      save();
      closeSetup(); applyBoundary(); drawSegments(); updateHud();
      map.fitBounds(boundaryLayer.getBounds(), { padding: [20, 20] });
      const st = tracker.stats();
      toast(`🗺️ ${st.total} blocks on ${st.streetsTotal} named streets · ${fmtKm(st.totalLength)} km to ride`, 'good', 6000);
    } catch (e) {
      toast('⚠️ Could not load streets: ' + esc(e.message || e), '', 6000);
    } finally { btn.disabled = false; btn.textContent = 'Load streets'; }
  };
  function applyBoundary() { boundaryLayer.setLatLngs(store.boundary || []); }

  // ---------- sheet: progress / badges / streets / menu ----------
  let tab = 'progress';
  function openSheet(t) { tab = t || tab; renderSheet(); $('sheet').classList.add('on'); }
  function closeSheet() { $('sheet').classList.remove('on'); }
  $('sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
  $('menuBtn').onclick = () => openSheet();

  function renderSheet() {
    const tabs = [['progress', '📊 Progress'], ['badges', '🏆 Badges'], ['streets', '🛣️ Streets'], ['menu', '⚙️ More']];
    let h = `<div class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? 'active' : ''}">${l}</button>`).join('')}</div>`;
    const st = tracker ? tracker.stats() : null;
    if (tab === 'progress') {
      if (!st) h += '<p>No area set yet.</p><button class="primary" data-act="setup" style="width:100%">Draw my area</button>';
      else {
        const totKm = store.rides.reduce((a, r) => a + r.km, 0);
        h += `<div class="stats">
          <div><b>${(Math.floor(st.pct * 10) / 10).toFixed(1)}%</b><small>of road length</small></div>
          <div><b>${st.doneCount}/${st.total}</b><small>blocks done</small></div>
          <div><b>${st.streetsDone}/${st.streetsTotal}</b><small>named streets done</small></div>
          <div><b>${fmtKm(st.doneLen)} / ${fmtKm(st.totalLength)}</b><small>km covered</small></div>
          <div><b>${store.rides.length}</b><small>rides</small></div>
          <div><b>${totKm.toFixed(1)} km</b><small>total ridden · 🔥 ${streak()} day streak</small></div></div>
          <h3>Recent rides</h3>` +
          (store.rides.slice(0, 15).map((r) => `<div class="ride">${new Date(r.start).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · ${r.km} km · <b style="color:#4ade80">+${r.newSegs}</b> blocks (${r.newKm} km new)</div>`).join('') || '<p style="color:#94a3b8">No rides yet.</p>');
      }
    } else if (tab === 'badges') {
      const got = new Set(tracker ? tracker.achieved : []);
      h += E.MILESTONES.map((m) => `<div class="badge ${got.has(m.id) ? 'got' : ''}"><div class="ic">${got.has(m.id) ? m.icon : '🔒'}</div><div><b>${esc(m.title)}</b><small>${esc(m.desc)}</small></div></div>`).join('');
    } else if (tab === 'streets') {
      if (!tracker) h += '<p>No area set yet.</p>';
      else {
        const rows = tracker.streets().sort((a, b) => (a.name.startsWith('(') ? 1 : 0) - (b.name.startsWith('(') ? 1 : 0) || b.pct - a.pct || a.name.localeCompare(b.name, undefined, { numeric: true }));
        h += `<p style="color:#94a3b8;font-size:13px">Tap a street to show it on the map.</p>` + rows.map((r) => `<div class="street" data-street="${esc(r.name)}"><span>${r.pct >= 99.95 ? '✅' : r.pct > 0 ? '🟡' : '⚪'}</span><span class="nm">${esc(r.name)}</span><span class="mini"><div style="width:${r.pct}%"></div></span><span class="pc">${Math.floor(r.pct)}%</span></div>`).join('');
      }
    } else if (tab === 'menu') {
      const s = store.settings;
      h += `<div class="menu">
        <button data-act="setup">🗺️ Redraw area / reload streets</button>
        <button data-act="gpx">📥 Import GPX ride(s) (from another app)</button>
        <button data-act="export">💾 Export progress backup</button>
        <button data-act="import">📂 Restore progress backup</button>
        <button data-act="reset" style="color:#fca5a5">🧹 Reset street progress</button></div>
        <h3>Settings</h3>
        <div class="set"><span>Match radius <b id="vRad">${s.radius}</b> m</span><input type="range" min="10" max="30" step="1" value="${s.radius}" data-set="radius"></div>
        <div class="set"><span>Ignore GPS worse than <b id="vAcc">${s.maxAcc}</b> m</span><input type="range" min="10" max="60" step="5" value="${s.maxAcc}" data-set="maxAcc"></div>
        <div class="set"><span>Sound chimes</span><input type="checkbox" ${s.sound ? 'checked' : ''} data-set="sound"></div>
        <div class="set"><span>Vibrate (Android)</span><input type="checkbox" ${s.vibrate ? 'checked' : ''} data-set="vibrate"></div>
        <p style="color:#94a3b8;font-size:12px;margin-top:16px">A block counts as done when you pass within the match radius of 80% of it. A smaller radius is stricter; raise it if the GPS is jumpy. Street data © OpenStreetMap contributors.</p>`;
    }
    $('sheetCard').innerHTML = h;
  }
  $('sheetCard').addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab],[data-act],[data-street]');
    if (!t) return;
    if (t.dataset.tab) { tab = t.dataset.tab; renderSheet(); return; }
    if (t.dataset.street) {
      const name = t.dataset.street === '(unnamed roads)' ? '' : t.dataset.street;
      const segs = tracker.segments.filter((s) => s.name === name);
      targetLayer.clearLayers();
      segs.forEach((s) => L.polyline(s.coords, { color: '#a855f7', weight: 11, opacity: 0.5, interactive: false }).addTo(targetLayer));
      followMe = false;
      map.fitBounds(L.latLngBounds(segs.flatMap((s) => s.coords)).pad(0.3), { maxZoom: 18 });
      closeSheet(); return;
    }
    const a = t.dataset.act;
    if (a === 'setup') openSetup();
    else if (a === 'gpx') $('gpxFile').click();
    else if (a === 'import') $('importFile').click();
    else if (a === 'export') exportBackup();
    else if (a === 'reset') {
      if (!tracker || !confirm('Reset all street progress and badges? Ride history stays.')) return;
      tracker.segments.forEach((s) => { s.hits = ''; });
      tracker = new E.Tracker(tracker.segments.map((s) => ({ ...s, hits: '' })), { radius: store.settings.radius }, []);
      save(); drawSegments(); updateHud(); renderSheet();
    }
  });
  $('sheetCard').addEventListener('input', (e) => {
    const k = e.target.dataset.set; if (!k) return;
    const s = store.settings;
    if (e.target.type === 'checkbox') s[k] = e.target.checked; else s[k] = +e.target.value;
    if (k === 'radius') { $('vRad').textContent = s.radius; if (tracker) { save(); tracker = new E.Tracker(store.segments, { radius: s.radius }, store.achieved); drawSegments(); } }
    if (k === 'maxAcc') $('vAcc').textContent = s.maxAcc;
    save();
  });

  // ---------- GPX import & backups ----------
  $('gpxFile').onchange = async (e) => {
    if (!tracker) { toast('Set up your area first'); return; }
    for (const f of e.target.files) {
      const pts = E.parseGPX(await f.text());
      if (!pts.length) { toast(`No track points in ${esc(f.name)}`); continue; }
      ride = { start: pts[0].time || Date.now(), km: 0, newSegs: 0, newLen: 0, last: null, track: [] };
      tracker.resetTrail();
      const events = [];
      for (const pt of pts) {
        const p = [pt.lat, pt.lng];
        if (ride.last) { const d = E.dist(ride.last, p); if (d > 150) tracker.resetTrail(); else ride.km += d / 1000; }
        ride.last = p;
        events.push(...tracker.feed(p));
      }
      handleEvents(events, true);
      const r = { start: ride.start, end: pts[pts.length - 1].time || Date.now(), km: +ride.km.toFixed(2), newSegs: ride.newSegs, newKm: +(ride.newLen / 1000).toFixed(2), gpx: f.name };
      store.rides.unshift(r); store.rides.sort((a, b) => b.start - a.start);
      ride = null;
      toast(`📥 ${esc(f.name)}: ${r.km} km · +${r.newSegs} blocks`, 'good', 4500);
    }
    save(); refreshColors(); updateHud(); e.target.value = '';
    if ($('sheet').classList.contains('on')) renderSheet();
  };
  function exportBackup() {
    save();
    const blob = new Blob([JSON.stringify(store)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `streetquest-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  $('importFile').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const s = JSON.parse(await f.text());
      if (!s.segments || !s.boundary) throw new Error('Not a StreetQuest backup');
      store = Object.assign(defaults(), s, { settings: Object.assign(defaults().settings, s.settings || {}) });
      boot(); save(); toast('📂 Progress restored', 'good'); closeSheet();
    } catch (err) { toast('⚠️ ' + esc(err.message)); }
    e.target.value = '';
  };

  // ---------- boot ----------
  function boot() {
    applyBoundary();
    tracker = store.segments && store.segments.length ? new E.Tracker(store.segments, { radius: store.settings.radius }, store.achieved) : null;
    if (tracker) tracker.checkMilestones(); // silently catch up
    drawSegments(); updateHud();
    if (store.boundary && store.boundary.length) map.fitBounds(L.polygon(store.boundary).getBounds(), { padding: [20, 20] });
    $('welcome').classList.toggle('on', !tracker);
  }
  $('welcomeGo').onclick = openSetup;
  boot();

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  window.addEventListener('pagehide', save);
  window.__sq = { get tracker() { return tracker; }, store: () => store, onFix, startRide, stopRide }; // for debugging
})();
