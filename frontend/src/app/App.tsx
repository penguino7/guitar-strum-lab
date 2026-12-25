import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Guitar, Headphones, Loader2, Minus, Plus, Sparkles } from 'lucide-react';
import { resolveMediaUrl } from '@/lib/apiClient';
import { MOCK_SONGS } from '@/lib/mockSong';
import type {
  AnalysisJobStatus,
  ColorLevel,
  RhythmPattern,
  RhythmStyle,
  SongAnalysis,
} from '@/types/song';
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
  CompactPatternStrip,
  DiscoveredPatternsPanel,
  resolvePatternForSongBar,
  RHYTHM_STYLE_META,
  type GrooveDisplayMode,
} from '@/features/rhythm-variations';
import {
  guitarAudio,
  GuitarPlaybackScheduler,
  PlayerBar,
  type GuitarTone,
  type PlayableBar,
  type PlaybackStateSnapshot,
} from '@/features/guitar-player';
import { SongPracticeStudio } from '@/features/practice';
import {
  fetchJobStatus,
  fetchSongById,
  fetchSongLyrics,
  SongLibraryPanel,
  startAiEnhanceSong,
  updateSongLyrics,
} from '@/features/song-analysis';

type ActiveTab = 'library' | 'song' | 'practice';
type AudioTrackMode = 'original' | 'vocals' | 'accompaniment' | 'guitar';

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('library');
  const [practiceStartStep, setPracticeStartStep] = useState<'left-hand' | 'right-hand' | 'full-song'>('left-hand');
  const [practiceInitialPatternId, setPracticeInitialPatternId] = useState<string | undefined>(undefined);

  const [song, setSong] = useState<SongAnalysis>(MOCK_SONGS[0]);

  // State hợp âm & Capo
  const [capo, setCapo] = useState<number>(song.suggestedCapo);
  const [colorLevel, setColorLevel] = useState<ColorLevel>('acoustic');
  const [selectedChord, setSelectedChord] = useState<string>('');
  const [selectedColorNote, setSelectedColorNote] = useState<string | undefined>(undefined);
  const [loopRange, setLoopRange] = useState<LoopRange | null>(null);
  const [barsPerSegment, setBarsPerSegment] = useState<number>(4);

  // State điệu gợi ý đang chọn & ưu tiên Groove bản thu (Section Groove Folding)
  const [selectedStyle, setSelectedStyle] = useState<RhythmStyle>(song.suggestedRhythm);
  const [grooveMode, setGrooveMode] = useState<GrooveDisplayMode>('groove');

  // State bộ phát tiếng Guitar
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [bpm, setBpm] = useState<number>(Math.round(song.bpm));
  const [guitarTone, setGuitarTone] = useState<GuitarTone>('acoustic_guitar_steel');
  const [metronomeEnabled, setMetronomeEnabled] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(85);
  const [activeBarIndex, setActiveBarIndex] = useState<number | undefined>(undefined);
  const [activeStepIndex, setActiveStepIndex] = useState<number | undefined>(undefined);
  const [playingChordSymbol, setPlayingChordSymbol] = useState<string | undefined>(undefined);
  const [playingPattern, setPlayingPattern] = useState<RhythmPattern | undefined>(undefined);

  // Đồng bộ Bản thu gốc (<audio>) với lưới hợp âm & Loop đoạn
  const originalAudioRef = useRef<HTMLAudioElement | null>(null);
  const [isOriginalPlaying, setIsOriginalPlaying] = useState(false);
  const [originalTimeSec, setOriginalTimeSec] = useState<number | undefined>(undefined);
  const [audioSpeed, setAudioSpeed] = useState<number>(1);
  const [audioTrack, setAudioTrack] = useState<AudioTrackMode>('original');
  const [isFetchingLyrics, setIsFetchingLyrics] = useState(false);
  const [lyricsError, setLyricsError] = useState<string | null>(null);

  // Tiến trình nâng cấp AI GPU (Demucs tách giọng + Whisper khớp lời) ngay trong trang bài hát
  const [aiEnhanceJob, setAiEnhanceJob] = useState<AnalysisJobStatus | null>(null);
  const [aiEnhanceError, setAiEnhanceError] = useState<string | null>(null);
  const aiPollRef = useRef<number | null>(null);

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

  const hasSongGrooves =
    (song.pickingDiscovery?.patterns.length ?? 0) > 0 || (song.sectionGrooves?.length ?? 0) > 0;
  const effectiveGrooveMode: GrooveDisplayMode = hasSongGrooves ? grooveMode : 'preset';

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
          preferSongGroove: effectiveGrooveMode === 'groove',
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
    [
      coloredBars,
      selectedStyle,
      song.pickingDiscovery,
      song.sectionGrooves,
      song.timeSignature,
      effectiveGrooveMode,
      capo,
    ],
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
      if (aiPollRef.current !== null) {
        window.clearInterval(aiPollRef.current);
      }
    };
  }, []);

  const handleOpenSong = (nextSong: SongAnalysis) => {
    schedulerRef.current?.stop();
    originalAudioRef.current?.pause();
    if (aiPollRef.current !== null) {
      window.clearInterval(aiPollRef.current);
      aiPollRef.current = null;
    }
    setIsOriginalPlaying(false);
    setOriginalTimeSec(undefined);
    setAudioSpeed(1);
    setAudioTrack('original');
    setSong(nextSong);
    setCapo(nextSong.suggestedCapo);
    setBpm(Math.max(40, Math.min(150, Math.round(nextSong.bpm))));
    setSelectedChord('');
    setSelectedColorNote(undefined);
    setLoopRange(null);
    setSelectedStyle(nextSong.suggestedRhythm);
    setGrooveMode(
      (nextSong.pickingDiscovery?.patterns.length ?? 0) > 0 ||
        (nextSong.sectionGrooves?.length ?? 0) > 0
        ? 'groove'
        : 'preset',
    );
    setLyricsError(null);
    setAiEnhanceJob(null);
    setAiEnhanceError(null);
    setActiveTab('song');
  };

  const isDemoSong = MOCK_SONGS.some((m) => m.videoId === song.videoId);

  const handleSwitchAudioTrack = (nextTrack: AudioTrackMode) => {
    if (nextTrack === audioTrack) return;
    const prevEl = originalAudioRef.current;
    const savedTime = prevEl ? prevEl.currentTime : 0;
    const wasPlaying = prevEl ? !prevEl.paused : false;
    setAudioTrack(nextTrack);

    window.setTimeout(() => {
      const nextEl = originalAudioRef.current;
      if (!nextEl) return;
      nextEl.playbackRate = audioSpeed;
      const seekAndResume = () => {
        try {
          nextEl.currentTime = savedTime;
        } catch {
          // ignore if metadata not yet ready
        }
        if (wasPlaying) {
          void nextEl.play();
        }
      };
      if (nextEl.readyState >= 1) {
        seekAndResume();
      } else {
        nextEl.addEventListener('loadedmetadata', seekAndResume, { once: true });
      }
    }, 30);
  };

  const handleStartAiEnhance = async () => {
    if (isDemoSong) return;
    if (aiPollRef.current !== null) {
      window.clearInterval(aiPollRef.current);
      aiPollRef.current = null;
    }
    setAiEnhanceError(null);
    try {
      const job = await startAiEnhanceSong(song.videoId, {
        runDemucs: true,
        runWhisper: true,
        runTab: true,
      });
      setAiEnhanceJob(job);

      aiPollRef.current = window.setInterval(async () => {
        try {
          const latest = await fetchJobStatus(job.jobId);
          setAiEnhanceJob(latest);
          if (latest.status === 'done') {
            if (aiPollRef.current !== null) {
              window.clearInterval(aiPollRef.current);
              aiPollRef.current = null;
            }
            const refreshed = await fetchSongById(song.videoId);
            setSong(refreshed);
            setBpm(Math.max(40, Math.min(150, Math.round(refreshed.bpm))));
            setCapo(refreshed.suggestedCapo);
            setSelectedStyle(refreshed.suggestedRhythm);
            if ((refreshed.sectionGrooves?.length ?? 0) > 0) {
              setGrooveMode('groove');
            }
          } else if (latest.status === 'error') {
            if (aiPollRef.current !== null) {
              window.clearInterval(aiPollRef.current);
              aiPollRef.current = null;
            }
            setAiEnhanceError(latest.error || latest.message || 'Phân tích AI GPU thất bại.');
          }
        } catch (err) {
          if (aiPollRef.current !== null) {
            window.clearInterval(aiPollRef.current);
            aiPollRef.current = null;
          }
          setAiEnhanceError(err instanceof Error ? err.message : 'Mất kết nối khi theo dõi tiến độ.');
        }
      }, 1000);
    } catch (err) {
      setAiEnhanceError(err instanceof Error ? err.message : 'Không thể khởi chạy phân tích AI GPU.');
    }
  };

  const handleFetchLyrics = async (options?: {
    query?: string;
    source?: 'auto' | 'youtube' | 'lrclib';
  }) => {
    setIsFetchingLyrics(true);
    setLyricsError(null);
    try {
      const updated = await fetchSongLyrics(song.videoId, options);
      setSong(updated);
    } catch (err) {
      setLyricsError(err instanceof Error ? err.message : 'Không tải được lời bài hát.');
    } finally {
      setIsFetchingLyrics(false);
    }
  };

  const handleSaveCustomLrc = async (rawLrc: string) => {
    setIsFetchingLyrics(true);
    setLyricsError(null);
    try {
      const updated = await updateSongLyrics(song.videoId, { rawLrc });
      setSong(updated);
    } catch (err) {
      setLyricsError(err instanceof Error ? err.message : 'Không lưu được lời bài hát.');
    } finally {
      setIsFetchingLyrics(false);
    }
  };

  const handleShiftLyrics = async (offsetSeconds: number, fromIndex = 0) => {
    setIsFetchingLyrics(true);
    setLyricsError(null);
    try {
      const updated = await updateSongLyrics(song.videoId, { offsetSeconds, fromIndex });
      setSong(updated);
    } catch (err) {
      setLyricsError(err instanceof Error ? err.message : 'Không dịch được mốc thời gian lời.');
    } finally {
      setIsFetchingLyrics(false);
    }
  };

  const handleSwitchTab = (tab: ActiveTab) => {
    schedulerRef.current?.stop();
    originalAudioRef.current?.pause();
    setIsOriginalPlaying(false);
    setActiveTab(tab);
  };

  // Vòng lặp requestAnimationFrame mượt 60fps đồng bộ Bản thu gốc -> Lưới hợp âm + Cách đánh + Sơ đồ tay + Loop
  useEffect(() => {
    if (!isOriginalPlaying) return;

    let rafId = 0;
    const tick = () => {
      const audioEl = originalAudioRef.current;
      if (!audioEl || audioEl.paused) {
        setIsOriginalPlaying(false);
        return;
      }

      const nowSec = audioEl.currentTime;
      setOriginalTimeSec(nowSec);

      // Tự lặp lại nếu đang bật "Tập từng đoạn"
      if (loopRange) {
        const startBarObj = coloredBars[loopRange.startBar];
        const endBarObj = coloredBars[loopRange.endBar];
        if (startBarObj && endBarObj) {
          if (nowSec < startBarObj.start - 0.05 || nowSec >= endBarObj.end) {
            audioEl.currentTime = startBarObj.start;
          }
        }
      }

      // Tìm đúng ô nhịp & hợp âm đang chạy
      const currentBar = coloredBars.find((b) => nowSec >= b.start && nowSec < b.end);
      if (currentBar) {
        setActiveBarIndex(currentBar.barIndex);
        const barPattern = resolvePatternForSongBar({
          style: selectedStyle,
          barEnergy: currentBar.energy,
          barSection: currentBar.section,
          sectionGrooves: song.sectionGrooves,
          timeSignature: song.timeSignature,
          preferSongGroove: effectiveGrooveMode === 'groove',
        });
        setPlayingPattern(barPattern);

        const barDur = Math.max(0.05, currentBar.end - currentBar.start);
        const rel = Math.max(0, Math.min(0.999, (nowSec - currentBar.start) / barDur));
        setActiveStepIndex(Math.floor(rel * barPattern.steps.length));

        // Xác định hợp âm đúng tại phách hiện tại
        const currentBeat = Math.floor(rel * song.beatsPerBar) + 1;
        let currentChordEvt = currentBar.chords[0];
        for (const evt of currentBar.chords) {
          if (evt.beat <= currentBeat) currentChordEvt = evt;
        }
        if (currentChordEvt) {
          setPlayingChordSymbol(currentChordEvt.displayChord);
          setSelectedChord(currentChordEvt.displayChord);
          setSelectedColorNote(currentChordEvt.colorNote);
        }
      }

      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [
    isOriginalPlaying,
    coloredBars,
    loopRange,
    selectedStyle,
    song.beatsPerBar,
    song.sectionGrooves,
    song.timeSignature,
    effectiveGrooveMode,
  ]);

  const handleSeekOriginalBar = (barIndex: number) => {
    const audioEl = originalAudioRef.current;
    const targetBar = coloredBars[barIndex];
    if (!audioEl || !targetBar) return;
    audioEl.currentTime = targetBar.start;
    setActiveBarIndex(barIndex);
  };

  const handleSeekOriginalTime = (sec: number) => {
    const audioEl = originalAudioRef.current;
    if (!audioEl) return;
    audioEl.currentTime = Math.max(0, sec);
  };

  const handleChangeAudioSpeed = (rate: number) => {
    setAudioSpeed(rate);
    if (originalAudioRef.current) {
      originalAudioRef.current.playbackRate = rate;
    }
  };

  const handleSendToPractice = () => {
    schedulerRef.current?.stop();
    originalAudioRef.current?.pause();
    setIsOriginalPlaying(false);
    setPracticeStartStep('left-hand');
    setPracticeInitialPatternId(undefined);
    setActiveTab('practice');
  };

  const handlePracticeDiscoveredPattern = (pattern: RhythmPattern) => {
    schedulerRef.current?.stop();
    originalAudioRef.current?.pause();
    setIsOriginalPlaying(false);
    setPracticeStartStep('right-hand');
    setPracticeInitialPatternId(pattern.id);
    setActiveTab('practice');
  };

  const handleTogglePlay = async () => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;

    if (isPlaying) {
      scheduler.stop();
      return;
    }

    // Dừng bản thu gốc nếu đang phát để tránh 2 luồng tiếng đè lên nhau
    if (originalAudioRef.current && !originalAudioRef.current.paused) {
      originalAudioRef.current.pause();
      setIsOriginalPlaying(false);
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

  const handleChangeStyle = (nextStyle: RhythmStyle) => {
    setSelectedStyle(nextStyle);
    setGrooveMode('preset');
  };

  const handleChangeTone = (nextTone: GuitarTone) => {
    setGuitarTone(nextTone);
    guitarAudio.setTone(nextTone);
  };

  const handleChangeVolume = (nextVol: number) => {
    setVolume(nextVol);
    guitarAudio.setVolume(nextVol / 100);
  };

  const previewBar = loopRange ? coloredBars[loopRange.startBar] : coloredBars[0];
  const activePattern =
    (isPlaying || isOriginalPlaying) && playingPattern
      ? playingPattern
      : resolvePatternForSongBar({
          style: selectedStyle,
          barEnergy: previewBar?.energy ?? 'low',
          barSection: previewBar?.section,
          sectionGrooves: song.sectionGrooves,
          timeSignature: song.timeSignature,
          preferSongGroove: effectiveGrooveMode === 'groove',
        });

  const originalAudioUrl = resolveMediaUrl(song.audioUrls?.original);
  const vocalsAudioUrl = resolveMediaUrl(song.audioUrls?.vocals);
  const accompanimentAudioUrl = resolveMediaUrl(song.audioUrls?.accompaniment);
  const guitarAudioUrl = resolveMediaUrl(song.audioUrls?.guitar);
  const hasSeparatedStems = Boolean(vocalsAudioUrl && accompanimentAudioUrl);
  const hasTabNotes = (song.tabNotes?.length ?? 0) > 0;
  const activeAudioUrl =
    audioTrack === 'guitar' && guitarAudioUrl
      ? guitarAudioUrl
      : audioTrack === 'vocals' && vocalsAudioUrl
        ? vocalsAudioUrl
        : audioTrack === 'accompaniment' && accompanimentAudioUrl
          ? accompanimentAudioUrl
          : originalAudioUrl;
  const isAiEnhancing =
    aiEnhanceJob?.status === 'queued' || aiEnhanceJob?.status === 'running';

  return (
    <div className="min-h-screen bg-paper text-ink">
      {/* Thanh điều hướng than đậm bo góc */}
      <div className="mx-auto max-w-[1440px] px-4 pt-3.5 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-nav-dark px-5 py-3 text-[#f7f4ec] shadow-sm">
          <button
            type="button"
            onClick={() => handleSwitchTab('library')}
            className="cursor-pointer flex items-center gap-2.5"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-brand/25 text-[#5cc3dc]">
              <Guitar className="h-4 w-4" />
            </div>
            <span className="text-sm font-bold tracking-wide uppercase">Guitar Strum Lab</span>
          </button>

          <nav className="flex items-center gap-1.5 text-xs font-semibold tracking-wider uppercase">
            <button
              type="button"
              onClick={() => handleSwitchTab('library')}
              className={`cursor-pointer rounded-lg px-3 py-1.5 transition ${
                activeTab === 'library'
                  ? 'bg-amber-400/15 text-amber-400'
                  : 'text-zinc-300 hover:text-white'
              }`}
            >
              Chọn bài
            </button>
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
              Luyện tập
            </button>
          </nav>

          <div className="hidden text-xs text-zinc-400 md:block">
            {activeTab === 'song' ? (
              <span className="max-w-[200px] truncate inline-block align-bottom">
                {song.title}
              </span>
            ) : (
              <span>MIR · Hợp âm màu · Biến thể</span>
            )}
          </div>
        </header>
      </div>

      <main className="mx-auto max-w-[1440px] space-y-4 px-4 py-4 sm:px-6">
        {activeTab === 'library' && (
          <div className="mx-auto max-w-6xl">
            <SongLibraryPanel onOpenSong={handleOpenSong} />
          </div>
        )}

        {activeTab === 'practice' && (
          <SongPracticeStudio
            song={song}
            capo={capo}
            colorLevel={colorLevel}
            selectedStyle={selectedStyle}
            guitarTone={guitarTone}
            volume={volume}
            initialStep={practiceStartStep}
            initialPatternId={practiceInitialPatternId}
            onChangeTone={handleChangeTone}
            onBackToSong={() => handleSwitchTab('song')}
            onGoToLibrary={() => handleSwitchTab('library')}
          />
        )}

        {activeTab === 'song' && (
          <>
            {/* Card thông tin bài hát + Capo + Nguồn nghe gọn trên đầu trang */}
            <section className="rounded-2xl border border-border-warm bg-card px-5 py-4 shadow-xs">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                    <h1 className="text-xl font-extrabold tracking-tight text-ink sm:text-2xl">
                      {song.title}
                    </h1>
                    {song.artist && <span className="text-xs font-medium text-ink-muted">{song.artist}</span>}
                  </div>

                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                    <span className="rounded-full bg-cell px-2.5 py-1 text-ink">
                      Tông {song.key}
                    </span>
                    <span className="rounded-full bg-cell px-2.5 py-1 text-ink">
                      ~{Math.round(song.bpm)} BPM
                    </span>
                    <span className="rounded-full bg-cell px-2.5 py-1 text-ink">
                      {song.beatsPerBar} phách/ô
                    </span>
                    <span className="rounded-full bg-cell px-2.5 py-1 text-ink">
                      {song.bars.length} ô
                    </span>
                    <span className="rounded-full bg-teal-soft px-2.5 py-1 text-teal-brand">
                      {capo === 0
                        ? `Tông gốc · bấm thế ${playKey}`
                        : `Capo ${capo} · bấm thế ${playKey}`}
                    </span>
                    {song.processingSeconds !== undefined && (
                      <span className="text-[11px] font-normal text-ink-muted">
                        · {song.processingSeconds}s
                      </span>
                    )}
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

                  {!isDemoSong && (
                    <button
                      type="button"
                      disabled={isAiEnhancing}
                      onClick={() => void handleStartAiEnhance()}
                      title="Tách 6-stem Vocals/Guitar (Demucs GPU) + bóc Tab 6 dây (Basic Pitch) + căn lời chuẩn (Forced Alignment GPU)"
                      className="cursor-pointer inline-flex items-center gap-1.5 rounded-xl border border-teal-brand/40 bg-teal-soft px-3.5 py-2 text-xs font-bold text-teal-brand transition hover:bg-teal-brand hover:text-white disabled:cursor-not-allowed disabled:opacity-60"
                    >
                      {isAiEnhancing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      {hasSeparatedStems && hasTabNotes
                        ? 'Chạy lại AI GPU'
                        : hasSeparatedStems
                          ? 'Bóc Tab 6 dây & Guitar (GPU)'
                          : 'Tách Guitar, Tab & Lời AI (GPU)'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleSendToPractice}
                    className="cursor-pointer inline-flex items-center gap-1.5 rounded-xl bg-nav-dark px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-teal-brand"
                  >
                    Vào luyện tập
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Thanh tiến độ nâng cấp AI GPU (Demucs + Whisper) */}
              {aiEnhanceJob && isAiEnhancing && (
                <div className="mt-4 rounded-xl border border-teal-brand/25 bg-teal-soft/65 p-3.5">
                  <div className="flex items-center justify-between text-xs font-bold text-teal-brand">
                    <span className="inline-flex items-center gap-2">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      {aiEnhanceJob.message}
                    </span>
                    <span>{aiEnhanceJob.progress}%</span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white">
                    <div
                      className="h-full rounded-full bg-teal-brand transition-all duration-300"
                      style={{ width: `${Math.max(6, aiEnhanceJob.progress)}%` }}
                    />
                  </div>
                </div>
              )}

              {aiEnhanceError && (
                <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
                  {aiEnhanceError}
                </div>
              )}

              {/* Trình phát nhạc gốc / Chỉ giọng hát / Chỉ nhạc nền đồng bộ với Lưới hợp âm, Sơ đồ tay & Loop */}
              {activeAudioUrl && (
                <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-border-warm bg-cell/70 px-4 py-2.5">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-ink">
                    <Headphones className="h-4 w-4 text-teal-brand" />
                    {hasSeparatedStems ? 'Nguồn nghe' : 'Bản thu gốc'}
                  </span>

                  {hasSeparatedStems && (
                    <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white text-xs font-semibold">
                      {(
                        [
                          { id: 'original', label: 'Cả bài', available: true },
                          { id: 'guitar', label: 'Chỉ tiếng Guitar', available: Boolean(guitarAudioUrl) },
                          { id: 'vocals', label: 'Chỉ giọng hát', available: Boolean(vocalsAudioUrl) },
                          {
                            id: 'accompaniment',
                            label: 'Chỉ nhạc nền',
                            available: Boolean(accompanimentAudioUrl),
                          },
                        ] as const
                      )
                        .filter((opt) => opt.available)
                        .map((opt, idx) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleSwitchAudioTrack(opt.id)}
                            className={`cursor-pointer px-2.5 py-1.5 transition ${
                              idx > 0 ? 'border-l border-border-warm' : ''
                            } ${
                              audioTrack === opt.id
                                ? 'bg-teal-brand text-white'
                                : 'text-ink hover:bg-cell'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                    </div>
                  )}

                  <audio
                    ref={originalAudioRef}
                    key={activeAudioUrl}
                    controls
                    src={activeAudioUrl}
                    onPlay={() => {
                      schedulerRef.current?.stop();
                      if (originalAudioRef.current) {
                        originalAudioRef.current.playbackRate = audioSpeed;
                      }
                      setIsOriginalPlaying(true);
                    }}
                    onPause={() => setIsOriginalPlaying(false)}
                    onEnded={() => {
                      setIsOriginalPlaying(false);
                      setOriginalTimeSec(undefined);
                      setActiveBarIndex(undefined);
                      setActiveStepIndex(undefined);
                    }}
                    className="h-9 flex-1 min-w-[220px]"
                  />
                  <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white text-xs font-semibold">
                    {[0.5, 0.75, 0.85, 1].map((rate, i) => (
                      <button
                        key={rate}
                        type="button"
                        onClick={() => handleChangeAudioSpeed(rate)}
                        className={`cursor-pointer px-2.5 py-1.5 transition ${
                          i > 0 ? 'border-l border-border-warm' : ''
                        } ${audioSpeed === rate ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                      >
                        {Math.round(rate * 100)}%
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </section>

            {/* Bố cục Studio 2 cột: Trái (Tay phải + Sơ đồ 6 dây gọn tầm mắt) | Phải (Lời, Hợp âm & Tab 6 dây tự cuộn) */}
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
              {/* CỘT TRÁI: Gộp gọn Tay phải + Nghe mẫu thành 1 thẻ, đẩy Sơ đồ 6 dây lên ngay dưới */}
              <div className="space-y-4 lg:col-span-5">
                <CompactPatternStrip
                  pattern={activePattern}
                  beatsPerBar={song.beatsPerBar}
                  activeStepIndex={activeStepIndex}
                  hasSongGrooves={hasSongGrooves}
                  grooveMode={effectiveGrooveMode}
                  onChangeGrooveMode={setGrooveMode}
                  footer={
                    <PlayerBar
                      embedded
                      isPlaying={isPlaying}
                      isLoadingAudio={isLoadingAudio}
                      bpm={bpm}
                      originalBpm={Math.round(song.bpm)}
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
                  }
                />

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

                {song.pickingDiscovery && song.pickingDiscovery.patterns.length > 0 && (
                  <DiscoveredPatternsPanel
                    discovery={song.pickingDiscovery}
                    bars={coloredBars}
                    tabSource={song.tabSource}
                    bpm={bpm}
                    beatsPerBar={song.beatsPerBar}
                    timeSignature={song.timeSignature}
                    selectedStyle={selectedStyle}
                    capo={capo}
                    guitarTone={guitarTone}
                    volume={volume}
                    activeBarIndex={activeBarIndex}
                    guitarAudioUrl={guitarAudioUrl || originalAudioUrl}
                    onSeekBar={activeAudioUrl ? handleSeekOriginalBar : undefined}
                    onPracticePattern={handlePracticeDiscoveredPattern}
                  />
                )}

                <section className="rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
                  <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
                    Điệu nên đệm
                  </h2>
                  <div className="mt-3 space-y-2.5">
                    {(song.rhythmPredictions ?? []).map((pred, idx) => {
                      const pct = Math.round(pred.confidence * 100);
                      const isSelected = pred.style === selectedStyle;
                      return (
                        <div
                          key={pred.style}
                          className={`rounded-xl border p-3.5 transition ${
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
                          <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-border-warm/70">
                            <div
                              className="h-full rounded-full bg-teal-brand"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          {pred.reason && (
                            <p className="mt-2 text-xs leading-relaxed text-ink-muted">
                              {pred.reason}
                            </p>
                          )}
                          <button
                            type="button"
                            onClick={() => handleChangeStyle(pred.style)}
                            className={`cursor-pointer mt-2.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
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
              </div>

              {/* CỘT PHẢI: Hợp âm theo phách & Lời bài hát (đẩy lên trên cùng, sticky & tự cuộn mượt) */}
              <div className="lg:col-span-7 lg:sticky lg:top-4">
                <ChordTimeline
                  bars={coloredBars}
                  beatsPerBar={song.beatsPerBar}
                  selectedChord={effectiveSelectedChord}
                  activeBarIndex={activeBarIndex}
                  activeTimeSec={isOriginalPlaying ? originalTimeSec : undefined}
                  loopRange={loopRange}
                  barsPerSegment={barsPerSegment}
                  lyrics={song.lyrics}
                  lyricsSource={song.lyricsSource}
                  tabNotes={song.tabNotes}
                  tabSource={song.tabSource}
                  rightHandEvents={song.rightHandEvents}
                  practiceAudioUrl={guitarAudioUrl || originalAudioUrl}
                  practiceAudioLabel={guitarAudioUrl ? 'Tiếng Guitar gốc' : 'Bản thu gốc'}
                  capo={capo}
                  guitarTone={guitarTone}
                  volume={volume}
                  isAiEnhancing={isAiEnhancing}
                  canManageLyrics={!isDemoSong}
                  isFetchingLyrics={isFetchingLyrics}
                  lyricsError={lyricsError}
                  onSelectChord={(symbol, colorNote) => {
                    setSelectedChord(symbol);
                    setSelectedColorNote(colorNote);
                    if (!isOriginalPlaying) {
                      handlePreviewChord(symbol);
                    }
                  }}
                  onSeekBar={activeAudioUrl ? handleSeekOriginalBar : undefined}
                  onSeekTime={activeAudioUrl ? handleSeekOriginalTime : undefined}
                  onRequestAiEnhance={!isDemoSong ? () => void handleStartAiEnhance() : undefined}
                  onChangeLoopRange={setLoopRange}
                  onChangeBarsPerSegment={setBarsPerSegment}
                  onFetchLyrics={(opts) => void handleFetchLyrics(opts)}
                  onSaveCustomLrc={(raw) => void handleSaveCustomLrc(raw)}
                  onShiftLyrics={(delta, fromIndex) => void handleShiftLyrics(delta, fromIndex)}
                />
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
