import { forwardRef, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { HotelBookingsModule } from '../../hotel-bookings/hotel-bookings.module';
import {
  Payment,
  PaymentSchema,
  Refund,
  RefundSchema,
  WebhookEvent,
  WebhookEventSchema,
} from '../../database/schemas/payment.schema';
import { FlightsModule } from '../flights/flights.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { LocalBookingsAdapter } from './adapters/local-bookings.adapter';
import { LocalProviderPoliciesAdapter } from './adapters/local-provider-policies.adapter';
import { LocalStripeAdapter } from './adapters/local-stripe.adapter';
import { StripeAdapter } from './adapters/stripe.adapter';
import { BookingPoliciesController } from './booking-policies.controller';
import { BookingPoliciesService } from './booking-policies.service';
import { PaymentTransitionsService } from './payment-transitions.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { RefundsController } from './refunds.controller';
import { RefundsService } from './refunds.service';
import { BOOKINGS } from './ports/bookings.port';
import { PROVIDER_POLICIES } from './ports/provider-policies.port';
import { STRIPE } from './ports/stripe.port';

/**
 * P7's lane. The two ports are the only place these routes touch another lane's
 * data (bookings) or the outside world (Stripe), so P4/P6 can swap the booking
 * binding and a keyless machine still boots with the local Stripe stand-in.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Payment.name, schema: PaymentSchema },
      { name: Refund.name, schema: RefundSchema },
      { name: WebhookEvent.name, schema: WebhookEventSchema },
    ]),
    NotificationsModule,
    // The webhook confirms the booking and its inventory in one transaction, so
    // the two booking lanes' services are injected into LocalBookingsAdapter.
    // Both lanes import this module for their refund port, hence forwardRef.
    forwardRef(() => FlightsModule),
    forwardRef(() => HotelBookingsModule),
  ],
  controllers: [PaymentsController, BookingPoliciesController, RefundsController],
  providers: [
    PaymentsService,
    PaymentTransitionsService,
    RefundsService,
    BookingPoliciesService,
    { provide: BOOKINGS, useClass: LocalBookingsAdapter },
    { provide: PROVIDER_POLICIES, useClass: LocalProviderPoliciesAdapter },
    {
      provide: STRIPE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        config.get<string>('STRIPE_SECRET_KEY')
          ? new StripeAdapter(config)
          : new LocalStripeAdapter(config),
    },
  ],
  exports: [PaymentsService, RefundsService],
})
export class PaymentsModule {}
