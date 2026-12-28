// Cutting, copying and pasting stretches of songs.
//
// clip.parts = [{ s, n }]: stretches of the original song (start beat, length in
// beats) played one after another; null = the whole song. Clip beats (in, out,
// curves) count along the edited song, starting at the first part's own beat.
// Joins may sit anywhere. Edits round to the song's beats unless called with free = true;
// songs that follow are moved along, so they stay in time with the end of this one.
import { beatToTime, timeToBeat } from './grid.js';
import { BAR, PARAMS, clipBpm, curveValue, normalize, trimIn, trimOut } from './mix.js';

const EPS = 1e-6;
export const SHORTEST = 0.1; // beats

export const partsOf = (c) => {
  if (c.parts?.length) return c.parts;
  const s = timeToBeat(c.grid, 0);
  return [{ s, n: timeToBeat(c.grid, c.duration) - s }];
};

export function clipRange(c) {
  const parts = partsOf(c);
  return [parts[0].s, parts.reduce((e, p) => e + p.n, parts[0].s)];
}

// Beat of the original song heard at clip beat b.
export function sourceBeat(c, b) {
  if (!c.parts?.length) return b;
  let at = c.parts[0].s;
  for (const [i, p] of c.parts.entries()) {
    if (b < at + p.n || i === c.parts.length - 1) return p.s + b - at;
    at += p.n;
  }
}

export const clipTime = (c, b) => beatToTime(c.grid, sourceBeat(c, b));

// The song beat (or multiple of step) nearest to clip beat b, as a clip beat.
// After a cut between beats the music's beats no longer fall on whole clip beats.
export function nearBeat(c, b, step = 1, round = Math.round) {
  const side = round === Math.floor ? -1e-4 : 1e-4, shift = sourceBeat(c, b + side) - b - side;
  const nudge = round === Math.floor ? EPS : round === Math.ceil ? -EPS : 0;
  return tidyBeat(round((b + shift) / step + nudge) * step - shift);
}
const tidyBeat = (b) => (Math.abs(b - Math.round(b)) < 1e-9 ? Math.round(b) : b);

// The song's beats between clip beats from and to: [{ b, bar }].
export function beatsBetween(c, from, to) {
  const out = [];
  let at = partsOf(c)[0].s;
  for (const p of partsOf(c)) {
    const last = Math.min(p.s + p.n - EPS, p.s + to - at);
    for (let m = Math.ceil(Math.max(p.s, p.s + from - at) - EPS); m <= last; m++) out.push({ b: at + m - p.s, bar: m % BAR === 0 });
    at += p.n;
  }
  return out;
}

// Clip beats where two parts meet.
export function joins(c) {
  if (!c.parts) return [];
  let at = c.parts[0].s;
  return c.parts.slice(0, -1).map((p) => (at += p.n));
}

// Parts heard between clip beats a and b.
function slice(c, a, b) {
  const out = [];
  let at = partsOf(c)[0].s;
  for (const p of partsOf(c)) {
    const from = Math.max(a, at), to = Math.min(b, at + p.n);
    if (to - from > EPS) out.push({ s: p.s + from - at, n: to - from });
    at += p.n;
  }
  return out;
}

// Join neighbours that simply continue, so an undone cut leaves no trace.
const tidy = (parts) => parts.reduce((out, p) => {
  const q = out[out.length - 1];
  if (q && Math.abs(q.s + q.n - p.s) < EPS) q.n += p.n; else out.push({ ...p });
  return out;
}, []);

const mapCurves = (c, change) => {
  for (const p of PARAMS) if (c.curves[p]?.length) c.curves[p] = change(c.curves[p]);
};

// Remove clip beats a..b and close the gap; later songs move up.
export function removeSection(project, i, a, b) {
  const c = project.clips[i], next = project.clips[i + 1];
  if (c.out - c.in - (b - a) < BAR - EPS) throw new Error('That would remove the whole song. Use Remove song instead.');
  if (a <= c.in + EPS) {
    const old = c.in;
    trimIn(project, i, b);
    if (i > 0) c.rel += BAR * Math.round((old - c.in) / BAR); // keep the overlap with the song before, bars lined up
    normalize(project);
    return;
  }
  if (b >= c.out - EPS) { trimOut(project, i, a); return; }
  const [lo, hi] = clipRange(c), n = b - a;
  mapCurves(c, (pts) => [
    ...pts.filter((p) => p.b < a), { b: a, v: curveValue(pts, a) }, { b: a, v: curveValue(pts, b) },
    ...pts.filter((p) => p.b > b).map((p) => ({ b: p.b - n, v: p.v })),
  ]);
  c.parts = tidy([...slice(c, lo, a), ...slice(c, b, hi)]);
  c.out -= n;
  if (next) next.rel -= n;
  normalize(project);
}

// What Copy puts on the clipboard: whole beats, or exactly a..b when free.
export function copySection(project, i, a, b, free = false) {
  const c = project.clips[i], from = free ? a : nearBeat(c, a, 1, Math.ceil), to = free ? b : nearBeat(c, b, 1, Math.floor);
  if (to - from < (free ? SHORTEST : 1) - EPS) throw new Error('Select a longer part.');
  return { clip: structuredClone(c), parts: slice(c, from, to), from, n: to - from };
}

const sameSong = (c, d) => c.path === d.path && JSON.stringify(c.grid) === JSON.stringify(d.grid);

// Insert a copied section into clip i at clip beat `at`. A piece of the same song
// becomes part of it; a piece of another song splits it and goes in between.
// Returns { index, a, b }: where the pasted beats ended up.
export function pasteSection(project, i, at, copied, free = false) {
  const c = project.clips[i], n = copied.n;
  at = free ? Math.min(c.out, Math.max(c.in, at))
    : Math.min(nearBeat(c, c.out, 1, Math.floor), Math.max(nearBeat(c, c.in, 1, Math.ceil), nearBeat(c, at)));
  const sliver = free ? SHORTEST : 1;
  if (sameSong(c, copied.clip)) {
    const [lo, hi] = clipRange(c), next = project.clips[i + 1];
    mapCurves(c, (pts) => {
      const v = curveValue(pts, at);
      return [...pts.filter((p) => p.b <= at), { b: at, v }, { b: at + n, v }, ...pts.filter((p) => p.b > at).map((p) => ({ b: p.b + n, v: p.v }))];
    });
    c.parts = tidy([...slice(c, lo, at), ...structuredClone(copied.parts), ...slice(c, at, hi)]);
    c.out += n;
    if (next) next.rel += n;
    // Clip beats count from the first part, so a new first part renumbers them.
    const d = c.parts[0].s - lo;
    if (Math.abs(d) > EPS) {
      c.in += d; c.out += d; at += d;
      mapCurves(c, (pts) => pts.map((p) => ({ b: p.b + d, v: p.v })));
      if (i > 0) c.rel -= d;
      if (next) next.rel += d;
    }
    normalize(project);
    return { index: i, a: at, b: at + n };
  }
  const piece = structuredClone(copied.clip), start = copied.parts[0].s;
  Object.assign(piece, {
    parts: structuredClone(copied.parts), in: start, out: start + n,
    playBpm: clipBpm({ ...project, fixedBpm: null }, c), style: 'blend',
    curves: Object.fromEntries(PARAMS.map((p) => [p, null])), rel: at - start,
  });
  // Close to an edge there is nothing worth splitting off, only a sliver to trim.
  if (at - c.in < sliver) {
    c.in = at;
    piece.id = newId(project);
    piece.rel = i > 0 ? c.rel + at - start : 0;
    c.rel = start + n - at;
    project.clips.splice(i, 0, piece);
    normalize(project);
    return { index: i, a: piece.in, b: piece.out };
  }
  if (c.out - at >= sliver) {
    splitClip(project, i, at, free);
    project.clips[i + 1].rel = start + n - at;
  } else {
    const next = project.clips[i + 1]; // keeps its overlap, now with the pasted piece
    c.out = at;
    if (next) next.rel = next.rel - piece.rel + n;
  }
  piece.id = newId(project);
  project.clips.splice(i + 1, 0, piece);
  normalize(project);
  return { index: i + 1, a: piece.in, b: piece.out };
}

// Play clip beats a..b `times` times in a row instead of once.
export function loopSection(project, i, a, b, times, free = false) {
  const copied = copySection(project, i, a, b, free), start = copied.from, n = copied.n;
  for (let k = 1; k < times; k++) pasteSection(project, i, start + n * k, copied, true);
  return { index: i, a: start, b: start + n * times };
}

// Two clips that play exactly as one did.
export function splitClip(project, i, at, free = false) {
  const c = project.clips[i], least = free ? SHORTEST : 1;
  if (!free) at = nearBeat(c, at);
  if (at - c.in < least - EPS || c.out - at < least - EPS) throw new Error('Choose a spot further into the song to split it.');
  const second = structuredClone(c);
  second.id = newId(project);
  second.rel = 0;
  second.style = 'blend';
  second.in = at;
  c.out = at;
  project.clips.splice(i + 1, 0, second);
  normalize(project);
}

function newId(project) {
  let k = 1;
  while (project.clips.some((c) => c.id === `s${k}`)) k++;
  return `s${k}`;
}

// The same clip under a corrected grid: parts, trims and curves keep their moments.
export function regrid(c, grid) {
  const move = (b) => timeToBeat(grid, beatToTime(c.grid, b));
  if (!c.parts) return { parts: null, move };
  const old = c.parts, last = old.length - 1;
  // Joins made on a beat go to the nearest beat of the new grid; others keep their exact moment.
  const join = (b) => (Math.abs(b - Math.round(b)) < EPS ? Math.round(move(b)) : move(b));
  const parts = old.map((p, i) => {
    const s = i === 0 ? move(p.s) : join(p.s), e = i === last ? move(p.s + p.n) : join(p.s + p.n);
    return { s, n: Math.max(p.n < 1 || i === 0 || i === last ? 0.01 : 0.5, e - s) };
  });
  return {
    parts,
    move(b) {
      let at = old[0].s, to = parts[0].s;
      for (let i = 0; ; i++) {
        if (b <= at + old[i].n || i === last) {
          const inside = move(old[i].s + b - at) - parts[i].s;
          return to + (i === last ? inside : Math.min(parts[i].n, inside));
        }
        at += old[i].n; to += parts[i].n;
      }
    },
  };
}
