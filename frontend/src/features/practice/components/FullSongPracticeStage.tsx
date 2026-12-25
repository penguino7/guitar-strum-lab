import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Flame, Headphones, Loader2, Mic2, Play, Square } from 'lucide-react';
import { resolveMediaUrl } from '@/lib/apiClient';
import type { RhythmPattern, RhythmStyle, SongAnalysis } from '@/types/song';
import {
  ChordDiagram,
  ChordTimeline,
  getGuitarVoicing,
  voicingToMidiNotes,
  type ColoredBar,
  type LoopRange,
} from '@/features/chord-harmony';
import { CompactPatternStrip, resolvePatternForSongBar } from '@/features/rhythm-variations';
import {
  guitarAudio,
  GuitarPlaybackScheduler,
  GUITAR_TONE_OPTIONS,
  type GuitarTone,
  type PlayableBar,
  type PlaybackStateSnapshot,
} from '@/features/guitar-player';
import {
  extractSongSections,
  findNextDistinctChord,
} from '../engine/songPracticeExtractor';

type PlayAlongSource = 'guitar' | 'vocals' | 'original';

interface FullSongPracticeStageProps {
  song: SongAnalysis;
  coloredBars: ColoredBar[];
  playKey: string;
  capo: number;
  selectedStyle: RhythmStyle;
  guitarTone: GuitarTone;
  volume: number;
  onChangeTone: (tone: GuitarTone) => void;
}

const SPEED_RATIOS = [0.7, 0.85, 1];

export function FullSongPracticeStage({
  song,
  coloredBars,
  playKey,
  capo,
  selectedStyle,
  guitarTone,
  volume,
  onChangeTone,
}: FullSongPracticeStageProps) {
  const originalAudioUrl = resolveMediaUrl(song.audioUrls?.original);
  const vocalsAudioUrl = resolveMediaUrl(song.audioUrls?.vocals);

  const sections = useMemo(() => extractSongSections(coloredBars), [coloredBars]);

  // Mặc định ưu tiên "Chỉ giọng hát" nếu đã tách Demucs (cực thích để tự đệm theo ca sĩ!),
  // nếu chưa thì dùng Guitar đệm mẫu
  const [source, setSource] = useState<PlayAlongSource>(
    vocalsAudioUrl ? 'vocals' : originalAudioUrl ? 'original' : 'guitar',
  );
  const [loopRange, setLoopRange] = useState<LoopRange | null>(null);
  const [barsPerSegment, setBarsPerSegment] = useState<number>(4);

  // State cho chế độ Guitar đệm mẫu
  const [bpm, setBpm] = useState<number>(Math.max(45, Math.min(150, Math.round(song.bpm))));
  const [metronomeEnabled, setMetronomeEnabled] = useState<boolean>(false);
  const [speedTrainer, setSpeedTrainer] = useState<boolean>(false);
  const [isSynthPlaying, setIsSynthPlaying] = useState<boolean>(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState<boolean>(false);

  // State cho chế độ Audio (Chỉ giọng hát / Bản thu gốc)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [audioSpeed, setAudioSpeed] = useState<number>(1);
  const [isAudioPlaying, setIsAudioPlaying] = useState<boolean>(false);
  const [audioTimeSec, setAudioTimeSec] = useState<number | undefined>(undefined);

  // State đồng bộ hiển thị chung
  const [activeBarIndex, setActiveBarIndex] = useState<number | undefined>(undefined);
  const [activeStepIndex, setActiveStepIndex] = useState<number | undefined>(undefined);
  const [activeChordSymbol, setActiveChordSymbol] = useState<string>(
    coloredBars[0]?.chords[0]?.displayChord ?? playKey,
  );
  const [activePattern, setActivePattern] = useState<RhythmPattern>(() =>
    resolvePatternForSongBar({
      style: selectedStyle,
      barEnergy: coloredBars[0]?.energy ?? 'low',
      barIndex: coloredBars[0]?.barIndex,
      barSection: coloredBars[0]?.section,
      pickingDiscovery: song.pickingDiscovery,
      sectionGrooves: song.sectionGrooves,
      timeSignature: song.timeSignature,
      preferSongGroove: true,
    }),
  );

  const schedulerRef = useRef<GuitarPlaybackScheduler | null>(null);

  useEffect(() => {
    schedulerRef.current?.stop();
    audioRef.current?.pause();
    setIsAudioPlaying(false);
    setAudioTimeSec(undefined);
    setLoopRange(null);
    setBpm(Math.max(45, Math.min(150, Math.round(song.bpm))));
    setAudioSpeed(1);
    setSource(vocalsAudioUrl ? 'vocals' : originalAudioUrl ? 'original' : 'guitar');
    setActiveBarIndex(undefined);
    setActiveStepIndex(undefined);
    setActiveChordSymbol(coloredBars[0]?.chords[0]?.displayChord ?? playKey);
  }, [song.videoId, vocalsAudioUrl, originalAudioUrl]);

  const playableBars: PlayableBar[] = useMemo(
    () =>
      coloredBars.map((bar) => ({
        barIndex: bar.barIndex,
        pattern: resolvePatternForSongBar({
          style: selectedStyle,
          barEnergy: bar.energy,
          barIndex: bar.barIndex,
          barSection: bar.section,
          pickingDiscovery: song.pickingDiscovery,
          sectionGrooves: song.sectionGrooves,
          timeSignature: song.timeSignature,
          preferSongGroove: true,
        }),
        chords: bar.chords.map((evt) => {
          const voicing = getGuitarVoicing(evt.displayChord);
          return {
            beat: evt.beat,
            symbol: evt.displayChord,
            midiNotes: voicingToMidiNotes(voicing, capo),
            bassString: voicing.bassString,
          };
        }),
      })),
    [coloredBars, selectedStyle, song.pickingDiscovery, song.sectionGrooves, song.timeSignature, capo],
  );

  const snapshotRef = useRef<PlaybackStateSnapshot>({
    bpm,
    beatsPerBar: song.beatsPerBar,
    bars: playableBars,
    loopRange,
    metronomeEnabled,
  });

  snapshotRef.current = {
    bpm,
    beatsPerBar: song.beatsPerBar,
    bars: playableBars,
    loopRange,
    metronomeEnabled,
  };

  const speedTrainerRef = useRef(speedTrainer);
  speedTrainerRef.current = speedTrainer;
  const maxBpmRef = useRef(Math.min(150, Math.round(song.bpm)));
  maxBpmRef.current = Math.min(150, Math.round(song.bpm));

  useEffect(() => {
    const scheduler = new GuitarPlaybackScheduler(
      guitarAudio,
      () => snapshotRef.current,
      (evt) => {
        setActiveBarIndex(evt.barIndex);
        setActiveStepIndex(evt.stepIndex);
        setActiveChordSymbol(evt.chordSymbol);
        setActivePattern(evt.pattern);
      },
      () => {
        setIsSynthPlaying(false);
        setActiveBarIndex(undefined);
        setActiveStepIndex(undefined);
      },
      () => {
        if (speedTrainerRef.current) {
          setBpm((curr) => Math.min(maxBpmRef.current, curr + 5));
        }
      },
    );
    schedulerRef.current = scheduler;
    return () => {
      scheduler.stop();
    };
  }, []);

  // Vòng lặp 60fps đồng bộ Giọng hát / Bản thu gốc -> Sơ đồ tay + Hợp âm sắp tới + Thanh nhịp + Lời tự cuộn
  useEffect(() => {
    if (!isAudioPlaying) return;
    let rafId = 0;

    const tick = () => {
      const el = audioRef.current;
      if (!el || el.paused) {
        setIsAudioPlaying(false);
        return;
      }

      const nowSec = el.currentTime;
      setAudioTimeSec(nowSec);

      if (loopRange) {
        const startObj = coloredBars[loopRange.startBar];
        const endObj = coloredBars[loopRange.endBar];
        if (startObj && endObj && (nowSec < startObj.start - 0.05 || nowSec >= endObj.end)) {
          el.currentTime = startObj.start;
        }
      }

      const currBar = coloredBars.find((b) => nowSec >= b.start && nowSec < b.end);
      if (currBar) {
        setActiveBarIndex(currBar.barIndex);
        const pat = resolvePatternForSongBar({
          style: selectedStyle,
          barEnergy: currBar.energy,
          barSection: currBar.section,
          sectionGrooves: song.sectionGrooves,
          timeSignature: song.timeSignature,
          preferSongGroove: true,
        });
        setActivePattern(pat);

        const dur = Math.max(0.05, currBar.end - currBar.start);
        const rel = Math.max(0, Math.min(0.999, (nowSec - currBar.start) / dur));
        setActiveStepIndex(Math.floor(rel * pat.steps.length));

        const beat = Math.floor(rel * song.beatsPerBar) + 1;
        let evt = currBar.chords[0];
        for (const c of currBar.chords) {
          if (c.beat <= beat) evt = c;
        }
        if (evt) {
          setActiveChordSymbol(evt.displayChord);
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    isAudioPlaying,
    coloredBars,
    loopRange,
    selectedStyle,
    song.beatsPerBar,
    song.sectionGrooves,
    song.timeSignature,
  ]);

  const handleSwitchSource = (next: PlayAlongSource) => {
    if (next === source) return;
    schedulerRef.current?.stop();
    audioRef.current?.pause();
    setIsAudioPlaying(false);
    setAudioTimeSec(undefined);
    setSource(next);
  };

  const handleToggleSynthPlay = async () => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    if (isSynthPlaying) {
      scheduler.stop();
      return;
    }
    audioRef.current?.pause();
    setIsAudioPlaying(false);

    setIsLoadingAudio(true);
    try {
      guitarAudio.setTone(guitarTone);
      guitarAudio.setVolume(volume / 100);
      await guitarAudio.ensureLoaded(guitarTone);
      setIsSynthPlaying(true);
      await scheduler.start(loopRange ? loopRange.startBar : 0);
    } finally {
      setIsLoadingAudio(false);
    }
  };

  const handleSelectSection = (range: LoopRange | null) => {
    setLoopRange(range);
    if (range && audioRef.current && coloredBars[range.startBar]) {
      audioRef.current.currentTime = coloredBars[range.startBar].start;
      setActiveBarIndex(range.startBar);
    }
  };

  const handleSeekBar = (barIndex: number) => {
    const bar = coloredBars[barIndex];
    if (!bar) return;
    setActiveBarIndex(barIndex);
    if (bar.chords[0]) {
      setActiveChordSymbol(bar.chords[0].displayChord);
    }
    if (source !== 'guitar' && audioRef.current) {
      audioRef.current.currentTime = bar.start;
    }
  };

  const handlePreviewChord = (symbol: string) => {
    const voicing = getGuitarVoicing(symbol);
    guitarAudio.setTone(guitarTone);
    guitarAudio.setVolume(volume / 100);
    void guitarAudio.previewChord(voicingToMidiNotes(voicing, capo), voicing.bassString);
  };

  const activeMediaUrl =
    source === 'vocals' ? vocalsAudioUrl : source === 'original' ? originalAudioUrl : null;

  const nextChordSymbol = useMemo(
    () => findNextDistinctChord(coloredBars, activeBarIndex ?? 0, activeChordSymbol),
    [coloredBars, activeBarIndex, activeChordSymbol],
  );

  return (
    <div className="space-y-4">
      {/* Thanh chọn đoạn nhạc + Nguồn đệm đi kèm */}
      <section className="space-y-3 rounded-2xl border border-border-warm bg-card p-4 shadow-xs">
        {/* Chọn nhanh đoạn nhạc thật của bài */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="mr-1 font-bold text-ink-muted">Chọn đoạn tập:</span>
          <button
            type="button"
            onClick={() => handleSelectSection(null)}
            className={`cursor-pointer rounded-lg border px-2.5 py-1 font-semibold transition ${
              loopRange === null
                ? 'border-teal-brand bg-teal-brand text-white'
                : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
            }`}
          >
            Cả bài
          </button>
          {sections.map((sec) => {
            const isChosen =
              loopRange !== null &&
              loopRange.startBar === sec.startBar &&
              loopRange.endBar === sec.endBar;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => handleSelectSection({ startBar: sec.startBar, endBar: sec.endBar })}
                className={`cursor-pointer rounded-lg border px-2.5 py-1 font-semibold transition ${
                  isChosen
                    ? 'border-teal-brand bg-teal-brand text-white'
                    : 'border-border-warm bg-cell/70 text-ink hover:border-teal-brand/60 hover:bg-white'
                }`}
              >
                {sec.label}
              </button>
            );
          })}
        </div>

        {/* Chọn nguồn phát Play-Along */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-warm pt-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-bold text-ink-muted">Đệm cùng:</span>
            <div className="inline-flex overflow-hidden rounded-xl border border-border-warm bg-white font-semibold">
              {vocalsAudioUrl && (
                <button
                  type="button"
                  onClick={() => handleSwitchSource('vocals')}
                  className={`cursor-pointer inline-flex items-center gap-1.5 px-3 py-1.5 transition ${
                    source === 'vocals' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                  }`}
                >
                  <Mic2 className="h-3.5 w-3.5" />
                  Chỉ giọng hát gốc
                </button>
              )}
              {originalAudioUrl && (
                <button
                  type="button"
                  onClick={() => handleSwitchSource('original')}
                  className={`cursor-pointer inline-flex items-center gap-1.5 border-l border-border-warm px-3 py-1.5 transition ${
                    source === 'original' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                  }`}
                >
                  <Headphones className="h-3.5 w-3.5" />
                  Bản thu gốc
                </button>
              )}
              <button
                type="button"
                onClick={() => handleSwitchSource('guitar')}
                className={`cursor-pointer inline-flex items-center gap-1.5 ${
                  vocalsAudioUrl || originalAudioUrl ? 'border-l border-border-warm' : ''
                } px-3 py-1.5 transition ${
                  source === 'guitar' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                <Play className="h-3 w-3 fill-current" />
                Guitar đệm mẫu
              </button>
            </div>
          </div>

          {source === 'guitar' ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isLoadingAudio}
                onClick={() => void handleToggleSynthPlay()}
                className={`cursor-pointer inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs font-bold text-white transition disabled:opacity-60 ${
                  isSynthPlaying ? 'bg-rose-600 hover:bg-rose-700' : 'bg-nav-dark hover:bg-teal-brand'
                }`}
              >
                {isLoadingAudio ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isSynthPlaying ? (
                  <Square className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                {isSynthPlaying ? 'Dừng' : 'Phát guitar mẫu'}
              </button>

              <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white font-semibold">
                {SPEED_RATIOS.map((ratio, idx) => {
                  const target = Math.max(40, Math.min(150, Math.round(song.bpm * ratio)));
                  const isMatch = Math.abs(bpm - target) <= 1;
                  return (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setBpm(target)}
                      className={`cursor-pointer px-2.5 py-1.5 transition ${
                        idx > 0 ? 'border-l border-border-warm' : ''
                      } ${isMatch ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                    >
                      {Math.round(ratio * 100)}%
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setSpeedTrainer((s) => !s)}
                className={`cursor-pointer inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-semibold transition ${
                  speedTrainer
                    ? 'border-amber-400 bg-amber-50 text-amber-800'
                    : 'border-border-warm bg-white text-ink-muted hover:bg-cell'
                }`}
              >
                <Flame className="h-3.5 w-3.5" />
                Tăng tốc
              </button>

              <button
                type="button"
                onClick={() => setMetronomeEnabled((m) => !m)}
                className={`cursor-pointer rounded-lg border px-2.5 py-1.5 font-semibold transition ${
                  metronomeEnabled
                    ? 'border-teal-brand bg-teal-soft text-teal-brand'
                    : 'border-border-warm bg-white text-ink-muted hover:bg-cell'
                }`}
              >
                {metronomeEnabled ? '✓ Kèm nhịp' : 'Kèm nhịp'}
              </button>

              <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white font-semibold">
                {GUITAR_TONE_OPTIONS.map((opt, idx) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeTone(opt.id)}
                    className={`cursor-pointer px-2 py-1.5 transition ${
                      idx > 0 ? 'border-l border-border-warm' : ''
                    } ${guitarTone === opt.id ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            activeMediaUrl && (
              <div className="flex flex-1 flex-wrap items-center gap-2.5 min-w-[260px]">
                <audio
                  ref={audioRef}
                  key={activeMediaUrl}
                  controls
                  src={activeMediaUrl}
                  onPlay={() => {
                    schedulerRef.current?.stop();
                    if (audioRef.current) {
                      audioRef.current.playbackRate = audioSpeed;
                    }
                    setIsAudioPlaying(true);
                  }}
                  onPause={() => setIsAudioPlaying(false)}
                  onEnded={() => {
                    setIsAudioPlaying(false);
                    setAudioTimeSec(undefined);
                    setActiveBarIndex(undefined);
                    setActiveStepIndex(undefined);
                  }}
                  className="h-9 flex-1 min-w-[220px]"
                />
                <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white font-semibold">
                  {[0.75, 0.85, 1].map((rate, i) => (
                    <button
                      key={rate}
                      type="button"
                      onClick={() => {
                        setAudioSpeed(rate);
                        if (audioRef.current) audioRef.current.playbackRate = rate;
                      }}
                      className={`cursor-pointer px-2.5 py-1.5 transition ${
                        i > 0 ? 'border-l border-border-warm' : ''
                      } ${audioSpeed === rate ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                    >
                      {Math.round(rate * 100)}%
                    </button>
                  ))}
                </div>
              </div>
            )
          )}
        </div>
      </section>

      {/* Sân khấu ghép bài 2 cột: Trái (Hợp âm đang bấm + Sắp tới + Nhịp 1 ô) | Phải (Lời & Hợp âm tự cuộn) */}
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-5 lg:sticky lg:top-4">
          {/* Card Hợp âm đang bấm + Hợp âm sắp tới */}
          <section className="space-y-3 rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold tracking-wide uppercase text-teal-brand">
                Đang bấm {activeBarIndex !== undefined ? `· Ô ${activeBarIndex + 1}` : ''}
              </span>
              {nextChordSymbol && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink-muted">
                  Sắp tới
                  <ArrowRight className="h-3 w-3 text-teal-brand" />
                  <strong className="text-ink">{nextChordSymbol}</strong>
                </span>
              )}
            </div>

            <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-stretch">
              <div className="flex-1">
                <ChordDiagram
                  voicing={getGuitarVoicing(activeChordSymbol)}
                  capo={capo}
                  onPreviewChord={() => handlePreviewChord(activeChordSymbol)}
                />
              </div>
              {nextChordSymbol && (
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border-warm bg-cell/40 px-2.5 py-2">
                  <span className="mb-1 text-[10px] font-bold uppercase text-ink-muted">
                    Chuẩn bị
                  </span>
                  <ChordDiagram voicing={getGuitarVoicing(nextChordSymbol)} compact />
                </div>
              )}
            </div>
          </section>

          <CompactPatternStrip
            pattern={activePattern}
            beatsPerBar={song.beatsPerBar}
            activeStepIndex={activeStepIndex}
          />
        </div>

        <div className="lg:col-span-7 lg:sticky lg:top-4">
          <ChordTimeline
            bars={coloredBars}
            beatsPerBar={song.beatsPerBar}
            selectedChord={activeChordSymbol}
            activeBarIndex={activeBarIndex}
            activeTimeSec={isAudioPlaying ? audioTimeSec : undefined}
            loopRange={loopRange}
            barsPerSegment={barsPerSegment}
            lyrics={song.lyrics}
            lyricsSource={song.lyricsSource}
            onSelectChord={(symbol) => {
              setActiveChordSymbol(symbol);
              if (!isAudioPlaying && !isSynthPlaying) {
                handlePreviewChord(symbol);
              }
            }}
            onSeekBar={handleSeekBar}
            onChangeLoopRange={setLoopRange}
            onChangeBarsPerSegment={setBarsPerSegment}
          />
        </div>
      </div>
    </div>
  );
}
