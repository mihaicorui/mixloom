import { FFT } from './fft.js';

export const ANALYSIS_RATE = 11025;
export const WAVE_STEP = 256; // samples at 44.1 kHz per waveform column
const HOP = 64, WIN = 512;
const FPS = ANALYSIS_RATE / HOP;
// Flux peaks before the attack reaches the window centre; measured with clicks in tests.
const ONSET_SHIFT = 0.009;

// mono: Float32Array at ANALYSIS_RATE. Returns everything known about the song.
export function analyze(mono) {
  const duration = mono.length / ANALYSIS_RATE;
  const { loudness, soundStart, soundEnd } = levels(mono, duration);
  const on = onsets(mono);
  const { bpm, first } = tempo(on.env, duration);
  const grid = { bpm, anchors: [{ beat: 0, time: downbeat(on, bpm, first, duration) }] };
  return {
    grid, soundStart, soundEnd,
    key: findKey(mono),
    autoGain: loudness > -60 ? Math.max(-12, Math.min(6, -14 - loudness)) : 0,
  };
}

function levels(x, duration) {
  const size = Math.round(ANALYSIS_RATE * 0.05);
  const db = [];
  for (let i = 0; i + size <= x.length; i += size) {
    let e = 0;
    for (let j = 0; j < size; j++) e += x[i + j] ** 2;
    db.push(10 * Math.log10(e / size + 1e-12));
  }
  const first = db.findIndex((d) => d > -55);
  if (first < 0) return { loudness: -Infinity, soundStart: 0, soundEnd: duration };
  const last = db.findLastIndex((d) => d > -55);
  // Loudness of the busy part of the song: ignore anything 10 dB under the mean.
  const mean = (a) => 10 * Math.log10(a.reduce((s, d) => s + 10 ** (d / 10), 0) / a.length);
  const all = mean(db);
  return {
    loudness: mean(db.filter((d) => d > all - 10)),
    soundStart: first * 0.05,
    soundEnd: Math.min(duration, (last + 1) * 0.05),
  };
}

// Onset strength over time, plus coarse spectra for finding bar starts.
function onsets(x) {
  const fft = new FFT(WIN);
  const frames = Math.max(1, Math.floor(x.length / HOP));
  const mag = new Float64Array(WIN / 2);
  let prev = new Float64Array(WIN / 2), cur = new Float64Array(WIN / 2);
  const full = new Float32Array(frames), low = new Float32Array(frames);
  const BANDS = 24, spec = new Float32Array(frames * BANDS);
  const bandOf = Array.from({ length: WIN / 2 }, (_, k) =>
    Math.min(BANDS - 1, Math.floor(BANDS * Math.log2(1 + k) / Math.log2(WIN / 2))));
  for (let f = 0; f < frames; f++) {
    fft.magnitudes(x, f * HOP - WIN / 2, mag);
    let a = 0, b = 0;
    for (let k = 1; k < WIN / 2; k++) {
      cur[k] = Math.log1p(20 * mag[k]);
      const d = cur[k] - prev[k];
      if (f > 0 && d > 0) { a += d; if (k <= 7) b += d; }
      spec[f * BANDS + bandOf[k]] += cur[k];
    }
    full[f] = a; low[f] = b;
    [prev, cur] = [cur, prev];
  }
  const scale = (v) => {
    let s = 0;
    for (const e of v) s += e * e;
    s = Math.sqrt(s / v.length) || 1;
    return v.map((e) => e / s);
  };
  const F = scale(full), L = scale(low);
  const env = F.map((v, i) => v + 1.5 * L[i]);
  // Remove the slow-moving average so only peaks remain.
  const R = Math.round(FPS * 0.25), out = new Float32Array(frames);
  let sum = 0;
  for (let i = -R; i < frames; i++) {
    if (i + R < frames) sum += env[i + R];
    if (i - R - 1 >= 0) sum -= env[i - R - 1];
    if (i >= 0) out[i] = Math.max(0, env[i] - sum / (2 * R + 1));
  }
  return { env: out, spec, BANDS, frames };
}

function tempo(env, duration) {
  const energy = env.reduce((s, v) => s + v * v, 0);
  if (duration < 4 || !(energy > 0)) return { bpm: 120, first: 0 };
  // 1. Rough tempo from self-similarity.
  const maxLag = Math.ceil(FPS * 60 / 55) * 4;
  const ac = new Float64Array(maxLag + 2);
  for (let l = 1; l < ac.length; l++) {
    let s = 0;
    for (let i = l; i < env.length; i++) s += env[i] * env[i - l];
    ac[l] = s / Math.max(1, env.length - l);
  }
  const at = (l) => { const i = Math.floor(l); return i + 1 < ac.length ? ac[i] + (ac[i + 1] - ac[i]) * (l - i) : 0; };
  let best = 0, rough = 120;
  for (let bpm = 60; bpm <= 200; bpm += 0.25) {
    const l = FPS * 60 / bpm;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 128) / 0.8) ** 2);
    const s = (at(l) + 0.7 * at(2 * l) + 0.7 * at(4 * l)) * prior;
    if (s > best) { best = s; rough = bpm; }
  }
  // 2. Sharpen: how strongly does the whole song pulse at this rate?
  const pulse = (bpm) => {
    let total = 0;
    for (const h of [1, 2, 4]) {
      const w = 2 * Math.PI * h * bpm / 60 / FPS, c = Math.cos(w), s = Math.sin(w);
      let re = 1, im = 0, x = 0, y = 0;
      for (let i = 0; i < env.length; i++) {
        x += env[i] * re; y += env[i] * im;
        const t = re * c - im * s; im = re * s + im * c; re = t;
      }
      total += Math.hypot(x, y);
    }
    return total;
  };
  const step = Math.max(0.02, 60 / duration / 8);
  let bpm = rough, top = 0;
  for (let b = rough * 0.975; b <= rough * 1.025; b += step) {
    const s = pulse(b);
    if (s > top) { top = s; bpm = b; }
  }
  // 3. Fit a straight line through the beat positions of successive stretches.
  let first = phase(env, bpm, 0, env.length, 0, 60 / bpm / 2);
  for (const tolerance of [0.12, 0.05, 0.03]) {
    const per = 60 / bpm, chunk = 16 * per;
    const pts = [];
    for (let t = first; t + chunk <= duration; t += chunk) {
      const n = Math.round((t - first) / per);
      const w = { strength: 0 };
      const p = phase(env, bpm, Math.floor(t * FPS), Math.floor((t + chunk) * FPS), first + n * per, tolerance, w);
      pts.push({ n: n + 8, t: p + 8 * per, w: w.strength });
    }
    if (pts.length < 2) break;
    const W = pts.reduce((s, p) => s + p.w, 0);
    if (!(W > 0)) break;
    const mn = pts.reduce((s, p) => s + p.w * p.n, 0) / W, mt = pts.reduce((s, p) => s + p.w * p.t, 0) / W;
    let num = 0, den = 0;
    for (const p of pts) { num += p.w * (p.n - mn) * (p.t - mt); den += p.w * (p.n - mn) ** 2; }
    const slope = num / den;
    if (!(Math.abs(slope / per - 1) < 0.02)) break;
    bpm = 60 / slope;
    first = mt - mn * slope;
  }
  const per = 60 / bpm;
  first = ((first % per) + per) % per;
  return { bpm, first };
}

// Best beat position within +-range seconds of `near`, judged over frames [from, to).
function phase(env, bpm, from, to, near, range, info = {}) {
  const per = FPS * 60 / bpm, c = near * FPS, r = range * FPS;
  const score = (o) => {
    let s = 0;
    for (let t = o + per * Math.ceil((from - o) / per); t < to - 1; t += per) {
      const i = Math.floor(t);
      if (i >= 1) s += env[i] + (env[i + 1] - env[i]) * (t - i) + 0.5 * (env[i - 1] + env[Math.min(env.length - 1, i + 2)]);
    }
    return s;
  };
  let best = -1, at = c;
  for (let d = -r; d <= r; d += 0.5) {
    const s = score(c + d);
    if (s > best) { best = s; at = c + d; }
  }
  const a = score(at - 0.5), b = score(at + 0.5), den = a - 2 * best + b;
  if (den < 0) at += 0.25 * (a - b) / den;
  info.strength = best;
  return at / FPS;
}

// Which of the four beats starts the bar: music changes most there.
function downbeat({ spec, BANDS, frames }, bpm, first, duration) {
  const per = 60 / bpm, n = Math.floor((duration - first) / per);
  const beats = [];
  for (let b = 0; b < n; b++) {
    const v = new Float64Array(BANDS);
    const from = Math.round((first + b * per) * FPS), to = Math.min(frames, Math.round((first + (b + 1) * per) * FPS));
    for (let f = from; f < to; f++) for (let k = 0; k < BANDS; k++) v[k] += spec[f * BANDS + k] / (to - from);
    beats.push(v);
  }
  const score = [0, 0, 0, 0];
  for (let b = 4; b + 4 <= n; b++) {
    let d = 0;
    for (let k = 0; k < BANDS; k++) {
      let x = 0;
      for (let j = 0; j < 4; j++) x += beats[b + j][k] - beats[b - 1 - j][k];
      d += Math.abs(x) + Math.abs(beats[b][k] - beats[b - 1][k]);
    }
    score[b % 4] += d * d;
  }
  const p = score.indexOf(Math.max(...score));
  return first + p * per + ONSET_SHIFT;
}

const NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const MAJOR = [5, 2, 3.5, 2, 4.5, 4, 2, 4.5, 2, 3.5, 1.5, 4];
// Natural minor: dance and pop rarely raise the seventh.
const MINOR = [5.5, 2, 3, 4.8, 2, 3.5, 2, 4.8, 3, 2, 3.5, 2];

export function findKey(x) {
  const N = 8192, fft = new FFT(N), mag = new Float64Array(N / 2), chroma = new Float64Array(12);
  const bins = [];
  for (let k = 1; k < N / 2; k++) {
    const f = k * ANALYSIS_RATE / N;
    if (f < 60 || f > 1600) continue;
    const note = 69 + 12 * Math.log2(f / 440), pc = Math.round(note);
    bins.push([k, ((pc % 12) + 12) % 12, Math.max(0, 1 - 2 * Math.abs(note - pc))]);
  }
  const hop = Math.max(N / 2, Math.floor(x.length / 600));
  for (let o = 0; o + N <= x.length; o += hop) {
    fft.magnitudes(x, o, mag);
    const c = new Float64Array(12);
    for (const [k, pc, w] of bins) if (mag[k] > mag[k - 1] && mag[k] >= mag[k + 1]) c[pc] += w * Math.sqrt(mag[k]);
    const s = c.reduce((a, b) => a + b, 0);
    if (s > 0) for (let i = 0; i < 12; i++) chroma[i] += c[i] / s;
  }
  if (!chroma.some((v) => v > 0)) return null;
  let best = -Infinity, key = null;
  for (let r = 0; r < 12; r++) {
    for (const minor of [false, true]) {
      const c = correlate(chroma, minor ? MINOR : MAJOR, r);
      if (c > best) { best = c; key = { name: NAMES[r] + (minor ? 'm' : ''), camelot: camelot(r, minor) }; }
    }
  }
  return key;
}

function correlate(c, profile, root) {
  const mc = c.reduce((a, b) => a + b) / 12, mp = profile.reduce((a, b) => a + b) / 12;
  let xy = 0, xx = 0, yy = 0;
  for (let i = 0; i < 12; i++) {
    const a = c[(i + root) % 12] - mc, b = profile[i] - mp;
    xy += a * b; xx += a * a; yy += b * b;
  }
  return xy / (Math.sqrt(xx * yy) || 1);
}

export function camelot(root, minor) {
  const major = minor ? (root + 3) % 12 : root;
  return `${((major * 7 + 7) % 12) + 1}${minor ? 'A' : 'B'}`;
}

// Four bytes per column: peak, low, mid, high level.
export function waveform(pcm) {
  const frames = pcm.length / 2, cols = Math.ceil(frames / WAVE_STEP), out = new Uint8Array(cols * 4);
  const kl = 1 - Math.exp(-2 * Math.PI * 200 / 44100), kh = 1 - Math.exp(-2 * Math.PI * 2500 / 44100);
  let lo = 0, hi = 0;
  for (let c = 0; c < cols; c++) {
    let p = 0, l = 0, m = 0, h = 0;
    for (let i = c * WAVE_STEP, e = Math.min(frames, i + WAVE_STEP); i < e; i++) {
      const s = (pcm[2 * i] + pcm[2 * i + 1]) / 65536;
      lo += kl * (s - lo); hi += kh * (s - hi);
      p = Math.max(p, Math.abs(s)); l = Math.max(l, Math.abs(lo));
      m = Math.max(m, Math.abs(hi - lo)); h = Math.max(h, Math.abs(s - hi));
    }
    out.set([p, l, m, h].map((v) => Math.min(255, Math.round(v * 255))), c * 4);
  }
  return out;
}
