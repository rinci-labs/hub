/**
 * Runtime branding for self-hosted installs.
 *
 * Drop a `branding.json` (and any logo files) into the `branding/` folder next
 * to compose.yaml; it is served at /branding/ and read once before the app
 * renders. No rebuild is needed. Every field is optional: anything missing or
 * invalid keeps the default. See branding/branding.example.json.
 */

export type BrandColor = "ink" | "ink2" | "paper" | "dim" | "faint" | "line" | "signal";

export interface Branding {
  /** Product name: page titles, sidebar, sign-in page. */
  name: string;
  /** Short line under the name in the sidebar. */
  tagline: string;
  /** Wide logo image shown on the sign-in page instead of the wordmark. */
  logoUrl: string | null;
  /** Square mark for the header, sidebar and browser tab. */
  markUrl: string | null;
  /** "dark" or "light": tells the browser which form controls and scrollbars to draw. */
  scheme: "dark" | "light";
  colors: Partial<Record<BrandColor, string>>;
  /** Corner style: none, the default soft scale, or rounder. */
  corners: "sharp" | "soft" | "round";
  /** The animated ASCII mark behind the hero and sign-in page. */
  asciiArt: boolean;
  landing: {
    /**
     * false sends signed-out visitors straight to the sign-in page. Defaults to
     * true, except in builds made with VITE_LANDING=off (the self-hosted image).
     */
    enabled: boolean;
    headline: string;
    /** Last words of the headline, drawn in the accent colour. */
    headlineAccent: string;
    subtext: string;
  };
  footer: {
    /** Small link at the bottom left of the landing page; null hides it. */
    label: string | null;
    url: string | null;
    /** "Source" link; null hides it. */
    sourceUrl: string | null;
  };
}

/**
 * Whether the landing page is on when branding.json does not say. The
 * self-hosted image builds with VITE_LANDING=off (see apps/dashboard/Dockerfile),
 * so an install opens on sign-in; builds that leave it unset keep the landing page.
 */
export function landingEnabledByDefault(flag: string | undefined = import.meta.env.VITE_LANDING): boolean {
  return flag !== "off";
}

export const defaultBranding: Branding = {
  name: "Rinci Hub",
  tagline: "Email, AI and workflows",
  logoUrl: null,
  markUrl: null,
  scheme: "dark",
  colors: {},
  corners: "soft",
  asciiArt: true,
  landing: {
    enabled: landingEnabledByDefault(),
    headline: "One API for email, AI and",
    headlineAccent: "workflows.",
    subtext:
      "Send email, call AI models and run multi-step workflows through one key. Every tenant isolated, every call metered.",
  },
  footer: {
    label: "RINCI",
    url: "https://rin.ci",
    sourceUrl: "https://github.com/rinci-labs/hub",
  },
};

/** The active branding. Replaced once by loadBranding() before the first render. */
export let branding: Branding = defaultBranding;

/** True while the install uses the stock RINCI identity (pixel logo, wordmark). */
export function isDefaultBrand(): boolean {
  return branding.name === defaultBranding.name && !branding.logoUrl && !branding.markUrl;
}

const COLOR_VARS: Record<BrandColor, string> = {
  ink: "--rinci-ink",
  ink2: "--rinci-ink-2",
  paper: "--rinci-paper",
  dim: "--rinci-dim",
  faint: "--rinci-faint",
  line: "--rinci-line",
  signal: "--rinci-signal",
};

const CORNERS: Record<Branding["corners"], Record<string, string>> = {
  sharp: { xs: "0px", sm: "0px", md: "0px", lg: "0px", xl: "0px", "2xl": "0px", pill: "0px" },
  soft: {},
  round: { xs: "6px", sm: "10px", md: "12px", lg: "16px", xl: "20px", "2xl": "26px", pill: "999px" },
};

// Values come from a file the operator controls, but they end up in CSS and in
// src/href attributes, so only plain colours and http(s) or same-site URLs pass.
const COLOR_PATTERN = /^(#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})|(rgb|hsl|oklch|oklab)a?\([0-9a-z\s.,%/+-]+\))$/i;

const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

function asColor(value: unknown): string | undefined {
  return typeof value === "string" && COLOR_PATTERN.test(value.trim()) ? value.trim() : undefined;
}

function asUrl(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  // Browsers read "\" as "/" and drop tabs and newlines inside URLs, so
  // "/\evil.example" would point at another site: refuse them outright.
  // oxlint-disable-next-line no-control-regex -- control characters are what this refuses.
  if (/[\\\s\u0000-\u001f\u007f]/.test(trimmed)) return undefined;
  if (/^\/(?!\/)/.test(trimmed) || /^https?:\/\/[^/]/i.test(trimmed)) return trimmed;
  return undefined;
}

/** Like asUrl, plus base64 image data URLs: images uploaded in Settings > Branding. Images only, never links. */
function asImageUrl(value: unknown): string | null | undefined {
  if (typeof value === "string" && IMAGE_DATA_URL.test(value.trim())) return value.trim();
  return asUrl(value);
}

function asText(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** Merge an untrusted JSON value over the defaults, dropping anything invalid. */
export function parseBranding(raw: unknown): Branding {
  const input = asObject(raw);
  const landing = asObject(input.landing);
  const footer = asObject(input.footer);
  const rawColors = asObject(input.colors);
  const colors: Branding["colors"] = {};
  for (const key of Object.keys(COLOR_VARS) as BrandColor[]) {
    const color = asColor(rawColors[key]);
    if (color) colors[key] = color;
  }
  const pick = <T,>(value: T | undefined, fallback: T): T => (value === undefined ? fallback : value);
  const footerLabel = footer.label === null ? null : asText(footer.label, 40);

  return {
    name: asText(input.name, 60) ?? defaultBranding.name,
    tagline: asText(input.tagline, 80) ?? defaultBranding.tagline,
    logoUrl: pick(asImageUrl(input.logoUrl), defaultBranding.logoUrl),
    markUrl: pick(asImageUrl(input.markUrl), defaultBranding.markUrl),
    scheme: input.scheme === "light" ? "light" : "dark",
    colors,
    corners: input.corners === "sharp" || input.corners === "round" ? input.corners : "soft",
    asciiArt: typeof input.asciiArt === "boolean" ? input.asciiArt : defaultBranding.asciiArt,
    landing: {
      enabled: typeof landing.enabled === "boolean" ? landing.enabled : defaultBranding.landing.enabled,
      headline: asText(landing.headline, 80) ?? defaultBranding.landing.headline,
      headlineAccent:
        typeof landing.headlineAccent === "string"
          ? landing.headlineAccent.trim().slice(0, 40)
          : landing.headline === undefined
            ? defaultBranding.landing.headlineAccent
            : "",
      subtext: asText(landing.subtext, 240) ?? defaultBranding.landing.subtext,
    },
    footer: {
      label: pick(footerLabel, defaultBranding.footer.label),
      url: pick(asUrl(footer.url), defaultBranding.footer.url),
      sourceUrl: pick(asUrl(footer.sourceUrl), defaultBranding.footer.sourceUrl),
    },
  };
}

/** Write the branding into CSS variables, the tab title and the favicon. */
export function applyBranding(next: Branding, root: HTMLElement = document.documentElement): void {
  branding = next;
  for (const [key, variable] of Object.entries(COLOR_VARS) as Array<[BrandColor, string]>) {
    const color = next.colors[key];
    if (color) root.style.setProperty(variable, color);
  }
  for (const [size, value] of Object.entries(CORNERS[next.corners])) {
    root.style.setProperty(`--rinci-radius-${size}`, value);
  }
  root.style.colorScheme = next.scheme;
  // Chart series colours have a light and a dark set (styles.css).
  root.dataset.scheme = next.scheme;
  document.title = next.name;
  if (next.markUrl) {
    for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="apple-touch-icon"]')) {
      link.href = next.markUrl;
      link.removeAttribute("type");
    }
  }
}

/** The raw branding.json last loaded, so Settings can preview its changes on top of it. */
let fileSource: Record<string, unknown> = {};

export function brandingFileSource(): Record<string, unknown> {
  return fileSource;
}

const NESTED = ["colors", "landing", "footer"] as const;

/**
 * Lay `over` (branding set in Settings) on `base` (branding.json): fields of
 * `over` win, and colors, landing and footer are merged field by field.
 */
export function mergeBrandingSources(base: unknown, over: unknown): Record<string, unknown> {
  const left = asObject(base);
  const right = asObject(over);
  const merged: Record<string, unknown> = { ...left, ...right };
  for (const key of NESTED) {
    if (key in left || key in right) merged[key] = { ...asObject(left[key]), ...asObject(right[key]) };
  }
  return merged;
}

/** A JSON object from `url`, or undefined for anything else (missing, HTML, slow, bad JSON). */
async function fetchJsonObject(url: string, timeoutMs: number): Promise<Record<string, unknown> | undefined> {
  try {
    const response = await fetch(url, { cache: "no-cache", signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok || !(response.headers.get("content-type") ?? "").includes("json")) return undefined;
    const body: unknown = await response.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Load the branding: /branding/branding.json from the dashboard's own origin
 * and, when `apiBase` is given, what an admin set in Settings > Branding
 * (GET /api/branding), which wins field by field. Both are fetched at once.
 * A missing file, an HTML fallback page, bad JSON or a slow answer all mean
 * "use the defaults": branding must never stop the app from starting.
 */
export async function loadBranding(timeoutMs = 1500, apiBase: string | null = null): Promise<Branding> {
  const [file, api] = await Promise.all([
    fetchJsonObject("/branding/branding.json", timeoutMs),
    apiBase ? fetchJsonObject(`${apiBase.replace(/\/+$/, "")}/api/branding`, timeoutMs) : Promise.resolve(undefined),
  ]);
  fileSource = file ?? {};
  const stored = asObject(api?.branding);
  if (!file && Object.keys(stored).length === 0) return defaultBranding;
  return parseBranding(mergeBrandingSources(fileSource, stored));
}
