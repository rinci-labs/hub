/**
 * Where the hub API lives. "same-origin" (used by the self-host image, where
 * one proxy serves the dashboard and /api) means the page's own origin.
 * Kept apart from api.ts so the landing page doesn't load the API client.
 */
function resolveApiBase(): string {
  const configured = import.meta.env.VITE_API_BASE_URL;
  if (configured === "same-origin") return window.location.origin;
  if (configured) return configured;
  return import.meta.env.PROD ? "https://hub.rin.ci" : "http://localhost:3000";
}

export const defaultApiBase = resolveApiBase();
