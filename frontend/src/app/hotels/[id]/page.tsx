import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { serverApiFetch, type ServerFetchResult } from '@/lib/api/server';
import { HotelDetailShell } from '@/features/hotels/hotel-detail-shell';
import { parseStaySearchParams, type StaySearchParams } from '@/features/hotels/hotel-format';
import { AvailableRoomsBookingPanel } from '@/features/hotel-bookings/available-rooms-booking-panel';
import { HotelReviewsSection } from '@/features/hotel-bookings/hotel-reviews-section';
import type { HotelDetailView } from '@/features/hotels/hotel-types';

/**
 * HTL-02 `/hotels/[id]` — SSR + client islands (docs/frontend/routes.csv). Availability
 * depends on the dates in the URL and changes by the minute, so the page is rendered per
 * request with `cache: 'no-store'`; booking, reviews and favourites hydrate as islands.
 */
export const dynamic = 'force-dynamic';

type SearchParams = Record<string, string | string[] | undefined>;

interface HotelPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<SearchParams>;
}

const OBJECT_ID = /^[a-f\d]{24}$/i;

/**
 * Sends ONLY `checkIn` and `checkOut` (both or neither): the detail query DTO rejects
 * any other key, so `guests`/`rooms` stay in the URL for the booking panel alone.
 */
const fetchHotel = cache(
  (id: string, checkIn?: string, checkOut?: string): Promise<ServerFetchResult<HotelDetailView>> => {
    const query = checkIn && checkOut ? `?${new URLSearchParams({ checkIn, checkOut }).toString()}` : '';
    return serverApiFetch<HotelDetailView>(`/api/hotels/${encodeURIComponent(id)}${query}`);
  },
);

interface ResolvedHotel {
  hotel: HotelDetailView;
  stay: StaySearchParams;
  stayNotice?: string;
}

function describeStayError(result: ServerFetchResult<unknown>): string {
  const issues = (result.error?.details ?? [])
    .map((detail) => (detail.field && detail.issue ? `${detail.field} ${detail.issue}` : null))
    .filter(Boolean);
  const message = result.error?.message ?? 'The stay dates are not valid.';
  return issues.length > 0 ? `${message} (${issues.join('; ')}).` : message;
}

async function resolveHotel(id: string, rawSearch: SearchParams): Promise<ResolvedHotel> {
  if (!OBJECT_ID.test(id)) notFound();

  const stay = parseStaySearchParams(rawSearch);
  const withDates = Boolean(stay.checkIn && stay.checkOut);
  const first = await fetchHotel(id, stay.checkIn, stay.checkOut);

  if (first.ok && first.data) {
    return { hotel: first.data, stay, stayNotice: stay.issue };
  }
  if (first.status === 404) notFound();

  // A past check-in (hotel time zone) or a bad range: show the hotel without dates.
  if (first.status === 400 && withDates) {
    const fallback = await fetchHotel(id);
    if (fallback.ok && fallback.data) {
      return {
        hotel: fallback.data,
        stay: { guests: stay.guests, rooms: stay.rooms },
        stayNotice: describeStayError(first),
      };
    }
    if (fallback.status === 404) notFound();
  }
  if (first.status === 400) notFound();

  throw new Error(first.error?.message ?? 'This hotel could not be loaded right now.');
}

export async function generateMetadata({ params, searchParams }: HotelPageProps): Promise<Metadata> {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  if (!OBJECT_ID.test(id)) return { title: 'Hotel not found' };
  const result = await fetchHotel(id, ...datesFor(search));
  if (result.status === 404) return { title: 'Hotel not found' };
  if (!result.ok || !result.data) return { title: 'Hotel details' };
  return {
    title: result.data.name,
    description:
      result.data.description?.slice(0, 160) ??
      `${result.data.starClass}-star hotel at ${result.data.address}.`,
  };
}

function datesFor(search: SearchParams): [string?, string?] {
  const stay = parseStaySearchParams(search);
  return [stay.checkIn, stay.checkOut];
}

export default async function HotelDetailPage({ params, searchParams }: HotelPageProps) {
  const [{ id }, search] = await Promise.all([params, searchParams]);
  const { hotel, stay, stayNotice } = await resolveHotel(id, search);

  return (
    <HotelDetailShell
      hotel={hotel}
      stayNotice={stayNotice}
      // TODO(P5 BON-02): mount <FavouriteToggle targetType="hotel" targetId={hotel.id} /> once the bonus unlocks.
      favouriteSlot={null}
      bookingSlot={
        <AvailableRoomsBookingPanel
          hotelId={hotel.id}
          hotelName={hotel.name}
          isActive={hotel.isActive}
          initialCheckIn={stay.checkIn}
          initialCheckOut={stay.checkOut}
          initialGuests={stay.guests}
          initialRooms={stay.rooms}
        />
      }
      reviewsSlot={
        <HotelReviewsSection
          hotelId={hotel.id}
          initialRatingAvg={hotel.ratingAvg}
          initialRatingCount={hotel.ratingCount}
        />
      }
    />
  );
}
