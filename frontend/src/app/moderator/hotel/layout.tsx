import { HotelModeratorSubnav } from '@/features/hotel-moderator/hotel-moderator-subnav';
import { loadSessionUser } from '@/features/hotel-moderator/server-auth';
import { isHotelModerator } from '@/features/hotel-bookings/hotel-booking-model';

/**
 * Shared chrome for the hotel moderator workspace (`/moderator/hotel/**`). The
 * workspace tabs show only for a hotel moderator; each page runs its own server
 * guard (redirect to login, temporary password, or a role notice) so no hotel data
 * is fetched for anyone else.
 */
export const dynamic = 'force-dynamic';

export default async function HotelModeratorLayout({ children }: { children: React.ReactNode }) {
  const user = await loadSessionUser();

  if (!isHotelModerator(user) || user.mustChangePassword) return children;

  return (
    <>
      <div className="mx-auto w-full max-w-7xl px-4 pt-8 sm:px-6 lg:px-8">
        <HotelModeratorSubnav />
      </div>
      {children}
    </>
  );
}
