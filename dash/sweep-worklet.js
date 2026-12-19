// e-Rev sweep player (AudioWorklet).
// Plays GTA-style rev sweeps by RPM: short overlapping Hann-windowed grains are read from the
// point in the rev-up (on throttle) or rev-down (off throttle) recording whose engine-cycle rate
// matches the target, with a small playback-rate correction so pitch moves smoothly between grains.
'use strict';
const TAU = Math.PI * 2;

class Stream {
  constructor(d, sr) {
    this.data = d.data; this.f = d.f; this.pos = d.pos;            // map: ascending cycle rate -> sample position
    this.W = Math.round(sr * 0.08); this.H = this.W >> 1;           // 80 ms grains, 50% overlap
    this.grains = []; this.next = 0; this.g = 0;
  }
  lookup(f) {                                                        // -> [position, cycle rate there]
    const F = this.f, P = this.pos, n = F.length;
    if (f <= F[0]) return [P[0], F[0]];
    if (f >= F[n - 1]) return [P[n - 1], F[n - 1]];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (F[m] <= f) lo = m; else hi = m; }
    const t = (f - F[lo]) / (F[hi] - F[lo] || 1);
    return [P[lo] + (P[hi] - P[lo]) * t, f];
  }
  spawn(f) {
    const [p, fa] = this.lookup(f);
    const jit = (Math.random() - 0.5) * this.W * 0.25;
    const r = Math.min(1.3, Math.max(0.75, f / fa));
    const start = Math.min(Math.max(0, p - this.W * r * 0.5 + jit), this.data.length - this.W * r - 2);
    this.grains.push({ p: start, r, t: 0 });
  }
  sample(f) {
    if (this.next <= 0) { this.spawn(f); this.next += this.H; }
    this.next--;
    let s = 0; const d = this.data, W = this.W;
    for (let i = this.grains.length - 1; i >= 0; i--) {
      const g = this.grains[i];
      const k = g.p | 0, fr = g.p - k;
      const v = d[k] + (d[k + 1] - d[k]) * fr;
      s += v * (0.5 - 0.5 * Math.cos(TAU * g.t / W));
      g.p += g.r; g.t++;
      if (g.t >= W) this.grains.splice(i, 1);
    }
    return s;
  }
}

class SweepProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'freq', defaultValue: 0 }, { name: 'thr', defaultValue: 0 }, { name: 'lim', defaultValue: 0 }];
  }
  constructor() {
    super(); this.b = null; this.on = 0; this.off = 1; this.idle = 1; this.chop = 0; this.ip = 0;
    this.port.onmessage = e => {
      const d = e.data;
      this.b = { accel: new Stream(d.accel, sampleRate), decel: new Stream(d.decel || d.accel, sampleRate),
                 idle: d.idle, fmin: d.fmin, fmax: d.fmax };
    };
  }
  process(_in, outs, P) {
    const out = outs[0][0]; if (!out) return true;
    const b = this.b; if (!b) { out.fill(0); return true; }
    const f = P.freq[0], thr = P.thr[0], lim = P.lim[0];
    // equal-power on/off crossfade, idle blend near the bottom of the sweep
    const tOn = Math.cos((1 - thr) * 0.5 * Math.PI), tOff = Math.cos(thr * 0.5 * Math.PI);
    const span = b.fmax - b.fmin, u = Math.min(1, Math.max(0, (f - b.fmin) / (0.08 * span)));
    const tIdle = b.idle ? (1 - u) * (1 - 0.6 * thr) : 0;          // idle loops sit ~3 dB under the sweeps
    const idleLvl = 0.7;
    const k = 1 - Math.exp(-128 / (sampleRate * 0.03));             // ~30 ms gain smoothing per block
    const n = out.length, I = b.idle;
    const ir = I ? Math.min(1.4, Math.max(0.7, Math.max(f, I.f) / I.f)) : 1;
    for (let i = 0; i < n; i++) {
      const a = i / n;
      const gOn = this.on + (tOn - this.on) * k * a, gOff = this.off + (tOff - this.off) * k * a, gI = this.idle + (tIdle - this.idle) * k * a;
      let s = 0;
      if (gOn > 1e-4) s += gOn * b.accel.sample(f); else b.accel.grains.length = 0;
      if (gOff > 1e-4) s += gOff * b.decel.sample(f); else b.decel.grains.length = 0;
      const sweepGain = 1 - gI;
      s *= sweepGain;
      if (I && gI > 1e-4) {                                            // idle: plain loop with seam crossfade
        const d = I.data, L = d.length, X = I.x, p = this.ip, k0 = p | 0, fr = p - k0;
        let v = d[k0 % L] + (d[(k0 + 1) % L] - d[k0 % L]) * fr;
        if (k0 > L - X) { const q = k0 - (L - X), w = q / X; v = v * (1 - w) + d[q] * w; }
        s += gI * idleLvl * v; this.ip += ir; if (this.ip >= L) this.ip -= L - X;
      }
      // rev limiter: ~16 Hz chop, like a cut-ignition limiter
      if (lim > 0) { this.chop += 16 / sampleRate; if (this.chop >= 1) this.chop -= 1; if (this.chop > 0.55) s *= 1 - lim * 0.85; }
      out[i] = s;
    }
    this.on = tOn - (tOn - this.on) * (1 - k); this.off = tOff - (tOff - this.off) * (1 - k); this.idle = tIdle - (tIdle - this.idle) * (1 - k);
    return true;
  }
}
registerProcessor('erev-sweep', SweepProcessor);
