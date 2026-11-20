import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

/**
 * P3 collections - docs/design/data-model.md 5, 7 and 8.
 *
 * Airports stay in P1's reference collection (`reference.schemas.ts`); there is
 * no second airport source and no client-supplied time zone anywhere in these
 * documents.
 */

export const CABIN_CLASSES = ['economy', 'premium_economy', 'business', 'first'] as const;
export type CabinClass = (typeof CABIN_CLASSES)[number];

export const FLIGHT_STATUSES = ['scheduled', 'departed', 'cancelled'] as const;
export type FlightStatus = (typeof FLIGHT_STATUSES)[number];

export interface BaggagePolicy {
  freeBags: number;
  maxBagKg: number;
  extraBagPriceMinor: number;
  maxExtraBags: number;
}

export interface CancellationTier {
  daysBefore: number;
  refundPercent: number;
}

/** `airlines.baggagePolicy` (data-model 5). Optional at creation, required before a flight. */
@Schema({ _id: false })
export class BaggagePolicyDefinition {
  @Prop({ required: true, min: 0 })
  freeBags: number;

  @Prop({ required: true, min: 1 })
  maxBagKg: number;

  @Prop({ required: true, min: 1 })
  extraBagPriceMinor: number;

  @Prop({ required: true, min: 0 })
  maxExtraBags: number;
}
export const BaggagePolicySchema = SchemaFactory.createForClass(BaggagePolicyDefinition);

/** One cancellation tier; `daysBefore` is unique within an airline (FLT-09). */
@Schema({ _id: false })
export class CancellationTierDefinition {
  @Prop({ required: true, min: 0 })
  daysBefore: number;

  @Prop({ required: true, min: 0, max: 100 })
  refundPercent: number;
}
export const CancellationTierSchema = SchemaFactory.createForClass(CancellationTierDefinition);

/**
 * A cabin on a flight. `booked` is deliberately absent: it is derived as
 * capacity - available - held (PLAN.md 5), never stored.
 */
@Schema()
export class CabinDefinition {
  @Prop({ required: true, enum: CABIN_CLASSES })
  cabinClass: CabinClass;

  @Prop({ required: true, min: 1 })
  capacity: number;

  @Prop({ required: true, min: 0 })
  available: number;

  @Prop({ required: true, min: 0, default: 0 })
  held: number;

  @Prop({ required: true, min: 1 })
  priceMinor: number;

  @Prop({ required: true, min: 0 })
  freeBags: number;

  @Prop({ required: true, min: 1 })
  maxBagKg: number;
}
export const CabinSchema = SchemaFactory.createForClass(CabinDefinition);

export interface Cabin extends CabinDefinition {
  _id: Types.ObjectId;
}

@Schema({ collection: 'airlines', versionKey: false })
export class Airline {
  @Prop({ required: true, trim: true })
  name: string;

  /** Stored uppercase so `ms` and `MS` collide on the unique index. */
  @Prop({ required: true, trim: true, uppercase: true })
  code: string;

  @Prop()
  logoUrl?: string;

  @Prop({ required: true, default: true })
  isActive: boolean;

  @Prop({ type: BaggagePolicySchema })
  baggagePolicy?: BaggagePolicy;

  @Prop({ type: [CancellationTierSchema], default: [] })
  cancellationTiers: CancellationTier[];

  /** Starts at 1 and grows on every policy write. */
  @Prop({ required: true, default: 1 })
  policyVersion: number;
}
export type AirlineDocument = HydratedDocument<Airline>;
export const AirlineSchema = SchemaFactory.createForClass(Airline);
AirlineSchema.index({ code: 1 }, { unique: true });

@Schema({ collection: 'flights', versionKey: false })
export class Flight {
  @Prop({ type: Types.ObjectId, ref: Airline.name, required: true })
  airlineId: Types.ObjectId;

  @Prop({ required: true, trim: true })
  flightNumber: string;

  @Prop({ required: true })
  departureAirportId: string;

  @Prop({ required: true })
  arrivalAirportId: string;

  @Prop({ required: true })
  departureUtc: Date;

  @Prop({ required: true })
  arrivalUtc: Date;

  @Prop({ required: true, min: 1 })
  durationMin: number;

  @Prop({ required: true, enum: FLIGHT_STATUSES, default: 'scheduled' })
  status: FlightStatus;

  @Prop({ type: [CabinSchema], default: [] })
  cabins: Cabin[];
}
export type FlightDocument = HydratedDocument<Flight>;
export const FlightSchema = SchemaFactory.createForClass(Flight);
FlightSchema.index({ airlineId: 1, flightNumber: 1, departureUtc: 1 });
FlightSchema.index({ departureAirportId: 1, arrivalAirportId: 1, status: 1, departureUtc: 1 });
FlightSchema.index({ status: 1, departureUtc: 1 });

/** Assigned seats only; the rest of a cabin's map is generated from capacity (FLT-28). */
@Schema({ collection: 'seats', versionKey: false })
export class Seat {
  @Prop({ type: Types.ObjectId, ref: Flight.name, required: true })
  flightId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  cabinId: Types.ObjectId;

  @Prop({ required: true })
  seatNo: string;

  @Prop({ type: Types.ObjectId, required: true })
  bookingId: Types.ObjectId;

  @Prop({ required: true, min: 0 })
  passengerIndex: number;
}
export type SeatDocument = HydratedDocument<Seat>;
export const SeatSchema = SchemaFactory.createForClass(Seat);
SeatSchema.index({ flightId: 1, cabinId: 1, seatNo: 1 }, { unique: true });
SeatSchema.index({ bookingId: 1 });
