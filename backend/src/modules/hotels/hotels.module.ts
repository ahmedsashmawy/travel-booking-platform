import { Module, forwardRef } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import {
  Hotel,
  HotelSchema,
  Room,
  RoomSchema,
} from '../../database/schemas/hotel-catalog.schema';
import {
  AirportSchema,
  CitySchema,
  CountrySchema,
} from '../../database/schemas/reference.schemas';
import { User, UserSchema } from '../../database/schemas/user.schema';
import { HotelBookingsModule } from '../../hotel-bookings/hotel-bookings.module';
import { RoomOccupancyAdapter } from '../../hotel-bookings/inventory/room-occupancy.adapter';
import { HotelAccessService } from './hotel-access.service';
import { HotelsController } from './hotels.controller';
import { HotelsService } from './hotels.service';
import { ROOM_OCCUPANCY } from './ports/room-occupancy.port';
import { RoomsService } from './rooms.service';

/**
 * The hotels module (P5): the catalog of hotels and rooms, their policies, availability
 * windows and the room status view.
 *
 * It registers and exports the `Hotel` and `Room` models under those names, which is
 * what P6's booking lane injects (HOTEL_MODEL, ROOM_MODEL). `ROOM_OCCUPANCY` is the one
 * seam to P6's inventory and is bound to P6's exported `RoomOccupancyAdapter`, so the
 * catalog and the booking lane share one definition of "occupied" (HTL-02, HTL-05/06,
 * HTL-08). The two modules import each other, hence `forwardRef` on both sides.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Hotel.name, schema: HotelSchema },
      { name: Room.name, schema: RoomSchema },
      { name: User.name, schema: UserSchema },
      { name: 'Country', schema: CountrySchema },
      { name: 'City', schema: CitySchema },
      { name: 'Airport', schema: AirportSchema },
    ]),
    forwardRef(() => HotelBookingsModule),
  ],
  controllers: [HotelsController],
  providers: [
    HotelsService,
    RoomsService,
    HotelAccessService,
    { provide: ROOM_OCCUPANCY, useExisting: RoomOccupancyAdapter },
  ],
  exports: [MongooseModule, HotelsService, RoomsService, HotelAccessService, ROOM_OCCUPANCY],
})
export class HotelsModule {}
