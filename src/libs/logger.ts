import pino from "pino";

/**
 * Structured JSON logger.
 * pino-pretty transport is only applied in Bun/Node environments
 * where process.stdout and `pino-pretty` are available.
 * Cloudflare Workers receive JSON logs natively via the platform.
 */
// pino-pretty spawns worker threads — not supported on CF Workers.
// Only enable it on Bun (local dev). CF Workers gets plain JSON logs natively.
export const logger = pino(
  "Bun" in globalThis
    ? {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }
    : {},
);
