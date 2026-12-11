import { z } from "zod";

const ProviderTypeSchema = z.enum(["anthropic", "openai", "gemini"]);
const MAX_TEXT = 1_000_000;

export const ChatMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(MAX_TEXT),
});

const PricingSchema = z.object({
  inputPerMTok: z.number().min(0).max(10_000),
  outputPerMTok: z.number().min(0).max(10_000),
});

const ProviderConfigSchema = z
  .object({
    baseUrl: z.string().url().max(2048).optional(),
    models: z.array(z.string().min(1).max(200)).max(200).optional(),
    defaultModel: z.string().min(1).max(200).optional(),
    pricing: z
      .record(z.string().min(1).max(200), PricingSchema)
      .optional()
      .describe('USD per million tokens, keyed by model id or "*" for every model'),
  })
  .strict();

const ProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: ProviderTypeSchema,
  priority: z.number(),
  enabled: z.boolean(),
  config: ProviderConfigSchema,
  hasSecret: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

const ProviderNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "Use letters, digits, '.', '_' or '-' (the name is used as a model prefix)");

const chatBody = z
  .object({
    model: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe('"claude-sonnet-5-5", "anthropic/claude-sonnet-5-5", or "<your provider name>/<model>"'),
    fallbackModels: z.array(z.string().min(1).max(256)).max(5).optional(),
    prompt: z.string().max(MAX_TEXT).optional().describe("Shorthand for one user message"),
    messages: z.array(ChatMessageSchema).max(500).optional(),
    system: z.string().max(MAX_TEXT).optional(),
    maxTokens: z.number().int().min(1).max(200_000).optional(),
    temperature: z.number().min(0).max(2).optional(),
    topP: z.number().min(0).max(1).optional(),
    stop: z.array(z.string().min(1).max(200)).max(8).optional(),
    json: z.boolean().optional().describe("Ask for one JSON object; the parsed value is returned as `json`"),
  })
  .refine((body) => Boolean(body.prompt) || Boolean(body.messages?.length), {
    message: "Send `prompt` or a non-empty `messages` array",
  });

const chatResponse = z.object({
  text: z.string(),
  json: z.unknown().optional(),
  model: z.string(),
  provider: ProviderTypeSchema,
  providerName: z.string(),
  source: z.enum(["tenant", "platform"]),
  finishReason: z.string().nullable(),
  usage: z.object({
    inputTokens: z.number(),
    outputTokens: z.number(),
    totalTokens: z.number(),
  }),
  costUsd: z.number().nullable(),
  latencyMs: z.number(),
  attempts: z.array(z.object({ provider: z.string(), model: z.string(), error: z.string() })),
});

export const AiModel = {
  chatBody,
  chatResponse,
  provider: ProviderSchema,
  providersResponse: z.object({ providers: z.array(ProviderSchema) }),
  createProviderBody: z.object({
    name: ProviderNameSchema,
    type: ProviderTypeSchema,
    priority: z.number().int().min(0).max(1000).default(0),
    enabled: z.boolean().default(true),
    config: ProviderConfigSchema.default({}),
    secret: z.string().min(1).max(4096).describe("The provider API key; stored encrypted, never returned"),
  }),
  updateProviderBody: z.object({
    name: ProviderNameSchema.optional(),
    priority: z.number().int().min(0).max(1000).optional(),
    enabled: z.boolean().optional(),
    config: ProviderConfigSchema.optional(),
    secret: z.string().min(1).max(4096).optional(),
  }),
  modelsResponse: z.object({
    defaultModel: z.string().nullable(),
    providers: z.array(
      z.object({
        source: z.enum(["tenant", "platform"]),
        name: z.string(),
        type: ProviderTypeSchema,
        models: z.array(z.string()),
        defaultModel: z.string().nullable(),
      }),
    ),
  }),
  idParams: z.object({ id: z.string().uuid() }),
  deletedResponse: z.object({ deleted: z.literal(true) }),
};

export type AiModel = {
  chatBody: z.infer<typeof chatBody>;
  chatResponse: z.infer<typeof chatResponse>;
  provider: z.infer<typeof ProviderSchema>;
  createProviderBody: z.infer<typeof AiModel.createProviderBody>;
  updateProviderBody: z.infer<typeof AiModel.updateProviderBody>;
  modelsResponse: z.infer<typeof AiModel.modelsResponse>;
};
