// Plays blocks sent by the engine and reports which beat is being heard.
class Player extends AudioWorkletProcessor {
  constructor() {
    super();
    this.epoch = 0; this.queue = []; this.at = 0;
    this.port.onmessage = ({ data }) => {
      this.engine = data;
      this.engine.onmessage = (e) => this.receive(e.data);
    };
  }
  receive(m) {
    if (m.epoch !== this.epoch) { this.epoch = m.epoch; this.queue = []; this.at = 0; }
    if (!m.stop) this.queue.push(m);
  }
  process(_in, [out]) {
    let i = 0;
    while (i < out[0].length && this.queue.length) {
      const b = this.queue[0];
      if (b.end) { this.port.postMessage({ ended: true }); this.queue = []; break; }
      if (this.at === 0) this.port.postMessage({ beat: b.beat });
      const n = Math.min(out[0].length - i, b.samples.length / 2 - this.at);
      for (let k = 0; k < n; k++) {
        out[0][i + k] = b.samples[2 * (this.at + k)];
        out[1][i + k] = b.samples[2 * (this.at + k) + 1];
      }
      i += n; this.at += n;
      if (this.at * 2 === b.samples.length) {
        this.queue.shift(); this.at = 0;
        this.engine.postMessage({ epoch: this.epoch, played: 1 });
      }
    }
    return true;
  }
}
registerProcessor('player', Player);
