import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { Room } from '../../../database/schemas/hotel-catalog.schema';
import { expandNights, isOpenOn } from '../date-ranges';
import { OccupiedNight, RoomOccupancyPort } from '../ports/room-occupancy.port';

interface RoomNightRow {
  roomId: Types.ObjectId;
  date: string;
  state: 'held' | 'booked';
  bookingId: Types.ObjectId;
}

/**
 * Interim stand-in for P6's `RoomInventoryService`, which owns `room_nights` and is
 * not merged yet. It only reads: nothing here writes a night, and the catalog never
 * will.
 *
 * The occupied rule below is a copy of P6's `occupiedFilter` (a row is occupied when
 * it is booked, or held and `expiresAt` is still in the future, so a lapsed hold the
 * 30-second sweep has not deleted yet is free). It exists only because P6's module is
 * missing; delete this file and bind `ROOM_OCCUPANCY` to P6's service when it lands.
 */
@Injectable()
export class LocalRoomOccupancyAdapter implements RoomOccupancyPort {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel(Room.name) private readonly rooms: Model<Room>,
  ) {}

  async occupiedNights(
    hotelId: Types.ObjectId,
    from: string,
    to: string,
    session?: ClientSession,
  ): Promise<OccupiedNight[]> {
    const rows = await this.connection
      .collection<RoomNightRow>('room_nights')
      .find(
        {
          hotelId,
          date: { $gte: from, $lt: to },
          $or: [{ state: 'booked' }, { state: 'held', expiresAt: { $gt: new Date() } }],
        } as never,
        { session },
      )
      .toArray();
    if (rows.length === 0) return [];

    const bookingIds = [...new Set(rows.map((row) => String(row.bookingId)))].map(
      (id) => new Types.ObjectId(id),
    );
    const bookings = await this.connection
      .collection<{ _id: Types.ObjectId; reference?: string }>('hotel_bookings')
      .find({ _id: { $in: bookingIds } }, { projection: { reference: 1 }, session })
      .toArray();
    const referenceOf = new Map(bookings.map((booking) => [String(booking._id), booking.reference]));

    return rows
      .map((row) => ({
        roomId: String(row.roomId),
        date: row.date,
        state: row.state,
        bookingId: String(row.bookingId),
        ...(referenceOf.get(String(row.bookingId))
          ? { reference: referenceOf.get(String(row.bookingId)) }
          : {}),
      }))
      .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  async availableRoomIds(hotelId: Types.ObjectId, from: string, to: string): Promise<string[]> {
    const nights = expandNights(from, to);
    if (nights.length === 0) return [];

    const [rooms, occupied] = await Promise.all([
      this.rooms.find({ hotelId, isActive: true }).lean().exec(),
      this.occupiedNights(hotelId, from, to),
    ]);
    const taken = new Set(occupied.map((night) => night.roomId));

    return rooms
      .filter((room) => !taken.has(String(room._id)) && nights.every((night) => isOpenOn(room, night)))
      .map((room) => String(room._id));
  }
}
