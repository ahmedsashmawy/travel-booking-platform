'use client';

import { HotelWorkspaceError } from '@/features/hotel-moderator/workspace-error';

export default function HotelAvailabilityError({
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
      heading="The occupancy grid could not load"
      description="Your date range is still in the address bar. Try again in a moment."
    />
  );
}
