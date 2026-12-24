export const API_BASE_URL =
  import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') || 'http://127.0.0.1:8000';

export function resolveMediaUrl(relativeOrAbsolute?: string | null): string | undefined {
  if (!relativeOrAbsolute) return undefined;
  if (relativeOrAbsolute.startsWith('http://') || relativeOrAbsolute.startsWith('https://')) {
    return relativeOrAbsolute;
  }
  const normalized = relativeOrAbsolute.startsWith('/')
    ? relativeOrAbsolute
    : `/${relativeOrAbsolute}`;
  return `${API_BASE_URL}${normalized}`;
}

export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, init);
  } catch {
    throw new Error(
      'Không kết nối được tới Backend (port 8000). Hãy chắc chắn bạn đã chạy uvicorn ở thư mục backend/.',
    );
  }

  if (!response.ok) {
    let detail = `Lỗi máy chủ (${response.status})`;
    try {
      const errBody = (await response.json()) as { detail?: string };
      if (errBody.detail) detail = errBody.detail;
    } catch {
      // Giữ thông báo mặc định
    }
    throw new Error(detail);
  }

  return (await response.json()) as T;
}
