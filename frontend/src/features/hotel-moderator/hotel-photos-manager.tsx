'use client';

import * as React from 'react';
import Image from 'next/image';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ImageIcon, InfoIcon, TrashIcon } from '@phosphor-icons/react';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ImageUploadField } from '@/features/media/image-upload-field';
import { normalizeMediaUrl } from '@/features/hotels/hotel-format';
import { apiFetch } from '@/lib/api/client';
import { ApiRequestError } from '@/lib/api/types';
import { isHotelImageUploadResult } from './moderator-model';

/** GEN-08: the media service keeps at most five photos per hotel. */
export const MAX_HOTEL_PHOTOS = 5;

/** Image ids are only returned by the upload call, so they live in the query cache for the session. */
const uploadedIdsKey = (hotelId: string) => ['hotel-moderator', 'uploaded-image-ids', hotelId] as const;

type UploadedIds = Record<string, string>;

export interface HotelPhotosManagerProps {
  hotelId: string;
  hotelName: string;
  photos: string[];
}

/**
 * HTL-01 / GEN-08 photos. Upload goes through P2's `<ImageUploadField />` one file at a
 * time (`POST /api/hotels/:id/images`). Deleting needs the server image id, which only
 * the upload response carries: photos uploaded in this session keep their id (cached
 * across workspace tabs) and can be removed behind `<ConfirmDialog />`; older photos
 * from `GET /api/hotels/:id` say plainly why they cannot be removed here.
 */
export function HotelPhotosManager({ hotelId, hotelName, photos: initialPhotos }: HotelPhotosManagerProps) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [photos, setPhotos] = React.useState<string[]>(initialPhotos);
  const [uploadedIds, setUploadedIds] = React.useState<UploadedIds>(
    () => queryClient.getQueryData<UploadedIds>(uploadedIdsKey(hotelId)) ?? {},
  );
  const [pending, setPending] = React.useState<{
    url: string;
    imageId: string;
    index: number;
  } | null>(null);
  const [removing, setRemoving] = React.useState(false);

  const rememberIds = React.useCallback(
    (next: UploadedIds) => {
      setUploadedIds(next);
      queryClient.setQueryData(uploadedIdsKey(hotelId), next);
    },
    [hotelId, queryClient],
  );

  const handleUploaded = React.useCallback(
    (result: unknown) => {
      if (!isHotelImageUploadResult(result)) return;
      const key = normalizeMediaUrl(result.image.url) ?? result.image.url;
      const current = queryClient.getQueryData<UploadedIds>(uploadedIdsKey(hotelId)) ?? {};
      rememberIds({ ...current, [key]: result.image._id });
      setPhotos(result.photos);
      router.refresh();
    },
    [hotelId, queryClient, rememberIds, router],
  );

  const removePhoto = async () => {
    if (!pending) return;
    setRemoving(true);
    try {
      const result = await apiFetch<{ deleted: true; photos: string[] }>(
        `/api/hotels/${encodeURIComponent(hotelId)}/images/${encodeURIComponent(pending.imageId)}`,
        { method: 'DELETE' },
      );
      const rest = { ...uploadedIds };
      delete rest[pending.url];
      rememberIds(rest);
      setPhotos(result.photos);
      toast.success('Photo removed', {
        description: 'It no longer appears on the hotel page.',
      });
      setPending(null);
      router.refresh();
    } catch (error) {
      const message =
        error instanceof ApiRequestError && error.code === 'NOT_FOUND'
          ? 'That photo was already removed. The gallery has been refreshed.'
          : error instanceof Error
            ? error.message
            : 'The photo could not be removed. Please try again.';
      toast.error(message);
      if (error instanceof ApiRequestError && error.code === 'NOT_FOUND') {
        const rest = { ...uploadedIds };
        delete rest[pending.url];
        rememberIds(rest);
        setPending(null);
        router.refresh();
      }
    } finally {
      setRemoving(false);
    }
  };

  const shown = photos
    .map((raw) => ({ raw, src: normalizeMediaUrl(raw) }))
    .filter((photo): photo is { raw: string; src: string } => Boolean(photo.src));
  const anyWithoutId = shown.some((photo) => !uploadedIds[photo.src]);

  return (
    <div className="flex flex-col gap-5">
      {shown.length > 0 ? (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {shown.map((photo, index) => {
            const imageId = uploadedIds[photo.src];
            return (
              <li key={photo.src} className="flex flex-col gap-2">
                <div className="relative aspect-[4/3] overflow-hidden rounded-lg border border-border bg-surface-subtle">
                  <Image
                    src={photo.src}
                    alt={`${hotelName}, photo ${index + 1} of ${shown.length}`}
                    fill
                    sizes="(min-width: 1024px) 20vw, (min-width: 640px) 33vw, 50vw"
                    className="object-cover"
                  />
                </div>
                {imageId ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setPending({ url: photo.src, imageId, index })}
                  >
                    <TrashIcon aria-hidden="true" />
                    Remove photo {index + 1}
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground">Photo {index + 1} · uploaded earlier</p>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed border-border bg-surface-subtle px-4 py-8 text-center">
          <ImageIcon aria-hidden="true" weight="duotone" className="size-8 text-muted-foreground" />
          <p className="text-sm font-medium text-foreground">No photos yet</p>
          <p className="max-w-sm text-xs text-muted-foreground">
            Guests see a placeholder until you add photos. The first photo becomes the main image on the hotel page.
          </p>
        </div>
      )}

      {anyWithoutId && (
        <Alert>
          <InfoIcon aria-hidden="true" />
          <AlertTitle>Why some photos have no remove button</AlertTitle>
          <AlertDescription>
            The hotel profile lists photo addresses but not their server ids, and a photo can only be removed by its id.
            Photos you upload in this session can be removed here until you reload the page. Photos added earlier stay
            on the hotel page and still count toward the {MAX_HOTEL_PHOTOS}-photo limit.
          </AlertDescription>
        </Alert>
      )}

      <ImageUploadField
        uploadUrl={`/api/hotels/${encodeURIComponent(hotelId)}/images`}
        maxFiles={MAX_HOTEL_PHOTOS}
        existingCount={photos.length}
        onUploaded={handleUploaded}
        label="Add hotel photos"
      />

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !removing) setPending(null);
        }}
        title={pending ? `Remove photo ${pending.index + 1}?` : 'Remove photo?'}
        description="The photo is deleted from the server and disappears from the hotel page. This cannot be undone."
        confirmLabel="Remove photo"
        isPending={removing}
        onConfirm={removePhoto}
      />
    </div>
  );
}
