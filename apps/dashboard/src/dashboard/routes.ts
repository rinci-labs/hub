import {
  ActivityIcon,
  BarChart3Icon,
  BotIcon,
  Building2Icon,
  WorkflowIcon,
  FileTextIcon,
  GaugeIcon,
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

export const dashboardPages: Array<{
  id: DashboardPage;
  label: string;
  description: string;
  icon: LucideIcon;
  managerOnly?: boolean;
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
    description: "Requests, email delivery and failures in the last 24 hours",
    icon: GaugeIcon,
  },
  {
    id: "analytics",
    group: "Monitor",
    scoped: true,
    label: "Analytics",
    description: "24 hour request, failure, and delivery breakdowns",
    icon: BarChart3Icon,
  },
  {
    id: "users",
    group: "Manage",
    label: "Users",
    description: "Accounts, keys, and recorded activity",
    icon: UsersIcon,
    managerOnly: true,
  },
  {
    id: "tenant",
    group: "Manage",
    label: "Tenant",
    description: "Sender domains, email providers and members",
    icon: Building2Icon,
    managerOnly: true,
  },
  {
    id: "ai",
    group: "Build",
    label: "AI gateway",
    description: "AI providers, playground and usage",
    icon: BotIcon,
  },
  {
    id: "services",
    group: "Build",
    label: "Services",
    description: "Outside APIs through your accounts, with failover",
    icon: PlugZapIcon,
  },
  {
    id: "workflows",
    group: "Build",
    label: "Workflows",
    description: "Orchestrate AI, HTTP and email steps",
    icon: WorkflowIcon,
  },
  {
    id: "emails",
    group: "Monitor",
    scoped: true,
    label: "Email events",
    description: "Queue, delivery, and resend records",
    icon: MailIcon,
  },
  {
    id: "usage",
    group: "Monitor",
    scoped: true,
    label: "API usage",
    description: "Protected route request logs",
    icon: ActivityIcon,
  },
  {
    id: "logs",
    group: "Monitor",
    scoped: true,
    label: "Logs",
    description: "Recent operational errors and warnings",
    icon: FileTextIcon,
  },
  {
    id: "settings",
    group: "Manage",
    label: "Settings",
    description: "Platform email providers, test sends and new users",
    icon: SlidersHorizontalIcon,
  },
];

export function dashboardPageFromPath(path: string): DashboardPage {
  const normalized = path.replace(/^#?\/?/, "").split("/")[0];
  const page = dashboardPages.find((item) => item.id === normalized);
  return page?.id ?? "overview";
}
