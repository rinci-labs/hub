import pino, { type LoggerOptions } from "pino";
import { getContext } from "./context";

/**
 * Structured JSON logger.
 *
 * - JSON lines in production; pretty output only for interactive local dev
 *   (or when LOG_PRETTY=true).
 * - Level from LOG_LEVEL (default: info, or debug outside production).
 * - Every line carries the active request/job context (requestId, tenantId,
 *   userId, jobId, ...) via AsyncLocalStorage.
 * - Credentials are redacted wherever they appear in logged objects.
 *
 * Reads process.env directly so it can be imported before config/env.
 */
const nodeEnv = process.env.NODE_ENV ?? "development";
const isProduction = nodeEnv === "production";

function wantsPretty(): boolean {
  if (process.env.LOG_PRETTY) return process.env.LOG_PRETTY === "true";
  return !isProduction && Boolean(process.stdout?.isTTY) && !process.env.BUN_TEST;
}

export const REDACT_PATHS = [
  "password",
  "pass",
  "secret",
  "token",
  "apiKey",
  "apiToken",
  "authorization",
  "cookie",
  "secretAccessKey",
  "accessKey",
  "connectionString",
  "*.secretAccessKey",
  "*.accessKey",
  "*.connectionString",
  "*.password",
  "*.pass",
  "*.secret",
  "*.token",
  "*.apiKey",
  "*.apiToken",
  "*.authorization",
  "*.cookie",
  "smtp.pass",
  "*.smtp.pass",
  "headers.authorization",
  "headers.cookie",
  "req.headers.authorization",
  "req.headers.cookie",
];

export function buildLoggerOptions(): LoggerOptions {
  const options: LoggerOptions = {
    level: process.env.LOG_LEVEL ?? (isProduction ? "info" : nodeEnv === "test" ? "silent" : "debug"),
    base: {
      service: process.env.SERVICE_NAME ?? "hub-api",
      env: nodeEnv,
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    messageKey: "msg",
    formatters: {
      level: (label) => ({ level: label }),
    },
    serializers: {
      err: pino.stdSerializers.err,
      error: pino.stdSerializers.err,
    },
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    mixin() {
      const context = getContext();
      if (!context) return {};
      const fields: Record<string, string> = {};
      for (const [key, value] of Object.entries(context)) {
        if (value !== undefined) fields[key] = String(value);
      }
      return fields;
    },
  };

  if (wantsPretty()) {
    options.transport = {
      target: "pino-pretty",
      options: { colorize: true, translateTime: "SYS:HH:MM:ss.l", ignore: "pid,hostname,service,env" },
    };
  }

  return options;
}

export const logger = pino(buildLoggerOptions());

export type Logger = typeof logger;
