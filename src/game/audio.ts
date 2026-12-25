import type { DinoSpecies } from './types';

export class PrimalAudio {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private windGain: GainNode | null = null;
  private muted = false;
  private unlocked = false;

  unlock(): void {
    if (this.unlocked) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
      this.noiseBuffer = this.createNoiseBuffer(this.ctx, 2.0);
      this.setupAmbience(this.ctx);
      this.unlocked = true;
    } catch {
      // Audio unavailable (headless / restricted policy)
    }
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.windGain && this.ctx) {
      this.windGain.gain.setTargetAtTime(m ? 0 : 0.032, this.ctx.currentTime, 0.1);
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  private createNoiseBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      // Soft pink-ish filtering
      last = (last + 0.06 * white) / 1.06;
      data[i] = last * 2.4;
    }
    return buffer;
  }

  private setupAmbience(ctx: AudioContext): void {
    if (!this.noiseBuffer) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 340;
    filter.Q.value = 0.65;

    const gain = ctx.createGain();
    gain.gain.value = this.muted ? 0 : 0.032;

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start();
    this.windGain = gain;
  }

  /** Heavy thud + optional wet mud squelch scaled by mass and distance */
  playFootstep(mass: number, mudSoftness: number, distance: number): void {
    if (this.muted || !this.ctx || !this.noiseBuffer) return;
    const atten = Math.max(0, 1 - distance / 52);
    if (atten < 0.04) return;
    const vol = Math.min(0.45, (0.08 + mass * 0.04) * atten * atten);
    const t = this.ctx.currentTime;
    const pitchJitter = 0.92 + Math.random() * 0.16;

    // Low ground thump
    const osc = this.ctx.createOscillator();
    const oscGain = this.ctx.createGain();
    osc.type = 'sine';
    const baseFreq = Math.max(32, (110 - mass * 8) * pitchJitter);
    osc.frequency.setValueAtTime(baseFreq, t);
    osc.frequency.exponentialRampToValueAtTime(22, t + 0.14 + Math.min(0.22, mass * 0.02));
    oscGain.gain.setValueAtTime(vol, t);
    oscGain.gain.exponentialRampToValueAtTime(0.001, t + 0.18 + Math.min(0.25, mass * 0.025));
    osc.connect(oscGain);
    oscGain.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.45);

    // Wet mud squelch burst
    if (mudSoftness > 0.35) {
      const n = this.ctx.createBufferSource();
      n.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(520 * pitchJitter, t);
      bp.frequency.exponentialRampToValueAtTime(190, t + 0.14);
      bp.Q.value = 1.8;
      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(vol * 0.55 * mudSoftness, t);
      ng.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      n.connect(bp);
      bp.connect(ng);
      ng.connect(this.ctx.destination);
      n.start(t, Math.random() * 1.2, 0.18);
    }
  }

  playSpearSwing(heavy: boolean): void {
    if (this.muted || !this.ctx || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(heavy ? 320 : 620, t);
    filter.frequency.exponentialRampToValueAtTime(heavy ? 110 : 190, t + (heavy ? 0.28 : 0.16));
    filter.Q.value = 1.2;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(heavy ? 0.28 : 0.18, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + (heavy ? 0.3 : 0.18));
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.ctx.destination);
    src.start(t, Math.random(), 0.32);
  }

  playHitImpact(crit: boolean): void {
    if (this.muted || !this.ctx || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const jitter = 0.94 + Math.random() * 0.12;

    const osc = this.ctx.createOscillator();
    osc.type = crit ? 'sawtooth' : 'triangle';
    osc.frequency.setValueAtTime((crit ? 190 : 145) * jitter, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + (crit ? 0.19 : 0.11));

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = crit ? 900 : 520;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(crit ? 0.34 : 0.22, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (crit ? 0.22 : 0.13));

    osc.connect(lp);
    lp.connect(g);
    g.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.24);
  }

  playPlayerHurt(): void {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.22);
    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 420;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.28, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.25);
    osc.connect(lp);
    lp.connect(g);
    g.connect(this.ctx.destination);
    osc.start(t);
    osc.stop(t + 0.26);
  }

  playDinoCall(species: DinoSpecies, distance: number): void {
    if (this.muted || !this.ctx || !this.noiseBuffer) return;
    const atten = Math.max(0, 1 - distance / 75);
    if (atten < 0.08) return;
    const t = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    if (species === 'trex') {
      // Deep resonant bellow + breath rasp
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(92, t);
      osc.frequency.linearRampToValueAtTime(124, t + 0.18);
      osc.frequency.exponentialRampToValueAtTime(44, t + 0.85);
      filter.type = 'lowpass';
      filter.frequency.value = 380;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.32 * atten, t + 0.12);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.92);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.95);
    } else if (species === 'velociraptor') {
      // Sharp hissing shriek
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(620, t);
      osc.frequency.exponentialRampToValueAtTime(980, t + 0.09);
      osc.frequency.exponentialRampToValueAtTime(340, t + 0.34);
      filter.type = 'bandpass';
      filter.frequency.value = 1100;
      filter.Q.value = 2.5;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.18 * atten, t + 0.05);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.36);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.38);
    } else if (species === 'triceratops') {
      // Low nasal snort
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(125, t);
      osc.frequency.exponentialRampToValueAtTime(68, t + 0.42);
      filter.type = 'lowpass';
      filter.frequency.value = 280;
      gain.gain.setValueAtTime(0.24 * atten, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.46);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.48);
    } else if (species === 'brachiosaurus') {
      // Distant booming brassy horn call
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(76, t);
      osc.frequency.linearRampToValueAtTime(102, t + 0.45);
      osc.frequency.exponentialRampToValueAtTime(56, t + 1.35);
      filter.type = 'lowpass';
      filter.frequency.value = 260;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.22 * atten, t + 0.3);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 1.4);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 1.45);
    } else {
      // Parasaurolophus hollow crest trumpet
      osc.type = 'sine';
      osc.frequency.setValueAtTime(240, t);
      osc.frequency.linearRampToValueAtTime(340, t + 0.25);
      osc.frequency.exponentialRampToValueAtTime(200, t + 0.65);
      filter.type = 'bandpass';
      filter.frequency.value = 480;
      gain.gain.setValueAtTime(0.001, t);
      gain.gain.linearRampToValueAtTime(0.16 * atten, t + 0.14);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.7);
      osc.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      osc.start(t);
      osc.stop(t + 0.72);
    }
  }

  playDodge(): void {
    if (this.muted || !this.ctx || !this.noiseBuffer) return;
    const t = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const bp = this.ctx.createBiquadFilter();
    bp.type = 'lowpass';
    bp.frequency.setValueAtTime(480, t);
    bp.frequency.exponentialRampToValueAtTime(120, t + 0.2);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.16, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.ctx.destination);
    src.start(t, Math.random(), 0.24);
  }

  playHeal(): void {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime;
    [392, 523.25, 659.25].forEach((freq, i) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t + i * 0.06);
      g.gain.linearRampToValueAtTime(0.12, t + i * 0.06 + 0.04);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.06 + 0.36);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(t + i * 0.06);
      osc.stop(t + i * 0.06 + 0.38);
    });
  }

  playVictory(): void {
    if (this.muted || !this.ctx) return;
    const t = this.ctx.currentTime;
    [293.66, 369.99, 440, 587.33].forEach((freq, i) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, t + i * 0.11);
      g.gain.linearRampToValueAtTime(0.16, t + i * 0.11 + 0.05);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.11 + 0.9);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(t + i * 0.11);
      osc.stop(t + i * 0.11 + 0.95);
    });
  }

  dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
