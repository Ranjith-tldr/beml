/* StreetQuest engine — pure logic, no DOM. Works in the browser (window.Engine) and in Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Engine = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ---------- geometry (points are [lat, lng]) ----------
  const R = 6371008.8;
  const toRad = (d) => (d * Math.PI) / 180;

  function dist(a, b) {
    const la1 = toRad(a[0]), la2 = toRad(b[0]);
    const dLa = la2 - la1, dLn = toRad(b[1] - a[1]);
    const h = Math.sin(dLa / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin(dLn / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function lineLength(c) {
    let s = 0;
    for (let i = 1; i < c.length; i++) s += dist(c[i - 1], c[i]);
    return s;
  }

  const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

  function pointAt(c, d) {
    if (d <= 0) return c[0].slice();
    let walked = 0;
    for (let i = 1; i < c.length; i++) {
      const len = dist(c[i - 1], c[i]);
      if (walked + len >= d && len > 0) return lerp(c[i - 1], c[i], (d - walked) / len);
      walked += len;
    }
    return c[c.length - 1].slice();
  }

  function samplesAlong(c, step) {
    const total = lineLength(c);
    const n = Math.max(2, Math.round(total / step) + 1);
    const out = [];
    for (let i = 0; i < n; i++) out.push(pointAt(c, (total * i) / (n - 1)));
    return out;
  }

  function dedupe(c) {
    const out = [c[0]];
    for (let i = 1; i < c.length; i++) {
      const p = out[out.length - 1];
      if (p[0] !== c[i][0] || p[1] !== c[i][1]) out.push(c[i]);
    }
    return out;
  }

  // Cut a polyline into k equal pieces, each no longer than maxLen.
  function chunkLine(c, maxLen) {
    const total = lineLength(c);
    const k = Math.max(1, Math.ceil(total / maxLen));
    if (k === 1) return [c];
    const pieceLen = total / k;
    const pieces = [];
    let cur = [c[0]], walked = 0, target = pieceLen;
    for (let i = 1; i < c.length; i++) {
      const a = c[i - 1], b = c[i], len = dist(a, b);
      while (len > 0 && pieces.length < k - 1 && walked + len >= target) {
        const p = lerp(a, b, (target - walked) / len);
        cur.push(p);
        pieces.push(dedupe(cur));
        cur = [p];
        target += pieceLen;
      }
      cur.push(b);
      walked += len;
    }
    pieces.push(dedupe(cur));
    return pieces.filter((p) => p.length >= 2);
  }

  function pointInPolygon(pt, poly) {
    const y = pt[0], x = pt[1];
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const yi = poly[i][0], xi = poly[i][1], yj = poly[j][0], xj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  // ---------- OpenStreetMap street network ----------
  const MAIN = /^(primary|secondary|tertiary|trunk)(_link)?$/;

  function buildOverpassQuery(poly, opts = {}) {
    const classes = ['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street',
      'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'];
    if (opts.includeService) classes.push('service');
    const polyStr = poly.map((p) => `${p[0].toFixed(6)} ${p[1].toFixed(6)}`).join(' ');
    return `[out:json][timeout:90];
way["highway"~"^(${classes.join('|')})$"]["area"!="yes"]["access"!~"^(private|no)$"]["motor_vehicle"!~"^(private|no)$"]["service"!~"^(driveway|parking_aisle|drive-through)$"](poly:"${polyStr}");
out geom;`;
  }

  /**
   * Turn an Overpass `out geom` response into game segments:
   * split at intersections, cut into <= maxLen pieces, keep pieces whose midpoint is inside the boundary.
   */
  function buildSegments(osm, poly, opts = {}) {
    const maxLen = opts.maxLen || 80;
    const ways = (osm.elements || []).filter((e) => e.type === 'way' && e.geometry && e.nodes && e.geometry.length >= 2);
    const nodeCount = new Map();
    for (const w of ways) for (const n of w.nodes) nodeCount.set(n, (nodeCount.get(n) || 0) + 1);

    const segments = [];
    for (const w of ways) {
      const tags = w.tags || {};
      const name = tags.name || tags['name:en'] || tags.ref || '';
      const cls = tags.highway;
      const geom = w.geometry.map((g) => [+g.lat.toFixed(7), +g.lon.toFixed(7)]);
      // cut points: ends + any shared interior node
      const cuts = [0];
      for (let i = 1; i < w.nodes.length - 1; i++) if (nodeCount.get(w.nodes[i]) > 1) cuts.push(i);
      cuts.push(w.nodes.length - 1);
      for (let p = 0; p < cuts.length - 1; p++) {
        const s = cuts[p], e = cuts[p + 1];
        const coords = dedupe(geom.slice(s, e + 1));
        if (coords.length < 2) continue;
        const sN = w.nodes[s], eN = w.nodes[e];
        const deadEnd = nodeCount.get(sN) === 1 || nodeCount.get(eN) === 1;
        const chunks = chunkLine(coords, maxLen);
        chunks.forEach((raw, ci) => {
          const ch = dedupe(raw.map((q) => [+q[0].toFixed(7), +q[1].toFixed(7)]));
          if (ch.length < 2) return;
          const len = lineLength(ch);
          if (len < 3) return;
          if (poly && !pointInPolygon(pointAt(ch, len / 2), poly)) return;
          segments.push({
            id: `${w.id}-${p}-${ci}`,
            name, cls,
            main: MAIN.test(cls || ''),
            deadEnd,
            coords: ch,
            length: len,
          });
        });
      }
    }
    return segments;
  }

  // ---------- GPX ----------
  function parseGPX(text) {
    const pts = [];
    const re = /<(?:trkpt|rtept)\b([^>]*)>([\s\S]*?)<\/(?:trkpt|rtept)>|<(?:trkpt|rtept)\b([^>]*)\/>/g;
    let m;
    while ((m = re.exec(text))) {
      const attrs = m[1] || m[3] || '';
      const lat = /lat\s*=\s*["']([-\d.]+)["']/.exec(attrs);
      const lon = /lon\s*=\s*["']([-\d.]+)["']/.exec(attrs);
      if (!lat || !lon) continue;
      const t = m[2] ? /<time>([^<]+)<\/time>/.exec(m[2]) : null;
      pts.push({ lat: +lat[1], lng: +lon[1], time: t ? Date.parse(t[1]) : null });
    }
    return pts;
  }

  // ---------- milestones ----------
  const MILESTONES = [
    { id: 'first', icon: '🏁', title: 'First Street Unlocked', desc: 'Complete your first road segment' },
    { id: 'p10', icon: '🔥', title: 'Warming Up', desc: '10% of the layout ridden' },
    { id: 'p25', icon: '🧭', title: 'Explorer', desc: '25% of the layout ridden' },
    { id: 'p50', icon: '⚡', title: 'Halfway Hero', desc: '50% of the layout ridden' },
    { id: 'p75', icon: '🏆', title: 'Local Legend', desc: '75% of the layout ridden' },
    { id: 'p90', icon: '🚀', title: 'Almost There', desc: '90% of the layout ridden' },
    { id: 'main', icon: '🛣️', title: 'Main Roads Cleared', desc: 'Every main road in the area done' },
    { id: 'streets5', icon: '📍', title: 'Street Collector', desc: '5 named streets fully done' },
    { id: 'streets20', icon: '🗺️', title: 'Street Hoarder', desc: '20 named streets fully done' },
    { id: 'dead', icon: '🔚', title: 'Dead-End Hunter', desc: 'Every dead-end road done' },
    { id: 'p100', icon: '👑', title: 'Layout Master', desc: 'Every single road segment done' },
  ];

  // ---------- coverage tracker ----------
  class Tracker {
    /**
     * segments: from buildSegments (optionally with saved `hits` string "0110...")
     * opts: { radius (m), step (m between samples), complete (fraction of samples), maxGap (m) }
     */
    constructor(segments, opts = {}, achieved = []) {
      this.radius = opts.radius || 18;
      this.step = opts.step || 10;
      this.complete = opts.complete || 0.8;
      this.maxGap = opts.maxGap || 80;
      this.achieved = new Set(achieved);
      this.segments = segments;
      this.prev = null;
      let lat0 = 0, lng0 = 0, n = 0;
      for (const s of segments) for (const p of s.coords) { lat0 += p[0]; lng0 += p[1]; n++; }
      this.lat0 = n ? lat0 / n : 0; this.lng0 = n ? lng0 / n : 0;
      this.kx = 111320 * Math.cos(toRad(this.lat0)); this.ky = 110540;
      this.cell = Math.max(this.radius, 10);
      this.grid = new Map();
      this.totalLength = 0;
      segments.forEach((s, si) => {
        s.samples = samplesAlong(s.coords, this.step);
        const saved = typeof s.hits === 'string' && s.hits.length === s.samples.length ? s.hits : null;
        s.hitArr = new Uint8Array(s.samples.length);
        s.hitCount = 0;
        if (saved) for (let j = 0; j < saved.length; j++) if (saved[j] === '1') { s.hitArr[j] = 1; s.hitCount++; }
        s.need = Math.max(1, Math.ceil(s.samples.length * this.complete));
        s.done = s.hitCount >= s.need;
        this.totalLength += s.length;
        s.samples.forEach((p, j) => {
          const [x, y] = this.xy(p);
          const k = `${Math.floor(x / this.cell)},${Math.floor(y / this.cell)}`;
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push(si, j);
        });
      });
      this.streetTotals = new Map();
      for (const s of segments) if (s.name) this.streetTotals.set(s.name, (this.streetTotals.get(s.name) || 0) + 1);
    }

    xy(p) { return [(p[1] - this.lng0) * this.kx, (p[0] - this.lat0) * this.ky]; }

    resetTrail() { this.prev = null; }

    _cover(p, newly) {
      const [x, y] = this.xy(p);
      const cx = Math.floor(x / this.cell), cy = Math.floor(y / this.cell);
      const r2 = this.radius * this.radius;
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
        const list = this.grid.get(`${cx + dx},${cy + dy}`);
        if (!list) continue;
        for (let i = 0; i < list.length; i += 2) {
          const s = this.segments[list[i]], j = list[i + 1];
          if (s.hitArr[j]) continue;
          const [sx, sy] = this.xy(s.samples[j]);
          if ((sx - x) ** 2 + (sy - y) ** 2 <= r2) {
            s.hitArr[j] = 1; s.hitCount++;
            if (!s.done && s.hitCount >= s.need) { s.done = true; newly.push(s); }
          }
        }
      }
    }

    /** Feed one GPS fix. Returns events: {type:'segment'|'street'|'milestone', ...} */
    feed(p) {
      const newly = [];
      if (this.prev) {
        const d = dist(this.prev, p);
        if (d <= this.maxGap) {
          const n = Math.max(1, Math.ceil(d / 5));
          for (let i = 1; i <= n; i++) this._cover(lerp(this.prev, p, i / n), newly);
        } else this._cover(p, newly);
      } else this._cover(p, newly);
      this.prev = p;
      return this._events(newly);
    }

    _events(newly) {
      const ev = [];
      if (!newly.length) return ev;
      for (const s of newly) ev.push({ type: 'segment', seg: s });
      const names = new Set(newly.filter((s) => s.name).map((s) => s.name));
      for (const name of names) {
        if (this.segments.every((s) => s.name !== name || s.done)) ev.push({ type: 'street', name });
      }
      for (const m of this.checkMilestones()) ev.push({ type: 'milestone', milestone: m });
      return ev;
    }

    stats() {
      let doneLen = 0, doneCount = 0;
      for (const s of this.segments) if (s.done) { doneLen += s.length; doneCount++; }
      const streetsDone = [...this.streetTotals.keys()].filter((n) => this.segments.every((s) => s.name !== n || s.done)).length;
      return {
        pct: this.totalLength ? (100 * doneLen) / this.totalLength : 0,
        doneLen, totalLength: this.totalLength,
        doneCount, total: this.segments.length,
        streetsDone, streetsTotal: this.streetTotals.size,
      };
    }

    streets() {
      const m = new Map();
      for (const s of this.segments) {
        const k = s.name || '(unnamed roads)';
        if (!m.has(k)) m.set(k, { name: k, total: 0, done: 0, segs: 0, doneSegs: 0 });
        const r = m.get(k);
        r.total += s.length; r.segs++;
        if (s.done) { r.done += s.length; r.doneSegs++; }
      }
      return [...m.values()].map((r) => ({ ...r, pct: (100 * r.done) / r.total }));
    }

    checkMilestones() {
      const st = this.stats();
      const met = [];
      const test = {
        first: st.doneCount >= 1,
        p10: st.pct >= 10, p25: st.pct >= 25, p50: st.pct >= 50, p75: st.pct >= 75, p90: st.pct >= 90,
        main: this.segments.some((s) => s.main) && this.segments.every((s) => !s.main || s.done),
        streets5: st.streetsDone >= 5,
        streets20: st.streetsDone >= 20,
        dead: this.segments.filter((s) => s.deadEnd).length >= 3 && this.segments.every((s) => !s.deadEnd || s.done),
        p100: st.total > 0 && st.doneCount === st.total,
      };
      for (const m of MILESTONES) if (test[m.id] && !this.achieved.has(m.id)) { this.achieved.add(m.id); met.push(m); }
      return met;
    }

    /** Nearest segment that isn't done, measured to its closest unridden sample. */
    nearestUndone(p) {
      let best = null, bestD = Infinity;
      for (const s of this.segments) {
        if (s.done) continue;
        for (let j = 0; j < s.samples.length; j++) {
          if (s.hitArr[j]) continue;
          const d = dist(p, s.samples[j]);
          if (d < bestD) { bestD = d; best = { seg: s, point: s.samples[j], distance: d }; }
        }
      }
      return best;
    }

    serializeSegments() {
      return this.segments.map((s) => ({
        id: s.id, name: s.name, cls: s.cls, main: s.main, deadEnd: s.deadEnd, length: Math.round(s.length * 10) / 10,
        coords: s.coords,
        hits: Array.from(s.hitArr).join(''),
      }));
    }
  }

  return { dist, lineLength, pointAt, samplesAlong, chunkLine, pointInPolygon, buildOverpassQuery, buildSegments, parseGPX, Tracker, MILESTONES };
});
