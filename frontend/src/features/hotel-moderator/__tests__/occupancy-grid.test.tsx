import * as React from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RoomStatusPage } from '../moderator-model';
import { OccupancyGrid } from '../occupancy-grid';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/moderator/hotel/availability',
}));

afterEach(cleanup);

const PAGE: RoomStatusPage = {
  data: [
    {
      roomId: 'r1',
      roomNumber: '101',
      type: 'Deluxe',
      beds: 2,
      maxOccupancy: 3,
      pricePerNightMinor: 120_000,
      isActive: true,
      everReserved: true,
      availability: [{ from: '2026-12-01', to: '2027-01-01' }],
      blocked: [{ from: '2026-12-13', to: '2026-12-14', reason: 'Renovation' }],
      status: 'booked',
      references: ['HTL-7Q2K9M'],
      nights: [
        { date: '2026-12-10', status: 'available' },
        { date: '2026-12-11', status: 'booked', reference: 'HTL-7Q2K9M' },
        { date: '2026-12-12', status: 'booked', held: true },
        { date: '2026-12-13', status: 'blocked', reason: 'Renovation' },
      ],
    },
  ],
  meta: { page: 1, limit: 10, total: 1, totalPages: 1, from: '2026-12-10', to: '2026-12-14', nights: 4 },
};

describe('OccupancyGrid', () => {
  it('renders Available, Booked · REF, Held and Blocked with text labels', () => {
    render(<OccupancyGrid page={PAGE} from="2026-12-10" to="2026-12-14" today="2026-12-10" />);
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Available');
    expect(table).toHaveTextContent('Booked· HTL-7Q2K9M');
    expect(table).toHaveTextContent('Held');
    expect(table).toHaveTextContent('BlockedRenovation');
    expect(screen.getByRole('columnheader', { name: /12-11/ })).toBeInTheDocument();
  });

  it('links a booked night to the reservations overlapping it', () => {
    render(<OccupancyGrid page={PAGE} from="2026-12-10" to="2026-12-14" today="2026-12-10" />);
    expect(screen.getByRole('link', { name: /HTL-7Q2K9M/ })).toHaveAttribute(
      'href',
      '/moderator/hotel/reservations?from=2026-12-11&to=2026-12-12',
    );
  });

  it('offers a way to add rooms when there are none', () => {
    render(
      <OccupancyGrid
        page={{ ...PAGE, data: [], meta: { ...PAGE.meta, total: 0 } }}
        from="2026-12-10"
        to="2026-12-14"
        today="2026-12-10"
      />,
    );
    expect(screen.getByRole('link', { name: 'Manage rooms' })).toHaveAttribute('href', '/moderator/hotel/rooms');
  });
});
