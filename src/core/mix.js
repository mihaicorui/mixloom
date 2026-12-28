import { timeToBeat, averageBpm } from './grid.js';
import { clipRange, regrid, sourceBeat } from './segments.js';
import { TempoMap } from './tempo.js';

export const BAR = 4;
export const DEFAULT_OVERLAP = 32;
export const PARAMS = ['vol', 'low', 'mid', 'high', 'filter', 'echo'];
// filter: below 0.5 removes treble, above removes bass. echo: 0 = none.
export const NEUTRAL = { vol: 1, low: 0.5, mid: 0.5, high: 0.5, filter: 0.5, echo: 0 };

// Effect settings of a song. echoBeats: time between repeats. The rest run 0..1.
export const FX = { echoBeats: 0.75, echoRepeats: 0.55, echoLevel: 0.8, echoTone: 0.5, filterReso: 0.5, filterDepth: 1 };
export const fxOf = (clip) => ({ ...FX, ...clip.fx });
// Beats until the repeats have faded by 60 dB.
export const echoTail = (fx) => Math.ceil(fx.echoBeats * (1 + 6.9 / -Math.log(Math.min(0.9, Math.max(0.05, fx.echoRepeats)))));
const noCurves = () => Object.fromEntries(PARAMS.map((p) => [p, null]));
export const STYLES = {
  blend: 'Smooth blend',
  fade: 'Crossfade',
  swap: 'Bass swap',
  cut: 'Cut',
  filter: 'Filter sweep',
  echo: 'Echo out',
};

const EPS = 1e-6;
const toBar = (x) => BAR * Math.round(x / BAR) + 0;

export const newProject = () => ({ app: 'mixloom', version: 1, fixedBpm: null, clips: [] });

let counter = 0;
export function makeClip(path, info) {
  return {
    id: `c${Date.now().toString(36)}${(counter++).toString(36)}`,
    path,
    title: info.title,
    artist: info.artist,
    duration: info.duration,
    grid: info.grid,
    key: info.key,
    autoGain: info.autoGain,
    gain: 0,
    playBpm: null,
    rel: 0,
    in: timeToBeat(info.grid, info.soundStart),
    out: timeToBeat(info.grid, info.soundEnd),
    style: 'blend',
    curves: noCurves(),
    parts: null,
    fx: { ...FX },
  };
}

// ---------- layout ----------

// Absolute mix beats of every clip. pos = mix beat of the song's beat 0.
export function layout(project) {
  let pos = 0;
  return project.clips.map((clip, i) => {
    pos = i === 0 ? 0 : pos + clip.rel;
    return { clip, index: i, pos, start: pos + clip.in, end: pos + clip.out };
  });
}

export const clipBpm = (project, clip) =>
  project.fixedBpm || clip.playBpm || averageBpm(clip.grid);

export function tempoMap(project, lay = layout(project)) {
  if (!lay.length) return new TempoMap([]);
  const pts = [{ b: lay[0].start, bpm: clipBpm(project, lay[0].clip) }];
  for (let i = 1; i < lay.length; i++) {
    const a = lay[i - 1], b = lay[i];
    const lo = Math.max(Math.min(b.start, a.end), pts[pts.length - 1].b);
    const hi = Math.max(lo, b.start, a.end);
    pts.push({ b: lo, bpm: clipBpm(project, a.clip) }, { b: hi, bpm: clipBpm(project, b.clip) });
  }
  return new TempoMap(pts);
}

export const mixEnd = (lay) => lay.reduce((m, l) => Math.max(m, l.end), 0);

// ---------- curves ----------

// Shape of a transition over x in [0,1]: [outgoing, incoming] points per parameter.
function shape(style, param, beats) {
  const edge = Math.min(0.25, 4 / beats);
  const N = NEUTRAL[param];
  const flat = [[0, N], [1, N]];
  const swapOut = [[0, N], [0.5, N], [0.5, 0], [1, 0]];
  const swapIn = [[0, 0], [0.5, 0], [0.5, N], [1, N]];
  const cutOut = [[0, 1], [0.5, 1], [0.5, 0], [1, 0]], cutIn = [[0, 0], [0.5, 0], [0.5, 1], [1, 1]];
  if (style === 'echo') {
    // The outgoing song stops halfway and its last beats echo away over the next song.
    if (param === 'vol') return [cutOut, cutIn];
    return param === 'echo' ? [[[0, 0], [0.5 - edge, 0], [0.5, 0.9], [0.5, 0], [1, 0]], flat] : [flat, flat];
  }
  if (style === 'filter') {
    // The outgoing song thins out while the next one opens up.
    if (param === 'filter') return [[[0, 0.5], [1, 0.92]], [[0, 0.15], [0.5, 0.5], [1, 0.5]]];
    style = 'blend';
  }
  if (style === 'cut') {
    return param === 'vol' ? [cutOut, cutIn] : [flat, flat];
  }
  if (style === 'fade') {
    if (param !== 'vol') return [flat, flat];
    const xs = [0, 0.25, 0.5, 0.75, 1];
    return [xs.map((x) => [x, Math.cos(x * Math.PI / 2)]), xs.map((x) => [x, Math.sin(x * Math.PI / 2)])];
  }
  if (style === 'swap') {
    if (param === 'vol') return [[[0, 1], [1 - edge, 1], [1, 0]], [[0, 0], [edge, 1], [1, 1]]];
    return param === 'low' ? [swapOut, swapIn] : [flat, flat];
  }
  // blend
  if (param === 'vol') return [[[0, 1], [0.5, 1], [1, 0]], [[0, 0], [0.5, 1], [1, 1]]];
  return param === 'low' ? [swapOut, swapIn] : [flat, flat];
}

// Points {b, v} in song beats that apply to a clip: hand-drawn, or from the
// transition styles on either side of it.
export function clipCurve(lay, i, param) {
  const { clip, start, end, pos } = lay[i];
  if (clip.curves[param]?.length) return clip.curves[param];
  const pts = [];
  const add = (from, to, shapePts) => {
    for (const [x, v] of shapePts) pts.push({ b: from + (to - from) * x - pos, v });
  };
  const prev = lay[i - 1], next = lay[i + 1];
  if (prev && prev.end - start > EPS) {
    add(start, prev.end, shape(clip.style, param, prev.end - start)[1]);
  } else pts.push({ b: start - pos, v: NEUTRAL[param] });
  if (next && end - next.start > EPS) {
    add(next.start, end, shape(next.clip.style, param, end - next.start)[0]);
  } else pts.push({ b: end - pos, v: NEUTRAL[param] });
  return pts;
}

export function curveValue(pts, b) {
  if (b <= pts[0].b) return pts[0].v;
  for (let i = 1; i < pts.length; i++) {
    if (b < pts[i].b) {
      const p = pts[i - 1], q = pts[i];
      return p.v + (q.v - p.v) * (b - p.b) / (q.b - p.b);
    }
  }
  return pts[pts.length - 1].v;
}

// 0 = band removed, 0.5 = unchanged, 1 = +6 dB
export const eqGain = (v) => (v <= 0.5 ? (2 * v) ** 2 : 10 ** ((v - 0.5) * 12 / 20));

export function setCurve(project, i, param, points) {
  project.clips[i].curves[param] = points;
}

// Choose the style of the transition into clip i; replaces hand-drawn curves there.
export function setStyle(project, i, style) {
  project.clips[i].style = style;
  resetCurves(project, i);
  if (i > 0) resetCurves(project, i - 1);
}

export function resetCurves(project, i) {
  project.clips[i].curves = noCurves();
}

// ---------- arranging ----------

function defaultRel(prev, clip) {
  const room = Math.min(prev.out - prev.in, clip.out - clip.in) / 3;
  // Bars of both songs line up, also where an edit moved them off whole beats.
  const head = sourceBeat(clip, clip.in + 1e-4) - clip.in, tail = sourceBeat(prev, prev.out - 1e-4) - prev.out + 2e-4;
  const shift = Math.round((head - tail) * 1e6) / 1e6;
  return toBar(prev.out - Math.min(DEFAULT_OVERLAP, room) - clip.in - shift) + shift;
}

export function addClip(project, clip) {
  const prev = project.clips[project.clips.length - 1];
  if (prev) clip.rel = defaultRel(prev, clip);
  project.clips.push(clip);
  normalize(project);
}

export function removeClip(project, i) {
  project.clips.splice(i, 1);
  relink(project, i);
  normalize(project);
}

export function reorderClip(project, from, to) {
  if (from === to) return;
  const order = project.clips.map((c) => c.id);
  order.splice(to, 0, ...order.splice(from, 1));
  setOrder(project, order);
}

// Put the clips in the given order. Transitions between new neighbours start afresh.
export function setOrder(project, ids) {
  const before = project.clips;
  project.clips = ids.map((id) => before.find((c) => c.id === id));
  project.clips.forEach((clip, i) => {
    const was = before.indexOf(clip);
    if (project.clips[i - 1] !== before[was - 1]) relink(project, i);
    if (project.clips[i - 1] !== before[was - 1] || project.clips[i + 1] !== before[was + 1]) resetCurves(project, i);
  });
  normalize(project);
}

function relink(project, i) {
  const c = project.clips[i];
  if (!c) return;
  c.rel = i === 0 ? 0 : defaultRel(project.clips[i - 1], c);
}

// Slide a clip (and everything after it) by `beats`.
export function slideClip(project, i, beats) {
  if (i === 0) return;
  project.clips[i].rel += beats;
  normalize(project);
}

export function trimIn(project, i, beat) {
  const c = project.clips[i];
  c.in = Math.max(clipRange(c)[0], Math.min(beat, c.out - BAR));
  normalize(project);
}

export function trimOut(project, i, beat) {
  const c = project.clips[i], old = c.out;
  c.out = Math.min(clipRange(c)[1], Math.max(beat, c.in + BAR));
  const next = project.clips[i + 1];
  if (next) next.rel += toBar(c.out - old);
  normalize(project);
}

// Swap in a corrected beat grid, keeping trims and curves at the same moments of the song.
export function changeGrid(project, i, grid) {
  const c = project.clips[i], oldIn = c.in, oldOut = c.out;
  const { parts, move } = regrid(c, grid);
  c.in = move(c.in);
  c.out = move(c.out);
  for (const p of PARAMS) {
    if (c.curves[p]) c.curves[p] = c.curves[p].map((q) => ({ b: move(q.b), v: q.v }));
  }
  c.grid = grid;
  c.parts = parts;
  if (i > 0) c.rel = c.rel + toBar(oldIn - c.in);
  const next = project.clips[i + 1];
  if (next) next.rel += toBar(c.out - oldOut);
  normalize(project);
}

// Keep the arrangement playable: at most two songs at once, none left behind.
// Corrections are whole bars so songs stay in step.
export function normalize(project) {
  const cs = project.clips;
  if (cs[0]) cs[0].rel = 0;
  for (let i = 1; i < cs.length; i++) {
    const c = cs[i], p = cs[i - 1], pp = cs[i - 2];
    let min = Math.max(p.in - c.in, p.out - c.out);
    if (pp) min = Math.max(min, pp.out - p.rel - c.in);
    const max = p.out - c.in;
    if (c.rel > max + EPS) c.rel -= BAR * Math.ceil((c.rel - max - EPS) / BAR);
    if (c.rel < min - EPS) c.rel += BAR * Math.ceil((min - EPS - c.rel) / BAR);
  }
}

// ---------- track list ----------

export function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds + EPS));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return (h ? `${h}:` : '') + `${pad(m)}:${pad(s % 60)}`;
}

export const songName = (c) => (c.artist ? `${c.artist} - ${c.title}` : c.title);

export function trackList(project) {
  const lay = layout(project), map = tempoMap(project, lay);
  const first = lay.filter((l, i) => lay.findIndex((k) => k.clip.path === l.clip.path) === i);
  return first.map((l) => `${clock(map.time(l.start))}  ${songName(l.clip)}`).join('\r\n') + '\r\n';
}
