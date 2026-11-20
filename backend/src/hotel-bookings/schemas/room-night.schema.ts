import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import { ROOM_NIGHT_STATES, type RoomNightState } from '../hotel-booking.constants';

/**
 * `room_nights` — `docs/design/data-model.md` 12, schema owner and only writer P6.
 * One row per room per night that is held or booked; a free night has no row.
 * Only `RoomInventoryService` reads or writes this collection.
 *
 * Deliberately no TTL index (`PLAN.md` 8.3): a TTL deletes a held row slightly
 * before the sweep marks the booking Expired, and a late webhook would then
 * confirm a stay whose inventory is gone.
 */
export const ROOM_NIGHT_MODEL = 'RoomNight';

@Schema({ collection: 'room_nights', versionKey: false })
export class RoomNightModel {
  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'Room' })
  roomId!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'Hotel' })
  hotelId!: Types.ObjectId;

  /** Hotel-local calendar date 'YYYY-MM-DD': the night that starts on this date. */
  @Prop({ type: String, required: true })
  date!: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, required: true, ref: 'HotelBooking' })
  bookingId!: Types.ObjectId;

  @Prop({ type: String, required: true, enum: ROOM_NIGHT_STATES as unknown as string[] })
  state!: RoomNightState;

  /** Present only on held rows; unset when the row is booked. */
  @Prop({ type: Date })
  expiresAt?: Date;
}

export type RoomNightDocument = HydratedDocument<RoomNightModel>;

export const RoomNightSchema = SchemaFactory.createForClass(RoomNightModel);

/** The overlap rule's enforcement: two bookings can never own the same room-night. */
RoomNightSchema.index({ roomId: 1, date: 1 }, { unique: true });
/** Availability reads by hotel and date range. */
RoomNightSchema.index({ hotelId: 1, date: 1, state: 1 });
/** Releasing holds or cancelled nights by booking. */
RoomNightSchema.index({ bookingId: 1 });
