import { apiRequest } from '@/lib/apiClient';
import type { AiCapabilities, AnalysisJobStatus, SongAnalysis, SongSummary } from '@/types/song';

export type SongSortBy = 'newest' | 'title' | 'key' | 'rhythm';

export async function checkBackendHealth(): Promise<boolean> {
  try {
    const res = await apiRequest<{ status: string }>('/health');
    return res.status === 'ok';
  } catch {
    return false;
  }
}

export async function fetchAiCapabilities(): Promise<AiCapabilities | null> {
  try {
    return await apiRequest<AiCapabilities>('/api/v1/analysis/ai-status');
  } catch {
    return null;
  }
}

export async function fetchSongsList(
  query = '',
  sort: SongSortBy = 'newest',
): Promise<SongSummary[]> {
  const params = new URLSearchParams();
  if (query.trim()) params.set('q', query.trim());
  params.set('sort', sort);
  return apiRequest<SongSummary[]>(`/api/v1/songs?${params.toString()}`);
}

export async function fetchSongById(videoId: string): Promise<SongAnalysis> {
  return apiRequest<SongAnalysis>(`/api/v1/songs/${encodeURIComponent(videoId)}`);
}

export async function startYoutubeAnalysis(
  query: string,
  forceReanalyze = false,
  useAiGpu = false,
): Promise<AnalysisJobStatus> {
  return apiRequest<AnalysisJobStatus>('/api/v1/analysis/youtube', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, forceReanalyze, useAiGpu }),
  });
}

export async function startUploadAnalysis(
  file: File,
  useAiGpu = false,
): Promise<AnalysisJobStatus> {
  const form = new FormData();
  form.append('file', file);
  form.append('use_ai_gpu', String(useAiGpu));
  return apiRequest<AnalysisJobStatus>('/api/v1/analysis/upload', {
    method: 'POST',
    body: form,
  });
}

export async function startAiEnhanceSong(
  videoId: string,
  options?: {
    runDemucs?: boolean;
    runWhisper?: boolean;
    runTab?: boolean;
    forceSeparate?: boolean;
  },
): Promise<AnalysisJobStatus> {
  return apiRequest<AnalysisJobStatus>(
    `/api/v1/analysis/songs/${encodeURIComponent(videoId)}/ai-enhance`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runDemucs: options?.runDemucs ?? true,
        runWhisper: options?.runWhisper ?? true,
        runTab: options?.runTab ?? true,
        forceSeparate: options?.forceSeparate ?? false,
      }),
    },
  );
}

export async function fetchJobStatus(jobId: string): Promise<AnalysisJobStatus> {
  return apiRequest<AnalysisJobStatus>(`/api/v1/analysis/jobs/${encodeURIComponent(jobId)}`);
}

export async function fetchSongLyrics(
  videoId: string,
  options?: { query?: string; source?: 'auto' | 'youtube' | 'lrclib' },
): Promise<SongAnalysis> {
  return apiRequest<SongAnalysis>(`/api/v1/songs/${encodeURIComponent(videoId)}/lyrics/fetch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query: options?.query?.trim() || null,
      source: options?.source ?? 'auto',
    }),
  });
}

export async function updateSongLyrics(
  videoId: string,
  payload: { rawLrc?: string; offsetSeconds?: number; fromIndex?: number },
): Promise<SongAnalysis> {
  return apiRequest<SongAnalysis>(`/api/v1/songs/${encodeURIComponent(videoId)}/lyrics`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      rawLrc: payload.rawLrc ?? null,
      offsetSeconds: payload.offsetSeconds ?? 0,
      fromIndex: payload.fromIndex ?? 0,
    }),
  });
}
