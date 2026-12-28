import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { analyze, waveform } from '../dsp/analyze.js';
import { MixRenderer, RATE, LIMITER_DELAY } from '../dsp/render.js';
import { trackList } from '../core/mix.js';

const ANALYSIS_VERSION = 1;

export class Library {
  constructor(cacheDir) {
    this.dir = cacheDir;
    fs.mkdirSync(cacheDir, { recursive: true });
    this.loaded = new Map(); // most recently used last
  }

  base(file) {
    const s = fs.statSync(file);
    const id = createHash('sha1').update(`${file}|${s.size}|${s.mtimeMs}`).digest('hex');
    return path.join(this.dir, id);
  }

  // Decode and analyse a song, reusing earlier results.
  async open(file) {
    let base;
    try { base = this.base(file); } catch { throw new Error('MISSING'); }
    const pcmFile = `${base}.pcm`, infoFile = `${base}.${ANALYSIS_VERSION}.json`;
    try {
      const info = JSON.parse(fs.readFileSync(infoFile, 'utf8'));
      const now = new Date();
      fs.utimesSync(pcmFile, now, now);
      return { info, wave: new Uint8Array(fs.readFileSync(`${base}.wave`)) };
    } catch { /* not cached yet */ }
    const part = `${pcmFile}.${process.pid}.part`;
    try {
      const mono = await decode(file, part);
      const pcm = readPcm(part);
      if (pcm.length < 2) throw new Error('no sound found in this file');
      const info = { ...analyze(mono), ...(await tags(file)), duration: pcm.length / 2 / RATE };
      info.soundEnd = Math.min(info.soundEnd, info.duration);
      const wave = waveform(pcm);
      fs.writeFileSync(`${base}.wave`, wave);
      fs.renameSync(part, pcmFile);
      fs.writeFileSync(infoFile, JSON.stringify(info));
      return { info, wave };
    } finally {
      fs.rmSync(part, { force: true });
    }
  }

  // Audio of an already opened song, or null. Keeps a few songs in memory.
  pcm(file) {
    let data = this.loaded.get(file);
    if (data === undefined) {
      try { data = readPcm(`${this.base(file)}.pcm`); } catch { return null; }
      if (this.loaded.size >= 4) this.loaded.delete(this.loaded.keys().next().value);
    } else this.loaded.delete(file);
    this.loaded.set(file, data);
    return data;
  }
}

// Remove the oldest decoded audio once the cache passes `limit` bytes.
export function pruneCache(dir, limit) {
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.pcm') || f.endsWith('.part')).map((f) => {
      const p = path.join(dir, f), s = fs.statSync(p);
      return { p, size: s.size, at: f.endsWith('.part') ? 0 : s.mtimeMs };
    });
  } catch { return; }
  files.sort((a, b) => b.at - a.at);
  let total = 0;
  for (const f of files) {
    total += f.size;
    if (total > limit || f.at === 0) fs.rmSync(f.p, { force: true });
  }
}

function readPcm(file) {
  const b = fs.readFileSync(file);
  const n = b.length - (b.length % 4);
  return b.byteOffset % 2 ? new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + n)) : new Int16Array(b.buffer, b.byteOffset, n / 2);
}

function run(args, options) {
  return spawn(ffmpeg, ['-hide_banner', '-nostdin', '-loglevel', 'error', ...args], { windowsHide: true, ...options });
}

async function collect(child) {
  const out = [];
  let err = '';
  child.stdout.on('data', (d) => out.push(d));
  child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  const [code] = await once(child, 'close');
  return { code, err, out: Buffer.concat(out) };
}

// Full-quality audio goes to pcmFile; returns a small mono version for analysis.
async function decode(file, pcmFile) {
  const { code, out } = await collect(run(['-i', file,
    '-map', '0:a:0', '-ac', '2', '-ar', String(RATE), '-f', 's16le', '-y', pcmFile,
    '-map', '0:a:0', '-ac', '1', '-ar', '11025', '-f', 'f32le', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] }));
  if (code !== 0) throw new Error('not an audio file this app can read');
  return new Float32Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.length - (out.length % 4)));
}

async function tags(file) {
  const { out } = await collect(run(['-i', file, '-f', 'ffmetadata', 'pipe:1'], { stdio: ['ignore', 'pipe', 'pipe'] }));
  const t = {};
  for (const line of out.toString('utf8').split(/\r?\n/)) {
    if (line.startsWith('[')) break;
    const m = /^([^=]+)=(.*)$/.exec(line);
    if (m) t[m[1].toLowerCase()] ??= m[2].replace(/\\(.)/g, '$1').trim();
  }
  if (t.title) return { title: t.title, artist: t.artist || '' };
  const name = path.basename(file, path.extname(file));
  const m = /^(.+?) - (.+)$/.exec(name);
  return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: t.artist || '', title: name };
}

// Render the mix to .wav or .mp3 and write the track list beside it.
export async function exportMix(project, file, library, onProgress, cancelled) {
  for (const c of project.clips) {
    try { await library.open(c.path); } catch { throw new Error(`"${c.title}" can't be read. Locate the file first.`); }
  }
  const ext = path.extname(file).toLowerCase();
  const part = path.join(path.dirname(file), `.${path.basename(file, ext)}.part${ext}`);
  const codec = ext === '.mp3' ? ['-c:a', 'libmp3lame', '-b:a', '320k'] : ['-c:a', 'pcm_s16le', '-rf64', 'auto'];
  const child = run(['-f', 'f32le', '-ar', String(RATE), '-ac', '2', '-i', 'pipe:0', ...codec, '-y', part], { stdio: ['pipe', 'pipe', 'pipe'] });
  const finished = collect(child);
  child.stdin.on('error', () => {}); // reported through the exit code
  try {
    const r = new MixRenderer(project, (p) => library.pcm(p));
    let skip = LIMITER_DELAY, left = Math.round(r.length * RATE), n = 0;
    const total = left;
    while (left > 0) {
      if (cancelled()) throw new Error('CANCELLED');
      if (child.exitCode !== null) break;
      let block = r.next().subarray(skip * 2);
      skip = 0;
      if (block.length / 2 > left) block = block.subarray(0, left * 2);
      left -= block.length / 2;
      const ok = child.stdin.write(Buffer.from(block.buffer, block.byteOffset, block.byteLength));
      if (!ok) await Promise.race([once(child.stdin, 'drain'), finished]);
      if (++n % 200 === 0) { onProgress(1 - left / total); await new Promise(setImmediate); }
    }
    child.stdin.end();
    const { code, err } = await finished;
    if (code !== 0) throw new Error(`The file could not be written. ${err.trim()}`);
    fs.renameSync(part, file);
    const list = path.join(path.dirname(file), `${path.basename(file, ext)} - track list.txt`);
    fs.writeFileSync(list, trackList(project));
    return { file, list };
  } catch (e) {
    child.kill();
    await finished;
    fs.rmSync(part, { force: true });
    throw e;
  }
}
