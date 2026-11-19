import { Module } from '@nestjs/common';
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
import { LocalRoomOccupancyAdapter } from './adapters/local-room-occupancy.adapter';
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
 * seam to P6's inventory: it is bound to a local read-only adapter until P6's
 * `RoomInventoryService` lands, then rebound with a single provider line.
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
  ],
  controllers: [HotelsController],
  providers: [
    HotelsService,
    RoomsService,
    HotelAccessService,
    { provide: ROOM_OCCUPANCY, useClass: LocalRoomOccupancyAdapter },
  ],
  exports: [MongooseModule, HotelsService, RoomsService, HotelAccessService, ROOM_OCCUPANCY],
})
export class HotelsModule {}
