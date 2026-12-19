// e-Rev bike sound banks. Two players added next to the original engine-audio one
// (Sounds 1-3 keep using the original code in engine.js, untouched):
//  - LayerAudio: many on/off-throttle loops, each with its own RPM fade points, recorded RPM and
//    pitch limits (from GP Bikes engine.scl files).
//  - SweepAudio: GTA-style rev-up / rev-down sweeps played granularly by RPM (sweep-worklet.js).
'use strict';
(function () {
  const { AudioManager, PROFILES, clamp, ratio } = window.EREV;
  // loudness match to Sounds 1-3 (about -13 dB RMS on a full rev), measured offline
  const BANK_GAIN = {"gp_r1m":0.382,"gp_panigale_v4r":0.467,"gp_cbr1000rrr":0.395,"gp_zx10rr":0.468,"gp_m1000rr":0.395,"gp_rsv4":0.396,"gp_r1_sbk22":0.398,"gta_r1":1.425,"gta_r1m_akra":1.006,"gta_r7":0.846,"gta_mt09":1.008,"gta_panigale_v4r":1.223,"gta_h2r":1.096,"gta_zx10r_sc":1.026,"gta_balius":1.131,"gta_s1000rr":0.859,"gta_s1000rr_akra":0.938,"gta_cbr_akra":0.852,"gta_gsxr1000":1.121,"gta_gsxr_yosh":0.911,"gta_superduke":1.08,"gta_harley":1.041,"gta_raptor":1.03,"gta_dragbike":0.566,"gta_4t_pack":0.649,"gta_dirt2t":1.145,"gta_2t_best":0.927,"gta_2t_pack":0.968};

  // shared context setup, same chain as AudioManager: sources -> volume -> out -> speakers
  async function openCtx(self) {
    const AC = window.AudioContext || window.webkitAudioContext;
    self.ctx = new AC();
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {}
    self.ctx.resume && self.ctx.resume().catch(() => {});
    self.volume = self.ctx.createGain(); self.out = self.ctx.createGain();
    self.volume.connect(self.out).connect(self.ctx.destination);
  }
  const loadJSON = url => fetch(url).then(r => { if (!r.ok) throw new Error('could not load ' + url); return r.json(); });
  const env = (pts, rpm) => {                                       // piecewise-linear volume over RPM
    if (rpm <= pts[0][0]) return pts[0][0] <= 0 ? pts[0][1] : 0;
    for (let i = 1; i < pts.length; i++) if (rpm <= pts[i][0]) {
      const [r0, v0] = pts[i - 1], [r1, v1] = pts[i]; return v0 + (v1 - v0) * (rpm - r0) / ((r1 - r0) || 1);
    }
    return pts[pts.length - 1][1];
  };

  class LayerAudio extends AudioManager {
    async init(def, onProgress) {
      if (this.ctx) return;
      await openCtx(this);
      const bank = await loadJSON(def.dir + 'bank.json');
      const files = [...new Set(bank.layers.map(l => l.wav).concat(bank.limiter ? [bank.limiter.wav] : []))];
      let done = 0;
      const bufs = {};
      await Promise.all(files.map(async f => { bufs[f] = await this.load(def.dir + f); onProgress && onProgress(++done, files.length); }));
      const mk = (wav) => {
        const src = this.ctx.createBufferSource(); src.buffer = bufs[wav]; src.loop = true;
        const g = this.ctx.createGain(); g.gain.value = 0; src.connect(g).connect(this.volume); src.start();
        return { src, g };
      };
      this.layers = bank.layers.map(l => Object.assign(mk(l.wav), l));
      this.lim = bank.limiter ? Object.assign(mk(bank.limiter.wav), bank.limiter) : null;
      this.gain = def.gain || 1;
      this.samples = { __bank: this };
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    }
    apply(engine) {
      const rpm = Math.max(0, engine.rpm);
      const { gain1: on, gain2: off } = AudioManager.crossFade(engine.throttle, 0, 1);
      for (const l of this.layers) {
        l.g.gain.value = env(l.pts, rpm) * (l.on ? on : off) * this.gain;
        l.src.playbackRate.value = l.ref > 0 ? clamp(rpm / l.ref, Math.max(l.min, 0.05), Math.max(l.max, 0.05)) : 1;
      }
      if (this.lim) this.lim.g.gain.value = ratio(rpm, engine.soft_limiter * .93, engine.limiter) * this.lim.vol * this.gain * .7;
    }
  }

  class SweepAudio extends AudioManager {
    async init(def, onProgress) {
      if (this.ctx) return;
      await openCtx(this);
      if (!this.ctx.audioWorklet) throw new Error('This browser has no AudioWorklet, which these bike sounds need.');
      await this.ctx.audioWorklet.addModule('sweep-worklet.js');
      const bank = await loadJSON(def.dir + 'bank.json');
      const keys = Object.keys(bank); let done = 0;
      const bufs = {};
      await Promise.all(keys.map(async k => { bufs[k] = await this.load(def.dir + k + '.wav'); onProgress && onProgress(++done, keys.length); }));
      const sr = this.ctx.sampleRate;
      // grain table -> monotonic map (cycle rate ascending -> sample position at the context's rate)
      const map = (k, rising) => {
        const g = bank[k].grains, s = sr / bank[k].sr, pos = [], f = [];
        let best = rising ? -1 : 1e9;
        for (const [o, p] of g) {
          if (rising ? p > best : p < best) { best = p; pos.push(o * s); f.push(p); }
        }
        if (!rising) { pos.reverse(); f.reverse(); }
        return { data: bufs[k].getChannelData(0), pos: Float32Array.from(pos), f: Float32Array.from(f) };
      };
      const accel = map('accel', true), decel = bank.decel ? map('decel', false) : null;
      const pct = (a, q) => { const s = Array.from(a).sort((x, y) => x - y); return s[Math.floor(q * (s.length - 1))]; };
      this.fmin = pct(accel.f, 0.03); this.fmax = pct(accel.f, 0.97);
      let idle = null;
      if (bank.idle) {
        const d = bufs.idle.getChannelData(0), fs = bank.idle.grains.map(x => x[1]);
        idle = { data: d, f: fs.reduce((a, b) => a + b, 0) / fs.length, x: Math.min(Math.round(sr * 0.05), d.length >> 2) };
      }
      this.node = new AudioWorkletNode(this.ctx, 'erev-sweep', { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [1] });
      this.node.port.postMessage({ accel, decel, idle, fmin: this.fmin, fmax: this.fmax });
      this.out2 = this.ctx.createGain(); this.out2.gain.value = def.gain || 1;
      this.node.connect(this.out2).connect(this.volume);
      this.P = this.node.parameters;
      this.samples = { __bank: this };
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    }
    apply(engine) {
      const t = this.ctx.currentTime, idle = engine.idle || 1000, top = engine.limiter || 9000;
      const u = (Math.max(0, engine.rpm) - idle) / Math.max(1, top - idle);   // 0 at idle, 1 at the limiter
      const f = engine.rpm < 1 ? this.fmin * 0.9 : this.fmin + u * (this.fmax - this.fmin);
      this.P.get('freq').setTargetAtTime(Math.max(1, f), t, 0.01);
      this.P.get('thr').setTargetAtTime(clamp(engine.throttle, 0, 1), t, 0.01);
      this.P.get('lim').setTargetAtTime(ratio(engine.rpm, engine.soft_limiter * .985, engine.limiter), t, 0.01);
    }
    dispose() { try { this.node && this.node.disconnect(); } catch (e) {} super.dispose(); }
  }

  // ---- sound list: real bike names (personal use) ----
  const eng = (limiter, inertia = .6) => ({ idle: 1200, limiter, soft_limiter: limiter * .985, limiter_ms: 0, inertia, torque: 300, engine_braking: 150 });
  const DT = { shiftTime: 40, damping: 14 };
  const gp = (id, name, sub, limiter, gain) => ({ name, sub, group: 'Superbike loops', Audio: LayerAudio, sounds: { dir: 'audio/gp/' + id + '/', gain }, engine: eng(limiter), drivetrain: DT });
  const gta = (id, name, sub, limiter, gain, inertia) => ({ name, sub, group: 'Rev sweeps', Audio: SweepAudio, sounds: { dir: 'audio/gta/' + id + '/', gain }, engine: eng(limiter, inertia), drivetrain: DT });

  Object.assign(PROFILES, {
    gp_r1m: gp('gp_r1m', 'Yamaha R1M', 'Cross-plane inline-4 · 16,000 rpm', 16000, BANK_GAIN.gp_r1m),
    gp_panigale_v4r: gp('gp_panigale_v4r', 'Ducati Panigale V4 R', 'V4 · 16,000 rpm', 16000, BANK_GAIN.gp_panigale_v4r),
    gp_cbr1000rrr: gp('gp_cbr1000rrr', 'Honda CBR1000RR-R SP', 'Inline-4 · 16,000 rpm', 16000, BANK_GAIN.gp_cbr1000rrr),
    gp_zx10rr: gp('gp_zx10rr', 'Kawasaki ZX-10RR', 'Inline-4 · 16,000 rpm', 16000, BANK_GAIN.gp_zx10rr),
    gp_m1000rr: gp('gp_m1000rr', 'BMW M1000RR', 'Inline-4 · 16,000 rpm', 16000, BANK_GAIN.gp_m1000rr),
    gp_rsv4: gp('gp_rsv4', 'Aprilia RSV4 1100', 'V4 · 15,000 rpm', 15000, BANK_GAIN.gp_rsv4),
    gp_r1_sbk22: gp('gp_r1_sbk22', 'Yamaha R1 (SBK)', 'Race R1 · pops and crackles', 14950, BANK_GAIN.gp_r1_sbk22),
    gta_r1: gta('gta_r1', 'Yamaha YZF-R1', 'Sweep · cross-plane inline-4', 14000, BANK_GAIN.gta_r1),
    gta_r1m_akra: gta('gta_r1m_akra', 'Yamaha R1M Akrapovič', 'Sweep · inline-4', 14000, BANK_GAIN.gta_r1m_akra),
    gta_r7: gta('gta_r7', 'Yamaha R7 SC Project', 'Sweep · parallel twin', 10500, BANK_GAIN.gta_r7),
    gta_mt09: gta('gta_mt09', 'Yamaha MT-09', 'Sweep · triple', 11000, BANK_GAIN.gta_mt09),
    gta_panigale_v4r: gta('gta_panigale_v4r', 'Ducati Panigale V4 R', 'Sweep · V4', 15500, BANK_GAIN.gta_panigale_v4r),
    gta_h2r: gta('gta_h2r', 'Kawasaki Ninja H2R', 'Sweep · supercharged inline-4', 14000, BANK_GAIN.gta_h2r),
    gta_zx10r_sc: gta('gta_zx10r_sc', 'Kawasaki ZX-10R SC Project', 'Sweep · inline-4', 14000, BANK_GAIN.gta_zx10r_sc),
    gta_balius: gta('gta_balius', 'Kawasaki Balius II', 'Sweep · 250cc inline-4', 19000, BANK_GAIN.gta_balius, .4),
    gta_s1000rr: gta('gta_s1000rr', 'BMW S1000RR', 'Sweep · inline-4', 14500, BANK_GAIN.gta_s1000rr),
    gta_s1000rr_akra: gta('gta_s1000rr_akra', 'BMW S1000RR Akrapovič', 'Sweep · inline-4', 14500, BANK_GAIN.gta_s1000rr_akra),
    gta_cbr_akra: gta('gta_cbr_akra', 'Honda CBR1000RR-R Akrapovič', 'Sweep · inline-4', 14500, BANK_GAIN.gta_cbr_akra),
    gta_gsxr1000: gta('gta_gsxr1000', 'Suzuki GSX-R1000', 'Sweep · inline-4', 13500, BANK_GAIN.gta_gsxr1000),
    gta_gsxr_yosh: gta('gta_gsxr_yosh', 'Suzuki GSX-R1000 Yoshimura', 'Sweep · inline-4', 13500, BANK_GAIN.gta_gsxr_yosh),
    gta_superduke: gta('gta_superduke', 'KTM 1290 Super Duke R', 'Sweep · V-twin', 10500, BANK_GAIN.gta_superduke, .8),
    gta_harley: gta('gta_harley', 'Harley-Davidson', 'Sweep · big V-twin', 6000, BANK_GAIN.gta_harley, 1),
    gta_raptor: gta('gta_raptor', 'Yamaha Raptor 700', 'Sweep · big single', 9000, BANK_GAIN.gta_raptor, .8),
    gta_dragbike: gta('gta_dragbike', 'Drag bike', 'Sweep · modified 4-stroke', 12000, BANK_GAIN.gta_dragbike),
    gta_4t_pack: gta('gta_4t_pack', '4-stroke single', 'Sweep · 4-stroke', 10000, BANK_GAIN.gta_4t_pack),
    gta_dirt2t: gta('gta_dirt2t', '2-stroke dirt bike', 'Sweep · 2-stroke', 11000, BANK_GAIN.gta_dirt2t, .4),
    gta_2t_best: gta('gta_2t_best', '2-stroke (best)', 'Sweep · 2-stroke', 11000, BANK_GAIN.gta_2t_best, .4),
    gta_2t_pack: gta('gta_2t_pack', '2-stroke (pack)', 'Sweep · 2-stroke', 11000, BANK_GAIN.gta_2t_pack, .4),
  });
  window.EREV.LayerAudio = LayerAudio; window.EREV.SweepAudio = SweepAudio;
})();
