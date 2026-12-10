'use client';

import * as React from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { FormErrorSummary, type FormErrorSummaryItem } from '@/components/shared/form-error-summary';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api/client';
import { ApiRequestError } from '@/lib/api/types';
import { currencyExponent } from '@/lib/format/money';
import { applyApiErrors } from '@/lib/forms/apply-api-errors';
import { PLATFORM_CURRENCY } from '@/features/hotels/hotel-format';
import type { RoomView } from '@/features/hotels/hotel-types';
import {
  minorToInput,
  priceInputStep,
  priceToMinor,
  toCreateRoomBody,
  toUpdateRoomBody,
  type RoomFormValues,
  type RoomStatusView,
} from './moderator-model';

const wholeNumber = (label: string, max: number) =>
  z
    .string()
    .trim()
    .regex(/^\d+$/, `${label} must be a whole number.`)
    .refine((value) => Number(value) >= 1, `${label} must be at least 1.`)
    .refine((value) => Number(value) <= max, `${label} can be at most ${max}.`);

const exponent = currencyExponent(PLATFORM_CURRENCY);
const PRICE_PATTERN = exponent === 0 ? /^\d+$/ : new RegExp(`^\\d+(\\.\\d{1,${exponent}})?$`);

export const roomSchema = z.object({
  roomNumber: z
    .string()
    .trim()
    .min(1, 'Room number or name is required.')
    .max(30, 'Keep the room number to 30 characters.'),
  type: z.string().trim().min(1, 'Room type is required.').max(60, 'Keep the room type to 60 characters.'),
  beds: wholeNumber('Beds', 20),
  maxOccupancy: wholeNumber('Maximum occupancy', 20),
  price: z
    .string()
    .trim()
    .regex(PRICE_PATTERN, `Enter a price like 120${exponent > 0 ? `.${'0'.repeat(exponent)}` : ''}.`)
    .refine((value) => priceToMinor(value) > 0, 'The price per night must be above 0.')
    .refine((value) => priceToMinor(value) <= 1_000_000_000, 'That price is too high.'),
}) satisfies z.ZodType<RoomFormValues>;

const FIELD_LABELS: Array<[keyof RoomFormValues, string]> = [
  ['roomNumber', 'Room number'],
  ['type', 'Room type'],
  ['beds', 'Beds'],
  ['maxOccupancy', 'Maximum occupancy'],
  ['price', 'Price per night'],
];

const EMPTY: RoomFormValues = {
  roomNumber: '',
  type: '',
  beds: '1',
  maxOccupancy: '2',
  price: '',
};

function valuesFor(room: RoomStatusView | null): RoomFormValues {
  if (!room) return EMPTY;
  return {
    roomNumber: room.roomNumber,
    type: room.type,
    beds: String(room.beds),
    maxOccupancy: String(room.maxOccupancy),
    price: minorToInput(room.pricePerNightMinor),
  };
}

export interface RoomFormDialogProps {
  hotelId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `null` adds a room (HTL-03); a room edits it (HTL-05). */
  room: RoomStatusView | null;
  onSaved: (room: RoomView) => void;
}

/**
 * HTL-03 add a room (`POST /api/hotels/:id/rooms`) and HTL-05 edit one
 * (`PATCH /api/hotels/:id/rooms/:roomId`, changed fields only). The room number is
 * fixed once created; a price change never touches existing reservations.
 */
export function RoomFormDialog({ hotelId, open, onOpenChange, room, onSaved }: RoomFormDialogProps) {
  const [busy, setBusy] = React.useState(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        {open && (
          <RoomFormBody
            key={room?.roomId ?? 'new'}
            hotelId={hotelId}
            room={room}
            onBusyChange={setBusy}
            onClose={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

interface RoomFormBodyProps {
  hotelId: string;
  room: RoomStatusView | null;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onSaved: (room: RoomView) => void;
}

function RoomFormBody({ hotelId, room, onBusyChange, onClose, onSaved }: RoomFormBodyProps) {
  const editing = room !== null;
  const [formError, setFormError] = React.useState<string | null>(null);
  const form = useForm<RoomFormValues>({
    resolver: zodResolver(roomSchema),
    mode: 'onTouched',
    defaultValues: valuesFor(room),
  });
  const { errors, isSubmitting, submitCount } = form.formState;
  const idPrefix = editing ? `room-edit-${room.roomId}` : 'room-new';
  const fieldId = (field: keyof RoomFormValues) => `${idPrefix}-${field}`;

  React.useEffect(() => {
    onBusyChange(isSubmitting);
  }, [isSubmitting, onBusyChange]);

  const onSubmit = async (values: RoomFormValues) => {
    setFormError(null);
    try {
      let saved: RoomView;
      if (room) {
        const body = toUpdateRoomBody(room, values);
        if (Object.keys(body).length === 0) {
          toast.info('Nothing to save', {
            description: `Room ${room.roomNumber} already has these details.`,
          });
          onClose();
          return;
        }
        saved = await apiFetch<RoomView>(
          `/api/hotels/${encodeURIComponent(hotelId)}/rooms/${encodeURIComponent(room.roomId)}`,
          { method: 'PATCH', body: JSON.stringify(body) },
        );
        toast.success(`Room ${saved.roomNumber} updated`, {
          description:
            body.pricePerNightMinor !== undefined
              ? 'Existing reservations keep the price they were booked at.'
              : undefined,
        });
      } else {
        saved = await apiFetch<RoomView>(`/api/hotels/${encodeURIComponent(hotelId)}/rooms`, {
          method: 'POST',
          body: JSON.stringify(toCreateRoomBody(values)),
        });
        toast.success(`Room ${saved.roomNumber} added`, {
          description: 'Add an availability window so guests can book it.',
        });
      }
      onSaved(saved);
      onClose();
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === 'DUPLICATE') {
        form.setError('roomNumber', {
          type: 'server',
          message: 'Another room in this hotel already uses this number.',
        });
        setFormError(error.message);
        return;
      }
      // The DTO names the price `pricePerNightMinor`; show it on the price input.
      const mapped = applyApiErrors(form, error);
      const priceIssue =
        error instanceof ApiRequestError
          ? error.details.find((detail) => detail.field === 'pricePerNightMinor')
          : undefined;
      if (priceIssue?.issue)
        form.setError('price', {
          type: 'server',
          message: `Price ${priceIssue.issue}.`,
        });
      setFormError(mapped);
    }
  };

  const summaryErrors: FormErrorSummaryItem[] = FIELD_LABELS.filter(([field]) => errors[field]).map(
    ([field, label]) => ({ fieldId: fieldId(field), label }),
  );

  const describedBy = (field: keyof RoomFormValues, hintId?: string) =>
    [errors[field] ? `${fieldId(field)}-error` : null, hintId].filter(Boolean).join(' ') || undefined;

  const fieldError = (field: keyof RoomFormValues) =>
    errors[field] ? (
      <p id={`${fieldId(field)}-error`} className="text-xs text-status-danger">
        {errors[field]?.message}
      </p>
    ) : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="font-display text-xl font-semibold">
          {editing ? `Edit room ${room.roomNumber}` : 'Add a room'}
        </DialogTitle>
        <DialogDescription>
          {editing
            ? 'Change the type, beds, occupancy or nightly price. Existing reservations keep their price.'
            : 'Each room is an individually bookable unit with a number unique within your hotel.'}
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-4">
        {formError && (
          <Alert variant="destructive">
            <AlertTitle>{editing ? 'The room was not updated' : 'The room was not added'}</AlertTitle>
            <AlertDescription>{formError}</AlertDescription>
          </Alert>
        )}
        <FormErrorSummary errors={summaryErrors} submitCount={submitCount} headingAs="h3" />

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fieldId('roomNumber')}>Room number or name</Label>
            <Input
              id={fieldId('roomNumber')}
              autoComplete="off"
              placeholder="101"
              readOnly={editing}
              aria-readonly={editing || undefined}
              aria-invalid={Boolean(errors.roomNumber)}
              aria-describedby={describedBy('roomNumber', editing ? `${fieldId('roomNumber')}-hint` : undefined)}
              className={editing ? 'bg-surface-subtle' : undefined}
              {...form.register('roomNumber')}
            />
            {editing && (
              <p id={`${fieldId('roomNumber')}-hint`} className="text-xs text-muted-foreground">
                Fixed once the room is created.
              </p>
            )}
            {fieldError('roomNumber')}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fieldId('type')}>Room type</Label>
            <Input
              id={fieldId('type')}
              autoComplete="off"
              placeholder="Deluxe river view"
              aria-invalid={Boolean(errors.type)}
              aria-describedby={describedBy('type')}
              {...form.register('type')}
            />
            {fieldError('type')}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fieldId('beds')}>Beds</Label>
            <Input
              id={fieldId('beds')}
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              step={1}
              aria-invalid={Boolean(errors.beds)}
              aria-describedby={describedBy('beds')}
              {...form.register('beds')}
            />
            {fieldError('beds')}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fieldId('maxOccupancy')}>Maximum guests</Label>
            <Input
              id={fieldId('maxOccupancy')}
              type="number"
              inputMode="numeric"
              min={1}
              max={20}
              step={1}
              aria-invalid={Boolean(errors.maxOccupancy)}
              aria-describedby={describedBy('maxOccupancy')}
              {...form.register('maxOccupancy')}
            />
            {fieldError('maxOccupancy')}
          </div>

          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor={fieldId('price')}>Price per night ({PLATFORM_CURRENCY})</Label>
            <Input
              id={fieldId('price')}
              type="number"
              inputMode="decimal"
              min={0}
              step={priceInputStep()}
              placeholder={exponent > 0 ? `120.${'0'.repeat(exponent)}` : '120'}
              aria-invalid={Boolean(errors.price)}
              aria-describedby={describedBy('price', `${fieldId('price')}-hint`)}
              {...form.register('price')}
            />
            <p id={`${fieldId('price')}-hint`} className="text-xs text-muted-foreground">
              Hotel prices and refunds are in {PLATFORM_CURRENCY}; travellers can view converted estimates.
            </p>
            {fieldError('price')}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? 'Saving…' : editing ? 'Save room' : 'Add room'}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
