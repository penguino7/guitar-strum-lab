import { Soundfont } from 'smplr';
import type { StrumAction } from '@/types/song';

export type GuitarTone = 'acoustic_guitar_steel' | 'acoustic_guitar_nylon';

export interface StepDynamicsContext {
  stepIndex: number;
  totalSteps: number;
  beatsPerBar: number;
}

/**
 * Engine phát tiếng Acoustic Guitar thật sử dụng smplr (Soundfont) + Web Audio API:
 * - Master Bus ấm áp: Wooden Body EQ + Stereo Room Reverb + Soft Compressor
 * - Dynamic Accent Curve theo phách mạnh/nhẹ (không đều tăm tắp như máy)
 * - Humanize: đường cong độ trễ cổ tay, micro-timing ±4ms, detune nhẹ ±3 cents
 * - Tiếng chát (chuck) và tiếng gõ nhịp gỗ mềm (không chói tai)
 */
export class GuitarAudioEngine {
  private ctx: AudioContext | null = null;
  private guitarBus: GainNode | null = null;
  private masterGain: GainNode | null = null;
  private instruments = new Map<GuitarTone, Soundfont>();
  private loadingPromises = new Map<GuitarTone, Promise<Soundfont | null>>();
  private currentTone: GuitarTone = 'acoustic_guitar_steel';
  private volume = 0.85; // 0..1
  private noiseBuffer: AudioBuffer | null = null;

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

  /**
   * Dựng chuỗi xử lý âm thanh Acoustic phòng thu:
   * Guitar -> Body Warmth EQ -> High-shelf dịu -> Dry + Stereo Room Reverb -> Compressor -> Out
   */
  private initAudioGraph(ctx: AudioContext): void {
    const input = ctx.createGain();
    input.gain.value = 1.0;

    // 1. Tạo độ ấm thùng đàn gỗ (160Hz)
    const bodyWarmth = ctx.createBiquadFilter();
    bodyWarmth.type = 'lowshelf';
    bodyWarmth.frequency.value = 165;
    bodyWarmth.gain.value = 2.8;

    // 2. Làm dịu dải cao chói gắt của Soundfont GM
    const trebleTame = ctx.createBiquadFilter();
    trebleTame.type = 'lowpass';
    trebleTame.frequency.value = 6400;
    trebleTame.Q.value = 0.6;

    // 3. Stereo Acoustic Room Reverb (~1.45s decay mềm)
    const convolver = ctx.createConvolver();
    convolver.buffer = this.createRoomImpulse(ctx, 1.45, 2.8);

    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.86;

    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.28;

    // 4. Nén nhẹ để tiếng rải & quạt chả hòa quyện tự nhiên
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -16;
    compressor.knee.value = 18;
    compressor.ratio.value = 2.5;
    compressor.attack.value = 0.008;
    compressor.release.value = 0.18;

    const master = ctx.createGain();
    master.gain.value = this.volume;

    input.connect(bodyWarmth);
    bodyWarmth.connect(trebleTame);

    trebleTame.connect(dryGain);
    trebleTame.connect(convolver);
    convolver.connect(wetGain);

    dryGain.connect(compressor);
    wetGain.connect(compressor);
    compressor.connect(master);
    master.connect(ctx.destination);

    this.guitarBus = input;
    this.masterGain = master;
  }

  /**
   * Sinh Stereo Impulse Response giả lập phòng gỗ ấm (không cần tải file wav ngoài).
   */
  private createRoomImpulse(ctx: AudioContext, durationSec: number, decay: number): AudioBuffer {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const impulse = ctx.createBuffer(2, length, sampleRate);

    for (let ch = 0; ch < 2; ch++) {
      const channelData = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const env = Math.pow(1 - t, decay);
        const white = Math.random() * 2 - 1;
        // Lọc low-pass đơn giản để đuôi vang ấm chứ không bị xì
        lp = lp * 0.72 + white * 0.28;
        channelData[i] = lp * env * 0.55;
      }
    }
    return impulse;
  }

  public getCurrentTone(): GuitarTone {
    return this.currentTone;
  }

  public setTone(tone: GuitarTone): void {
    this.currentTone = tone;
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
        try {
          const sf = new Soundfont(ctx, {
            instrument: tone,
            kit: 'FluidR3_GM',
            destination: this.guitarBus ?? ctx.destination,
            volume: 105,
            decayTime: 0.22,
          });
          await sf.load;
          this.instruments.set(tone, sf);
          return sf;
        } catch {
          return null;
        }
      })();
      this.loadingPromises.set(tone, pending);
    }

    const loaded = await pending;
    return loaded !== null;
  }

  public stopAll(time?: number): void {
    const sf = this.instruments.get(this.currentTone);
    if (sf) {
      sf.stop(time !== undefined ? { time } : undefined);
    }
  }

  private getNoiseBuffer(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer && this.noiseBuffer.sampleRate === ctx.sampleRate) {
      return this.noiseBuffer;
    }
    const length = Math.floor(ctx.sampleRate * 0.08);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (length * 0.22));
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  /**
   * Tính hệ số nhấn nhá tự nhiên theo vị trí bước trong ô nhịp:
   * Phách 1 mạnh nhất -> Phách giữa mạnh vừa -> Phách phụ nhẹ -> Phách "và" thì thầm mềm mại.
   */
  private getAccentMultiplier(dynamics?: StepDynamicsContext): number {
    if (!dynamics) return 1.0;
    const { stepIndex, totalSteps, beatsPerBar } = dynamics;
    const stepsPerBeat = Math.max(1, totalSteps / beatsPerBar);
    const isOnBeat = stepIndex % stepsPerBeat === 0;
    const beatIndex = Math.floor(stepIndex / stepsPerBeat); // 0-based

    if (stepIndex === 0) return 1.1; // Phách 1 mạnh rõ ràng

    if (isOnBeat) {
      // Nhịp 4/4: phách 3 (idx 2) mạnh thứ 2; Nhịp 6/8: phách 4 (idx 3) mạnh thứ 2
      if ((beatsPerBar === 4 && beatIndex === 2) || (beatsPerBar === 6 && beatIndex === 3)) {
        return 0.96;
      }
      return 0.84;
    }

    // Phách "và" (giữa phách, ví dụ step 2, 6, 10, 14 trong 16-step) -> đánh mềm tay hẳn
    if (stepsPerBeat === 4 && stepIndex % 4 === 2) {
      return 0.66;
    }

    // Nốt móc kép lướt (16th-note ghost) -> rất nhẹ
    return 0.58;
  }

  private triggerNote(
    midi: number,
    time: number,
    velocity: number,
    duration: number,
    detuneCents = 0,
  ): void {
    const ctx = this.getContext();
    const sf = this.instruments.get(this.currentTone);
    const jitterVel = (Math.random() - 0.5) * 7;
    const finalVelocity = Math.max(22, Math.min(125, Math.round(velocity + jitterVel)));

    if (sf) {
      sf.start({
        note: midi,
        time: Math.max(ctx.currentTime, time),
        velocity: finalVelocity,
        duration,
        detune: detuneCents,
      });
      return;
    }

    // Fallback Web Audio (chỉ chạy khi offline hoàn toàn)
    const freq = 440 * Math.pow(2, (midi - 69) / 12);
    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, time);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(3600, freq * 4.5), time);
    filter.frequency.exponentialRampToValueAtTime(Math.max(280, freq * 1.2), time + duration);

    const peak = (finalVelocity / 127) * 0.2;
    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peak, time + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.guitarBus ?? ctx.destination);
    osc.start(time);
    osc.stop(time + duration + 0.02);
  }

  /**
   * Tiếng chát / đập dây tắt tiếng (percussive chuck) có độ trầm ấm của thùng đàn.
   */
  private playChuck(time: number, accentMult: number): void {
    const ctx = this.getContext();
    this.stopAll(time);

    const src = ctx.createBufferSource();
    src.buffer = this.getNoiseBuffer(ctx);

    const bandpass = ctx.createBiquadFilter();
    bandpass.type = 'bandpass';
    bandpass.frequency.setValueAtTime(1250, time);
    bandpass.Q.setValueAtTime(1.1, time);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.32 * accentMult, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.055);

    src.connect(bandpass);
    bandpass.connect(gain);
    gain.connect(this.guitarBus ?? ctx.destination);
    src.start(time);
    src.stop(time + 0.065);

    // Thêm tiếng "bụp" trầm nhẹ của lòng bàn tay chạm dây bass
    const thump = ctx.createOscillator();
    const thumpGain = ctx.createGain();
    thump.type = 'sine';
    thump.frequency.setValueAtTime(130, time);
    thump.frequency.exponentialRampToValueAtTime(55, time + 0.04);
    thumpGain.gain.setValueAtTime(0.18 * accentMult, time);
    thumpGain.gain.exponentialRampToValueAtTime(0.001, time + 0.045);

    thump.connect(thumpGain);
    thumpGain.connect(this.guitarBus ?? ctx.destination);
    thump.start(time);
    thump.stop(time + 0.05);
  }

  /**
   * Phát 1 hành động tay phải trên thế bấm 6 dây với sắc thái nhấn nhá theo phách.
   */
  public playAction(
    action: StrumAction,
    midiNotes: Array<number | null>,
    bassString: 6 | 5 | 4,
    time: number,
    noteDuration = 2.0,
    dynamics?: StepDynamicsContext,
  ): void {
    if (action === '-') return;

    const accent = this.getAccentMultiplier(dynamics);
    // Micro-timing tự nhiên ±3.5ms (ngoại trừ phách 1 giữ chắc nhịp)
    const humanOffset =
      dynamics?.stepIndex === 0 ? 0 : (Math.random() - 0.5) * 0.007;
    const t0 = Math.max(this.getContext().currentTime, time + humanOffset);

    if (action === 'X') {
      this.playChuck(t0, accent);
      return;
    }

    const sounding = midiNotes
      .map((midi, stringIdx) => ({ midi, stringIdx }))
      .filter((item): item is { midi: number; stringIdx: number } => item.midi !== null);

    if (sounding.length === 0) return;

    if (action === 'D' || action === 'd') {
      const isStrong = action === 'D';
      const baseGap = isStrong ? 0.022 : 0.018;
      const baseVel = (isStrong ? 94 : 66) * accent;
      const stringsToPlay = !isStrong && sounding.length > 4 ? sounding.slice(1) : sounding;

      stringsToPlay.forEach((s, i) => {
        // Cổ tay tăng tốc nhẹ qua từng dây + detune nhẹ ±3 cents cho dày tiếng
        const strumDelay = Math.pow(i, 0.9) * baseGap;
        const detune = (Math.random() - 0.5) * 6;
        // Dây bass và dây cao nhất nổi nhẹ hơn dây giữa để hợp âm nghe thoáng
        const stringCurve = i === 0 ? 1.06 : i === stringsToPlay.length - 1 ? 0.98 : 0.9;
        this.triggerNote(s.midi, t0 + strumDelay, baseVel * stringCurve, noteDuration, detune);
      });
      return;
    }

    if (action === 'U') {
      // Quạt lên nhẹ nhàng trên 3–4 dây dưới (dây 1 -> dây 4)
      const topStrings = sounding.slice(-3).reverse();
      const baseVel = 74 * accent;
      topStrings.forEach((s, i) => {
        const strumDelay = i * 0.015;
        const detune = (Math.random() - 0.5) * 5;
        this.triggerNote(s.midi, t0 + strumDelay, baseVel - i * 4, noteDuration * 0.85, detune);
      });
      return;
    }

    if (action === 'B') {
      const bassIdx = 6 - bassString;
      const bassMidi = midiNotes[bassIdx] ?? sounding[0].midi;
      this.triggerNote(bassMidi, t0, 98 * accent, noteDuration * 1.45);
      return;
    }

    if (action === '3' || action === '2' || action === '1') {
      const stringIdx = action === '3' ? 3 : action === '2' ? 4 : 5;
      const targetMidi = midiNotes[stringIdx] ?? sounding[sounding.length - 1].midi;
      // Dây 3 (nốt đệm nền) đánh mềm hơn dây 2 & dây 1 (giai điệu rải) để không bị "ngang"
      const fingerWeight = action === '3' ? 70 : action === '2' ? 82 : 90;
      this.triggerNote(targetMidi, t0, fingerWeight * accent, noteDuration * 1.15);
      return;
    }

    if (action === 'P') {
      const treble = [midiNotes[3], midiNotes[4], midiNotes[5]].filter(
        (m): m is number => m !== null,
      );
      const targets = treble.length > 0 ? treble : sounding.slice(-3).map((s) => s.midi);
      targets.forEach((midi, i) => {
        this.triggerNote(midi, t0 + i * 0.007, 82 * accent, noteDuration * 1.05);
      });
    }
  }

  /**
   * Tiếng gõ nhịp gỗ mềm (woodblock / rim click), không chói tai như sóng sine.
   */
  public playMetronomeClick(time: number, isAccent: boolean): void {
    const ctx = this.getContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    const startFreq = isAccent ? 820 : 560;
    osc.frequency.setValueAtTime(startFreq, time);
    osc.frequency.exponentialRampToValueAtTime(startFreq * 0.55, time + 0.025);

    const peak = Math.max(0.02, this.volume * (isAccent ? 0.16 : 0.09));
    gain.gain.setValueAtTime(peak, time);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.03);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.035);
  }

  /**
   * Quạt chậm nghe thử 1 hợp âm lẻ ngay trên sơ đồ thế bấm.
   */
  public async previewChord(midiNotes: Array<number | null>, bassString: 6 | 5 | 4): Promise<void> {
    await this.ensureLoaded(this.currentTone);
    const ctx = this.getContext();
    const now = ctx.currentTime + 0.02;
    this.stopAll(now - 0.005);

    const sounding = midiNotes.filter((m): m is number => m !== null);
    if (sounding.length === 0) return;

    const bassIdx = 6 - bassString;
    const bassMidi = midiNotes[bassIdx];
    sounding.forEach((midi, i) => {
      const vel = midi === bassMidi ? 100 : 84;
      const detune = (Math.random() - 0.5) * 5;
      this.triggerNote(midi, now + i * 0.034, vel, 2.5, detune);
    });
  }
}

export const guitarAudio = new GuitarAudioEngine();
