import { z } from "zod";
import { byteLength, TEMPLATE_LIMITS } from "./render";

/** Slugs that would collide with fixed routes under /api/templates. */
export const RESERVED_TEMPLATE_SLUGS = new Set(["library", "preview"]);

export const TemplateSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use 1 to 64 lowercase letters, digits and dashes, starting with a letter or digit")
  .refine((value) => !RESERVED_TEMPLATE_SLUGS.has(value), "This slug is reserved");

const kb = (bytes: number) => `${bytes / 1024} KB`;

const SubjectSchema = z.string().trim().min(1).max(TEMPLATE_LIMITS.subjectChars);
const HtmlSchema = z
  .string()
  .min(1)
  .refine((value) => byteLength(value) <= TEMPLATE_LIMITS.htmlBytes, `HTML is larger than ${kb(TEMPLATE_LIMITS.htmlBytes)}`);
const TextSchema = z
  .string()
  .refine((value) => byteLength(value) <= TEMPLATE_LIMITS.textBytes, `Text is larger than ${kb(TEMPLATE_LIMITS.textBytes)}`)
  .nullable();

export const TemplateVariableSchema = z
  .object({
    name: z.string().trim().min(1).max(128),
    description: z.string().max(500).optional(),
    required: z.boolean().default(false),
    sample: z.string().max(10_000).optional(),
  })
  .strict();

const VariablesSchema = z
  .array(TemplateVariableSchema)
  .max(TEMPLATE_LIMITS.variables)
  .refine(
    (value) => byteLength(JSON.stringify(value)) <= TEMPLATE_LIMITS.valuesBytes,
    `Variables are larger than ${kb(TEMPLATE_LIMITS.valuesBytes)}`,
  );

/** Values for a render or a send: a JSON object of at most 64 KB. */
export const TemplateValuesSchema = z
  .record(z.string(), z.unknown())
  .refine(
    (value) => byteLength(JSON.stringify(value)) <= TEMPLATE_LIMITS.valuesBytes,
    `Variables are larger than ${kb(TEMPLATE_LIMITS.valuesBytes)}`,
  );

/** `template` in a send request: id or slug, plus the values. */
export const TemplateRefSchema = z
  .object({
    id: z.string().trim().min(1).max(128).describe("Template id or slug"),
    variables: TemplateValuesSchema.optional(),
  })
  .strict();

const FolderIdSchema = z.string().uuid("Use a folder id").nullable();

const FolderNameSchema = z.string().trim().min(1).max(100);

const FolderSchema = z.object({
  id: z.string(),
  name: z.string(),
  templateCount: z.number(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

const TemplateSchema = z.object({
  id: z.string(),
  /** Null when the template is in no folder. */
  folderId: z.string().nullable(),
  slug: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  subject: z.string(),
  html: z.string(),
  text: z.string().nullable(),
  variables: z.array(TemplateVariableSchema),
  version: z.number(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  updatedBy: z.string().nullable(),
});

const LibraryTemplateSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  variables: z.array(TemplateVariableSchema),
});

const RenderedSchema = z.object({
  subject: z.string(),
  html: z.string(),
  text: z.string(),
  /** Required variables that were missing or empty. */
  missing: z.array(z.string()),
});

export const TemplateModel = {
  template: TemplateSchema,
  listResponse: z.object({ templates: z.array(TemplateSchema) }),
  createBody: z
    .object({
      folderId: FolderIdSchema.optional(),
      slug: TemplateSlugSchema,
      name: z.string().trim().min(1).max(200),
      description: z.string().trim().max(1000).nullable().optional(),
      subject: SubjectSchema,
      html: HtmlSchema,
      text: TextSchema.optional(),
      variables: VariablesSchema.default([]),
    })
    .strict(),
  updateBody: z
    .object({
      /** Moving alone keeps the version and updatedAt. */
      folderId: FolderIdSchema.optional(),
      slug: TemplateSlugSchema.optional(),
      name: z.string().trim().min(1).max(200).optional(),
      description: z.string().trim().max(1000).nullable().optional(),
      subject: SubjectSchema.optional(),
      html: HtmlSchema.optional(),
      text: TextSchema.optional(),
      variables: VariablesSchema.optional(),
    })
    .strict(),
  idParams: z.object({ id: z.string().min(1).max(128) }),
  keyParams: z.object({ key: z.string().min(1).max(64) }),
  renderBody: z
    .object({
      variables: TemplateValuesSchema.default({}),
      /** Recipient for `{{ email.to }}`; empty when left out. */
      to: z.string().max(4096).optional(),
      /** false: answer 200 and list missing required variables instead of failing with 422. */
      strict: z.boolean().default(true),
    })
    .strict(),
  previewBody: z
    .object({
      subject: SubjectSchema,
      html: HtmlSchema,
      text: TextSchema.optional(),
      variables: VariablesSchema.default([]),
      /** Values to render with; the declared samples when left out. */
      values: TemplateValuesSchema.optional(),
      to: z.string().max(4096).optional(),
    })
    .strict(),
  rendered: RenderedSchema,
  libraryResponse: z.object({ templates: z.array(LibraryTemplateSchema) }),
  deletedResponse: z.object({ deleted: z.literal(true) }),
  folder: FolderSchema,
  folderListResponse: z.object({ folders: z.array(FolderSchema) }),
  folderBody: z.object({ name: FolderNameSchema }).strict(),
  folderParams: z.object({ id: z.string().min(1).max(128) }),
};

export type TemplateModel = {
  template: z.infer<typeof TemplateModel.template>;
  createBody: z.infer<typeof TemplateModel.createBody>;
  updateBody: z.infer<typeof TemplateModel.updateBody>;
  renderBody: z.infer<typeof TemplateModel.renderBody>;
  previewBody: z.infer<typeof TemplateModel.previewBody>;
  rendered: z.infer<typeof TemplateModel.rendered>;
  libraryTemplate: z.infer<typeof LibraryTemplateSchema>;
  folder: z.infer<typeof FolderSchema>;
  folderBody: z.infer<typeof TemplateModel.folderBody>;
};

export type TemplateRef = z.infer<typeof TemplateRefSchema>;
