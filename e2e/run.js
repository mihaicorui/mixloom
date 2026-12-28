// Drives the real app: import, arrange, play, edit, save, reopen, export.
// usage: node e2e/run.js [path to packaged exe]   (runs both halves at once)
import { _electron } from 'playwright-core';
import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { song, toPcm } from '../test/synth.js';

const half = process.argv.find((a) => a.startsWith('--half='))?.slice(7);
const exe = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!half) {
  const codes = await Promise.all(['edit', 'files'].map((h) => new Promise((done) => {
    let text = '';
    const c = spawn(process.execPath, [process.argv[1], `--half=${h}`, ...(exe ? [exe] : [])]);
    c.stdout.on('data', (d) => { text += d; }); c.stderr.on('data', (d) => { text += d; });
    c.on('close', (code) => { console.log(`===== ${h}\n${text}`); done(code); });
  })));
  process.exit(Math.max(...codes));
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mixloom-e2e-'));
const shots = path.resolve('e2e/shots');
fs.mkdirSync(shots, { recursive: true });
const make = (name, opts, args = []) => {
  const pcm = toPcm(song({ rate: 44100, ...opts })), file = path.join(dir, name);
  execFileSync(ffmpeg, ['-loglevel', 'error', '-f', 's16le', '-ar', '44100', '-ac', '2', '-i', 'pipe:0', ...args, '-y', file], { input: Buffer.from(pcm.buffer) });
  return file;
};
const up = (n) => [[57, 60, 64], [62, 65, 69], [64, 68, 71], [57, 60, 64]].map((c) => c.map((x) => x + n));
const files = [
  make('one.mp3', { bpm: 122, seconds: 95, offset: 0.31 }, ['-metadata', 'title=First Light', '-metadata', 'artist=Test Artist', '-b:a', '192k']),
  make('Second Act - Night Drive.wav', { bpm: 126, seconds: 100, offset: 0.2, chords: up(7) }),
  make('three.flac', { bpm: 120.5, seconds: 90, offset: 0.45, chords: up(3) }),
];
const broken = path.join(dir, 'broken.mp3');
fs.writeFileSync(broken, 'this is not audio');
const silent = make('silent.wav', { bpm: 120, seconds: 5, drums: false, music: false });

const app = await _electron.launch({
  ...(exe ? { executablePath: exe, args: [] } : { args: ['.'] }),
  env: { ...process.env, MIXLOOM_DATA: path.join(dir, 'data') },
});
const page = await app.firstWindow();
// The window is really on screen: keep the physical mouse from joining in.
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setIgnoreMouseEvents(true));
page.setDefaultTimeout(10000);
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
const step = (s) => console.log(`${((Date.now() - began) / 1000).toFixed(1)}s ${s}`), began = Date.now();
const state = (fn, arg) => page.evaluate(fn, arg);
const saveTo = (file) => app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, file);
const openWith = (list) => app.evaluate(({ dialog }, f) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: f }); }, list);
const shot = (n) => page.screenshot({ path: path.join(shots, `${half}-${n}.png`) });
const idle = () => page.waitForFunction(() => document.getElementById('importing').textContent === '');

try {
  await page.waitForSelector('#empty');
  await shot('1-empty');

  await openWith([...files, broken]);
  await page.click('#add');
  await page.waitForFunction(() => app.project.clips.length === 3, null, { timeout: 20000 });
  await idle();
  const clips = await state(() => app.project.clips.map((c) => ({ t: c.title, a: c.artist, bpm: c.grid.bpm, at: c.grid.anchors[0].time, key: c.key.camelot })));
  console.log(clips);
  [[122, 0.31], [126, 0.2], [120.5, 0.45]].forEach(([bpm, off], i) => {
    assert.ok(Math.abs(clips[i].bpm - bpm) < 0.03, `tempo ${clips[i].bpm}`);
    const e = ((clips[i].at - off) * bpm / 60 + 0.5) % 1 - 0.5;
    assert.ok(Math.abs(e * 60 / bpm) < 0.012, `beat position ${e}`);
  });
  assert.equal(clips[0].t, 'First Light'); assert.equal(clips[0].a, 'Test Artist');
  assert.equal(clips[1].t, 'Night Drive'); assert.equal(clips[1].a, 'Second Act');
  assert.match(await page.textContent('#toast'), /broken\.mp3: not an audio file/);
  step('imported; broken file reported');
  await shot('2-imported');

  if (half === 'edit') {
  // Playback really produces sound and moves at the right speed
  await state(() => { const a = app.node.context.createAnalyser(); a.fftSize = 32768; app.node.connect(a); window.meter = a; });
  const level = () => state(() => { const b = new Float32Array(meter.fftSize); meter.getFloatTimeDomainData(b); return Math.sqrt(b.reduce((s, v) => s + v * v, 0) / b.length); });
  await page.keyboard.press('Space');
  await page.waitForTimeout(1500);
  const t0 = await state(() => [performance.now(), app.map.time(app.beat)]);
  await page.waitForTimeout(3000);
  const t1 = await state(() => [performance.now(), app.map.time(app.beat)]);
  const speed = (t1[1] - t0[1]) / ((t1[0] - t0[0]) / 1000), loud = await level();
  console.log({ speed, loud });
  assert.ok(Math.abs(speed - 1) < 0.05 && loud > 0.01);
  step('plays');

  // Slide song 2 by mouse while playing; song 3 follows; undo restores
  const at = (i, where) => state(([i, where]) => {
    const l = app.lay[i], t = app.timeline, lane = t.lane(i), r = t.canvas.getBoundingClientRect();
    const b = { mid: (l.start + l.end) / 2, end: l.end, start: l.start }[where];
    return { x: r.x + t.x(b), y: r.y + lane.y, h: lane.h };
  }, [i, where]);
  const drag = async (x, y, dx, dy) => { await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 }); await page.mouse.move(x + dx, y + dy, { steps: 3 }); await page.mouse.up(); };
  const pos = () => state(() => app.lay.map((l) => l.pos));
  const before = await pos();
  let m = await at(1, 'mid');
  await drag(m.x, m.y + 9, -30, 0);
  const after = await pos();
  assert.ok(after[1] < before[1] && (after[1] - before[1]) % 4 === 0);
  assert.equal(after[2] - before[2], after[1] - before[1]);
  assert.ok(await state(() => app.playing));
  await page.keyboard.press('Control+z');
  assert.deepEqual(await pos(), before);
  step('slide and undo');

  // Wheel zooms around the pointer; close up, songs move beat by beat, or freely with Alt
  m = await at(1, 'start');
  await page.mouse.move(m.x + 4, m.y + 60);
  const under = () => state((x) => { const t = app.timeline; return t.beat(x - t.canvas.getBoundingClientRect().x); }, m.x + 4);
  const b0 = await under(), z0 = await state(() => app.timeline.scale);
  for (let i = 0; i < 9; i++) await page.mouse.wheel(0, -120);
  await page.waitForTimeout(200);
  assert.ok(await state(() => app.timeline.scale) > z0 * 10);
  assert.ok(Math.abs(await under() - b0) < 0.05, 'zoom stays under the pointer');
  const view = await state(() => app.timeline.left);
  await page.waitForTimeout(400);
  assert.equal(await state(() => app.timeline.left), view, 'view stays put while playing elsewhere');
  await shot('3-zoomed');
  const beatPx = await state(() => app.timeline.scale);
  m = await at(1, 'start');
  await drag(m.x + 200, m.y + 9, beatPx, 0);
  assert.equal((await pos())[1] - before[1], 1);
  await page.keyboard.press('Control+z');
  await page.keyboard.down('Alt'); await drag(m.x + 200, m.y + 9, beatPx * 0.3, 0); await page.keyboard.up('Alt');
  const moved = (await pos())[1] - before[1];
  assert.ok(Math.abs(moved - 0.3) < 0.03, `free move ${moved}`);
  await page.keyboard.press('Control+z');
  assert.deepEqual(await pos(), before);
  await state(() => { app.timeline.setZoomLevel(1); }); await shot('3-closest');
  await page.click('#zoom-fit');
  step('zoom');

  // Trim the end of song 3, and draw a volume point on song 2
  m = await at(2, 'end');
  const out = await state(() => app.project.clips[2].out);
  await drag(m.x - 2, m.y + 9, -40, 0);
  assert.ok(await state(() => app.project.clips[2].out) < out - 4);
  m = await at(1, 'mid');
  await drag(m.x, m.y + 26, 0, 50);
  const vol = await state(() => app.project.clips[1].curves.vol);
  assert.ok(vol.length >= 4 && vol.some((p) => p.v > 0.2 && p.v < 0.95), JSON.stringify(vol));
  await page.click('[data-param=low]');
  await shot('3-edited');
  await page.selectOption('#style', 'fade');
  assert.equal(await state(() => app.project.clips[1].curves.vol), null);
  await page.selectOption('#style', 'echo');
  // Echo out opens the settings of the outgoing song, whose echo it is
  assert.equal(await page.isVisible('#fxbox'), true);
  const fxOf = (i) => state((k) => app.project.clips[k].fx, i);
  await page.selectOption('#echoBeats', '0.5');
  assert.equal((await fxOf(0)).echoBeats, 0.5); assert.equal((await fxOf(1)).echoBeats, 0.75);
  await page.focus('#echoRepeats'); await page.keyboard.press('End');
  assert.equal((await fxOf(0)).echoRepeats, 0.9);
  await page.keyboard.press('Control+z');
  assert.equal((await fxOf(0)).echoRepeats, 0.55);
  await page.click('#fx-all'); assert.equal((await fxOf(2)).echoBeats, 0.5);
  await page.click('#fx-play'); await page.waitForTimeout(900);
  assert.ok(await state(() => app.playing && app.beat > app.lay[1].start && app.beat < app.lay[0].end));
  assert.ok(await level() > 0.01);
  await page.click('#fx-reset'); assert.equal((await fxOf(0)).echoBeats, 0.75);
  await page.click('[data-param=echo]');
  await shot('3-echo');
  await page.selectOption('#style', 'filter');
  await page.click('[data-param=filter]');
  assert.match(await page.textContent('#hint'), /Up removes bass/);
  m = await at(1, 'mid');
  await drag(m.x, m.y + 20 + (m.h - 20) / 2, 0, 30);
  assert.ok((await state(() => app.project.clips[1].curves.filter)).some((q) => q.v > 0.2 && q.v < 0.45));
  await shot('3-filter');
  await page.click('[data-param=vol]');
  step('trim, curve, style, effects');

  // Jump into the transition
  await state(() => app.seek((app.lay[1].start + app.lay[0].end) / 2));
  await page.waitForTimeout(1200);
  assert.ok(await level() > 0.01);
  await page.keyboard.press('Space');
  assert.equal(await state(() => app.playing), false);

  await page.click('#tab-grid');
  // Beat grid: drag a beat handle to pin it, listen with clicks
  const h = await state(() => {
    const v = app.gridView, c = app.clip, r = v.canvas.getBoundingClientRect(), g = c.grid;
    const b = Math.round((v.center - g.anchors[0].time) * g.bpm / 60) + 4, t = g.anchors[0].time + b * 60 / g.bpm;
    return { x: r.x + v.x(t), y: r.y + 6 };
  });
  await drag(h.x, h.y, 6, 0);
  assert.equal(await state(() => app.clip.grid.anchors.length), 2);
  await shot('4-pinned');
  await page.click('#unpin');
  assert.equal(await state(() => app.clip.grid.anchors.length), 1);
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
  assert.ok(Math.abs(await state(() => app.clip.grid.bpm) - 126) < 0.03);
  await page.click('#check'); await page.waitForTimeout(1500);
  assert.ok(await level() > 0.01);
  await shot('5-check');
  await page.click('#check');
  await page.click('#double'); await page.click('#half');
  assert.ok(Math.abs(await state(() => app.clip.grid.bpm) - 126) < 0.03);
  step('beat grid');
  } else {

  await page.click('#songs li:nth-child(2)');
  await page.selectOption('#style', 'fade');
  // Select a part, cut, paste, repeat, split, paste into another song
  const spot = (i, beat) => state(([k, b]) => { const l = app.lay[k], t = app.timeline, r = t.canvas.getBoundingClientRect(); return { x: r.x + t.x(l.pos + b), y: r.y + t.lane(k).y + 60 }; }, [i, beat]);
  const pick = async (i, a, b) => { const p = await spot(i, a), q = await spot(i, b); await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(q.x, q.y, { steps: 4 }); await page.mouse.up(); };
  const outs = () => state(() => app.project.clips.map((c) => c.out)), full = await outs();
  assert.equal(await page.isDisabled('#cut'), true);
  await page.check('#stick');
  await page.click('[data-tool=select]');
  await pick(1, 64, 96);
  assert.deepEqual(await state(() => [app.range.a, app.range.b, app.index]), [64, 96, 1]);
  assert.equal(await page.textContent('#range-info'), 'Selected 8 bars');
  await shot('3-selected');
  await page.keyboard.press('Control+x');
  assert.ok(Math.abs((await outs())[1] - (full[1] - 32)) < 1e-6);
  await page.keyboard.press('Control+v'); // playhead waits at the cut
  assert.ok(Math.abs((await outs())[1] - full[1]) < 1e-6);
  assert.equal(await state(() => app.project.clips[1].parts.length), 1);
  await pick(1, 32, 48); await page.click('#loop');
  assert.ok(Math.abs((await outs())[1] - full[1] - 48) < 1e-6); // 4 bars, 4 times
  assert.equal(await page.textContent('#range-info'), 'Selected 16 bars');
  await shot('3-loop');
  await page.keyboard.press('Control+z');
  assert.ok(Math.abs((await outs())[1] - full[1]) < 1e-6);
  await pick(1, 32, 48);
  await page.click('#copy');
  await state(() => { const l = app.lay[2]; app.select(l.clip.id); app.seek(l.pos + 80); });
  await page.click('#paste');
  assert.deepEqual(await state(() => app.project.clips.map((c) => c.title)), ['First Light', 'Night Drive', 'three', 'Night Drive', 'three']);
  await shot('3-pasted');
  await page.keyboard.press('Control+z');
  await state(() => app.seek(app.lay[0].pos + 40)); await page.click('#split');
  assert.equal(await state(() => app.project.clips.length), 4);
  // A grid correction reaches both pieces
  await page.click('#tab-grid'); await page.click('#later');
  assert.equal(await state(() => JSON.stringify(app.project.clips[0].grid) === JSON.stringify(app.project.clips[1].grid)), true);
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
  assert.equal(await state(() => app.project.clips.length), 3);
  await page.click('[data-tool=move]');

  // The same with the right mouse button, without selecting first
  const right = async (i, beat, dy = 0) => { const p = await spot(i, beat); await page.mouse.click(p.x, p.y + dy, { button: 'right' }); };
  const range = () => state(() => app.range && [app.range.a, app.range.b]), base = await outs();
  await right(1, 70);
  assert.equal(await page.isVisible('#menu'), true);
  assert.deepEqual(await range(), [64, 80]);
  assert.equal(await page.textContent('#menu-info'), 'Selected 4 bars of Night Drive');
  assert.equal(await page.isDisabled('[data-do=paste]'), false); // copied earlier
  await shot('3-menu');
  await page.keyboard.press('Escape');
  assert.equal(await page.isVisible('#menu'), false); assert.equal(await range(), null);
  await right(1, 70); await page.click('[data-bars="8"]');
  assert.deepEqual(await range(), [68, 100]);
  await right(1, 90); assert.deepEqual(await range(), [68, 100]); // inside the selection: kept
  await page.click('[data-do=cut]');
  assert.ok(Math.abs((await outs())[1] - (base[1] - 32)) < 1e-6);
  await right(1, 68.3); await page.click('[data-do=paste]');
  assert.ok(Math.abs((await outs())[1] - base[1]) < 1e-6);
  assert.equal(await state(() => app.project.clips[1].parts.length), 1);
  await right(1, 90); await page.click('[data-loop="3"]');
  assert.ok(Math.abs((await outs())[1] - base[1] - 64) < 1e-6);
  await page.keyboard.press('Control+z');
  await state(() => app.setRange(null));
  await right(1, 100); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  assert.deepEqual(await state(() => [app.copied.n, app.copied.parts[0].s]), [16, 96]);
  await right(0, 40); await page.click('[data-do=split]');
  assert.equal(await state(() => app.project.clips.length), 4);
  assert.equal(await state(() => app.project.clips[0].out), 40);
  await page.keyboard.press('Control+z');
  await right(1, 100); await page.click('[data-do=delete]');
  assert.ok(Math.abs((await outs())[1] - (base[1] - 16)) < 1e-6);
  await page.keyboard.press('Control+z');
  // Drag with the right button: selects, and letting go opens the menu
  await state(() => app.setRange(null));
  const sweep = async (i, a, b, dy = 0) => { const p = await spot(i, a), q = await spot(i, b); await page.mouse.move(p.x, p.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(q.x, q.y + dy, { steps: 5 }); await page.mouse.up({ button: 'right' }); };
  await sweep(1, 64, 104);
  assert.deepEqual(await range(), [64, 104]); assert.equal(await page.isVisible('#menu'), true);
  await shot('3-sweep');
  await page.keyboard.press('Escape'); assert.deepEqual(await range(), [64, 104]); // still selected
  await sweep(0, 120, 80, -90); // backwards, other song, letting go outside it
  assert.deepEqual([await range(), await state(() => app.index)], [[80, 120], 0]);
  assert.equal(await page.isVisible('#menu'), true);
  await page.click('[data-do=copy]');
  assert.equal(await state(() => app.copied.n), 40);
  // Drag an edge of the selection to adjust it, without moving the song
  const from = await spot(0, 120), to = await spot(0, 136), layBefore = await state(() => app.lay.map((l) => l.pos));
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up();
  assert.deepEqual(await range(), [80, 136]);
  await page.mouse.click(to.x, to.y); assert.deepEqual(await range(), [80, 136]); // a click on the edge changes nothing
  assert.deepEqual(await state(() => app.lay.map((l) => l.pos)), layBefore);
  // Dragging past the edge of a zoomed-in view scrolls along
  await state(() => { const t = app.timeline; t.scale = 20; t.left = app.lay[1].pos + 60; t.userMoved(); });
  const s0 = await spot(1, 64), wide = await state(() => app.timeline.canvas.getBoundingClientRect().right);
  await page.mouse.move(s0.x, s0.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(wide - 3, s0.y, { steps: 4 });
  await page.waitForTimeout(700); await page.mouse.up({ button: 'right' });
  const seen = await state(() => app.timeline.width / app.timeline.scale), swept = await range();
  console.log('scrolled selection', swept, 'view', seen);
  assert.ok(swept[0] === 64 && swept[1] - 60 > seen + 4);
  await page.keyboard.press('Escape'); await page.click('#zoom-fit');
  await state(() => app.setRange(null));
  // Without "Stick to beats" everything happens exactly where the mouse is
  await page.uncheck('#stick');
  const ends = await outs(), lead = await state(() => app.lay[2].start - app.lay[1].end);
  await sweep(1, 64.4, 97.7);
  const free = await range(), px = await state(() => 1.01 / app.timeline.scale);
  console.log('exact selection', free, await page.textContent('#range-info'));
  assert.ok(Math.abs(free[0] - 64.4) < px && Math.abs(free[1] - 97.7) < px);
  assert.match(await page.textContent('#range-info'), /^Selected 15\.\d\d s$/);
  await shot('3-exact');
  await page.click('[data-do=cut]');
  assert.ok(Math.abs((await outs())[1] - (ends[1] - (free[1] - free[0]))) < 1e-6);
  assert.ok(Math.abs(await state(() => app.lay[2].start - app.lay[1].end) - lead) < 1e-6);
  await page.keyboard.press('Control+v'); // back where it came from
  assert.equal(await state(() => app.project.clips[1].parts.length), 1);
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
  await state(() => app.setRange(null));
  // On a curve point the menu can remove it
  await state(() => app.edit((p) => { p.clips[1].curves.vol = [{ b: 60, v: 1 }, { b: 100, v: 0.5 }, { b: 140, v: 1 }]; }));
  const pt = await state(() => { const t = app.timeline, l = app.lay[1], r = t.canvas.getBoundingClientRect(); return { x: r.x + t.x(l.pos + 100), y: r.y + t.curveY(t.lane(1), 0.5) }; });
  await page.mouse.click(pt.x, pt.y, { button: 'right' });
  await page.click('[data-do=point]');
  assert.deepEqual(await state(() => app.project.clips[1].curves.vol.map((q) => q.b)), [60, 140]);
  await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z');
  // Near the window's corner the menu stays inside it
  await right(2, 200, 40);
  assert.ok(await state(() => { const r = document.querySelector('#menu').getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight; }));
  await page.keyboard.press('Escape');
  assert.deepEqual(await outs(), base);
  step('right-click menu');
  step('cut, copy, paste, loop, split');

  // Save, then reopen with one song missing and find it again
  const mix = path.join(dir, 'My set.mixloom');
  await saveTo(mix);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => app.file && !app.dirty);
  const saved = await state(() => JSON.stringify(app.project));
  await page.click('#new');
  await page.waitForFunction(() => app.project.clips.length === 0);
  const moved = path.join(dir, 'moved.flac');
  fs.renameSync(files[2], moved);
  await openWith([mix]);
  await page.click('#open');
  await page.waitForFunction(() => app.missing.size === 1);
  assert.equal(await state(() => JSON.stringify(app.project)), saved);
  await page.click('#songs li:nth-child(3)');
  await shot('6-missing');
  const mp3 = path.join(dir, 'My set.mp3'), wav = path.join(dir, 'My set.wav');
  await saveTo(mp3);
  await page.click('#export');
  await page.waitForFunction(() => /can't be read/.test(document.getElementById('toast').textContent));
  await openWith([moved]);
  await page.click('#locate');
  await page.waitForFunction(() => !app.missing.has(app.clip.path));
  assert.equal(await page.isVisible('#missing'), false);
  step('save, reopen, locate');

  // Export both formats
  const length = await state(() => app.map.time(app.lay.at(-1).end));
  for (const f of [mp3, wav]) {
    await saveTo(f);
    const t = Date.now();
    await page.click('#export');
    await page.waitForFunction((n) => document.getElementById('toast').textContent.includes(`Exported ${n}`), path.basename(f), { timeout: 90000 });
    const raw = execFileSync(ffmpeg, ['-loglevel', 'error', '-i', f, '-f', 'f32le', '-ac', '2', '-ar', '44100', 'pipe:1'], { maxBuffer: 2 ** 30 });
    const x = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
    let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v));
    console.log(path.basename(f), { seconds: x.length / 88200, expected: length, peak, took: (Date.now() - t) / 1000 });
    assert.ok(Math.abs(x.length / 88200 - length) < 0.06 && peak > 0.1);
    if (f === wav) assert.ok(peak <= 0.971);
  }
  console.log(fs.readFileSync(path.join(dir, 'My set - track list.txt'), 'utf8'));
  step('exported');

  // One tempo, silent song, reorder, remove everything
  await page.click('#fixed');
  assert.equal(await state(() => app.map.bpmAt(app.lay[2].start + 20)), await state(() => app.project.fixedBpm));
  await openWith([silent]); await page.click('#add');
  await page.waitForFunction(() => app.project.clips.length === 4); await idle();
  await page.focus('#songs li:nth-child(2)'); await page.keyboard.press('Alt+ArrowUp');
  assert.equal(await state(() => app.project.clips[0].title), 'Night Drive');
  await shot('7-four');
  // Auto order keeps the opener and can be undone
  const ids = () => state(() => app.project.clips.map((c) => c.title));
  await page.focus('#songs li:nth-child(1)'); await page.keyboard.press('Alt+ArrowDown');
  const was = await ids();
  await page.click('#order');
  const now = await ids(), said = await page.textContent('#toast');
  console.log(was, now, said);
  assert.equal(now[0], was[0]); assert.deepEqual([...now].sort(), [...was].sort());
  if (now.join() !== was.join()) { await page.click('#toast button'); assert.deepEqual(await ids(), was); }
  else assert.match(said, /already in the smoothest/);
  await shot('8-order');
  for (let i = 0; i < 4; i++) { await page.click('#songs li:first-child'); await page.keyboard.press('Delete'); }
  assert.equal(await state(() => app.project.clips.length), 0);
  await page.setViewportSize({ width: 980, height: 640 }).catch(() => {});

  }
  // Closing with unsaved changes asks first
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => { globalThis.asked = true; return { response: 2 }; }; });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await page.waitForTimeout(500);
  assert.equal(await app.evaluate(() => globalThis.asked), true);
  assert.deepEqual(problems, []);
  step('ALL PASSED');
} catch (e) {
  await shot('failure').catch(() => {});
  console.error(e, problems);
  process.exitCode = 1;
} finally {
  const gone = new Promise((r) => app.process().once('exit', r));
  await app.evaluate(({ app: a }) => { setTimeout(() => a.exit(0), 50); }).catch(() => {});
  await gone;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit();
