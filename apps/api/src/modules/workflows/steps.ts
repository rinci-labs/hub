import { DEFAULT_TENANT_ID, type TenantSettings } from "../../db/schema";
import { assertPublicUrl, BlockedDestinationError } from "../../libs/outbound";
import { AiService } from "../ai/service";
import type { ChatMessage } from "../ai/types";
import type { AuthContext } from "../auth/types";
import { AppError } from "../../libs/errors";
import { EmailService } from "../email/service";
import { TemplateService, type RenderedForSend } from "../templates/service";
import { RetryableStepError, type StepExecutors } from "./engine";

/** Largest HTTP response body a step reads. */
const MAX_HTTP_BODY_BYTES = 1024 * 1024;

export interface StepTenant {
  id: string;
  slug: string;
  name: string;
  settings: TenantSettings;
}

export interface StepContext {
  tenant: StepTenant;
  userId: string | null;
  requestId: string | null;
}

class NonRetryableStepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableStepError";
  }
}

async function readCapped(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_HTTP_BODY_BYTES) {
      await reader.cancel();
      throw new NonRetryableStepError(`Response body exceeds ${MAX_HTTP_BODY_BYTES} bytes`);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function asString(value: unknown, field: string): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) throw new NonRetryableStepError(`${field} rendered empty`);
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * The run acts with the tenant's own policy: the same sender-domain checks,
 * quotas and provider routing as an API call from that tenant.
 */
function runAuth(context: StepContext): AuthContext {
  return {
    user: { id: context.userId ?? "", email: "workflow@hub.local", role: "user" },
    method: "api_key",
    provider: "internal",
    scopes: ["emails:send", "ai:invoke"],
    tenant: { ...context.tenant, role: "member" },
  };
}

export function createStepExecutors(context: StepContext): StepExecutors {
  return {
    async llm(step, config, runtime) {
      if (step.type !== "llm") throw new Error("Wrong step type");
      const messages = Array.isArray(config.messages) && config.messages.length
        ? (config.messages as ChatMessage[]).map((message) => ({
            role: message.role,
            content: asString(message.content, "messages.content"),
          }))
        : [{ role: "user" as const, content: asString(config.prompt, "prompt") }];
      const models = [
        ...(typeof config.model === "string" && config.model ? [config.model] : []),
        ...((config.fallbackModels as string[] | undefined) ?? []),
      ];
      const outcome = await AiService.complete(
        context.tenant,
        models,
        {
          messages,
          system: typeof config.system === "string" ? config.system : undefined,
          maxTokens: step.maxTokens,
          temperature: step.temperature,
          json: step.json,
        },
        { userId: context.userId, requestId: context.requestId, refId: runtime.run.id, signal: runtime.signal },
      );
      let json: unknown;
      if (step.json) {
        try {
          json = JSON.parse(outcome.result.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
        } catch {
          throw new RetryableStepError("Model did not return valid JSON");
        }
      }
      return {
        text: outcome.result.text,
        ...(step.json ? { json } : {}),
        model: outcome.result.model,
        provider: outcome.route.name,
        usage: outcome.result.usage,
      };
    },

    async http(step, config, runtime) {
      if (step.type !== "http") throw new Error("Wrong step type");
      const url = asString(config.url, "url");
      if (context.tenant.id !== DEFAULT_TENANT_ID) {
        try {
          await assertPublicUrl(url);
        } catch (error) {
          if (error instanceof BlockedDestinationError) throw new NonRetryableStepError(error.message);
          throw error;
        }
      }
      const headers: Record<string, string> = {
        "user-agent": "rinci-hub-workflow/1",
        "x-hub-run-id": runtime.run.id,
        "x-hub-workflow-id": runtime.run.workflowId,
        "x-hub-tenant-id": context.tenant.id,
        ...(context.requestId ? { "x-request-id": context.requestId } : {}),
      };
      for (const [key, value] of Object.entries((config.headers as Record<string, unknown> | undefined) ?? {})) {
        headers[key.toLowerCase()] = asString(value, `headers.${key}`);
      }
      let body: string | undefined;
      if (config.body !== undefined && config.body !== null && step.method !== "GET") {
        if (typeof config.body === "string") body = config.body;
        else {
          body = JSON.stringify(config.body);
          headers["content-type"] ??= "application/json";
        }
      }

      let response: Response;
      try {
        response = await fetch(url, { method: step.method, headers, body, redirect: "manual", signal: runtime.signal });
      } catch (error) {
        if (runtime.signal.aborted) throw error;
        throw new RetryableStepError(`Request failed: ${error instanceof Error ? error.message : String(error)}`);
      }
      const text = await readCapped(response);
      const contentType = response.headers.get("content-type") ?? "";
      let parsed: unknown = text;
      if (contentType.includes("json") && text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      if (response.status >= 300) {
        const message = `HTTP ${response.status}: ${text.slice(0, 300)}`;
        if (response.status === 429 || response.status >= 500) throw new RetryableStepError(message);
        throw new NonRetryableStepError(message);
      }
      return { status: response.status, contentType, body: parsed };
    },

    async email(step, config, runtime) {
      if (step.type !== "email") throw new Error("Wrong step type");
      // Same job id on every attempt, so a retried step never sends twice.
      const jobId = `wf_${runtime.run.id}_${step.id}`;
      const to = asString(config.to, "to");
      const from = typeof config.from === "string" && config.from ? config.from : undefined;
      if (step.template !== undefined) {
        const variables = config.variables && typeof config.variables === "object" && !Array.isArray(config.variables)
          ? (config.variables as Record<string, unknown>)
          : {};
        let rendered: RenderedForSend;
        try {
          rendered = await TemplateService.renderForSend(context.tenant, asString(config.template, "template"), variables, to);
        } catch (error) {
          // A missing template or variable fails the same way on every attempt.
          if (error instanceof AppError && error.statusCode < 500) throw new NonRetryableStepError(error.message);
          throw error;
        }
        await EmailService.send(
          { to, subject: rendered.subject, body: rendered.text, html: rendered.html, from },
          { auth: runAuth(context), requestId: context.requestId ?? undefined, jobId },
        );
        return { queued: true, id: jobId, template: rendered.template };
      }
      const html = typeof config.html === "string" && config.html ? config.html : undefined;
      const text = typeof config.text === "string" ? config.text : "";
      await EmailService.send(
        {
          to,
          subject: asString(config.subject, "subject"),
          body: html ?? text,
          from,
        },
        { auth: runAuth(context), requestId: context.requestId ?? undefined, jobId },
      );
      return { queued: true, id: jobId };
    },

    async transform(_step, config) {
      return config.value ?? null;
    },
  };
}
