import { env } from "./env";
import { EmailProviderNameSchema, type EmailProviderName } from "./env.shared";
import { logger } from "../libs/logger";
import { getRedisClient } from "../libs/redis";
import type { RedisLike } from "../libs/redis";
import { z } from "zod";

export interface EmailProviderStatus {
  name: EmailProviderName;
  order: number;
  role: "primary" | "fallback" | "disabled";
  configured: boolean;
  host?: string;
  endpoint?: string;
  accounts?: string[];
}

export interface EmailProviderConfig {
  order: EmailProviderName[];
  primary?: EmailProviderName;
  fallback?: EmailProviderName;
  providers: EmailProviderStatus[];
}

const PROVIDER_CONFIG_KEY = "hub:email:providers:config";
const ALL_EMAIL_PROVIDERS: EmailProviderName[] = ["smtp", "zoho", "resend"];

const EmailProviderRuntimeConfigSchema = z
  .object({
    order: z.array(EmailProviderNameSchema).nonempty().optional(),
    enabled: z
      .object({
        smtp: z.boolean().optional(),
        zoho: z.boolean().optional(),
        resend: z.boolean().optional(),
      })
      .optional(),
  })
  .strict();

export type EmailProviderRuntimeConfig = z.infer<
  typeof EmailProviderRuntimeConfigSchema
>;

function uniqueOrder(order: EmailProviderName[]): EmailProviderName[] {
  return [...new Set(order)];
}

function defaultRuntimeConfig(): Required<EmailProviderRuntimeConfig> {
  return {
    order: uniqueOrder(env.EMAIL_PROVIDER_ORDER),
    enabled: {
      smtp: true,
      zoho: true,
      resend: true,
    },
  };
}

function mergeRuntimeConfig(
  current: Required<EmailProviderRuntimeConfig>,
  next?: EmailProviderRuntimeConfig,
): Required<EmailProviderRuntimeConfig> {
  const order = uniqueOrder(next?.order ?? current.order);
  if (!next?.order) {
    for (const provider of ALL_EMAIL_PROVIDERS) {
      if (next?.enabled?.[provider] === true && !order.includes(provider)) {
        order.push(provider);
      }
    }
  }

  return {
    order,
    enabled: {
      ...current.enabled,
      ...next?.enabled,
    },
  };
}

export class EmailProviderConfigStore {
  private static redisOverride: Pick<RedisLike, "get" | "set"> | null = null;

  static useRedisClientForTests(client: Pick<RedisLike, "get" | "set"> | null): void {
    this.redisOverride = client;
  }

  private static async redis(): Promise<Pick<RedisLike, "get" | "set"> | null> {
    return this.redisOverride ?? (await getRedisClient());
  }

  static async get(): Promise<Required<EmailProviderRuntimeConfig>> {
    const fallback = defaultRuntimeConfig();
    const redis = await this.redis();
    if (!redis) return fallback;

    try {
      const raw = await redis.get(PROVIDER_CONFIG_KEY);
      if (!raw) return fallback;

      const parsed = EmailProviderRuntimeConfigSchema.parse(JSON.parse(raw));
      return mergeRuntimeConfig(fallback, parsed);
    } catch (error) {
      logger.warn({ error }, "Email provider Redis config unavailable, using env defaults");
      return fallback;
    }
  }

  static async update(
    next: EmailProviderRuntimeConfig,
  ): Promise<Required<EmailProviderRuntimeConfig>> {
    const parsed = EmailProviderRuntimeConfigSchema.parse(next);
    const current = await this.get();
    const merged = mergeRuntimeConfig(current, parsed);
    const redis = await this.redis();

    if (!redis) {
      throw new Error("Redis is required to update email provider config");
    }

    await redis.set(PROVIDER_CONFIG_KEY, JSON.stringify(merged));
    return merged;
  }
}

export function isEmailProviderConfigured(provider: EmailProviderName): boolean {
  if (provider === "smtp") {
    return Boolean(env.SMTP_HOST && env.SMTP_PORT && env.SMTP_ACCOUNTS.length);
  }
  if (provider === "zoho") {
    return Boolean(
      env.ZOHO_SMTP_HOST &&
        env.ZOHO_SMTP_PORT &&
        env.ZOHO_SMTP_USER &&
        env.ZOHO_SMTP_PASS,
    );
  }

  return Boolean(env.RESEND_API_KEY);
}

export async function getEmailProviderConfig(): Promise<EmailProviderConfig> {
  const runtimeConfig = await EmailProviderConfigStore.get();
  const smtpAccounts = env.SMTP_ACCOUNTS.map((account) => account.id);
  const order = runtimeConfig.order.filter(
    (provider) => runtimeConfig.enabled[provider],
  );
  const orderedConfigured = order.filter(isEmailProviderConfigured);
  const providerRole = (provider: EmailProviderName): EmailProviderStatus["role"] => {
    const index = order.indexOf(provider);
    if (!runtimeConfig.enabled[provider] || index === -1) return "disabled";
    return index === 0 ? "primary" : "fallback";
  };
  const providers: EmailProviderStatus[] = ALL_EMAIL_PROVIDERS.map((provider) => {
    if (provider === "smtp") {
      return {
        name: provider,
        order: order.indexOf(provider),
        role: providerRole(provider),
        configured: isEmailProviderConfigured(provider),
        host: `${env.SMTP_HOST}:${env.SMTP_PORT}`,
        accounts: smtpAccounts,
      };
    }
    if (provider === "zoho") {
      return {
        name: provider,
        order: order.indexOf(provider),
        role: providerRole(provider),
        configured: isEmailProviderConfigured(provider),
        host: `${env.ZOHO_SMTP_HOST}:${env.ZOHO_SMTP_PORT}`,
        accounts: env.ZOHO_SMTP_USER ? [env.ZOHO_SMTP_USER] : [],
      };
    }

    return {
      name: provider,
      order: order.indexOf(provider),
      role: providerRole(provider),
      configured: isEmailProviderConfigured(provider),
      endpoint: env.RESEND_ENDPOINT,
    };
  });

  return {
    order,
    primary: orderedConfigured[0],
    fallback: orderedConfigured[1],
    providers: providers.sort((left, right) => {
      if (left.role === "disabled" && right.role !== "disabled") return 1;
      if (right.role === "disabled" && left.role !== "disabled") return -1;
      if (left.order === -1) return 1;
      if (right.order === -1) return -1;
      return left.order - right.order;
    }),
  };
}

export async function getEmailProviderOrder(): Promise<EmailProviderName[]> {
  const config = await EmailProviderConfigStore.get();
  return config.order.filter((provider) => config.enabled[provider]);
}
