'use client';

import Image from 'next/image';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { ImageUploadField } from '@/features/media/image-upload-field';
import { apiFetch } from '@/lib/api/client';
import { ApiRequestError } from '@/lib/api/types';
import { useAuth } from '@/lib/auth/auth-context';
import { refreshPostPhotos } from './post-actions';

function uploadPath(value: string) {
  try {
    const path = new URL(value, 'https://x.local').pathname;
    return path.startsWith('/uploads/') ? path : null;
  } catch {
    return null;
  }
}

export function PostPhotos({ postId, initialImages }: { postId: string; initialImages: string[] }) {
  const [images, setImages] = useState(initialImages);
  const [selected, setSelected] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState('');
  const busy = useRef(false);
  const { redirectToLogin } = useAuth();
  const endpoint = `/api/posts/${postId}/images`;
  function refreshGallery() {
    void refreshPostPhotos(postId).catch(() =>
      setError('Your photo change was saved. The public gallery may take a minute to update.'),
    );
  }
  function uploaded(result: unknown) {
    if (
      typeof result !== 'object' ||
      result === null ||
      !('url' in result) ||
      typeof result.url !== 'string'
    ) {
      setError('Reload the editor to see the uploaded photo.');
      return;
    }
    const url = result.url;
    setImages((current) => (current.includes(url) ? current : [...current, url]));
    setError('');
    refreshGallery();
  }
  async function remove() {
    if (!selected || busy.current) return;
    const filename = uploadPath(selected)?.split('/').pop();
    if (!filename) return;
    busy.current = true;
    setRemoving(true);
    try {
      await apiFetch<{ images: string[] }>(
        `${endpoint}/${encodeURIComponent(decodeURIComponent(filename))}`,
        { method: 'DELETE' },
      );
      setImages((current) => current.filter((url) => url !== selected));
      setSelected(null);
      setError('');
      refreshGallery();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) redirectToLogin();
      else setError(err instanceof Error ? err.message : 'Could not remove this photo.');
      setSelected(null);
    } finally {
      busy.current = false;
      setRemoving(false);
    }
  }

  return (
    <div className="space-y-4">
      {images.length > 0 && (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {images.map((url, i) => {
            const src = uploadPath(url);
            return (
              <li key={url} className="min-w-0">
                {src && (
                  <Image
                    src={src}
                    alt={`Attached photo ${i + 1}`}
                    width={240}
                    height={160}
                    className="aspect-[3/2] w-full rounded-md object-cover"
                  />
                )}
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  disabled={!src}
                  aria-label={`Remove photo ${i + 1}`}
                  onClick={() => setSelected(url)}
                >
                  Remove
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <ImageUploadField
        uploadUrl={endpoint}
        existingCount={images.length}
        maxFiles={5}
        onUploaded={uploaded}
        label="Add photos"
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        title="Remove this photo?"
        description="The photo will be removed from this post."
        confirmLabel="Remove photo"
        cancelLabel="Keep photo"
        isPending={removing}
        onConfirm={remove}
      />
    </div>
  );
}
