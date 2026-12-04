export type AmbientNoiseType = 'none' | 'brown' | 'pink' | 'white' | 'campfire' | 'rain';

interface ActiveSession {
  layerGain: GainNode;
  cleanup: () => void;
  timerId: number | null;
  disposed: boolean;
}

const LOOP_SECONDS = 6;
const CROSSFADE_SAMPLES = 2048;

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function crossfadeLoop(channel: Float32Array): void {
  const len = channel.length;
  const fade = Math.min(CROSSFADE_SAMPLES, Math.floor(len / 4));
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    const endIdx = len - fade + i;
    channel[i] = channel[i] * t + channel[endIdx] * (1 - t);
  }
}

function createBrownNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * LOOP_SECONDS);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let last = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      data[i] = Math.max(-1, Math.min(1, last * 3.2));
    }
    crossfadeLoop(data);
  }

  return buffer;
}

function createPinkNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * LOOP_SECONDS);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;

    // Pre-warm filter state before writing samples
    for (let i = 0; i < 256; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      b6 = white * 0.115926;
    }

    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
      b6 = white * 0.115926;
      data[i] = Math.max(-1, Math.min(1, pink * 0.11));
    }
    crossfadeLoop(data);
  }

  return buffer;
}

function createWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * LOOP_SECONDS);
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * 0.24;
    }
  }

  return buffer;
}

function createShortBurstBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const length = Math.max(64, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

export class AmbientAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private activeSession: ActiveSession | null = null;
  private currentType: AmbientNoiseType = 'none';
  private currentVolume = 0.4;
  private opCounter = 0;
  private isDisposed = false;

  private brownBuffer: AudioBuffer | null = null;
  private pinkBuffer: AudioBuffer | null = null;
  private whiteBuffer: AudioBuffer | null = null;
  private burstBuffer: AudioBuffer | null = null;

  private ensureContext(): { ctx: AudioContext; masterGain: GainNode } {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.currentVolume, this.ctx.currentTime);
      this.masterGain.connect(this.ctx.destination);
    }
    return { ctx: this.ctx, masterGain: this.masterGain! };
  }

  private getBrownBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.brownBuffer || this.brownBuffer.sampleRate !== ctx.sampleRate) {
      this.brownBuffer = createBrownNoiseBuffer(ctx);
    }
    return this.brownBuffer;
  }

  private getPinkBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.pinkBuffer || this.pinkBuffer.sampleRate !== ctx.sampleRate) {
      this.pinkBuffer = createPinkNoiseBuffer(ctx);
    }
    return this.pinkBuffer;
  }

  private getWhiteBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.whiteBuffer || this.whiteBuffer.sampleRate !== ctx.sampleRate) {
      this.whiteBuffer = createWhiteNoiseBuffer(ctx);
    }
    return this.whiteBuffer;
  }

  private getBurstBuffer(ctx: AudioContext): AudioBuffer {
    if (!this.burstBuffer || this.burstBuffer.sampleRate !== ctx.sampleRate) {
      this.burstBuffer = createShortBurstBuffer(ctx, 0.08);
    }
    return this.burstBuffer;
  }

  private fadeOutAndDestroy(session: ActiveSession, fadeSec = 0.1): void {
    if (session.disposed) return;
    session.disposed = true;

    if (session.timerId !== null) {
      window.clearTimeout(session.timerId);
      session.timerId = null;
    }

    const ctx = this.ctx;
    if (!ctx) {
      session.cleanup();
      return;
    }

    const now = ctx.currentTime;
    try {
      session.layerGain.gain.cancelScheduledValues(now);
      session.layerGain.gain.setValueAtTime(session.layerGain.gain.value, now);
      session.layerGain.gain.linearRampToValueAtTime(0, now + fadeSec);
    } catch {
      // Silencioso si el contexto ya está cerrado
    }

    window.setTimeout(() => {
      session.cleanup();
    }, Math.ceil(fadeSec * 1000) + 30);
  }

  private buildSession(
    type: Exclude<AmbientNoiseType, 'none'>,
    ctx: AudioContext,
    masterGain: GainNode,
  ): ActiveSession {
    const layerGain = ctx.createGain();
    const now = ctx.currentTime;
    layerGain.gain.setValueAtTime(0, now);
    layerGain.gain.linearRampToValueAtTime(1, now + 0.18);
    layerGain.connect(masterGain);

    const sources: AudioScheduledSourceNode[] = [];
    const nodes: AudioNode[] = [layerGain];

    const session: ActiveSession = {
      layerGain,
      timerId: null,
      disposed: false,
      cleanup: () => {
        if (session.timerId !== null) {
          window.clearTimeout(session.timerId);
          session.timerId = null;
        }
        for (const src of sources) {
          try {
            src.stop();
          } catch {
            // Ya detenido
          }
          try {
            src.disconnect();
          } catch {
            // Ignorar
          }
        }
        for (const node of nodes) {
          try {
            node.disconnect();
          } catch {
            // Ignorar
          }
        }
      },
    };

    const createLoopSource = (buffer: AudioBuffer): AudioBufferSourceNode => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.start(now);
      sources.push(src);
      return src;
    };

    if (type === 'brown') {
      const src = createLoopSource(this.getBrownBuffer(ctx));
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(900, now);
      lp.Q.setValueAtTime(0.7, now);

      src.connect(lp);
      lp.connect(layerGain);
      nodes.push(lp);
    } else if (type === 'pink') {
      const src = createLoopSource(this.getPinkBuffer(ctx));
      src.connect(layerGain);
    } else if (type === 'white') {
      const src = createLoopSource(this.getWhiteBuffer(ctx));
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(10000, now);
      lp.Q.setValueAtTime(0.5, now);

      src.connect(lp);
      lp.connect(layerGain);
      nodes.push(lp);
    } else if (type === 'rain') {
      // Capa principal de lluvia constante (~1100Hz)
      const rainSrc = createLoopSource(this.getPinkBuffer(ctx));
      const rainBp = ctx.createBiquadFilter();
      rainBp.type = 'bandpass';
      rainBp.frequency.setValueAtTime(1100, now);
      rainBp.Q.setValueAtTime(0.6, now);

      const rainGain = ctx.createGain();
      rainGain.gain.setValueAtTime(0.72, now);

      rainSrc.connect(rainBp);
      rainBp.connect(rainGain);
      rainGain.connect(layerGain);
      nodes.push(rainBp, rainGain);

      // Cuerpo grave de lluvia (~180Hz)
      const bodySrc = createLoopSource(this.getBrownBuffer(ctx));
      const bodyLp = ctx.createBiquadFilter();
      bodyLp.type = 'lowpass';
      bodyLp.frequency.setValueAtTime(180, now);
      bodyLp.Q.setValueAtTime(0.7, now);

      const bodyGain = ctx.createGain();
      bodyGain.gain.setValueAtTime(0.45, now);

      bodySrc.connect(bodyLp);
      bodyLp.connect(bodyGain);
      bodyGain.connect(layerGain);
      nodes.push(bodyLp, bodyGain);

      // Textura sutil de gotas aleatorias
      const scheduleDroplet = () => {
        if (session.disposed || this.isDisposed) return;

        const t = ctx.currentTime;
        const burst = ctx.createBufferSource();
        burst.buffer = this.getBurstBuffer(ctx);

        const dropFilter = ctx.createBiquadFilter();
        dropFilter.type = 'bandpass';
        dropFilter.frequency.setValueAtTime(1500 + Math.random() * 2600, t);
        dropFilter.Q.setValueAtTime(3.5 + Math.random() * 4.5, t);

        const dropGain = ctx.createGain();
        const peak = 0.025 + Math.random() * 0.045;
        const dur = 0.028 + Math.random() * 0.038;
        dropGain.gain.setValueAtTime(0.0001, t);
        dropGain.gain.linearRampToValueAtTime(peak, t + 0.004);
        dropGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime((Math.random() * 2 - 1) * 0.75, t);

        burst.connect(dropFilter);
        dropFilter.connect(dropGain);
        dropGain.connect(panner);
        panner.connect(layerGain);

        burst.onended = () => {
          burst.disconnect();
          dropFilter.disconnect();
          dropGain.disconnect();
          panner.disconnect();
        };

        burst.start(t);
        burst.stop(t + dur + 0.01);

        const nextDelay = 65 + Math.random() * 190;
        session.timerId = window.setTimeout(scheduleDroplet, nextDelay);
      };

      session.timerId = window.setTimeout(scheduleDroplet, 90);
    } else if (type === 'campfire') {
      // Lecho cálido grave (~240Hz)
      const bedSrc = createLoopSource(this.getBrownBuffer(ctx));
      const bedLp = ctx.createBiquadFilter();
      bedLp.type = 'lowpass';
      bedLp.frequency.setValueAtTime(240, now);
      bedLp.Q.setValueAtTime(0.8, now);

      const bedGain = ctx.createGain();
      bedGain.gain.setValueAtTime(0.88, now);

      // Respiración sutil del fuego
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.setValueAtTime(0.22, now);
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.setValueAtTime(0.12, now);
      lfo.connect(lfoDepth);
      lfoDepth.connect(bedGain.gain);
      lfo.start(now);
      sources.push(lfo);

      bedSrc.connect(bedLp);
      bedLp.connect(bedGain);
      bedGain.connect(layerGain);
      nodes.push(bedLp, bedGain, lfoDepth);

      // Chispazos y crujidos aleatorios (2kHz - 4.5kHz)
      const scheduleCrackle = () => {
        if (session.disposed || this.isDisposed) return;

        const t = ctx.currentTime;
        const burst = ctx.createBufferSource();
        burst.buffer = this.getBurstBuffer(ctx);

        const crackleFilter = ctx.createBiquadFilter();
        crackleFilter.type = Math.random() > 0.35 ? 'bandpass' : 'highpass';
        crackleFilter.frequency.setValueAtTime(2000 + Math.random() * 2500, t);
        crackleFilter.Q.setValueAtTime(1.6 + Math.random() * 2.8, t);

        const crackleGain = ctx.createGain();
        const peak = 0.06 + Math.random() * 0.14;
        const dur = 0.014 + Math.random() * 0.03;
        crackleGain.gain.setValueAtTime(0.0001, t);
        crackleGain.gain.linearRampToValueAtTime(peak, t + 0.002);
        crackleGain.gain.exponentialRampToValueAtTime(0.0001, t + dur);

        const panner = ctx.createStereoPanner();
        panner.pan.setValueAtTime((Math.random() * 2 - 1) * 0.65, t);

        burst.connect(crackleFilter);
        crackleFilter.connect(crackleGain);
        crackleGain.connect(panner);
        panner.connect(layerGain);

        burst.onended = () => {
          burst.disconnect();
          crackleFilter.disconnect();
          crackleGain.disconnect();
          panner.disconnect();
        };

        burst.start(t);
        burst.stop(t + dur + 0.01);

        const nextDelay = Math.random() < 0.28 ? 45 + Math.random() * 95 : 160 + Math.random() * 520;
        session.timerId = window.setTimeout(scheduleCrackle, nextDelay);
      };

      session.timerId = window.setTimeout(scheduleCrackle, 110);
    }

    return session;
  }

  async play(type: AmbientNoiseType, volume: number): Promise<void> {
    if (this.isDisposed) return;

    const opId = ++this.opCounter;
    const clampedVol = clamp01(volume);
    this.currentVolume = clampedVol;

    if (type === 'none') {
      this.stop();
      return;
    }

    const { ctx, masterGain } = this.ensureContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Silencioso si el navegador bloquea autoplay
      }
    }

    if (this.isDisposed || opId !== this.opCounter) return;

    this.setVolume(clampedVol);

    if (this.currentType === type && this.activeSession && !this.activeSession.disposed) {
      return;
    }

    if (this.activeSession) {
      this.fadeOutAndDestroy(this.activeSession, 0.09);
      this.activeSession = null;
    }

    this.currentType = type;
    this.activeSession = this.buildSession(type, ctx, masterGain);
  }

  setVolume(volume: number): void {
    const clamped = clamp01(volume);
    this.currentVolume = clamped;
    if (!this.ctx || !this.masterGain || this.isDisposed) return;

    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(clamped, now, 0.025);
  }

  stop(): void {
    this.opCounter++;
    this.currentType = 'none';
    if (this.activeSession) {
      this.fadeOutAndDestroy(this.activeSession, 0.12);
      this.activeSession = null;
    }
  }

  dispose(): void {
    this.isDisposed = true;
    this.opCounter++;
    this.currentType = 'none';

    if (this.activeSession) {
      const session = this.activeSession;
      this.activeSession = null;
      session.disposed = true;
      session.cleanup();
    }

    if (this.masterGain) {
      try {
        this.masterGain.disconnect();
      } catch {
        // Ignorar
      }
      this.masterGain = null;
    }

    if (this.ctx) {
      const ctx = this.ctx;
      this.ctx = null;
      void ctx.close().catch(() => {});
    }

    this.brownBuffer = null;
    this.pinkBuffer = null;
    this.whiteBuffer = null;
    this.burstBuffer = null;
  }
}
