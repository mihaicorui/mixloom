import test from 'node:test';
import assert from 'node:assert/strict';
import { analyze, ANALYSIS_RATE, camelot, waveform } from '../src/dsp/analyze.js';
import { song } from './synth.js';

for (const [bpm, offset] of [[128, 0.3], [123.47, 0.11], [95, 0.52], [174, 0.2], [100.5, 0.9]]) {
  test(`finds ${bpm} BPM and where the beats are`, () => {
    const a = analyze(song({ rate: ANALYSIS_RATE, bpm, seconds: 150, offset }));
    const per = 60 / bpm;
    const octave = a.grid.bpm / bpm;
    assert.ok(Math.abs(octave - 1) < 0.0002, `bpm ${a.grid.bpm}`);
    const at = a.grid.anchors[0].time, off = (at - offset) / per, err = (off - Math.round(off)) * per;
    console.log(`  ${bpm}: found ${a.grid.bpm.toFixed(3)}, beat off by ${(err * 1000).toFixed(1)} ms, bar phase ${((Math.round(off) % 4) + 4) % 4}, key ${a.key.name} ${a.key.camelot}, gain ${a.autoGain.toFixed(1)}`);
    assert.ok(Math.abs(err) < 0.006, `beat off by ${err * 1000} ms`);
    assert.equal(((Math.round(off) % 4) + 4) % 4, 0, 'bar start');
    assert.ok(['Am', 'C'].includes(a.key.name));
  });
}

test('key follows the music', () => {
  const up = (n) => [[57, 60, 64], [62, 65, 69], [64, 68, 71], [57, 60, 64]].map((c) => c.map((x) => x + n));
  for (const [n, name, cam] of [[0, 'Am', '8A'], [3, 'Cm', '5A'], [7, 'Em', '9A']]) {
    const k = analyze(song({ rate: ANALYSIS_RATE, bpm: 120, seconds: 40, chords: up(n) })).key;
    assert.deepEqual(k, { name, camelot: cam });
  }
  assert.equal(camelot(0, false), '8B');
  assert.equal(camelot(6, false), '2B');
});

test('silence, very short and beatless files are harmless', () => {
  const noise = Float32Array.from({ length: ANALYSIS_RATE * 20 }, (_, i) => Math.sin(i * i * 0.37) * 0.2);
  for (const x of [new Float32Array(0), new Float32Array(50), new Float32Array(ANALYSIS_RATE * 30), song({ rate: ANALYSIS_RATE, bpm: 120, seconds: 1 }), noise]) {
    const a = analyze(x);
    assert.ok(a.grid.bpm >= 50 && a.grid.bpm <= 210);
    assert.ok(Number.isFinite(a.grid.anchors[0].time) && Number.isFinite(a.autoGain));
    assert.ok(a.soundEnd >= a.soundStart);
  }
  assert.equal(waveform(new Int16Array(0)).length, 0);
});
