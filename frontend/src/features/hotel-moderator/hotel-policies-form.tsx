'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useFieldArray, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { FloppyDiskIcon, PlusIcon, TrashIcon } from '@phosphor-icons/react';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { FormErrorSummary, type FormErrorSummaryItem } from '@/components/shared/form-error-summary';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { apiFetch } from '@/lib/api/client';
import { applyApiErrors } from '@/lib/forms/apply-api-errors';
import { describeCancellationTiers } from '@/features/hotels/hotel-format';
import type { HotelView } from '@/features/hotels/hotel-types';
import {
  CLOCK_TIME,
  policiesDefaults,
  toPoliciesBody,
  type HotelPoliciesView,
  type PoliciesValues,
} from './moderator-model';

const MAX_TIERS = 20;

const tierSchema = z.object({
  daysBefore: z
    .string()
    .trim()
    .regex(/^\d+$/, 'Use a whole number of days, 0 or more.')
    .refine((value) => Number(value) <= 365, 'Use at most 365 days.'),
  refundPercent: z
    .string()
    .trim()
    .regex(/^\d+$/, 'Use a whole percentage from 0 to 100.')
    .refine((value) => Number(value) <= 100, 'Use a whole percentage from 0 to 100.'),
});

const policiesSchema = z.object({
  checkInTime: z.string().regex(CLOCK_TIME, 'Set a check-in time (HH:mm, 24-hour).'),
  checkOutTime: z.string().regex(CLOCK_TIME, 'Set a check-out time (HH:mm, 24-hour).'),
  cancellationTiers: z
    .array(tierSchema)
    .max(MAX_TIERS, `Use at most ${MAX_TIERS} tiers.`)
    .superRefine((tiers, ctx) => {
      const seen = new Set<string>();
      tiers.forEach((tier, index) => {
        const key = tier.daysBefore.trim();
        if (!key) return;
        if (seen.has(key)) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'daysBefore'],
            message: 'Each tier needs its own number of days.',
          });
        }
        seen.add(key);
      });
    }),
}) satisfies z.ZodType<PoliciesValues>;

const fieldId = (name: string) => `hotel-policies-${name.replace(/[.[\]]+/g, '-')}`;

export interface HotelPoliciesFormProps {
  hotel: HotelView;
}

/**
 * HTL-09 + HTL-10: standard check-in/check-out times and the cancellation tiers,
 * written together with `PUT /api/hotels/:id/policies`. Thresholds are unique whole
 * days (>= 0) and refunds whole percentages (0-100). The applicable tier is the one
 * with the largest threshold that still fits (FLT-09 rule); the preview shows exactly
 * what guests will read on the hotel page.
 */
export function HotelPoliciesForm({ hotel }: HotelPoliciesFormProps) {
  const router = useRouter();
  const [formError, setFormError] = React.useState<string | null>(null);
  const [confirmNoRefund, setConfirmNoRefund] = React.useState<PoliciesValues | null>(null);
  const [policyVersion, setPolicyVersion] = React.useState(hotel.policyVersion);
  const [savedValues, setSavedValues] = React.useState<PoliciesValues>(() => policiesDefaults(hotel));

  const form = useForm<PoliciesValues>({
    resolver: zodResolver(policiesSchema),
    mode: 'onTouched',
    defaultValues: savedValues,
  });
  const { errors, isSubmitting, isDirty, submitCount } = form.formState;
  const tiers = useFieldArray({
    control: form.control,
    name: 'cancellationTiers',
  });
  const watchedTiers = useWatch({
    control: form.control,
    name: 'cancellationTiers',
  });

  const preview = React.useMemo(() => {
    const valid = (watchedTiers ?? []).filter(
      (tier) => /^\d+$/.test(tier.daysBefore.trim()) && /^\d+$/.test(tier.refundPercent.trim()),
    );
    return describeCancellationTiers(
      valid.map((tier) => ({
        daysBefore: Number(tier.daysBefore),
        refundPercent: Number(tier.refundPercent),
      })),
    );
  }, [watchedTiers]);

  const save = async (values: PoliciesValues) => {
    setFormError(null);
    try {
      const result = await apiFetch<HotelPoliciesView>(`/api/hotels/${encodeURIComponent(hotel.id)}/policies`, {
        method: 'PUT',
        body: JSON.stringify(toPoliciesBody(values)),
      });
      const next = policiesDefaults(result);
      setSavedValues(next);
      setPolicyVersion(result.policyVersion);
      form.reset(next);
      toast.success('Policies saved', {
        description: 'New bookings use these terms. Existing reservations keep the terms they were booked under.',
      });
      router.refresh();
    } catch (error) {
      setFormError(applyApiErrors(form, error));
    }
  };

  const onSubmit = async (values: PoliciesValues) => {
    if (values.cancellationTiers.length === 0) {
      setConfirmNoRefund(values);
      return;
    }
    await save(values);
  };

  const summaryErrors: FormErrorSummaryItem[] = [
    ...(errors.checkInTime ? [{ fieldId: fieldId('checkInTime'), label: 'Check-in time' }] : []),
    ...(errors.checkOutTime ? [{ fieldId: fieldId('checkOutTime'), label: 'Check-out time' }] : []),
    ...(errors.cancellationTiers?.root || errors.cancellationTiers?.message
      ? [{ fieldId: fieldId('add-tier'), label: 'Cancellation tiers' }]
      : []),
    ...tiers.fields.flatMap((field, index) => {
      const tierErrors = errors.cancellationTiers?.[index];
      return [
        ...(tierErrors?.daysBefore
          ? [
              {
                fieldId: fieldId(`tier-${index}-daysBefore`),
                label: `Tier ${index + 1}: days before check-in`,
              },
            ]
          : []),
        ...(tierErrors?.refundPercent
          ? [
              {
                fieldId: fieldId(`tier-${index}-refundPercent`),
                label: `Tier ${index + 1}: refund`,
              },
            ]
          : []),
      ];
    }),
  ];

  const tiersError = errors.cancellationTiers?.root?.message ?? errors.cancellationTiers?.message;

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-6">
      {formError && (
        <Alert variant="destructive">
          <AlertTitle>The policies were not saved</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}
      <FormErrorSummary errors={summaryErrors} submitCount={submitCount} headingAs="h3" />

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-base font-semibold text-foreground">Standard times</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fieldId('checkInTime')}>Check-in from</Label>
            <Input
              id={fieldId('checkInTime')}
              type="time"
              step={60}
              aria-invalid={Boolean(errors.checkInTime)}
              aria-describedby={errors.checkInTime ? `${fieldId('checkInTime')}-error` : undefined}
              {...form.register('checkInTime')}
            />
            {errors.checkInTime && (
              <p id={`${fieldId('checkInTime')}-error`} className="text-xs text-status-danger">
                {errors.checkInTime.message}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={fieldId('checkOutTime')}>Check-out until</Label>
            <Input
              id={fieldId('checkOutTime')}
              type="time"
              step={60}
              aria-invalid={Boolean(errors.checkOutTime)}
              aria-describedby={errors.checkOutTime ? `${fieldId('checkOutTime')}-error` : undefined}
              {...form.register('checkOutTime')}
            />
            {errors.checkOutTime && (
              <p id={`${fieldId('checkOutTime')}-error`} className="text-xs text-status-danger">
                {errors.checkOutTime.message}
              </p>
            )}
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          Local to the hotel ({hotel.timeZone}). Guests can book only once both times are set; they appear on the hotel
          page and the booking summary.
        </p>
      </fieldset>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-2 text-base font-semibold text-foreground">Cancellation tiers</legend>
        <p className="text-sm text-muted-foreground">
          A guest who cancels gets the refund of the tier with the largest number of days that still fits before
          check-in. With no tier at all, cancellations are non-refundable.
        </p>

        {tiers.fields.length > 0 ? (
          <ul className="flex flex-col gap-3">
            {tiers.fields.map((field, index) => {
              const tierErrors = errors.cancellationTiers?.[index];
              const daysId = fieldId(`tier-${index}-daysBefore`);
              const refundId = fieldId(`tier-${index}-refundPercent`);
              return (
                <li
                  key={field.id}
                  className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-3 rounded-lg border border-border bg-card p-3"
                >
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={daysId}>Days before check-in</Label>
                    <Input
                      id={daysId}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={365}
                      step={1}
                      aria-invalid={Boolean(tierErrors?.daysBefore)}
                      aria-describedby={tierErrors?.daysBefore ? `${daysId}-error` : undefined}
                      {...form.register(`cancellationTiers.${index}.daysBefore`)}
                    />
                    {tierErrors?.daysBefore && (
                      <p id={`${daysId}-error`} className="text-xs text-status-danger">
                        {tierErrors.daysBefore.message}
                      </p>
                    )}
                  </div>
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <Label htmlFor={refundId}>Refund %</Label>
                    <Input
                      id={refundId}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={100}
                      step={1}
                      aria-invalid={Boolean(tierErrors?.refundPercent)}
                      aria-describedby={tierErrors?.refundPercent ? `${refundId}-error` : undefined}
                      {...form.register(`cancellationTiers.${index}.refundPercent`)}
                    />
                    {tierErrors?.refundPercent && (
                      <p id={`${refundId}-error`} className="text-xs text-status-danger">
                        {tierErrors.refundPercent.message}
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="mt-6"
                    aria-label={`Remove tier ${index + 1}`}
                    onClick={() => tiers.remove(index)}
                  >
                    <TrashIcon aria-hidden="true" />
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-border bg-surface-subtle px-4 py-3 text-sm text-muted-foreground">
            No tiers: cancelling a confirmed reservation returns no money.
          </p>
        )}
        {tiersError && <p className="text-xs text-status-danger">{tiersError}</p>}

        <div>
          <Button
            id={fieldId('add-tier')}
            type="button"
            variant="outline"
            disabled={tiers.fields.length >= MAX_TIERS}
            onClick={() => tiers.append({ daysBefore: '', refundPercent: '' })}
          >
            <PlusIcon aria-hidden="true" />
            Add tier
          </Button>
        </div>

        {preview.rows.length > 0 && (
          <div className="flex flex-col gap-2">
            <h3 className="text-sm font-semibold text-foreground">What guests will see</h3>
            <div className="overflow-hidden rounded-lg border border-border">
              <table className="w-full text-sm">
                <caption className="sr-only">Refund by how early a guest cancels</caption>
                <thead className="bg-surface-subtle text-left text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-4 py-2 font-medium">
                      When the guest cancels
                    </th>
                    <th scope="col" className="px-4 py-2 text-right font-medium">
                      Refund
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border bg-card">
                  {preview.rows.map((row) => (
                    <tr key={`${row.daysBefore}-${row.refundPercent}`}>
                      <td className="px-4 py-2.5 text-foreground">{row.window}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground">
                        {row.refundPercent}%
                      </td>
                    </tr>
                  ))}
                  {preview.noRefundWindow && (
                    <tr>
                      <td className="px-4 py-2.5 text-foreground">{preview.noRefundWindow}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-foreground">0%</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={isSubmitting}>
          <FloppyDiskIcon aria-hidden="true" />
          {isSubmitting ? 'Saving…' : 'Save policies'}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isSubmitting || !isDirty}
          onClick={() => {
            form.reset(savedValues);
            setFormError(null);
          }}
        >
          Discard changes
        </Button>
        <span className="text-xs text-muted-foreground">Policy version {policyVersion}</span>
      </div>

      <ConfirmDialog
        open={confirmNoRefund !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmNoRefund(null);
        }}
        title="Make cancellations non-refundable?"
        description="With no cancellation tier, guests who book from now on get no refund if they cancel. Existing reservations keep the terms they were booked under."
        confirmLabel="Save without refunds"
        cancelLabel="Keep editing"
        onConfirm={async () => {
          const values = confirmNoRefund;
          setConfirmNoRefund(null);
          if (values) await save(values);
        }}
      />
    </form>
  );
}
