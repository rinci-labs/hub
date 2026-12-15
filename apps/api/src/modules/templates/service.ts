import { ErrorResponses } from "../../libs/errors";
import { logger } from "../../libs/logger";
import { AuthRepository } from "../auth/repository";
import { AuthManager } from "../auth/service";
import type { AuthContext, AuthTenant } from "../auth/types";
import { requireTenantRole } from "../tenants/policy";
import { libraryTemplate, TEMPLATE_LIBRARY } from "./library";
import { checkTemplate, renderTemplate, sampleValues, TemplateRenderError, type TemplateContent } from "./render";
import {
  EmailTemplateFolderRepository,
  EmailTemplateRepository,
  type DbEmailTemplate,
  type DbFolderWithCount,
  type EmailTemplateFields,
} from "./repository";
import type { TemplateModel } from "./schema";

const MAX_SLUG = 64;

/** Folders per tenant. */
export const MAX_TEMPLATE_FOLDERS = 200;

export function toTemplateResponse(row: DbEmailTemplate): TemplateModel["template"] {
  return {
    id: row.id,
    folderId: row.folderId ?? null,
    slug: row.slug,
    name: row.name,
    description: row.description,
    subject: row.subject,
    html: row.html,
    text: row.text,
    variables: row.variables ?? [],
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    updatedBy: row.updatedBy,
  };
}

export function toFolderResponse(row: DbFolderWithCount): TemplateModel["folder"] {
  return {
    id: row.id,
    name: row.name,
    templateCount: row.templateCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Null stays null; an id must name a folder of this tenant. */
async function checkFolder(tenantId: string, folderId: string | null | undefined): Promise<string | null> {
  if (!folderId) return null;
  const folder = await EmailTemplateFolderRepository.find(tenantId, folderId);
  if (!folder) throw ErrorResponses.validationError("Folder not found in this tenant");
  return folder.id;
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

/**
 * Reading, rendering and previewing: any tenant member signed in, or an API
 * key with the `user` or `emails:send` scope.
 */
export function requireTemplateReader(auth: AuthContext): AuthTenant {
  const scopes = auth.scopes;
  if (!scopes.includes("*") && !scopes.includes("user") && !scopes.includes("emails:send")) {
    throw ErrorResponses.forbidden("Missing required scope: user or emails:send");
  }
  return requireTenantRole(auth, "member");
}

/**
 * Changing templates: like tenant email providers, the `user` scope and a
 * tenant admin or owner (or a platform admin).
 */
export function requireTemplateWriter(auth: AuthContext): AuthTenant {
  AuthManager.requireScope(auth, "user");
  return requireTenantRole(auth, "admin");
}

function assertValid(content: TemplateContent): void {
  const errors = checkTemplate(content);
  if (errors.length) throw ErrorResponses.validationError(`Invalid template: ${errors.join("; ")}`);
}

function renderOrFail(...args: Parameters<typeof renderTemplate>) {
  try {
    return renderTemplate(...args);
  } catch (error) {
    if (error instanceof TemplateRenderError) throw ErrorResponses.validationError(error.message);
    throw error;
  }
}

/** A slug based on `base` that no template of the tenant uses yet: base, base-2, base-3... */
async function freeSlug(tenantId: string, base: string): Promise<string> {
  const trimmed = base.slice(0, MAX_SLUG).replace(/-+$/, "") || "template";
  const taken = new Set(await EmailTemplateRepository.slugsLike(tenantId, trimmed.slice(0, MAX_SLUG - 4)));
  if (!taken.has(trimmed)) return trimmed;
  for (let n = 2; n < 1000; n += 1) {
    const suffix = `-${n}`;
    const candidate = `${trimmed.slice(0, MAX_SLUG - suffix.length).replace(/-+$/, "")}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw ErrorResponses.conflict(`No free slug based on "${base}"`);
}

async function audit(auth: AuthContext, tenantId: string, action: string, metadata: Record<string, unknown>) {
  logger.info({ tenantId, action, ...metadata }, "Email template change");
  await AuthRepository.safe(
    AuthRepository.recordLog({ level: "info", message: `email_template.${action}`, tenantId, userId: auth.user.id || null, metadata }),
    undefined,
  );
}

async function insert(auth: AuthContext, tenantId: string, fields: EmailTemplateFields): Promise<DbEmailTemplate> {
  try {
    return await EmailTemplateRepository.create({ ...fields, tenantId, updatedBy: auth.user.id || null });
  } catch (error) {
    if (isUniqueViolation(error)) throw ErrorResponses.conflict(`A template with the slug "${fields.slug}" already exists`);
    throw error;
  }
}

export interface RenderedForSend {
  subject: string;
  html: string;
  text: string;
  template: { id: string; slug: string; version: number };
}

export const TemplateService = {
  async list(auth: AuthContext): Promise<TemplateModel["template"][]> {
    const tenant = requireTemplateReader(auth);
    return (await EmailTemplateRepository.list(tenant.id)).map(toTemplateResponse);
  },

  async get(auth: AuthContext, ref: string): Promise<TemplateModel["template"]> {
    const tenant = requireTemplateReader(auth);
    const row = await EmailTemplateRepository.find(tenant.id, ref);
    if (!row) throw ErrorResponses.notFound("Template");
    return toTemplateResponse(row);
  },

  async create(auth: AuthContext, input: TemplateModel["createBody"]): Promise<TemplateModel["template"]> {
    const tenant = requireTemplateWriter(auth);
    const fields: EmailTemplateFields = {
      folderId: await checkFolder(tenant.id, input.folderId),
      slug: input.slug,
      name: input.name,
      description: input.description || null,
      subject: input.subject,
      html: input.html,
      text: input.text?.trim() ? input.text : null,
      variables: input.variables,
    };
    assertValid(fields);
    const row = await insert(auth, tenant.id, fields);
    await audit(auth, tenant.id, "created", { templateId: row.id, slug: row.slug });
    return toTemplateResponse(row);
  },

  async update(auth: AuthContext, id: string, input: TemplateModel["updateBody"]): Promise<TemplateModel["template"]> {
    const tenant = requireTemplateWriter(auth);
    const current = await EmailTemplateRepository.find(tenant.id, id);
    if (!current) throw ErrorResponses.notFound("Template");
    const folderId = input.folderId !== undefined ? await checkFolder(tenant.id, input.folderId) : undefined;
    const contentChanged = Object.entries(input).some(([key, value]) => key !== "folderId" && value !== undefined);
    if (!contentChanged) {
      // Only a move (or nothing): the content, version and updatedAt stay.
      if (folderId === undefined || folderId === current.folderId) return toTemplateResponse(current);
      const moved = await EmailTemplateRepository.move(tenant.id, current.id, folderId);
      if (!moved) throw ErrorResponses.notFound("Template");
      await audit(auth, tenant.id, "moved", { templateId: moved.id, folderId });
      return toTemplateResponse(moved);
    }
    const patch: Partial<EmailTemplateFields> = {
      ...(folderId !== undefined ? { folderId } : {}),
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description || null } : {}),
      ...(input.subject !== undefined ? { subject: input.subject } : {}),
      ...(input.html !== undefined ? { html: input.html } : {}),
      ...(input.text !== undefined ? { text: input.text?.trim() ? input.text : null } : {}),
      ...(input.variables !== undefined ? { variables: input.variables } : {}),
    };
    assertValid({
      subject: patch.subject ?? current.subject,
      html: patch.html ?? current.html,
      text: patch.text !== undefined ? patch.text : current.text,
      variables: patch.variables ?? current.variables,
    });
    let row: DbEmailTemplate | null;
    try {
      row = await EmailTemplateRepository.update(tenant.id, current.id, patch, auth.user.id || null);
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`A template with the slug "${input.slug}" already exists`);
      throw error;
    }
    if (!row) throw ErrorResponses.notFound("Template");
    await audit(auth, tenant.id, "updated", { templateId: row.id, version: row.version, fields: Object.keys(patch) });
    return toTemplateResponse(row);
  },

  async remove(auth: AuthContext, id: string): Promise<void> {
    const tenant = requireTemplateWriter(auth);
    const row = await EmailTemplateRepository.find(tenant.id, id);
    if (!row) throw ErrorResponses.notFound("Template");
    await EmailTemplateRepository.remove(tenant.id, row.id);
    await audit(auth, tenant.id, "deleted", { templateId: row.id, slug: row.slug });
  },

  async duplicate(auth: AuthContext, id: string): Promise<TemplateModel["template"]> {
    const tenant = requireTemplateWriter(auth);
    const source = await EmailTemplateRepository.find(tenant.id, id);
    if (!source) throw ErrorResponses.notFound("Template");
    const row = await insert(auth, tenant.id, {
      folderId: source.folderId ?? null,
      slug: await freeSlug(tenant.id, `${source.slug}-copy`),
      name: `${source.name} (copy)`.slice(0, 200),
      description: source.description,
      subject: source.subject,
      html: source.html,
      text: source.text,
      variables: source.variables,
    });
    await audit(auth, tenant.id, "duplicated", { templateId: row.id, sourceId: source.id });
    return toTemplateResponse(row);
  },

  /** Render a stored template. 422 when required variables are missing, unless `strict` is false. */
  async render(auth: AuthContext, ref: string, input: TemplateModel["renderBody"]): Promise<TemplateModel["rendered"]> {
    const tenant = requireTemplateReader(auth);
    const row = await EmailTemplateRepository.find(tenant.id, ref);
    if (!row) throw ErrorResponses.notFound("Template");
    const rendered = renderOrFail(row, input.variables, { tenantName: tenant.name, to: input.to });
    if (input.strict && rendered.missing.length) throw missingError(rendered.missing);
    return rendered;
  },

  /** Render unsaved content (the dashboard editor's preview). Never 422: missing variables are listed. */
  preview(auth: AuthContext, input: TemplateModel["previewBody"]): TemplateModel["rendered"] {
    const tenant = requireTemplateReader(auth);
    const content: TemplateContent = {
      subject: input.subject,
      html: input.html,
      text: input.text ?? null,
      variables: input.variables,
    };
    assertValid(content);
    return renderOrFail(content, input.values ?? sampleValues(input.variables), { tenantName: tenant.name, to: input.to });
  },

  library(auth: AuthContext): TemplateModel["libraryTemplate"][] {
    requireTemplateReader(auth);
    return TEMPLATE_LIBRARY;
  },

  /** Copy a library template into the tenant. A taken slug gets a -2, -3... suffix. */
  async copyFromLibrary(auth: AuthContext, key: string): Promise<TemplateModel["template"]> {
    const tenant = requireTemplateWriter(auth);
    const source = libraryTemplate(key);
    if (!source) throw ErrorResponses.notFound("Library template");
    const row = await insert(auth, tenant.id, {
      folderId: null,
      slug: await freeSlug(tenant.id, source.key),
      name: source.name,
      description: source.description,
      subject: source.subject,
      html: source.html,
      text: source.text,
      variables: source.variables,
    });
    await audit(auth, tenant.id, "copied_from_library", { templateId: row.id, key });
    return toTemplateResponse(row);
  },

  /**
   * Render a template for sending: looks it up in the tenant by id or slug
   * and fails with 404, or 422 when required variables are missing. The
   * caller has already checked that it may send.
   */
  async renderForSend(
    tenant: { id: string; name: string },
    ref: string,
    values: Record<string, unknown>,
    to: string,
  ): Promise<RenderedForSend> {
    const row = await EmailTemplateRepository.find(tenant.id, ref);
    if (!row) throw ErrorResponses.notFound(`Template "${ref}"`);
    const rendered = renderOrFail(row, values, { tenantName: tenant.name, to });
    if (rendered.missing.length) throw missingError(rendered.missing);
    if (!rendered.subject) throw ErrorResponses.validationError("The rendered subject is empty");
    return {
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      template: { id: row.id, slug: row.slug, version: row.version },
    };
  },
};

/** Folders that group templates. Same access rules as templates. */
export const TemplateFolderService = {
  async list(auth: AuthContext): Promise<TemplateModel["folder"][]> {
    const tenant = requireTemplateReader(auth);
    return (await EmailTemplateFolderRepository.list(tenant.id)).map(toFolderResponse);
  },

  async create(auth: AuthContext, input: TemplateModel["folderBody"]): Promise<TemplateModel["folder"]> {
    const tenant = requireTemplateWriter(auth);
    if ((await EmailTemplateFolderRepository.count(tenant.id)) >= MAX_TEMPLATE_FOLDERS) {
      throw ErrorResponses.conflict(`A tenant can have at most ${MAX_TEMPLATE_FOLDERS} template folders`);
    }
    try {
      const row = await EmailTemplateFolderRepository.create(tenant.id, input.name);
      await audit(auth, tenant.id, "folder_created", { folderId: row.id });
      return toFolderResponse({ ...row, templateCount: 0 });
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`A folder named "${input.name}" already exists`);
      throw error;
    }
  },

  async rename(auth: AuthContext, id: string, input: TemplateModel["folderBody"]): Promise<TemplateModel["folder"]> {
    const tenant = requireTemplateWriter(auth);
    const current = await EmailTemplateFolderRepository.find(tenant.id, id);
    if (!current) throw ErrorResponses.notFound("Folder");
    try {
      const row = await EmailTemplateFolderRepository.rename(tenant.id, current.id, input.name);
      if (!row) throw ErrorResponses.notFound("Folder");
      await audit(auth, tenant.id, "folder_renamed", { folderId: row.id });
      const counted = (await EmailTemplateFolderRepository.list(tenant.id)).find((folder) => folder.id === row.id);
      return toFolderResponse({ ...row, templateCount: counted?.templateCount ?? 0 });
    } catch (error) {
      if (isUniqueViolation(error)) throw ErrorResponses.conflict(`A folder named "${input.name}" already exists`);
      throw error;
    }
  },

  /** Deletes the folder. Its templates are kept and moved out of any folder. */
  async remove(auth: AuthContext, id: string): Promise<void> {
    const tenant = requireTemplateWriter(auth);
    const current = await EmailTemplateFolderRepository.find(tenant.id, id);
    if (!current) throw ErrorResponses.notFound("Folder");
    await EmailTemplateFolderRepository.remove(tenant.id, current.id);
    await audit(auth, tenant.id, "folder_deleted", { folderId: current.id });
  },
};

export function missingError(missing: string[]) {
  return ErrorResponses.unprocessable(`Missing required template variables: ${missing.join(", ")}`, missing);
}

