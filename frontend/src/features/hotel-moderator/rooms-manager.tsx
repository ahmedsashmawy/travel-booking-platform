'use client';

import * as React from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import {
  BedIcon,
  CalendarBlankIcon,
  PencilSimpleIcon,
  PlusIcon,
  PowerIcon,
  TrashIcon,
  UsersIcon,
} from '@phosphor-icons/react';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { EmptyState } from '@/components/shared/empty-state';
import { PaginationBar } from '@/components/shared/pagination-bar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { apiFetch } from '@/lib/api/client';
import { ApiRequestError } from '@/lib/api/types';
import { formatMoney } from '@/lib/format/money';
import { PLATFORM_CURRENCY } from '@/features/hotels/hotel-format';
import type { RoomView } from '@/features/hotels/hotel-types';
import {
  describeNight,
  describeRange,
  describeRoomError,
  type RoomStatusPage,
  type RoomStatusView,
} from './moderator-model';
import { RoomDatesDialog } from './room-dates-dialog';
import { RoomFormDialog } from './room-form-dialog';

type Confirm = { kind: 'delete' | 'deactivate'; room: RoomStatusView };

export interface RoomsManagerProps {
  hotelId: string;
  page: RoomStatusPage;
}

const TONE_BADGE = {
  available: 'confirmed',
  booked: 'destructive',
  held: 'pending',
  blocked: 'secondary',
} as const;

/**
 * HTL-03..06 room list for `/moderator/hotel/rooms`. Rows come from the SSR status
 * report (`RoomStatusView`, keyed by `roomId`) for tonight, so each card shows the
 * room's live state. Every mutation refreshes the server data with `router.refresh()`.
 * Delete and deactivate pass through `<ConfirmDialog />`; a room that was ever
 * reserved cannot be deleted (409 `ROOM_UNAVAILABLE`), so its delete is replaced by
 * an explanation and the deactivate action.
 */
export function RoomsManager({ hotelId, page }: RoomsManagerProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [formRoom, setFormRoom] = React.useState<RoomStatusView | null>(null);
  const [formOpen, setFormOpen] = React.useState(false);
  const [datesRoomId, setDatesRoomId] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<Confirm | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [togglingId, setTogglingId] = React.useState<string | null>(null);

  const rooms = page.data;
  const datesRoom = rooms.find((room) => room.roomId === datesRoomId) ?? null;

  const refresh = React.useCallback(() => router.refresh(), [router]);

  const goToPage = (next: number) => {
    const params = new URLSearchParams(searchParams?.toString());
    if (next <= 1) params.delete('page');
    else params.set('page', String(next));
    const query = params.toString();
    router.push(query ? `${pathname}?${query}` : (pathname ?? '/moderator/hotel/rooms'));
  };

  const roomUrl = (room: RoomStatusView) =>
    `/api/hotels/${encodeURIComponent(hotelId)}/rooms/${encodeURIComponent(room.roomId)}`;

  const activate = async (room: RoomStatusView) => {
    setTogglingId(room.roomId);
    try {
      await apiFetch<RoomView>(roomUrl(room), {
        method: 'PATCH',
        body: JSON.stringify({ isActive: true }),
      });
      toast.success(`Room ${room.roomNumber} is active`, {
        description: 'It shows in search again.',
      });
      refresh();
    } catch (error) {
      toast.error(describeRoomError(error, 'The room could not be activated.'));
    } finally {
      setTogglingId(null);
    }
  };

  const runConfirmed = async () => {
    if (!confirm) return;
    const { kind, room } = confirm;
    setBusy(true);
    try {
      if (kind === 'delete') {
        await apiFetch<{ id: string; deleted: true }>(roomUrl(room), {
          method: 'DELETE',
        });
        toast.success(`Room ${room.roomNumber} deleted`);
        if (rooms.length === 1 && page.meta.page > 1) {
          setConfirm(null);
          goToPage(page.meta.page - 1);
          return;
        }
      } else {
        await apiFetch<RoomView>(roomUrl(room), {
          method: 'PATCH',
          body: JSON.stringify({ isActive: false }),
        });
        toast.success(`Room ${room.roomNumber} deactivated`, {
          description: 'It no longer shows in search.',
        });
      }
      setConfirm(null);
      refresh();
    } catch (error) {
      const fallback = kind === 'delete' ? 'The room could not be deleted.' : 'The room could not be deactivated.';
      toast.error(describeRoomError(error, fallback), { duration: 8000 });
      setConfirm(null);
      if (error instanceof ApiRequestError && (error.code === 'ROOM_UNAVAILABLE' || error.code === 'NOT_FOUND')) {
        refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {page.meta.total === 0
            ? 'No rooms yet.'
            : `${page.meta.total} ${page.meta.total === 1 ? 'room' : 'rooms'} · status for tonight (${page.meta.from})`}
        </p>
        <Button
          type="button"
          onClick={() => {
            setFormRoom(null);
            setFormOpen(true);
          }}
        >
          <PlusIcon aria-hidden="true" />
          Add room
        </Button>
      </div>

      {rooms.length === 0 ? (
        <EmptyState
          title="Add your first room"
          description="Each room is a bookable unit with its own number, beds, occupancy and nightly price. After adding it, open its dates to make it bookable."
          actionLabel="Add room"
          onAction={() => {
            setFormRoom(null);
            setFormOpen(true);
          }}
          icon={<BedIcon aria-hidden="true" weight="duotone" className="size-6" />}
        />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rooms.map((room) => {
            const tonight = room.nights[0] ? describeNight(room.nights[0]) : null;
            const nextWindow = room.availability.find((range) => range.to > page.meta.from);
            return (
              <li
                key={room.roomId}
                className="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-card p-5 shadow-[var(--shadow-card)]"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <h2 className="font-display text-lg font-semibold text-foreground">Room {room.roomNumber}</h2>
                    <p className="break-words text-sm text-muted-foreground">{room.type}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {room.isActive ? (
                      <Badge variant="confirmed">Active</Badge>
                    ) : (
                      <Badge variant="pending">Deactivated</Badge>
                    )}
                    {tonight && room.isActive && (
                      <Badge variant={TONE_BADGE[tonight.tone]} title={tonight.description}>
                        Tonight: {tonight.label}
                      </Badge>
                    )}
                  </div>
                </div>

                <dl className="grid grid-cols-3 gap-2 text-sm">
                  <div className="flex flex-col gap-0.5">
                    <dt className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <BedIcon aria-hidden="true" className="size-3.5" />
                      Beds
                    </dt>
                    <dd className="font-medium tabular-nums text-foreground">{room.beds}</dd>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <dt className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                      <UsersIcon aria-hidden="true" className="size-3.5" />
                      Sleeps
                    </dt>
                    <dd className="font-medium tabular-nums text-foreground">{room.maxOccupancy}</dd>
                  </div>
                  <div className="flex flex-col gap-0.5">
                    <dt className="text-xs text-muted-foreground">Per night</dt>
                    <dd className="font-mono font-semibold tabular-nums text-foreground">
                      {formatMoney(room.pricePerNightMinor, PLATFORM_CURRENCY)}
                    </dd>
                  </div>
                </dl>

                <div className="flex flex-col gap-1 rounded-lg bg-surface-subtle px-3 py-2 text-xs text-muted-foreground">
                  <span>
                    {room.availability.length === 0
                      ? 'No bookable window yet'
                      : `${room.availability.length} ${room.availability.length === 1 ? 'window' : 'windows'}${
                          nextWindow ? ` · next: ${describeRange(nextWindow)}` : ' · all in the past'
                        }`}
                  </span>
                  <span>
                    {room.blocked.length === 0
                      ? 'No blocked dates'
                      : `${room.blocked.length} blocked ${room.blocked.length === 1 ? 'range' : 'ranges'}`}
                  </span>
                </div>

                <div className="mt-auto flex flex-wrap gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setFormRoom(room);
                      setFormOpen(true);
                    }}
                  >
                    <PencilSimpleIcon aria-hidden="true" />
                    Edit
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => setDatesRoomId(room.roomId)}>
                    <CalendarBlankIcon aria-hidden="true" />
                    Dates
                  </Button>
                  {room.isActive ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirm({ kind: 'deactivate', room })}
                    >
                      <PowerIcon aria-hidden="true" />
                      Deactivate
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={togglingId === room.roomId}
                      onClick={() => void activate(room)}
                    >
                      <PowerIcon aria-hidden="true" />
                      {togglingId === room.roomId ? 'Activating…' : 'Activate'}
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="text-status-danger hover:text-status-danger"
                    disabled={room.everReserved}
                    aria-describedby={room.everReserved ? `room-${room.roomId}-delete-hint` : undefined}
                    onClick={() => setConfirm({ kind: 'delete', room })}
                  >
                    <TrashIcon aria-hidden="true" />
                    Delete
                  </Button>
                </div>
                {room.everReserved && (
                  <p id={`room-${room.roomId}-delete-hint`} className="-mt-2 text-xs text-muted-foreground">
                    This room has been reserved before, so it can be deactivated but not deleted.
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {page.meta.totalPages > 1 && <PaginationBar meta={page.meta} onPageChange={goToPage} />}

      <RoomFormDialog hotelId={hotelId} open={formOpen} onOpenChange={setFormOpen} room={formRoom} onSaved={refresh} />

      <RoomDatesDialog
        hotelId={hotelId}
        room={datesRoom}
        onOpenChange={(open) => {
          if (!open) setDatesRoomId(null);
        }}
        onChanged={refresh}
      />

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirm(null);
        }}
        title={
          confirm?.kind === 'delete'
            ? `Delete room ${confirm.room.roomNumber}?`
            : `Deactivate room ${confirm?.room.roomNumber ?? ''}?`
        }
        description={
          confirm?.kind === 'delete'
            ? 'The room and its dates are removed for good. Only rooms that were never reserved can be deleted.'
            : 'The room leaves search and cannot be booked. This is refused while any confirmed or held night is still ahead; you can activate it again later.'
        }
        confirmLabel={confirm?.kind === 'delete' ? 'Delete room' : 'Deactivate room'}
        isPending={busy}
        onConfirm={runConfirmed}
      />
    </div>
  );
}
