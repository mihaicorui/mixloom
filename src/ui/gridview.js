import { beatToTime, timeToBeat, withPin } from '../core/grid.js';
import { clipTime } from '../core/segments.js';
import { fitCanvas, level } from './timeline.js';

const HANDLE = 14;

// Close-up of one song's waveform with its beat lines.
export class GridView {
  constructor(app) {
    this.app = app;
    this.canvas = document.getElementById('grid');
    this.scale = 120; // pixels per second
    this.center = 0;
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      const beat = this.handleAt(e.offsetX, e.offsetY);
      this.drag = { x: e.offsetX, center: this.center, beat };
      if (beat !== null) app.beginDrag();
    });
    c.addEventListener('pointermove', (e) => {
      const d = this.drag;
      if (!d) { c.style.cursor = this.handleAt(e.offsetX, e.offsetY) !== null ? 'ew-resize' : 'grab'; return; }
      if (d.beat === null) { this.center = d.center - (e.offsetX - d.x) / this.scale; this.clamp(); this.draw(); return; }
      if (Math.abs(e.offsetX - d.x) < 2) return;
      app.dragGrid((g) => withPin(g, d.beat, this.time(e.offsetX)));
    });
    const up = () => { if (this.drag?.beat !== null && this.drag) app.endDrag(); this.drag = null; };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const t = this.time(e.offsetX);
      this.scale = Math.min(1500, Math.max(20, this.scale * Math.exp(-e.deltaY * 0.002)));
      this.center = t - (e.offsetX - c.clientWidth / 2) / this.scale;
      this.clamp(); this.draw();
    }, { passive: false });
    new ResizeObserver(() => this.draw()).observe(c);
  }

  time(x) { return this.center + (x - this.canvas.clientWidth / 2) / this.scale; }
  x(t) { return this.canvas.clientWidth / 2 + (t - this.center) * this.scale; }
  clamp() { const c = this.app.clip; if (c) this.center = Math.min(c.duration, Math.max(0, this.center)); }

  show(clip) {
    if (this.id !== clip.id) { this.id = clip.id; this.center = Math.max(0, clipTime(clip, Math.ceil(clip.in / 4) * 4 + 16)); this.clamp(); }
    this.draw();
  }

  handleAt(x, y) {
    const clip = this.app.clip;
    if (!clip || y > HANDLE + 4) return null;
    const b = Math.round(timeToBeat(clip.grid, this.time(x)));
    return Math.abs(this.x(beatToTime(clip.grid, b)) - x) < 7 ? b : null;
  }

  draw() {
    const { app } = this, clip = app.clip, { g, w, h } = fitCanvas(this.canvas);
    if (!clip || !w) return;
    const wave = app.waves.get(clip.path), mid = (h + HANDLE) / 2, half = (h - HANDLE) / 2 - 2;
    if (wave) {
      const boost = 10 ** (clip.autoGain / 20);
      for (let x = 0; x < w; x++) {
        const t = this.time(x);
        if (t < 0 || t > clip.duration) continue;
        const p = Math.min(1, level(wave, 0, t, this.time(x + 1)) * boost) * half;
        g.fillStyle = '#5b6370'; g.fillRect(x, mid - p, 1, 2 * p + 1);
        const l = Math.min(1, level(wave, 1, t, this.time(x + 1)) * boost) * half;
        g.fillStyle = '#aab2be'; g.fillRect(x, mid - l, 1, 2 * l);
      }
    }
    g.font = '11px "Segoe UI Variable Text", "Segoe UI", sans-serif';
    g.textBaseline = 'middle';
    const pins = new Set(clip.grid.anchors.length > 1 ? clip.grid.anchors.map((a) => a.beat) : []);
    const perBeat = this.scale * 60 / clip.grid.bpm;
    for (let b = Math.floor(timeToBeat(clip.grid, this.time(0))); b <= timeToBeat(clip.grid, this.time(w)); b++) {
      const bar = b % 4 === 0;
      if (!bar && perBeat < 12) continue;
      const x = this.x(beatToTime(clip.grid, b));
      g.fillStyle = pins.has(b) ? '#ff6b57' : bar ? '#7fdccd' : '#46b8a6';
      g.fillRect(x - 0.5, HANDLE - 4, bar ? 2 : 1, h);
      g.beginPath(); g.moveTo(x - 5, 1); g.lineTo(x + 5, 1); g.lineTo(x, HANDLE - 2); g.fill();
      if (bar && perBeat * 4 > 44) { g.fillStyle = '#e9ebee'; g.fillText(b / 4 + (b >= 0 ? 1 : 0), x + 8, 8); }
    }
    g.fillStyle = '#fff'; // centre line
    for (let y = HANDLE; y < h; y += 8) g.fillRect(w / 2 - 0.5, y, 1, 4);
    if (app.mode === 'check' && app.playing) {
      g.fillStyle = '#ff6b57'; g.fillRect(this.x(beatToTime(clip.grid, app.checkBeat)) - 0.75, 0, 1.5, h);
    }
  }
}
