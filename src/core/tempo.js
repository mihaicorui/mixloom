// Converts mix beats <-> mix seconds. Tempo is linear in beats between points.
export class TempoMap {
  constructor(points) {
    this.p = points.length ? points : [{ b: 0, bpm: 120 }];
    this.t = [0];
    for (let i = 1; i < this.p.length; i++) {
      this.t.push(this.t[i - 1] + span(this.p[i - 1], this.p[i], this.p[i].b));
    }
  }

  bpmAt(b) {
    const i = lastIndex(this.p, (q) => q.b <= b);
    if (i < 0) return this.p[0].bpm;
    const p = this.p[i], q = this.p[i + 1];
    return q ? p.bpm + (q.bpm - p.bpm) * (b - p.b) / (q.b - p.b) : p.bpm;
  }

  // Seconds from the first point.
  time(b) {
    const i = lastIndex(this.p, (q) => q.b <= b);
    if (i < 0) return (b - this.p[0].b) * 60 / this.p[0].bpm;
    const p = this.p[i], q = this.p[i + 1];
    return this.t[i] + (q ? span(p, q, b) : (b - p.b) * 60 / p.bpm);
  }

  beat(t) {
    let i = 0;
    while (i + 1 < this.t.length && this.t[i + 1] <= t) i++;
    const p = this.p[i], q = this.p[i + 1], dt = t - this.t[i];
    const k = q && t >= 0 ? (q.bpm - p.bpm) / (q.b - p.b) : 0;
    if (Math.abs(k) < 1e-9) return p.b + dt * p.bpm / 60;
    return p.b + p.bpm * Math.expm1(k * dt / 60) / k;
  }
}

function span(p, q, b) {
  const k = (q.bpm - p.bpm) / (q.b - p.b);
  if (Math.abs(k) < 1e-9 || q.b === p.b) return (b - p.b) * 60 / p.bpm;
  return 60 / k * Math.log1p(k * (b - p.b) / p.bpm);
}

function lastIndex(a, ok) {
  let i = -1;
  while (i + 1 < a.length && ok(a[i + 1])) i++;
  return i;
}
