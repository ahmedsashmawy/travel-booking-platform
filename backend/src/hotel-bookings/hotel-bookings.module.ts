import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { HotelPaymentsAdapter } from '../modules/payments/adapters/hotel-payments.adapter';
import { PaymentsModule } from '../modules/payments/payments.module';
import { HotelsModule } from '../modules/hotels/hotels.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { HotelBookingsController } from './booking/hotel-bookings.controller';
import { HotelBookingService } from './booking/hotel-booking.service';
import { HotelReservationsService } from './booking/reservations.service';
import { HotelBookingsScheduler } from './hotel-bookings.scheduler';
import { RoomInventoryService } from './inventory/room-inventory.service';
import { RoomOccupancyAdapter } from './inventory/room-occupancy.adapter';
import { PAYMENTS_PORT } from './ports';
import { HotelReviewsController } from './reviews/reviews.controller';
import { HotelReviewsService } from './reviews/reviews.service';
import { HOTEL_BOOKING_MODEL, HotelBookingSchema } from './schemas/hotel-booking.schema';
import { REVIEW_MODEL, ReviewSchema } from './schemas/review.schema';
import { ROOM_NIGHT_MODEL, RoomNightSchema } from './schemas/room-night.schema';
import { HotelSearchController } from './search/hotel-search.controller';
import { HotelSearchService } from './search/hotel-search.service';

/**
 * Lane P6: hotel search, booking, room inventory and reviews.
 *
 * P5's HotelsModule supplies the Hotel, Room and User models and HotelAccessService
 * (moderator binding, HTL-22/26). HotelsModule imports this module back to bind its
 * ROOM_OCCUPANCY port to the exported RoomOccupancyAdapter, and P7's PaymentsModule
 * imports this lane to confirm hotel inventory from its webhook, so both cycles use forwardRef.
 *
 * TransactionRunner, TimezoneService and JobLeaseService come from the global CommonModule.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: HOTEL_BOOKING_MODEL, schema: HotelBookingSchema },
      { name: ROOM_NIGHT_MODEL, schema: RoomNightSchema },
      { name: REVIEW_MODEL, schema: ReviewSchema },
    ]),
    forwardRef(() => HotelsModule),
    NotificationsModule,
    forwardRef(() => PaymentsModule),
  ],
  // HotelSearchController first: its literal `hotels/search` must not reach a `hotels/:id` route.
  controllers: [HotelSearchController, HotelBookingsController, HotelReviewsController],
  providers: [
    RoomInventoryService,
    RoomOccupancyAdapter,
    HotelBookingService,
    HotelReservationsService,
    HotelReviewsService,
    HotelSearchService,
    HotelBookingsScheduler,
    // HTL-21: P7 records the refund in the cancel transaction and sends it to
    // Stripe only after that transaction commits.
    { provide: PAYMENTS_PORT, useClass: HotelPaymentsAdapter },
  ],
  // RoomInventoryService and RoomOccupancyAdapter for P5's ROOM_OCCUPANCY;
  // HotelBookingService for P7's confirm; HotelSearchService for P8's ITN-25.
  exports: [RoomInventoryService, RoomOccupancyAdapter, HotelBookingService, HotelSearchService],
})
export class HotelBookingsModule {}
