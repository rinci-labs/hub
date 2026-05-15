import type { EmailModel } from "./schema";

export abstract class EmailService {
  static async send(
    data: EmailModel["sendBody"]
  ): Promise<EmailModel["sendResponse"]> {
    
    let cfQueue: { send: (data: unknown) => Promise<void> } | undefined;
    
    try {
      // Try to get the Cloudflare Workers env bindings
      const mod = await import(/* @vite-ignore */ "cloudflare:workers");
      cfQueue = mod.env?.EMAIL_QUEUE as any;
    } catch {
      // Not in CF Workers environment (Bun fallback)
    }

    if (cfQueue) {
      await cfQueue.send(data);
    } else {
      // Dynamic import keeps bullmq/ioredis out of the CF Workers bundle
      const { getEmailQueue } = await import("../../libs/queue");
      await getEmailQueue().add("send", data);
    }
    
    return { queued: true };
  }
}
