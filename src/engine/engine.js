// Background process. One instance plays the mix; others analyse and export.
import { Library, exportMix } from './media.js';
import { MixRenderer, BLOCK } from '../dsp/render.js';

const library = new Library(process.argv[2]);
const AHEAD = 16; // blocks rendered in advance (about 0.37 s)

const player = {
  port: null, renderer: null, epoch: 0, queued: 0, ended: false,

  connect(port) {
    this.port = port;
    port.on('message', ({ data }) => {
      if (data.epoch !== this.epoch || !this.renderer) return;
      this.queued -= data.played;
      this.fill();
    });
    port.start();
  },
  play({ project, time, click }) {
    this.renderer = new MixRenderer(project, (p) => library.pcm(p));
    this.renderer.click = click;
    this.renderer.seek(time);
    this.epoch++;
    this.queued = 0;
    this.ended = false;
    this.fill();
  },
  update({ project }) {
    this.renderer?.setProject(project);
  },
  stop() {
    this.renderer = null;
    this.epoch++;
    this.port.postMessage({ epoch: this.epoch, stop: true });
  },
  fill() {
    const r = this.renderer;
    while (this.queued < AHEAD && !r.done) {
      const beat = r.map.beat(r.time);
      this.port.postMessage({ epoch: this.epoch, beat, samples: r.next() });
      this.queued++;
    }
    if (r.done && !this.ended) {
      this.ended = true;
      this.port.postMessage({ epoch: this.epoch, end: true });
    }
  },
};

let cancel = false;
const commands = {
  open: ({ file }) => library.open(file),
  play: (a) => player.play(a),
  update: (a) => player.update(a),
  stop: () => player.stop(),
  cancelExport: () => { cancel = true; },
  export: ({ project, file }) => {
    cancel = false;
    return exportMix(project, file, library, (progress) => process.parentPort.postMessage({ progress }), () => cancel);
  },
};

process.parentPort.on('message', async ({ data, ports }) => {
  if (data.cmd === 'connect') { player.connect(ports[0]); return; }
  try {
    process.parentPort.postMessage({ id: data.id, result: await commands[data.cmd](data.args) });
  } catch (e) {
    process.parentPort.postMessage({ id: data.id, error: e.message });
  }
});
