import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomStatusPage, RoomStatusView } from '../moderator-model';
import { RoomsManager } from '../rooms-manager';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

const navMock = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: navMock.push, refresh: navMock.refresh }),
  usePathname: () => '/moderator/hotel/rooms',
  useSearchParams: () => new URLSearchParams(),
}));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function room(overrides: Partial<RoomStatusView> = {}): RoomStatusView {
  return {
    roomId: 'r1',
    roomNumber: '101',
    type: 'Deluxe river view',
    beds: 2,
    maxOccupancy: 3,
    pricePerNightMinor: 120_000,
    isActive: true,
    everReserved: false,
    availability: [{ from: '2026-12-01', to: '2027-01-01' }],
    blocked: [],
    status: 'available',
    references: [],
    nights: [{ date: '2026-12-10', status: 'available' }],
    ...overrides,
  };
}

function page(rooms: RoomStatusView[]): RoomStatusPage {
  return {
    data: rooms,
    meta: { page: 1, limit: 10, total: rooms.length, totalPages: 1, from: '2026-12-10', to: '2026-12-11', nights: 1 },
  };
}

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

describe('RoomsManager', () => {
  it('shows each room with its price and tonight status', () => {
    render(<RoomsManager hotelId="h1" page={page([room()])} />);
    expect(screen.getByRole('heading', { name: 'Room 101' })).toBeInTheDocument();
    expect(screen.getByText('$1,200.00')).toBeInTheDocument();
    expect(screen.getByText('Tonight: Available')).toBeInTheDocument();
  });

  it('asks for confirmation before deleting, then sends DELETE and refreshes', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'r1', deleted: true }));
    render(<RoomsManager hotelId="h1" page={page([room()])} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(fetchMock).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete room' }));

    await waitFor(() => expect(navMock.refresh).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith('/api/hotels/h1/rooms/r1', expect.objectContaining({ method: 'DELETE' }));
    expect(toastMock.success).toHaveBeenCalledWith('Room 101 deleted');
  });

  it('disables delete for a room that was reserved and explains why', () => {
    render(<RoomsManager hotelId="h1" page={page([room({ everReserved: true })])} />);
    const button = screen.getByRole('button', { name: 'Delete' });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(
      'This room has been reserved before, so it can be deactivated but not deleted.',
    );
  });

  it('explains a 409 ROOM_UNAVAILABLE when a delete is refused', async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        {
          statusCode: 409,
          error: 'ROOM_UNAVAILABLE',
          message: 'Room 101 has been reserved before and cannot be deleted. Deactivate it instead.',
          details: [{ roomId: 'r1', roomNumber: '101', issue: 'has been reserved' }],
        },
        409,
      ),
    );
    render(<RoomsManager hotelId="h1" page={page([room()])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete room' }));

    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith(
        'Room 101 has been reserved before and cannot be deleted. Deactivate it instead.',
        expect.anything(),
      ),
    );
    expect(navMock.refresh).toHaveBeenCalled();
  });

  it('deactivates through the confirm dialog with { isActive: false }', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'r1', isActive: false }));
    render(<RoomsManager hotelId="h1" page={page([room()])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Deactivate room' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/hotels/h1/rooms/r1');
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ isActive: false });
  });

  it('validates a new room with zod before posting it', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: 'r2', roomNumber: '102' }, 201));
    render(<RoomsManager hotelId="h1" page={page([])} />);
    fireEvent.click(screen.getAllByRole('button', { name: 'Add room' })[0]);
    const dialog = await screen.findByRole('dialog');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Add room' }));
    expect(await within(dialog).findByText('Room number or name is required.')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('Room number or name'), { target: { value: '102' } });
    fireEvent.change(within(dialog).getByLabelText('Room type'), { target: { value: 'Twin' } });
    fireEvent.change(within(dialog).getByLabelText('Price per night (USD)'), { target: { value: '85.5' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add room' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/hotels/h1/rooms');
    expect(JSON.parse(init.body)).toEqual({
      roomNumber: '102',
      type: 'Twin',
      beds: 1,
      maxOccupancy: 2,
      pricePerNightMinor: 8_550,
    });
  });

  it('maps a duplicate room number onto the field', async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        {
          statusCode: 409,
          error: 'DUPLICATE',
          message: 'That room number is already used in this hotel.',
          details: [{ field: 'roomNumber', issue: 'must be unique within the hotel' }],
        },
        409,
      ),
    );
    render(<RoomsManager hotelId="h1" page={page([room()])} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add room' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Room number or name'), { target: { value: '101' } });
    fireEvent.change(within(dialog).getByLabelText('Room type'), { target: { value: 'Twin' } });
    fireEvent.change(within(dialog).getByLabelText('Price per night (USD)'), { target: { value: '90' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add room' }));

    expect(await within(dialog).findByText('Another room in this hotel already uses this number.')).toBeInTheDocument();
  });
});
