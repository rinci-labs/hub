import pino from "pino";

/**
 * Structured JSON logger.
 * pino-pretty transport is only applied in Bun/Node environments
 * where process.stdout and `pino-pretty` are available.
 */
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
