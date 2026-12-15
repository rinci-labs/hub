import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckIcon, ImageUpIcon, RotateCcwIcon } from "lucide-react";

import type { ApiClient, BrandingOverrides } from "@/api";
import { brandingFileSource, mergeBrandingSources, parseBranding, type Branding } from "@/branding";
import { FormField, FormRow, SectionCard, useConfirm } from "@/components/kit";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

/** Largest image the API stores (it counts the data URL, about 256 KB of image). */
export const MAX_BRANDING_IMAGE_BYTES = 256 * 1024;

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"];
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const DEFAULT = "default";

/** Read an uploaded image as a data URL, refusing other types and large files. */
export function readBrandingImage(file: File): Promise<string> {
  if (!IMAGE_TYPES.includes(file.type)) {
    return Promise.reject(new Error("Use a PNG, JPEG, WebP, GIF or SVG image."));
  }
  if (file.size > MAX_BRANDING_IMAGE_BYTES) {
    return Promise.reject(new Error("The image is larger than 256 KB. Use a smaller or compressed file."));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Could not read the image."));
    reader.readAsDataURL(file);
  });
}

/** JSON with sorted keys, so two values with the same fields compare equal. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, field: unknown) =>
    field && typeof field === "object" && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : field,
  );
}

/** Drop unset fields and empty groups: what the API would store. */
export function cleanBranding(value: BrandingOverrides): BrandingOverrides {
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    if (field === undefined || field === "") continue;
    if (field && typeof field === "object") {
      const inner = Object.fromEntries(Object.entries(field).filter(([, v]) => v !== undefined && v !== ""));
      if (Object.keys(inner).length === 0) continue;
      out[key] = inner;
    } else {
      out[key] = field;
    }
  }
  return out as BrandingOverrides;
}

export function sameBranding(a: BrandingOverrides, b: BrandingOverrides): boolean {
  return canonical(cleanBranding(a)) === canonical(cleanBranding(b));
}

function ImageField({
  label,
  hint,
  value,
  inherited,
  wide,
  disabled,
  onChange,
  onError,
}: {
  label: string;
  hint: string;
  /** Set here: undefined means it follows branding.json or the default. */
  value: string | null | undefined;
  inherited: string | null;
  wide: boolean;
  disabled: boolean;
  onChange: (value: string | undefined) => void;
  onError: (message: string | null) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const shown = value === undefined ? inherited : value;
  return (
    <FormField hint={hint} label={label}>
      <div className="flex flex-wrap items-center gap-3">
        <div
          className={cn(
            "flex shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-muted/30",
            wide ? "h-12 w-40 px-2" : "size-12",
          )}
        >
          {shown ? (
            <img alt="" className="max-h-full max-w-full object-contain" src={shown} />
          ) : (
            <span className="text-xs text-faint">None</span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            accept={IMAGE_TYPES.join(",")}
            aria-label={`Upload ${label.toLowerCase()}`}
            className="sr-only"
            disabled={disabled}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              readBrandingImage(file).then(
                (dataUrl) => {
                  onError(null);
                  onChange(dataUrl);
                },
                (error: Error) => onError(error.message),
              );
            }}
            ref={input}
            tabIndex={-1}
            type="file"
          />
          <Button isDisabled={disabled} onPress={() => input.current?.click()} size="sm" type="button" variant="outline">
            <ImageUpIcon className="size-4" /> Upload
          </Button>
          {value !== undefined ? (
            <Button isDisabled={disabled} onPress={() => onChange(undefined)} size="sm" type="button" variant="ghost">
              <RotateCcwIcon className="size-4" /> Use default
            </Button>
          ) : null}
        </div>
      </div>
    </FormField>
  );
}

function Preview({ look }: { look: Branding }) {
  const accent = look.colors.signal;
  const radius = look.corners === "sharp" ? "0px" : look.corners === "round" ? "999px" : "8px";
  return (
    <div className="grid gap-3 rounded-lg border border-line bg-muted/20 p-4" data-testid="branding-preview">
      <div className="text-xs text-faint">Preview</div>
      <div className="flex min-w-0 items-center gap-3">
        {look.markUrl ? (
          <img alt="" className="size-9 shrink-0 rounded-[22%] object-contain" src={look.markUrl} />
        ) : (
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-[22%] bg-signal font-medium text-ink"
            style={accent ? { backgroundColor: accent } : undefined}
          >
            {look.name.charAt(0).toUpperCase()}
          </span>
        )}
        <div className="grid min-w-0">
          <span className="truncate text-sm font-medium text-paper">{look.name}</span>
          <span className="truncate text-xs text-dim">{look.tagline}</span>
        </div>
      </div>
      {look.logoUrl ? (
        <img alt={look.name} className="h-8 w-auto max-w-full self-start object-contain" src={look.logoUrl} />
      ) : null}
      <span
        className="inline-flex w-fit items-center bg-signal px-3 py-1.5 text-xs font-medium text-ink"
        style={{ borderRadius: radius, ...(accent ? { backgroundColor: accent } : {}) }}
      >
        Primary button
      </span>
    </div>
  );
}

/**
 * Settings > Branding: name, tagline, logo, icon, accent colour, corners and
 * the landing page, stored in the API and laid over branding.json. Saving
 * reloads the page so every part of the app picks the new look up.
 */
export function BrandingSettings({
  client,
  cacheKey,
  onApplied = () => window.location.reload(),
}: {
  client: ApiClient;
  cacheKey: string;
  /** Runs after a save; reloads the page by default. */
  onApplied?: () => void;
}) {
  const id = useId();
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const queryKey = ["dashboard", cacheKey, "branding-settings"];
  const query = useQuery({ queryKey, queryFn: () => client.brandingSettings() });
  const stored = query.data?.branding ?? null;
  const [draft, setDraft] = useState<BrandingOverrides | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (stored) setDraft(stored);
  }, [stored]);

  const save = useMutation({
    mutationFn: (value: BrandingOverrides) => client.updateBrandingSettings(cleanBranding(value)),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKey, next);
      setSaved(true);
      onApplied();
    },
  });

  const file = brandingFileSource();
  const inherited = useMemo(() => parseBranding(file), [file]);
  const look = useMemo(() => parseBranding(mergeBrandingSources(file, cleanBranding(draft ?? {}))), [file, draft]);

  const shell = (children: ReactNode) => (
    <SectionCard
      description="Name, logo and colours of this install, for every tenant. Laid over branding.json on the web server."
      title="Branding"
    >
      {children}
    </SectionCard>
  );

  if (query.isLoading || (stored && !draft)) {
    return shell(
      <div aria-busy="true" className="grid gap-2">
        <Skeleton className="h-10" />
        <Skeleton className="h-10" />
        <Skeleton className="h-24" />
      </div>,
    );
  }
  if (!stored || !draft) {
    return shell(
      <Alert variant="destructive">
        <AlertDescription>
          {query.error instanceof Error ? query.error.message : "Could not load the branding settings."}
        </AlertDescription>
      </Alert>,
    );
  }

  const pending = save.isPending;
  const changed = !sameBranding(stored, draft);
  const hasStored = Object.keys(cleanBranding(stored)).length > 0;

  function update(patch: Partial<BrandingOverrides>) {
    setSaved(false);
    save.reset();
    setDraft((current) => ({ ...current, ...patch }));
  }

  function setColor(value: string | undefined) {
    update({ colors: { ...draft?.colors, signal: value } });
  }

  function setLanding(value: string) {
    update({ landing: { ...draft?.landing, enabled: value === DEFAULT ? undefined : value === "show" } });
  }

  async function resetAll() {
    const ok = await confirm({
      title: "Reset branding?",
      description: "Everything set here is removed. The look goes back to branding.json, or the defaults without it.",
      confirmLabel: "Reset branding",
      destructive: true,
    });
    if (ok) save.mutate({});
  }

  const accent = draft.colors?.signal ?? "";
  const accentValid = !accent || HEX.test(accent) || accent === stored.colors?.signal;
  const landing = draft.landing?.enabled === undefined ? DEFAULT : draft.landing.enabled ? "show" : "hide";

  return shell(
    <div className="@container/brand grid gap-5">
      <div className="grid gap-5 @3xl/brand:grid-cols-[minmax(0,1fr)_16rem] @3xl/brand:items-start">
        <div className="grid min-w-0 gap-4">
          <FormRow>
            <FormField hint={`Default: ${inherited.name}`} htmlFor={`${id}-name`} label="Name">
              <Input
                disabled={pending}
                id={`${id}-name`}
                maxLength={60}
                onChange={(event) => update({ name: event.target.value })}
                placeholder={inherited.name}
                value={draft.name ?? ""}
              />
            </FormField>
            <FormField hint="Under the name in the sidebar." htmlFor={`${id}-tagline`} label="Tagline">
              <Input
                disabled={pending}
                id={`${id}-tagline`}
                maxLength={80}
                onChange={(event) => update({ tagline: event.target.value })}
                placeholder={inherited.tagline}
                value={draft.tagline ?? ""}
              />
            </FormField>
          </FormRow>
          <ImageField
            disabled={pending}
            hint="Square. Sidebar, header and browser tab. PNG, JPEG, WebP, GIF or SVG, up to 256 KB."
            inherited={inherited.markUrl}
            label="Icon"
            onChange={(markUrl) => update({ markUrl })}
            onError={setImageError}
            value={draft.markUrl}
            wide={false}
          />
          <ImageField
            disabled={pending}
            hint="Wide. Shown on the sign-in page instead of the icon and name."
            inherited={inherited.logoUrl}
            label="Logo"
            onChange={(logoUrl) => update({ logoUrl })}
            onError={setImageError}
            value={draft.logoUrl}
            wide
          />
          {imageError ? (
            <Alert variant="destructive">
              <AlertDescription>{imageError}</AlertDescription>
            </Alert>
          ) : null}
          <FormRow>
            <FormField
              error={accentValid ? null : "Use a hex colour such as #7aa2ff."}
              hint="Buttons, links and highlights."
              htmlFor={`${id}-accent`}
              label="Accent colour"
            >
              <div className="flex items-center gap-2">
                <input
                  aria-label="Pick the accent colour"
                  className="h-9 w-11 shrink-0 cursor-pointer rounded-lg border border-line bg-transparent p-1"
                  disabled={pending}
                  onChange={(event) => setColor(event.target.value)}
                  type="color"
                  value={HEX.test(accent) && accent.length === 7 ? accent : "#7aa2ff"}
                />
                <Input
                  className="font-mono text-xs"
                  disabled={pending}
                  id={`${id}-accent`}
                  onChange={(event) => setColor(event.target.value.trim() || undefined)}
                  placeholder={inherited.colors.signal ?? "Default"}
                  value={accent}
                />
              </div>
            </FormField>
            <FormField label="Landing page">
              <Select
                aria-label="Landing page"
                disabled={pending}
                onValueChange={setLanding}
                options={[
                  { value: DEFAULT, label: `Default (${inherited.landing.enabled ? "shown" : "hidden"})` },
                  { value: "show", label: "Show to signed-out visitors" },
                  { value: "hide", label: "Hide: open on sign-in" },
                ]}
                value={landing}
              />
            </FormField>
          </FormRow>
          <FormField label="Corners">
            <ToggleGroup
              aria-label="Corners"
              onValueChange={(value) => update({ corners: value === DEFAULT ? undefined : (value as BrandingOverrides["corners"]) })}
              value={draft.corners ?? DEFAULT}
            >
              <ToggleGroupItem value={DEFAULT}>Default</ToggleGroupItem>
              <ToggleGroupItem value="sharp">Sharp</ToggleGroupItem>
              <ToggleGroupItem value="soft">Soft</ToggleGroupItem>
              <ToggleGroupItem value="round">Round</ToggleGroupItem>
            </ToggleGroup>
          </FormField>
        </div>
        <Preview look={look} />
      </div>

      {save.error ? (
        <Alert variant="destructive">
          <AlertDescription>{save.error instanceof Error ? save.error.message : "Could not save."}</AlertDescription>
        </Alert>
      ) : null}

      <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-end">
        <p aria-live="polite" className="text-xs text-faint sm:mr-auto" role="status">
          {changed ? (
            "Unsaved changes. Saving reloads the page to apply them."
          ) : saved ? (
            <span className="inline-flex items-center gap-1">
              <CheckIcon aria-hidden="true" className="size-3.5 text-signal" />
              Branding saved.
            </span>
          ) : hasStored ? (
            <Badge variant="outline">Set here</Badge>
          ) : null}
        </p>
        {hasStored ? (
          <Button isDisabled={pending} onPress={() => void resetAll()} size="sm" type="button" variant="ghost">
            Reset all
          </Button>
        ) : null}
        <Button
          isDisabled={pending || !changed}
          onPress={() => {
            setImageError(null);
            setDraft(stored);
            save.reset();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Discard
        </Button>
        <Button
          isDisabled={!changed || !accentValid}
          loading={pending}
          onPress={() => save.mutate(draft)}
          size="sm"
          type="button"
        >
          {pending ? "Saving..." : "Save branding"}
        </Button>
      </div>
    </div>,
  );
}
