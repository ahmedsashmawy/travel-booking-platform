import { timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';
import { Request } from 'express';
import { AppError } from '../../common/errors/app-error';
import {
  REFRESH_TTL_SECONDS,
  SessionTokensService,
} from '../../common/auth/session-tokens.service';
import { Session, SessionDocument } from '../../database/schemas/session.schema';
import { UserDocument } from '../../database/schemas/user.schema';
import { hashToken, randomToken } from '../../common/security/tokens';
import { requestContext } from './cookies';

export interface SessionTokens {
  sessionId: string;
  accessToken: string;
  refreshToken: string;
}

/**
 * sessions - the only writer besides P2's suspension revoke.
 * Refresh rotation replaces refreshJtiHash, so a replayed refresh cookie no
 * longer matches and is rejected (ADR-0006, ACC-19).
 */
@Injectable()
export class SessionsService {
  constructor(
    @InjectModel(Session.name) private readonly sessions: Model<SessionDocument>,
    private readonly tokens: SessionTokensService,
  ) {}

  async start(user: UserDocument, request: Request): Promise<SessionTokens> {
    const sessionId = new Types.ObjectId();
    const jti = randomToken(24);
    const now = new Date();

    await this.sessions.create({
      _id: sessionId,
      userId: user._id,
      refreshJtiHash: hashToken(jti),
      lastActivityAt: now,
      expiresAt: new Date(now.getTime() + REFRESH_TTL_SECONDS * 1000),
      ...requestContext(request),
    });

    return this.issue(user, String(sessionId), jti);
  }

  async rotate(
    session: SessionDocument,
    user: UserDocument,
    presentedJti: string,
    request: Request,
  ): Promise<SessionTokens> {
    if (!hashesMatch(hashToken(presentedJti), session.refreshJtiHash)) {
      await this.revoke(String(session._id));
      throw new AppError('AUTH_REQUIRED', 'That session is no longer valid.');
    }

    const jti = randomToken(24);
    const now = new Date();
    const { ip, userAgent } = requestContext(request);
    const updated = await this.sessions
      .findOneAndUpdate(
        {
          _id: session._id,
          refreshJtiHash: session.refreshJtiHash,
          revokedAt: { $exists: false },
        },
        {
          $set: {
            refreshJtiHash: hashToken(jti),
            lastActivityAt: now,
            expiresAt: new Date(now.getTime() + REFRESH_TTL_SECONDS * 1000),
            ...(ip ? { ip } : {}),
            ...(userAgent ? { userAgent } : {}),
          },
        },
        { new: true },
      )
      .exec();

    if (!updated) {
      throw new AppError('AUTH_REQUIRED', 'That session is no longer valid.');
    }

    return this.issue(user, String(session._id), jti);
  }

  async findById(sessionId: string): Promise<SessionDocument | null> {
    return this.sessions.findById(sessionId).exec();
  }

  async revoke(sessionId: string): Promise<void> {
    await this.sessions
      .updateOne({ _id: sessionId, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date() } })
      .exec();
  }

  /**
   * Suspension, deactivation, password change: every session but this one dies.
   * An optional session lets ACC-15/16 revocation join the admin transaction.
   */
  async revokeAll(
    userId: Types.ObjectId | string,
    exceptSessionId?: string,
    session?: ClientSession,
  ): Promise<number> {
    const filter: Record<string, unknown> = {
      userId: new Types.ObjectId(String(userId)),
      revokedAt: { $exists: false },
    };
    if (exceptSessionId) filter._id = { $ne: new Types.ObjectId(exceptSessionId) };
    const result = await this.sessions
      .updateMany(filter, { $set: { revokedAt: new Date() } }, { session })
      .exec();
    return result.modifiedCount;
  }

  /** Re-issue the access cookie after change-password clears mustChangePassword. */
  refreshAccess(user: UserDocument, sessionId: string): string {
    return this.tokens.signAccess({
      sub: String(user._id),
      sid: sessionId,
      role: user.role,
      mcp: user.mustChangePassword,
    });
  }

  private issue(user: UserDocument, sessionId: string, jti: string): SessionTokens {
    return {
      sessionId,
      accessToken: this.tokens.signAccess({
        sub: String(user._id),
        sid: sessionId,
        role: user.role,
        mcp: user.mustChangePassword,
      }),
      refreshToken: this.tokens.signRefresh(String(user._id), sessionId, jti),
    };
  }
}

function hashesMatch(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8');
  const rightBuf = Buffer.from(right, 'utf8');
  if (leftBuf.length !== rightBuf.length) return false;
  return timingSafeEqual(leftBuf, rightBuf);
}