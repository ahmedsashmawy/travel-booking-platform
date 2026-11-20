import { Injectable } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { ClientSession, Connection, Types } from 'mongoose';

import { AppError } from '../../common/errors/app-error';
import { ProviderType } from '../../database/schemas/user.schema';
import { FlightInventoryService } from '../flights/inventory/flight-inventory.service';

export interface ProviderSummary {
  _id: Types.ObjectId;
  name: string;
  isActive: boolean;
}

export interface ProviderState {
  provider: ProviderSummary;
  /** False when the provider already held the requested state, so nothing was written. */
  changed: boolean;
}

interface PendingFlightBooking {
  _id: Types.ObjectId;
  held?: boolean;
}

/**
 * ACC-13 read half + ACC-15 write half over P3's airlines and P5's hotels.
 * Deactivation also releases open pending_payment holds (PLAN.md 6, P2.md 7): expired
 * holds return their seats/room-nights, while Confirmed bookings are never touched.
 */
@Injectable()
export class ProvidersService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly inventory: FlightInventoryService,
  ) {}

  async find(
    providerType: ProviderType,
    providerId: Types.ObjectId,
    session?: ClientSession,
  ): Promise<ProviderSummary> {
    const row = await this.collection(providerType).findOne<{
      _id: Types.ObjectId;
      name?: string;
      isActive?: boolean;
    }>({ _id: providerId }, { projection: { name: 1, isActive: 1 }, session });
    if (!row) {
      throw new AppError('NOT_FOUND', `${providerType === 'airline' ? 'Airline' : 'Hotel'} not found.`);
    }
    return {
      _id: row._id,
      name: String(row.name ?? ''),
      isActive: row.isActive !== false,
    };
  }

  /** Flip isActive idempotently; a concurrent change is a 409 VERSION_CONFLICT. */
  async setActive(
    providerType: ProviderType,
    providerId: Types.ObjectId,
    isActive: boolean,
    session?: ClientSession,
  ): Promise<ProviderState> {
    const current = await this.find(providerType, providerId, session);
    if (current.isActive === isActive) return { provider: current, changed: false };

    const stateFilter = current.isActive ? { isActive: { $ne: false } } : { isActive: false };
    const updated = await this.collection(providerType).findOneAndUpdate(
      { _id: providerId, ...stateFilter },
      { $set: { isActive } },
      { returnDocument: 'after', projection: { name: 1, isActive: 1 }, session },
    );
    if (!updated) {
      throw new AppError('VERSION_CONFLICT', 'The provider changed while you were acting on it.', [
        { currentStatus: current.isActive ? 'active' : 'inactive' },
      ]);
    }
    return {
      provider: {
        _id: updated._id as Types.ObjectId,
        name: String((updated as { name?: string }).name ?? ''),
        isActive: (updated as { isActive?: boolean }).isActive !== false,
      },
      changed: true,
    };
  }

  /** Release every open hold on the provider. Returns the expired booking ids and count. */
  async releasePendingHolds(
    providerType: ProviderType,
    providerId: Types.ObjectId,
    session: ClientSession,
  ): Promise<number> {
    const ids = await this.releasePendingHoldIds(providerType, providerId, session);
    return ids.length;
  }

  async releasePendingHoldIds(
    providerType: ProviderType,
    providerId: Types.ObjectId,
    session: ClientSession,
  ): Promise<Types.ObjectId[]> {
    return providerType === 'airline'
      ? this.releaseFlightHolds(providerId, session)
      : this.releaseHotelHolds(providerId, session);
  }

  private async releaseFlightHolds(
    providerId: Types.ObjectId,
    session: ClientSession,
  ): Promise<Types.ObjectId[]> {
    const flightIds = (
      await this.connection
        .collection('flights')
        .find({ airlineId: providerId }, { projection: { _id: 1 }, session })
        .toArray()
    ).map((row) => row._id as Types.ObjectId);
    if (flightIds.length === 0) return [];

    const bookings = (await this.connection
      .collection('flight_bookings')
      .find(
        { status: 'pending_payment', 'segments.flightId': { $in: flightIds } },
        { projection: { held: 1 }, session },
      )
      .toArray()) as unknown as PendingFlightBooking[];

    for (const booking of bookings) {
      // P4 owns the seat arithmetic: release moves the counters and clears
      // heldSeats in one atomic claim, so a concurrent sweep cannot double-return.
      if (booking.held === true) {
        await this.inventory.release(booking._id, session);
      }
      await this.connection
        .collection('flight_bookings')
        .updateOne(
          { _id: booking._id, status: 'pending_payment' },
          { $set: { status: 'expired', held: false } },
          { session },
        );
    }
    return bookings.map((booking) => booking._id);
  }

  private async releaseHotelHolds(
    providerId: Types.ObjectId,
    session: ClientSession,
  ): Promise<Types.ObjectId[]> {
    const bookings = await this.connection
      .collection('hotel_bookings')
      .find({ status: 'pending_payment', hotelId: providerId }, { projection: { _id: 1 }, session })
      .toArray();
    if (bookings.length === 0) return [];

    const ids = bookings.map((booking) => booking._id as Types.ObjectId);
    await this.connection
      .collection('room_nights')
      .deleteMany({ bookingId: { $in: ids }, state: 'held' }, { session });
    await this.connection
      .collection('hotel_bookings')
      .updateMany({ _id: { $in: ids }, status: 'pending_payment' }, { $set: { status: 'expired' } }, { session });
    return ids;
  }

  private collection(providerType: ProviderType) {
    return this.connection.collection(providerType === 'airline' ? 'airlines' : 'hotels');
  }
}
