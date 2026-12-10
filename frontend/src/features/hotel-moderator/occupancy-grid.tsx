'use client';

import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { ArrowClockwiseIcon, BedIcon, CalendarBlankIcon } from '@phosphor-icons/react';
import { EmptyState } from '@/components/shared/empty-state';
import { FormErrorSummary, type FormErrorSummaryItem } from '@/components/shared/form-error-summary';
import { PaginationBar } from '@/components/shared/pagination-bar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { MAX_STAY_NIGHTS, isCalendarDate, nightsBetween } from '@/features/hotels/hotel-format';
import {
  addDaysIso,
  describeBlockReason,
  describeNight,
  shortDateLabel,
  weekdayLabel,
  type NightTone,
  type RoomStatusPage,
} from './moderator-model';

const rangeSchema = z
  .object({
    from: z.string().refine(isCalendarDate, 'Choose a start date.'),
    to: z.string().refine(isCalendarDate, 'Choose an end date.'),
  })
  .superRefine((values, ctx) => {
    if (!isCalendarDate(values.from) || !isCalendarDate(values.to)) return;
    const nights = nightsBetween(values.from, values.to);
    if (nights < 1) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: 'The end date must be after the start date.',
      });
    } else if (nights > MAX_STAY_NIGHTS) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `Show at most ${MAX_STAY_NIGHTS} nights at a time.`,
      });
    }
  });

type RangeValues = z.infer<typeof rangeSchema>;

/** Semantic status tokens; every cell also carries a text label (never colour alone). */
const TONE_CLASSES: Record<NightTone, string> = {
  available: 'border-status-confirmed-border bg-status-confirmed-bg text-status-confirmed',
  booked: 'border-status-danger-border bg-status-danger-bg text-status-danger',
  held: 'border-status-pending-border bg-status-pending-bg text-status-pending',
  blocked: 'border-border bg-muted text-muted-foreground',
};

const LEGEND: Array<{ tone: NightTone; label: string; hint: string }> = [
  { tone: 'available', label: 'Available', hint: 'open for booking' },
  { tone: 'booked', label: 'Booked · REF', hint: 'confirmed reservation' },
  { tone: 'held', label: 'Held', hint: 'awaiting payment' },
  {
    tone: 'blocked',
    label: 'Blocked',
    hint: 'blocked, outside a window or room deactivated',
  },
];

const PRESETS = [7, 14, 30];

export interface OccupancyGridProps {
  page: RoomStatusPage;
  from: string;
  to: string;
  today: string;
}

/**
 * HTL-08 occupancy matrix for `/moderator/hotel/availability`: one row per room,
 * one column per night of `[from, to)`, read straight from
 * `GET /api/hotels/:id/availability` (no client-side occupancy logic). The room
 * column is sticky inside an `overflow-x-auto` frame so phones scroll the nights
 * only. The range lives in the URL (`?from=&to=&page=`) so it survives reloads.
 */
export function OccupancyGrid({ page, from, to, today }: OccupancyGridProps) {
  const router = useRouter();
  const pathname = usePathname() ?? '/moderator/hotel/availability';
  const [isNavigating, startTransition] = React.useTransition();
  const form = useForm<RangeValues>({
    resolver: zodResolver(rangeSchema),
    mode: 'onTouched',
    defaultValues: { from, to },
  });
  const { errors, submitCount } = form.formState;

  React.useEffect(() => {
    form.reset({ from, to });
  }, [form, from, to]);

  const navigate = (next: { from: string; to: string; page?: number }) => {
    const params = new URLSearchParams({ from: next.from, to: next.to });
    if (next.page && next.page > 1) params.set('page', String(next.page));
    startTransition(() => router.push(`${pathname}?${params.toString()}`));
  };

  const summary: FormErrorSummaryItem[] = [
    ...(errors.from ? [{ fieldId: 'grid-from', label: 'Start date' }] : []),
    ...(errors.to ? [{ fieldId: 'grid-to', label: 'End date' }] : []),
  ];

  const nights = page.data[0]?.nights.map((night) => night.date) ?? [];
  const dates = nights.length > 0 ? nights : Array.from({ length: page.meta.nights }, (_, i) => addDaysIso(from, i));

  return (
    <div className="flex flex-col gap-5">
      <form
        onSubmit={form.handleSubmit((values) => navigate(values))}
        noValidate
        className="flex flex-col gap-3 rounded-xl border border-border bg-card p-4 sm:p-5"
        aria-label="Date range"
      >
        <FormErrorSummary errors={summary} submitCount={submitCount} headingAs="h2" />
        <div className="grid gap-3 sm:grid-cols-[repeat(2,minmax(0,12rem))_auto] sm:items-end">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="grid-from">From (first night)</Label>
            <Input
              id="grid-from"
              type="date"
              aria-invalid={Boolean(errors.from)}
              aria-describedby={errors.from ? 'grid-from-error' : undefined}
              {...form.register('from')}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="grid-to">Until (not included)</Label>
            <Input
              id="grid-to"
              type="date"
              aria-invalid={Boolean(errors.to)}
              aria-describedby={errors.to ? 'grid-to-error' : undefined}
              {...form.register('to')}
            />
          </div>
          <Button type="submit" disabled={isNavigating} className="sm:justify-self-start">
            <CalendarBlankIcon aria-hidden="true" />
            {isNavigating ? 'Loading…' : 'Show nights'}
          </Button>
        </div>
        {errors.from && (
          <p id="grid-from-error" className="text-xs text-status-danger">
            {errors.from.message}
          </p>
        )}
        {errors.to && (
          <p id="grid-to-error" className="text-xs text-status-danger">
            {errors.to.message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">From today:</span>
          {PRESETS.map((days) => (
            <Button
              key={days}
              type="button"
              size="sm"
              variant="outline"
              disabled={isNavigating}
              onClick={() => navigate({ from: today, to: addDaysIso(today, days) })}
            >
              {days} nights
            </Button>
          ))}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={isNavigating}
            onClick={() => startTransition(() => router.refresh())}
          >
            <ArrowClockwiseIcon aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </form>

      <ul aria-label="Legend" className="flex flex-wrap gap-2 text-xs">
        {LEGEND.map((item) => (
          <li
            key={item.tone}
            className={cn('inline-flex items-center gap-1.5 rounded-md border px-2 py-1', TONE_CLASSES[item.tone])}
          >
            <span className="font-semibold">{item.label}</span>
            <span className="opacity-90">— {item.hint}</span>
          </li>
        ))}
      </ul>

      {page.data.length === 0 ? (
        <EmptyState
          title="No rooms to show"
          description="Add rooms and their availability windows first; the grid then shows each night's status."
          actionLabel="Manage rooms"
          actionHref="/moderator/hotel/rooms"
          icon={<BedIcon aria-hidden="true" weight="duotone" className="size-6" />}
        />
      ) : (
        <div
          className={cn(
            'relative overflow-x-auto rounded-xl border border-border bg-card transition-opacity',
            isNavigating && 'opacity-60',
          )}
          role="region"
          aria-label={`Room status from ${from} until ${to}`}
          tabIndex={0}
        >
          <table className="w-max min-w-full border-separate border-spacing-0 text-xs">
            <caption className="sr-only">
              Each room&apos;s status per night from {from} until {to} (end date not included).
            </caption>
            <thead>
              <tr>
                <th
                  scope="col"
                  className="sticky left-0 z-20 border-b border-r border-border bg-surface-subtle px-3 py-2 text-left font-medium text-muted-foreground"
                >
                  Room
                </th>
                {dates.map((date) => (
                  <th
                    key={date}
                    scope="col"
                    className={cn(
                      'border-b border-border bg-surface-subtle px-1.5 py-2 text-center font-medium text-muted-foreground',
                      date === today && 'text-foreground',
                    )}
                  >
                    <span className="block font-mono tabular-nums">{shortDateLabel(date)}</span>
                    <span className="block text-[0.6875rem] font-normal">
                      {weekdayLabel(date)}
                      {date === today ? ' · today' : ''}
                    </span>
                    <span className="sr-only">{date}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {page.data.map((room) => (
                <tr key={room.roomId}>
                  <th
                    scope="row"
                    className="sticky left-0 z-10 min-w-[8rem] max-w-[11rem] border-b border-r border-border bg-card px-3 py-2 text-left align-top font-normal"
                  >
                    <span className="block font-semibold text-foreground">Room {room.roomNumber}</span>
                    <span className="block truncate text-muted-foreground" title={room.type}>
                      {room.type}
                    </span>
                    {!room.isActive && <span className="block text-status-pending">Deactivated</span>}
                  </th>
                  {room.nights.map((night) => {
                    const cell = describeNight(night);
                    const content = (
                      <>
                        <span className="block font-semibold leading-tight">
                          {cell.tone === 'booked' ? 'Booked' : cell.label}
                        </span>
                        {cell.tone === 'booked' && night.reference && (
                          <span className="block font-mono leading-tight">· {night.reference}</span>
                        )}
                        {cell.tone === 'blocked' && night.reason && (
                          <span className="block leading-tight">{describeBlockReason(night.reason)}</span>
                        )}
                        <span className="sr-only">{cell.description}</span>
                      </>
                    );
                    return (
                      <td key={night.date} className="border-b border-border p-1 align-top">
                        {cell.tone === 'booked' ? (
                          <Link
                            href={`/moderator/hotel/reservations?from=${night.date}&to=${addDaysIso(night.date, 1)}`}
                            title={cell.description}
                            className={cn(
                              'block min-h-12 min-w-[6.5rem] rounded-md border px-1.5 py-1 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring',
                              TONE_CLASSES[cell.tone],
                            )}
                          >
                            {content}
                          </Link>
                        ) : (
                          <div
                            title={cell.description}
                            className={cn(
                              'min-h-12 min-w-[6.5rem] rounded-md border px-1.5 py-1',
                              TONE_CLASSES[cell.tone],
                            )}
                          >
                            {content}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {page.meta.totalPages > 1 && (
        <PaginationBar meta={page.meta} onPageChange={(next) => navigate({ from, to, page: next })} />
      )}
    </div>
  );
}
