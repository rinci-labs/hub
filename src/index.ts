import { app } from "./app";
import { logger } from "./libs/logger";
import { processEmail } from "./infra/processor";
import { env } from "./config/env";
import type { EmailModel } from "./modules/email/schema";

interface WorkerEnv {
  EMAIL_QUEUE?: Queue<EmailModel["sendBody"]>;
}

const isBun = "Bun" in globalThis;

if (isBun) {
  app.listen(env.PORT, () => {
    logger.info(`Server listening on http://localhost:${env.PORT}`);
  });
}

export default {
  async fetch(request: Request, _cfEnv: WorkerEnv, _ctx: ExecutionContext): Promise<Response> {
    return app.fetch(request);
  },

  async queue(batch: MessageBatch<EmailModel["sendBody"]>, _cfEnv: WorkerEnv): Promise<void> {
    for (const msg of batch.messages) {
      try {
        await processEmail(msg.body, msg.id);
        msg.ack();
        logger.debug({ messageId: msg.id }, "Email processed successfully");
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : "Unknown error";
        const errorStack = err instanceof Error ? err.stack : undefined;
        logger.error(
          { error: errorMsg, messageId: msg.id, stack: errorStack },
          "Email job failed, retrying",
        );
        msg.retry();
      }
    }
  },
};
