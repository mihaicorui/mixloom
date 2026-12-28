import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../src/core/grid.js';
import { TempoMap } from '../src/core/tempo.js';
import * as M from '../src/core/mix.js';
import { bestOrder, keyDistance } from '../src/core/order.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) <= e, `${a} vs ${b}`);
const info = (bpm, beats = 256, first = 0.5) => ({
  title: `S${bpm}`, artist: 'A', duration: first + beats * 60 / bpm, soundStart: 0, soundEnd: first + beats * 60 / bpm,
  grid: { bpm, anchors: [{ beat: 0, time: first }] }, key: null, autoGain: 0,
});
const project = (...bpms) => {
  const p = M.newProject();
  bpms.forEach((b, i) => M.addClip(p, M.makeClip(`${i}.mp3`, info(b))));
  return p;
};

test('grid converts both ways, with and without pins', () => {
  let g = info(120).grid;
  near(G.beatToTime(g, 4), 2.5);
  g = G.withPin(g, 100, 51);
  for (const b of [-3, 0, 17.5, 100, 140]) near(G.timeToBeat(g, G.beatToTime(g, b)), b);
  near(G.beatToTime(g, 100), 51);
  near(G.beatToTime(g, 0), 0.5);
});

test('impossible pins are refused', () => {
  const g = info(120).grid;
  assert.equal(G.withPin(g, 4, 0.4), g);
});

test('downbeat, doubling and halving keep beats in place', () => {
  const g = info(120).grid;
  const d = G.withDownbeatAt(g, 1.02); // beat 1
  near(G.beatToTime(d, 0), 1.0);
  near(G.beatToTime(G.scaled(g, 2), 2), 1.0);
  near(G.beatToTime(G.scaled(g, 0.5), 1), 1.5);
});

test('tempo map is continuous and reversible', () => {
  const m = new TempoMap([{ b: 0, bpm: 120 }, { b: 32, bpm: 120 }, { b: 64, bpm: 128 }]);
  near(m.time(32), 16);
  near(m.bpmAt(48), 124);
  for (const b of [-4, 0, 10, 32, 47.3, 64, 200]) near(m.beat(m.time(b)), b, 1e-7);
  const slow = (m.time(64) - m.time(32));
  assert.ok(slow > 32 * 60 / 128 && slow < 32 * 60 / 120);
});

test('added songs overlap, stay on whole bars and ramp the tempo', () => {
  const p = project(120, 126, 124), lay = M.layout(p), map = M.tempoMap(p, lay);
  for (const l of lay) assert.equal(l.pos % 4, 0);
  const ov = lay[0].end - lay[1].start;
  assert.ok(ov > 28 && ov < 37, `${ov}`);
  near(map.bpmAt(lay[1].start), 120);
  near(map.bpmAt(lay[0].end), 126);
  p.fixedBpm = 125;
  near(M.tempoMap(p).bpmAt(lay[1].start), 125);
});

test('at most two songs play at once whatever is dragged', () => {
  const p = project(120, 122, 124, 126);
  let seed = 3;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let k = 0; k < 3000; k++) {
    const i = rnd(p.clips.length), op = rnd(6), c = p.clips[i];
    if (op === 0) M.slideClip(p, i, rnd(400) - 200);
    if (op === 1) M.trimIn(p, i, rnd(300) - 20);
    if (op === 2) M.trimOut(p, i, rnd(300));
    if (op === 3) M.reorderClip(p, i, rnd(4));
    if (op === 4) M.changeGrid(p, i, G.withBpm(c.grid, 90 + rnd(60)));
    if (op === 5) M.changeGrid(p, i, G.withDownbeatAt(c.grid, rnd(100)));
    const lay = M.layout(p);
    for (let j = 1; j < lay.length; j++) {
      assert.ok(Number.isInteger(lay[j].pos));
      assert.ok(lay[j].start - lay[j - 1].end <= 4.001, 'gap');
      assert.ok(lay[j].start >= lay[j - 1].start - 1e-3 && lay[j].end >= lay[j - 1].end - 1e-3, 'order');
      if (j > 1) assert.ok(lay[j].start >= lay[j - 2].end - 1e-3, 'three at once');
    }
    const map = M.tempoMap(p, lay);
    for (let j = 1; j < map.p.length; j++) assert.ok(map.p[j].b >= map.p[j - 1].b);
    assert.ok(Number.isFinite(map.time(M.mixEnd(lay))));
  }
});

test('trimming the end pulls later songs along', () => {
  const p = project(120, 126), before = M.layout(p);
  M.trimOut(p, 0, 128);
  const after = M.layout(p);
  near(after[0].end - after[1].start, before[0].end - before[1].start, 2.01);
});

test('correcting the grid keeps trims at the same moment of the song', () => {
  const p = project(120, 126), c = p.clips[1], t = G.beatToTime(c.grid, c.out);
  M.changeGrid(p, 1, G.withBpm(c.grid, 120));
  near(G.beatToTime(c.grid, c.out), t);
});

test('transitions: silent at the edges, bass swaps, styles reset hand edits', () => {
  const p = project(120, 126);
  let lay = M.layout(p);
  const v = (i, param, mixBeat) => M.curveValue(M.clipCurve(lay, i, param), mixBeat - lay[i].pos);
  const s = lay[1].start, e = lay[0].end, mid = (s + e) / 2;
  near(v(0, 'vol', e), 0); near(v(1, 'vol', s), 0); near(v(0, 'vol', s), 1); near(v(1, 'vol', e), 1);
  near(v(0, 'low', mid - 0.1), 0.5); near(v(1, 'low', mid - 0.1), 0);
  near(v(0, 'low', mid + 0.1), 0); near(v(1, 'low', mid + 0.1), 0.5);
  M.setCurve(p, 0, 'vol', [{ b: 0, v: 0.3 }]);
  lay = M.layout(p); near(v(0, 'vol', mid), 0.3);
  for (const style of Object.keys(M.STYLES)) {
    M.setStyle(p, 1, style); lay = M.layout(p);
    near(v(0, 'vol', s), 1); near(v(1, 'vol', e), 1); near(v(1, 'vol', s), 0); near(v(0, 'vol', e), 0);
  }
});

test('track list', () => {
  const p = project(120, 126);
  assert.match(M.trackList(p), /^00:00 {2}A - S120\r\n01:\d\d {2}A - S126\r\n$/);
  assert.equal(M.clock(3725), '1:02:05');
});

test('auto order finds the smoothest order and keeps the opener', () => {
  const keys = ['8A', '3B', '9A', '10A', '4B', '8B', '3A'], bpms = [124, 127, 125, 126, 128, 122, 121];
  for (let round = 0; round < 6; round++) {
    const p = project(...bpms);
    p.clips.forEach((c, i) => { c.key = { name: '', camelot: keys[(i * (round + 1) + round) % 7] }; });
    if (round === 5) p.clips[3].key = null;
    const cost = (cs) => cs.reduce((s, c, i) => {
      if (!i) return 0;
      const pct = 100 * Math.abs(Math.log(cs[i - 1].grid.bpm / c.grid.bpm));
      return s + 0.5 * pct + Math.max(0, pct - 6) + keyDistance(cs[i - 1].key, c.key);
    }, 0);
    let best = Infinity;
    const walk = (done, rest) => { if (!rest.length) best = Math.min(best, cost(done)); rest.forEach((c, i) => walk([...done, c], rest.toSpliced(i, 1))); };
    walk([p.clips[0]], p.clips.slice(1));
    const ids = bestOrder(p), first = p.clips[0].id;
    M.setOrder(p, ids);
    assert.equal(p.clips[0].id, first);
    assert.equal(new Set(p.clips).size, 7);
    near(cost(p.clips), best, 1e-9);
    M.layout(p).forEach((l) => assert.equal(Math.abs(l.pos % 4), 0));
  }
});

test('auto order copes with a long list quickly', () => {
  const p = project(...Array.from({ length: 60 }, (_, i) => 118 + (i * 37) % 13));
  p.clips.forEach((c, i) => { c.key = { name: '', camelot: `${1 + (i * 7) % 12}${i % 3 ? 'A' : 'B'}` }; });
  const t = performance.now();
  assert.equal(new Set(bestOrder(p)).size, 60);
  console.log(`  60 songs in ${Math.round(performance.now() - t)} ms`);
  assert.ok(performance.now() - t < 3000);
});

test('mixes saved before filter and echo still open', () => {
  const p = project(120, 126);
  p.clips.forEach((c) => { c.curves = { vol: null, low: null, mid: null, high: null }; });
  const lay = M.layout(p);
  near(M.curveValue(M.clipCurve(lay, 0, 'filter'), 10), 0.5);
  near(M.curveValue(M.clipCurve(lay, 0, 'echo'), 10), 0);
});
