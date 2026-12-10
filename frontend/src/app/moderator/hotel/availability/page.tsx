import type { Metadata } from 'next';
import { WarningCircleIcon, WarningIcon } from '@phosphor-icons/react/dist/ssr';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { serverApiFetch } from '@/lib/api/server';
import { AccessNotice } from '@/features/hotel-bookings/access-notice';
import {
  parseGridRange,
  parsePageParam,
  todayIso,
  type RoomStatusPage,
} from '@/features/hotel-moderator/moderator-model';
import { OccupancyGrid } from '@/features/hotel-moderator/occupancy-grid';
import { requireHotelModerator } from '@/features/hotel-moderator/server-auth';

/**
 * `/moderator/hotel/availability` — SSR + client range form (HTL-08). Shows each
 * room's status per night for `[from, to)` (default today + 14 nights, at most 92)
 * as Available, Booked with the reservation reference, Held, or Blocked.
 */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Room availability grid',
};

const SELF = '/moderator/hotel/availability';

type SearchParams = Record<string, string | string[] | undefined>;

export default async function HotelAvailabilityPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const range = parseGridRange(params);
  const nextPath = `${SELF}?${new URLSearchParams({ from: range.from, to: range.to }).toString()}`;
  const session = await requireHotelModerator(nextPath);
  if (!session) {
    return (
      <AccessNotice
        title="Only hotel moderators can see room availability"
        description="The occupancy grid is shown to the moderator assigned to the hotel. Sign in with that account to continue."
      />
    );
  }

  const page = parsePageParam(params.page);
  const query = new URLSearchParams({
    from: range.from,
    to: range.to,
    page: String(page),
  });
  const res = await serverApiFetch<RoomStatusPage>(
    `/api/hotels/${encodeURIComponent(session.hotelId)}/availability?${query.toString()}`,
  );
  if (!res.ok && res.status >= 500) {
    throw new Error(res.error?.message ?? 'The occupancy grid could not be loaded right now.');
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-8">
      <header className="flex max-w-2xl flex-col gap-2">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">Availability grid</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Every room&apos;s status for each night of the range. Booked nights show the reservation reference and link to
          the reservations list.
        </p>
      </header>

      {range.issue && (
        <Alert variant="warning" role="status">
          <WarningIcon aria-hidden="true" />
          <AlertTitle>Showing the next 14 nights instead</AlertTitle>
          <AlertDescription>{range.issue}</AlertDescription>
        </Alert>
      )}

      {res.ok && res.data ? (
        <OccupancyGrid page={res.data} from={range.from} to={range.to} today={todayIso()} />
      ) : (
        <Alert variant="destructive">
          <WarningCircleIcon aria-hidden="true" />
          <AlertTitle>The grid could not load</AlertTitle>
          <AlertDescription>
            {res.status === 403
              ? 'Your account is not assigned to this hotel any more. Ask an admin to check your hotel assignment.'
              : (res.error?.message ?? 'Please try again in a moment.')}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
}
