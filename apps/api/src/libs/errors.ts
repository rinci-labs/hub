import { getContext, requestIdFor } from "./context";
import { z } from "zod";

export enum ErrorCode {
  VALIDATION_ERROR = "VALIDATION_ERROR",
  UNAUTHORIZED = "UNAUTHORIZED",
  FORBIDDEN = "FORBIDDEN",
  NOT_FOUND = "NOT_FOUND",
  INTERNAL_ERROR = "INTERNAL_ERROR",
  SERVICE_UNAVAILABLE = "SERVICE_UNAVAILABLE",
  QUEUE_ERROR = "QUEUE_ERROR",
  SMTP_ERROR = "SMTP_ERROR",
  CONFLICT = "CONFLICT",
  UNPROCESSABLE = "UNPROCESSABLE",
}

export interface StandardErrorResponse {
  error: string;
  code: ErrorCode;
  message: string;
  timestamp: string;
  path?: string;
  requestId?: string;
  /** Required template variables that were missing (422 UNPROCESSABLE). */
  missing?: string[];
}

export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    public statusCode: number,
    message: string,
    /** Extra fields for the response body. */
    public details?: { missing?: string[] },
  ) {
    super(message);
    this.name = "AppError";
  }
}

function toPath(pathOrUrl?: string): string | undefined {
  if (!pathOrUrl) return undefined;
  try {
    // Never echo query strings back: they may carry tokens.
    return new URL(pathOrUrl, "http://hub.local").pathname;
  } catch {
    return undefined;
  }
}

/**
 * Standardize error responses. Logging happens once, in the server's onError
 * hook (or by the caller); this function only shapes the payload. Internal
 * error details are never sent to clients — they are logged with the
 * request id instead.
 */
export const createErrorResponse = (
  error: unknown,
  pathOrRequest?: string | Request,
): StandardErrorResponse => {
  const timestamp = new Date().toISOString();
  const isRequest = typeof pathOrRequest === "object";
  const path = toPath(isRequest ? pathOrRequest.url : pathOrRequest);
  // With the Request we can use its stable id even outside a request context.
  const requestId = isRequest ? requestIdFor(pathOrRequest) : getContext()?.requestId;

  if (error instanceof AppError) {
    return {
      error: error.code,
      code: error.code,
      message: error.message,
      timestamp,
      path,
      ...(requestId ? { requestId } : {}),
      ...(error.details?.missing ? { missing: error.details.missing } : {}),
    };
  }

  return {
    error: ErrorCode.INTERNAL_ERROR,
    code: ErrorCode.INTERNAL_ERROR,
    message: "Internal server error",
    timestamp,
    path,
    ...(requestId ? { requestId } : {}),
  };
};

export const ErrorResponses = {
  unauthorized: () =>
    new AppError(
      ErrorCode.UNAUTHORIZED,
      401,
      "Missing or invalid authentication token",
    ),

  conflict: (reason?: string) =>
    new AppError(ErrorCode.CONFLICT, 409, reason || "Resource already exists"),

  /** 429. Uses VALIDATION_ERROR like the existing rate-limit responses. */
  tooManyRequests: (reason?: string) =>
    new AppError(ErrorCode.VALIDATION_ERROR, 429, reason || "Too many requests"),

  forbidden: (reason?: string) =>
    new AppError(ErrorCode.FORBIDDEN, 403, reason || "Access denied"),

  notFound: (resource?: string) =>
    new AppError(
      ErrorCode.NOT_FOUND,
      404,
      `${resource || "Resource"} not found`,
    ),

  validationError: (details?: string) =>
    new AppError(
      ErrorCode.VALIDATION_ERROR,
      400,
      details || "Validation failed",
    ),

  /** 422: the request is well formed but cannot be processed, e.g. required template variables are missing. */
  unprocessable: (message: string, missing?: string[]) =>
    new AppError(ErrorCode.UNPROCESSABLE, 422, message, missing ? { missing } : undefined),

  queueError: (details?: string) =>
    new AppError(
      ErrorCode.QUEUE_ERROR,
      500,
      details || "Queue operation failed",
    ),

  smtpError: (details?: string) =>
    new AppError(ErrorCode.SMTP_ERROR, 500, details || "SMTP service error"),

  serviceUnavailable: (service?: string) =>
    new AppError(
      ErrorCode.SERVICE_UNAVAILABLE,
      503,
      `${service || "Service"} is unavailable`,
    ),

  internalError: (details?: string) =>
    new AppError(
      ErrorCode.INTERNAL_ERROR,
      500,
      details || "Internal server error",
    ),
};

const ErrorResponseSchema = z.object({
  error: z.string(),
  code: z.nativeEnum(ErrorCode),
  message: z.string(),
  timestamp: z.string().datetime(),
  path: z.string().optional(),
  requestId: z.string().optional(),
});

export const ErrorModel = {
  response: ErrorResponseSchema,
  badRequest: ErrorResponseSchema.extend({
    code: z.literal(ErrorCode.VALIDATION_ERROR),
    error: z.literal(ErrorCode.VALIDATION_ERROR),
  }),
  unauthorized: ErrorResponseSchema.extend({
    code: z.literal(ErrorCode.UNAUTHORIZED),
    error: z.literal(ErrorCode.UNAUTHORIZED),
  }),
  forbidden: ErrorResponseSchema.extend({
    code: z.literal(ErrorCode.FORBIDDEN),
    error: z.literal(ErrorCode.FORBIDDEN),
  }),
  notFound: ErrorResponseSchema.extend({
    code: z.literal(ErrorCode.NOT_FOUND),
    error: z.literal(ErrorCode.NOT_FOUND),
  }),
  conflict: ErrorResponseSchema.extend({
    code: z.literal(ErrorCode.CONFLICT),
    error: z.literal(ErrorCode.CONFLICT),
  }),
  internal: ErrorResponseSchema.extend({
    code: z.literal(ErrorCode.INTERNAL_ERROR),
    error: z.literal(ErrorCode.INTERNAL_ERROR),
  }),
  unprocessable: ErrorResponseSchema.extend({
    code: z.literal(ErrorCode.UNPROCESSABLE),
    error: z.literal(ErrorCode.UNPROCESSABLE),
    missing: z.array(z.string()).optional(),
  }),
  serviceUnavailable: ErrorResponseSchema.extend({
    code: z.literal(ErrorCode.SERVICE_UNAVAILABLE),
    error: z.literal(ErrorCode.SERVICE_UNAVAILABLE),
  }),
};
