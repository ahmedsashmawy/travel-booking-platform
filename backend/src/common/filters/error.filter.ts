import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { Request } from 'express';
import { AppError } from '../errors/app-error';
import { ERROR_STATUS, ErrorCode, isErrorCode } from '../errors/error-codes';
import { extractDuplicateFields, isDuplicateKeyError } from '../errors/mongo-errors';

interface ErrorEnvelope {
  statusCode: number;
  error: ErrorCode;
  message: string;
  details: unknown[];
  timestamp: string;
  path: string;
}

const DEFAULT_VALIDATION_MESSAGE = 'The request is invalid.';
const DEFAULT_DUPLICATE_MESSAGE = 'That value is already in use.';
const DEFAULT_INTERNAL_MESSAGE = 'An unexpected error occurred.';

/**
 * The single exception filter: one envelope, one body shape, no stack traces.
 * Recognizes AppError, other lanes' typed failures carrying { code, details },
 * Nest HttpExceptions, Mongo duplicate keys, Mongoose validation/cast errors,
 * and body-parser 4xx errors.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger(ErrorFilter.name);

  constructor(private readonly httpAdapterHost: HttpAdapterHost) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const { httpAdapter } = this.httpAdapterHost;
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<Request>();
    const path = extractRequestPath(request);
    const body = this.toBody(exception, path);

    if (body.statusCode >= 500) {
      this.logger.error(
        `${request.method} ${path} -> ${body.error}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    }

    httpAdapter.reply(ctx.getResponse(), body, body.statusCode);
  }

  private toBody(exception: unknown, path: string): ErrorEnvelope {
    if (exception instanceof AppError) {
      return this.envelope(exception.code, exception.message, exception.details, path);
    }

    const typed = asTypedModuleFailure(exception);
    if (typed) {
      const details =
        typed.code === 'AUTH_REQUIRED' && typed.details.length === 0 ? [{ path }] : typed.details;
      return this.envelope(typed.code, typed.message, details, path);
    }

    if (isDuplicateKeyError(exception)) {
      const fields = extractDuplicateFields(exception);
      return this.envelope(
        'DUPLICATE',
        DEFAULT_DUPLICATE_MESSAGE,
        fields.map((field) => ({ field, issue: 'already in use' })),
        path,
      );
    }

    if (exception instanceof HttpException) {
      return this.fromHttpException(exception, path);
    }

    const mongooseDetails = extractMongooseError(exception);
    if (mongooseDetails) {
      return this.envelope('VALIDATION_FAILED', DEFAULT_VALIDATION_MESSAGE, mongooseDetails, path);
    }

    if (isClientBodyError(exception)) {
      return this.envelope('VALIDATION_FAILED', 'The request body is invalid.', [], path);
    }

    return this.envelope('INTERNAL', DEFAULT_INTERNAL_MESSAGE, [], path);
  }

  private fromHttpException(exception: HttpException, path: string): ErrorEnvelope {
    const response = exception.getResponse();
    if (typeof response === 'object' && response !== null) {
      const candidate = response as Record<string, unknown>;
      if (isErrorCode(candidate.error) && Array.isArray(candidate.details)) {
        const msg = typeof candidate.message === 'string' ? candidate.message : candidate.error;
        return this.envelope(candidate.error, msg, candidate.details, path);
      }
      const rawMessage = candidate.message;
      const message = Array.isArray(rawMessage)
        ? rawMessage.join(' ')
        : typeof rawMessage === 'string'
          ? rawMessage
          : exception.message;
      return this.envelope(codeForStatus(exception.getStatus()), message, [], path);
    }

    const message = typeof response === 'string' ? response : exception.message;
    return this.envelope(codeForStatus(exception.getStatus()), message, [], path);
  }

  private envelope(code: ErrorCode, message: string, details: unknown[], path: string): ErrorEnvelope {
    return {
      statusCode: ERROR_STATUS[code],
      error: code,
      message,
      details,
      timestamp: new Date().toISOString(),
      path,
    };
  }
}

function extractRequestPath(request: Request): string {
  const raw = request.originalUrl ?? request.url ?? '';
  return raw.split('?')[0];
}

function asTypedModuleFailure(
  exception: unknown,
): { code: ErrorCode; message: string; details: unknown[] } | null {
  if (typeof exception !== 'object' || exception === null) return null;
  const candidate = exception as { code?: unknown; details?: unknown; message?: unknown };
  if (!isErrorCode(candidate.code) || !Array.isArray(candidate.details)) return null;
  return {
    code: candidate.code,
    message: typeof candidate.message === 'string' && candidate.message ? candidate.message : candidate.code,
    details: candidate.details,
  };
}

function extractMongooseError(exception: unknown): unknown[] | null {
  if (!(exception instanceof Error)) return null;
  if (exception.name === 'CastError') return [];
  if (exception.name === 'ValidationError') {
    const errorsField = (exception as { errors?: unknown }).errors;
    if (typeof errorsField === 'object' && errorsField !== null) {
      return Object.entries(errorsField).map(([field, entry]) => ({
        field,
        issue:
          typeof entry === 'object' && entry !== null && 'message' in entry
            ? String((entry as { message?: unknown }).message)
            : 'invalid value',
      }));
    }
    return [];
  }
  return null;
}

function isClientBodyError(exception: unknown): boolean {
  if (typeof exception !== 'object' || exception === null) return false;
  const candidate = exception as { status?: unknown; statusCode?: unknown; type?: unknown };
  const status = typeof candidate.status === 'number' ? candidate.status : candidate.statusCode;
  if (typeof status !== 'number' || status < 400 || status >= 500) return false;
  return exception instanceof SyntaxError || typeof candidate.type === 'string';
}

function codeForStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'VALIDATION_FAILED';
    case 401:
      return 'AUTH_REQUIRED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'DUPLICATE';
    case 413:
      return 'UPLOAD_REJECTED';
    default:
      return 'INTERNAL';
  }
}
