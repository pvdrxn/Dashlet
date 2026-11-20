export type AmbientNoiseType = 'off' | 'brown' | 'pink';

export interface AmbientNoiseState {
  type: AmbientNoiseType;
  volume: number;
}

const VOLUME_STORAGE_KEY = 'dashlet-ambient-volume';
const BUFFER_SECONDS = 5;

function readStoredVolume(): number {
  try {
    const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw != null) {
      const parsed = Number(raw);
      if (!Number.isNaN(parsed)) return Math.min(1, Math.max(0, parsed));
    }
  } catch {
    // Fallback
  }
  return 0.45;
}

let currentType: AmbientNoiseType = 'off';
let currentVolume = readStoredVolume();
let snapshot: AmbientNoiseState = { type: currentType, volume: currentVolume };

let ctx: AudioContext | null = null;
let sourceNode: AudioBufferSourceNode | null = null;
let filterNode: BiquadFilterNode | null = null;
let gainNode: GainNode | null = null;
let stopTimeout: ReturnType<typeof setTimeout> | null = null;

const bufferCache = new Map<'brown' | 'pink', AudioBuffer>();
const listeners = new Set<() => void>();

function notify(): void {
  snapshot = { type: currentType, volume: currentVolume };
  for (const listener of listeners) {
    listener();
  }
}

function ensureContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return null;
  if (!ctx) {
    ctx = new AudioCtor();
  }
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }
  return ctx;
}

function createNoiseBuffer(audioCtx: AudioContext, kind: 'brown' | 'pink'): AudioBuffer {
  const cached = bufferCache.get(kind);
  if (cached && cached.sampleRate === audioCtx.sampleRate) {
    return cached;
  }

  const length = Math.floor(audioCtx.sampleRate * BUFFER_SECONDS);
  const buffer = audioCtx.createBuffer(2, length, audioCtx.sampleRate);
  const fadeSamples = Math.floor(audioCtx.sampleRate * 0.05);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    if (kind === 'brown') {
      let lastOut = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        lastOut = (lastOut + 0.02 * white) / 1.02;
        data[i] = Math.max(-1, Math.min(1, lastOut * 3.2));
      }
    } else {
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      let b3 = 0;
      let b4 = 0;
      let b5 = 0;
      let b6 = 0;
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
        data[i] = Math.max(-1, Math.min(1, pink * 0.09));
      }
    }

    // Crossfade suave en bordes del loop para evitar clics
    for (let i = 0; i < fadeSamples; i++) {
      const w = i / fadeSamples;
      const tailIdx = length - fadeSamples + i;
      const blended = data[i] * w + data[tailIdx] * (1 - w);
      data[i] = blended;
      data[tailIdx] = blended;
    }
  }

  bufferCache.set(kind, buffer);
  return buffer;
}

function teardownGraph(immediate = false): void {
  if (stopTimeout) {
    clearTimeout(stopTimeout);
    stopTimeout = null;
  }

  const prevSource = sourceNode;
  const prevFilter = filterNode;
  const prevGain = gainNode;
  sourceNode = null;
  filterNode = null;
  gainNode = null;

  if (!prevSource) return;

  const disconnectAll = () => {
    try {
      prevSource.stop();
    } catch {
      // Ya detenido
    }
    try {
      prevSource.disconnect();
      prevFilter?.disconnect();
      prevGain?.disconnect();
    } catch {
      // Ignorar
    }
  };

  if (immediate || !ctx || !prevGain) {
    disconnectAll();
    return;
  }

  try {
    prevGain.gain.setTargetAtTime(0, ctx.currentTime, 0.025);
  } catch {
    disconnectAll();
    return;
  }
  stopTimeout = setTimeout(disconnectAll, 100);
}

export function setAmbientNoise(type: AmbientNoiseType, volume?: number): void {
  if (typeof volume === 'number' && !Number.isNaN(volume)) {
    currentVolume = Math.min(1, Math.max(0, volume));
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(currentVolume));
    } catch {
      // Ignorar
    }
  }

  if (type === 'off') {
    currentType = 'off';
    teardownGraph(false);
    notify();
    return;
  }

  const audioCtx = ensureContext();
  if (!audioCtx) {
    currentType = 'off';
    notify();
    return;
  }

  if (currentType === type && sourceNode && gainNode) {
    gainNode.gain.setTargetAtTime(currentVolume * 0.35, audioCtx.currentTime, 0.04);
    notify();
    return;
  }

  teardownGraph(true);

  const source = audioCtx.createBufferSource();
  source.buffer = createNoiseBuffer(audioCtx, type);
  source.loop = true;

  const filter = audioCtx.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = type === 'brown' ? 700 : 2200;

  const gain = audioCtx.createGain();
  gain.gain.setValueAtTime(0.0001, audioCtx.currentTime);
  gain.gain.setTargetAtTime(currentVolume * 0.35, audioCtx.currentTime, 0.06);

  source.connect(filter);
  filter.connect(gain);
  gain.connect(audioCtx.destination);
  source.start();

  sourceNode = source;
  filterNode = filter;
  gainNode = gain;
  currentType = type;
  notify();
}

export function setAmbientVolume(volume: number): void {
  const clamped = Math.min(1, Math.max(0, volume));
  currentVolume = clamped;
  try {
    localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
  } catch {
    // Ignorar
  }
  if (ctx && gainNode && currentType !== 'off') {
    gainNode.gain.setTargetAtTime(clamped * 0.35, ctx.currentTime, 0.04);
  }
  notify();
}

export function stopAmbientNoise(): void {
  setAmbientNoise('off');
}

export function getAmbientState(): AmbientNoiseState {
  return snapshot;
}

export function subscribeAmbientState(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}
