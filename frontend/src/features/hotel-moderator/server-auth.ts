import { cache } from 'react';
import { redirect } from 'next/navigation';
import { serverApiFetch } from '@/lib/api/server';
import type { UserProfile } from '@/lib/api/types';
import { isHotelModerator } from '@/features/hotel-bookings/hotel-booking-model';

/** One `/api/auth/me` per request, shared by the workspace layout and its page. */
export const loadSessionUser = cache(async (): Promise<UserProfile | null> => {
  const me = await serverApiFetch<UserProfile>('/api/auth/me');
  return me.ok && me.data ? me.data : null;
});

export interface HotelModeratorSession {
  user: UserProfile;
  hotelId: string;
}

/**
 * HTL-01..10 server guard for `/moderator/hotel/**`. Never checks a
 * `hotel_moderator` role: a hotel moderator is `role === 'moderator'` with
 * `providerType === 'hotel'`, and `providerId` is their hotel. Guests go to
 * `/login?next=`, a temporary password goes to `/change-password` (ACC-07a),
 * and any other signed-in account gets `null` so the page renders a notice
 * without loading hotel data.
 */
export async function requireHotelModerator(nextPath: string): Promise<HotelModeratorSession | null> {
  const user = await loadSessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  if (user.mustChangePassword) redirect('/change-password');
  if (!isHotelModerator(user)) return null;
  return { user, hotelId: user.providerId };
}
