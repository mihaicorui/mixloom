import test from 'node:test';
import assert from 'node:assert/strict';
import { MixRenderer, RATE, BLOCK, LIMITER_DELAY } from '../src/dsp/render.js';
import * as M from '../src/core/mix.js';
import { song, toPcm } from './synth.js';

const clip = (path, bpm, seconds, offset) => M.makeClip(path, {
  title: path, artist: '', duration: seconds, soundStart: 0, soundEnd: seconds,
  grid: { bpm, anchors: [{ beat: 0, time: offset }] }, key: null, autoGain: 0,
});
function render(p, pcm, only) {
  const r = new MixRenderer(p, (k) => (only && k !== only ? null : pcm[k])), parts = [];
  while (!r.done) parts.push(r.next());
  const out = new Float32Array(parts.length * BLOCK);
  parts.forEach((b, k) => { for (let i = 0; i < BLOCK; i++) out[k * BLOCK + i] = b[2 * i]; });
  return { r, out: out.subarray(LIMITER_DELAY) };
}
const tone = (f, s, a = 0.3) => Float32Array.from({ length: RATE * s }, (_, i) => a * Math.sin(2 * Math.PI * f * i / RATE));
const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);
const crossings = (x) => { let n = 0; for (let i = 1; i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) n++; return n * RATE / x.length; };

test('beats of songs at different tempos land together', () => {
  const pcm = {
    a: toPcm(song({ rate: RATE, bpm: 122, seconds: 50, offset: 0.31, music: false })),
    b: toPcm(song({ rate: RATE, bpm: 128, seconds: 50, offset: 0.47, music: false })),
  };
  const p = M.newProject();
  M.addClip(p, clip('a', 122, 50, 0.31));
  M.addClip(p, clip('b', 128, 50, 0.47));
  M.setStyle(p, 1, 'swap');
  for (const c of p.clips) c.curves.low = [{ b: 0, v: 0.5 }];
  const lay = M.layout(p), map = M.tempoMap(p, lay);
  // Attack of each kick: first strong rise near the expected beat.
  const attack = (x, t) => {
    const s = Math.round((t - 0.04) * RATE);
    let peak = 0;
    for (let i = 0; i < 0.09 * RATE; i++) peak = Math.max(peak, Math.abs(x[s + i]));
    for (let i = 0; i < 0.09 * RATE; i++) if (Math.abs(x[s + i]) > 0.3 * peak) return (s + i) / RATE - t;
  };
  let worst = 0;
  const from = Math.ceil(lay[1].start) + 5, to = Math.floor(lay[0].end) - 5;
  for (const only of ['a', 'b']) {
    const { out } = render(p, pcm, only), errs = [];
    for (let b = from; b < to; b++) errs.push(attack(out, map.time(b)) * 1000);
    console.log(`  ${only}: kick offsets ${Math.min(...errs).toFixed(1)}..${Math.max(...errs).toFixed(1)} ms over ${errs.length} beats`);
    worst = Math.max(worst, ...errs.map(Math.abs));
  }
  assert.ok(worst < 12, `${worst} ms`);
});

test('changing tempo keeps pitch and level', () => {
  for (const speed of [100, 116, 124, 140]) {
    const p = M.newProject();
    M.addClip(p, clip('t', 120, 12, 0));
    p.fixedBpm = speed;
    const { out, r } = render(p, { t: toPcm(tone(440, 12)) });
    assert.ok(Math.abs(r.length - 12 * 120 / speed) < 0.01);
    const mid = out.subarray(RATE, RATE * 8);
    assert.ok(Math.abs(crossings(mid) - 440) < 2, `${crossings(mid)} Hz`);
    assert.ok(Math.abs(20 * Math.log10(rms(mid) / (0.3 / Math.SQRT2))) < 0.3, `level ${rms(mid)}`);
  }
});

test('neutral EQ is flat and a removed band is gone', () => {
  for (const f of [60, 250, 800, 2500, 9000]) {
    const p = M.newProject();
    M.addClip(p, clip('t', 120, 4, 0));
    const level = () => 20 * Math.log10(rms(render(p, { t: toPcm(tone(f, 4)) }).out.subarray(RATE, 3 * RATE)) / (0.3 / Math.SQRT2));
    assert.ok(Math.abs(level()) < 0.15, `${f} Hz ${level()}`);
    if (f === 60) { p.clips[0].curves.low = [{ b: 0, v: 0 }]; assert.ok(level() < -35, `${level()}`); }
  }
});

test('output never clips, even with loud songs together', () => {
  const pcm = { a: toPcm(tone(110, 30, 0.99)), b: toPcm(tone(117, 30, 0.99)) };
  const p = M.newProject();
  M.addClip(p, clip('a', 120, 30, 0)); M.addClip(p, clip('b', 120, 30, 0));
  p.clips.forEach((c) => { c.gain = 6; c.curves.vol = [{ b: 0, v: 1 }]; });
  const { out } = render(p, pcm);
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak <= 0.9701 && peak > 0.9, `${peak}`);
});

test('editing while playing leaves no jump', () => {
  const p = M.newProject();
  M.addClip(p, clip('t', 120, 20, 0));
  const pcm = toPcm(tone(200, 20)), r = new MixRenderer(p, () => pcm);
  const all = [];
  for (let k = 0; k < 300; k++) {
    if (k % 40 === 20) { p.fixedBpm = 118 + (k % 7); r.setProject(structuredClone(p)); }
    all.push(...r.next().filter((_, i) => i % 2 === 0));
  }
  let jump = 0;
  for (let i = 1000; i < all.length; i++) jump = Math.max(jump, Math.abs(all[i] - all[i - 1]));
  assert.ok(jump < 0.3 * 2 * Math.PI * 200 / RATE * 1.5, `${jump}`);
});

test('missing audio renders as silence; empty mix ends at once', () => {
  const p = M.newProject();
  assert.ok(new MixRenderer(p, () => null).done);
  M.addClip(p, clip('x', 120, 3, 0));
  const { out } = render(p, {});
  assert.ok(out.every((v) => v === 0));
});

test('filter removes treble below the middle, bass above, and is exact at the middle', () => {
  const level = (f, v) => {
    const p = M.newProject();
    M.addClip(p, clip('t', 120, 4, 0));
    p.clips[0].curves.filter = [{ b: 0, v }];
    return 20 * Math.log10(rms(render(p, { t: toPcm(tone(f, 4)) }).out.subarray(RATE, 3 * RATE)) / (0.3 / Math.SQRT2));
  };
  for (const f of [60, 1000, 9000]) assert.ok(Math.abs(level(f, 0.5)) < 0.15);
  assert.ok(level(9000, 0.15) < -30 && Math.abs(level(60, 0.15)) < 1.5, `${level(9000, 0.15)} ${level(60, 0.15)}`);
  assert.ok(level(60, 0.9) < -30 && Math.abs(level(9000, 0.9)) < 1.5, `${level(60, 0.9)} ${level(9000, 0.9)}`);
});

test('filter sweeps are smooth through the middle', () => {
  const p = M.newProject();
  M.addClip(p, clip('t', 120, 8, 0));
  p.clips[0].curves.filter = [{ b: 0, v: 0 }, { b: 8, v: 1 }, { b: 12, v: 0.5 }, { b: 16, v: 0.5 }];
  const { out } = render(p, { t: toPcm(tone(200, 8)) });
  let jump = 0;
  for (let i = 2000; i < 7.9 * RATE; i++) jump = Math.max(jump, Math.abs(out[i] - out[i - 1]));
  assert.ok(jump < 0.3 * 2 * Math.PI * 200 / RATE * 1.6, `${jump}`);
});

test('echo repeats in time after the song stops, then dies away', () => {
  const burst = new Float32Array(4 * RATE);
  for (let i = 0; i < 0.05 * RATE; i++) burst[Math.round(3.5 * RATE) + i] = 0.5 * Math.sin(2 * Math.PI * 800 * i / RATE);
  const run = (echo) => {
    const p = M.newProject();
    M.addClip(p, clip('t', 120, 4, 0));
    p.clips[0].curves.echo = [{ b: 0, v: echo }];
    return render(p, { t: toPcm(burst) });
  };
  const dry = run(0), wet = run(1);
  assert.ok(Math.abs(dry.r.length - 4) < 1e-6 && Math.abs(wet.r.length - 9) < 1e-6);
  const at = (x, t) => rms(x.subarray(Math.round(t * RATE), Math.round((t + 0.05) * RATE)));
  const hits = [1, 2, 3, 4].map((n) => at(wet.out, 3.5 + n * 0.375)); // 3/4 beat at 120 BPM
  console.log('  repeats', hits.map((h) => h.toFixed(3)).join(' '));
  assert.ok(hits[0] > 0.1);
  for (let i = 1; i < 4; i++) assert.ok(hits[i] < hits[i - 1] * 0.7 && hits[i] > hits[i - 1] * 0.3);
  assert.ok(at(wet.out, 3.5 + 0.2) < 0.001 && at(wet.out, 8.8) < 0.001);
});

test('every ready-made transition plays without clipping or dropouts', () => {
  const pcm = { a: toPcm(song({ rate: RATE, bpm: 122, seconds: 40, offset: 0.3 })), b: toPcm(song({ rate: RATE, bpm: 126, seconds: 40, offset: 0.2 })) };
  for (const style of Object.keys(M.STYLES)) {
    const p = M.newProject();
    M.addClip(p, clip('a', 122, 40, 0.3)); M.addClip(p, clip('b', 126, 40, 0.2));
    M.setStyle(p, 1, style);
    const { out } = render(p, pcm), lay = M.layout(p), map = M.tempoMap(p, lay);
    let peak = 0;
    for (const v of out) peak = Math.max(peak, Math.abs(v));
    assert.ok(peak < 0.971);
    for (let b = Math.ceil(lay[1].start); b < lay[0].end; b++) {
      const s = Math.round(map.time(b) * RATE);
      assert.ok(rms(out.subarray(s, s + RATE / 2)) > 0.02, `${style} quiet at beat ${b}`);
    }
  }
});

test('echo settings: spacing, repeats, volume and tone', () => {
  const run = (fx, f = 800) => {
    const x = new Float32Array(4 * RATE);
    for (let i = 0; i < 0.05 * RATE; i++) x[RATE + i] = 0.4 * Math.sin(2 * Math.PI * f * i / RATE);
    const p = M.newProject();
    M.addClip(p, clip('t', 120, 4, 0));
    p.clips[0].curves.echo = [{ b: 0, v: 1 }];
    p.clips[0].fx = { ...M.FX, ...fx };
    const { out } = render(p, { t: toPcm(x) });
    return (n, beats) => { const s = Math.round((1 + n * beats * 0.5) * RATE); return rms(out.subarray(s, s + 0.05 * RATE)); };
  };
  for (const beats of [0.25, 0.5, 1, 2]) assert.ok(run({ echoBeats: beats })(1, beats) > 0.08, `spacing ${beats}`);
  const few = run({ echoRepeats: 0.1 }), many = run({ echoRepeats: 0.9 });
  assert.ok(few(3, 0.75) < 0.01 && many(3, 0.75) > 0.1);
  assert.ok(run({ echoLevel: 0 })(1, 0.75) < 1e-4);
  assert.ok(run({ echoTone: 0 }, 6000)(1, 0.75) < 0.3 * run({ echoTone: 1 }, 6000)(1, 0.75));
});

test('strongest settings stay stable and die away', () => {
  const p = M.newProject();
  M.addClip(p, clip('a', 122, 20, 0.3));
  p.clips[0].curves.echo = [{ b: 0, v: 1 }];
  p.clips[0].curves.filter = [{ b: 0, v: 0 }, { b: 40, v: 1 }];
  p.clips[0].fx = { echoBeats: 1, echoRepeats: 0.9, echoLevel: 1, echoTone: 1, filterReso: 1, filterDepth: 1 };
  const { out } = render(p, { a: toPcm(song({ rate: RATE, bpm: 122, seconds: 20 })) });
  let peak = 0;
  for (const v of out) peak = Math.max(peak, Math.abs(v));
  assert.ok(peak <= 0.971, `${peak}`);
  assert.ok(rms(out.subarray(out.length - RATE)) < 0.003, `${rms(out.subarray(out.length - RATE))}`);
});

test('filter settings: resonance and depth', () => {
  const level = (f, v, fx) => {
    const p = M.newProject();
    M.addClip(p, clip('t', 120, 4, 0));
    p.clips[0].curves.filter = [{ b: 0, v }];
    p.clips[0].fx = { ...M.FX, ...fx };
    return 20 * Math.log10(rms(render(p, { t: toPcm(tone(f, 4, 0.1)) }).out.subarray(RATE, 3 * RATE)) / (0.1 / Math.SQRT2));
  };
  assert.ok(level(1470, 0.25, { filterReso: 1 }) > level(1470, 0.25, { filterReso: 0 }) + 12); // at the cutoff
  assert.ok(level(3000, 0, { filterDepth: 1 }) < level(3000, 0, { filterDepth: 0.3 }) - 25);
});

test('turning the knobs while playing makes no clicks', () => {
  const p = M.newProject();
  M.addClip(p, clip('t', 120, 20, 0));
  p.clips[0].curves.echo = [{ b: 0, v: 0.5 }];
  p.clips[0].curves.filter = [{ b: 0, v: 0.3 }];
  p.clips[0].fx = { ...M.FX };
  // Fade in, so echoes don't replay an abrupt start.
  const pcm = toPcm(tone(200, 20, 0.15).map((v, i) => v * Math.min(1, i / RATE * 4))), r = new MixRenderer(p, () => pcm), all = [];
  const spacing = [0.25, 1, 0.5, 2, 0.75];
  for (let k = 0; k < 400; k++) {
    if (k % 40 === 39) {
      const n = (k + 1) / 40;
      p.clips[0].fx = { echoBeats: spacing[n % 5], echoRepeats: (n % 3) * 0.3, echoLevel: (n % 2) * 0.5 + 0.4, echoTone: (n % 4) / 4, filterReso: (n % 4) / 3, filterDepth: 0.4 + (n % 3) * 0.3 };
      r.setProject(structuredClone(p));
    }
    const b = r.next();
    for (let i = 0; i < b.length; i += 2) all.push(b[i]);
  }
  let bend = 0; // a click shows up as a sudden change of slope
  for (let i = 3000; i < all.length; i++) bend = Math.max(bend, Math.abs(all[i] - 2 * all[i - 1] + all[i - 2]));
  console.log('  sharpest bend', bend.toFixed(5));
  assert.ok(bend < 0.001, `${bend}`);
});
