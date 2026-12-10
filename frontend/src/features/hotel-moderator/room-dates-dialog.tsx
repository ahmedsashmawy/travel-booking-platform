'use client';

import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { CalendarPlusIcon, PencilSimpleIcon, ProhibitIcon, TrashIcon, WarningCircleIcon } from '@phosphor-icons/react';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { FormErrorSummary, type FormErrorSummaryItem } from '@/components/shared/form-error-summary';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api/client';
import { applyApiErrors } from '@/lib/forms/apply-api-errors';
import { isCalendarDate } from '@/features/hotels/hotel-format';
import type { BlockedRange, DateRange, RoomView } from '@/features/hotels/hotel-types';
import { describeRange, describeRoomError, rangesOverlap, type RoomStatusView } from './moderator-model';

interface RangeValues {
  from: string;
  to: string;
  reason: string;
}

/** Client copy of the backend checks: real dates, `to` after `from`, no overlap with `others`. */
export function rangeSchema(others: readonly DateRange[], what: string) {
  return z
    .object({
      from: z.string().refine(isCalendarDate, 'Choose the first night.'),
      to: z.string().refine(isCalendarDate, 'Choose the end date (the morning after the last night).'),
      reason: z.string().trim().max(200, 'Keep the reason to 200 characters.'),
    })
    .superRefine((values, ctx) => {
      if (!isCalendarDate(values.from) || !isCalendarDate(values.to)) return;
      if (values.to <= values.from) {
        ctx.addIssue({
          code: 'custom',
          path: ['to'],
          message: 'The end date must be after the start date.',
        });
        return;
      }
      const clash = others.find((other) => rangesOverlap(other, values));
      if (clash) {
        ctx.addIssue({
          code: 'custom',
          path: ['from'],
          message: `Overlaps the ${what} ${describeRange(clash)}.`,
        });
      }
    });
}

type RangeKind = 'availability' | 'blocked';

interface RangeFormProps {
  kind: RangeKind;
  idPrefix: string;
  /** Ranges the new or edited one may not overlap. */
  others: readonly DateRange[];
  initial?: RangeValues;
  submitLabel: string;
  onCancelEdit?: () => void;
  onSubmit: (values: RangeValues) => Promise<void>;
}

const EMPTY_RANGE: RangeValues = { from: '', to: '', reason: '' };

function RangeForm({ kind, idPrefix, others, initial, submitLabel, onCancelEdit, onSubmit }: RangeFormProps) {
  const [formError, setFormError] = React.useState<string | null>(null);
  const schema = React.useMemo(() => rangeSchema(others, kind === 'availability' ? 'window' : 'block'), [kind, others]);
  const form = useForm<RangeValues>({
    resolver: zodResolver(schema),
    mode: 'onTouched',
    defaultValues: initial ?? EMPTY_RANGE,
  });
  const { errors, isSubmitting, submitCount } = form.formState;

  const fieldId = (field: keyof RangeValues) => `${idPrefix}-${field}`;
  const summary: FormErrorSummaryItem[] = (
    [
      ['from', 'Start date'],
      ['to', 'End date'],
      ['reason', 'Reason'],
    ] as const
  )
    .filter(([field]) => errors[field])
    .map(([field, label]) => ({ fieldId: fieldId(field), label }));

  const submit = async (values: RangeValues) => {
    setFormError(null);
    try {
      await onSubmit(values);
      form.reset(EMPTY_RANGE);
    } catch (error) {
      const mapped = applyApiErrors(form, error);
      setFormError(describeRoomError(error, mapped));
    }
  };

  const fieldError = (field: keyof RangeValues) =>
    errors[field] ? (
      <p id={`${fieldId(field)}-error`} className="text-xs text-status-danger">
        {errors[field]?.message}
      </p>
    ) : null;

  return (
    <form onSubmit={form.handleSubmit(submit)} noValidate className="flex flex-col gap-3">
      {formError && (
        <Alert variant="destructive">
          <WarningCircleIcon aria-hidden="true" />
          <AlertTitle>{kind === 'availability' ? 'The window was not saved' : 'The block was not saved'}</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}
      <FormErrorSummary errors={summary} submitCount={submitCount} headingAs="h3" />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={fieldId('from')}>{kind === 'availability' ? 'Bookable from' : 'Blocked from'}</Label>
          <Input
            id={fieldId('from')}
            type="date"
            aria-invalid={Boolean(errors.from)}
            aria-describedby={errors.from ? `${fieldId('from')}-error` : undefined}
            {...form.register('from')}
          />
          {fieldError('from')}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={fieldId('to')}>Until (not included)</Label>
          <Input
            id={fieldId('to')}
            type="date"
            aria-invalid={Boolean(errors.to)}
            aria-describedby={errors.to ? `${fieldId('to')}-error` : undefined}
            {...form.register('to')}
          />
          {fieldError('to')}
        </div>
        {kind === 'blocked' && (
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor={fieldId('reason')}>
              Reason <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id={fieldId('reason')}
              placeholder="Renovation"
              aria-invalid={Boolean(errors.reason)}
              aria-describedby={errors.reason ? `${fieldId('reason')}-error` : undefined}
              {...form.register('reason')}
            />
            {fieldError('reason')}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={isSubmitting}>
          {kind === 'availability' ? <CalendarPlusIcon aria-hidden="true" /> : <ProhibitIcon aria-hidden="true" />}
          {isSubmitting ? 'Saving…' : submitLabel}
        </Button>
        {onCancelEdit && (
          <Button type="button" size="sm" variant="outline" onClick={onCancelEdit} disabled={isSubmitting}>
            Cancel edit
          </Button>
        )}
      </div>
    </form>
  );
}

export interface RoomDatesDialogProps {
  hotelId: string;
  room: RoomStatusView | null;
  onOpenChange: (open: boolean) => void;
  onChanged: (room: RoomView) => void;
}

type PendingRemoval = { kind: RangeKind; index: number; range: BlockedRange };

/**
 * HTL-04 / HTL-05 / HTL-06 date ranges for one room, all `[from, to)` (the `to` date
 * is the morning after the last night). A new window goes through
 * `POST .../availability`; editing or removing a window and adding or removing a
 * block replace the list with `PATCH .../availability`. The backend answers 409
 * `ROOM_UNAVAILABLE` with the reserved nights when a change would strand a
 * Confirmed or held night; those nights are listed in the alert.
 */
export function RoomDatesDialog({ hotelId, room, onOpenChange, onChanged }: RoomDatesDialogProps) {
  const [removing, setRemoving] = React.useState(false);
  return (
    <Dialog
      open={room !== null}
      onOpenChange={(open) => {
        if (!removing) onOpenChange(open);
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        {room && (
          <RoomDatesBody
            key={room.roomId}
            hotelId={hotelId}
            room={room}
            removing={removing}
            setRemoving={setRemoving}
            onChanged={onChanged}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface RoomDatesBodyProps {
  hotelId: string;
  room: RoomStatusView;
  removing: boolean;
  setRemoving: (removing: boolean) => void;
  onChanged: (room: RoomView) => void;
}

function RoomDatesBody({ hotelId, room, removing, setRemoving, onChanged }: RoomDatesBodyProps) {
  const [availability, setAvailability] = React.useState<DateRange[]>(room.availability);
  const [blocked, setBlocked] = React.useState<BlockedRange[]>(room.blocked);
  const [editingWindow, setEditingWindow] = React.useState<number | null>(null);
  const [pending, setPending] = React.useState<PendingRemoval | null>(null);
  const [removeError, setRemoveError] = React.useState<string | null>(null);

  const roomUrl = `/api/hotels/${encodeURIComponent(hotelId)}/rooms/${encodeURIComponent(room.roomId)}/availability`;

  const apply = (updated: RoomView) => {
    setAvailability(updated.availability);
    setBlocked(updated.blocked);
    onChanged(updated);
  };

  const patch = (body: { availability?: DateRange[]; blocked?: BlockedRange[] }) =>
    apiFetch<RoomView>(roomUrl, {
      method: 'PATCH',
      body: JSON.stringify(body),
    });

  const windowOthers = React.useMemo(
    () => availability.filter((_, index) => index !== editingWindow),
    [availability, editingWindow],
  );
  const editingInitial = React.useMemo(
    () =>
      editingWindow === null || !availability[editingWindow]
        ? undefined
        : { ...availability[editingWindow], reason: '' },
    [availability, editingWindow],
  );

  const saveWindow = async ({ from, to }: RangeValues) => {
    if (editingWindow === null) {
      const updated = await apiFetch<RoomView>(roomUrl, {
        method: 'POST',
        body: JSON.stringify({ from, to }),
      });
      apply(updated);
      toast.success('Availability window added', {
        description: describeRange({ from, to }),
      });
      return;
    }
    const next = availability.map((range, index) => (index === editingWindow ? { from, to } : range));
    const updated = await patch({ availability: next });
    apply(updated);
    setEditingWindow(null);
    toast.success('Availability window updated', {
      description: describeRange({ from, to }),
    });
  };

  const saveBlock = async ({ from, to, reason }: RangeValues) => {
    const trimmed = reason.trim();
    const next: BlockedRange[] = [...blocked, { from, to, ...(trimmed ? { reason: trimmed } : {}) }];
    const updated = await patch({ blocked: next });
    apply(updated);
    toast.success('Dates blocked', {
      description: describeRange({ from, to }),
    });
  };

  const confirmRemoval = async () => {
    if (!pending) return;
    setRemoving(true);
    setRemoveError(null);
    try {
      const updated =
        pending.kind === 'availability'
          ? await patch({
              availability: availability.filter((_, index) => index !== pending.index),
            })
          : await patch({
              blocked: blocked.filter((_, index) => index !== pending.index),
            });
      apply(updated);
      if (pending.kind === 'availability' && editingWindow !== null) setEditingWindow(null);
      toast.success(pending.kind === 'availability' ? 'Availability window removed' : 'Block removed');
      setPending(null);
    } catch (error) {
      setRemoveError(describeRoomError(error, 'The change was not saved. Please try again.'));
      setPending(null);
    } finally {
      setRemoving(false);
    }
  };

  const idBase = `room-${room.roomId}`;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-xl font-semibold">Dates for room {room.roomNumber}</DialogTitle>
        <DialogDescription>
          Ranges include the start date and stop before the end date: 1 Dec until 5 Dec covers the nights of 1–4 Dec.
          Windows may touch but not overlap.
        </DialogDescription>
      </DialogHeader>

      {removeError && (
        <Alert variant="destructive">
          <WarningCircleIcon aria-hidden="true" />
          <AlertTitle>That change was rejected</AlertTitle>
          <AlertDescription>{removeError}</AlertDescription>
        </Alert>
      )}

      <section aria-labelledby={`${idBase}-windows`} className="flex flex-col gap-3">
        <h3 id={`${idBase}-windows`} className="text-base font-semibold text-foreground">
          Bookable windows
        </h3>
        {availability.length > 0 ? (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {availability.map((range, index) => (
              <li
                key={`${range.from}-${range.to}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <span className="text-sm text-foreground">{describeRange(range)}</span>
                <span className="flex gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Edit window ${describeRange(range)}`}
                    onClick={() => setEditingWindow(index)}
                  >
                    <PencilSimpleIcon aria-hidden="true" />
                    Edit
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-label={`Remove window ${describeRange(range)}`}
                    onClick={() => setPending({ kind: 'availability', index, range })}
                  >
                    <TrashIcon aria-hidden="true" />
                    Remove
                  </Button>
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-surface-subtle px-3 py-2 text-sm text-muted-foreground">
            No windows yet: guests cannot book this room on any date.
          </p>
        )}
        <RangeForm
          key={editingWindow === null ? 'new-window' : `edit-window-${editingWindow}`}
          kind="availability"
          idPrefix={`${idBase}-window`}
          others={windowOthers}
          initial={editingInitial}
          submitLabel={editingWindow === null ? 'Add window' : 'Save window'}
          onCancelEdit={editingWindow === null ? undefined : () => setEditingWindow(null)}
          onSubmit={saveWindow}
        />
      </section>

      <section aria-labelledby={`${idBase}-blocks`} className="flex flex-col gap-3 border-t border-border pt-4">
        <h3 id={`${idBase}-blocks`} className="text-base font-semibold text-foreground">
          Blocked dates
        </h3>
        <p className="text-xs text-muted-foreground">
          A block is refused if it covers a night that is confirmed or held for payment.
        </p>
        {blocked.length > 0 ? (
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border">
            {blocked.map((range, index) => (
              <li
                key={`${range.from}-${range.to}`}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
              >
                <span className="flex min-w-0 flex-col">
                  <span className="text-sm text-foreground">{describeRange(range)}</span>
                  {range.reason && <span className="text-xs text-muted-foreground">{range.reason}</span>}
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`Remove block ${describeRange(range)}`}
                  onClick={() => setPending({ kind: 'blocked', index, range })}
                >
                  <TrashIcon aria-hidden="true" />
                  Unblock
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No blocked dates.</p>
        )}
        <RangeForm
          kind="blocked"
          idPrefix={`${idBase}-block`}
          others={blocked}
          submitLabel="Block dates"
          onSubmit={saveBlock}
        />
      </section>

      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open && !removing) setPending(null);
        }}
        title={pending?.kind === 'blocked' ? 'Unblock these dates?' : 'Remove this availability window?'}
        description={
          pending
            ? pending.kind === 'blocked'
              ? `${describeRange(pending.range)} becomes bookable again wherever an availability window covers it.`
              : `Guests will no longer be able to book ${describeRange(pending.range)}. This is refused if any of those nights is already reserved.`
            : ''
        }
        confirmLabel={pending?.kind === 'blocked' ? 'Unblock' : 'Remove window'}
        isPending={removing}
        onConfirm={confirmRemoval}
      />
    </>
  );
}
