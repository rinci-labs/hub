import pino from "pino";

/**
 * Structured JSON logger.
 * pino-pretty transport is only applied in Bun/Node environments
 * where process.stdout and `pino-pretty` are available.
 * Cloudflare Workers receive JSON logs natively via the platform.
 */
export const logger = pino(
  typeof process !== "undefined" && process.stdout
    ? {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }
    : {},
);
