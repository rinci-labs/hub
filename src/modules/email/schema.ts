import { z } from "zod";

export const EmailModel = {
  sendBody: z.object({
    to: z.string().email(),
    subject: z.string(),
    body: z.string(),
  }),
  sendResponse: z.object({
    queued: z.literal(true),
  }),
};

export type EmailModel = {
  sendBody: z.infer<typeof EmailModel.sendBody>;
  sendResponse: z.infer<typeof EmailModel.sendResponse>;
};
