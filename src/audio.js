/**
 * Procedural Web Audio synthesizer for colossal dread atmosphere.
 * Zero external audio files required.
 */
export class DreadAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.droneGain = null;
    this.beamGain = null;
    this.beamOsc = null;
    this.windGain = null;
    this.noiseBuf = null;
    this.heartbeatTimer = 0;
    this.initialized = false;
  }

  init() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume();
      }
      return;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.55;
    const limiter = this.ctx.createDynamicsCompressor(); // Many loud things can happen at once
    limiter.threshold.value = -16;
    limiter.ratio.value = 12;
    limiter.attack.value = 0.004;
    this.master.connect(limiter);
    limiter.connect(this.ctx.destination);

    // 1. Deep colossal ambient sub-drone (38Hz + 57Hz)
    this.droneGain = this.ctx.createGain();
    this.droneGain.gain.value = 0.14;
    const droneFilter = this.ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.value = 110;
    this.droneGain.connect(droneFilter);
    droneFilter.connect(this.master);

    for (const freq of [38, 57.2, 76.5]) {
      const osc = this.ctx.createOscillator();
      osc.type = freq === 38 ? 'sine' : 'sawtooth';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      g.gain.value = freq === 38 ? 0.55 : 0.16;
      osc.connect(g);
      g.connect(this.droneGain);
      osc.start();
    }

    // 2. Desolate valley wind (filtered noise buffer)
    const bufLen = this.ctx.sampleRate * 3;
    const noiseBuf = this.ctx.createBuffer(1, bufLen, this.ctx.sampleRate);
    this.noiseBuf = noiseBuf;
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < bufLen; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = noiseBuf;
    windSrc.loop = true;

    const windFilter = this.ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.value = 260;
    windFilter.Q.value = 1.6;

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.08;
    windSrc.connect(windFilter);
    windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    windSrc.start();

    // 3. Focus Beam proximity hum (swells when beam sweeps near player)
    this.beamOsc = this.ctx.createOscillator();
    this.beamOsc.type = 'sawtooth';
    this.beamOsc.frequency.value = 92;

    const beamFilter = this.ctx.createBiquadFilter();
    beamFilter.type = 'bandpass';
    beamFilter.frequency.value = 210;
    beamFilter.Q.value = 2.5;

    this.beamGain = this.ctx.createGain();
    this.beamGain.gain.value = 0.0;

    this.beamOsc.connect(beamFilter);
    beamFilter.connect(this.beamGain);
    this.beamGain.connect(this.master);
    this.beamOsc.start();

    // 4. The Arbiter up close: a rumble in the ground, the roar of the burning beam, and stone grinding as its spikes turn
    const noiseLayer = (type, frequency, q) => {
      const source = this.ctx.createBufferSource();
      source.buffer = noiseBuf;
      source.loop = true;
      const filter = this.ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = frequency;
      filter.Q.value = q;
      const gain = this.ctx.createGain();
      gain.gain.value = 0;
      source.connect(filter);
      filter.connect(gain);
      gain.connect(this.master);
      source.start(0, Math.random() * 2);
      return { filter, gain };
    };
    this.rumble = noiseLayer('lowpass', 62, 3);
    this.roar = noiseLayer('bandpass', 420, 0.8);
    this.grind = noiseLayer('bandpass', 190, 9);

    // Rock melting under the beam of a Fork: a thick rumble and a sizzle; bubbles and cracks are added in _melt
    this.lava = noiseLayer('lowpass', 130, 5);
    this.sizzle = noiseLayer('bandpass', 4300, 0.7);
    this.bubbleTimer = this.crackTimer = 0;

    // 5. Air rushing past in a fall: a roar in the ears, a rising hiss, and clothes that flap ever faster
    this.airRoar = noiseLayer('lowpass', 200, 0.7);
    this.airHiss = noiseLayer('bandpass', 900, 0.9);
    this.airFlap = noiseLayer('bandpass', 340, 1.2);
    const flapDepth = this.ctx.createGain();
    flapDepth.gain.value = 0;
    this.flapBeat = this.ctx.createOscillator();
    this.flapBeat.type = 'triangle';
    this.flapBeat.connect(flapDepth).connect(this.airFlap.gain.gain); // Swings the volume between 0 and twice its level
    this.flapBeat.start();
    this.flapDepth = flapDepth;

    this.groanTimer = 12;
    this.thunderTimer = 5;
    this.clapWait = 0;

    this.initialized = true;
  }

  playFootstep(intensity = 0.6) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(75 + Math.random() * 22, now);
    osc.frequency.exponentialRampToValueAtTime(30, now + 0.085);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.08 * intensity, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  // A climbing pick driven into rock: a deep thud, the crack of stone, a short ring of steel and falling grit
  playPick() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const pitch = 0.9 + Math.random() * 0.2;
    const fade = (volume, at, length) => {
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(volume, at);
      g.gain.exponentialRampToValueAtTime(0.0005, at + length);
      g.connect(this.master);
      return g;
    };
    for (const [type, from, to, volume, length] of [
      ['sine', 125, 38, 0.42, 0.24],
      ['triangle', 1750, 1690, 0.018, 0.2],
      ['triangle', 2890, 2800, 0.01, 0.13],
    ]) {
      const osc = this.ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(from * pitch, now);
      osc.frequency.exponentialRampToValueAtTime(to * pitch, now + length);
      osc.connect(fade(volume, now, length));
      osc.start(now);
      osc.stop(now + length + 0.01);
    }
    for (const [delay, frequency, volume, length] of [[0, 950, 0.3, 0.09], [0.09, 2600, 0.035, 0.28]]) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuf;
      const band = this.ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = frequency * pitch;
      band.Q.value = 0.8;
      noise.connect(band);
      band.connect(fade(volume, now + delay, length));
      noise.start(now + delay, Math.random() * 2, length + 0.01);
    }
  }

  playHeartbeat(intensity) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const offsets = [0, 0.16];
    offsets.forEach((offset, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(idx === 0 ? 58 : 48, now + offset);
      osc.frequency.exponentialRampToValueAtTime(26, now + offset + 0.14);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.24 * intensity * (idx === 0 ? 1 : 0.7), now + offset);
      g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.16);

      osc.connect(g);
      g.connect(this.master);
      osc.start(now + offset);
      osc.stop(now + offset + 0.18);
    });
  }

  // A hard landing, strength 0..1: a thud that gets deeper and longer, then a crunch, a groan of pain and ringing ears
  playFall(strength) {
    if (!this.initialized || !this.ctx) return;
    const { ctx } = this;
    const now = ctx.currentTime;
    const fade = (volume, at, length, attack = 0.004) => {
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0005, at);
      g.gain.linearRampToValueAtTime(volume, at + attack);
      g.gain.exponentialRampToValueAtTime(0.0005, at + length);
      g.connect(this.master);
      return g;
    };
    const tone = (type, from, to, volume, at, length, attack, through) => {
      const osc = ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(from, at);
      osc.frequency.exponentialRampToValueAtTime(to, at + length);
      const g = fade(volume, at, length, attack);
      if (through) osc.connect(through).connect(g); else osc.connect(g);
      osc.start(at);
      osc.stop(at + length + 0.02);
    };
    const burst = (type, frequency, volume, at, length) => {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuf;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = frequency;
      noise.connect(filter).connect(fade(volume, at, length));
      noise.start(at, Math.random() * 0.5);
      noise.stop(at + length + 0.02);
    };
    tone('sine', 130 - 50 * strength, 26, 0.18 + 0.75 * strength, now, 0.18 + 0.6 * strength);
    burst('lowpass', 420, 0.12 + 0.55 * strength, now, 0.12 + 0.3 * strength);
    if (strength > 0.3) { // About 33m
      for (const delay of [0.015, 0.05, 0.085]) burst('bandpass', 1300 + Math.random() * 1500, 0.5 * strength, now + delay, 0.035);
      const throat = ctx.createBiquadFilter();
      throat.type = 'lowpass';
      throat.frequency.value = 620;
      tone('sawtooth', 165, 88, 0.16 * strength, now + 0.12, 0.3 + 0.45 * strength, 0.05, throat);
    }
    if (strength > 0.55) { // About 105m
      tone('sine', 3900, 3820, 0.05 * strength, now + 0.05, 1 + 3 * strength, 0.15);
      for (const beat of [0.5, 0.72, 1.35, 1.57]) tone('sine', 62, 34, 0.45 * strength, now + beat, 0.2);
    }
  }

  /**
   * Colossal deep horn/groan when the Watcher's peripheral vision senses you
   * and it begins rotating its focus toward you!
   */
  playWatcherAlert() {
    if (!this.initialized || !this.ctx) return;
    this.playThunder(0.75, 0.7);
    const now = this.ctx.currentTime;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(160, now);
    filter.frequency.linearRampToValueAtTime(520, now + 0.6);
    filter.frequency.exponentialRampToValueAtTime(120, now + 2.4);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 0.35);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.6);

    filter.connect(g);
    g.connect(this.master);

    for (const freq of [52, 78, 104.5]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.linearRampToValueAtTime(freq * 0.88, now + 2.5);
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + 2.65);
    }
  }

  // The crown slams shut around the beam: the player is found
  playLock() {
    if (!this.initialized || !this.ctx) return;
    this.playThunder(0.7, 1);
    const now = this.ctx.currentTime;
    for (const [freq, level, length] of [[36, 0.6, 1.4], [147, 0.16, 0.9], [233, 0.12, 0.7], [391, 0.07, 0.5]]) {
      const osc = this.ctx.createOscillator();
      osc.type = freq < 100 ? 'sine' : 'square';
      osc.frequency.setValueAtTime(freq * 1.5, now);
      osc.frequency.exponentialRampToValueAtTime(freq, now + 0.07);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(level, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + length);
      osc.connect(g);
      g.connect(this.master);
      osc.start(now);
      osc.stop(now + length + 0.05);
    }
  }

  // level: loudness; crack: 0 for a far roll, 1 for a clap right overhead
  playThunder(level, crack) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime + 0.02;
    const length = 3.5 + Math.random() * 2.5;
    // Uneven rolls that die away, after the clap
    const curve = new Float32Array(64);
    let roll = 0.6;
    for (let i = 0; i < 64; i++) {
      const t = i / 63;
      roll += (Math.random() - roll) * 0.45;
      const clap = crack * Math.exp(-t * 26) * 0.85;
      curve[i] = level * (clap + Math.min(1, t * (6 + 40 * crack)) * roll * (1 - t) ** 1.7);
    }
    curve[0] = curve[63] = 0;
    for (const [type, from, to, gain] of [['lowpass', 170 + 1500 * crack * crack, 70, 3.2], ['bandpass', 95, 48, 5]]) {
      const source = this.ctx.createBufferSource();
      source.buffer = this.noiseBuf;
      source.loop = true;
      source.playbackRate.value = 0.55 + Math.random() * 0.2; // Lower and coarser than the wind
      const filter = this.ctx.createBiquadFilter();
      filter.type = type;
      filter.frequency.setValueAtTime(from, now);
      filter.frequency.exponentialRampToValueAtTime(to, now + length * 0.5);
      const boost = this.ctx.createGain();
      boost.gain.value = gain;
      const g = this.ctx.createGain();
      g.gain.value = 0;
      g.gain.setValueCurveAtTime(curve, now, length);
      source.connect(filter);
      filter.connect(boost);
      boost.connect(g);
      g.connect(this.master);
      source.start(now, Math.random() * 2);
      source.stop(now + length + 0.05);
    }
  }

  // Far away and slow, like something enormous shifting its weight
  playGroan(level) {
    const now = this.ctx.currentTime;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 150;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(level, now + 1.6);
    g.gain.exponentialRampToValueAtTime(0.001, now + 5.5);
    filter.connect(g);
    g.connect(this.master);
    const base = 30 + Math.random() * 9;
    for (const ratio of [1, 1.06, 2.02]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(base * ratio, now);
      osc.frequency.linearRampToValueAtTime(base * ratio * 1.2, now + 1.8);
      osc.frequency.linearRampToValueAtTime(base * ratio * 0.75, now + 5.5);
      osc.connect(filter);
      osc.start(now);
      osc.stop(now + 5.6);
    }
  }

  playCaught() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.45, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.8);
    g.connect(this.master);

    for (const freq of [44, 118, 237, 412]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.45, now + 1.7);
      osc.connect(g);
      osc.start(now);
      osc.stop(now + 1.85);
    }
  }

  playVictory() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.5);
    g.gain.exponentialRampToValueAtTime(0.001, now + 3.2);
    g.connect(this.master);

    for (const freq of [220, 277.18, 329.63, 440]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(g);
      osc.start(now);
      osc.stop(now + 3.3);
    }
  }

  playLaserCharge() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(980, now + 1.15);

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(1600, now + 1.15);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.14, now + 0.95);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.2);

    osc.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 1.22);
  }

  playLaserFire() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(65, now + 0.34);

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.36);

    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.38);
  }

  // One falling or rising tone; the lime towers are made of these
  _sweep({ type = 'square', from, to, time, gain, delay = 0, cutoff = 6000 }) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime + delay;
    const osc = this.ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(from, now);
    osc.frequency.exponentialRampToValueAtTime(to, now + time);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gain, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + time);
    osc.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + time + 0.02);
  }

  playBoltCharge(kind) {
    if (kind === 'hydra') for (let i = 0; i < 3; i++) this._sweep({ type: 'triangle', from: 170 + i * 60, to: 330 + i * 110, time: 0.34, gain: 0.16, delay: i * 0.33 });
    else if (kind === 'fork') for (const from of [70, 105]) this._sweep({ type: 'triangle', from, to: from * 7, time: 3.1, gain: 0.15 });
    else this._sweep({ type: 'sine', from: 300, to: 1250, time: 1.5, gain: 0.12 });
  }

  playBoltFire(kind, distance) {
    const gain = 0.24 / (1 + distance / 180);
    if (kind === 'hydra') this._sweep({ from: 900, to: 140, time: 0.17, gain, cutoff: 3200 });
    else if (kind === 'fork') this._sweep({ type: 'sawtooth', from: 210, to: 42, time: 0.8, gain: gain * 1.8, cutoff: 700 }); // The ground catches fire
    else this._sweep({ type: 'sawtooth', from: 190, to: 620, time: 0.7, gain, cutoff: 1500 });
  }

  // A miss, close by
  playBoltPass(distance) {
    this._sweep({ type: 'sawtooth', from: 760, to: 210, time: 0.22, gain: 0.2 / (1 + distance / 4), cutoff: 1800 });
  }

  playBoltImpact(distance, explodes = false) {
    if (explodes) {
      const gain = 0.5 / (1 + distance / 40);
      this._sweep({ type: 'sawtooth', from: 340, to: 38, time: 0.22, gain: gain * 0.6, cutoff: 1400 });
      this._sweep({ type: 'sine', from: 120, to: 30, time: 0.7, gain });
      return;
    }
    if (distance < 160) this._sweep({ type: 'triangle', from: 210, to: 45, time: 0.3, gain: 0.3 / (1 + distance / 18), cutoff: 900 });
  }

  // Higher and faster as the shard comes closer
  playHomingBeep(distance) {
    const near = Math.max(0, 1 - distance / 400);
    this._sweep({ type: 'sine', from: 720 + 700 * near, to: 700 + 680 * near, time: 0.08, gain: 0.07 + 0.09 * near });
  }

  playTowerDisabled() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 1.1);
    g.connect(this.master);

    for (const [startF, endF] of [
      [520, 130],
      [390, 98],
    ]) {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(startF, now);
      osc.frequency.exponentialRampToValueAtTime(endF, now + 1.0);
      osc.connect(g);
      osc.start(now);
      osc.stop(now + 1.12);
    }
  }

  // A bell with a long tail
  playMana() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    [[220, 0.16], [440, 0.12], [662, 0.09], [1108, 0.05], [1762, 0.03]].forEach(([freq, level], i) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(level, now + 0.02 + i * 0.05);
      g.gain.exponentialRampToValueAtTime(0.001, now + 2.6 - i * 0.35);
      osc.connect(g);
      g.connect(this.master);
      osc.start(now);
      osc.stop(now + 2.7);
    });
  }

  playSpeedBoost() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const notes = [330, 440, 659.25, 880];
    notes.forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      const t0 = now + idx * 0.055;
      osc.frequency.setValueAtTime(freq, t0);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t0);
      g.gain.linearRampToValueAtTime(0.14, t0 + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.42);
      osc.connect(g);
      g.connect(this.master);
      osc.start(t0);
      osc.stop(t0 + 0.45);
    });
  }

  playGrappleFire() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    // Pneumatic cable zip
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(620, now);
    osc.frequency.exponentialRampToValueAtTime(160, now + 0.14);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1200, now);
    filter.Q.value = 2.0;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.18, now + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(filter);
    filter.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.18);

    // Metallic piton latch clank
    const clank = this.ctx.createOscillator();
    clank.type = 'triangle';
    clank.frequency.setValueAtTime(1480, now + 0.045);
    clank.frequency.exponentialRampToValueAtTime(420, now + 0.14);
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.001, now + 0.045);
    cg.gain.linearRampToValueAtTime(0.20, now + 0.055);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    clank.connect(cg);
    cg.connect(this.master);
    clank.start(now + 0.045);
    clank.stop(now + 0.16);
  }

  // Rock breaking away and falling as rubble
  playHookSlip() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    for (const [delay, frequency, volume, length] of [[0.09, 420, 0.3, 0.16], [0.2, 1500, 0.07, 0.14], [0.33, 1100, 0.05, 0.16], [0.47, 1800, 0.03, 0.2]]) {
      const noise = this.ctx.createBufferSource();
      noise.buffer = this.noiseBuf;
      const band = this.ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = frequency * (0.9 + Math.random() * 0.2);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(volume, now + delay);
      g.gain.exponentialRampToValueAtTime(0.0005, now + delay + length);
      noise.connect(band);
      band.connect(g);
      g.connect(this.master);
      noise.start(now + delay, Math.random() * 2, length + 0.01);
    }
  }

  playGrappleRelease() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(380, now);
    osc.frequency.exponentialRampToValueAtTime(210, now + 0.08);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.12, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(g);
    g.connect(this.master);
    osc.start(now);
    osc.stop(now + 0.10);
  }

  // rush: 0..1, how fast the air goes past (player.airRush)
  setAirRush(rush) {
    const now = this.ctx.currentTime;
    const set = (param, value) => param.setTargetAtTime(value, now, 0.04);
    const gust = 1 + 0.18 * Math.sin(now * 5.3) + 0.12 * Math.sin(now * 12.1);
    set(this.airRoar.gain.gain, 0.85 * rush * gust);
    set(this.airRoar.filter.frequency, 180 + 620 * rush);
    set(this.airHiss.gain.gain, 0.5 * rush ** 1.6 * gust);
    set(this.airHiss.filter.frequency, 700 + 1900 * rush);
    set(this.airFlap.gain.gain, 0.32 * rush);
    set(this.flapDepth.gain, 0.32 * rush);
    set(this.flapBeat.frequency, 9 + 15 * rush);
  }

  // near: 0..1, how near the beam that melts the rock is
  _melt(dt, near) {
    const now = this.ctx.currentTime;
    // It heaves slowly and spits at random. The sizzle goes on for a moment while the rock cools
    const heave = 1 + 0.3 * Math.sin(now * 4.1) + 0.2 * Math.sin(now * 9.7);
    this.lava.gain.gain.setTargetAtTime(1.5 * near * heave, now, 0.06);
    this.lava.filter.frequency.setTargetAtTime(120 + 130 * near + 35 * Math.sin(now * 2.6), now, 0.06);
    this.sizzle.gain.gain.setTargetAtTime(0.15 * near ** 1.4 * (0.45 + Math.random()), now, near > 0 ? 0.03 : 0.5);
    if (near < 0.03) return;
    this.bubbleTimer -= dt;
    if (this.bubbleTimer <= 0) {
      this.bubbleTimer = 0.05 + Math.random() * 0.13;
      const from = 80 + 170 * Math.random() ** 2; // A bubble in something thick: low, its pitch rises until it bursts
      this._sweep({ type: 'triangle', from, to: from * (1.9 + Math.random()), time: 0.09 + Math.random() * 0.1, gain: 0.7 * near * (0.4 + Math.random() * 0.6) });
    }
    this.crackTimer -= dt;
    if (this.crackTimer <= 0) {
      this.crackTimer = 0.12 + Math.random() * 0.5;
      this._crack(near * (0.3 + Math.random() * 0.7));
    }
  }

  // Hot rock splitting
  _crack(volume) {
    const now = this.ctx.currentTime, length = 0.025 + Math.random() * 0.05;
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuf;
    const band = this.ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 900 + Math.random() * 1700;
    band.Q.value = 1.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.5 * volume, now);
    g.gain.exponentialRampToValueAtTime(0.0008, now + length);
    noise.connect(band).connect(g).connect(this.master);
    noise.start(now, Math.random() * 2, length + 0.01);
  }

  // sweep: 0..1, how near the beam of a Fork is (boltTowers.sweepNearness)
  update(dt, watcher, isPlaying, rush = 0, sweep = 0) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.setAirRush(isPlaying ? rush : 0);

    if (!isPlaying) {
      for (const g of [this.beamGain, this.lava.gain, this.sizzle.gain, this.rumble.gain, this.roar.gain, this.grind.gain]) g.gain.setTargetAtTime(0, now, 0.2);
      return;
    }

    // Swell beam hum as focus beam sweeps closer
    const prox = Math.max(0, 1 - watcher.beamDistToPlayer / 360);
    const targetBeamVol = (prox * prox) * (watcher.state === 'LOCKED' ? 0.35 : 0.2);
    this.beamGain.gain.setTargetAtTime(targetBeamVol, now, 0.1);
    this.beamOsc.frequency.setTargetAtTime(86 + prox * 65, now, 0.1);

    this._melt(dt, sweep);

    const { menace } = watcher;
    this.rumble.gain.gain.setTargetAtTime(menace * 6, now, 0.15);
    this.roar.gain.gain.setTargetAtTime(menace ** 3 * (watcher.state === 'LOCKED' ? 1.9 : 1.4), now, 0.12);
    this.roar.filter.frequency.setTargetAtTime(260 + 520 * menace, now, 0.2);
    const closeness = watcher.inReach ? 0.35 + 0.65 * Math.max(menace, watcher.exposure) : 0;
    this.grind.gain.gain.setTargetAtTime(watcher.crown.motion * closeness * 9, now, 0.1);
    this.grind.filter.frequency.setTargetAtTime(150 + 130 * watcher.crown.motion, now, 0.1);
    this.groanTimer -= dt;
    if (this.groanTimer <= 0) {
      this.groanTimer = 22 + Math.random() * 26;
      this.playGroan(watcher.inReach ? 0.2 : 0.08);
    }

    // Thunder rolls around the Arbiter all the time, and claps when the beam comes close
    this.clapWait = Math.max(0, this.clapWait - dt);
    if (menace > 0.45 && this.clapWait === 0) {
      this.clapWait = 5 + Math.random() * 3;
      this.playThunder(0.55 + 0.35 * menace, 0.5 + 0.5 * menace);
    }
    this.thunderTimer -= dt;
    if (this.thunderTimer <= 0) {
      this.thunderTimer = (watcher.inReach ? 8 : 18) + Math.random() * 12;
      this.playThunder(watcher.inReach ? 0.4 + 0.3 * menace : 0.2, 0.12 * Math.random());
    }

    // Heartbeat intensity based on exposure & danger state
    const dread = Math.max(
      watcher.exposure,
      watcher.state === 'TURNING' ? 0.72 : 0,
      watcher.state === 'LOCKED' ? 1.0 : 0,
      prox * 0.65,
      menace * 0.8
    );

    if (dread > 0.18) {
      const interval = 0.92 - dread * 0.52; // 0.9s calm -> 0.4s panic
      this.heartbeatTimer += dt;
      if (this.heartbeatTimer >= interval) {
        this.heartbeatTimer = 0;
        this.playHeartbeat(Math.min(1, dread * 1.1));
      }
    } else {
      this.heartbeatTimer = 0;
    }
  }
}
