import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import jwt from 'jsonwebtoken';
import { AppError } from '../errors/app-error';
import { USER_ROLES, UserRole } from '../../database/schemas/user.schema';

/** Access 15 minutes, refresh 7 days, 30-minute idle window (ACC-06, ADR-0005/0006). */
export const ACCESS_TTL_SECONDS = 15 * 60;
export const REFRESH_TTL_SECONDS = 7 * 24 * 60 * 60;
export const IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const ACTIVITY_WRITE_THROTTLE_MS = 60 * 1000;

export const ACCESS_COOKIE = 'access';
export const REFRESH_COOKIE = 'refresh';

export interface AccessClaims {
  sub: string;
  sid: string;
  role: UserRole;
  mcp: boolean;
  typ: 'access';
}

export interface RefreshClaims {
  sub: string;
  sid: string;
  jti: string;
  typ: 'refresh';
}

@Injectable()
export class SessionTokensService {
  private readonly accessSecret: string;
  private readonly refreshSecret: string;

  constructor(config: ConfigService) {
    this.accessSecret = config.getOrThrow<string>('JWT_ACCESS_SECRET');
    this.refreshSecret = config.getOrThrow<string>('JWT_REFRESH_SECRET');
  }

  signAccess(claims: Omit<AccessClaims, 'typ'>): string {
    return jwt.sign({ ...claims, typ: 'access' }, this.accessSecret, {
      algorithm: 'HS256',
      expiresIn: ACCESS_TTL_SECONDS,
    });
  }

  signRefresh(userId: string, sessionId: string, jti: string): string {
    const claims: RefreshClaims = { sub: userId, sid: sessionId, jti, typ: 'refresh' };
    return jwt.sign(claims, this.refreshSecret, {
      algorithm: 'HS256',
      expiresIn: REFRESH_TTL_SECONDS,
    });
  }

  verifyAccess(token: string): AccessClaims {
    const decoded = this.verifyRaw(token, this.accessSecret);
    if (!isAccessClaims(decoded)) {
      throw this.authRequired();
    }
    return decoded;
  }

  verifyRefresh(token: string): RefreshClaims {
    const decoded = this.verifyRaw(token, this.refreshSecret);
    if (!isRefreshClaims(decoded)) {
      throw this.authRequired();
    }
    return decoded;
  }

  private verifyRaw(token: string, secret: string): unknown {
    try {
      return jwt.verify(token, secret, { algorithms: ['HS256'] });
    } catch {
      throw this.authRequired();
    }
  }

  private authRequired(): AppError {
    return new AppError('AUTH_REQUIRED', 'Authentication is required.');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isUserRole(value: unknown): value is UserRole {
  return typeof value === 'string' && USER_ROLES.some((role) => role === value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isAccessClaims(value: unknown): value is AccessClaims {
  if (!isRecord(value)) return false;
  return (
    value.typ === 'access' &&
    isNonEmptyString(value.sub) &&
    isNonEmptyString(value.sid) &&
    isUserRole(value.role) &&
    typeof value.mcp === 'boolean'
  );
}

function isRefreshClaims(value: unknown): value is RefreshClaims {
  if (!isRecord(value)) return false;
  return (
    value.typ === 'refresh' &&
    isNonEmptyString(value.sub) &&
    isNonEmptyString(value.sid) &&
    isNonEmptyString(value.jti)
  );
}
