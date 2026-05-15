import { Elysia } from "elysia";
import { EmailService } from "./service";
import { EmailModel } from "./schema";

export const emailController = new Elysia({ prefix: "/emails" }).post(
  "/send",
  (ctx) => {
    return EmailService.send(ctx.body);
  },
  {
    body: EmailModel.sendBody,
    response: {
      200: EmailModel.sendResponse,
    },
    detail: { tags: ["Emails"], summary: "Queue an email for sending" },
  }
);
