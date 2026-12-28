import { clipTime, nearBeat, beatsBetween, joins, SHORTEST } from '../core/segments.js';
import { clipCurve, curveValue, clock, songName, mixEnd } from '../core/mix.js';
import * as M from '../core/mix.js';

const MAX_SCALE = 300; // pixels per beat
const RULER = 24, TEMPO = 34, TITLE = 20, GAP = 6, EDGE = 6, NEAR = 7;
const COLORS = [
  { bg: '#1d3a37', low: '#2f8577', hi: '#7fdccd', title: '#46b8a6' },
  { bg: '#3d3020', low: '#a26f2c', hi: '#f4c988', title: '#e0a04a' },
];

export function fitCanvas(c) {
  const r = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * r) || c.height !== Math.round(h * r)) { c.width = Math.round(w * r); c.height = Math.round(h * r); }
  const g = c.getContext('2d');
  g.setTransform(r, 0, 0, r, 0, 0);
  g.clearRect(0, 0, w, h);
  return { g, w, h };
}

// Loudest level of waveform band k between two song times.
export function level(wave, k, t0, t1) {
  const f = 44100 / 256, n = wave.length / 4;
  let a = Math.max(0, Math.floor(t0 * f)), b = Math.min(n, Math.max(a + 1, Math.ceil(t1 * f))), m = 0;
  const step = Math.max(1, Math.floor((b - a) / 24));
  for (; a < b; a += step) if (wave[4 * a + k] > m) m = wave[4 * a + k];
  return m / 255;
}

export class Timeline {
  constructor(app) {
    this.app = app;
    this.canvas = document.getElementById('tl');
    this.over = document.getElementById('tl-over');
    this.scale = 4;   // pixels per beat
    this.left = -8;   // beat at the left edge
    this.following = true; // keep the playhead in view while playing
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.down(e));
    c.addEventListener('pointermove', (e) => this.move(e));
    c.addEventListener('pointerup', (e) => this.up(e));
    c.addEventListener('pointercancel', (e) => this.up(e));
    c.addEventListener('contextmenu', (e) => this.menu(e));
    c.addEventListener('dblclick', (e) => this.deletePoint(e));
    c.addEventListener('wheel', (e) => this.wheel(e), { passive: false });
    new ResizeObserver(() => this.draw()).observe(c);
  }

  x(beat) { return (beat - this.left) * this.scale; }
  beat(x) { return this.left + x / this.scale; }
  get width() { return this.canvas.clientWidth; }
  lane(i) {
    const h = (this.canvas.clientHeight - RULER - TEMPO - GAP * 2) / 2;
    return { y: RULER + TEMPO + (i % 2) * (h + GAP), h };
  }
  curveY(lane, v) { return lane.y + TITLE + 6 + (1 - v) * (lane.h - TITLE - 12); }
  curveV(lane, y) { return Math.min(1, Math.max(0, 1 - (y - lane.y - TITLE - 6) / (lane.h - TITLE - 12))); }

  range() {
    const { lay } = this.app;
    return lay.length ? [lay[0].start, mixEnd(lay)] : [0, 64];
  }
  clampView() {
    const [s, e] = this.range(), pad = 40 / this.scale;
    this.left = Math.max(s - pad, Math.min(this.left, Math.max(s - pad, e + pad - this.width / this.scale)));
  }
  get minScale() { const [s, e] = this.range(); return Math.min(4, (this.width - 80) / (e - s)); }
  // Zoom around atX; by default around the playhead when it is in view.
  zoom(factor, atX) {
    const px = this.x(this.app.beat);
    atX ??= px >= 0 && px <= this.width ? px : this.width / 2;
    const b = this.beat(atX);
    this.scale = Math.min(MAX_SCALE, Math.max(this.minScale, this.scale * factor));
    this.left = b - atX / this.scale;
    this.userMoved();
  }
  // Zoom as a 0..1 slider position.
  get zoomLevel() { return Math.log(this.scale / this.minScale) / Math.log(MAX_SCALE / this.minScale); }
  setZoomLevel(f) { this.zoom(this.minScale * (MAX_SCALE / this.minScale) ** f / this.scale); }
  // The view was moved by hand: stop chasing the playhead if it is now out of sight.
  userMoved() {
    this.clampView();
    const x = this.x(this.app.beat);
    this.following = x >= 0 && x <= this.width;
    this.draw();
  }
  fit() {
    const [s, e] = this.range();
    this.scale = Math.min(MAX_SCALE, (this.width - 80) / (e - s));
    this.left = s - 40 / this.scale;
    this.draw();
  }
  scrollTo(f) {
    const [s, e] = this.range(), pad = 40 / this.scale;
    this.left = s - pad + f * Math.max(0, e - s + 2 * pad - this.width / this.scale);
    this.userMoved();
  }
  scrollFraction() {
    const [s, e] = this.range(), pad = 40 / this.scale, room = e - s + 2 * pad - this.width / this.scale;
    return room > 0.01 ? (this.left - s + pad) / room : null;
  }
  follow(beat) {
    const x = this.x(beat);
    if (!this.following || this.drag || (x >= 0 && x <= this.width * 0.92)) return;
    this.left = beat - this.width * 0.08 / this.scale;
    this.clampView();
    this.draw();
  }
  wheel(e) {
    e.preventDefault();
    if (this.drag) return;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      this.left += (e.deltaX || e.deltaY) * 0.8 / this.scale;
      this.userMoved();
    } else this.zoom(Math.exp(-e.deltaY * 0.0025), e.offsetX);
  }

  // ---------- drawing ----------

  draw() {
    const { app } = this, { g, w, h } = fitCanvas(this.canvas);
    if (!w) return;
    const b0 = this.beat(0), b1 = this.beat(w);
    g.font = '11px "Segoe UI Variable Text", "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    // Bars and times
    const bar = 4 * this.scale;
    let every = 1;
    while (bar * every < 64) every *= 2;
    for (let n = Math.floor(b0 / 4); n * 4 <= b1; n++) {
      const x = Math.round(this.x(n * 4)) + 0.5, major = n % every === 0;
      if (!major && bar < 7) continue;
      g.fillStyle = major ? '#343941' : '#24282e';
      g.fillRect(x, major ? RULER - 6 : RULER, 1, h);
      if (major && app.lay.length) {
        const t = app.map.time(n * 4);
        if (t >= 0) { g.fillStyle = '#a0a7b1'; g.fillText(clock(t), x + 4, 10); }
      }
    }
    if (this.scale >= 9) {
      g.fillStyle = '#1f2328';
      for (let b = Math.floor(b0); b <= b1; b++) if (b % 4) g.fillRect(Math.round(this.x(b)) + 0.5, RULER + TEMPO, 1, h);
    }
    if (app.lay.length) this.drawTempo(g, w);
    app.lay.forEach((l, i) => { if (l.end > b0 && l.start < b1) this.drawClip(g, w, l, i); });
    this.drawOver();
    app.onView();
  }

  drawTempo(g, w) {
    const { map } = this.app, bpms = map.p.map((p) => p.bpm);
    const lo = Math.min(...bpms) - 1, hi = Math.max(...bpms) + 1;
    const y = (b) => RULER + TEMPO - 8 - (b - lo) / (hi - lo) * (TEMPO - 18);
    g.strokeStyle = '#a0a7b1'; g.lineWidth = 1.5; g.beginPath();
    g.moveTo(0, y(map.bpmAt(this.beat(0))));
    for (const p of map.p) g.lineTo(this.x(p.b), y(p.bpm));
    g.lineTo(w, y(map.bpmAt(this.beat(w))));
    g.stroke();
    g.fillStyle = '#e9ebee';
    let last = -Infinity;
    for (const l of this.app.lay) {
      const x = Math.max(4, this.x(l.start) + 4), end = this.x(l.end);
      if (x < last || x > w || end < 60) continue;
      const text = `${map.bpmAt((Math.max(l.start, this.beat(0)) + l.end) / 2).toFixed(1)} BPM`;
      g.fillText(text, x, RULER + 7);
      last = x + 74;
    }
  }

  drawClip(g, w, l, i) {
    const { app } = this, c = COLORS[i % 2], lane = this.lane(i), sel = app.selected === l.clip.id;
    const x0 = this.x(l.start), x1 = this.x(l.end), a = Math.max(0, x0), b = Math.min(w, x1);
    g.save();
    g.beginPath(); g.roundRect(x0, lane.y, Math.max(2, x1 - x0), lane.h, 5); g.clip();
    g.fillStyle = c.bg; g.fillRect(a, lane.y, b - a, lane.h);
    const wave = app.waves.get(l.clip.path), mid = lane.y + TITLE + (lane.h - TITLE) / 2, half = (lane.h - TITLE) / 2 - 3;
    if (wave) {
      const time = (x) => clipTime(l.clip, this.beat(x) - l.pos);
      const boost = 10 ** (l.clip.autoGain / 20);
      let t = time(Math.floor(a));
      for (let x = Math.floor(a); x < b; x++) {
        const t2 = time(x + 1);
        const p = Math.min(1, level(wave, 0, t, t2) * boost) * half;
        const hi = Math.min(1, level(wave, 3, t, t2) * boost * 1.4) * half;
        g.fillStyle = c.low; g.fillRect(x, mid - p, 1, 2 * p + 1);
        g.fillStyle = c.hi; g.fillRect(x, mid - hi, 1, 2 * hi);
        t = t2;
      }
    }
    // The song's own beats, strongest on the first beat of each bar
    if (this.scale >= 9) {
      for (const { b: n, bar } of beatsBetween(l.clip, this.beat(a) - l.pos, this.beat(b) - l.pos)) {
        g.fillStyle = bar ? '#ffffffb0' : '#ffffff50';
        g.fillRect(this.x(l.pos + n) - (bar ? 1 : 0.5), lane.y + TITLE, bar ? 2 : 1, lane.h);
      }
    }
    g.fillStyle = '#ff6b57';
    for (const j of joins(l.clip)) {
      for (let y = lane.y + TITLE; y < lane.y + lane.h; y += 8) g.fillRect(this.x(l.pos + j) - 1, y, 2, 5);
    }
    const r = app.range;
    if (r?.id === l.clip.id) {
      const ra = this.x(l.pos + r.a), rb = this.x(l.pos + r.b);
      g.fillStyle = '#ffffff40'; g.fillRect(ra, lane.y + TITLE, rb - ra, lane.h);
      g.fillStyle = '#fff'; g.fillRect(ra - 1, lane.y + TITLE, 2, lane.h); g.fillRect(rb - 1, lane.y + TITLE, 2, lane.h);
    }
    g.fillStyle = sel ? c.hi : c.title; g.fillRect(a, lane.y, b - a, TITLE);
    g.fillStyle = '#101215';
    const missing = app.missing.has(l.clip.path);
    g.fillText(`${missing ? 'File not found: ' : ''}${songName(l.clip)}`, Math.max(6, x0 + 8), lane.y + TITLE / 2 + 1);
    // Curve
    const pts = clipCurve(app.lay, i, app.param);
    g.beginPath();
    g.moveTo(x0, this.curveY(lane, curveValue(pts, l.clip.in)));
    for (const p of pts) {
      if (p.b >= l.clip.in && p.b <= l.clip.out) g.lineTo(this.x(l.pos + p.b), this.curveY(lane, p.v));
    }
    g.lineTo(x1, this.curveY(lane, curveValue(pts, l.clip.out)));
    g.lineWidth = 4; g.strokeStyle = '#101215aa'; g.stroke();
    g.lineWidth = 1.75; g.strokeStyle = '#fff'; g.stroke();
    for (const p of pts) {
      if (p.b < l.clip.in - 1e-6 || p.b > l.clip.out + 1e-6) continue;
      g.beginPath(); g.arc(this.x(l.pos + p.b), this.curveY(lane, p.v), 4, 0, 7);
      g.fillStyle = '#fff'; g.fill(); g.lineWidth = 1.5; g.strokeStyle = '#101215'; g.stroke();
    }
    g.restore();
    if (sel) { g.beginPath(); g.roundRect(x0, lane.y, Math.max(2, x1 - x0), lane.h, 5); g.lineWidth = 2; g.strokeStyle = '#fff'; g.stroke(); }
  }

  drawOver() {
    const { g, w, h } = fitCanvas(this.over), { app } = this;
    if (!app.lay.length || app.mode === 'check') return;
    const x = this.x(app.beat);
    if (x < -1 || x > w + 1) return;
    g.fillStyle = '#ff6b57';
    g.fillRect(x - 0.75, 0, 1.5, h);
    g.beginPath(); g.moveTo(x - 6, 0); g.lineTo(x + 6, 0); g.lineTo(x, 9); g.fill();
  }

  // ---------- mouse ----------

  // What is under the pointer?
  hit(x, y) {
    const { lay, param } = this.app;
    if (y < RULER + TEMPO) return { type: 'ruler' };
    for (let i = lay.length - 1; i >= 0; i--) {
      const l = lay[i], lane = this.lane(i), x0 = this.x(l.start), x1 = this.x(l.end);
      if (y < lane.y || y > lane.y + lane.h || x < x0 - 3 || x > x1 + 3) continue;
      const pts = clipCurve(lay, i, param);
      if (y > lane.y + TITLE) {
        let best = NEAR + 2, at = -1;
        pts.forEach((p, k) => {
          if (p.b < l.clip.in - 1e-6 || p.b > l.clip.out + 1e-6) return;
          const d = Math.hypot(this.x(l.pos + p.b) - x, this.curveY(lane, p.v) - y);
          if (d < best) { best = d; at = k; }
        });
        if (at >= 0) return { type: 'point', i, k: at, pts, lane };
      }
      if (x < x0 + EDGE) return { type: 'in', i };
      if (x > x1 - EDGE) return { type: 'out', i };
      if (y > lane.y + TITLE && Math.abs(this.curveY(lane, curveValue(pts, this.beat(x) - l.pos)) - y) < NEAR) return { type: 'line', i, pts, lane };
      return { type: 'body', i };
    }
    return { type: 'empty' };
  }

  // Auto: whole bars from a distance, single beats close up. Alt moves freely.
  get step() {
    if (this.free) return 0;
    return this.app.snap === 'auto' ? (this.scale < 12 ? 4 : 1) : +this.app.snap;
  }

  down(e) {
    if (e.button > 2 || this.drag) return;
    this.swept = null;
    const grip = e.button === 0 && this.grip(e.offsetX, e.offsetY);
    if (e.button === 2 || grip) {
      // Right button, or the edge of the selection: select a part. Letting go of the right button opens the menu.
      const i = grip ? grip.i : this.hit(e.offsetX, e.offsetY).i;
      if (i === undefined) return;
      this.free = e.altKey;
      this.canvas.setPointerCapture(e.pointerId);
      this.drag = { type: 'select', i, x: e.offsetX, y: e.offsetY, moved: false, right: !grip, grip: !!grip, from: grip ? grip.other : this.beat(e.offsetX) - this.app.lay[i].pos };
      return;
    }
    const x = e.offsetX, y = e.offsetY, h = e.button === 1 ? { type: 'pan' } : this.hit(x, y), { app } = this;
    if (e.button === 1) e.preventDefault();
    this.free = e.altKey;
    this.canvas.setPointerCapture(e.pointerId);
    if (h.i !== undefined) app.select(app.project.clips[h.i].id);
    this.drag = { ...h, x, y, moved: false, left: this.left };
    if (h.i !== undefined && (app.tool === 'select') !== e.shiftKey) { this.drag.type = 'select'; this.drag.from = this.beat(x) - app.lay[h.i].pos; return; }
    if (h.type === 'pan' || h.type === 'empty') return;
    if (h.type === 'ruler') { this.drag.type = 'seek'; app.beat = this.clampBeat(x); this.drawOver(); return; }
    if (h.type === 'line') {
      const l = app.lay[h.i], b = this.beat(x) - l.pos;
      this.drag.pts = h.pts.slice();
      this.drag.k = h.pts.filter((p) => p.b < b).length;
      this.drag.pts.splice(this.drag.k, 0, { b, v: curveValue(h.pts, b) });
      this.drag.type = 'point';
      this.drag.moved = true;
    }
    app.beginDrag();
    if (h.type === 'line') this.apply(x, y);
  }

  // The edge of the selection under the mouse, if any, and the edge across from it.
  grip(x, y) {
    const r = this.app.range, i = r ? this.app.lay.findIndex((l) => l.clip.id === r.id) : -1;
    if (i < 0) return null;
    const lane = this.lane(i), { pos } = this.app.lay[i];
    if (y < lane.y + TITLE || y > lane.y + lane.h || this.hit(x, y).type === 'point') return null;
    const da = Math.abs(this.x(pos + r.a) - x), db = Math.abs(this.x(pos + r.b) - x);
    return Math.min(da, db) > 5 ? null : { i, other: da < db ? r.b : r.a };
  }

  clampBeat(x) { const [s, e] = this.range(); return Math.min(e, Math.max(s, this.beat(x))); }

  move(e) {
    const x = e.offsetX, y = e.offsetY, d = this.drag;
    if (!d) {
      const under = this.hit(x, y), t = this.grip(x, y) ? 'grip' : under.i !== undefined && (this.app.tool === 'select') !== e.shiftKey ? 'select' : under.type;
      this.canvas.style.cursor = { ruler: 'pointer', grip: 'ew-resize', in: 'ew-resize', out: 'ew-resize', point: 'move', line: 'copy', select: 'text', body: 'grab' }[t] || 'default';
      return;
    }
    if (!d.moved && Math.abs(x - d.x) + Math.abs(y - d.y) < 3) return;
    d.moved = true;
    this.free = e.altKey;
    if (d.type === 'pan' || d.type === 'empty') {
      this.canvas.style.cursor = 'grabbing';
      this.left = d.left - (x - d.x) / this.scale;
      this.userMoved();
      return;
    }
    if (d.type === 'select') {
      const { id } = this.app.lay[d.i].clip;
      if (this.app.selected !== id) this.app.select(id);
      d.px = x;
      this.selectTo(x);
      if (!d.scrolling) { d.scrolling = true; requestAnimationFrame((t) => this.scrollSelection(d, t)); }
      return;
    }
    if (d.type === 'seek') { this.app.beat = this.clampBeat(x); this.drawOver(); this.app.showTime(); return; }
    this.apply(x, y);
  }

  // Selecting past the edge of the view scrolls it along.
  scrollSelection(d, last) {
    if (this.drag !== d) return;
    requestAnimationFrame((t) => {
      if (this.drag !== d) return;
      const over = d.px < 24 ? d.px - 24 : Math.max(0, d.px - this.width + 24);
      if (over) {
        this.left += Math.max(-60, Math.min(60, over)) * 12 * Math.min(0.05, (t - last) / 1000) / this.scale;
        this.userMoved();
        this.selectTo(d.px);
      }
      this.scrollSelection(d, t);
    });
  }

  // Right click: a menu for the part of the song under the mouse.
  menu(e) {
    e.preventDefault();
    if (this.drag) return;
    const r = this.swept && this.app.range, i = this.swept;
    this.swept = null;
    if (r) { this.app.openMenu(e, { i: this.app.lay.findIndex((l) => l.clip.id === i), b: (r.a + r.b) / 2, at: r.a, removePoint: null }); return; }
    const h = this.hit(e.offsetX, e.offsetY);
    if (h.i === undefined) return;
    const { clip, pos } = this.app.lay[h.i], b = Math.min(clip.out - 1e-6, Math.max(clip.in, this.beat(e.offsetX) - pos));
    const s = Math.max(1, this.step);
    this.app.openMenu(e, {
      i: h.i, b, at: this.app.stick ? nearBeat(clip, b, s) : b, size: this.scale < 12 ? 16 : 4,
      removePoint: h.type === 'point' && h.pts.length > 1 ? () => this.removePoint(h) : null,
    });
  }

  // Selections go exactly where the mouse is. With "Stick to beats" on they run between
  // whole beats, or whole bars from a distance.
  get exact() { return !this.app.stick || this.free; }
  selectTo(x) {
    const d = this.drag, l = this.app.lay[d.i], s = Math.max(1, this.step);
    const free = this.exact, at = (p) => { const b = free ? p : nearBeat(l.clip, p, s); return Math.min(l.clip.out, Math.max(l.clip.in, b)); };
    const [a, b] = [d.grip ? d.from : at(d.from), at(this.beat(x) - l.pos)].sort((p, q) => p - q);
    this.app.setRange(b - a >= (free ? SHORTEST : 1) - 1e-6 ? { id: l.clip.id, a, b, free } : null);
  }

  apply(x, y) {
    const d = this.drag, db = (x - d.x) / this.scale;
    this.app.dragEdit((p, lay) => {
      const l = lay[d.i], near = (b) => (this.step ? nearBeat(l.clip, b, this.step) : b);
      if (d.type === 'body') {
        const s = this.step;
        M.slideClip(p, d.i, s ? Math.round(db / s) * s : db);
      }
      if (d.type === 'in') M.trimIn(p, d.i, near(l.clip.in + db));
      if (d.type === 'out') M.trimOut(p, d.i, near(l.clip.out + db));
      if (d.type === 'point') {
        const pts = d.pts.map((q) => ({ ...q })), q = pts[d.k];
        const lo = d.k > 0 ? pts[d.k - 1].b : l.clip.in, hi = d.k < pts.length - 1 ? pts[d.k + 1].b : l.clip.out;
        const want = this.step ? nearBeat(l.clip, this.beat(x) - l.pos) : this.beat(x) - l.pos;
        if (Math.abs(x - d.x) > 3) q.b = Math.min(hi, Math.max(lo, want));
        q.v = this.curveV(d.lane, y);
        if (M.NEUTRAL[this.app.param] === 0.5 && Math.abs(q.v - 0.5) < 0.04) q.v = 0.5; // settle on "unchanged"
        M.setCurve(p, d.i, this.app.param, pts);
      }
    });
  }

  up(e) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.type === 'pan') return;
    if (d.type === 'select') {
      if (d.right) { if (d.moved) this.swept = this.app.lay[d.i].clip.id; return; }
      if (!d.moved && !d.grip) { this.app.setRange(null); this.app.seek(this.clampBeat(e.offsetX)); }
      return;
    }
    if (d.type === 'seek' || d.type === 'empty') {
      if (d.type === 'seek' || !d.moved) this.app.seek(this.clampBeat(e.offsetX));
    } else {
      this.app.endDrag();
      if (d.type === 'body' && !d.moved) this.app.seek(this.clampBeat(e.offsetX));
    }
  }

  deletePoint(e) {
    e.preventDefault();
    const h = this.hit(e.offsetX, e.offsetY);
    if (h.type === 'point' && h.pts.length > 1) this.removePoint(h);
  }
  removePoint(h) {
    this.app.edit((p) => M.setCurve(p, h.i, this.app.param, h.pts.filter((_, k) => k !== h.k)));
  }
}
