import { useEffect, useId, useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  CheckIcon,
  CopyIcon,
  EyeIcon,
  PencilIcon,
  PlusIcon,
  SendIcon,
  Trash2Icon,
  WandSparklesIcon,
  XIcon,
} from "lucide-react";

import type {
  ApiClient,
  AuthSession,
  EmailTemplate,
  EmailTemplateInput,
  LibraryTemplate,
  TemplatePreviewInput,
  TemplateVariable,
  TenantProviderTestResult,
} from "../api";
import { defaultApiBase } from "../config";
import { FormField, FormModal, FormRow, ResourceTable, SectionCard, useConfirm } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  AUTOMATIC_VARIABLES,
  TEMPLATE_SLUG_PATTERN,
  sampleValues,
  slugFromName,
  templateCurl,
  undeclaredVariables,
} from "@/lib/email-templates";
import { cn } from "@/lib/utils";
import { ErrorLine, canUseScope, errorMessage, isTenantAdmin } from "./ai-page";
import { ProviderTestResult, isEmailAddress, providerOptionLabel, useRefreshEmailEvents } from "./provider-test";

/** How long the editor waits after the last keystroke before it renders a preview. */
export const PREVIEW_DEBOUNCE_MS = 400;

/** "Send through" value for normal routing through the queue. */
const AUTOMATIC = "auto";

type Draft = {
  slug: string;
  name: string;
  description: string;
  subject: string;
  html: string;
  text: string;
  variables: TemplateVariable[];
};

const BLANK_HTML = `<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:0;background-color:#f4f4f5;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
<tr>
<td align="center" style="padding:32px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#ffffff;border-radius:8px;">
<tr>
<td style="padding:32px;font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:24px;color:#27272a;">
<p style="margin:0 0 16px 0;">Hi {{ name }},</p>
<p style="margin:0;">Write your message here.</p>
</td>
</tr>
</table>
</td>
</tr>
</table>
</body>
</html>
`;

function blankDraft(): Draft {
  return {
    slug: "",
    name: "",
    description: "",
    subject: "Hello {{ name }}",
    html: BLANK_HTML,
    text: "",
    variables: [{ name: "name", required: true, sample: "Ada" }],
  };
}

function draftFrom(template: EmailTemplate): Draft {
  return {
    slug: template.slug,
    name: template.name,
    description: template.description ?? "",
    subject: template.subject,
    html: template.html,
    text: template.text ?? "",
    variables: template.variables.map((variable) => ({ ...variable })),
  };
}

/** Declared variables with a name, trimmed; empty optional fields left out. */
function cleanVariables(variables: TemplateVariable[]): TemplateVariable[] {
  return variables
    .filter((variable) => variable.name.trim())
    .map((variable) => ({
      name: variable.name.trim(),
      required: variable.required,
      ...(variable.description?.trim() ? { description: variable.description.trim() } : {}),
      ...(variable.sample !== undefined && variable.sample !== "" ? { sample: variable.sample } : {}),
    }));
}

function toInput(draft: Draft): EmailTemplateInput {
  return {
    slug: draft.slug.trim(),
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    subject: draft.subject,
    html: draft.html,
    text: draft.text.trim() ? draft.text : null,
    variables: cleanVariables(draft.variables),
  };
}

function useDebounced<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}

function parseVariables(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text || "{}");
  } catch (error) {
    throw new Error(`Variables are not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Variables must be a JSON object");
  return value as Record<string, unknown>;
}

const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });

function CodeBlock({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative min-w-0 rounded-lg border bg-muted/30">
      <pre className="overflow-x-auto p-3 pr-11 font-mono text-xs leading-relaxed whitespace-pre">{value}</pre>
      <div className="absolute top-1.5 right-1.5">
        <Button
          aria-label={label}
          onPress={() => {
            void navigator.clipboard?.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1200);
            });
          }}
          size="icon-sm"
          type="button"
          variant="ghost"
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- variables

function VariablesEditor({
  variables,
  readOnly,
  onChange,
}: {
  variables: TemplateVariable[];
  readOnly: boolean;
  onChange: (variables: TemplateVariable[]) => void;
}) {
  const update = (index: number, patch: Partial<TemplateVariable>) =>
    onChange(variables.map((variable, i) => (i === index ? { ...variable, ...patch } : variable)));

  return (
    <div className="@container/vars grid gap-2">
      {variables.length === 0 ? (
        <p className="text-xs text-dim">No variables declared. Add one for each {"{{ name }}"} the template uses.</p>
      ) : null}
      {variables.map((variable, index) => (
        <div
          className="grid gap-2 rounded-lg border border-line p-2 @2xl/vars:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto_auto] @2xl/vars:items-center @2xl/vars:border-0 @2xl/vars:p-0"
          // Rows have no stable id; the index is the identity while editing.
          key={index}
        >
          <Input
            aria-label={`Variable ${index + 1} name`}
            className="font-mono text-xs"
            disabled={readOnly}
            onChange={(event) => update(index, { name: event.target.value })}
            placeholder="name or user.first_name"
            value={variable.name}
          />
          <Input
            aria-label={`Variable ${index + 1} sample`}
            disabled={readOnly}
            onChange={(event) => update(index, { sample: event.target.value })}
            placeholder="Sample value"
            value={variable.sample ?? ""}
          />
          <Input
            aria-label={`Variable ${index + 1} description`}
            disabled={readOnly}
            onChange={(event) => update(index, { description: event.target.value })}
            placeholder="Description (optional)"
            value={variable.description ?? ""}
          />
          <div className="flex items-center gap-2 text-sm">
            <Checkbox
              aria-label={`Variable ${index + 1} required`}
              checked={variable.required}
              disabled={readOnly}
              onCheckedChange={(required) => update(index, { required })}
            />
            <span>Required</span>
          </div>
          {readOnly ? null : (
            <Button
              aria-label={`Remove variable ${index + 1}`}
              onPress={() => onChange(variables.filter((_, i) => i !== index))}
              size="icon-sm"
              type="button"
              variant="ghost"
            >
              <XIcon />
            </Button>
          )}
        </div>
      ))}
      {readOnly ? null : (
        <div>
          <Button
            onPress={() => onChange([...variables, { name: "", required: false, sample: "" }])}
            size="sm"
            type="button"
            variant="outline"
          >
            <PlusIcon className="size-4" /> Add variable
          </Button>
        </div>
      )}
    </div>
  );
}

// --------------------------------------------------------------- preview

function PreviewPanel({
  client,
  cacheKey,
  input,
}: {
  client: ApiClient;
  cacheKey: string;
  input: TemplatePreviewInput;
}) {
  const [width, setWidth] = useState("desktop");
  const [view, setView] = useState("html");
  const debounced = useDebounced(input, PREVIEW_DEBOUNCE_MS);
  const ready = Boolean(debounced.subject.trim() && debounced.html.trim());
  const preview = useQuery({
    queryKey: ["templates", cacheKey, "preview", debounced],
    queryFn: ({ signal }) => client.previewEmailTemplate(debounced, signal),
    enabled: ready,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const rendered = preview.data;

  return (
    <div className="grid min-w-0 content-start gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-medium">Preview</div>
        <div className="flex flex-wrap gap-2">
          <ToggleGroup aria-label="Preview width" onValueChange={setWidth} value={width}>
            <ToggleGroupItem value="desktop">Desktop</ToggleGroupItem>
            <ToggleGroupItem value="mobile">Mobile</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup aria-label="Preview format" onValueChange={setView} value={view}>
            <ToggleGroupItem value="html">HTML</ToggleGroupItem>
            <ToggleGroupItem value="text">Text</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </div>
      <p className="text-xs text-dim">
        Rendered by the API with the sample values. {preview.isFetching ? "Updating..." : null}
      </p>
      {!ready ? (
        <Alert>
          <AlertDescription>Add a subject and HTML to see the preview.</AlertDescription>
        </Alert>
      ) : null}
      {preview.error ? (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(preview.error)}</AlertDescription>
        </Alert>
      ) : null}
      {rendered?.missing.length ? (
        <Alert variant="destructive">
          <AlertDescription>
            Missing required variables: {rendered.missing.join(", ")}. Give them a sample to preview, and send them
            when you use this template.
          </AlertDescription>
        </Alert>
      ) : null}
      {rendered ? (
        <div className="grid gap-2">
          <div className="min-w-0 rounded-lg border border-line px-3 py-2 text-sm">
            <span className="text-dim">Subject: </span>
            <span className="break-words" data-testid="preview-subject">
              {rendered.subject}
            </span>
          </div>
          <div
            className={cn("mx-auto w-full overflow-hidden rounded-lg border border-line bg-white", width === "mobile" && "max-w-[375px]")}
          >
            {view === "html" ? (
              <iframe
                className="block h-[560px] w-full border-0 bg-white"
                // No scripts, forms or same-origin access: the HTML can only be shown.
                sandbox=""
                srcDoc={rendered.html}
                title="Email preview"
              />
            ) : (
              <pre className="h-[560px] overflow-auto p-4 font-mono text-xs whitespace-pre-wrap text-zinc-900">
                {rendered.text}
              </pre>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------- editor

function TemplateEditor({
  client,
  cacheKey,
  session,
  template,
  canManage,
  canSend,
  onBack,
  onSaved,
  onSendTest,
}: {
  client: ApiClient;
  cacheKey: string;
  session: AuthSession;
  template: EmailTemplate | null;
  canManage: boolean;
  canSend: boolean;
  onBack: () => void;
  onSaved: (template: EmailTemplate) => void;
  onSendTest: (template: EmailTemplate) => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>(() => (template ? draftFrom(template) : blankDraft()));
  const [slugTouched, setSlugTouched] = useState(Boolean(template));
  const readOnly = !canManage;

  // A different template (or a saved one) resets the form.
  useEffect(() => {
    setDraft(template ? draftFrom(template) : blankDraft());
    setSlugTouched(Boolean(template));
  }, [template]);

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((current) => ({ ...current, [key]: value }));

  const variables = useMemo(() => cleanVariables(draft.variables), [draft.variables]);
  const previewInput = useMemo<TemplatePreviewInput>(
    () => ({
      subject: draft.subject,
      html: draft.html,
      text: draft.text.trim() ? draft.text : null,
      variables,
      to: session.user.email,
    }),
    [draft.subject, draft.html, draft.text, variables, session.user.email],
  );
  const undeclared = useMemo(
    () => undeclaredVariables([draft.subject, draft.html, draft.text], draft.variables),
    [draft.subject, draft.html, draft.text, draft.variables],
  );

  const save = useMutation({
    mutationFn: () => (template ? client.updateEmailTemplate(template.id, toInput(draft)) : client.createEmailTemplate(toInput(draft))),
    onSuccess: async (saved) => {
      await queryClient.invalidateQueries({ queryKey: ["templates", cacheKey, "list"] });
      onSaved(saved);
    },
  });
  const generateText = useMutation({
    mutationFn: () => client.previewEmailTemplate({ ...previewInput, text: null }),
    onSuccess: (rendered) => set("text", rendered.text),
  });

  const slugValid = TEMPLATE_SLUG_PATTERN.test(draft.slug.trim());
  const canSave = canManage && Boolean(draft.name.trim()) && slugValid && Boolean(draft.subject.trim()) && Boolean(draft.html.trim());
  const snippetSlug = draft.slug.trim() || "<slug>";

  return (
    <SectionCard
      action={
        <>
          <Button onPress={onBack} size="sm" type="button" variant="outline">
            <ArrowLeftIcon className="size-4" /> All templates
          </Button>
          {template && canSend ? (
            <Button onPress={() => onSendTest(template)} size="sm" type="button" variant="outline">
              <SendIcon className="size-4" /> Send test
            </Button>
          ) : null}
        </>
      }
      description={
        template
          ? `Slug ${template.slug}, version ${template.version}. Saving makes a new version; emails already queued keep their content.`
          : "Write the subject and HTML with {{ variables }}, declare them below, and check the preview."
      }
      title={template ? (readOnly ? template.name : `Edit ${template.name}`) : "New template"}
    >
      <form
        className="@container/editor grid gap-6"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave && !save.isPending) save.mutate();
        }}
      >
        {readOnly ? (
          <Alert>
            <AlertDescription>Only tenant admins can edit templates. You can view and preview them.</AlertDescription>
          </Alert>
        ) : null}
        <div className="grid gap-6 @5xl/editor:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div className="grid min-w-0 content-start gap-4">
            <FormRow>
              <FormField htmlFor={`${id}-name`} label="Name" required>
                <Input
                  disabled={readOnly}
                  id={`${id}-name`}
                  onChange={(event) => {
                    const name = event.target.value;
                    setDraft((current) => ({ ...current, name, ...(slugTouched ? {} : { slug: slugFromName(name) }) }));
                  }}
                  value={draft.name}
                />
              </FormField>
              <FormField
                error={draft.slug && !slugValid ? "Use lowercase letters, digits and dashes (up to 64)." : null}
                hint="Used to send it: template.id in the API."
                htmlFor={`${id}-slug`}
                label="Slug"
                required
              >
                <Input
                  className="font-mono text-xs"
                  disabled={readOnly}
                  id={`${id}-slug`}
                  onChange={(event) => {
                    setSlugTouched(true);
                    set("slug", event.target.value);
                  }}
                  value={draft.slug}
                />
              </FormField>
            </FormRow>
            <FormField hint="Optional." htmlFor={`${id}-description`} label="Description">
              <Input
                disabled={readOnly}
                id={`${id}-description`}
                onChange={(event) => set("description", event.target.value)}
                value={draft.description}
              />
            </FormField>
            <FormField htmlFor={`${id}-subject`} label="Subject" required>
              <Input
                disabled={readOnly}
                id={`${id}-subject`}
                maxLength={300}
                onChange={(event) => set("subject", event.target.value)}
                value={draft.subject}
              />
            </FormField>
            <FormField
              hint={
                <>
                  {"{{ name }}"} is escaped. {"{{{ name }}}"} inserts HTML as is: only for values you built yourself.
                  Always available: {AUTOMATIC_VARIABLES.join(", ")}.
                </>
              }
              htmlFor={`${id}-html`}
              label="HTML"
              required
            >
              <Textarea
                className="min-h-72 font-mono text-xs"
                disabled={readOnly}
                id={`${id}-html`}
                onChange={(event) => set("html", event.target.value)}
                rows={18}
                spellCheck={false}
                value={draft.html}
              />
            </FormField>
            <FormField hint="Optional. When empty, a text version is made from the HTML." htmlFor={`${id}-text`} label="Plain text">
              <Textarea
                className="font-mono text-xs"
                disabled={readOnly}
                id={`${id}-text`}
                onChange={(event) => set("text", event.target.value)}
                rows={6}
                spellCheck={false}
                value={draft.text}
              />
            </FormField>
            {readOnly ? null : (
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  isDisabled={!draft.subject.trim() || !draft.html.trim()}
                  loading={generateText.isPending}
                  onPress={() => generateText.mutate()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <WandSparklesIcon className="size-4" /> Generate from HTML
                </Button>
                <ErrorLine error={generateText.error} />
              </div>
            )}
            <div className="grid gap-2">
              <div className="text-sm font-medium">Variables</div>
              <VariablesEditor
                onChange={(next) => set("variables", next)}
                readOnly={readOnly}
                variables={draft.variables}
              />
              {undeclared.length && !readOnly ? (
                <Alert>
                  <AlertDescription className="flex flex-wrap items-center gap-2">
                    <span>Used but not declared: {undeclared.join(", ")}.</span>
                    <Button
                      onPress={() =>
                        set("variables", [
                          ...draft.variables,
                          ...undeclared.map((name) => ({ name, required: false, sample: "" })),
                        ])
                      }
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      Declare them
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : null}
            </div>
          </div>
          <PreviewPanel cacheKey={cacheKey} client={client} input={previewInput} />
        </div>
        <div className="grid gap-2">
          <div className="text-sm font-medium">Send with this template</div>
          <p className="text-xs text-dim">
            Call <code className="font-mono">POST /api/emails</code> with an API key that has the emails:send scope. The
            values below are the samples.
          </p>
          <CodeBlock label="Copy the API call" value={templateCurl(defaultApiBase, snippetSlug, sampleValues(variables))} />
        </div>
        {save.error ? (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage(save.error)}</AlertDescription>
          </Alert>
        ) : null}
        {canManage ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button onPress={onBack} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={!canSave} loading={save.isPending} type="submit">
              {save.isPending ? "Saving..." : template ? "Save changes" : "Create template"}
            </Button>
          </div>
        ) : null}
      </form>
    </SectionCard>
  );
}

// ----------------------------------------------------------- new / test

function NewTemplateModal({
  client,
  cacheKey,
  open,
  onOpenChange,
  onBlank,
  onCopied,
}: {
  client: ApiClient;
  cacheKey: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBlank: () => void;
  onCopied: (template: EmailTemplate) => void;
}) {
  const queryClient = useQueryClient();
  const [start, setStart] = useState("library");
  const [key, setKey] = useState<string | null>(null);
  const library = useQuery({
    queryKey: ["templates", cacheKey, "library"],
    queryFn: () => client.templateLibrary(),
    enabled: open,
    staleTime: Infinity,
  });
  const copy = useMutation({
    mutationFn: (libraryKey: string) => client.copyLibraryTemplate(libraryKey),
    onSuccess: async (template) => {
      await queryClient.invalidateQueries({ queryKey: ["templates", cacheKey, "list"] });
      onCopied(template);
    },
  });

  const { reset } = copy;
  useEffect(() => {
    if (!open) return;
    setStart("library");
    setKey(null);
    reset();
  }, [open, reset]);

  const templates: LibraryTemplate[] = library.data?.templates ?? [];

  return (
    <FormModal
      canSubmit={start === "blank" || Boolean(key)}
      description="Start from a blank template or copy a starter template. Either way you can change everything."
      error={errorMessage(copy.error ?? library.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        if (start === "blank") onBlank();
        else if (key) copy.mutate(key);
      }}
      open={open}
      pending={copy.isPending}
      pendingLabel="Copying..."
      size="lg"
      submitLabel={start === "blank" ? "Start blank" : "Copy template"}
      title="New template"
    >
      <ToggleGroup aria-label="Start from" onValueChange={setStart} value={start}>
        <ToggleGroupItem value="library">From library</ToggleGroupItem>
        <ToggleGroupItem value="blank">Blank</ToggleGroupItem>
      </ToggleGroup>
      {start === "library" ? (
        <div aria-label="Starter templates" className="grid gap-2" role="group">
          {library.isLoading ? <p className="text-sm text-dim">Loading starter templates...</p> : null}
          {templates.map((item) => (
            <button
              aria-pressed={key === item.key}
              className={cn(
                "grid gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors",
                key === item.key ? "border-signal bg-muted/40" : "border-line hover:bg-muted/30",
              )}
              key={item.key}
              onClick={() => setKey(item.key)}
              type="button"
            >
              <span className="text-sm font-medium text-paper">{item.name}</span>
              <span className="text-xs text-dim">{item.description}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="text-sm text-dim">A simple layout with one variable, name. Nothing is saved until you create it.</p>
      )}
    </FormModal>
  );
}

function SendTestModal({
  client,
  cacheKey,
  session,
  template,
  canPickProvider,
  onOpenChange,
}: {
  client: ApiClient;
  cacheKey: string;
  session: AuthSession;
  template: EmailTemplate | null;
  canPickProvider: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const id = useId();
  const [to, setTo] = useState(session.user.email);
  const [via, setVia] = useState(AUTOMATIC);
  const [variables, setVariables] = useState("{}");
  const [queued, setQueued] = useState<string | null>(null);
  const [result, setResult] = useState<TenantProviderTestResult | null>(null);
  const refresh = useRefreshEmailEvents(cacheKey);
  const providers = useQuery({
    queryKey: ["tenant", cacheKey, "providers"],
    queryFn: () => client.tenantProviders(),
    enabled: canPickProvider && template !== null,
  });
  const send = useMutation({
    mutationFn: async (target: EmailTemplate) => {
      const values = parseVariables(variables);
      const recipient = to.trim();
      if (via === AUTOMATIC) {
        const response = await client.sendEmail({ to: recipient, template: { id: target.slug, variables: values } });
        return { kind: "queued" as const, id: response.id };
      }
      // One provider only: render here, then send the rendered content through it.
      const rendered = await client.renderEmailTemplate(target.id, { variables: values, to: recipient });
      const answer = await client.testTenantProvider(via, {
        to: recipient,
        subject: rendered.subject,
        html: rendered.html,
        ...(rendered.text ? { text: rendered.text } : {}),
      });
      return { kind: "provider" as const, answer };
    },
    onSuccess: async (outcome) => {
      if (outcome.kind === "queued") setQueued(outcome.id);
      else setResult(outcome.answer);
      await refresh();
    },
  });

  const { reset } = send;
  useEffect(() => {
    if (!template) return;
    setTo(session.user.email);
    setVia(AUTOMATIC);
    setVariables(JSON.stringify(sampleValues(template.variables), null, 2));
    setQueued(null);
    setResult(null);
    reset();
  }, [template, session.user.email, reset]);

  return (
    <FormModal
      canSubmit={isEmailAddress(to)}
      description="Sends one real email with this template. The variables start as the samples."
      error={errorMessage(send.error)}
      onOpenChange={onOpenChange}
      onSubmit={() => {
        setQueued(null);
        setResult(null);
        if (template) send.mutate(template);
      }}
      open={template !== null}
      pending={send.isPending}
      pendingLabel="Sending..."
      size="lg"
      submitLabel={queued || result ? "Send again" : "Send test"}
      title={template ? `Send a test of ${template.name}` : "Send a test"}
    >
      <FormField htmlFor={`${id}-to`} label="Recipient" required>
        <Input
          autoFocus
          id={`${id}-to`}
          onChange={(event) => setTo(event.target.value)}
          placeholder="name@example.com"
          type="email"
          value={to}
        />
      </FormField>
      {canPickProvider ? (
        <FormField
          hint={
            via === AUTOMATIC
              ? "Queued and routed like an email from your app: enabled providers in priority order."
              : "Sent right away through this provider only, even when it is disabled. Uses its default sender."
          }
          label="Send through"
        >
          <Select
            aria-label="Send through"
            onValueChange={setVia}
            options={[
              { value: AUTOMATIC, label: "Automatic (normal routing)" },
              ...(providers.data?.providers ?? []).map((provider) => ({
                value: provider.id,
                label: providerOptionLabel(provider),
              })),
            ]}
            value={via}
          />
        </FormField>
      ) : null}
      <FormField hint="A JSON object." htmlFor={`${id}-variables`} label="Variables">
        <Textarea
          className="font-mono text-xs"
          id={`${id}-variables`}
          onChange={(event) => setVariables(event.target.value)}
          rows={8}
          spellCheck={false}
          value={variables}
        />
      </FormField>
      {queued ? (
        <Alert variant="success">
          <AlertDescription>
            Queued {queued}. It goes out through normal routing; Email events shows the result.
          </AlertDescription>
        </Alert>
      ) : null}
      {result ? <ProviderTestResult result={result} /> : null}
    </FormModal>
  );
}

// ------------------------------------------------------------------ page

type EditorState = { template: EmailTemplate | null } | null;

export function TemplatesPage({
  client,
  session,
  cacheKey,
}: {
  client: ApiClient;
  session: AuthSession;
  cacheKey: string;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [editor, setEditor] = useState<EditorState>(null);
  const [newOpen, setNewOpen] = useState(false);
  const [testTarget, setTestTarget] = useState<EmailTemplate | null>(null);
  const listQuery = useQuery({
    queryKey: ["templates", cacheKey, "list"],
    queryFn: () => client.emailTemplates(),
    enabled: Boolean(session.tenant),
  });
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["templates", cacheKey, "list"] });
  const remove = useMutation({
    mutationFn: (template: EmailTemplate) => client.removeEmailTemplate(template.id),
    onSuccess: invalidate,
  });
  const duplicate = useMutation({
    mutationFn: (template: EmailTemplate) => client.duplicateEmailTemplate(template.id),
    onSuccess: invalidate,
  });

  if (!session.tenant) {
    return (
      <Alert>
        <AlertDescription>Select or create a tenant first.</AlertDescription>
      </Alert>
    );
  }

  const canManage = isTenantAdmin(session);
  const canSend = canUseScope(session, "emails:send");
  const templates = listQuery.data?.templates ?? [];

  async function confirmRemove(template: EmailTemplate) {
    const ok = await confirm({
      title: `Delete ${template.name}?`,
      description: `Requests that send "${template.slug}" will fail with 404. Emails already queued are not changed. This can't be undone.`,
      confirmLabel: "Delete template",
    });
    if (ok) remove.mutate(template);
  }

  const sendTestModal = (
    <SendTestModal
      cacheKey={cacheKey}
      canPickProvider={canManage}
      client={client}
      onOpenChange={(open) => {
        if (!open) setTestTarget(null);
      }}
      session={session}
      template={testTarget}
    />
  );

  if (editor) {
    return (
      <div className="grid gap-4">
        <TemplateEditor
          cacheKey={cacheKey}
          canManage={canManage}
          canSend={canSend}
          client={client}
          onBack={() => setEditor(null)}
          onSaved={(saved) => setEditor({ template: saved })}
          onSendTest={setTestTarget}
          session={session}
          template={editor.template}
        />
        {sendTestModal}
      </div>
    );
  }

  const newButton = canManage ? (
    <Button onPress={() => setNewOpen(true)} size="sm">
      <PlusIcon className="size-4" /> New template
    </Button>
  ) : undefined;

  return (
    <div className="grid gap-4">
      <SectionCard
        action={newButton}
        description={
          <>
            Write an email once with {"{{ variables }}"}, then send it with <code className="font-mono">template</code>{" "}
            and the values instead of a subject and body.
          </>
        }
        title="Email templates"
      >
        <ErrorLine error={listQuery.error ?? remove.error ?? duplicate.error} />
        <ResourceTable
          actions={(template) => [
            canManage
              ? { label: "Edit", icon: <PencilIcon className="size-4" />, onSelect: () => setEditor({ template }) }
              : { label: "View", icon: <EyeIcon className="size-4" />, onSelect: () => setEditor({ template }) },
            ...(canManage
              ? [
                  {
                    label: "Duplicate",
                    icon: <CopyIcon className="size-4" />,
                    disabled: duplicate.isPending,
                    onSelect: () => duplicate.mutate(template),
                  },
                ]
              : []),
            ...(canSend
              ? [{ label: "Send test", icon: <SendIcon className="size-4" />, onSelect: () => setTestTarget(template) }]
              : []),
            ...(canManage
              ? [
                  {
                    label: "Delete",
                    icon: <Trash2Icon className="size-4" />,
                    destructive: true,
                    onSelect: () => void confirmRemove(template),
                  },
                ]
              : []),
          ]}
          aria-label="Email templates"
          columns={[
            {
              id: "slug",
              header: "Slug",
              cell: (template) => <span className="font-mono text-xs">{template.slug}</span>,
            },
            {
              id: "variables",
              header: "Variables",
              fit: true,
              numeric: true,
              cell: (template) => template.variables.length,
            },
            {
              id: "version",
              header: "Version",
              fit: true,
              cell: (template) => <Badge variant="outline">v{template.version}</Badge>,
            },
            {
              id: "updated",
              header: "Updated",
              fit: true,
              showFrom: "3xl",
              cell: (template) => dateFormat.format(new Date(template.updatedAt)),
            },
          ]}
          empty={{
            title: "No templates yet",
            description: canManage
              ? "Start from the library (welcome, password reset, receipt and more) or a blank template."
              : "A tenant admin can create templates here.",
            action: canManage ? (
              <Button onPress={() => setNewOpen(true)} size="sm" variant="outline">
                <PlusIcon className="size-4" /> New template
              </Button>
            ) : undefined,
          }}
          loading={listQuery.isLoading}
          onRowClick={(template) => setEditor({ template })}
          primary={{
            id: "name",
            header: "Name",
            cell: (template) => (
              <div className="grid min-w-0">
                <span className="truncate">{template.name}</span>
                {template.description ? (
                  <span className="truncate text-xs font-normal text-muted-foreground">{template.description}</span>
                ) : null}
              </div>
            ),
          }}
          rowKey={(template) => template.id}
          rowLabel={(template) => template.name}
          rows={templates}
        />
      </SectionCard>

      <NewTemplateModal
        cacheKey={cacheKey}
        client={client}
        onBlank={() => {
          setNewOpen(false);
          setEditor({ template: null });
        }}
        onCopied={(template) => {
          setNewOpen(false);
          setEditor({ template });
        }}
        onOpenChange={setNewOpen}
        open={newOpen}
      />
      {sendTestModal}
    </div>
  );
}
