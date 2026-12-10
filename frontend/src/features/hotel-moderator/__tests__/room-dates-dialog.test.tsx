import * as React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RoomStatusView } from '../moderator-model';
import { RoomDatesDialog } from '../room-dates-dialog';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const ROOM: RoomStatusView = {
  roomId: 'r1',
  roomNumber: '101',
  type: 'Deluxe',
  beds: 2,
  maxOccupancy: 3,
  pricePerNightMinor: 120_000,
  isActive: true,
  everReserved: true,
  availability: [{ from: '2026-12-01', to: '2027-01-01' }],
  blocked: [],
  status: 'available',
  references: [],
  nights: [],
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

function renderDialog() {
  const onChanged = vi.fn();
  render(<RoomDatesDialog hotelId="h1" room={ROOM} onOpenChange={vi.fn()} onChanged={onChanged} />);
  return { onChanged, dialog: screen.getByRole('dialog') };
}

describe('RoomDatesDialog', () => {
  it('rejects a window that overlaps an existing one before sending it', async () => {
    const { dialog } = renderDialog();
    fireEvent.change(within(dialog).getByLabelText('Bookable from'), { target: { value: '2026-12-20' } });
    fireEvent.change(within(dialog).getAllByLabelText('Until (not included)')[0], { target: { value: '2027-01-10' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add window' }));

    expect(await within(dialog).findByText(/Overlaps the window/)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('adds a touching window with POST', async () => {
    fetchMock.mockResolvedValueOnce(
      json({ ...ROOM, id: 'r1', availability: [...ROOM.availability, { from: '2027-01-01', to: '2027-02-01' }] }, 201),
    );
    const { dialog, onChanged } = renderDialog();
    fireEvent.change(within(dialog).getByLabelText('Bookable from'), { target: { value: '2027-01-01' } });
    fireEvent.change(within(dialog).getAllByLabelText('Until (not included)')[0], { target: { value: '2027-02-01' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add window' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/hotels/h1/rooms/r1/availability');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ from: '2027-01-01', to: '2027-02-01' });
  });

  it('shows the reserved nights when a block is refused with 409', async () => {
    fetchMock.mockResolvedValueOnce(
      json(
        {
          statusCode: 409,
          error: 'ROOM_UNAVAILABLE',
          message: 'Room 101 cannot block nights that are reserved.',
          details: [{ roomId: 'r1', nights: [{ date: '2026-12-24', held: false, reference: 'HTL-AAA111' }] }],
        },
        409,
      ),
    );
    const { dialog } = renderDialog();
    fireEvent.change(within(dialog).getByLabelText('Blocked from'), { target: { value: '2026-12-20' } });
    fireEvent.change(within(dialog).getAllByLabelText('Until (not included)')[1], { target: { value: '2026-12-27' } });
    fireEvent.change(within(dialog).getByLabelText(/Reason/), { target: { value: 'Renovation' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Block dates' }));

    expect(
      await within(dialog).findByText(
        'Room 101 cannot block nights that are reserved. Reserved: 2026-12-24 (HTL-AAA111).',
      ),
    ).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls[0];
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({
      blocked: [{ from: '2026-12-20', to: '2026-12-27', reason: 'Renovation' }],
    });
  });

  it('confirms before removing a window', async () => {
    fetchMock.mockResolvedValueOnce(json({ ...ROOM, id: 'r1', availability: [] }));
    const { dialog, onChanged } = renderDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: /Remove window/ }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove window' }));

    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ availability: [] });
  });
});
