import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { JobLeaseService } from '../../common/leases/job-lease.service';
import { Env } from '../../config/env';
import { Flight, FlightDocument } from '../../database/schemas/flight-catalog.schema';
import { FlightBookingsService } from './flight-bookings.service';

/**
 * FLT-30 / FLT-22 / GEN-11:
 * - Marks Scheduled flights Departed once departureUtc has passed
 * - Expires lapsed Pending Payment holds (cancelling intents + releasing seats)
 * - Completes Confirmed bookings whose outbound flight has departed
 *
 * One lease per run (PLAN.md 8.7) so several servers produce a single sweep.
 */
@Injectable()
export class FlightStatusScheduler {
  private readonly logger = new Logger(FlightStatusScheduler.name);
  private static readonly JOB = 'flights_mark_departed';
  private static readonly HOLD_EXPIRY_JOB = 'flights_expire_holds';

  constructor(
    @InjectModel(Flight.name) private readonly flights: Model<FlightDocument>,
    private readonly flightBookings: FlightBookingsService,
    private readonly leases: JobLeaseService,
    private readonly config: ConfigService<Env>,
  ) {}

  /** Also called directly by the e2e suite; returns how many rows moved. */
  async sweep(now: Date = new Date()): Promise<number> {
    const result = await this.flights.updateMany(
      { status: 'scheduled', departureUtc: { $lte: now } },
      { $set: { status: 'departed' } },
    );
    return result.modifiedCount;
  }

  @Cron(CronExpression.EVERY_MINUTE, { name: FlightStatusScheduler.JOB })
  async run(): Promise<void> {
    if (!this.config.get<boolean>('ENABLE_SCHEDULER')) return;

    try {
      await this.leases.runIfAcquired(FlightStatusScheduler.JOB, 55_000, async () => {
        const swept = await this.sweep();
        const completed = await this.flightBookings.completeDepartedBookings();
        if (swept > 0) this.logger.log(`Marked ${swept} flight(s) Departed.`);
        if (completed > 0) this.logger.log(`Completed ${completed} flight booking(s).`);
      });
    } catch (error) {
      this.logger.warn(`Flight status sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  @Cron('*/30 * * * * *', { name: FlightStatusScheduler.HOLD_EXPIRY_JOB })
  async sweepLapsedHolds(): Promise<void> {
    if (!this.config.get<boolean>('ENABLE_SCHEDULER')) return;

    try {
      await this.leases.runIfAcquired(FlightStatusScheduler.HOLD_EXPIRY_JOB, 45_000, async () => {
        const expired = await this.flightBookings.expireLapsedHolds();
        if (expired > 0) this.logger.log(`Expired ${expired} lapsed flight hold(s).`);
      });
    } catch (error) {
      this.logger.warn(`Flight hold expiry failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
