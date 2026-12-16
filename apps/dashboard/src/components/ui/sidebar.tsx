import type { ComponentProps, ReactNode } from "react";
import { Button } from "@rinci/ui/button";
import { Sidebar as RinciSidebar, useSidebar } from "@rinci/ui/sidebar";
import { DropdownMenu } from "@rinci/ui/dropdown-menu";
import { Tooltip } from "@rinci/ui/tooltip";
import { ChevronsUpDownIcon, LogOutIcon, SettingsIcon } from "lucide-react";

import { cn } from "@/lib/utils";

const SidebarProvider = RinciSidebar.Provider;
const Sidebar = RinciSidebar;
const SidebarHeader = RinciSidebar.Header;
const SidebarContent = RinciSidebar.Content;
const SidebarFooter = RinciSidebar.Footer;
const SidebarTrigger = RinciSidebar.Trigger;

/** True when the desktop sidebar is narrowed to icons only. */
function useSidebarCollapsed() {
  const { state, isMobile } = useSidebar();
  return state === "collapsed" && !isMobile;
}

/** The page area beside the sidebar. Rinci UI's desktop sidebar is fixed to the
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
    <div className="px-2 py-1.5">
      {collapsed ? (
        <div aria-hidden="true" className="mx-2 mb-2 h-px bg-sidebar-border" />
      ) : (
        <p className="px-2.5 pb-1 text-[11px] font-medium text-faint">{label}</p>
      )}
      <ul aria-label={label} className="grid gap-0.5">
        {children}
      </ul>
    </div>
  );
}

/** One page link. The current page sits on a flat surface tile with a
 *  hairline edge and full-strength text and icon. Hovering another row only
 *  brightens its text, with no background, so the two never look alike. */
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
        "h-8 w-full justify-start gap-2.5 rounded-md px-2.5 text-[13px] font-normal shadow-none transition-colors [&_svg]:size-4",
        collapsed && "justify-center px-0",
        active
          ? "bg-sidebar-accent text-sidebar-foreground ring-1 ring-line ring-inset data-[hovered]:bg-sidebar-accent data-[hovered]:text-sidebar-foreground [&_svg]:text-sidebar-foreground"
          : "text-dim data-[hovered]:bg-transparent data-[hovered]:text-sidebar-foreground [&_svg]:text-faint data-[hovered]:[&_svg]:text-dim",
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
  settingsHref,
  onNavigate,
  onSignOut,
}: {
  avatar: ReactNode;
  email: string;
  role: string;
  /** The account settings page. */
  settingsHref: string;
  onNavigate?: () => void;
  onSignOut: () => void;
}) {
  const collapsed = useSidebarCollapsed();
  return (
    <DropdownMenu>
      <DropdownMenu.Trigger asChild>
        <Button
          aria-label={`Account menu for ${email}`}
          className={cn(
            "h-auto w-full justify-start gap-3 rounded-lg px-2 py-2 text-left font-normal shadow-none data-[hovered]:bg-sidebar-accent/40",
            collapsed ? "justify-center px-0" : "border border-sidebar-border",
          )}
          variant="ghost"
        >
          {avatar}
          {collapsed ? null : (
            <>
              <span className="grid min-w-0 flex-1 gap-0.5 leading-tight">
                <span className="truncate text-sm font-medium text-sidebar-foreground">{email}</span>
                <span className="truncate text-xs text-faint">{role}</span>
              </span>
              <ChevronsUpDownIcon aria-hidden="true" className="size-4 shrink-0 text-faint" />
            </>
          )}
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Content align="start" className="min-w-[14rem]" side={collapsed ? "right" : "top"}>
        <DropdownMenu.Label className="grid gap-0.5 font-normal">
          <span className="truncate text-sm text-paper">{email}</span>
          <span className="truncate text-xs text-faint">{role}</span>
        </DropdownMenu.Label>
        <DropdownMenu.Separator />
        <DropdownMenu.Item href={settingsHref} onAction={onNavigate} textValue="Settings">
          <SettingsIcon className="size-4" /> Settings
        </DropdownMenu.Item>
        <DropdownMenu.Item onAction={onSignOut} textValue="Sign out">
          <LogOutIcon className="size-4" /> Sign out
        </DropdownMenu.Item>
      </DropdownMenu.Content>
    </DropdownMenu>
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
