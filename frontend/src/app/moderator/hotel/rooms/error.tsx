'use client';

import { HotelWorkspaceError } from '@/features/hotel-moderator/workspace-error';

export default function HotelRoomsError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <HotelWorkspaceError
      error={error}
      reset={reset}
      heading="Rooms could not load"
      description="The room list is unavailable right now. Your rooms and their dates are unchanged."
    />
  );
}
