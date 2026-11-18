import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

import { BOOKING_TYPES, BUDGET_CATEGORIES, VISIBILITIES } from '../itinerary.enums';
import type { ItineraryDay, TransportCost, Visibility } from '../itinerary.types';

/**
 * `itineraries` — docs/design/data-model.md §20, schema owner P8.
 * Writers: P8, P2 (activity images).
 *
 * dayDate, city groups and all totals are DERIVED ON READ by recalculate();
 * they are deliberately not fields here (docs/design/itineraries.md §2).
 *
 * Child updates use positional operators on the embedded `_id`s, which is why
 * the four multikey indexes at the bottom are mandatory (P8 §7 "Widths").
 */

const ActivitySchema = new MongooseSchema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    description: { type: String, required: true, trim: true, maxlength: 2000 },
    time: { type: String }, // HH:mm, validated in the DTO
    costMinor: { type: Number, min: 0 },
    currency: { type: String },
    images: { type: [String], default: [] },
  },
  { _id: true }, // embedded child id -> positional updates + days.activities._id index
);

const BudgetEntrySchema = new MongooseSchema(
  {
    category: { type: String, required: true, enum: BUDGET_CATEGORIES as unknown as string[] },
    amountMinor: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true },
  },
  { _id: true },
);

const LinkedBookingSchema = new MongooseSchema(
  {
    bookingType: { type: String, required: true, enum: BOOKING_TYPES as unknown as string[] },
    // Never populated: bookingType ('flight'/'hotel') is not a model name.
    bookingId: { type: MongooseSchema.Types.ObjectId, required: true },
    amountMinor: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true },
  },
  { _id: true },
);

const DaySchema = new MongooseSchema(
  {
    order: { type: Number, required: true, min: 1 },
    cityId: { type: String, required: true }, // from Cities.csv (ITN-09)
    notes: { type: String, maxlength: 2000 },
    activities: { type: [ActivitySchema], default: [] },
    budgets: { type: [BudgetEntrySchema], default: [] },
    linkedBookings: { type: [LinkedBookingSchema], default: [] },
  },
  { _id: true }, // days._id index
);

const TransportCostSchema = new MongooseSchema(
  {
    mode: { type: String, required: true, trim: true, minlength: 1, maxlength: 50 },
    fromCityId: { type: String, required: true },
    toCityId: { type: String, required: true },
    amountMinor: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true },
    dayId: { type: MongooseSchema.Types.ObjectId, required: true }, // embedded day id, not a separate collection
  },
  { _id: true }, // transportCosts._id index
);

@Schema({ collection: 'itineraries', timestamps: true })
export class Itinerary {
  _id!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true })
  userId!: Types.ObjectId;

  @Prop({ type: String, required: true, maxlength: 100 })
  title!: string;

  @Prop({ type: [String], required: true })
  countries!: string[];

  @Prop({ type: String, required: true }) // YYYY-MM-DD
  startDate!: string;

  @Prop({
    type: String,
    required: true,
    enum: VISIBILITIES as unknown as string[],
    default: 'private',
  })
  visibility!: Visibility;

  @Prop({ type: Number, required: true, default: 1, min: 1 })
  version!: number;

  @Prop({ type: [DaySchema], required: true, default: [] })
  days!: ItineraryDay[];

  @Prop({ type: [TransportCostSchema], required: true, default: [] })
  transportCosts!: TransportCost[];

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Itinerary' })
  sourceItineraryId?: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User' })
  sourceAuthorId?: Types.ObjectId;

  @Prop({ type: Boolean, required: true, default: false })
  isHidden!: boolean;

  createdAt?: Date;
  updatedAt?: Date;
}

export const ItinerarySchema = SchemaFactory.createForClass(Itinerary);

// The six indexes from data-model.md §20. The four on embedded `_id`s are what
// keep a child update indexed instead of a collection scan.
ItinerarySchema.index({ userId: 1, updatedAt: -1 });
ItinerarySchema.index({ visibility: 1, startDate: 1 });
ItinerarySchema.index({ 'days._id': 1 });
ItinerarySchema.index({ 'days.activities._id': 1 });
ItinerarySchema.index({ 'days.budgets._id': 1 });
ItinerarySchema.index({ 'transportCosts._id': 1 });

export type ItineraryDocument = HydratedDocument<Itinerary>;
