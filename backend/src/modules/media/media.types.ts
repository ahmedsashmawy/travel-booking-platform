/** Media vocabulary (P2, GEN-08, data-model.md 28). One copy, used by four lanes. */
export const MEDIA_OWNER_TYPES = ['post', 'activity', 'hotel', 'airline'] as const;
export type MediaOwnerType = (typeof MEDIA_OWNER_TYPES)[number];

export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;

/** Multer memory guard only; the 5 MB contract limit lives in MediaService. */
export const MAX_UPLOAD_BUFFER_BYTES = 16 * 1024 * 1024;

export const MAX_MEDIA_PER_OWNER: Record<MediaOwnerType, number> = {
  post: 5,
  activity: 5,
  hotel: 5,
  airline: 1,
};

export const ACCEPTED_MEDIA_TYPES = ['image/jpeg', 'image/png'] as const;
export type MediaMime = (typeof ACCEPTED_MEDIA_TYPES)[number];

export interface ImageKind {
  mime: MediaMime;
  extension: 'jpg' | 'png';
}

/** JPEG `FF D8 FF`; PNG `89 50 4E 47 0D 0A 1A 0A` (PLAN.md 8.8). */
export function detectImageKind(buffer: Buffer | undefined): ImageKind | null {
  if (!buffer || buffer.length < 4) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', extension: 'jpg' };
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { mime: 'image/png', extension: 'png' };
  }
  return null;
}

export interface UploadedMediaFile {
  originalname?: string;
  mimetype?: string;
  size: number;
  buffer: Buffer;
}

export function isMediaOwnerType(value: unknown): value is MediaOwnerType {
  return typeof value === 'string' && (MEDIA_OWNER_TYPES as readonly string[]).includes(value);
}
