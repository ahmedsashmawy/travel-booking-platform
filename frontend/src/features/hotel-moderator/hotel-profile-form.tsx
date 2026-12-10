'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { FloppyDiskIcon, StarIcon } from '@phosphor-icons/react';
import { CitySelect, CountrySelect } from '@/components/shared/reference-selects';
import { FormErrorSummary, type FormErrorSummaryItem } from '@/components/shared/form-error-summary';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { apiFetch } from '@/lib/api/client';
import { applyApiErrors } from '@/lib/forms/apply-api-errors';
import type { HotelView } from '@/features/hotels/hotel-types';
import {
  MAX_AMENITIES,
  MAX_AMENITY_LENGTH,
  parseAmenityList,
  profileDefaults,
  toUpdateHotelBody,
  type HotelProfileValues,
} from './moderator-model';

const profileSchema = z.object({
  name: z.string().trim().min(1, 'Hotel name is required.').max(120, 'Keep the name to 120 characters.'),
  address: z.string().trim().min(1, 'Street address is required.').max(250, 'Keep the address to 250 characters.'),
  countryCode: z.string().regex(/^[A-Z]{2}$/, 'Choose a country.'),
  cityId: z.string().trim().min(1, 'Choose a city in that country.'),
  description: z.string().trim().max(2000, 'Keep the description to 2,000 characters.'),
  starClass: z.string().regex(/^[1-5]$/, 'Choose a star class from 1 to 5.'),
  amenities: z.string().superRefine((value, ctx) => {
    const items = parseAmenityList(value);
    if (items.length > MAX_AMENITIES) {
      ctx.addIssue({
        code: 'custom',
        message: `List at most ${MAX_AMENITIES} amenities.`,
      });
    }
    const tooLong = items.find((item) => item.length > MAX_AMENITY_LENGTH);
    if (tooLong) {
      ctx.addIssue({
        code: 'custom',
        message: `"${tooLong.slice(0, 20)}…" is longer than ${MAX_AMENITY_LENGTH} characters.`,
      });
    }
  }),
}) satisfies z.ZodType<HotelProfileValues>;

const FIELD_LABELS: Array<[keyof HotelProfileValues, string]> = [
  ['name', 'Hotel name'],
  ['address', 'Street address'],
  ['countryCode', 'Country'],
  ['cityId', 'City'],
  ['starClass', 'Star class'],
  ['description', 'Description'],
  ['amenities', 'Amenities'],
];

const fieldId = (field: keyof HotelProfileValues) => `hotel-profile-${field}`;

export interface HotelProfileFormProps {
  hotel: HotelView;
}

/**
 * HTL-01 (moderator): edit the hotel's name, address, city and country, description,
 * star class and amenities with `PATCH /api/hotels/:id`. Only changed fields are sent
 * (the DTO rejects `{}`); city and country always travel together so the backend
 * re-checks the pair and re-derives the hotel's time zone.
 */
export function HotelProfileForm({ hotel }: HotelProfileFormProps) {
  const router = useRouter();
  const [saved, setSaved] = React.useState<HotelView>(hotel);
  const [formError, setFormError] = React.useState<string | null>(null);

  const form = useForm<HotelProfileValues>({
    resolver: zodResolver(profileSchema),
    mode: 'onTouched',
    defaultValues: profileDefaults(hotel),
  });
  const { errors, isSubmitting, isDirty, submitCount } = form.formState;
  const countryCode = useWatch({ control: form.control, name: 'countryCode' });

  const onSubmit = async (values: HotelProfileValues) => {
    setFormError(null);
    const body = toUpdateHotelBody(saved, values);
    if (Object.keys(body).length === 0) {
      toast.info('Nothing to save', {
        description: 'The profile already matches what guests see.',
      });
      form.reset(profileDefaults(saved));
      return;
    }
    try {
      const updated = await apiFetch<HotelView>(`/api/hotels/${encodeURIComponent(saved.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      setSaved(updated);
      form.reset(profileDefaults(updated));
      toast.success('Hotel profile saved', {
        description: 'Guests see the new details right away.',
      });
      router.refresh();
    } catch (error) {
      setFormError(applyApiErrors(form, error));
    }
  };

  const summaryErrors: FormErrorSummaryItem[] = FIELD_LABELS.filter(([field]) => errors[field]).map(
    ([field, label]) => ({ fieldId: fieldId(field), label }),
  );

  const describedBy = (field: keyof HotelProfileValues, hintId?: string) =>
    [errors[field] ? `${fieldId(field)}-error` : null, hintId].filter(Boolean).join(' ') || undefined;

  const fieldError = (field: keyof HotelProfileValues) =>
    errors[field] ? (
      <p id={`${fieldId(field)}-error`} className="text-xs text-status-danger">
        {errors[field]?.message}
      </p>
    ) : null;

  return (
    <form onSubmit={form.handleSubmit(onSubmit)} noValidate className="flex flex-col gap-5">
      {formError && (
        <Alert variant="destructive">
          <AlertTitle>The profile was not saved</AlertTitle>
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}
      <FormErrorSummary errors={summaryErrors} submitCount={submitCount} headingAs="h3" />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor={fieldId('name')}>Hotel name</Label>
          <Input
            id={fieldId('name')}
            autoComplete="off"
            aria-invalid={Boolean(errors.name)}
            aria-describedby={describedBy('name')}
            {...form.register('name')}
          />
          {fieldError('name')}
        </div>

        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor={fieldId('address')}>Street address</Label>
          <Input
            id={fieldId('address')}
            autoComplete="street-address"
            aria-invalid={Boolean(errors.address)}
            aria-describedby={describedBy('address')}
            {...form.register('address')}
          />
          {fieldError('address')}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-foreground">Country</span>
          <div id={fieldId('countryCode')} tabIndex={-1} className="rounded-md focus:outline-2 focus:outline-ring">
            <Controller
              control={form.control}
              name="countryCode"
              render={({ field }) => (
                <CountrySelect
                  value={field.value}
                  onChange={(value) => {
                    field.onChange(value);
                    field.onBlur();
                    if (value !== field.value) {
                      form.setValue('cityId', '', {
                        shouldDirty: true,
                        shouldValidate: form.formState.isSubmitted,
                      });
                    }
                  }}
                  ariaLabel="Country"
                />
              )}
            />
          </div>
          {fieldError('countryCode')}
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-sm font-medium text-foreground">City</span>
          <div id={fieldId('cityId')} tabIndex={-1} className="rounded-md focus:outline-2 focus:outline-ring">
            <Controller
              control={form.control}
              name="cityId"
              render={({ field }) => (
                <CitySelect
                  value={field.value}
                  countryCode={countryCode || undefined}
                  onChange={(value) => {
                    field.onChange(value);
                    field.onBlur();
                  }}
                  disabled={!countryCode}
                  placeholder={countryCode ? 'Select city...' : 'Choose a country first'}
                  ariaLabel="City"
                />
              )}
            />
          </div>
          {fieldError('cityId')}
        </div>

        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <span id={`${fieldId('starClass')}-label`} className="text-sm font-medium text-foreground">
            Star class
          </span>
          <Controller
            control={form.control}
            name="starClass"
            render={({ field }) => (
              <ToggleGroup
                id={fieldId('starClass')}
                type="single"
                value={field.value}
                onValueChange={(value) => {
                  if (value) field.onChange(value);
                  field.onBlur();
                }}
                aria-labelledby={`${fieldId('starClass')}-label`}
                aria-describedby={describedBy('starClass')}
                className="w-full justify-between sm:w-auto sm:justify-start"
              >
                {['1', '2', '3', '4', '5'].map((star) => (
                  <ToggleGroupItem
                    key={star}
                    value={star}
                    aria-label={`${star} ${star === '1' ? 'star' : 'stars'}`}
                    className="min-w-11 flex-1 sm:flex-none"
                  >
                    <StarIcon aria-hidden="true" weight={field.value === star ? 'fill' : 'regular'} />
                    {star}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
            )}
          />
          {fieldError('starClass')}
        </div>

        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor={fieldId('description')}>
            Description <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Textarea
            id={fieldId('description')}
            rows={4}
            aria-invalid={Boolean(errors.description)}
            aria-describedby={describedBy('description')}
            {...form.register('description')}
          />
          {fieldError('description')}
        </div>

        <div className="flex flex-col gap-1.5 sm:col-span-2">
          <Label htmlFor={fieldId('amenities')}>
            Amenities <span className="font-normal text-muted-foreground">(optional)</span>
          </Label>
          <Input
            id={fieldId('amenities')}
            placeholder="Wi-Fi, Pool, Breakfast"
            aria-invalid={Boolean(errors.amenities)}
            aria-describedby={describedBy('amenities', `${fieldId('amenities')}-hint`)}
            {...form.register('amenities')}
          />
          <p id={`${fieldId('amenities')}-hint`} className="text-xs text-muted-foreground">
            Separate with commas. Up to {MAX_AMENITIES}, each at most {MAX_AMENITY_LENGTH} characters.
          </p>
          {fieldError('amenities')}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={isSubmitting}>
          <FloppyDiskIcon aria-hidden="true" />
          {isSubmitting ? 'Saving…' : 'Save profile'}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={isSubmitting || !isDirty}
          onClick={() => {
            form.reset(profileDefaults(saved));
            setFormError(null);
          }}
        >
          Discard changes
        </Button>
      </div>
    </form>
  );
}
