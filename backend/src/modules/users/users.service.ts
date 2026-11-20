import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { hash as hashPassword } from '@node-rs/argon2';
import { Connection, Model, Types } from 'mongoose';
import { AppError } from '../../common/errors/app-error';
import { generateTemporaryPassword } from '../../common/security/tokens';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { AuditWriter } from '../audit/audit-writer.service';
import { SessionsService } from '../auth/sessions.service';
import { CurrencyService } from '../reference/currency.service';
import { toUserProfile, UserProfile } from './user-profile';
import { UpdateMeDto } from './dto/update-me.dto';

@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    @InjectConnection() private readonly connection: Connection,
    private readonly sessions: SessionsService,
    private readonly currencies: CurrencyService,
    private readonly audit: AuditWriter,
  ) {}

  /** ACC-11: the profile of the caller, never another user's. */
  async getMe(userId: string): Promise<UserProfile> {
    return toUserProfile(await this.requireUser(userId));
  }

  /** ACC-09: all supplied fields validate before anything is written. */
  async updateMe(userId: string, dto: UpdateMeDto): Promise<UserProfile> {
    const user = await this.requireUser(userId);
    const set: Record<string, unknown> = {};
    const unset: Record<string, ''> = {};

    if (dto.name !== undefined) set.name = dto.name;
    if (dto.phone !== undefined) {
      if (dto.phone === null || dto.phone === '') unset.phone = '';
      else set.phone = dto.phone;
    }
    if (dto.preferredCurrency !== undefined) {
      set.preferredCurrency = await this.currencies.assertSupported(dto.preferredCurrency, 'preferredCurrency');
    }

    if (Object.keys(set).length === 0 && Object.keys(unset).length === 0) {
      return toUserProfile(user);
    }

    const updated = await this.users
      .findByIdAndUpdate(
        user._id,
        { $set: set, ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}) },
        { new: true },
      )
      .exec();
    return toUserProfile(updated ?? user);
  }

  /**
   * ACC-12: deactivation is refused while an upcoming Confirmed booking
   * exists. The booking collections belong to P4 and P6, so this reads them
   * through the driver without owning their schemas.
   */
  async deactivate(userId: string): Promise<void> {
    const user = await this.requireUser(userId);
    if (user.status === 'deactivated') {
      throw new AppError('AUTH_REQUIRED', 'Authentication is required.');
    }
    if (user.role !== 'user') {
      throw new AppError('FORBIDDEN', 'Only registered user accounts can be deactivated.');
    }
    const now = new Date();
    const today = now.toISOString().slice(0, 10);

    const [upcomingFlights, upcomingStays] = await Promise.all([
      this.connection.collection('flight_bookings').countDocuments({
        userId: user._id,
        status: 'confirmed',
        'segments.departureUtc': { $gt: now },
      }),
      this.connection.collection('hotel_bookings').countDocuments({
        userId: user._id,
        status: 'confirmed',
        checkOut: { $gte: today },
      }),
    ]);

    if (upcomingFlights + upcomingStays > 0) {
      throw new AppError(
        'ACCOUNT_HAS_ACTIVE_BOOKINGS',
        'Cancel or complete your upcoming bookings before deactivating the account.',
        [{ upcomingBookings: upcomingFlights + upcomingStays }],
      );
    }

    await this.users.updateOne({ _id: user._id }, { $set: { status: 'deactivated' } }).exec();
    await this.sessions.revokeAll(user._id);

    // Posts and public itineraries are hidden; comments and reviews read
    // "Deleted user" from the user's status in P7's and P6's read paths.
    await Promise.all([
      this.connection.collection('posts').updateMany({ authorId: user._id }, { $set: { isHidden: true } }),
      this.connection.collection('itineraries').updateMany({ userId: user._id }, { $set: { isHidden: true } }),
    ]);
  }

  /** ACC-07a: a temporary password, forced change, revoked sessions, one audit row. */
  async adminResetPassword(
    actorId: string,
    targetId: string,
  ): Promise<{ userId: string; temporaryPassword: string; mustChangePassword: true }> {
    const target = await this.users.findById(targetId).exec();
    if (!target) {
      throw new AppError('NOT_FOUND', 'That account does not exist.');
    }
    if (target.role === 'admin') {
      throw new AppError('FORBIDDEN', 'Administrator passwords are not reset through this route.');
    }
    if (target.status === 'deactivated') {
      throw new AppError('FORBIDDEN', 'Deactivated accounts cannot have their password reset.');
    }

    const temporaryPassword = generateTemporaryPassword();
    await this.users
      .updateOne(
        { _id: target._id },
        {
          $set: {
            passwordHash: await hashPassword(temporaryPassword),
            mustChangePassword: true,
            failedLoginAttempts: 0,
          },
          $unset: { lockedUntil: '' },
        },
      )
      .exec();

    await this.sessions.revokeAll(target._id);
    await this.audit.record(new Types.ObjectId(actorId), 'admin_password_reset', 'user', target._id, {});

    return { userId: String(target._id), temporaryPassword, mustChangePassword: true };
  }

  private async requireUser(userId: string): Promise<UserDocument> {
    const user = Types.ObjectId.isValid(userId) ? await this.users.findById(userId).exec() : null;
    if (!user) {
      throw new AppError('AUTH_REQUIRED', 'Authentication is required.');
    }
    return user;
  }
}