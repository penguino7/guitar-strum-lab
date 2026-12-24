import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cpu,
  Loader2,
  Music,
  RefreshCw,
  Search,
  Sparkles,
  Upload,
} from 'lucide-react';
import { MOCK_SONGS } from '@/lib/mockSong';
import type { AiCapabilities, AnalysisJobStatus, SongAnalysis, SongSummary } from '@/types/song';
import { RHYTHM_STYLE_META } from '@/features/rhythm-variations';
import {
  checkBackendHealth,
  fetchAiCapabilities,
  fetchJobStatus,
  fetchSongById,
  fetchSongsList,
  startUploadAnalysis,
  startYoutubeAnalysis,
  type SongSortBy,
} from '../api/songAnalysisApi';

interface SongLibraryPanelProps {
  onOpenSong: (song: SongAnalysis) => void;
}

const SORT_OPTIONS: Array<{ id: SongSortBy; label: string }> = [
  { id: 'newest', label: 'Mới nhất' },
  { id: 'title', label: 'Tên' },
  { id: 'key', label: 'Tông' },
  { id: 'rhythm', label: 'Điệu' },
];

export function SongLibraryPanel({ onOpenSong }: SongLibraryPanelProps) {
  const [backendOnline, setBackendOnline] = useState<boolean | null>(null);
  const [aiCaps, setAiCaps] = useState<AiCapabilities | null>(null);
  const [useAiGpu, setUseAiGpu] = useState(false);
  const [queryInput, setQueryInput] = useState('');
  const [searchFilter, setSearchFilter] = useState('');
  const [sortBy, setSortBy] = useState<SongSortBy>('newest');

  const [songs, setSongs] = useState<SongSummary[]>([]);
  const [isLoadingList, setIsLoadingList] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);

  const [activeJob, setActiveJob] = useState<AnalysisJobStatus | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const clearPollTimer = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const loadLibrary = useCallback(async () => {
    setIsLoadingList(true);
    try {
      const ok = await checkBackendHealth();
      setBackendOnline(ok);
      if (ok) {
        const [list, caps] = await Promise.all([
          fetchSongsList(searchFilter, sortBy),
          fetchAiCapabilities(),
        ]);
        setSongs(list);
        setAiCaps(caps);
      } else {
        setSongs([]);
        setAiCaps(null);
      }
    } catch {
      setBackendOnline(false);
    } finally {
      setIsLoadingList(false);
    }
  }, [searchFilter, sortBy]);

  useEffect(() => {
    void loadLibrary();
    return () => clearPollTimer();
  }, [loadLibrary]);

  const startPollingJob = (initialJob: AnalysisJobStatus) => {
    clearPollTimer();
    setActiveJob(initialJob);
    setErrorMsg(null);

    const finishJob = async (doneJob: AnalysisJobStatus) => {
      clearPollTimer();
      setActiveJob(doneJob);
      if (doneJob.videoId) {
        try {
          const fullSong = await fetchSongById(doneJob.videoId);
          void loadLibrary();
          onOpenSong(fullSong);
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : 'Không tải được kết quả bài hát.');
        }
      }
    };

    if (initialJob.status === 'done') {
      void finishJob(initialJob);
      return;
    }

    pollTimerRef.current = window.setInterval(async () => {
      try {
        const latest = await fetchJobStatus(initialJob.jobId);
        setActiveJob(latest);
        if (latest.status === 'done') {
          await finishJob(latest);
        } else if (latest.status === 'error') {
          clearPollTimer();
          setErrorMsg(latest.error || latest.message || 'Phân tích bài hát thất bại.');
        }
      } catch (err) {
        clearPollTimer();
        setErrorMsg(err instanceof Error ? err.message : 'Mất kết nối khi theo dõi tiến độ.');
      }
    }, 1000);
  };

  const handleAnalyzeYoutube = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!queryInput.trim()) return;
    setErrorMsg(null);
    try {
      const job = await startYoutubeAnalysis(queryInput.trim(), false, useAiGpu);
      startPollingJob(job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể gửi yêu cầu phân tích.');
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErrorMsg(null);
    try {
      const job = await startUploadAnalysis(file, useAiGpu);
      startPollingJob(job);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thể tải file lên.');
    }
  };

  const handleClickCachedSong = async (videoId: string) => {
    setOpeningId(videoId);
    setErrorMsg(null);
    try {
      const fullSong = await fetchSongById(videoId);
      onOpenSong(fullSong);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Không mở được bài hát.');
    } finally {
      setOpeningId(null);
    }
  };

  const isAnalyzing = activeJob?.status === 'queued' || activeJob?.status === 'running';

  return (
    <div className="space-y-5">
      {/* Tiêu đề trang Chọn bài */}
      <div className="flex flex-wrap items-end justify-between gap-3 px-1">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-ink">Chọn bài</h1>
          <p className="mt-1 text-xs font-semibold tracking-wider uppercase text-ink-muted">
            Hợp âm · Điệu nên đệm · Biến tấu màu &amp; Guitar đệm mẫu
          </p>
        </div>

        <div className="flex items-center gap-2">
          {backendOnline === true && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Backend MIR sẵn sàng
            </span>
          )}
          {aiCaps?.cudaAvailable && aiCaps.demucsAvailable && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-brand/30 bg-teal-soft px-3 py-1 text-xs font-semibold text-teal-brand">
              <Cpu className="h-3.5 w-3.5" />
              GPU: {aiCaps.deviceName}
            </span>
          )}
          {backendOnline === false && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">
              <AlertCircle className="h-3.5 w-3.5" />
              Backend chưa chạy (port 8000) · Đang dùng chế độ Demo
            </span>
          )}
          <button
            type="button"
            onClick={() => void loadLibrary()}
            title="Kiểm tra lại kết nối & làm mới danh sách"
            className="cursor-pointer rounded-xl border border-border-warm bg-white p-2 text-ink-muted hover:border-teal-brand/60 hover:text-ink"
          >
            <RefreshCw className={`h-4 w-4 ${isLoadingList ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Card chính: Bài hát mới + Danh sách bài đã phân tích */}
      <section className="space-y-6 rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
        {/* Khu vực nhập link YouTube / tải file */}
        <div>
          <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">Bài hát mới</h2>
          <p className="mt-1 text-xs text-ink-muted">
            Dán link YouTube, gõ tên bài + ca sĩ, hoặc tải file nhạc (`.mp3`, `.wav`, `.m4a`) từ
            máy — xử lý khoảng 10–25 giây.
          </p>

          <form onSubmit={(e) => void handleAnalyzeYoutube(e)} className="mt-3 flex flex-wrap gap-2">
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              disabled={isAnalyzing}
              placeholder="Link YouTube hoặc tên bài, vd: Một nhà Da Lab"
              className="min-w-[260px] flex-1 rounded-xl border border-border-warm bg-white px-4 py-2.5 text-sm text-ink placeholder:text-ink-muted/70 focus:border-teal-brand focus:outline-none disabled:opacity-60"
            />
            <button
              type="submit"
              disabled={isAnalyzing || !queryInput.trim()}
              className="cursor-pointer inline-flex items-center gap-2 rounded-xl bg-nav-dark px-5 py-2.5 text-sm font-bold text-white transition hover:bg-teal-brand disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isAnalyzing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Đang phân tích...
                </>
              ) : (
                'Phân tích'
              )}
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.wav,.m4a,.ogg,.flac,.webm"
              onChange={(e) => void handleUploadFile(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={isAnalyzing}
              onClick={() => fileInputRef.current?.click()}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-xl border border-border-warm bg-white px-4 py-2.5 text-sm font-semibold text-ink transition hover:border-teal-brand/60 hover:bg-cell disabled:opacity-50"
            >
              <Upload className="h-4 w-4 text-teal-brand" />
              Tải file nhạc
            </button>
          </form>

          {aiCaps && (aiCaps.demucsAvailable || aiCaps.whisperAvailable) && (
            <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-xl border border-teal-brand/20 bg-teal-soft/50 px-3 py-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={useAiGpu}
                disabled={isAnalyzing}
                onChange={(e) => setUseAiGpu(e.target.checked)}
                className="h-3.5 w-3.5 accent-teal-brand"
              />
              <span className="font-semibold text-teal-brand">
                Phân tích sâu AI ({aiCaps.cudaAvailable ? aiCaps.deviceName : 'CPU'})
              </span>
              <span className="text-ink-muted">
                — Tách giọng Demucs + nghe lời Whisper khớp từng chữ (~45–60s)
              </span>
            </label>
          )}

          {/* Thanh tiến độ job đang chạy */}
          {activeJob && isAnalyzing && (
            <div className="mt-4 rounded-xl border border-teal-brand/25 bg-teal-soft/60 p-4">
              <div className="flex items-center justify-between text-xs font-bold text-teal-brand">
                <span className="inline-flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {activeJob.message}
                </span>
                <span>{activeJob.progress}%</span>
              </div>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white">
                <div
                  className="h-full rounded-full bg-teal-brand transition-all duration-300"
                  style={{ width: `${Math.max(6, activeJob.progress)}%` }}
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="mt-3 flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Thư viện bài đã phân tích từ Backend */}
        <div className="border-t border-border-warm pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-xs font-extrabold tracking-wide uppercase text-ink-muted">
              Bài đã phân tích · {songs.length} bài
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
                <input
                  type="text"
                  value={searchFilter}
                  onChange={(e) => setSearchFilter(e.target.value)}
                  placeholder="Tìm tên bài..."
                  className="w-48 rounded-xl border border-border-warm bg-white py-1.5 pr-3 pl-8 text-xs text-ink focus:border-teal-brand focus:outline-none sm:w-60"
                />
              </div>

              <div className="inline-flex overflow-hidden rounded-xl border border-border-warm bg-white text-xs font-semibold">
                {SORT_OPTIONS.map((opt, idx) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setSortBy(opt.id)}
                    className={`cursor-pointer px-3 py-1.5 transition ${
                      idx > 0 ? 'border-l border-border-warm' : ''
                    } ${sortBy === opt.id ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="mt-3 overflow-hidden rounded-xl border border-border-warm bg-white">
            {songs.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-ink-muted">
                {backendOnline === false
                  ? 'Hãy bật Backend ở port 8000 để phân tích bài YouTube/MP3, hoặc chọn nhanh 2 bài Demo bên dưới.'
                  : 'Chưa có bài hát nào được phân tích. Hãy dán 1 link YouTube hoặc tải file nhạc lên ở phía trên nhé!'}
              </div>
            ) : (
              <div className="divide-y divide-border-warm">
                {songs.map((item) => (
                  <button
                    key={item.videoId}
                    type="button"
                    disabled={openingId === item.videoId}
                    onClick={() => void handleClickCachedSong(item.videoId)}
                    className="cursor-pointer grid w-full grid-cols-12 items-center gap-2 px-4 py-3 text-left text-sm transition hover:bg-cell/65"
                  >
                    <div className="col-span-12 flex items-center gap-2.5 sm:col-span-6">
                      <Music className="h-4 w-4 shrink-0 text-teal-brand" />
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-ink">{item.title}</div>
                        {item.artist && (
                          <div className="truncate text-[11px] text-ink-muted">{item.artist}</div>
                        )}
                      </div>
                    </div>
                    <div className="col-span-3 font-extrabold text-ink sm:col-span-2">
                      {item.key}
                    </div>
                    <div className="col-span-5 text-xs font-medium text-ink-muted sm:col-span-2">
                      {RHYTHM_STYLE_META[item.suggestedRhythm]?.label ?? item.suggestedRhythm}
                    </div>
                    <div className="col-span-4 text-right text-xs font-semibold text-ink-muted sm:col-span-2">
                      {openingId === item.videoId ? (
                        <Loader2 className="ml-auto h-4 w-4 animate-spin text-teal-brand" />
                      ) : (
                        `${item.bpm} BPM`
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 2 bài Demo tích hợp sẵn (luôn dùng được kể cả khi chưa bật Backend) */}
        <div className="border-t border-border-warm pt-5">
          <h2 className="inline-flex items-center gap-1.5 text-xs font-extrabold tracking-wide uppercase text-ink-muted">
            <Sparkles className="h-3.5 w-3.5 text-teal-brand" />
            Bài mẫu có sẵn (Offline Demo)
          </h2>
          <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {MOCK_SONGS.map((demo) => (
              <button
                key={demo.videoId}
                type="button"
                onClick={() => onOpenSong(demo)}
                className="cursor-pointer flex items-center justify-between gap-3 rounded-xl border border-border-warm bg-cell/65 px-4 py-3 text-left transition hover:border-teal-brand hover:bg-teal-soft/45"
              >
                <div className="min-w-0">
                  <div className="truncate text-sm font-bold text-ink">{demo.title}</div>
                  <div className="mt-0.5 text-xs text-ink-muted">
                    Tông {demo.key} (Capo {demo.suggestedCapo}) · {demo.bpm} BPM ·{' '}
                    {demo.timeSignature}
                  </div>
                </div>
                <span className="shrink-0 rounded-lg bg-white px-2.5 py-1 text-xs font-bold text-teal-brand border border-border-warm">
                  Mở →
                </span>
              </button>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
