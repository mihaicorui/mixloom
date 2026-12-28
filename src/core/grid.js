// A song's beat grid: { bpm, anchors: [{ beat, time }, ...] } sorted by beat.
// Between anchors beats are evenly spaced; outside them `bpm` applies.
// Beat 0 is always the first beat of a bar.

export function beatToTime(g, beat) {
  const a = g.anchors, n = a.length;
  if (n === 1 || beat <= a[0].beat) return a[0].time + (beat - a[0].beat) * 60 / g.bpm;
  if (beat >= a[n - 1].beat) return a[n - 1].time + (beat - a[n - 1].beat) * 60 / g.bpm;
  let i = 1;
  while (a[i].beat < beat) i++;
  const p = a[i - 1], q = a[i];
  return p.time + (beat - p.beat) * (q.time - p.time) / (q.beat - p.beat);
}

export function timeToBeat(g, time) {
  const a = g.anchors, n = a.length;
  if (n === 1 || time <= a[0].time) return a[0].beat + (time - a[0].time) * g.bpm / 60;
  if (time >= a[n - 1].time) return a[n - 1].beat + (time - a[n - 1].time) * g.bpm / 60;
  let i = 1;
  while (a[i].time < time) i++;
  const p = a[i - 1], q = a[i];
  return p.beat + (time - p.time) * (q.beat - p.beat) / (q.time - p.time);
}

export function averageBpm(g) {
  const a = g.anchors, n = a.length;
  return n < 2 ? g.bpm : 60 * (a[n - 1].beat - a[0].beat) / (a[n - 1].time - a[0].time);
}

const clampBpm = (b) => Math.min(300, Math.max(30, b));

export const withBpm = (g, bpm) => ({ bpm: clampBpm(bpm), anchors: [{ ...g.anchors[0] }] });

export const shifted = (g, seconds) =>
  ({ bpm: g.bpm, anchors: g.anchors.map((a) => ({ beat: a.beat, time: a.time + seconds })) });

// factor 2 doubles the tempo, 0.5 halves it.
export function scaled(g, factor) {
  const bpm = g.bpm * factor;
  if (bpm < 30 || bpm > 300) return g;
  return { bpm, anchors: g.anchors.map((a) => ({ beat: a.beat * factor, time: a.time })) };
}

// Make the beat nearest `time` the first beat of a bar.
export function withDownbeatAt(g, time) {
  const beat = Math.round(timeToBeat(g, time));
  const shift = ((beat % 4) + 4) % 4;
  return { bpm: g.bpm, anchors: g.anchors.map((a) => ({ beat: a.beat - shift, time: a.time })) };
}

// Fix one beat to an exact time; beats between pins stretch to fit.
export function withPin(g, beat, time) {
  const MIN = 60 / 400; // seconds per beat: refuse absurdly fast segments
  const anchors = g.anchors.filter((a) => a.beat !== beat);
  for (const a of anchors) {
    const perBeat = (time - a.time) / (beat - a.beat);
    if (!(perBeat >= MIN && perBeat <= 2)) return g;
  }
  anchors.push({ beat, time });
  anchors.sort((x, y) => x.beat - y.beat);
  const next = { bpm: g.bpm, anchors };
  return { bpm: averageBpm(next), anchors };
}
