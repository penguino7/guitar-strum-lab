import { useState } from 'react';
import { Guitar, Music2 } from 'lucide-react';
import { MOCK_SONGS } from '@/lib/mockSong';

export function App() {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const song = MOCK_SONGS[selectedIndex];

  return (
    <div className="min-h-screen bg-paper text-ink">
      {/* Top charcoal pill navigation */}
      <div className="mx-auto max-w-6xl px-4 pt-4 sm:px-6">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-nav-dark px-5 py-3.5 text-[#f7f4ec] shadow-sm">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-teal-brand/25 text-[#5cc3dc]">
              <Guitar className="h-4 w-4" />
            </div>
            <span className="text-sm font-bold tracking-wide uppercase">Guitar Strum Lab</span>
          </div>

          <nav className="flex items-center gap-5 text-xs font-semibold tracking-wider uppercase">
            <span className="text-amber-400">Phòng tập</span>
            <span className="text-zinc-400">Hợp âm màu</span>
            <span className="text-zinc-400">Biến thể điệu</span>
          </nav>

          <div className="flex gap-1.5">
            {MOCK_SONGS.map((item, idx) => (
              <button
                key={item.videoId}
                type="button"
                onClick={() => setSelectedIndex(idx)}
                className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  idx === selectedIndex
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
        {/* Song Header Card */}
        <section className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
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
              Capo {song.suggestedCapo} · bấm thế {song.playKey}
            </span>
            <span className="rounded-full border border-border-warm bg-white px-3 py-1.5 capitalize text-ink-muted">
              Điệu gợi ý: {song.suggestedRhythm}
            </span>
          </div>
        </section>

        {/* Chord Grid Card (subdivided by beats per bar) */}
        <section className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-bold tracking-wide uppercase text-ink">
              <Music2 className="h-4 w-4 text-teal-brand" />
              Hợp âm theo phách
            </div>
            <span className="text-xs text-ink-muted">
              Bước 1 — Giao diện giấy nhạc &amp; Data Contract mẫu
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {song.bars.map((bar) => {
              const beatSlots = Array.from({ length: song.beatsPerBar }, (_, i) => i + 1);
              return (
                <div
                  key={bar.barIndex}
                  className="relative overflow-hidden rounded-xl border border-border-warm border-l-[3px] border-l-teal-brand bg-cell"
                >
                  <div
                    className="grid divide-x divide-border-warm/70"
                    style={{ gridTemplateColumns: `repeat(${song.beatsPerBar}, minmax(0, 1fr))` }}
                  >
                    {beatSlots.map((beatNum) => {
                      const chordEvent = bar.chords.find((c) => c.beat === beatNum);
                      return (
                        <div key={beatNum} className="min-h-[60px] px-2.5 py-2">
                          {chordEvent && (
                            <div className="text-sm font-bold text-ink">{chordEvent.chord}</div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="pointer-events-none absolute bottom-1 left-2 flex items-center gap-1.5 text-[10px] font-medium text-ink-muted">
                    <span>{bar.barIndex + 1}</span>
                    {bar.section && (
                      <span className="uppercase opacity-70">· {bar.section}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </main>
    </div>
  );
}
