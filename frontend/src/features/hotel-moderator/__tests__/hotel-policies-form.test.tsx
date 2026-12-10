import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HotelView } from '@/features/hotels/hotel-types';
import { HotelPoliciesForm } from '../hotel-policies-form';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const HOTEL: HotelView = {
  id: 'h1',
  name: 'Nile View Hotel',
  address: '12 Corniche El Nil',
  cityId: 'cairo',
  countryCode: 'EG',
  timeZone: 'Africa/Cairo',
  photos: [],
  starClass: 4,
  amenities: [],
  checkInTime: '14:00',
  checkOutTime: '12:00',
  isActive: true,
  ratingAvg: 0,
  ratingCount: 0,
  cancellationTiers: [{ daysBefore: 7, refundPercent: 50 }],
  policyVersion: 1,
};

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('HotelPoliciesForm', () => {
  it('blocks two tiers with the same threshold', async () => {
    render(<HotelPoliciesForm hotel={HOTEL} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add tier' }));
    fireEvent.change(screen.getAllByLabelText('Days before check-in')[1], { target: { value: '7' } });
    fireEvent.change(screen.getAllByLabelText('Refund %')[1], { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save policies' }));

    expect(await screen.findByText('Each tier needs its own number of days.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('PUTs times and tiers sorted by threshold', async () => {
    fetchMock.mockResolvedValueOnce(
      json({
        checkInTime: '15:00',
        checkOutTime: '12:00',
        cancellationTiers: [
          { daysBefore: 14, refundPercent: 100 },
          { daysBefore: 7, refundPercent: 50 },
        ],
        policyVersion: 2,
      }),
    );
    render(<HotelPoliciesForm hotel={HOTEL} />);
    fireEvent.change(screen.getByLabelText('Check-in from'), { target: { value: '15:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add tier' }));
    fireEvent.change(screen.getAllByLabelText('Days before check-in')[1], { target: { value: '14' } });
    fireEvent.change(screen.getAllByLabelText('Refund %')[1], { target: { value: '100' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save policies' }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/hotels/h1/policies');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({
      checkInTime: '15:00',
      checkOutTime: '12:00',
      cancellationTiers: [
        { daysBefore: 14, refundPercent: 100 },
        { daysBefore: 7, refundPercent: 50 },
      ],
    });
    expect(screen.getByText('Policy version 2')).toBeInTheDocument();
  });

  it('confirms before saving a non-refundable policy', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ checkInTime: '14:00', checkOutTime: '12:00', cancellationTiers: [], policyVersion: 2 }),
    );
    render(<HotelPoliciesForm hotel={HOTEL} />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove tier 1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save policies' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save without refunds' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).cancellationTiers).toEqual([]);
  });
});
