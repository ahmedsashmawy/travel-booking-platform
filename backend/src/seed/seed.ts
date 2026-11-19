import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { MongooseModule } from '@nestjs/mongoose';
import { CommonModule } from '../common/common.module';
import { validateEnv } from '../config/env';
import { mongooseOptions } from '../database/mongoose.config';
import { AirlineSchema, FlightSchema } from '../database/schemas/flight-catalog.schema';
import { HotelSchema, RoomSchema } from '../database/schemas/hotel-catalog.schema';
import {
  AirportSchema,
  AttractionSchema,
  CitySchema,
  CountrySchema,
} from '../database/schemas/reference.schemas';
import { User, UserSchema } from '../database/schemas/user.schema';
import { SeedService } from './seed.service';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: '.env', validate: validateEnv }),
    MongooseModule.forRootAsync({ inject: [ConfigService], useFactory: mongooseOptions }),
    CommonModule,
    MongooseModule.forFeature([
      { name: 'Country', schema: CountrySchema },
      { name: 'City', schema: CitySchema },
      { name: 'Airport', schema: AirportSchema },
      { name: 'Attraction', schema: AttractionSchema },
      { name: User.name, schema: UserSchema },
      { name: 'Airline', schema: AirlineSchema },
      { name: 'Flight', schema: FlightSchema },
      { name: 'Hotel', schema: HotelSchema },
      { name: 'Room', schema: RoomSchema },
    ]),
  ],
  providers: [SeedService],
})
class SeedModule {}

async function main(): Promise<void> {
  const resetAdmin =
    process.argv.includes('--reset-admin') || process.env.SEED_RESET_ADMIN === 'true';
  const app = await NestFactory.createApplicationContext(SeedModule);
  try {
    await app.get(SeedService).run({ resetAdmin });
  } finally {
    await app.close();
  }
}

main().catch((error: Error) => {
  // Never print the URI or a password: an Atlas error already names the host.
  console.error(`Seed failed: ${error.message}`);
  process.exit(1);
});