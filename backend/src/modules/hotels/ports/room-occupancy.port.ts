import type { ClientSession, Types } from 'mongoose';

/**
 * P6 owns `room_nights` and the one definition of "occupied" (docs/design/modules.md 4):
 * a row occupies its room when it is booked, or held with `expiresAt` still ahead.
 * The catalog side (P5) needs that answer in three places and must not re-derive it:
 *
 *  - HTL-02 / HTL-08: which rooms are free for a stay, and what is on each night;
 *  - HTL-05 / HTL-06: a block, a deactivation or a shrunken window may not touch an
 *    occupied night.
 *
 * Everything goes through this seam. `LocalRoomOccupancyAdapter` is the interim
 * binding until P6's `RoomInventoryService` exposes the same two reads; swapping it is
 * one provider in `HotelsModule`.
 */
export const ROOM_OCCUPANCY = Symbol('ROOM_OCCUPANCY');

export interface OccupiedNight {
  roomId: string;
  /** `YYYY-MM-DD`, the night that starts on this date, in the hotel's zone. */
  date: string;
  state: 'held' | 'booked';
  bookingId: string;
  /** Absent while the booking is only a hold: the reference is issued at confirmation (OQ-3). */
  reference?: string;
}

export interface RoomOccupancyPort {
  /**
   * Every occupied night of the hotel's rooms inside `[from, to)`, with the booking
   * reference when one exists. `session` joins a caller's transaction (HTL-05/06);
   * a read-only page omits it.
   */
  occupiedNights(
    hotelId: Types.ObjectId,
    from: string,
    to: string,
    session?: ClientSession,
  ): Promise<OccupiedNight[]>;

  /** Ids of the hotel's rooms that can be sold for every night of `[from, to)` (HTL-02). */
  availableRoomIds(hotelId: Types.ObjectId, from: string, to: string): Promise<string[]>;
}
