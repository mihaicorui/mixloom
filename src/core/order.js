import { averageBpm } from './grid.js';

const parse = (key) => key && { n: parseInt(key.camelot, 10), letter: key.camelot.slice(-1) };

// 0 = same key ... 4 = far apart, by distance on the Camelot wheel.
export function keyDistance(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return 2;
  const step = Math.min((x.n - y.n + 12) % 12, (y.n - x.n + 12) % 12);
  if (x.letter === y.letter) return [0, 0.5, 2, 3, 4, 4, 4][step];
  return [0.5, 2, 3, 4, 4, 4, 4][step];
}

export const keysFit = (a, b) => !!a && !!b && keyDistance(a, b) <= 0.5;

// How awkward it is to go from one song to the other: tempo change in percent, plus key.
function cost(a, b, tempoMatters) {
  const x = averageBpm(a.grid), y = averageBpm(b.grid);
  const pct = tempoMatters ? 100 * Math.abs(Math.log(x / y)) : 0;
  return 0.5 * pct + Math.max(0, pct - 6) + keyDistance(a.key, b.key);
}

// Smoothest running order that starts with the current first song. Returns clip ids.
export function bestOrder(project) {
  const cs = project.clips, n = cs.length;
  if (n < 3) return cs.map((c) => c.id);
  const d = cs.map((a) => cs.map((b) => cost(a, b, !project.fixedBpm)));
  if (n <= 13) return exact(d).map((i) => cs[i].id);
  const total = (o) => o.reduce((s, c, i) => (i ? s + d[o[i - 1]][c] : 0), 0);

  // Start from the current order and from "always take the closest next song",
  // then keep reversing or moving stretches of songs while that helps.
  const greedy = [0], left = new Set(cs.keys());
  left.delete(0);
  while (left.size) {
    const last = greedy[greedy.length - 1];
    const next = [...left].reduce((a, b) => (d[last][b] < d[last][a] ? b : a));
    greedy.push(next);
    left.delete(next);
  }
  const improve = (o) => {
    let best = total(o);
    for (let again = true; again;) {
      again = false;
      for (let i = 1; i < n; i++) {
        for (let j = i; j < n; j++) {
          const part = o.slice(i, j + 1), rest = [...o.slice(0, i), ...o.slice(j + 1)];
          const tries = [[...o.slice(0, i), ...part.slice().reverse(), ...o.slice(j + 1)]];
          if (part.length <= 3) {
            for (let k = 1; k <= rest.length; k++) {
              tries.push([...rest.slice(0, k), ...part, ...rest.slice(k)], [...rest.slice(0, k), ...part.slice().reverse(), ...rest.slice(k)]);
            }
          }
          for (const t of tries) {
            const s = total(t);
            if (s < best - 1e-9) { best = s; o = t; again = true; }
          }
        }
      }
    }
    return [best, o];
  };
  const [a, b] = [improve([...cs.keys()]), improve(greedy)];
  return (b[0] < a[0] - 1e-9 ? b : a)[1].map((i) => cs[i].id);
}

// Try every order, remembering the best way to reach each set of songs.
function exact(d) {
  const n = d.length, full = 1 << (n - 1);
  const best = new Float64Array(full * n).fill(Infinity), from = new Int8Array(full * n);
  for (let j = 1; j < n; j++) best[(1 << (j - 1)) * n + j] = d[0][j];
  for (let set = 1; set < full; set++) {
    for (let j = 1; j < n; j++) {
      const c = best[set * n + j];
      if (c === Infinity) continue;
      for (let k = 1; k < n; k++) {
        if (set & (1 << (k - 1))) continue;
        const to = (set | (1 << (k - 1))) * n + k;
        if (c + d[j][k] < best[to]) { best[to] = c + d[j][k]; from[to] = j; }
      }
    }
  }
  let set = full - 1, last = 1;
  for (let j = 2; j < n; j++) if (best[set * n + j] < best[set * n + last] - 1e-9) last = j;
  const order = [];
  while (set) { order.unshift(last); const p = from[set * n + last]; set ^= 1 << (last - 1); last = p; }
  return [0, ...order];
}
