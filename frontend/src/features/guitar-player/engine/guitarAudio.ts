import { Sampler, Soundfont } from 'smplr';
import type { StrumAction } from '@/types/song';

export type GuitarTone = 'acoustic_guitar_steel' | 'electric_guitar_jazz';

export const GUITAR_TONE_OPTIONS: Array<{ id: GuitarTone; label: string; hint: string }> = [
  {
    id: 'acoustic_guitar_steel',
    label: 'Dây sắt',
    hint: 'Sample thu âm guitar acoustic dây sắt thật (offline, mộc & sạch)',
  },
  {
    id: 'electric_guitar_jazz',
    label: 'Jazz ấm',
    hint: 'Guitar thùng rỗng tròn tiếng, siêu êm (thay cho nilon — hợp Ballad / Chill)',
  },
];

export interface StepDynamicsContext {
  stepIndex: number;
  totalSteps: number;
  beatsPerBar: number;
  /** Tổ hợp dây thật (1..6) cho cú móc/chập `P` để không làm mất dây bass */
  strings?: number[];
}

type StopNoteFn = (time?: number) => void;
type PlayableInstrument = Sampler | Soundfont;

/**
 * 35 nốt thu âm thật của đàn Acoustic Dây Sắt từ E2 (MIDI 40) đến D5 (MIDI 74)
 * lưu trực tiếp tại frontend/public/samples/guitar-acoustic/
 */
const ACOUSTIC_MIN_MIDI = 40;
const ACOUSTIC_MAX_MIDI = 74;
const ACOUSTIC_NOTE_FILES = [
  'E2', 'F2', 'Fs2', 'G2', 'Gs2', 'A2', 'As2', 'B2',
  'C3', 'Cs3', 'D3', 'Ds3', 'E3', 'F3', 'Fs3', 'G3', 'Gs3', 'A3', 'As3', 'B3',
  'C4', 'Cs4', 'D4', 'Ds4', 'E4', 'F4', 'Fs4', 'G4', 'Gs4', 'A4', 'As4', 'B4',
  'C5', 'Cs5', 'D5',
] as const;

function buildLocalAcousticBuffers(): Record<number, string> {
  const buffers: Record<number, string> = {};
  ACOUSTIC_NOTE_FILES.forEach((name, idx) => {
    buffers[ACOUSTIC_MIN_MIDI + idx] = `/samples/guitar-acoustic/${name}.mp3`;
  });
  return buffers;
}

/**
 * Engine phát tiếng Guitar sạch chuẩn phòng thu:
 * - Dây sắt: Nạp trực tiếp 35 file .mp3 thu âm guitar acoustic thật bằng smplr Sampler (0% pitch-shift từ E2..D5)
 * - Jazz ấm: Soundfont MusyngKite electric_guitar_jazz mượt êm
 * - Đơn âm vật lý 6 dây (mỗi dây chỉ ngân 1 nốt/thời điểm -> sạch tuyệt đối khi quạt nhanh)
 * - EQ tối ưu riêng cho từng đàn + Stereo Room Reverb lọc âm cao chống xì
 */
export class GuitarAudioEngine {
  private ctx: AudioContext | null = null;
  private guitarBus: GainNode | null = null;
  private bodyWarmthFilter: BiquadFilterNode | null = null;
  private deHarshFilter: BiquadFilterNode | null = null;
  private smoothHighsFilter: BiquadFilterNode | null = null;
  private wetReverbGain: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private instruments = new Map<GuitarTone, PlayableInstrument>();
  private loadingPromises = new Map<GuitarTone, Promise<PlayableInstrument | null>>();
  private currentTone: GuitarTone = 'acoustic_guitar_steel';
  private volume = 0.85; // 0..1
  private noiseBuffer: AudioBuffer | null = null;

  /** Hàm stop riêng cho từng dây 6 -> 1 (index 0..5) để mô phỏng vật lý 6 dây thật */
  private activeStringStops: Array<StopNoteFn | null> = [null, null, null, null, null, null];

  public getContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.initAudioGraph(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  private initAudioGraph(ctx: AudioContext): void {
    const input = ctx.createGain();
    input.gain.value = 0.78;

    // 1. Cắt siêu trầm < 75Hz gây đục nền
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'highpass';
    highpass.frequency.value = 75;
    highpass.Q.value = 0.7;

    // 2. Độ ấm mộc tự nhiên của thùng gỗ
    const bodyWarmth = ctx.createBiquadFilter();
    bodyWarmth.type = 'lowshelf';
    bodyWarmth.frequency.value = 175;
    bodyWarmth.gain.value = 1.6;

    // 3. Làm dịu nhẹ dải gắt (sẽ tự chỉnh theo Dây sắt vs Jazz ấm)
    const deHarsh = ctx.createBiquadFilter();
    deHarsh.type = 'peaking';
    deHarsh.frequency.value = 3100;
    deHarsh.Q.value = 1.0;
    deHarsh.gain.value = -1.8;

    // 4. Low-pass mềm giữ không khí acoustic tự nhiên
    const smoothHighs = ctx.createBiquadFilter();
    smoothHighs.type = 'lowpass';
    smoothHighs.frequency.value = 7200;
    smoothHighs.Q.value = 0.55;

    // 5. Stereo Room Reverb sạch (có LPF 2.4kHz chống tiếng xì)
    const convolver = ctx.createConvolver();
    convolver.buffer = this.createCleanRoomImpulse(ctx, 1.1, 3.1);

    const reverbDamp = ctx.createBiquadFilter();
    reverbDamp.type = 'lowpass';
    reverbDamp.frequency.value = 2400;

    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.92;

    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.16;

    // 6. Soft Compressor bảo vệ đỉnh âm thanh sạch trong
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -12;
    compressor.knee.value = 20;
    compressor.ratio.value = 2.0;
    compressor.attack.value = 0.01;
    compressor.release.value = 0.15;

    const master = ctx.createGain();
    master.gain.value = this.volume;

    input.connect(highpass);
    highpass.connect(bodyWarmth);
    bodyWarmth.connect(deHarsh);
    deHarsh.connect(smoothHighs);

    smoothHighs.connect(dryGain);
    smoothHighs.connect(convolver);
    convolver.connect(reverbDamp);
    reverbDamp.connect(wetGain);

    dryGain.connect(compressor);
    wetGain.connect(compressor);
    compressor.connect(master);
    master.connect(ctx.destination);

    this.guitarBus = input;
    this.bodyWarmthFilter = bodyWarmth;
    this.deHarshFilter = deHarsh;
    this.smoothHighsFilter = smoothHighs;
    this.wetReverbGain = wetGain;
    this.masterGain = master;
    this.applyToneEq(this.currentTone);
  }

  private applyToneEq(tone: GuitarTone): void {
    if (
      !this.ctx ||
      !this.bodyWarmthFilter ||
      !this.deHarshFilter ||
      !this.smoothHighsFilter ||
      !this.wetReverbGain
    ) {
      return;
    }
    const now = this.ctx.currentTime;
    if (tone === 'electric_guitar_jazz') {
      this.bodyWarmthFilter.frequency.setTargetAtTime(175, now, 0.03);
      this.bodyWarmthFilter.gain.setTargetAtTime(1.6, now, 0.03);
      this.deHarshFilter.frequency.setTargetAtTime(3000, now, 0.03);
      this.deHarshFilter.gain.setTargetAtTime(-2.2, now, 0.03);
      this.smoothHighsFilter.frequency.setTargetAtTime(3500, now, 0.03);
      this.wetReverbGain.gain.setTargetAtTime(0.14, now, 0.03);
    } else {
      // Chất âm Dây sắt Close-Mic Indie / Lo-fi ấm mộc (kiểu "Anh Đếch Cần Gì Nhiều Ngoài Em"):
      // Ấm gần micro (200Hz), cắt tiếng móng sắt gắt (2.7kHz), đóng LPF tròn tiếng (3.2kHz) và khô gọn ít vang
      this.bodyWarmthFilter.frequency.setTargetAtTime(200, now, 0.03);
      this.bodyWarmthFilter.gain.setTargetAtTime(3.2, now, 0.03);
      this.deHarshFilter.frequency.setTargetAtTime(2700, now, 0.03);
      this.deHarshFilter.gain.setTargetAtTime(-3.8, now, 0.03);
      this.smoothHighsFilter.frequency.setTargetAtTime(3250, now, 0.03);
      this.wetReverbGain.gain.setTargetAtTime(0.06, now, 0.03);
    }
  }

  private createCleanRoomImpulse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const channelData = impulse.getChannelData(ch);
      let lp1 = 0;
      let lp2 = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const attack = Math.min(1, i / (sampleRate * 0.008));
        const env = attack * Math.pow(1 - t, decay);
        const white = Math.random() * 2 - 1;
        lp1 = lp1 * 0.86 + white * 0.14;
        lp2 = lp2 * 0.86 + lp1 * 0.14;
        channelData[i] = lp2 * env * 0.7;
      }
    }
    return impulse;
  }

  public getCurrentTone(): GuitarTone {
    return this.currentTone;
  }

  public setTone(tone: GuitarTone): void {
    this.stopAll();
    this.currentTone = tone;
    this.applyToneEq(tone);
    void this.ensureLoaded(tone);
  }

  public setVolume(volume01: number): void {
    this.volume = Math.max(0, Math.min(1, volume01));
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.02);
    }
  }

  public async ensureLoaded(tone: GuitarTone = this.currentTone): Promise<boolean> {
    const ctx = this.getContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    if (this.instruments.has(tone)) {
      return true;
    }

    let pending = this.loadingPromises.get(tone);
    if (!pending) {
      pending = (async () => {
        if (tone === 'acoustic_guitar_steel') {
          try {
            const sampler = new Sampler(ctx, {
              buffers: buildLocalAcousticBuffers(),
              destination: this.guitarBus ?? ctx.destination,
              volume: 100,
              decayTime: 0.11,
            });
            await sampler.load;
            this.instruments.set(tone, sampler);
            return sampler;
          } catch {
            // Fallback sang Soundfont nếu thiếu file local
          }
        }

        const kits: Array<'MusyngKite' | 'FluidR3_GM'> = ['MusyngKite', 'FluidR3_GM'];
        for (const kit of kits) {
          try {
            const sf = new Soundfont(ctx, {
              instrument: tone,
              kit,
              destination: this.guitarBus ?? ctx.destination,
              volume: 82,
              decayTime: 0.15,
            });
            await sf.load;
            this.instruments.set(tone, sf);
            return sf;
          } catch {
            // Thử kit tiếp theo
          }
        }
        return null;
      })();
      this.loadingPromises.set(tone, pending);
    }

    const loaded = await pending;
    return loaded !== null;
  }

  public stopAll(time?: number): void {
    for (let i = 0; i < 6; i++) {
      const stopFn = this.activeStringStops[i];
      if (stopFn) {
        stopFn(time);
        this.activeStringStops[i] = null;
      }
    }
    const inst = this.instruments.get(this.currentTone);
    if (inst) {
      inst.stop(time !== undefined ? { time } : undefined);
    }
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const length = Math.floor(ctx.sampleRate * 0.06);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const env = Math.exp(-i / (length * 0.2));
      lp = lp * 0.65 + (Math.random() * 2 - 1) * 0.35;
      data[i] = lp * env;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private getAccentMultiplier(dynamics?: StepDynamicsContext): number {
    if (!dynamics) return 1.0;
    const { stepIndex, totalSteps, beatsPerBar } = dynamics;
    const stepsPerBeat = Math.max(1, totalSteps / beatsPerBar);
    const isOnBeat = stepIndex % stepsPerBeat === 0;
    const beatIndex = Math.floor(stepIndex / stepsPerBeat);

    if (stepIndex === 0) return 1.06;

    if (isOnBeat) {
      if ((beatsPerBar === 4 && beatIndex === 2) || (beatsPerBar === 6 && beatIndex === 3)) {
        return 0.94;
      }
      return 0.84;
    }

    if (stepsPerBeat === 4 && stepIndex % 4 === 2) {
      return 0.68;
    }

    return 0.58;
  }

  private triggerStringNote(
    stringIdx: number,
    midi: number,
    time: number,
    velocity: number,
    duration: number,
  ): void {
    const ctx = this.getContext();
    const safeTime = Math.max(ctx.currentTime, time);

    const prevStop = this.activeStringStops[stringIdx];
    if (prevStop) {
      prevStop(safeTime);
      this.activeStringStops[stringIdx] = null;
    }

    const inst = this.instruments.get(this.currentTone);
    const jitterVel = (Math.random() - 0.5) * 4;
    const finalVelocity = Math.max(24, Math.min(115, Math.round(velocity + jitterVel)));

    if (inst) {
      if (inst instanceof Sampler) {
        const clampedMidi = Math.max(ACOUSTIC_MIN_MIDI, Math.min(ACOUSTIC_MAX_MIDI, midi));
        const detuneCents = (midi - clampedMidi) * 100;
        const stopFn = inst.start({
          note: clampedMidi,
          time: safeTime,
          velocity: finalVelocity,
          duration: Math.min(duration, 1.55),
          decayTime: 0.11,
          detune: detuneCents,
        });
        this.activeStringStops[stringIdx] = stopFn;
      } else {
        const stopFn = inst.start({
          note: midi,
          time: safeTime,
          velocity: finalVelocity,
          duration,
        });
        this.activeStringStops[stringIdx] = stopFn;
      }
      return;
    }

    // Fallback Web Audio (chỉ dùng khi cả sample local lẫn CDN đều lỗi)
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, safeTime);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(2800, freq * 3.8), safeTime);
    filter.frequency.exponentialRampToValueAtTime(Math.max(260, freq * 1.15), safeTime + duration);

    const peak = (finalVelocity / 127) * 0.18;
    gain.gain.setValueAtTime(0.0001, safeTime);
    gain.gain.linearRampToValueAtTime(peak, safeTime + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, safeTime + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.guitarBus ?? ctx.destination);
    osc.start(safeTime);
    osc.stop(safeTime + duration + 0.02);
  }

  private playChuck(time: number, accentMult: number, isGhostScratch = false): void {
    const ctx = this.getContext();
    this.stopAll(time);

    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);

    const bandpass = ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.setValueAtTime(isGhostScratch ? 1350 : 950, time);
    bandpass.Q.setValueAtTime(isGhostScratch ? 1.6 : 1.0, time);

    const gain = ctx.createGain();
    const peak = (isGhostScratch ? 0.14 : 0.22) * accentMult;
    const decayDur = isGhostScratch ? 0.028 : 0.042;
    gain.gain.setValueAtTime(peak, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + decayDur);

    src.connect(bandpass);
    bandpass.connect(gain);
    gain.connect(this.guitarBus ?? ctx.destination);
    src.start(time);
    src.stop(time + decayDur + 0.01);

    if (!isGhostScratch) {
      const thump = ctx.createOscillator();
      const thumpGain = ctx.createGain();
      thump.type = 'sine';
      thump.frequency.setValueAtTime(145, time);
      thump.frequency.exponentialRampToValueAtTime(65, time + 0.035);
      thumpGain.gain.setValueAtTime(0.14 * accentMult, time);
      thumpGain.gain.exponentialRampToValueAtTime(0.001, time + 0.04);

      thump.connect(thumpGain);
      thumpGain.connect(this.guitarBus ?? ctx.destination);
      thump.start(time);
      thump.stop(time + 0.045);
    }
  }

  public playAction(
    action: StrumAction,
    midiNotes: Array<number | null>,
    bassString: 6 | 5 | 4,
    time: number,
    noteDuration = 1.9,
    dynamics?: StepDynamicsContext,
  ): void {
    if (action === '-') return;

    const accent = this.getAccentMultiplier(dynamics);
    const humanOffset = dynamics?.stepIndex === 0 ? 0 : (Math.random() - 0.5) * 0.005;
    const t0 = Math.max(this.getContext().currentTime, time + humanOffset);

    if (action === 'X') {
      const stepsPerBeat = dynamics ? Math.max(1, dynamics.totalSteps / dynamics.beatsPerBar) : 4;
      const isGhostScratch = dynamics ? dynamics.stepIndex % stepsPerBeat !== 0 : false;
      this.playChuck(t0, accent, isGhostScratch);
      return;
    }

    const sounding = midiNotes
      .map((midi, stringIdx) => ({ midi, stringIdx }))
      .filter((item): item is { midi: number; stringIdx: number } => item.midi !== null);

    if (sounding.length === 0) return;

    if (action === 'D' || action === 'd') {
      const isStrong = action === 'D';
      const baseGap = isStrong ? 0.02 : 0.016;
      const baseVel = (isStrong ? 90 : 66) * accent;
      const stringsToPlay = !isStrong && sounding.length > 4 ? sounding.slice(1) : sounding;

      stringsToPlay.forEach((s, i) => {
        const strumDelay = Math.pow(i, 0.9) * baseGap;
        const stringCurve = s.stringIdx === 0 ? 1.05 : s.stringIdx >= 4 ? 0.88 : 0.94;
        this.triggerStringNote(
          s.stringIdx,
          s.midi,
          t0 + strumDelay,
          baseVel * stringCurve,
          noteDuration,
        );
      });
      return;
    }

    if (action === 'U') {
      const topStrings = sounding.slice(-3).reverse();
      const baseVel = 68 * accent;
      topStrings.forEach((s, i) => {
        this.triggerStringNote(
          s.stringIdx,
          s.midi,
          t0 + i * 0.014,
          baseVel - i * 3,
          noteDuration * 0.8,
        );
      });
      return;
    }

    if (action === 'B') {
      const bassIdx = 6 - bassString;
      const bassMidi = midiNotes[bassIdx];
      const targetIdx = bassMidi !== null ? bassIdx : sounding[0].stringIdx;
      const targetMidi = bassMidi ?? sounding[0].midi;
      this.triggerStringNote(targetIdx, targetMidi, t0, 96 * accent, noteDuration * 1.45);
      return;
    }

    if (action === '4' || action === '3' || action === '2' || action === '1') {
      const wantedIdx = action === '4' ? 2 : action === '3' ? 3 : action === '2' ? 4 : 5;
      const wantedMidi = midiNotes[wantedIdx];
      const targetIdx = wantedMidi !== null ? wantedIdx : sounding[sounding.length - 1].stringIdx;
      const targetMidi = wantedMidi ?? sounding[sounding.length - 1].midi;
      const fingerWeight = action === '4' ? 76 : action === '3' ? 70 : action === '2' ? 80 : 86;
      this.triggerStringNote(targetIdx, targetMidi, t0, fingerWeight * accent, noteDuration * 1.15);
      return;
    }

    if (action === 'P') {
      const explicitStrings = dynamics?.strings;
      if (explicitStrings && explicitStrings.length > 0) {
        const pickedIndices: number[] = [];
        const seen = new Set<number>();
        const sortedDesc = [...explicitStrings].sort((a, b) => b - a);
        for (const guitarStr of sortedDesc) {
          let idx = 6 - guitarStr;
          if (idx < 0 || idx > 5) continue;
          if (midiNotes[idx] === null) {
            if (guitarStr >= 4) {
              idx = 6 - bassString;
            } else {
              continue;
            }
          }
          if (midiNotes[idx] !== null && !seen.has(idx)) {
            seen.add(idx);
            pickedIndices.push(idx);
          }
        }
        if (pickedIndices.length > 0) {
          pickedIndices.forEach((stringIdx, i) => {
            const midi = midiNotes[stringIdx];
            if (midi === null) return;
            const isBassIdx = stringIdx <= 2;
            this.triggerStringNote(
              stringIdx,
              midi,
              t0 + i * 0.006,
              (isBassIdx ? 90 : 78) * accent,
              isBassIdx ? noteDuration * 1.35 : noteDuration,
            );
          });
          return;
        }
      }

      const treble = [3, 4, 5]
        .map((stringIdx) => ({ stringIdx, midi: midiNotes[stringIdx] }))
        .filter((x): x is { stringIdx: number; midi: number } => x.midi !== null);
      const targets = treble.length > 0 ? treble : sounding.slice(-3);
      targets.forEach((s, i) => {
        this.triggerStringNote(s.stringIdx, s.midi, t0 + i * 0.007, 78 * accent, noteDuration);
      });
    }
  }

  public playMetronomeClick(time: number, isAccent: boolean): void {
    const ctx = this.getContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    const startFreq = isAccent ? 760 : 520;
    osc.frequency.setValueAtTime(startFreq, time);
    osc.frequency.exponentialRampToValueAtTime(startFreq * 0.55, time + 0.025);

    const peak = Math.max(0.02, this.volume * (isAccent ? 0.14 : 0.08));
    gain.gain.setValueAtTime(peak, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.03);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.035);
  }

  public async previewChord(midiNotes: Array<number | null>, bassString: 6 | 5 | 4): Promise<void> {
    await this.ensureLoaded(this.currentTone);
    const ctx = this.getContext();
    const now = ctx.currentTime + 0.02;
    this.stopAll(now);

    const sounding = midiNotes
      .map((midi, stringIdx) => ({ midi, stringIdx }))
      .filter((item): item is { midi: number; stringIdx: number } => item.midi !== null);
    if (sounding.length === 0) return;

    const bassIdx = 6 - bassString;
    sounding.forEach((s, i) => {
      const vel = s.stringIdx === bassIdx ? 94 : s.stringIdx >= 4 ? 78 : 84;
      this.triggerStringNote(s.stringIdx, s.midi, now + i * 0.032, vel, 2.4);
    });
  }

  /**
   * Gảy 1 nốt đơn chính xác theo dây (1 = e cao nhất .. 6 = E trầm nhất) và cao độ MIDI.
   * Dùng cho trình nghe mẫu Tab 6 dây & bấm thử từng nốt trên khuông tab.
   */
  public playTabNote(
    stringNum: number,
    midi: number,
    time?: number,
    velocity01 = 0.78,
    duration = 1.4,
  ): void {
    const ctx = this.getContext();
    const stringIdx = Math.max(0, Math.min(5, 6 - stringNum));
    const when = time !== undefined ? Math.max(ctx.currentTime, time) : ctx.currentTime + 0.005;
    const velocity = Math.max(36, Math.min(112, Math.round(velocity01 * 104)));
    this.triggerStringNote(stringIdx, midi, when, velocity, Math.max(0.25, Math.min(2.2, duration)));
  }
}

export const guitarAudio = new GuitarAudioEngine();
