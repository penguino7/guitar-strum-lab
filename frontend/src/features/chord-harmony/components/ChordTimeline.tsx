import { ChevronLeft, ChevronRight, Repeat } from 'lucide-react';
import type { ColoredBar } from '../engine/harmonyEngine';

export interface LoopRange {
  startBar: number;
  endBar: number; // inclusive
}

interface ChordTimelineProps {
  bars: ColoredBar[];
  beatsPerBar: number;
  selectedChord: string;
  activeBarIndex?: number;
  loopRange: LoopRange | null;
  barsPerSegment: number;
  onSelectChord: (symbol: string, colorNote?: string) => void;
  onChangeLoopRange: (range: LoopRange | null) => void;
  onChangeBarsPerSegment: (size: number) => void;
}

export function ChordTimeline({
  bars,
  beatsPerBar,
  selectedChord,
  activeBarIndex,
  loopRange,
  barsPerSegment,
  onSelectChord,
  onChangeLoopRange,
  onChangeBarsPerSegment,
}: ChordTimelineProps) {
  const totalBars = bars.length;

  const handleSegmentSelect = (value: string) => {
    if (value === 'all') {
      onChangeLoopRange(null);
      return;
    }
    const startBar = Number(value);
    onChangeLoopRange({
      startBar,
      endBar: Math.min(totalBars - 1, startBar + barsPerSegment - 1),
    });
  };

  const handlePrevSegment = () => {
    if (!loopRange) {
      onChangeLoopRange({ startBar: 0, endBar: Math.min(totalBars - 1, barsPerSegment - 1) });
      return;
    }
    const nextStart = Math.max(0, loopRange.startBar - barsPerSegment);
    onChangeLoopRange({
      startBar: nextStart,
      endBar: Math.min(totalBars - 1, nextStart + barsPerSegment - 1),
    });
  };

  const handleNextSegment = () => {
    if (!loopRange) {
      onChangeLoopRange({ startBar: 0, endBar: Math.min(totalBars - 1, barsPerSegment - 1) });
      return;
    }
    const nextStart = loopRange.startBar + barsPerSegment;
    if (nextStart >= totalBars) return;
    onChangeLoopRange({
      startBar: nextStart,
      endBar: Math.min(totalBars - 1, nextStart + barsPerSegment - 1),
    });
  };

  const segments: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < totalBars; i += barsPerSegment) {
    segments.push({ start: i, end: Math.min(totalBars - 1, i + barsPerSegment - 1) });
  }

  return (
    <section className="space-y-4">
      {/* Thanh Tập từng đoạn (Loop) */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-teal-brand/20 bg-teal-soft/75 px-4 py-3 text-xs">
        <span className="inline-flex items-center gap-1.5 font-bold text-teal-brand">
          <Repeat className="h-3.5 w-3.5" />
          Tập từng đoạn
        </span>

        <select
          value={loopRange ? String(loopRange.startBar) : 'all'}
          onChange={(e) => handleSegmentSelect(e.target.value)}
          className="rounded-lg border border-border-warm bg-white px-2.5 py-1.5 font-medium text-ink focus:border-teal-brand focus:outline-none"
        >
          <option value="all">Cả bài (không lặp)</option>
          {segments.map((seg) => (
            <option key={seg.start} value={String(seg.start)}>
              Ô {seg.start + 1} – {seg.end + 1}
            </option>
          ))}
        </select>

        <select
          value={barsPerSegment}
          onChange={(e) => {
            const nextSize = Number(e.target.value);
            onChangeBarsPerSegment(nextSize);
            if (loopRange) {
              onChangeLoopRange({
                startBar: loopRange.startBar,
                endBar: Math.min(totalBars - 1, loopRange.startBar + nextSize - 1),
              });
            }
          }}
          className="rounded-lg border border-border-warm bg-white px-2.5 py-1.5 font-medium text-ink focus:border-teal-brand focus:outline-none"
        >
          <option value={2}>2 ô / đoạn</option>
          <option value={4}>4 ô / đoạn</option>
          <option value={8}>8 ô / đoạn</option>
        </select>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handlePrevSegment}
            className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-border-warm bg-white px-2.5 py-1.5 font-semibold text-ink hover:border-teal-brand/60"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Đoạn trước
          </button>
          <button
            type="button"
            onClick={handleNextSegment}
            className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-border-warm bg-white px-2.5 py-1.5 font-semibold text-ink hover:border-teal-brand/60"
          >
            Đoạn sau
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <span className="text-teal-brand/90">
          {loopRange
            ? `Đang chọn lặp ô ${loopRange.startBar + 1} → ${loopRange.endBar + 1}`
            : 'Bấm vào hợp âm để xem thế bấm tay 6 dây'}
        </span>
      </div>

      {/* Lưới Hợp âm theo phách */}
      <div className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
            Hợp âm theo phách
          </h2>
          <div className="flex items-center gap-3 text-[11px] text-ink-muted">
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full bg-teal-brand" /> Hợp âm màu đã biến tấu
            </span>
            <span>Click ô hợp âm để xem sơ đồ bấm tay</span>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {bars.map((bar) => {
            const beatSlots = Array.from({ length: beatsPerBar }, (_, i) => i + 1);
            const isInLoop =
              loopRange !== null &&
              bar.barIndex >= loopRange.startBar &&
              bar.barIndex <= loopRange.endBar;
            const isPlaying = activeBarIndex === bar.barIndex;

            return (
              <div
                key={bar.barIndex}
                className={`relative overflow-hidden rounded-xl border border-l-[3px] transition ${
                  isPlaying
                    ? 'border-teal-brand border-l-teal-brand bg-teal-soft shadow-sm ring-2 ring-teal-brand/30'
                    : isInLoop
                      ? 'border-teal-brand/50 border-l-teal-brand bg-teal-soft/45'
                      : 'border-border-warm border-l-teal-brand bg-cell'
                }`}
              >
                <div
                  className="grid divide-x divide-border-warm/70"
                  style={{ gridTemplateColumns: `repeat(${beatsPerBar}, minmax(0, 1fr))` }}
                >
                  {beatSlots.map((beatNum) => {
                    const chordEvent = bar.chords.find((c) => c.beat === beatNum);
                    if (!chordEvent) {
                      return <div key={beatNum} className="min-h-[64px]" />;
                    }
                    const isUpgraded = chordEvent.displayChord !== chordEvent.baseChord;
                    const isChosen = chordEvent.displayChord === selectedChord;

                    return (
                      <button
                        key={beatNum}
                        type="button"
                        title={
                          chordEvent.colorNote
                            ? `${chordEvent.baseChord} → ${chordEvent.displayChord}: ${chordEvent.colorNote}`
                            : chordEvent.displayChord
                        }
                        onClick={() =>
                          onSelectChord(chordEvent.displayChord, chordEvent.colorNote)
                        }
                        className={`cursor-pointer flex min-h-[64px] flex-col items-start justify-start px-2 py-2 text-left transition ${
                          isChosen ? 'bg-teal-brand/10' : 'hover:bg-white/60'
                        }`}
                      >
                        <span
                          className={`text-sm font-extrabold leading-tight ${
                            isUpgraded ? 'text-teal-brand' : 'text-ink'
                          }`}
                        >
                          {chordEvent.displayChord}
                        </span>
                        {isUpgraded && (
                          <span className="mt-0.5 text-[9px] font-medium text-ink-muted line-through">
                            {chordEvent.baseChord}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>

                {/* Số thứ tự ô nhịp & đoạn */}
                <div className="pointer-events-none absolute bottom-1 left-2 flex items-center gap-1.5 text-[10px] font-medium text-ink-muted">
                  <span>{bar.barIndex + 1}</span>
                  {bar.section && <span className="uppercase opacity-75">· {bar.section}</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
