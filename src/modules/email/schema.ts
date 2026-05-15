import { z } from "zod";

const FromSchema = z.union([
  z.email(),
  z.object({
    name: z.string().min(1),
    email: z.email(),
  }),
]).optional();

export const EmailModel = {
  sendBody: z.object({
    to: z.email(),
    subject: z.string(),
    body: z.string(),
    from: FromSchema,
  }),
  sendResponse: z.object({
    queued: z.literal(true),
  }),
};

export type EmailModel = {
  sendBody: z.infer<typeof EmailModel.sendBody>;
  sendResponse: z.infer<typeof EmailModel.sendResponse>;
};
