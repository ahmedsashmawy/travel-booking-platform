import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { ReferenceModule } from '../reference/reference.module';
import { City, CitySchema, Country, CountrySchema } from '../reference/schemas/reference.schemas';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  ActivitiesController,
  BudgetsController,
  ExchangeRatesController,
  ItinerariesController,
  TransportCostsController,
} from './itineraries.controller';
import { ItinerariesService } from './itineraries.service';
import { Itinerary, ItinerarySchema } from './schemas/itinerary.schema';

/**
 * Itineraries (P8, PLAN.md §1.1 module list).
 *
 * `ReferenceModule` exports `FxRatesService` and `ReferenceService`; P8 consumes
 * them for ITN-18's conversion and the supported-currency list. The `Country`,
 * `City` and `User` models are registered here for read-only validation and the
 * ITN-21 "owner active" filter — P1 still owns those schemas.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Itinerary.name, schema: ItinerarySchema },
      { name: Country.name, schema: CountrySchema },
      { name: City.name, schema: CitySchema },
      { name: User.name, schema: UserSchema },
    ]),
    ReferenceModule,
  ],
  controllers: [
    ItinerariesController,
    ActivitiesController,
    BudgetsController,
    TransportCostsController,
    ExchangeRatesController,
  ],
  providers: [ItinerariesService],
  exports: [ItinerariesService],
})
export class ItinerariesModule {}
