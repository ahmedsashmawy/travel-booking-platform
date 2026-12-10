import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowSquareOutIcon, WarningCircleIcon } from '@phosphor-icons/react/dist/ssr';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { serverApiFetch } from '@/lib/api/server';
import { AccessNotice } from '@/features/hotel-bookings/access-notice';
import { HotelPhotosManager } from '@/features/hotel-moderator/hotel-photos-manager';
import { HotelPoliciesForm } from '@/features/hotel-moderator/hotel-policies-form';
import { HotelProfileForm } from '@/features/hotel-moderator/hotel-profile-form';
import { requireHotelModerator } from '@/features/hotel-moderator/server-auth';
import type { HotelView } from '@/features/hotels/hotel-types';

/**
 * `/moderator/hotel` — SSR + client forms (HTL-01, HTL-09, HTL-10, GEN-08). The
 * hotel is read per request with the moderator's cookie; edits go through client
 * islands that refresh this page after each save.
 */
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Hotel profile & policies',
};

const SELF = '/moderator/hotel';

export default async function HotelModeratorPage() {
  const session = await requireHotelModerator(SELF);
  if (!session) {
    return (
      <AccessNotice
        title="Only hotel moderators can open this workspace"
        description="The hotel workspace belongs to the moderator assigned to a hotel. Sign in with that account to continue."
      />
    );
  }

  const res = await serverApiFetch<HotelView>(`/api/hotels/${encodeURIComponent(session.hotelId)}`);
  if (!res.ok || !res.data) {
    if (res.status >= 500) throw new Error(res.error?.message ?? 'The hotel could not be loaded right now.');
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-10 sm:px-6">
        <Alert variant="destructive">
          <WarningCircleIcon aria-hidden="true" />
          <AlertTitle>Your hotel could not be loaded</AlertTitle>
          <AlertDescription>
            {res.status === 404
              ? 'The hotel assigned to your account no longer exists. Ask an admin to check your hotel assignment.'
              : (res.error?.message ?? 'Please try again in a moment.')}
          </AlertDescription>
        </Alert>
      </div>
    );
  }
  const hotel = res.data;
  const timesMissing = !hotel.checkInTime || !hotel.checkOutTime;

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-8 px-4 py-8 sm:px-6 lg:px-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 max-w-2xl flex-col gap-2">
          <h1 className="break-words font-display text-3xl font-semibold tracking-tight text-foreground">
            {hotel.name}
          </h1>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Edit what guests see on your hotel page: the profile, photos, check-in and check-out times, and the
            cancellation policy.
          </p>
        </div>
        <Button asChild variant="outline" className="self-start sm:self-auto">
          <Link href={`/hotels/${hotel.id}`}>
            <ArrowSquareOutIcon aria-hidden="true" />
            View public page
          </Link>
        </Button>
      </header>

      {!hotel.isActive && (
        <Alert variant="warning">
          <WarningCircleIcon aria-hidden="true" />
          <AlertTitle>Your hotel is deactivated</AlertTitle>
          <AlertDescription>
            An admin has taken the hotel out of search. You can still edit it; confirmed reservations stay valid.
          </AlertDescription>
        </Alert>
      )}
      {timesMissing && (
        <Alert variant="warning">
          <WarningCircleIcon aria-hidden="true" />
          <AlertTitle>Guests cannot book yet</AlertTitle>
          <AlertDescription>
            Set the check-in and check-out times under Policies. Until both are set the hotel cannot take bookings.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-8 lg:grid-cols-2 lg:items-start">
        <section
          aria-labelledby="hotel-profile-heading"
          className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:p-6"
        >
          <div className="flex flex-col gap-1">
            <h2 id="hotel-profile-heading" className="font-display text-xl font-semibold text-foreground">
              Profile
            </h2>
            <p className="text-sm text-muted-foreground">Only the fields you change are saved.</p>
          </div>
          <HotelProfileForm hotel={hotel} />
        </section>

        <section
          aria-labelledby="hotel-policies-heading"
          className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:p-6"
        >
          <div className="flex flex-col gap-1">
            <h2 id="hotel-policies-heading" className="font-display text-xl font-semibold text-foreground">
              Policies
            </h2>
            <p className="text-sm text-muted-foreground">
              Times and cancellation tiers are saved together. Existing reservations keep their original terms.
            </p>
          </div>
          <HotelPoliciesForm hotel={hotel} />
        </section>
      </div>

      <section
        aria-labelledby="hotel-photos-heading"
        className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-5 sm:p-6"
      >
        <div className="flex flex-col gap-1">
          <h2 id="hotel-photos-heading" className="font-display text-xl font-semibold text-foreground">
            Photos
          </h2>
          <p className="text-sm text-muted-foreground">
            Up to 5 JPEG or PNG photos, 5 MB each, shown on the hotel page in upload order.
          </p>
        </div>
        <HotelPhotosManager hotelId={hotel.id} hotelName={hotel.name} photos={hotel.photos} />
      </section>
    </div>
  );
}
