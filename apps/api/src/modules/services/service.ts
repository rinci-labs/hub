import { env } from "../../config/env";
import { DEFAULT_TENANT_ID } from "../../db/schema";
import { AppError, ErrorCode, ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { assertPublicUrl, BlockedDestinationError } from "../../libs/outbound";
import { getSecretBox } from "../../libs/secrets";
import { AuthRepository } from "../auth/repository";
import type { AuthContext } from "../auth/types";
import { requireScopeOrTenantAdmin, requireTenant, requireTenantRole } from "../tenants/policy";
import { TenantQuota } from "../tenants/quota";
import { UsageMeter } from "../usage/meter";
import { findPreset, resolveServiceConfig, SERVICE_PRESETS } from "./catalog";
import {
  buildTargetUrl,
  buildUpstreamRequest,
  Cooldowns,
  cooldownMs,
  filterResponseHeaders,
  InvalidServicePathError,
  orderAccounts,
  shouldFailOver,
} from "./proxy";
import { ServiceAccountRepository, type DbServiceAccount } from "./repository";
import { SERVICE_SLUG_PATTERN, type ServiceModel } from "./schema";

export function serviceAccountSecretAad(tenantId: string, accountId: string): string {
  return `tenant-service-account:${tenantId}:${accountId}`;
}

const cooldowns = new Cooldowns();
/** Round-robin position per tenant and service, for accounts that share a priority. */
const turns = new Map<string, number>();

function nextTurn(key: string): number {
  const turn = turns.get(key) ?? 0;
  turns.set(key, (turn + 1) % 1_000_000);
  return turn;
}

function secretBox() {
  const box = getSecretBox(env.TENANT_SECRET_KEY);
  if (!box) throw ErrorResponses.serviceUnavailable("Tenant secret storage (TENANT_SECRET_KEY is not configured)");
  return box;
}

/** Other tenants may only reach public addresses; the default tenant keeps in-cluster services. */
async function assertDestinationAllowed(tenantId: string, url: string): Promise<void> {
  if (tenantId === DEFAULT_TENANT_ID) return;
  try {
    await assertPublicUrl(url);
  } catch (error) {
    if (error instanceof BlockedDestinationError) throw ErrorResponses.validationError(error.message);
    throw error;
  }
}

function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  while (current && typeof current === "object") {
    const record = current as { code?: unknown; cause?: unknown };
    if (record.code === "23505") return true;
    current = record.cause;
  }
  return false;
}

async function audit(auth: AuthContext, tenantId: string, action: string, metadata: Record<string, unknown>) {
  logger.info({ tenantId, action, ...metadata }, "Tenant change");
  await AuthRepository.safe(
    AuthRepository.recordLog({ level: "info", message: `tenant.${action}`, tenantId, userId: auth.user.id, metadata }),
    undefined,
  );
}

export function toAccountResponse(row: DbServiceAccount): ServiceModel["account"] {
  const resolved = resolveServiceConfig(row.service, row.config);
  return {
    id: row.id,
    service: row.service,
    name: row.name,
    priority: row.priority,
    enabled: row.enabled,
    config: row.config,
    baseUrl: resolved?.baseUrl ?? null,
    authType: resolved?.authType ?? row.config.authType ?? "bearer",
    hasSecret: Boolean(row.secretCiphertext),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

interface Attempt {
  account: string;
  status: number | null;
  error?: string;
}

async function readBody(request: Request): Promise<ArrayBuffer | undefined> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const limit = env.SERVICE_MAX_BODY_BYTES;
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, 413, `Request body is larger than ${limit} bytes`);
  }
  const body = await request.arrayBuffer();
  if (body.byteLength > limit) {
    throw new AppError(ErrorCode.VALIDATION_ERROR, 413, `Request body is larger than ${limit} bytes`);
  }
  return body.byteLength > 0 ? body : undefined;
}

export const ServiceGateway = {
  catalog() {
    return { services: SERVICE_PRESETS };
  },

  async listAccounts(auth: AuthContext): Promise<ServiceModel["account"][]> {
    const tenant = requireTenant(auth);
    return (await ServiceAccountRepository.list(tenant.id)).map(toAccountResponse);
  },

  async createAccount(auth: AuthContext, input: ServiceModel["createAccountBody"]): Promise<ServiceModel["account"]> {
    const tenant = requireTenantRole(auth, "admin");
    const resolved = resolveServiceConfig(input.service, input.config);
    if (!resolved) {
      throw ErrorResponses.validationError(
        `"${input.service}" has no preset; set config.baseUrl to the service's API address`,
      );
    }
    await assertDestinationAllowed(tenant.id, resolved.baseUrl);
    const id = crypto.randomUUID();
    try {
      const row = await ServiceAccountRepository.create({
        id,
        tenantId: tenant.id,
        service: input.service,
        name: input.name,
        priority: input.priority,
        enabled: input.enabled,
        config: input.config,
        secretCiphertext: secretBox().encrypt(input.secret, serviceAccountSecretAad(tenant.id, id)),
      });
      await audit(auth, tenant.id, "service_account_added", { accountId: id, service: input.service });
      return toAccountResponse(row);
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`An account named "${input.name}" already exists`);
      throw error;
    }
  },

  async updateAccount(
    auth: AuthContext,
    id: string,
    input: ServiceModel["updateAccountBody"],
  ): Promise<ServiceModel["account"]> {
    const tenant = requireTenantRole(auth, "admin");
    const existing = await ServiceAccountRepository.find(tenant.id, id);
    if (!existing) throw ErrorResponses.notFound("Service account");
    if (input.config) {
      const resolved = resolveServiceConfig(existing.service, input.config);
      if (!resolved) throw ErrorResponses.validationError("config.baseUrl is required for this service");
      await assertDestinationAllowed(tenant.id, resolved.baseUrl);
    }
    try {
      const updated = await ServiceAccountRepository.update(tenant.id, id, {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
        ...(input.config !== undefined ? { config: input.config } : {}),
        ...(input.secret
          ? { secretCiphertext: secretBox().encrypt(input.secret, serviceAccountSecretAad(tenant.id, id)) }
          : {}),
      });
      if (!updated) throw ErrorResponses.notFound("Service account");
      // A new key or a re-enabled account deserves a fresh chance.
      cooldowns.clear(id);
      await audit(auth, tenant.id, "service_account_updated", {
        accountId: id,
        fields: Object.keys(input).filter((key) => key !== "secret").concat(input.secret ? ["secret"] : []),
      });
      return toAccountResponse(updated);
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`An account named "${input.name}" already exists`);
      throw error;
    }
  },

  async removeAccount(auth: AuthContext, id: string): Promise<void> {
    const tenant = requireTenantRole(auth, "admin");
    if (!(await ServiceAccountRepository.remove(tenant.id, id))) throw ErrorResponses.notFound("Service account");
    cooldowns.clear(id);
    await audit(auth, tenant.id, "service_account_removed", { accountId: id });
  },

  /**
   * Forward one request to `service` through the tenant's accounts, trying
   * the next account when one is turned away (see shouldFailOver).
   */
  async proxy(
    auth: AuthContext,
    service: string,
    path: string,
    request: Request,
    requestId?: string,
  ): Promise<Response> {
    const tenant = requireScopeOrTenantAdmin(auth, "services:invoke");
    if (!SERVICE_SLUG_PATTERN.test(service)) throw ErrorResponses.notFound(`Service "${service}"`);

    const accounts = await ServiceAccountRepository.listEnabled(tenant.id, service);
    if (accounts.length === 0) {
      const hint = findPreset(service) ? "" : "; a custom service needs an account with its base URL";
      throw new AppError(ErrorCode.NOT_FOUND, 404, `No enabled account for service "${service}"${hint}`);
    }
    await TenantQuota.consumeServiceRequest(tenant);

    const method = request.method.toUpperCase();
    const body = await readBody(request);
    const search = new URL(request.url).search;
    const ordered = orderAccounts(accounts, nextTurn(`${tenant.id}:${service}`), (id) => cooldowns.isResting(id));
    const box = secretBox();
    const attempts: Attempt[] = [];
    const started = performance.now();

    for (const [index, account] of ordered.entries()) {
      const isLast = index === ordered.length - 1;
      const config = resolveServiceConfig(account.service, account.config);
      if (!config) {
        attempts.push({ account: account.name, status: null, error: "no base URL configured" });
        continue;
      }

      let target: URL;
      try {
        target = buildTargetUrl(config.baseUrl, path, search);
      } catch (error) {
        if (error instanceof InvalidServicePathError) throw ErrorResponses.validationError(error.message);
        throw error;
      }

      try {
        await assertDestinationAllowed(tenant.id, target.toString());
      } catch (error) {
        attempts.push({ account: account.name, status: null, error: (error as Error).message });
        continue;
      }

      let secret: string;
      try {
        secret = box.decrypt(account.secretCiphertext, serviceAccountSecretAad(tenant.id, account.id));
      } catch {
        logger.error({ accountId: account.id, service }, "Service account secret could not be decrypted");
        attempts.push({ account: account.name, status: null, error: "stored key could not be decrypted" });
        continue;
      }

      const upstream = buildUpstreamRequest(request.headers, target, config, secret);
      const attemptStarted = performance.now();
      let response: Response;
      try {
        response = await fetch(upstream.url, {
          method,
          headers: upstream.headers,
          ...(body ? { body } : {}),
          redirect: "manual",
          signal: AbortSignal.any([request.signal, AbortSignal.timeout(env.SERVICE_REQUEST_TIMEOUT_MS)]),
        });
      } catch (error) {
        if (request.signal.aborted) throw error;
        const reason = error instanceof Error ? error.name === "TimeoutError" ? "timed out" : error.message : String(error);
        attempts.push({ account: account.name, status: null, error: reason });
        // A failed connection may still have reached the service; only
        // requests that are safe to repeat go on to the next account.
        if (SAFE_METHODS.has(method)) continue;
        break;
      }

      if (shouldFailOver(method, response.status) && !isLast) {
        cooldowns.rest(account.id, cooldownMs(response.status, response.headers.get("retry-after")));
        attempts.push({ account: account.name, status: response.status });
        await response.body?.cancel().catch(() => undefined);
        continue;
      }
      if (response.status < 400) cooldowns.clear(account.id);
      else cooldowns.rest(account.id, cooldownMs(response.status, response.headers.get("retry-after")));

      attempts.push({ account: account.name, status: response.status });
      const headers = filterResponseHeaders(response.headers);
      headers.set("x-hub-service", service);
      headers.set("x-hub-service-account", account.name);
      headers.set("x-hub-attempts", String(attempts.length));
      void UsageMeter.record({
        tenantId: tenant.id,
        kind: "service",
        provider: service,
        model: account.name,
        success: response.status < 400,
        durationMs: performance.now() - attemptStarted,
        userId: auth.user.id,
        requestId: requestId ?? null,
        metadata: { method, status: response.status, attempts },
      });
      return new Response(method === "HEAD" ? null : response.body, { status: response.status, headers });
    }

    void UsageMeter.record({
      tenantId: tenant.id,
      kind: "service",
      provider: service,
      model: null,
      success: false,
      durationMs: performance.now() - started,
      userId: auth.user.id,
      requestId: requestId ?? null,
      metadata: { method, status: 502, attempts },
    });
    const summary = attempts.map((attempt) => `${attempt.account}: ${attempt.error ?? attempt.status}`).join("; ");
    throw new AppError(ErrorCode.SERVICE_UNAVAILABLE, 502, `No account of "${service}" could take the request (${summary})`);
  },
};
