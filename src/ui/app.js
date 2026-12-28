import * as M from '../core/mix.js';
import * as G from '../core/grid.js';
import { Timeline } from './timeline.js';
import * as S from '../core/segments.js';
import { bestOrder, keysFit } from '../core/order.js';
import { GridView } from './gridview.js';

const $ = (id) => document.getElementById(id);
const clone = (x) => structuredClone(x);

async function call(name, ...args) {
  const r = await window.native.call(name, ...args);
  if (r.error) throw new Error(r.error);
  return r.ok;
}

const app = {
  project: M.newProject(), file: null, savedAs: '', undo: [], redo: [],
  waves: new Map(), missing: new Set(),
  selected: null, param: 'vol', snap: 'auto',
  // range = { id, a, b, free } in clip beats; free = exact, not to be rounded to beats
  tool: 'move', stick: false, range: null, copied: null,
  tab: 'grid', fxPrev: false, // Effects panel: adjust the outgoing song instead of the selected one
  beat: 0, playing: false, mode: 'mix', checkBeat: 0,
  lay: [], map: M.tempoMap(M.newProject()),

  get index() { return this.project.clips.findIndex((c) => c.id === this.selected); },
  get clip() { return this.project.clips[this.index]; },
  get fxIndex() { return this.fxPrev && this.index > 0 ? this.index - 1 : this.index; },
  get name() { return this.file ? this.file.split(/[\\/]/).pop().replace(/\.mixloom$/i, '') : 'Untitled mix'; },
  get dirty() { return JSON.stringify(this.project) !== this.savedAs; },

  // ---------- editing ----------
  edit(change) {
    this.beginDrag();
    this.dragEdit(change);
    this.endDrag();
  },
  beginDrag() { this.base = clone(this.project); },
  dragEdit(change) {
    const p = clone(this.base);
    change(p, M.layout(p));
    this.project = p;
    this.changed();
  },
  dragGrid(change) {
    const i = this.index;
    this.dragEdit((p) => regridAll(p, i, change));
  },
  endDrag() {
    if (JSON.stringify(this.base) !== JSON.stringify(this.project)) {
      this.undo.push(this.base);
      if (this.undo.length > 200) this.undo.shift();
      this.redo = [];
    }
    this.refresh();
  },
  travel(from, to) {
    if (!from.length) return;
    to.push(this.project);
    this.project = from.pop();
    this.changed();
    this.refresh();
  },

  // The mix changed: recompute and tell the player.
  changed() {
    this.lay = M.layout(this.project);
    const r = this.range, c = r && this.project.clips.find((k) => k.id === r.id);
    if (r && (!c || r.a < c.in - 1e-6 || r.b > c.out + 1e-6)) this.range = null;
    this.map = M.tempoMap(this.project, this.lay);
    if (this.lay.length) this.beat = Math.min(M.mixEnd(this.lay), Math.max(this.lay[0].start, this.beat));
    timeline.draw();
    if (this.clip) grid.draw();
    this.showTime();
    if (this.playing && !this.sending) {
      this.sending = setTimeout(() => { this.sending = null; if (this.playing) this.send('update'); }, 60);
    }
  },

  // ---------- playing ----------
  checkProject() {
    const p = M.newProject(), c = clone(this.clip);
    Object.assign(c, { rel: 0, playBpm: null, parts: null, in: G.timeToBeat(c.grid, 0), out: G.timeToBeat(c.grid, c.duration), curves: {} });
    p.clips.push(c);
    return p;
  },
  async send(cmd) {
    const check = this.mode === 'check';
    if (check && !this.clip) { this.stop(); return; }
    const project = check ? this.checkProject() : this.project;
    const time = check ? M.tempoMap(project).time(this.checkBeat) : this.map.time(this.beat);
    try { await call('player', cmd, { project, time: Math.max(0, time), click: check }); } catch (e) { this.stop(); toast(`Playback stopped: ${e.message}`); }
  },
  async play(mode = 'mix') {
    if (!this.project.clips.length) return;
    await audioReady;
    await audio.resume();
    this.mode = mode;
    if (mode === 'mix' && this.beat >= M.mixEnd(this.lay) - 0.01) this.beat = this.lay[0].start;
    if (mode === 'check') this.checkBeat = G.timeToBeat(this.clip.grid, grid.center);
    this.playing = true;
    timeline.following = true;
    this.send('play');
    this.showTransport();
  },
  stop() {
    this.playing = false;
    this.mode = 'mix';
    call('player', 'stop').catch(() => {});
    this.showTransport();
    timeline.drawOver();
    grid.draw();
  },
  toggle() { if (this.playing) this.stop(); else this.play(); },
  seek(beat) {
    this.beat = beat;
    timeline.following = true;
    if (this.playing) { this.mode = 'mix'; this.send('play'); this.showTransport(); }
    timeline.drawOver();
    this.showTime();
  },
  heard(beat) {
    if (!this.playing) return;
    if (this.mode === 'check') { this.checkBeat = beat; grid.center = G.beatToTime(this.clip.grid, beat); grid.draw(); return; }
    if (timeline.drag?.type === 'seek') return;
    this.beat = beat;
    timeline.follow(beat);
    timeline.drawOver();
    this.showTime();
  },

  // ---------- showing ----------
  select(id) {
    if (this.selected === id) return;
    if (this.mode === 'check') this.stop();
    this.selected = id;
    if (this.range?.id !== id) this.range = null;
    this.fxPrev = this.clip?.style === 'echo';
    this.refresh();
  },
  setRange(range) { this.range = range; timeline.draw(); this.showEdits(); },
  // The song that Paste and Split act on: the selected one if the playhead is in it.
  get hostIndex() {
    const inside = (l) => this.beat >= l.start - 1e-6 && this.beat <= l.end + 1e-6;
    const own = this.lay[this.index];
    return own && inside(own) ? this.index : this.lay.findLastIndex(inside);
  },
  showEdits() {
    const r = this.range;
    for (const b of $('tool').children) b.setAttribute('aria-checked', b.dataset.tool === this.tool);
    $('cut').disabled = $('copy').disabled = $('loop').disabled = !r;
    $('paste').disabled = !this.copied || !this.lay.length;
    $('split').disabled = !this.lay.length;
    const n = r ? Math.round((r.b - r.a) * 100) / 100 : 0;
    $('range-info').textContent = r && n % 1 ? `Selected ${((r.b - r.a) * 60 / M.clipBpm(this.project, this.project.clips.find((c) => c.id === r.id))).toFixed(2)} s`
      : r ? `Selected ${n % 4 === 0 ? `${n / 4} bar${n === 4 ? '' : 's'}` : `${n} beat${n === 1 ? '' : 's'}`}`
      : this.tool === 'select' && this.lay.length ? 'Drag across a song to select a part' : this.lay.length ? 'Hold the right mouse button and drag to select a part' : '';
  },
  onView() {
    const f = timeline.scrollFraction();
    $('scroll').disabled = f === null;
    $('scroll').value = (f ?? 0) * 1000;
    $('zoom').value = timeline.zoomLevel * 1000;
  },
  showTime() {
    const has = this.lay.length > 0;
    $('time').textContent = M.clock(has ? this.map.time(this.beat) : 0);
    $('total').textContent = M.clock(has ? this.map.time(M.mixEnd(this.lay)) : 0);
    $('now-bpm').textContent = has ? `${this.map.bpmAt(this.beat).toFixed(1)} BPM` : '';
  },
  showTransport() {
    const mix = this.playing && this.mode === 'mix';
    $('play-icon').setAttribute('d', this.playing ? 'M3 2h4v12H3zM9 2h4v12H9z' : 'M4 2l10 6-10 6z');
    $('play').setAttribute('aria-label', this.playing ? 'Pause' : 'Play');
    $('check').textContent = this.playing && !mix ? 'Stop clicks' : 'Listen with clicks';
  },
  refresh() {
    const { project, clip, index } = this, has = project.clips.length > 0;
    if (this.selected && !clip) this.selected = null;
    $('empty').hidden = has;
    $('export').disabled = $('play').disabled = $('rewind').disabled = !has;
    $('undo').disabled = !this.undo.length;
    $('redo').disabled = !this.redo.length;
    for (const b of $('params').children) b.setAttribute('aria-checked', b.dataset.param === this.param);
    $('hint').textContent = { filter: 'Up removes bass, down removes treble', echo: 'Up adds echo' }[this.param] || '';
    $('order').disabled = project.clips.length < 3;
    $('fixed').checked = !!project.fixedBpm;
    $('fixed-bpm').hidden = !project.fixedBpm;
    if (project.fixedBpm) $('fixed-bpm').value = project.fixedBpm;
    showSongs();
    this.showEdits();
    $('inspector').hidden = !clip;
    if (clip) {
      $('song-title').textContent = M.songName(clip);
      $('song-title').title = clip.path;
      $('missing').hidden = !this.missing.has(clip.path);
      $('style-row').hidden = index === 0;
      $('style').value = clip.style;
      $('keys').textContent = index > 0 ? keyAdvice(project.clips[index - 1].key, clip.key) : clip.key ? `Key ${clip.key.name} (${clip.key.camelot})` : '';
      $('play-bpm').value = +M.clipBpm(project, clip).toFixed(2);
      $('play-bpm').disabled = !!project.fixedBpm;
      $('gain').value = clip.gain;
      $('gain-out').textContent = `${clip.gain > 0 ? '+' : ''}${clip.gain} dB`;
      $('bpm').value = G.averageBpm(clip.grid).toFixed(2);
      $('unpin').disabled = clip.grid.anchors.length < 2;
      grid.show(clip);
      this.showEffects();
    }
    timeline.draw();
    this.showTime();
    this.showState();
  },
  showEffects() {
    const i = this.fxIndex, clips = this.project.clips, fx = M.fxOf(clips[i]);
    for (const t of ['grid', 'fx']) $(`tab-${t}`).setAttribute('aria-selected', this.tab === t);
    $('gridbox').hidden = this.tab !== 'grid';
    $('fxbox').hidden = this.tab !== 'fx';
    const [prev, own] = $('fx-song').children;
    prev.hidden = $('fx-play').hidden = this.index === 0;
    prev.textContent = this.index > 0 ? `Outgoing: ${clips[this.index - 1].title}` : '';
    own.textContent = `${this.index > 0 ? 'Incoming: ' : ''}${this.clip.title}`;
    prev.setAttribute('aria-checked', i !== this.index);
    own.setAttribute('aria-checked', i === this.index);
    $('echoBeats').value = fx.echoBeats;
    for (const k of FX_SLIDERS) { $(k).value = fx[k]; $(k).nextElementSibling.textContent = `${Math.round(fx[k] * 100)}%`; }
    const used = (p) => M.clipCurve(this.lay, i, p).some((q) => q.v !== M.NEUTRAL[p]);
    const unused = [['echo', 'echo'], ['filter', 'filter']].filter(([p]) => !used(p)).map(([, n]) => n);
    $('fx-note').textContent = unused.length ? `This song uses no ${unused.join(' or ')} yet. Draw on the ${unused.length > 1 ? 'Echo or Filter' : unused[0] === 'echo' ? 'Echo' : 'Filter'} curve above, or choose ${unused.length > 1 ? 'Echo out or Filter sweep' : unused[0] === 'echo' ? 'Echo out' : 'Filter sweep'} as a transition.` : '';
  },
  showState() { call('set-state', { name: this.name, dirty: this.dirty }); },
};
window.app = app;
const FX_SLIDERS = ['echoRepeats', 'echoLevel', 'echoTone', 'filterReso', 'filterDepth'];

function keyAdvice(a, b) {
  if (!a || !b) return '';
  return `Key ${a.camelot} to ${b.camelot}: ${keysFit(a, b) ? 'fits well' : 'may clash'}`;
}

function showSongs() {
  $('songs').replaceChildren(...app.project.clips.map((c, i) => {
    const li = document.createElement('li');
    const cell = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; s.title = text; return s; };
    li.append(cell('', c.title), cell('num', G.averageBpm(c.grid).toFixed(1)),
      app.missing.has(c.path) ? cell('sub gone', 'File not found') : cell('sub', c.artist || ' '), cell('sub num', c.key?.camelot || ''));
    li.draggable = true;
    li.tabIndex = 0;
    li.setAttribute('aria-current', c.id === app.selected);
    const show = () => { app.select(c.id); timeline.left = app.lay[i].start - 40 / timeline.scale; timeline.clampView(); timeline.draw(); };
    li.onclick = show;
    li.onkeydown = (e) => {
      if (e.key === 'Enter') show();
      const to = i + (e.altKey ? { ArrowUp: -1, ArrowDown: 1 }[e.key] || 0 : 0);
      if (to !== i && app.project.clips[to]) { e.preventDefault(); app.edit((p) => M.reorderClip(p, i, to)); $('songs').children[to].focus(); }
    };
    li.ondragstart = (e) => { e.dataTransfer.setData('song', String(i)); e.dataTransfer.effectAllowed = 'move'; };
    li.ondragover = (e) => { if (e.dataTransfer.types.includes('song')) { e.preventDefault(); li.classList.add('drop'); } };
    li.ondragleave = () => li.classList.remove('drop');
    li.ondrop = (e) => {
      li.classList.remove('drop');
      if (!e.dataTransfer.types.includes('song')) return;
      e.preventDefault(); e.stopPropagation();
      const from = +e.dataTransfer.getData('song');
      app.edit((p) => M.reorderClip(p, from, from < i ? i - 1 : i));
    };
    return li;
  }));
}

let toastTimer;
function toast(text, action, run) {
  const t = $('toast'), [span, button] = t.children;
  span.textContent = text;
  button.hidden = !action;
  button.textContent = action || '';
  button.onclick = () => { t.hidden = true; run(); };
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 9000);
}

// ---------- songs and files ----------

let queue = Promise.resolve();
function addSongs(paths) {
  queue = queue.then(() => importSongs(paths)).catch((e) => toast(e.message));
  return queue;
}
async function importSongs(paths) {
  const jobs = paths.map((path) => call('open-song', path).then((r) => ({ path, ...r }), (e) => ({ path, error: e.message })));
  const failed = [];
  const first = !app.project.clips.length;
  for (const [n, job] of jobs.entries()) {
    $('importing').textContent = paths.length > 1 ? `Reading song ${n + 1} of ${paths.length}` : 'Reading song';
    const r = await job;
    if (r.error) { failed.push(`${r.path.split(/[\\/]/).pop()}: ${r.error}`); continue; }
    app.waves.set(r.path, r.wave);
    app.edit((p) => M.addClip(p, M.makeClip(r.path, r.info)));
    if (app.project.clips.length === 1) app.beat = app.lay[0].start;
    if (first) timeline.fit();
  }
  $('importing').textContent = '';
  if (failed.length) toast(`Could not add:\n${failed.join('\n')}`);
}

async function loadWaves() {
  const paths = [...new Set(app.project.clips.map((c) => c.path))];
  const project = app.project;
  await Promise.all(paths.map(async (p) => {
    try { app.waves.set(p, (await call('open-song', p)).wave); app.missing.delete(p); } catch { app.missing.add(p); }
    if (app.project === project) app.refresh();
  }));
}

function setProject(project, file) {
  if (app.playing) app.stop();
  Object.assign(app, { project, file, undo: [], redo: [], selected: null, range: null, beat: -Infinity, savedAs: JSON.stringify(project) });
  app.missing.clear();
  if (!project.clips.length) app.beat = 0;
  app.changed();
  timeline.fit();
  app.refresh();
}

async function save() {
  const text = JSON.stringify(app.project);
  const file = await call('save-project', app.project, app.file);
  if (!file) return false;
  app.file = file;
  app.savedAs = text;
  app.showState();
  return true;
}

// True when it is fine to leave the current mix.
async function settle() {
  if (!app.dirty) return true;
  const answer = await call('ask-save');
  return answer === 'save' ? save() : answer === 'discard';
}

async function openProject() {
  if (!await settle()) return;
  const r = await call('open-project');
  if (!r) return;
  setProject(r.project, r.file);
  await loadWaves();
  if (app.missing.size) toast(`${app.missing.size} song ${app.missing.size === 1 ? 'file was' : 'files were'} not found. Select the song to locate it.`);
}

async function locate() {
  const old = app.clip.path, path = await call('locate-song', old);
  if (!path) return;
  const { wave, info } = await call('open-song', path);
  app.waves.set(path, wave);
  app.edit((p) => {
    for (const c of p.clips) if (c.path === old) { c.path = path; c.duration = info.duration; }
    p.clips.forEach((c, i) => { if (c.path === path) M.trimOut(p, i, c.out); });
  });
  if (Math.abs(info.duration - (app.clip.duration || 0)) > 1) toast('This file has a different length, so check its beat grid.');
}

async function exportMix() {
  try {
    const r = await call('export', app.project, app.name);
    if (r) toast(`Exported ${r.file.split(/[\\/]/).pop()} and its track list.`, 'Show in folder', () => call('show-file', r.file));
  } catch (e) {
    toast(e.message === 'CANCELLED' ? 'Export cancelled.' : `Export failed: ${e.message}`);
  } finally { $('exporting').hidden = true; $('export').disabled = false; }
}
window.native.onProgress((p) => {
  $('exporting').hidden = false; $('export').disabled = true;
  $('bar').value = p; $('pct').textContent = `${Math.floor(p * 100)}%`;
});
window.native.onCloseRequested(async () => { if (await settle()) call('close-now'); });

// ---------- controls ----------

const timeline = new Timeline(app);
const grid = new GridView(app);
app.timeline = timeline; app.gridView = grid; app.addSongs = addSongs;

const on = (id, fn, type = 'click') => $(id).addEventListener(type, async (e) => {
  try { await fn(e); } catch (err) { toast(err.message); }
});
const clipEdit = (fn) => { const i = app.index; app.edit((p) => fn(p.clips[i], p, i)); };
// Pieces of the same song share their beat grid, so a correction reaches all of them.
function regridAll(p, i, change) {
  const { path, grid } = p.clips[i], old = JSON.stringify(grid), next = change(grid);
  p.clips.forEach((c, k) => { if (c.path === path && JSON.stringify(c.grid) === old) M.changeGrid(p, k, next); });
}
const gridEdit = (fn) => clipEdit((_c, p, i) => regridAll(p, i, fn));

const rangeIndex = () => app.project.clips.findIndex((c) => c.id === app.range?.id);
function copyPart() {
  const { a, b, free } = app.range;
  app.copied = S.copySection(app.project, rangeIndex(), a, b, free);
  app.showEdits();
}
function removePart() {
  const { a, b } = app.range, i = rangeIndex(), at = app.lay[i].start + a - app.project.clips[i].in;
  app.edit((p) => S.removeSection(p, i, a, b));
  if (!app.playing) app.beat = at; // ready to paste, or to hear the join
  app.setRange(null);
}
function insertPart(insert) {
  let put;
  app.edit((p) => { put = insert(p); });
  app.selected = app.project.clips[put.index].id;
  app.range = { id: app.selected, a: put.a, b: put.b, free: true };
  app.refresh();
}
const pasteAt = (i, at) => insertPart((p) => S.pasteSection(p, i, at, app.copied, !app.stick));
function loopPart(i, times) {
  const { a, b, free } = app.range;
  insertPart((p) => S.loopSection(p, i, a, b, times, free));
}
function splitAt(i, at) {
  app.edit((p) => S.splitClip(p, i, at, !app.stick));
  app.selected = app.project.clips[i + 1].id;
  app.refresh();
}
const needRange = (fn) => () => { if (app.range) fn(); };
const edits = {
  cut: needRange(() => { copyPart(); removePart(); }),
  copy: needRange(copyPart),
  loop: needRange(() => loopPart(rangeIndex(), +$('loop-times').value)),
  paste() {
    if (!app.copied) return;
    const i = app.hostIndex;
    if (i < 0) throw new Error('Put the playhead inside a song first.');
    pasteAt(i, app.beat - app.lay[i].pos);
  },
  split() {
    const i = app.hostIndex;
    if (i < 0) throw new Error('Put the playhead inside a song first.');
    splitAt(i, app.beat - app.lay[i].pos);
  },
};

// ---------- right-click menu ----------

// Without a selection under the mouse, the menu selects the bars there, so every
// action works straight away. Closing the menu unused puts the old selection back.
let menu = null;
app.openMenu = (e, spot) => {
  closeMenu();
  const clip = app.project.clips[spot.i], r = app.range;
  menu = { ...spot, id: clip.id, before: r };
  if (!(r?.id === clip.id && spot.b >= r.a && spot.b <= r.b)) {
    app.select(clip.id);
    app.setRange(barsFrom(clip, spot.b, spot.size, true));
    menu.auto = true;
  }
  const el = $('menu'), at = (sel) => el.querySelector(sel);
  $('menu-info').textContent = app.range ? `${$('range-info').textContent} of ${clip.title}` : clip.title;
  for (const b of el.querySelectorAll('[data-do=cut], [data-do=copy], [data-do=delete], [data-loop]')) b.disabled = !app.range;
  at('[data-do=paste]').disabled = !app.copied;
  at('[data-do=point]').hidden = !spot.removePoint;
  el.hidden = false;
  el.style.left = `${Math.min(e.clientX, innerWidth - el.offsetWidth - 6)}px`;
  el.style.top = `${Math.max(6, Math.min(e.clientY, innerHeight - el.offsetHeight - 6))}px`;
};
function closeMenu(used) {
  if (!menu) return;
  const m = menu;
  menu = null;
  $('menu').hidden = true;
  if (!used && m.auto) app.setRange(m.before?.id === app.selected ? m.before : null);
}
// n beats of the song from beat b: the group of bars around it, or starting at its bar.
function barsFrom(clip, b, n, around) {
  const shift = S.sourceBeat(clip, b) - b, unit = around ? n : M.BAR;
  const start = Math.floor((b + shift + 1e-6) / unit) * unit - shift;
  const a = Math.max(S.nearBeat(clip, clip.in, 1, Math.ceil), start), z = Math.min(S.nearBeat(clip, clip.out, 1, Math.floor), start + n);
  return z - a >= 1 - 1e-6 ? { id: clip.id, a, b: z } : null;
}
on('menu', (e) => {
  const { do: what, loop, bars } = e.target.closest('button')?.dataset || {}, m = menu;
  if (!m || !(what || loop || bars)) return;
  closeMenu(true);
  // The menu's choice goes for this loop only; the toolbar keeps its own number.
  if (loop) loopPart(m.i, +loop);
  else if (bars) app.setRange(barsFrom(app.project.clips[m.i], m.auto ? m.b : app.range.a, bars * M.BAR));
  else if (what === 'paste') pasteAt(m.i, m.at);
  else if (what === 'split') splitAt(m.i, m.at);
  else if (what === 'delete') removePart();
  else if (what === 'point') m.removePoint();
  else edits[what]();
});
$('menu').addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('pointerdown', (e) => { if (!$('menu').contains(e.target)) closeMenu(); }, true);
addEventListener('wheel', () => closeMenu(), true);
addEventListener('resize', () => closeMenu());
addEventListener('blur', () => closeMenu());
// While the menu is open it gets the keys: arrows move, Enter chooses, Escape closes.
addEventListener('keydown', (e) => {
  if (!menu) return;
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') { e.stopImmediatePropagation(); return; }
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
  if (step) {
    const items = [...$('menu').querySelectorAll('button:not(:disabled):not([hidden])')], now = items.indexOf(document.activeElement);
    items[now < 0 ? (step > 0 ? 0 : items.length - 1) : (now + step + items.length) % items.length].focus();
  } else closeMenu(!['Escape'].includes(e.key) && e.ctrlKey);
  if (step || e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); }
}, true);
const number = (e) => {
  const v = e.target.valueAsNumber, ok = Number.isFinite(v) && e.target.validity.rangeUnderflow === false && e.target.validity.rangeOverflow === false;
  if (!ok) { toast(`Enter a tempo from ${e.target.min} to ${e.target.max}.`); app.refresh(); }
  return ok ? v : null;
};

on('new', async () => { if (await settle()) setProject(M.newProject(), null); });
on('open', openProject);
on('save', save);
on('undo', () => app.travel(app.undo, app.redo));
on('redo', () => app.travel(app.redo, app.undo));
on('add', async () => addSongs(await call('pick-songs')));
on('order', () => {
  const ids = bestOrder(app.project);
  if (ids.every((id, i) => id === app.project.clips[i].id)) { toast('Your songs are already in the smoothest order I can find.'); return; }
  app.edit((p) => M.setOrder(p, ids));
  timeline.fit();
  const cs = app.project.clips, fit = cs.filter((c, i) => i && keysFit(cs[i - 1].key, c.key)).length;
  toast(`Songs reordered. Keys fit in ${fit} of ${cs.length - 1} transitions.`, 'Undo', () => app.travel(app.undo, app.redo));
});
on('export', exportMix);
on('cancel', () => call('cancel-export'));
on('play', () => app.toggle());
const rewind = () => { if (app.lay.length) { app.seek(app.lay[0].start); timeline.follow(app.beat); } };
on('rewind', rewind);
on('params', (e) => { if (e.target.dataset.param) { app.param = e.target.dataset.param; if (['filter', 'echo'].includes(app.param)) app.tab = 'fx'; app.refresh(); } });
for (const [id, run] of Object.entries(edits)) on(id, run);
on('stick', (e) => { app.stick = e.target.checked; }, 'change');
on('tool', (e) => { if (e.target.dataset.tool) { app.tool = e.target.dataset.tool; app.showEdits(); } });
on('snap', (e) => { app.snap = e.target.value; }, 'change');
on('fixed', (e) => {
  const c = app.project.clips[0], bpm = c ? +M.clipBpm(app.project, c).toFixed(1) : 120;
  app.edit((p) => { p.fixedBpm = e.target.checked ? Math.min(200, Math.max(60, bpm)) : null; });
}, 'change');
on('fixed-bpm', (e) => { const v = number(e); if (v) app.edit((p) => { p.fixedBpm = v; }); }, 'change');
on('zoom-in', () => timeline.zoom(1.5));
on('zoom-out', () => timeline.zoom(1 / 1.5));
on('zoom', (e) => timeline.setZoomLevel(e.target.value / 1000), 'input');
on('zoom-fit', () => timeline.fit());
on('scroll', (e) => timeline.scrollTo(e.target.value / 1000), 'input');

for (const [id, label] of Object.entries(M.STYLES)) $('style').add(new Option(label, id));
on('style', (e) => {
  const v = e.target.value;
  if (v === 'echo' || v === 'filter') app.tab = 'fx';
  app.fxPrev = v === 'echo';
  clipEdit((_c, p, i) => M.setStyle(p, i, v));
}, 'change');
on('play-bpm', (e) => { const v = number(e); if (v) clipEdit((c) => { c.playBpm = v; }); }, 'change');
// A slider changes the mix as it moves and counts as one step to undo.
function slider(id, index, set, text) {
  let i = null;
  on(id, (e) => {
    if (i === null) { i = index(); app.beginDrag(); }
    const v = +e.target.value;
    app.dragEdit((p) => set(p.clips[i], v));
    $(id).nextElementSibling.textContent = text(v);
  }, 'input');
  on(id, () => { if (i !== null) { i = null; app.endDrag(); } }, 'change');
}
slider('gain', () => app.index, (c, v) => { c.gain = v; }, (v) => `${v > 0 ? '+' : ''}${v} dB`);
const setFx = (c, k, v) => { c.fx = { ...M.fxOf(c), [k]: v }; };
for (const k of FX_SLIDERS) slider(k, () => app.fxIndex, (c, v) => setFx(c, k, v), (v) => `${Math.round(v * 100)}%`);
on('echoBeats', (e) => { const i = app.fxIndex, v = +e.target.value; app.edit((p) => setFx(p.clips[i], 'echoBeats', v)); }, 'change');
on('fx-reset', () => { const i = app.fxIndex; app.edit((p) => { p.clips[i].fx = { ...M.FX }; }); });
on('fx-all', () => {
  const fx = M.fxOf(app.project.clips[app.fxIndex]);
  app.edit((p) => p.clips.forEach((c) => { c.fx = { ...fx }; }));
  toast('Every song now uses these effect settings.', 'Undo', () => app.travel(app.undo, app.redo));
});
on('fx-song', (e) => { if (e.target.dataset.prev !== undefined) { app.fxPrev = !!e.target.dataset.prev; app.showEffects(); } });
for (const t of ['grid', 'fx']) on(`tab-${t}`, () => { app.tab = t; app.showEffects(); });
// Start a little before the middle of the transition, where most of the action is.
on('fx-play', () => {
  const a = app.lay[app.index - 1], b = app.lay[app.index];
  app.beat = Math.max(app.lay[0].start, Math.max(b.start, (b.start + a.end) / 2 - 8));
  if (app.playing) app.seek(app.beat); else app.play();
  timeline.following = true;
  timeline.follow(app.beat);
});
on('reset', () => clipEdit((_c, p, i) => M.resetCurves(p, i)));
const remove = () => { if (app.clip) { if (app.mode === 'check') app.stop(); clipEdit((_c, p, i) => M.removeClip(p, i)); if (!app.project.clips.length && app.playing) app.stop(); } };
on('remove', remove);
on('locate', locate);

on('bpm', (e) => { const v = number(e); if (v) gridEdit((g) => G.withBpm(g, v)); }, 'change');
on('half', () => gridEdit((g) => G.scaled(g, 0.5)));
on('double', () => gridEdit((g) => G.scaled(g, 2)));
on('earlier', () => gridEdit((g) => G.shifted(g, -0.005)));
on('later', () => gridEdit((g) => G.shifted(g, 0.005)));
on('downbeat', () => gridEdit((g) => G.withDownbeatAt(g, grid.center)));
on('unpin', () => gridEdit((g) => G.withBpm(g, G.averageBpm(g))));
on('check', () => { if (app.playing && app.mode === 'check') app.stop(); else app.play('check'); });

addEventListener('keydown', (e) => {
  const typing = e.target.matches('input[type=number], select');
  const ctrl = { z: () => app.travel(...(e.shiftKey ? [app.redo, app.undo] : [app.undo, app.redo])), y: () => app.travel(app.redo, app.undo), s: () => save().catch((x) => toast(x.message)), o: () => openProject().catch((x) => toast(x.message)) }[e.key.toLowerCase()];
  if (e.ctrlKey && ctrl) { e.preventDefault(); if (!timeline.drag) ctrl(); return; }
  if (typing || e.altKey) return;
  const edit = e.ctrlKey && { x: 'cut', c: 'copy', v: 'paste', l: 'loop', e: 'split' }[e.key.toLowerCase()];
  if (edit) { e.preventDefault(); if (!timeline.drag) try { edits[edit](); } catch (x) { toast(x.message); } }
  if (e.ctrlKey) return;
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) app.toggle(); }
  if (e.key === '+' || e.key === '=') timeline.zoom(1.5);
  if (e.key === '-') timeline.zoom(1 / 1.5);
  if (e.key === 'Home' && !e.target.matches('input')) rewind();
  if (e.key === 'Escape') app.setRange(null);
  if (e.key === 'Delete') { if (app.range) try { removePart(); } catch (x) { toast(x.message); } else remove(); }
});
// Space always means play, never "press the focused button again".
addEventListener('keyup', (e) => { if (e.code === 'Space' && e.target.matches('button')) e.preventDefault(); });

let depth = 0;
const files = (e) => e.dataTransfer.types.includes('Files');
addEventListener('dragenter', (e) => { if (files(e)) { depth++; document.body.classList.add('dragging'); } });
addEventListener('dragleave', (e) => { if (files(e) && --depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => { if (files(e)) e.preventDefault(); });
addEventListener('drop', async (e) => {
  if (!files(e)) return;
  e.preventDefault();
  depth = 0; document.body.classList.remove('dragging');
  try { addSongs(await call('expand', [...e.dataTransfer.files].map((f) => window.native.pathOf(f)))); } catch (x) { toast(x.message); }
});

// ---------- sound ----------

const audio = new AudioContext({ sampleRate: 44100, latencyHint: 'playback' });
const node = audio.audioWorklet.addModule('worklet.js').then(() => {
  const n = new AudioWorkletNode(audio, 'player', { numberOfInputs: 0, outputChannelCount: [2] });
  n.connect(audio.destination);
  n.port.onmessage = ({ data }) => { if (data.ended) app.stop(); else app.heard(data.beat); };
  app.node = n;
  return n;
});
let connected;
const audioReady = new Promise((r) => { connected = r; });
addEventListener('message', async (e) => {
  if (e.data !== 'player-port') return;
  (await node).port.postMessage(e.ports[0], [e.ports[0]]);
  connected();
});
app.savedAs = JSON.stringify(app.project);
app.refresh();
call('connect').catch((e) => toast(e.message));
