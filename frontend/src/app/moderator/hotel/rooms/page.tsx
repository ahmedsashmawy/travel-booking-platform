import type { Metadata } from 'next';
import { WarningCircleIcon } from '@phosphor-icons/react/dist/ssr';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { serverApiFetch } from '@/lib/api/server';
import { AccessNotice } from '@/features/hotel-bookings/access-notice';
import { addDaysIso, parsePageParam, todayIso, type RoomStatusPage } from '@/features/hotel-moderator/moderator-model';
import { RoomsManager } from '@/features/hotel-moderator/rooms-manager';
import { requireHotelModerator } from '@/features/hotel-moderator/server-auth';

/**
 * `/moderator/hotel/rooms` — SSR + client dialogs (HTL-03, HTL-04, HTL-05, HTL-06,
 * GEN-03). Rooms are listed through the status report for tonight
 * (`GET /api/hotels/:id/availability`, ten rooms a page, keyed by `roomId`), which
 * also carries each room's windows, blocks and `everReserved` flag.
 */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Hotel rooms',
};

const SELF = '/moderator/hotel/rooms';

type SearchParams = Record<string, string | string[] | undefined>;

export default async function HotelRoomsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const session = await requireHotelModerator(SELF);
  if (!session) {
    return (
      <AccessNotice
        title="Only hotel moderators can manage rooms"
        description="Rooms are managed by the moderator assigned to the hotel. Sign in with that account to continue."
      />
    );
  }

  const page = parsePageParam((await searchParams).page);
  const today = todayIso();
  const query = new URLSearchParams({
    from: today,
    to: addDaysIso(today, 1),
    page: String(page),
  });
  const res = await serverApiFetch<RoomStatusPage>(
    `/api/hotels/${encodeURIComponent(session.hotelId)}/availability?${query.toString()}`,
  );
  if (!res.ok && res.status >= 500) {
    throw new Error(res.error?.message ?? 'The rooms could not be loaded right now.');
  }

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 px-4 py-8 sm:px-6 lg:px-8">
      <header className="flex max-w-2xl flex-col gap-2">
        <h1 className="font-display text-3xl font-semibold tracking-tight text-foreground">Rooms</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Add rooms, set the dates each one can be booked, block dates, and change beds, occupancy or price. A room that
          has ever been reserved can be deactivated but not deleted.
        </p>
      </header>

      {res.ok && res.data ? (
        <RoomsManager hotelId={session.hotelId} page={res.data} />
      ) : (
        <Alert variant="destructive">
          <WarningCircleIcon aria-hidden="true" />
          <AlertTitle>Rooms could not load</AlertTitle>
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
