'use client';

import { HotelWorkspaceError } from '@/features/hotel-moderator/workspace-error';

export default function HotelModeratorError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <HotelWorkspaceError
      error={error}
      reset={reset}
      heading="The hotel desk hit a snag"
      description="Your hotel profile could not be loaded. Try again in a moment."
    />
  );
}
