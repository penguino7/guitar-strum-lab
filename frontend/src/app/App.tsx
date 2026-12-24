import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Guitar, Minus, Plus } from 'lucide-react';
import { MOCK_SONGS } from '@/lib/mockSong';
import type { ColorLevel, RhythmPattern, RhythmStyle } from '@/types/song';
import {
  buildColoredBars,
  ChordSummaryPanel,
  ChordTimeline,
  getGuitarVoicing,
  summarizeChords,
  voicingToMidiNotes,
  type LoopRange,
} from '@/features/chord-harmony';
import {
  getPatternsForStyle,
  resolvePatternForBar,
  RhythmPatternPanel,
  RHYTHM_STYLE_META,
  type VariationMode,
} from '@/features/rhythm-variations';
import {
  guitarAudio,
  GuitarPlaybackScheduler,
  PlayerBar,
  type GuitarTone,
  type PlayableBar,
  type PlaybackStateSnapshot,
} from '@/features/guitar-player';
import { PracticeStudio, type PracticeLaunchPayload } from '@/features/practice';

type ActiveTab = 'song' | 'practice';

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('song');
  const [practicePayload, setPracticePayload] = useState<PracticeLaunchPayload | null>(null);

  const [selectedSongIdx, setSelectedSongIdx] = useState(0);
  const song = MOCK_SONGS[selectedSongIdx];

  // State hợp âm & Capo
  const [capo, setCapo] = useState<number>(song.suggestedCapo);
  const [colorLevel, setColorLevel] = useState<ColorLevel>('acoustic');
  const [selectedChord, setSelectedChord] = useState<string>('');
  const [selectedColorNote, setSelectedColorNote] = useState<string | undefined>(undefined);
  const [loopRange, setLoopRange] = useState<LoopRange | null>(null);
  const [barsPerSegment, setBarsPerSegment] = useState<number>(4);

  // State điệu & biến thể
  const [selectedStyle, setSelectedStyle] = useState<RhythmStyle>(song.suggestedRhythm);
  const [variationMode, setVariationMode] = useState<VariationMode>('auto');
  const [fixedPatternId, setFixedPatternId] = useState<string>(
    getPatternsForStyle(song.suggestedRhythm)[0].id,
  );

  // State bộ phát tiếng Guitar
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [bpm, setBpm] = useState<number>(song.bpm);
  const [guitarTone, setGuitarTone] = useState<GuitarTone>('acoustic_guitar_steel');
  const [metronomeEnabled, setMetronomeEnabled] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(85);
  const [activeBarIndex, setActiveBarIndex] = useState<number | undefined>(undefined);
  const [activeStepIndex, setActiveStepIndex] = useState<number | undefined>(undefined);
  const [playingChordSymbol, setPlayingChordSymbol] = useState<string | undefined>(undefined);
  const [playingPattern, setPlayingPattern] = useState<RhythmPattern | undefined>(undefined);

  const schedulerRef = useRef<GuitarPlaybackScheduler | null>(null);

  const { playKey, coloredBars } = useMemo(
    () => buildColoredBars(song.bars, song.key, capo, colorLevel),
    [song.bars, song.key, capo, colorLevel],
  );

  const chordSummary = useMemo(
    () => summarizeChords(coloredBars, playKey),
    [coloredBars, playKey],
  );

  const effectiveSelectedChord = useMemo(() => {
    if (chordSummary.some((c) => c.symbol === selectedChord)) {
      return selectedChord;
    }
    return chordSummary[0]?.symbol ?? playKey;
  }, [chordSummary, selectedChord, playKey]);

  const playableBars: PlayableBar[] = useMemo(
    () =>
      coloredBars.map((bar) => ({
        barIndex: bar.barIndex,
        pattern: resolvePatternForBar(selectedStyle, bar.energy, variationMode, fixedPatternId),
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
    [coloredBars, selectedStyle, variationMode, fixedPatternId, capo],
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

  useEffect(() => {
    const scheduler = new GuitarPlaybackScheduler(
      guitarAudio,
      () => snapshotRef.current,
      (evt) => {
        setActiveBarIndex(evt.barIndex);
        setActiveStepIndex(evt.stepIndex);
        setPlayingChordSymbol(evt.chordSymbol);
        setPlayingPattern(evt.pattern);
      },
      () => {
        setIsPlaying(false);
        setActiveBarIndex(undefined);
        setActiveStepIndex(undefined);
        setPlayingChordSymbol(undefined);
        setPlayingPattern(undefined);
      },
    );
    schedulerRef.current = scheduler;
    return () => {
      scheduler.stop();
    };
  }, []);

  const handleSwitchTab = (tab: ActiveTab) => {
    schedulerRef.current?.stop();
    setActiveTab(tab);
  };

  const handleSendToPractice = () => {
    schedulerRef.current?.stop();
    // Ưu tiên lấy đoạn Loop đang chọn, nếu không thì lấy 4 ô đầu của Chorus (hoặc 4 ô đầu bài)
    const sliceBars = loopRange
      ? coloredBars.slice(loopRange.startBar, loopRange.endBar + 1)
      : coloredBars.filter((b) => b.section === 'chorus').slice(0, 4).length > 0
        ? coloredBars.filter((b) => b.section === 'chorus').slice(0, 4)
        : coloredBars.slice(0, 4);

    const progressionText = sliceBars
      .map((bar) => bar.chords.map((c) => c.baseChord).join(' '))
      .join(', ');

    setPracticePayload({
      title: song.title,
      progressionText,
      key: playKey,
      style: selectedStyle,
      timeSignature: song.timeSignature,
      beatsPerBar: song.beatsPerBar,
      bpm: Math.max(50, bpm - 5),
      colorLevel,
    });
    setActiveTab('practice');
  };

  const handleTogglePlay = async () => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;

    if (isPlaying) {
      scheduler.stop();
      return;
    }

    setIsLoadingAudio(true);
    try {
      guitarAudio.setTone(guitarTone);
      guitarAudio.setVolume(volume / 100);
      await guitarAudio.ensureLoaded(guitarTone);
      setIsPlaying(true);
      await scheduler.start(loopRange ? loopRange.startBar : 0);
    } finally {
      setIsLoadingAudio(false);
    }
  };

  const handlePreviewChord = (symbol: string) => {
    const voicing = getGuitarVoicing(symbol);
    guitarAudio.setTone(guitarTone);
    guitarAudio.setVolume(volume / 100);
    void guitarAudio.previewChord(voicingToMidiNotes(voicing, capo), voicing.bassString);
  };

  const handleSwitchSong = (idx: number) => {
    schedulerRef.current?.stop();
    const nextSong = MOCK_SONGS[idx];
    setSelectedSongIdx(idx);
    setCapo(nextSong.suggestedCapo);
    setBpm(nextSong.bpm);
    setSelectedChord('');
    setSelectedColorNote(undefined);
    setLoopRange(null);
    setSelectedStyle(nextSong.suggestedRhythm);
    setVariationMode('auto');
    setFixedPatternId(getPatternsForStyle(nextSong.suggestedRhythm)[0].id);
  };

  const handleChangeStyle = (nextStyle: RhythmStyle) => {
    setSelectedStyle(nextStyle);
    const patterns = getPatternsForStyle(nextStyle);
    setFixedPatternId(patterns[0].id);
  };

  const handleChangeTone = (nextTone: GuitarTone) => {
    setGuitarTone(nextTone);
    guitarAudio.setTone(nextTone);
  };

  const handleChangeVolume = (nextVol: number) => {
    setVolume(nextVol);
    guitarAudio.setVolume(nextVol / 100);
  };

  const previewEnergy = loopRange ? coloredBars[loopRange.startBar]?.energy ?? 'low' : 'low';
  const activePattern =
    isPlaying && playingPattern
      ? playingPattern
      : resolvePatternForBar(selectedStyle, previewEnergy, variationMode, fixedPatternId);

  return (
    <div className="min-h-screen bg-paper text-ink">
      {/* Thanh điều hướng than đậm bo góc */}
      <div className="mx-auto max-w-6xl px-4 pt-4 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-nav-dark px-5 py-3.5 text-[#f7f4ec] shadow-sm">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-brand/25 text-[#5cc3dc]">
              <Guitar className="h-4 w-4" />
            </div>
            <span className="text-sm font-bold tracking-wide uppercase">Guitar Strum Lab</span>
          </div>

          <nav className="flex items-center gap-2 text-xs font-semibold tracking-wider uppercase">
            <button
              type="button"
              onClick={() => handleSwitchTab('song')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 transition ${
                activeTab === 'song'
                  ? 'bg-amber-400/15 text-amber-400'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              Chi tiết bài hát
            </button>
            <button
              type="button"
              onClick={() => handleSwitchTab('practice')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 transition ${
                activeTab === 'practice'
                  ? 'bg-amber-400/15 text-amber-400'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              Luyện tập tự do
            </button>
          </nav>

          {activeTab === 'song' ? (
            <div className="flex gap-1.5">
              {MOCK_SONGS.map((item, idx) => (
                <button
                  key={item.videoId}
                  type="button"
                  onClick={() => handleSwitchSong(idx)}
                  className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    idx === selectedSongIdx
                      ? 'bg-teal-brand text-white'
                      : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
                  }`}
                >
                  Demo {idx + 1} ({item.timeSignature})
                </button>
              ))}
            </div>
          ) : (
            <span className="text-xs font-medium text-zinc-400">
              Chế độ tự do · Biến thể tay phải
            </span>
          )}
        </header>
      </div>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
        {activeTab === 'practice' ? (
          <PracticeStudio initialPayload={practicePayload} />
        ) : (
          <>
            {/* Card thông tin bài hát + điều khiển Capo nhanh */}
            <section className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-extrabold tracking-tight text-ink sm:text-3xl">
                    {song.title}
                  </h1>
                  {song.artist && <p className="mt-1 text-sm text-ink-muted">{song.artist}</p>}

                  <div className="mt-4 flex flex-wrap items-center gap-2 text-xs font-semibold">
                    <span className="rounded-full bg-cell px-3 py-1.5 text-ink">
                      Tông {song.key}
                    </span>
                    <span className="rounded-full bg-cell px-3 py-1.5 text-ink">
                      ~{song.bpm} BPM
                    </span>
                    <span className="rounded-full bg-cell px-3 py-1.5 text-ink">
                      {song.beatsPerBar} phách/ô
                    </span>
                    <span className="rounded-full bg-cell px-3 py-1.5 text-ink">
                      {song.bars.length} ô
                    </span>
                    <span className="rounded-full bg-teal-soft px-3 py-1.5 text-teal-brand">
                      {capo === 0
                        ? `Tông gốc · bấm thế ${playKey}`
                        : `Capo ${capo} · bấm thế ${playKey}`}
                    </span>
                  </div>
                </div>

                {/* Bộ chỉnh Capo nhanh + Nút gửi sang Phòng luyện tập */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex overflow-hidden rounded-xl border border-border-warm bg-white text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => setCapo(0)}
                      className={`cursor-pointer px-3 py-2 transition ${
                        capo === 0 ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                      }`}
                    >
                      Tông gốc
                    </button>
                    {song.suggestedCapo > 0 && (
                      <button
                        type="button"
                        onClick={() => setCapo(song.suggestedCapo)}
                        className={`cursor-pointer border-l border-border-warm px-3 py-2 transition ${
                          capo === song.suggestedCapo
                            ? 'bg-teal-brand text-white'
                            : 'text-ink hover:bg-cell'
                        }`}
                      >
                        Capo {song.suggestedCapo} (thế {song.playKey})
                      </button>
                    )}
                  </div>

                  <div className="inline-flex items-center rounded-xl border border-border-warm bg-white text-xs font-semibold">
                    <button
                      type="button"
                      onClick={() => setCapo((c) => Math.max(0, c - 1))}
                      className="cursor-pointer px-2.5 py-2 text-ink hover:bg-cell"
                      title="Giảm ngăn Capo"
                    >
                      <Minus className="h-3.5 w-3.5" />
                    </button>
                    <span className="min-w-[68px] text-center text-ink">Capo {capo}</span>
                    <button
                      type="button"
                      onClick={() => setCapo((c) => Math.min(9, c + 1))}
                      className="cursor-pointer px-2.5 py-2 text-ink hover:bg-cell"
                      title="Tăng ngăn Capo"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={handleSendToPractice}
                    className="cursor-pointer inline-flex items-center gap-1.5 rounded-xl bg-nav-dark px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-teal-brand"
                  >
                    Tập vòng bài này
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </section>

            {/* Bố cục 2 cột */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <section className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
                <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
                  Điệu nên đệm
                </h2>
                <div className="mt-4 space-y-3">
                  {(song.rhythmPredictions ?? []).map((pred, idx) => {
                    const pct = Math.round(pred.confidence * 100);
                    const isSelected = pred.style === selectedStyle;
                    return (
                      <div
                        key={pred.style}
                        className={`rounded-xl border p-4 transition ${
                          isSelected
                            ? 'border-teal-brand bg-teal-soft/45'
                            : 'border-border-warm bg-cell/50'
                        }`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-bold text-ink">
                            {idx + 1}. {RHYTHM_STYLE_META[pred.style].label}
                          </span>
                          <span className="rounded-full border border-border-warm bg-white px-2.5 py-0.5 text-xs font-bold text-ink">
                            {pct}%
                          </span>
                        </div>
                        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-border-warm/70">
                          <div
                            className="h-full rounded-full bg-teal-brand"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        {pred.reason && (
                          <p className="mt-2.5 text-xs leading-relaxed text-ink-muted">
                            {pred.reason}
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={() => handleChangeStyle(pred.style)}
                          className={`cursor-pointer mt-3 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                            isSelected
                              ? 'bg-nav-dark text-white'
                              : 'border border-border-warm bg-white text-ink hover:border-teal-brand/60'
                          }`}
                        >
                          {isSelected
                            ? `Đang dùng mẫu ${RHYTHM_STYLE_META[pred.style].label}`
                            : `Chọn mẫu ${RHYTHM_STYLE_META[pred.style].label}`}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>

              <ChordSummaryPanel
                chords={chordSummary}
                selectedChord={effectiveSelectedChord}
                selectedColorNote={selectedColorNote}
                colorLevel={colorLevel}
                capo={capo}
                onSelectChord={(symbol) => {
                  setSelectedChord(symbol);
                  const found = coloredBars
                    .flatMap((b) => b.chords)
                    .find((c) => c.displayChord === symbol);
                  setSelectedColorNote(found?.colorNote);
                  handlePreviewChord(symbol);
                }}
                onChangeColorLevel={(nextLevel) => {
                  setColorLevel(nextLevel);
                  setSelectedColorNote(undefined);
                }}
                onPreviewChord={handlePreviewChord}
              />
            </div>

            <RhythmPatternPanel
              timeSignature={song.timeSignature}
              beatsPerBar={song.beatsPerBar}
              selectedStyle={selectedStyle}
              variationMode={variationMode}
              activePattern={activePattern}
              activeStepIndex={activeStepIndex}
              onChangeStyle={handleChangeStyle}
              onChangeVariationMode={setVariationMode}
              onSelectPattern={setFixedPatternId}
            />

            <PlayerBar
              isPlaying={isPlaying}
              isLoadingAudio={isLoadingAudio}
              bpm={bpm}
              originalBpm={song.bpm}
              guitarTone={guitarTone}
              metronomeEnabled={metronomeEnabled}
              volume={volume}
              activeBarIndex={activeBarIndex}
              activeChordSymbol={playingChordSymbol}
              activePatternName={activePattern.name}
              onTogglePlay={() => void handleTogglePlay()}
              onChangeBpm={setBpm}
              onChangeTone={handleChangeTone}
              onToggleMetronome={() => setMetronomeEnabled((m) => !m)}
              onChangeVolume={handleChangeVolume}
            />

            <ChordTimeline
              bars={coloredBars}
              beatsPerBar={song.beatsPerBar}
              selectedChord={effectiveSelectedChord}
              activeBarIndex={activeBarIndex}
              loopRange={loopRange}
              barsPerSegment={barsPerSegment}
              onSelectChord={(symbol, colorNote) => {
                setSelectedChord(symbol);
                setSelectedColorNote(colorNote);
                handlePreviewChord(symbol);
              }}
              onChangeLoopRange={setLoopRange}
              onChangeBarsPerSegment={setBarsPerSegment}
            />
          </>
        )}
      </main>
    </div>
  );
}
