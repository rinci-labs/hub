import { env } from "../../config/env";
import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { AuthRepository } from "./repository";
import type { AuthModel } from "./schema";
import type { AuthContext, AuthScope, AuthUser } from "./types";

const API_KEY_PREFIX = "hub";

function splitHeaderNames(value: string): string[] {
  return value
    .split(",")
    .map((header) => header.trim().toLowerCase())
    .filter(Boolean);
}

function getBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const [scheme, ...rest] = authHeader.trim().split(/\s+/);
    if (scheme?.toLowerCase() === "bearer" && rest.length > 0) {
      return rest.join(" ").trim();
    }
  }
  return null;
}

function getClientIp(request: Request): string | null {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    null
  );
}

async function sha256(value: string): Promise<string> {
  const encoded = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function constantEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

function randomToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function isElevated(role: AuthUser["role"]): boolean {
  return role === "admin" || role === "manager" || role === "service";
}

function canManageApiKey(auth: AuthContext, userId: string): boolean {
  return auth.user.id === userId || isElevated(auth.user.role);
}

export class AuthManager {
  static toMeResponse(auth: AuthContext): AuthModel["meResponse"] {
    return {
      user: auth.user,
      auth: {
        method: auth.method,
        provider: auth.provider,
        providerId: auth.providerId ?? null,
        scopes: auth.scopes,
      },
    };
  }

  static getRequestId(request: Request): string {
    return request.headers.get("x-request-id") ?? crypto.randomUUID();
  }

  static getRequestMeta(request: Request) {
    return {
      requestId: this.getRequestId(request),
      ip: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    };
  }

  static async authenticate(request: Request): Promise<AuthContext | null> {
    const token = getBearerToken(request);
    const meta = this.getRequestMeta(request);

    if (
      token &&
      constantEqual(await sha256(token), await sha256(env.SERVICE_KEY))
    ) {
      const systemUser = await AuthRepository.safe(
        AuthRepository.upsertUser({
          email: env.AUTH_SYSTEM_EMAIL,
          name: "Rinci Hub Service",
          role: "service",
        }),
        null,
      );

      return {
        user: systemUser
          ? {
              id: systemUser.id,
              email: systemUser.email,
              name: systemUser.name,
              role: systemUser.role,
            }
          : {
              id: "service",
              email: env.AUTH_SYSTEM_EMAIL,
              name: "Rinci Hub Service",
              role: "service",
            },
        method: "service_key",
        provider: "internal",
        scopes: ["*"],
      };
    }

    if (token) {
      const apiKey = await AuthRepository.safe(
        AuthRepository.findApiKeyByHash(await sha256(token)),
        null,
      );

      if (apiKey) {
        return {
          user: {
            id: apiKey.user.id,
            email: apiKey.user.email,
            name: apiKey.user.name,
            role: apiKey.user.role,
          },
          method: "api_key",
          provider: "internal",
          apiKeyId: apiKey.id,
          scopes: apiKey.scopes as AuthScope[],
        };
      }
    }

    const ssoEmail = splitHeaderNames(env.AUTH_SSO_EMAIL_HEADERS)
      .map((header) => request.headers.get(header))
      .find((value): value is string => Boolean(value));

    if (ssoEmail && env.AUTH_AUTO_PROVISION_SSO_USERS) {
      const ssoName = splitHeaderNames(env.AUTH_SSO_NAME_HEADERS)
        .map((header) => request.headers.get(header))
        .find((value): value is string => Boolean(value));
      const user = await AuthRepository.safe(
        AuthRepository.upsertUser({
          email: ssoEmail,
          name: ssoName,
          role: "user",
        }),
        null,
      );

      if (user) {
        await AuthRepository.safe(
          AuthRepository.recordAuthEvent({
            userId: user.id,
            type: "login",
            method: "sso_header",
            ...meta,
          }),
          undefined,
        );

        return {
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
          },
          method: "sso_header",
          provider: "sso",
          providerId: ssoEmail.toLowerCase(),
          scopes: ["user"],
        };
      }
    }

    await AuthRepository.safe(
      AuthRepository.recordAuthEvent({
        type: "auth_failed",
        method: token ? "api_key" : null,
        ...meta,
      }),
      undefined,
    );
    return null;
  }

  static requireManager(auth: AuthContext): void {
    if (!isElevated(auth.user.role))
      throw ErrorResponses.forbidden("Manager access required");
  }

  static requireScope(auth: AuthContext, scope: AuthScope): void {
    if (auth.scopes.includes("*") || auth.scopes.includes(scope)) return;
    throw ErrorResponses.forbidden(`Missing required scope: ${scope}`);
  }

  static async login(request: Request): Promise<AuthModel["meResponse"]> {
    const auth = await this.authenticate(request);
    if (!auth || (auth.method !== "api_key" && auth.method !== "service_key"))
      throw ErrorResponses.unauthorized();

    return this.toMeResponse(auth);
  }

  static async register(
    input: AuthModel["registerBody"],
  ): Promise<AuthModel["registerResponse"]> {
    const user = await AuthRepository.safe(
      AuthRepository.upsertUser({
        email: input.email,
        name: input.name,
        role: "user",
      }),
      null,
    );

    if (!user) throw ErrorResponses.serviceUnavailable("Database");

    const auth: AuthContext = {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
      },
      method: "api_key",
      provider: "internal",
      scopes: ["user"],
    };

    const apiKey = await this.createApiKey(auth, {
      name: "Default login key",
      scopes: input.scopes?.length ? input.scopes : ["user", "emails:send"],
    });

    await AuthRepository.safe(
      AuthRepository.recordAuthEvent({
        userId: user.id,
        type: "login",
        method: "api_key",
        metadata: { reason: "registered" },
      }),
      undefined,
    );

    return {
      user: auth.user,
      auth: {
        method: auth.method,
        provider: auth.provider,
        providerId: null,
        scopes: apiKey.scopes,
      },
      apiKey,
    };
  }

  static async createApiKey(
    auth: AuthContext,
    input: {
      name: string;
      scopes?: AuthScope[];
      expiresAt?: string | null;
    },
  ) {
    const token = `${API_KEY_PREFIX}_${randomToken()}`;
    const keyHash = await sha256(token);
    const keyPrefix = token.slice(0, 12);
    const apiKey = await AuthRepository.safe(
      AuthRepository.createApiKey({
        userId: auth.user.id,
        name: input.name,
        keyHash,
        keyPrefix,
        scopes: input.scopes?.length ? input.scopes : ["emails:send"],
        expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
      }),
      null,
    );

    if (!apiKey) throw ErrorResponses.serviceUnavailable("Database");

    await AuthRepository.safe(
      AuthRepository.recordAuthEvent({
        userId: auth.user.id,
        type: "api_key_created",
        method: auth.method,
        metadata: { apiKeyId: apiKey.id, keyPrefix },
      }),
      undefined,
    );

    logger.info(
      { userId: auth.user.id, apiKeyId: apiKey.id },
      "API key created",
    );

    return {
      id: apiKey.id,
      name: apiKey.name,
      keyPrefix: apiKey.keyPrefix,
      token,
      scopes: apiKey.scopes as AuthScope[],
      expiresAt: apiKey.expiresAt ? apiKey.expiresAt.toISOString() : null,
      createdAt: apiKey.createdAt.toISOString(),
    };
  }

  static async revokeApiKey(
    auth: AuthContext,
    id: string,
  ): Promise<AuthModel["revokeApiKeyResponse"]> {
    const existing = await AuthRepository.safe(
      AuthRepository.findApiKeyById(id),
      null,
    );

    if (!existing || !canManageApiKey(auth, existing.userId)) {
      throw ErrorResponses.notFound("API key");
    }

    if (existing.revokedAt) {
      throw ErrorResponses.validationError("API key is already revoked");
    }

    const revoked = await AuthRepository.safe(
      AuthRepository.revokeApiKey(id),
      null,
    );

    if (!revoked) throw ErrorResponses.serviceUnavailable("Database");

    await AuthRepository.safe(
      AuthRepository.recordAuthEvent({
        userId: existing.userId,
        type: "api_key_revoked",
        method: auth.method,
        metadata: { apiKeyId: id },
      }),
      undefined,
    );

    return {
      id: revoked.id,
      name: revoked.name,
      keyPrefix: revoked.keyPrefix,
      scopes: revoked.scopes as AuthScope[],
      expiresAt: revoked.expiresAt ? revoked.expiresAt.toISOString() : null,
      createdAt: revoked.createdAt.toISOString(),
      revokedAt: (revoked.revokedAt ?? new Date()).toISOString(),
    };
  }

  static async renewApiKey(
    auth: AuthContext,
    id: string,
  ): Promise<AuthModel["renewApiKeyResponse"]> {
    const existing = await AuthRepository.safe(
      AuthRepository.findApiKeyById(id),
      null,
    );

    if (!existing || !canManageApiKey(auth, existing.userId)) {
      throw ErrorResponses.notFound("API key");
    }

    if (existing.revokedAt) {
      throw ErrorResponses.validationError("API key is already revoked");
    }

    await this.revokeApiKey(auth, id);

    const replacementAuth: AuthContext = {
      ...auth,
      user: {
        id: existing.user.id,
        email: existing.user.email,
        name: existing.user.name,
        role: existing.user.role,
      },
    };
    const replacement = await this.createApiKey(replacementAuth, {
      name: existing.name,
      scopes: existing.scopes as AuthScope[],
      expiresAt: existing.expiresAt ? existing.expiresAt.toISOString() : null,
    });

    return {
      ...replacement,
      revokedKeyId: id,
    };
  }
}
