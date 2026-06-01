import { app } from "./app";
import { logger } from "./libs/logger";
import { processEmail } from "./infra/processor";
import { processTaskQueueJob } from "./infra/task-processor";
import { env } from "./config/env";
import type { EmailSendJob } from "./modules/email/schema";
import type { TaskQueueJob } from "./modules/tasks/schema";

interface WorkerEnv {
  EMAIL_QUEUE?: Queue<EmailSendJob>;
  TASK_QUEUE?: Queue<TaskQueueJob>;
}

type HubQueueJob = EmailSendJob | TaskQueueJob;

function isTaskQueueJob(data: HubQueueJob): data is TaskQueueJob {
  return typeof data === "object" && data !== null && "kind" in data;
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

  async queue(batch: MessageBatch<HubQueueJob>, _cfEnv: WorkerEnv): Promise<void> {
    for (const msg of batch.messages) {
      try {
        if (isTaskQueueJob(msg.body)) {
          await processTaskQueueJob(msg.body, msg.id);
        } else {
          await processEmail(msg.body, msg.id);
        }
        msg.ack();
        logger.debug({ messageId: msg.id }, "Queue message processed successfully");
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
