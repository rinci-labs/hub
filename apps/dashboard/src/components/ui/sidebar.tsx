import type { ComponentProps, ReactNode } from "react";
import { Button } from "@almach/ui/button";
import { Sidebar as AlmachSidebar, useSidebar } from "@almach/ui/sidebar";
import { Tooltip } from "@almach/ui/tooltip";

import { cn } from "@/lib/utils";

const SidebarProvider = AlmachSidebar.Provider;
const Sidebar = AlmachSidebar;
const SidebarHeader = AlmachSidebar.Header;
const SidebarContent = AlmachSidebar.Content;
const SidebarFooter = AlmachSidebar.Footer;
const SidebarTrigger = AlmachSidebar.Trigger;

/** True when the desktop sidebar is narrowed to icons only. */
function useSidebarCollapsed() {
  const { state, isMobile } = useSidebar();
  return state === "collapsed" && !isMobile;
}

/** The page area beside the sidebar. Almach's desktop sidebar is fixed to the
 *  window edge, so the page keeps clear of it with a matching margin. */
function SidebarInset({ className, ...props }: ComponentProps<"div">) {
  const { open, isMobile } = useSidebar();
  return (
    <div
      className={cn(
        "flex min-h-svh min-w-0 flex-1 flex-col transition-[margin] duration-200 motion-reduce:transition-none",
        !isMobile && (open ? "ml-[var(--sidebar-width)]" : "ml-[var(--sidebar-width-icon)]"),
        className,
      )}
      {...props}
    />
  );
}

function SidebarGroup({ label, children }: { label: string; children: ReactNode }) {
  const collapsed = useSidebarCollapsed();
  return (
    <div className="px-2 py-2">
      {collapsed ? (
        <div aria-hidden="true" className="mx-2 mb-2 h-px bg-sidebar-border" />
      ) : (
        <p className="px-2.5 pb-1.5 text-[11.5px] font-medium text-faint">{label}</p>
      )}
      <ul aria-label={label} className="grid gap-0.5">
        {children}
      </ul>
    </div>
  );
}

/** One page link. The current page is unmistakable: a tinted row with an
 *  accent bar on its left edge, an accent icon and a bold label. Hovering any
 *  other row only lifts its text and adds a faint wash, so the two never look
 *  alike. */
function SidebarNavLink({
  href,
  icon,
  label,
  active,
  onNavigate,
}: {
  href: string;
  icon: ReactNode;
  label: string;
  active: boolean;
  onNavigate?: () => void;
}) {
  const collapsed = useSidebarCollapsed();
  const link = (
    <Button
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? label : undefined}
      className={cn(
        "relative h-9 w-full justify-start gap-2.5 rounded-lg px-2.5 text-sm shadow-none [&_svg]:size-4",
        // The accent bar: only painted on the current page.
        "before:absolute before:top-1.5 before:bottom-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-transparent before:content-['']",
        collapsed && "justify-center px-0",
        active
          ? "bg-signal/12 font-semibold text-sidebar-foreground before:bg-signal data-[hovered]:bg-signal/16 data-[hovered]:text-sidebar-foreground [&_svg]:text-signal"
          : "font-normal text-dim data-[hovered]:bg-sidebar-accent/40 data-[hovered]:text-sidebar-foreground [&_svg]:text-faint data-[hovered]:[&_svg]:text-sidebar-foreground",
      )}
      data-active={active ? "" : undefined}
      href={href}
      variant="ghost"
      {...(onNavigate ? { onPress: onNavigate } : {})}
    >
      {icon}
      {collapsed ? null : <span className="truncate">{label}</span>}
    </Button>
  );

  return (
    <li>
      {collapsed ? (
        <Tooltip>
          <Tooltip.Trigger asChild>{link}</Tooltip.Trigger>
          <Tooltip.Content side="right">{label}</Tooltip.Content>
        </Tooltip>
      ) : (
        link
      )}
    </li>
  );
}

/** The signed-in person at the foot of the sidebar: avatar, email and role,
 *  linking to `href` (their account settings). Collapsed to the icon rail,
 *  only the avatar shows and a tooltip names them. */
function SidebarUser({
  avatar,
  email,
  role,
  href,
  onNavigate,
}: {
  avatar: ReactNode;
  email: string;
  role: string;
  href: string;
  onNavigate?: () => void;
}) {
  const collapsed = useSidebarCollapsed();
  const link = (
    <Button
      aria-label={collapsed ? `${email}, ${role}` : undefined}
      className={cn(
        "h-auto w-full justify-start gap-3 rounded-lg px-2 py-2 text-left font-normal shadow-none data-[hovered]:bg-sidebar-accent/40",
        collapsed ? "justify-center px-0" : "border border-sidebar-border",
      )}
      href={href}
      variant="ghost"
      {...(onNavigate ? { onPress: onNavigate } : {})}
    >
      {avatar}
      {collapsed ? null : (
        <span className="grid min-w-0 gap-0.5 leading-tight">
          <span className="truncate text-sm font-medium text-sidebar-foreground">{email}</span>
          <span className="truncate text-xs text-faint">{role}</span>
        </span>
      )}
    </Button>
  );
  if (!collapsed) return link;
  return (
    <Tooltip>
      <Tooltip.Trigger asChild>{link}</Tooltip.Trigger>
      <Tooltip.Content side="right">
        <span className="grid text-left">
          <span>{email}</span>
          <span className="text-faint">{role}</span>
        </span>
      </Tooltip.Content>
    </Tooltip>
  );
}

export {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarNavLink,
  SidebarProvider,
  SidebarTrigger,
  SidebarUser,
  useSidebar,
  useSidebarCollapsed,
};
