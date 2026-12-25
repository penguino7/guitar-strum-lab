import type { RhythmPattern } from '@/types/song';
import type { GuitarAudioEngine } from './guitarAudio';

export interface PlayableChordSlot {
  beat: number;
  symbol: string;
  midiNotes: Array<number | null>;
  bassString: 6 | 5 | 4;
}

export interface PlayableBar {
  barIndex: number;
  chords: PlayableChordSlot[];
  pattern: RhythmPattern;
}

export interface PlaybackStateSnapshot {
  bpm: number;
  beatsPerBar: number;
  bars: PlayableBar[];
  loopRange: { startBar: number; endBar: number } | null;
  metronomeEnabled: boolean;
}

export interface StepVisualEvent {
  barIndex: number;
  stepIndex: number;
  chordSymbol: string;
  pattern: RhythmPattern;
}

/**
 * Web Audio Lookahead Scheduler:
 * Quét trước 120ms và lên lịch chính xác bằng AudioContext.currentTime
 * giúp giữ nhịp cực chắc, đồng bộ với UI highlight và hỗ trợ đổi hợp âm/điệu/BPM real-time.
 */
export class GuitarPlaybackScheduler {
  private audio: GuitarAudioEngine;
  private getSnapshot: () => PlaybackStateSnapshot;
  private onStepVisual: (evt: StepVisualEvent) => void;
  private onStop?: () => void;
  private onLoopComplete?: () => void;

  private isRunning = false;
  private timerId: number | null = null;
  private uiTimers = new Set<number>();

  private currentBarPos = 0;
  private currentStepIdx = 0;
  private nextStepTime = 0;

  private readonly lookaheadMs = 25;
  private readonly scheduleAheadSec = 0.12;

  constructor(
    audio: GuitarAudioEngine,
    getSnapshot: () => PlaybackStateSnapshot,
    onStepVisual: (evt: StepVisualEvent) => void,
    onStop?: () => void,
    onLoopComplete?: () => void,
  ) {
    this.audio = audio;
    this.getSnapshot = getSnapshot;
    this.onStepVisual = onStepVisual;
    this.onStop = onStop;
    this.onLoopComplete = onLoopComplete;
  }

  public async start(startAtBar?: number): Promise<void> {
    if (this.isRunning) return;
    await this.audio.ensureLoaded();

    const snap = this.getSnapshot();
    if (snap.bars.length === 0) return;

    const ctx = this.audio.getContext();
    const initialBar =
      startAtBar !== undefined
        ? startAtBar
        : snap.loopRange
          ? snap.loopRange.startBar
          : 0;

    this.currentBarPos = Math.max(0, Math.min(snap.bars.length - 1, initialBar));
    this.currentStepIdx = 0;
    this.nextStepTime = ctx.currentTime + 0.06;
    this.isRunning = true;

    this.scheduleLoop();
    this.timerId = window.setInterval(() => this.scheduleLoop(), this.lookaheadMs);
  }

  public stop(): void {
    this.isRunning = false;
    if (this.timerId !== null) {
      window.clearInterval(this.timerId);
      this.timerId = null;
    }
    this.uiTimers.forEach((id) => window.clearTimeout(id));
    this.uiTimers.clear();
    this.audio.stopAll();
    this.onStop?.();
  }

  private scheduleLoop(): void {
    if (!this.isRunning) return;
    const ctx = this.audio.getContext();

    while (this.nextStepTime < ctx.currentTime + this.scheduleAheadSec) {
      const snap = this.getSnapshot();
      if (snap.bars.length === 0) {
        this.stop();
        return;
      }

      // Bảo vệ nếu người dùng vừa bật/đổi LoopRange trong lúc đang phát
      if (snap.loopRange) {
        if (
          this.currentBarPos < snap.loopRange.startBar ||
          this.currentBarPos > snap.loopRange.endBar
        ) {
          this.currentBarPos = snap.loopRange.startBar;
          this.currentStepIdx = 0;
        }
      } else if (this.currentBarPos >= snap.bars.length) {
        this.currentBarPos = 0;
        this.currentStepIdx = 0;
      }

      const bar = snap.bars[this.currentBarPos];
      const totalSteps = bar.pattern.steps.length;
      const stepsPerBeat = Math.max(1, totalSteps / snap.beatsPerBar);
      const secPerBeat = 60 / Math.max(30, snap.bpm);
      const stepDuration = secPerBeat / stepsPerBeat;

      // Xác định hợp âm hiệu lực tại bước hiện tại (hỗ trợ nhiều hợp âm trong cùng 1 ô nhịp)
      const currentBeat1Based = Math.floor(this.currentStepIdx / stepsPerBeat) + 1;
      const activeSlot = this.findChordForBeat(bar.chords, currentBeat1Based);

      // Chuyển hợp âm sạch sẽ: ngắt êm toàn bộ dây hợp âm cũ đúng lúc chuyển hợp âm mới để không bị lẫn hòa âm
      const isExactBeatStart = this.currentStepIdx % stepsPerBeat === 0;
      const hasChordChangeHere =
        isExactBeatStart && bar.chords.some((c) => c.beat === currentBeat1Based);
      if (hasChordChangeHere && (this.currentBarPos > 0 || this.currentStepIdx > 0)) {
        this.audio.stopAll(Math.max(ctx.currentTime, this.nextStepTime));
      }

      // 1. Lên lịch tiếng Guitar kèm ngữ cảnh nhấn nhá theo phách & tổ hợp dây thật (nếu có)
      const action = bar.pattern.steps[this.currentStepIdx] ?? '-';
      const stepStrings = bar.pattern.stepStrings?.[this.currentStepIdx];
      if (activeSlot && action !== '-') {
        this.audio.playAction(
          action,
          activeSlot.midiNotes,
          activeSlot.bassString,
          this.nextStepTime,
          Math.max(1.5, secPerBeat * 2.6),
          {
            stepIndex: this.currentStepIdx,
            totalSteps,
            beatsPerBar: snap.beatsPerBar,
            strings: stepStrings,
          },
        );
      }

      // 2. Lên lịch tiếng Metronome (đúng đầu mỗi phách)
      if (snap.metronomeEnabled && isExactBeatStart) {
        const isAccent = currentBeat1Based === 1;
        this.audio.playMetronomeClick(this.nextStepTime, isAccent);
      }

      // 3. Đồng bộ highlight UI đúng thời điểm phát
      const delayMs = Math.max(0, (this.nextStepTime - ctx.currentTime) * 1000);
      const visualPayload: StepVisualEvent = {
        barIndex: bar.barIndex,
        stepIndex: this.currentStepIdx,
        chordSymbol: activeSlot?.symbol ?? '',
        pattern: bar.pattern,
      };
      const uiTimer = window.setTimeout(() => {
        this.uiTimers.delete(uiTimer);
        if (this.isRunning) {
          this.onStepVisual(visualPayload);
        }
      }, delayMs);
      this.uiTimers.add(uiTimer);

      // Tiến sang bước tiếp theo
      this.nextStepTime += stepDuration;
      this.currentStepIdx++;

      if (this.currentStepIdx >= totalSteps) {
        this.currentStepIdx = 0;
        const endBar = snap.loopRange
          ? Math.min(snap.bars.length - 1, snap.loopRange.endBar)
          : snap.bars.length - 1;
        const startBar = snap.loopRange ? Math.max(0, snap.loopRange.startBar) : 0;

        if (this.currentBarPos >= endBar) {
          this.currentBarPos = startBar;
          if (this.onLoopComplete) {
            const loopCallback = this.onLoopComplete;
            const loopTimer = window.setTimeout(() => {
              this.uiTimers.delete(loopTimer);
              if (this.isRunning) {
                loopCallback();
              }
            }, delayMs);
            this.uiTimers.add(loopTimer);
          }
        } else {
          this.currentBarPos++;
        }
      }
    }
  }

  private findChordForBeat(
    chords: PlayableChordSlot[],
    beat1Based: number,
  ): PlayableChordSlot | undefined {
    let chosen = chords[0];
    for (const slot of chords) {
      if (slot.beat <= beat1Based) {
        chosen = slot;
      }
    }
    return chosen;
  }
}
