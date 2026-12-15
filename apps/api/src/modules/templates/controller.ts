import { Elysia } from "elysia";
import { authHub } from "../../middleware";
import { ErrorModel } from "../../libs/errors";
import { TemplateModel } from "./schema";
import { TemplateFolderService, TemplateService } from "./service";

const errors = {
  400: ErrorModel.badRequest,
  401: ErrorModel.unauthorized,
  403: ErrorModel.forbidden,
  404: ErrorModel.notFound,
  409: ErrorModel.conflict,
  429: ErrorModel.badRequest,
  500: ErrorModel.internal,
  503: ErrorModel.serviceUnavailable,
};

const tags = ["Email templates"];

/**
 * Reusable email templates with `{{ variables }}`. Reading and rendering:
 * tenant members, or keys with `user` or `emails:send`. Changing: the `user`
 * scope and a tenant admin. Static paths (library, preview) are matched
 * before `:idOrSlug`, and those slugs are reserved.
 */
export const templateController = new Elysia({ prefix: "/templates" })
  .use(authHub)
  .get(
    "/",
    async ({ auth }) => ({ templates: await TemplateService.list(auth) }),
    {
      auth: true,
      response: { 200: TemplateModel.listResponse, ...errors },
      detail: { tags, summary: "List the tenant's email templates" },
    },
  )
  .post(
    "/",
    ({ auth, body }) => TemplateService.create(auth, body),
    {
      auth: true,
      body: TemplateModel.createBody,
      response: { 200: TemplateModel.template, ...errors },
      detail: { tags, summary: "Create an email template (tenant admin)" },
    },
  )
  .get(
    "/library",
    ({ auth }) => ({ templates: TemplateService.library(auth) }),
    {
      auth: true,
      response: { 200: TemplateModel.libraryResponse, ...errors },
      detail: {
        tags,
        summary: "Starter templates",
        description: "Built-in templates that are not stored. Copy one into the tenant to use and edit it.",
      },
    },
  )
  .post(
    "/library/:key",
    ({ auth, params }) => TemplateService.copyFromLibrary(auth, params.key),
    {
      auth: true,
      params: TemplateModel.keyParams,
      response: { 200: TemplateModel.template, ...errors },
      detail: {
        tags,
        summary: "Copy a starter template into the tenant (tenant admin)",
        description: "The slug is the library key; when it is taken, -2, -3 and so on is added.",
      },
    },
  )
  .post(
    "/preview",
    ({ auth, body }) => TemplateService.preview(auth, body),
    {
      auth: true,
      body: TemplateModel.previewBody,
      response: { 200: TemplateModel.rendered, ...errors },
      detail: {
        tags,
        summary: "Render unsaved template content",
        description:
          "Renders subject, HTML and text without storing anything. Uses the declared samples when `values` is left out. Missing required variables are listed in `missing`, never a 422.",
      },
    },
  )
  .get(
    "/:id",
    ({ auth, params }) => TemplateService.get(auth, params.id),
    {
      auth: true,
      params: TemplateModel.idParams,
      response: { 200: TemplateModel.template, ...errors },
      detail: { tags, summary: "Get an email template by id or slug" },
    },
  )
  .patch(
    "/:id",
    ({ auth, params, body }) => TemplateService.update(auth, params.id, body),
    {
      auth: true,
      params: TemplateModel.idParams,
      body: TemplateModel.updateBody,
      response: { 200: TemplateModel.template, ...errors },
      detail: {
        tags,
        summary: "Update an email template (tenant admin)",
        description: "Every update increments `version`. Emails already queued keep the content they were rendered with.",
      },
    },
  )
  .delete(
    "/:id",
    async ({ auth, params }) => {
      await TemplateService.remove(auth, params.id);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: TemplateModel.idParams,
      response: { 200: TemplateModel.deletedResponse, ...errors },
      detail: { tags, summary: "Delete an email template (tenant admin)" },
    },
  )
  .post(
    "/:id/duplicate",
    ({ auth, params }) => TemplateService.duplicate(auth, params.id),
    {
      auth: true,
      params: TemplateModel.idParams,
      response: { 200: TemplateModel.template, ...errors },
      detail: { tags, summary: "Copy an email template under a new slug (tenant admin)" },
    },
  )
  .post(
    "/:id/render",
    ({ auth, params, body }) => TemplateService.render(auth, params.id, body),
    {
      auth: true,
      params: TemplateModel.idParams,
      body: TemplateModel.renderBody,
      response: { 200: TemplateModel.rendered, 422: ErrorModel.unprocessable, ...errors },
      detail: {
        tags,
        summary: "Render a stored template with variables",
        description:
          "Answers 422 with `missing` when required variables are missing or empty. Send `strict: false` to get 200 with `missing` filled instead.",
      },
    },
  );

const folderTags = ["Email templates"];

/**
 * Folders that group email templates, one level deep. Reading: like
 * templates. Changing: the `user` scope and a tenant admin. Deleting a folder
 * keeps its templates and moves them out of any folder. Move a template with
 * `PATCH /templates/:id` and `folderId`.
 */
export const templateFolderController = new Elysia({ prefix: "/template-folders" })
  .use(authHub)
  .get(
    "/",
    async ({ auth }) => ({ folders: await TemplateFolderService.list(auth) }),
    {
      auth: true,
      response: { 200: TemplateModel.folderListResponse, ...errors },
      detail: { tags: folderTags, summary: "List template folders with their template counts" },
    },
  )
  .post(
    "/",
    ({ auth, body }) => TemplateFolderService.create(auth, body),
    {
      auth: true,
      body: TemplateModel.folderBody,
      response: { 200: TemplateModel.folder, ...errors },
      detail: { tags: folderTags, summary: "Create a template folder (tenant admin)" },
    },
  )
  .patch(
    "/:id",
    ({ auth, params, body }) => TemplateFolderService.rename(auth, params.id, body),
    {
      auth: true,
      params: TemplateModel.folderParams,
      body: TemplateModel.folderBody,
      response: { 200: TemplateModel.folder, ...errors },
      detail: { tags: folderTags, summary: "Rename a template folder (tenant admin)" },
    },
  )
  .delete(
    "/:id",
    async ({ auth, params }) => {
      await TemplateFolderService.remove(auth, params.id);
      return { deleted: true as const };
    },
    {
      auth: true,
      params: TemplateModel.folderParams,
      response: { 200: TemplateModel.deletedResponse, ...errors },
      detail: {
        tags: folderTags,
        summary: "Delete a template folder (tenant admin)",
        description: "Templates in the folder are kept and moved out of any folder.",
      },
    },
  );
