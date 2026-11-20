import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { getModelToken } from '@nestjs/mongoose';
import type { Request } from 'express';
import { Model } from 'mongoose';
import { Session, SessionDocument } from '../../database/schemas/session.schema';
import { AppError } from '../errors/app-error';
import { AuthContext, IS_PUBLIC_KEY, OPTIONAL_AUTH_KEY } from './auth.decorators';
import { readCookie } from './http-cookies';
import {
  ACCESS_COOKIE,
  ACTIVITY_WRITE_THROTTLE_MS,
  IDLE_TIMEOUT_MS,
  SessionTokensService,
} from './session-tokens.service';

/** While mustChangePassword is true only these three routes answer. */
const MUST_CHANGE_PASSWORD_ALLOWLIST: ReadonlyArray<{ method: string; path: string }> = [
  { method: 'PATCH', path: '/api/auth/change-password' },
  { method: 'POST', path: '/api/auth/logout' },
  { method: 'GET', path: '/api/auth/me' },
];

@Injectable()
export class SessionGuard implements CanActivate {
  private readonly logger = new Logger(SessionGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: SessionTokensService,
    @Inject(getModelToken(Session.name)) private readonly sessions: Model<SessionDocument>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const optional = this.reflector.getAllAndOverride<boolean>(OPTIONAL_AUTH_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    const request = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>();
    const rawAccess = readCookie(request, ACCESS_COOKIE);
    if (!rawAccess) {
      if (optional) return true;
      throw authRequired(request);
    }

    let claims: ReturnType<SessionTokensService['verifyAccess']>;
    try {
      claims = this.tokens.verifyAccess(rawAccess);
    } catch (error) {
      // A stale cookie on an optional route is a guest, not a failed read.
      if (optional) return true;
      throw error;
    }
    const session = await this.sessions.findById(claims.sid).lean().exec();

    const now = Date.now();
    if (
      !session ||
      session.revokedAt ||
      session.expiresAt.getTime() <= now ||
      String(session.userId) !== claims.sub
    ) {
      if (optional) return true;
      throw authRequired(request);
    }

    if (now - session.lastActivityAt.getTime() > IDLE_TIMEOUT_MS) {
      await this.sessions.updateOne({ _id: session._id }, { $set: { revokedAt: new Date(now) } }).exec();
      if (optional) return true;
      throw authRequired(request);
    }

    // At most one activity write per 60 seconds, guarded in the query so two
    // concurrent requests cannot both write it.
    if (now - session.lastActivityAt.getTime() > ACTIVITY_WRITE_THROTTLE_MS) {
      this.sessions
        .updateOne(
          { _id: session._id, lastActivityAt: { $lt: new Date(now - ACTIVITY_WRITE_THROTTLE_MS) } },
          { $set: { lastActivityAt: new Date(now) } },
        )
        .exec()
        .catch((error: Error) => this.logger.debug(`lastActivityAt write failed: ${error.message}`));
    }

    const auth: AuthContext = {
      userId: claims.sub,
      sessionId: claims.sid,
      role: claims.role,
      mustChangePassword: claims.mcp,
    };
    request.auth = auth;

    if (auth.mustChangePassword && !isAllowedDuringPasswordChange(request)) {
      throw new AppError('FORBIDDEN', 'Change your password before using the rest of the application.');
    }

    return true;
  }
}

export function authRequired(request: Request): AppError {
  return new AppError('AUTH_REQUIRED', 'Authentication is required.', [{ path: cleanPath(request) }]);
}

function cleanPath(request: Request): string {
  const path = (request.originalUrl ?? request.url ?? '').split('?')[0];
  return path.length > 1 ? path.replace(/\/+$/, '') : path;
}

function isAllowedDuringPasswordChange(request: Request): boolean {
  const path = cleanPath(request);
  return MUST_CHANGE_PASSWORD_ALLOWLIST.some(
    (entry) => entry.method === request.method && entry.path === path,
  );
}
