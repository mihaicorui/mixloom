// Generated "songs" with known tempo, beat position and key.
export const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

// Returns mono Float32Array.
export function song({ rate, bpm, seconds, offset = 0.3, chords = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]], drums = true, music = true }) {
  const x = new Float32Array(Math.round(rate * seconds)), per = 60 / bpm;
  let seed = 7;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 1073741823.5) - 1;
  const add = (t, len, f) => {
    const s = Math.round(t * rate);
    for (let i = 0; i < len * rate && s + i < x.length; i++) if (s + i >= 0) x[s + i] += f(i / rate);
  };
  for (let b = 0; offset + b * per < seconds; b++) {
    const t = offset + b * per;
    if (drums) {
      add(t, 0.25, (u) => 0.5 * Math.sin(2 * Math.PI * (50 * u + 4 * (1 - Math.exp(-u * 40)))) * Math.exp(-u * 14));
      if (b % 2) add(t, 0.12, (u) => 0.18 * noise() * Math.exp(-u * 30));
      add(t + per / 2, 0.05, (u) => 0.1 * noise() * Math.exp(-u * 80));
    }
    if (music && b % 4 === 0) {
      const ch = chords[(b / 4) % chords.length];
      for (const n of [...ch, ch[0] - 24]) {
        add(t, per * 4, (u) => 0.05 * Math.min(1, u * 100) * (Math.sin(2 * Math.PI * mtof(n) * u) + 0.4 * Math.sin(4 * Math.PI * mtof(n) * u)) * Math.min(1, (per * 4 - u) * 50));
      }
    }
  }
  return x;
}

export const toPcm = (mono) => {
  const out = new Int16Array(mono.length * 2);
  mono.forEach((v, i) => { out[2 * i] = out[2 * i + 1] = Math.max(-32768, Math.min(32767, Math.round(v * 32767))); });
  return out;
};
