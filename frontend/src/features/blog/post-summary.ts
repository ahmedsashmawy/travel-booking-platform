export interface PostSummary {
  id: string;
  title: string;
  excerpt: string;
  tags: string[];
  images: string[];
  likeCount: number;
  commentCount: number;
  author: { id?: string; name: string };
  createdAt: string;
}

export function normalizeUpload(value: string): string | null {
  try {
    const url = new URL(value, 'https://media.local');
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.pathname.startsWith('/uploads/') && url.pathname.length > '/uploads/'.length
      ? url.pathname
      : null;
  } catch {
    return null;
  }
}
