import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { verify as verifyHash, hash as hashPassword } from '@node-rs/argon2';
import { Model } from 'mongoose';
import { Request } from 'express';
import { AppError } from '../../common/errors/app-error';
import { isDuplicateKeyError } from '../../common/errors/mongo-errors';
import { IDLE_TIMEOUT_MS, SessionTokensService } from '../../common/auth/session-tokens.service';
import { User, UserDocument } from '../../database/schemas/user.schema';
import { toUserProfile, UserProfile } from '../users/user-profile';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { LOCKOUT_MS, MAX_FAILED_ATTEMPTS, recordSuccess } from './lockout';
import { SessionTokens, SessionsService } from './sessions.service';

export interface AuthenticatedResult {
  profile: UserProfile;
  tokens: SessionTokens;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private readonly platformCurrency: string;
  private readonly emailVerificationRequired: boolean;

  constructor(
    @InjectModel(User.name) private readonly users: Model<UserDocument>,
    private readonly sessionService: SessionsService,
    private readonly tokens: SessionTokensService,
    config: ConfigService,
  ) {
    this.platformCurrency = config.get<string>('PLATFORM_CURRENCY') ?? 'USD';
    this.emailVerificationRequired = config.get<boolean>('EMAIL_VERIFICATION_REQUIRED') ?? false;
  }

  /** ACC-01: name, unique email, password rule and consent, then a session. */
  async register(dto: RegisterDto, request: Request): Promise<AuthenticatedResult> {
    const email = dto.email.toLowerCase().trim();

    const existing = await this.users.findOne({ email }).lean().exec();
    if (existing) {
      throw new AppError('DUPLICATE', 'That email address is already registered.', [
        { field: 'email', issue: 'is already registered' },
      ]);
    }

    const now = new Date();
    const passwordHash = await hashPassword(dto.password);

    let user: UserDocument;
    try {
      user = await this.users.create({
        name: dto.name.trim(),
        email,
        passwordHash,
        preferredCurrency: this.platformCurrency,
        role: 'user',
        status: 'active',
        mustChangePassword: false,
        consentAcceptedAt: now,
        // ACC-02 is the bonus that sends and verifies the link; until it lands,
        // the demo flag is false and registration is created verified.
        emailVerifiedAt: this.emailVerificationRequired ? undefined : now,
        failedLoginAttempts: 0,
      });
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        throw new AppError('DUPLICATE', 'That email address is already registered.', [
          { field: 'email', issue: 'is already registered' },
        ]);
      }
      throw error;
    }

    const tokens = await this.sessionService.start(user, request);
    return { profile: toUserProfile(user), tokens };
  }

  /**
   * ACC-04/ACC-05. Order is status first, then password:
   * locked -> ACCOUNT_LOCKED, suspended -> ACCOUNT_SUSPENDED, deactivated ->
   * generic INVALID_CREDENTIALS, and none of them verifies the password.
   */
  async login(dto: LoginDto, request: Request): Promise<AuthenticatedResult> {
    const email = dto.email.toLowerCase().trim();
    const user = await this.users.findOne({ email }).exec();
    const now = new Date();

    if (!user) {
      throw invalidCredentials();
    }

    if (user.status === 'suspended') {
      throw new AppError('ACCOUNT_SUSPENDED', 'This account is suspended.');
    }
    if (user.status === 'deactivated') {
      throw invalidCredentials();
    }

    if (user.lockedUntil && user.lockedUntil.getTime() > now.getTime()) {
      throw new AppError('ACCOUNT_LOCKED', 'Too many failed sign-in attempts. Try again in 15 minutes.');
    }
    if (user.lockedUntil) {
      await this.users
        .updateOne({ _id: user._id }, { $set: { failedLoginAttempts: 0 }, $unset: { lockedUntil: '' } })
        .exec();
      user.lockedUntil = undefined;
      user.failedLoginAttempts = 0;
    }

    const passwordOk = await safeVerify(user.passwordHash, dto.password);
    if (!passwordOk) {
      const incremented = await this.users
        .findOneAndUpdate({ _id: user._id }, { $inc: { failedLoginAttempts: 1 } }, { new: true })
        .exec();
      if ((incremented?.failedLoginAttempts ?? 0) >= MAX_FAILED_ATTEMPTS) {
        const lockedUntil = new Date(now.getTime() + LOCKOUT_MS);
        await this.users
          .updateOne(
            { _id: user._id, failedLoginAttempts: { $gte: MAX_FAILED_ATTEMPTS } },
            { $set: { failedLoginAttempts: 0, lockedUntil } },
          )
          .exec();
        throw new AppError('ACCOUNT_LOCKED', 'Too many failed sign-in attempts. Try again in 15 minutes.');
      }
      throw invalidCredentials();
    }

    const reset = recordSuccess();
    await this.users
      .updateOne(
        { _id: user._id },
        { $set: { failedLoginAttempts: reset.failedLoginAttempts }, $unset: { lockedUntil: '' } },
      )
      .exec();

    const tokens = await this.sessionService.start(user, request);
    return { profile: toUserProfile(user), tokens };
  }

  /**
   * ACC-19 / ADR-0006. Authenticates with the refresh cookie only, rejects a
   * revoked or 30-minute-idle session, rotates the jti and reissues both cookies.
   */
  async refresh(presentedToken: string | undefined, request: Request): Promise<{ tokens: SessionTokens; profile: UserProfile }> {
    if (!presentedToken) {
      throw new AppError('AUTH_REQUIRED', 'Authentication is required.');
    }

    const { payload, session } = await this.loadRefreshSession(presentedToken);
    const user = await this.users.findById(payload.sub).exec();
    if (!user || user.status !== 'active') {
      await this.sessionService.revoke(String(session._id));
      throw new AppError('AUTH_REQUIRED', 'That session is no longer valid.');
    }

    const tokens = await this.sessionService.rotate(session, user, payload.jti, request);
    return { tokens, profile: toUserProfile(user) };
  }

  async logoutTokens(accessToken: string | undefined, refreshToken: string | undefined): Promise<void> {
    const sessionIds = new Set<string>();
    if (accessToken) {
      try {
        sessionIds.add(this.tokens.verifyAccess(accessToken).sid);
      } catch {
        // An expired access token must not keep the refresh cookie alive.
      }
    }
    if (refreshToken) {
      try {
        sessionIds.add(this.tokens.verifyRefresh(refreshToken).sid);
      } catch {
        // Nothing to revoke for a malformed or already-expired refresh token.
      }
    }
    for (const sessionId of sessionIds) {
      await this.sessionService.revoke(sessionId);
    }
  }

  async logout(sessionId: string): Promise<void> {
    await this.sessionService.revoke(sessionId);
  }

  /** ACC-08: verify the current password, enforce the rule, revoke other sessions. */
  async changePassword(
    userId: string,
    sessionId: string,
    currentPassword: string,
    newPassword: string,
  ): Promise<{ accessToken: string }> {
    const user = await this.users.findById(userId).exec();
    if (!user) {
      throw new AppError('AUTH_REQUIRED', 'Authentication is required.');
    }

    const matches = await safeVerify(user.passwordHash, currentPassword);
    if (!matches) {
      throw new AppError('INVALID_CREDENTIALS', 'The current password is incorrect.');
    }
    if (newPassword === currentPassword) {
      throw new AppError('VALIDATION_FAILED', 'Choose a different password.', [
        { field: 'newPassword', issue: 'must differ from the current password' },
      ]);
    }

    user.passwordHash = await hashPassword(newPassword);
    user.mustChangePassword = false;
    user.failedLoginAttempts = 0;
    user.lockedUntil = undefined;
    await user.save();

    await this.sessionService.revokeAll(user._id, sessionId);
    return { accessToken: this.sessionService.refreshAccess(user, sessionId) };
  }

  async me(userId: string): Promise<UserProfile> {
    const user = await this.users.findById(userId).exec();
    if (!user) {
      throw new AppError('AUTH_REQUIRED', 'Authentication is required.');
    }
    return toUserProfile(user);
  }

  private async loadRefreshSession(presentedToken: string) {
    const payload = this.tokens.verifyRefresh(presentedToken);
    const session = await this.sessionService.findById(payload.sid);
    const now = Date.now();

    if (!session || session.revokedAt || session.expiresAt.getTime() <= now) {
      throw new AppError('AUTH_REQUIRED', 'That session is no longer valid.');
    }
    if (now - session.lastActivityAt.getTime() > IDLE_TIMEOUT_MS) {
      await this.sessionService.revoke(String(session._id));
      throw new AppError('AUTH_REQUIRED', 'The session expired after 30 minutes of inactivity.');
    }
    if (String(session.userId) !== payload.sub) {
      throw new AppError('AUTH_REQUIRED', 'That session is no longer valid.');
    }
    return { payload, session };
  }
}

function invalidCredentials(): AppError {
  return new AppError('INVALID_CREDENTIALS', 'Invalid email or password.');
}

async function safeVerify(hash: string, password: string): Promise<boolean> {
  try {
    return await verifyHash(hash, password);
  } catch {
    return false;
  }
}