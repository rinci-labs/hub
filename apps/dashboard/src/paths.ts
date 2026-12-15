/** Hash routes shared by the entry and the lazily loaded pages. */
export const signInPath = "#/sign-in";
export const resetPasswordPath = "#/reset-password";
export const invitePathPrefix = "#/invite/";
export const docsPath = "#/docs";

/** Invitation id from `#/invite/<id>`, or null for other routes. */
export function inviteIdFromHash(hash: string): string | null {
  if (!hash.startsWith(invitePathPrefix)) return null;
  const id = hash.slice(invitePathPrefix.length).split(/[?/]/)[0];
  return id ? decodeURIComponent(id) : null;
}

/** Every dashboard page id. The pages themselves are described in dashboard/routes. */
export const dashboardPageIds = [
  "overview",
  "analytics",
  "emails",
  "usage",
  "logs",
  "email",
  "templates",
  "ai",
  "services",
  "api-keys",
  "workflows",
  "tenant",
  "users",
  "settings",
  "cloudflare",
] as const;

export type DashboardPage = (typeof dashboardPageIds)[number];

export function dashboardPagePath(page: DashboardPage): string {
  return `#/${page}`;
}
