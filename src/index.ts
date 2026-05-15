import { CloudflareAdapter } from "elysia/adapter/cloudflare-worker";
import { createServer } from "./core/server";
import { logger } from "./libs/logger";
import { processEmail } from "./infra/processor";
import { env } from "./config/env";
import type { EmailModel } from "./modules/email/schema";

const isBun = "Bun" in globalThis;

const worker = createServer({ adapter: isBun ? undefined : CloudflareAdapter }).compile();

if (isBun) {
  worker.listen(Number(env.PORT), () => {
    logger.info(`Server listening on http://localhost:${env.PORT}`);
  });
}

export default {
  async fetch(request: Request, _cfEnv: any, _ctx: ExecutionContext): Promise<Response> {
    return worker.fetch(request);
  },

  async queue(batch: MessageBatch<EmailModel["sendBody"]>, _cfEnv: any): Promise<void> {
    for (const msg of batch.messages) {
      try {
        await processEmail(msg.body, msg.id);
        msg.ack();
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : "Unknown error";
        logger.error({ error: errorMsg }, "Email job failed, retrying");
        msg.retry();
      }
    }
  },
};
