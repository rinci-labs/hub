import {
  ActivityIcon,
  BarChart3Icon,
  BotIcon,
  Building2Icon,
  CloudIcon,
  WorkflowIcon,
  FileTextIcon,
  GaugeIcon,
  InboxIcon,
  KeyRoundIcon,
  LayoutTemplateIcon,
  MailIcon,
  PlugZapIcon,
  SlidersHorizontalIcon,
  UsersIcon,
  type LucideIcon,
} from "lucide-react";

import { dashboardPagePath, type DashboardPage } from "../paths";

export { dashboardPagePath, type DashboardPage };

export type DashboardGroup = "Monitor" | "Build" | "Manage";
export const dashboardGroups: DashboardGroup[] = ["Monitor", "Build", "Manage"];

/**
 * Every dashboard page. The sidebar lists them by group, in this order.
 * `description` is the one line under the page title saying what it is for.
 */
export const dashboardPages: Array<{
  id: DashboardPage;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Tenant owners and admins (and platform admins) only. */
  managerOnly?: boolean;
  /** Platform admins only. */
  platformAdminOnly?: boolean;
  /** Sidebar section. */
  group: DashboardGroup;
  /** The page reads the Mine / All data scope. */
  scoped?: boolean;
}> = [
  {
    id: "overview",
    group: "Monitor",
    scoped: true,
    label: "Overview",
    description: "Requests, email delivery and failures in the last 24 hours.",
    icon: GaugeIcon,
  },
  {
    id: "analytics",
    group: "Monitor",
    scoped: true,
    label: "Analytics",
    description: "Requests, failures and deliveries over the last 24 hours, broken down.",
    icon: BarChart3Icon,
  },
  {
    id: "emails",
    group: "Monitor",
    scoped: true,
    label: "Email events",
    description: "Every queued, sent and failed email. Open one to see why, or resend it.",
    icon: InboxIcon,
  },
  {
    id: "usage",
    group: "Monitor",
    scoped: true,
    label: "API usage",
    description: "Each request made to the API with a key or a session.",
    icon: ActivityIcon,
  },
  {
    id: "logs",
    group: "Monitor",
    scoped: true,
    label: "Logs",
    description: "Recent errors and warnings from the API and the worker.",
    icon: FileTextIcon,
  },
  {
    id: "email",
    group: "Build",
    label: "Email",
    description: "Send email: sender domains, providers and a test send.",
    icon: MailIcon,
  },
  {
    id: "templates",
    group: "Build",
    label: "Email templates",
    description: "Reusable emails with variables. Send one by its slug and the values.",
    icon: LayoutTemplateIcon,
  },
  {
    id: "ai",
    group: "Build",
    label: "AI gateway",
    description: "Connect AI providers, try a prompt and see what it cost.",
    icon: BotIcon,
  },
  {
    id: "services",
    group: "Build",
    label: "Services",
    description: "Call outside APIs through your accounts, with failover.",
    icon: PlugZapIcon,
  },
  {
    id: "api-keys",
    group: "Build",
    label: "API keys",
    description: "Keys your apps use to call the API.",
    icon: KeyRoundIcon,
  },
  {
    id: "workflows",
    group: "Build",
    label: "Workflows",
    description: "Chain AI, HTTP and email steps and run them on demand or on a schedule.",
    icon: WorkflowIcon,
  },
  {
    id: "users",
    group: "Manage",
    label: "Users",
    description: "Accounts, their API keys and their recorded activity.",
    icon: UsersIcon,
    managerOnly: true,
  },
  {
    id: "tenant",
    group: "Manage",
    label: "Tenant",
    description: "Your workspace: setup steps, members, invitations and limits.",
    icon: Building2Icon,
    managerOnly: true,
  },
  {
    id: "settings",
    group: "Manage",
    label: "Settings",
    description: "Your account, sign-in, platform email providers and new users.",
    icon: SlidersHorizontalIcon,
  },
  {
    id: "cloudflare",
    group: "Manage",
    label: "Cloudflare",
    description: "Put this install on your domain with a Cloudflare tunnel, DNS and Turnstile.",
    icon: CloudIcon,
    platformAdminOnly: true,
  },
];

export function dashboardPageFromPath(path: string): DashboardPage {
  const normalized = path.replace(/^#?\/?/, "").split("/")[0];
  const page = dashboardPages.find((item) => item.id === normalized);
  return page?.id ?? "overview";
}
