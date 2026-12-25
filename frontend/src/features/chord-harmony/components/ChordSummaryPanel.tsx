import type { ColorLevel } from '@/types/song';
import type { ChordSummaryItem } from '../engine/harmonyEngine';
import { getGuitarVoicing } from '../engine/voicings';
import { ChordDiagram } from './ChordDiagram';
import { ColorLevelPicker } from './ColorLevelPicker';

interface ChordSummaryPanelProps {
  chords: ChordSummaryItem[];
  selectedChord: string;
  selectedColorNote?: string;
  colorLevel: ColorLevel;
  capo: number;
  onSelectChord: (symbol: string) => void;
  onChangeColorLevel: (level: ColorLevel) => void;
  onPreviewChord?: (symbol: string) => void;
}

export function ChordSummaryPanel({
  chords,
  selectedChord,
  selectedColorNote,
  colorLevel,
  capo,
  onSelectChord,
  onChangeColorLevel,
  onPreviewChord,
}: ChordSummaryPanelProps) {
  const activeSummary = chords.find((c) => c.symbol === selectedChord) ?? chords[0];
  const diagramSymbol = activeSummary?.symbol ?? selectedChord;
  const voicing = getGuitarVoicing(diagramSymbol);

  return (
    <section className="flex flex-col justify-between gap-4 rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
      {/* 1. Sơ đồ bấm tay 6 dây SVG (đặt lên trên để liếc mắt cực nhanh khi đang nhìn lời / tab) */}
      <div>
        <ChordDiagram
          voicing={voicing}
          baseSymbol={activeSummary?.baseSymbol}
          colorNote={selectedColorNote}
          capo={capo}
          onPreviewChord={onPreviewChord ? () => onPreviewChord(diagramSymbol) : undefined}
        />
      </div>

      {/* 2. Danh sách chip Hợp âm trong bài */}
      <div className="border-t border-border-warm pt-4">
        <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
          Hợp âm trong bài
        </h2>
        <p className="mt-1 text-xs text-ink-muted">
          Bậc theo tông; viền đứt = hợp âm ngoài tông. Bấm vào chip để xem thế bấm tay.
        </p>

        <div className="mt-3 flex flex-wrap gap-2">
          {chords.map((item) => {
            const isSelected = item.symbol === diagramSymbol;
            return (
              <button
                key={item.symbol}
                type="button"
                onClick={() => onSelectChord(item.symbol)}
                className={`cursor-pointer inline-flex items-baseline gap-1.5 rounded-xl px-3 py-1.5 text-sm transition ${
                  item.isDiatonic ? 'border border-solid' : 'border border-dashed'
                } ${
                  isSelected
                    ? 'border-teal-brand bg-teal-soft text-teal-brand shadow-xs'
                    : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                }`}
              >
                <span className="font-bold">{item.symbol}</span>
                <span className="text-[11px] font-medium text-ink-muted">
                  {item.numeral} · {item.percentage}%
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. Bộ chọn 4 mức Hợp âm màu */}
      <div className="border-t border-border-warm pt-4">
        <ColorLevelPicker value={colorLevel} onChange={onChangeColorLevel} />
      </div>
    </section>
  );
}
