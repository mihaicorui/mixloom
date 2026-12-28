import { app, BrowserWindow, dialog, ipcMain, MessageChannelMain, net, protocol, shell, utilityProcess } from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pruneCache } from './engine/media.js';

const SRC = path.dirname(fileURLToPath(import.meta.url));
const AUDIO = ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aif', 'aiff', 'wma'];
if (process.env.MIXLOOM_DATA) app.setPath('userData', process.env.MIXLOOM_DATA);

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win, dirty = false, closing = false;

// ---------- background processes ----------

class Engine {
  constructor(onProgress) { this.onProgress = onProgress; this.waiting = new Map(); this.id = 0; }
  start() {
    const child = utilityProcess.fork(path.join(SRC, 'engine', 'engine.js'), [path.join(app.getPath('userData'), 'cache')]);
    child.on('message', (m) => {
      if (m.progress !== undefined) { this.onProgress?.(m.progress); return; }
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.error) w.reject(new Error(m.error)); else w.resolve(m.result);
    });
    child.on('exit', () => {
      this.child = null;
      for (const w of this.waiting.values()) w.reject(new Error('the audio engine stopped unexpectedly'));
      this.waiting.clear();
      this.onExit?.();
    });
    this.child = child;
  }
  call(cmd, args) {
    if (!this.child) this.start();
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.postMessage({ id, cmd, args });
    });
  }
}

const progress = (p) => win?.webContents.send('export-progress', p);
const player = new Engine();
const workers = Array.from({ length: Math.max(1, Math.min(3, Math.floor(os.availableParallelism() / 2))) }, () => new Engine(progress));
const idlest = () => workers.reduce((a, b) => (b.waiting.size < a.waiting.size ? b : a));
let exporter = null;

function connectPlayer() {
  if (!player.child) player.start();
  const { port1, port2 } = new MessageChannelMain();
  player.child.postMessage({ cmd: 'connect' }, [port1]);
  win.webContents.postMessage('player-port', null, [port2]);
}
player.onExit = () => { if (win && !closing) connectPlayer(); };

// ---------- requests from the window ----------

// Errors cross as values so the window can show their text as written.
const handle = (name, fn) => ipcMain.handle(name, async (_e, ...a) => {
  try { return { ok: await fn(...a) }; } catch (e) { return { error: e.message }; }
});

handle('connect', connectPlayer);
handle('open-song', (file) => idlest().call('open', { file }));
handle('player', (cmd, args) => player.call(cmd, args));

handle('pick-songs', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Add songs', properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Audio', extensions: AUDIO }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? [] : r.filePaths;
});

handle('locate-song', async (oldPath) => {
  const r = await dialog.showOpenDialog(win, {
    title: `Locate ${path.basename(oldPath)}`, properties: ['openFile'],
    filters: [{ name: 'Audio', extensions: AUDIO }, { name: 'All files', extensions: ['*'] }],
  });
  return r.canceled ? null : r.filePaths[0];
});

// Dropped folders become the audio files directly inside them.
handle('expand', (paths) => paths.flatMap((p) => {
  if (!fs.statSync(p).isDirectory()) return [p];
  return fs.readdirSync(p).filter((f) => AUDIO.includes(path.extname(f).slice(1).toLowerCase())).sort().map((f) => path.join(p, f));
}));

const MIX = [{ name: 'Mixloom mix', extensions: ['mixloom'] }];

handle('open-project', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Open mix', properties: ['openFile'], filters: MIX });
  if (r.canceled) return null;
  const file = r.filePaths[0];
  let project;
  try { project = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* handled below */ }
  if (project?.app !== 'mixloom' || !Array.isArray(project.clips)) throw new Error("This file isn't a Mixloom mix.");
  if (project.version > 1) throw new Error('This mix was saved by a newer version of Mixloom.');
  return { file, project };
});

handle('save-project', async (project, file) => {
  if (!file) {
    const r = await dialog.showSaveDialog(win, { title: 'Save mix', defaultPath: 'My mix.mixloom', filters: MIX });
    if (r.canceled) return null;
    file = r.filePath;
  }
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(project, null, 1));
  fs.renameSync(`${file}.tmp`, file);
  return file;
});

handle('export', async (project, name) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Export mix', defaultPath: `${name}.mp3`,
    filters: [{ name: 'MP3, 320 kbps', extensions: ['mp3'] }, { name: 'WAV, full quality', extensions: ['wav'] }],
  });
  if (r.canceled) return null;
  if (!/\.(mp3|wav)$/i.test(r.filePath)) throw new Error('Choose a name ending in .mp3 or .wav.');
  exporter = idlest();
  progress(0);
  try { return await exporter.call('export', { project, file: r.filePath }); } finally { exporter = null; }
});
handle('cancel-export', () => exporter?.call('cancelExport'));
handle('show-file', (file) => shell.showItemInFolder(file));

handle('set-state', (state) => {
  dirty = state.dirty;
  win.setTitle(`${state.name}${dirty ? ' •' : ''} - Mixloom`);
});

handle('ask-save', async () => {
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning', message: 'Save changes to this mix?', detail: "If you don't save, your changes will be lost.",
    buttons: ['Save', "Don't save", 'Cancel'], defaultId: 0, cancelId: 2, noLink: true,
  });
  return ['save', 'discard', 'cancel'][response];
});
handle('close-now', () => { closing = true; win.close(); });

// ---------- window ----------

app.whenReady().then(() => {
  pruneCache(path.join(app.getPath('userData'), 'cache'), 10e9);
  protocol.handle('app', (req) => {
    const file = path.normalize(path.join(SRC, decodeURIComponent(new URL(req.url).pathname)));
    if (!file.startsWith(SRC + path.sep)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });
  win = new BrowserWindow({
    width: 1400, height: 860, minWidth: 980, minHeight: 640, backgroundColor: '#17191d', show: false,
    webPreferences: { preload: path.join(SRC, 'preload.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  win.setMenu(null);
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (dirty && !closing) { e.preventDefault(); win.webContents.send('close-requested'); }
  });
  win.on('closed', () => { closing = true; win = null; app.quit(); });
  win.loadURL('app://mixloom/ui/index.html');
});
