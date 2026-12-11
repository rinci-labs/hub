/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** API origin, or "same-origin" when the dashboard and the API share a host. */
  readonly VITE_API_BASE_URL?: string;
  /** "off" hides the landing page by default (the self-hosted web image sets it). */
  readonly VITE_LANDING?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
