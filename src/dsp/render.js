import { clipTime } from '../core/segments.js';
import { layout, tempoMap, clipCurve, curveValue, eqGain, mixEnd, fxOf, echoTail, NEUTRAL, PARAMS } from '../core/mix.js';

export const RATE = 44100;
export const BLOCK = 1024;
const SEEK = 512;      // how far (samples) a slice may move to line up with the last one
const PULL = 0.25;     // how strongly slices are drawn back to their exact beat position
const SUB = 64;        // gain update interval
const GLIDE = 1024;    // samples to cross from one echo spacing to another
const FADE = Float32Array.from({ length: BLOCK }, (_, i) => Math.sin((i + 0.5) / BLOCK * Math.PI / 2) ** 2);

// Renders the mix in blocks of BLOCK stereo frames.
// getPcm(path) -> interleaved 16-bit stereo at 44.1 kHz, or null when unavailable.
export class MixRenderer {
  constructor(project, getPcm) {
    this.getPcm = getPcm;
    this.voices = new Map();
    this.limiter = new Limiter();
    this.block = 0;
    this.setProject(project);
  }

  // Replace the project; playback continues from the same musical position.
  setProject(project) {
    const beat = this.map ? this.map.beat(this.block * BLOCK / RATE + this.origin) : null;
    this.lay = layout(project);
    this.map = tempoMap(project, this.lay);
    this.curves = this.lay.map((l, i) => Object.fromEntries(PARAMS.map((p) => [p, clipCurve(this.lay, i, p)])));
    this.fx = this.lay.map((l) => fxOf(l.clip));
    this.length = this.lay.length ? this.map.time(mixEnd(this.lay)) : 0;
    const last = this.lay.at(-1);
    if (last && curveValue(this.curves.at(-1).echo, last.clip.out) > 0) this.length = this.map.time(mixEnd(this.lay) + echoTail(this.fx.at(-1)));
    for (const id of this.voices.keys()) if (!this.lay.some((l) => l.clip.id === id)) this.voices.delete(id);
    // origin keeps the current beat exactly on the current block edge
    this.origin = beat === null ? 0 : this.map.time(beat) - this.block * BLOCK / RATE;
  }

  seek(seconds) {
    this.block = 0;
    this.origin = seconds;
    this.voices.clear();
    this.limiter = new Limiter();
  }

  get time() { return this.block * BLOCK / RATE + this.origin; }
  get done() { return this.time >= this.length; }

  // Returns interleaved Float32 stereo.
  next() {
    const out = new Float32Array(BLOCK * 2);
    const t0 = this.time, beats = [];
    for (let s = 0; s <= BLOCK; s += SUB) beats.push(this.map.beat(t0 + s / RATE));
    this.lay.forEach((l, i) => {
      const ringing = this.voices.get(l.clip.id)?.echo && beats[0] < l.end + echoTail(this.fx[i]);
      if ((l.end <= beats[0] && !ringing) || l.start >= beats[beats.length - 1]) { this.voices.delete(l.clip.id); return; }
      const pcm = this.getPcm(l.clip.path);
      if (!pcm) return;
      let v = this.voices.get(l.clip.id);
      if (!v) this.voices.set(l.clip.id, v = new Voice());
      const at = (b) => Math.round(clipTime(l.clip, b - l.pos) * RATE);
      v.render(pcm, at(beats[0]), at(beats[beats.length - 1]));
      v.shape(out, l, this.curves[i], beats, this.map, this.fx[i]);
    });
    if (this.click) this.addClicks(out, t0, beats);
    this.block++;
    this.limiter.process(out);
    return out;
  }

  // Metronome, higher on the first beat of each bar.
  addClicks(out, t0, beats) {
    for (let b = Math.floor(beats[0]); b <= beats[beats.length - 1]; b++) {
      const from = this.map.time(b) - t0, f = b % 4 === 0 ? 2400 : 1600;
      for (let i = Math.max(0, Math.ceil(from * RATE)); i < BLOCK; i++) {
        const u = i / RATE - from;
        if (u > 0.04) break;
        const v = 0.5 * Math.sin(2 * Math.PI * f * u) * Math.exp(-u * 120);
        out[2 * i] += v; out[2 * i + 1] += v;
      }
    }
  }
}

// One playing song: stretches time by overlapping slices, then applies EQ and volume.
class Voice {
  constructor() {
    this.prev = null;                       // source frame where the last slice started
    this.buf = new Float32Array(BLOCK * 2);
    this.eq = [new Splitter(), new Splitter()];
    this.gains = null;
    this.filter = null;                     // created when first needed
    this.echo = null;
    this.dry = new Float32Array(SUB * 2);
  }

  // from/to: source frames that belong at the start/end of this block.
  render(pcm, from, to) {
    if (this.prev === null) this.prev = from - BLOCK;
    const natural = this.prev + BLOCK, wanted = to - BLOCK;
    const start = Math.abs(wanted - natural) <= 1 ? natural
      : Math.abs(wanted - natural) > 4 * SEEK ? wanted
        : wanted + align(pcm, natural, wanted);
    const n = pcm.length, buf = this.buf;
    for (let i = 0; i < BLOCK; i++) {
      const a = 2 * (natural + i), b = 2 * (start + i), g = FADE[i];
      const la = a >= 0 && a < n ? pcm[a] : 0, ra = a >= 0 && a < n ? pcm[a + 1] : 0;
      const lb = b >= 0 && b < n ? pcm[b] : 0, rb = b >= 0 && b < n ? pcm[b + 1] : 0;
      buf[2 * i] = (la + (lb - la) * g) / 32768;
      buf[2 * i + 1] = (ra + (rb - ra) * g) / 32768;
    }
    this.prev = start;
  }

  shape(out, l, curves, beats, map, fx) {
    const trim = 10 ** ((l.clip.autoGain + l.clip.gain) / 20);
    const gainsAt = (beat) => {
      const b = beat - l.pos, f = curveValue(curves.filter, b);
      if (beat < l.start || beat >= l.end) return [0, 0, 0, f, 0];
      const v = curveValue(curves.vol, b) * trim;
      return [v * eqGain(curveValue(curves.low, b)), v * eqGain(curveValue(curves.mid, b)), v * eqGain(curveValue(curves.high, b)), f, curveValue(curves.echo, b)];
    };
    let g = this.gains || gainsAt(beats[0]);
    for (let s = 0; s < BLOCK / SUB; s++) {
      const h = gainsAt(beats[s + 1]), dry = this.dry;
      for (let c = 0; c < 2; c++) {
        const f = this.eq[c];
        for (let i = 0; i < SUB; i++) {
          const k = 2 * (s * SUB + i) + c, x = (i + 1) / SUB;
          f.split(this.buf[k]);
          dry[2 * i + c] = f.low * (g[0] + (h[0] - g[0]) * x) + f.mid * (g[1] + (h[1] - g[1]) * x) + f.high * (g[2] + (h[2] - g[2]) * x);
        }
      }
      if (!this.filter && h[3] !== NEUTRAL.filter) this.filter = new SweepFilter(g[3]);
      this.filter?.process(dry, h[3], fx);
      for (let i = 0; i < 2 * SUB; i++) out[2 * s * SUB + i] += dry[i];
      if (!this.echo && h[4] > 0) this.echo = new Echo();
      this.echo?.process(dry, out, 2 * s * SUB, g[4], h[4], fx.echoBeats * 60 / map.bpmAt(beats[s + 1]) * RATE, fx);
      g = h;
    }
    this.gains = g;
  }
}

// Offset near `wanted` whose audio best continues what was playing at `natural`.
function align(pcm, natural, wanted) {
  const n = pcm.length, len = BLOCK;
  const m = (i) => { const k = 2 * i; return k >= 0 && k < n ? pcm[k] + pcm[k + 1] : 0; };
  const score = (d, stride) => {
    let xy = 0, xx = 1, yy = 1;
    for (let i = 0; i < len; i += stride) {
      const a = m(natural + i), b = m(wanted + d + i);
      xy += a * b; xx += a * a; yy += b * b;
    }
    return xy / Math.sqrt(xx * yy) - PULL * (d / SEEK) ** 2;
  };
  let best = -Infinity, at = 0;
  for (let d = -SEEK; d <= SEEK; d += 8) { const s = score(d, 8); if (s > best) { best = s; at = d; } }
  best = -Infinity;
  let fine = at;
  for (let d = at - 8; d <= at + 8; d++) { const s = score(d, 4); if (s > best) { best = s; fine = d; } }
  return fine;
}

// ---------- three-band split whose bands add back up to a flat response ----------

class Biquad {
  constructor(type, freq) {
    const w = 2 * Math.PI * freq / RATE, c = Math.cos(w), a = Math.sin(w) / Math.SQRT2, a0 = 1 + a;
    const b = type === 'low' ? [(1 - c) / 2, 1 - c, (1 - c) / 2]
      : type === 'high' ? [(1 + c) / 2, -(1 + c), (1 + c) / 2]
        : [1 - a, -2 * c, 1 + a];
    [this.b0, this.b1, this.b2] = b.map((v) => v / a0);
    this.a1 = -2 * c / a0; this.a2 = (1 - a) / a0;
    this.z1 = 0; this.z2 = 0;
  }
  run(x) {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2 + 1e-20;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

class Splitter {
  constructor(f1 = 250, f2 = 2500) {
    this.l = [new Biquad('low', f1), new Biquad('low', f1), new Biquad('all', f2)];
    this.r = [new Biquad('high', f1), new Biquad('high', f1)];
    this.m = [new Biquad('low', f2), new Biquad('low', f2)];
    this.h = [new Biquad('high', f2), new Biquad('high', f2)];
    this.low = this.mid = this.high = 0;
  }
  split(x) {
    this.low = this.l[2].run(this.l[1].run(this.l[0].run(x)));
    const rest = this.r[1].run(this.r[0].run(x));
    this.mid = this.m[1].run(this.m[0].run(rest));
    this.high = this.h[1].run(this.h[0].run(rest));
  }
}

// ---------- effects ----------

// DJ-style filter: 0.5 is off, lower closes a low-pass, higher raises a high-pass.
class SweepFilter {
  constructor(v) { this.v = v; this.s = new Float64Array(4); }
  process(buf, to, fx) {
    const from = this.v, s = this.s;
    this.v = to;
    const want = [fx.filterDepth, fx.filterReso];
    const [depth, reso] = this.knobs = (this.knobs ?? want).map((v, k) => v + (want[k] - v) * 0.05);
    if (from === 0.5 && to === 0.5) return;
    // Which side applies in this short stretch; at exactly 0.5 the wet share is zero.
    const high = from + to > 1, wetOf = (v) => Math.min(1, Math.max(0, high ? v - 0.5 : 0.5 - v) / 0.04);
    const x = Math.abs((from + to) / 2 - 0.5) * 2 * depth;
    const freq = high ? 20 * (8000 / 20) ** x : 18000 * (120 / 18000) ** x;
    const k = 2 - 1.8 * reso, t = Math.tan(Math.PI * freq / RATE), a1 = 1 / (1 + t * (t + k)), a2 = t * a1, a3 = t * a2;
    const w0 = wetOf(from), w1 = wetOf(to), n = buf.length / 2;
    for (let i = 0; i < n; i++) {
      const w = w0 + (w1 - w0) * (i + 1) / n;
      for (let c = 0; c < 2; c++) {
        const input = buf[2 * i + c], v3 = input - s[2 * c + 1];
        const v1 = a1 * s[2 * c] + a2 * v3, v2 = s[2 * c + 1] + a2 * s[2 * c] + a3 * v3;
        s[2 * c] = 2 * v1 - s[2 * c] + 1e-20; s[2 * c + 1] = 2 * v2 - s[2 * c + 1];
        buf[2 * i + c] = input + ((high ? input - k * v1 - v2 : v2) - input) * w;
      }
    }
  }
}

// Repeats in time with the mix. Only what is sent in echoes, so repeats ring on after the song stops.
class Echo {
  constructor() {
    this.line = new Float32Array(2 << 17); // up to 2.9 s of stereo
    this.at = 0;
    this.delay = null;
    this.old = 0; this.fade = 0; // previous spacing while crossing over to a new one
    this.knobs = null; // volume, repeats, tone
    this.lo = [0, 0]; this.hi = [0, 0];
  }
  process(dry, out, offset, send0, send1, delay, fx) {
    const { line, lo, hi } = this, mask = (1 << 17) - 1, n = dry.length / 2;
    // A changed setting crosses over to the new spacing; tempo changes glide.
    if (this.delay && Math.abs(delay / this.delay - 1) > 0.02) { this.old = this.delay; this.fade = GLIDE; this.delay = delay; }
    const d0 = this.delay ?? delay;
    this.delay = delay;
    // Settings glide to their new values, sample by sample, so turning a knob never clicks.
    const want = [fx.echoLevel, Math.min(0.9, fx.echoRepeats), 0.08 + 0.92 * fx.echoTone];
    const now = this.knobs ?? want, next = this.knobs = now.map((v, k) => v + (want[k] - v) * 0.1);
    const tap = (at, c) => {
      const p = Math.floor(at), a = line[2 * (p & mask) + c];
      return a + (line[2 * ((p + 1) & mask) + c] - a) * (at - p);
    };
    for (let i = 0; i < n; i++) {
      const x = (i + 1) / n, back = this.at - (d0 + (delay - d0) * x), send = send0 + (send1 - send0) * x;
      const level = now[0] + (next[0] - now[0]) * x, repeats = now[1] + (next[1] - now[1]) * x, tone = now[2] + (next[2] - now[2]) * x;
      for (let c = 0; c < 2; c++) {
        let wet = tap(back, c);
        if (this.fade) wet += (tap(this.at - this.old, c) - wet) * this.fade / GLIDE;
        out[offset + 2 * i + c] += wet * level;
        // Each repeat loses some bass and treble so it sits behind the next song.
        const y = dry[2 * i + c] * send + wet * repeats;
        hi[c] += tone * (y - hi[c]) + 1e-20;
        lo[c] += 0.025 * (hi[c] - lo[c]);
        line[2 * (this.at & mask) + c] = hi[c] - lo[c];
      }
      this.at++;
      if (this.fade) this.fade--;
    }
  }
}

// ---------- limiter ----------

export const LIMITER_DELAY = 220;
const CEILING = 0.97;

class Limiter {
  constructor() {
    const L = LIMITER_DELAY;
    this.delay = new Float32Array(L * 2);
    this.avg = new Float32Array(L).fill(1);
    this.sum = L;
    this.env = 1;
    this.release = 1 - Math.exp(-1 / (0.15 * RATE));
    this.q = []; this.head = 0; // increasing queue of [index, value] for a running minimum
    this.n = 0;
  }
  process(buf) {
    const L = LIMITER_DELAY, { delay, avg } = this;
    for (let i = 0; i < buf.length; i += 2) {
      const peak = Math.max(Math.abs(buf[i]), Math.abs(buf[i + 1]));
      this.env += (1 - this.env) * this.release;
      if (peak * this.env > CEILING) this.env = CEILING / peak;
      const q = this.q;
      while (q.length > this.head && q[q.length - 1][1] >= this.env) q.pop();
      q.push([this.n, this.env]);
      while (q[this.head][0] < this.n - L) this.head++;
      if (this.head > 4096) { q.splice(0, this.head); this.head = 0; }
      const j = this.n % L, low = q[this.head][1];
      this.sum += low - avg[j]; avg[j] = low;
      const g = Math.min(1, this.sum / L);
      const l = delay[2 * j], r = delay[2 * j + 1];
      delay[2 * j] = buf[i]; delay[2 * j + 1] = buf[i + 1];
      buf[i] = l * g; buf[i + 1] = r * g;
      this.n++;
    }
  }
}
