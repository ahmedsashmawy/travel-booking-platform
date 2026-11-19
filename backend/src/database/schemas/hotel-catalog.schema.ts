import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';
import { CancellationTier, CancellationTierSchema } from './flight-catalog.schema';

/**
 * P5 collections - docs/design/data-model.md 10 and 11.
 *
 * The model names are `Hotel` and `Room`: P6's booking lane injects them by that
 * name (HOTEL_MODEL, ROOM_MODEL) and reads these exact field names, so they do not
 * change without telling P6. `room_nights` is P6's and is never touched from here.
 */

/** A `[from, to)` calendar range: `from` inclusive, `to` exclusive (OQ-9). */
@Schema({ _id: false })
export class DateRangeDefinition {
  @Prop({ required: true })
  from: string;

  @Prop({ required: true })
  to: string;
}
export const DateRangeSchema = SchemaFactory.createForClass(DateRangeDefinition);

/** A blocked range carries an optional reason (HTL-06). */
@Schema({ _id: false })
export class BlockedRangeDefinition {
  @Prop({ required: true })
  from: string;

  @Prop({ required: true })
  to: string;

  @Prop()
  reason?: string;
}
export const BlockedRangeSchema = SchemaFactory.createForClass(BlockedRangeDefinition);

export interface RoomDateRange {
  from: string;
  to: string;
}

export interface RoomBlockedRange extends RoomDateRange {
  reason?: string;
}

@Schema({ collection: 'hotels', versionKey: false })
export class Hotel {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ required: true, trim: true })
  address: string;

  /** A `Cities.csv` key such as `cairo`. */
  @Prop({ required: true })
  cityId: string;

  /** A `Countries.csv` key such as `EG`. */
  @Prop({ required: true, uppercase: true })
  countryCode: string;

  /** IANA zone derived from the reference airports, never client supplied (see hotel-time-zone.ts). */
  @Prop({ required: true })
  timeZone: string;

  @Prop()
  description?: string;

  /** URLs of the uploaded photos (GEN-08, at most 5). Written by the media routes only. */
  @Prop({ type: [String], default: [] })
  photos: string[];

  @Prop({ required: true, min: 1, max: 5 })
  starClass: number;

  @Prop({ type: [String], default: [] })
  amenities: string[];

  /** `HH:mm` in the hotel's zone; set by HTL-09, required before search and booking. */
  @Prop()
  checkInTime?: string;

  @Prop()
  checkOutTime?: string;

  /** Provider (de)activation is an admin action (ACC-15), never a moderator edit. */
  @Prop({ required: true, default: true })
  isActive: boolean;

  /** Recalculated by the review lane (HTL-23). */
  @Prop({ required: true, default: 0, min: 0 })
  ratingAvg: number;

  @Prop({ required: true, default: 0, min: 0 })
  ratingCount: number;

  @Prop({ type: [CancellationTierSchema], default: [] })
  cancellationTiers: CancellationTier[];

  /** Starts at 1 and grows on every policy write (HTL-09, HTL-10). */
  @Prop({ required: true, default: 1 })
  policyVersion: number;
}
export type HotelDocument = HydratedDocument<Hotel>;
export const HotelSchema = SchemaFactory.createForClass(Hotel);
HotelSchema.index({ cityId: 1, isActive: 1 });
HotelSchema.index({ countryCode: 1, isActive: 1 });

@Schema({ collection: 'rooms', versionKey: false })
export class Room {
  @Prop({ type: Types.ObjectId, required: true, ref: 'Hotel' })
  hotelId: Types.ObjectId;

  /** Unique within the hotel (HTL-03). */
  @Prop({ required: true, trim: true })
  roomNumber: string;

  @Prop({ required: true, trim: true })
  type: string;

  @Prop({ required: true, min: 1 })
  beds: number;

  @Prop({ required: true, min: 1 })
  maxOccupancy: number;

  /** Integer minor units of the platform currency; booking prices are snapshots of this. */
  @Prop({ required: true, min: 1 })
  pricePerNightMinor: number;

  @Prop({ required: true, default: true })
  isActive: boolean;

  /** Non-overlapping windows in which the room can be sold (HTL-04). */
  @Prop({ type: [DateRangeSchema], default: [] })
  availability: RoomDateRange[];

  /** Ranges a moderator suppressed without removing the room (HTL-06). */
  @Prop({ type: [BlockedRangeSchema], default: [] })
  blocked: RoomBlockedRange[];

  /**
   * Set by the booking lane on a room's first hold (OQ-10). A room is deletable only
   * while this is false (HTL-06); nothing in the catalog ever sets it.
   */
  @Prop({ required: true, default: false })
  everReserved: boolean;
}
export type RoomDocument = HydratedDocument<Room>;
export const RoomSchema = SchemaFactory.createForClass(Room);
RoomSchema.index({ hotelId: 1, roomNumber: 1 }, { unique: true });
RoomSchema.index({ hotelId: 1, isActive: 1 });
