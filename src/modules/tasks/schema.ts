import { z } from "zod";

const TaskNameSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(
    /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/,
    "Task name must use lowercase words separated by '.', '_' or '-'",
  );

const WebhookUrlSchema = z.url().refine((value) => {
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:";
}, "Webhook URL must use http or https");

const TelegramPayloadSchema = z.object({
  url: WebhookUrlSchema,
  body: z.record(z.string(), z.unknown()),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const TaskScheduleSchema = z
  .object({
    delaySeconds: z.coerce.number().int().min(1).max(43200).optional(),
    cron: z.string().min(1).optional(),
    everyMinutes: z.coerce.number().int().min(1).max(1440).optional(),
    timezone: z.string().min(1).max(80).optional(),
    startAt: z.string().datetime().optional(),
    endAt: z.string().datetime().optional(),
    eventEndsAt: z.string().datetime().optional(),
    endBeforeSeconds: z.coerce.number().int().min(0).max(31536000).optional(),
    limit: z.coerce.number().int().min(1).max(10000).optional(),
    runImmediately: z.coerce.boolean().optional(),
    key: z
      .string()
      .min(1)
      .max(120)
      .regex(
        /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/,
        "Schedule key must use letters, numbers, '.', '_', ':' or '-'",
      )
      .optional(),
  })
  .refine(
    (value) => Boolean(value.delaySeconds || value.cron || value.everyMinutes),
    "Schedule requires delaySeconds, cron, or everyMinutes",
  )
  .refine(
    (value) =>
      [value.delaySeconds, value.cron, value.everyMinutes].filter(Boolean)
        .length === 1,
    "Use only one of delaySeconds, cron, or everyMinutes",
  )
  .refine(
    (value) =>
      Boolean(value.cron || value.everyMinutes) ||
      !(
        value.timezone ||
        value.startAt ||
        value.endAt ||
        value.eventEndsAt ||
        value.endBeforeSeconds ||
        value.limit ||
        value.runImmediately ||
        value.key
      ),
    "Repeat criteria require cron or everyMinutes",
  );

export const TaskModel = {
  webhookTaskBody: z.object({
    kind: z.literal("webhook"),
    name: TaskNameSchema,
    webhook: z.object({
      url: WebhookUrlSchema,
    }),
    payload: z.record(z.string(), z.unknown()).optional(),
    schedule: TaskScheduleSchema.optional(),
  }),
  telegramTaskBody: z.object({
    kind: z.literal("telegram"),
    name: TaskNameSchema.default("notifications.telegram.send"),
    payload: TelegramPayloadSchema,
    schedule: TaskScheduleSchema.optional(),
  }),
  taskSendBody: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("webhook"),
      name: TaskNameSchema,
      webhook: z.object({
        url: WebhookUrlSchema,
      }),
      payload: z.record(z.string(), z.unknown()).optional(),
      schedule: TaskScheduleSchema.optional(),
    }),
    z.object({
      kind: z.literal("telegram"),
      name: TaskNameSchema.default("notifications.telegram.send"),
      payload: TelegramPayloadSchema,
      schedule: TaskScheduleSchema.optional(),
    }),
  ]),
  queueResponse: z.object({
    queued: z.literal(true),
  }),
};

export type TaskModel = {
  webhookTaskBody: z.infer<typeof TaskModel.webhookTaskBody>;
  telegramTaskBody: z.infer<typeof TaskModel.telegramTaskBody>;
  taskSendBody: z.infer<typeof TaskModel.taskSendBody>;
  queueResponse: z.infer<typeof TaskModel.queueResponse>;
};

export type TaskSchedule = z.infer<typeof TaskScheduleSchema>;

export type WebhookTaskJob = TaskModel["webhookTaskBody"] & {
  kind: "webhook";
  requestId?: string | null;
  userId?: string | null;
  apiKeyId?: string | null;
};

export type TelegramTaskJob = TaskModel["telegramTaskBody"] & {
  kind: "telegram";
  requestId?: string | null;
  userId?: string | null;
  apiKeyId?: string | null;
};

export type TaskQueueJob = WebhookTaskJob | TelegramTaskJob;
