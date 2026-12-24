import { Volume2 } from 'lucide-react';
import type { GuitarVoicing } from '@/types/song';

interface ChordDiagramProps {
  voicing: GuitarVoicing;
  baseSymbol?: string;
  colorNote?: string;
  capo?: number;
  compact?: boolean;
  onPreviewChord?: () => void;
}

const STRING_NAMES = ['E', 'A', 'D', 'G', 'B', 'e'] as const;

export function ChordDiagram({
  voicing,
  baseSymbol,
  colorNote,
  capo = 0,
  compact = false,
  onPreviewChord,
}: ChordDiagramProps) {
  const pressedFrets = voicing.frets.filter((f) => f > 0);
  const minFret = pressedFrets.length > 0 ? Math.min(...pressedFrets) : 1;
  const maxFret = pressedFrets.length > 0 ? Math.max(...pressedFrets) : 1;

  // Nếu mọi nốt bấm đều nằm trong ngăn 1..4 thì vẽ từ đầu cần đàn (nut = ngăn 1)
  const startFret = voicing.baseFret ?? (maxFret <= 4 ? 1 : minFret);
  const numFrets = 4;

  // Tọa độ SVG gọn gàng (thu nhỏ nhẹ khi dùng trong hover tooltip)
  const leftPad = compact ? 22 : 26;
  const topPad = compact ? 18 : 22;
  const stringGap = compact ? 17 : 20;
  const fretGap = compact ? 20 : 24;
  const width = leftPad + stringGap * 5 + (compact ? 16 : 22);
  const height = topPad + fretGap * numFrets + (compact ? 18 : 22);

  const bassIndex = 6 - voicing.bassString; // dây 6 -> idx 0, dây 5 -> idx 1, dây 4 -> idx 2

  const fretboardSvg = (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-label={`Thế bấm hợp âm ${voicing.symbol}`}
    >
      {/* Thanh lược đàn (nut) nếu bắt đầu từ ngăn 1, ngược lại hiện số ngăn */}
      {startFret === 1 ? (
        <line
          x1={leftPad - 1}
          y1={topPad}
          x2={leftPad + stringGap * 5 + 1}
          y2={topPad}
          stroke="#1c1b18"
          strokeWidth={compact ? 3.5 : 4}
          strokeLinecap="round"
        />
      ) : (
        <text
          x={leftPad - 6}
          y={topPad + fretGap * 0.65}
          textAnchor="end"
          className="fill-[#6b665c] text-[10px] font-bold"
        >
          {startFret}fr
        </text>
      )}

      {/* Các phím ngang (frets) */}
      {Array.from({ length: numFrets + 1 }, (_, i) => (
        <line
          key={`fret-${i}`}
          x1={leftPad}
          y1={topPad + i * fretGap}
          x2={leftPad + stringGap * 5}
          y2={topPad + i * fretGap}
          stroke="#cfc7b8"
          strokeWidth={1.2}
        />
      ))}

      {/* 6 dây dọc */}
      {Array.from({ length: 6 }, (_, s) => {
        const x = leftPad + s * stringGap;
        const fret = voicing.frets[s];
        return (
          <g key={`str-${s}`}>
            <line
              x1={x}
              y1={topPad}
              x2={x}
              y2={topPad + numFrets * fretGap}
              stroke={s === bassIndex ? '#1c1b18' : '#9c9588'}
              strokeWidth={s < 3 ? 1.6 : 1.1}
            />

            {/* Ký hiệu x (tắt) hoặc o (dây buông) trên đỉnh */}
            {fret < 0 && (
              <text
                x={x}
                y={topPad - 6}
                textAnchor="middle"
                className="fill-[#9c9588] text-[10px] font-bold"
              >
                ×
              </text>
            )}
            {fret === 0 && (
              <circle
                cx={x}
                cy={topPad - 9}
                r={compact ? 3.3 : 4}
                fill="none"
                stroke={s === bassIndex ? '#0f7e9b' : '#1c1b18'}
                strokeWidth={1.5}
              />
            )}

            {/* Chấm bấm phím */}
            {fret > 0 && fret >= startFret && fret < startFret + numFrets && (
              <g>
                <circle
                  cx={x}
                  cy={topPad + (fret - startFret + 0.5) * fretGap}
                  r={compact ? 6 : 7}
                  fill={s === bassIndex ? '#1c1b18' : '#0f7e9b'}
                />
                {voicing.fingers && voicing.fingers[s] > 0 && (
                  <text
                    x={x}
                    y={topPad + (fret - startFret + 0.5) * fretGap + 3}
                    textAnchor="middle"
                    className="fill-white text-[8.5px] font-bold"
                  >
                    {voicing.fingers[s]}
                  </text>
                )}
              </g>
            )}

            {/* Tên dây dưới đáy */}
            <text
              x={x}
              y={topPad + numFrets * fretGap + 13}
              textAnchor="middle"
              className="fill-[#8a8376] text-[8.5px] font-semibold"
            >
              {STRING_NAMES[s]}
            </text>
          </g>
        );
      })}
    </svg>
  );

  if (compact) {
    return (
      <div className="flex flex-col items-center rounded-xl border border-border-warm bg-card px-3 py-2 shadow-lg ring-1 ring-black/5">
        <span className="mb-1 text-sm font-extrabold tracking-tight text-ink">
          {voicing.symbol}
        </span>
        {fretboardSvg}
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3 rounded-xl border border-border-warm bg-cell/70 p-4 sm:flex-row sm:items-start">
      <div className="shrink-0 rounded-lg border border-border-warm bg-card px-2 py-1.5">
        {fretboardSvg}
      </div>

      {/* Thông tin chi tiết thế bấm */}
      <div className="flex-1 space-y-2 text-center sm:text-left">
        <div className="flex flex-wrap items-center justify-center gap-2 sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xl font-extrabold text-ink">{voicing.symbol}</span>
            {baseSymbol && baseSymbol !== voicing.symbol && (
              <span className="rounded-full bg-teal-soft px-2.5 py-0.5 text-[11px] font-semibold text-teal-brand">
                từ {baseSymbol}
              </span>
            )}
          </div>
          {onPreviewChord && (
            <button
              type="button"
              onClick={onPreviewChord}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg border border-teal-brand/30 bg-white px-2.5 py-1 text-xs font-semibold text-teal-brand transition hover:bg-teal-brand hover:text-white"
            >
              <Volume2 className="h-3.5 w-3.5" />
              Nghe thử
            </button>
          )}
        </div>

        <div className="flex flex-wrap justify-center gap-1.5 text-[11px] font-medium text-ink-muted sm:justify-start">
          <span className="rounded-md bg-card px-2 py-0.5 border border-border-warm">
            Bass dây {voicing.bassString} ({STRING_NAMES[bassIndex]})
          </span>
          {capo > 0 && (
            <span className="rounded-md bg-card px-2 py-0.5 border border-border-warm">
              Capo ngăn {capo}
            </span>
          )}
          <span className="rounded-md bg-card px-2 py-0.5 font-mono border border-border-warm">
            {voicing.frets.map((f) => (f < 0 ? 'x' : f)).join(' ')}
          </span>
        </div>

        {colorNote ? (
          <p className="text-xs leading-relaxed text-teal-brand">{colorNote}</p>
        ) : (
          <p className="text-xs leading-relaxed text-ink-muted">
            Chấm đen là dây bass chủ đạo, chấm xanh là các ngón bấm phím (số trong chấm là ngón tay).
          </p>
        )}
      </div>
    </div>
  );
}
