import { useMemo, useState } from 'react';
import { Guitar, Minus, Plus } from 'lucide-react';
import { MOCK_SONGS } from '@/lib/mockSong';
import type { ColorLevel } from '@/types/song';
import {
  buildColoredBars,
  ChordSummaryPanel,
  ChordTimeline,
  summarizeChords,
  type LoopRange,
} from '@/features/chord-harmony';

export function App() {
  const [selectedSongIdx, setSelectedSongIdx] = useState(0);
  const song = MOCK_SONGS[selectedSongIdx];

  const [capo, setCapo] = useState<number>(song.suggestedCapo);
  const [colorLevel, setColorLevel] = useState<ColorLevel>('acoustic');
  const [selectedChord, setSelectedChord] = useState<string>('');
  const [selectedColorNote, setSelectedColorNote] = useState<string | undefined>(undefined);
  const [loopRange, setLoopRange] = useState<LoopRange | null>(null);
  const [barsPerSegment, setBarsPerSegment] = useState<number>(4);

  const handleSwitchSong = (idx: number) => {
    const nextSong = MOCK_SONGS[idx];
    setSelectedSongIdx(idx);
    setCapo(nextSong.suggestedCapo);
    setSelectedChord('');
    setSelectedColorNote(undefined);
    setLoopRange(null);
  };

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

          <nav className="flex items-center gap-5 text-xs font-semibold tracking-wider uppercase">
            <span className="text-amber-400">Chi tiết bài hát</span>
            <span className="text-zinc-400">Luyện tập tự do</span>
          </nav>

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
        </header>
      </div>

      <main className="mx-auto max-w-6xl space-y-5 px-4 py-6 sm:px-6">
        {/* Card thông tin bài hát + điều khiển Capo nhanh */}
        <section className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight text-ink sm:text-3xl">
                {song.title}
              </h1>
              {song.artist && <p className="mt-1 text-sm text-ink-muted">{song.artist}</p>}

              <div className="mt-4 flex flex-wrap items-center gap-2 text-xs font-semibold">
                <span className="rounded-full bg-cell px-3 py-1.5 text-ink">Tông {song.key}</span>
                <span className="rounded-full bg-cell px-3 py-1.5 text-ink">~{song.bpm} BPM</span>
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

            {/* Bộ chỉnh Capo nhanh (Tông gốc / Capo đề xuất / - +) */}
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
            </div>
          </div>
        </section>

        {/* Bố cục 2 cột: Trái = Điệu nên đệm | Phải = Hợp âm trong bài + Hợp âm màu + Sơ đồ 6 dây */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Cột trái: Điệu nên đệm (sẽ nối tương tác trực tiếp ở Bước 3) */}
          <section className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
            <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
              Điệu nên đệm
            </h2>
            <div className="mt-4 space-y-3">
              {(song.rhythmPredictions ?? []).map((pred, idx) => {
                const pct = Math.round(pred.confidence * 100);
                const isTop = idx === 0;
                return (
                  <div
                    key={pred.style}
                    className={`rounded-xl border p-4 ${
                      isTop
                        ? 'border-teal-brand bg-teal-soft/45'
                        : 'border-border-warm bg-cell/50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold capitalize text-ink">
                        {idx + 1}. {pred.style.replace('-', ' ')}
                      </span>
                      <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-bold text-ink border border-border-warm">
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
                  </div>
                );
              })}
            </div>
          </section>

          {/* Cột phải: Hợp âm trong bài + 4 mức Hợp âm màu + Sơ đồ thế bấm 6 dây SVG */}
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
            }}
            onChangeColorLevel={(nextLevel) => {
              setColorLevel(nextLevel);
              setSelectedColorNote(undefined);
            }}
          />
        </div>

        {/* Lưới Hợp âm theo phách + Thanh Tập từng đoạn (Loop) */}
        <ChordTimeline
          bars={coloredBars}
          beatsPerBar={song.beatsPerBar}
          selectedChord={effectiveSelectedChord}
          loopRange={loopRange}
          barsPerSegment={barsPerSegment}
          onSelectChord={(symbol, colorNote) => {
            setSelectedChord(symbol);
            setSelectedColorNote(colorNote);
          }}
          onChangeLoopRange={setLoopRange}
          onChangeBarsPerSegment={setBarsPerSegment}
        />
      </main>
    </div>
  );
}
