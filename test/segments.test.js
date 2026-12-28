import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../src/core/mix.js';
import * as S from '../src/core/segments.js';
import * as G from '../src/core/grid.js';
import { MixRenderer, RATE, BLOCK, LIMITER_DELAY } from '../src/dsp/render.js';
import { song, toPcm } from './synth.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
const clip = (path, bpm, seconds = 128, offset = 0.3) => M.makeClip(path, {
  title: path, artist: '', duration: seconds, soundStart: 0, soundEnd: seconds,
  grid: { bpm, anchors: [{ beat: 0, time: offset }] }, key: null, autoGain: 0,
});
const make = (...bpms) => { const p = M.newProject(); bpms.forEach((b, i) => M.addClip(p, clip('abcdef'[i], b))); return p; };
const overlap = (p, i) => { const l = M.layout(p); return l[i - 1].end - l[i].start; };

test('cutting the middle closes the gap and keeps overlaps', () => {
  const p = make(120, 126, 124), o1 = overlap(p, 1), o2 = overlap(p, 2), c = p.clips[1], out = c.out;
  S.removeSection(p, 1, 64, 96);
  near(c.out, out - 32); near(overlap(p, 1), o1); near(overlap(p, 2), o2);
  near(S.sourceBeat(c, 63.5), 63.5); near(S.sourceBeat(c, 64), 96); near(S.sourceBeat(c, 70), 102);
  assert.equal(S.joins(c).length, 1); near(S.joins(c)[0], 64);
});

test('cut then paste back in the same place restores the song', () => {
  const p = make(120, 126), before = structuredClone(p), copied = S.copySection(p, 0, 64, 96);
  S.removeSection(p, 0, 64, 96);
  S.pasteSection(p, 0, 64, copied);
  assert.equal(p.clips[0].parts.length, 1);
  near(p.clips[0].out, before.clips[0].out);
  for (const b of [0, 50, 70, 100, 200]) near(S.sourceBeat(p.clips[0], b), b);
  assert.deepEqual(M.layout(p).map((l) => l.pos), M.layout(before).map((l) => l.pos));
});

test('repeating a part plays it twice and moves later songs', () => {
  const p = make(120, 126), o = overlap(p, 1);
  const put = S.pasteSection(p, 0, 16, S.copySection(p, 0, 0, 16));
  assert.deepEqual(put, { index: 0, a: 16, b: 32 });
  near(S.sourceBeat(p.clips[0], 17), 1); near(S.sourceBeat(p.clips[0], 33), 17); near(overlap(p, 1), o);
});

test('looping plays a part the chosen number of times, in time', () => {
  for (const times of [2, 4, 16]) {
    const p = make(120, 126), o = overlap(p, 1), c = p.clips[0], out = c.out;
    const put = S.loopSection(p, 0, 32, 40, times);
    assert.deepEqual(put, { index: 0, a: 32, b: 32 + 8 * times });
    near(c.out, out + 8 * (times - 1)); near(overlap(p, 1), o);
    for (let k = 0; k < times; k++) near(S.sourceBeat(c, 32 + 8 * k + 3), 35);
    near(S.sourceBeat(c, 32 + 8 * times + 1), 41);
  }
});

test('pasting at the very start of a cut-out piece', () => {
  const p = make(120, 126, 124), later = S.copySection(p, 0, 16, 24);
  S.pasteSection(p, 1, 100, S.copySection(p, 0, 32, 48)); // piece of a inside b
  const before = M.layout(p), put = S.pasteSection(p, 2, 32, later), lay = M.layout(p);
  near(lay[2].start, before[2].start); near(lay[2].end, before[2].end + 8); near(lay[3].start, before[3].start + 8);
  near(S.sourceBeat(p.clips[2], p.clips[2].in), 16); near(S.sourceBeat(p.clips[2], put.b), 32);
});

test('cutting at either end trims, and overlaps survive', () => {
  const p = make(120, 126, 124), o1 = overlap(p, 1), o2 = overlap(p, 2), c = p.clips[1];
  S.removeSection(p, 1, c.in, 16);
  near(c.in, 16); near(overlap(p, 1), o1, 2.01); near(overlap(p, 2), o2);
  S.removeSection(p, 1, 200, c.out);
  near(c.out, 200); near(overlap(p, 2), o2, 2.01);
  assert.throws(() => S.removeSection(p, 1, c.in, c.out), /whole song/);
});

test('pasting into another song splits it around the piece, without gaps', () => {
  for (const at of [100, 0, 1e9]) {
    const p = make(120, 126, 124), total = M.mixEnd(M.layout(p));
    const copied = S.copySection(p, 0, 32, 48);
    const put = S.pasteSection(p, 1, at, copied), lay = M.layout(p), piece = lay[put.index];
    assert.equal(p.clips.length, at === 100 ? 5 : 4);
    assert.equal(piece.clip.path, 'a');
    near(piece.end - piece.start, 16);
    for (let k = 1; k < lay.length; k++) assert.ok(lay[k].start <= Math.max(...lay.slice(0, k).map((l) => l.end)) + 1e-6, `silence before ${k} at ${at}`);
    near(S.clipTime(piece.clip, piece.clip.in), G.beatToTime(p.clips[0].grid, 32));
    if (at === 100) { near(lay[1].end, piece.start); near(piece.end, lay[3].start); near(M.mixEnd(lay), total + 16); near(M.tempoMap(p).bpmAt(piece.start + 8), 126); }
    assert.equal(new Set(p.clips.map((c) => c.id)).size, p.clips.length);
    lay.forEach((l) => assert.ok(Number.isInteger(Math.round(l.pos * 1e6) / 1e6)));
  }
});

test('hand-drawn curves follow cuts and pastes', () => {
  const p = make(120), c = p.clips[0];
  c.curves.vol = [{ b: 0, v: 1 }, { b: 80, v: 0.2 }, { b: 160, v: 1 }];
  const want = M.curveValue(c.curves.vol, 120), copied = S.copySection(p, 0, 40, 100);
  S.removeSection(p, 0, 40, 100);
  near(M.curveValue(c.curves.vol, 60), want);
  S.pasteSection(p, 0, 40, copied);
  near(M.curveValue(c.curves.vol, 120), want);
});

test('correcting the grid of an edited song keeps joins on beats and at the same music', () => {
  for (const fix of [(g) => G.shifted(g, 0.02), (g) => G.scaled(g, 2), (g) => G.withDownbeatAt(g, 0.8), (g) => G.withBpm(g, 120.4)]) {
    const p = make(120, 126), c = p.clips[0];
    S.removeSection(p, 0, 64, 96); S.pasteSection(p, 0, 128, S.copySection(p, 0, 16, 32));
    const times = S.joins(c).map((j) => S.clipTime(c, j + 1e-7)), endT = S.clipTime(c, c.out);
    M.changeGrid(p, 0, fix(c.grid));
    for (const [k, j] of S.joins(c).entries()) { near(j, Math.round(j)); near(S.clipTime(c, j + 1e-7), times[k], 0.26); }
    near(S.clipTime(c, c.out), endT, 0.26);
  }
});

test('random editing never breaks the arrangement', () => {
  let p = make(120, 122, 124, 126), copied = null, seed = 5;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let k = 0; k < 3000; k++) {
    if (p.clips.length > 12 || !p.clips.length) p = make(120, 122, 124, 126);
    const i = rnd(p.clips.length), c = p.clips[i], a = Math.ceil(c.in) + rnd(Math.max(1, Math.floor(c.out - c.in - 2))), b = Math.min(Math.floor(c.out), a + 1 + rnd(64));
    try {
      const op = rnd(9);
      if (op === 8 && c.out - c.in < 2000) S.loopSection(p, i, a, Math.min(b, a + 8), 2 + rnd(3));
      if (op === 0) S.removeSection(p, i, a, b);
      if (op === 1) copied = S.copySection(p, i, a, b);
      if (op === 2 && copied) S.pasteSection(p, i, a, copied);
      if (op === 3) S.splitClip(p, i, a);
      if (op === 4) M.trimOut(p, i, a);
      if (op === 5) M.slideClip(p, i, rnd(60) - 30);
      if (op === 6) M.changeGrid(p, i, rnd(2) ? G.withDownbeatAt(c.grid, rnd(60)) : G.shifted(c.grid, 0.005));
      if (op === 7 && rnd(3) === 0) M.removeClip(p, i);
    } catch (e) { if (!/whole song|further into|at least one/.test(e.message)) throw e; }
    const lay = M.layout(p);
    assert.equal(new Set(p.clips.map((q) => q.id)).size, p.clips.length);
    lay.forEach((l, j) => {
      assert.ok(l.end > l.start, 'length');
      const [lo, hi] = S.clipRange(l.clip); assert.ok(l.clip.in >= lo - 1e-3 && l.clip.out <= hi + 1e-3, 'inside');
      if (j) assert.ok(l.start - lay[j - 1].end <= 4.001, 'gap');
      if (j > 1) assert.ok(l.start >= lay[j - 2].end - 1e-3, 'three at once');
      for (const q of S.joins(l.clip)) near(q, Math.round(q), 1e-6);
    });
    assert.ok(Number.isFinite(M.tempoMap(p, lay).time(M.mixEnd(lay))));
  }
});

test('a split song lists once in the track list', () => {
  const p = make(120, 126);
  S.splitClip(p, 0, 64);
  assert.equal(M.trackList(p).trim().split('\r\n').length, 2);
});

function render(p, pcm) {
  const r = new MixRenderer(p, () => pcm), parts = [];
  while (!r.done) parts.push(r.next());
  const out = new Float32Array(parts.length * BLOCK);
  parts.forEach((b, k) => { for (let i = 0; i < BLOCK; i++) out[k * BLOCK + i] = b[2 * i]; });
  return out.subarray(LIMITER_DELAY);
}

// How far the music of clip i is from the music of the clip before it, in beats of a bar.
const phase = (p, i) => {
  const l = M.layout(p), b = l[i].start + 1;
  const d = S.sourceBeat(l[i].clip, b - l[i].pos) - S.sourceBeat(l[i - 1].clip, b - l[i - 1].pos);
  return ((d % 4) + 4) % 4;
};
const inTime = (p, i) => { const f = phase(p, i); assert.ok(Math.min(f, 4 - f) < 1e-5, `clip ${i} is ${f} beats off`); };

test('editing between beats is exact, and the songs around it stay in time', () => {
  const p = make(120, 126, 124), c = p.clips[1], o = overlap(p, 2), out = c.out, before = structuredClone(p);
  const copied = S.copySection(p, 1, 64.37, 81.92, true);
  near(copied.n, 17.55);
  S.removeSection(p, 1, 64.37, 81.92);
  near(c.out, out - 17.55); near(S.sourceBeat(c, 64.37), 81.92); near(overlap(p, 2), o); inTime(p, 1); inTime(p, 2);
  S.pasteSection(p, 1, 64.37, copied, true);
  assert.equal(c.parts.length, 1); near(M.layout(p)[2].pos, M.layout(before)[2].pos);
  const put = S.loopSection(p, 1, 70.2, 71.45, 8, true);
  near(put.a, 70.2); near(put.b, 80.2); near(S.sourceBeat(c, 70.2 + 1.25 * 5 + 0.3), 70.5); inTime(p, 2);
  S.removeSection(p, 1, c.in, 10.3); inTime(p, 1); inTime(p, 2); // off the start
  S.removeSection(p, 1, 200.4, c.out); inTime(p, 2);             // off the end
  S.splitClip(p, 1, 100.77, true); near(p.clips[1].out, 100.77); near(M.layout(p)[2].start, M.layout(p)[1].end);
  assert.throws(() => S.copySection(p, 0, 20, 20.02, true), /longer/);
});

test('a song added or reordered next to an off-beat edit is placed in time', () => {
  const p = make(120, 126);
  S.removeSection(p, 1, 50.3, 60.95);
  M.addClip(p, clip('z', 125)); inTime(p, 2);
  M.reorderClip(p, 2, 1); inTime(p, 1); inTime(p, 2);
});

test('beats follow the music after an off-beat cut', () => {
  const p = make(120), c = p.clips[0];
  S.removeSection(p, 0, 16.4, 33.1);
  near(S.nearBeat(c, 20), 19.3 + 1); near(S.sourceBeat(c, S.nearBeat(c, 30, 4)) % 4, 0);
  const beats = S.beatsBetween(c, 14.5, 19);
  assert.deepEqual(beats.map((q) => +q.b.toFixed(4)), [15, 16, 17.3, 18.3]);
  assert.deepEqual(beats.map((q) => q.bar), [false, true, false, false]);
  M.changeGrid(p, 0, G.shifted(c.grid, 0.05)); // the cut stays at the same moment of the music
  near(S.clipTime(c, S.joins(c)[0] + 1e-7), G.beatToTime(clip('a', 120).grid, 33.1), 1e-3);
});

test('random exact editing never breaks the arrangement', () => {
  let p = make(120, 122, 124), copied = null, seed = 11;
  const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let k = 0; k < 3000; k++) {
    if (p.clips.length > 10 || !p.clips.length || p.clips.some((c) => c.parts?.length > 200)) p = make(120, 122, 124);
    const i = Math.floor(rnd() * p.clips.length), c = p.clips[i], a = c.in + rnd() * (c.out - c.in), b = Math.min(c.out, a + 0.05 + rnd() * 20);
    try {
      const op = Math.floor(rnd() * 7);
      if (op === 0) S.removeSection(p, i, a, b);
      if (op === 1) copied = S.copySection(p, i, a, b, true);
      if (op === 2 && copied) S.pasteSection(p, i, a, copied, rnd() < 0.7);
      if (op === 3) S.splitClip(p, i, a, true);
      if (op === 4) S.loopSection(p, i, a, b, 2, rnd() < 0.7);
      if (op === 5) M.changeGrid(p, i, G.shifted(c.grid, 0.003));
      if (op === 6 && p.clips.length > 1) M.reorderClip(p, i, 0);
    } catch (e) { if (!/whole song|further into|longer/.test(e.message)) throw e; }
    const lay = M.layout(p);
    lay.forEach((l, j) => {
      const [lo, hi] = S.clipRange(l.clip);
      assert.ok(l.end > l.start && l.clip.in >= lo - 1e-3 && l.clip.out <= hi + 1e-3, `inside, step ${k}`);
      if (j) assert.ok(l.start - lay[j - 1].end <= 4.001, 'gap');
      if (j > 1) assert.ok(l.start >= lay[j - 2].end - 1e-3, 'three at once');
    });
    assert.ok(Number.isFinite(M.tempoMap(p, lay).time(M.mixEnd(lay))));
  }
});

test('off-beat joins do not click', () => {
  const p = M.newProject();
  M.addClip(p, clip('x', 124, 30, 0.3));
  S.removeSection(p, 0, 16.43, 21.18); S.loopSection(p, 0, 30.21, 31.08, 6, true);
  const tone = render(p, toPcm(Float32Array.from({ length: 30 * RATE }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 200 * i / RATE))));
  let jump = 0;
  for (let i = RATE; i < tone.length - RATE; i++) jump = Math.max(jump, Math.abs(tone[i] - tone[i - 1]));
  console.log(`  largest step at an off-beat join ${jump.toFixed(4)}`);
  assert.ok(jump < 0.025);
});

test('joins keep the beat and do not click', () => {
  const p = M.newProject(), c = clip('x', 124, 40, 0.3);
  M.addClip(p, c);
  S.removeSection(p, 0, 16, 28);
  S.pasteSection(p, 0, 32, S.copySection(p, 0, 4, 12));
  S.splitClip(p, 0, 48);
  const kicks = render(p, toPcm(song({ rate: RATE, bpm: 124, seconds: 40, offset: 0.3, music: false })));
  const map = M.tempoMap(p), errs = [];
  for (let b = 1; b < 60; b++) {
    const t = map.time(b), s = Math.round((t - 0.03) * RATE);
    let peak = 0, at = 0;
    for (let i = 0; i < 0.08 * RATE; i++) peak = Math.max(peak, Math.abs(kicks[s + i]));
    while (Math.abs(kicks[s + at]) <= 0.3 * peak) at++;
    errs.push(((s + at) / RATE - t) * 1000);
  }
  console.log(`  kicks across joins ${Math.min(...errs).toFixed(1)}..${Math.max(...errs).toFixed(1)} ms`);
  assert.ok(Math.max(...errs.map(Math.abs)) < 12);
  const tone = render(p, toPcm(Float32Array.from({ length: 40 * RATE }, (_, i) => 0.3 * Math.sin(2 * Math.PI * 200 * i / RATE))));
  let jump = 0;
  for (let i = RATE; i < tone.length - RATE; i++) jump = Math.max(jump, Math.abs(tone[i] - tone[i - 1]));
  console.log(`  largest step at a join ${jump.toFixed(4)} (plain tone 0.0085)`);
  assert.ok(jump < 0.025);
});
