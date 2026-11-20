import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { User, UserSchema } from '../../database/schemas/user.schema';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { FlightsModule } from '../flights/flights.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PaymentsModule } from '../payments/payments.module';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AdminAnalyticsService } from './analytics.service';
import { AdminBookingsService } from './bookings.service';
import { ProvidersService } from './providers.service';

/** Admin (P2): ACC-13/14/15/16/17 and BON-01. Uses develop's shared primitives. */
@Module({
  imports: [
    MongooseModule.forFeature([{ name: User.name, schema: UserSchema }]),
    AuthModule,
    AuditModule,
    NotificationsModule,
    FlightsModule,
    PaymentsModule,
  ],
  controllers: [AdminController],
  providers: [AdminService, ProvidersService, AdminBookingsService, AdminAnalyticsService],
})
export class AdminModule {}
