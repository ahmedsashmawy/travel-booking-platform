import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { CommonModule } from './common/common.module';
import { ErrorFilter } from './common/filters/error.filter';
import { AppValidationPipe } from './common/validation/app-validation.pipe';
import { validateEnv } from './config/env';
import { mongooseOptions } from './database/mongoose.config';
import { AuditModule } from './modules/audit/audit.module';
import { AirlinesModule } from './modules/airlines/airlines.module';
import { AuthModule } from './modules/auth/auth.module';
import { FlightsModule } from './modules/flights/flights.module';
import { HotelsModule } from './modules/hotels/hotels.module';
import { FxModule } from './modules/fx/fx.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ReferenceModule } from './modules/reference/reference.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // In tests the suite sets process.env itself (in-memory replica set); the
      // file must not overwrite it.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      envFilePath: '.env',
      validate: validateEnv,
    }),
    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: mongooseOptions,
    }),
    // Registered here so every lane can add a @Cron job; each job checks
    // ENABLE_SCHEDULER itself, and the job lease (PLAN.md 8.7) makes a second
    // machine a no-op rather than a duplicate run.
    ScheduleModule.forRoot(),
    CommonModule,
    AuditModule,
    NotificationsModule,
    ReferenceModule,
    AirlinesModule,
    FlightsModule,
    FxModule,
    AuthModule,
    UsersModule,
    // Route order (api-conventions.md 12): P6's literal `hotels/search` must be registered
    // before this module's `hotels/:id`, so the hotel-bookings module is imported ABOVE this line.
    HotelsModule,
  ],
  providers: [
    { provide: APP_FILTER, useClass: ErrorFilter },
    { provide: APP_PIPE, useClass: AppValidationPipe },
  ],
})
export class AppModule {}