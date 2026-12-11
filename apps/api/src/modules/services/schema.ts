import { z } from "zod";
import { RESERVED_SERVICE_SLUGS } from "./catalog";

const AuthTypeSchema = z.enum(["bearer", "header", "query", "basic"]);

const ServiceSlugSchema = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "Use lowercase letters, digits and dashes")
  .refine((value) => !RESERVED_SERVICE_SLUGS.has(value), "This name is reserved");

const AccountNameSchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[A-Za-z0-9][A-Za-z0-9 _.-]*$/, "Use letters, digits, spaces, dots, dashes and underscores");

const ConfigSchema = z
  .object({
    baseUrl: z.string().url().max(2048).optional().describe("Required for a service with no preset"),
    authType: AuthTypeSchema.optional(),
    authName: z
      .string()
      .min(1)
      .max(100)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional()
      .describe("Header or query parameter the key is sent in"),
  })
  .strict();

const AccountSchema = z.object({
  id: z.string(),
  service: z.string(),
  name: z.string(),
  priority: z.number(),
  enabled: z.boolean(),
  config: ConfigSchema,
  /** The settings in effect once the service's preset is applied. */
  baseUrl: z.string().nullable(),
  authType: AuthTypeSchema,
  hasSecret: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

const PresetSchema = z.object({
  id: z.string(),
  label: z.string(),
  description: z.string(),
  baseUrl: z.string(),
  authType: AuthTypeSchema,
  authName: z.string().optional(),
  docsUrl: z.string(),
});

export const ServiceModel = {
  account: AccountSchema,
  accountsResponse: z.object({ accounts: z.array(AccountSchema) }),
  catalogResponse: z.object({ services: z.array(PresetSchema) }),
  createAccountBody: z.object({
    service: ServiceSlugSchema,
    name: AccountNameSchema,
    priority: z.number().int().min(0).max(1000).default(0),
    enabled: z.boolean().default(true),
    config: ConfigSchema.default({}),
    secret: z.string().min(1).max(4096).describe("The account's API key; stored encrypted, never returned"),
  }),
  updateAccountBody: z.object({
    name: AccountNameSchema.optional(),
    priority: z.number().int().min(0).max(1000).optional(),
    enabled: z.boolean().optional(),
    config: ConfigSchema.optional(),
    secret: z.string().min(1).max(4096).optional(),
  }),
  idParams: z.object({ id: z.string().uuid() }),
  deletedResponse: z.object({ deleted: z.literal(true) }),
};

export type ServiceModel = {
  account: z.infer<typeof AccountSchema>;
  createAccountBody: z.infer<typeof ServiceModel.createAccountBody>;
  updateAccountBody: z.infer<typeof ServiceModel.updateAccountBody>;
};

export const SERVICE_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
